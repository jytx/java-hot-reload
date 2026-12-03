/**
 * @file 本地包库测试：列包、找包、记下载时间
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  META_FILE,
  metaPath,
  readMeta,
  listPackages,
  findPackage,
  rememberPackage,
} from '../../../public/host/arthas-download/packages.js';
import { makeTempDir, makeZipContent, removeTempDir } from './helpers';

let dataDir = '';

beforeEach(() => {
  dataDir = makeTempDir();
  mkdirSync(join(dataDir, 'arthas'), { recursive: true });
});

afterEach(() => {
  removeTempDir(dataDir);
});

/**
 * 在包库里放一个包文件
 * @param version - 版本号
 * @param size - 字节数
 */
const putPackage = (version: string, size: number): void => {
  writeFileSync(join(dataDir, 'arthas', `arthas-packaging-${version}-bin.zip`), makeZipContent(size));
};

describe('listPackages', () => {
  it('目录里没有包时返回空数组', () => {
    expect(listPackages(dataDir)).toEqual([]);
  });

  it('列出目录里实际存在的包，元数据补上下载时间', () => {
    putPackage('3.7.3', 100);
    putPackage('4.3.6', 200);
    rememberPackage(dataDir, '3.7.3', 100, 1700000000000);
    rememberPackage(dataDir, '4.3.6', 200, 1700000001000);

    const packages = listPackages(dataDir);
    expect(packages.map((item) => item.version)).toEqual(['4.3.6', '3.7.3']);
    expect(packages[0].path).toBe(join(dataDir, 'arthas', 'arthas-packaging-4.3.6-bin.zip'));
    expect(packages[0].size).toBe(200);
    expect(packages[0].downloadedAt).toBe(1700000001000);
  });

  it('没有元数据的包也能列出，下载时间未知时为 null', () => {
    putPackage('3.7.3', 128);
    const packages = listPackages(dataDir);
    expect(packages).toHaveLength(1);
    expect(packages[0].downloadedAt).toBeNull();
    expect(packages[0].size).toBe(128);
  });

  it('元数据里的旧大小不覆盖磁盘真实大小', () => {
    putPackage('3.7.3', 128);
    rememberPackage(dataDir, '3.7.3', 999, 1700000000000);
    expect(listPackages(dataDir)[0].size).toBe(128);
  });

  it('不是包库文件名的文件不算包', () => {
    writeFileSync(join(dataDir, 'arthas', META_FILE), '[]');
    writeFileSync(join(dataDir, 'arthas', 'readme.txt'), 'x');
    expect(listPackages(dataDir)).toEqual([]);
  });

  it('文件名像包但内容截断时不列入包库', () => {
    writeFileSync(
      join(dataDir, 'arthas', 'arthas-packaging-3.7.3-bin.zip'),
      makeZipContent(128).subarray(0, 100),
    );
    expect(listPackages(dataDir)).toEqual([]);
  });

  it('数据目录不存在时返回空数组', () => {
    expect(listPackages(join(dataDir, 'not-exist'))).toEqual([]);
  });
});

describe('findPackage', () => {
  it('找到指定版本的包', () => {
    putPackage('3.7.3', 128);
    const found = findPackage(dataDir, '3.7.3');
    expect(found?.version).toBe('3.7.3');
  });

  it('没有这个版本时返回 null', () => {
    putPackage('3.7.3', 128);
    expect(findPackage(dataDir, '4.3.6')).toBeNull();
  });
});

describe('rememberPackage', () => {
  it('记下下载时间与大小，同版本再记一次只留最新的一条', () => {
    rememberPackage(dataDir, '3.7.3', 100, 1700000000000);
    rememberPackage(dataDir, '3.7.3', 120, 1700000002000);
    const meta = readMeta(dataDir);
    expect(meta).toHaveLength(1);
    expect(meta[0].size).toBe(120);
    expect(meta[0].downloadedAt).toBe(1700000002000);
  });

  it('元数据文件放在包库目录下', () => {
    rememberPackage(dataDir, '3.7.3', 100, 1700000000000);
    expect(metaPath(dataDir)).toBe(join(dataDir, 'arthas', META_FILE));
  });
});

describe('readMeta', () => {
  it('元数据文件坏了时当作空库', () => {
    writeFileSync(metaPath(dataDir), '这不是 json');
    expect(readMeta(dataDir)).toEqual([]);
  });
});
