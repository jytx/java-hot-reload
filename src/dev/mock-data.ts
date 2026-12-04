/**
 * @file 假宿主的预置数据（仅开发环境）：服务器、项目、Arthas 版本与本地包库、编译产物、差异样本
 *
 * 内容按实施约定 §6：服务器 192.168.1.101（测试）、192.168.1.102（测试）、192.168.1.103（生产，未装 Arthas）；
 * 项目 DemoProject 含 demo-order、demo-base 两个模块，部署在前两台；本地包库 3.7.3、4.3.6 两个包。
 * 各服务器的进程、环境与台账在 mock-processes.ts。路径与命令行取自布局图的示意数据。
 * 这里的导出全是常量或工厂函数：含数组的数据每次调用都返回全新副本，调用方之间不共享引用。
 */
import type { ServerConfig, ProjectConfig, ModuleBinding } from '../types/config';
import { SERVER_DEFAULTS, DEFAULT_MVN_ARGS } from '../types/config';
import type { LocalPackage } from '../types/host';
// 差异样本用 ?raw 读入：骨架已把 discuss/java-hot-reload-samples/diff/ 复制到 test/fixtures，这里不重复维护一份源码
import oldDiffSource from '../../test/fixtures/arthas/diff/current-source.txt?raw';
import newDiffSource from '../../test/fixtures/arthas/diff/local-source.txt?raw';

/** 预置服务器 id：模块绑定、进程表、台账都靠它关联 */
export const MOCK_SERVER_IDS = Object.freeze({
  test1: 'srv-101',
  test2: 'srv-102',
  prod1: 'srv-103',
  /** 第二台生产服务器：diff-error 场景要对「第 2 台生产服务器」取差异失败，预置里必须真有第二台 */
  prod2: 'srv-104',
});

/** 预置项目 DemoProject 的工程根目录与 id（布局图里的示意路径） */
export const MOCK_PROJECT_ROOT = '/Users/dev/code/demo-project';
export const MOCK_PROJECT_ID = 'prj-demo';

/** 「扫描模块」得到的结果（字典序，与真实实现一致）；demo-interface 尚未绑定，用来走查扫描后的新增行 */
export const MOCK_MODULE_DIRS: readonly string[] = ['demo-base', 'demo-order', 'demo-interface'];

/** 示例 .java 文件：与台账第一条、差异样本是同一个类 */
export const MOCK_JAVA_FILE = `${MOCK_PROJECT_ROOT}/demo-order/src/main/java/com/example/demo/order/service/SaleOrderService.java`;

/** 第二个示例 .java 文件：与 SaleOrderService 同在 demo-order 模块（走查「一次热更多个文件」） */
export const MOCK_JAVA_FILE_2 = `${MOCK_PROJECT_ROOT}/demo-order/src/main/java/com/example/demo/order/service/MenuService.java`;

/** 另一个模块（demo-base）下的示例文件：走查「不同模块的文件不能一起热更」 */
export const MOCK_JAVA_FILE_OTHER_MODULE = `${MOCK_PROJECT_ROOT}/demo-base/src/main/java/com/example/demo/base/menu/service/MenuService.java`;

/** 插件数据目录（与 public/host/local-files.js 的 PLUGIN_DATA_DIR 同形） */
export const MOCK_DATA_DIR = '/Users/dev/.ztools/java-hot-reload';

/** retransform 失败时 Arthas 的输出（结构变更，如新增方法；样本 05-retransform-fail-struct-raw.txt） */
export const RETRANSFORM_ERROR =
  'retransform error! java.lang.UnsupportedOperationException: class redefinition failed: attempted to add a method';

// ---- 服务器 ----

/** 构造一台预置服务器：名称与主机地址相同，密码认证，密码为示意值 */
const createServer = (
  id: string,
  host: string,
  env: string,
  overrides: Partial<ServerConfig>,
): ServerConfig => ({
  ...SERVER_DEFAULTS,
  id,
  name: host,
  host,
  env,
  password: 'secret',
  ...overrides,
});

/** 三台预置服务器；生产服务器用私钥认证（对应布局图的「生产环境 / 私钥」），并开着提交前对比 */
export const createMockServers = (): ServerConfig[] => [
  createServer(MOCK_SERVER_IDS.test1, '192.168.1.101', '测试', {}),
  createServer(MOCK_SERVER_IDS.test2, '192.168.1.102', '测试', {}),
  createServer(MOCK_SERVER_IDS.prod1, '192.168.1.103', '生产', {
    authType: 'privateKey',
    password: '',
    privateKeyPath: '/Users/dev/.ssh/id_rsa',
    compareBeforeApply: true,
  }),
  createServer(MOCK_SERVER_IDS.prod2, '192.168.1.104', '生产', {
    authType: 'privateKey',
    password: '',
    privateKeyPath: '/Users/dev/.ssh/id_rsa',
    compareBeforeApply: true,
  }),
];

// ---- 项目 ----

const createModule = (id: string, moduleDir: string, serverIds: readonly string[]): ModuleBinding => ({
  id,
  moduleDir,
  processPattern: `java.*${moduleDir}`,
  serverIds: [...serverIds],
});

