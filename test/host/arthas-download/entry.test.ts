/**
 * @file 入口能力测试：四个对外函数的编排（依赖注入假实现）
 *
 * 这里验的是「契约层」的行为：返回值形状、进度事件的字段、失败时给不给得出原因。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServices, REMOTE_TIMEOUT_MS } from '../../../public/host/arthas-download.js';
import { MIRRORS } from '../../../public/host/arthas-download/download.js';
import { VERSIONS_URL } from '../../../public/host/arthas-download/versions.js';
import {
  makeFakeHttp,
  makeFakeRemote,
  makeInstallServer,
  makeTempDir,
  makeZipContent,
  removeTempDir,
  type DownloadProgressEvent,
} from './helpers';

/** 测试用的版本号 */
const VERSION = '3.7.3';

let dataDir = '';

beforeEach(() => {
  dataDir = makeTempDir();
});

afterEach(() => {
  removeTempDir(dataDir);
});

/**
 * 组一套依赖：假的 HTTP 客户端、假的远端能力、临时数据目录与进度收集器
 * @param httpBehavior - 假 HTTP 客户端的行为
 * @param remoteBehavior - 假远端的行为
 * @returns 依赖、进度事件与远端记录
 */
const makeDeps = (
  httpBehavior: Parameters<typeof makeFakeHttp>[0],
  remoteBehavior: Parameters<typeof makeFakeRemote>[0],
) => {
  const http = makeFakeHttp(httpBehavior);
  const remote = makeFakeRemote(remoteBehavior);
  const events: DownloadProgressEvent[] = [];
  const deps = {
    http: http.client,
    remote: remote.remote,
    prepareDataDir: async (): Promise<string> => dataDir,
    emit: (progress: DownloadProgressEvent): void => {
      events.push(progress);
    },
  };
  return { deps, events, http, remote };
};

describe('listArthasVersions', () => {
  it('成功时给出排序好的版本列表', async () => {
    const { deps } = makeDeps({ texts: { [VERSIONS_URL]: '3.7.3\n4.3.6\n' } }, {});
    const services = createServices(deps);
    await expect(services.listArthasVersions(null)).resolves.toEqual({
      ok: true,
      versions: ['4.3.6', '3.7.3'],
      error: null,
    });
  });

  it('失败时给出原因，不抛异常', async () => {
    const { deps } = makeDeps({ failures: { [VERSIONS_URL]: '请求超时' } }, {});
    const services = createServices(deps);
    await expect(services.listArthasVersions(null)).resolves.toEqual({
      ok: false,
      versions: [],
      error: '请求超时',
    });
  });

  it('版本列表走短超时的通道：内网拉不到时快速放弃，不占着下载的长超时', async () => {
    // 下载通道（http）是好的，版本列表通道（versionsHttp）是坏的 —— 用坏的这条才对
    const { deps } = makeDeps({ texts: { [VERSIONS_URL]: '3.7.3\n' } }, {});
    const versionsHttp = makeFakeHttp({ failures: { [VERSIONS_URL]: '连不上官方地址' } });
    const services = createServices({ ...deps, versionsHttp: versionsHttp.client });

    await expect(services.listArthasVersions(null)).resolves.toEqual({
      ok: false,
      versions: [],
      error: '连不上官方地址',
    });
  });
});

describe('downloadArthas', () => {
  it('下载后包进了本地包库，并记下下载时间', async () => {
    const { deps } = makeDeps({ files: { [MIRRORS.aliyun(VERSION)]: makeZipContent(128) } }, {});
    const services = createServices(deps);
    const result = await services.downloadArthas(VERSION, 'aliyun', null);

    expect(result.ok).toBe(true);
    expect(result.path).toBe(join(dataDir, 'arthas', `arthas-packaging-${VERSION}-bin.zip`));
    const packages = await services.listLocalPackages();
    expect(packages).toHaveLength(1);
    expect(packages[0].version).toBe(VERSION);
    expect(packages[0].downloadedAt).not.toBeNull();
  });

  it('进度事件带 stage、mirror，服务器字段为 null', async () => {
    const { deps, events } = makeDeps({ files: { [MIRRORS.aliyun(VERSION)]: makeZipContent(128) } }, {});
    const services = createServices(deps);
    await services.downloadArthas(VERSION, 'aliyun', null);

    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.stage).toBe('download');
      expect(event.serverId).toBeNull();
      expect(event.serverName).toBeNull();
      expect(event.version).toBe(VERSION);
    }
    expect(events[events.length - 1].done).toBe(true);
    expect(events[events.length - 1].mirror).toBe('aliyun');
  });

  it('本地已经有同版本的包时不再刷新下载时间', async () => {
    mkdirSync(join(dataDir, 'arthas'), { recursive: true });
    writeFileSync(join(dataDir, 'arthas', `arthas-packaging-${VERSION}-bin.zip`), makeZipContent(128));
    const { deps } = makeDeps({ files: { [MIRRORS.aliyun(VERSION)]: makeZipContent(128) } }, {});
    const services = createServices(deps);
    const result = await services.downloadArthas(VERSION, 'aliyun', null);

    expect(result.ok).toBe(true);
    const packages = await services.listLocalPackages();
    expect(packages).toHaveLength(1);
    // 没有真的下载，就不该把下载时间刷新成现在
    expect(packages[0].downloadedAt).toBeNull();
  });

  it('三个镜像都失败时给出失败结果', async () => {
    const { deps } = makeDeps(
      {
        failures: {
          [MIRRORS.aliyun(VERSION)]: 'a',
          [MIRRORS.center(VERSION)]: 'b',
          [MIRRORS.github(VERSION)]: 'c',
        },
      },
      {},
    );
    const services = createServices(deps);
    const result = await services.downloadArthas(VERSION, 'aliyun', null);
    expect(result.ok).toBe(false);
    expect(result.path).toBe('');
    expect(result.error).toContain('三个镜像都下载失败');
  });
});

