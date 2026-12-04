/**
 * @file 差异视图的测试：行级 diff、变更块折叠、增删统计、服务器合并
 *
 * 期望输出用 test/fixtures/arthas/diff/ 里的真实样本（README 里写明了：
 * diff-lines.json 就是 diff 包对这两段源码的真实输出）。
 */
import { describe, expect, it } from 'vitest';
import { diffLines } from 'diff';
import {
  buildDiffRows,
  countDiffStats,
  groupDiffs,
  groupDiffsByClass,
  groupLabelOf,
  totalDiffStatsOf,
  type DiffRow,
} from '../../src/core/diff-view';
import type { DiffSource } from '../../src/types/run';
import oldSource from '../fixtures/arthas/diff/current-source.txt?raw';
import newSource from '../fixtures/arthas/diff/local-source.txt?raw';
import expectedChanges from '../fixtures/arthas/diff/diff-lines.json';

/** 取展示用的行（跳过省略提示） */
const linesOf = (rows: readonly DiffRow[]): DiffRow[] => rows.filter((row) => row.kind === 'line');

/** 取省略提示 */
const gapsOf = (rows: readonly DiffRow[]): DiffRow[] => rows.filter((row) => row.kind === 'gap');

/** 造一个差异源 */
const makeDiffSource = (overrides: Partial<DiffSource>): DiffSource => ({
  className: 'com.x.A',
  serverId: 's1',
  serverName: '192.168.1.101',
  pid: 31012,
  ok: true,
  error: null,
  oldSource: oldSource.trim(),
  newSource: newSource.trim(),
  ...overrides,
});

describe('真实样本的 diff', () => {
  it('diff 包对样本两段源码的输出与归档的期望一致（解析口径没跑偏）', () => {
    const changes = diffLines(oldSource, newSource).map((change) => ({
      value: change.value,
      added: change.added,
      removed: change.removed,
    }));
    expect(changes).toEqual(expectedChanges);
  });
});

describe('buildDiffRows', () => {
  it('只保留变更块及其上下各 3 行，块之间给出省略提示', () => {
    const rows = buildDiffRows(oldSource, newSource, 3);
    const gaps = gapsOf(rows);
    expect(gaps.length).toBeGreaterThan(0);
    for (const gap of gaps) {
      expect(gap.kind).toBe('gap');
      if (gap.kind !== 'gap') return;
      expect(gap.omitted).toBeGreaterThan(0);
    }
    // 变更行一定在展示范围里
    const texts = linesOf(rows).map((row) => (row.kind === 'line' ? row.text : ''));
    expect(texts.some((text) => text.includes('total = -2;'))).toBe(true);
    expect(texts.some((text) => text.includes('total = -1;'))).toBe(true);
  });

  it('裁掉首尾空行后改动内容仍在（宿主传过来的源码就是裁过的）', () => {
    const trimmed = buildDiffRows(oldSource.trim(), newSource.trim(), 3);
    const changes = linesOf(trimmed).filter((row) => row.kind === 'line' && row.change !== 'context');
    const texts = changes.map((row) => (row.kind === 'line' ? row.text : ''));
    expect(texts.some((text) => text.includes('total = -2;'))).toBe(true);
    expect(texts.some((text) => text.includes('total = -1;'))).toBe(true);
    expect(texts.some((text) => text.includes('private int extra;'))).toBe(true);
  });

  it('变更块上下各保留几行是可配的', () => {
    const narrow = buildDiffRows(oldSource, newSource, 0);
    const wide = buildDiffRows(oldSource, newSource, 3);
    expect(linesOf(narrow).length).toBeLessThan(linesOf(wide).length);
  });

  it('行号：上下文行与新增行取新版本行号，删除行取旧版本行号', () => {
    const rows = linesOf(buildDiffRows(oldSource, newSource, 3));
    const removed = rows.find((row) => row.kind === 'line' && row.change === 'del' && row.text.includes('total = -1;'));
    const added = rows.find((row) => row.kind === 'line' && row.change === 'add' && row.text.includes('total = -2;'));
    expect(removed?.kind).toBe('line');
    expect(added?.kind).toBe('line');
    if (removed?.kind !== 'line' || added?.kind !== 'line') return;
    // 与样本的经典 diff 一致（64c65）：旧版本第 64 行改成新版本第 65 行
    expect(removed.lineNumber).toBe(64);
    expect(added.lineNumber).toBe(65);
  });

  it('两边完全一致时没有变更块，返回空数组', () => {
    expect(buildDiffRows('a\nb\n', 'a\nb\n', 3)).toEqual([]);
  });
});

