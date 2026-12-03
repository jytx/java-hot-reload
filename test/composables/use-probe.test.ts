/**
 * @file 探测缓存组合式函数的测试：60 秒有效期、并发去重、重新探测、配置变化、失败不缓存
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useProbe } from '../../src/composables/useProbe';
import { makeServer } from '../helpers';
import type { ProbeResult } from '../../src/types/probe';

/** 探测成功的返回值 */
const okResult = (): ProbeResult => ({
  ok: true,
  processes: [{ pid: 31012, user: 'app', command: 'java -jar x.jar', startedAt: 'Sat Nov 28 09:12:10 2026' }],
  env: {
    javaVersion: '1.8.0_332',
    arthasVersions: ['3.7.3'],
    bootJarExists: true,
    bootJarMajorVersion: 3,
    hasUnzip: true,
    hasJar: true,
  },
});

/** 假宿主：probe 每次调用计数并返回 okResult */
let probeMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  probeMock = vi.fn().mockResolvedValue(okResult());
  window.services = { probe: probeMock } as unknown as NonNullable<typeof window.services>;
  useProbe().invalidateAll();
});

describe('useProbe', () => {
  it('同一份配置在 60 秒内只探测一次', async () => {
    const store = useProbe();
    const server = makeServer({ id: 's1' });

    await store.probe(server);
    await store.probe(server);
    await store.probe(server);

    expect(probeMock).toHaveBeenCalledTimes(1);
  });

  it('超过 60 秒后重新探测', async () => {
    const store = useProbe();
    const server = makeServer({ id: 's1' });

    await store.probe(server);
    vi.advanceTimersByTime(61000);
    await store.probe(server);

    expect(probeMock).toHaveBeenCalledTimes(2);
  });

  it('reprobe：强制重新探测，不管缓存是否还有效', async () => {
    const store = useProbe();
    const server = makeServer({ id: 's1' });

    await store.probe(server);
    await store.reprobe(server);
    await store.reprobe(server);

    expect(probeMock).toHaveBeenCalledTimes(3);
  });

  it('invalidate：作废缓存后 probe 会重新探测', async () => {
    const store = useProbe();
    const server = makeServer({ id: 's1' });

    await store.probe(server);
    store.invalidate('s1');
    await store.probe(server);

    expect(probeMock).toHaveBeenCalledTimes(2);
  });

  it('配置变了（端口不同）视为另一份，重新探测', async () => {
    const store = useProbe();
    await store.probe(makeServer({ id: 's1', port: 22 }));
    await store.probe(makeServer({ id: 's1', port: 2222 }));

    expect(probeMock).toHaveBeenCalledTimes(2);
  });

  it('改了不影响探测结果的字段（名称、上传目录）仍走缓存', async () => {
    const store = useProbe();
    await store.probe(makeServer({ id: 's1', name: 'A' }));
    await store.probe(makeServer({ id: 's1', name: 'B', remoteWorkDir: '/data/x' }));

    expect(probeMock).toHaveBeenCalledTimes(1);
  });

  it('探测失败不写缓存：下次 probe 会重新探测', async () => {
    probeMock.mockResolvedValue({ ok: false, error: '连不上' });
    const store = useProbe();
    const server = makeServer({ id: 's1' });

    const failed = await store.probe(server);
    expect(failed.ok).toBe(false);
    await store.probe(server);

    expect(probeMock).toHaveBeenCalledTimes(2);
    expect(store.snapshotOf('s1')).toBeNull();
  });

  it('同一台服务器并发探测时只发一次请求', async () => {
    const store = useProbe();
    const server = makeServer({ id: 's1' });

    await Promise.all([store.probe(server), store.probe(server), store.probe(server)]);

    expect(probeMock).toHaveBeenCalledTimes(1);
  });

  it('并发探测的每个调用者拿到的都是同一个探测结果，不是「探测中」占位值', async () => {
    const store = useProbe();
    const server = makeServer({ id: 's1' });

    // 三个并发调用必须都拿到成功结果：占位值 {ok:false,error:'探测中'} 被当成结果返回就是 bug
    const results = await Promise.all([store.probe(server), store.probe(server), store.probe(server)]);

    expect(results).toHaveLength(3);
    for (const result of results) {
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.processes).toHaveLength(1);
    }
    expect(probeMock).toHaveBeenCalledTimes(1);
  });

  it('探测进行中时 snapshotOf 没有快照（不拿占位值当结果）', async () => {
    const store = useProbe();
    const server = makeServer({ id: 's1' });

    const pending = store.probe(server);
    expect(store.snapshotOf('s1')).toBeNull();
    await pending;
    expect(store.snapshotOf('s1')).not.toBeNull();
  });

  it('snapshotOf：返回缓存的快照；没有缓存时为 null', async () => {
    const store = useProbe();
    const server = makeServer({ id: 's1' });
    expect(store.snapshotOf('s1')).toBeNull();

    await store.probe(server);
    const snapshot = store.snapshotOf('s1');
    expect(snapshot?.serverId).toBe('s1');
    expect(snapshot?.processes).toHaveLength(1);
    expect(snapshot?.env.arthasVersions).toEqual(['3.7.3']);
  });

  it('snapshotOf：时间保持缓存建立时刻，不随读取时刻刷新', async () => {
    vi.setSystemTime(new Date('2026-12-02T09:00:00Z'));
    const store = useProbe();
    await store.probe(makeServer({ id: 's-time' }));
    const first = store.snapshotOf('s-time');

    vi.advanceTimersByTime(1000);
    const second = store.snapshotOf('s-time');

    expect(first?.at).toBe(Date.parse('2026-12-02T09:00:00Z'));
    expect(second?.at).toBe(first?.at);
    expect(probeMock).toHaveBeenCalledTimes(1);
  });

  it('invalidateAll：清掉全部缓存', async () => {
    const store = useProbe();
    const server = makeServer({ id: 's1' });
    await store.probe(server);
    store.invalidateAll();
    expect(store.snapshotOf('s1')).toBeNull();
  });
});
