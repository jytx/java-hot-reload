/**
 * @file Arthas 下载与推送安装的测试辅助：假的 HTTP 客户端、假的远端能力、临时目录
 *
 * 「发请求」与「执行远端命令」都是可注入的依赖，所以单测不需要真的联网或连服务器：
 * 这里给出两套假实现，并把请求与命令都记下来，断言时看记录。
 */
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 解压后必须存在的三个 jar（与 install.js 的常量一致） */
export const REQUIRED_JARS = ['arthas-core.jar', 'arthas-agent.jar', 'arthas-spy.jar'];

/**
 * 假的 HTTP 客户端
 */
export interface FakeHttpClient {
  getText: (url: string, proxy: string | null) => Promise<string>;
  getFile: (
    url: string,
    proxy: string | null,
    onProgress: (received: number, total: number) => void,
  ) => Promise<{ content: Buffer; total: number }>;
}

/** 一次请求的记录 */
export interface HttpCall {
  url: string;
  proxy: string | null;
}

/** 假 HTTP 客户端的行为 */
export interface FakeHttpBehavior {
  /** 取文本时按 URL 返回的内容 */
  texts?: Record<string, string>;
  /** 取文件时按 URL 返回的内容 */
  files?: Record<string, Buffer>;
  /** 按 URL 抛错的错误文案 */
  failures?: Record<string, string>;
}

/**
 * 造一个假的 HTTP 客户端
 * @param behavior - 预置的行为
 * @returns 客户端与请求记录
 */
export const makeFakeHttp = (
  behavior: FakeHttpBehavior,
): { client: FakeHttpClient; calls: HttpCall[] } => {
  const calls: HttpCall[] = [];
  const client: FakeHttpClient = {
    getText: async (url, proxy) => {
      calls.push({ url, proxy });
      const failure = behavior.failures?.[url];
      if (failure !== undefined) throw new Error(failure);
      const text = behavior.texts?.[url];
      if (text === undefined) throw new Error(`未预置的地址：${url}`);
      return text;
    },
    getFile: async (url, proxy, onProgress) => {
      calls.push({ url, proxy });
      const failure = behavior.failures?.[url];
      if (failure !== undefined) throw new Error(failure);
      const content = behavior.files?.[url];
      if (content === undefined) throw new Error(`未预置的地址：${url}`);
      // 分两块回报进度：真实下载也是按数据块报的
      const half = Math.floor(content.length / 2);
      onProgress(half, content.length);
      onProgress(content.length, content.length);
      return { content, total: content.length };
    },
  };
  return { client, calls };
};

/** 推送安装用到的服务器字段（与 install.js 的 InstallTarget 同形） */
export interface InstallServer {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: 'password' | 'privateKey';
  password: string;
  privateKeyPath: string;
  passphrase: string;
  remoteWorkDir: string;
  bootJarPath: string;
  /** 推送时是否一并更新 boot jar（用新包里的 arthas-boot.jar 覆盖 bootJarPath） */
  updateBootJar?: boolean;
}

/**
 * 造一台用于推送安装测试的服务器
 * @param overrides - 覆盖字段
 * @returns 服务器配置
 */
export const makeInstallServer = (overrides: Partial<InstallServer>): InstallServer => ({
  id: 's1',
  name: '192.168.1.101',
  host: '192.168.1.101',
  port: 22,
  username: 'root',
  authType: 'password',
  password: 'secret',
  privateKeyPath: '~/.ssh/id_rsa',
  passphrase: '',
  remoteWorkDir: '/tmp/hotdeploy',
  bootJarPath: '/app/arthas/arthas-boot.jar',
  ...overrides,
});

/** 假的远端能力（与 install.js 的 RemoteOps 同形） */
export interface FakeRemoteOps {
  run: (
    server: InstallServer,
    action: (client: object) => Promise<{ skipped: boolean }>,
    timeoutMs: number,
  ) => Promise<{ skipped: boolean }>;
  exec: (
    client: object,
    command: string,
    timeoutMs: number,
  ) => Promise<{ stdout: string; stderr: string; code: number }>;
  upload: (
    client: object,
    localPath: string,
    remotePath: string,
    owner: string,
    timeoutMs: number,
    onProgress: ((sent: number, total: number) => void) | null,
  ) => Promise<{ bytes: number }>;
}

/** 假远端的行为 */
export interface FakeRemoteBehavior {
  /** ls 出来的已安装版本（每行一个） */
  installed?: string;
  /** 服务器上有没有 unzip */
  hasUnzip?: boolean;
  /** boot jar 是否已存在 */
  bootJarExists?: boolean;
  /** 校验三个 jar 时输出哪些文件名（安装完成后） */
  jars?: string[];
  /** 已安装版本在首次校验时输出哪些文件名；用于模拟残目录 */
  jarsBeforeInstall?: string[];
  /** 解压命令的失败文案；设置后返回非零退出码 */
  extractError?: string;
  /** boot jar 复制命令的失败文案；设置后返回非零退出码 */
  copyBootJarError?: string;
  /** boot jar 替换命令（开了「一并更新 boot jar」时用的那条）的失败文案 */
  replaceBootJarError?: string;
  /** 复制后 boot jar 是否出现；默认出现 */
  bootJarAppearsAfterCopy?: boolean;
  /** 连接就绪前抛错（模拟连不上） */
  connectError?: string;
  /** 上传根目录 `stat -c '%U %a %F'` 的回答；不给就是「登录用户自己的 755 目录」 */
  workDirStat?: string;
  /** 上传失败的原因；设置后 upload 直接抛这个错（如目录已存在） */
  uploadError?: string;
}

