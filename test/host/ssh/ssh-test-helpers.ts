/**
 * @file ssh 模块测试的公用辅助（假 exec 流与假 client 的构造）
 *
 * 从 ssh-modules.test.ts 拆出来：upload 的用例要单独一个文件，共用的桩放在这里，两边各自引用。
 */
import { vi } from 'vitest';
import { fileURLToPath } from 'node:url';

/** 本测试文件的 file URL。先存进变量再用：直接写 new URL('…', import.meta.url) 会被 Vite 当成静态资源引用而改写 */
const TEST_FILE_URL = import.meta.url;

/** 本测试文件自身的路径：拿来当「私钥文件」与待上传的本地文件，只关心内容能否被读入 */
export const SOME_READABLE_FILE = fileURLToPath(new URL('./ssh-modules.test.ts', TEST_FILE_URL));

/**
 * 造一个假的 exec 流：记录事件回调，退出码在 end 之后触发
 *
 * 事件顺序照着真实 ssh2 1.17 来（实测）：
 * - 'exit' 一定发，参数是退出码 —— 与有没有人读 stdout 无关；
 * - 'close' 只有在注册了 data 监听（流进入 flowing 模式）时才会发。
 *   真实 ssh2 的 channel 建的时候带了 emitClose: false，没人读 stdout 就不会发 'close'。
 *   这个差别必须体现在假流里，否则「上传传完就卡住」这类 bug 测不出来。
 * @returns 流、事件回调表与 close 的触发器
 */
export const makeStream = (): {
  stream: {
    on: (event: string, handler: (payload?: unknown) => void) => unknown;
    stderr: { on: (event: string, handler: (payload?: unknown) => void) => void };
    write: (chunk: Buffer, callback?: () => void) => boolean;
    end: (content?: Buffer) => void;
  };
  handlers: Record<string, (payload?: unknown) => void>;
  written: Buffer[];
  close: () => void;
} => {
  const handlers: Record<string, (payload?: unknown) => void> = {};
  const written: Buffer[] = [];
  let onClose: ((code: number) => void) | undefined;
  let onExit: ((code: number) => void) | undefined;
  /** 有没有人读 stdout：真实 ssh2 里只有 flowing 模式才会发 data / end / close */
  let flowing = false;
  const stream = {
    on: (event: string, handler: (payload?: unknown) => void): unknown => {
      handlers[event] = handler;
      if (event === 'close') onClose = handler as (code: number) => void;
      if (event === 'exit') onExit = handler as (code: number) => void;
      if (event === 'data') flowing = true;
      return stream;
    },
    stderr: {
      on: (event: string, handler: (payload?: unknown) => void): void => {
        handlers[`stderr:${event}`] = handler;
      },
    },
    // 分块写（上传走这条路）：记下这一块，异步回调表示已交出去
    write: (chunk: Buffer, callback?: () => void): boolean => {
      written.push(chunk);
      setTimeout(() => callback?.(), 0);
      return true;
    },
    end: (content?: Buffer): void => {
      if (content !== undefined) written.push(content);
      // 标准输入 EOF 之后，远端才收尾（真实 ssh2 的顺序）
      setTimeout(() => {
        onExit?.(0);
        if (flowing) onClose?.(0);
      }, 0);
    },
  };
  return { stream, handlers, written, close: () => onClose?.(0) };
};

/**
 * 造一个假 client：按命令种类给出不同的流（wc -c 返回远端字节数，stat 返回目录属主）
 * @param remoteSize - wc -c 返回的字节数
 * @param dirOwner - stat -c '%U' 返回的属主
 * @returns 假 client、记录下来的命令与写入的内容
 */
export const makeClient = (
  remoteSize: string,
  dirOwner: string,
): { client: { exec: ReturnType<typeof vi.fn> }; commands: string[]; written: Buffer[] } => {
  const commands: string[] = [];
  const written: Buffer[] = [];
  const client = {
    exec: vi.fn((command: string, callback: (err: null, stream: unknown) => void) => {
      commands.push(command);
      if (command.startsWith('wc -c') || command.startsWith('stat -c')) {
        // 这两步都是「先给一行输出，再收尾」（真实 ssh2 一定会发 close）
        const value = command.startsWith('wc -c') ? `${remoteSize}\n` : `${dirOwner}\n`;
        const checkStream = {
          on: (event: string, handler: (payload?: unknown) => void): unknown => {
            if (event === 'data') handler(Buffer.from(value));
            if (event === 'close') setTimeout(() => handler(0), 0);
            return checkStream;
          },
          stderr: { on: (): void => {} },
          end: (): void => {},
        };
        callback(null, checkStream);
        return;
      }
      const made = makeStream();
      written.push(...made.written);
      callback(null, made.stream);
    }),
  };
  return { client, commands, written };
};

/**
 * 造一个「一直不结束」的 exec 流：end 之后也不会有 close。
 * 超时相关的用例用它：远端命令没结束，收集输出的 promise 就不该落定。
 * @returns 流与事件回调表
 */
export const makeHangingStream = (): {
  stream: {
    on: (event: string, handler: (payload?: unknown) => void) => unknown;
    stderr: { on: (event: string, handler: (payload?: unknown) => void) => void };
    end: (content?: Buffer) => void;
  };
  handlers: Record<string, (payload?: unknown) => void>;
} => {
  const handlers: Record<string, (payload?: unknown) => void> = {};
  const stream = {
    on: (event: string, handler: (payload?: unknown) => void): unknown => {
      handlers[event] = handler;
      return stream;
    },
    stderr: {
      on: (event: string, handler: (payload?: unknown) => void): void => {
        handlers[`stderr:${event}`] = handler;
      },
    },
    end: (): void => {},
  };
  return { stream, handlers };
};
