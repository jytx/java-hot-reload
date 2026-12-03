/**
 * @file 假宿主的失败路径测试：探测 / 测试连接 / 版本列表 / 下载各自失败时的表现
 *
 * 从 mock-host.test.ts 拆出来（那个文件已接近 300 行的上限）。
 * 每个失败点都用 URL 参数 fail=<失败点> 触发，见 src/dev/mock-config.ts 的 MockFailure。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MOCK_OPTIONS } from '../../src/dev/mock-config';
import { installMockHost } from '../../src/dev/mock-host';
import { makeServer } from '../helpers';
import { settleWith } from './mock-helpers';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  window.services = undefined;
  window.utools = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('假宿主的失败路径', () => {
  it('fail=probe：探测失败，界面据此显示连接失败', async () => {
    const host = installMockHost({ ...DEFAULT_MOCK_OPTIONS, failure: 'probe' });
    const result = await settleWith(host.services.probe(makeServer({})), 50, 10);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('不应成功');
    expect(result.error).toContain('探测失败');
  });

  it('fail=connect：测试连接失败', async () => {
    const host = installMockHost({ ...DEFAULT_MOCK_OPTIONS, failure: 'connect' });
    await expect(settleWith(host.services.testConnection(makeServer({})), 50, 10)).rejects.toThrow('无法连接');
  });

  it('fail=versions：版本列表拿不到，界面显示错误并给重试', async () => {
    const host = installMockHost({ ...DEFAULT_MOCK_OPTIONS, failure: 'versions' });
    const versions = await settleWith(host.services.listArthasVersions(null), 50, 10);
    expect(versions.ok).toBe(false);
    if (versions.ok) throw new Error('不应成功');
    expect(versions.error).toContain('版本列表');
  });

  it('fail=download：下载失败，进度停在中途', async () => {
    const host = installMockHost({ ...DEFAULT_MOCK_OPTIONS, failure: 'download' });
    const downloaded = await settleWith(host.services.downloadArthas('4.3.5', 'aliyun', null), 100, 10);
    expect(downloaded.ok).toBe(false);
    if (downloaded.ok) throw new Error('不应成功');
    expect(downloaded.error).toContain('下载失败');
  });
});
