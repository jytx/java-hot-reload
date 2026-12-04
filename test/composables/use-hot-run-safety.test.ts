/**
 * @file 热更新页状态机的安全回归测试：确认快照、执行互斥、异常结果、重复确认
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useHotRun } from '../../src/composables/useHotRun';
import { useConfig } from '../../src/composables/useConfig';
import { useToast } from '../../src/composables/useToast';
import { formatResultText } from '../../src/components/hot/hot-format';
import { makeServer } from '../helpers';
import {
  installHotHost,
  makePrepareResult,
  submitAndProbe,
  ENV,
  PROCESSES,
  ROOT,
  SAMPLE,
  type HotHostMock,
} from './use-hot-run.fixture';
import type { ExecuteResult, PrepareResult, TargetProcess } from '../../src/types/run';

let host: HotHostMock;

beforeEach(() => {
  useHotRun().reset();
  host = installHotHost();
});

afterEach(() => {
  useToast().hide();
  useHotRun().dispose();
  useHotRun().reset();
  vi.restoreAllMocks();
});

/** 可手动结束的 Promise，用来在 prepare/execute 中途插入操作 */
const deferred = <T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/** 开启提交前对比：prepare 之后会先弹确认框，再进入节点替换 */
const useProdServer = (): void => {
  useConfig().saveServers([
    makeServer({ id: 's1', name: '192.168.1.101', host: '192.168.1.101', username: 'root', env: '生产', compareBeforeApply: true }),
  ]);
};

/** 造带差异的 prepare 返回值 */
const preparedWithDiff = (buildId: string): PrepareResult => ({
  ...makePrepareResult(),
  buildId,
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

describe('生产确认快照与执行互斥', () => {
  it('确认框与实际执行共用 start 时的快照，中途改勾选不会少报节点', async () => {
    useProdServer();
    const preparing = deferred<PrepareResult>();
    host.prepare.mockReturnValue(preparing.promise);
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    const running = hot.start();

    // 点下去的这一刻页面就锁住（先按当前项目配置重新识别目标，再进 prepare）
    expect(hot.locked.value).toBe(true);
    // 即使绕开 UI 直接改勾选，确认快照仍必须保持 start 时的两个节点
    hot.nodes.value[1]!.selected = false;
    await vi.waitFor(() => expect(host.prepare).toHaveBeenCalledTimes(1));
    const request = host.prepare.mock.calls[0]?.[0] as { buildId: string };
    preparing.resolve(preparedWithDiff(request.buildId));
    await running;

    expect(hot.confirmation.value?.targets).toHaveLength(2);
    expect(hot.confirmation.value?.servers).toHaveLength(1);
    expect(hot.confirmation.value?.classCount).toBe(2);
    await hot.confirmExecute();
    const executed = host.execute.mock.calls[0]?.[1] as TargetProcess[];
    expect(executed).toHaveLength(2);
  });

  it('编译期间换文件、重新探测、改勾选都被拒绝，不会发起第二个批次', async () => {
    const preparing = deferred<PrepareResult>();
    host.prepare.mockReturnValue(preparing.promise);
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    const running = hot.start();
    const other = `${ROOT}/demo-order/src/main/java/com/example/demo/order/service/OtherService.java`;

    await hot.submit(other);
    await hot.reprobe();
    hot.toggleNode('s1', 31012);
    // 编译期间换文件被拒：文件列表还是原来那一个
    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE]);
    expect(host.probe).toHaveBeenCalledTimes(1);
    expect(hot.nodes.value[0]?.selected).toBe(true);
    await vi.waitFor(() => expect(host.prepare).toHaveBeenCalledTimes(1));
    expect(hot.phase.value).toBe('preparing');

    const request = host.prepare.mock.calls[0]?.[0] as { buildId: string };
    preparing.resolve({ ...makePrepareResult(), buildId: request.buildId });
    await running;
    expect(host.prepare).toHaveBeenCalledTimes(1);
    expect(host.execute).toHaveBeenCalledTimes(1);
  });

  it('取消生产确认后恢复 ready，一键热更新重新可用', async () => {
    useProdServer();
    host.prepare.mockImplementation(async (req: { buildId: string }) => preparedWithDiff(req.buildId));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    hot.cancelConfirm();
    expect(hot.confirmVisible.value).toBe(false);
    expect(hot.phase.value).toBe('ready');
    expect(hot.canStart.value).toBe(true);
    expect(host.execute).not.toHaveBeenCalled();
    expect(useToast().visible.value).toBe(true);

    // 再次开始前必须清掉「已取消确认」的旧提示，不能与后续执行结果并存
    await hot.start();
    expect(useToast().visible.value).toBe(false);
  });

  it('快速点两次确认只会调用一次 execute', async () => {
    useProdServer();
    host.prepare.mockImplementation(async (req: { buildId: string }) => preparedWithDiff(req.buildId));
    const executing = deferred<ExecuteResult>();
    host.execute.mockReturnValue(executing.promise);
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    const first = hot.confirmExecute();
    const second = hot.confirmExecute();
    expect(host.execute).toHaveBeenCalledTimes(1);
    executing.resolve({ nodes: [], cancelled: false });
    await Promise.all([first, second]);
    expect(hot.result.value?.error).toBeNull();
  });
});

