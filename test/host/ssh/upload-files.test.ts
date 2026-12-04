/**
 * @file 多文件上传的单测：目录只建一次、属主校验、逐个文件核对大小
 *
 * 上传能力在 public/host/ssh/upload.js（链路上传 class 产物时用它）。
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { makeExecStream } from '../fake-ssh.js';
import { uploadFiles } from '../../../public/host/ssh/upload.js';

/** 本测试文件的 file URL。先存进变量再用：直接写 new URL('…', import.meta.url) 会被 Vite 当成静态资源引用而改写 */
const TEST_FILE_URL = import.meta.url;

/** 当作待上传文件的本地文件（class 文件，大小已知） */
const LOCAL_FILE = fileURLToPath(new URL('../../fixtures/arthas/HrDecompile.class', TEST_FILE_URL));

/** 本地文件的大小 */
const LOCAL_SIZE = readFileSync(LOCAL_FILE).length;

/** 假 client 的开关 */
interface FakeOptions {
  /** 目录属主 */
  owner: string;
  /** mkdir 的退出码 */
  mkdirCode: number;
  /** wc -c 一律返回这个值（与真实大小不符时用来制造错误） */
  reportedSize: number | null;
}

/**
 * 造一个假 client：按命令种类给出不同的流
 * @param options - 开关
 * @returns 假 client 与记录下来的命令
 */
const makeClient = (options: FakeOptions) => {
  const commands: string[] = [];
  const written = new Map<string, number>();
  const client = {
    exec: vi.fn((command: string, callback: (err: null, stream: unknown) => void) => {
      commands.push(command);
      if (command.startsWith('mkdir')) {
        callback(null, makeExecStream({ stdout: '', stderr: 'File exists', code: options.mkdirCode }));
        return;
      }
      if (command.startsWith('stat ')) {
        callback(null, makeExecStream({ stdout: `${options.owner}\n`, stderr: '', code: 0 }));
        return;
      }
      const catMatch = /^cat > '(.*)'$/.exec(command);
      if (catMatch !== null) {
        const path = catMatch[1];
        callback(
          null,
          makeExecStream({ stdout: '', stderr: '', code: 0 }, (content: Buffer) =>
            written.set(path, content.length),
          ),
        );
        return;
      }
      const wcMatch = /^wc -c < '(.*)'$/.exec(command);
      if (wcMatch !== null) {
        const size = options.reportedSize ?? written.get(wcMatch[1]) ?? 0;
        callback(null, makeExecStream({ stdout: `${size}\n`, stderr: '', code: 0 }));
        return;
      }
      callback(null, makeExecStream({ stdout: '', stderr: '', code: 0 }));
    }),
  };
  return { client, commands, written };
};

