/**
 * @file 假宿主入口测试：window.services 的全部能力、window.utools、预置数据落库（实施约定 §6）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MOCK_OPTIONS } from '../../src/dev/mock-config';
import { installMockHost, installMockHostFromUrl, type MockHost } from '../../src/dev/mock-host';
import { MOCK_JAVA_FILE, MOCK_PROJECT_ROOT, MOCK_SERVER_IDS } from '../../src/dev/mock-data';
import { STORAGE_KEYS, loadLastFiles, loadLedger, loadProjects, loadServers } from '../../src/core/storage';
import { matchProcesses } from '../../src/core/process-match';
import { useNav } from '../../src/composables/useNav';
import type { OpenDialogOptions } from '../../src/types/host';
import { makeServer } from '../helpers';
import { collectEvents, settleWith, tick, type EventCollector } from './mock-helpers';

/** 契约 HostServices 的全部能力名 */
const SERVICE_NAMES: readonly string[] = [
  'readClipboard', 'fileExists', 'readTextFile', 'probe', 'testConnection', 'scanModules', 'prepare', 'execute', 'cancelRun',
  'discardRun', 'listArthasVersions', 'downloadArthas', 'listLocalPackages', 'pushArthas', 'openDataDir',
];

/** 设置当前页面的 URL（happy-dom 提供的接口，浏览器类型声明里没有） */
const setPageUrl = (url: string): void => {
  (window as unknown as { happyDOM: { setURL(target: string): void } }).happyDOM.setURL(url);
};

const hostOf = (): MockHost => installMockHost(DEFAULT_MOCK_OPTIONS);

let collector: EventCollector;
let info: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers();
  collector = collectEvents();
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  collector.stop();
  window.services = undefined;
  window.utools = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('安装', () => {
  it('window.services 装上契约的全部能力，window.utools 同时装上', () => {
    const host = hostOf();
    expect(Object.keys(host.services).sort()).toEqual([...SERVICE_NAMES].sort());
    for (const name of SERVICE_NAMES) expect(typeof host.services[name as keyof typeof host.services]).toBe('function');
    expect(window.services).toBe(host.services);
    expect(window.utools).toBe(host.utools);
  });

  it('dbStorage 预置了服务器 / 项目 / 台账，渲染层的 storage 直接读回', () => {
    const host = hostOf();
    expect([...host.storage.keys()].sort()).toEqual(Object.values(STORAGE_KEYS).sort());

    const servers = loadServers();
    expect(servers.map((server) => [server.host, server.env])).toEqual([
      ['192.168.1.101', '测试'],
      ['192.168.1.102', '测试'],
      ['192.168.1.103', '生产'],
      ['192.168.1.104', '生产'],
    ]);
    // 生产的那两台开着提交前对比
    expect(servers.filter((server) => server.compareBeforeApply).map((server) => server.host)).toEqual([
      '192.168.1.103',
      '192.168.1.104',
    ]);
    const projects = loadProjects();
    expect(projects.map((project) => project.name)).toEqual(['DemoProject']);
    expect(projects[0].modules.map((module) => [module.moduleDir, module.processPattern, module.serverIds])).toEqual([
      ['demo-order', 'java.*demo-order', [MOCK_SERVER_IDS.test1, MOCK_SERVER_IDS.test2]],
      ['demo-base', 'java.*demo-base', [MOCK_SERVER_IDS.test1, MOCK_SERVER_IDS.test2]],
    ]);
    const ledger = loadLedger();
    expect(ledger.map((record) => [record.moduleDir, record.released])).toEqual([
      ['demo-order', false],
      ['demo-base', false],
      ['demo-order', true],
    ]);
    expect(ledger[0].nodes.map((node) => node.status)).toEqual(['ok', 'ok', 'ok', 'failed', 'skipped']);
    expect(loadLastFiles()).toEqual([]);
  });

  it('prod=1：生产服务器绑进模块并预装 Arthas，生产确认框那条链路不用先去别的页面配置', async () => {
    const host = installMockHost({ ...DEFAULT_MOCK_OPTIONS, prodDeploy: true });

    const projects = loadProjects();
    expect(projects[0].modules[0].serverIds).toEqual([
      MOCK_SERVER_IDS.test1,
      MOCK_SERVER_IDS.test2,
      MOCK_SERVER_IDS.prod1,
      MOCK_SERVER_IDS.prod2,
    ]);
    // 生产服务器已装 3.7.3：prepare 不会被「服务器上没有 Arthas 版本」拦下
    const probed = await settleWith(host.services.probe(makeServer({ id: MOCK_SERVER_IDS.prod1 })), 50, 10);
    if (!probed.ok) throw new Error(probed.error);
    expect(probed.env.arthasVersions).toEqual(['3.7.3']);
    expect(probed.processes.length).toBeGreaterThan(0);
  });

  it('empty=1：预置数据为空（没有服务器、没有项目、没有台账）', () => {
    const host = installMockHost({ ...DEFAULT_MOCK_OPTIONS, empty: true });
    expect(loadServers()).toEqual([]);
    expect(loadProjects()).toEqual([]);
    expect(loadLedger()).toEqual([]);
    expect([...host.storage.keys()].sort()).toEqual(Object.values(STORAGE_KEYS).sort());
  });
});