/**
 * 模块默认部署到的两台测试服务器
 * 生产部署预置（prod=1）下，生产服务器也会部署 demo-order：这样「生产节点 + 确认框」这条链路
 * 不必先在项目页勾选、再到 Arthas 页安装，走查场景 hot-prod 用一个 URL 参数就能走完
 */
const deployServersOf = (prodDeploy: boolean): readonly string[] =>
  prodDeploy
    ? [MOCK_SERVER_IDS.test1, MOCK_SERVER_IDS.test2, MOCK_SERVER_IDS.prod1, MOCK_SERVER_IDS.prod2]
    : [MOCK_SERVER_IDS.test1, MOCK_SERVER_IDS.test2];

/**
 * 预置项目 DemoProject：两个模块，默认部署在前两台服务器
 * @param prodDeploy - 是否把生产服务器也算作部署目标
 * @returns 项目配置列表
 */
export const createMockProjects = (prodDeploy: boolean): ProjectConfig[] => {
  const deployServers = deployServersOf(prodDeploy);
  return [
    {
      id: MOCK_PROJECT_ID,
      name: 'DemoProject',
      rootPath: MOCK_PROJECT_ROOT,
      mvnPath: '/Users/dev/Documents/application/maven/bin/mvn',
      javaHome: '/Library/Java/JavaVirtualMachines/zulu-8.jdk/Contents/Home',
      mvnArgs: [...DEFAULT_MVN_ARGS],
      compileMode: 'fast',
      modules: [
        createModule('mod-demo', 'demo-order', deployServers),
        createModule('mod-base', 'demo-base', deployServers),
      ],
    },
  ];
};

// ---- Arthas 版本与包库 ----

/** 官方版本接口返回的版本（示意）：只保留 x.y.z 形态，从新到旧 */
export const MOCK_VERSIONS: readonly string[] = ['4.3.6', '4.3.5', '4.3.4', '3.7.3', '3.7.2', '3.7.1'];

const MB = 1024 * 1024;

/** 完整包大小（字节）：3.7.3 为 18.9 MB、4.3.6 为 17.2 MB（实施约定 §5.7 实测），其余版本取 16 MB */
const PACKAGE_SIZES: ReadonlyMap<string, number> = new Map([
  ['3.7.3', 18.9 * MB],
  ['4.3.6', 17.2 * MB],
]);
const DEFAULT_PACKAGE_SIZE = 16 * MB;

/**
 * 比较两个 x.y.z 版本号，返回值可直接用于 Array.sort（从旧到新）
 * @param left - 版本号
 * @param right - 版本号
 * @returns 负数 left 更旧，0 相等，正数 left 更新
 */
export const compareVersions = (left: string, right: string): number => {
  const leftParts = left.split('.').map(Number);
  const rightParts = right.split('.').map(Number);
  for (const [index, part] of leftParts.entries()) {
    const diff = part - (rightParts[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

/**
 * 某个版本的完整包大小
 * @param version - 版本号
 * @returns 字节数
 */
export const packageSizeOf = (version: string): number => Math.round(PACKAGE_SIZES.get(version) ?? DEFAULT_PACKAGE_SIZE);

/**
 * 某个版本的完整包在插件数据目录里的路径
 * @param version - 版本号
 * @returns 本地绝对路径
 */
export const packagePathOf = (version: string): string =>
  `${MOCK_DATA_DIR}/arthas/arthas-packaging-${version}-bin.zip`;

/** 本地包库的初始内容：3.7.3 与 4.3.6 两个包（下载时间取「过去」，界面按日期显示） */
export const createMockPackages = (): LocalPackage[] => {
  const yesterday = Date.now() - 24 * 3600 * 1000;
  return [...PACKAGE_SIZES.keys()].map((version, index) => ({
    version,
    path: packagePathOf(version),
    size: packageSizeOf(version),
    downloadedAt: yesterday - index * 3600 * 1000,
  }));
};

// ---- 编译产物 ----

/** 成组替换的内部类：类简名 → 内部类后缀；不在表里的类只有主 class */
const INNER_CLASSES: ReadonlyMap<string, readonly string[]> = new Map([
  ['SaleOrderService', ['$1', '$Query']],
  ['MenuService', ['$Node']],
]);

/**
 * 某个类本次会产出的 class 文件名：主 class 在前，内部类在后
 * @param simpleName - 类简名（不含包名）
 * @returns class 文件名列表
 */
export const classFileNamesOf = (simpleName: string): string[] => [
  `${simpleName}.class`,
  ...(INNER_CLASSES.get(simpleName) ?? []).map((suffix) => `${simpleName}${suffix}.class`),
];

// ---- 差异样本 ----

/**
 * 生产环境确认框的差异样本：服务器当前运行版本（dump 落盘的字节码）与本地新编译版本（上传的 class）的反编译源码，
 * 两段都出自 HrDecompile。
 * 与 discuss/java-hot-reload-samples/diff/ 里的两段源码相同，按契约裁掉首尾空白
 */
export const MOCK_DIFF_SOURCES: Readonly<{ oldSource: string; newSource: string }> = Object.freeze({
  oldSource: oldDiffSource.trim(),
  newSource: newDiffSource.trim(),
});
