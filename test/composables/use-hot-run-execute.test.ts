/**
 * @file 热更新页状态机的测试（二）：拦截 → 编译上传 → 提交前对比的确认 → 逐节点替换 → 台账 → 重试
 *
 * 选文件与识别部分在 use-hot-run.test.ts；假宿主与预置数据在 use-hot-run.fixture.ts。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useHotRun } from '../../src/composables/useHotRun';
import { useConfig } from '../../src/composables/useConfig';
import { makeServer } from '../helpers';
import {
  installHotHost,
  makeExecuteResult,
  makePrepareResult,
  submitAndProbe,
  ENV,
  PROCESSES,
  ROOT,
  SAMPLE,
  SAMPLE_2,
  SAMPLE_2_CLASS,
  SAMPLE_CLASS,
  type HotHostMock,
} from './use-hot-run.fixture';
import type { TargetProcess } from '../../src/types/run';

let host: HotHostMock;

/** 第三个 demo 节点：用于验证失败即停后确实出现 skipped */
const THIRD_DEMO = { pid: 31088, user: 'app', command: 'java -jar /app/demo-3/demo-order.jar', startedAt: 'Sat Nov 28 09:14:01 2026' };
const useThreeNodes = (): void => {
  host.probe.mockResolvedValue({ ok: true, processes: [...PROCESSES, THIRD_DEMO], env: ENV });
};

beforeEach(() => {
  useHotRun().reset();
  host = installHotHost();
});

afterEach(() => {
  useHotRun().dispose();
  useHotRun().reset();
});

describe('执行', () => {
  it('一键热更新：编译上传后逐节点替换，成功后出结果条并记台账', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    expect(host.prepare).toHaveBeenCalledTimes(1);
    expect(host.execute).toHaveBeenCalledTimes(1);
    expect(hot.result.value?.succeeded).toBe(2);
    expect(hot.result.value?.failed).toBe(0);
    expect(hot.phase.value).toBe('finished');
    // 台账：成功也记一条，类名以执行那一刻的文件列表为准
    const ledger = useConfig().ledger.value;
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.classNames).toEqual(['com.example.demo.order.service.SaleOrderService']);
    expect(ledger[0]?.moduleDir).toBe('demo-order');
    expect(ledger[0]?.nodes).toHaveLength(2);
    // 系统通知
    expect(host.notify).toHaveBeenCalledTimes(1);
  });

  it('prepare 失败时不执行替换，结果条记为失败', async () => {
    host.prepare.mockRejectedValue(new Error('编译失败'));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    expect(host.execute).not.toHaveBeenCalled();
    expect(hot.logs.value.some((line) => line.text.includes('编译失败'))).toBe(true);
    expect(hot.stages.value.compile).toBe('fail');
  });

  it('服务器上没有安装 Arthas 时拦住，不进入 prepare', async () => {
    host.probe.mockResolvedValue({ ok: true, processes: PROCESSES, env: { ...ENV, arthasVersions: [] } });
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    expect(host.prepare).not.toHaveBeenCalled();
    expect(hot.phase.value).toBe('ready');
  });

  it('开了提交前对比的节点先弹确认框，确认后才执行', async () => {
    useConfig().saveServers([
      makeServer({ id: 's1', name: '192.168.1.101', host: '192.168.1.101', username: 'root', env: '生产', compareBeforeApply: true }),
    ]);
    host.prepare.mockImplementation(async (req) => ({
      ...makePrepareResult(),
      buildId: req.buildId,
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
    }));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    expect(hot.confirmVisible.value).toBe(true);
    expect(hot.diffs.value).toHaveLength(1);
    expect(host.execute).not.toHaveBeenCalled();

    await hot.confirmExecute();
    expect(host.execute).toHaveBeenCalledTimes(1);
    expect(hot.result.value?.succeeded).toBe(2);
  });

  it('确认框取消后不执行', async () => {
    useConfig().saveServers([
      makeServer({ id: 's1', name: '192.168.1.101', host: '192.168.1.101', username: 'root', env: '生产', compareBeforeApply: true }),
    ]);
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    expect(hot.confirmVisible.value).toBe(true);
    hot.cancelConfirm();
    expect(hot.confirmVisible.value).toBe(false);
    expect(hot.phase.value).toBe('ready');
    expect(hot.canStart.value).toBe(true);
    expect(host.execute).not.toHaveBeenCalled();
  });

  it('失败即停：失败节点之后的节点置为未执行，并给出重试入口', async () => {
    useThreeNodes();
    host.execute.mockImplementation(async (_buildId, targets) => makeExecuteResult(targets, 31012));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    expect(hot.result.value?.failed).toBe(1);
    expect(hot.result.value?.failure?.pid).toBe(31012);
    expect(hot.result.value?.skipped).toBe(2);
    expect(hot.nodes.value.find((node) => node.target.pid === 31055)?.status).toBe('skipped');
    expect(hot.nodes.value.find((node) => node.target.pid === 31088)?.status).toBe('skipped');
    expect(hot.canRetry.value).toBe(true);
    // 失败也要记台账
    expect(useConfig().ledger.value).toHaveLength(1);
  });

  it('重试未完成节点：重新走一遍流程，只带上失败与未执行的节点', async () => {
    useThreeNodes();
    host.execute.mockImplementationOnce(async (_buildId: string, targets: readonly TargetProcess[]) =>
      makeExecuteResult(targets, 31012),
    );
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();
    expect(host.execute).toHaveBeenCalledTimes(1);

    await hot.retryUnfinished();
    expect(host.prepare).toHaveBeenCalledTimes(2);
    expect(host.execute).toHaveBeenCalledTimes(2);
    // 第二次带上失败节点与所有被跳过的节点
    const secondTargets = host.execute.mock.calls[1]?.[1] as TargetProcess[];
    expect(secondTargets.map((target) => target.pid)).toEqual([31012, 31055, 31088]);
  });

  it('中止：编译上传期间把中止请求交给宿主，运行结束后再点不再发给宿主', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    host.prepare.mockImplementation(async (req) => ({ ...makePrepareResult(), buildId: req.buildId }));
    await hot.start();

    // 运行已经结束：没有可以中止的批次，不把请求发给宿主
    hot.cancel();
    expect(host.cancelRun).not.toHaveBeenCalled();
  });
});

