/**
 * @file 项目表单组件测试：扫描模块合并进绑定表、测试匹配的结果、保存前的校验
 *
 * 表单依赖宿主的扫描模块与探测能力，测试里用假的 window.services 顶上；
 * 服务器清单来自共享状态 useConfig，用内存版 dbStorage 预置。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import type { ProjectConfig } from '../../../src/types/config';
import type { ProbeResult } from '../../../src/types/probe';
import ProjectForm from '../../../src/components/project/ProjectForm.vue';
import { STORAGE_KEYS } from '../../../src/core/storage';
import { useConfig } from '../../../src/composables/useConfig';
import { installDbStorageMock, makeModule, makeProject, makeServer, type DbStorageMock } from '../../helpers';

let mock: DbStorageMock;

/** 扫描模块的返回值：三个模块 */
const scanModulesMock = vi.fn(async (): Promise<{ moduleDirs: string[] }> => ({
  moduleDirs: ['demo-base', 'demo-order', 'demo-interface'],
}));

/** 探测结果：两台 demo-order 进程、一台 demo-base 进程 */
const probeMock = vi.fn(
  async (): Promise<ProbeResult> => ({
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
  }),
);

beforeEach(() => {
  mock = installDbStorageMock();
  mock.storage.set(STORAGE_KEYS.servers, JSON.stringify([makeServer({ id: 's1', name: '192.168.1.101' })]));
  useConfig().reload();
  window.services = { scanModules: scanModulesMock, probe: probeMock } as unknown as NonNullable<
    typeof window.services
  >;
  scanModulesMock.mockClear();
  probeMock.mockClear();
});

afterEach(() => {
  delete window.services;
  document.body.innerHTML = '';
});

