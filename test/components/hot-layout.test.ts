/**
 * @file 热更新页布局规则（src/components/hot/layout/hot-layout.ts）的测试：日志区的最小高度
 *
 * 步骤区按内容高度占位（内容少就紧凑，不在下面留白），内容多了在自己的框里滚动；
 * 执行区吃掉剩下的全部空间，但不低于「日志区的最小高度」——那个高度由分隔条拖动调整。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOG_MIN_PERCENT,
  logMinHeightOf,
  logMinPercentOf,
} from '../../src/components/hot/layout/hot-layout';

describe('页面高度分配', () => {
  it('日志区的最小高度按面板高度的比例算', () => {
    expect(logMinHeightOf(600, DEFAULT_LOG_MIN_PERCENT)).toBe(282);
    expect(logMinHeightOf(600, 40)).toBe(240);
  });

  it('面板还没量到高度时按绝对下限处理', () => {
    expect(logMinHeightOf(0, DEFAULT_LOG_MIN_PERCENT)).toBe(240);
  });

  it('最小高度有绝对下限：执行区的固定部分加日志框本身，再小就撑破了', () => {
    expect(logMinHeightOf(600, 10)).toBe(240);
  });

  it('拖动后的高度换算成百分比，钳在允许范围内', () => {
    expect(logMinPercentOf(300, 600)).toBe(50);
    // 拖到顶也留得住步骤区的位置（不低于 20%）
    expect(logMinPercentOf(590, 600)).toBe(80);
    // 拖到底也留得住日志区的位置（不低于 20%）
    expect(logMinPercentOf(10, 600)).toBe(20);
  });

  it('面板高度量不到时百分比给默认值，不做除零', () => {
    expect(logMinPercentOf(300, 0)).toBe(DEFAULT_LOG_MIN_PERCENT);
  });
});
