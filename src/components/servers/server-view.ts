/**
 * @file 服务器页的展示格式化（纯函数）：认证方式、环境徽标、连接地址、部署模块清单、配置指纹、探测时间
 *
 * 这里只做「数据 → 文案」的推导：不读全局状态、不改入参，行为全部由单测覆盖。
 * 组件（ServerCard / ServersPanel）只负责把推导结果摆到界面上。
 */
import type { AuthType, ProjectConfig, ServerConfig, ServerEnv } from '../../types/config';

/** 徽标色调：与全局样式 .badge 的修饰符对应（info 蓝 / danger 红） */
export type BadgeTone = 'info' | 'danger';

/** 徽标视图：文字 + 色调 */
export interface BadgeView {
  readonly text: string;
  readonly tone: BadgeTone;
}

/**
 * 认证方式的中文名
 * @param authType - 认证方式
 * @returns 「密码」或「私钥」
 */
export const authLabelOf = (authType: AuthType): string => (authType === 'password' ? '密码' : '私钥');

/**
 * 环境徽标：环境是自由填写的文本（生产 / 测试 / 预发…），只作标记用
 * @param env - 环境文本
 * @returns 徽标视图；没填环境时为 null（不显示徽标）
 */
export const envBadgeOf = (env: ServerEnv): BadgeView | null =>
  env.trim() === '' ? null : { text: env, tone: 'info' };

/**
 * 连接地址：user@host:port
 * @param server - 服务器配置
 * @returns 连接地址
 */
export const endpointOf = (server: ServerConfig): string => `${server.username}@${server.host}:${server.port}`;

/**
 * 参与「是否同一份配置」判断的字段：与 src/composables/useProbe.ts 的口径一致（实施约定 §3.2）。
 * 改这些字段要让探测缓存作废；只改名字、上传目录之类不影响探测结果的字段，缓存照旧可用。
 */
const PROBE_IDENTITY_FIELDS: readonly (keyof ServerConfig)[] = [
  'id',
  'host',
  'port',
  'username',
  // 切换了执行身份的话，探测到的进程属主、Arthas 库（$HOME 下）都会变
  'startText',
  'authType',
  'privateKeyPath',
  'javaPath',
  'bootJarPath',
  'arthasVersion',
];

/**
 * 配置指纹：把参与判定的字段拼成字符串。
 * 用途是判断「一份探测结果是不是当前这份配置的」——共享缓存按 serverId 取值，不比对指纹，
 * 主机改了以后缓存里还留着旧机器的结果，靠这个指纹把它认出来。
 * @param server - 服务器配置
 * @returns 指纹字符串
 */
export const fingerprintOf = (server: ServerConfig): string =>
  PROBE_IDENTITY_FIELDS.map((field) => `${field}=${String(server[field])}`).join('|');

/**
 * 两份配置之间是否改动了会影响探测结果的字段
 * @param before - 改动前的配置
 * @param after - 改动后的配置
 * @returns 改动会影响探测结果时为 true
 */
export const probeAffectingChanged = (before: ServerConfig, after: ServerConfig): boolean =>
  fingerprintOf(before) !== fingerprintOf(after);

/**
 * 某台服务器上部署了哪些模块：跨项目汇总，形如「DemoProject：demo-order」
 * @param projects - 全部项目配置
 * @param serverId - 服务器 id
 * @returns 部署模块标签；没有绑定任何模块时为空数组
 */
export const deployedModuleLabelsOf = (projects: readonly ProjectConfig[], serverId: string): string[] => {
  const labels: string[] = [];
  for (const project of projects) {
    for (const module of project.modules) {
      if (module.serverIds.includes(serverId)) labels.push(`${project.name}：${module.moduleDir}`);
    }
  }
  return labels;
};

/**
 * 部署模块的展示文案
 * @param labels - deployedModuleLabelsOf 的结果
 * @returns 顿号分隔的模块清单；没有绑定时给一句说明
 */
export const deployedModuleTextOf = (labels: readonly string[]): string =>
  labels.length === 0 ? '未绑定任何模块' : labels.join('、');

/** 引用了某台服务器的模块绑定 */
export interface ModuleBindingRef {
  /** 项目名 */
  readonly projectName: string;
  /** 模块目录 */
  readonly moduleDir: string;
}

/**
 * 哪些模块绑定了这台服务器（删除服务器时要告诉用户会连带清掉哪些绑定）
 * @param projects - 全部项目配置
 * @param serverId - 服务器 id
 * @returns 绑定了它的模块
 */
export const bindingsOfServer = (projects: readonly ProjectConfig[], serverId: string): ModuleBindingRef[] => {
  const refs: ModuleBindingRef[] = [];
  for (const project of projects) {
    for (const module of project.modules) {
      if (module.serverIds.includes(serverId)) {
        refs.push({ projectName: project.name, moduleDir: module.moduleDir });
      }
    }
  }
  return refs;
};

/**
 * 去掉某台服务器在模块绑定里的引用（纯函数，不改入参）
 * @param projects - 全部项目配置
 * @param serverId - 服务器 id
 * @returns 不再引用该服务器的项目列表
 */
export const withoutServerBinding = (projects: readonly ProjectConfig[], serverId: string): ProjectConfig[] =>
  projects.map((project) => ({
    ...project,
    modules: project.modules.map((module) =>
      module.serverIds.includes(serverId)
        ? { ...module, serverIds: module.serverIds.filter((id) => id !== serverId) }
        : module,
    ),
  }));

/**
 * 找同一个连接目标（主机地址、端口、登录用户都相同）的另一条服务器配置
 *
 * 为什么要查：同一个目标存两遍，热更新时会被探测两次，同一个 JVM 出现两个节点，替换被执行两遍。
 * 登录用户也算进去：同一台机器用不同用户各存一条是合理的（Arthas 库装在各自的家目录下、
 * 能 attach 的进程也不同），不该被当成重复。
 * @param servers - 已有服务器配置
 * @param candidate - 待保存的配置
 * @returns 重复的那一条；没有重复时为 null
 */
export const duplicateEndpointOf = (
  servers: readonly ServerConfig[],
  candidate: ServerConfig,
): ServerConfig | null => {
  const host = candidate.host.trim();
  const port = candidate.port;
  const username = candidate.username.trim();
  const found = servers.find(
    (item) =>
      item.id !== candidate.id &&
      item.host.trim() === host &&
      item.port === port &&
      item.username.trim() === username,
  );
  return found ?? null;
};

/**
 * 探测时间：界面上只要时分（「上次探测 10:20」）
 * @param at - 毫秒时间戳
 * @returns HH:MM
 */
export const formatClock = (at: number): string => {
  const date = new Date(at);
  const hours = `${date.getHours()}`.padStart(2, '0');
  const minutes = `${date.getMinutes()}`.padStart(2, '0');
  return `${hours}:${minutes}`;
};
