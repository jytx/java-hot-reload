/**
 * @file 把本地文件经 exec 通道写到远端（CommonJS，preload 侧共享模块）
 *
 * 不依赖 sftp 子系统（实施约定 §5.4）：先独占创建远端目录，再对文件执行 `cat > '<路径>'`
 * 并把字节写入 exec 流的标准输入，最后用 `wc -c` 核对大小。
 *
 * 目录必须独占创建（mkdir 不带 -p，已存在就报错），并校验目录属主是登录用户：
 * 上传目录常在 /tmp 这类世界可写的路径下，若用 mkdir -p 建目录，同机的低权用户只要抢先建好同名目录，
 * 就能在 root 写入 class 之后替换文件，再被 retransform 加载进目标 JVM。
 * 目录名还要带随机后缀（见 remoteDirNameOf），否则目录名可被猜到，抢先创建照样能成功。
 *
 * 批次目录的父目录（上传根目录）是 mkdir -p 出来的，独占创建管不到它：写任何东西之前先用
 * assertTrustedDir 确认它是登录用户或 root 的、别人不能改的真实目录（判断规则见 dir-trust.js）。
 */

const fs = require('fs');
const { shellQuote } = require('./shell-quote.js');
const { execWithClient, resolveTimeout, DEFAULT_EXEC_TIMEOUT_MS } = require('./exec.js');
const { DIR_STAT_FORMAT, dirTrustErrorOf } = require('./dir-trust.js');

/**
 * 每次写入的标准输入字节数：分块写才能按块回报进度；64KB 既够粗，也不会把 ssh2 的写队列压得太碎
 */
const WRITE_CHUNK_BYTES = 64 * 1024;

/**
 * 待上传的文件
 * @typedef {object} UploadFile
 * @property {string} localPath 本地文件路径
 * @property {string} fileName 远端文件名（放在远端目录下）
 */

/**
 * 上传进度回调：每写完一块调用一次
 * @typedef {(sent: number, total: number) => void} UploadProgress
 */

/**
 * 上传结果
 * @typedef {object} UploadResult
 * @property {string} name 远端文件名
 * @property {number} bytes 实际写入的字节数
 */

/**
 * 生成带随机后缀的远端目录名：<类简名>-<yyyyMMddHHmmss>-<随机后缀>
 * 约定 §3.1 原本只带秒级时间戳，那个名字能被猜到：同机低权用户抢先建好同名目录就能替换 class。
 * 加随机后缀后猜不中，配合独占创建（mkdir 不带 -p）与属主校验就能挡住。
 * @param {string} simpleName - 类简名，如 SaleOrderService
 * @param {Date} date - 时间
 * @returns {string} 目录名
 */
const remoteDirNameOf = (simpleName, date) => {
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
  return `${simpleName}-${stamp}-${suffix}`;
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

/**
 * 把一段字节写到远端文件，并用 wc -c 核对大小
 * @param {import('./exec.js').SshClient} client - 已 ready 的 Client
 * @param {string} remotePath - 远端文件的绝对路径
 * @param {Buffer} content - 文件内容
 * @param {number} timeoutMs - 超时上限（毫秒）
 * @param {UploadProgress | null} onProgress - 进度回调；不需要进度时传 null
 * @returns {Promise<{bytes: number}>} 实际写入的字节数
 */
const writeRemoteFile = (client, remotePath, content, timeoutMs, onProgress) =>
  new Promise((resolve, reject) => {
    const limit = resolveTimeout(timeoutMs, DEFAULT_EXEC_TIMEOUT_MS);
    // 没给回调（undefined）与明确给了 null 一样对待：调用方漏传时不回报度，而不是在上传中途炸掉
    const progress = onProgress ?? null;
    client.exec(`cat > ${shellQuote(remotePath)}`, (catErr, stream) => {
      if (catErr) {
        reject(catErr);
        return;
      }
      const timer = setTimeout(() => {
        reject(new Error(`上传超过 ${limit}ms 没有结束`));
      }, limit);
      // 远端命令结束看 'exit'，不看 'close'。
      //
      // ssh2 的 channel 建的时候带了 emitClose: false，'close' 只有在可读端被消费
      // （注册了 data 监听、流进入 flowing 模式）时才会发出来。
      // 上传用的流从不读 stdout，'close' 永远不会来，这个 promise 就一直挂着：
      // 界面上的进度停在 100%、按钮一直转，后面的解压与校验一步都做不了。
      // 'exit' 不管有没有人读 stdout 都会发，参数是远端命令的退出码。
      stream.on('exit', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error(`写入远端文件失败，退出码 ${code}`));
          return;
        }
        // 用 wc -c 核对大小：内容被截断或写了一半都能查出来
        execWithClient(client, `wc -c < ${shellQuote(remotePath)}`, limit).then(
          (result) => {
            const bytes = Number.parseInt(result.stdout.trim(), 10);
            if (!Number.isInteger(bytes)) {
              reject(new Error(`无法核对远端文件大小：${result.stdout.trim()}`));
              return;
            }
            if (bytes !== content.length) {
              reject(new Error(`远端文件大小不符：期望 ${content.length} 字节，实际 ${bytes} 字节`));
              return;
            }
            resolve({ bytes });
          },
          reject,
        );
      });
      stream.on('error', (/** @type {Error} */ err) => {
        clearTimeout(timer);
        reject(new Error(`写入远端文件失败：${err.message}`));
      });
      // 分块写：每写完一块（ssh2 确认已交出去）回报一次进度，远端 cat 不会看到块与块的边界
      let offset = 0;
      /**
       * 写下一块；全部写完后结束标准输入，远端 cat 收到 EOF 才收尾
       */
      const writeNext = () => {
        if (offset >= content.length) {
          stream.end();
          return;
        }
        const chunk = content.subarray(offset, offset + WRITE_CHUNK_BYTES);
        offset += chunk.length;
        const sent = offset;
        stream.write(chunk, () => {
          if (progress !== null) progress(sent, content.length);
          writeNext();
        });
      };
      writeNext();
    });
  });

