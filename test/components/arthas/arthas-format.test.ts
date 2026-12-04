/**
 * @file Arthas 页展示与推导的测试：尺寸/日期/进度格式化、推送计划、默认勾选、建议版本
 */
import { describe, expect, it } from 'vitest';
import {
  bootJarMismatchNotice,
  failedPushText,
  formatBytes,
  formatDate,
  formatProgressSize,
  MIRROR_OPTIONS,
  packageFileName,
  planPush,
  progressView,
  pushResultView,
  pushSummaryText,
  sortPackages,
  suggestDefaultVersion,
  summarizePush,
  type ServerArthasState,
} from '../../../src/components/arthas/arthas-format';
import type { LocalPackage, PushResult } from '../../../src/types/host';

const MB = 1024 * 1024;

/** 构造一个本地包 */
const makePackage = (overrides: Partial<LocalPackage>): LocalPackage => ({
  version: '3.7.3',
  path: '/Users/dev/.ztools/java-hot-reload/arthas/arthas-packaging-3.7.3-bin.zip',
  size: 18.9 * MB,
  downloadedAt: Date.UTC(2026, 11, 2, 10, 0, 0),
  ...overrides,
});

/** 构造一台服务器的现状（探测成功、boot jar 在、boot 大版本 3） */
const makeState = (overrides: Partial<ServerArthasState>): ServerArthasState => ({
  serverId: 'srv-101',
  serverName: '192.168.1.101',
  compareBeforeApply: false,
  installedVersions: [],
  bootJarMajorVersion: 3,
  bootJarExists: true,
  probeNote: null,
  ...overrides,
});

describe('MIRROR_OPTIONS', () => {
  it('镜像顺序是阿里云 → Maven Central → GitHub Releases', () => {
    expect(MIRROR_OPTIONS.map((item) => item.value)).toEqual(['aliyun', 'center', 'github']);
  });
});

