/**
 * @file 热更新页确认框与差异视图测试：Esc/遮罩取消、快照展示、行号版本标识
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import DiffConfirm from '../../../src/components/hot/dialogs/DiffConfirm.vue';
import DiffPreviewDialog from '../../../src/components/hot/dialogs/DiffPreviewDialog.vue';
import DiffView from '../../../src/components/hot/DiffView.vue';
import HotPanel from '../../../src/components/hot/HotPanel.vue';
import { useHotRun } from '../../../src/composables/useHotRun';
import { useConfig } from '../../../src/composables/useConfig';
import { installHotHost, SAMPLE, submitAndProbe } from '../../composables/use-hot-run.fixture';
import { makeServer } from '../../helpers';
import type { DiffSource } from '../../../src/types/run';

const diffProps = {
  classNames: ['com.x.A'], classCount: 1, serverCount: 1, nodeCount: 1,
  compareServerNames: ['192.168.1.101'], diffs: [], contextLines: 3,
};

/** 一条成功的差异源 */
const diffOf = (className: string, oldSource: string, newSource: string): DiffSource => ({
  className,
  serverId: 's1',
  serverName: 's1',
  pid: 1,
  ok: true,
  error: null,
  oldSource,
  newSource,
});

let panel: VueWrapper | null = null;

beforeEach(() => {
  useHotRun().reset();
  installHotHost();
  useConfig().saveLastFiles([]);
});

afterEach(() => {
  panel?.unmount();
  panel = null;
  useHotRun().dispose();
  useHotRun().reset();
});

describe('DiffConfirm', () => {
  it('点击遮罩与按 Esc 都会派发取消', async () => {
    const wrapper = mount(DiffConfirm, { props: diffProps, attachTo: document.body });
    await wrapper.find('.mask').trigger('click');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(wrapper.emitted('cancel')).toHaveLength(2);
    wrapper.unmount();
  });

  it('点击确认执行只派发一次 confirm', async () => {
    const wrapper = mount(DiffConfirm, { props: diffProps });
    await wrapper.find('[data-action="confirm"]').trigger('click');
    expect(wrapper.emitted('confirm')).toHaveLength(1);
  });

  it('只有一个类时标题写类名与 class 数；一次热更多个类时列出全部类名', () => {
    const single = mount(DiffConfirm, { props: { ...diffProps, classCount: 3 } });
    expect(single.find('.dlg-text').text()).toContain('com.x.A');
    expect(single.find('.dlg-text').text()).toContain('3 个 class');
    expect(single.find('[data-role="class-list"]').exists()).toBe(false);
    single.unmount();

    const multi = mount(DiffConfirm, {
      props: { ...diffProps, classNames: ['com.x.A', 'com.x.dao.B'], classCount: 5 },
    });
    expect(multi.find('.dlg-text').text()).toContain('2 个类');
    expect(multi.find('.dlg-text').text()).toContain('5 个 class');
    const listed = multi.findAll('[data-role="class-list"] li').map((item) => item.text());
    expect(listed).toEqual(['com.x.A', 'com.x.dao.B']);
    multi.unmount();
  });
});

describe('DiffView', () => {
  it('删除行与新增行分别标旧/新行号', () => {
    const wrapper = mount(DiffView, {
      props: { contextLines: 3, diffs: [diffOf('com.x.A', '旧行\n', '新行\n')] },
    });
    expect(wrapper.find('.diff-line.del .diff-ln').text()).toBe('旧1');
    expect(wrapper.find('.diff-line.add .diff-ln').text()).toBe('新1');
    // 只有一个类时不显示类名小节标题（确认框的标题已经说了）
    expect(wrapper.find('.diff-class-name').exists()).toBe(false);
  });

  it('一次热更多个类时按类分节，每节里再按服务器合并；每节标出是哪个类', () => {
    const wrapper = mount(DiffView, {
      props: {
        contextLines: 3,
        diffs: [
          diffOf('com.x.A', '旧行\n', '新行\n'),
          { ...diffOf('com.x.dao.B', '', ''), serverId: 's2', serverName: 's2' },
        ],
      },
    });
    const sections = wrapper.findAll('.diff-class');
    expect(sections.map((section) => section.attributes('data-class-name'))).toEqual(['com.x.A', 'com.x.dao.B']);
    expect(sections[0].find('.diff-class-name').text()).toContain('com.x.A');
    // A 有变更：有差异行；B 两端一致：显示「一致」的说明
    expect(sections[0].find('.diff-line.add').exists()).toBe(true);
    expect(sections[1].text()).toContain('当前版本与本地编译结果一致');
  });

  it('某个类在某台服务器取差异失败时那一节写明原因，其它类照常', () => {
    const failed: DiffSource = {
      className: 'com.x.dao.B',
      serverId: 's1',
      serverName: 's1',
      pid: 1,
      ok: false,
      error: 'dump 失败：No class found for: com.x.dao.B',
      oldSource: '',
      newSource: '',
    };
    const wrapper = mount(DiffView, {
      props: { contextLines: 3, diffs: [diffOf('com.x.A', '旧行\n', '新行\n'), failed] },
    });
    const sections = wrapper.findAll('.diff-class');
    expect(sections[0].find('.diff-error').exists()).toBe(false);
    expect(sections[1].find('.diff-error').text()).toContain('dump 失败');
  });
});

