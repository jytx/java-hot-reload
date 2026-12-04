/**
 * @file Java 源文件路径的解析（纯函数）：工程匹配、模块目录、类全名
 *
 * 交互主线是「选一个文件，其余自动带出」，本文件负责把一条 .java 路径翻译成三样东西：
 * 属于哪个工程（按工程根目录最长前缀匹配）、哪个模块（src/main/java 的上一级目录）、
 * 哪个类（包路径 + 类简名）。全是纯函数：不读磁盘、不碰全局状态，便于单测。
 *
 * 按**内容**算类全名在同目录的 source.ts（源码里的 package 才是 javac 算产物路径的依据）。
 */
import type { ModuleBinding, ProjectConfig } from '../../types/config';

/** Maven 标准源码布局：模块目录下的 src/main/java */
const SOURCE_LAYOUT = 'src/main/java';

/** 从 .java 文件路径解析出来的信息 */
export interface JavaFileInfo {
  /** 规范化后的文件绝对路径 */
  readonly filePath: string;
  /** 文件名（含 .java） */
  readonly fileName: string;
  /** 类简名（不含包名、不含 .java） */
  readonly simpleName: string;
  /** 类全名（包名 + 简名，点号分隔） */
  readonly className: string;
  /** 包路径（斜杠分隔，如 com/example/demo/order/service） */
  readonly packagePath: string;
  /** 模块目录相对工程根目录的路径，如 demo-order；工程根目录本身即模块时为空串 */
  readonly moduleName: string;
}

/** 解析结果：成功带信息，失败带给用户看的原因 */
export type JavaPathResult =
  | { readonly ok: true; readonly info: JavaFileInfo }
  | { readonly ok: false; readonly error: string };

/**
 * 规范化路径：统一分隔符、去掉重复斜杠与结尾斜杠
 * @param path - 原始路径
 * @returns 规范化后的路径
 */
export const normalizePath = (path: string): string =>
  path
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '');

/**
 * 路径是不是 .java 文件（只看后缀，不查磁盘）
 * @param path - 文件路径
 * @returns 是不是 .java 文件
 */
export const isJavaFilePath = (path: string): boolean =>
  normalizePath(path).toLowerCase().endsWith('.java');

/**
 * 规范化模块目录（配置里写的是相对工程根的子目录）
 * @param moduleDir - 模块目录
 * @returns 规范化后的模块目录
 */
export const normalizeModuleDir = (moduleDir: string): string =>
  moduleDir
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');

/**
 * 按工程根目录最长前缀匹配项目：文件落在哪个工程的根目录之下就属于哪个工程
 *
 * 「最长前缀」是必须的：一个工程套在另一个工程里（父目录也是某个项目的根）时，
 * 取更长的那个根目录才对——它才是真正管着这个文件的项目。
 * @param filePath - .java 文件路径
 * @param projects - 已配置的项目
 * @returns 匹配到的项目；不在任何工程根目录之下时为 null
 */
export const matchProject = (
  filePath: string,
  projects: readonly ProjectConfig[],
): ProjectConfig | null => {
  const file = normalizePath(filePath);
  let matched: ProjectConfig | null = null;
  let matchedLength = -1;
  for (const project of projects) {
    const root = normalizePath(project.rootPath);
    if (root === '') continue;
    // 文件必须严格在根目录之下（根目录本身不是一个 .java 文件）
    if (!file.startsWith(`${root}/`)) continue;
    if (root.length > matchedLength) {
      matched = project;
      matchedLength = root.length;
    }
  }
  return matched;
};

/**
 * 在指定工程根目录下解析 .java 文件：模块目录、包路径、类全名
 *
 * 模块目录取 src/main/java 的上一级目录，支持嵌套模块（a/b/src/main/java/…）。
 * @param filePath - .java 文件路径
 * @param projectRoot - 工程根目录
 * @returns 解析结果；不是 .java、不在工程根目录之下、不是标准 Maven 布局时给出原因
 */