describe('扫描模块', () => {
  it('把扫描到的模块填成行，进程特征用默认值', async () => {
    const wrapper = mount(ProjectForm, { props: { initial: makeProject({ modules: [] }) } });
    await wrapper.find('[data-action="scan"]').trigger('click');
    await flushPromises();
    const rows = wrapper.findAll('.bind-row');
    expect(rows).toHaveLength(3);
    const firstInputs = rows[0]?.findAll('input');
    expect((firstInputs?.[0]?.element as HTMLInputElement).value).toBe('demo-base');
    expect((firstInputs?.[1]?.element as HTMLInputElement).value).toBe('java.*demo-base');
    expect(scanModulesMock).toHaveBeenCalledWith('/Users/dev/code/demo-project');
    wrapper.unmount();
  });

  it('已绑定的模块不会被扫描结果覆盖', async () => {
    const wrapper = mount(ProjectForm, {
      props: {
        initial: makeProject({
          modules: [makeModule({ moduleDir: 'demo-order', processPattern: '自定义特征', serverIds: ['s1'] })],
        }),
      },
    });
    await wrapper.find('[data-action="scan"]').trigger('click');
    await flushPromises();
    const rows = wrapper.findAll('.bind-row');
    expect(rows).toHaveLength(3);
    const firstInputs = rows[0]?.findAll('input');
    expect((firstInputs?.[1]?.element as HTMLInputElement).value).toBe('自定义特征');
    wrapper.unmount();
  });

  it('扫描失败时写明原因', async () => {
    scanModulesMock.mockRejectedValueOnce(new Error('工程根目录不存在或不是目录'));
    const wrapper = mount(ProjectForm, { props: { initial: makeProject({ modules: [] }) } });
    await wrapper.find('[data-action="scan"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('扫描失败：工程根目录不存在或不是目录');
    wrapper.unmount();
  });
});

describe('测试匹配', () => {
  it('显示匹配到的进程数', async () => {
    const wrapper = mount(ProjectForm, {
      props: { initial: makeProject({ modules: [makeModule({ serverIds: ['s1'] })] }) },
    });
    await wrapper.find('[data-action="test-match"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('匹配到 2 个进程');
    expect(probeMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('没匹配上时列出该机的 Java 进程', async () => {
    const wrapper = mount(ProjectForm, {
      props: {
        initial: makeProject({
          modules: [
            makeModule({ moduleDir: 'demo-interface', processPattern: 'java.*demo-interface', serverIds: ['s1'] }),
          ],
        }),
      },
    });
    await wrapper.find('[data-action="test-match"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('未匹配到进程');
    expect(wrapper.findAll('.proc-list-item')).toHaveLength(3);
    wrapper.unmount();
  });

  it('没勾选部署服务器时提示先勾选', async () => {
    const wrapper = mount(ProjectForm, {
      props: { initial: makeProject({ modules: [makeModule({ serverIds: [] })] }) },
    });
    await wrapper.find('[data-action="test-match"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('请先勾选该模块的部署服务器');
    expect(probeMock).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

describe('保存', () => {
  it('校验不通过时不交出去，通过了交出项目配置', async () => {
    const wrapper = mount(ProjectForm, { props: { initial: makeProject({ name: '', modules: [] }) } });
    await wrapper.find('form').trigger('submit');
    expect(wrapper.find('.form-errors').text()).toContain('名称不能为空');
    expect(wrapper.emitted('save')).toBeUndefined();

    await wrapper.find('[data-field="name"]').setValue('DemoProject2');
    await wrapper.find('form').trigger('submit');
    const saved = wrapper.emitted('save');
    expect(saved).toHaveLength(1);
    expect((saved?.[0]?.[0] as ProjectConfig).name).toBe('DemoProject2');
    wrapper.unmount();
  });

  it('mvn 参数输入框里的文本保存时拆成数组', async () => {
    const wrapper = mount(ProjectForm, { props: { initial: makeProject({ modules: [] }) } });
    await wrapper.find('[data-field="mvnArgs"]').setValue('-o  -q');
    await wrapper.find('form').trigger('submit');
    const saved = wrapper.emitted('save');
    expect((saved?.[0]?.[0] as ProjectConfig).mvnArgs).toEqual(['-o', '-q']);
    wrapper.unmount();
  });

  it('含空格的参数用引号括起来时保存成一个参数，不会被拆坏', async () => {
    const wrapper = mount(ProjectForm, { props: { initial: makeProject({ modules: [] }) } });
    await wrapper.find('[data-field="mvnArgs"]').setValue('-Dfoo="a b" -o');
    await wrapper.find('form').trigger('submit');
    const saved = wrapper.emitted('save');
    expect((saved?.[0]?.[0] as ProjectConfig).mvnArgs).toEqual(['-Dfoo=a b', '-o']);
    wrapper.unmount();
  });

  it('参数怎么被拆开要看得见：输入框下面回显解析结果', async () => {
    const wrapper = mount(ProjectForm, { props: { initial: makeProject({ modules: [] }) } });
    await wrapper.find('[data-field="mvnArgs"]').setValue('-Dfoo="a b" -o');
    const echo = wrapper.find('[data-role="mvn-args-echo"]').text();
    expect(echo).toContain('2 个参数');
    expect(echo).toContain('-Dfoo=a b');
    wrapper.unmount();
  });

  it('引号没闭合时给出原因，不保存', async () => {
    const wrapper = mount(ProjectForm, { props: { initial: makeProject({ modules: [] }) } });
    await wrapper.find('[data-field="mvnArgs"]').setValue('-Dfoo="a b');
    await wrapper.find('form').trigger('submit');
    expect(wrapper.emitted('save')).toBeUndefined();
    expect(wrapper.find('.form-errors').text()).toContain('没闭合的引号');
    wrapper.unmount();
  });

  it('取消编辑不会改动原来的项目（表单是深拷贝）', async () => {
    const initial = makeProject({ name: 'DemoProject', modules: [] });
    const wrapper = mount(ProjectForm, { props: { initial } });
    await wrapper.find('[data-field="name"]').setValue('改名了');
    await wrapper.find('[data-action="add-module"]').trigger('click');
    await wrapper.find('[data-action="cancel"]').trigger('click');
    expect(initial.name).toBe('DemoProject');
    expect(initial.modules).toHaveLength(0);
    expect(wrapper.emitted('save')).toBeUndefined();
    wrapper.unmount();
  });

  it('扫描的结果晚到时，不会改动已经交出去的项目', async () => {
    let resolveScan: (result: { moduleDirs: string[] }) => void = () => undefined;
    scanModulesMock.mockImplementation(
      (): Promise<{ moduleDirs: string[] }> =>
        new Promise<{ moduleDirs: string[] }>((resolve) => {
          resolveScan = resolve;
        }),
    );
    const wrapper = mount(ProjectForm, { props: { initial: makeProject({ modules: [] }) } });
    await wrapper.find('[data-action="scan"]').trigger('click');
    // 扫描还没回来就先保存
    await wrapper.find('form').trigger('submit');
    const saved = wrapper.emitted('save');
    expect(saved).toHaveLength(1);
    const savedProject = saved?.[0]?.[0] as ProjectConfig;
    expect(savedProject.modules).toHaveLength(0);
    // 扫描结果这时才回来：已保存的项目不受影响
    resolveScan({ moduleDirs: ['demo-order'] });
    await flushPromises();
    expect(savedProject.modules).toHaveLength(0);
    wrapper.unmount();
  });

  it('「＋ 添加模块」追加一行空绑定', async () => {
    const wrapper = mount(ProjectForm, { props: { initial: makeProject({ modules: [] }) } });
    await wrapper.find('[data-action="add-module"]').trigger('click');
    expect(wrapper.findAll('.bind-row')).toHaveLength(1);
    wrapper.unmount();
  });

  it('「选择目录」把宿主选中的目录填进工程根目录', async () => {
    window.utools = { ...mock.utools, showOpenDialog: vi.fn(() => ['/Users/dev/code/other']) };
    const wrapper = mount(ProjectForm, { props: { initial: makeProject({ modules: [] }) } });
    await wrapper.find('[data-action="choose-root"]').trigger('click');
    expect((wrapper.find('[data-field="rootPath"]').element as HTMLInputElement).value).toBe('/Users/dev/code/other');
    wrapper.unmount();
  });
});
