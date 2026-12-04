/**
 * @file 配置与台账的持久化（ztools.dbStorage，每种实体一个 key，含运行时边界解析）
 *
 * 四个 key：hr:servers / hr:projects / hr:ledger / hr:last（上次选择的 .java 路径列表）。
 * 写入时显式 JSON 序列化；读取时兼容两种落库形态——JSON 字符串（本插件写入）与已反序列化的值
 * （宿主自动序列化 / 旧数据）。
 *
 * parse* 都是纯函数：不改入参、不碰全局状态。脏字段回退默认值，缺 id 的条目直接丢弃
 * （模块绑定、台账都靠 id 关联，没有 id 的条目无法被引用），保证落库脏数据不致崩溃。
 * 只有 load* / save* 接触 window.utools。
 */
import type { ServerConfig, ProjectConfig, ModuleBinding, LedgerRecord, AuthType, CompileMode } from '../types/config';
import { SERVER_DEFAULTS, DEFAULT_MVN_ARGS } from '../types/config';
import type { LedgerDiff, LedgerDiffLine } from '../types/diff';
import type { NodeResult, TargetProcess, RunStatus } from '../types/run';

/** dbStorage 存储 key */
export const STORAGE_KEYS = Object.freeze({
  servers: 'hr:servers',
  projects: 'hr:projects',
  ledger: 'hr:ledger',
  last: 'hr:last',
});

const AUTH_TYPES: readonly AuthType[] = ['password', 'privateKey'];
const COMPILE_MODES: readonly CompileMode[] = ['fast', 'maven'];
const RUN_STATUSES: readonly RunStatus[] = ['pending', 'running', 'ok', 'failed', 'skipped'];

// ---- 值读取助手：字段缺失 / 类型不符时回退 ----

/** 非空字符串才算有效 id */
const asId = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** 取出带有效 id 的对象 */
const withId = (raw: unknown): { id: string; record: Record<string, unknown> } | null => {
  const record = asRecord(raw);
  if (record === null) return null;
  const id = asId(record.id);
  return id === null ? null : { id, record };
};

const asString = (value: unknown, fallback: string): string => (typeof value === 'string' ? value : fallback);

/** 字符串或 null；其它类型一律归一为 null */
const asStringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** 字符串数组：不是字符串的元素丢弃，不是数组视为空 */
const asStringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item: unknown): item is string => typeof item === 'string') : [];

/** 闭区间 [min, max] 内的整数才算有效，否则回退 */
const asInt = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

/** 非负有限数才算有效，否则回退 */
const asNonNegative = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;

const asBool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);

const asEnum = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;

/** 把数组的每一项交给 parseOne，解析不出来（返回 null）的丢弃；不是数组视为空 */
const parseList = <T>(value: unknown, parseOne: (item: unknown) => T | null): T[] =>
  Array.isArray(value)
    ? value.flatMap((item: unknown): T[] => {
        const parsed = parseOne(item);
        return parsed === null ? [] : [parsed];
      })
    : [];

// ---- 各实体的解析 ----

const parseServer = (raw: unknown): ServerConfig | null => {
  const item = withId(raw);
  if (item === null) return null;
  const { id, record } = item;
  return {
    id,
    name: asString(record.name, SERVER_DEFAULTS.name),
    host: asString(record.host, SERVER_DEFAULTS.host),
    port: asInt(record.port, 1, 65535, SERVER_DEFAULTS.port),
    username: asString(record.username, SERVER_DEFAULTS.username),
    startText: asString(record.startText, SERVER_DEFAULTS.startText),
    authType: asEnum<AuthType>(record.authType, AUTH_TYPES, SERVER_DEFAULTS.authType),
    password: asString(record.password, SERVER_DEFAULTS.password),
    privateKeyPath: asString(record.privateKeyPath, SERVER_DEFAULTS.privateKeyPath),
    passphrase: asString(record.passphrase, SERVER_DEFAULTS.passphrase),
    env: asString(record.env, SERVER_DEFAULTS.env),
    // 老配置没有这一项：环境是 prod 的服务器自动按「提交前对比」处理，行为与升级前一致
    compareBeforeApply: asBool(
      record.compareBeforeApply,
      record.env === 'prod',
    ),
    javaPath: asString(record.javaPath, SERVER_DEFAULTS.javaPath),
    bootJarPath: asString(record.bootJarPath, SERVER_DEFAULTS.bootJarPath),
    updateBootJar: asBool(record.updateBootJar, SERVER_DEFAULTS.updateBootJar),
    arthasVersion: asString(record.arthasVersion, SERVER_DEFAULTS.arthasVersion),
    remoteWorkDir: asString(record.remoteWorkDir, SERVER_DEFAULTS.remoteWorkDir),
  };
};

