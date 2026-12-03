/**
 * @file 界面走查的浏览器层：启动与收尾无头 Chrome、CDP 连接、页面错误收集
 *
 * 驱动协议只用 Node 22 自带的 fetch 与 WebSocket，不依赖 puppeteer；收尾时用 macOS 自带的 pkill / pgrep
 * 按用户目录结束整棵 Chrome 进程树。Chrome 以临时用户目录启动（--headless=new：不弹窗口，不使用日常浏览器的
 * 用户目录）。launchChrome() 返回的 close() 负责结束进程并清理临时目录，无论走查成败都必须调用；
 * 进程退出时另有兜底，见 launchChrome。入口是 ui-check.mjs，步骤的执行在 ui-check-steps.mjs。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// ---------------- 常量 ----------------
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** 视口按方案 §5：宽 800、高 660（setExpendHeight）；缩放 2 倍，截图 1600×1320 像素 */
const VIEWPORT = { width: 800, height: 660, deviceScaleFactor: 2 };
const POLL_MS = 50;
/** 等 Chrome 写出 DevToolsActivePort 的上限 */
const CHROME_START_MS = 15000;
/** 发出 SIGTERM 之后等 Chrome 退出的上限，超过就 SIGKILL */
const CHROME_STOP_MS = 5000;
/** 单条 CDP 命令等响应的上限 */
const CDP_MS = 30000;

// ---------------- 类型 ----------------
/** @typedef {import('node:child_process').ChildProcess} ChildProcess */
/** @typedef {{ readonly id?: number, readonly method?: string, readonly params?: unknown, readonly result?: unknown, readonly error?: { readonly message: string } }} CdpMessage */
/** @typedef {{ readonly type: string, readonly webSocketDebuggerUrl: string }} TargetInfo */
/** @typedef {{ readonly type: string, readonly args: readonly { readonly type: string, readonly value?: unknown, readonly description?: string }[] }} ConsoleParams */
/** @typedef {{ readonly exceptionDetails: { readonly text: string, readonly url?: string, readonly lineNumber: number, readonly exception?: { readonly description?: string } } }} ExceptionParams */
/** @typedef {{ readonly entry: { readonly level: string, readonly text: string, readonly url?: string } }} LogParams */
/**
 * @typedef {{ readonly where: string, readonly kind: string, readonly text: string, readonly url?: string }} PageError 页面错误：发生在哪一步期间、哪一类、内容、来源地址
 */
/**
 * @typedef {object} CdpClient 连接页面目标的一条调试连接
 * @property {(method: string, params: Record<string, unknown>) => Promise<unknown>} send 发送命令并等响应；超时或协议报错时拒绝
 * @property {(method: string, handler: (params: unknown) => void) => void} on 订阅事件（每种事件只能有一个订阅者）
 * @property {(method: string, timeoutMs: number) => Promise<unknown>} waitEvent 等事件下一次出现；必须赶在触发它的动作之前调用
 * @property {() => void} close 关闭连接
 */
/**
 * @typedef {object} Browser 无头 Chrome 进程的句柄
 * @property {() => Promise<CdpClient>} connect 建立调试连接、启用事件并把视口定成 800×660；失败时先收尾再报错
 * @property {() => Promise<void>} close 结束进程并清理临时用户目录（可重复调用，共用同一次收尾）
 */
/** @typedef {{ readonly errors: PageError[], readonly at: (where: string) => void }} ErrorCollector at 标记「当前在第几步」，之后收到的错误都记在它名下 */
/** Chrome 不存在时给出明确的报错，而不是让 spawn 报一个难懂的 ENOENT */
export const assertChromeInstalled = () => {
  if (!existsSync(CHROME_PATH)) {
    throw new Error(`找不到 Chrome：${CHROME_PATH}。本工具只驱动这一份 Chrome，请确认已安装 Google Chrome`);
  }
};