describe('countDiffStats', () => {
  it('统计新增与删除的行数', () => {
    const rows = buildDiffRows(oldSource, newSource, 3);
    const stats = countDiffStats(rows);
    expect(stats.added).toBeGreaterThan(0);
    expect(stats.removed).toBeGreaterThan(0);
    // 增删行数与展示出来的行数对得上
    const lines = linesOf(rows);
    expect(stats.added).toBe(lines.filter((row) => row.kind === 'line' && row.change === 'add').length);
    expect(stats.removed).toBe(lines.filter((row) => row.kind === 'line' && row.change === 'del').length);
  });
});

describe('groupDiffs', () => {
  it('当前运行版本一致的服务器合并成一份', () => {
    const groups = groupDiffs(
      [makeDiffSource({ serverId: 's1' }), makeDiffSource({ serverId: 's2', serverName: '192.168.1.103' })],
      3,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.serverNames).toEqual(['192.168.1.101', '192.168.1.103']);
    expect(groupLabelOf(groups[0]!)).toContain('当前版本一致');
  });

  it('当前运行版本不同的服务器分成两组', () => {
    const groups = groupDiffs(
      [
        makeDiffSource({ serverId: 's1' }),
        makeDiffSource({ serverId: 's2', serverName: '192.168.1.103', oldSource: '完全不同的旧版本\n', newSource: '完全不同的新版本\n' }),
      ],
      3,
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]?.serverNames).toEqual(['192.168.1.101']);
    expect(groups[1]?.serverNames).toEqual(['192.168.1.103']);
  });

  it('取差异失败的单独一组，带上原因，不影响其它组', () => {
    const groups = groupDiffs(
      [
        makeDiffSource({ serverId: 's1' }),
        makeDiffSource({ serverId: 's2', serverName: '192.168.1.104', ok: false, error: 'dump 执行超时' }),
      ],
      3,
    );
    expect(groups).toHaveLength(2);
    expect(groups[1]?.error).toBe('dump 执行超时');
    expect(groups[1]?.rows).toEqual([]);
    expect(groups[0]?.error).toBeNull();
  });
});

describe('groupDiffsByClass（一次热更多个类）', () => {
  it('按类分节、类按首次出现的顺序；每节里再按服务器合并', () => {
    const sections = groupDiffsByClass(
      [
        makeDiffSource({ className: 'com.x.A' }),
        makeDiffSource({ className: 'com.x.dao.B', oldSource: 'a\n', newSource: 'b\n' }),
        makeDiffSource({ className: 'com.x.A', serverId: 's2', serverName: '192.168.1.103' }),
      ],
      3,
    );
    expect(sections.map((section) => section.className)).toEqual(['com.x.A', 'com.x.dao.B']);
    // A 在两台服务器上当前版本一致，合并成一组；B 只有一台
    expect(sections[0]?.groups).toHaveLength(1);
    expect(sections[0]?.groups[0]?.serverNames).toEqual(['192.168.1.101', '192.168.1.103']);
    expect(sections[1]?.groups).toHaveLength(1);
  });

  it('同一个类在不同服务器上取差异失败的那台单独一组，带原因', () => {
    const sections = groupDiffsByClass(
      [
        makeDiffSource({ className: 'com.x.A' }),
        makeDiffSource({ className: 'com.x.A', serverId: 's2', serverName: '192.168.1.104', ok: false, error: 'dump 执行超时' }),
      ],
      3,
    );
    expect(sections).toHaveLength(1);
    expect(sections[0]?.groups.map((group) => group.error)).toEqual([null, 'dump 执行超时']);
  });

  it('没有差异源时没有分节', () => {
    expect(groupDiffsByClass([], 3)).toEqual([]);
  });
});

describe('totalDiffStatsOf', () => {
  it('把全部分节的增删行数加起来；取差异失败的分组不计入', () => {
    const single = countDiffStats(buildDiffRows(oldSource.trim(), newSource.trim(), 3));
    const sections = groupDiffsByClass(
      [
        makeDiffSource({ className: 'com.x.A' }),
        makeDiffSource({ className: 'com.x.A', serverId: 's2', serverName: '192.168.1.103', oldSource: '完全不同的旧版本\n', newSource: '完全不同的新版本\n' }),
        makeDiffSource({ className: 'com.x.dao.B', ok: false, error: 'dump 执行超时' }),
        makeDiffSource({ className: 'com.x.dao.B', serverId: 's3', serverName: '192.168.1.105', oldSource: 'x\n', newSource: 'y\nz\n' }),
      ],
      3,
    );
    const stats = totalDiffStatsOf(sections);
    // A 的第一台 + A 的另一台（1 删 1 增）+ B 的那台（1 删 2 增）
    expect(stats).toEqual({ added: single.added + 1 + 2, removed: single.removed + 1 + 1 });
  });

  it('没有分节时是 0', () => {
    expect(totalDiffStatsOf([])).toEqual({ added: 0, removed: 0 });
  });
});
