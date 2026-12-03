/**
 * @file 假编译进程（测试用）
 *
 * 链路的 pipeline.js 在模块加载时就把 child_process.spawn 解构出来了，
 * 所以要替换它必须在 pipeline.js 被加载之前动手——本模块在被 import 时就替换好了。
 * 测试文件里要把本模块 import 在 public/host/pipeline.js 之前。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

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
  /**
   * `mvn dependency:build-classpath` 时写出的 classpath 内容。
   * 不给就当作没生成出来（classpath-cache 读不到文件，按「生成失败」处理并回退 mvn）。
   */
  classpathOutput?: string;
  /**
   * javac 时写出的 class 文件：类全名与主版本号（输出目录取 javac 命令里的 -d）。
   * 不给就当作 javac 什么都没编出来（收集产物时会找不到主 class）。
   */
  javacClasses?: readonly { className: string; majorVersion: number }[];
  /**
   * javac 的退出码；不给就用 exitCode。
   * 回退用例要用它：javac 失败、mvn 成功，两者退出码不同。
   */
  javacExitCode?: number;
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
  /**
   * 按命令内容产出文件：真实的 mvn 与 javac 都会写文件，假的也得写，
   * 否则「编译产物收集」那一步在测试里永远拿不到东西。
   * @param command - 执行的命令
   * @param args - 命令参数
   * @returns {void}
   */
  const produceFiles = (command: string, args: string[]): void => {
    // mvn dependency:build-classpath：按 -Dmdep.outputFile= 写出 classpath 文件
    const outputArg = args.find((arg) => arg.startsWith('-Dmdep.outputFile='));
    if (outputArg !== undefined && state.options.classpathOutput !== undefined) {
      const file = outputArg.slice('-Dmdep.outputFile='.length);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, state.options.classpathOutput);
    }
    // javac：按 -d 写出 class 文件（输出目录取命令里的真实值），每个类按包路径放
    const outputIndex = args.indexOf('-d');
    if (outputIndex >= 0 && state.options.javacClasses !== undefined) {
      for (const built of state.options.javacClasses) {
        const packagePath = built.className.split('.').slice(0, -1).join('/');
        const simpleName = /** @type {string} */ (built.className.split('.').pop());
        const dir = join(args[outputIndex + 1] ?? '', packagePath);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${simpleName}.class`), classHeaderOf(built.majorVersion));
      }
    }
    void command;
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
    produceFiles(command, args);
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
      // javac 用自己的退出码（回退用例要 javac 失败、mvn 成功）
      const isJavac = command.endsWith('javac');
      const code = isJavac && state.options.javacExitCode !== undefined
        ? state.options.javacExitCode
        : state.options.exitCode;
      setTimeout(() => handlers.close?.(code), 5);
    }
    return child;
  };
  return state;
};

/** 模块被 import 时就替换 child_process.spawn */
export const fakeBuild: FakeBuildState = installFakeBuild();