describe('失败阶段与结果条', () => {
  it('prepare 上传失败时上传阶段标失败，并显示失败结果条', async () => {
    host.prepare.mockRejectedValue(new Error('上传失败：连接中断'));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    expect(hot.stages.value).toEqual({ compile: 'done', upload: 'fail', hash: 'idle', replace: 'idle' });
    expect(hot.result.value?.error).toContain('上传失败');
    expect(formatResultText(hot.result.value!, true)).toContain('本次热更新失败');
  });

  it('prepare class 版本校验失败时不误标成编译失败', async () => {
    host.prepare.mockRejectedValue(new Error('编译产物的 class 主版本号 61 高于目标 JVM'));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    expect(hot.stages.value).toEqual({ compile: 'done', upload: 'idle', hash: 'idle', replace: 'idle' });
    expect(hot.result.value?.error).toContain('class 主版本号');
  });

  it('execute 整体抛异常时给出失败结果、记台账并允许重试', async () => {
    host.execute.mockRejectedValue(new Error('宿主链路炸了'));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    expect(hot.result.value?.error).toBe('宿主链路炸了');
    expect(hot.stages.value.replace).toBe('fail');
    expect(hot.logs.value.some((line) => line.text === '宿主链路炸了')).toBe(true);
    expect(useConfig().ledger.value).toHaveLength(1);
    expect(hot.canRetry.value).toBe(true);
  });

  it('上传部分失败后 execute 不会把上传阶段重新标成成功', async () => {
    host.prepare.mockImplementation(async (req: { buildId: string }) => ({
      ...makePrepareResult(),
      buildId: req.buildId,
      failedServers: [{ serverId: 's1', error: '连接中断' }],
    }));
    host.execute.mockImplementation(async (_buildId: string, targets: readonly TargetProcess[]): Promise<ExecuteResult> => ({
      nodes: targets.map((target) => ({
        process: target,
        status: 'skipped',
        classLoaderHash: null,
        message: '该服务器上传失败，已跳过',
      })),
      cancelled: false,
    }));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    expect(hot.stages.value.upload).toBe('fail');
    expect(hot.stages.value.compile).toBe('done');
    expect(hot.result.value?.skipped).toBe(2);
  });
});

describe('前置拦截与低风险修复', () => {
  it('boot jar 不存在时在 prepare 前拦住', async () => {
    host.probe.mockResolvedValue({ ok: true, processes: PROCESSES, env: { ...ENV, bootJarExists: false } });
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    expect(host.prepare).not.toHaveBeenCalled();
    expect(hot.phase.value).toBe('ready');
  });

  it('重新探测会清掉上一轮结果，节点回到待执行', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();
    expect(hot.result.value).not.toBeNull();

    await hot.reprobe();
    expect(hot.result.value).toBeNull();
    expect(hot.nodes.value.every((node) => node.status === 'pending')).toBe(true);
    expect(hot.stages.value).toEqual({ compile: 'idle', upload: 'idle', hash: 'idle', replace: 'idle' });
  });

  it('台账耗时包含 prepare 与 execute，而不只是替换阶段', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    host.prepare.mockImplementation(async (req: { buildId: string }) => {
      now += 1_200;
      return { ...makePrepareResult(), buildId: req.buildId };
    });
    host.execute.mockImplementation(async (_buildId: string, targets: readonly TargetProcess[]) => {
      now += 800;
      return { nodes: targets.map((target) => ({ process: target, status: 'ok', classLoaderHash: 'h', message: 'ok' })), cancelled: false };
    });

    await hot.start();
    expect(useConfig().ledger.value[0]?.durationMs).toBe(2_000);
  });
});
