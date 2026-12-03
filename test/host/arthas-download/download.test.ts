/**
 * @file 完整包下载测试：镜像顺序、完整性校验、落盘与进度事件
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MIRRORS,
  MIRROR_ORDER,
  packagePath,
  partialPath,
  isCompleteZip,
  mirrorSequence,
  downloadPackage,
} from '../../../public/host/arthas-download/download.js';
import { makeFakeHttp, makeTempDir, makeZipContent, removeTempDir } from './helpers';

/** 测试用的版本号 */
const VERSION = '3.7.3';

/** 三个镜像的地址（测试里按镜像名取，避免把地址抄两遍） */
const ALIYUN_URL = MIRRORS.aliyun(VERSION);
const CENTER_URL = MIRRORS.center(VERSION);
const GITHUB_URL = MIRRORS.github(VERSION);

let dataDir = '';

beforeEach(() => {
  dataDir = makeTempDir();
});

afterEach(() => {
  removeTempDir(dataDir);
});

describe('mirrorSequence', () => {
  it('所选镜像优先，其余按 aliyun → center → github 回退', () => {
    expect(mirrorSequence('center')).toEqual(['center', 'aliyun', 'github']);
    expect(mirrorSequence('github')).toEqual(['github', 'aliyun', 'center']);
    expect(mirrorSequence('aliyun')).toEqual(['aliyun', 'center', 'github']);
  });

  it('镜像名不认识时按默认顺序来', () => {
    expect(mirrorSequence('unknown')).toEqual([...MIRROR_ORDER]);
  });
});

describe('isCompleteZip', () => {
  it('前 4 字节是 PK\\x03\\x04、EOCD 完整且大小与期望一致才算完整', () => {
    const content = makeZipContent(128);
    expect(isCompleteZip(content, 128)).toBe(true);
    expect(isCompleteZip(content, 127)).toBe(false);
    expect(isCompleteZip(Buffer.from('not a zip at all'), -1)).toBe(false);
  });

  it('期望大小未知（-1）时只校验 zip 头', () => {
    expect(isCompleteZip(makeZipContent(128), -1)).toBe(true);
  });

  it('未知 Content-Length 时，截断到没有 EOCD 的包仍判为不完整', () => {
    const truncated = makeZipContent(128).subarray(0, 100);
    expect(isCompleteZip(truncated, -1)).toBe(false);
  });
});