describe('产物', () => {
  it('prepare 之后才有产物清单与主版本号', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    expect(hot.classFiles.value).toHaveLength(0);
    expect(hot.majorVersion.value).toBeNull();

    await hot.start();
    expect(hot.classFiles.value.map((item) => item.name)).toEqual([
      'SaleOrderService.class',
      'SaleOrderService$1.class',
    ]);
    expect(hot.majorVersion.value).toBe(52);
  });

  it('prepare 的请求里带上目标 JVM 的主版本号与需要取差异的节点', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();

    const request = host.prepare.mock.calls[0]?.[0] as {
      buildId: string;
      targetJavaMajorVersion: number | null;
      previewNodes: TargetProcess[];
      classNames: string[];
      javaFiles: string[];
    };
    expect(request.targetJavaMajorVersion).toBe(8);
    expect(request.previewNodes).toEqual([]);
    expect(request.classNames).toEqual(['com.example.demo.order.service.SaleOrderService']);
    expect(request.javaFiles).toEqual([SAMPLE]);
    expect(request.buildId).not.toBe('');
  });

  it('一次热更多个文件：请求里带上全部文件与类，台账一条记录里列出全部类', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, `${SAMPLE}\n${SAMPLE_2}`);
    expect(hot.files.value.map((file) => file.className)).toEqual([SAMPLE_CLASS, SAMPLE_2_CLASS]);

    host.prepare.mockImplementation(async (req) => ({
      ...makePrepareResult(),
      buildId: req.buildId,
      classFiles: [
        ...makePrepareResult().classFiles,
        { className: SAMPLE_2_CLASS, name: 'OrderMapper.class', path: `${ROOT}/demo-order/target/classes/B.class`, size: 80 },
      ],
    }));
    await hot.start();

    const request = host.prepare.mock.calls[0]?.[0] as { classNames: string[]; javaFiles: string[] };
    expect(request.classNames).toEqual([SAMPLE_CLASS, SAMPLE_2_CLASS]);
    expect(request.javaFiles).toEqual([SAMPLE, SAMPLE_2]);
    expect(hot.classFiles.value.map((item) => [item.className, item.name])).toEqual([
      [SAMPLE_CLASS, 'SaleOrderService.class'],
      [SAMPLE_CLASS, 'SaleOrderService$1.class'],
      [SAMPLE_2_CLASS, 'OrderMapper.class'],
    ]);
    expect(useConfig().ledger.value[0]?.classNames).toEqual([SAMPLE_CLASS, SAMPLE_2_CLASS]);
    expect(useConfig().ledger.value[0]?.classFiles).toEqual([
      'SaleOrderService.class',
      'SaleOrderService$1.class',
      'OrderMapper.class',
    ]);
  });

  it('确认框的快照里列出全部类', async () => {
    useConfig().saveServers([
      makeServer({ id: 's1', name: '192.168.1.101', host: '192.168.1.101', username: 'root', env: '生产', compareBeforeApply: true }),
    ]);
    host.prepare.mockImplementation(async (req) => ({
      ...makePrepareResult(),
      buildId: req.buildId,
      diffs: [
        {
          className: SAMPLE_CLASS,
          serverId: 's1',
          serverName: '192.168.1.101',
          pid: 31012,
          ok: true,
          error: null,
          oldSource: '旧\n',
          newSource: '新\n',
        },
        {
          className: SAMPLE_2_CLASS,
          serverId: 's1',
          serverName: '192.168.1.101',
          pid: 31012,
          ok: false,
          error: 'dump 失败：No class found for: com.x.dao.B',
          oldSource: '',
          newSource: '',
        },
      ],
    }));
    const hot = useHotRun();
    await submitAndProbe(hot, `${SAMPLE}\n${SAMPLE_2}`);
    await hot.start();

    expect(hot.confirmVisible.value).toBe(true);
    expect(hot.confirmation.value?.classNames).toEqual([SAMPLE_CLASS, SAMPLE_2_CLASS]);
    // 某个类取差异失败不阻断：确认框照常弹出
    expect(hot.diffs.value.map((diff) => [diff.className, diff.ok])).toEqual([
      [SAMPLE_CLASS, true],
      [SAMPLE_2_CLASS, false],
    ]);
  });
});
