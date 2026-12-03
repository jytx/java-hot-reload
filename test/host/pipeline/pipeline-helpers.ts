/**
 * @file 链路单测的公用辅助：临时工程、服务器配置、远端应答、事件收集
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fakeSsh, type CommandReply } from '../fake-ssh.js';

/** 本测试文件的 file URL。先存进变量再用：直接写 new URL('…', import.meta.url) 会被 Vite 当成静态资源引用而改写 */
const TEST_FILE_URL = import.meta.url;

/**
 * 读一份 Arthas 实测样本
 * @param name - 样本文件名
 * @returns 样本内容
 */
export const sample = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../../fixtures/arthas/arthas-output/${name}`, TEST_FILE_URL)), 'utf8');

/** 服务器配置（结构见 src/types/config.ts 的 ServerConfig） */
export interface ServerStub {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  /** 开始时发送的文本：切换到另一个用户执行远端命令（如 su - appuser） */
  startText: string;
  authType: 'password' | 'privateKey';
  password: string;
  privateKeyPath: string;
  passphrase: string;
  env: 'test' | 'prod';
  javaPath: string;
  bootJarPath: string;
  arthasVersion: string;
  remoteWorkDir: string;
}

/** 目标节点（结构见 src/types/run.ts 的 TargetProcess） */
export interface TargetStub {
  serverId: string;
  serverName: string;
  pid: number;
  user: string;
  command: string;
  startedAt: string;
  telnetPort: number;
}

/**
 * 构造服务器配置
 * @param overrides - 覆盖字段
 * @returns 服务器配置
 */
export const makeServer = (overrides: Partial<ServerStub>): ServerStub => ({
  id: 's1',
  name: '测试服务器',
  host: '192.168.1.101',
  port: 22,
  username: 'root',
  startText: '',
  authType: 'password',
  password: 'secret',
  privateKeyPath: '',
  passphrase: '',
  env: 'test',
  javaPath: 'java',
  bootJarPath: '/app/arthas/arthas-boot.jar',
  arthasVersion: '',
  remoteWorkDir: '/tmp/hotdeploy-a',
  ...overrides,
});

/**
 * 构造目标节点
 * @param overrides - 覆盖字段
 * @returns 目标节点
 */
export const makeTarget = (overrides: Partial<TargetStub>): TargetStub => ({
  serverId: 's1',
  serverName: '测试服务器',
  pid: 93015,
  user: 'app',
  command: 'java -jar /app/demo/demo-order.jar',
  startedAt: 'Sat Nov 28 09:12:10 2026',
  telnetPort: 51012,
  ...overrides,
});

/**
 * 造一个带编译产物的临时工程：<root>/demo-order/target/classes/com/x/A.class
 * @param majorVersion - class 主版本号
 * @returns 工程根目录
 */
export const makeProjectRoot = async (majorVersion: number): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'hr-project-'));
  const classDir = join(root, 'demo-order', 'target', 'classes', 'com', 'x');
  await mkdir(classDir, { recursive: true });
  const buffer = Buffer.alloc(16);
  buffer.writeUInt32BE(0xcafebabe, 0);
  buffer.writeUInt16BE(0, 4);
  buffer.writeUInt16BE(majorVersion, 6);
  await writeFile(join(classDir, 'A.class'), buffer);
  return root;
};

/** 远端应答的开关 */
export interface ResponderOptions {
  /** 这些远端目录的 mkdir 会失败（目录已存在） */
  mkdirFailsOn: string[];
  /** sc -d 说类未被加载 */
  classNotLoaded: boolean;
  /** retransform 失败 */
  retransformFails: boolean;
  /** jad 执行失败 */
  jadFails: boolean;
  /** 上传根目录 `stat -c '%U %a %F'` 的回答；不给就是「登录用户自己的 755 目录」 */
  workDirStat?: string;
  /**
   * 新建的目录归谁所有：切换了执行身份时是目标用户（目录由那个用户建）。
   * 不给就按登录用户 root 回答。
   */
  dirOwner?: string;
}

/**
 * 造一个按命令类型应答的函数
 * @param options - 开关
 * @returns 应答函数
 */
export const makeResponder = (options: ResponderOptions) => {
  /**
   * 按命令给出应答
   * @param command - 远端命令
   * @returns 应答
   */
  const respond = (command: string): CommandReply => {
    if (command.includes('mkdir ')) {
      const failed = options.mkdirFailsOn.some((dir) => command.includes(dir));
      return { stdout: '', stderr: failed ? 'File exists' : '', code: failed ? 1 : 0 };
    }
    // 上传根目录的可信性检查（属主、权限、类型）与批次目录的属主检查是两条命令，分开应答
    // 匹配只看关键片段、不看引号：命令可能被包进 su 的 -c 参数（切换执行身份），
    // 那时单引号被转义成 '\''，原样的字符串匹配不到
    if (command.includes('%U %a %F')) {
      return { stdout: options.workDirStat ?? 'root 755 directory\n', stderr: '', code: 0 };
    }
    if (command.includes('stat -c') && command.includes('%U')) {
      // 批次目录是刚 mkdir 出来的，属主是建它的那个用户（切换了执行身份就是目标用户）
      return { stdout: `${options.dirOwner ?? 'root'}\n`, stderr: '', code: 0 };
    }
    if (command.includes('cat > ')) return { stdout: '', stderr: '', code: 0 };
    if (command.includes('wc -c')) {
      // 路径在命令里可能是 '...' 也可能是被转义过的 '\''...'\''（切换执行身份时）
      const path = /wc -c < (?:'([^']*)'|\\'\\'([^']*)\\')/.exec(command);
      const target = path?.[1] ?? path?.[2] ?? '';
      return { stdout: `${fakeSsh.files.get(target) ?? 0}\n`, stderr: '', code: 0 };
    }
    if (command.includes('ls -1')) return { stdout: '3.7.3\n', stderr: '', code: 0 };
    if (command.includes('sc -d')) {
      return {
        stdout: options.classNotLoaded ? sample('02-sc-not-loaded-raw.txt') : sample('01-sc-d-raw.txt'),
        stderr: '',
        code: 0,
      };
    }
    if (command.includes('jad ')) {
      return options.jadFails
        ? { stdout: '', stderr: 'jad 执行超时\n', code: 1 }
        : { stdout: sample('09-jad-source-only-raw.txt'), stderr: '', code: 0 };
    }
    if (command.includes('HrDecompile')) {
      return { stdout: 'public class A {\n}\n', stderr: '', code: 0 };
    }
    if (command.includes('retransform -c')) {
      return {
        stdout: options.retransformFails
          ? sample('05-retransform-fail-struct-raw.txt')
          : sample('04-retransform-success-raw.txt'),
        stderr: '',
        code: 0,
      };
    }
    return { stdout: '', stderr: '', code: 0 };
  };
  return respond;
};

/** 收集到的事件 */
export interface CollectedEvents {
  logs: { buildId: string; line: { level: string; text: string } }[];
  nodes: { buildId: string; node: { status: string; message: string; process: TargetStub } }[];
  /** 停止收集 */
  stop: () => void;
}

/**
 * 收集链路推的 hr:log 与 hr:node 事件
 * @returns 收集到的事件与停止函数
 */
export const collectEvents = (): CollectedEvents => {
  const logs: CollectedEvents['logs'] = [];
  const nodes: CollectedEvents['nodes'] = [];
  const onLog = (event: Event): void => {
    logs.push((event as CustomEvent).detail);
  };
  const onNode = (event: Event): void => {
    nodes.push((event as CustomEvent).detail);
  };
  document.addEventListener('hr:log', onLog);
  document.addEventListener('hr:node', onNode);
  return {
    logs,
    nodes,
    stop: (): void => {
      document.removeEventListener('hr:log', onLog);
      document.removeEventListener('hr:node', onNode);
    },
  };
};
