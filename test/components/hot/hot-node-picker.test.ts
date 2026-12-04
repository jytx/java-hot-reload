/**
 * @file 目标节点选择器（NodePicker）的测试：服务器列表、勾选、节点详情
 *
 * 从 hot-controls.test.ts 拆出来（那个文件超了 300 行）：这一组只盯步骤②的节点区。
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import NodePicker from '../../../src/components/hot/NodePicker.vue';
import type { ServerConfig } from '../../../src/types/config';
import type { HotNode, ServerProbe } from '../../../src/components/hot/hot-rules';

const server: ServerConfig = {
  id: 's1', name: 's1', host: '127.0.0.1', port: 22, username: 'root', startText: '',
  authType: 'password',
      password: '', privateKeyPath: '', passphrase: '', env: '测试', compareBeforeApply: false, javaPath: 'java',
  bootJarPath: '/app/arthas-boot.jar', arthasVersion: '', remoteWorkDir: '/tmp/hotdeploy',
  updateBootJar: false,
};

const probe: ServerProbe = {
  serverId: 's1', status: 'ok', error: null,
  env: { javaVersion: '1.8.0_332', arthasVersions: ['3.7.3'], bootJarExists: true, bootJarMajorVersion: 3, hasUnzip: true, hasJar: true },
  processes: [
    { pid: 31012, user: 'app', command: 'java -Xms512m -jar /app/demo/demo-order.jar', startedAt: 'Sat Nov 28 09:12:10 2026' },
    { pid: 22031, user: 'app', command: 'java -Xms512m -jar /app/base/demo-base.jar', startedAt: 'Sat Nov 28 09:10:00 2026' },
  ],
};

const node: HotNode = {
  target: { serverId: 's1', serverName: 's1', pid: 31012, user: 'app', command: 'java -jar app.jar', startedAt: 'Sat Nov 28 09:12:10 2026', telnetPort: 51012 },
  selected: true, status: 'pending', classLoaderHash: null, message: '',
};

describe('NodePicker', () => {
  const baseProps = {
    probes: [probe],
    nodes: [] as HotNode[],
    servers: [server],
    selectedServerIds: ['s1'],
    probing: false,
    disabled: false,
    processPattern: 'java.*demo-order',
  };

  it('已配置服务器但尚未选文件时显示「尚未选择文件」', () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, servers: [], probes: [], hasFile: false } });
    expect(wrapper.find('.card.center').text()).toBe('尚未选择文件');
  });

  it('已选文件但确实没有服务器时显示配置引导', () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, servers: [], probes: [], hasFile: true } });
    expect(wrapper.find('.card.center').text()).toBe('还没有可探测的服务器');
  });

  it('没探测过的服务器也列出来，标为「未探测」，勾选框可用', () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, probes: [], selectedServerIds: [], hasFile: true } });
    expect(wrapper.find('.srv').exists()).toBe(true);
    expect(wrapper.find('.srv').text()).toContain('未探测');
    expect(wrapper.find('.srv input').attributes('disabled')).toBeUndefined();
  });

  it('勾选服务器派发 toggleServer（由上层触发探测）', async () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, probes: [], selectedServerIds: [], hasFile: true } });
    await wrapper.find('.srv input').trigger('change');
    expect(wrapper.emitted('toggleServer')).toEqual([['s1']]);
  });

  it('已勾选的服务器勾选框是勾上的', () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, hasFile: true } });
    expect((wrapper.find('.srv input').element as HTMLInputElement).checked).toBe(true);
  });

  it('锁定时服务器与节点勾选框都禁用', () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, nodes: [node], hasFile: true, disabled: true } });
    expect(wrapper.find('.srv input').attributes('disabled')).toBeDefined();
    expect(wrapper.find('.node input').attributes('disabled')).toBeDefined();
  });

  it('点节点行打开详情：完整命令行、属主、启动时间与匹配特征都摊开', async () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, nodes: [node], hasFile: true } });

    expect(wrapper.find('.node-detail').exists()).toBe(false);
    await wrapper.find('.node').trigger('click');

    const dialog = wrapper.find('.node-detail');
    expect(dialog.exists()).toBe(true);
    // 完整命令行：节点行里是截断的，详情里给原文
    expect(dialog.find('.node-detail-cmd').text()).toBe(node.target.command);
    expect(dialog.text()).toContain('31012');
    expect(dialog.text()).toContain('app');
    expect(dialog.text()).toContain(String(node.target.telnetPort));
    // 匹配用的进程特征也要能看到：用户靠它判断程序是按什么规则挑出这个节点的
    expect(dialog.text()).toContain('java.*demo-order');
  });

  it('点节点行的复选框只切换勾选，不打开详情', async () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, nodes: [node], hasFile: true } });

    await wrapper.find('.node input').trigger('change');

    expect(wrapper.emitted('toggleNode')).toHaveLength(1);
    expect(wrapper.find('.node-detail').exists()).toBe(false);
  });

  it('详情弹窗可以关掉', async () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, nodes: [node], hasFile: true } });

    await wrapper.find('.node').trigger('click');
    expect(wrapper.find('.node-detail').exists()).toBe(true);

    await wrapper.find('[data-action="close-detail"]').trigger('click');
    expect(wrapper.find('.node-detail').exists()).toBe(false);
  });

  it('详情里列出该机其它没被选中的 java 进程：进程特征写窄了时靠它看出漏了谁', async () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, nodes: [node], hasFile: true } });

    await wrapper.find('.node').trigger('click');

    const siblings = wrapper.findAll('.node-detail-siblings li');
    expect(siblings).toHaveLength(1);
    // 没被选中的那个进程（22031）在列表里；已选中的 31012 不该重复出现
    expect(siblings[0].text()).toContain('22031');
    expect(siblings[0].text()).toContain('demo-base.jar');
  });
});
