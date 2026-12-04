/**
 * @file hot-client 测试：preload 能力封装的参数转发、宿主缺失时的行为、事件订阅、utools 直通
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostApi, HostServices } from '../../src/types/host';
import type { DownloadEvent, RunLogEvent, RunNodeEvent } from '../../src/types/run';
import { makePrepareRequest, makeServer, makeTargetProcess } from '../helpers';
import {
  isHostAvailable,
  readClipboard,
  fileExists,
  probe,
  testConnection,
  scanModules,
  prepare,
  execute,
  cancelRun,
  listArthasVersions,
  downloadArthas,
  listLocalPackages,
  pushArthas,
  openDataDir,
  onRunLog,
  onRunNode,
  onDownloadProgress,
  pickFiles,
  pickDirectory,
  getPathForFile,
  setExpendHeight,
  notify,
  copyText,
  openPath,
} from '../../src/services/hot-client';

/** 按契约逐个方法造出 vi.fn：能记录调用参数，返回值类型与 HostServices 保持一致 */
const makeFakeServices = (): HostServices => ({
  readClipboard: vi.fn(() => 'clip-text'),
  fileExists: vi.fn().mockResolvedValue(true),
  readTextFile: vi.fn().mockResolvedValue('package a;'),
  probe: vi.fn().mockResolvedValue({ ok: false, error: '尚未实现' }),
  testConnection: vi.fn().mockResolvedValue({ ok: true }),
  scanModules: vi.fn().mockResolvedValue({ moduleDirs: ['demo-order'] }),
  prepare: vi.fn().mockRejectedValue(new Error('尚未实现')),
  execute: vi.fn().mockResolvedValue({ nodes: [], cancelled: false }),
  cancelRun: vi.fn(),
  discardRun: vi.fn(),
  listArthasVersions: vi.fn().mockResolvedValue({ ok: true, versions: ['3.7.3'], error: null }),
  downloadArthas: vi.fn().mockResolvedValue({ ok: true, path: '/data/a.zip', error: null }),
  listLocalPackages: vi.fn().mockResolvedValue([]),
  pushArthas: vi.fn().mockResolvedValue([]),
  openDataDir: vi.fn(),
});

/** 造出带 vi.fn 的 utools 假宿主（只含 hot-client 直通用到的那几项）；picked 是选择框的返回值，undefined 表示用户取消 */
const makeFakeUtools = (picked: string[] | undefined): HostApi => ({
  dbStorage: {
    getItem: (): null => null,
    setItem: (): void => {},
    removeItem: (): void => {},
  },
  showOpenDialog: vi.fn(() => picked),
  getPathForFile: vi.fn(() => '/a/B.java'),
  setExpendHeight: vi.fn(),
  showNotification: vi.fn(),
  copyText: vi.fn(() => true),
  shellOpenPath: vi.fn(() => ({ success: true })),
});

/** 构造一个合法的 PrepareRequest（测试环境，没有需要取差异的节点）；复用 test/helpers 里的那一份 */

/** 本用例的假 preload 能力表（每个用例开始时重新造一份） */
let fake: HostServices;

beforeEach(() => {
  fake = makeFakeServices();
  window.services = fake;
  window.utools = undefined;
});

describe('isHostAvailable', () => {
  it('有 window.services 时为 true，没有时为 false', () => {
    expect(isHostAvailable()).toBe(true);
    delete window.services;
    expect(isHostAvailable()).toBe(false);
  });
});

