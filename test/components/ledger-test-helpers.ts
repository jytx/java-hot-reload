/**
 * @file 台账页组件测试的公共夹具：内存版宿主（dbStorage + copyText）、预置记录、读落库结果
 *
 * 台账页的测试分两组（列表、复制、删除 / 标记已发布），夹具放这里，两组共用。
 */
import { mount, type VueWrapper } from '@vue/test-utils';
import LedgerPanel from '../../src/components/ledger/LedgerPanel.vue';
import { useConfig } from '../../src/composables/useConfig';
import { STORAGE_KEYS } from '../../src/core/storage';
import { makeLedgerRecord, makeNodeResult, makeTargetProcess } from '../helpers';
import type { LedgerRecord } from '../../src/types/config';
import type { HostServices } from '../../src/types/host';

/** 内存版宿主：记录落库内容与复制到剪贴板的文本 */
export interface HostMock {
  readonly storage: Map<string, unknown>;
  readonly copied: string[];
}

/**
 * 装一个内存版宿主（dbStorage 存台账，copyText 收集复制内容，services 表示宿主在场）
 * @param records - 预置的台账记录
 * @returns 宿主的存储与复制记录
 */
export const installHost = (records: readonly LedgerRecord[]): HostMock => {
  const storage = new Map<string, unknown>();
  const copied: string[] = [];
  storage.set(STORAGE_KEYS.ledger, JSON.stringify(records));
  window.utools = {
    dbStorage: {
      getItem: (key: string): unknown => storage.get(key) ?? null,
      setItem: (key: string, value: unknown): void => {
        storage.set(key, value);
      },
      removeItem: (key: string): void => {
        storage.delete(key);
      },
    },
    copyText: (text: string): boolean => {
      copied.push(text);
      return true;
    },
  };
  // 宿主是否可用由 hot-client 的 isHostAvailable() 判断（看 window.services 在不在），
  // 这里给个空壳表示宿主在场；方法一个都不会被调用
  window.services = {} as unknown as HostServices;
  return { storage, copied };
};

/** 三条记录：最新的未发布、中间一条已发布、最老的一条未发布 */
export const makeRecords = (): LedgerRecord[] => [
  makeLedgerRecord({
    id: 'r-new',
    at: 3000,
    classNames: ['com.example.Newest'],
    released: false,
    nodes: [makeNodeResult({ process: makeTargetProcess({ serverId: 's1', serverName: '192.168.1.101', pid: 31012 }) })],
  }),
  makeLedgerRecord({
    id: 'r-released',
    at: 2000,
    classNames: ['com.example.Released'],
    released: true,
    nodes: [makeNodeResult({ process: makeTargetProcess({ serverId: 's1', serverName: '192.168.1.101', pid: 31055 }) })],
  }),
  makeLedgerRecord({
    id: 'r-old',
    at: 1000,
    classNames: ['com.example.Oldest'],
    released: false,
    nodes: [
      makeNodeResult({
        process: makeTargetProcess({ serverId: 's2', serverName: '192.168.1.102', pid: 8902 }),
        status: 'failed',
        classLoaderHash: null,
        message: 'retransform error! attempted to add a method',
      }),
    ],
  }),
];

/**
 * 装好宿主并挂载台账页
 * @param records - 预置的台账记录
 * @returns 宿主与组件包装器
 */
export const mountLedgerPanel = (records: readonly LedgerRecord[]): { readonly host: HostMock; readonly wrapper: VueWrapper } => {
  const host = installHost(records);
  useConfig().reload();
  return { host, wrapper: mount(LedgerPanel) };
};

/**
 * 读出落库里已发布的记录 id（排好序，断言用）
 * @param host - 内存版宿主
 * @returns 已发布的记录 id
 */
export const releasedIdsOf = (host: HostMock): string[] =>
  (JSON.parse(String(host.storage.get(STORAGE_KEYS.ledger))) as LedgerRecord[])
    .filter((record) => record.released)
    .map((record) => record.id)
    .sort();
