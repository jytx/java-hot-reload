/**
 * @file 版本列表测试：文本解析、语义版本排序、取官方版本列表
 */
import { describe, expect, it } from 'vitest';
import {
  VERSIONS_URL,
  parseVersions,
  compareVersions,
  listVersions,
} from '../../../public/host/arthas-download/versions.js';
import { makeFakeHttp } from './helpers';

describe('parseVersions', () => {
  it('只保留形如 x.y.z 的版本，其余丢掉', () => {
    const text = ['3.7.3', '4.3.6', 'latest', '3.7', '3.7.3-SNAPSHOT', '', '  4.0.0  '].join('\n');
    expect(parseVersions(text)).toEqual(['4.3.6', '4.0.0', '3.7.3']);
  });

  it('空文本得到空数组', () => {
    expect(parseVersions('')).toEqual([]);
  });
});

describe('compareVersions', () => {
  it('按主版本、次版本、修订号依次比较', () => {
    expect(compareVersions('4.3.6', '3.7.3')).toBeGreaterThan(0);
    expect(compareVersions('3.7.3', '3.7.4')).toBeLessThan(0);
    expect(compareVersions('3.7.3', '3.7.3')).toBe(0);
  });

  it('位数不同时按缺失的位当 0 处理', () => {
    expect(compareVersions('3.7', '3.7.0')).toBe(0);
    expect(compareVersions('3.7.1', '3.7')).toBeGreaterThan(0);
  });
});

describe('listVersions', () => {
  it('请求官方版本接口，并把结果按从新到旧排', async () => {
    const { client, calls } = makeFakeHttp({ texts: { [VERSIONS_URL]: '3.7.3\n4.3.6\n3.6.8\n' } });
    const versions = await listVersions(client, null);
    expect(versions).toEqual(['4.3.6', '3.7.3', '3.6.8']);
    expect(calls).toEqual([{ url: VERSIONS_URL, proxy: null }]);
  });

  it('代理地址原样交给 HTTP 客户端', async () => {
    const { client, calls } = makeFakeHttp({ texts: { [VERSIONS_URL]: '3.7.3\n' } });
    await listVersions(client, 'http://127.0.0.1:7890');
    expect(calls[0].proxy).toBe('http://127.0.0.1:7890');
  });

  it('请求失败时把错误抛给调用方', async () => {
    const { client } = makeFakeHttp({ failures: { [VERSIONS_URL]: '请求超时' } });
    await expect(listVersions(client, null)).rejects.toThrow('请求超时');
  });
});
