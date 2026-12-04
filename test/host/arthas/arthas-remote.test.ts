/**
 * @file 远端 Arthas 操作的单测：端口顺延、类未加载、retransform 失败、版本解析、探测
 *
 * 不连真实服务器：用 test/host/fake-ssh.ts 的假 ssh2 通道，
 * 应答内容直接用 test/fixtures/arthas/arthas-output/ 里的实测样本。
 */
// 注意 import 顺序：本模块要在被测模块之前被求值，才能先把假的 ssh2 Client 装上
import { fakeSsh, makeDirectClient, type CommandReply } from '../fake-ssh.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  decompileClass,
  dumpRunningClass,
  fetchClassLoaderHash,
  probe,
  retransformClass,
  runArthasCommand,
} from '../../../public/host/arthas/arthas-remote.js';

/** 本测试文件的 file URL。先存进变量再用：直接写 new URL('…', import.meta.url) 会被 Vite 当成静态资源引用而改写 */
const TEST_FILE_URL = import.meta.url;

/**
 * 读一份 Arthas 实测样本
 * @param name - 样本文件名
 * @returns 样本内容
 */
const sample = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../../fixtures/arthas/arthas-output/${name}`, TEST_FILE_URL)), 'utf8');

/** 目标节点的参数 */
const TARGET = {
  javaPath: 'java',
  bootJarPath: '/app/arthas/arthas-boot.jar',
  version: '3.7.3',
  pid: 93015,
  telnetPort: 51012,
  timeoutMs: 5000,
  onOutput: (): void => {},
};

/** 空应答 */
const empty = (): CommandReply => ({ stdout: '', stderr: '', code: 0 });

beforeEach(() => {
  fakeSsh.reset();
  fakeSsh.respond = empty;
});

describe('runArthasCommand（端口顺延）', () => {
  it('端口被占用时端口加 1 重试', async () => {
    let calls = 0;
    fakeSsh.respond = (_command) => {
      calls += 1;
      if (calls === 1) return { stdout: sample('07-port-conflict-raw.txt'), stderr: '', code: 0 };
      return { stdout: sample('01-sc-d-raw.txt'), stderr: '', code: 0 };
    };
    const client = makeDirectClient(fakeSsh);
    const result = await runArthasCommand(client, TARGET, 'sc -d demo.MathGame');
    expect(result.telnetPort).toBe(51013);
    expect(calls).toBe(2);
    // 两条命令的端口不一样
    expect(fakeSsh.commands[0]).toContain("'51012'");
    expect(fakeSsh.commands[1]).toContain("'51013'");
  });

  it('连续冲突超过重试次数时报错', async () => {
    fakeSsh.respond = (): CommandReply => ({
      stdout: sample('07-port-conflict-raw.txt'),
      stderr: '',
      code: 0,
    });
    const client = makeDirectClient(fakeSsh);
    await expect(runArthasCommand(client, TARGET, 'sc -d demo.MathGame')).rejects.toThrow(
      '连续 4 次都被占用',
    );
  });
});

describe('fetchClassLoaderHash', () => {
  it('取到 classLoaderHash', async () => {
    fakeSsh.respond = (): CommandReply => ({ stdout: sample('01-sc-d-raw.txt'), stderr: '', code: 0 });
    const client = makeDirectClient(fakeSsh);
    const result = await fetchClassLoaderHash(client, TARGET, 'demo.MathGame');
    expect(result.hash).toBe('70dea4e');
    expect(result.hashes).toEqual(['70dea4e']);
  });

  it('类未被加载时明确报错', async () => {
    fakeSsh.respond = (): CommandReply => ({ stdout: sample('02-sc-not-loaded-raw.txt'), stderr: '', code: 0 });
    const client = makeDirectClient(fakeSsh);
    await expect(fetchClassLoaderHash(client, TARGET, 'demo.NotLoadedClass')).rejects.toThrow('未被加载');
  });

  it('--select 匹配不到进程时按失败处理', async () => {
    fakeSsh.respond = (): CommandReply => ({ stdout: sample('08-select-dead-pid-raw.txt'), stderr: '', code: 0 });
    const client = makeDirectClient(fakeSsh);
    await expect(fetchClassLoaderHash(client, TARGET, 'demo.MathGame')).rejects.toThrow('匹配不到该 PID');
  });
});

describe('retransformClass', () => {
  it('成功：size 与上传的 class 文件数一致', async () => {
    fakeSsh.respond = (): CommandReply => ({
      stdout: sample('04-retransform-success-raw.txt'),
      stderr: '',
      code: 0,
    });
    const client = makeDirectClient(fakeSsh);
    const result = await retransformClass(client, TARGET, '70dea4e', ['/tmp/x/MathGame.class']);
    expect(result.ok).toBe(true);
    expect(result.size).toBe(1);
  });

  it('失败：退出码仍是 0，只能看输出', async () => {
    fakeSsh.respond = (): CommandReply => ({
      stdout: sample('05-retransform-fail-struct-raw.txt'),
      stderr: '',
      code: 0,
    });
    const client = makeDirectClient(fakeSsh);
    const result = await retransformClass(client, TARGET, '70dea4e', ['/tmp/x/MathGame.class']);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('attempted to add a method');
  });
});

describe('dumpRunningClass 与 decompileClass', () => {
  /** dump 的落盘目录 */
  const DUMP_DIR = '/tmp/hr-dump-1';

  /** 落盘位置：<目录>/<ClassLoader 类名>-<hash>/<相对路径> */
  const DUMPED_PATH = `${DUMP_DIR}/sun.misc.Launcher$AppClassLoader-70dea4e/demo/MathGame.class`;

  /** find 命令的关键片段：按相对路径到落盘目录里找文件 */
  const FIND = ' -type f -path ';

  it('dump：返回 find 找到的落盘文件路径', async () => {
    fakeSsh.respond = (command) =>
      command.includes(FIND)
        ? { stdout: `${DUMPED_PATH}\n`, stderr: '', code: 0 }
        : { stdout: sample('10-dump-success-raw.txt'), stderr: '', code: 0 };
    const client = makeDirectClient(fakeSsh);
    const path = await dumpRunningClass(client, TARGET, 'demo.MathGame', '70dea4e', DUMP_DIR);
    expect(path).toBe(DUMPED_PATH);
    // dump 命令带上 hash、落盘目录与类名（Arthas 命令在参数位里，命令内的单引号被转义成 '\''）
    expect(fakeSsh.commands[0]).toContain('dump -c 70dea4e -d');
    expect(fakeSsh.commands[0]).toContain(DUMP_DIR);
    expect(fakeSsh.commands[0]).toContain('demo.MathGame');
    // 找文件按相对路径找，不去解析被终端折行的 LOCATION 列
    expect(fakeSsh.commands[1]).toContain(`'demo/MathGame.class'`);
  });

  it('dump：类未被加载时报错（失败提示在 Affect 行之后，只能从完整输出里认）', async () => {
    fakeSsh.respond = (): CommandReply => ({ stdout: sample('11-dump-no-class-raw.txt'), stderr: '', code: 0 });
    const client = makeDirectClient(fakeSsh);
    await expect(dumpRunningClass(client, TARGET, 'demo.NotExist', '70dea4e', DUMP_DIR)).rejects.toThrow('dump 失败');
    await expect(dumpRunningClass(client, TARGET, 'demo.NotExist', '70dea4e', DUMP_DIR)).rejects.toThrow('No class found for');
    // 没有去找文件
    expect(fakeSsh.commands.some((command) => command.includes(FIND))).toBe(false);
  });

  it('dump：arthas-boot 自己失败（没有回显行）时按 boot 的失败原因报', async () => {
    fakeSsh.respond = (): CommandReply => ({ stdout: sample('08-select-dead-pid-raw.txt'), stderr: '', code: 0 });
    const client = makeDirectClient(fakeSsh);
    await expect(dumpRunningClass(client, TARGET, 'demo.MathGame', '70dea4e', DUMP_DIR)).rejects.toThrow('匹配不到该 PID');
  });

  it('dump：输出正常但按相对路径找不到落盘文件时报错', async () => {
    fakeSsh.respond = (command) =>
      command.includes(FIND)
        ? { stdout: '', stderr: `find: ${DUMP_DIR}: No such file or directory\n`, code: 1 }
        : { stdout: sample('10-dump-success-raw.txt'), stderr: '', code: 0 };
    const client = makeDirectClient(fakeSsh);
    await expect(dumpRunningClass(client, TARGET, 'demo.MathGame', '70dea4e', DUMP_DIR)).rejects.toThrow(
      '没有落盘 demo/MathGame.class',
    );
  });

  it('独立反编译：退出码非 0 时把标准错误里的原因带出来', async () => {
    fakeSsh.respond = (): CommandReply => ({
      stdout: '',
      stderr: 'not a class file: /tmp/x/A.class\n',
      code: 1,
    });
    const client = makeDirectClient(fakeSsh);
    await expect(
      decompileClass(client, {
        javaPath: 'java',
        version: '3.7.3',
        remoteDir: '/tmp/x',
        classFilePath: '/tmp/x/A.class',
        timeoutMs: 5000,
      }),
    ).rejects.toThrow('not a class file');
  });

  it('独立反编译：成功时返回源码', async () => {
    fakeSsh.respond = (): CommandReply => ({
      stdout: 'public class A {\n}\n',
      stderr: '',
      code: 0,
    });
    const client = makeDirectClient(fakeSsh);
    const source = await decompileClass(client, {
      javaPath: 'java',
      version: '3.7.3',
      remoteDir: '/tmp/x',
      classFilePath: '/tmp/x/A.class',
      timeoutMs: 5000,
    });
    expect(source).toBe('public class A {\n}');
  });
});

// resolveArthasVersion 的用例在 arthas/remote/resolve-version.test.ts（这个文件放不下）

describe('probe', () => {
  const SERVER = {
    host: '192.168.1.101',
    port: 22,
    username: 'root',
    authType: 'password' as const,
    password: 'secret',
    privateKeyPath: '',
    passphrase: '',
    javaPath: 'java',
    bootJarPath: '/app/arthas/arthas-boot.jar',
  };

  it('连上时给出进程列表与环境信息', async () => {
    fakeSsh.respond = (): CommandReply => ({
      stdout: readFileSync(
        fileURLToPath(new URL('../../fixtures/arthas/probe-output.txt', TEST_FILE_URL)),
        'utf8',
      ),
      stderr: '',
      code: 0,
    });
    const result = await probe(SERVER);
    expect(result.ok).toBe(true);
    if (result.ok) {
      // 样本的 JAVA 段带 Picked up JAVA_TOOL_OPTIONS 一行，版本号在第二行
      expect(result.env.javaVersion).toBe('1.8.0_332');
      expect(result.env.arthasVersions).toEqual(['3.7.3']);
      // pid 比列宽短的进程（行首有空格）也必须在列表里：漏掉的就是目标节点
      expect(result.processes.map((item) => item.pid)).toEqual([31012, 31055, 22031, 22104, 31200, 7001, 123]);
    }
  });

  it('输出不完整时给出失败原因', async () => {
    fakeSsh.respond = (): CommandReply => ({ stdout: '没有标记', stderr: '', code: 0 });
    const result = await probe(SERVER);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('@@HR:END');
  });
});
