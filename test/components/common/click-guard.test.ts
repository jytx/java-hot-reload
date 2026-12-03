/**
 * @file 点击守卫的测试：双击窗口内的第二次点击被认出来，窗口外、换目标、换按钮含义各是一种情形
 */
import { describe, expect, it } from 'vitest';
import { createClickGuard } from '../../../src/components/common/click-guard';

describe('点击守卫', () => {
  it('窗口内的第二次点击同一个目标：认作双击的后半下', () => {
    const guard = createClickGuard(600);
    expect(guard.hit('run', 1_000)).toBe(false);
    expect(guard.hit('run', 1_100)).toBe(true);
    expect(guard.hit('run', 1_599)).toBe(true);
  });

  it('超过窗口的点击算一次新的点击', () => {
    const guard = createClickGuard(600);
    guard.hit('run', 1_000);
    expect(guard.hit('run', 1_600)).toBe(false);
    expect(guard.hit('run', 9_000)).toBe(false);
  });

  it('窗口内点了别的目标：各算各的', () => {
    const guard = createClickGuard(600);
    guard.hit('r1', 1_000);
    expect(guard.hit('r2', 1_050)).toBe(false);
  });

  it('isRecent 只查不记：按钮点下去时是启动、此刻已经是中止，窗口内的这一下不算中止', () => {
    const guard = createClickGuard(600);
    expect(guard.hit('primary', 2_000)).toBe(false);
    expect(guard.isRecent('primary', 2_300)).toBe(true);
    expect(guard.isRecent('primary', 2_700)).toBe(false);
    // 查过之后记录还在，下一次 hit 仍以第一次点击为准
    expect(guard.hit('primary', 2_400)).toBe(true);
  });

  it('还没点过时任何点击都不算双击', () => {
    const guard = createClickGuard(600);
    expect(guard.isRecent('primary', 0)).toBe(false);
    expect(guard.hit('primary', 0)).toBe(false);
  });
});
