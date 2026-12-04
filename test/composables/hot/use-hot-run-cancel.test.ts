/**
 * @file 热更新页中止与台账的状态机测试：中止不是失败、中止后不弹确认框、台账写不进去时不谎报
 *
 * 对应评审问题 M11（编译阶段中止按失败呈现）、M12（上传/取差异期间中止无效，渲染侧）、
 * L25（台账落库失败仍写「已记入台账」）。假宿主在 ../use-hot-run.fixture.ts。
 */
import { describe, expect, it, vi } from 'vitest';
import { useHotRun } from '../../../src/composables/useHotRun';
import { useConfig } from '../../../src/composables/useConfig';
import { useToast } from '../../../src/composables/useToast';
import { formatResultText } from '../../../src/components/hot/hot-format';
import { makeProbeProcess, makeServer } from '../../helpers';
import { toTargetProcess } from '../../../src/core/process-match';
import { SAMPLE, makePrepareResult, submitAndProbe } from '../use-hot-run.fixture';
import { deferred, firstArgOf, useHotTestContext } from './hot-test-context';
import type { ExecuteResult, PrepareRequest, PrepareResult } from '../../../src/types/run';

const ctx = useHotTestContext();

/** 开启提交前对比：prepare 之后会先弹确认框，再进入节点替换 */
const useProdServer = (): void => {
  useConfig().saveServers([
    makeServer({ id: 's1', name: '192.168.1.101', host: '192.168.1.101', username: 'root', env: '生产', compareBeforeApply: true }),
  ]);
};

/** 让 prepare 一直挂着，直到测试手动结束它 */
const holdPrepare = (): { readonly pending: ReturnType<typeof deferred<PrepareResult>> } => {
  const pending = deferred<PrepareResult>();
  ctx.host().prepare.mockReturnValue(pending.promise);
  return { pending };
};

describe('中止不是失败', () => {
  it('编译期间点了中止、宿主以「已取消」停下：结果条是已中止，不记台账、不通知、不算失败', async () => {
    ctx.host().prepare.mockRejectedValue(new Error('已取消'));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);

    await hot.start();

    expect(hot.result.value).toMatchObject({ cancelled: true, failed: 0, error: null, skipped: 2 });
    expect(hot.stages.value.compile).not.toBe('fail');
    expect(hot.phase.value).toBe('finished');
    // 一行 error 日志都没有：中止不是错误
    expect(hot.logs.value.some((line) => line.level === 'error')).toBe(false);
    expect(useConfig().ledger.value).toHaveLength(0);
    expect(ctx.host().notify).not.toHaveBeenCalled();
    expect(ctx.host().execute).not.toHaveBeenCalled();
    expect(hot.canRetry.value).toBe(false);
  });

  it('普通编译失败仍然按失败呈现并记台账', async () => {
    ctx.host().prepare.mockRejectedValue(new Error('编译失败'));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);

    await hot.start();

    expect(hot.result.value).toMatchObject({ cancelled: false, error: '编译失败' });
    expect(hot.stages.value.compile).toBe('fail');
    expect(useConfig().ledger.value).toHaveLength(1);
    expect(ctx.host().notify).toHaveBeenCalledWith('Java 热更新失败：编译失败');
  });
});

