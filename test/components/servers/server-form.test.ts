/**
 * @file ServerForm 的单测：两节布局、保存前校验与查重、保存抛出的内容、测试连接的就地结果与失效时机
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import ServerForm from '../../../src/components/servers/ServerForm.vue';
import { STORAGE_KEYS } from '../../../src/core/storage';
import { useConfig } from '../../../src/composables/useConfig';
import { useServerActions } from '../../../src/components/servers/useServerActions';
import type { ServerConfig } from '../../../src/types/config';
import { installDbStorageMock, makeServer, type DbStorageMock } from '../../helpers';

/** 假宿主：只提供测试连接与探测这两个能力 */
let testConnectionMock: ReturnType<typeof vi.fn>;
let probeMock: ReturnType<typeof vi.fn>;
let mock: DbStorageMock;

beforeEach(() => {
  mock = installDbStorageMock();
  // 已有一台 10.0.0.1:22 的服务器：用来验证「同一地址不能存两遍」
  mock.storage.set(
    STORAGE_KEYS.servers,
    JSON.stringify([makeServer({ id: 's-existing', name: '已有的机器', host: '10.0.0.1' })]),
  );
  useConfig().reload();
  testConnectionMock = vi.fn().mockResolvedValue({ ok: true });
  probeMock = vi.fn().mockResolvedValue({
    ok: true,
    processes: [],
    env: {
      javaVersion: '1.8.0_332',
      arthasVersions: ['3.7.3'],
      bootJarExists: true,
      bootJarMajorVersion: 3,
      hasUnzip: true,
      hasJar: true,
    },
  });
  window.services = {
    testConnection: testConnectionMock,
    probe: probeMock,
  } as unknown as NonNullable<typeof window.services>;
});

describe('表单结构', () => {
  it('分「连接」「热更新」两节，字段与 ServerConfig 一一对应', () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    expect(wrapper.find('.form-title').text()).toBe('新增服务器');
    const legends = wrapper.findAll('legend').map((item) => item.text());
    expect(legends).toEqual(['连接', '热更新']);
    for (const field of ['name', 'host', 'port', 'username', 'startText', 'password', 'javaPath', 'bootJarPath', 'updateBootJar', 'arthasVersion', 'remoteWorkDir']) {
      expect(wrapper.find(`[data-field="${field}"]`).exists()).toBe(true);
    }
    wrapper.unmount();
  });

  it('「一并更新 boot jar」默认不勾；勾上后保存时带上，并说明这是共用文件', async () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    const box = wrapper.find('[data-field="updateBootJar"]');
    expect((box.element as HTMLInputElement).checked).toBe(false);
    // 要说清覆盖的影响：boot jar 是多个节点共用的
    expect(wrapper.find('[data-role="update-boot-jar-hint"]').text()).toContain('多个节点共用');

    await box.setValue(true);
    await wrapper.find('[data-action="save"]').trigger('submit');

    expect(wrapper.emitted('save')?.[0][0]).toMatchObject({ updateBootJar: true });
    wrapper.unmount();
  });

  it('「开始时发送文本」留空时说不切换，填了 su 就说明切到哪个用户', async () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    expect(wrapper.find('[data-role="start-text-hint"]').text()).toContain('留空');
    expect(wrapper.find('[data-role="start-text-dir-hint"]').exists()).toBe(false);

    await wrapper.find('[data-field="startText"]').setValue('su - appuser');
    expect(wrapper.find('[data-role="start-text-hint"]').text()).toContain('appuser');
    // 切换身份后要提醒：上传目录得是那个用户能写的位置
    expect(wrapper.find('[data-role="start-text-dir-hint"]').text()).toContain('能写');
    wrapper.unmount();
  });

  it('「开始时发送文本」写成不是 su 的形式时，保存被拦下并说明原因', async () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    await wrapper.find('[data-field="startText"]').setValue('cd /opt');
    await wrapper.find('[data-action="save"]').trigger('submit');

    expect(wrapper.find('[data-role="form-errors"]').text()).toContain('只支持 su 切换用户');
    wrapper.unmount();
  });

  it('「开始时发送文本」填了 su 时照常保存', async () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    await wrapper.find('[data-field="startText"]').setValue('su - appuser');
    await wrapper.find('[data-action="save"]').trigger('submit');

    expect(wrapper.emitted('save')).toHaveLength(1);
    expect(wrapper.emitted('save')?.[0][0]).toMatchObject({ startText: 'su - appuser' });
    wrapper.unmount();
  });

  it('凭据明文存储的安全提示保留', () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    expect(wrapper.find('.form-notice').text()).toContain('明文');
    wrapper.unmount();
  });

  it('认证方式切到私钥后，私钥路径与口令两个字段出现', async () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    expect(wrapper.find('[data-field="privateKeyPath"]').exists()).toBe(false);
    await wrapper.findAll('input[type="radio"]')[1].trigger('change');
    expect(wrapper.find('[data-field="privateKeyPath"]').exists()).toBe(true);
    expect(wrapper.find('[data-field="passphrase"]').exists()).toBe(true);
    expect(wrapper.find('[data-field="password"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('私钥模式下说明什么时候要填口令：带口令保护的私钥不填口令连不上', async () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    await wrapper.findAll('input[type="radio"]')[1].trigger('change');
    expect(wrapper.find('[data-role="passphrase-hint"]').text()).toContain('口令保护');
    wrapper.unmount();
  });
});