// ---------------- CDP 客户端 ----------------
/** 连接页面目标的调试 WebSocket。每条命令都有超时：Chrome 不响应时工具必须报错退出，不能一直挂着 */
const connectCdp = (/** @type {string} */ socketUrl) => new Promise((/** @type {(client: CdpClient) => void} */ resolve, /** @type {(error: Error) => void} */ reject) => {
  const socket = new WebSocket(socketUrl);
  /** @type {Map<number, { resolve: (value: unknown) => void, reject: (error: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
  const pending = new Map();
  /** @type {Map<string, (params: unknown) => void>} */
  const handlers = new Map();
  let nextId = 0;
  socket.addEventListener('message', (event) => {
    const message = /** @type {CdpMessage} */ (JSON.parse(String(event.data)));
    if (message.id === undefined) { handlers.get(message.method ?? '')?.(message.params); return; }
    const waiter = pending.get(message.id);
    if (waiter === undefined) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error !== undefined) waiter.reject(new Error(`CDP 命令出错：${message.error.message}`));
    else waiter.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('与 Chrome 的调试连接已断开'));
    }
    pending.clear();
  });
  socket.addEventListener('error', () => reject(new Error(`连不上 Chrome 的调试端口：${socketUrl}`)));
  socket.addEventListener('open', () => resolve({
    send: (method, params) => new Promise((resolveSend, rejectSend) => {
      const id = (nextId += 1);
      const timer = setTimeout(() => { pending.delete(id); rejectSend(new Error(`CDP 命令 ${method} 超过 ${CDP_MS}ms 没有响应`)); }, CDP_MS);
      pending.set(id, { resolve: resolveSend, reject: rejectSend, timer });
      socket.send(JSON.stringify({ id, method, params }));
    }),
    on: (method, handler) => { handlers.set(method, handler); },
    waitEvent: (method, timeoutMs) => new Promise((resolveWait, rejectWait) => {
      const handler = (/** @type {unknown} */ params) => { clearTimeout(timer); handlers.delete(method); resolveWait(params); };
      // 超时只摘掉自己的订阅：同一种事件可能已被后来者重新订阅
      const timer = setTimeout(() => { if (handlers.get(method) === handler) handlers.delete(method); rejectWait(new Error(`等事件 ${method} 超过 ${timeoutMs}ms`)); }, timeoutMs);
      handlers.set(method, handler);
    }),
    close: () => { socket.close(); },
  }));
});

// ---------------- 无头 Chrome 进程 ----------------
/** 等 Chrome 写出 DevToolsActivePort（两行：端口、浏览器调试路径）并返回端口；Chrome 中途退出就带着退出码报错 */
const waitDevToolsPort = async (/** @type {ChildProcess} */ child, /** @type {string} */ userDir) => {
  const portFile = path.join(userDir, 'DevToolsActivePort');
  const deadline = Date.now() + CHROME_START_MS;
  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`无头 Chrome 启动后即退出（${child.exitCode ?? child.signalCode}），请确认 ${CHROME_PATH} 可以运行`);
    }
    // 文件可能刚建好还没写完，所以读到的不是纯数字时继续等
    const firstLine = existsSync(portFile) ? readFileSync(portFile, 'utf8').split('\n')[0].trim() : '';
    if (/^\d+$/.test(firstLine)) return Number(firstLine);
    if (Date.now() > deadline) throw new Error(`等待 ${CHROME_START_MS}ms 后 Chrome 仍没有写出 DevToolsActivePort`);
    await delay(POLL_MS);
  }
};

/** 从调试端口的目标列表里找到页面目标（启动时只开了一个 about:blank）；列表里还有 browser_ui 等别的类型，不能取第一个 */
const findPageSocket = async (/** @type {number} */ port) => {
  const deadline = Date.now() + CHROME_START_MS;
  for (;;) {
    // 端口刚开时请求可能被拒，按「还没有」处理，继续等到期限
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json()).catch(() => []);
    const page = /** @type {TargetInfo[]} */ (targets).find((target) => target.type === 'page');
    if (page !== undefined) return page.webSocketDebuggerUrl;
    if (Date.now() > deadline) throw new Error(`等待 ${CHROME_START_MS}ms 后调试端口 ${port} 上仍没有页面目标`);
    await delay(POLL_MS);
  }
};

/** 等进程退出，超时返回 false */
const waitExit = (/** @type {ChildProcess} */ child, /** @type {number} */ timeoutMs) => new Promise((/** @type {(exited: boolean) => void} */ resolve) => {
  if (child.exitCode !== null || child.signalCode !== null) { resolve(true); return; }
  const onExit = () => { clearTimeout(timer); resolve(true); };
  const timer = setTimeout(() => { child.off('exit', onExit); resolve(false); }, timeoutMs);
  child.once('exit', onExit);
});

