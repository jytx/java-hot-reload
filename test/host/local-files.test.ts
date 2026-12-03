/**
 * @file local-files 测试：文件是否存在、模块目录扫描
 *
 * 直接拿插件自身的真实目录当样本：不创建、不删除任何文件。
 * 所以这里测的是通用的 scanDirsContaining（判定标志可指定），scanModules 只是它的一层薄封装。
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PLUGIN_DATA_DIR,
  MODULE_MARKER,
  shouldDescend,
  fileExists,
  scanDirsContaining,
  scanModules,
} from '../../public/host/local-files.js';

/** 本测试文件的 file URL。先存进变量再用：直接写 new URL('…', import.meta.url) 会被 Vite 当成静态资源引用而改写 */
const TEST_FILE_URL = import.meta.url;
/** 插件根目录（本文件在 test/host/ 下） */
const PLUGIN_ROOT = fileURLToPath(new URL('../../', TEST_FILE_URL));
/** 多层扫描的专用样本根：固定只有两份 arthas 目录，避免 logs 与后续新增测试目录影响精确结果 */
const SCAN_SAMPLE_ROOT = fileURLToPath(new URL('../fixtures/scan-dirs/', TEST_FILE_URL));

describe('常量', () => {
  it('数据目录在 <用户主目录>/.ztools/java-hot-reload', () => {
    expect(PLUGIN_DATA_DIR).toBe(join(homedir(), '.ztools', 'java-hot-reload'));
  });

  it('模块判定标志是 src/main/java', () => {
    expect(MODULE_MARKER).toEqual(['src', 'main', 'java']);
  });
});

describe('shouldDescend', () => {
  it('隐藏目录与依赖 / 构建产物目录不下探', () => {
    for (const name of ['.git', '.idea', 'node_modules', 'target', 'dist', 'out', 'src']) {
      expect(shouldDescend(name)).toBe(false);
    }
  });

  it('普通目录下探', () => {
    for (const name of ['demo-order', 'demo-base', 'server', 'build']) {
      expect(shouldDescend(name)).toBe(true);
    }
  });
});

describe('scanDirsContaining（插件真实目录 + 专用多层样本）', () => {
  it('第 1 层：含 host 的直接子目录，结果按字典序', async () => {
    await expect(scanDirsContaining(PLUGIN_ROOT, ['host'], 1)).resolves.toEqual(['public', 'test']);
  });

  it('最深 1 层时看不到第 2 层的 ssh', async () => {
    await expect(scanDirsContaining(PLUGIN_ROOT, ['ssh'], 1)).resolves.toEqual([]);
  });

  it('最深 2 层：host 下的 ssh 被找到，并写成相对插件根目录的路径', async () => {
    await expect(scanDirsContaining(PLUGIN_ROOT, ['ssh'], 2)).resolves.toEqual(['public/host', 'test/host']);
  });

  it('多层都要看：public/host 与 test/fixtures 下都有 arthas', async () => {
    await expect(scanDirsContaining(SCAN_SAMPLE_ROOT, ['arthas'], 3)).resolves.toEqual(['public/host', 'test/fixtures']);
  });

  it('跳过 node_modules：依赖包里的 bin 目录不会被当成结果', async () => {
    await expect(scanDirsContaining(PLUGIN_ROOT, ['bin'], 3)).resolves.toEqual([]);
  });

  it('根目录不存在时返回空数组', async () => {
    await expect(scanDirsContaining('/nonexistent/java-hot-reload', ['x'], 1)).resolves.toEqual([]);
  });
});

describe('scanModules', () => {
  it('插件自身不是 Maven 工程：没有含 src/main/java 的子目录', async () => {
    await expect(scanModules(PLUGIN_ROOT)).resolves.toEqual({ moduleDirs: [] });
  });

  it('工程根目录不存在时报出说明性错误', async () => {
    await expect(scanModules('/nonexistent/java-hot-reload')).rejects.toThrow('工程根目录不存在或不是目录');
  });

  it('工程根目录指向文件时同样报错', async () => {
    await expect(scanModules(join(PLUGIN_ROOT, 'package.json'))).rejects.toThrow('工程根目录不存在或不是目录');
  });
});

describe('fileExists', () => {
  it('存在的普通文件为 true', async () => {
    await expect(fileExists(join(PLUGIN_ROOT, 'package.json'))).resolves.toBe(true);
  });

  it('目录、不存在的路径都是 false', async () => {
    await expect(fileExists(join(PLUGIN_ROOT, 'src'))).resolves.toBe(false);
    await expect(fileExists(join(PLUGIN_ROOT, 'no-such-file.java'))).resolves.toBe(false);
  });
});
