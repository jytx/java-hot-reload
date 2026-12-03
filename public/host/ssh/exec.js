/**
 * @file SSH exec 通道：在已就绪的连接上执行远程命令（CommonJS，preload 侧共享模块）
 *
 * 关键约定（实施约定 §5.1）：拿到流后立刻 `stream.end()` 发标准输入 EOF。
 * ssh2 默认 allowHalfOpen = true，不这么做的话 arthas-boot 匹配不到进程时
 * 会进入交互式「请选择进程」并一直等着。
 */

/**
 * ssh2 的 exec 流：可读 stdout / stderr，结束时给出退出码，标准输入可写入并结束
 *
 * 事件说明（实测 ssh2 1.17）：
 * - 'exit'：远端命令退出时发出，参数是退出码。**一定会发**，与有没有人读 stdout 无关。
 * - 'close'：只有在可读端被消费（注册了 data 监听、流进入 flowing 模式）时才会发。
 *   拿不到退出码时不要依赖它 —— 见 upload.js 里 writeRemoteFile 的注释。
 * @typedef {object} ExecStream
 * @property {(event: string, handler: (payload: never) => void) => unknown} on
 * @property {{ on: (event: string, handler: (payload: never) => void) => void }} stderr
 * @property {(content: Buffer, callback: () => void) => unknown} write
 * @property {(content?: Buffer) => void} end
 */

/**
 * ssh2 的客户端（这里只用到用到的部分）
 * @typedef {object} SshClient
 * @property {(command: string, callback: (err: Error | null, stream: ExecStream) => void) => void} exec
 * @property {(config: object) => void} connect
 * @property {(event: string, handler: (payload: never) => void) => void} on
 * @property {(...args: never[]) => void} end
 */

/** 远端命令的默认超时（毫秒）：超时后本地放弃，远端命令由命令自带的 timeout 收尾 */
const DEFAULT_EXEC_TIMEOUT_MS = 120000;

/**
 * 归一化超时上限：调用方漏传或传了非数字时用默认值。
 * 不能写成函数默认参数（工作区 AGENTS.md 禁止默认参数值），但更不能让 timeoutMs 是 undefined：
 * setTimeout(fn, undefined) 会立刻触发，于是每个调用都报「超过 undefinedms 没有结束」。
 * @param {unknown} timeoutMs - 调用方给的上限
 * @param {number} fallback - 缺省时用哪个常量
 * @returns {number} 有效的上限（毫秒）
 */
const resolveTimeout = (timeoutMs, fallback) =>
  typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : fallback;

/**
 * 收集 exec 流输出（stdout/stderr/退出码）
 * 按「字节」累积、结束时一次性解码：逐块 toString() 会把被拆在两块里的多字节字符
 * （UTF-8 的一个汉字占三个字节）解成替换符 U+FFFD，反编译源码里的中文因此出现伪差异。
 * @param {ExecStream} stream - exec 流
 * @param {number} timeoutMs - 超时上限
 * @returns {Promise<{stdout: string, stderr: string, code: number}>}
 */
const collectStream = (stream, timeoutMs) => {
  const limit = resolveTimeout(timeoutMs, DEFAULT_EXEC_TIMEOUT_MS);
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const stdoutChunks = [];
    /** @type {Buffer[]} */
    const stderrChunks = [];
    /**
     * 把一块输出转成字节留起来
     * ssh2 的 data 事件给的是 Buffer；万一调用方调过 setEncoding 给了字符串，也按 UTF-8 转回字节，口径不变
     * @param {Buffer | string} chunk - 一块输出
     * @returns {Buffer} 字节
     */
    const toChunk = (chunk) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
    const timer = setTimeout(() => {
      reject(new Error(`远端命令超过 ${limit}ms 没有结束`));
    }, limit);
    stream.on('data', (/** @type {Buffer} */ chunk) => {
      stdoutChunks.push(toChunk(chunk));
    });
    stream.stderr.on('data', (/** @type {Buffer} */ chunk) => {
      stderrChunks.push(toChunk(chunk));
    });
    stream.on('close', (/** @type {number} */ code) => {
      clearTimeout(timer);
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        code,
      });
    });
  });
};

/**
 * 在已就绪的 ssh2 client 上执行远程命令
 * timeoutMs 可以不传：漏传时用 DEFAULT_EXEC_TIMEOUT_MS（见 resolveTimeout）
 * @param {SshClient} client - 已 ready 的 Client
 * @param {string} command - shell 命令
 * @param {number} timeoutMs - 超时上限（毫秒）
 * @returns {Promise<{stdout: string, stderr: string, code: number}>}
 */
const execWithClient = (client, command, timeoutMs) =>
  new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) {
        reject(err);
        return;
      }
      // 立即发标准输入 EOF：远端命令不该等输入
      stream.end();
      collectStream(stream, timeoutMs).then(resolve, reject);
    });
  });

module.exports = { DEFAULT_EXEC_TIMEOUT_MS, resolveTimeout, collectStream, execWithClient };
