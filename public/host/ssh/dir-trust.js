/**
 * @file 远端目录的可信性判断（CommonJS，preload 侧）
 *
 * 批次目录是独占创建、校验属主的，但它的父目录（上传根目录，如 /tmp/hotdeploy）是 mkdir -p 出来的。
 * 根目录若被同机的低权用户抢先建好（属主是他、人人可写），他就能在 root 建好批次目录之后把它改名、
 * 再放一个同名目录进去：之后写进去的 class 落在他的目录里，再被 retransform 加载进目标 JVM。
 * 所以根目录必须同时满足三条：
 *   1. 是真实目录，不是符号链接（链接能把写入引到别人的目录里）；
 *   2. 属主是登录用户或 root（别人建的目录不写）；
 *   3. 其他用户不能写，或者带 sticky 位（/tmp 那样：人人能建，但只有属主能改名或删除自己的条目）。
 *
 * 判断只看 `stat -c '%U %a %F'` 的输出，是纯函数；发命令的两侧（上传链路、推送安装）执行通道不同，
 * 各自在自己的模块里发命令，然后都交给这里判断。
 */

/** stat 的输出格式：属主、八进制权限、文件类型 */
const DIR_STAT_FORMAT = '%U %a %F';

/** 权限位：sticky、group 写、other 写 */
const STICKY_BIT = 0o1000;
const GROUP_WRITE = 0o020;
const OTHER_WRITE = 0o002;

/**
 * 远端目录是否可信
 *
 * 属主必须是「实际执行命令的用户」或 root：这两个属主的目录不可能是同机的低权用户
 * 抢先建出来的（抢先建的属主只能是他自己），所以写进去是安全的。
 *
 * 这里判的是「安全」，不是「能不能写」：属主是 root 的 755 目录，当前执行身份写不进去，
 * 那是权限问题，由 mkdir 自己报（见 upload.js 的 createRemoteDir），不在这里猜。
 * @param {string} statOutput - `LC_ALL=C stat -c '%U %a %F' <目录>` 的标准输出，如 `root 1777 directory`
 * @param {string} owner - 期望的属主（实际执行命令的用户名）
 * @returns {string | null} 不可信的原因；可信时返回 null
 */
const dirTrustErrorOf = (statOutput, owner) => {
  const match = /^(\S+)\s+([0-7]{3,4})\s+(.+)$/.exec(statOutput.trim());
  if (match === null) return '读不出属主与权限，拒绝写入';
  const actualOwner = match[1];
  const modeText = match[2];
  const typeText = match[3];
  if (typeText !== 'directory') {
    return `是${typeText}而不是真实目录，拒绝写入：请把上传目录改成真实路径`;
  }
  if (actualOwner !== owner && actualOwner !== 'root') {
    return `的属主是 ${actualOwner}，既不是执行用户 ${owner} 也不是 root，可能被别的用户抢先创建，拒绝写入`;
  }
  const mode = Number.parseInt(modeText, 8);
  const writableByOthers = (mode & GROUP_WRITE) !== 0 || (mode & OTHER_WRITE) !== 0;
  if (writableByOthers && (mode & STICKY_BIT) === 0) {
    return `的权限是 ${modeText}，其他用户可以改动其中的目录，拒绝写入：请去掉 group / other 的写权限，或像 /tmp 那样加上 sticky 位`;
  }
  return null;
};

module.exports = { DIR_STAT_FORMAT, dirTrustErrorOf };
