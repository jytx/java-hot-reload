/**
 * @file Arthas 版本号的处理（纯函数）：只认 x.y.z、语义版本排序、按 boot jar 大版本选默认版本
 *
 * 三件事（方案 §6、实施约定 §5.7）：
 * 1. 过滤：官方版本接口里可能混进预发布版、快照版（3.8.0-beta、3.7.3-SNAPSHOT），只保留 x.y.z；
 * 2. 排序：按语义版本从新到旧排，界面下拉、默认版本、已装版本比较都用它；
 * 3. 选默认版本：3.x 的 boot jar 只认 3.x 的库（boot 源码里有大版本硬校验），所以先在
 *    「这台服务器已装的版本」里找大版本匹配的最高版本——与应用用户手工排障用的版本保持一致，
 *    避免新旧 agent 冲突；没有已装版本才从「官方版本列表」里取该大版本的最新版。
 *
 * 这里只做纯计算：不碰网络、不碰文件系统、不改入参。界面上手填的版本也用 isValidVersion 校验。
 */

/** 版本号的形态：只认 x.y.z（实施约定 §5.7「只保留形如 x.y.z 的」） */
export const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/** 版本排序方向 */
export type VersionOrder = 'asc' | 'desc';

/**
 * 判断是不是合法的 x.y.z 版本号（首尾空白忽略）
 * @param version - 待判断的版本文本
 * @returns 形如 x.y.z 时为 true
 */
export const isValidVersion = (version: string): boolean => VERSION_PATTERN.test(version.trim());

/**
 * 取版本号的大版本号：3.7.3 → 3
 * @param version - 版本号
 * @returns 大版本号；不是 x.y.z 时为 null
 */
export const majorVersionOf = (version: string): number | null => {
  const text = version.trim();
  if (!VERSION_PATTERN.test(text)) return null;
  return Number(text.split('.')[0]);
};

/**
 * 比较两个版本号：负数表示 left 更旧，0 相等，正数表示 left 更新。
 * 逐段按数字比较，所以 3.10.0 比 3.9.0 新（按字符串比会反过来）。
 * 段数不足或不是数字的部分按 0 处理
 * @param left - 左边的版本号
 * @param right - 右边的版本号
 * @returns 比较结果
 */
export const compareVersions = (left: string, right: string): number => {
  const leftParts = left.trim().split('.');
  const rightParts = right.trim().split('.');
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (Number(leftParts[index]) || 0) - (Number(rightParts[index]) || 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

/**
 * 过滤版本列表：只保留 x.y.z，去掉重复（保留第一次出现的），保持原有顺序，不改入参
 * @param versions - 原始版本列表（官方接口返回的每一行一个版本）
 * @returns 过滤后的版本列表
 */
export const filterVersions = (versions: readonly string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of versions) {
    const version = raw.trim();
    if (!isValidVersion(version) || seen.has(version)) continue;
    seen.add(version);
    result.push(version);
  }
  return result;
};

/**
 * 按语义版本排序：从新到旧（desc）或从旧到新（asc），不改入参
 * @param versions - 版本列表（不合法的版本按 0 参与比较）
 * @param order - 排序方向
 * @returns 排好序的版本列表
 */
export const sortVersions = (versions: readonly string[], order: VersionOrder): string[] =>
  [...versions].sort((left, right) =>
    order === 'desc' ? -compareVersions(left, right) : compareVersions(left, right),
  );

/**
 * 过滤 + 排序：界面下拉的数据直接用它（官方接口的结果先过滤掉非 x.y.z 的，再从新到旧排）
 * @param versions - 原始版本列表
 * @param order - 排序方向
 * @returns 过滤并排好序的版本列表
 */
export const normalizeVersions = (versions: readonly string[], order: VersionOrder): string[] =>
  sortVersions(filterVersions(versions), order);

/**
 * 版本下拉的选项：官方版本列表（从新到旧），并把「当前生效的版本」补进去。
 *
 * 当前版本可能不在官方列表里——用户手填过，或者服务器上装的是个列表里没有的版本。
 * 原生 <select> 的 value 找不到对应的 option 时显示空白，所以要把当前版本补进选项，
 * 否则用户会看到框是空的、以为版本丢了。
 * @param versions - 官方版本列表
 * @param current - 当前生效的版本；空串表示还没有
 * @returns 下拉的选项（不含「手动输入」那一项，那是界面自己加的）
 */
export const versionOptionsOf = (versions: readonly string[], current: string): string[] => {
  const options = normalizeVersions(versions, 'desc');
  const value = current.trim();
  if (value === '' || options.includes(value)) return options;
  return [value, ...options];
};

/**
 * 取某个大版本下的最高版本
 * @param versions - 候选版本列表
 * @param major - 大版本号（3 表示只取 3.x）
 * @returns 最高版本；没有该大版本的版本时为 null
 */
export const pickLatestForMajor = (versions: readonly string[], major: number): string | null => {
  const candidates = filterVersions(versions).filter((version) => majorVersionOf(version) === major);
  if (candidates.length === 0) return null;
  return sortVersions(candidates, 'desc')[0];
};

/**
 * 选默认安装版本。
 *
 * 优先取「这台服务器已装的版本」里大版本匹配的最高版本：与应用用户手工排障用的版本保持一致，
 * 避免新旧 agent 冲突（方案 §6）。没有才取官方列表里该大版本的最新版。
 * boot jar 的大版本读不出来时（大版本为 null），退回「已装版本的最高版本」，再退回「官方列表的最高版本」。
 * @param installedVersions - 这台服务器登录用户 ~/.arthas/lib 下已装的版本
 * @param candidateVersions - 候选版本（官方版本列表）
 * @param bootJarMajorVersion - boot jar 的大版本；读不出来为 null
 * @returns 选中的版本；一个都没有时为 null
 */
export const pickDefaultVersion = (
  installedVersions: readonly string[],
  candidateVersions: readonly string[],
  bootJarMajorVersion: number | null,
): string | null => {
  if (bootJarMajorVersion === null) {
    const installed = sortVersions(filterVersions(installedVersions), 'desc');
    if (installed.length > 0) return installed[0];
    const candidates = sortVersions(filterVersions(candidateVersions), 'desc');
    return candidates.length > 0 ? candidates[0] : null;
  }
  return (
    pickLatestForMajor(installedVersions, bootJarMajorVersion) ??
    pickLatestForMajor(candidateVersions, bootJarMajorVersion)
  );
};
