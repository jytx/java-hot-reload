/**
 * @file useConfig 测试：共享状态、落库顺序、失败时的一致性
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../src/core/storage';
import { useConfig } from '../../src/composables/useConfig';
import { installDbStorageMock, makeLedgerRecord, makeProject, makeServer, type DbStorageMock } from '../helpers';

describe('useConfig', () => {
  let mock: DbStorageMock;

  beforeEach(() => {
    mock = installDbStorageMock();
  });

  it('读入 dbStorage 里的四个 key（首次使用时自动读入，之后用 reload 重读）', () => {
    const servers = [makeServer({ name: 'A' })];
    const projects = [makeProject({})];
    const ledger = [makeLedgerRecord({})];
    mock.storage.set(STORAGE_KEYS.servers, JSON.stringify(servers));
    mock.storage.set(STORAGE_KEYS.projects, JSON.stringify(projects));
    mock.storage.set(STORAGE_KEYS.ledger, JSON.stringify(ledger));
    mock.storage.set(STORAGE_KEYS.last, JSON.stringify(['/a/B.java', '/a/C.java']));

    const store = useConfig();
    store.reload();
    expect(store.servers.value).toEqual(servers);
    expect(store.projects.value).toEqual(projects);
    expect(store.ledger.value).toEqual(ledger);
    expect(store.lastFiles.value).toEqual(['/a/B.java', '/a/C.java']);
  });

  it('没有数据时是空列表与空数组', () => {
    const store = useConfig();
    store.reload();
    expect(store.servers.value).toEqual([]);
    expect(store.projects.value).toEqual([]);
    expect(store.ledger.value).toEqual([]);
    expect(store.lastFiles.value).toEqual([]);
  });

  it('任何地方调用 useConfig 拿到的都是同一组状态', () => {
    const first = useConfig();
    const second = useConfig();
    expect(first.servers).toBe(second.servers);
    expect(first.ledger).toBe(second.ledger);
    first.saveServers([makeServer({ name: 'A' })]);
    expect(second.servers.value.map((item) => item.name)).toEqual(['A']);
  });

  it('save* 落库并更新内存，内存里是入参的副本', () => {
    const store = useConfig();
    const servers = [makeServer({ name: 'A' })];
    store.saveServers(servers);
    expect(JSON.parse(String(mock.storage.get(STORAGE_KEYS.servers)))).toEqual(servers);
    expect(store.servers.value).toEqual(servers);
    // 之后再改入参数组，不应影响状态里已经落库的那一份
    servers.push(makeServer({ name: 'B' }));
    expect(store.servers.value).toHaveLength(1);
  });

  it('saveLastFiles 落库并更新内存（传空数组表示清除）', () => {
    const store = useConfig();
    store.saveLastFiles(['/a/B.java', '/a/C.java']);
    expect(mock.storage.get(STORAGE_KEYS.last)).toBe(JSON.stringify(['/a/B.java', '/a/C.java']));
    expect(store.lastFiles.value).toEqual(['/a/B.java', '/a/C.java']);
    store.saveLastFiles([]);
    expect(store.lastFiles.value).toEqual([]);
  });

  it('落库失败时抛出，内存状态保持不变', () => {
    const store = useConfig();
    store.reload();
    const before = store.servers.value;
    mock.utools.dbStorage.setItem = vi.fn(() => {
      throw new Error('disk full');
    });
    expect(() => store.saveServers([makeServer({ name: 'A' })])).toThrowError('disk full');
    expect(() => store.saveLastFiles(['/a/B.java'])).toThrowError('disk full');
    expect(store.servers.value).toBe(before);
    expect(store.lastFiles.value).toEqual([]);
  });

  it('reload 丢弃内存状态，重新从 dbStorage 读入', () => {
    const store = useConfig();
    store.saveServers([makeServer({ name: 'A' })]);
    const fresh = [makeServer({ name: 'C' })];
    mock.storage.set(STORAGE_KEYS.servers, JSON.stringify(fresh));
    store.reload();
    expect(store.servers.value).toEqual(fresh);
  });
});
