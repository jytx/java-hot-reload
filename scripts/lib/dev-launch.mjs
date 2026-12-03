/**
 * 后台拉起 Vite 开发服务器，并让它脱离调用方的进程组。由 scripts/dev-server.sh 调用。
 *
 * 为什么不用 `nohup … &`：dev-server.sh 的使用者是自动化进程（界面走查、并行开发的代理），
 * 这类进程结束时常常连同整个进程组一起被结束；nohup 只挡 SIGHUP，挡不住按进程组发的 SIGTERM / SIGKILL。
 * Node 的 detached: true 会让子进程成为新会话的首进程，与调用方的进程组彻底分开。
 *
 * 用法：node scripts/lib/dev-launch.mjs <插件根目录> <日志文件>
 * 输出：子进程的 PID（写到标准输出，由 dev-server.sh 写进 PID 文件）
 */
import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import path from 'node:path';

const projectDir = process.argv[2];
const logFile = process.argv[3];
if (!projectDir || !logFile) {
  console.error('用法: node dev-launch.mjs <插件根目录> <日志文件>');
  process.exit(2);
}

// 与 package.json 的 dev 脚本等价（vite 的 bin 入口），只是不经过 pnpm：
// 这样拿到的 PID 就是 vite 进程本身，停止时直接结束它即可，不会留下 pnpm 或 shell 的孤儿进程
const viteScript = path.join(projectDir, 'node_modules', 'vite', 'bin', 'vite.js');
const logFd = openSync(logFile, 'a');

const child = spawn(process.execPath, [viteScript], {
  cwd: projectDir,
  detached: true,
  stdio: ['ignore', logFd, logFd],
});

child.on('error', (err) => {
  console.error(`[dev-launch] 启动失败：${err.message}`);
  process.exit(1);
});

// spawn 事件表示进程已经拉起；此时打印 PID 并解除引用，让本启动器立即退出、不拖住子进程
child.on('spawn', () => {
  console.log(child.pid);
  child.unref();
});
