/**
 * @file 依赖 classpath 缓存的单测：命中、失效、失败也要记住
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  cacheKeyOf,
  readCache,
  resolveClasspathOf,
  writeCache,
} from '../../../public/host/build/classpath-cache.js';

/**
 * 造一个临时工程（带 pom.xml）与缓存目录
 * @returns 工程根目录、模块目录与缓存目录
 */
const makeProject = (): { root: string; moduleDir: string; cacheDir: string } => {
  const root = mkdtempSync(join(tmpdir(), 'hr-cp-'));
  const moduleDir = 'demo-order';
  mkdirSync(join(root, moduleDir), { recursive: true });
  writeFileSync(join(root, moduleDir, 'pom.xml'), '<project></project>', 'utf8');
  return { root, moduleDir, cacheDir: mkdtempSync(join(tmpdir(), 'hr-cp-cache-')) };
};

/**
 * 假的进程启动：跑一次 mvn dependency:build-classpath 就把 classpath 写出来
 * @param classpath - 要写出的 classpath 内容
 * @param exitCode - 退出码
 * @returns 启动函数与调用记录
 */
const makeSpawn = (classpath: string, exitCode: number) => {
  const calls: { command: string; args: string[] }[] = [];
  const spawn = vi.fn((command: string, args: string[]) => {
    calls.push({ command, args });
    const handlers: Record<string, (payload?: unknown) => void> = {};
    setTimeout(() => {
      if (exitCode === 0) {
        const outputArg = args.find((arg) => arg.startsWith('-Dmdep.outputFile='));
        if (outputArg !== undefined) {
          const file = outputArg.slice('-Dmdep.outputFile='.length);
          mkdirSync(join(file, '..'), { recursive: true });
          writeFileSync(file, classpath, 'utf8');
        }
      }
      handlers.close?.(exitCode);
    }, 0);
    return {
      stdout: { on: (): void => {} },
      stderr: { on: (): void => {} },
      on: (event: string, handler: (payload?: unknown) => void): void => {
        handlers[event] = handler;
      },
      kill: (): void => {},
    };
  });
  return { spawn, calls };
};

/** 项目配置 */
const makeProjectConfig = (root: string) => ({
  rootPath: root,
  mvnPath: 'mvn',
  javaHome: '/jdk8',
  mvnArgs: ['-o', '-q'],
});

describe('cacheKeyOf', () => {
  it('同一个工程里的同名模块是两份 classpath，要分开缓存', () => {
    expect(cacheKeyOf('/code/a', 'mod')).toBe(cacheKeyOf('/code/a', 'mod'));
    expect(cacheKeyOf('/code/a', 'mod')).not.toBe(cacheKeyOf('/code/b', 'mod'));
    expect(cacheKeyOf('/code/a', 'mod1')).not.toBe(cacheKeyOf('/code/a', 'mod2'));
  });
});

describe('readCache / writeCache', () => {
  it('写进去的能读出来', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hr-cp-'));
    const file = join(dir, 'a.json');
    writeCache(file, { pomMtime: 123, classpath: '/a.jar:/b.jar', error: null });
    expect(readCache(file)).toEqual({ pomMtime: 123, classpath: '/a.jar:/b.jar', error: null });
  });

  it('文件不存在或内容不对时为 null', () => {
    expect(readCache(join(mkdtempSync(join(tmpdir(), 'hr-cp-')), 'missing.json'))).toBeNull();
    const dir = mkdtempSync(join(tmpdir(), 'hr-cp-'));
    const file = join(dir, 'bad.json');
    writeFileSync(file, 'not json', 'utf8');
    expect(readCache(file)).toBeNull();
  });

  it('记着失败的那个也读得出来', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hr-cp-'));
    const file = join(dir, 'a.json');
    writeCache(file, { pomMtime: 1, classpath: '', error: 'mvn 跑不通' });
    expect(readCache(file)).toEqual({ pomMtime: 1, classpath: '', error: 'mvn 跑不通' });
  });
});

describe('resolveClasspathOf', () => {
  it('第一次生成并缓存，第二次直接用缓存不再跑 mvn', async () => {
    const { root, moduleDir, cacheDir } = makeProject();
    const { spawn, calls } = makeSpawn('/deps/a.jar:/deps/b.jar', 0);

    const first = await resolveClasspathOf({
      project: makeProjectConfig(root),
      moduleDir,
      dataDir: cacheDir,
      onLine: () => {},
      spawn,
      env: {},
      timeoutMs: 5000,
    });
    expect(first.classpath).toBe('/deps/a.jar:/deps/b.jar');
    expect(first.cached).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.join(' ')).toContain('dependency:build-classpath');

    const second = await resolveClasspathOf({
      project: makeProjectConfig(root),
      moduleDir,
      dataDir: cacheDir,
      onLine: () => {},
      spawn,
      env: {},
      timeoutMs: 5000,
    });
    expect(second.classpath).toBe('/deps/a.jar:/deps/b.jar');
    expect(second.cached).toBe(true);
    // 只跑过一次 mvn
    expect(calls).toHaveLength(1);
  });

  it('pom 变了就重新生成：依赖改了还用旧 classpath 会缺依赖', async () => {
    const { root, moduleDir, cacheDir } = makeProject();
    const { spawn, calls } = makeSpawn('/deps/a.jar', 0);

    await resolveClasspathOf({
      project: makeProjectConfig(root),
      moduleDir,
      dataDir: cacheDir,
      onLine: () => {},
      spawn,
      env: {},
      timeoutMs: 5000,
    });
    // 改一下 pom（内容变了，修改时间也变了）
    writeFileSync(join(root, moduleDir, 'pom.xml'), '<project><dependencies/></project>', 'utf8');

    const second = await resolveClasspathOf({
      project: makeProjectConfig(root),
      moduleDir,
      dataDir: cacheDir,
      onLine: () => {},
      spawn,
      env: {},
      timeoutMs: 5000,
    });
    expect(second.cached).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it('生成失败要记住：下次直接抛，不再白跑一遍 mvn（9 秒）', async () => {
    const { root, moduleDir, cacheDir } = makeProject();
    const { spawn, calls } = makeSpawn('', 1);

    await expect(
      resolveClasspathOf({
        project: makeProjectConfig(root),
        moduleDir,
        dataDir: cacheDir,
        onLine: () => {},
        spawn,
        env: {},
        timeoutMs: 5000,
      }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);

    // 第二次不再跑 mvn：失败被记住了
    await expect(
      resolveClasspathOf({
        project: makeProjectConfig(root),
        moduleDir,
        dataDir: cacheDir,
        onLine: () => {},
        spawn,
        env: {},
        timeoutMs: 5000,
      }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it('缓存写在给定的目录下', async () => {
    const { root, moduleDir, cacheDir } = makeProject();
    const { spawn } = makeSpawn('/deps/a.jar', 0);

    await resolveClasspathOf({
      project: makeProjectConfig(root),
      moduleDir,
      dataDir: cacheDir,
      onLine: () => {},
      spawn,
      env: {},
      timeoutMs: 5000,
    });

    expect(existsSync(join(cacheDir, 'cache', 'classpath'))).toBe(true);
  });
});