/**
 * 把一个本地文件写到远端（先建目录再写文件）
 * @param {import('./exec.js').SshClient} client - 已 ready 的 Client
 * @param {string} localPath - 本地文件路径
 * @param {string} remotePath - 远端文件路径
 * @param {string} owner - 期望的目录属主；为空串表示不校验
 * @param {number} timeoutMs - 超时上限（毫秒）
 * @param {UploadProgress | null} onProgress - 进度回调；不需要进度时传 null
 * @returns {Promise<{bytes: number}>} 实际写入的字节数
 */
const upload = async (client, localPath, remotePath, owner, timeoutMs, onProgress) => {
  const limit = resolveTimeout(timeoutMs, DEFAULT_EXEC_TIMEOUT_MS);
  const content = fs.readFileSync(localPath);
  const dir = remotePath.slice(0, remotePath.lastIndexOf('/'));
  await createRemoteDir(client, dir, owner, limit);
  return writeRemoteFile(client, remotePath, content, limit, onProgress);
};

/**
 * 把一批本地文件写到同一个远端目录（目录只建一次、属主只校验一次）
 * @param {import('./exec.js').SshClient} client - 已 ready 的 Client
 * @param {string} remoteDir - 远端目录的绝对路径
 * @param {UploadFile[]} files - 待上传的文件
 * @param {string} owner - 期望的目录属主；为空串表示不校验
 * @param {number} timeoutMs - 超时上限（毫秒）
 * @param {UploadProgress | null} onProgress - 进度回调（按全部文件的总字节数计）；不需要进度时传 null
 * @returns {Promise<UploadResult[]>} 每个文件的写入结果
 */
const uploadFiles = async (client, remoteDir, files, owner, timeoutMs, onProgress) => {
  const limit = resolveTimeout(timeoutMs, DEFAULT_EXEC_TIMEOUT_MS);
  // 先把内容读进内存：读不到就当场失败，不要先在远端建好目录再报错
  const prepared = files.map((file) => ({
    name: file.fileName,
    content: fs.readFileSync(file.localPath),
  }));
  await createRemoteDir(client, remoteDir, owner, limit);
  /** @type {UploadResult[]} */
  const results = [];
  const total = prepared.reduce((sum, file) => sum + file.content.length, 0);
  const progress = onProgress ?? null;
  let sentBefore = 0;
  for (const file of prepared) {
    /**
     * 这个文件的进度换算成整批的进度
     * @param {number} sent - 这个文件已写的字节数
     * @returns {void}
     */
    const report = (sent) => {
      if (progress !== null) progress(sentBefore + sent, total);
    };
    const written = await writeRemoteFile(
      client,
      `${remoteDir}/${file.name}`,
      file.content,
      limit,
      progress === null ? null : report,
    );
    sentBefore += file.content.length;
    results.push({ name: file.name, bytes: written.bytes });
  }
  return results;
};

module.exports = {
  remoteDirNameOf,
  assertTrustedDir,
  createRemoteDir,
  writeRemoteFile,
  upload,
  uploadFiles,
};
