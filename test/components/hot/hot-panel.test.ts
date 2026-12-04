/**
 * @file 热更新页根组件（HotPanel）的测试：主按钮双击、事件订阅常驻、插件进入事件只注册一次、日志 warn 行样式
 *
 * 对应评审问题 M10（一键热更新双击变中止）、M13（事件订阅跟组件生命周期、onPluginEnter 在挂载路径注册）、
 * L27（warn 日志无样式）。假宿主在 ../../composables/use-hot-run.fixture.ts。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import HotPanel from '../../../src/components/hot/HotPanel.vue';
import RunLog from '../../../src/components/hot/RunLog.vue';
import { useHotRun } from '../../../src/composables/useHotRun';
import { useConfig } from '../../../src/composables/useConfig';
import { installHotHost, makePrepareResult, submitAndProbe, SAMPLE, type HotHostMock } from '../../composables/use-hot-run.fixture';
import { deferred, firstArgOf } from '../../composables/hot/hot-test-context';
import type { PrepareRequest, PrepareResult } from '../../../src/types/run';
import type { LaunchParam } from '../../../src/types/host';

/** 全局样式表：日志行的配色规则写在这里（测试从插件目录启动，cwd 就是插件根目录） */
const MAIN_CSS = resolve(process.cwd(), 'src/styles/main.css');

let host: HotHostMock;
let panel: VueWrapper | null = null;

beforeEach(() => {
  useHotRun().reset();
  host = installHotHost();
  useConfig().saveLastFiles([]);
});

afterEach(() => {
  panel?.unmount();
  panel = null;
  useHotRun().dispose();
  useHotRun().reset();
  vi.restoreAllMocks();
});

/** 挂载面板并等它完成初始化 */
const mountPanel = async (): Promise<VueWrapper> => {
  panel = mount(HotPanel, { attachTo: document.body });
  await flushPromises();
  return panel;
};

describe('主按钮', () => {
  it('双击「一键热更新」：第二下落在按钮已变成「中止」之后，不会刚启动就被中止', async () => {
    let now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    const pending = deferred<PrepareResult>();
    host.prepare.mockReturnValue(pending.promise);
    const wrapper = await mountPanel();
    const button = wrapper.find('[data-action="run"]');

    await button.trigger('click');
    await vi.waitFor(() => expect(host.prepare).toHaveBeenCalledTimes(1));
    await nextTick();
    expect(button.text()).toBe('中止');

    // 双击的第二下：距第一下不到 600 毫秒
    await button.trigger('click');
    expect(host.cancelRun).not.toHaveBeenCalled();
    expect(hot.logs.value.some((line) => line.text.startsWith('已请求中止'))).toBe(false);

    // 超过双击窗口后再点，才是真的要中止
    now += 700;
    await button.trigger('click');
    expect(host.cancelRun).toHaveBeenCalledTimes(1);

    const request = firstArgOf<PrepareRequest>(host.prepare, 0);
    pending.resolve({ ...makePrepareResult(), buildId: request.buildId });
    await flushPromises();
  });

  it('连点两下只开一个批次', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    const pending = deferred<PrepareResult>();
    host.prepare.mockReturnValue(pending.promise);
    const wrapper = await mountPanel();
    const button = wrapper.find('[data-action="run"]');

    await button.trigger('click');
    await button.trigger('click');
    await vi.waitFor(() => expect(host.prepare).toHaveBeenCalledTimes(1));
    await flushPromises();

    expect(host.prepare).toHaveBeenCalledTimes(1);
    expect(host.cancelRun).not.toHaveBeenCalled();
    expect(hot.phase.value).toBe('preparing');
    const request = firstArgOf<PrepareRequest>(host.prepare, 0);
    pending.resolve({ ...makePrepareResult(), buildId: request.buildId });
    await flushPromises();
  });
});

