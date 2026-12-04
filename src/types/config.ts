/**
 * @file 持久化配置的强类型定义：服务器 / 模块绑定 / 项目 / 台账
 * 存到 window.utools.dbStorage，由渲染层负责读写（见 src/core/storage.ts）。
 * 类型声明部分是接口契约（实施约定 §3），并行开发期间冻结；需要时只做追加式的小改动。
 */
import type { NodeResult } from './run';
import type { LedgerDiff } from './diff';

export type AuthType = 'password' | 'privateKey';

/**
 * 服务器的环境标记：自由文本（原来只有 test / prod 两个值）。
 *
 * 只作显示与区分用，比如「生产」「预发」；
 * 原来「生产环境就要取差异、弹确认框」的判断已挪到 `compareBeforeApply`。
 */
export type ServerEnv = string;

export interface ServerConfig {
  id: string;
  name: string;
  host: string;
  port: number;                 // SSH 端口
  username: string;
  /**
   * 开始时发送的文本：用来切换到另一个用户身份执行远端命令（如 `su - appuser`）。
   * 典型场景：SSH 登录用户是 root，但要热更新的 JVM 是用另一个用户启动的 ——
   * 非 root 不能 attach 别人启动的 JVM，必须切到那个用户的身份下执行。
   * 留空表示不切换，命令都以 SSH 登录用户的身份执行。
   *
   * 只认 su 形式（su - 用户 / su 用户 / su -l 用户）。SSH 的 exec 通道每次都是
   * 独立的非交互会话，没有会话状态，所以切换落在每条命令上：命令被包进
   * `su - <用户> -c '<命令>'`。切换后 $HOME 变成目标用户的家目录，
   * 所有用 ~ 或 $HOME 拼出来的路径都指向目标用户那份。
   */
  startText: string;
  authType: AuthType;
  password: string;
  privateKeyPath: string;
  passphrase: string;
  env: ServerEnv;
  /**
   * 提交前对比：动这台服务器之前先看一眼差异、确认了再动手。
   *
   * 热更新：开启的服务器会在替换 class 之前取一次差异（服务器当前运行版本 vs 本地编译结果），
   * 弹出确认框，确认后才替换；关闭的服务器直接替换。
   *
   * 原来这个判断是看「环境 = 生产」：升级前的老配置里环境是 prod 的服务器，
   * 会自动把这一项置为 true，行为与升级前一致。
   */
  compareBeforeApply: boolean;
  javaPath: string;             // 远端启动 arthas-boot 的 java
  bootJarPath: string;          // arthas-boot.jar 绝对路径
  /**
   * 推送安装时是否一并更新 boot jar。
   *
   * 默认关闭：boot jar 通常被同一台机器上的多个节点共用，覆盖它会改变所有节点
   * 下次启动用的版本；而库与 boot jar 必须同一个大版本（3.x 的 boot 只认 3.x 的库），
   * 盲目覆盖可能把正在用的 3.x boot 换成 4.x。
   *
   * 开启后：推送时用新包里的 arthas-boot.jar 覆盖 bootJarPath。覆盖前把原文件备份成
   * <路径>.bak-<时间戳>；两个文件内容完全相同时既不覆盖也不备份（重复推同一版本不会堆备份）。
   */
  updateBootJar: boolean;
  arthasVersion: string;        // '' 表示自动取 ~/.arthas/lib 下最高版本
  /**
   * class 上传目录（服务器上的绝对路径）。
   * 约定 §3.1 规定远端目录为 <remoteWorkDir>/<类简名>-<yyyyMMddHHmmss>/，
   * 但那个名字只带秒级时间戳、可被猜到：同机的低权用户只要抢先建好同名目录，
   * 就能在 root 写入 class 之后替换文件，再被 retransform 加载进目标 JVM。
   * 所以链路组实现上传时必须做到：目录名带随机后缀、独占创建（mkdir 不带 -p，已存在即报错）、
   * 并校验目录属主是登录用户。三条缺一不可。
   */
  remoteWorkDir: string;
}

