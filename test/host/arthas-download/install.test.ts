/**
 * @file 推送安装测试：远端命令构造、已装同版本跳过、解压回退到 jar、boot jar 不覆盖
 */
import { describe, expect, it } from 'vitest';
import {
  REQUIRED_JARS,
  remoteCommand,
  buildListInstalledCommand,
  buildUnzipDetectCommand,
  buildExtractCommand,
  buildFlattenCommand,
  buildJarCheckCommand,
  buildBootJarCheckCommand,
  buildCopyBootJarCommand,
  buildReplaceBootJarCommand,
  buildStatDirCommand,
  buildCleanupCommand,
  parseInstalledVersions,
} from '../../../public/host/arthas-download/install-commands.js';
import { installToServer } from '../../../public/host/arthas-download/install.js';
import { makeFakeRemote, makeInstallServer } from './helpers';

/** 测试用的版本号 */
const VERSION = '3.7.3';

/** 本地包路径（远端不会真的读它，只看上传记录） */
const PACKAGE_PATH = '/tmp/local/arthas-packaging-3.7.3-bin.zip';

describe('remoteCommand', () => {
  it('脚本与参数各自单引号转义，参数用 $1、$2 引用', () => {
    const command = remoteCommand('echo "$1 $2"', ['a b', "it's"]);
    expect(command).toBe("bash -c 'echo \"$1 $2\"' hr 'a b' 'it'\\''s'");
  });

  it('没有参数时只有脚本', () => {
    expect(remoteCommand('ls -1', [])).toBe("bash -c 'ls -1' hr ");
  });
});

describe('命令构造', () => {
  it('列已安装版本：读 ~/.arthas/lib', () => {
    expect(buildListInstalledCommand()).toContain('ls -1 "$HOME/.arthas/lib"');
  });

  it('检测 unzip：有就回答 yes', () => {
    expect(buildUnzipDetectCommand()).toContain('command -v unzip');
  });

  it('有 unzip 时用 unzip 解压', () => {
    const command = buildExtractCommand(VERSION, '/tmp/a.zip', true);
    expect(command).toContain('unzip -q -o "$2" -d "$target"');
    expect(command).toContain('"$HOME/.arthas/lib/$1/arthas"');
  });

  it('没有 unzip 时退回 jar 解压', () => {
    const command = buildExtractCommand(VERSION, '/tmp/a.zip', false);
    expect(command).toContain('jar xf "$2"');
    expect(command).not.toContain('unzip');
  });

  it('搬平：把子目录里的 jar 复制到安装目录', () => {
    expect(buildFlattenCommand(VERSION)).toContain('find "$dir" -maxdepth 2 -name arthas-core.jar');
  });

  it('校验三个 jar：三个文件名都作为参数传过去', () => {
    const command = buildJarCheckCommand(VERSION);
    for (const name of REQUIRED_JARS) expect(command).toContain(`'${name}'`);
    expect(command).toContain('for f in "$@"');
  });

  it('boot jar：先问存在不存在，再决定要不要复制', () => {
    expect(buildBootJarCheckCommand('/app/arthas/arthas-boot.jar')).toContain('if [ -f "$1" ]');
    expect(buildCopyBootJarCommand(VERSION, '/app/arthas/arthas-boot.jar')).toContain('cp -f "$src" "$2"');
    expect(buildCopyBootJarCommand(VERSION, '/app/arthas/arthas-boot.jar')).toContain('exit 1');
  });

  it('替换 boot jar：换之前先备份，内容相同就不动', () => {
    const command = buildReplaceBootJarCommand(VERSION, '/app/arthas/arthas-boot.jar');
    // 备份：原文件另存一份带时间戳的
    expect(command).toContain('cp -f "$target" "$target.bak-$(date +%Y%m%d%H%M%S)"');
    // 内容完全相同时什么都不做（重复推同一版本不会堆出一串备份）
    expect(command).toContain('cmp -s "$src" "$target"');
    // 新文件放到位
    expect(command).toContain('cp -f "$src" "$target"');
    // 安装目录里没有 boot jar 时要报错，不能静默跳过
    expect(command).toContain('安装目录缺少 arthas-boot.jar');
  });

  it('清理上传目录用 rm -rf -- 开头，避免路径被当成选项', () => {
    expect(buildCleanupCommand('/tmp/hotdeploy/arthas-1')).toContain("rm -rf -- \"$1\"");
  });

  it('读上传根目录的属主、权限与类型：stat 前加 LC_ALL=C，输出才认得出 directory', () => {
    const command = buildStatDirCommand('/tmp/hotdeploy');
    expect(command).toContain('LC_ALL=C stat -c ');
    expect(command).toContain('%U %a %F');
    expect(command).toContain('"$1"');
    // 路径走参数位，单引号转义后交给 bash
    expect(command).toContain("hr '/tmp/hotdeploy'");
  });
});