describe('DiffPreviewDialog（「代码差异」只读预览框）', () => {
  const previewProps = {
    classNames: ['com.x.A'],
    classCount: 1,
    serverCount: 1,
    nodeCount: 1,
    diffs: [diffOf('com.x.A', '旧行\n', '新行\n')],
    contextLines: 3,
  };

  it('标题写明「代码差异」，并说明不会替换任何 class', () => {
    const wrapper = mount(DiffPreviewDialog, { props: previewProps });
    expect(wrapper.find('.dlg-title').text()).toBe('代码差异');
    expect(wrapper.text()).toContain('本次不会替换任何 class');
    expect(wrapper.text()).toContain('也不记入台账');
    wrapper.unmount();
  });

  it('只有「关闭」一个按钮：没有「确认执行」', () => {
    const wrapper = mount(DiffPreviewDialog, { props: previewProps });
    expect(wrapper.find('[data-action="close-diff"]').exists()).toBe(true);
    expect(wrapper.find('[data-action="confirm"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('点「关闭」与按 Esc 都派发关闭', async () => {
    const wrapper = mount(DiffPreviewDialog, { props: previewProps, attachTo: document.body });
    await wrapper.find('[data-action="close-diff"]').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    expect(wrapper.emitted('close')).toHaveLength(2);
    wrapper.unmount();
  });

  it('正文展示差异：变更行与增删统计都在', () => {
    const wrapper = mount(DiffPreviewDialog, { props: previewProps });
    expect(wrapper.find('.diff-line.add').exists()).toBe(true);
    expect(wrapper.find('.diff-line.del').exists()).toBe(true);
    expect(wrapper.find('.ok-text').text()).toContain('+1');
    expect(wrapper.find('.danger-text').text()).toContain('−1');
    wrapper.unmount();
  });

  it('一次编译多个类时列出全部类名', () => {
    const wrapper = mount(DiffPreviewDialog, {
      props: {
        ...previewProps,
        classNames: ['com.x.A', 'com.x.dao.B'],
        classCount: 3,
        diffs: [diffOf('com.x.A', '旧行\n', '新行\n'), diffOf('com.x.dao.B', '旧行\n', '新行\n')],
      },
    });
    const classes = wrapper.findAll('[data-role="class-list"] li').map((item) => item.text());
    expect(classes).toEqual(['com.x.A', 'com.x.dao.B']);
    wrapper.unmount();
  });
});

describe('HotPanel 生产确认路径', () => {
  it('确认框使用 start 快照，取消后主按钮恢复可用', async () => {
    useConfig().saveServers([
      makeServer({ id: 's1', name: '192.168.1.101', host: '192.168.1.101', username: 'root', env: '生产', compareBeforeApply: true }),
    ]);
    const hot = useHotRun();
    panel = mount(HotPanel, { attachTo: document.body });
    await flushPromises();
    await submitAndProbe(hot, SAMPLE);
    await hot.start();
    await nextTick();

    const dialog = panel.findComponent(DiffConfirm);
    expect(dialog.exists()).toBe(true);
    hot.nodes.value[1]!.selected = false;
    await nextTick();
    expect(dialog.props('nodeCount')).toBe(2);
    expect(dialog.props('serverCount')).toBe(1);
    expect(dialog.props('compareServerNames')).toEqual(['192.168.1.101']);

    dialog.vm.$emit('cancel');
    await nextTick();
    expect(hot.phase.value).toBe('ready');
    expect(hot.canStart.value).toBe(true);
  });
});
