/**
 * @file 假编译进程（测试用）
 *
 * 链路的 pipeline.js 在模块加载时就把 child_process.spawn 解构出来了，
 * 所以要替换它必须在 pipeline.js 被加载之前动手——本模块在被 import 时就替换好了。
 * 测试文件里要把本模块 import 在 public/host/pipeline.js 之前。
 */
/** 假编译进程的一次调用 */export interface FakeBuildCall {
  command: string;
  args: string[];
  cwd: string;
  javaHome: string | undefined;
}

/** 假编译进程的应答 */
export interface FakeBuildOptions {
  /** mvn 的输出行 */
  lines: string[];
  /** 退出码 */
  exitCode: number;
  /** 为 true 时进程不自己结束（超时用例） */
  hold: boolean;
}

/** 假编译进程的状态 */
export interface FakeBuildState {
  /** 每次 spawn 的参数 */
  calls: FakeBuildCall[];
  /** 被 kill 的次数 */
  kills: number;
  /** 当前应答 */
  options: FakeBuildOptions;
  /** 复位 */
  reset: () => void;
}

/** 构造 class 文件头：魔数 + 次版本号 + 主版本号 */
export const classHeaderOf = (majorVersion: number): Buffer => {
  const buffer = Buffer.alloc(16);
  buffer.writeUInt32BE(0xcafebabe, 0);
  buffer.writeUInt16BE(0, 4);
  buffer.writeUInt16BE(majorVersion, 6);
  return buffer;
};

/**
 * 装上假的 child_process.spawn，并返回可控的状态
 * @returns 假编译进程的状态
 */
const installFakeBuild = (): FakeBuildState => {
  const state: FakeBuildState = {
    calls: [],
    kills: 0,
    options: { lines: ['[INFO] BUILD SUCCESS'], exitCode: 0, hold: false },
    reset: (): void => {
      state.calls = [];
      state.kills = 0;
      state.options = { lines: ['[INFO] BUILD SUCCESS'], exitCode: 0, hold: false };
    },
  };
  const { createRequire } = process.getBuiltinModule('node:module') as typeof import('node:module');
  const childProcess = createRequire(import.meta.url)('child_process') as {
    spawn: unknown;
  };
  childProcess.spawn = (
    command: string,
    args: string[],
    options: { cwd: string; env: Record<string, string | undefined> },
  ) => {
    state.calls.push({
      command,
      args,
      cwd: options.cwd,
      javaHome: options.env.JAVA_HOME,
    });
    const handlers: Record<string, (payload?: unknown) => void> = {};
    const child = {
      stdout: {
        on: (event: string, handler: (chunk: Buffer) => void): void => {
          if (event !== 'data') return;
          const text = state.options.lines.length === 0 ? '' : `${state.options.lines.join('\n')}\n`;
          setTimeout(() => handler(Buffer.from(text)), 0);
        },
      },
      stderr: { on: (): void => {} },
      on: (event: string, handler: (payload?: unknown) => void): void => {
        handlers[event] = handler;
      },
      kill: (): void => {
        state.kills += 1;
      },
    };
    if (!state.options.hold) {
      setTimeout(() => handlers.close?.(state.options.exitCode), 5);
    }
    return child;
  };
  return state;
};

/** 模块被 import 时就替换 child_process.spawn */
export const fakeBuild: FakeBuildState = installFakeBuild();
