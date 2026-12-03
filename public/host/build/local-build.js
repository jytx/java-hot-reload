/**
 * @file 本地编译（CommonJS，preload 侧）：用 mvn 编译模块
 *
 * 约定 §3.1 第 2 步：在 <rootPath>/<moduleDir> 下启动 <mvnPath> <mvnArgs…> compile，
 * 环境变量 JAVA_HOME=<javaHome>；输出逐行推给调用方（链路层转成 hr:log）；
 * 非零退出 → 「编译失败」；超过 10 分钟 → 结束进程并报错。
 *
 * 进程启动函数（spawn）是参数传进来的，测试可以注入假的：
 * 这样单测不用真的跑 mvn，也能覆盖「非零退出」「超时」「中止」这些分支。
 */

const path = require('path');

/** 编译超时（毫秒）：约定 §3.1，超过 10 分钟结束进程并报错 */
const COMPILE_TIMEOUT_MS = 600000;

/** 中止编译时的报错文案（与假宿主保持一致） */
const CANCELLED_MESSAGE = '已取消';

/**
 * 编译用的项目配置（结构见 src/types/config.ts 的 ProjectConfig）
 * @typedef {object} ProjectLike
 * @property {string} rootPath 工程根目录
 * @property {string} mvnPath mvn 可执行文件
 * @property {string} javaHome 编译用 JDK
 * @property {string[]} mvnArgs mvn 参数（不含 compile 目标）
 * @property {'fast' | 'maven'} [compileMode] 编译方式：fast 走 javac 精确编译，maven 走 mvn 编译整个模块
 */

/**
 * 编译请求
 * @typedef {object} CompileRequest
 * @property {string} cwd 工作目录（模块目录）
 * @property {string} command mvn 可执行文件
 * @property {string[]} args 完整参数（含目标：mvn 是 compile / dependency:build-classpath，javac 是完整的编译参数）
 * @property {string} javaHome 编译用 JDK
 * @property {number} timeoutMs 超时上限（毫秒）
 * @property {(line: string) => void} onLine 输出一行
 * @property {AbortSignal | null} signal 中止信号；中止时结束进程并以「已取消」拒绝
 */

/**
 * 编译结果
 * @typedef {object} CompileResult
 * @property {boolean} ok
 * @property {number} code 退出码
 */

/**
 * 子进程（只用得到这些成员）
 * @typedef {object} ChildLike
 * @property {{ on: (event: string, handler: (chunk: Buffer) => void) => void }} stdout
 * @property {{ on: (event: string, handler: (chunk: Buffer) => void) => void }} stderr
 * @property {(event: string, handler: (payload: unknown) => void) => void} on
 * @property {() => void} kill
 */

/**
 * 进程启动函数
 * @typedef {(command: string, args: string[], options: { cwd: string, env: NodeJS.ProcessEnv }) => ChildLike} SpawnFn
 */

/**
 * 编译用的依赖
 * @typedef {object} BuildDeps
 * @property {SpawnFn} spawn 进程启动函数
 * @property {NodeJS.ProcessEnv} env 进程环境变量
 */

/**
 * 把字节流切成整行：返回切出来的行与还没成行的剩余部分
 * @param {string} rest - 上一轮剩下的部分
 * @param {string} chunk - 新到的文本
 * @returns {{ lines: string[], rest: string }} 切出来的行与剩余部分
 */
const splitLines = (rest, chunk) => {
  const parts = (rest + chunk).split('\n');
  const last = parts.pop();
  return { lines: parts.map((line) => line.replace(/\r$/, '')), rest: last === undefined ? '' : last };
};

/**
 * 由项目配置与模块目录拼出编译的目录与命令
 * @param {ProjectLike} project - 项目配置
 * @param {string} moduleDir - 模块目录（相对工程根目录）
 * @returns {{ cwd: string, command: string, args: string[] }} 编译目标
 */
const compileTargetOf = (project, moduleDir) => ({
  cwd: path.join(project.rootPath, moduleDir),
  command: project.mvnPath,
  args: [...project.mvnArgs],
});

/**
 * 编译模块
 * @param {CompileRequest} request - 编译请求
 * @param {BuildDeps} deps - 依赖（进程启动函数与环境变量）
 * @returns {Promise<CompileResult>} 编译成功时 resolve；失败、超时、中止时 reject
 */
const compile = (request, deps) =>
  new Promise((resolve, reject) => {
    const signal = request.signal;
    if (signal !== null && signal.aborted) {
      reject(new Error(CANCELLED_MESSAGE));
      return;
    }
    let settled = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null;
    /** @type {(() => void) | null} */
    let abortHandler = null;
    /**
     * 落定 promise：只生效一次，顺带清掉定时器与中止监听
     * @param {() => void} action - 真正落定的动作
     */
    const settle = (action) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      if (signal !== null && abortHandler !== null) signal.removeEventListener('abort', abortHandler);
      action();
    };

    /** @type {ChildLike | null} */
    let child = null;
    timer = setTimeout(() => {
      if (child !== null) child.kill();
      settle(() => reject(new Error(`编译超时：超过 ${request.timeoutMs}ms 没有结束`)));
    }, request.timeoutMs);

    try {
      // 参数由调用方给全：mvn 的目标（compile / dependency:build-classpath）与 javac 的编译参数不一样，
      // 这里不再统一补 'compile' —— 补错了 javac 会把 'compile' 当成源文件
      child = deps.spawn(request.command, [...request.args], {
        cwd: request.cwd,
        env: { ...deps.env, JAVA_HOME: request.javaHome },
      });
    } catch (err) {
      settle(() => reject(err instanceof Error ? err : new Error(String(err))));
      return;
    }

    let stdoutRest = '';
    let stderrRest = '';
    child.stdout.on('data', (chunk) => {
      const split = splitLines(stdoutRest, chunk.toString());
      stdoutRest = split.rest;
      for (const line of split.lines) request.onLine(line);
    });
    child.stderr.on('data', (chunk) => {
      const split = splitLines(stderrRest, chunk.toString());
      stderrRest = split.rest;
      for (const line of split.lines) request.onLine(line);
    });

    if (signal !== null) {
      abortHandler = () => {
        child?.kill();
        settle(() => reject(new Error(CANCELLED_MESSAGE)));
      };
      // spawn 期间也可能已经 abort；补一次检查，避免进程已经跑起来却漏掉中止。
      if (signal.aborted) {
        abortHandler();
        return;
      }
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    child.on('error', (payload) => {
      const err = /** @type {Error} */ (/** @type {unknown} */ (payload));
      settle(() => reject(err instanceof Error ? err : new Error(String(err))));
    });

    child.on('close', (payload) => {
      const code = typeof payload === 'number' ? payload : null;
      // 冲掉末尾没有换行的那一行
      if (stdoutRest.trim() !== '') request.onLine(stdoutRest.replace(/\r$/, ''));
      if (stderrRest.trim() !== '') request.onLine(stderrRest.replace(/\r$/, ''));
      if (signal !== null && signal.aborted) {
        settle(() => reject(new Error(CANCELLED_MESSAGE)));
        return;
      }
      if (code === 0) {
        settle(() => resolve({ ok: true, code: 0 }));
        return;
      }
      settle(() => reject(new Error(`编译失败（退出码 ${code === null ? '未知' : code}）`)));
    });
  });

module.exports = {
  COMPILE_TIMEOUT_MS,
  CANCELLED_MESSAGE,
  splitLines,
  compileTargetOf,
  compile,
};