const parseModule = (raw: unknown): ModuleBinding | null => {
  const item = withId(raw);
  if (item === null) return null;
  const { id, record } = item;
  return {
    id,
    moduleDir: asString(record.moduleDir, ''),
    processPattern: asString(record.processPattern, ''),
    serverIds: asStringList(record.serverIds),
  };
};

const parseProject = (raw: unknown): ProjectConfig | null => {
  const item = withId(raw);
  if (item === null) return null;
  const { id, record } = item;
  return {
    id,
    name: asString(record.name, ''),
    rootPath: asString(record.rootPath, ''),
    mvnPath: asString(record.mvnPath, ''),
    javaHome: asString(record.javaHome, ''),
    // 空数组是用户合法的选择（不带参数）；字段缺失或类型不对才回到默认参数
    mvnArgs: Array.isArray(record.mvnArgs) ? asStringList(record.mvnArgs) : [...DEFAULT_MVN_ARGS],
    compileMode: asEnum<CompileMode>(record.compileMode, COMPILE_MODES, 'fast'),
    modules: parseList(record.modules, parseModule),
  };
};

const parseTargetProcess = (raw: unknown): TargetProcess | null => {
  const record = asRecord(raw);
  const serverId = record === null ? null : asId(record.serverId);
  const pid = record === null ? 0 : asInt(record.pid, 1, Number.MAX_SAFE_INTEGER, 0);
  if (record === null || serverId === null || pid === 0) return null;
  return {
    serverId,
    // 服务器名称：老数据没有这个字段时退回 id，至少还能认出是哪台
    serverName: asString(record.serverName, serverId),
    pid,
    user: asString(record.user, ''),
    command: asString(record.command, ''),
    startedAt: asString(record.startedAt, ''),
    // 端口：0 表示未知（老数据里越界的端口会归到这里，不是静默丢失，是有含义的「不可用」）
    telnetPort: asInt(record.telnetPort, 1, 65535, 0),
  };
};

const parseNodeResult = (raw: unknown): NodeResult | null => {
  const record = asRecord(raw);
  if (record === null) return null;
  const targetProcess = parseTargetProcess(record.process);
  if (targetProcess === null) return null;
  return {
    process: targetProcess,
    // 状态认不出来时按失败处理：脏数据不能被当成成功
    status: asEnum<RunStatus>(record.status, RUN_STATUSES, 'failed'),
    classLoaderHash: asStringOrNull(record.classLoaderHash),
    message: asString(record.message, ''),
  };
};

/** 差异行的类型：上下文行、新增行、删除行 */
const DIFF_LINE_CHANGES: readonly LedgerDiffLine['change'][] = ['context', 'add', 'del'];

const parseLedgerDiffLine = (raw: unknown): LedgerDiffLine | null => {
  const record = asRecord(raw);
  if (record === null) return null;
  return {
    // 认不出来的行类型按上下文行处理：显示成一行原文总比丢掉强
    change: asEnum<LedgerDiffLine['change']>(record.change, DIFF_LINE_CHANGES, 'context'),
    lineNumber: asInt(record.lineNumber, 0, Number.MAX_SAFE_INTEGER, 0),
    text: asString(record.text, ''),
  };
};

const parseLedgerDiff = (raw: unknown): LedgerDiff | null => {
  const record = asRecord(raw);
  if (record === null) return null;
  const serverId = asId(record.serverId);
  const className = asString(record.className, '');
  // 没有服务器 id 或类名的差异条目没法归类，丢掉
  if (serverId === null || className === '') return null;
  return {
    className,
    serverId,
    serverName: asString(record.serverName, serverId),
    pid: asInt(record.pid, 1, Number.MAX_SAFE_INTEGER, 0),
    error: asStringOrNull(record.error),
    lines: parseList(record.lines, parseLedgerDiffLine),
  };
};