describe('宿主不可用时的行为', () => {
  it('异步封装以「宿主环境不可用」拒绝', async () => {
    delete window.services;
    const server = makeServer({});
    await expect(fileExists('/a')).rejects.toThrow('宿主环境不可用');
    await expect(probe(server)).rejects.toThrow('宿主环境不可用');
    await expect(testConnection(server)).rejects.toThrow('宿主环境不可用');
    await expect(scanModules('/a')).rejects.toThrow('宿主环境不可用');
    await expect(prepare(makePrepareRequest())).rejects.toThrow('宿主环境不可用');
    await expect(execute('b1', [])).rejects.toThrow('宿主环境不可用');
    await expect(listArthasVersions(null)).rejects.toThrow('宿主环境不可用');
    await expect(downloadArthas('3.7.3', 'aliyun', null)).rejects.toThrow('宿主环境不可用');
    await expect(listLocalPackages()).rejects.toThrow('宿主环境不可用');
    await expect(pushArthas('3.7.3', [])).rejects.toThrow('宿主环境不可用');
  });

  it('同步封装安全无操作：返回空值，不抛错', () => {
    delete window.services;
    expect(readClipboard()).toBe('');
    expect(() => cancelRun('b1')).not.toThrow();
    expect(() => openDataDir()).not.toThrow();
    expect(pickFiles('标题', '', [])).toEqual([]);
    expect(pickDirectory('标题', '')).toEqual([]);
    expect(getPathForFile(new File([''], 'B.java'))).toBe('');
    expect(openPath('/a')).toEqual({ success: false, error: '宿主环境不可用' });
    expect(() => setExpendHeight(660)).not.toThrow();
    expect(() => notify('完成')).not.toThrow();
    expect(() => copyText('text')).not.toThrow();
  });
});

describe('参数转发', () => {
  it('每个封装把参数原样转给契约里对应的方法，并原样返回结果', async () => {
    const server = makeServer({});
    const targets = [makeTargetProcess({})];

    expect(readClipboard()).toBe('clip-text');
    expect(fake.readClipboard).toHaveBeenCalledTimes(1);

    await expect(fileExists('/a/B.java')).resolves.toBe(true);
    expect(fake.fileExists).toHaveBeenCalledWith('/a/B.java');

    await probe(server);
    expect(fake.probe).toHaveBeenCalledWith(server);

    await testConnection(server);
    expect(fake.testConnection).toHaveBeenCalledWith(server);

    await expect(scanModules('/code/demo')).resolves.toEqual({ moduleDirs: ['demo-order'] });
    expect(fake.scanModules).toHaveBeenCalledWith('/code/demo');

    const request = makePrepareRequest();
    await expect(prepare(request)).rejects.toThrow('尚未实现');
    expect(fake.prepare).toHaveBeenCalledWith(request);

    await expect(execute('build-1', targets)).resolves.toEqual({ nodes: [], cancelled: false });
    expect(fake.execute).toHaveBeenCalledWith('build-1', targets);

    cancelRun('build-1');
    expect(fake.cancelRun).toHaveBeenCalledWith('build-1');

    await expect(listArthasVersions('http://127.0.0.1:7890')).resolves.toEqual({
      ok: true,
      versions: ['3.7.3'],
      error: null,
    });
    expect(fake.listArthasVersions).toHaveBeenCalledWith('http://127.0.0.1:7890');

    await expect(downloadArthas('3.7.3', 'github', null)).resolves.toEqual({
      ok: true,
      path: '/data/a.zip',
      error: null,
    });
    expect(fake.downloadArthas).toHaveBeenCalledWith('3.7.3', 'github', null);

    await expect(listLocalPackages()).resolves.toEqual([]);
    expect(fake.listLocalPackages).toHaveBeenCalledTimes(1);

    await pushArthas('3.7.3', [server]);
    expect(fake.pushArthas).toHaveBeenCalledWith('3.7.3', [server]);

    openDataDir();
    expect(fake.openDataDir).toHaveBeenCalledTimes(1);
  });
});