describe('formatBytes', () => {
  it('按 MB / KB / B 显示', () => {
    expect(formatBytes(18.9 * MB)).toBe('18.9 MB');
    expect(formatBytes(17.2 * MB)).toBe('17.2 MB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-1)).toBe('0 B');
  });
});

describe('formatProgressSize', () => {
  it('单位只写一次', () => {
    expect(formatProgressSize(11.7 * MB, 18.9 * MB)).toBe('11.7 / 18.9 MB');
    expect(formatProgressSize(0, 18.9 * MB)).toBe('0.0 / 18.9 MB');
    expect(formatProgressSize(512, 1024)).toBe('0.5 / 1.0 KB');
    expect(formatProgressSize(100, 200)).toBe('100 / 200 B');
  });

  it('服务端没给总大小时写「总大小未知」，不写「x / 0 B」', () => {
    expect(formatProgressSize(524288, 0)).toBe('512.0 KB / 总大小未知');
  });
});

describe('formatDate', () => {
  it('显示 MM-DD', () => {
    const at = new Date(2026, 11, 2, 10, 0, 0).getTime();
    expect(formatDate(at)).toBe('12-02');
  });

  it('时间未知时显示「未知」', () => {
    expect(formatDate(null)).toBe('未知');
    expect(formatDate(Number.NaN)).toBe('未知');
  });
});

describe('packageFileName', () => {
  it('完整包的文件名', () => {
    expect(packageFileName('3.7.3')).toBe('arthas-packaging-3.7.3-bin.zip');
  });
});

describe('progressView', () => {
  it('换算成填充比例、百分比与尺寸文本', () => {
    const view = progressView(11.7 * MB, 18.9 * MB);
    expect(view.ratio).toBeCloseTo(0.619, 3);
    expect(view.percent).toBe(62);
    expect(view.sizeText).toBe('11.7 / 18.9 MB');
  });

  it('总数为 0 时不报错，进度为 0', () => {
    const view = progressView(0, 0);
    expect(view.ratio).toBe(0);
    expect(view.percent).toBe(0);
  });

  it('总大小未知时也说得清楚', () => {
    const view = progressView(524288, 0);
    expect(view.percent).toBe(0);
    expect(view.sizeText).toBe('512.0 KB / 总大小未知');
  });

  it('收到的字节数超过总数时按 100% 算', () => {
    expect(progressView(20 * MB, 18.9 * MB).percent).toBe(100);
  });
});

describe('summarizePush', () => {
  it('跳过算成功，不算失败', () => {
    const summary = summarizePush([
      { serverId: 's1', ok: true, skipped: true, error: null },
      { serverId: 's2', ok: true, skipped: false, error: null },
    ]);
    expect(summary).toEqual({ total: 2, ok: 2, skipped: 1, failed: 0 });
  });

  it('逐台数出失败台数', () => {
    const summary = summarizePush([
      { serverId: 's1', ok: true, skipped: false, error: null },
      { serverId: 's2', ok: false, skipped: false, error: '解压失败' },
    ]);
    expect(summary).toEqual({ total: 2, ok: 1, skipped: 0, failed: 1 });
  });

  it('不改入参', () => {
    const results: PushResult[] = [
      { serverId: 's1', ok: true, skipped: false, error: null },
      { serverId: 's2', ok: false, skipped: false, error: '解压失败' },
    ];
    const snapshot = JSON.stringify(results);
    summarizePush(results);
    expect(JSON.stringify(results)).toBe(snapshot);
  });
});

describe('pushSummaryText', () => {
  it('全部成功才说「推送安装完成」', () => {
    expect(pushSummaryText(summarizePush([{ serverId: 's1', ok: true, skipped: false, error: null }])))
      .toBe('推送安装完成');
  });

  it('有失败时不说完成', () => {
    const text = pushSummaryText(
      summarizePush([
        { serverId: 's1', ok: true, skipped: false, error: null },
        { serverId: 's2', ok: false, skipped: false, error: '解压失败' },
      ]),
    );
    expect(text).toBe('推送完成，但有 1 台失败');
    expect(text).not.toContain('推送安装完成');
  });

  it('全部失败时说明一台都没装上', () => {
    const text = pushSummaryText(
      summarizePush([
        { serverId: 's1', ok: false, skipped: false, error: '连接超时' },
        { serverId: 's2', ok: false, skipped: false, error: '连接超时' },
      ]),
    );
    expect(text).toBe('推送失败：2 台都没装上');
  });

  it('只是跳过也算完成，并说明跳过了几台', () => {
    const text = pushSummaryText(
      summarizePush([
        { serverId: 's1', ok: true, skipped: true, error: null },
        { serverId: 's2', ok: true, skipped: false, error: null },
      ]),
    );
    expect(text).toBe('推送安装完成（1 台已装该版本，跳过）');
  });
});

describe('failedPushText', () => {
  it('没有失败时是空串', () => {
    expect(failedPushText(summarizePush([{ serverId: 's1', ok: true, skipped: false, error: null }])))
      .toBe('');
  });

  it('有失败时说明台数，并指向每台下方的原因', () => {
    const text = failedPushText(
      summarizePush([
        { serverId: 's1', ok: true, skipped: false, error: null },
        { serverId: 's2', ok: false, skipped: false, error: '解压失败' },
      ]),
    );
    expect(text).toContain('1 台失败');
    expect(text).toContain('每台下方');
  });
});

describe('sortPackages', () => {  it('下载时间新的在前，未知的在最后', () => {
    const packages = [
      makePackage({ version: '3.7.1', downloadedAt: Date.UTC(2026, 11, 1) }),
      makePackage({ version: '4.3.6', downloadedAt: Date.UTC(2026, 11, 2) }),
      makePackage({ version: '3.7.3', downloadedAt: null }),
    ];
    expect(sortPackages(packages).map((item) => item.version)).toEqual(['4.3.6', '3.7.1', '3.7.3']);
  });

  it('不改入参', () => {
    const packages = [makePackage({ version: '3.7.1' }), makePackage({ version: '4.3.6' })];
    const snapshot = JSON.stringify(packages);
    sortPackages(packages);
    expect(JSON.stringify(packages)).toBe(snapshot);
  });
});

describe('planPush', () => {
  it('已装同版本的服务器会跳过', () => {
    const plans = planPush([makeState({ installedVersions: ['3.7.3'] })], '3.7.3');
    expect(plans[0].action).toBe('skip');
    expect(plans[0].reason).toBe('已装 3.7.3，将跳过');
    expect(plans[0].warning).toBeNull();
  });

  it('没装的服务器会安装，并说明 boot 的大版本', () => {
    const plans = planPush([makeState({ installedVersions: [], bootJarMajorVersion: 3 })], '3.7.3');
    expect(plans[0].action).toBe('install');
    expect(plans[0].reason).toBe('未安装（boot 为 3.x），将安装 3.7.3');
  });

  it('装的是别的版本时说明会装成哪个版本', () => {
    const plans = planPush([makeState({ installedVersions: ['3.7.1'] })], '3.7.3');
    expect(plans[0].action).toBe('install');
    expect(plans[0].reason).toBe('已装 3.7.1，将安装 3.7.3');
  });

  it('「已装 X」取语义上最新的那个，不是远端 ls 的原始顺序', () => {
    // 远端 ls -1 的原样结果没有排序：3.10.0 比 3.7.3 新，字典序却排在后面
    const plans = planPush([makeState({ installedVersions: ['3.10.0', '3.7.3', '4.3.6'] })], '3.7.4');
    expect(plans[0].reason).toBe('已装 4.3.6，将安装 3.7.4');
  });

  it('读不出 boot 的大版本时不写 boot 字样', () => {
    const plans = planPush([makeState({ bootJarMajorVersion: null })], '3.7.3');
    expect(plans[0].reason).toBe('未安装，将安装 3.7.3');
  });

  it('库的大版本与 boot jar 不一致时给出提醒', () => {
    const plans = planPush([makeState({ bootJarMajorVersion: 4 })], '3.7.3');
    expect(plans[0].warning).toContain('boot jar 4.x 与 Arthas 大版本 3.x 不匹配');
    expect(plans[0].warning).toContain('只认 4.x 的库');
  });

  it('boot jar 在但读不到大版本时说明校验不了版本是否匹配', () => {
    const plans = planPush([makeState({ bootJarMajorVersion: null, bootJarExists: true })], '3.7.3');
    expect(plans[0].warning).toContain('读不到 boot jar 的大版本');
    expect(plans[0].warning).toContain('无法校验版本是否匹配');
  });

  it('boot jar 都不在时没有版本冲突可言，不给提醒', () => {
    const plans = planPush([makeState({ bootJarMajorVersion: null, bootJarExists: false })], '3.7.3');
    expect(plans[0].warning).toBeNull();
  });

  it('还没选版本时不说「将安装 」，只说还没选', () => {
    const plans = planPush([makeState({ installedVersions: ['3.7.3'] })], '');
    expect(plans[0].action).toBe('unknown');
    expect(plans[0].reason).toBe('还没在本地包库里选要推送的版本');
    expect(plans[0].reason).not.toContain('将安装 ');
  });

  it('探测失败的机器不冒充「未安装，将安装」', () => {
    const plans = planPush(
      [makeState({ probeNote: '探测失败：连接超时，推送时以服务器实际状态为准' })],
      '3.7.3',
    );
    expect(plans[0].action).toBe('unknown');
    expect(plans[0].reason).toContain('探测失败');
    expect(plans[0].reason).not.toContain('未安装');
  });

  it('标记出需要先确认的服务器（开了提交前对比的）', () => {
    const plans = planPush([makeState({ compareBeforeApply: true })], '3.7.3');
    expect(plans[0].needsConfirm).toBe(true);
    expect(planPush([makeState({ compareBeforeApply: false })], '3.7.3')[0].needsConfirm).toBe(false);
  });

  it('顺序与入参一致', () => {
    const states = [
      makeState({ serverId: 'a', serverName: 'A' }),
      makeState({ serverId: 'b', serverName: 'B' }),
    ];
    expect(planPush(states, '3.7.3').map((item) => item.serverId)).toEqual(['a', 'b']);
  });
});

describe('suggestDefaultVersion', () => {
  it('取与 boot 大版本一致的已装版本', () => {
    const states = [makeState({ installedVersions: ['3.7.3'], bootJarMajorVersion: 3 })];
    expect(suggestDefaultVersion(states, [])).toBe('3.7.3');
  });

  it('没有已装版本时取候选列表里同大版本的最高版本', () => {
    const states = [makeState({ installedVersions: [], bootJarMajorVersion: 3 })];
    expect(suggestDefaultVersion(states, ['4.3.6', '3.7.3'])).toBe('3.7.3');
  });

  it('还没探测成功的机器不用来选版本（大版本不可信，会选到另一个大版本）', () => {
    const states = [
      makeState({
        installedVersions: [],
        bootJarMajorVersion: null,
        probeNote: '还没探测到（正在探测），推送时以服务器实际状态为准',
      }),
    ];
    expect(suggestDefaultVersion(states, ['4.3.6', '3.7.3'])).toBeNull();
  });

  it('一个都没有时为 null', () => {
    expect(suggestDefaultVersion([makeState({ bootJarMajorVersion: null })], [])).toBeNull();
  });
});

describe('pushResultView', () => {
  it('按结果给出徽标文字与色调', () => {
    expect(pushResultView({ serverId: 'a', ok: true, skipped: false, error: null })).toEqual({
      text: '已安装',
      tone: 'ok',
    });
    expect(pushResultView({ serverId: 'a', ok: true, skipped: true, error: null })).toEqual({
      text: '已跳过',
      tone: 'info',
    });
    expect(pushResultView({ serverId: 'a', ok: false, skipped: false, error: '连不上' })).toEqual({
      text: '失败',
      tone: 'danger',
    });
  });

  it('没有结果时为 null', () => {
    expect(pushResultView(undefined)).toBeNull();
  });
});

describe('bootJarMismatchNotice', () => {
  /** 构造一条推送结果 */
  const makeResult = (overrides: Partial<PushResult>): PushResult => ({
    serverId: 'srv-101',
    ok: true,
    skipped: false,
    error: null,
    ...overrides,
  });

  it('库装上了但 boot jar 是另一个大版本：要提醒热更新仍会失败', () => {
    const states = [makeState({ serverId: 'srv-101', serverName: '测试机', bootJarMajorVersion: 3 })];
    const notice = bootJarMismatchNotice(states, '4.3.6', [makeResult({})]);

    expect(notice).not.toBeNull();
    expect(notice).toContain('4.3.6');
    expect(notice).toContain('测试机');
    expect(notice).toContain('3.x');
    expect(notice).toContain('热更新仍会失败');
    // 要给出两条路：改推同大版本，或开启「一并更新 boot jar」
    expect(notice).toContain('一并更新 boot jar');
  });

  it('boot jar 与库同大版本时不提醒', () => {
    const states = [makeState({ serverId: 'srv-101', bootJarMajorVersion: 4 })];
    expect(bootJarMismatchNotice(states, '4.3.6', [makeResult({})])).toBeNull();
  });

  it('跳过的（早就装过同版本）不算这次的成果，不提醒', () => {
    const states = [makeState({ serverId: 'srv-101', bootJarMajorVersion: 3 })];
    expect(bootJarMismatchNotice(states, '4.3.6', [makeResult({ skipped: true })])).toBeNull();
  });

  it('推送失败的机器不提醒', () => {
    const states = [makeState({ serverId: 'srv-101', bootJarMajorVersion: 3 })];
    expect(bootJarMismatchNotice(states, '4.3.6', [makeResult({ ok: false, error: '连不上' })])).toBeNull();
  });

  it('读不到 boot jar 大版本时无从判断，不提醒', () => {
    const states = [makeState({ serverId: 'srv-101', bootJarMajorVersion: null })];
    expect(bootJarMismatchNotice(states, '4.3.6', [makeResult({})])).toBeNull();
  });

  it('多台机器时把不匹配的都列出来', () => {
    const states = [
      makeState({ serverId: 'srv-101', serverName: '甲机', bootJarMajorVersion: 3 }),
      makeState({ serverId: 'srv-102', serverName: '乙机', bootJarMajorVersion: 4 }),
      makeState({ serverId: 'srv-103', serverName: '丙机', bootJarMajorVersion: 3 }),
    ];
    const notice = bootJarMismatchNotice(states, '4.3.6', [
      makeResult({ serverId: 'srv-101' }),
      makeResult({ serverId: 'srv-102' }),
      makeResult({ serverId: 'srv-103' }),
    ]);

    expect(notice).toContain('甲机');
    expect(notice).toContain('丙机');
    expect(notice).not.toContain('乙机');
  });
});
