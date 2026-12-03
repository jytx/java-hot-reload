/**
 * @file 本地编译的单测：命令与工作目录、逐行输出、非零退出、超时、中止
 *
 * 进程启动函数是参数传进来的（约定：启动函数做成可注入以便测试），
 * 所以这里不用真的跑 mvn。
 */
import { describe, expect, it, vi } from 'vitest';
import type { ChildLike } from '../../../public/host/build/local-build.js';
import {
  CANCELLED_MESSAGE,
  COMPILE_TIMEOUT_MS,
  compile,
  compileTargetOf,
  splitLines,
} from '../../../public/host/build/local-build.js';

/** 假子进程的应答 */
interface FakeOptions {
  lines: string[];
  exitCode: number;
  /** 为 true 时进程不自己结束（超时用例） */
  hold: boolean;
}

/** 假 spawn 的返回值 */
interface FakeSpawn {
  spawn: (
    command: string,
    args: string[],
    options: { cwd: string; env: Record<string, string | undefined> },
  ) => ChildLike;
  calls: { command: string; args: string[]; cwd: string; javaHome: string | undefined }[];
  kills: number;
}

/**
 * 造一个假的 spawn
 * @param options - 应答
 * @returns 假的 spawn 与记录
 */
const makeSpawn = (options: FakeOptions): FakeSpawn => {
  const calls: FakeSpawn['calls'] = [];
  const fake: FakeSpawn = {
    calls,
    kills: 0,
    spawn: (command, args, spawnOptions) => {
      calls.push({
        command,
        args,
        cwd: spawnOptions.cwd,
        javaHome: spawnOptions.env.JAVA_HOME,
      });
      const handlers: Record<string, (payload?: unknown) => void> = {};
      const child = {
        stdout: {
          on: (event: string, handler: (chunk: Buffer) => void): void => {
            if (event !== 'data') return;
            const text = options.lines.length === 0 ? '' : `${options.lines.join('\n')}\n`;
            setTimeout(() => handler(Buffer.from(text)), 0);
          },
        },
        stderr: { on: (): void => {} },
        on: (event: string, handler: (payload?: unknown) => void): void => {
          handlers[event] = handler;
        },
        kill: (): void => {
          fake.kills += 1;
        },
      };
      if (!options.hold) setTimeout(() => handlers.close?.(options.exitCode), 5);
      return child;
    },
  };
  return fake;
};

/** 编译请求 */
const makeRequest = (overrides: Partial<Parameters<typeof compile>[0]> = {}) => ({
  cwd: '/code/demo/demo-order',
  command: '/opt/maven/bin/mvn',
  // 参数由调用方给全（目标也在里面）：compile() 不再统一补 'compile'
  args: ['-o', '-Dcheckstyle.skip=true', '-q', 'compile'],
  javaHome: '/jdk8',
  timeoutMs: 60000,
  onLine: (): void => {},
  signal: null,
  ...overrides,
});

describe('splitLines', () => {
  it('切出整行，末尾没换行的部分留到下一轮', () => {
    expect(splitLines('', 'a\nb\n')).toEqual({ lines: ['a', 'b'], rest: '' });
    expect(splitLines('', 'a\nb')).toEqual({ lines: ['a'], rest: 'b' });
    expect(splitLines('b', 'c\n')).toEqual({ lines: ['bc'], rest: '' });
  });

  it('去掉行尾的回车', () => {
    expect(splitLines('', 'a\r\n')).toEqual({ lines: ['a'], rest: '' });
  });
});

describe('compileTargetOf', () => {
  it('工作目录是 <rootPath>/<moduleDir>，参数是 mvn 参数（不含 compile）', () => {
    const target = compileTargetOf(
      {
        rootPath: '/code/demo',
        mvnPath: 'mvn',
        javaHome: '/jdk8',
        mvnArgs: ['-o', '-q'],
      },
      'demo-order',
    );
    expect(target).toEqual({ cwd: '/code/demo/demo-order', command: 'mvn', args: ['-o', '-q'] });
  });
});

describe('compile', () => {
  it('启动 mvn <参数…> compile，工作目录与 JAVA_HOME 都按项目配置来', async () => {
    const fake = makeSpawn({ lines: ['[INFO] Compiling'], exitCode: 0, hold: false });
    const result = await compile(makeRequest(), { spawn: fake.spawn, env: { PATH: '/usr/bin' } });
    expect(result).toEqual({ ok: true, code: 0 });
    expect(fake.calls[0].command).toBe('/opt/maven/bin/mvn');
    expect(fake.calls[0].args).toEqual(['-o', '-Dcheckstyle.skip=true', '-q', 'compile']);
    expect(fake.calls[0].cwd).toBe('/code/demo/demo-order');
    expect(fake.calls[0].javaHome).toBe('/jdk8');
  });

  it('输出逐行回调', async () => {
    const fake = makeSpawn({ lines: ['[INFO] 第一行', '[INFO] 第二行'], exitCode: 0, hold: false });
    const lines: string[] = [];
    await compile(makeRequest({ onLine: (line: string) => lines.push(line) }), {
      spawn: fake.spawn,
      env: {},
    });
    expect(lines).toEqual(['[INFO] 第一行', '[INFO] 第二行']);
  });

  it('非零退出时报「编译失败」', async () => {
    const fake = makeSpawn({ lines: ['[ERROR] 编译不过'], exitCode: 1, hold: false });
    await expect(compile(makeRequest(), { spawn: fake.spawn, env: {} })).rejects.toThrow(
      '编译失败（退出码 1）',
    );
  });

  it('超过时限仍未结束时结束进程并报错', async () => {
    const fake = makeSpawn({ lines: [], exitCode: 0, hold: true });
    await expect(compile(makeRequest({ timeoutMs: 30 }), { spawn: fake.spawn, env: {} })).rejects.toThrow(
      '编译超时',
    );
    expect(fake.kills).toBe(1);
  });

  it('中止时结束进程并以「已取消」拒绝', async () => {
    const fake = makeSpawn({ lines: [], exitCode: 0, hold: true });
    const controller = new AbortController();
    const pending = compile(makeRequest({ signal: controller.signal }), {
      spawn: fake.spawn,
      env: {},
    });
    controller.abort();
    await expect(pending).rejects.toThrow(CANCELLED_MESSAGE);
    expect(fake.kills).toBe(1);
  });

  it('信号已经中止时不启动 mvn', async () => {
    const fake = makeSpawn({ lines: [], exitCode: 0, hold: false });
    const controller = new AbortController();
    controller.abort();
    await expect(compile(makeRequest({ signal: controller.signal }), { spawn: fake.spawn, env: {} })).rejects.toThrow(
      CANCELLED_MESSAGE,
    );
    expect(fake.calls).toHaveLength(0);
  });

  it('编译成功后移除中止监听，迟到 abort 不再 kill 已结束进程', async () => {
    const fake = makeSpawn({ lines: [], exitCode: 0, hold: false });
    const controller = new AbortController();
    await compile(makeRequest({ signal: controller.signal }), { spawn: fake.spawn, env: {} });
    controller.abort();
    expect(fake.kills).toBe(0);
  });

  it('启动进程就失败时把错误原样抛出来', async () => {
    const spawn = vi.fn((): ChildLike => {
      throw new Error('mvn 不存在');
    });
    await expect(compile(makeRequest(), { spawn, env: {} })).rejects.toThrow('mvn 不存在');
  });

  it('默认超时是 10 分钟', () => {
    expect(COMPILE_TIMEOUT_MS).toBe(600000);
  });
});
