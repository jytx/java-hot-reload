/**
 * @file 点击守卫：同一个人在双击间隔内对同一个目标的再次点击，当作误触忽略
 *
 * 双击的典型事故：「一键热更新」点下去按钮立刻变成「中止」，第二下就把刚启动的流程中止了；
 * 台账的「标记已发布」连点两下，第二下把刚标好的记录又改回未发布。
 * 这里不碰 DOM：调用方告诉它「哪个目标、什么时刻被点了」，它回答「这一下是不是双击的后半下」。
 * 时间由调用方传入（生产传 Date.now()），测试里不用改时钟就能覆盖窗口内外的情形。
 * 守卫带一点记忆（上次点击的目标与时刻），所以是闭包而不是无状态的纯函数；它只被调用方持有。
 */

/** 双击窗口（毫秒）：两次点击间隔超过它就算两次有意的操作 */
export const DOUBLE_CLICK_MS = 600;

/** 点击守卫 */
export interface ClickGuard {
  /**
   * 某个目标被点下时调用：记下这一次，并回答它是不是双击的后半下
   * @param key - 点击目标的键（按钮名、记录 id 等）
   * @param now - 点击时刻（毫秒时间戳）
   * @returns 落在双击窗口内时为 true，调用方应当忽略这一下
   */
  hit(key: string, now: number): boolean;
  /**
   * 只查不记：某个目标是不是刚被点过（双击窗口内）
   * 用在「同一个按钮在窗口内换了含义」的场合——点下去时是「启动」，此刻已经是「中止」。
   * @param key - 点击目标的键
   * @param now - 当前时刻（毫秒时间戳）
   * @returns 在双击窗口内时为 true
   */
  isRecent(key: string, now: number): boolean;
}

/**
 * 创建点击守卫
 * @param windowMs - 双击窗口（毫秒）
 * @returns 点击守卫
 */
export const createClickGuard = (windowMs: number): ClickGuard => {
  /** 上次点击的目标；空串表示还没点过 */
  let lastKey = '';
  /** 上次点击的时刻；负无穷保证「还没点过」时任何时刻都不算窗口内 */
  let lastAt = Number.NEGATIVE_INFINITY;
  const withinWindow = (key: string, now: number): boolean =>
    key === lastKey && now - lastAt < windowMs;
  return {
    isRecent: (key, now) => withinWindow(key, now),
    hit: (key, now) => {
      if (withinWindow(key, now)) return true;
      lastKey = key;
      lastAt = now;
      return false;
    },
  };
};
