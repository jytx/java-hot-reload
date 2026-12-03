/**
 * @file useNav 测试：页签切换与跳转参数
 */
import { describe, expect, it } from 'vitest';
import { TABS, useNav } from '../../src/composables/useNav';

describe('useNav', () => {
  it('默认停在热更新页签，不带参数', () => {
    const nav = useNav();
    expect(nav.tab.value).toBe('hot');
    expect(nav.params.value).toEqual({});
  });

  it('goTo 切换页签并整体替换参数：不带参数的跳转等于清空', () => {
    const nav = useNav();
    nav.goTo('arthas', { preselectServerIds: ['s1', 's2'] });
    expect(nav.tab.value).toBe('arthas');
    expect(nav.params.value).toEqual({ preselectServerIds: ['s1', 's2'] });
    nav.goTo('servers');
    expect(nav.tab.value).toBe('servers');
    expect(nav.params.value).toEqual({});
  });

  it('任何地方调用 useNav 拿到的都是同一组状态', () => {
    const first = useNav();
    const second = useNav();
    expect(first.tab).toBe(second.tab);
    expect(first.params).toBe(second.params);
    first.goTo('ledger');
    expect(second.tab.value).toBe('ledger');
  });

  it('goTo 每次生成新的参数对象，不对旧对象就地修改', () => {
    const nav = useNav();
    const before = nav.params.value;
    nav.goTo('arthas', { preselectServerIds: ['s1'] });
    expect(nav.params.value).not.toBe(before);
    expect(before).toEqual({});
  });

  it('TABS 的顺序即页签栏顺序，id 与五个页根组件一一对应', () => {
    expect(TABS.map((item) => item.id)).toEqual(['hot', 'ledger', 'servers', 'projects', 'arthas']);
    expect(TABS.map((item) => item.label)).toEqual(['热更新', '台账', '服务器', '项目', 'Arthas']);
  });
});
