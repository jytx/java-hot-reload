/**
 * @file 探测结果缓存（共享组合式函数）：同一台服务器的同一份配置在 60 秒内不重复探测
 *
 * 背景：热更新页（探测目标进程）、项目页（测试进程特征匹配）、Arthas 页（看已装版本）都要调 probe，
 * 同一台服务器会被反复探测。每次探测都是一次 SSH 连接，耗时且打扰服务器。
 * 所以探测结果按「服务器配置」缓存 60 秒：期间内其它页面拿同一份结果，不再连服务器。
 *
 * 设计要点：
 * 1. 「同一份配置」按服务器 id + 会影响探测结果的字段（host / port / username / authType / 私钥路径 /
 *    javaPath / bootJarPath / arthasVersion）判断；只改了名字或上传目录不算变了，重新探测。
 * 2. 并发去重：同一台服务器同时被两个页面请求时，只发一次探测请求，两边共享同一个 Promise。
 * 3. 失败不缓存：连不上、超时都直接抛出，让调用方决定怎么提示；下一次请求会重新探测。
 * 4. 缓存是模块级的（与 useConfig / useNav 同一套共享状态约定）：任何页面调用 useProbe() 拿到的都是同一份缓存。
 *
 * 服务器页若要在自己的目录下再导出这个能力，从本文件 re-export，不要另写一份缓存：
 * 两份缓存会让同一台服务器被连两次，改完服务器配置后作废也不彻底（实施约定 §3.2）。
 */
import type { ServerConfig } from '../types/config';
import type { ProbeResult, ServerEnvInfo, ProbeProcess } from '../types/probe';
import { probe as probeServer } from '../services/hot-client';

/** 缓存有效期（毫秒） */
const CACHE_TTL_MS = 60000;

/** 参与「是否同一份配置」判断的字段：只取会影响探测结果的 */
const IDENTITY_FIELDS: readonly (keyof ServerConfig)[] = [
  'id',
  'host',
  'port',
  'username',
  // 切换了执行身份的话，探测到的进程属主、Arthas 库（$HOME 下）都会变
  'startText',
  'authType',
  'privateKeyPath',
  'javaPath',
  'bootJarPath',
  'arthasVersion',
];

/** 缓存里的一条记录 */
interface CacheEntry {
  /** 探测完成的毫秒时间戳（探测中时没有意义，用 0） */
  readonly at: number;
  /** 配置指纹：用来判断缓存是不是给同一份配置用的 */
  readonly fingerprint: string;
  /** 探测结果；探测还没结束时是 null（不能拿占位值当结果返回） */
  readonly result: ProbeResult | null;
  /** 正在进行中的探测：并发去重靠它 */
  readonly inflight: Promise<ProbeResult> | null;
}

/** 探测成功的条目：带环境与进程，供界面直接用 */
export interface ProbeSnapshot {
  /** 服务器 id */
  readonly serverId: string;
  /** 探测到的 java 进程 */
  readonly processes: readonly ProbeProcess[];
  /** 探测到的环境 */
  readonly env: ServerEnvInfo;
  /** 缓存建立时间（毫秒时间戳） */
  readonly at: number;
}

/** useProbe() 返回的探测能力 */
export interface ProbeStore {
  /** 某台服务器的探测快照；没缓存过时为 null */
  snapshotOf(serverId: string): ProbeSnapshot | null;
  /**
   * 读缓存或重新探测：缓存有效（60 秒内且配置未变）时直接返回，否则发起探测并写入缓存。
   * 「重新探测」按钮不要用它——它会命中缓存。要强制重新探测用 reprobe。
   * @param server - 要探测的服务器配置
   * @returns 探测结果；探测失败时按契约返回 ok:false 的结果（不抛错，调用方按 ok 分支处理）
   */
  probe(server: ServerConfig): Promise<ProbeResult>;
  /**
   * 强制重新探测：丢弃该服务器的缓存后立即探测，不管缓存是否还有效。
   * 界面上的「重新探测」按钮、项目页的「测试匹配」都用它——它们的语义就是「现在就去连一次」
   * @param server - 要探测的服务器配置
   * @returns 探测结果
   */
  reprobe(server: ServerConfig): Promise<ProbeResult>;
  /** 丢弃某台服务器的缓存：改完服务器配置后调用，下次 probe 会重新探测 */
  invalidate(serverId: string): void;
  /** 丢弃全部缓存 */
  invalidateAll(): void;
}