describe('中止落宿主最后一次检查之后', () => {
  it('上传或取差异期间点了中止：prepare 即使正常返回也不弹确认框、不进入节点替换', async () => {
    useProdServer();
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    const { pending } = holdPrepare();
    const running = hot.start();
    await vi.waitFor(() => expect(ctx.host().prepare).toHaveBeenCalledTimes(1));

    hot.cancel();
    expect(ctx.host().cancelRun).toHaveBeenCalledTimes(1);
    const request = firstArgOf<PrepareRequest>(ctx.host().prepare, 0);
    pending.resolve({
      ...makePrepareResult(),
      buildId: request.buildId,
      diffs: [
        {
          className: 'com.example.demo.order.service.SaleOrderService',
          serverId: 's1',
          serverName: '192.168.1.101',
          pid: 31012,
          ok: true,
          error: null,
          oldSource: '旧\n',
          newSource: '新\n',
        },
      ],
    });
    await running;

    expect(hot.confirmVisible.value).toBe(false);
    expect(hot.phase.value).toBe('finished');
    expect(ctx.host().execute).not.toHaveBeenCalled();
    expect(hot.result.value).toMatchObject({ cancelled: true, failed: 0, error: null });
    expect(useConfig().ledger.value).toHaveLength(0);
  });

  it('没点中止时仍然先弹确认框', async () => {
    useProdServer();
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    const { pending } = holdPrepare();
    const running = hot.start();
    await vi.waitFor(() => expect(ctx.host().prepare).toHaveBeenCalledTimes(1));
    const request = firstArgOf<PrepareRequest>(ctx.host().prepare, 0);
    pending.resolve({
      ...makePrepareResult(),
      buildId: request.buildId,
      diffs: [
        {
          className: 'com.example.demo.order.service.SaleOrderService',
          serverId: 's1',
          serverName: '192.168.1.101',
          pid: 31012,
          ok: true,
          error: null,
          oldSource: '旧\n',
          newSource: '新\n',
        },
      ],
    });
    await running;

    expect(hot.confirmVisible.value).toBe(true);
    expect(hot.phase.value).toBe('confirming');
  });
});

describe('中止请求本身', () => {
  it('重复点中止只向宿主发一次，日志说明会在哪一步停下', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    const { pending } = holdPrepare();
    const running = hot.start();
    await vi.waitFor(() => expect(ctx.host().prepare).toHaveBeenCalledTimes(1));

    hot.cancel();
    hot.cancel();
    hot.cancel();

    expect(ctx.host().cancelRun).toHaveBeenCalledTimes(1);
    const notices = hot.logs.value.filter((line) => line.text.startsWith('已请求中止'));
    expect(notices).toHaveLength(1);
    expect(notices[0]?.level).toBe('warn');
    expect(notices[0]?.text).toContain('编译、上传与取差异做完后停下');
    const request = firstArgOf<PrepareRequest>(ctx.host().prepare, 0);
    pending.resolve({ ...makePrepareResult(), buildId: request.buildId });
    await running;
  });

  it('节点替换期间点中止：提示当前节点做完即停', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    const executing = deferred<ExecuteResult>();
    ctx.host().execute.mockReturnValue(executing.promise);
    const running = hot.start();
    await vi.waitFor(() => expect(hot.phase.value).toBe('executing'));

    hot.cancel();

    expect(ctx.host().cancelRun).toHaveBeenCalledTimes(1);
    expect(hot.logs.value.at(-1)?.text).toBe('已请求中止：当前节点做完即停');
    const target = toTargetProcess('s1', '192.168.1.101', makeProbeProcess({}));
    executing.resolve({
      nodes: [{ process: target, status: 'ok', classLoaderHash: '18b4aac2', message: 'retransform success' }],
      cancelled: true,
    });
    await running;
    // 替换已经发生过的节点照常记台账：这是留痕，不是失败
    expect(hot.result.value).toMatchObject({ cancelled: true, succeeded: 1, failed: 0 });
    expect(useConfig().ledger.value).toHaveLength(1);
  });

  it('没有正在进行的批次时不向宿主发中止', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);

    hot.cancel();

    expect(ctx.host().cancelRun).not.toHaveBeenCalled();
    expect(hot.logs.value).toHaveLength(0);
    expect(useToast().visible.value).toBe(false);
  });
});

describe('台账写入结果如实反馈', () => {
  it('存储抛错时结果条不写「已记入台账」，原因进日志', async () => {
    ctx.host().utools.dbStorage.setItem = (): void => {
      throw new Error('数据库只读');
    };
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);

    await hot.start();

    expect(hot.result.value?.succeeded).toBe(2);
    expect(hot.ledgerSaved.value).toBe(false);
    const text = formatResultText(hot.result.value!, hot.ledgerSaved.value);
    expect(text).not.toContain('已记入台账');
    expect(text).toContain('没能记入台账');
    expect(hot.logs.value.some((line) => line.text.includes('台账写入失败：数据库只读'))).toBe(true);
  });

  it('台账正常写入时结果条才写「已记入台账」', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);

    await hot.start();

    expect(hot.ledgerSaved.value).toBe(true);
    expect(formatResultText(hot.result.value!, hot.ledgerSaved.value)).toBe('2/2 节点成功，已记入台账');
  });
});
