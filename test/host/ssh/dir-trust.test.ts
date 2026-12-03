/**
 * @file 上传根目录可信性判断的单测：stat 输出的解析规则，以及上传链路在 mkdir -p 之后真的会检查
 */
import { describe, expect, it, vi } from 'vitest';
import { dirTrustErrorOf, DIR_STAT_FORMAT } from '../../../public/host/ssh/dir-trust.js';
import { assertTrustedDir } from '../../../public/host/ssh/remote-dir.js';
import { makeStream } from './ssh-test-helpers';

/** 造一个只对 stat 命令给出应答的假 client */
const makeStatClient = (reply: { stdout: string; code: number }): { client: { exec: ReturnType<typeof vi.fn> }; commands: string[] } => {
  const commands: string[] = [];
  const client = {
    exec: vi.fn((command: string, callback: (err: null, stream: unknown) => void) => {
      commands.push(command);
      const made = makeStream();
      setTimeout(() => {
        made.handlers.data?.(Buffer.from(reply.stdout));
        made.handlers.close?.(reply.code);
      }, 0);
      callback(null, made.stream);
    }),
  };
  return { client, commands };
};

describe('dirTrustErrorOf', () => {
  it('执行用户自己的 755 目录可信', () => {
    expect(dirTrustErrorOf('deploy 755 directory\n', 'deploy')).toBeNull();
  });

  it('root 的目录可信（属主是 root 就不是被抢先创建的）', () => {
    expect(dirTrustErrorOf('root 755 directory', 'deploy')).toBeNull();
    expect(dirTrustErrorOf('root 755 directory', 'root')).toBeNull();
  });

  it('/tmp 那样人人可写但带 sticky 位的目录可信：只有属主能改名或删除自己的条目', () => {
    expect(dirTrustErrorOf('root 1777 directory', 'deploy')).toBeNull();
    expect(dirTrustErrorOf('deploy 1777 directory', 'deploy')).toBeNull();
  });

  it('属主是别的用户（被抢先创建）时拒绝', () => {
    expect(dirTrustErrorOf('attacker 755 directory', 'root')).toContain('属主是 attacker');
    expect(dirTrustErrorOf('attacker 755 directory', 'deploy')).toContain('属主是 attacker');
  });

  it('其他用户可写又没有 sticky 位时拒绝：批次目录建好后能被改名换掉', () => {
    expect(dirTrustErrorOf('root 777 directory', 'root')).toContain('权限是 777');
    expect(dirTrustErrorOf('deploy 775 directory', 'deploy')).toContain('权限是 775');
  });

  it('符号链接时拒绝：链接能把写入引到别人的目录里', () => {
    expect(dirTrustErrorOf(`root 777 symbolic link to '/data/hot'`, 'root')).toContain('不是真实目录');
  });

  it('输出读不懂时拒绝（不知道就当不可信）', () => {
    expect(dirTrustErrorOf('', 'root')).toContain('读不出属主与权限');
    expect(dirTrustErrorOf('root\n', 'root')).toContain('读不出属主与权限');
  });
});

describe('assertTrustedDir', () => {
  it('发的是 LC_ALL=C 的 stat，按登录用户判断', async () => {
    const { client, commands } = makeStatClient({ stdout: 'root 755 directory\n', code: 0 });
    await expect(
      assertTrustedDir(client as unknown as Parameters<typeof assertTrustedDir>[0], '/tmp/hotdeploy', 'root', 5000),
    ).resolves.toBeUndefined();
    expect(commands).toHaveLength(1);
    expect(commands[0]).toBe(`LC_ALL=C stat -c '${DIR_STAT_FORMAT}' '/tmp/hotdeploy'`);
  });

  it('目录不可信时以原因拒绝，一个字节都不写', async () => {
    const { client } = makeStatClient({ stdout: 'attacker 777 directory\n', code: 0 });
    await expect(
      assertTrustedDir(client as unknown as Parameters<typeof assertTrustedDir>[0], '/tmp/hotdeploy', 'root', 5000),
    ).rejects.toThrow('远端目录 /tmp/hotdeploy 的属主是 attacker');
  });

  it('stat 自己失败时拒绝：确认不了就不写', async () => {
    const { client } = makeStatClient({ stdout: '', code: 1 });
    await expect(
      assertTrustedDir(client as unknown as Parameters<typeof assertTrustedDir>[0], '/tmp/hotdeploy', 'root', 5000),
    ).rejects.toThrow('无法确认远端目录 /tmp/hotdeploy 的属主与权限');
  });
});
