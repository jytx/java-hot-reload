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
  /** 环境标记（自由文本，preload 侧不读它，只当标签） */
  env: string;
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
  env: '测试',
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
  await addClass(root, 'com.x.A', majorVersion);
  return root;
};

/**
 * 往临时工程里补一个类的产物：<root>/demo-order/target/classes/<包路径>/<简名>.class
 * （一次热更多个类的用例要先造出多个类的产物）
 * @param root - 工程根目录
 * @param className - 类全名
 * @param majorVersion - class 主版本号
 */
export const addClass = async (root: string, className: string, majorVersion: number): Promise<void> => {
  const packagePath = className.split('.').slice(0, -1).join('/');
  const simpleName = /** @type {string} */ (className.split('.').pop());
  const classDir = join(root, 'demo-order', 'target', 'classes', packagePath);
  await mkdir(classDir, { recursive: true });
  const buffer = Buffer.alloc(16);
  buffer.writeUInt32BE(0xcafebabe, 0);
  buffer.writeUInt16BE(0, 4);
  buffer.writeUInt16BE(majorVersion, 6);
  await writeFile(join(classDir, `${simpleName}.class`), buffer);
};

/** 远端应答的开关 */
export interface ResponderOptions {
  /** 这些远端目录的 mkdir 会失败（目录已存在） */
  mkdirFailsOn: string[];
  /** sc -d 说类未被加载 */
  classNotLoaded: boolean;
  /** retransform 失败 */
  retransformFails: boolean;
  /** dump 执行失败（类未被加载） */
  dumpFails: boolean;
  /** 上传根目录 `stat -c '%U %a %F'` 的回答；不给就是「登录用户自己的 755 目录」 */
  workDirStat?: string;
  /**
   * 新建的目录归谁所有：切换了执行身份时是目标用户（目录由那个用户建）。
   * 不给就按登录用户 root 回答。
   */
  dirOwner?: string;
  /** sc -d 对某些类回答的 classLoaderHash（类全名 → hash）；不在表里的类用样本里的 70dea4e */
  hashByClass?: Readonly<Record<string, string>>;
  /** retransform 成功输出里的 size；不给就按这一条命令引用的 class 文件数回答（与真实的 Arthas 一致） */
  retransformSize?: number;
  /** 这些类的 dump 执行失败（类全名） */
  dumpFailsOn?: readonly string[];
  /** 这些类 sc -d 说未被加载（类全名）；classNotLoaded 是对全部类 */
  notLoadedClasses?: readonly string[];
}

/** 样本 01 里的 classLoaderHash */
const SAMPLE_HASH = '70dea4e';

/**
 * 从 arthas-boot 命令里取出要执行的 Arthas 命令的类全名（最后一个参数）
 * 命令形如 `bash -c '…' hr 120 java /app/arthas-boot.jar 3.7.3 93015 51012 'sc -d com.x.A'`：
 * Arthas 命令整体在最后一个单引号参数里，类全名是它的最后一段
 * @param command - 远端命令
 * @returns 类全名；取不到时为空串
 */
export const classArgOf = (command: string): string => {
  const match = /'([^']+)'$/.exec(command);
  return match?.[1]?.split(' ').pop() ?? '';
};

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
      const notLoaded = options.classNotLoaded || (options.notLoadedClasses ?? []).includes(classArgOf(command));
      if (notLoaded) {
        return { stdout: sample('02-sc-not-loaded-raw.txt'), stderr: '', code: 0 };
      }
      const hash = options.hashByClass?.[classArgOf(command)] ?? SAMPLE_HASH;
      return { stdout: sample('01-sc-d-raw.txt').split(SAMPLE_HASH).join(hash), stderr: '', code: 0 };
    }
    if (command.includes('dump -c ')) {
      const failed = options.dumpFails || (options.dumpFailsOn ?? []).includes(classArgOf(command));
      // 失败提示打在 Affect 行之后，arthas-boot 的退出码仍是 0
      return { stdout: sample(failed ? '11-dump-no-class-raw.txt' : '10-dump-success-raw.txt'), stderr: '', code: 0 };
    }
    if (command.includes(' -type f -path ')) {
      // 参数位：落盘目录、相对路径（包路径/文件名）。落盘位置是 <目录>/<ClassLoader 类名>-<hash>/<相对路径>
      const args = /'([^']*)' '([^']*)'$/.exec(command);
      const dumpDir = args?.[1] ?? '/tmp/hr-dump';
      const relativePath = args?.[2] ?? 'Unknown.class';
      return { stdout: `${dumpDir}/sun.misc.Launcher$AppClassLoader-${SAMPLE_HASH}/${relativePath}\n`, stderr: '', code: 0 };
    }
    if (command.includes('HrDecompile')) {
      // 两端都走这一条：落盘目录里的当前运行版本与上传目录里的新版本
      return command.includes('/hr-dump-')
        ? { stdout: 'public class A {\n    int current;\n}\n', stderr: '', code: 0 }
        : { stdout: 'public class A {\n    int fresh;\n}\n', stderr: '', code: 0 };
    }
    if (command.includes('retransform -c')) {
      if (options.retransformFails) {
        return { stdout: sample('05-retransform-fail-struct-raw.txt'), stderr: '', code: 0 };
      }
      // 与真实的 Arthas 一致：成功输出里的 size 就是这一条命令引用的 class 文件数；
      // 要制造「size 对不上」时用 retransformSize 显式指定
      const size = options.retransformSize ?? (command.match(/\.class'/g) ?? []).length;
      return { stdout: sample('04-retransform-success-raw.txt').replace('size: 1', `size: ${size}`), stderr: '', code: 0 };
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
