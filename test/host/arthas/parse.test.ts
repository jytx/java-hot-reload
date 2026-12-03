/**
 * @file Arthas 命令输出解析的单测
 *
 * 解析依据是 2026-12-02 用 Arthas 3.7.3 官方包实测采集的真实输出，
 * 这里直接读 test/fixtures/arthas/arthas-output/ 下的样本（逐字节复制自 discuss 目录）。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  extractCommandOutput,
  normalizeSource,
  parseAttachSkipPort,
  parseBootVersion,
  parseClassLoaderHashes,
  parseDumpFailure,
  parsePortConflict,
  parseRetransformResult,
  parseScResult,
  parseSelectFailure,
} from '../../../public/host/arthas/parse.js';

/** 本测试文件的 file URL。先存进变量再用：直接写 new URL('…', import.meta.url) 会被 Vite 当成静态资源引用而改写 */
const TEST_FILE_URL = import.meta.url;

/** ANSI 颜色码（ESC + [1;31m） */
const ESC = "\u001b";

/**
 * 读一份 Arthas 实测样本
 * @param name - 样本文件名（在 arthas-output 目录下）
 * @returns 样本内容
 */
const sample = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../../fixtures/arthas/arthas-output/${name}`, TEST_FILE_URL)), 'utf8');

describe('extractCommandOutput', () => {
  it('sc -d：取回显行之后、Affect 行之前的命令输出', () => {
    const output = extractCommandOutput(sample('01-sc-d-raw.txt'));
    expect(output).not.toBeNull();
    expect(output).toContain('classLoaderHash   70dea4e');
    expect(output).toContain('code-source       /private/tmp/arthas-lab/pkg/math-game.jar');
    // Affect 行与提示符都不算命令输出
    expect(output).not.toContain('Affect(row-cnt:');
    expect(output).not.toContain('[arthas@93015]$');
  });

  it('retransform 成功：输出到成功行与类名行', () => {
    const output = extractCommandOutput(sample('04-retransform-success-raw.txt'));
    expect(output).toBe('retransform success, size: 1, classes:\ndemo.MathGame');
  });

  it('dump：落盘结果表原样取出；类未被加载时命令输出是空串（失败提示打在 Affect 行之后）', () => {
    const output = extractCommandOutput(sample('10-dump-success-raw.txt'));
    expect(output).not.toBeNull();
    expect(output).toContain('HASHCODE  CLASSLOADER');
    // LOCATION 一列被终端宽度折成多行（KitchenSink.class 被拆成 KitchenSink.cla + ss），所以落盘路径不解析它
    expect(output).toContain('hr-dump/');
    expect(output).not.toContain('Affect(row-cnt:');
    expect(output).not.toContain('[arthas@60525]$');
    expect(extractCommandOutput(sample('11-dump-no-class-raw.txt'))).toBe('');
  });

  it('没有回显行（arthas-boot 自己就失败了）时返回 null', () => {
    expect(extractCommandOutput(sample('07-port-conflict-raw.txt'))).toBeNull();
    expect(extractCommandOutput(sample('08-select-dead-pid-raw.txt'))).toBeNull();
    expect(extractCommandOutput('')).toBeNull();
  });

  it('连续解析时 Affect 行始终被认出来：判断用的正则不能带着上一次的匹配位置', () => {
    // 第一次：回显行后紧跟 Affect 行，匹配成功。若正则带 g 标志，lastIndex 会停在这一行的中间
    const echoThenAffect = '[arthas@93015]$ sc -d demo.A | plaintext\nAffect(row-cnt:0) cost in 11 ms.\n';
    expect(extractCommandOutput(echoThenAffect)).toBe('');
    // 第二次：命令输出为空，回显行后直接又是 Affect 行——它不能被当成命令输出
    expect(extractCommandOutput(echoThenAffect)).toBe('');
    // 第三次：正常输出，Affect 行截掉
    const withOutput = '[arthas@93015]$ sc -d demo.A | plaintext\n classLoaderHash   70dea4e\nAffect(row-cnt:1) cost in 11 ms.\n';
    expect(extractCommandOutput(withOutput)).toBe(' classLoaderHash   70dea4e');
  });
});

describe('parseDumpFailure', () => {
  it('dump 成功时没有失败提示', () => {
    expect(parseDumpFailure(sample('10-dump-success-raw.txt'))).toBeNull();
  });

  it('类未被加载：失败提示在 Affect 行之后，从完整输出里找得到', () => {
    expect(parseDumpFailure(sample('11-dump-no-class-raw.txt'))).toBe('No class found for: demo3.NotExist');
  });

  it('落盘失败、匹配到太多类、处理出错、落盘目录不是目录都认得', () => {
    // 提示文案取自 Arthas 3.7.2 与 4.3.6 的 DumpClassCommand（两版一致）
    const bootOutput = (notice: string): string =>
      `[arthas@93015]$ dump -c 70dea4e -d /tmp/hr-dump demo.A | plaintext\nAffect(row-cnt:0) cost in 1 ms.\n${notice}\n[arthas@93015]$ \n`;
    expect(parseDumpFailure(bootOutput('dump: fail to dump classes: [class demo.A]'))).toContain('fail to dump classes');
    expect(parseDumpFailure(bootOutput('Found more than 50 class for: demo.A, Please Try to specify the classloader'))).toContain('more than 50 class');
    expect(parseDumpFailure(bootOutput('processing error'))).toBe('processing error');
    const notDirectory =
      '[arthas@93015]$ dump -c 70dea4e -d /tmp/x demo.A | plaintext\n/tmp/x :is not a directory, please check it\n[arthas@93015]$ \n';
    expect(parseDumpFailure(notDirectory)).toBe('/tmp/x :is not a directory, please check it');
  });

  it('正常输出不误判：其它命令的输出里出现 processing error 之类的词也不算 dump 失败', () => {
    expect(parseDumpFailure(sample('01-sc-d-raw.txt'))).toBeNull();
    expect(parseDumpFailure(sample('10-dump-success-raw.txt').split('\n').slice(1).join('\n'))).toBeNull();
  });
});

describe('parseClassLoaderHashes / parseScResult', () => {
  it('sc -d：取到 classLoaderHash', () => {
    const raw = sample('01-sc-d-raw.txt');
    expect(parseClassLoaderHashes(extractCommandOutput(raw) ?? '')).toEqual(['70dea4e']);
    const sc = parseScResult(raw);
    expect(sc.loaded).toBe(true);
    expect(sc.hashes).toEqual(['70dea4e']);
    expect(sc.rowCount).toBe(1);
  });

  it('sc -d：类未被加载（row-cnt:0，没有 hash 行）', () => {
    const raw = sample('02-sc-not-loaded-raw.txt');
    expect(parseClassLoaderHashes(extractCommandOutput(raw) ?? '')).toEqual([]);
    const sc = parseScResult(raw);
    expect(sc.loaded).toBe(false);
    expect(sc.hashes).toEqual([]);
    expect(sc.rowCount).toBe(0);
  });

  it('多个不同 hash 时按出现顺序全部列出，重复 hash 只保留一次', () => {
    const output = ' classLoaderHash   70dea4e\n classLoaderHash   1b6d3586\n classLoaderHash   70dea4e\n';
    expect(parseClassLoaderHashes(output)).toEqual(['70dea4e', '1b6d3586']);
  });
});

describe('parseRetransformResult', () => {
  it('成功：size 与上传的 class 文件数一致', () => {
    const output = extractCommandOutput(sample('04-retransform-success-raw.txt')) ?? '';
    const result = parseRetransformResult(output);
    expect(result.ok).toBe(true);
    expect(result.size).toBe(1);
    expect(result.error).toBeNull();
    expect(result.message).toBe('retransform success, size: 1, classes:');
    // NodeResult.message 按契约只保留最后一个非空行，日志摘要仍用 success 行。
    expect(result.lastLine).toBe('demo.MathGame');
  });

  it('失败：结构变更时 Arthas 给出 retransform error! 与原因', () => {
    const output = extractCommandOutput(sample('05-retransform-fail-struct-raw.txt')) ?? '';
    const result = parseRetransformResult(output);
    expect(result.ok).toBe(false);
    expect(result.size).toBeNull();
    expect(result.error).toBe(
      'java.lang.UnsupportedOperationException: class redefinition failed: attempted to add a method',
    );
    expect(result.lastLine).toBe(
      'retransform error! java.lang.UnsupportedOperationException: class redefinition failed: attempted to add a method',
    );
  });

  it('失败输出后面还有堆栈时，error 保留原因，lastLine 取最后一行', () => {
    const result = parseRetransformResult(
      'retransform error! java.lang.UnsupportedOperationException: boom\n\tat demo.A.run(A.java:1)',
    );
    expect(result.error).toBe('java.lang.UnsupportedOperationException: boom');
    expect(result.lastLine).toBe('at demo.A.run(A.java:1)');
  });

  it('没有 retransform 结果时按失败处理，原因取最后一行', () => {
    const result = parseRetransformResult('something went wrong\n最后一行');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('最后一行');
  });

  it('空输出也算失败', () => {
    const result = parseRetransformResult('');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('Arthas 没有返回 retransform 结果');
  });
});

describe('boot 提示信息', () => {
  it('端口冲突：解析出被占用的端口与两个进程号', () => {
    const conflict = parsePortConflict(sample('07-port-conflict-raw.txt'));
    expect(conflict).not.toBeNull();
    expect(conflict?.port).toBe(36589);
    expect(conflict?.usedByPid).toBe(93015);
    expect(conflict?.targetPid).toBe(94026);
  });

  it('没有端口冲突时返回 null', () => {
    expect(parsePortConflict(sample('01-sc-d-raw.txt'))).toBeNull();
  });

  it('--select 匹配不到进程时能识别出来', () => {
    expect(parseSelectFailure(sample('08-select-dead-pid-raw.txt'))).toBe(true);
    expect(parseSelectFailure(sample('01-sc-d-raw.txt'))).toBe(false);
  });

  it('目标进程已在监听端口的快路径提示', () => {
    expect(parseAttachSkipPort(sample('03-attach-skip-raw.txt'))).toBe(36589);
    expect(parseAttachSkipPort(sample('01-sc-d-raw.txt'))).toBeNull();
  });

  it('arthas-boot 自己的版本号', () => {
    expect(parseBootVersion(sample('01-sc-d-raw.txt'))).toBe('3.7.3');
    expect(parseBootVersion('没有版本信息')).toBeNull();
  });
});

describe('normalizeSource', () => {
  it('去掉行尾空格、裁掉首尾空行（行首缩进保留：源码的缩进是有意义的）', () => {
    expect(normalizeSource('\n\n  public class A {   \n}\n\n')).toBe('  public class A {\n}');
  });

  it('去掉 ANSI 颜色码与回车', () => {
    expect(normalizeSource(`${ESC}[1;31m红色${ESC}[0m\r\n`)).toBe('红色');
  });
});