/** 一次上传的记录 */
export interface UploadRecord {
  localPath: string;
  remotePath: string;
  owner: string;
}

/** 假远端给出的记录：命令、上传，以及每次远端调用拿到的超时上限 */
export interface FakeRemoteRecords {
  commands: string[];
  uploads: UploadRecord[];
  /** run 与每次 exec 收到的超时上限（毫秒） */
  timeouts: number[];
}

/**
 * 本地文件是否存在
 * @param localPath - 本地路径
 * @returns 存在返回 true
 */
const localPathExists = (localPath: string): boolean => {
  try {
    statSync(localPath);
    return true;
  } catch {
    return false;
  }
};

/**
 * 造一个假的远端能力：命令按内容匹配后给出预置的输出
 * @param behavior - 预置的行为
 * @returns 远端能力、命令记录与上传记录
 */
export const makeFakeRemote = (
  behavior: FakeRemoteBehavior,
): { remote: FakeRemoteOps } & FakeRemoteRecords => {
  const commands: string[] = [];
  const uploads: UploadRecord[] = [];
  const timeouts: number[] = [];
  let bootJarExists = behavior.bootJarExists === true;
  let extracted = false;
  /**
   * 按命令内容给出预置输出
   * @param command - 远端命令
   * @returns 标准输出、标准错误与退出码
   */
  const respond = (command: string): { stdout: string; stderr: string; code: number } => {
    if (command.includes('ls -1 "$HOME/.arthas/lib"')) {
      return { stdout: behavior.installed ?? '', stderr: '', code: 0 };
    }
    // 命令经单引号转义后形如 …stat -c '\''%U %a %F'\'' "$1"…，只认格式串本身
    if (command.includes('%U %a %F')) {
      return { stdout: behavior.workDirStat ?? 'root 755 directory', stderr: '', code: 0 };
    }
    if (command.includes('command -v unzip')) {
      return { stdout: behavior.hasUnzip === false ? 'no' : 'yes', stderr: '', code: 0 };
    }
    if (command.includes('if [ -f "$1" ]; then echo yes')) {
      return { stdout: bootJarExists ? 'yes' : 'no', stderr: '', code: 0 };
    }
    if (command.includes('cp -f "$src" "$2"')) {
      if (behavior.copyBootJarError !== undefined) {
        return { stdout: '', stderr: behavior.copyBootJarError, code: 1 };
      }
      if (behavior.bootJarAppearsAfterCopy !== false) bootJarExists = true;
      return { stdout: '', stderr: '', code: 0 };
    }
    // 替换 boot jar 的那条命令（开了「一并更新 boot jar」时用）
    if (command.includes('cmp -s "$src" "$target"')) {
      if (behavior.replaceBootJarError !== undefined) {
        return { stdout: '', stderr: behavior.replaceBootJarError, code: 1 };
      }
      bootJarExists = true;
      return { stdout: '', stderr: '', code: 0 };
    }
    if (command.includes('unzip -q -o') || command.includes('jar xf "$2"')) {
      if (behavior.extractError !== undefined) {
        return { stdout: '', stderr: behavior.extractError, code: 1 };
      }
      extracted = true;
    }
    if (command.includes('for f in "$@"')) {
      const jars = extracted ? behavior.jars ?? REQUIRED_JARS : behavior.jarsBeforeInstall ?? behavior.jars ?? REQUIRED_JARS;
      return { stdout: jars.join('\n'), stderr: '', code: 0 };
    }
    return { stdout: '', stderr: '', code: 0 };
  };
  const remote: FakeRemoteOps = {
    run: async (_server, action, timeoutMs) => {
      if (behavior.connectError !== undefined) throw new Error(behavior.connectError);
      timeouts.push(timeoutMs);
      return action({});
    },
    exec: async (_client, command, timeoutMs) => {
      commands.push(command);
      timeouts.push(timeoutMs);
      return respond(command);
    },
    upload: async (_client, localPath, remotePath, owner, timeoutMs, onProgress) => {
      if (behavior.uploadError !== undefined) throw new Error(behavior.uploadError);
      uploads.push({ localPath, remotePath, owner });
      timeouts.push(timeoutMs);
      // 真实的 upload 按块回报进度：这里分两次（一半、全部）。总量取本地包的真实大小，包不存在时按 1024 算
      const total = localPathExists(localPath) ? statSync(localPath).size : 1024;
      onProgress?.(Math.floor(total / 2), total);
      onProgress?.(total, total);
      return { bytes: total };
    },
  };
  return { remote, commands, uploads, timeouts };
};

/** 下载进度事件（与契约的 DownloadEvent 同形） */
export interface DownloadProgressEvent {
  version: string;
  received: number;
  total: number;
  done: boolean;
  error: string | null;
  stage: 'download' | 'push';
  serverId: string | null;
  serverName: string | null;
  mirror: 'aliyun' | 'center' | 'github' | null;
}

/**
 * 造一个临时目录
 * @returns 目录路径
 */
export const makeTempDir = (): string => mkdtempSync(join(tmpdir(), 'hr-arthas-'));

/**
 * 删掉临时目录（只删测试自己建的）
 * @param dir - 目录路径
 */
export const removeTempDir = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true });
};

export { makeZipContent } from './helpers/zip';
