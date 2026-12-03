/**
 * @file 服务器 / 项目表单校验（纯函数）
 *
 * 每个校验函数返回错误信息列表，空数组表示通过；错误文案直接给用户看。
 * 只做「保存前必须成立」的检查，不去连接服务器、不读磁盘。
 */
import type { ServerConfig, ProjectConfig, ModuleBinding } from '../types/config';
import { validateStartText } from './server-identity';

const isValidPort = (value: number): boolean => Number.isInteger(value) && value >= 1 && value <= 65535;

/** 本机绝对路径：POSIX（/…）或 Windows（C:\…、C:/…、\\server\share） */
const isLocalAbsolutePath = (value: string): boolean =>
  value.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\');

/** 远端绝对路径：服务器是 Linux，必须以 / 开头 */
const isRemoteAbsolutePath = (value: string): boolean => value.startsWith('/');

/**
 * retransform 命令里没法安全表达的字符：Arthas 按空白切分命令，路径靠单引号引用，
 * 而 Arthas 的分词对单引号、反斜杠、换行的处理没有验证过，含这些字符的路径可能悄悄变成另一个路径
 */
const UNSAFE_IN_ARTHAS_PATH = /['\\\r\n]/;

/** 相对工程根目录的子目录：不以 / 或盘符开头，不含指向上级的 .. 段 */
const isRelativeSubPath = (value: string): boolean =>
  !value.startsWith('/') && !/^[a-zA-Z]:[\\/]/.test(value) && !value.split('/').includes('..');

/** Arthas 版本号形态：x.y.z，既是 ~/.arthas/lib 下的目录名，也是官方版本接口给出的形态 */
const ARTHAS_VERSION = /^\d+\.\d+\.\d+$/;

/** 进程特征能否被当作正则表达式编译 */
const isRegExp = (pattern: string): boolean => {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
};

/**
 * 校验单个模块绑定
 * @param module - 待校验的模块绑定
 * @returns 错误信息数组
 */
export const validateModule = (module: ModuleBinding): string[] => {
  const errors: string[] = [];
  if (module.moduleDir.trim() === '') errors.push('模块目录不能为空');
  else if (!isRelativeSubPath(module.moduleDir.trim())) errors.push('模块目录须为相对工程根目录的子目录，如 demo-order');
  if (module.processPattern.trim() === '') errors.push('进程特征不能为空');
  else if (!isRegExp(module.processPattern)) errors.push('进程特征不是合法的正则表达式');
  if (module.serverIds.length === 0) errors.push('至少选择一台部署服务器');
  return errors;
};

/**
 * 校验服务器配置（连接字段 + 热更新所需的远端路径），空数组表示通过
 * @param config - 待校验配置
 * @returns 错误信息数组
 */
export const validateServer = (config: ServerConfig): string[] => {
  const errors: string[] = [];
  if (config.name.trim() === '') errors.push('名称不能为空');
  if (config.host.trim() === '') errors.push('主机地址不能为空');
  if (!isValidPort(config.port)) errors.push('SSH 端口须为 1-65535 的整数');
  if (config.username.trim() === '') errors.push('用户名不能为空');
  const startTextError = validateStartText(config.startText);
  if (startTextError !== '') errors.push(startTextError);
  if (config.authType === 'password' && config.password === '') errors.push('密码不能为空');
  if (config.authType === 'privateKey' && config.privateKeyPath.trim() === '') errors.push('私钥路径不能为空');
  if (config.javaPath.trim() === '') errors.push('启动 boot 的 java 不能为空');
  if (!isRemoteAbsolutePath(config.bootJarPath.trim())) errors.push('arthas-boot.jar 须为服务器上的绝对路径（以 / 开头）');
  if (config.arthasVersion !== '' && !ARTHAS_VERSION.test(config.arthasVersion)) {
    errors.push('使用版本须形如 3.7.3，留空表示自动');
  }
  if (!isRemoteAbsolutePath(config.remoteWorkDir.trim())) errors.push('上传目录须为服务器上的绝对路径（以 / 开头）');
  else if (UNSAFE_IN_ARTHAS_PATH.test(config.remoteWorkDir.trim())) {
    errors.push('上传目录不能含单引号、反斜杠或换行（retransform 命令里无法安全表达这样的路径）');
  }
  return errors;
};

/**
 * 校验项目配置，空数组表示通过。模块绑定逐条校验，另外检查模块目录是否重复
 * @param project - 待校验配置
 * @returns 错误信息数组
 */
export const validateProject = (project: ProjectConfig): string[] => {
  const errors: string[] = [];
  if (project.name.trim() === '') errors.push('名称不能为空');
  if (project.rootPath.trim() === '') errors.push('工程根目录不能为空');
  else if (!isLocalAbsolutePath(project.rootPath.trim())) errors.push('工程根目录须为本机绝对路径');
  if (project.mvnPath.trim() === '') errors.push('mvn 路径不能为空');
  if (project.javaHome.trim() === '') errors.push('JAVA_HOME 不能为空');
  else if (!isLocalAbsolutePath(project.javaHome.trim())) errors.push('JAVA_HOME 须为本机绝对路径');

  const seenDirs = new Set<string>();
  project.modules.forEach((module, index) => {
    const moduleDir = module.moduleDir.trim();
    const label = moduleDir === '' ? `第 ${index + 1} 个模块` : `模块「${moduleDir}」`;
    for (const error of validateModule(module)) errors.push(`${label}：${error}`);
    // 只在目录名合法时查重，避免一串空目录互相报「重复」
    if (moduleDir !== '' && seenDirs.has(moduleDir)) errors.push(`${label}：模块目录与其他模块重复`);
    seenDirs.add(moduleDir);
  });
  return errors;
};
