/**
 * @file 假宿主 Arthas 页能力测试：版本列表 / 下载 / 本地包库 / 推送安装的行为与事件形状（实施约定 §5.7、§6）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MOCK_OPTIONS } from '../../src/dev/mock-config';
import { createMockArthas } from '../../src/dev/mock-arthas';
import { MOCK_SERVER_IDS, createMockPackages, packageSizeOf } from '../../src/dev/mock-data';
import { createInstalledVersions } from '../../src/dev/mock-processes';
import { makeServer } from '../helpers';
import { collectEvents, keysOf, settleWith, tick, type EventCollector } from './mock-helpers';

const SIZE_373 = packageSizeOf('3.7.3');

let collector: EventCollector;
let installed: Map<string, string[]>;

beforeEach(() => {
  vi.useFakeTimers();
  collector = collectEvents();
  installed = createInstalledVersions(false);
});

afterEach(() => {
  collector.stop();
  vi.useRealTimers();
});

describe('listArthasVersions', () => {
  it('返回成功与从新到旧的版本列表', async () => {
    const arthas = createMockArthas(DEFAULT_MOCK_OPTIONS, installed);
    const result = await settleWith(arthas.listArthasVersions(null), 50, 10);
    expect(result).toEqual({ ok: true, versions: ['4.3.6', '4.3.5', '4.3.4', '3.7.3', '3.7.2', '3.7.1'], error: null });
  });
});

describe('downloadArthas', () => {
  it('分 5 次推送 hr:download，字段的形状与契约一致，最后一次 done；完成后进入本地包库', async () => {
    const arthas = createMockArthas(DEFAULT_MOCK_OPTIONS, installed);

    const result = await settleWith(arthas.downloadArthas('4.3.5', 'aliyun', 'http://127.0.0.1:7890'), 100, 10);

    expect(result).toEqual({
      ok: true,
      path: '/Users/dev/.ztools/java-hot-reload/arthas/arthas-packaging-4.3.5-bin.zip',
      error: null,
    });
    const events = collector.events.download;
    expect(events).toHaveLength(5);
    for (const event of events) {
      expect(keysOf(event)).toEqual([
        'done',
        'error',
        'mirror',
        'received',
        'serverId',
        'serverName',
        'stage',
        'total',
        'version',
      ]);
      expect(event.version).toBe('4.3.5');
      expect(event.error).toBeNull();
      // 本机下载：stage 为 download，没有目标服务器，镜像为所选的那个
      expect(event.stage).toBe('download');
      expect(event.serverId).toBeNull();
      expect(event.serverName).toBeNull();
      expect(event.mirror).toBe('aliyun');
    }
    expect(events.map((event) => event.received)).toEqual([3355443, 6710886, 10066330, 13421773, 16777216]);
    expect(events.map((event) => event.done)).toEqual([false, false, false, false, true]);
    expect((await arthas.listLocalPackages()).map((pkg) => pkg.version)).toEqual(['3.7.3', '4.3.6', '4.3.5']);
  });

  it('本地已有同版本的包时直接成功，不再推送进度', async () => {
    const arthas = createMockArthas(DEFAULT_MOCK_OPTIONS, installed);
    const result = await settleWith(arthas.downloadArthas('3.7.3', 'center', null), 100, 10);
    expect(result.ok).toBe(true);
    expect(collector.events.download).toEqual([]);
  });
});

describe('listLocalPackages', () => {
  it('初始有 3.7.3 与 4.3.6 两个包', async () => {
    const arthas = createMockArthas(DEFAULT_MOCK_OPTIONS, installed);
    expect(await arthas.listLocalPackages()).toEqual(createMockPackages());
  });
});

describe('pushArthas', () => {
  it('已装同版本的服务器跳过；未安装的安装成功并更新已安装版本；推送过程报进度', async () => {
    const arthas = createMockArthas(DEFAULT_MOCK_OPTIONS, installed);
    const test1 = makeServer({ id: MOCK_SERVER_IDS.test1 });
    const prod1 = makeServer({ id: MOCK_SERVER_IDS.prod1, env: '生产', compareBeforeApply: true });

    const results = await settleWith(arthas.pushArthas('3.7.3', [test1, prod1]), 200, 10);

    expect(results).toEqual([
      { serverId: test1.id, ok: true, skipped: true, error: null },
      { serverId: prod1.id, ok: true, skipped: false, error: null },
    ]);
    expect(installed.get(prod1.id)).toEqual(['3.7.3']);
    // 只有真正安装的那一台报进度，总字节数就是包大小
    expect(collector.events.download).toHaveLength(5);
    expect(collector.events.download.at(-1)).toMatchObject({ version: '3.7.3', received: SIZE_373, total: SIZE_373, done: true });
    // 推送进度带目标服务器：界面据此显示「-> 192.168.1.103」
    for (const event of collector.events.download) {
      expect(event.stage).toBe('push');
      expect(event.serverId).toBe(prod1.id);
      expect(event.serverName).toBe(prod1.name);
      expect(event.mirror).toBeNull();
    }
  });

  it('安装后的版本保持从新到旧', async () => {
    const arthas = createMockArthas(DEFAULT_MOCK_OPTIONS, installed);
    const test1 = makeServer({ id: MOCK_SERVER_IDS.test1 });
    await settleWith(arthas.pushArthas('4.3.6', [test1]), 200, 10);
    expect(installed.get(test1.id)).toEqual(['4.3.6', '3.7.3']);
  });

  it('本地没有该版本的包时失败并说明原因，已安装版本不变', async () => {
    const arthas = createMockArthas(DEFAULT_MOCK_OPTIONS, installed);
    const test1 = makeServer({ id: MOCK_SERVER_IDS.test1 });
    const prod1 = makeServer({ id: MOCK_SERVER_IDS.prod1 });

    const results = await settleWith(arthas.pushArthas('3.7.1', [prod1, test1]), 200, 10);

    // 已装的 3.7.3 不等于 3.7.1，所以两台都不会被跳过，也都因为没有包而失败
    expect(results.map((item) => [item.serverId, item.ok, item.skipped])).toEqual([
      [prod1.id, false, false],
      [test1.id, false, false],
    ]);
    expect(results.every((item) => item.error?.includes('3.7.1') === true)).toBe(true);
    expect(installed.get(prod1.id)).toEqual([]);
    expect(installed.get(test1.id)).toEqual(['3.7.3']);
  });
});

describe('slow 场景', () => {
  it('下载 1 秒后只推进了一部分进度，2 秒以上才完成', async () => {
    const arthas = createMockArthas({ ...DEFAULT_MOCK_OPTIONS, scenario: 'slow' }, installed);
    const downloading = arthas.downloadArthas('4.3.5', 'aliyun', null);
    await tick(1000);
    expect(collector.events.download.length).toBeLessThan(5);
    const result = await settleWith(downloading, 400, 10);
    expect(result.ok).toBe(true);
    expect(collector.events.download).toHaveLength(5);
  });
});
