/**
 * @file ssh 模块的上传能力测试：独占创建目录、属主校验、大小核对、目录名随机后缀
 *
 * 从 ssh-modules.test.ts 拆出来（那个文件已超过 300 行的上限）；共用的流与 client 桩在 ssh-test-helpers.ts。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { upload, remoteDirNameOf } from '../../../public/host/ssh/exec-channel.js';
import { makeClient, SOME_READABLE_FILE } from './ssh-test-helpers';

describe('upload', () => {
  it('独占创建目录、校验属主，再写文件并用 wc -c 核对大小', async () => {
    const localSize = readFileSync(SOME_READABLE_FILE).length;
    const { client, commands } = makeClient(String(localSize), 'root');
    const pending = upload(
      client as unknown as Parameters<typeof upload>[0],
      SOME_READABLE_FILE,
      '/tmp/hotdeploy/A-1/A.class',
      'root',
      5000,
      null,
    );
    await expect(pending).resolves.toEqual({ bytes: localSize });
    // 目录必须独占创建：mkdir 不带 -p，已存在就报错
    expect(commands[0]).toBe("mkdir '/tmp/hotdeploy/A-1'");
    expect(commands[0]).not.toContain('-p');
    // 写文件前先确认目录属主是登录用户
    expect(commands[1]).toContain("stat -c '%U' '/tmp/hotdeploy/A-1'");
    expect(commands[2]).toContain("cat > '/tmp/hotdeploy/A-1/A.class'");
    expect(commands[3]).toContain("wc -c < '/tmp/hotdeploy/A-1/A.class'");
  });

  it('目录属主不是登录用户时拒绝写入', async () => {
    const { client, commands } = makeClient('11', 'someone-else');
    await expect(
      upload(
        client as unknown as Parameters<typeof upload>[0],
        SOME_READABLE_FILE,
        '/tmp/a/A.class',
        'root',
        5000,
        null,
      ),
    ).rejects.toThrow('属主是 someone-else');
    expect(commands.some((command) => command.includes('cat >'))).toBe(false);
  });

  it('远端大小与本地不符时报错', async () => {
    const { client } = makeClient('3', 'root');
    await expect(
      upload(
        client as unknown as Parameters<typeof upload>[0],
        SOME_READABLE_FILE,
        '/tmp/a/A.class',
        'root',
        5000,
        null,
      ),
    ).rejects.toThrow('远端文件大小不符');
  });

  it('上传用的流不读 stdout 时也能结束：不能等 close 事件', async () => {
    // 真实 ssh2 的行为（实测 ssh2 1.17）：channel 建的时候带了 emitClose: false，
    // 'close' 只有在可读端被消费（注册了 data 监听）时才会发。
    // 上传用的流从不读 stdout，只等 'close' 的话这个 promise 永远不落定：
    // 界面上的进度停在 100%、按钮一直转，后面的解压与校验一步都做不了。
    const localSize = readFileSync(SOME_READABLE_FILE).length;
    const commands: string[] = [];
    const client = {
      exec: vi.fn((command: string, callback: (err: null, stream: unknown) => void) => {
        commands.push(command);
        if (command.startsWith('mkdir') || command.startsWith('stat ')) {
          // 目录那两步走的是 execWithClient：它读 stdout，会拿到 close
          const checkStream = {
            on: (event: string, handler: (payload?: unknown) => void): unknown => {
              if (event === 'data') handler(Buffer.from(command.startsWith('stat ') ? 'root\n' : ''));
              if (event === 'close') setTimeout(() => handler(0), 0);
              return checkStream;
            },
            stderr: { on: (): void => {} },
            end: (): void => {},
          };
          callback(null, checkStream);
          return;
        }
        if (command.startsWith('wc -c')) {
          const wcStream = {
            on: (event: string, handler: (payload?: unknown) => void): unknown => {
              if (event === 'data') handler(Buffer.from(`${localSize}\n`));
              if (event === 'close') setTimeout(() => handler(0), 0);
              return wcStream;
            },
            stderr: { on: (): void => {} },
            end: (): void => {},
          };
          callback(null, wcStream);
          return;
        }
        // 写文件这条：只有 'exit'，没有 'close'（没人读 stdout 时真实 ssh2 就是这样）
        const catStream = {
          on: (event: string, handler: (payload?: unknown) => void): unknown => {
            if (event === 'exit') setTimeout(() => handler(0), 0);
            return catStream;
          },
          stderr: { on: (): void => {} },
          write: (_chunk: Buffer, callback?: () => void): boolean => {
            setTimeout(() => callback?.(), 0);
            return true;
          },
          end: (): void => {},
        };
        callback(null, catStream);
      }),
    };

    await expect(
      upload(
        client as unknown as Parameters<typeof upload>[0],
        SOME_READABLE_FILE,
        '/tmp/hotdeploy/A-1/A.class',
        'root',
        5000,
        null,
      ),
    ).resolves.toEqual({ bytes: localSize });
  });

  it('目录已存在（mkdir 退出码非零）时报错并中止写入', async () => {
    // 假 client：mkdir 返回退出码 1（目录已存在），后面的命令不该被发出去
    const commands: string[] = [];
    const client = {
      exec: vi.fn((command: string, callback: (err: null, stream: unknown) => void) => {
        commands.push(command);
        const code = command.startsWith('mkdir') ? 1 : 0;
        const stream = {
          on: (event: string, handler: (payload?: unknown) => void): unknown => {
            if (event === 'close') setTimeout(() => handler(code), 0);
            return stream;
          },
          stderr: { on: (): void => {} },
          end: (): void => {},
        };
        callback(null, stream);
      }),
    };

    await expect(
      upload(
        client as unknown as Parameters<typeof upload>[0],
        SOME_READABLE_FILE,
        '/tmp/hotdeploy/A-1/A.class',
        'root',
        5000,
        null,
      ),
    ).rejects.toThrow('mkdir 退出码 1');
    // 目录没建成就不能写文件
    expect(commands.some((command) => command.includes('cat >'))).toBe(false);
  });
});

describe('remoteDirNameOf', () => {
  it('目录名带类简名、秒级时间戳与随机后缀', () => {
    const name = remoteDirNameOf('SaleOrderService', new Date(2026, 11, 2, 14, 30, 5));
    expect(name).toMatch(/^SaleOrderService-20261202143005-[0-9a-f]{6}$/);
  });

  it('同一秒内生成的两次名字也不同（随机后缀起作用）', () => {
    const date = new Date(2026, 11, 2, 14, 30, 5);
    const first = remoteDirNameOf('A', date);
    const second = remoteDirNameOf('A', date);
    expect(first).not.toBe(second);
    // 但时间戳部分相同
    expect(first.slice(0, 17)).toBe(second.slice(0, 17));
  });
});
