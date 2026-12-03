/**
 * @file 热更新页基础组件测试：文件选择、节点勾选、日志操作
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import FilePicker from '../../../src/components/hot/FilePicker.vue';
import NodePicker from '../../../src/components/hot/NodePicker.vue';
import RunLog from '../../../src/components/hot/RunLog.vue';
import type { ServerConfig } from '../../../src/types/config';
import type { HotNode, ServerProbe } from '../../../src/components/hot/hot-rules';

const server: ServerConfig = {
  id: 's1', name: 's1', host: '127.0.0.1', port: 22, username: 'root', startText: '',
  authType: 'password',
  password: '', privateKeyPath: '', passphrase: '', env: 'test', javaPath: 'java',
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

const fileProps = {
  filePath: '', fileError: '', hasFile: false, projectName: '', moduleName: '', className: '',
  classFiles: [], majorVersion: null, majorJavaVersion: null, disabled: false,
};

describe('FilePicker', () => {
  it('路径错误显示在输入框下方', () => {
    const wrapper = mount(FilePicker, { props: { ...fileProps, fileError: '文件不存在：/tmp/A.java' } });
    expect(wrapper.find('.drop-sub input').exists()).toBe(true);
    expect(wrapper.find('.file-error').text()).toContain('文件不存在');
  });

  it('点击选择与回车提交分别派发事件', async () => {
    const wrapper = mount(FilePicker, { props: fileProps });
    await wrapper.find('.drop-main button').trigger('click');
    expect(wrapper.emitted('pick')).toHaveLength(1);
    await wrapper.find('input').setValue('/tmp/A.java');
    await wrapper.find('input').trigger('keydown.enter');
    expect(wrapper.emitted('submit')?.[0]).toEqual(['/tmp/A.java']);
  });

  it('锁定时选择按钮与输入框禁用', () => {
    const wrapper = mount(FilePicker, { props: { ...fileProps, disabled: true } });
    expect(wrapper.find('.drop-main button').attributes('disabled')).toBeDefined();
    expect(wrapper.find('input').attributes('disabled')).toBeDefined();
  });
});

describe('NodePicker', () => {
  const baseProps = {
    probes: [probe],
    nodes: [] as HotNode[],
    servers: [server],
    probing: false,
    disabled: false,
    processPattern: 'java.*demo-order',
  };

  it('已配置服务器但尚未选文件时显示「尚未选择文件」', () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, probes: [], hasFile: false } });
    expect(wrapper.find('.card.center').text()).toBe('尚未选择文件');
  });

  it('已选文件但确实没有服务器时显示配置引导', () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, probes: [], hasFile: true } });
    expect(wrapper.find('.card.center').text()).toBe('还没有可探测的服务器');
  });

  it('服务器没有匹配节点时服务器勾选框禁用', () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, hasFile: true } });
    expect(wrapper.find('.srv input').attributes('disabled')).toBeDefined();
  });

  it('锁定时节点勾选框禁用', () => {
    const wrapper = mount(NodePicker, { props: { ...baseProps, nodes: [node], hasFile: true, disabled: true } });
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

describe('RunLog', () => {
  it('展示日志并派发复制与清空', async () => {
    const wrapper = mount(RunLog, { props: { logs: [{ time: 0, level: 'info', text: '编译完成' }] } });
    expect(wrapper.find('.log-text').text()).toBe('编译完成');
    await wrapper.findAll('.log-head button')[0]!.trigger('click');
    await wrapper.findAll('.log-head button')[1]!.trigger('click');
    expect(wrapper.emitted('copy')).toHaveLength(1);
    expect(wrapper.emitted('clear')).toHaveLength(1);
  });
});
