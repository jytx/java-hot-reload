/**
 * @file 执行前解析 Arthas 版本的单测：指定版本必须已装；自动时按 boot jar 的大版本挑
 *
 * 从 arthas-remote.test.ts 拆出来（那个文件已到 300 行的上限）。
 * 不连真实服务器：用 test/host/fake-ssh.ts 的假 ssh2 通道。
 */
// 注意 import 顺序：本模块要在被测模块之前被求值，才能先把假的 ssh2 Client 装上
import { fakeSsh, makeDirectClient, type CommandReply } from '../../fake-ssh.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { resolveArthasVersion } from '../../../../public/host/arthas/arthas-remote.js';

/**
 * 造一段带版本列表与 boot jar 版本号两段标记的应答（与 listVersionsCommand 的输出格式一致）
 * @param versions - 登录用户已装的版本
 * @param bootVersion - boot jar 自己的版本号；null 表示读不出来
 * @returns 应答
 */
const versionsReply = (versions: readonly string[], bootVersion: string | null): CommandReply => ({
  stdout: [
    '@@HR:LIB',
    ...versions,
    '@@HR:BOOTVER',
    ...(bootVersion === null ? [] : [`Implementation-Version: ${bootVersion}`]),
  ].join('\n'),
  stderr: '',
  code: 0,
});

/** 没指定版本的服务器 */
const SERVER = { arthasVersion: '', bootJarPath: '/app/arthas/arthas-boot.jar' };

beforeEach(() => {
  fakeSsh.reset();
  fakeSsh.respond = (): CommandReply => ({ stdout: '', stderr: '', code: 0 });
});

describe('resolveArthasVersion', () => {
  it('服务器配置里指定了版本时先确认目录存在，再直接使用', async () => {
    fakeSsh.respond = (): CommandReply => versionsReply(['3.7.3', '4.3.6'], '3.7.3');
    const client = makeDirectClient(fakeSsh);
    expect(await resolveArthasVersion(client, { ...SERVER, arthasVersion: '4.3.6' })).toBe('4.3.6');
    expect(fakeSsh.commands).toHaveLength(1);
    expect(fakeSsh.commands[0]).toContain('ls -1 "$HOME/.arthas/lib"');
  });

  it('指定版本未安装时拒绝执行，避免 boot 联网下载', async () => {
    fakeSsh.respond = (): CommandReply => versionsReply(['3.7.3'], '3.7.3');
    const client = makeDirectClient(fakeSsh);
    await expect(resolveArthasVersion(client, { ...SERVER, arthasVersion: '4.3.6' })).rejects.toThrow(
      '未安装 Arthas 版本 4.3.6',
    );
  });

  it('没指定时取与 boot jar 同一个大版本里最高的那个：3.x 的 boot 只认 3.x 的库', async () => {
    fakeSsh.respond = (): CommandReply => versionsReply(['3.7.3', '4.3.6', '3.6.0'], '3.7.3');
    const client = makeDirectClient(fakeSsh);
    // 装了更高的 4.3.6 也不能选它：boot 启动时对 --use-version 有大版本硬校验
    expect(await resolveArthasVersion(client, SERVER)).toBe('3.7.3');
  });

  it('boot 是 4.x 时取 4.x 里最高的那个', async () => {
    fakeSsh.respond = (): CommandReply => versionsReply(['3.7.3', '4.3.6', '4.3.0'], '4.3.6');
    const client = makeDirectClient(fakeSsh);
    expect(await resolveArthasVersion(client, SERVER)).toBe('4.3.6');
  });

  it('已装的版本都与 boot 不是一个的大版本时明确报错，不去挑另一个大版本的', async () => {
    fakeSsh.respond = (): CommandReply => versionsReply(['3.7.3', '3.6.0'], '4.3.6');
    const client = makeDirectClient(fakeSsh);
    await expect(resolveArthasVersion(client, SERVER)).rejects.toThrow('与 boot jar 的 4.x 不是同一个大版本');
  });

  it('读不到 boot jar 的版本号（服务器上没有 unzip 等）时退回取已装的最高版本', async () => {
    fakeSsh.respond = (): CommandReply => versionsReply(['3.7.3', '4.3.6'], null);
    const client = makeDirectClient(fakeSsh);
    expect(await resolveArthasVersion(client, SERVER)).toBe('4.3.6');
  });

  it('应答里没有标记（只有版本列表）时也按最高版本处理', async () => {
    fakeSsh.respond = (): CommandReply => ({ stdout: '3.7.3\n4.3.6\n', stderr: '', code: 0 });
    const client = makeDirectClient(fakeSsh);
    expect(await resolveArthasVersion(client, SERVER)).toBe('4.3.6');
  });

  it('一个版本都没有时提示去 Arthas 页安装', async () => {
    const client = makeDirectClient(fakeSsh);
    await expect(resolveArthasVersion(client, SERVER)).rejects.toThrow('页安装后再执行');
  });
});
