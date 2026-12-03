/**
 * @file 「测试匹配」的探测编排：同一台服务器同时进行的探测共享一次请求，界面侧另有超时
 *
 * 约定要求「同一台服务器并发探测时只发一次请求」（实施约定 §3.2）。
 * useProbe 的 reprobe 语义是「现在就去连一次」（强制重测，不吃 60 秒缓存），
 * 但它不合并同时进行中的请求：两行模块同时点「测试匹配」就会对同一台服务器连两次。
 *
 * 这里只合并*同时进行中*的请求：不缓存结果、不设有效期，结果仍旧由 useProbe 管，
 * 所以不会读到过期数据，也不会变成第二份结果缓存。
 */
import type { ServerConfig } from '../../types/config';
import type { ProbeResult } from '../../types/probe';
import { useProbe } from '../../composables/useProbe';

/** 界面侧的超时（毫秒）：宿主侧连接 20 秒、命令 120 秒，界面不能让人干等两分钟 */
export const MATCH_TIMEOUT_MS = 30000;

/** 同时进行中的探测：服务器 id → 请求（按 id 归并：探测期间服务器配置被改动，只在这几秒内存在） */
const inflightProbes = new Map<string, Promise<ProbeResult>>();

/**
 * 探测一台服务器：同一台服务器同时进行的探测共享同一个 Promise
 * @param server - 服务器配置
 * @returns 探测结果
 */
export const probeServerOnce = (server: ServerConfig): Promise<ProbeResult> => {
  const inflight = inflightProbes.get(server.id);
  if (inflight !== undefined) return inflight;
  const request = useProbe().reprobe(server).finally(() => {
    inflightProbes.delete(server.id);
  });
  inflightProbes.set(server.id, request);
  return request;
};

/**
 * 探测一台服务器，并加上界面侧的超时
 *
 * 超时只是界面不再等了，宿主那边的连接与命令仍按它自己的超时收尾。
 * @param server - 服务器配置
 * @returns 探测结果；超时时以错误信息 reject
 */
export const probeServerWithTimeout = (server: ServerConfig): Promise<ProbeResult> =>
  new Promise<ProbeResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`探测超时（${MATCH_TIMEOUT_MS / 1000} 秒没有响应），请检查服务器连通性后重试`));
    }, MATCH_TIMEOUT_MS);
    probeServerOnce(server).then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
