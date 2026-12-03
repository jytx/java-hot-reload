/**
 * @file 模块绑定表的组件测试：结论过期、属主拦截、并发探测合并、探测超时、服务器缺失
 *
 * 表单里的行数据由父组件持有，这里直接给 ModuleBindingTable 传一份响应式数组；
 * 宿主的探测能力用假的 window.services 顶上（useProbe 走的就是它）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { reactive } from 'vue';
import type { ProbeResult } from '../../../src/types/probe';
import type { ModuleBinding, ServerConfig } from '../../../src/types/config';
import ModuleBindingTable from '../../../src/components/project/ModuleBindingTable.vue';
import { useNav } from '../../../src/composables/useNav';
import { useProbe } from '../../../src/composables/useProbe';
import { makeModule, makeServer } from '../../helpers';

/** 探测结果：两个 demo-order 进程（属主 app）与一个 demo-base 进程 */
const okResult = (): ProbeResult => ({
  ok: true,
  processes: [
    { pid: 31012, user: 'app', command: 'java -jar /app/demo/demo-order.jar', startedAt: 'Sat Nov 28 09:12:10 2026' },
    { pid: 31055, user: 'app', command: 'java -jar /app/demo-2/demo-order.jar', startedAt: 'Sat Nov 28 09:12:41 2026' },
    { pid: 22031, user: 'app', command: 'java -jar /app/base/demo-base.jar', startedAt: 'Sat Nov 28 09:13:05 2026' },
  ],
  env: {
    javaVersion: '1.8.0_332',
    arthasVersions: ['3.7.3'],
    bootJarExists: true,
    bootJarMajorVersion: 3,
    hasUnzip: true,
    hasJar: true,
  },
});

/** 探测的桩：默认返回上面的结果 */
const probeMock = vi.fn(async (): Promise<ProbeResult> => okResult());

beforeEach(() => {
  window.services = { probe: probeMock } as unknown as NonNullable<typeof window.services>;
  probeMock.mockReset();
  probeMock.mockImplementation(async (): Promise<ProbeResult> => okResult());
  useProbe().invalidateAll();
  useNav().goTo('hot', {});
});

afterEach(() => {
  delete window.services;
  vi.useRealTimers();
  document.body.innerHTML = '';
});

/** 挂一张绑定表：模块行与服务器清单 */
const mountTable = (modules: ModuleBinding[], servers: ServerConfig[]): VueWrapper =>
  mount(ModuleBindingTable, {
    props: {
      modules,
      servers,
      'onUpdate:modules': (next: ModuleBinding[]): void => {
        modules.splice(0, modules.length, ...next);
      },
    },
  });

