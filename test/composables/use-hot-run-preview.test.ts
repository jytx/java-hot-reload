/**
 * @file 「代码差异」这条路径的测试：编译上传 → 取差异 → 只读预览框，不替换任何 class
 *
 * 与完整热更（use-hot-run-execute.test.ts）分开：这个动作走到取差异就收场，
 * 既不进生产确认框，也不执行节点替换，更不记台账。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useHotRun } from '../../src/composables/useHotRun';
import { useConfig } from '../../src/composables/useConfig';
import {
  installHotHost,
  makePrepareResult,
  submitAndProbe,
  SAMPLE,
  SAMPLE_CLASS,
  type HotHostMock,
} from './use-hot-run.fixture';

let host: HotHostMock;

/** 一条差异源：服务器当前版本与本地新版本各一段 */
const makeDiff = () => ({
  className: SAMPLE_CLASS,
  serverId: 's1',
  serverName: '192.168.1.101',
  pid: 31012,
  ok: true,
  error: null,
  oldSource: 'public class A {\n    int old;\n}\n',
  newSource: 'public class A {\n    int fresh;\n}\n',
});

beforeEach(() => {
  useHotRun().reset();
  host = installHotHost();
  host.prepare.mockImplementation(async (req: { buildId: string }) => ({
    ...makePrepareResult(),
    buildId: req.buildId,
    diffs: [makeDiff()],
  }));
});

afterEach(() => {
  useHotRun().dispose();
  useHotRun().reset();
});

describe('代码差异', () => {
  it('走编译上传与取差异，弹出只读预览框；不替换任何 class，也不记台账', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.previewDiff();

    expect(host.prepare).toHaveBeenCalledTimes(1);
    expect(host.execute).not.toHaveBeenCalled();
    expect(hot.diffPreviewVisible.value).toBe(true);
    expect(hot.diffs.value).toHaveLength(1);
    expect(hot.diffs.value[0]?.oldSource).toContain('int old;');
    expect(hot.diffs.value[0]?.newSource).toContain('int fresh;');
    // 没有结果条（这不是一次执行），也没有台账
    expect(hot.result.value).toBeNull();
    expect(useConfig().ledger.value).toHaveLength(0);
    expect(host.notify).not.toHaveBeenCalled();
  });

  it('取完差异就收场：批次登记被清掉，不留在宿主里', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.previewDiff();

    expect(host.discardRun).toHaveBeenCalledTimes(1);
    expect(host.discardRun).toHaveBeenCalledWith(expect.any(String));
  });

  it('流水线停在「解析 Hash」完成，「热替换」没有开始', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.previewDiff();

    expect(hot.stages.value.compile).toBe('done');
    expect(hot.stages.value.upload).toBe('done');
    expect(hot.stages.value.hash).toBe('done');
    expect(hot.stages.value.replace).toBe('idle');
    // 回到就绪状态，可以再点别的动作
    expect(hot.phase.value).toBe('ready');
  });

  it('关闭预览框后差异仍在页面上，可以再点一次「代码差异」重新取', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.previewDiff();

    hot.closeDiffPreview();
    expect(hot.diffPreviewVisible.value).toBe(false);
    expect(hot.diffs.value).toHaveLength(1);

    await hot.previewDiff();
    expect(host.prepare).toHaveBeenCalledTimes(2);
    expect(host.discardRun).toHaveBeenCalledTimes(2);
  });

  it('测试环境的服务器也取差异（预览不限于生产环境）', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.previewDiff();

    const request = host.prepare.mock.calls[0]?.[0] as { previewNodes: { serverId: string }[] };
    expect(request.previewNodes).toHaveLength(1);
    expect(request.previewNodes[0]?.serverId).toBe('s1');
  });

  it('取差异失败时按失败收场，不记台账，也不弹预览框', async () => {
    host.prepare.mockRejectedValue(new Error('上传失败'));
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    await hot.previewDiff();

    expect(host.execute).not.toHaveBeenCalled();
    expect(hot.diffPreviewVisible.value).toBe(false);
    expect(hot.logs.value.some((line) => line.text.includes('上传失败'))).toBe(true);
    expect(useConfig().ledger.value).toHaveLength(0);
    // 通知说的是「代码差异」而不是「热更新」
    expect(host.notify).toHaveBeenCalledTimes(1);
    expect(host.notify.mock.calls[0]?.[0]).toContain('代码差异');
  });

  it('没有勾选节点时按钮不可用，不进入 prepare', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    for (const node of hot.nodes.value) node.selected = false;

    expect(hot.canPreview.value).toBe(false);
    await hot.previewDiff();
    expect(host.prepare).not.toHaveBeenCalled();
  });
});