/** serverId → 缓存条目 */
const cache = new Map<string, CacheEntry>();

/**
 * 配置指纹：把参与判定的字段拼成字符串
 * @param server - 服务器配置
 * @returns 指纹字符串
 */
const fingerprintOf = (server: ServerConfig): string =>
  IDENTITY_FIELDS.map((field) => `${field}=${String(server[field])}`).join('|');

/** 把契约的 ProbeResult 收成快照（失败时没有快照）；时刻必须来自缓存建立时刻，不能取读取时刻 */
const toSnapshot = (serverId: string, result: ProbeResult, at: number): ProbeSnapshot | null => {
  if (!result.ok) return null;
  return { serverId, processes: result.processes, env: result.env, at };
};

export const useProbe = (): ProbeStore => {
  const snapshotOf = (serverId: string): ProbeSnapshot | null => {
    const entry = cache.get(serverId);
    if (entry === undefined) return null;
    // 探测还没结束、或结果不是成功，都没有快照
    if (entry.result === null) return null;
    // 缓存过期就不给，省得调用方自己判断时间
    if (Date.now() - entry.at >= CACHE_TTL_MS) return null;
    return toSnapshot(serverId, entry.result, entry.at);
  };

  /**
   * 真正去探测一次并写入缓存
   * @param server - 要探测的服务器配置
   * @returns 探测结果
   */
  const doProbe = async (server: ServerConfig): Promise<ProbeResult> => {
    const fingerprint = fingerprintOf(server);
    const inflight = probeServer(server);
    // 探测中：result 记 null。绝不能拿占位值当结果——后到的调用者会把它当成「连接失败」
    cache.set(server.id, { at: 0, fingerprint, result: null, inflight });
    try {
      const result = await inflight;
      // 探测成功才写入缓存；失败不缓存，下次请求会重新探测
      if (result.ok) {
        cache.set(server.id, { at: Date.now(), fingerprint, result, inflight: null });
      } else {
        cache.delete(server.id);
      }
      return result;
    } catch (err) {
      // 宿主不可用等异常同样不缓存
      cache.delete(server.id);
      throw err;
    }
  };

  const probe = async (server: ServerConfig): Promise<ProbeResult> => {
    const fingerprint = fingerprintOf(server);
    const entry = cache.get(server.id);
    // 同一台服务器正在探测中：共享同一个 Promise，不发第二次请求。
    // 这一条必须排在「缓存命中」前面：探测中的条目没有结果可返回
    if (entry !== undefined && entry.inflight !== null && entry.fingerprint === fingerprint) {
      return entry.inflight;
    }
    // 缓存有效且是同一份配置：直接返回，不连服务器
    if (
      entry !== undefined &&
      entry.result !== null &&
      entry.fingerprint === fingerprint &&
      Date.now() - entry.at < CACHE_TTL_MS
    ) {
      return entry.result;
    }
    return doProbe(server);
  };

  return {
    snapshotOf,
    probe,
    // 重新探测：先作废缓存（连正在进行的探测一起作废），再真的连一次
    reprobe: async (server: ServerConfig): Promise<ProbeResult> => {
      cache.delete(server.id);
      return doProbe(server);
    },
    invalidate: (serverId: string): void => {
      cache.delete(serverId);
    },
    invalidateAll: (): void => {
      cache.clear();
    },
  };
};
