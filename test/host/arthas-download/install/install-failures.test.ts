/**
 * @file 推送安装的失败路径测试：残目录、非零退出码、boot jar 与失败清理
 */
import { describe, expect, it } from 'vitest';
import { installToServer } from '../../../../public/host/arthas-download/install.js';
import { makeFakeRemote, makeInstallServer } from '../helpers';

/** 测试用的版本号 */
const VERSION = '3.7.3';

/** 本地包路径（远端不会真的读它，只看上传记录） */
const PACKAGE_PATH = '/tmp/local/arthas-packaging-3.7.3-bin.zip';

describe('installToServer 的失败路径', () => {
  it('上传目录独占创建失败（目录已存在）时不清理：那个目录不是这次建的，可能是别的会话正在用', async () => {
    const { remote, commands, uploads } = makeFakeRemote({
      installed: '4.3.6\n',
      uploadError: '远端目录 /tmp/hotdeploy/arthas-20261202143005-abc123 创建失败（mkdir 退出码 1）：目录可能已存在',
    });
    const result = await installToServer({
      server: makeInstallServer({}),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('mkdir 退出码 1');
    expect(uploads).toHaveLength(0);
    // 修改前这里会对那个不是自己建的目录执行 rm -rf
    expect(commands.some((command) => command.includes('rm -rf'))).toBe(false);
  });

  it('已安装版本目录缺少 jar 时不跳过，而是重新上传安装', async () => {
    const { remote, uploads } = makeFakeRemote({
      installed: `${VERSION}\n`,
      jarsBeforeInstall: ['arthas-core.jar'],
    });
    const result = await installToServer({
      server: makeInstallServer({}),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result).toEqual({ serverId: 's1', ok: true, skipped: false, error: null });
    expect(uploads).toHaveLength(1);
  });

  it('解压命令非零退出时安装失败，并清理已上传的包', async () => {
    const { remote, commands, uploads } = makeFakeRemote({ extractError: 'unzip: bad archive' });
    const result = await installToServer({
      server: makeInstallServer({}),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('退出码 1');
    expect(result.error).toContain('bad archive');
    expect(uploads).toHaveLength(1);
    expect(commands[commands.length - 1]).toContain('rm -rf --');
  });

  it('boot jar 复制命令失败时安装失败并清理上传目录', async () => {
    const { remote, commands } = makeFakeRemote({ copyBootJarError: 'cp: permission denied' });
    const result = await installToServer({
      server: makeInstallServer({}),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('permission denied');
    expect(commands[commands.length - 1]).toContain('rm -rf --');
  });

  it('boot jar 复制后目标仍不存在时安装失败', async () => {
    const { remote } = makeFakeRemote({ bootJarAppearsAfterCopy: false });
    const result = await installToServer({
      server: makeInstallServer({}),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('复制后仍不存在');
  });
});