describe('parseInstalledVersions', () => {
  it('只认形如 x.y.z 的目录名', () => {
    expect(parseInstalledVersions('3.7.3\n4.3.6\nnot-a-version\n')).toEqual(['3.7.3', '4.3.6']);
  });

  it('空输出得到空数组', () => {
    expect(parseInstalledVersions('')).toEqual([]);
  });
});

describe('installToServer', () => {
  it('已经装过同版本时直接跳过，不上传', async () => {
    const { remote, commands, uploads } = makeFakeRemote({ installed: '3.7.3\n4.3.6\n' });
    const result = await installToServer({
      server: makeInstallServer({}),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result).toEqual({ serverId: 's1', ok: true, skipped: true, error: null });
    expect(uploads).toHaveLength(0);
    expect(commands).toHaveLength(2);
  });

  it('库已装好时也能换 boot jar：用户想换的时候库往往早就装好了', async () => {
    const { remote, commands, uploads } = makeFakeRemote({ installed: '3.7.3\n' });
    const result = await installToServer({
      server: makeInstallServer({ updateBootJar: true }),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result).toEqual({ serverId: 's1', ok: true, skipped: true, error: null });
    // 库不用重传，但 boot jar 照样换掉了
    expect(uploads).toHaveLength(0);
    expect(commands.some((command) => command.includes('cmp -s "$src" "$target"'))).toBe(true);
  });

  it('正常安装：上传、解压、校验三个 jar、复制 boot jar、清理上传目录', async () => {
    const { remote, commands, uploads } = makeFakeRemote({ installed: '4.3.6\n' });
    const progresses: { received: number; total: number; done: boolean }[] = [];
    const result = await installToServer({
      server: makeInstallServer({}),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: (progress) =>
        progresses.push({ received: progress.received, total: progress.total, done: progress.done }),
    });

    expect(result).toEqual({ serverId: 's1', ok: true, skipped: false, error: null });
    // 上传：文件名对，属主是登录用户
    expect(uploads).toHaveLength(1);
    expect(uploads[0].localPath).toBe(PACKAGE_PATH);
    expect(uploads[0].remotePath).toMatch(/^\/tmp\/hotdeploy\/arthas-\d{14}-[0-9a-f]{6}\/arthas-packaging-3\.7\.3-bin\.zip$/);
    expect(uploads[0].owner).toBe('root');
    // 解压用 unzip
    expect(commands.some((command) => command.includes('unzip -q -o'))).toBe(true);
    // 校验三个 jar
    expect(commands.some((command) => command.includes('for f in "$@"'))).toBe(true);
    // boot jar 不存在时复制过去
    expect(commands.some((command) => command.includes('cp -f "$src" "$2"'))).toBe(true);
    // 上传目录最后被清掉
    expect(commands[commands.length - 1]).toContain('rm -rf --');
    // 进度：起止各一条，最后一条是完成
    expect(progresses[0]).toEqual({ received: 0, total: 1024, done: false });
    expect(progresses[progresses.length - 1]).toEqual({ received: 1024, total: 1024, done: true });
  });

  it('服务器上没有 unzip 时退回 jar 解压', async () => {
    const { remote, commands } = makeFakeRemote({ hasUnzip: false });
    const result = await installToServer({
      server: makeInstallServer({}),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(true);
    expect(commands.some((command) => command.includes('jar xf "$2"'))).toBe(true);
    expect(commands.some((command) => command.includes('unzip -q -o'))).toBe(false);
  });

  it('boot jar 已存在时不复制，不覆盖共用的文件', async () => {
    const { remote, commands } = makeFakeRemote({ bootJarExists: true });
    const result = await installToServer({
      server: makeInstallServer({}),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(true);
    expect(commands.some((command) => command.includes('cp -f "$src" "$2"'))).toBe(false);
  });

  it('开了「一并更新 boot jar」时：用新包里的 boot jar 换掉旧的', async () => {
    const { remote, commands } = makeFakeRemote({ bootJarExists: true });
    const result = await installToServer({
      server: makeInstallServer({ updateBootJar: true }),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(true);
    // 走的是替换命令（先备份再换），不是「已存在就不复制」那条
    expect(commands.some((command) => command.includes('cmp -s "$src" "$target"'))).toBe(true);
    expect(commands.some((command) => command.includes('cp -f "$target" "$target.bak-'))).toBe(true);
    // 换完再确认一次它在不在
    expect(commands.some((command) => command.includes('if [ -f "$1" ]; then echo yes'))).toBe(true);
  });

  it('没开开关时即便 boot jar 已存在也不动它', async () => {
    const { remote, commands } = makeFakeRemote({ bootJarExists: true });
    const result = await installToServer({
      server: makeInstallServer({ updateBootJar: false }),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(true);
    expect(commands.some((command) => command.includes('cmp -s "$src" "$target"'))).toBe(false);
  });

  it('替换 boot jar 失败时算失败，并给出原因', async () => {
    const { remote } = makeFakeRemote({
      bootJarExists: true,
      replaceBootJarError: 'Permission denied',
    });
    const result = await installToServer({
      server: makeInstallServer({ updateBootJar: true }),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('Permission denied');
  });

  it('没配 boot jar 路径时跳过复制，库照样装好', async () => {
    const { remote, commands } = makeFakeRemote({});
    const result = await installToServer({
      server: makeInstallServer({ bootJarPath: '' }),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(true);
    expect(commands.some((command) => command.includes('cp -f "$src" "$2"'))).toBe(false);
  });

  it('解压后缺少 jar 时算失败，并说明缺了哪些', async () => {
    const { remote } = makeFakeRemote({ jars: ['arthas-core.jar'] });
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
    expect(result.skipped).toBe(false);
    expect(result.error).toContain('arthas-agent.jar');
    expect(result.error).toContain('arthas-spy.jar');
  });

  it('连不上服务器时给出失败原因', async () => {
    const { remote } = makeFakeRemote({ connectError: 'connect ECONNREFUSED 192.168.1.101:22' });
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
    expect(result.error).toContain('ECONNREFUSED');
  });

  it('服务器没配上传目录时给出说明性错误', async () => {
    const { remote } = makeFakeRemote({});
    const result = await installToServer({
      server: makeInstallServer({ remoteWorkDir: '' }),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('未配置上传目录');
  });

  it('上传的字节进度逐条转成推送进度：不再只有「开始」与「总量」两条', async () => {
    const { remote } = makeFakeRemote({ installed: '4.3.6\n' });
    /** 收到的进度：已传字节数 */
    const received: number[] = [];
    const result = await installToServer({
      server: makeInstallServer({}),
      version: VERSION,
      packagePath: PACKAGE_PATH,
      size: 1024,
      remote,
      timeoutMs: 5000,
      onProgress: (progress) => received.push(progress.received),
    });

    expect(result.ok).toBe(true);
    // 0（开始）→ 512（写了一半）→ 1024（写完）：中间两条来自 upload 的字节进度回调；最后一条是完成
    expect(received).toEqual([0, 512, 1024, 1024]);
  });
});
