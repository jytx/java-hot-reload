/**
 * @file 热更新页补充测试的公共装置：每个用例前后复位页面状态并换一套新的假宿主
 *
 * test/composables/ 目录已满 8 个文件，热更新页的补充用例放在这个子目录下；
 * 假宿主与预置数据仍在上一级的 use-hot-run.fixture.ts。
 */
import { afterEach, beforeEach, vi } from 'vitest';
import type { Mock } from 'vitest';
import { useHotRun as useHotRunState } from '../../../src/composables/useHotRun';
import { useToast } from '../../../src/composables/useToast';
import { installHotHost, type HotHostMock } from '../use-hot-run.fixture';

// 可手动结束的 Promise 是各页测试共用的装置，定义在 test/helpers.ts；这里转出去，热更新页的测试从本文件引入
export { deferred, type Deferred } from '../../helpers';

/** 测试上下文：取当前用例的假宿主 */
export interface HotTestContext {
  /** 当前用例装好的假宿主（beforeEach 之后才可用） */
  readonly host: () => HotHostMock;
}

/**
 * 注册热更新页测试的前后处理：用例前复位状态并装假宿主，用例后退订、复位并还原 mock
 * @returns 测试上下文
 */
export const useHotTestContext = (): HotTestContext => {
  let current: HotHostMock | null = null;
  beforeEach(() => {
    useHotRunState().reset();
    current = installHotHost();
  });
  afterEach(() => {
    useToast().hide();
    useHotRunState().dispose();
    useHotRunState().reset();
    vi.restoreAllMocks();
  });
  return {
    host: () => {
      if (current === null) throw new Error('假宿主还没装上：只能在用例里取');
      return current;
    },
  };
};

/** 取某个 mock 被调用的第 index 次的第一个参数（断言请求内容用） */
export const firstArgOf = <T>(mock: Mock, index: number): T => mock.mock.calls[index]?.[0] as T;
