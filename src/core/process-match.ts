/**
 * @file 目标进程的判定（纯函数）：按进程特征筛选、排除 Arthas 自身进程、属主校验、节点专属端口推导
 *
 * 输入是 preload 探测结果里的 ProbeProcess（ps 输出已在 preload 侧解析好），这里只做判定，
 * 不碰 SSH、不解析 ps。热更新页拿到探测结果后调用这里的函数，得到可执行的 TargetProcess。
 */
import type { ProbeProcess } from '../types/probe';
import type { TargetProcess } from '../types/run';

/** 节点专属 telnet 端口：20000 + pid % 45000（模数取 45000 是为了不越过 65535 的端口上限，见 deriveTelnetPort） */
const TELNET_PORT_BASE = 20000;
const TELNET_PORT_MODULUS = 45000;

/**
 * Arthas 自身进程的命令行特征：arthas-boot / arthas-client / arthas-core / arthas-tunnel 的 jar 名，
 * 以及独立反编译入口类 HrDecompile。
 * 它们都是 java 进程，命令行里还带着目标类的名字（-c "sc -d com.x.Y"），很容易被「java.*模块名」这类特征
 * 误匹配成目标节点，所以筛选时先排除。
 */
const ARTHAS_PROCESS = /arthas-(boot|client|core|tunnel)|\bHrDecompile\b/;

/**
 * 命令行是否属于 Arthas 自身进程
 * @param command - 完整命令行
 * @returns 是否属于 Arthas 自身进程
 */
export const isArthasProcess = (command: string): boolean => ARTHAS_PROCESS.test(command);

/**
 * 编译进程特征。特征由用户填写，保存前由 validateModule 拦截；这里兜底，保证非法特征以带说明的
 * 错误暴露出来，而不是在筛选时抛出难懂的 SyntaxError
 * @param pattern - 对完整命令行匹配的正则文本
 * @returns 编译后的正则
 * @throws {Error} 特征不是合法的正则表达式
 */
const compilePattern = (pattern: string): RegExp => {
  try {
    return new RegExp(pattern);
  } catch (err) {
    throw new Error(`进程特征不是合法的正则表达式：${(err as Error).message}`);
  }
};

/**
 * 按进程特征筛选目标进程：对完整命令行做正则匹配，并排除 Arthas 自身进程。
 * 保持输入顺序，不改入参
 * @param processes - 一台服务器上探测到的 java 进程
 * @param pattern - 对完整命令行匹配的正则文本，如 java.*demo-order
 * @returns 匹配到的目标进程
 * @throws {Error} 特征不是合法的正则表达式
 */
export const matchProcesses = (processes: readonly ProbeProcess[], pattern: string): ProbeProcess[] => {
  const regexp = compilePattern(pattern);
  return processes.filter((item) => !isArthasProcess(item.command) && regexp.test(item.command));
};

/**
 * 属主校验：JVM 只允许同一用户 attach，root 除外。登录用户既不是 root、也不是目标进程的属主时拦截
 * @param loginUser - SSH 登录用户（即执行 arthas-boot 的用户，取 ServerConfig.username）
 * @param proc - 目标进程
 * @returns 可以 attach 时返回 null，否则返回给用户看的原因
 */
export const ownerBlockReason = (loginUser: string, proc: ProbeProcess): string | null => {
  if (loginUser === 'root' || proc.user === loginUser) return null;
  return `登录用户 ${loginUser} 既不是 root，也不是进程 ${proc.pid} 的属主 ${proc.user}，无法 attach`;
};

/**
 * 节点专属 telnet 端口：20000 + pid % 45000。
 * 同一节点每次都得到同一个端口，arthas-boot 发现目标进程已在该端口监听就会跳过 attach 直接连接。
 *
 * 模数是 45000 而不是方案 §2.1 写的 50000：50000 会让 pid % 50000 ≥ 45536 时越过 65535 的端口上限
 * （20000 + 49999 = 69999，约 8.9% 的进程号会拿到非法端口，arthas-boot 会直接失败）。
 * 45000 让端口落在 20000..64999，全部合法。方案文档已就此加修订注记。
 * @param pid - 目标进程号
 * @returns telnet 端口
 */
export const deriveTelnetPort = (pid: number): number => TELNET_PORT_BASE + (pid % TELNET_PORT_MODULUS);

/**
 * 把探测到的进程转成执行阶段用的目标节点（补上所属服务器与专属端口）
 * @param serverId - 进程所在的服务器 id
 * @param serverName - 进程所在的服务器名称：台账要显示是哪台机器，服务器被删除后也得看得出
 * @param proc - 探测到的进程
 * @returns 目标节点
 */
export const toTargetProcess = (serverId: string, serverName: string, proc: ProbeProcess): TargetProcess => ({
  serverId,
  serverName,
  pid: proc.pid,
  user: proc.user,
  command: proc.command,
  startedAt: proc.startedAt,
  telnetPort: deriveTelnetPort(proc.pid),
});