describe('保存', () => {
  it('校验不通过：不抛 save 事件，并就地显示错误', async () => {
    const wrapper = mount(ServerForm, {
      props: { initial: makeServer({ id: 's1', name: '', host: '' }), title: '新增服务器' },
    });

    await wrapper.find('form').trigger('submit');
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted('save')).toBeUndefined();
    const errors = wrapper.find('[data-role="form-errors"]').text();
    expect(errors).toContain('名称不能为空');
    expect(errors).toContain('主机地址不能为空');
    wrapper.unmount();
  });

  it('校验通过：抛出的内容是表单里的值', async () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    await wrapper.find('[data-field="name"]').setValue('DemoProject 测试机');
    await wrapper.find('form').trigger('submit');

    const saved = wrapper.emitted('save');
    expect(saved).toHaveLength(1);
    const config = saved?.[0]?.[0];
    expect(config?.name).toBe('DemoProject 测试机');
    expect(config?.id).toBe('s1');
    wrapper.unmount();
  });

  it('环境是自由填写的文本，提交前对比是勾选框：两个值都进保存的内容里', async () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    // 环境是一个输入框（不是测试 / 生产的单选）
    expect(wrapper.find('[data-field="env"]').element.tagName).toBe('INPUT');
    await wrapper.find('[data-field="env"]').setValue('线上生产');
    await wrapper.find('[data-field="compareBeforeApply"]').setValue(true);
    await wrapper.find('form').trigger('submit');

    const config = wrapper.emitted('save')?.[0]?.[0];
    expect(config?.env).toBe('线上生产');
    expect(config?.compareBeforeApply).toBe(true);
    wrapper.unmount();
  });

  it('保存的是副本：改表单不会影响传进来的初始值', async () => {
    const initial = makeServer({ id: 's1', name: '原名' });
    const wrapper = mount(ServerForm, { props: { initial, title: '新增服务器' } });

    await wrapper.find('[data-field="name"]').setValue('新名');
    await wrapper.find('form').trigger('submit');

    expect(initial.name).toBe('原名');
    wrapper.unmount();
  });

  it('同一台机器不能存两遍：地址重复时拦下来', async () => {
    const wrapper = mount(ServerForm, {
      props: { initial: makeServer({ id: 's-dup', host: '10.0.0.1', port: 22 }), title: '新增服务器' },
    });

    await wrapper.find('form').trigger('submit');
    await wrapper.vm.$nextTick();

    expect(wrapper.emitted('save')).toBeUndefined();
    expect(wrapper.find('[data-role="form-errors"]').text()).toContain('已存在同一地址、同一登录用户的服务器');
    wrapper.unmount();
  });

  it('切换认证方式时清掉另一组的口令：不让残留的私钥口令以明文落库', async () => {
    const wrapper = mount(ServerForm, {
      props: {
        initial: makeServer({ id: 's-auth', authType: 'privateKey', passphrase: '旧口令', password: '旧密码' }),
        title: '编辑服务器',
      },
    });

    // 从「私钥」切到「密码」
    await wrapper.findAll('input[type="radio"]')[0].trigger('change');
    await wrapper.find('form').trigger('submit');

    const saved = wrapper.emitted('save')?.[0]?.[0] as ServerConfig | undefined;
    expect(saved?.authType).toBe('password');
    expect(saved?.passphrase).toBe('');
    wrapper.unmount();
  });
});

describe('测试连接', () => {
  it('成功：就地显示结果', async () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    await wrapper.find('[data-action="test"]').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('[data-role="test-result"]').exists()).toBe(true));

    expect(testConnectionMock).toHaveBeenCalledTimes(1);
    const text = wrapper.find('[data-role="test-result"]').text();
    expect(text).toContain('连接成功');
    wrapper.unmount();
  });

  it('失败：显示宿主给的错误原因', async () => {
    testConnectionMock.mockRejectedValue(new Error('无法连接：所有地址都连接失败'));
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    await wrapper.find('[data-action="test"]').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('[data-role="test-result"]').exists()).toBe(true));

    const text = wrapper.find('[data-role="test-result"]').text();
    expect(text).toContain('无法连接');
    expect(wrapper.find('[data-role="test-result"]').classes()).toContain('danger-text');
    wrapper.unmount();
  });

  it('表单一改，刚才的测试结果就作废：不能拿上一次的成功结论说现在这份配置', async () => {
    const wrapper = mount(ServerForm, { props: { initial: makeServer({ id: 's1' }), title: '新增服务器' } });

    await wrapper.find('[data-action="test"]').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('[data-role="test-result"]').exists()).toBe(true));

    await wrapper.find('[data-field="host"]').setValue('10.0.0.1');
    await wrapper.vm.$nextTick();

    expect(wrapper.find('[data-role="test-result"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('测试连接的结果不能用另一份配置的探测结果：改了主机就不能再显示旧机器的版本', async () => {
    const server = makeServer({ id: 's-fp', host: '192.168.1.101' });
    // 先探测一次：展示镜像里有这份配置的探测结果
    await useServerActions().probeServer(server, 'cached');
    const wrapper = mount(ServerForm, { props: { initial: server, title: '编辑服务器' } });

    // 配置没改：版本信息可以带上
    await wrapper.find('[data-action="test"]').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('[data-role="test-result"]').exists()).toBe(true));
    expect(wrapper.find('[data-role="test-result"]').text()).toContain('1.8.0_332');

    // 改了主机：旧机器的结果对不上，不能再显示它的版本
    await wrapper.find('[data-field="host"]').setValue('10.9.9.9');
    await wrapper.vm.$nextTick();
    await wrapper.find('[data-action="test"]').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('[data-role="test-result"]').exists()).toBe(true));

    const text = wrapper.find('[data-role="test-result"]').text();
    expect(text).toContain('连接成功');
    expect(text).not.toContain('1.8.0_332');
    wrapper.unmount();
  });
});
