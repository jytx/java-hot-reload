/**
 * @file 探测命令的端到端回归：把构造出来的探测命令交给本机 shell 真实执行，再解析它的输出
 *
 * 纯函数的单测只能证明「给定文本能解析对」；这里证明的是「命令真实跑出来的文本，解析器也认得」。
 * 远端没有 java 与 arthas-boot.jar，所以用一个 shell 脚本冒充 java：
 * 它要像真 JVM 一样，在设了 JAVA_TOOL_OPTIONS 时先往 stderr 打一行 `Picked up JAVA_TOOL_OPTIONS: …`。
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseProbeOutput } from '../../../public/host/arthas/probe-parse.js';
import { probeCommand } from '../../../public/host/arthas/remote-script.js';

/** 冒充 java 的脚本：`-version` 时先往 stderr 打印 JAVA_TOOL_OPTIONS，再往 stdout 打印版本号 */
const FAKE_JAVA = [
  '#!/bin/sh',
  'echo "Picked up JAVA_TOOL_OPTIONS: -Dfile.encoding=UTF-8" >&2',
  'echo "openjdk version \\"1.8.0_332\\""',
  '',
].join('\n');

/** 冒充 java 的脚本：只打印版本号（没设 JAVA_TOOL_OPTIONS 的普通机器） */
const FAKE_JAVA_PLAIN = '#!/bin/sh\necho "openjdk version \\"17.0.1\\" 2021-10-19"\n';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hr-probe-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * 装一个冒充 java 的脚本
 * @param content - 脚本内容
 * @returns 脚本的绝对路径
 */
const installFakeJava = (content: string): string => {
  const path = join(dir, 'java');
  writeFileSync(path, content);
  chmodSync(path, 0o755);
  return path;
};

/**
 * 真实执行一次探测命令
 * @param javaPath - 冒充 java 的脚本
 * @returns 探测命令的完整标准输出
 */
const runProbe = (javaPath: string): string =>
  execFileSync('/bin/sh', ['-c', probeCommand(javaPath, '/nonexistent/arthas-boot.jar')], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, JAVA_TOOL_OPTIONS: '-Dfile.encoding=UTF-8' },
  });

describe('探测命令的真实输出', () => {
  it('设了 JAVA_TOOL_OPTIONS 时版本号在第二行，照样能解析出来', () => {
    const output = runProbe(installFakeJava(FAKE_JAVA));
    const parsed = parseProbeOutput(output);
    expect(parsed).not.toBeNull();
    // `Picked up JAVA_TOOL_OPTIONS` 那一行不能把版本号挤掉：截断成只看第一行时这里会是 null，
    // 整个热更新都会因为「无法确定目标 JVM 版本」而做不了
    expect(parsed?.env.javaVersion).toBe('1.8.0_332');
  });

  it('没设 JAVA_TOOL_OPTIONS 的机器照常解析', () => {
    const output = runProbe(installFakeJava(FAKE_JAVA_PLAIN));
    expect(parseProbeOutput(output)?.env.javaVersion).toBe('17.0.1');
  });

  it('java 路径不对时探测输出仍然完整（有 END 标记），只是取不到版本号', () => {
    const output = runProbe('/nonexistent/java');
    const parsed = parseProbeOutput(output);
    expect(parsed).not.toBeNull();
    expect(parsed?.env.javaVersion).toBeNull();
  });
});

describe('探测命令的 ps 写法', () => {
  it('ps 的列名后面不帶「=」：老版本 procps 不认空表头', () => {
    const command = probeCommand('java', '/app/arthas/arthas-boot.jar');
    // 「ps -eo pid=,user=,lstart=,args=」这种空表头写法是 procps-ng 4.x 才有的，
    // 3.3.10 会把它当成一个列名，只打印出 PID 一列 —— user 与命令行全丢，
    // 后面一个 java 进程都解析不出来，界面只剩「没有匹配到目标进程」
    expect(command).not.toContain('pid=');
    expect(command).toContain('pid,user,lstart,args');
    // 命令行不按宽度截断：启动参数动辄上千字，截断了就匹配不上
    expect(command).toContain('-ww');
  });
});