/** 跑一条命令并返回退出码，不抛异常：pkill / pgrep 在「没有匹配的进程」时以 1 退出，属正常 */
const runQuietly = (/** @type {string} */ file, /** @type {readonly string[]} */ args) =>
  (spawnSync(file, [...args], { stdio: 'ignore' }).status ?? 1);

/** 给 Atomics.wait 用的时钟：在进程退出前的回调里没法 await，只能这样同步地小睡 */
const CLOCK = new Int32Array(new SharedArrayBuffer(4));

/**
 * 结束整棵 Chrome 进程树，并等它真正消失。主进程与它所有子进程的命令行里都带着这个唯一的目录名，所以能一次全部匹配到。
 * 只结束主进程是不够的：子进程还会活一小会儿并继续往目录里写文件，随后删目录就会落空，留下空壳。
 * 同理，收到 SIGKILL 的进程也可能把手头的一次写操作做完才退，所以删目录之前必须先等它们全部消失。
 * @param {string} userDir 本次启动用的临时用户目录
 */
const killChromeTree = (userDir) => {
  // pkill / pgrep 按正则匹配，目录名里的特殊字符要转义
  const pattern = userDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  runQuietly('/usr/bin/pkill', ['-KILL', '-f', pattern]);
  const deadline = Date.now() + CHROME_STOP_MS;
  while (runQuietly('/usr/bin/pgrep', ['-f', pattern]) === 0 && Date.now() < deadline) {
    Atomics.wait(CLOCK, 0, 0, POLL_MS);
  }
};

/** 先礼后兵：SIGTERM 让 Chrome 正常退出并等它退出，再按用户目录扫掉可能还在的子进程；主进程不理会 SIGTERM 时也一并被扫掉 */
const stopChrome = async (/** @type {ChildProcess} */ child, /** @type {string} */ userDir) => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM');
    await waitExit(child, CHROME_STOP_MS);
  }
  killChromeTree(userDir);
};

const removeDir = (/** @type {string} */ dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

/**
 * 用临时用户目录启动无头 Chrome，立刻返回句柄（connect 建立连接，close 收尾）
 *
 * 特意拆成「先启动、再连接」两步：调用方先注册好信号处理再调用本函数，启动阶段被信号打断也能收尾
 * （信号只会排队等当前同步代码跑完，不会像默认行为那样让进程当场消失）。
 * 另外在进程退出时兜底：不论以哪种方式退出（异常、信号、process.exit），只要没有正常收尾过，
 * 退出前都会结束 Chrome 并删除临时目录，不留孤儿进程。唯一挡不住的是 SIGKILL——进程没机会执行任何代码。
 * @returns {Browser}
 */
export const launchChrome = () => {
  const userDir = mkdtempSync(path.join(tmpdir(), 'java-hot-reload-ui-check-'));
  const child = spawn(CHROME_PATH, [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDir}`,
    `--force-device-scale-factor=${VIEWPORT.deviceScaleFactor}`,
    `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
    'about:blank',
  ], { stdio: 'ignore' });
  /** @type {CdpClient | null} */
  let cdp = null;
  /** @type {Promise<void> | null} */
  let closing = null;
  let cleaned = false;
  // exit 回调里只能做同步操作：直接 SIGKILL 整棵进程树，随即删目录；删不掉也不能抛，否则会盖掉原本的退出码
  const onExit = () => {
    if (cleaned) return;
    killChromeTree(userDir);
    try {
      removeDir(userDir);
    } catch (error) {
      console.error(`[ui-check] 退出前仍没能删除临时目录 ${userDir}：${error instanceof Error ? error.message : String(error)}`);
    }
  };
  process.on('exit', onExit);
  const close = () => {
    closing ??= (async () => {
      if (cdp !== null) cdp.close();
      await stopChrome(child, userDir);
      removeDir(userDir);
      cleaned = true;
      process.off('exit', onExit);
    })();
    return closing;
  };
  return {
    close,
    connect: async () => {
      try {
        cdp = await connectCdp(await findPageSocket(await waitDevToolsPort(child, userDir)));
        for (const domain of ['Page.enable', 'Runtime.enable', 'Log.enable']) await cdp.send(domain, {});
        await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, mobile: false });
        return cdp;
      } catch (error) {
        await close();
        throw error;
      }
    },
  };
};

