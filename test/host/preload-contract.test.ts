/**
 * @file preload.js 的契约测试：utools 别名适配，以及 window.services 的键与契约 HostServices 一一对应
 *
 * preload.js 经 Node 原生 require 加载。它依赖的 electron 只在宿主里存在，local-files 又会写磁盘，
 * 所以把这两个 host 模块用假模块顶替（注入 require.cache）——这里只验证 preload 的接线，
 * 不验证各模块的实现（它们各有自己的测试）。
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostApi, HostServices } from '../../src/types/host';

const cjsRequire = createRequire(import.meta.url);
/** 本测试文件的 file URL。先存进变量再用：直接写 new URL('…', import.meta.url) 会被 Vite 当成静态资源引用而改写 */
const TEST_FILE_URL = import.meta.url;
const HOST_DTS = fileURLToPath(new URL('../../src/types/host.d.ts', TEST_FILE_URL));
const DESKTOP_JS = fileURLToPath(new URL('../../public/host/desktop.js', TEST_FILE_URL));
const LOCAL_FILES_JS = fileURLToPath(new URL('../../public/host/local-files.js', TEST_FILE_URL));
const PRELOAD_JS = fileURLToPath(new URL('../../public/preload.js', TEST_FILE_URL));

/** 从契约文件里读出 HostServices 的方法名（保持声明顺序） */
const readContractMethodNames = (): string[] => {
  const source = readFileSync(HOST_DTS, 'utf8');
  const start = source.indexOf('export interface HostServices {');
  const end = source.indexOf('\n}', start);
  return [...source.slice(start, end).matchAll(/^ {2}(\w+)\(/gm)].map((match) => match[1]);
};

/** 往 require.cache 里放一个假模块：之后 require 这个路径拿到的就是给定的 exports */
const stubModule = (filename: string, fakeExports: Record<string, unknown>): void => {
  // 伪造的缓存条目不具备 NodeModule 的完整结构，需绕过静态类型
  const entry = { id: filename, filename, loaded: true, exports: fakeExports, children: [], paths: [] };
  cjsRequire.cache[filename] = entry as unknown as NodeModule;
};

/** 只够 preload 做别名判断的宿主对象 */
const makeHost = (): HostApi => ({
  dbStorage: {
    getItem: (): null => null,
    setItem: (): void => {},
    removeItem: (): void => {},
  },
});

/** 加载 preload.js，返回它挂到 window.services 上的能力表 */
const loadPreload = (): HostServices => {
  // preload.js 顶层只执行一次；清掉它的 require 缓存，每个用例才能在各自的 window 状态下重新加载
  delete cjsRequire.cache[PRELOAD_JS];
  cjsRequire(PRELOAD_JS);
  if (!window.services) throw new Error('preload.js 没有挂载 window.services');
  return window.services;
};

beforeEach(() => {
  window.services = undefined;
  window.utools = undefined;
  window.ztools = undefined;
  stubModule(DESKTOP_JS, { readClipboard: (): string => 'stub-clip', openPath: (): Promise<string> => Promise.resolve('') });
  stubModule(LOCAL_FILES_JS, {
    PLUGIN_DATA_DIR: '/tmp/java-hot-reload',
    MODULE_MARKER: ['src', 'main', 'java'],
    shouldDescend: (): boolean => true,
    fileExists: (): Promise<boolean> => Promise.resolve(true),
    readTextFile: (): Promise<string | null> => Promise.resolve('package a;'),
    scanDirsContaining: (): Promise<string[]> => Promise.resolve([]),
    scanModules: (): Promise<{ moduleDirs: string[] }> => Promise.resolve({ moduleDirs: [] }),
    ensureDataDir: (): Promise<string> => Promise.resolve('/tmp/java-hot-reload'),
  });
});

describe('preload.js', () => {
  it('ZTools 环境：把 ztools 挂为 utools 别名', () => {
    const host = makeHost();
    window.ztools = host;
    loadPreload();
    expect(window.utools).toBe(host);
  });

  it('已有 utools（uTools 环境）时不覆盖', () => {
    const existing = makeHost();
    window.utools = existing;
    window.ztools = makeHost();
    loadPreload();
    expect(window.utools).toBe(existing);
  });

  it('window.services 的键与契约 HostServices 一一对应，且都是函数', () => {
    const contractNames = readContractMethodNames();
    expect(contractNames).toContain('prepare');
    const services = loadPreload();
    expect(Object.keys(services).sort()).toEqual(contractNames.sort());
    for (const value of Object.values(services)) expect(typeof value).toBe('function');
  });

  it('readClipboard / openDataDir 经 desktop 模块实现（electron 只在那一个模块里出现）', async () => {
    const openPath = vi.fn((): Promise<string> => Promise.resolve(''));
    stubModule(DESKTOP_JS, { readClipboard: (): string => 'stub-clip', openPath });
    const services = loadPreload();
    expect(services.readClipboard()).toBe('stub-clip');
    services.openDataDir();
    await vi.waitFor(() => expect(openPath).toHaveBeenCalledWith('/tmp/java-hot-reload'));
  });
});
