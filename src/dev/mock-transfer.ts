/**
 * @file 假宿主的产物上传与差异预览（仅开发环境）
 *
 * 从 mock-pipeline.ts 拆出来：这两个步骤各有几十行，合在一起会让那个文件超过 300 行的上限。
 * 对应真实链路的两处：§3.1 第 4 步「上传」（各服务器并行）与第 5 步「差异预览」；
 * 以及 §5.6「生产环境确认框的差异怎么来」。
 */
import type { PrepareRequest, DiffSource } from '../types/run';
import type { ServerConfig } from '../types/config';
import { sleep, type MockOptions } from './mock-config';
import { MOCK_DIFF_SOURCES } from './mock-data';
import { emitLog } from './mock-emitter';

/** diff-error 场景下取差异失败的生产服务器序号（第 2 台，即序号 1） */
const FAILING_PROD_SERVER_INDEX = 1;

/** diff-error 场景返回的错误原因 */
const DIFF_ERROR = 'dump 执行超时：远端 timeout 120 秒内未返回';

/** 上传失败（fail=upload）时的报错文案 */
const UPLOAD_ERROR = '上传失败：远端写入 class 时连接中断';

/** 上传的结果：成功的远端目录与失败的服务器 */
export interface UploadOutcome {
  /** serverId → 远端目录 */
  readonly remoteDirs: Record<string, string>;
  /** 上传失败的服务器（契约 §3.1：失败的记入 failedServers，不阻断整批） */
  readonly failedServers: { serverId: string; error: string }[];
}

/** 两位补零 */
const pad2 = (value: number): string => String(value).padStart(2, '0');

/**
 * 生成上传目录名里的时间戳：yyyyMMddHHmmss
 * @param date - 时间
 * @returns 14 位数字串
 */
const timestampOf = (date: Date): string =>
  `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}` +
  `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;

/**
 * 类全名里的类简名（最后一个小数点之后，内部类的 $ 之前）
 * @param className - 类全名
 * @returns 类简名
 */
export const simpleNameOf = (className: string): string => className.split('.').pop()?.split('$')[0] ?? className;

/**
 * 模拟上传：各服务器并行，远端目录带时间戳；失败的一台记入 failedServers
 * @param buildId - 批次号
 * @param req - 准备请求
 * @param fileCount - 本次上传的 class 文件数
 * @param options - 运行选项（fail=upload 时最后一台失败）
 * @param stepDelay - 每一步的耗时（毫秒）
 * @returns 远端目录与失败的服务器
 */
export const upload = async (
  buildId: string,
  req: PrepareRequest,
  fileCount: number,
  options: MockOptions,
  stepDelay: number,
): Promise<UploadOutcome> => {
  // 目录名以首个类的简名为前缀（与真实链路一致；一次热更多个类时也是这样）
  const dirName = `${simpleNameOf(req.classNames[0] ?? '')}-${timestampOf(new Date())}`;
  const failedServers: { serverId: string; error: string }[] = [];
  const uploads = await Promise.all(
    req.servers.map(async (server) => {
      const dir = `${server.remoteWorkDir}/${dirName}/`;
      emitLog(buildId, 'info', `[${server.name}] 上传 ${fileCount} 个 class 到 ${dir}`);
      await sleep(stepDelay);
      // fail=upload：最后一台服务器上传失败，其余照常成功。失败不阻断整批（契约 §3.1 的 failedServers）
      if (options.failure === 'upload' && server === req.servers[req.servers.length - 1]) {
        emitLog(buildId, 'error', `[${server.name}] ${UPLOAD_ERROR}`);
        failedServers.push({ serverId: server.id, error: UPLOAD_ERROR });
        return null;
      }
      return [server.id, dir] as const;
    }),
  );
  const remoteDirs: Record<string, string> = {};
  for (const item of uploads) {
    if (item !== null) remoteDirs[item[0]] = item[1];
  }
  return { remoteDirs, failedServers };
};

/**
 * previewNodes 里各生产服务器首次出现的序号：diff-error 用它判断「第 2 台生产服务器」
 * @param previewNodes - 需要取差异的节点
 * @param servers - 参与本次热更新的服务器
 * @returns 服务器 id → 出现序号
 */
    const prodServerOrderIn = (
      previewNodes: readonly { serverId: string }[],
      servers: readonly ServerConfig[],
    ): Map<string, number> => {
      const compareIds = new Set(
        servers.filter((server) => server.compareBeforeApply).map((server) => server.id),
      );
      const order = new Map<string, number>();
      for (const node of previewNodes) {
        if (compareIds.has(node.serverId) && !order.has(node.serverId)) order.set(node.serverId, order.size);
      }
      return order;
    };

/**
     * 模拟差异预览：每台开了提交前对比的服务器取第一个选中节点，对每个类各取一次差异，失败不阻断，记入该 DiffSource 的 error
 *
 * 口径按实施约定 §5.6：同一台生产服务器只取第一个选中节点。渲染层（热更新页）也必须按这个口径
 * 传 previewNodes——若把同一台服务器的多个节点都传进来，确认框会把同一台服务器重复展示多份差异，
 * 而且假宿主与真实链路的行为会不一致。
 * @param buildId - 批次号
 * @param req - 准备请求
 * @param options - 运行选项（scenario=diff-error 时第 2 台生产服务器失败）
 * @param stepDelay - 每一步的耗时（毫秒）
 * @returns 各生产服务器、各个类的差异
 */
export const previewDiffs = async (
  buildId: string,
  req: PrepareRequest,
  options: MockOptions,
  stepDelay: number,
): Promise<DiffSource[]> => {
  const order = prodServerOrderIn(req.previewNodes, req.servers);
  const diffs: DiffSource[] = [];
  // 每台生产服务器只取第一个选中节点（§5.6）：同一台服务器出现多次就跳过
  const takenServers = new Set<string>();
  for (const node of req.previewNodes) {
    if (takenServers.has(node.serverId)) continue;
    const server = req.servers.find((item) => item.id === node.serverId);
    const serverName = server?.name ?? node.serverId;
    const isSecondProd =
      options.scenario === 'diff-error' && order.get(node.serverId) === FAILING_PROD_SERVER_INDEX;
    takenServers.add(node.serverId);
    for (const className of req.classNames) {
      await sleep(stepDelay);
      if (isSecondProd) {
        emitLog(buildId, 'error', `[${serverName}] PID ${node.pid} ${className} 取差异：失败：${DIFF_ERROR}`);
        diffs.push({
          className,
          serverId: node.serverId,
          serverName,
          pid: node.pid,
          ok: false,
          error: DIFF_ERROR,
          oldSource: '',
          newSource: '',
        });
        continue;
      }
      emitLog(buildId, 'info', `[${serverName}] PID ${node.pid} ${className} 取差异：两端反编译完成`);
      diffs.push({
        className,
        serverId: node.serverId,
        serverName,
        pid: node.pid,
        ok: true,
        error: null,
        oldSource: MOCK_DIFF_SOURCES.oldSource,
        newSource: MOCK_DIFF_SOURCES.newSource,
      });
    }
  }
  return diffs;
};
