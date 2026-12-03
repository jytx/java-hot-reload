/**
 * @file 远端命令的身份切换包装（CommonJS，preload 侧纯函数）
 *
 * 场景：SSH 登录用户是 root，但要热更新的 JVM 是用另一个用户（如 appuser）启动的。
 * 非 root 不能 attach 别人启动的 JVM，所以要把命令切到那个用户的身份下执行。
 *
 * 为什么不是「连上后发一次 su - appuser」：
 * SSH 的 exec 通道每次都是独立的非交互会话，没有会话状态。发一次 su 只会开启一个
 * 立刻因为标准输入 EOF 而退出的登录 shell，下一条命令又回到 root。
 * 所以切换必须落在「每条命令」上：把命令包进 su 的 -c 参数里，让 su 直接以目标用户
 * 执行它（su - <用户> -c '<命令>'）。
 *
 * 两条副作用必须一起处理，否则切换后必然出错：
 * 1. $HOME 变成目标用户的家目录：~/.arthas/lib 指到目标用户的 Arthas 库，这正是想要的
 *    （Arthas 装在应用用户的家目录里，root 那份未必存在）。
 * 2. 目录属主变成目标用户：上传目录的属主校验必须按目标用户算，不能再按 root 算。
 *    见 effectiveUserOf。
 */

/**
 * 从「开始时发送的文本」里解析出切换到的目标用户
 * 认得的形式：su - 用户 / su 用户 / su -l 用户（su 是切换身份最常见的写法）
 * 认不出时返回 null：文本不是 su 切换，或者没写用户
 * @param {string} [startText] - 开始时发送文本
 * @returns {string | null} 目标用户名；没有可识别的切换时为 null
 */
const switchUserOf = (startText) => {
  const text = typeof startText === 'string' ? startText.trim() : '';
  if (text === '') return null;
  // 只认 su 开头的：su - appuser / su appuser / su -l appuser
  const match = /^su\s+(?:-l\s+)?(?:-)?\s*(\S+)$/.exec(text);
  if (match === null) return null;
  const user = match[1];
  // su 的选项已经吃掉了，这里拿到的是用户名
  return user === '' || user.startsWith('-') ? null : user;
};

/**
 * 把一条远端命令包装成「切换到目标用户后执行」
 * 没有可识别的切换时原样返回（大多数服务器不需要切换）
 * @param {string} command - 原命令
 * @param {(value: string) => string} shellQuote - 单引号转义函数
 * @param {string} [startText] - 开始时发送文本
 * @returns {string} 包装后的命令
 */
const wrapCommand = (command, shellQuote, startText) => {
  const text = typeof startText === 'string' ? startText.trim() : '';
  if (text === '') return command;
  // 只处理 su 切换：su - <用户> -c '<命令>'
  // 文本里若还有别的内容（例如多段命令），无法安全地与 -c 组合，原样执行
  const match = /^su\s+(?:-l\s+)?(?:-)?\s*(\S+)$/.exec(text);
  if (match === null) return command;
  return `${text} -c ${shellQuote(command)}`;
};

/**
 * 这台服务器上实际执行命令的用户：切换了身份就是目标用户，否则是 SSH 登录用户
 * 属主校验（上传目录、attach 权限）要按这个用户算
 * @param {string} loginUser - SSH 登录用户名
 * @param {string} [startText] - 开始时发送文本
 * @returns {string} 实际执行命令的用户名
 */
const effectiveUserOf = (loginUser, startText) => {
  const switched = switchUserOf(startText);
  return switched === null ? loginUser : switched;
};

module.exports = { switchUserOf, wrapCommand, effectiveUserOf };