describe('downloadPackage', () => {
  it('下载成功后写到包库目录，并推一次完成的进度', async () => {
    const content = makeZipContent(128);
    const { client, calls } = makeFakeHttp({ files: { [ALIYUN_URL]: content } });
    const progresses: { received: number; done: boolean; mirror: string | null }[] = [];
    const outcome = await downloadPackage({
      version: VERSION,
      mirror: 'aliyun',
      proxy: null,
      dataDir,
      http: client,
      onProgress: (progress) =>
        progresses.push({ received: progress.received, done: progress.done, mirror: progress.mirror }),
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.path).toBe(packagePath(dataDir, VERSION));
    expect(outcome.size).toBe(128);
    expect(outcome.mirror).toBe('aliyun');
    expect(outcome.downloaded).toBe(true);
    expect(calls).toEqual([{ url: ALIYUN_URL, proxy: null }]);
    // 临时文件已经改名成正式包
    expect(existsSync(partialPath(dataDir, VERSION))).toBe(false);
    expect(readFileSync(outcome.path).equals(content)).toBe(true);
    // 最后一条进度是完成状态
    expect(progresses[progresses.length - 1]).toEqual({ received: 128, done: true, mirror: 'aliyun' });
  });

  it('首选镜像失败时自动换下一个镜像', async () => {
    const content = makeZipContent(128);
    const { client, calls } = makeFakeHttp({
      failures: { [ALIYUN_URL]: '连接被重置' },
      files: { [CENTER_URL]: content },
    });
    const outcome = await downloadPackage({
      version: VERSION,
      mirror: 'aliyun',
      proxy: null,
      dataDir,
      http: client,
      onProgress: () => {},
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.mirror).toBe('center');
    expect(calls.map((call) => call.url)).toEqual([ALIYUN_URL, CENTER_URL]);
  });

  it('内容不是完整的 zip 时算失败，并换下一个镜像', async () => {
    const broken = Buffer.from('这不是 zip');
    const { client, calls } = makeFakeHttp({
      files: { [ALIYUN_URL]: broken, [CENTER_URL]: makeZipContent(128) },
    });
    const outcome = await downloadPackage({
      version: VERSION,
      mirror: 'aliyun',
      proxy: null,
      dataDir,
      http: client,
      onProgress: () => {},
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.mirror).toBe('center');
    expect(calls.map((call) => call.url)).toEqual([ALIYUN_URL, CENTER_URL]);
  });

  it('大小与 Content-Length 不一致时算失败', async () => {
    // 假客户端回报的 total 与实际内容长度不一致：内容 16 字节，total 却说 32
    const lying = {
      getText: async (): Promise<string> => '',
      getFile: async (
        _url: string,
        _proxy: string | null,
        onProgress: (received: number, total: number) => void,
      ): Promise<{ content: Buffer; total: number }> => {
        onProgress(128, 256);
        return { content: makeZipContent(128), total: 256 };
      },
    };
    const outcome = await downloadPackage({
      version: VERSION,
      mirror: 'aliyun',
      proxy: null,
      dataDir,
      http: lying,
      onProgress: () => {},
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain('三个镜像都下载失败');
    expect(outcome.error).toContain('内容不完整');
  });

  it('三个镜像都失败时给出失败结果，并推一条带错误的进度', async () => {
    const { client, calls } = makeFakeHttp({
      failures: { [ALIYUN_URL]: 'a', [CENTER_URL]: 'b', [GITHUB_URL]: 'c' },
    });
    const progresses: { error: string | null; done: boolean }[] = [];
    const outcome = await downloadPackage({
      version: VERSION,
      mirror: 'aliyun',
      proxy: null,
      dataDir,
      http: client,
      onProgress: (progress) => progresses.push({ error: progress.error, done: progress.done }),
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.path).toBe('');
    expect(outcome.error).toContain('aliyun：a');
    expect(outcome.error).toContain('center：b');
    expect(outcome.error).toContain('github：c');
    expect(calls).toHaveLength(3);
    const last = progresses[progresses.length - 1];
    expect(last.done).toBe(false);
    expect(last.error).toContain('三个镜像都下载失败');
    // 没下完的临时文件不留着
    expect(existsSync(partialPath(dataDir, VERSION))).toBe(false);
  });

  it('本地已经有这个版本的包时直接跳过，不再发请求', async () => {
    mkdirSync(join(dataDir, 'arthas'), { recursive: true });
    writeFileSync(packagePath(dataDir, VERSION), makeZipContent(128));
    const { client, calls } = makeFakeHttp({});
    const outcome = await downloadPackage({
      version: VERSION,
      mirror: 'aliyun',
      proxy: null,
      dataDir,
      http: client,
      onProgress: () => {},
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.path).toBe(packagePath(dataDir, VERSION));
    expect(outcome.size).toBe(128);
    expect(outcome.downloaded).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('本地已有损坏文件时不能跳过，重新下载并替换为完整包', async () => {
    mkdirSync(join(dataDir, 'arthas'), { recursive: true });
    writeFileSync(packagePath(dataDir, VERSION), Buffer.from('PK\x03\x04broken'));
    const content = makeZipContent(128);
    const { client, calls } = makeFakeHttp({ files: { [ALIYUN_URL]: content } });
    const outcome = await downloadPackage({
      version: VERSION,
      mirror: 'aliyun',
      proxy: null,
      dataDir,
      http: client,
      onProgress: () => {},
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.downloaded).toBe(true);
    expect(calls).toHaveLength(1);
    expect(readFileSync(outcome.path).equals(content)).toBe(true);
  });

  it('代理地址原样交给 HTTP 客户端', async () => {
    const { client, calls } = makeFakeHttp({ files: { [ALIYUN_URL]: makeZipContent(128) } });
    await downloadPackage({
      version: VERSION,
      mirror: 'aliyun',
      proxy: 'http://127.0.0.1:7890',
      dataDir,
      http: client,
      onProgress: () => {},
    });
    expect(calls[0].proxy).toBe('http://127.0.0.1:7890');
  });
});
