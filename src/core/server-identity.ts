/**
 * @file 服务器配置里「开始时发送文本」的解析与校验（纯函数）
 *
 * 场景：SSH 登录用户是 root，但要热更新的 JVM 是用另一个用户（如 appuser）启动的。
 * 非 root 不能 attach 别人启动的 JVM，所以要把远端命令切到那个用户的身份下执行。
 *
 * SSH 的 exec 通道每次都是独立的非交互会话，没有会话状态：连上后发一次 `su - appuser`
 * 只会开启一个立刻因标准输入 EOF 而退出的登录 shell，下一条命令又回到 root。
 * 所以切换必须落在「每条命令」上：命令被包进 `su - <用户> -c '<命令>'`。
 *
 * preload 侧有对应的实现（public/host/ssh/command-wrap.js），两边规则必须一致。
 */

/** su 切换的形态：su - 用户 / su 用户 / su -l 用户 */
const SU_SWITCH = /^su\s+(?:-l\s+)?(?:-)?\s*(\S+)$/;

/**
 * 从「开始时发送的文本」里解析出切换到的目标用户
 * @param startText - 开始时发送的文本
 * @returns 目标用户名；没有可识别的切换时为 null
 */
export const switchUserOf = (startText: string | undefined): string | null => {
  const text = (startText ?? '').trim();
  if (text === '') return null;
  const match = SU_SWITCH.exec(text);
  if (match === null) return null;
  const user = match[1];
  return user === '' || user.startsWith('-') ? null : user;
};

/**
 * 这台服务器上实际执行命令的用户：切换了身份就是目标用户，否则是 SSH 登录用户
 * 属主校验（上传目录、attach 权限）要按这个用户算
 * @param loginUser - SSH 登录用户名
 * @param startText - 开始时发送的文本
 * @returns 实际执行命令的用户名
 */
export const effectiveUserOf = (loginUser: string, startText: string | undefined): string => {
  const switched = switchUserOf(startText);
  return switched === null ? loginUser : switched;
};

/**
 * 校验「开始时发送的文本」：只认 su 切换形式
 * @param startText - 开始时发送的文本
 * @returns 错误信息；空串表示通过
 */
export const validateStartText = (startText: string): string => {
  const text = startText.trim();
  if (text === '') return '';
  if (switchUserOf(text) !== null) return '';
  return '只支持 su 切换用户，如「su - appuser」或「su appuser」；留空表示不切换用户';
};
