/**
 * @file 假宿主的热更新链路（仅开发环境）：prepare / execute / cancelRun
 *
 * 行为按实施约定 §3.1 与 §6 模拟真实链路，每一步都推送与真实链路同形的事件：
 * - prepare：编译 → 收集产物 → 上传 → 差异预览，逐步推 hr:log，任一步被打断则以 reject 报错；
 * - execute：节点串行，每个节点开始（running）与结束（ok / failed）各推一次 hr:node，失败即停，
 *   其余节点置为 skipped 并各推一次；
 * - cancelRun：编译、上传、取差异期间取消则 prepare 报「已取消」（做完当前这一步再停）；节点循环中取消则当前节点做完即停。
 * 场景（实施约定 §6）：
 * - fail：每次 execute 的第 4 个节点 retransform 失败。「重试未完成节点」时只剩 2 个节点，会全部成功，
 *   可以走查「失败 → 重试 → 成功」整条链路；
 * - diff-error：差异预览对第 2 台生产服务器返回错误；
 * - slow：每一步放大到 2 秒以上，用于观察执行中状态。
 * 这是模拟宿主的副作用层：耗时、事件、批次登记都在这里，不写成纯函数。
 */
import type {
  PrepareRequest,
  PrepareResult,
  ExecuteResult,
  TargetProcess,
  NodeResult,
  ClassFileInfo,
  RunStatus,
} from '../types/run';
import { sleep, stepDelayOf, type MockOptions } from './mock-config';
import { RETRANSFORM_ERROR, classFileNamesOf } from './mock-data';
import { emitLog, emitNode } from './mock-emitter';
import { classLoaderHashOf } from './mock-processes';
import { previewDiffs, simpleNameOf, upload } from './mock-transfer';

/** fail 场景下出错的节点在 targets 里的下标（第 4 个） */
/**
 * fail 场景下失败的是哪个节点：按进程号而不是按 targets 的下标。
 * 渲染层怎么排序服务器、怎么勾选节点都可能变，按下标会让「失败即停」演示到的对象对不上；
 * 按 PID 固定下来，谁来跑都是同一个节点失败。
 */
const FAILING_NODE_PID = 8902;

/** 编译产物的 class 主版本号：项目用 JDK 8 编译 */
const CLASS_MAJOR_VERSION = 52;

/** 编译失败（fail=compile）时的报错文案 */
const COMPILE_ERROR = '编译失败：[ERROR] Failed to execute goal maven-compiler-plugin:compile (default-compile) on project demo-order';

/** 取消时 prepare 报错的信息 */
export const CANCELLED_MESSAGE = '已取消';

/** 一次热更新在假宿主里的登记：execute 凭 buildId 取用 */
interface RunRecord {
  /** 是否已请求中止 */
  cancelled: boolean;
  /** 本批次要热更的类全名 */
  readonly classNames: readonly string[];
  /** 本批次上传的 class 文件数：retransform 成功输出里的 size 必须等于它 */
  readonly classFileCount: number;
  /** 服务器 id → 名称，日志前缀用 */
  readonly serverNames: ReadonlyMap<string, string>;
  /** 上传失败的服务器 id：execute 只处理上传成功的服务器上的节点（实施约定 §3.1） */
  readonly failedServerIds: ReadonlySet<string>;
}

/** 假宿主的热更新链路能力 */
export interface MockPipeline {
  prepare(req: PrepareRequest): Promise<PrepareResult>;
  execute(buildId: string, targets: TargetProcess[]): Promise<ExecuteResult>;
  cancelRun(buildId: string): void;
}

/**
 * 编译产物：每个类在 target/classes 下的主 class 与内部类（大小为示意值），带上它属于哪个类
 * @param req - 准备请求
 * @returns class 文件列表
 */