describe('测试匹配的结论', () => {
  it('匹配上时显示匹配到的进程数与测试时用的特征', async () => {
    const modules = reactive([makeModule({ id: 'm1', moduleDir: 'demo-order', serverIds: ['s1'] })]);
    const wrapper = mountTable(modules, [makeServer({ id: 's1', name: '192.168.1.101', username: 'root' })]);
    await wrapper.find('[data-action="test-match"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('匹配到 2 个进程');
    expect(wrapper.text()).toContain('java.*demo-order');
    wrapper.unmount();
  });

  it('改了进程特征之后，旧结论标成过期，不再显示绿色的匹配结论', async () => {
    const modules = reactive([makeModule({ id: 'm1', moduleDir: 'demo-order', serverIds: ['s1'] })]);
    const wrapper = mountTable(modules, [makeServer({ id: 's1', name: '192.168.1.101', username: 'root' })]);
    await wrapper.find('[data-action="test-match"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('.ok-text').exists()).toBe(true);

    // 改特征：结论过期
    const patternInput = wrapper.findAll('.bind-row input')[1];
    await patternInput?.setValue('java.*根本不存在的东西');
    expect(wrapper.find('[data-role="match-stale"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('已经过期');
    expect(wrapper.find('.ok-text').exists()).toBe(false);
    expect(wrapper.text()).toContain('上次测试');
    wrapper.unmount();
  });

  it('改了勾选的服务器之后，旧结论同样标成过期', async () => {
    const modules = reactive([makeModule({ id: 'm1', moduleDir: 'demo-order', serverIds: ['s1'] })]);
    const servers = [
      makeServer({ id: 's1', name: '192.168.1.101', username: 'root' }),
      makeServer({ id: 's2', name: '192.168.1.102', username: 'root' }),
    ];
    const wrapper = mountTable(modules, servers);
    await wrapper.find('[data-action="test-match"]').trigger('click');
    await flushPromises();
    await wrapper.findAll('.bind-row .srv-pick input')[1]?.setValue(true);
    expect(wrapper.find('[data-role="match-stale"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('登录用户既不是 root 也不是属主时：匹配上了也标成无法 attach', async () => {
    const modules = reactive([makeModule({ id: 'm1', moduleDir: 'demo-order', serverIds: ['s1'] })]);
    const wrapper = mountTable(modules, [makeServer({ id: 's1', name: '192.168.1.101', username: 'someone' })]);
    await wrapper.find('[data-action="test-match"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('但都无法 attach');
    expect(wrapper.text()).toContain('无法 attach');
    wrapper.unmount();
  });

  it('服务器被删除时给出原因', async () => {
    const modules = reactive([makeModule({ id: 'm1', moduleDir: 'demo-order', serverIds: ['gone'] })]);
    const wrapper = mountTable(modules, [makeServer({ id: 's1', name: '192.168.1.101' })]);
    await wrapper.find('[data-action="test-match"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('服务器已被删除');
    wrapper.unmount();
  });

  it('没勾选部署服务器时提示先勾选', async () => {
    const modules = reactive([makeModule({ id: 'm1', moduleDir: 'demo-order', serverIds: [] })]);
    const wrapper = mountTable(modules, [makeServer({ id: 's1', name: '192.168.1.101' })]);
    await wrapper.find('[data-action="test-match"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('请先勾选该模块的部署服务器');
    expect(probeMock).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

describe('并发探测', () => {
  it('两行同时测同一台服务器时只发一次探测请求', async () => {
    let resolveProbe: (result: ProbeResult) => void = () => undefined;
    probeMock.mockImplementation(
      (): Promise<ProbeResult> =>
        new Promise<ProbeResult>((resolve) => {
          resolveProbe = resolve;
        }),
    );
    const modules = reactive([
      makeModule({ id: 'm1', moduleDir: 'demo-order', serverIds: ['s1'] }),
      makeModule({ id: 'm2', moduleDir: 'demo-base', serverIds: ['s1'] }),
    ]);
    const wrapper = mountTable(modules, [makeServer({ id: 's1', name: '192.168.1.101', username: 'root' })]);
    const buttons = wrapper.findAll('[data-action="test-match"]');
    await buttons[0]?.trigger('click');
    await buttons[1]?.trigger('click');
    // 两次点击都在同一次探测还没结束时发生：应当共享同一个请求
    expect(probeMock).toHaveBeenCalledTimes(1);
    resolveProbe(okResult());
    await flushPromises();
    expect(wrapper.text()).toContain('匹配到 2 个进程');
    wrapper.unmount();
  });
});

describe('探测超时', () => {
  it('探测一直不返回时，30 秒后给出超时提示，按钮恢复可用', async () => {
    vi.useFakeTimers();
    probeMock.mockImplementation((): Promise<ProbeResult> => new Promise<ProbeResult>(() => undefined));
    const modules = reactive([makeModule({ id: 'm1', moduleDir: 'demo-order', serverIds: ['s-timeout'] })]);
    const wrapper = mountTable(modules, [
      makeServer({ id: 's-timeout', name: '192.168.1.101', username: 'root' }),
    ]);
    await wrapper.find('[data-action="test-match"]').trigger('click');
    expect(wrapper.text()).toContain('匹配中');
    await vi.advanceTimersByTimeAsync(30000);
    await flushPromises();
    expect(wrapper.text()).toContain('探测超时');
    expect(wrapper.find('[data-action="test-match"]').attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });
});

describe('没有服务器', () => {
  it('提示去服务器页添加，并且能一键跳过去', async () => {
    const modules = reactive([makeModule({ id: 'm1', moduleDir: 'demo-order', serverIds: [] })]);
    const wrapper = mountTable(modules, []);
    expect(wrapper.text()).toContain('还没有服务器');
    await wrapper.find('[data-action="goto-servers"]').trigger('click');
    expect(useNav().tab.value).toBe('servers');
    wrapper.unmount();
  });
});