describe('uploadFiles', () => {
  it('目录只建一次、属主只校验一次，每个文件各写一次并核对大小', async () => {
    const { client, commands } = makeClient({ owner: 'root', mkdirCode: 0, reportedSize: null });
    const result = await uploadFiles(
      client as unknown as Parameters<typeof uploadFiles>[0],
      '/tmp/hotdeploy/A-1',
      [
        { localPath: LOCAL_FILE, fileName: 'A.class' },
        { localPath: LOCAL_FILE, fileName: 'B.class' },
      ],
      'root',
      5000,
      null,
    );
    expect(result).toEqual([
      { name: 'A.class', bytes: LOCAL_SIZE },
      { name: 'B.class', bytes: LOCAL_SIZE },
    ]);
    // 独占创建：mkdir 不带 -p
    expect(commands.filter((command) => command.startsWith('mkdir'))).toEqual([
      "mkdir '/tmp/hotdeploy/A-1'",
    ]);
    expect(commands.filter((command) => command.startsWith('stat '))).toHaveLength(1);
    expect(commands.filter((command) => command.startsWith('cat > '))).toHaveLength(2);
    expect(commands.filter((command) => command.startsWith('wc -c'))).toHaveLength(2);
  });

  it('目录已存在（mkdir 退出码非零）时报错并中止写入', async () => {
    const { client, commands } = makeClient({ owner: 'root', mkdirCode: 1, reportedSize: null });
    await expect(
      uploadFiles(
        client as unknown as Parameters<typeof uploadFiles>[0],
        '/tmp/hotdeploy/A-1',
        [{ localPath: LOCAL_FILE, fileName: 'A.class' }],
        'root',
        5000,
        null,
      ),
    ).rejects.toThrow('mkdir 退出码 1');
    expect(commands.some((command) => command.startsWith('cat > '))).toBe(false);
  });

  it('目录属主不是登录用户时拒绝写入', async () => {
    const { client, commands } = makeClient({ owner: 'someone-else', mkdirCode: 0, reportedSize: null });
    await expect(
      uploadFiles(
        client as unknown as Parameters<typeof uploadFiles>[0],
        '/tmp/hotdeploy/A-1',
        [{ localPath: LOCAL_FILE, fileName: 'A.class' }],
        'root',
        5000,
        null,
      ),
    ).rejects.toThrow('属主是 someone-else');
    expect(commands.some((command) => command.startsWith('cat > '))).toBe(false);
  });

  it('远端大小与本地不符时报错', async () => {
    const { client } = makeClient({ owner: 'root', mkdirCode: 0, reportedSize: 3 });
    await expect(
      uploadFiles(
        client as unknown as Parameters<typeof uploadFiles>[0],
        '/tmp/hotdeploy/A-1',
        [{ localPath: LOCAL_FILE, fileName: 'A.class' }],
        'root',
        5000,
        null,
      ),
    ).rejects.toThrow('远端文件大小不符');
  });

  it('本地文件读不到时当场失败，不在远端建目录', async () => {
    const { client, commands } = makeClient({ owner: 'root', mkdirCode: 0, reportedSize: null });
    await expect(
      uploadFiles(
        client as unknown as Parameters<typeof uploadFiles>[0],
        '/tmp/hotdeploy/A-1',
        [{ localPath: '/nonexistent/A.class', fileName: 'A.class' }],
        'root',
        5000,
        null,
      ),
    ).rejects.toThrow();
    expect(commands.some((command) => command.startsWith('mkdir'))).toBe(false);
  });

  it('文件名带子目录时：批次目录仍独占创建，子目录在它下面一次建好（去重），文件落到子目录里', async () => {
    // 一次热更多个类时产物按包路径放：不同包的同名类（都是 User.class）才不会互相覆盖
    const { client, commands, written } = makeClient({ owner: 'root', mkdirCode: 0, reportedSize: null });
    const result = await uploadFiles(
      client as unknown as Parameters<typeof uploadFiles>[0],
      '/tmp/hotdeploy/A-1',
      [
        { localPath: LOCAL_FILE, fileName: 'com/x/User.class' },
        { localPath: LOCAL_FILE, fileName: 'com/x/User$1.class' },
        { localPath: LOCAL_FILE, fileName: 'HrDecompile.class' },
        { localPath: LOCAL_FILE, fileName: 'com/y/User.class' },
      ],
      'root',
      5000,
      null,
    );
    // 批次目录独占创建（不带 -p）；子目录只建一次、只建两级里用到的那两个
    expect(commands.filter((command) => command.startsWith('mkdir'))).toEqual([
      "mkdir '/tmp/hotdeploy/A-1'",
      "mkdir -p '/tmp/hotdeploy/A-1/com/x' '/tmp/hotdeploy/A-1/com/y'",
    ]);
    expect([...written.keys()]).toEqual([
      '/tmp/hotdeploy/A-1/com/x/User.class',
      '/tmp/hotdeploy/A-1/com/x/User$1.class',
      '/tmp/hotdeploy/A-1/HrDecompile.class',
      '/tmp/hotdeploy/A-1/com/y/User.class',
    ]);
    expect(result.map((item) => item.name)).toEqual([
      'com/x/User.class',
      'com/x/User$1.class',
      'HrDecompile.class',
      'com/y/User.class',
    ]);
  });

  it('远端相对路径不合法时当场拒绝，不在远端建任何目录：不能让它写到批次目录外面去', async () => {
    const bad = ['/etc/passwd', '../../etc/passwd', 'com//x/A.class', 'com/../A.class', 'com\\x\\A.class', ''];
    for (const fileName of bad) {
      const { client, commands } = makeClient({ owner: 'root', mkdirCode: 0, reportedSize: null });
      await expect(
        uploadFiles(
          client as unknown as Parameters<typeof uploadFiles>[0],
          '/tmp/hotdeploy/A-1',
          [{ localPath: LOCAL_FILE, fileName }],
          'root',
          5000,
          null,
        ),
      ).rejects.toThrow('远端相对路径不合法');
      expect(commands).toHaveLength(0);
    }
  });

  it('分块写入并逐块回报进度：近 20MB 的包推送时界面才有字节级的进度，而不是只有 0 与总量', async () => {
    // 三个 64KB 的块再多一点：足够跨过一块的边界
    const bigPath = join(await mkdtemp(join(tmpdir(), 'hr-upload-')), 'big.zip');
    const big = Buffer.alloc(64 * 1024 * 3 + 100, 7);
    await writeFile(bigPath, big);
    const { client, written } = makeClient({ owner: 'root', mkdirCode: 0, reportedSize: null });
    /** 收到的进度：已写字节数 */
    const progress: number[] = [];
    const result = await uploadFiles(
      client as unknown as Parameters<typeof uploadFiles>[0],
      '/tmp/hotdeploy/A-1',
      [{ localPath: bigPath, fileName: 'big.zip' }],
      'root',
      5000,
      (sent: number, total: number): void => {
        progress.push(sent);
        expect(total).toBe(big.length);
      },
    );
    expect(result).toEqual([{ name: 'big.zip', bytes: big.length }]);
    // 远端收到的内容与本地逐字节一致（分块不改变内容）
    expect(written.get('/tmp/hotdeploy/A-1/big.zip')).toBe(big.length);
    // 进度单调递增、最后到达总量；块数大于 1 说明确实分了块
    expect(progress.length).toBeGreaterThan(1);
    expect(progress[progress.length - 1]).toBe(big.length);
    expect([...progress].sort((left, right) => left - right)).toEqual(progress);
  });
});
