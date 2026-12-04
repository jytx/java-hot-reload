/**
 * @file ServersPanel 的单测：卡片列表、探测、编辑保存、删除二次确认与绑定清理、未装 Arthas 时的「安装」入口
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import ServersPanel from '../../../src/components/servers/ServersPanel.vue';
import { STORAGE_KEYS } from '../../../src/core/storage';
import { useConfig } from '../../../src/composables/useConfig';
import { useNav } from '../../../src/composables/useNav';
import { useServerProbe } from '../../../src/components/servers/useServerProbe';
import type { ProbeResult } from '../../../src/types/probe';
import type { ServerConfig } from '../../../src/types/config';
import { installDbStorageMock, makeModule, makeProject, makeServer, type DbStorageMock } from '../../helpers';

/** 探测成功的返回值；arthasVersions 为空表示这台机器没装 Arthas */
const okResult = (versions: string[]): ProbeResult => ({
  ok: true,
  processes: [],
  env: {
    javaVersion: '1.8.0_332',
    arthasVersions: versions,
    bootJarExists: true,
    bootJarMajorVersion: 3,
    hasUnzip: true,
    hasJar: true,
  },
});

let mock: DbStorageMock;
let probeMock: ReturnType<typeof vi.fn>;

/** 落库里的服务器列表 */
const storedServers = (): unknown[] =>
  JSON.parse(String(mock.storage.get(STORAGE_KEYS.servers))) as unknown[];

/** 落库里的项目列表 */
const storedProjects = (): { modules: { serverIds: string[] }[] }[] =>
  JSON.parse(String(mock.storage.get(STORAGE_KEYS.projects))) as { modules: { serverIds: string[] }[] }[];

/** 挂载页面：Teleport 用桩渲染，按钮才能在 wrapper 里找到 */
const mountPanel = (): ReturnType<typeof mount> =>
  mount(ServersPanel, { global: { stubs: { teleport: true } } });

beforeEach(() => {
  mock = installDbStorageMock();
  mock.storage.set(
    STORAGE_KEYS.servers,
    JSON.stringify([
      makeServer({ id: 's1', name: '192.168.1.101', host: '192.168.1.101', env: '测试' }),
      makeServer({ id: 's2', name: '192.168.1.103', host: '192.168.1.103', env: '生产', authType: 'privateKey' }),
      makeServer({
        id: 's3',
        name: '192.168.1.104',
        host: '192.168.1.104',
        env: '生产',
        authType: 'privateKey',
        compareBeforeApply: true,
      }),
    ]),
  );
  mock.storage.set(
    STORAGE_KEYS.projects,
    JSON.stringify([
      makeProject({
        id: 'p1',
        name: 'DemoProject',
        // demo-order 绑在 s1 与 s3 上；s2 没有绑任何模块
        modules: [makeModule({ moduleDir: 'demo-order', serverIds: ['s1', 's3'] })],
      }),
    ]),
  );
  useConfig().reload();
  // s2 上没装 Arthas，其它装了 3.7.3
  probeMock = vi
    .fn()
    .mockImplementation((server: ServerConfig) => Promise.resolve(okResult(server.id === 's2' ? [] : ['3.7.3'])));
  window.services = {
    probe: probeMock,
    testConnection: vi.fn().mockResolvedValue({ ok: true }),
  } as unknown as NonNullable<typeof window.services>;
  useServerProbe().invalidateAll();
  useNav().goTo('hot', {});
});

