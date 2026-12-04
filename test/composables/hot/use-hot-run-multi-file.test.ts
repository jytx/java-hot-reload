/**
 * @file 热更新页一次选多个文件的状态机测试：追加、去重、同模块、移除、多选对话框、执行前重新识别
 *
 * 合并规则本身（纯函数）在 file-merge.test.ts；这里测的是状态机把它们串起来之后的行为。
 * 假宿主与预置数据在 ../use-hot-run.fixture.ts。
 */
import { describe, expect, it } from 'vitest';
import { useHotRun } from '../../../src/composables/useHotRun';
import { useConfig } from '../../../src/composables/useConfig';
import { useToast } from '../../../src/composables/useToast';
import { SAMPLE, SAMPLE_2, SAMPLE_2_CLASS, SAMPLE_CLASS, SAMPLE_OTHER_MODULE, type HotHostMock } from '../use-hot-run.fixture';
import { useHotTestContext } from './hot-test-context';

const ctx = useHotTestContext();

/** 让文件选择框与拖放返回给定的路径：对话框多选一次给全，拖放一次给一个 */
const stubPlatform = (picked: string[]): HotHostMock => {
  const host = ctx.host();
  let dropped = 0;
  window.utools = {
    ...host.utools,
    showOpenDialog: (): string[] => [...picked],
    getPathForFile: (): string => picked[dropped++] ?? '',
  };
  return host;
};