const parseLedgerRecord = (raw: unknown): LedgerRecord | null => {
  const item = withId(raw);
  if (item === null) return null;
  const { id, record } = item;
  const classNames = asStringList(record.classNames);
  return {
    id,
    at: asNonNegative(record.at, 0),
    projectId: asString(record.projectId, ''),
    projectName: asString(record.projectName, ''),
    moduleDir: asString(record.moduleDir, ''),
    // 旧记录只有一个 className：迁进列表，台账照常显示
    classNames: classNames.length > 0 ? classNames : asStringList([record.className]),
    classFiles: asStringList(record.classFiles),
    nodes: parseList(record.nodes, parseNodeResult),
    durationMs: asNonNegative(record.durationMs, 0),
    released: asBool(record.released, false),
    // 旧记录没有差异这一项：空数组，界面上显示「没有记录差异」
    diffs: parseList(record.diffs, parseLedgerDiff),
  };
};

/** 把 unknown（已反序列化的落库值）解析为服务器配置列表；非数组或全非法时为空数组 */
export const parseServers = (raw: unknown): ServerConfig[] => parseList(raw, parseServer);

/** 把 unknown 解析为项目配置列表 */
export const parseProjects = (raw: unknown): ProjectConfig[] => parseList(raw, parseProject);

/** 把 unknown 解析为台账列表；结构不合法的节点条目被丢弃，所在记录保留 */
export const parseLedger = (raw: unknown): LedgerRecord[] => parseList(raw, parseLedgerRecord);

/** 把 unknown 解析为单个路径；不是字符串视为没有 */
export const parseLastFile = (raw: unknown): string => (typeof raw === 'string' ? raw : '');

/**
 * 把 unknown（已反序列化的落库值）解析为上次选择的路径列表
 * 新版本存的是路径数组；旧版本只存了一个路径，按单文件处理
 * @param raw - 已反序列化的落库值
 * @returns 路径列表；没有时为空数组
 */
export const parseLastFiles = (raw: unknown): string[] => {
  if (Array.isArray(raw)) return asStringList(raw);
  const single = parseLastFile(raw);
  return single === '' ? [] : [single];
};

// ---- 读写 window.utools.dbStorage ----

/**
 * 把 dbStorage 的原始值还原成 JSON 值：字符串按 JSON 解析（本插件写入的形态），
 * 其它类型说明宿主已经反序列化过，原样返回；解析失败返回 null，等价于没有数据
 */
const decode = (raw: unknown): unknown => {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

const loadRaw = (key: string): unknown => window.utools?.dbStorage.getItem(key);

/** 显式 JSON 序列化后落库，不依赖宿主的自动序列化行为 */
const storeJson = (key: string, value: unknown): void => {
  window.utools?.dbStorage.setItem(key, JSON.stringify(value));
};

/** 读取全部服务器配置（宿主不可用或无数据时为空数组） */
export const loadServers = (): ServerConfig[] => parseServers(decode(loadRaw(STORAGE_KEYS.servers)));

/** 读取全部项目配置 */
export const loadProjects = (): ProjectConfig[] => parseProjects(decode(loadRaw(STORAGE_KEYS.projects)));

/** 读取全部台账记录 */
export const loadLedger = (): LedgerRecord[] => parseLedger(decode(loadRaw(STORAGE_KEYS.ledger)));

/**
 * 读取上次选择的 .java 路径列表（没有时为空数组）
 * 本插件存的是 JSON：新版本是路径数组，旧版本是一个路径的 JSON 字符串；也兼容直接存了裸路径的形态——
 * JSON 解析不出来时把原文当作路径
 */
export const loadLastFiles = (): string[] => {
  const raw = loadRaw(STORAGE_KEYS.last);
  const decoded = decode(raw);
  return parseLastFiles(decoded ?? raw);
};

/** 保存全部服务器配置 */
export const saveServers = (servers: readonly ServerConfig[]): void => storeJson(STORAGE_KEYS.servers, servers);

/** 保存全部项目配置 */
export const saveProjects = (projects: readonly ProjectConfig[]): void => storeJson(STORAGE_KEYS.projects, projects);

/** 保存全部台账记录 */
export const saveLedger = (ledger: readonly LedgerRecord[]): void => storeJson(STORAGE_KEYS.ledger, ledger);

/** 保存上次选择的 .java 路径列表（传空数组表示清除） */
export const saveLastFiles = (paths: readonly string[]): void => storeJson(STORAGE_KEYS.last, [...paths]);
