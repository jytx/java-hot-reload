/**
 * @file 共享配置状态（模块级单例）：服务器 / 项目 / 台账 / 上次选择的 .java 路径
 *
 * 五个页签共用同一份数据，所以状态放在模块级而不是某个组件里：
 * 任何组件调用 useConfig() 拿到的都是同一组 ref。持久化走 src/core/storage.ts（window.utools.dbStorage）。
 */
import { ref, type Ref } from 'vue';
import type { ServerConfig, ProjectConfig, LedgerRecord } from '../types/config';
import {
  loadServers,
  loadProjects,
  loadLedger,
  loadLastFiles,
  saveServers as persistServers,
  saveProjects as persistProjects,
  saveLedger as persistLedger,
  saveLastFiles as persistLastFiles,
} from '../core/storage';

/** useConfig() 返回的共享状态与保存函数 */
export interface ConfigStore {
  /** 服务器配置 */
  readonly servers: Ref<ServerConfig[]>;
  /** 项目配置 */
  readonly projects: Ref<ProjectConfig[]>;
  /** 热更新台账 */
  readonly ledger: Ref<LedgerRecord[]>;
  /** 上次选择的 .java 路径列表（一次热更可以选多个文件），空数组表示没有 */
  readonly lastFiles: Ref<string[]>;
  /** 整体替换服务器列表并落库；落库失败时抛出，内存状态保持不变 */
  saveServers(next: readonly ServerConfig[]): void;
  /** 整体替换项目列表并落库；落库失败时抛出，内存状态保持不变 */
  saveProjects(next: readonly ProjectConfig[]): void;
  /** 整体替换台账并落库；落库失败时抛出，内存状态保持不变 */
  saveLedger(next: readonly LedgerRecord[]): void;
  /** 保存上次选择的 .java 路径列表（传空数组表示清除）；落库失败时抛出，内存状态保持不变 */
  saveLastFiles(paths: readonly string[]): void;
  /** 丢弃内存中的状态，重新从 dbStorage 读入 */
  reload(): void;
}

const servers = ref<ServerConfig[]>([]);
const projects = ref<ProjectConfig[]>([]);
const ledger = ref<LedgerRecord[]>([]);
const lastFiles = ref<string[]>([]);

/** 是否已从 dbStorage 读入过 */
let loaded = false;

const loadAll = (): void => {
  servers.value = loadServers();
  projects.value = loadProjects();
  ledger.value = loadLedger();
  lastFiles.value = loadLastFiles();
  loaded = true;
};

/**
 * 先落库再更新内存：落库失败时抛出，内存保持原样。
 * 这样不会出现「界面里有、库里没有」的不一致，调用方捕获异常、回滚自己的界面状态即可
 */
const persistThen = <T>(target: Ref<T[]>, persist: (next: readonly T[]) => void, next: readonly T[]): void => {
  persist(next);
  target.value = [...next];
};

export const useConfig = (): ConfigStore => {
  // 延迟到首次使用时再读：开发环境的假宿主是 main.ts 里动态安装的，模块求值时 window.utools 可能还不存在
  if (!loaded) loadAll();
  return {
    servers,
    projects,
    ledger,
    lastFiles,
    saveServers: (next) => persistThen(servers, persistServers, next),
    saveProjects: (next) => persistThen(projects, persistProjects, next),
    saveLedger: (next) => persistThen(ledger, persistLedger, next),
    saveLastFiles: (paths) => persistThen(lastFiles, persistLastFiles, paths),
    reload: loadAll,
  };
};
