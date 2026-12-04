/**
 * @file preload 侧测试用的假 SSH 通道
 *
 * 手法的来源：ssh-reverse-proxy/test/host-modules.test.ts —— preload 侧 CJS 模块经 Node 原生 require 加载，
 * vi.mock 拦截不到它内部的 require('ssh2')，所以要在模块被加载之前替换 ssh2 共享导出上的 Client。
 *
 * 本模块在「被 import 时」就装上假的 Client，所以测试文件里要把它 import 在
 * 被测模块（public/host/…）之前——ESM 的求值顺序就是 import 的书写顺序。
 */
import { vi } from 'vitest';
import type { SshClient } from '../../public/host/ssh/exec.js';

/** 一次远端命令的应答 */
export interface CommandReply {
  stdout: string;
  stderr: string;
  code: number;
}

/** 根据命令给出应答的函数 */
export type Responder = (command: string) => CommandReply;

/** 假通道的状态：测试在用例里改 respond 就能控制远端的回答 */
export interface FakeSshState {
  respond: Responder;
  /** 远端收到的命令（按顺序） */
  commands: string[];
  /** 建立过几次连接 */
  connects: number;
  /** cat 写上去的文件：远端路径 → 字节数 */
  files: Map<string, number>;
  /** 复位：清掉命令、连接计数与文件记录 */
  reset: () => void;
}

/**
 * 从 `cat > '<路径>'` 里取出远端路径
 * 路径的引号可能被转义过（切换执行身份时整条命令被包进 su 的 -c 参数），
 * 所以两种引号写法都要认
 */
const pathOfCatCommand = (command: string): string | null => {
  const match = /cat > (?:'([^']*)'|\\'\\'([^']*)\\')/.exec(command);
  if (match === null) return null;
  return match[1] ?? match[2] ?? null;
};

/**
 * 造一个假的 exec 流：end 之后异步吐出输出与退出码
 *
 * 事件顺序照着真实 ssh2 1.17 来（实测）：
 * - 'exit' 一定发，参数是退出码 —— 与有没有人读 stdout 无关；
 * - 'data' / 'end' / 'close' 只有在注册了 data 监听（流进入 flowing 模式）时才有。
 *   真实 ssh2 的 channel 建的时候带了 emitClose: false，没人读 stdout 就不会发 'close'。
 *   这个差别必须体现在假流里，否则「上传用完就卡住」这类 bug 测不出来。
 *
 * 标准输入支持分块 write：上传是分块写、最后不带内容地 end，这里把各块攒起来，在 end 时一次交给 onWrite
 * @param reply - 应答内容
 * @param onWrite - 标准输入收到完整内容时的回调（上传走这条路）
 * @returns 假的 exec 流
 */
export const makeExecStream = (reply: CommandReply, onWrite?: (content: Buffer) => void) => {
  const handlers: Record<string, (payload?: unknown) => void> = {};
  const received: Buffer[] = [];
  /** 有没有人读 stdout：真实 ssh2 里只有 flowing 模式才会发 data / end / close */
  let flowing = false;
  const stream = {
    on: (event: string, handler: (payload?: unknown) => void): unknown => {
      handlers[event] = handler;
      if (event === 'data') flowing = true;
      return stream;
    },
    stderr: {
      on: (event: string, handler: (payload?: unknown) => void): void => {
        handlers[`stderr:${event}`] = handler;
      },
    },
    write: (chunk: Buffer, callback?: () => void): boolean => {
      received.push(chunk);
      // 真实 ssh2 在这一块交出去之后才回调；这里下一轮再回调，保持异步
      setTimeout(() => callback?.(), 0);
      return true;
    },
    end: (content?: Buffer): void => {
      if (content !== undefined) received.push(content);
      setTimeout(() => {
        if (received.length > 0) onWrite?.(Buffer.concat(received));
        if (reply.stdout !== '') handlers.data?.(Buffer.from(reply.stdout));
        if (reply.stderr !== '') handlers['stderr:data']?.(Buffer.from(reply.stderr));
        // 退出码走 'exit'：这个事件一定会发
        handlers.exit?.(reply.code);
        if (flowing) {
          handlers.end?.();
          handlers.close?.(reply.code);
        }
      }, 0);
    },
  };
  return stream;
};

/**
 * 造一个只提供 exec 的假 client：供直接接收 client 的函数（sc / dump / retransform 等）使用
 * @param state - 假通道状态
 * @returns 假 client
 */
export const makeDirectClient = (state: FakeSshState): SshClient =>
  ({
    exec: vi.fn((command: string, callback: (err: null, stream: unknown) => void) => {
      state.commands.push(command);
      const reply = state.respond(command);
      const target = pathOfCatCommand(command);
      callback(
        null,
        makeExecStream(
          reply,
          target === null ? undefined : (content: Buffer) => state.files.set(target, content.length),
        ),
      );
    }),
  }) as unknown as SshClient;

/**
 * 装上假的 ssh2 Client，并返回可控的状态
 * @returns 假通道状态
 */
export const installFakeSsh = (): FakeSshState => {
  const state: FakeSshState = {
    respond: (): CommandReply => ({ stdout: '', stderr: '', code: 0 }),
    commands: [],
    connects: 0,
    files: new Map(),
    reset: (): void => {
      state.commands = [];
      state.connects = 0;
      state.files = new Map();
    },
  };
  const { createRequire } = process.getBuiltinModule('node:module') as typeof import('node:module');
  class ClientStub {
    handlers: Record<string, (payload?: unknown) => void> = {};
    connect = vi.fn((): void => {
      state.connects += 1;
      setTimeout(() => this.handlers.ready?.(), 0);
    });
    end = vi.fn();
    exec = vi.fn((command: string, callback: (err: null, stream: unknown) => void) => {
      state.commands.push(command);
      const reply = state.respond(command);
      const target = pathOfCatCommand(command);
      callback(
        null,
        makeExecStream(
          reply,
          target === null ? undefined : (content: Buffer) => state.files.set(target, content.length),
        ),
      );
    });
    on(event: string, handler: (payload?: unknown) => void): void {
      this.handlers[event] = handler;
    }
  }
  createRequire(import.meta.url)('ssh2').Client = ClientStub;
  return state;
};

/**
 * 模块被 import 时就装上假的 ssh2 Client。
 * 测试文件必须把本模块 import 在被测模块（public/host/…）之前：
 * ESM 的求值顺序就是 import 的书写顺序，这样才能保证被测模块拿到的是假 Client。
 */
export const fakeSsh: FakeSshState = installFakeSsh();
