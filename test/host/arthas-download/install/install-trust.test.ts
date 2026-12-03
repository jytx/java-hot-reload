/**
 * @file 推送安装前对上传根目录的可信性校验（评审问题 H4）：别的用户抢先建的目录不往里写，sticky 目录照常可用
 *
 * 为什么要在 mkdir -p 之后校验：mkdir -p 对已存在的目录什么都不做。若登录用户对上级目录有写权限
 * （如 /tmp），别的用户可以抢先建好同名目录并等在那儿——上传的 zip 在里面解压出来的 jar 会被对方替换。
 * 规则本身在 public/host/ssh/dir-trust.js（纯函数，单测在 test/host/ssh/dir-trust.test.ts），
 * 这里只验证安装流程在正确的时机调用了它。
 */
import { describe, expect, it } from 'vitest';
import { installToServer } from '../../../../public/host/arthas-download/install.js';
import { makeFakeRemote, makeInstallServer } from '../helpers';

/** 测试用的版本号 */
const VERSION = '3.7.3';

/** 本地包路径（远端不会真的读它，只看上传记录） */
const PACKAGE_PATH = '/tmp/local/arthas-packaging-3.7.3-bin.zip';

describe('上传根目录的可信性校验', () => {
  it('上传根目录是别的用户抢先建的时候不安装：zip 解压出来的 jar 会被人替换', async () => {
    const { remote, uploads } = makeFakeRemote({ installed: '4.3.6\n', workDirStat: 'attacker 777 directory' });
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
    expect(result.error).toContain('属主是 attacker');
    expect(uploads).toHaveLength(0);
  });

  it('根目录是 /tmp 那样的 sticky 目录时，非 root 登录用户照常安装', async () => {
    const { remote, uploads } = makeFakeRemote({ installed: '4.3.6\n', workDirStat: 'root 1777 directory' });
    const result = await installToServer({
      server: makeInstallServer({ username: 'deploy', remoteWorkDir: '/tmp/hotdeploy' }),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(true);
    expect(uploads).toHaveLength(1);
  });
});
