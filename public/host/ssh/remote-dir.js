/**
 * @file 远端目录的创建与校验（CommonJS，preload 侧共享模块）
 *
 * 上传之前要把远端目录准备好，并确认这个目录是「自己的」：
 * - 批次目录必须独占创建（mkdir 不带 -p，已存在就报错），并校验属主是执行用户——
 *   上传目录常在 /tmp 这类世界可写的路径下，若用 mkdir -p 建目录，同机的低权用户只要抢先建好同名目录，
 *   就能在 root 写入 class 之后替换文件，再被 retransform 加载进目标 JVM；
 * - 目录名还要带随机后缀（remoteDirNameOf），否则目录名可被猜到，抢先创建照样能成功；
 * - 批次目录的父目录（上传根目录）是 mkdir -p 出来的，独占创建管不到它：
 *   写任何东西之前先用 assertTrustedDir 确认它是登录用户或 root 的、别人不能改的真实目录（判断规则见 dir-trust.js）。
 *
 * 只负责目录；往目录里写文件在同目录的 upload.js。
 */

const { shellQuote } = require('./shell-quote.js');
const { execWithClient, resolveTimeout, DEFAULT_EXEC_TIMEOUT_MS } = require('./exec.js');
const { DIR_STAT_FORMAT, dirTrustErrorOf } = require('./dir-trust.js');

/**
 * 生成带随机后缀的远端目录名：<名字>-<yyyyMMddHHmmss>-<随机后缀>
 * 约定 §3.1 原本只带秒级时间戳，那个名字能被猜到：同机低权用户抢先建好同名目录就能替换 class。
 * 加随机后缀后猜不中，配合独占创建（mkdir 不带 -p）与属主校验就能挡住。
 * @param {string} name - 目录名前缀，如类简名 SaleOrderService
 * @param {Date} date - 时间
 * @returns {string} 目录名
 */
const remoteDirNameOf = (name, date) => {
  /**
   * 两位补零
   * @param {number} value - 数字
   * @returns {string} 补零后的字符串
   */
  const pad2 = (value) => String(value).padStart(2, '0');
  const stamp =
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}` +
    `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
  // 6 位十六进制随机：足够让目录名不可预测，又短到不影响命令行长度
  const suffix = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0');
  return `${name}-${stamp}-${suffix}`;
};

/**
 * 确认远端目录可以放心往里写：真实目录、属主是登录用户或 root、其他用户不能改动
 * @param {import('./exec.js').SshClient} client - 已 ready 的 Client
 * @param {string} dir - 远端目录的绝对路径
 * @param {string} owner - 登录用户名
 * @param {number} timeoutMs - 超时上限（毫秒）
 * @returns {Promise<void>} 可信时落定
 * @throws {Error} stat 失败，或目录不可信（原因写在文案里）
 */
const assertTrustedDir = async (client, dir, owner, timeoutMs) => {
  const limit = resolveTimeout(timeoutMs, DEFAULT_EXEC_TIMEOUT_MS);
  /** @type {{stdout: string, stderr: string, code: number}} */
  let stat;
  try {
    // LC_ALL=C：stat 的文件类型一栏跟着区域设置翻译，固定成英文才认得出 directory
    stat = await execWithClient(client, `LC_ALL=C stat -c '${DIR_STAT_FORMAT}' ${shellQuote(dir)}`, limit);
  } catch (err) {
    throw new Error(`无法确认远端目录 ${dir} 的属主与权限：${err instanceof Error ? err.message : String(err)}`);
  }
  if (stat.code !== 0) {
    throw new Error(`无法确认远端目录 ${dir} 的属主与权限（stat 退出码 ${stat.code}）`);
  }
  const reason = dirTrustErrorOf(stat.stdout, owner);
  if (reason !== null) throw new Error(`远端目录 ${dir} ${reason}`);
};

/**
 * 独占创建远端目录并校验属主
 * @param {import('./exec.js').SshClient} client - 已 ready 的 Client
 * @param {string} remoteDir - 远端目录的绝对路径
 * @param {string} owner - 期望的目录属主（SSH 登录用户名）；为空串表示不校验
 * @param {number} timeoutMs - 超时上限（毫秒）
 * @returns {Promise<void>} 目录就绪时落定
 */
const createRemoteDir = async (client, remoteDir, owner, timeoutMs) => {
  const limit = resolveTimeout(timeoutMs, DEFAULT_EXEC_TIMEOUT_MS);
  // 独占创建：已存在即失败（不加 -p）。父目录不存在时报错，由调用方先建好父目录。
  // 注意远端命令的失败只看退出码：ssh2 的 exec 回调里 err 只表示通道打不开，
  // 远端 mkdir 返回非零（目录已存在）时 err 仍是 null，得读流的 close 事件。
  /** @type {{stdout: string, stderr: string, code: number}} */
  let result;
  try {
    result = await execWithClient(client, `mkdir ${shellQuote(remoteDir)}`, limit);
  } catch (err) {
    throw new Error(`远端目录 ${remoteDir} 创建失败：${err instanceof Error ? err.message : String(err)}`);
  }
  if (result.code !== 0) {
    throw new Error(
      `远端目录 ${remoteDir} 创建失败（mkdir 退出码 ${result.code}）：目录可能已存在，或当前执行身份对它没有写权限`,
    );
  }
  if (owner === '') return;
  // 校验目录属主：不能是别人建的（抢先创建后替换 class 的那一种攻击）
  /** @type {{stdout: string, stderr: string, code: number}} */
  let stat;
  try {
    stat = await execWithClient(client, `stat -c '%U' ${shellQuote(remoteDir)}`, limit);
  } catch (err) {
    throw new Error(`无法确认远端目录 ${remoteDir} 的属主：${err instanceof Error ? err.message : String(err)}`);
  }
  const actual = stat.stdout.trim();
  if (actual !== owner) {
    throw new Error(`远端目录 ${remoteDir} 的属主是 ${actual}，不是执行用户 ${owner}，拒绝写入`);
  }
};

module.exports = { remoteDirNameOf, assertTrustedDir, createRemoteDir };
