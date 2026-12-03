/**
 * @file 台账页组件的单测（二）：标记已发布、双击保护
 *
 * 这一行标记后仍留在原位（行不移动，连点两下只会点到同一条），所以第二下会把刚标好的记录改回未发布——
 * 评审问题 L23。双击的后半下由点击守卫拦下（src/components/common/click-guard.ts）。
 * 夹具在 ledger-test-helpers.ts，与 ledger-panel.test.ts 共用。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type VueWrapper } from '@vue/test-utils';
import { useToast } from '../../src/composables/useToast';
import { makeRecords, mountLedgerPanel, releasedIdsOf, type HostMock } from './ledger-test-helpers';

/** 可拨动的时钟：双击窗口靠它推进 */
interface Clock {
  /** 把时钟往前拨 */
  advance(ms: number): void;
}

/**
 * 把 Date.now 固定在一个可控的时钟上（从 10_000 毫秒起步）
 * @returns 可拨动的时钟
 */
const freezeClock = (): Clock => {
  const at = { value: 10_000 };
  vi.spyOn(Date, 'now').mockImplementation(() => at.value);
  return {
    advance: (ms: number): void => {
      at.value += ms;
    },
  };
};

describe('台账页的「标记已发布」', () => {
  let host: HostMock;
  let wrapper: VueWrapper;
  let clock: Clock;

  beforeEach(() => {
    // 时钟要在挂载之前固定：Vue 给每个监听器记下附加的时刻，并丢弃「时刻更早」的事件，
    // 挂载之后再把 Date.now 拨回过去，点击会被当成附加之前发生的事而无人处理
    clock = freezeClock();
    ({ host, wrapper } = mountLedgerPanel(makeRecords()));
  });

  afterEach(() => {
    wrapper.unmount();
    useToast().hide();
    vi.restoreAllMocks();
  });

  /** 第一条记录的「标记已发布」按钮 */
  const firstToggle = (): ReturnType<VueWrapper['find']> =>
    wrapper.findAll('.rec')[0]!.find('[data-action="toggle-released"]');

  it('点「标记已发布」：落库；这一行仍留在列表里，未发布数减一', async () => {
    await firstToggle().trigger('click');

    expect(releasedIdsOf(host)).toEqual(['r-new', 'r-released']);
    // 行不消失：列表长度不变，第一条仍是刚标记的那条
    expect(wrapper.findAll('.rec')).toHaveLength(2);
    expect(wrapper.findAll('.rec')[0]?.text()).toContain('已发布');
    expect(wrapper.find('.panel .between').text()).toContain('共 3 条，其中未发布 1 条');
  });

  it('双击「标记已发布」：第二下被忽略，记录仍是已发布，另一条也没被动过', async () => {
    await firstToggle().trigger('click');
    // 标记后这一行没消失，第二下仍然落在同一条记录上（而不是上移后的下一条）
    expect(wrapper.findAll('.rec')).toHaveLength(2);
    await firstToggle().trigger('click');

    // 第二下是双击的后半下：不能把刚标好的记录改回未发布
    expect(wrapper.findAll('.rec')).toHaveLength(2);
    expect(wrapper.findAll('.rec')[0]?.text()).toContain('已发布');
    expect(wrapper.findAll('.rec')[1]?.text()).toContain('未发布');
    expect(wrapper.find('.toast').text()).toContain('已标记为已发布');
    expect(releasedIdsOf(host)).toEqual(['r-new', 'r-released']);
  });

  it('隔了足够久再点「标记已发布」才是有意的取消标记', async () => {
    await firstToggle().trigger('click');
    clock.advance(700);
    await firstToggle().trigger('click');

    expect(wrapper.findAll('.rec')[0]?.text()).toContain('未发布');
    expect(wrapper.find('.toast').text()).toContain('已取消「已发布」标记');
    expect(releasedIdsOf(host)).toEqual(['r-released']);
  });
});
