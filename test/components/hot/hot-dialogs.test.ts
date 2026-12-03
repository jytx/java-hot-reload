/**
 * @file 热更新页确认框与差异视图测试：Esc/遮罩取消、快照展示、行号版本标识
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import DiffConfirm from '../../../src/components/hot/DiffConfirm.vue';
import DiffView from '../../../src/components/hot/DiffView.vue';
import HotPanel from '../../../src/components/hot/HotPanel.vue';
import { useHotRun } from '../../../src/composables/useHotRun';
import { useConfig } from '../../../src/composables/useConfig';
import { installHotHost, SAMPLE } from '../../composables/use-hot-run.fixture';
import { makeServer } from '../../helpers';

const diffProps = {
  className: 'com.x.A', classCount: 1, serverCount: 1, nodeCount: 1,
  prodServerNames: ['192.168.1.101'], diffs: [], contextLines: 3,
};

let panel: VueWrapper | null = null;

beforeEach(() => {
  useHotRun().reset();
  installHotHost();
  useConfig().saveLastFile('');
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
});

describe('DiffView', () => {
  it('删除行与新增行分别标旧/新行号', () => {
    const wrapper = mount(DiffView, {
      props: {
        contextLines: 3,
        diffs: [{ serverId: 's1', serverName: 's1', pid: 1, ok: true, error: null, oldSource: '旧行\n', newSource: '新行\n' }],
      },
    });
    expect(wrapper.find('.diff-line.del .diff-ln').text()).toBe('旧1');
    expect(wrapper.find('.diff-line.add .diff-ln').text()).toBe('新1');
  });
});

describe('HotPanel 生产确认路径', () => {
  it('确认框使用 start 快照，取消后主按钮恢复可用', async () => {
    useConfig().saveServers([
      makeServer({ id: 's1', name: '192.168.1.101', host: '192.168.1.101', username: 'root', env: 'prod' }),
    ]);
    const hot = useHotRun();
    panel = mount(HotPanel, { attachTo: document.body });
    await flushPromises();
    await hot.submit(SAMPLE);
    await hot.start();
    await nextTick();

    const dialog = panel.findComponent(DiffConfirm);
    expect(dialog.exists()).toBe(true);
    hot.nodes.value[1]!.selected = false;
    await nextTick();
    expect(dialog.props('nodeCount')).toBe(2);
    expect(dialog.props('serverCount')).toBe(1);
    expect(dialog.props('prodServerNames')).toEqual(['192.168.1.101']);

    dialog.vm.$emit('cancel');
    await nextTick();
    expect(hot.phase.value).toBe('ready');
    expect(hot.canStart.value).toBe(true);
  });
});
