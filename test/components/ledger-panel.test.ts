/**
 * @file 台账页组件的单测（一）：默认筛选、时间倒序、复制、删除二次确认、宿主不可用时的表现
 *
 * 「标记已发布」与它的双击保护在 ledger-panel-release.test.ts 里（那边共用同一套夹具 ledger-test-helpers.ts）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import LedgerPanel from '../../src/components/ledger/LedgerPanel.vue';
import { useConfig } from '../../src/composables/useConfig';
import { useToast } from '../../src/composables/useToast';
import { STORAGE_KEYS } from '../../src/core/storage';
import type { LedgerRecord } from '../../src/types/config';
import { makeLedgerRecord } from '../helpers';
import { installHost, makeRecords, type HostMock } from './ledger-test-helpers';

describe('台账页', () => {
  let host: HostMock;

  beforeEach(() => {
    host = installHost(makeRecords());
    useConfig().reload();
  });

  afterEach(() => {
    useToast().hide();
    vi.restoreAllMocks();
  });

  /** 挂载台账页 */
  const mountPanel = (): VueWrapper => mount(LedgerPanel);

  it('默认只看未发布，列表按时间倒序，顶部给出统计', () => {
    const wrapper = mountPanel();
    const records = wrapper.findAll('.rec');
    expect(records).toHaveLength(2);
    expect(records[0].text()).toContain('com.example.Newest');
    expect(records[1].text()).toContain('com.example.Oldest');
    expect(wrapper.find('.panel .between').text()).toContain('共 3 条，其中未发布 2 条');
    wrapper.unmount();
  });

  it('取消「仅看未发布」后已发布的记录也显示出来', async () => {
    const wrapper = mountPanel();
    await wrapper.find('input[data-role="only-unreleased"]').setValue(false);
    const records = wrapper.findAll('.rec');
    expect(records).toHaveLength(3);
    expect(records[1].text()).toContain('com.example.Released');
    expect(records[1].text()).toContain('已发布');
    wrapper.unmount();
  });

  it('每条记录显示时间、项目与模块、类全名、class 数、节点结果与成功率', () => {
    const wrapper = mountPanel();
    const newest = wrapper.findAll('.rec')[0];
    expect(newest.text()).toContain('DemoProject / demo-order');
    expect(newest.text()).toContain('com.example.Newest');
    expect(newest.text()).toContain('2 个 class');
    expect(newest.text()).toContain('101：');
    expect(newest.text()).toContain('31012 成功');
    expect(newest.text()).toContain('成功 1/1（100%）');
    expect(newest.text()).toContain('38 秒');
    wrapper.unmount();
  });

  it('记了差异的记录可以展开查看改动；没记差异的写明原因', async () => {
    const diffed = makeLedgerRecord({
      id: 'r-diff',
      at: 4000,
      classNames: ['com.example.Diffed'],
      diffs: [
        {
          className: 'com.example.Diffed',
          serverId: 's1',
          serverName: '192.168.1.101',
          pid: 31012,
          error: null,
          lines: [
            { change: 'del', lineNumber: 11, text: 'return price;' },
            { change: 'add', lineNumber: 11, text: 'return price * 2;' },
          ],
        },
      ],
    });
    const plain = makeLedgerRecord({ id: 'r-plain', at: 3000, classNames: ['com.example.Plain'] });
    host = installHost([diffed, plain]);
    useConfig().reload();
    const wrapper = mountPanel();
    const rows = wrapper.findAll('.rec');
    const diffedRow = rows[0];
    // 差异默认收起：台账一屏要放得下多条记录
    expect(diffedRow.find('.ledger-diff').exists()).toBe(false);
    expect(diffedRow.text()).toContain('查看差异');
    await diffedRow.find('[data-action="toggle-diff"]').trigger('click');
    const diff = diffedRow.find('.ledger-diff');
    expect(diff.exists()).toBe(true);
    expect(diff.text()).toContain('com.example.Diffed');
    expect(diff.text()).toContain('return price * 2;');
    // 没记差异的记录说明白为什么没有
    expect(rows[1].text()).toContain('未记录差异');
    wrapper.unmount();
  });

  it('点「复制」：把这条记录的可读文本复制到剪贴板', async () => {
    const wrapper = mountPanel();
    await wrapper.findAll('.rec')[0].find('[data-action="copy"]').trigger('click');
    expect(host.copied).toHaveLength(1);
    expect(host.copied[0]).toContain('类：com.example.Newest');
    expect(host.copied[0]).toContain('状态：未发布');
    wrapper.unmount();
  });

  it('勾选记录后点「复制选中」：只复制勾选的可见记录', async () => {
    const wrapper = mountPanel();
    const copySelected = wrapper.find('[data-action="copy-selected"]');
    expect(copySelected.attributes('disabled')).toBeDefined();

    await wrapper.findAll('[data-role="select-record"]')[0].setValue(true);
    await wrapper.findAll('[data-role="select-record"]')[1].setValue(true);
    expect(copySelected.attributes('disabled')).toBeUndefined();
    await copySelected.trigger('click');

    expect(host.copied).toHaveLength(1);
    expect(host.copied[0]).toContain('com.example.Newest');
    expect(host.copied[0]).toContain('com.example.Oldest');
    expect(host.copied[0]).not.toContain('com.example.Released');
    expect(wrapper.find('.toast').text()).toContain('已复制选中记录（2 条）');
    wrapper.unmount();
  });

  it('切换筛选时清掉勾选，避免复制到已经隐藏的记录', async () => {
    const wrapper = mountPanel();
    await wrapper.findAll('[data-role="select-record"]')[0].setValue(true);
    expect(wrapper.find('[data-action="copy-selected"]').attributes('disabled')).toBeUndefined();

    await wrapper.find('input[data-role="only-unreleased"]').setValue(false);

    expect(wrapper.find('[data-action="copy-selected"]').attributes('disabled')).toBeDefined();
    expect(wrapper.findAll('[data-role="select-record"]').every((item) => !(item.element as HTMLInputElement).checked)).toBe(true);
    wrapper.unmount();
  });

  it('宿主不可用时不做复制，也不谎报复制成功', async () => {
    window.services = undefined;
    const wrapper = mountPanel();
    await wrapper.findAll('.rec')[0].find('[data-action="copy"]').trigger('click');
    expect(host.copied).toHaveLength(0);
    expect(wrapper.find('.toast').text()).toContain('复制失败');
    wrapper.unmount();
  });

  it('宿主不可用时不落库，也不谎报保存成功', async () => {
    window.services = undefined;
    const wrapper = mountPanel();
    await wrapper.findAll('.rec')[0].find('[data-action="toggle-released"]').trigger('click');
    const stored = JSON.parse(String(host.storage.get(STORAGE_KEYS.ledger))) as LedgerRecord[];
    expect(stored.find((record) => record.id === 'r-new')?.released).toBe(false);
    expect(wrapper.find('.toast').text()).toContain('保存失败');
    wrapper.unmount();
  });

  it('打开删除确认前清除上一次操作的 toast', async () => {
    const wrapper = mountPanel();
    await wrapper.findAll('.rec')[0].find('[data-action="toggle-released"]').trigger('click');
    expect(wrapper.find('.toast').exists()).toBe(true);

    await wrapper.findAll('.rec')[0].find('[data-action="remove"]').trigger('click');

    expect(wrapper.find('.dialog').exists()).toBe(true);
    expect(wrapper.find('.toast').exists()).toBe(false);
    wrapper.unmount();
  });

  it('点「删除记录」先弹二次确认：取消后记录还在，确认后删除并落库', async () => {
    const wrapper = mountPanel();
    await wrapper.findAll('.rec')[0].find('[data-action="remove"]').trigger('click');
    expect(wrapper.find('.dialog').exists()).toBe(true);
    // 确认文案要能分辨是哪一条：时间、项目与模块、类、服务器都要有
    const message = wrapper.find('.dialog').text();
    expect(message).toContain('com.example.Newest');
    expect(message).toContain('DemoProject / demo-order');
    expect(message).toContain('192.168.1.101');
    expect(message).toContain('删除后无法恢复');

    // 取消：数据不动
    const buttons = wrapper.findAll('.dialog .btn');
    await buttons[0].trigger('click');
    expect(wrapper.find('.dialog').exists()).toBe(false);
    expect(wrapper.findAll('.rec')).toHaveLength(2);

    // 再删一次并确认
    await wrapper.findAll('.rec')[0].find('[data-action="remove"]').trigger('click');
    const confirmButtons = wrapper.findAll('.dialog .btn');
    await confirmButtons[1].trigger('click');
    expect(wrapper.find('.dialog').exists()).toBe(false);
    expect(wrapper.findAll('.rec')).toHaveLength(1);
    const stored = JSON.parse(String(host.storage.get(STORAGE_KEYS.ledger))) as LedgerRecord[];
    expect(stored.map((record) => record.id)).toEqual(['r-released', 'r-old']);
    wrapper.unmount();
  });

  it('落库失败时不改数据，并提示失败原因', async () => {
    const wrapper = mountPanel();
    const utools = window.utools;
    if (utools === undefined) throw new Error('宿主未安装');
    utools.dbStorage.setItem = (): void => {
      throw new Error('disk full');
    };
    await wrapper.findAll('.rec')[0].find('[data-action="toggle-released"]').trigger('click');
    // 内存状态没变：这条记录仍是未发布
    expect(wrapper.findAll('.rec')).toHaveLength(2);
    expect(wrapper.find('.rec .badge').text()).toBe('未发布');
    expect(wrapper.find('.toast').text()).toContain('保存失败');
    wrapper.unmount();
  });

  it('一条记录都没有时给出「还没有热更新记录」的引导', () => {
    installHost([]);
    useConfig().reload();
    const wrapper = mountPanel();
    expect(wrapper.find('.empty').text()).toContain('还没有热更新记录');
    expect(wrapper.findAll('.rec')).toHaveLength(0);
    wrapper.unmount();
  });
});