describe('一次选多个文件', () => {
  it('粘贴多行路径：全部加入列表并认出各自的类，勾选服务器后只探测一次', async () => {
    const hot = useHotRun();
    await hot.submit(`${SAMPLE}\n${SAMPLE_2}`);
    // 选文件不连服务器；勾选之后才探测
    expect(ctx.host().probe).not.toHaveBeenCalled();

    await hot.selectAll();

    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE, SAMPLE_2]);
    expect(hot.classNames.value).toEqual([SAMPLE_CLASS, SAMPLE_2_CLASS]);
    expect(hot.fileError.value).toBe('');
    expect(hot.project.value?.name).toBe('DemoProject');
    expect(ctx.host().probe).toHaveBeenCalledTimes(1);
    expect(hot.nodes.value).toHaveLength(2);
  });

  it('粘贴是追加：再粘一个文件加到列表后面，不替换已有的', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    await hot.submit(SAMPLE_2);

    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE, SAMPLE_2]);
  });

  it('已经在列表里的文件跳过，并用轻提示说明', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    await hot.submit(SAMPLE);

    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE]);
    expect(useToast().message.value).toContain('已经在列表里');
  });

  it('不同模块的文件不能一起热更：拒绝并用轻提示说明原因，原有选择与节点不变', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    await hot.selectAll();
    const nodesBefore = hot.nodes.value.length;

    await hot.submit(SAMPLE_OTHER_MODULE);

    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE]);
    expect(hot.fileError.value).toBe('');
    expect(useToast().message.value).toContain('一次只能热更同一个模块的文件');
    expect(hot.nodes.value).toHaveLength(nodesBefore);
  });

  it('一批里有合法的也有不合法的：合法的加入，不合法的原因用轻提示说出来', async () => {
    const hot = useHotRun();
    await hot.submit(`${SAMPLE}\n/other/place/A.java`);

    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE]);
    expect(hot.fileError.value).toBe('');
    expect(useToast().message.value).toContain('1 个文件没有加入');
    expect(useToast().message.value).toContain('项目');
  });

  it('追加的文件在磁盘上不存在：不加入列表，轻提示说明；列表空着时显示红字', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    ctx.host().fileExists.mockImplementation(async (path: string) => path === SAMPLE_2 ? false : true);

    await hot.submit(SAMPLE_2);
    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE]);
    expect(useToast().message.value).toContain('文件不存在');
    expect(hot.fileError.value).toBe('');

    // 列表空着时红字就够了，不再弹轻提示
    await hot.removeFile(SAMPLE);
    await hot.submit(SAMPLE_2);
    expect(hot.files.value).toEqual([]);
    expect(hot.fileError.value).toContain('文件不存在');
  });

  it('移除一个文件：其余保留、归属不变；移除最后一个回到未选状态并清掉「上次选择」', async () => {
    const hot = useHotRun();
    await hot.submit(`${SAMPLE}\n${SAMPLE_2}`);
    expect(useConfig().lastFiles.value).toEqual([SAMPLE, SAMPLE_2]);

    await hot.removeFile(SAMPLE);
    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE_2]);
    expect(hot.project.value?.name).toBe('DemoProject');
    expect(hot.module.value?.moduleDir).toBe('demo-order');
    expect(hot.hasFile.value).toBe(true);
    expect(useConfig().lastFiles.value).toEqual([SAMPLE_2]);

    await hot.removeFile(SAMPLE_2);
    expect(hot.files.value).toEqual([]);
    expect(hot.hasFile.value).toBe(false);
    expect(hot.project.value).toBeNull();
    expect(hot.module.value).toBeNull();
    expect(useConfig().lastFiles.value).toEqual([]);
  });

  it('对话框多选：选中的全部追加进列表', async () => {
    stubPlatform([SAMPLE, SAMPLE_2]);
    const hot = useHotRun();

    await hot.pick();

    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE, SAMPLE_2]);
  });

  it('拖入多个文件：逐个取真实路径后追加；取不到路径的文件被跳过', async () => {
    stubPlatform([SAMPLE_2]);
    const hot = useHotRun();
    await hot.submit(SAMPLE);

    // 拖了两个文件，宿主只给得出第一个的路径
    await hot.drop([
      new File([''], 'OrderMapper.java', { type: 'text/plain' }),
      new File([''], 'Nope.java', { type: 'text/plain' }),
    ]);

    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE, SAMPLE_2]);
    expect(useToast().message.value).toContain('取不到真实路径');
  });

  it('剪贴板里是多行路径时整体切换到这几个文件（不是追加）', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE_OTHER_MODULE);
    const both = `${SAMPLE}\n${SAMPLE_2}`;
    ctx.host().readClipboard.mockReturnValue(both);

    await hot.init();

    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE, SAMPLE_2]);
  });

  it('进入插件时恢复上次选择的多个文件；其中有的被删了就什么都不填', async () => {
    useConfig().saveLastFiles([SAMPLE, SAMPLE_2]);
    const hot = useHotRun();
    await hot.init();
    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE, SAMPLE_2]);

    useHotRun().reset();
    ctx.host().fileExists.mockResolvedValue(false);
    await useHotRun().init();
    expect(useHotRun().files.value).toEqual([]);
    expect(useHotRun().fileError.value).toBe('');
  });
});

describe('执行前重新识别多个文件', () => {
  it('其中一个文件被删了：整个选择不能执行，红字点名那个文件', async () => {
    const hot = useHotRun();
    await hot.submit(`${SAMPLE}\n${SAMPLE_2}`);
    ctx.host().fileExists.mockImplementation(async (path: string) => path !== SAMPLE_2);

    await hot.start();

    expect(ctx.host().prepare).not.toHaveBeenCalled();
    expect(hot.fileError.value).toContain('文件不存在');
    expect(hot.fileError.value).toContain(SAMPLE_2);
    expect(hot.nodes.value).toHaveLength(0);
    expect(hot.canStart.value).toBe(false);
  });

  it('项目配置都没变时直接带着全部文件执行，不多探测一次', async () => {
    const hot = useHotRun();
    await hot.submit(`${SAMPLE}\n${SAMPLE_2}`);
    await hot.selectAll();
    const probesBefore = ctx.host().probe.mock.calls.length;

    await hot.start();

    expect(ctx.host().probe.mock.calls.length).toBe(probesBefore);
    expect(hot.result.value?.succeeded).toBe(2);
    expect(useConfig().ledger.value[0]?.classNames).toEqual([SAMPLE_CLASS, SAMPLE_2_CLASS]);
  });
});
