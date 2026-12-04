/**
 * @file 台账差异（src/core/ledger/diff.ts）的单测：把差异源变成行级差异、按类分节、增删统计与文本
 */
import { describe, expect, it } from 'vitest';
import {
  buildLedgerDiffs,
  countLedgerDiffStats,
  formatLedgerDiffText,
  groupLedgerDiffsByClass,
} from '../../../src/core/ledger/diff';
import type { DiffSource } from '../../../src/types/run';

/** 造一个差异源：两端源码由 oldText / newText 给出 */
const makeDiffSource = (overrides: Partial<DiffSource>): DiffSource => ({
  className: 'com.example.A',
  serverId: 's1',
  serverName: '192.168.1.101',
  pid: 31012,
  ok: true,
  error: null,
  oldSource: 'line1\nline2\nline3\nline4\nline5',
  newSource: 'line1\nline2\nline3X\nline4\nline5',
  ...overrides,
});

describe('把差异源变成台账要记的行级差异', () => {
  it('只留变更块及其上下各几行，不带整份源码', () => {
    const diffs = buildLedgerDiffs([makeDiffSource({})], 1);
    expect(diffs).toHaveLength(1);
    const diff = diffs[0];
    expect(diff.className).toBe('com.example.A');
    expect(diff.serverId).toBe('s1');
    expect(diff.serverName).toBe('192.168.1.101');
    expect(diff.pid).toBe(31012);
    expect(diff.error).toBeNull();
    // 上下各 1 行：改动的第 3 行带着第 2、4 行
    expect(diff.lines.map((line) => line.text)).toEqual(['line2', 'line3', 'line3X', 'line4']);
    expect(diff.lines.map((line) => line.change)).toEqual(['context', 'del', 'add', 'context']);
    // 行号：删除行取旧版本行号，其余取新版本行号
    expect(diff.lines.map((line) => line.lineNumber)).toEqual([2, 3, 3, 4]);
  });

  it('两端完全一致时没有差异行（不是空字符串的行）', () => {
    const source = 'line1\nline2\nline3';
    const diffs = buildLedgerDiffs(
      [makeDiffSource({ oldSource: source, newSource: source })],
      3,
    );
    expect(diffs[0].lines).toEqual([]);
  });

  it('取差异失败时记下原因，不当成没有差异', () => {
    const diffs = buildLedgerDiffs(
      [makeDiffSource({ ok: false, error: '连接超时', oldSource: '', newSource: '' })],
      3,
    );
    expect(diffs[0].error).toBe('连接超时');
    expect(diffs[0].lines).toEqual([]);
  });

  it('取差异失败但没有写原因时给个兜底说明', () => {
    const diffs = buildLedgerDiffs([makeDiffSource({ ok: false, error: null })], 3);
    expect(diffs[0].error).toBe('取差异失败');
  });
});

describe('按类分节与增删统计', () => {
  const diffs = buildLedgerDiffs(
    [
      makeDiffSource({ className: 'com.example.A' }),
      makeDiffSource({ className: 'com.example.B', serverId: 's2', serverName: '192.168.1.102' }),
      makeDiffSource({ className: 'com.example.A', serverId: 's2', serverName: '192.168.1.102' }),
    ],
    1,
  );

  it('按类分节，类按首次出现的顺序', () => {
    const sections = groupLedgerDiffsByClass(diffs);
    expect(sections.map((section) => section.className)).toEqual(['com.example.A', 'com.example.B']);
    expect(sections[0].diffs).toHaveLength(2);
    expect(sections[1].diffs).toHaveLength(1);
  });

  it('增删行数合计：每个类的每个服务器各算一次', () => {
    const stats = countLedgerDiffStats(diffs);
    expect(stats.added).toBe(3);
    expect(stats.removed).toBe(3);
  });

  it('没有差异时统计为 0', () => {
    expect(countLedgerDiffStats([])).toEqual({ added: 0, removed: 0 });
  });
});

describe('差异的可读文本', () => {
  it('没有差异时是空串（复制文本里不会出现空的差异段）', () => {
    expect(formatLedgerDiffText([])).toBe('');
  });

  it('按类分节列出服务器与增删行', () => {
    const text = formatLedgerDiffText(buildLedgerDiffs([makeDiffSource({})], 1));
    expect(text).toContain('类 com.example.A');
    expect(text).toContain('192.168.1.101 / PID 31012');
    expect(text).toMatch(/-\s+3\s+line3$/m);
    expect(text).toMatch(/\+\s+3\s+line3X$/m);
  });

  it('取差异失败时写明原因', () => {
    const text = formatLedgerDiffText(
      buildLedgerDiffs([makeDiffSource({ ok: false, error: '连接超时' })], 1),
    );
    expect(text).toContain('取差异失败：连接超时');
  });
});
