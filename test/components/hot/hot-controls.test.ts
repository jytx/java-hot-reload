/**
 * @file 热更新页基础组件测试：文件选择、执行区的产物、日志操作
 *
 * 目标节点选择器（NodePicker）的用例在 hot-node-picker.test.ts。
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import FilePicker from '../../../src/components/hot/FilePicker.vue';
import HotExecuteStep from '../../../src/components/hot/HotExecuteStep.vue';
import RunLog from '../../../src/components/hot/RunLog.vue';
import type { HotFile, PipelineStages } from '../../../src/components/hot/hot-rules';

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
    logMinHeight: 280,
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

  it('拖动分隔条：往下拖日志区变大，往上拖变小；松手后不再跟手', async () => {
    const wrapper = mount(HotExecuteStep, { props: { ...executeProps, logMinHeight: 280 } });
    const resizer = wrapper.find('[data-role="log-resizer"]');
    expect(resizer.exists()).toBe(true);

    // 按下分隔条后往下拖 50 像素：日志区最小高度从 280 变 330
    await resizer.trigger('mousedown', { clientY: 500 });
    window.dispatchEvent(new MouseEvent('mousemove', { clientY: 550 }));
    expect(wrapper.emitted('log-min-change')?.at(-1)).toEqual([330]);

    // 继续往上拖：高度跟着变小
    window.dispatchEvent(new MouseEvent('mousemove', { clientY: 450 }));
    expect(wrapper.emitted('log-min-change')?.at(-1)).toEqual([230]);

    // 松手后不再跟手
    window.dispatchEvent(new MouseEvent('mouseup', {}));
    window.dispatchEvent(new MouseEvent('mousemove', { clientY: 300 }));
    expect(wrapper.emitted('log-min-change')).toHaveLength(2);
    wrapper.unmount();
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
