/**
 * @file 热更新页布局规则（src/components/hot/layout/hot-layout.ts）的测试：步骤区与日志区的高度分配
 *
 * 窗口高度有限，步骤①（选文件）、步骤②（目标节点）与执行日志都在同一屏里；
 * 这里的规则决定日志区占多少、拖分隔条后换算成多少百分比。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOG_PERCENT,
  logHeightOf,
  logPercentOf,
} from '../../src/components/hot/layout/hot-layout';

describe('页面高度分配', () => {
  it('日志区按比例占面板高度，剩下的是步骤区', () => {
    expect(logHeightOf(600, DEFAULT_LOG_PERCENT)).toBe(144);
    expect(logHeightOf(600, 50)).toBe(300);
  });

  it('面板还没量到高度时给最小高度，不给 0', () => {
    expect(logHeightOf(0, DEFAULT_LOG_PERCENT)).toBeGreaterThan(0);
  });

  it('日志区不能高到把步骤区挤没：留够步骤区的高度', () => {
    // 面板 400 高时，日志区最多留 240 给步骤区
    expect(logHeightOf(400, 90)).toBe(240);
  });

  it('日志区也不能矮到看不清：低于最小高度时按最小高度算', () => {
    expect(logHeightOf(600, 1)).toBe(110);
  });

  it('拖动后的高度换算成百分比，钳在允许范围内', () => {
    expect(logPercentOf(300, 600)).toBe(50);
    // 拖到顶也留得住步骤区
    expect(logPercentOf(590, 600)).toBe(75);
    // 拖到底也留得住日志区的最小高度
    expect(logPercentOf(10, 600)).toBe(10);
  });

  it('面板高度量不到时百分比给默认值，不做除零', () => {
    expect(logPercentOf(300, 0)).toBe(DEFAULT_LOG_PERCENT);
  });
});
