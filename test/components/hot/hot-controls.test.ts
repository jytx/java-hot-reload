/**
 * @file 热更新页基础组件测试：文件选择、节点勾选、日志操作
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import FilePicker from '../../../src/components/hot/FilePicker.vue';
import HotExecuteStep from '../../../src/components/hot/HotExecuteStep.vue';
import NodePicker from '../../../src/components/hot/NodePicker.vue';
import RunLog from '../../../src/components/hot/RunLog.vue';
import type { ServerConfig } from '../../../src/types/config';
import type { HotFile, HotNode, PipelineStages, ServerProbe } from '../../../src/components/hot/hot-rules';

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

const fileProps = {
  files: [] as HotFile[], fileError: '', projectName: '', moduleName: '',
  disabled: false,
};

/** 两个已选的文件（同一个模块） */
const FILE_A: HotFile = { path: '/code/demo/demo-order/src/main/java/com/x/A.java', className: 'com.x.A' };
const FILE_B: HotFile = { path: '/code/demo/demo-order/src/main/java/com/x/dao/B.java', className: 'com.x.dao.B' };

describe('FilePicker', () => {
  it('路径错误显示在输入框下方', () => {
    const wrapper = mount(FilePicker, { props: { ...fileProps, fileError: '文件不存在：/tmp/A.java' } });
    expect(wrapper.find('.drop-sub textarea').exists()).toBe(true);
    expect(wrapper.find('.file-error').text()).toContain('文件不存在');
  });

  it('点击选择与回车提交分别派发事件', async () => {
    const wrapper = mount(FilePicker, { props: fileProps });
    await wrapper.find('.drop-main button').trigger('click');
    expect(wrapper.emitted('pick')).toHaveLength(1);
    await wrapper.find('textarea').setValue('/tmp/A.java');
    await wrapper.find('textarea').trigger('keydown.enter');
    expect(wrapper.emitted('submit')?.[0]).toEqual(['/tmp/A.java']);
    // 提交后输入框清空；只有空白时回车不派发
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('');
    await wrapper.find('textarea').setValue('   \n ');
    await wrapper.find('textarea').trigger('keydown.enter');
    expect(wrapper.emitted('submit')).toHaveLength(1);
  });

  it('粘贴框是 textarea：多行文本原样保留（input 会把换行吃掉），回车把整段交给上层拆行', async () => {
    const wrapper = mount(FilePicker, { props: fileProps });
    const paste = wrapper.find('textarea.paste');
    expect(paste.exists()).toBe(true);
    expect(paste.attributes('rows')).toBe('1');

    // 内容有几行框就长到几行，上限 3 行：粘贴进来的一列路径都能看到
    await paste.setValue('/tmp/A.java\n/tmp/B.java');
    expect(paste.attributes('rows')).toBe('2');
    await paste.setValue('/tmp/A.java\n/tmp/B.java\n/tmp/C.java\n/tmp/D.java');
    expect(paste.attributes('rows')).toBe('3');

    await paste.trigger('keydown.enter');
    expect(wrapper.emitted('submit')?.[0]).toEqual(['/tmp/A.java\n/tmp/B.java\n/tmp/C.java\n/tmp/D.java']);
  });

  it('已有文件时粘贴框还在：回车提交的路径交给上层追加', async () => {
    const wrapper = mount(FilePicker, { props: { ...fileProps, files: [FILE_A] } });
    const paste = wrapper.find('textarea.paste');
    expect(paste.attributes('placeholder')).toContain('追加');
    await paste.setValue('/tmp/B.java');
    await paste.trigger('keydown.enter');
    expect(wrapper.emitted('submit')?.[0]).toEqual(['/tmp/B.java']);
  });

  it('锁定时选择按钮与输入框禁用', () => {
    const wrapper = mount(FilePicker, { props: { ...fileProps, disabled: true } });
    expect(wrapper.find('.drop-main button').attributes('disabled')).toBeDefined();
    expect(wrapper.find('textarea').attributes('disabled')).toBeDefined();
  });

  it('拖入多个文件时整体派发 drop（由上层取真实路径后追加进列表）', async () => {
    const wrapper = mount(FilePicker, { props: fileProps });
    const files = [new File([''], 'A.java'), new File([''], 'B.java')];
    await wrapper.find('.filecard').trigger('drop', { dataTransfer: { files } });
    expect(wrapper.emitted('drop')?.[0]?.[0]).toHaveLength(2);
  });

  it('有文件时换成文件列表：每个文件一行（文件名、类全名、移除），不再是拖放区', async () => {
    const wrapper = mount(FilePicker, {
      props: { ...fileProps, files: [FILE_A, FILE_B], projectName: 'DemoProject', moduleName: 'demo-order' },
    });
    expect(wrapper.find('.dropzone').exists()).toBe(false);
    const rows = wrapper.findAll('.file-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('A.java');
    expect(rows[0].text()).toContain('com.x.A');
    expect(rows[0].attributes('data-path')).toBe(FILE_A.path);
    expect(wrapper.text()).toContain('已选 2 个文件');
    expect(wrapper.text()).toContain('DemoProject');
    expect(wrapper.text()).toContain('demo-order');

    // 每行的移除带上那个文件的路径；「添加文件」仍然派发 pick
    await rows[1].find('[data-action="remove-file"]').trigger('click');
    expect(wrapper.emitted('remove')?.[0]).toEqual([FILE_B.path]);
    await wrapper.find('[data-action="add-files"]').trigger('click');
    expect(wrapper.emitted('pick')).toHaveLength(1);
  });

  it('每行有一个「刷新」按钮（在「移除」左边）：点了派发那个文件的路径', async () => {
    const wrapper = mount(FilePicker, {
      props: { ...fileProps, files: [FILE_A, FILE_B], projectName: 'DemoProject', moduleName: 'demo-order' },
    });
    const rows = wrapper.findAll('.file-row');
    // 刷新在移除的前面
    const actions = rows[0].findAll('button').map((button) => button.attributes('data-action'));
    expect(actions).toEqual(['refresh-file', 'remove-file']);
    await rows[1].find('[data-action="refresh-file"]').trigger('click');
    expect(wrapper.emitted('refresh')?.[0]).toEqual([FILE_B.path]);
  });

  it('文件列表里也能继续拖入：拖放区与列表是同一个元素', async () => {
    const wrapper = mount(FilePicker, { props: { ...fileProps, files: [FILE_A] } });
    await wrapper.find('.filecard').trigger('drop', { dataTransfer: { files: [new File([''], 'B.java')] } });
    expect(wrapper.emitted('drop')).toHaveLength(1);
  });

  it('锁定时移除与添加都禁用', () => {
    const wrapper = mount(FilePicker, { props: { ...fileProps, files: [FILE_A], disabled: true } });
    expect(wrapper.find('[data-action="remove-file"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-action="refresh-file"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-action="add-files"]').attributes('disabled')).toBeDefined();
  });

  it('文件不合法时列表还在，红字照常显示', () => {
    const wrapper = mount(FilePicker, {
      props: { ...fileProps, files: [FILE_A], fileError: '文件不存在：/x/A.java' },
    });
    expect(wrapper.findAll('.file-row')).toHaveLength(1);
    expect(wrapper.find('.file-error').text()).toContain('文件不存在');
  });
});

describe('执行区的产物', () => {
  const executeProps = {
    stages: { compile: 'done', upload: 'done', hash: 'done', replace: 'done' } as PipelineStages,
    result: null,
    ledgerSaved: false,
    logs: [],
    classFiles: [],
    majorVersion: null,
    majorJavaVersion: null,
    running: false,
    canStart: true,
    canPreview: true,
    canRetry: false,
    selectionText: '2 台服务器，5 个节点',
    dim: false,
    canEdit: true,
    logHeight: 180,
  };

  it('产物按类显示：一次热更多个文件时每个类一行（类全名 → 它的 class 文件）', () => {
    const wrapper = mount(HotExecuteStep, {
      props: {
        ...executeProps,
        classFiles: [
          { className: 'com.x.A', name: 'A.class', path: '/t/A.class', size: 1 },
          { className: 'com.x.A', name: 'A$1.class', path: '/t/A$1.class', size: 1 },
          { className: 'com.x.dao.B', name: 'B.class', path: '/t/B.class', size: 1 },
        ],
        majorVersion: 52,
        majorJavaVersion: 8,
      },
    });
    expect(wrapper.text()).toContain('产物 v52');
    expect(wrapper.text()).toContain('Java 8');
    // 产物单独一块，每个类一行，行上带着类全名
    const rows = wrapper.findAll('.artifact-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('com.x.A');
    expect(rows[0].text()).toContain('A$1.class');
    expect(rows[0].attributes('data-class-name')).toBe('com.x.A');
    expect(rows[1].text()).toContain('com.x.dao.B');
    expect(rows[1].text()).toContain('B.class');
    expect(rows[1].text()).not.toContain('A.class');
  });

  it('还没编译时没有产物这一块', () => {
    const wrapper = mount(HotExecuteStep, { props: { ...executeProps } });
    expect(wrapper.find('.artifacts').exists()).toBe(false);
    expect(wrapper.find('.artifact-version').exists()).toBe(false);
  });

  it('拖动分隔条：向上拖日志区变高，向下拖变矮；松手后不再跟手', async () => {
    const wrapper = mount(HotExecuteStep, { props: { ...executeProps, logHeight: 200 } });
    const resizer = wrapper.find('[data-role="log-resizer"]');
    expect(resizer.exists()).toBe(true);

    // 按下分隔条后向上拖 50 像素：日志区从 200 变 250
    await resizer.trigger('mousedown', { clientY: 500 });
    window.dispatchEvent(new MouseEvent('mousemove', { clientY: 450 }));
    expect(wrapper.emitted('log-height-change')?.at(-1)).toEqual([250]);

    // 继续往下拖：高度跟着回落到起始值以下
    window.dispatchEvent(new MouseEvent('mousemove', { clientY: 560 }));
    expect(wrapper.emitted('log-height-change')?.at(-1)).toEqual([140]);

    // 松手后不再跟手
    window.dispatchEvent(new MouseEvent('mouseup', {}));
    window.dispatchEvent(new MouseEvent('mousemove', { clientY: 300 }));
    expect(wrapper.emitted('log-height-change')).toHaveLength(2);
    wrapper.unmount();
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
    const wrapper = mount(RunLog, { props: { logs: [{ time: 0, level: 'info', text: '编译完成' }], height: 180 } });
    expect(wrapper.find('.log-text').text()).toBe('编译完成');
    await wrapper.findAll('.log-head button')[0]!.trigger('click');
    await wrapper.findAll('.log-head button')[1]!.trigger('click');
    expect(wrapper.emitted('copy')).toHaveLength(1);
    expect(wrapper.emitted('clear')).toHaveLength(1);
  });
});