export const parseJavaFileIn = (filePath: string, projectRoot: string): JavaPathResult => {
  const file = normalizePath(filePath);
  const root = normalizePath(projectRoot);
  if (!file.toLowerCase().endsWith('.java')) {
    return { ok: false, error: `不是 .java 文件：${filePath}` };
  }
  if (root === '' || !file.startsWith(`${root}/`)) {
    return { ok: false, error: `文件不在工程根目录 ${root} 之下：${filePath}` };
  }
  const relative = file.slice(root.length + 1);
  // 模块目录就是 src/main/java 的上一级；工程根目录本身即模块时，相对路径以 src/main/java 开头
  const layout = `${SOURCE_LAYOUT}/`;
  let moduleName: string;
  let packageAndFile: string;
  if (relative.startsWith(layout)) {
    moduleName = '';
    packageAndFile = relative.slice(layout.length);
  } else {
    const index = relative.indexOf(`/${layout}`);
    if (index < 0) {
      return { ok: false, error: `不是标准 Maven 布局（缺少 ${SOURCE_LAYOUT}）：${filePath}` };
    }
    moduleName = relative.slice(0, index);
    packageAndFile = relative.slice(index + 1 + layout.length);
  }
  const segments = packageAndFile.split('/');
  const fileName = segments[segments.length - 1] ?? '';
  const packagePath = segments.slice(0, -1).join('/');
  const simpleName = fileName.slice(0, fileName.length - '.java'.length);
  const className = packagePath === '' ? simpleName : `${packagePath.replace(/\//g, '.')}.${simpleName}`;
  return {
    ok: true,
    info: { filePath: file, fileName, simpleName, className, packagePath, moduleName },
  };
};

/**
 * 找出项目里与模块目录对应的绑定
 * @param project - 项目配置
 * @param moduleName - 模块目录（相对工程根，如 demo-order）
 * @returns 对应的模块绑定；项目里没有这个模块时为 null
 */
export const findModuleBinding = (
  project: ProjectConfig,
  moduleName: string,
): ModuleBinding | null => {
  const wanted = normalizeModuleDir(moduleName);
  const found = project.modules.find((module) => normalizeModuleDir(module.moduleDir) === wanted);
  return found ?? null;
};

/** 由一条 .java 路径识别出来的目标：项目、模块绑定、类全名与模块目录 */
export interface IdentifiedTarget {
  /** 识别出的项目 */
  readonly project: ProjectConfig | null;
  /** 识别出的模块绑定；模块还没绑定到项目里时为 null */
  readonly module: ModuleBinding | null;
  /** 识别出的类全名 */
  readonly className: string;
  /** 识别出的模块目录（相对工程根） */
  readonly moduleName: string;
}

/** 识别结果：识别失败带原因；成功时可能带「模块没绑定」的提示 */
export type TargetIdentity =
  | { readonly ok: false; readonly error: string }
  | { readonly ok: true; readonly target: IdentifiedTarget; readonly notice: string };

/**
 * 模块还没绑定到项目时的提示文案
 * 选单个文件与维护文件列表两处都要这句，写在一起才不会走样
 * @param target - 识别出的目标（只看项目与模块目录）
 * @returns 提示文案
 */
export const moduleUnboundNoticeOf = (target: Pick<IdentifiedTarget, 'project' | 'moduleName'>): string =>
  `模块「${target.moduleName}」还没有在项目「${target.project?.name ?? ''}」里绑定（需要进程特征与部署服务器），请到「项目」页配置`;

/**
 * 由一条 .java 路径识别项目、模块与类
 *
 * 选文件、以及「项目配置改过之后重新识别」都走这一个函数，两处的规则才不会走样：
 * 项目按最长前缀匹配，模块目录取 src/main/java 的上一级，绑定按模块目录在项目里找。
 * 查磁盘（文件在不在）不在这里做：那是调用方的事，本函数只看路径与配置。
 * @param filePath - .java 文件路径
 * @param projects - 当前全部项目配置
 * @returns 识别结果
 */
export const identifyTarget = (
  filePath: string,
  projects: readonly ProjectConfig[],
): TargetIdentity => {
  if (!isJavaFilePath(filePath)) {
    return { ok: false, error: `不是 .java 文件：${filePath}` };
  }
  const matched = matchProject(filePath, projects);
  if (matched === null) {
    return {
      ok: false,
      error: `这个文件不在任何已配置项目的工程根目录下，请到「项目」页添加：${filePath}`,
    };
  }
  const parsed = parseJavaFileIn(filePath, matched.rootPath);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const binding = findModuleBinding(matched, parsed.info.moduleName);
  const target: IdentifiedTarget = {
    project: matched,
    module: binding,
    className: parsed.info.className,
    moduleName: parsed.info.moduleName,
  };
  return { ok: true, target, notice: binding === null ? moduleUnboundNoticeOf(target) : '' };
};

/**
 * 绑定的指纹：项目、模块目录、进程特征、部署服务器任何一样变了指纹就变。
 * 用来判断「页面上的节点列表还是不是这份绑定探测出来的」。
 * @param target - 识别出的目标（只看项目与绑定）
 * @returns 指纹；没有识别出模块时为空串
 */
export const bindingKeyOf = (target: Pick<IdentifiedTarget, 'project' | 'module'>): string => {
  const binding = target.module;
  if (binding === null || target.project === null) return '';
  return [target.project.id, binding.moduleDir, binding.processPattern, ...binding.serverIds].join('|');
};
