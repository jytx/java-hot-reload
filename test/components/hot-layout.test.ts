/**
 * @file 热更新页布局规则（src/components/hot/layout/hot-layout.ts）的测试：步骤区的高度上限
 *
 * 步骤区按内容高度占位（内容少就紧凑，不在下面留白），内容多了压到上限并在内部滚动；
 * 执行日志吃掉剩下的全部空间，但不低于保底高度。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STEPS_PERCENT,
  stepsMaxHeightOf,
  stepsPercentOf,
} from '../../src/components/hot/layout/hot-layout';

describe('页面高度分配', () => {
  it('步骤区的高度上限按面板高度的比例算', () => {
    expect(stepsMaxHeightOf(600, DEFAULT_STEPS_PERCENT)).toBe(540);
    expect(stepsMaxHeightOf(600, 40)).toBe(240);
  });

  it('面板还没量到高度时不限高（步骤区按内容占位）', () => {
    expect(stepsMaxHeightOf(0, DEFAULT_STEPS_PERCENT)).toBe(0);
  });

  it('拖动后的上限换算成百分比，钳在允许范围内', () => {
    expect(stepsPercentOf(300, 600)).toBe(50);
    // 拖到顶也留得住内容（不低于 20%）
    expect(stepsPercentOf(590, 600)).toBe(90);
    // 拖到底也留得住日志区的位置（不低于 20%）
    expect(stepsPercentOf(10, 600)).toBe(20);
  });

  it('面板高度量不到时百分比给默认值，不做除零', () => {
    expect(stepsPercentOf(300, 0)).toBe(DEFAULT_STEPS_PERCENT);
  });
});