describe('utools', () => {
  it('showOpenDialog：选文件返回 pick、选目录返回 pickDir；没有预置路径时视为用户取消', () => {
    const host = installMockHost({
      ...DEFAULT_MOCK_OPTIONS,
      pickFiles: ['/demo/demo-order/src/main/java/A.java'],
      pickDirs: ['/demo'],
    });
    const fileDialog: OpenDialogOptions = { properties: ['openFile'] };
    const dirDialog: OpenDialogOptions = { properties: ['openDirectory'] };
    expect(host.utools.showOpenDialog?.(fileDialog)).toEqual(['/demo/demo-order/src/main/java/A.java']);
    expect(host.utools.showOpenDialog?.(dirDialog)).toEqual(['/demo']);
    expect(hostOf().utools.showOpenDialog?.(fileDialog)).toBeUndefined();
    expect(info.mock.calls.map((call) => String(call[0]))).toContainEqual(expect.stringContaining('用户取消'));
  });

  it('copyText、showNotification、setExpendHeight 打印到控制台；shell 类为空操作', () => {
    const host = hostOf();
    expect(host.utools.copyText?.('日志内容')).toBe(true);
    host.utools.showNotification?.('热更新完成');
    host.utools.setExpendHeight?.(660);
    expect(host.utools.shellOpenPath?.('/tmp')).toEqual({ success: true });
    expect(host.utools.shellShowItemInFolder('/tmp')).toBeUndefined();
    expect(info.mock.calls.map((call) => String(call[0]))).toEqual([
      expect.stringContaining('已安装'),
      expect.stringContaining('复制到剪贴板：日志内容'),
      expect.stringContaining('系统通知：热更新完成'),
      expect.stringContaining('setExpendHeight(660)'),
    ]);
  });

  it('readClipboard 与 getPathForFile 返回预置值', () => {
    const host = installMockHost({ ...DEFAULT_MOCK_OPTIONS, clipboard: MOCK_JAVA_FILE, pickFiles: ['/picked.java'] });
    expect(host.services.readClipboard()).toBe(MOCK_JAVA_FILE);
    expect(host.utools.getPathForFile?.(new File([''], 'A.java'))).toBe('/picked.java');
    expect(hostOf().utools.getPathForFile?.(new File([''], 'A.java'))).toBe('');
  });
});

