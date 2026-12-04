/**
 * @file dbStorage 落库值的解析与读写测试（运行时边界防御）
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  STORAGE_KEYS,
  parseServers,
  parseProjects,
  parseLedger,
  parseLastFile,
  parseLastFiles,
  loadServers,
  loadProjects,
  loadLedger,
  loadLastFiles,
  saveServers,
  saveProjects,
  saveLedger,
  saveLastFiles,
} from '../../src/core/storage';
import { DEFAULT_MVN_ARGS } from '../../src/types/config';
import { makeLedgerRecord, makeModule, makeNodeResult, makeProject, makeServer, makeTargetProcess, installDbStorageMock } from '../helpers';

describe('parseServers', () => {
  it('非数组输入返回空数组', () => {
    expect(parseServers(null)).toEqual([]);
    expect(parseServers(undefined)).toEqual([]);
    expect(parseServers('not-array')).toEqual([]);
    expect(parseServers({})).toEqual([]);
  });

  it('缺 id 或 id 非字符串的条目被丢弃', () => {
    const server = makeServer({});
    expect(parseServers([{ ...server, id: '' }, { ...server, id: 123 }, server])).toEqual([server]);
  });

  it('字段类型不符或越界时回退默认值', () => {
    const parsed = parseServers([{ ...makeServer({}), port: '22', authType: 'token', env: 1, remoteWorkDir: 42 }]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].port).toBe(22);
    expect(parsed[0].authType).toBe('password');
    expect(parsed[0].env).toBe('');
    expect(parsed[0].remoteWorkDir).toBe('/tmp/hotdeploy');
    expect(parseServers([{ ...makeServer({}), port: 99999 }])[0].port).toBe(22);
    expect(parseServers([{ ...makeServer({}), port: 0 }])[0].port).toBe(22);
    expect(parseServers([{ ...makeServer({}), port: 22.5 }])[0].port).toBe(22);
  });

  it('「提交前对比」开关：缺省是关的，类型不对也回退成关', () => {
    expect(parseServers([{ ...makeServer({}) }])[0].compareBeforeApply).toBe(false);
    expect(parseServers([{ ...makeServer({}), compareBeforeApply: 'yes' }])[0].compareBeforeApply).toBe(false);
    expect(parseServers([{ ...makeServer({}), compareBeforeApply: true }])[0].compareBeforeApply).toBe(true);
  });

  it('升级前的配置（没有这一项、环境是 prod）自动按「提交前对比」处理，行为与升级前一致', () => {
    const legacy = { ...makeServer({}), env: 'prod' };
    delete (legacy as { compareBeforeApply?: boolean }).compareBeforeApply;
    expect(parseServers([legacy])[0].compareBeforeApply).toBe(true);
    // 环境不是 prod 的老配置不受影响
    const legacyTest = { ...makeServer({}), env: 'test' };
    delete (legacyTest as { compareBeforeApply?: boolean }).compareBeforeApply;
    expect(parseServers([legacyTest])[0].compareBeforeApply).toBe(false);
  });

  it('null / 非对象条目被跳过', () => {
    const server = makeServer({});
    expect(parseServers([null, 42, 'x', server])).toEqual([server]);
  });

  it('「一并更新 boot jar」开关：缺省是关的，类型不对也回退成关', () => {
    expect(parseServers([{ ...makeServer({}) }])[0].updateBootJar).toBe(false);
    expect(parseServers([{ ...makeServer({}), updateBootJar: 'yes' }])[0].updateBootJar).toBe(false);
    expect(parseServers([{ ...makeServer({}), updateBootJar: true }])[0].updateBootJar).toBe(true);
  });

  it('完整合法数据原样往返', () => {
    const servers = [
      makeServer({}),
      makeServer({ id: 'another', name: 'B', authType: 'privateKey', password: '', env: '生产', arthasVersion: '3.7.3' }),
    ];
    expect(parseServers(JSON.parse(JSON.stringify(servers)))).toEqual(servers);
  });
});

describe('parseProjects', () => {
  it('非数组输入返回空数组；缺 id 的条目被丢弃', () => {
    expect(parseProjects('x')).toEqual([]);
    const project = makeProject({});
    expect(parseProjects([{ ...project, id: '' }, project])).toEqual([project]);
  });

  it('模块绑定：缺 id 丢弃、字段类型不符回退、缺失 / 非法回空数组', () => {
    // 脏数据写在普通对象字面量里，直接交给接受 unknown 的 parseProjects，不需要任何类型转换
    const noId = parseProjects([{ ...makeProject({}), modules: [{ moduleDir: 'no-id' }, null, 'x'] }]);
    expect(noId[0].modules).toEqual([]);
    const dirtyFields = parseProjects([
      { ...makeProject({}), modules: [{ id: 'm1', moduleDir: 42, processPattern: 'java.*x', serverIds: ['s1', 7, null] }] },
    ]);
    expect(dirtyFields[0].modules).toEqual([{ id: 'm1', moduleDir: '', processPattern: 'java.*x', serverIds: ['s1'] }]);
    expect(parseProjects([{ ...makeProject({}), modules: 'oops' }])[0].modules).toEqual([]);
  });

  it('mvnArgs：空数组保留；缺失或不是数组回默认参数；非字符串元素丢弃', () => {
    const mvnArgsOf = (raw: unknown): string[] => parseProjects([{ ...makeProject({}), mvnArgs: raw }])[0].mvnArgs;
    expect(mvnArgsOf([])).toEqual([]);
    expect(mvnArgsOf(undefined)).toEqual([...DEFAULT_MVN_ARGS]);
    expect(mvnArgsOf('oops')).toEqual([...DEFAULT_MVN_ARGS]);
    expect(mvnArgsOf(['-o', 3, null, '-q'])).toEqual(['-o', '-q']);
  });

  it('完整合法数据原样往返', () => {
    const projects = [makeProject({}), makeProject({ id: 'p2', name: 'B', mvnArgs: ['-q'], modules: [makeModule({})] })];
    expect(parseProjects(JSON.parse(JSON.stringify(projects)))).toEqual(projects);
  });
});

describe('parseLedger', () => {
  it('非数组输入返回空数组；缺 id 的记录被丢弃', () => {
    expect(parseLedger(null)).toEqual([]);
    const record = makeLedgerRecord({});
    expect(parseLedger([{ ...record, id: '' }, record])).toEqual([record]);
  });

  it('节点结构不合法的被丢弃，所在记录保留', () => {
    const parsed = parseLedger([
      {
        ...makeLedgerRecord({}),
        nodes: [
          makeNodeResult({ status: 'failed' }),
          { status: 'ok' },
          null,
          { ...makeNodeResult({}), process: { ...makeTargetProcess({}), pid: 0 } },
          { ...makeNodeResult({}), process: { ...makeTargetProcess({}), serverId: '' } },
        ],
      },
    ]);
    expect(parsed).toEqual([makeLedgerRecord({ nodes: [makeNodeResult({ status: 'failed' })] })]);
  });

  it('状态认不出来按失败处理；classLoaderHash 非字符串归一为 null；数字字段非法回 0', () => {
    // 脏字段写在普通对象字面量里（不经过 Partial<LedgerRecord> 的类型约束），再交给接受 unknown 的 parseLedger
    const dirty = {
      ...makeLedgerRecord({}),
      at: 'x',
      durationMs: -1,
      released: 'yes',
      classFiles: ['A.class', 7, null],
      nodes: [{ ...makeNodeResult({}), status: 'exploded', classLoaderHash: 99 }],
    };
    const parsed = parseLedger([dirty]);
    expect(parsed[0].at).toBe(0);
    expect(parsed[0].durationMs).toBe(0);
    expect(parsed[0].released).toBe(false);
    expect(parsed[0].classFiles).toEqual(['A.class']);
    expect(parsed[0].nodes[0].status).toBe('failed');
    expect(parsed[0].nodes[0].classLoaderHash).toBeNull();
  });

  it('完整记录原样往返（含失败的节点与 null 的 hash）', () => {
    const ledger = [
      makeLedgerRecord({}),
      makeLedgerRecord({
        id: 'ledger-2',
        released: true,
        nodes: [
          makeNodeResult({}),
          makeNodeResult({ status: 'failed', classLoaderHash: null, message: 'retransform error!' }),
          makeNodeResult({ status: 'skipped', classLoaderHash: null, message: '' }),
        ],
      }),
    ];
    expect(parseLedger(JSON.parse(JSON.stringify(ledger)))).toEqual(ledger);
  });

  it('旧记录只有一个 className 字段：迁进 classNames，一次热更多个文件的新记录原样读出', () => {
    // 旧版本的落库形态（脏字段写在普通对象字面量里，交给接受 unknown 的 parseLedger）
    const legacy = { ...makeLedgerRecord({}), className: 'com.x.A', classNames: undefined };
    expect(parseLedger([legacy])[0].classNames).toEqual(['com.x.A']);
    // 新旧字段都有时以新字段为准；两个都没有时是空列表
    expect(parseLedger([{ ...legacy, classNames: ['com.x.A', 'com.x.B'] }])[0].classNames).toEqual(['com.x.A', 'com.x.B']);
    expect(parseLedger([{ ...makeLedgerRecord({}), classNames: [] }])[0].classNames).toEqual([]);
    expect(parseLedger([{ ...makeLedgerRecord({}), classNames: ['com.x.A', 7, null] }])[0].classNames).toEqual(['com.x.A']);
  });
});

describe('parseLastFile / parseLastFiles', () => {
  it('单个路径：字符串原样返回，其它类型视为没有', () => {
    expect(parseLastFile('/a/B.java')).toBe('/a/B.java');
    expect(parseLastFile(42)).toBe('');
    expect(parseLastFile(null)).toBe('');
  });

  it('路径列表：数组取其中的字符串；旧版本的单个路径按只有一个文件处理', () => {
    expect(parseLastFiles(['/a/B.java', '/a/C.java'])).toEqual(['/a/B.java', '/a/C.java']);
    expect(parseLastFiles(['/a/B.java', 7, null])).toEqual(['/a/B.java']);
    expect(parseLastFiles('/a/B.java')).toEqual(['/a/B.java']);
    expect(parseLastFiles('')).toEqual([]);
    expect(parseLastFiles(null)).toEqual([]);
  });
});

describe('load* / save*（内存版 dbStorage）', () => {
  let storage: Map<string, unknown>;

  beforeEach(() => {
    storage = installDbStorageMock().storage;
  });

  it('loadServers 兼容 JSON 字符串形态（saveServers 显式序列化）', () => {
    const servers = [makeServer({})];
    storage.set(STORAGE_KEYS.servers, JSON.stringify(servers));
    expect(loadServers()).toEqual(servers);
  });

  it('loadServers 兼容已反序列化的数组形态（宿主自动序列化）', () => {
    const servers = [makeServer({})];
    storage.set(STORAGE_KEYS.servers, servers);
    expect(loadServers()).toEqual(servers);
  });

  it('JSON 字符串损坏或没有数据时返回空', () => {
    storage.set(STORAGE_KEYS.servers, '{not json');
    expect(loadServers()).toEqual([]);
    expect(loadProjects()).toEqual([]);
    expect(loadLedger()).toEqual([]);
    expect(loadLastFiles()).toEqual([]);
  });

  it('四个 key 都以 JSON 字符串落库，读回与写入一致', () => {
    const servers = [makeServer({})];
    const projects = [makeProject({})];
    const ledger = [makeLedgerRecord({})];

    saveServers(servers);
    saveProjects(projects);
    saveLedger(ledger);
    saveLastFiles(['/a/B.java', '/a/C.java']);

    expect(storage.get(STORAGE_KEYS.servers)).toBe(JSON.stringify(servers));
    expect(storage.get(STORAGE_KEYS.projects)).toBe(JSON.stringify(projects));
    expect(storage.get(STORAGE_KEYS.ledger)).toBe(JSON.stringify(ledger));
    expect(storage.get(STORAGE_KEYS.last)).toBe(JSON.stringify(['/a/B.java', '/a/C.java']));
    expect(loadServers()).toEqual(servers);
    expect(loadProjects()).toEqual(projects);
    expect(loadLedger()).toEqual(ledger);
    expect(loadLastFiles()).toEqual(['/a/B.java', '/a/C.java']);

    saveLastFiles([]);
    expect(loadLastFiles()).toEqual([]);
  });

  it('loadLastFiles 兼容旧版本存的单个路径：JSON 字符串与裸路径都按只有一个文件处理', () => {
    storage.set(STORAGE_KEYS.last, JSON.stringify('/a/B.java'));
    expect(loadLastFiles()).toEqual(['/a/B.java']);
    // 不是合法 JSON 时把原文当作路径
    storage.set(STORAGE_KEYS.last, '/a/B.java');
    expect(loadLastFiles()).toEqual(['/a/B.java']);
    // 宿主已经反序列化过的数组形态
    storage.set(STORAGE_KEYS.last, ['/a/B.java', '/a/C.java']);
    expect(loadLastFiles()).toEqual(['/a/B.java', '/a/C.java']);
  });
});