describe('执行区的两个入口', () => {
  it('「代码差异」按钮在「一键热更新」前面', async () => {
    const wrapper = await mountPanel();
    const actions = wrapper.findAll('.step-execute .step-head button').map((button) => button.attributes('data-action'));
    expect(actions).toEqual(['select-first', 'preview-diff', 'run']);
  });

  it('没选文件时两个按钮都不可用', async () => {
    const wrapper = await mountPanel();
    expect(wrapper.find('[data-action="preview-diff"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-action="run"]').attributes('disabled')).toBeDefined();
  });

  it('点「代码差异」走取差异，弹出只读预览框', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    const wrapper = await mountPanel();

    await wrapper.find('[data-action="preview-diff"]').trigger('click');
    await vi.waitFor(() => expect(host.prepare).toHaveBeenCalledTimes(1));
    await flushPromises();

    expect(host.execute).not.toHaveBeenCalled();
    expect(wrapper.findComponent({ name: 'DiffPreviewDialog' }).exists()).toBe(true);
    // 预览框里只有「关闭」，没有「确认执行」
    expect(wrapper.find('[data-action="close-diff"]').exists()).toBe(true);
    expect(wrapper.find('[data-action="confirm"]').exists()).toBe(false);
  });
});

describe('文件行的「刷新」', () => {
  it('点一下：重新读那个文件，并按内容里的包名与类名修正类全名', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    host.readTextFile.mockResolvedValue(
      'package com.other.pkg;\n\npublic class SaleOrderService { }\n',
    );
    const wrapper = await mountPanel();

    await wrapper.find('[data-action="refresh-file"]').trigger('click');
    await flushPromises();

    expect(host.readTextFile).toHaveBeenCalledWith(SAMPLE);
    expect(hot.files.value[0]?.className).toBe('com.other.pkg.SaleOrderService');
  });

  it('文件读不到时从列表里移除', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    host.readTextFile.mockResolvedValue(null);
    const wrapper = await mountPanel();

    await wrapper.find('[data-action="refresh-file"]').trigger('click');
    await flushPromises();

    expect(hot.files.value).toHaveLength(0);
  });
});

describe('事件订阅常驻', () => {
  it('面板卸载后宿主推来的日志仍然写进状态', async () => {
    const hot = useHotRun();
    await submitAndProbe(hot, SAMPLE);
    const pending = deferred<PrepareResult>();
    host.prepare.mockReturnValue(pending.promise);
    const wrapper = await mountPanel();
    const running = hot.start();
    await vi.waitFor(() => expect(host.prepare).toHaveBeenCalledTimes(1));
    const buildId = firstArgOf<PrepareRequest>(host.prepare, 0).buildId;

    // 去别的页签：面板被卸载
    wrapper.unmount();
    panel = null;
    document.dispatchEvent(
      new CustomEvent('hr:log', { detail: { buildId, line: { time: 1, level: 'info', text: '编译完成' } } }),
    );

    expect(hot.logs.value.some((line) => line.text === '编译完成')).toBe(true);
    const request = firstArgOf<PrepareRequest>(host.prepare, 0);
    pending.resolve({ ...makePrepareResult(), buildId: request.buildId });
    await running;
  });

  it('反复挂载卸载面板，插件进入事件只注册一次，进入时照常自动填入', async () => {
    const onPluginEnter = vi.fn();
    window.utools = { ...host.utools, onPluginEnter };
    for (let round = 0; round < 3; round += 1) {
      const wrapper = await mountPanel();
      wrapper.unmount();
      panel = null;
    }

    expect(onPluginEnter).toHaveBeenCalledTimes(1);
    const callback = onPluginEnter.mock.calls[0]?.[0] as (payload: LaunchParam) => void;
    host.readClipboard.mockReturnValue(SAMPLE);
    callback({ code: '', type: 'text', payload: '' });
    await flushPromises();

    expect(useHotRun().files.value.map((file) => file.path)).toEqual([SAMPLE]);
  });
});

describe('执行日志的 warn 行', () => {
  it('warn 行带上 warn 类名', () => {
    const wrapper = mount(RunLog, {
      props: { logs: [{ time: 1, level: 'warn', text: '已请求中止' }] },
    });
    expect(wrapper.find('.log-line.warn .log-text.warn').text()).toBe('已请求中止');
    wrapper.unmount();
  });

  it('全局样式表里有 warn 行的专属配色（与成功绿、失败红并列）', () => {
    const css = readFileSync(MAIN_CSS, 'utf8');
    expect(css).toMatch(/\.log-line\.warn\s+\.log-text,\s*\.log-text\.warn\s*\{\s*color:\s*#(?:[0-9a-f]{3}){1,2};/);
  });
});