export interface ModuleBinding {
  id: string;
  moduleDir: string;            // src/main/java 的上一级目录，相对工程根目录，如 demo-order
  processPattern: string;       // 对完整命令行匹配的正则，如 java.*demo-order
  serverIds: string[];
}

export interface ProjectConfig {
  id: string;
  name: string;
  rootPath: string;
  mvnPath: string;
  javaHome: string;
  mvnArgs: string[];
  /**
   * 编译方式：
   * - 'fast'（默认）：用 javac 精确编译要热更新的那几个 .java —— mvn compile 是模块级的，
   *   几千个源文件的模块即便只做增量也要 30 秒以上，而热更新通常只改一两个文件，
   *   javac 只要几秒。编译不了时自动回退到 mvn 编译整个模块。
   * - 'maven'：始终用 mvn 编译整个模块（以前的行为）。项目依赖 maven 的那套编译配置
   *   （自定义插件、annotation processor 等）而 javac 编不了时选它。
   */
  compileMode: CompileMode;
  modules: ModuleBinding[];
}

/** 编译方式：javac 精确编译（快）还是 mvn 编译整个模块 */
export type CompileMode = 'fast' | 'maven';

export interface LedgerRecord {
  id: string;
  at: number;                   // 毫秒时间戳
  projectId: string;
  projectName: string;
  moduleDir: string;
  /** 本次热更的全部类全名：一次热更多个文件时一条记录里有多个类 */
  classNames: string[];
  classFiles: string[];         // 本次替换的 class 文件名
  nodes: NodeResult[];
  durationMs: number;
  released: boolean;
  /**
   * 本次热更的代码差异（行级）。
   *
   * 只有开了「提交前对比」的服务器才会有：那些服务器在替换前先取了差异，
   * 这里把差异一并记下来，事后在台账里能看出「这次到底改了什么」。
   * 老记录没有这一项，读出来是空数组。
   */
  diffs: LedgerDiff[];
}

// ===== 以上为契约声明；以下为骨架追加的工厂函数，给「新增」表单与落库解析提供同一份显式默认值 =====

/** 生成配置 id：宿主自定义协议下页面可能不是安全上下文，crypto.randomUUID 不可用时回退到时间戳 + 随机数 */
export const generateId = (): string => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `hr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

/** 新增模块绑定的默认 mvn 参数（方案 §4） */
export const DEFAULT_MVN_ARGS: readonly string[] = ['-o', '-Dcheckstyle.skip=true', '-q'];

/** 不含 id 的服务器配置 */
export type ServerDefaults = Omit<ServerConfig, 'id'>;

/** 新增服务器的默认值。字段全是基元，可以安全地共享；含数组的默认值见下面各工厂函数 */
export const SERVER_DEFAULTS: ServerDefaults = {
  name: '',
  host: '',
  port: 22,
  username: 'root',
  startText: '',
  authType: 'password',
  password: '',
  privateKeyPath: '~/.ssh/id_rsa',
  passphrase: '',
  env: '',
  compareBeforeApply: false,
  javaPath: 'java',
  bootJarPath: '/app/arthas/arthas-boot.jar',
  updateBootJar: false,
  arthasVersion: '',
  remoteWorkDir: '/tmp/hotdeploy',
};

/** 新增服务器的空表单（显式列出全部默认值，禁止散落的隐式默认） */
export const createEmptyServer = (): ServerConfig => ({ ...SERVER_DEFAULTS, id: generateId() });

/** 新增模块绑定的空行 */
export const createEmptyModule = (): ModuleBinding => ({
  id: generateId(),
  moduleDir: '',
  processPattern: '',
  serverIds: [],
});

/** 新增项目的空表单。数组字段每次都新建，避免多个表单共享同一个数组 */
export const createEmptyProject = (): ProjectConfig => ({
  id: generateId(),
  name: '',
  rootPath: '',
  mvnPath: 'mvn',
  javaHome: '',
  mvnArgs: [...DEFAULT_MVN_ARGS],
  compileMode: 'fast',
  modules: [],
});