const collectClassFiles = (req: PrepareRequest): ClassFileInfo[] =>
  req.classNames.flatMap((className) => {
    const simpleName = simpleNameOf(className);
    const packageDir = className.split('.').slice(0, -1).join('/');
    const classesDir = `${req.project.rootPath}/${req.module.moduleDir}/target/classes`;
    return classFileNamesOf(simpleName).map((name, index) => ({
      className,
      name,
      path: `${classesDir}/${packageDir}/${name}`,
      size: 4821 + index * 617,
    }));
  });

/**
 * 节点结果
 * @param target - 目标节点
 * @param status - 状态
 * @param message - 失败原因或 Arthas 输出
 * @returns 节点结果；成功时带上该服务器的 classLoaderHash
 */
const nodeResultOf = (target: TargetProcess, status: RunStatus, message: string): NodeResult => ({
  process: { ...target },
  status,
  classLoaderHash: status === 'ok' ? classLoaderHashOf(target.serverId) : null,
  message,
});

/** 日志前缀里的服务器名：登记表里查不到（界面新增的服务器）时退回 id */
const serverLabelOf = (record: RunRecord, serverId: string): string =>
  record.serverNames.get(serverId) ?? serverId;

/**
 * 创建假宿主的热更新链路
 * @param options - 运行选项（场景决定在哪一步出问题）
 * @returns 与 window.services 同形的三个能力
 */