describe('卡片列表', () => {
  it('每台服务器一张卡片：名称、地址、环境徽标、认证方式、部署模块', () => {
    const wrapper = mountPanel();

    const cards = wrapper.findAll('.srv-card');
    expect(cards).toHaveLength(3);

    const first = cards[0];
    expect(first.find('.card-name').text()).toBe('192.168.1.101');
    expect(first.find('.card-head code').text()).toBe('root@192.168.1.101:22');
    expect(first.findAll('.card-head .badge').map((item) => item.text())).toEqual(['测试', '密码']);
    expect(first.text()).toContain('DemoProject：demo-order');

    const second = cards[1];
    expect(second.findAll('.card-head .badge').map((item) => item.text())).toEqual(['生产', '私钥']);
    // 这台服务器没有绑定任何模块
    expect(second.text()).toContain('未绑定任何模块');
    wrapper.unmount();
  });

  it('开了提交前对比的提醒只在这台机器真绑了模块时说', () => {
    const wrapper = mountPanel();

    // s3 开了提交前对比且绑了 demo-order：有提醒
    expect(wrapper.findAll('.srv-card')[2].text()).toContain('部署了节点，热更新前会再弹一次确认');
    // s2 没绑任何模块：不会有节点，不该显示这条提醒
    expect(wrapper.findAll('.srv-card')[1].text()).not.toContain('部署了节点');
    wrapper.unmount();
  });

  it('还没有服务器时给一句引导', () => {
    mock.storage.set(STORAGE_KEYS.servers, JSON.stringify([]));
    useConfig().reload();
    const wrapper = mountPanel();

    expect(wrapper.find('[data-role="empty"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe('探测', () => {
  it('点「探测」调宿主探测，结果显示 Arthas 与 Java 版本', async () => {
    const wrapper = mountPanel();

    await wrapper.findAll('[data-action="probe"]')[0].trigger('click');
    await vi.waitFor(() => expect(probeMock).toHaveBeenCalledTimes(1));

    const card = wrapper.findAll('.srv-card')[0];
    await vi.waitFor(() => expect(card.text()).toContain('3.7.3'));
    expect(card.text()).toContain('1.8.0_332');
    expect(card.find('[data-role="probe-status"]').text()).toContain('连接正常');
    wrapper.unmount();
  });

  it('探测失败时显示失败原因', async () => {
    probeMock.mockResolvedValue({ ok: false, error: '探测失败：连接超时' });
    const wrapper = mountPanel();

    await wrapper.findAll('[data-action="probe"]')[0].trigger('click');
    await vi.waitFor(() => expect(wrapper.findAll('.srv-card')[0].text()).toContain('探测失败：连接超时'));
    wrapper.unmount();
  });

  it('60 秒内重复点「探测」只连一次服务器', async () => {
    const wrapper = mountPanel();

    await wrapper.findAll('[data-action="probe"]')[0].trigger('click');
    await vi.waitFor(() => expect(probeMock).toHaveBeenCalledTimes(1));
    await wrapper.findAll('[data-action="probe"]')[0].trigger('click');
    await wrapper.vm.$nextTick();

    expect(probeMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('探测过程中「重新探测」按钮禁用：不会并发发起第二次探测', async () => {
    const wrapper = mountPanel();

    // 先成功探测一次，「重新探测」按钮才会出现
    await wrapper.findAll('[data-action="probe"]')[0].trigger('click');
    await vi.waitFor(() => expect(wrapper.findAll('.srv-card')[0].find('[data-action="reprobe"]').exists()).toBe(true));

    // 再发起一次探测并让它挂住
    let release: (() => void) | undefined;
    probeMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(okResult(['3.7.3']));
        }),
    );
    await wrapper.findAll('.srv-card')[0].find('[data-action="reprobe"]').trigger('click');
    await wrapper.vm.$nextTick();

    expect(wrapper.findAll('.srv-card')[0].find('[data-action="reprobe"]').attributes('disabled')).toBeDefined();
    // 探测期间给出等待提示：宿主侧探测最长 60 秒
    expect(wrapper.findAll('.srv-card')[0].find('[data-role="probe-status"]').text()).toContain('探测中');
    release?.();
    wrapper.unmount();
  });

  it('未装 Arthas 时出现「安装」，点了跳到 Arthas 页并预选这台服务器', async () => {
    const wrapper = mountPanel();

    // s2 上没装 Arthas
    await wrapper.findAll('.srv-card')[1].find('[data-action="probe"]').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('[data-action="install"]').exists()).toBe(true));

    await wrapper.find('[data-action="install"]').trigger('click');

    expect(useNav().tab.value).toBe('arthas');
    expect(useNav().params.value.preselectServerIds).toEqual(['s2']);
    wrapper.unmount();
  });
});

describe('编辑与保存', () => {
  it('点「编辑」打开表单，改完保存后卡片与落库都更新', async () => {
    const wrapper = mountPanel();

    await wrapper.findAll('[data-action="edit"]')[0].trigger('click');
    expect(wrapper.find('.form-title').text()).toBe('编辑：192.168.1.101');

    await wrapper.find('[data-field="name"]').setValue('DemoProject 测试机');
    await wrapper.find('form').trigger('submit');
    await wrapper.vm.$nextTick();

    expect(wrapper.findAll('.srv-card')[0].find('.card-name').text()).toBe('DemoProject 测试机');
    expect(useConfig().servers.value[0].name).toBe('DemoProject 测试机');
    expect(storedServers()).toHaveLength(3);
    wrapper.unmount();
  });

  it('点「取消」回到列表，表单里的改动不落库', async () => {
    const wrapper = mountPanel();

    await wrapper.findAll('[data-action="edit"]')[0].trigger('click');
    await wrapper.find('[data-field="name"]').setValue('临时改名');
    await wrapper.find('[data-action="cancel"]').trigger('click');

    expect(wrapper.find('form').exists()).toBe(false);
    expect(useConfig().servers.value[0].name).toBe('192.168.1.101');
    wrapper.unmount();
  });

  it('「＋ 新增服务器」打开空表单', async () => {
    const wrapper = mountPanel();

    await wrapper.find('[data-action="create"]').trigger('click');

    expect(wrapper.find('.form-title').text()).toBe('新增服务器');
    expect((wrapper.find('[data-field="name"]').element as HTMLInputElement).value).toBe('');
    wrapper.unmount();
  });
});

describe('删除', () => {
  it('点「删除」先弹二次确认，确认后才真的删', async () => {
    const wrapper = mountPanel();

    await wrapper.findAll('[data-action="remove"]')[0].trigger('click');
    expect(wrapper.find('.dialog').exists()).toBe(true);
    expect(wrapper.find('.dialog .dlg-text').text()).toContain('192.168.1.101');
    // 还没确认：列表与落库都没动
    expect(wrapper.findAll('.srv-card')).toHaveLength(3);

    await wrapper.find('.dialog .btn.danger').trigger('click');
    await wrapper.vm.$nextTick();

    expect(wrapper.findAll('.srv-card')).toHaveLength(2);
    expect(useConfig().servers.value).toHaveLength(2);
    expect(storedServers()).toHaveLength(2);
    wrapper.unmount();
  });

  it('删除被模块绑定的服务器：确认框说清楚会清掉哪些绑定，绑定也真的被清掉', async () => {
    const wrapper = mountPanel();

    // s3 被 DemoProject / demo-order 绑定
    await wrapper.findAll('.srv-card')[2].find('[data-action="remove"]').trigger('click');
    const message = wrapper.find('.dialog .dlg-text').text();
    expect(message).toContain('1 个模块绑定');
    expect(message).toContain('DemoProject / demo-order');

    await wrapper.find('.dialog .btn.danger').trigger('click');
    await wrapper.vm.$nextTick();

    expect(useConfig().projects.value[0].modules[0].serverIds).toEqual(['s1']);
    expect(storedProjects()[0].modules[0].serverIds).toEqual(['s1']);
    wrapper.unmount();
  });

  it('在确认框里点「取消」不删', async () => {
    const wrapper = mountPanel();

    await wrapper.findAll('[data-action="remove"]')[0].trigger('click');
    await wrapper.findAll('.dialog .btn')[0].trigger('click');
    await wrapper.vm.$nextTick();

    expect(wrapper.find('.dialog').exists()).toBe(false);
    expect(wrapper.findAll('.srv-card')).toHaveLength(3);
    wrapper.unmount();
  });
});
