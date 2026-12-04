/**
 * @file 热更新执行前的检查与取数（纯函数）：目标 JVM 版本、拦截原因、涉及的服务器、要取差异的节点
 *
 * 从 components/hot/hot-rules.ts 拆出来：那个文件是热更新页的类型与基础规则，执行前这一组检查自成一段。
 * 这里全是「不改入参、不碰全局状态」的纯函数；调用方是 useHotRun.execute.ts。
 */
import type { ProjectConfig, ServerConfig } from '../../types/config';
import type { TargetProcess } from '../../types/run';
import type { HotNode, ServerProbe } from '../../components/hot/hot-rules';
import { ownerBlockReason } from '../../core/process-match';
import { effectiveUserOf } from '../../core/server-identity';
import { javaMajorOfJdkHome, parseJavaMajorVersion } from '../../core/java-version';

/**
 * 目标 JVM 的主版本号：取所选节点所在服务器的最小值
 *
 * class 必须兼容所有目标 JVM，所以约束来自版本最老的那台，不能取最大值。
 * 任何一台选中服务器取不到版本号都返回 null：不能把未知版本排除在约束之外，
 * 否则可能把高版本 class 推给一台更老的 JVM。
 * @param selected - 勾选的节点
 * @param probes - 各服务器的探测结果
 * @returns 主版本号；任一选中服务器探测不到时为 null
 */
export const targetJavaMajorOf = (
  selected: readonly HotNode[],
  probes: readonly ServerProbe[],
): number | null => {
  const majors: number[] = [];
  for (const node of selected) {
    const probe = probes.find((item) => item.serverId === node.target.serverId);
    const major = parseJavaMajorVersion(probe?.env?.javaVersion ?? null);
    if (major === null) return null;
    majors.push(major);
  }
  return majors.length === 0 ? null : Math.min(...majors);
};

/**
 * 执行前的三道拦截：服务器上没有 Arthas 版本、登录用户既不是 root 也不是进程属主、
 * 编译用的 JDK 比目标 JVM 新（class 主版本号会高于目标 JVM）
 * @param selected - 勾选的节点
 * @param probes - 各服务器的探测结果
 * @param servers - 全部服务器
 * @param project - 识别出的项目
 * @returns 拦截原因；没有问题时为 null
 */
export const preflightReasonOf = (
  selected: readonly HotNode[],
  probes: readonly ServerProbe[],
  servers: readonly ServerConfig[],
  project: ProjectConfig | null,
): string | null => {
  if (selected.length === 0) return '没有勾选任何节点';
  for (const node of selected) {
    const server = servers.find((item) => item.id === node.target.serverId);
    if (server === undefined) continue;
    const probe = probes.find((item) => item.serverId === server.id);
    if (probe === undefined || probe.status !== 'ok' || probe.env === null) continue;
    if (!probe.env.bootJarExists) {
      return `${server.name} 上没有 arthas-boot.jar，请到「服务器」页检查 boot jar 路径后再执行`;
    }
    if (probe.env.arthasVersions.length === 0) {
      return `${server.name} 上没有安装 Arthas（登录用户 ~/.arthas/lib 下没有任何版本），请到「Arthas」页安装后再执行`;
    }
    const reason = ownerBlockReason(effectiveUserOf(server.username, server.startText), {
      pid: node.target.pid,
      user: node.target.user,
      command: node.target.command,
      startedAt: node.target.startedAt,
    });
    if (reason !== null) return reason;
  }
  const target = targetJavaMajorOf(selected, probes);
  if (target === null) {
    return '无法确定目标 JVM 的 Java 版本，请重新探测并检查服务器 java -version 后再执行';
  }
  if (project !== null) {
    const jdkMajor = javaMajorOfJdkHome(project.javaHome);
    if (jdkMajor !== null && jdkMajor > target) {
      return `项目用的 JDK 是 Java ${jdkMajor}，目标节点是 Java ${target}：编译产物的 class 主版本号会高于目标 JVM，执行会被拒绝。请把项目的 JAVA_HOME 换成 JDK ${target} 或更低`;
    }
  }
  return null;
};

/**
 * 参与本次热更新的服务器：按勾选的节点去重
 * @param selected - 勾选的节点
 * @param servers - 全部服务器
 * @returns 服务器列表
 */
export const uniqueServersOf = (
  selected: readonly HotNode[],
  servers: readonly ServerConfig[],
): ServerConfig[] => {
  const ids = new Set(selected.map((node) => node.target.serverId));
  return servers.filter((server) => ids.has(server.id));
};

/**
 * 需要取差异的节点：每台「开了提交前对比」的服务器的第一个选中节点
 *
 * 原来是「每台生产服务器的第一个选中节点」（按环境判断），现在由服务器配置里的
 * `compareBeforeApply` 决定 —— 动这台机器之前要不要先看一眼差异、确认了再动手。
 * @param selected - 勾选的节点
 * @param servers - 全部服务器
 * @returns 取差异用的节点
 */
export const previewNodesOf = (
  selected: readonly HotNode[],
  servers: readonly ServerConfig[],
): TargetProcess[] => {
  const compareIds = new Set(
    servers.filter((server) => server.compareBeforeApply).map((server) => server.id),
  );
  const taken = new Set<string>();
  const result: TargetProcess[] = [];
  for (const node of selected) {
    if (!compareIds.has(node.target.serverId)) continue;
    if (taken.has(node.target.serverId)) continue;
    taken.add(node.target.serverId);
    result.push(node.target);
  }
  return result;
};

/**
 * 「代码差异」要取差异的节点：每台服务器的第一个选中节点，不限是否开了提交前对比。
 *
 * 与 previewNodesOf 的区别：那一个只取开了「提交前对比」的服务器（热更时的自动对比）；
 * 这一个取全部勾选的服务器 —— 「代码差异」是显式的预览动作，在测试服务器上看一眼
 * 「本地编译结果 vs 服务器上正在跑的版本」同样有用。
 * @param selected - 勾选的节点
 * @returns 取差异用的节点
 */
export const diffPreviewNodesOf = (selected: readonly HotNode[]): TargetProcess[] => {
  const taken = new Set<string>();
  const result: TargetProcess[] = [];
  for (const node of selected) {
    if (taken.has(node.target.serverId)) continue;
    taken.add(node.target.serverId);
    result.push(node.target);
  }
  return result;
};
