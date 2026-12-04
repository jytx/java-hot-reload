/**
 * @file 热更新页状态机的测试（一）：选文件 → 识别项目与模块 → 探测目标节点 → 节点勾选
 *
 * 执行与台账部分在 use-hot-run-execute.test.ts；假宿主与预置数据在 use-hot-run.fixture.ts。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useHotRun } from '../../src/composables/useHotRun';
import { useConfig } from '../../src/composables/useConfig';
import { makeProject } from '../helpers';
import { installHotHost, ROOT, SAMPLE, type HotHostMock } from './use-hot-run.fixture';

let host: HotHostMock;

beforeEach(() => {
  useHotRun().reset();
  host = installHotHost();
});

afterEach(() => {
  useHotRun().dispose();
  useHotRun().reset();
});

describe('选文件与识别', () => {
  it('选好文件后自动认出项目、模块与类，并列出绑定的服务器（不连接服务器）', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);

    expect(hot.fileError.value).toBe('');
    expect(hot.project.value?.name).toBe('DemoProject');
    expect(hot.module.value?.moduleDir).toBe('demo-order');
    expect(hot.classNames.value).toEqual(['com.example.demo.order.service.SaleOrderService']);
    // 服务器是本地配置，直接列出来；探测要等用户勾选
    expect(hot.boundServers.value.map((server) => server.id)).toEqual(['s1']);
    expect(host.probe).not.toHaveBeenCalled();
    expect(hot.nodes.value).toHaveLength(0);
  });

  it('勾选服务器后才探测：探到的节点默认全选', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    expect(host.probe).not.toHaveBeenCalled();

    await hot.selectAll();

    expect(host.probe).toHaveBeenCalledTimes(1);
    expect(hot.selectedServerIds.value).toEqual(['s1']);
    expect(hot.nodes.value.map((node) => node.target.pid)).toEqual([31012, 31055]);
    expect(hot.nodes.value.every((node) => node.selected)).toBe(true);
    expect(hot.selectionText.value).toBe('1 台服务器，2 个节点');
  });

  it('不是 .java 文件时给出红字提示，不继续识别', async () => {
    const hot = useHotRun();
    await hot.submit('/Users/dev/code/demo-project/demo-order/README.md');

    expect(hot.fileError.value).toContain('不是 .java 文件');
    expect(hot.project.value).toBeNull();
    expect(hot.nodes.value).toHaveLength(0);
  });

  it('文件不存在时给出红字提示', async () => {
    host.fileExists.mockResolvedValue(false);
    const hot = useHotRun();
    await hot.submit(SAMPLE);

    expect(hot.fileError.value).toContain('文件不存在');
    expect(hot.project.value).toBeNull();
  });

  it('文件不在任何项目的工程根目录下时提示去项目页添加', async () => {
    const hot = useHotRun();
    await hot.submit('/other/place/A.java');

    expect(hot.fileError.value).toContain('项目');
    expect(hot.project.value).toBeNull();
  });

  it('模块没有绑定到项目时提示去项目页配置', async () => {
    useConfig().saveProjects([
      makeProject({ id: 'p1', name: 'DemoProject', rootPath: ROOT, modules: [] }),
    ]);
    const hot = useHotRun();
    await hot.submit(SAMPLE);

    expect(hot.project.value?.name).toBe('DemoProject');
    expect(hot.module.value).toBeNull();
    expect(hot.moduleNotice.value).toContain('项目');
    expect(hot.nodes.value).toHaveLength(0);
  });

  it('进入插件时剪贴板里是存在的 .java 路径就自动填入', async () => {
    host.readClipboard.mockReturnValue(SAMPLE);
    const hot = useHotRun();
    await hot.init();

    expect(host.readClipboard).toHaveBeenCalled();
    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE]);
    expect(hot.project.value?.name).toBe('DemoProject');
  });

  it('再次进入时重读剪贴板，复制了新路径就切换到新文件', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    const other = `${ROOT}/demo-order/src/main/java/com/example/demo/order/service/OtherService.java`;
    host.readClipboard.mockReturnValue(other);
    await hot.init();

    expect(host.readClipboard).toHaveBeenCalled();
    // 切换是替换整个列表：原来的 SAMPLE 不在了
    expect(hot.files.value.map((file) => file.path)).toEqual([other]);
  });

  it('剪贴板里没有可用路径时，恢复上次选择的文件', async () => {
    useConfig().saveLastFiles([SAMPLE]);
    const hot = useHotRun();
    await hot.init();

    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE]);
    expect(hot.project.value?.name).toBe('DemoProject');
  });

  it('拖进来的文件取真实路径后按同一套流程处理', async () => {
    // 拖放的路径由宿主平台 API 给（window.utools.getPathForFile），不在 window.services 里
    window.utools = { ...host.utools, getPathForFile: (): string => SAMPLE };
    const hot = useHotRun();
    const file = new File([''], 'SaleOrderService.java', { type: 'text/plain' });
    await hot.drop([file]);

    expect(hot.files.value.map((item) => item.path)).toEqual([SAMPLE]);
    expect(hot.boundServers.value.map((server) => server.id)).toEqual(['s1']);
    // 拖进来也不会自动连服务器
    expect(host.probe).not.toHaveBeenCalled();
  });
});

describe('节点勾选', () => {
  it('全选 / 全不选针对服务器：全选会逐台探测，全不选把机器排除在外', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);

    await hot.selectAll();
    expect(hot.selectedNodes.value).toHaveLength(2);

    hot.selectNone();
    expect(hot.selectedNodes.value).toHaveLength(0);
    expect(hot.selectedServerIds.value).toEqual([]);
  });

  it('点服务器的勾选框：勾上就探测它，取消就把它排除在外', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);

    await hot.toggleServer('s1');
    expect(host.probe).toHaveBeenCalledTimes(1);
    expect(hot.selectedServerIds.value).toEqual(['s1']);
    expect(hot.selectedNodes.value).toHaveLength(2);

    await hot.toggleServer('s1');
    expect(hot.selectedServerIds.value).toEqual([]);
    expect(hot.selectedNodes.value).toHaveLength(0);
  });

  it('点单个节点的勾选框，只影响那一个节点', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    await hot.selectAll();

    hot.toggleNode('s1', 31012);
    expect(hot.selectedNodes.value.map((node) => node.target.pid)).toEqual([31055]);
  });
});
