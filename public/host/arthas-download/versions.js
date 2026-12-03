/**
 * @file Arthas 版本列表（CommonJS，preload 侧，下载组）
 *
 * 从官方版本接口取版本号：GET https://arthas.aliyun.com/api/versions，每行一个版本。
 * 只保留形如 x.y.z 的，按语义版本从新到旧排（实施约定 §5.7）。
 *
 * 「发请求」是可注入的依赖：真实实现见同目录的 net/http-client.js，单测用假实现替换。
 */

/** 官方版本接口 */
const VERSIONS_URL = 'https://arthas.aliyun.com/api/versions';

/** 语义版本号：x.y.z */
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/**
 * 解析版本列表的文本：每行一个版本，滤掉非 x.y.z 的，按从新到旧排
 * @param {string} text - 接口返回的文本
 * @returns {string[]} 版本号，从新到旧
 */
const parseVersions = (text) => {
  const versions = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => VERSION_PATTERN.test(line));
  return versions.sort(compareVersions).reverse();
};

/**
 * 比较两个 x.y.z 版本号
 * @param {string} left - 左边的版本
 * @param {string} right - 右边的版本
 * @returns {number} 负数表示 left 更旧，0 相等，正数表示 left 更新
 */
const compareVersions = (left, right) => {
  const leftParts = left.split('.').map(Number);
  const rightParts = right.split('.').map(Number);
  for (const [index, part] of leftParts.entries()) {
    const diff = part - (rightParts[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

/**
 * 取官方版本列表
 * @param {import('./net/http-client.js').HttpClient} http - HTTP 客户端（可注入）
 * @param {string | null} proxy - HTTP 代理地址，不用代理时传 null
 * @returns {Promise<string[]>} 版本号，从新到旧
 */
const listVersions = async (http, proxy) => {
  const text = await http.getText(VERSIONS_URL, proxy);
  return parseVersions(text);
};

module.exports = { VERSIONS_URL, VERSION_PATTERN, parseVersions, compareVersions, listVersions };
