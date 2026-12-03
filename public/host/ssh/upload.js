/**
 * @file 把本地文件经 exec 通道写到远端（CommonJS，preload 侧共享模块）
 *
 * 不依赖 sftp 子系统（实施约定 §5.4）：对文件执行 `cat > '<路径>'` 并把字节写入 exec 流的标准输入，
 * 最后用 `wc -c` 核对大小。
 *
 * 目录的创建与校验在同目录的 remote-dir.js（独占创建、属主校验、上传根目录的可信性检查）：
 * 上传目录常在 /tmp 这类世界可写的路径下，目录名若可被猜到，同机的低权用户就能抢先建好同名目录，
 * 等 root 把 class 写进去之后再替换文件，被 retransform 加载进目标 JVM。
 */

const fs = require('fs');
const { shellQuote } = require('./shell-quote.js');
const { execWithClient, resolveTimeout, DEFAULT_EXEC_TIMEOUT_MS } = require('./exec.js');
const { createRemoteDir } = require('./remote-dir.js');

/**
 * 每次写入的标准输入字节数：分块写才能按块回报进度；64KB 既够粗，也不会把 ssh2 的写队列压得太碎
 */
const WRITE_CHUNK_BYTES = 64 * 1024;

/**
 * 待上传的文件
 * @typedef {object} UploadFile
 * @property {string} localPath 本地路径
 * @property {string} fileName 远端相对路径：放在远端目录下，可以带子目录（如 com/x/A.class）
 */

/**
 * 上传进度回调：每写完一块调用一次
 * @typedef {(sent: number, total: number) => void} UploadProgress
 */

/**
 * 上传结果
 * @typedef {object} UploadResult
 * @property {string} name 远端相对路径
 * @property {number} bytes 实际写入的字节数
 */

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
 * 远端相对路径里的子目录：'com/x/A.class' → 'com/x'；没有子目录时为空串
 * @param {string} fileName - 远端相对路径
 * @returns {string} 子目录
 */
const subdirOf = (fileName) => {
  const index = fileName.lastIndexOf('/');
  return index < 0 ? '' : fileName.slice(0, index);
};

/**
 * 校验远端相对路径只能落在远端目录之内。
 * 文件名来自外部（编译产物的包路径），不能让它带绝对路径、`..` 或反斜杠，否则 `cat >` 会写到批次目录外面去。
 * @param {string} fileName - 远端相对路径
 * @returns {void} 合法时无事发生
 * @throws {Error} 路径不合法
 */
const assertRelativePath = (fileName) => {
  const segments = fileName.split('/');
  const safe =
    fileName !== '' &&
    !fileName.startsWith('/') &&
    !fileName.includes('\\') &&
    segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');
  if (!safe) throw new Error(`远端相对路径不合法（不能是绝对路径，也不能含 .. 或空段）：${fileName}`);
};

/**
 * 把一批本地文件写到同一个远端目录（目录只建一次、属主只校验一次）
 * 文件名可以带子目录：子目录在刚独占创建的批次目录下递归创建，别的用户插不进来。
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
  // 先把内容读进内存、校验文件名：有问题就当场失败，不要先在远端建好目录再报错
  const prepared = files.map((file) => {
    assertRelativePath(file.fileName);
    return { name: file.fileName, content: fs.readFileSync(file.localPath) };
  });
  await createRemoteDir(client, remoteDir, owner, limit);
  const subdirs = [...new Set(prepared.map((file) => subdirOf(file.name)).filter((dir) => dir !== ''))];
  if (subdirs.length > 0) {
    const made = await execWithClient(
      client,
      `mkdir -p ${subdirs.map((dir) => shellQuote(`${remoteDir}/${dir}`)).join(' ')}`,
      limit,
    );
    if (made.code !== 0) throw new Error(`远端子目录创建失败（mkdir 退出码 ${made.code}）`);
  }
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

module.exports = { writeRemoteFile, upload, uploadFiles };
