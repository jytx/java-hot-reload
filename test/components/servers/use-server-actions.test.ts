/**
 * @file useServerActions 的单测：探测走共享缓存、并发去重、失败不留旧结果、镜像跟着共享缓存走、
 *        保存与删除落库、删除连带清理模块绑定
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../../src/core/storage';
import { useConfig } from '../../../src/composables/useConfig';
import { useServerProbe } from '../../../src/components/servers/useServerProbe';
import { useServerActions } from '../../../src/components/servers/useServerActions';
import type { ProbeResult } from '../../../src/types/probe';
import { installDbStorageMock, makeModule, makeProject, makeServer, type DbStorageMock } from '../../helpers';

/** 探测成功的返回值；arthasVersions 可变，用来模拟「别的页面重新探测过」 */
const okResult = (versions: string[] = ['3.7.3']): ProbeResult => ({
  ok: true,
  processes: [{ pid: 31012, user: 'app', command: 'java -jar x.jar', startedAt: 'Sat Nov 28 09:12:10 2026' }],
  env: {
    javaVersion: '1.8.0_332',
    arthasVersions: [...versions],
    bootJarExists: true,
    bootJarMajorVersion: 3,
    hasUnzip: true,
    hasJar: true,
  },
});

let mock: DbStorageMock;
let probeMock: ReturnType<typeof vi.fn>;

/** 落库里的服务器列表 */
const storedServers = (): unknown[] =>
  JSON.parse(String(mock.storage.get(STORAGE_KEYS.servers))) as unknown[];

/** 落库里的项目列表 */
const storedProjects = (): unknown[] =>
  JSON.parse(String(mock.storage.get(STORAGE_KEYS.projects))) as unknown[];

beforeEach(() => {
  mock = installDbStorageMock();
  mock.storage.set(
    STORAGE_KEYS.servers,
    JSON.stringify([makeServer({ id: 's-base', name: 'A' }), makeServer({ id: 's-base2', name: 'B' })]),
  );
  mock.storage.set(
    STORAGE_KEYS.projects,
    JSON.stringify([
      makeProject({
        id: 'p1',
        name: 'DemoProject',
        modules: [makeModule({ moduleDir: 'demo-order', serverIds: ['s-base', 's-other'] })],
      }),
    ]),
  );
  useConfig().reload();
  probeMock = vi.fn().mockResolvedValue(okResult());
  window.services = { probe: probeMock } as unknown as NonNullable<typeof window.services>;
  // 探测缓存是模块级的，测试之间要清掉，否则会命中上一个用例的缓存
  useServerProbe().invalidateAll();
});

describe('探测', () => {
  it('cached 模式：60 秒内同一份配置只连一次服务器', async () => {
    const actions = useServerActions();
    const server = makeServer({ id: 's-cache' });

    await actions.probeServer(server, 'cached');
    await actions.probeServer(server, 'cached');

    expect(probeMock).toHaveBeenCalledTimes(1);
    expect(actions.mirrors.value['s-cache']?.snapshot.env.arthasVersions).toEqual(['3.7.3']);
  });

  it('force 模式：每次都重新连一次服务器', async () => {
    const actions = useServerActions();
    const server = makeServer({ id: 's-force' });

    await actions.probeServer(server, 'force');
    await actions.probeServer(server, 'force');

    expect(probeMock).toHaveBeenCalledTimes(2);
  });

  it('同一台服务器并发探测时只发一次请求', async () => {
    const actions = useServerActions();
    const server = makeServer({ id: 's-conc' });

    await Promise.all([
      actions.probeServer(server, 'force'),
      actions.probeServer(server, 'force'),
      actions.probeServer(server, 'force'),
    ]);

    expect(probeMock).toHaveBeenCalledTimes(1);
  });

  it('探测失败：记录错误信息，并且不留下上一次的成功结果', async () => {
    probeMock.mockResolvedValue(okResult());
    const actions = useServerActions();
    const server = makeServer({ id: 's-fail' });

    await actions.probeServer(server, 'cached');
    expect(actions.mirrors.value['s-fail']).toBeDefined();

    probeMock.mockResolvedValue({ ok: false, error: '连接超时' });
    await actions.probeServer(server, 'force');

    expect(actions.errors.value['s-fail']).toBe('连接超时');
    // 连不上了就不能还挂着上一次成功的绿色状态框
    expect(actions.mirrors.value['s-fail']).toBeUndefined();
    expect(actions.probing.value['s-fail']).toBe(false);
  });

  it('宿主抛错时也记下错误信息并清掉旧结果', async () => {
    probeMock.mockResolvedValue(okResult());
    const actions = useServerActions();
    const server = makeServer({ id: 's-throw' });

    await actions.probeServer(server, 'cached');
    probeMock.mockRejectedValue(new Error('宿主环境不可用'));
    await actions.probeServer(server, 'force');

    expect(actions.errors.value['s-throw']).toBe('宿主环境不可用');
    expect(actions.mirrors.value['s-throw']).toBeUndefined();
  });

  it('命中缓存时不刷新「上次探测」时刻（没有真的连服务器）', async () => {
    const actions = useServerActions();
    const server = makeServer({ id: 's-time' });

    await actions.probeServer(server, 'cached');
    const first = actions.mirrors.value['s-time']?.snapshot.at;

    await actions.probeServer(server, 'cached');

    expect(actions.mirrors.value['s-time']?.snapshot.at).toBe(first);
  });

  it('syncFromCache：别的页面探过的结果能同步到展示镜像', async () => {
    const server = makeServer({ id: 's-base2' });
    // 模拟别的页面探过这台服务器：结果只在共享缓存里，展示镜像还没有
    await useServerProbe().probe(server);

    const actions = useServerActions();
    actions.syncFromCache();

    expect(actions.mirrors.value['s-base2']?.snapshot.env.javaVersion).toBe('1.8.0_332');
  });

  it('syncFromCache：共享缓存里的结果变了，展示镜像要跟着变', async () => {
    probeMock.mockResolvedValue(okResult(['3.7.3']));
    const actions = useServerActions();
    const server = makeServer({ id: 's-base2' });
    await actions.probeServer(server, 'cached');
    expect(actions.mirrors.value['s-base2']?.snapshot.env.arthasVersions).toEqual(['3.7.3']);

    // 模拟别的页面重新探测过：共享缓存里的版本变了
    probeMock.mockResolvedValue(okResult([]));
    await useServerProbe().reprobe(server);
    actions.syncFromCache();

    expect(actions.mirrors.value['s-base2']?.snapshot.env.arthasVersions).toEqual([]);
  });
});