describe('services', () => {
  it('probe：返回进程与环境；进程表里混着 Arthas 自身进程，交给 process-match 筛除', async () => {
    const host = hostOf();
    const result = await settleWith(host.services.probe(makeServer({ id: MOCK_SERVER_IDS.test1 })), 50, 10);
    if (!result.ok) throw new Error(result.error);

    expect(result.processes).toHaveLength(4);
    expect(result.env).toEqual({
      javaVersion: '1.8.0_332',
      arthasVersions: ['3.7.3'],
      bootJarExists: true,
      bootJarMajorVersion: 3,
      hasUnzip: true,
      hasJar: true,
    });
    expect(matchProcesses(result.processes, 'java.*demo-order').map((proc) => proc.pid)).toEqual([31012, 31055]);
  });

  it('probe：生产服务器未装 Arthas；界面上新增的服务器给一组通用进程', async () => {
    const host = hostOf();
    const prod = await settleWith(host.services.probe(makeServer({ id: MOCK_SERVER_IDS.prod1 })), 50, 10);
    if (!prod.ok) throw new Error(prod.error);
    expect(prod.env.arthasVersions).toEqual([]);
    expect(prod.processes.map((proc) => proc.pid)).toEqual([7001]);

    const added = await settleWith(host.services.probe(makeServer({ id: 'srv-new', host: '10.0.0.8' })), 50, 10);
    if (!added.ok) throw new Error(added.error);
    expect(added.processes.map((proc) => proc.pid)).toEqual([4001, 4002]);
    expect(added.env.arthasVersions).toEqual([]);
  });

  it('推送安装后再探测：这台服务器的已安装版本随之变化', async () => {
    const host = hostOf();
    const prod = makeServer({ id: MOCK_SERVER_IDS.prod1 });
    const results = await settleWith(host.services.pushArthas('3.7.3', [prod]), 100, 10);
    expect(results[0]).toMatchObject({ ok: true, skipped: false });

    const probed = await settleWith(host.services.probe(prod), 50, 10);
    if (!probed.ok) throw new Error(probed.error);
    expect(probed.env.arthasVersions).toEqual(['3.7.3']);
  });

  it('testConnection：主机地址为空时报错，其余成功', async () => {
    const host = hostOf();
    expect(await settleWith(host.services.testConnection(makeServer({})), 50, 10)).toEqual({ ok: true });
    await expect(settleWith(host.services.testConnection(makeServer({ host: ' ' })), 50, 10)).rejects.toThrow('主机地址为空');
  });

  it('scanModules：预置工程根返回三个模块（含尚未绑定的 demo-interface），其它路径报错', async () => {
    const host = hostOf();
    expect(await settleWith(host.services.scanModules(MOCK_PROJECT_ROOT), 50, 10)).toEqual({
      moduleDirs: ['demo-base', 'demo-order', 'demo-interface'],
    });
    await expect(settleWith(host.services.scanModules('/nope'), 50, 10)).rejects.toThrow('工程根目录不存在或不是目录');
  });

  it('fileExists：工程里的源文件、选中的与剪贴板里的路径为真，其它为假', async () => {
    const host = installMockHost({ ...DEFAULT_MOCK_OPTIONS, clipboard: MOCK_JAVA_FILE, pickFiles: ['/picked.java'] });
    expect(await host.services.fileExists(MOCK_JAVA_FILE)).toBe(true);
    expect(await host.services.fileExists('/picked.java')).toBe(true);
    expect(await host.services.fileExists(`${MOCK_PROJECT_ROOT}/demo-base/src/main/java/com/example/base/X.java`)).toBe(true);
    expect(await host.services.fileExists(`${MOCK_PROJECT_ROOT}/demo-order/src/main/java/com/x/X.class`)).toBe(false);
    expect(await host.services.fileExists('/nope.java')).toBe(false);
  });

  it('每个能力都走到：prepare / execute 推事件，Arthas 页的四个能力可用，openDataDir 打印到控制台', async () => {
    const host = hostOf();
    const project = loadProjects()[0];
    const servers = loadServers().slice(0, 2);
    const prepared = await settleWith(
      host.services.prepare({
        buildId: 'build-1',
        targetJavaMajorVersion: 8,
        project,
        module: project.modules[0],
        javaFiles: [MOCK_JAVA_FILE],
        classNames: ['com.example.demo.order.service.SaleOrderService'],
        servers,
        previewNodes: [],
      }),
      200,
      10,
    );
    expect(collector.events.log.length).toBeGreaterThan(0);
    await settleWith(
      host.services.execute(prepared.buildId, [
        {
          serverId: servers[0].id,
          serverName: servers[0].name,
          pid: 31012,
          user: 'app',
          command: 'java -jar x.jar',
          startedAt: '',
          telnetPort: 51012,
        },
      ]),
      200,
      10,
    );
    expect(collector.events.node).toHaveLength(2);
    host.services.cancelRun(prepared.buildId);

    expect(await settleWith(host.services.listArthasVersions(null), 50, 10)).toMatchObject({ ok: true });
    expect(await settleWith(host.services.downloadArthas('4.3.5', 'github', null), 100, 10)).toMatchObject({ ok: true });
    expect((await settleWith(host.services.listLocalPackages(), 50, 10)).map((pkg) => pkg.version)).toEqual(['3.7.3', '4.3.6', '4.3.5']);
    host.services.openDataDir();
    expect(info.mock.calls.map((call) => String(call[0]))).toContainEqual(expect.stringContaining('打开数据目录'));
  });
});

describe('installMockHostFromUrl', () => {
  it('从页面 URL 读取参数', async () => {
    setPageUrl('http://127.0.0.1:3103/?scenario=fail&pick=%2Fpicked.java&clipboard=%2Fclip.java');
    const host = installMockHostFromUrl();
    expect(host).not.toBeNull();
    expect(host?.services.readClipboard()).toBe('/clip.java');
    const dialog: OpenDialogOptions = { properties: ['openFile'] };
    expect(host?.utools.showOpenDialog?.(dialog)).toEqual(['/picked.java']);
    // slow 场景下探测耗时放大到 2 秒以上：1 秒时还没返回
    setPageUrl('http://127.0.0.1:3103/?scenario=slow');
    const slowHost = installMockHost({ ...DEFAULT_MOCK_OPTIONS, scenario: 'slow' });
    let done = false;
    void slowHost.services.probe(makeServer({})).then(() => {
      done = true;
    });
    await tick(1000);
    expect(done).toBe(false);
    await settleWith(slowHost.services.listLocalPackages(), 50, 10);
  });

  it('未知的 scenario 报控制台错误，但仍按默认场景安装', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    setPageUrl('http://127.0.0.1:3103/?scenario=exploded');
    const host = installMockHostFromUrl();
    expect(host).not.toBeNull();
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain('exploded');
  });

  it('带 tab 参数时在应用挂载前切到指定页签', () => {
    setPageUrl('http://127.0.0.1:3103/?tab=ledger');
    expect(useNav().tab.value).toBe('hot');
    installMockHostFromUrl();
    expect(useNav().tab.value).toBe('ledger');
    useNav().goTo('hot', {});
  });

  it('已有 window.services（真实宿主或已安装过）时不覆盖', () => {
    const first = hostOf();
    expect(installMockHostFromUrl()).toBeNull();
    expect(window.services).toBe(first.services);
  });
});