describe('事件订阅', () => {
  /** 派发一个 CustomEvent 到 document（与 preload 的 event-bridge 同样的方式） */
  const dispatch = (name: string, detail: unknown): void => {
    document.dispatchEvent(new CustomEvent(name, { detail }));
  };

  it('onRunLog 收到 hr:log 的 detail，取消后不再收到', () => {
    const seen: RunLogEvent[] = [];
    const off = onRunLog((event) => seen.push(event));
    const first: RunLogEvent = { buildId: 'b1', line: { time: 1, level: 'info', text: '开始编译' } };
    const second: RunLogEvent = { buildId: 'b1', line: { time: 2, level: 'ok', text: '完成' } };
    dispatch('hr:log', first);
    off();
    dispatch('hr:log', second);
    expect(seen).toEqual([first]);
  });

  it('onRunNode 收到 hr:node 的 detail', () => {
    const seen: RunNodeEvent[] = [];
    const off = onRunNode((event) => seen.push(event));
    const event: RunNodeEvent = {
      buildId: 'b1',
      node: { process: makeTargetProcess({}), status: 'running', classLoaderHash: null, message: '' },
    };
    dispatch('hr:node', event);
    off();
    expect(seen).toEqual([event]);
  });

  it('onDownloadProgress 收到 hr:download 的 detail', () => {
    const seen: DownloadEvent[] = [];
    const off = onDownloadProgress((event) => seen.push(event));
    const event: DownloadEvent = {
      version: '3.7.3',
      received: 10,
      total: 100,
      done: false,
      error: null,
      stage: 'push',
      serverId: 's1',
      serverName: '192.168.1.103',
      mirror: null,
    };
    dispatch('hr:download', event);
    off();
    expect(seen).toEqual([event]);
  });

  it('三种事件互不串台', () => {
    const logs: RunLogEvent[] = [];
    const nodes: RunNodeEvent[] = [];
    const downloads: DownloadEvent[] = [];
    const offLog = onRunLog((event) => logs.push(event));
    const offNode = onRunNode((event) => nodes.push(event));
    const offDownload = onDownloadProgress((event) => downloads.push(event));
    dispatch('hr:log', { buildId: 'b1', line: { time: 1, level: 'info', text: 'x' } });
    offLog();
    offNode();
    offDownload();
    expect(logs).toHaveLength(1);
    expect(nodes).toHaveLength(0);
    expect(downloads).toHaveLength(0);
  });
});

describe('utools 直通', () => {
  it('pickFiles：标题、初始目录、类型过滤原样传入，固定为选文件且可多选', () => {
    window.utools = makeFakeUtools(['/a/B.java']);
    const filters = [{ name: 'Java 源文件', extensions: ['java'] }];
    expect(pickFiles('选择 Java 文件', '/a', filters)).toEqual(['/a/B.java']);
    expect(window.utools.showOpenDialog).toHaveBeenCalledWith({
      title: '选择 Java 文件',
      defaultPath: '/a',
      properties: ['openFile', 'multiSelections'],
      filters,
    });
  });

  it('pickDirectory：固定为选目录', () => {
    window.utools = makeFakeUtools(['/code/demo']);
    expect(pickDirectory('选择工程根目录', '/code')).toEqual(['/code/demo']);
    expect(window.utools.showOpenDialog).toHaveBeenCalledWith({
      title: '选择工程根目录',
      defaultPath: '/code',
      properties: ['openDirectory'],
    });
  });

  it('用户取消（返回 undefined）时得到空数组', () => {
    window.utools = makeFakeUtools(undefined);
    expect(pickFiles('标题', '', [])).toEqual([]);
    expect(pickDirectory('标题', '')).toEqual([]);
  });

  it('getPathForFile / setExpendHeight / notify / copyText / openPath 转给对应的宿主 API', () => {
    window.utools = makeFakeUtools([]);
    const file = new File([''], 'B.java');
    expect(getPathForFile(file)).toBe('/a/B.java');
    expect(window.utools.getPathForFile).toHaveBeenCalledWith(file);
    setExpendHeight(660);
    expect(window.utools.setExpendHeight).toHaveBeenCalledWith(660);
    notify('热更新完成');
    expect(window.utools.showNotification).toHaveBeenCalledWith('热更新完成');
    copyText('text');
    expect(window.utools.copyText).toHaveBeenCalledWith('text');
    expect(openPath('/data/arthas')).toEqual({ success: true });
    expect(window.utools.shellOpenPath).toHaveBeenCalledWith('/data/arthas');
  });
});
