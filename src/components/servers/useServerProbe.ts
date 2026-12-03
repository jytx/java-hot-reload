/**
 * @file 探测能力的对外出口（组合式函数）：别的页面从这里取「读缓存或重新探测」的能力
 *
 * 实施约定 §3.2：探测结果缓存只有一份，放在 src/composables/useProbe.ts（模块级单例，60 秒有效期）。
 * 服务器页要把这个能力提供出去时只能**再导出**，不能另写一份缓存：
 * 两份缓存会让同一台服务器被连两次，改完服务器配置后作废也不彻底。
 * 所以本文件只是把 useProbe 以「服务器页」的名字再导出一次，缓存仍然只有 useProbe 里那一份。
 *
 * 用法：
 *   const probe = useServerProbe();
 *   await probe.probe(server);      // 读缓存或重新探测（60 秒内同一份配置不重复连服务器）
 *   await probe.reprobe(server);    // 强制重新连一次（界面上的「重新探测」按钮）
 *   probe.invalidate(serverId);     // 改完服务器配置后作废缓存
 */
export { useProbe, useProbe as useServerProbe } from '../../composables/useProbe';
export type { ProbeSnapshot, ProbeStore } from '../../composables/useProbe';
