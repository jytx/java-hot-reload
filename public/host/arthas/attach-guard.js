/**
 * @file Arthas attach 属主校验（CommonJS，preload 侧纯函数）
 *
 * 非 root 用户只能 attach 自己启动的 JVM。生产确认框取差异时也会先 attach，
 * 因此校验必须发生在连接目标进程之前，不能等到 retransform 才做。
 */

/**
 * 判断实际执行命令的用户有没有权 attach 目标进程。
 * @param {string} loginUser - 实际执行命令的用户（切换了身份就是目标用户，否则是 SSH 登录用户）
 * @param {string} processUser - 目标 JVM 的属主
 * @returns {string | null} 无权时返回说明；有权时返回 null
 */
const attachOwnerError = (loginUser, processUser) => {
  if (loginUser === 'root') return null;
  if (processUser === '') return '无法确认目标 JVM 的属主，拒绝 attach';
  if (loginUser !== processUser) {
    return `执行身份 ${loginUser} 不是 root，也不是目标进程属主 ${processUser}，非 root 只能 attach 自己启动的 JVM`;
  }
  return null;
};

module.exports = { attachOwnerError };