describe('listLocalPackages', () => {
  it('没有包时返回空数组', async () => {
    const { deps } = makeDeps({}, {});
    const services = createServices(deps);
    await expect(services.listLocalPackages()).resolves.toEqual([]);
  });
});

describe('pushArthas', () => {
  it('本地没有这个版本的包时，每台服务器都失败并说明原因', async () => {
    const { deps, remote } = makeDeps({}, {});
    const services = createServices(deps);
    const results = await services.pushArthas(VERSION, [makeInstallServer({})]);
    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(false);
    expect(results[0].skipped).toBe(false);
    expect(results[0].error).toContain('本地包库中没有');
    expect(remote.uploads).toHaveLength(0);
  });

  it('本地有包时逐台安装，并把进度事件指向目标服务器', async () => {
    mkdirSync(join(dataDir, 'arthas'), { recursive: true });
    writeFileSync(join(dataDir, 'arthas', `arthas-packaging-${VERSION}-bin.zip`), makeZipContent(128));
    const { deps, events, remote } = makeDeps({}, {});
    const services = createServices(deps);
    const server = makeInstallServer({ id: 's2', name: '192.168.1.103' });
    const results = await services.pushArthas(VERSION, [server]);

    expect(results).toEqual([{ serverId: 's2', ok: true, skipped: false, error: null }]);
    expect(remote.uploads).toHaveLength(1);
    const pushEvents = events.filter((event) => event.stage === 'push');
    expect(pushEvents.length).toBeGreaterThan(0);
    expect(pushEvents[0].serverId).toBe('s2');
    expect(pushEvents[0].serverName).toBe('192.168.1.103');
    expect(pushEvents[0].mirror).toBeNull();
    expect(pushEvents[pushEvents.length - 1].done).toBe(true);
  });

  it('服务器已经装过同版本时跳过', async () => {
    mkdirSync(join(dataDir, 'arthas'), { recursive: true });
    writeFileSync(join(dataDir, 'arthas', `arthas-packaging-${VERSION}-bin.zip`), makeZipContent(128));
    const { deps, remote } = makeDeps({}, { installed: `${VERSION}\n` });
    const services = createServices(deps);
    const results = await services.pushArthas(VERSION, [makeInstallServer({})]);
    expect(results[0]).toEqual({ serverId: 's1', ok: true, skipped: true, error: null });
    expect(remote.uploads).toHaveLength(0);
  });

  it('推送安装的超时上限对齐下载侧的 10 分钟，并原样交给「连接 + 整段操作」', async () => {
    mkdirSync(join(dataDir, 'arthas'), { recursive: true });
    writeFileSync(join(dataDir, 'arthas', `arthas-packaging-${VERSION}-bin.zip`), makeZipContent(128));
    const { deps, remote } = makeDeps({}, {});
    const services = createServices(deps);
    await services.pushArthas(VERSION, [makeInstallServer({})]);

    // 整段安装（上传近 20MB 的包再解压）不能塞进远端命令默认的 120 秒里
    expect(REMOTE_TIMEOUT_MS).toBe(600000);
    expect(remote.timeouts.length).toBeGreaterThan(0);
    expect(remote.timeouts.every((timeoutMs) => timeoutMs === REMOTE_TIMEOUT_MS)).toBe(true);
  });

  it('推送进度事件里有上传的字节进度，不只是开头与结尾两条', async () => {
    mkdirSync(join(dataDir, 'arthas'), { recursive: true });
    writeFileSync(join(dataDir, 'arthas', `arthas-packaging-${VERSION}-bin.zip`), makeZipContent(128));
    const { deps, events } = makeDeps({}, {});
    const services = createServices(deps);
    await services.pushArthas(VERSION, [makeInstallServer({})]);

    const received = events.filter((event) => event.stage === 'push').map((event) => event.received);
    // 包是 128 字节：开始 0 → 写了一半 64 → 写完 128（字节进度）→ 完成 128
    expect(received).toEqual([0, 64, 128, 128]);
    expect(events.filter((event) => event.stage === 'push').map((event) => event.done)).toEqual([false, false, false, true]);
  });
});