// ---------------- 页面错误收集 ----------------
/** 浏览器自己发起的 favicon 请求不算页面错误：index.html 没声明图标时 Chrome 会自动请求 /favicon.ico 并得到 404 */
const isIgnorable = (/** @type {string | undefined} */ url) => url !== undefined && new URL(url).pathname === '/favicon.ico';

/**
 * 把 CDP 的三条错误通道汇成一个列表；每条错误记下发生时正在执行的步骤
 *
 * ignorePaths：错误里（含来源地址与文本）出现这些片段的就不记（如别组的 .vue 语法错误导致的那条 500）。
 * 场景脚本可以导出 ignoreErrorPaths 来声明「本场景不关心哪些文件」，这样并行开发时
 * 一个组还没写完的页面不会让别的组的走查失败——与 check.sh types 按路径片段过滤是同一个思路。
 *
 * 为什么要连文本一起匹配：Vue 的动态导入失败时抛的是「Failed to fetch dynamically imported module」，
 * 它的 url 是发起导入的入口模块，出错的文件路径只出现在文本里。只看 url 的话这条异常躲不掉，
 * 声明了忽略名单也照样失败。
 *
 * Vite 的编译错误消息（「[vite] Internal Server Error…」）里没有文件路径（路径在 payload.err.id 里，
 * 客户端没放进消息），所以它没法被 ignorePaths 精确匹配。场景声明了忽略名单时把它一并忽略：
 * 本组文件编译不过，同样会有一条带该文件路径的 500 与动态导入失败，那两条不会被忽略，仍会被记下。
 * @param {CdpClient} cdp
 * @param {readonly string[]} [ignorePaths] 忽略的路径片段
 * @returns {ErrorCollector}
 */
export const createErrorCollector = (cdp, ignorePaths = []) => {
  /** @type {PageError[]} */
  const errors = [];
  let where = 'Chrome 启动';
  const ignored = (text) => ignorePaths.some((fragment) => text.includes(fragment));
  /** Vite 客户端报的编译错误：消息里没有文件路径，只能按「场景已声明忽略名单」来放行 */
  const isViteCompileError = (text) => text.startsWith('[vite] Internal Server Error');
  const add = (/** @type {string} */ kind, /** @type {string} */ text, /** @type {string | undefined} */ url) => {
    // 来源地址与文本都参与匹配：动态导入失败的异常，出错文件路径只在文本里
    if (ignored(url ?? '') || ignored(text)) return;
    if (ignorePaths.length > 0 && isViteCompileError(text)) return;
    errors.push({ where, kind, text, url });
  };
  cdp.on('Runtime.consoleAPICalled', (params) => {
    const { type, args } = /** @type {ConsoleParams} */ (params);
    // console.error 与 console.assert 失败才算；warn、debug（Vite 的连接日志）不算
    if (type === 'error' || type === 'assert') {
      // 保留完整文本（限长）：出错文件路径常在第二行或更后面，只取第一行就匹配不上了
      const text = args
        .map((arg) => String(arg.value !== undefined ? arg.value : (arg.description ?? arg.type)))
        .join(' ')
        .slice(0, 500);
      add('控制台错误', text, undefined);
    }
  });
  cdp.on('Runtime.exceptionThrown', (params) => {
    const { exceptionDetails } = /** @type {ExceptionParams} */ (params);
    const reason = (exceptionDetails.exception?.description ?? '').split('\n')[0];
    add('未捕获异常', `${exceptionDetails.text} ${reason} @ ${exceptionDetails.url ?? '<anonymous>'}:${exceptionDetails.lineNumber + 1}`, exceptionDetails.url);
  });
  cdp.on('Log.entryAdded', (params) => {
    const { entry } = /** @type {LogParams} */ (params);
    if (entry.level === 'error' && !isIgnorable(entry.url)) add('浏览器错误', `${entry.text} ${entry.url ?? ''}`.trim(), entry.url);
  });
  return { errors, at: (/** @type {string} */ label) => { where = label; } };
};