describe('保存', () => {
  it('新增一台服务器：进列表并落库', () => {
    const actions = useServerActions();
    const added = makeServer({ id: 's-new', name: '新机器' });

    actions.saveServer(added);

    expect(useConfig().servers.value.map((item) => item.id)).toEqual(['s-base', 's-base2', 's-new']);
    expect(storedServers()).toHaveLength(3);
  });

  it('已存在的 id 是替换而不是追加', () => {
    const actions = useServerActions();
    const changed = { ...makeServer({ id: 's-base', name: 'A' }), name: '改名了' };

    actions.saveServer(changed);

    expect(useConfig().servers.value).toHaveLength(2);
    expect(useConfig().servers.value[0].name).toBe('改名了');
  });

  it('保存后作废该服务器的探测缓存：下次探测会按新配置重新连一次', async () => {
    const actions = useServerActions();
    const server = makeServer({ id: 's-invalidate' });

    await actions.probeServer(server, 'cached');
    expect(probeMock).toHaveBeenCalledTimes(1);

    actions.saveServer({ ...server, port: 2222 });
    await actions.probeServer({ ...server, port: 2222 }, 'cached');

    expect(probeMock).toHaveBeenCalledTimes(2);
  });

  it('保存后清掉这份服务器旧的展示结果（改的是影响探测结果的字段）', async () => {
    const actions = useServerActions();
    const server = makeServer({ id: 's-clean' });

    await actions.probeServer(server, 'cached');
    expect(actions.mirrors.value['s-clean']).toBeDefined();

    actions.saveServer({ ...server, host: '10.0.0.9' });
    expect(actions.mirrors.value['s-clean']).toBeUndefined();
  });

  it('只改名字这类不影响探测的字段时，探测结果照旧留着', async () => {
    const actions = useServerActions();
    // 's-base' 是列表里已有的那台
    const server = makeServer({ id: 's-base' });

    await actions.probeServer(server, 'cached');
    actions.saveServer({ ...server, name: '改了名' });

    expect(actions.mirrors.value['s-base']).toBeDefined();
  });
});

describe('删除', () => {
  it('从列表里移除并落库', () => {
    const actions = useServerActions();

    actions.removeServer('s-base');

    expect(useConfig().servers.value.map((item) => item.id)).toEqual(['s-base2']);
    expect(storedServers()).toHaveLength(1);
  });

  it('连带清掉模块绑定里的引用：不留下指向已删机器的悬空绑定', () => {
    const actions = useServerActions();

    actions.removeServer('s-base');

    expect(useConfig().projects.value[0].modules[0].serverIds).toEqual(['s-other']);
    const stored = storedProjects() as { modules: { serverIds: string[] }[] }[];
    expect(stored[0].modules[0].serverIds).toEqual(['s-other']);
  });

  it('删除不存在的 id 不动列表', () => {
    const actions = useServerActions();

    actions.removeServer('s-not-exists');

    expect(useConfig().servers.value).toHaveLength(2);
  });
});