export const createMockPipeline = (options: MockOptions): MockPipeline => {
  const stepDelay = stepDelayOf(options);
  const runs = new Map<string, RunRecord>();

  /** 模拟编译：逐行推送 mvn 输出；期间被取消则结束并以 reject 报错 */
  const compile = async (buildId: string, req: PrepareRequest, record: RunRecord): Promise<void> => {
    const lines = [
      `编译 ${req.module.moduleDir}：${req.project.mvnPath} ${req.project.mvnArgs.join(' ')} compile`,
      '[INFO] Scanning for projects...',
      `[INFO] Compiling 1 source file to ${req.project.rootPath}/${req.module.moduleDir}/target/classes`,
      '[INFO] BUILD SUCCESS',
    ];
    for (const line of lines) {
      emitLog(buildId, 'info', line);
      await sleep(stepDelay / lines.length);
      if (record.cancelled) throw new Error(CANCELLED_MESSAGE);
    }
    emitLog(buildId, 'ok', `编译 ${req.module.moduleDir}：完成`);
  };

  /** 模拟上传：各服务器并行，远端目录带时间戳（实现见 mock-transfer.ts） */
  /**
   * 模拟单个节点的替换：sc -d 取 hash，再 retransform
   * @param buildId - 批次号
   * @param record - 批次登记
   * @param target - 目标节点
   * @param index - 节点在本次 execute 里的下标
   * @returns 节点的最终结果（ok 或 failed）
   */
  const runNode = async (
    buildId: string,
    record: RunRecord,
    target: TargetProcess,
  ): Promise<NodeResult> => {
    const label = `[${serverLabelOf(record, target.serverId)}] PID ${target.pid} `;
    const hash = classLoaderHashOf(target.serverId);
    await sleep(stepDelay);
    // 一次热更多个类时逐类取 hash（与真实链路同形：每个类一条 sc -d 的日志）
    for (const className of record.classNames) {
      emitLog(buildId, 'info', `${label} ${className} sc -d → classLoaderHash ${hash}`);
    }
    await sleep(stepDelay);
    if (options.scenario === 'fail' && target.pid === FAILING_NODE_PID) {
      emitLog(buildId, 'error', `${label} ${RETRANSFORM_ERROR}`);
      return nodeResultOf(target, 'failed', RETRANSFORM_ERROR);
    }
    const success = `retransform success, size: ${record.classFileCount}, classes:`;
    emitLog(buildId, 'ok', `${label} ${success}`);
    return nodeResultOf(target, 'ok', success);
  };

  const prepare = async (req: PrepareRequest): Promise<PrepareResult> => {
    // 批次号由渲染层生成并传入（契约 §3 的 PrepareRequest.buildId）：渲染层在调用之前就知道它，
    // 才能订阅日志、归属节点结果、随时 cancelRun
    const buildId = req.buildId;
    // 先用一个只有取消标志的登记占位：编译期间 cancelRun 也要能找到本批次
    const compiling: RunRecord = {
      cancelled: false,
      classNames: req.classNames,
      classFileCount: 0,
      serverNames: new Map(),
      failedServerIds: new Set(),
    };
    runs.set(buildId, compiling);
    try {
      await compile(buildId, req, compiling);
      // fail=compile：编译失败，prepare 以 reject 报错（契约 §3.1：非零退出 → 编译失败）
      if (options.failure === 'compile') {
        emitLog(buildId, 'error', COMPILE_ERROR);
        throw new Error(COMPILE_ERROR);
      }
      const classFiles = collectClassFiles(req);
      const { remoteDirs, failedServers } = await upload(buildId, req, classFiles.length, options, stepDelay);
      // 与真实链路一致：上传做完就停，不进入取差异（上传没法中途打断，做完这一步再停）
      if (compiling.cancelled) throw new Error(CANCELLED_MESSAGE);
      const record: RunRecord = {
        cancelled: compiling.cancelled,
        classNames: req.classNames,
        classFileCount: classFiles.length,
        serverNames: new Map(req.servers.map((server) => [server.id, server.name])),
        // 上传失败的服务器记进批次登记：execute 要跳过它们（契约 §3.1）
        failedServerIds: new Set(failedServers.map((item) => item.serverId)),
      };
      runs.set(buildId, record);
      emitLog(
        buildId,
        'info',
        `${req.classNames.length} 个类共 ${classFiles.length} 个 class，主版本号 ${CLASS_MAJOR_VERSION}，不高于目标 JVM 1.8`,
      );
      const diffs = await previewDiffs(buildId, req, options, stepDelay);
      // 取差异做完也停：不把一个已取消的批次交还给渲染层去确认、去替换
      if (record.cancelled) throw new Error(CANCELLED_MESSAGE);
      return {
        buildId,
        classFiles,
        majorVersion: CLASS_MAJOR_VERSION,
        remoteDirs,
        failedServers,
        diffs,
      };
    } catch (err) {
      // 没准备成功的批次不留登记：之后若有人拿它调 execute，会得到「未知的批次号」
      runs.delete(buildId);
      throw err;
    }
  };

  const execute = async (buildId: string, targets: TargetProcess[]): Promise<ExecuteResult> => {
    const record = runs.get(buildId);
    if (record === undefined) throw new Error(`未知的批次号：${buildId}`);
    const nodes: NodeResult[] = [];
    let stopped = false;
    try {
      for (const target of targets) {
        // 上传失败的服务器不执行（契约 §3.1：execute 只处理上传成功的服务器上的节点）
        if (record.failedServerIds.has(target.serverId)) {
          const skipped = nodeResultOf(target, 'skipped', '');
          nodes.push(skipped);
          emitNode(buildId, skipped);
          continue;
        }
        if (stopped || record.cancelled) {
          const skipped = nodeResultOf(target, 'skipped', '');
          nodes.push(skipped);
          emitNode(buildId, skipped);
          continue;
        }
        emitNode(buildId, nodeResultOf(target, 'running', ''));
        const outcome = await runNode(buildId, record, target);
        nodes.push(outcome);
        emitNode(buildId, outcome);
        if (outcome.status === 'failed') stopped = true;
      }
      return { nodes, cancelled: record.cancelled };
    } finally {
      // 契约 §3.1：execute 结束后清除批次登记。同一批次号不能再次 execute，
      // 「重试未完成节点」要重新走一遍 prepare（与真实链路一致）
      runs.delete(buildId);
    }
  };

  const cancelRun = (buildId: string): void => {
    const record = runs.get(buildId);
    if (record !== undefined) record.cancelled = true;
  };

  return { prepare, execute, cancelRun };
};
