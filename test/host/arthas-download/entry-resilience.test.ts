/**
 * @file 下载入口的边界测试：版本二次校验、数据目录故障、元数据故障与空目标
 *
 * 这些用例只验证 public/host/arthas-download.js 的编排韧性，
 * 网络与 SSH 仍使用 helpers.ts 里的假实现，不访问外网或真实服务器。
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServices } from '../../../public/host/arthas-download.js';
import { MIRRORS, packagePath } from '../../../public/host/arthas-download/download.js';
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
 * 造一套只够入口测试使用的依赖
 * @param prepareDataDir - 数据目录准备函数
 * @returns 假 HTTP、假远端与进度收集器
 */
const makeDeps = (prepareDataDir: () => Promise<string>) => {
  const http = makeFakeHttp({ files: { [MIRRORS.aliyun(VERSION)]: makeZipContent(128) } });
  const remote = makeFakeRemote({});
  const events: DownloadProgressEvent[] = [];
  const deps = {
    http: http.client,
    remote: remote.remote,
    prepareDataDir,
    emit: (event: DownloadProgressEvent): void => {
      events.push(event);
    },
  };
  return { deps, events, http, remote };
};

describe('downloadArthas 的边界处理', () => {
  it('非法版本在 preload 边界被拒绝，不创建目录也不发请求', async () => {
    const prepareDataDir = vi.fn(async (): Promise<string> => dataDir);
    const { deps, events, http } = makeDeps(prepareDataDir);
    const services = createServices(deps);

    const result = await services.downloadArthas('../3.7.3', 'aliyun', null);

    expect(result).toEqual({
      ok: false,
      path: '',
      error: '版本号格式不对，应为 x.y.z（例如 3.7.3）',
    });
    expect(prepareDataDir).not.toHaveBeenCalled();
    expect(http.calls).toHaveLength(0);
    expect(events).toHaveLength(0);
  });

  it('运行时收到非字符串版本也返回失败结果，不拒绝 Promise', async () => {
    const prepareDataDir = vi.fn(async (): Promise<string> => dataDir);
    const { deps, http } = makeDeps(prepareDataDir);
    const services = createServices(deps);

    const result = await services.downloadArthas(null as unknown as string, 'aliyun', null);

    expect(result.ok).toBe(false);
    expect(result.error).toContain('版本号格式不对');
    expect(prepareDataDir).not.toHaveBeenCalled();
    expect(http.calls).toHaveLength(0);
  });

  it('版本号首尾空白被规范化，落盘使用规范版本名', async () => {
    const { deps } = makeDeps(async (): Promise<string> => dataDir);
    const services = createServices(deps);

    const result = await services.downloadArthas(`  ${VERSION}  `, 'aliyun', null);

    expect(result.ok).toBe(true);
    expect(result.path).toBe(packagePath(dataDir, VERSION));
    expect(existsSync(result.path)).toBe(true);
  });

  it('数据目录准备失败时返回失败结果，并推送完整错误事件', async () => {
    const { deps, events, http } = makeDeps(async (): Promise<string> => {
      throw new Error('无法创建数据目录');
    });
    const services = createServices(deps);

    const result = await services.downloadArthas(VERSION, 'aliyun', null);

    expect(result).toEqual({ ok: false, path: '', error: '无法创建数据目录' });
    expect(http.calls).toHaveLength(0);
    expect(events).toEqual([
      {
        version: VERSION,
        received: 0,
        total: 0,
        done: false,
        error: '无法创建数据目录',
        stage: 'download',
        serverId: null,
        serverName: null,
        mirror: 'aliyun',
      },
    ]);
  });

  it('元数据写入失败不把已经完整落盘的包改判为下载失败', async () => {
    // 用一个目录占据 packages.json，让 rememberPackage 的写文件必然失败
    mkdirSync(join(dataDir, 'arthas', 'packages.json'), { recursive: true });
    const { deps } = makeDeps(async (): Promise<string> => dataDir);
    const services = createServices(deps);

    const result = await services.downloadArthas(VERSION, 'aliyun', null);

    expect(result.ok).toBe(true);
    expect(existsSync(packagePath(dataDir, VERSION))).toBe(true);
    const packages = await services.listLocalPackages();
    expect(packages).toHaveLength(1);
    expect(packages[0].downloadedAt).toBeNull();
  });
});

describe('pushArthas 的边界处理', () => {
  it('目标为空时直接返回空数组，不准备数据目录', async () => {
    const prepareDataDir = vi.fn(async (): Promise<string> => dataDir);
    const { deps, remote } = makeDeps(prepareDataDir);
    const services = createServices(deps);

    await expect(services.pushArthas(VERSION, [])).resolves.toEqual([]);

    expect(prepareDataDir).not.toHaveBeenCalled();
    expect(remote.commands).toHaveLength(0);
    expect(remote.uploads).toHaveLength(0);
  });

  it('非法版本按服务器逐条返回失败，不连接远端', async () => {
    const { deps, remote } = makeDeps(async (): Promise<string> => dataDir);
    const services = createServices(deps);
    const servers = [makeInstallServer({ id: 's1' }), makeInstallServer({ id: 's2' })];

    const results = await services.pushArthas('../../3.7.3', servers);

    expect(results).toEqual([
      { serverId: 's1', ok: false, skipped: false, error: '版本号格式不对，应为 x.y.z（例如 3.7.3）' },
      { serverId: 's2', ok: false, skipped: false, error: '版本号格式不对，应为 x.y.z（例如 3.7.3）' },
    ]);
    expect(remote.commands).toHaveLength(0);
    expect(remote.uploads).toHaveLength(0);
  });

  it('数据目录准备失败时每台服务器都有失败结果', async () => {
    const { deps, remote } = makeDeps(async (): Promise<string> => {
      throw new Error('无法创建数据目录');
    });
    const services = createServices(deps);
    const servers = [makeInstallServer({ id: 's1' }), makeInstallServer({ id: 's2' })];

    const results = await services.pushArthas(VERSION, servers);

    expect(results).toEqual([
      { serverId: 's1', ok: false, skipped: false, error: '无法创建数据目录' },
      { serverId: 's2', ok: false, skipped: false, error: '无法创建数据目录' },
    ]);
    expect(remote.commands).toHaveLength(0);
    expect(remote.uploads).toHaveLength(0);
  });

  it('版本号首尾空白被规范化后仍能找到本地包并推送', async () => {
    mkdirSync(join(dataDir, 'arthas'), { recursive: true });
    const { deps, remote } = makeDeps(async (): Promise<string> => dataDir);
    const services = createServices(deps);
    await services.downloadArthas(VERSION, 'aliyun', null);

    const results = await services.pushArthas(`  ${VERSION}  `, [makeInstallServer({})]);

    expect(results).toEqual([{ serverId: 's1', ok: true, skipped: false, error: null }]);
    expect(remote.uploads).toHaveLength(1);
  });
});
