/**
 * @file 热更新页「目标跟着项目配置走」的状态机测试：切回页签不被剪贴板残留覆盖、执行前按当前配置重新识别
 *
 * 对应评审问题 H2（autoFill 每次切回页签用剪贴板残留路径覆盖手选文件）、
 * H3（state.target 缓存旧项目/模块绑定）。假宿主在 ../use-hot-run.fixture.ts。
 */
import { describe, expect, it } from 'vitest';
import { useHotRun } from '../../../src/composables/useHotRun';
import { useConfig } from '../../../src/composables/useConfig';
import { useToast } from '../../../src/composables/useToast';
import { makeModule, makeProject, makeServer } from '../../helpers';
import { projects, ROOT, SAMPLE, servers } from '../use-hot-run.fixture';
import { firstArgOf, useHotTestContext } from './hot-test-context';
import type { PrepareRequest } from '../../../src/types/run';

const ctx = useHotTestContext();

/** 同一个模块里的另一个文件 */
const OTHER = `${ROOT}/demo-order/src/main/java/com/example/demo/order/service/OtherService.java`;

describe('切回页签时的自动填入', () => {
  it('剪贴板里还是上次那条路径时，不覆盖手选的文件', async () => {
    ctx.host().readClipboard.mockReturnValue(SAMPLE);
    const hot = useHotRun();
    await hot.init();
    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE]);

    // 粘贴是追加：手选的文件加在剪贴板自动填入的那个后面
    await hot.submit(OTHER);
    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE, OTHER]);

    // 切到别的页签再回来：HotPanel 重新挂载，init 再跑一次
    await hot.init();

    // 手选的文件还在，也没有因为剪贴板残留而把 SAMPLE 再加一遍
    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE, OTHER]);
    expect(hot.classNames.value).toContain('com.example.demo.order.service.OtherService');
    // 选文件不连服务器：服务器列出来了，节点要等勾选
    expect(hot.boundServers.value).toHaveLength(1);
    expect(hot.nodes.value).toHaveLength(0);
  });

  it('剪贴板里是新复制的路径时才切换过去', async () => {
    const hot = useHotRun();
    await hot.submit(OTHER);
    expect(hot.files.value.map((file) => file.path)).toEqual([OTHER]);

    ctx.host().readClipboard.mockReturnValue(SAMPLE);
    await hot.init();

    // 切换是替换整个列表，不是追加
    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE]);
  });

  it('连续两次进入读到的剪贴板相同，第二次不再重新探测', async () => {
    ctx.host().readClipboard.mockReturnValue(SAMPLE);
    const hot = useHotRun();
    await hot.init();
    const probesAfterFirst = ctx.host().probe.mock.calls.length;

    await hot.init();

    expect(ctx.host().probe.mock.calls.length).toBe(probesAfterFirst);
    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE]);
  });

  it('还没有任何选择时恢复上次选择的文件', async () => {
    useConfig().saveLastFiles([SAMPLE]);
    const hot = useHotRun();

    await hot.init();

    expect(hot.files.value.map((file) => file.path)).toEqual([SAMPLE]);
    // 服务器列出来了，节点要等用户勾选
    expect(hot.boundServers.value).toHaveLength(1);
    expect(hot.nodes.value).toHaveLength(0);
  });
});

describe('执行前按当前项目配置重新识别', () => {
  it('项目页改了 mvn 路径之后，prepare 带的是新路径', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    await hot.selectAll();
    const [first] = projects;
    if (first === undefined) throw new Error('夹具里应有一个项目');
    useConfig().saveProjects([{ ...first, mvnPath: '/opt/maven-new/bin/mvn' }]);

    await hot.start();

    const request = firstArgOf<PrepareRequest>(ctx.host().prepare, 0);
    expect(request.project.mvnPath).toBe('/opt/maven-new/bin/mvn');
  });

  it('模块改绑了服务器之后，点一键热更新先停下来说明绑定变了，重新勾选后才执行', async () => {
    const [first] = projects;
    if (first === undefined) throw new Error('夹具里应有一个项目');
    const [base] = servers;
    if (base === undefined) throw new Error('夹具里应有一台服务器');
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    await hot.selectAll();
    expect(hot.nodes.value.map((node) => node.target.serverId)).toEqual(['s1', 's1']);

    useConfig().saveServers([
      base,
      makeServer({ id: 's2', name: '192.168.1.102', host: '192.168.1.102', username: 'root' }),
    ]);
    useConfig().saveProjects([
      { ...first, modules: [makeModule({ id: 'm1', moduleDir: 'demo-order', processPattern: 'java.*demo-order', serverIds: ['s2'] })] },
    ]);
    await hot.start();

    // 绑定变了：停下来说明，不拿旧节点去执行
    expect(ctx.host().prepare).not.toHaveBeenCalled();
    expect(useToast().message.value).toContain('绑定变了');
    expect(hot.phase.value).toBe('ready');
    // 服务器列表换成新的绑定，节点与勾选都清空，等用户重新勾
    expect(hot.boundServers.value.map((server) => server.id)).toEqual(['s2']);
    expect(hot.nodes.value).toHaveLength(0);
    expect(hot.selectedServerIds.value).toEqual([]);

    // 用户勾选新绑定的服务器：探测出节点，再点一次才真正执行
    await hot.selectAll();
    expect(hot.nodes.value.map((node) => node.target.serverId)).toEqual(['s2', 's2']);
    expect(ctx.host().probe.mock.calls.at(-1)?.[0]).toMatchObject({ id: 's2' });

    await hot.start();
    expect(ctx.host().prepare).toHaveBeenCalledTimes(1);
    const request = firstArgOf<PrepareRequest>(ctx.host().prepare, 0);
    expect(request.servers.map((server) => server.id)).toEqual(['s2']);
  });

  it('模块的进程特征改了，也先停下来说明，重新勾选后按新特征探测', async () => {
    const [first] = projects;
    if (first === undefined) throw new Error('夹具里应有一个项目');
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    await hot.selectAll();
    useConfig().saveProjects([
      { ...first, modules: [makeModule({ id: 'm1', moduleDir: 'demo-order', processPattern: 'java.*demo-base', serverIds: ['s1'] })] },
    ]);

    await hot.start();

    expect(ctx.host().prepare).not.toHaveBeenCalled();
    expect(useToast().message.value).toContain('绑定变了');
    expect(hot.nodes.value).toHaveLength(0);

    // 重新勾选后按新的进程特征探测：匹配到的是 base 模块那个进程
    await hot.selectAll();
    expect(hot.nodes.value.map((node) => node.target.pid)).toEqual([22031]);
  });

  it('项目被删了之后不能执行，节点清空并提示文件不在任何项目下', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    useConfig().saveProjects([]);

    await hot.start();

    expect(ctx.host().prepare).not.toHaveBeenCalled();
    expect(hot.fileError.value).toContain('项目');
    expect(hot.nodes.value).toHaveLength(0);
    expect(hot.module.value).toBeNull();
    expect(hot.canStart.value).toBe(false);
  });

  it('文件被删了之后不能执行，提示文件不存在', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    ctx.host().fileExists.mockResolvedValue(false);

    await hot.start();

    expect(ctx.host().prepare).not.toHaveBeenCalled();
    expect(hot.fileError.value).toContain('文件不存在');
    expect(hot.nodes.value).toHaveLength(0);
  });

  it('绑定的服务器、进程特征都没变时直接执行，不多探测一次', async () => {
    const [first] = projects;
    if (first === undefined) throw new Error('夹具里应有一个项目');
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    await hot.selectAll();
    // 换一个内容相同的新对象：页面不该把它当成绑定变了
    useConfig().saveProjects([{ ...first, name: 'DemoProject 改名' }]);
    const probesBefore = ctx.host().probe.mock.calls.length;

    await hot.start();

    expect(ctx.host().probe.mock.calls.length).toBe(probesBefore);
    expect(ctx.host().prepare).toHaveBeenCalledTimes(1);
    expect(hot.result.value?.succeeded).toBe(2);
  });

  it('被拦截后把项目加回来：重新勾选服务器出节点，再点一次才执行', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    useConfig().saveProjects([]);

    await hot.start();
    expect(hot.phase.value).toBe('idle');
    expect(hot.canStart.value).toBe(false);

    useConfig().saveProjects(projects);
    await hot.start();
    // 项目被删过：绑定变了，节点与勾选都清空，这一次只负责更新服务器列表
    expect(ctx.host().prepare).not.toHaveBeenCalled();
    expect(hot.phase.value).toBe('ready');
    expect(hot.boundServers.value).toHaveLength(1);
    expect(hot.nodes.value).toHaveLength(0);

    // 用户勾选服务器：探测出节点，这时才具备执行条件
    await hot.selectAll();
    expect(hot.canStart.value).toBe(true);
    expect(hot.nodes.value).toHaveLength(2);

    await hot.start();
    expect(ctx.host().prepare).toHaveBeenCalledTimes(1);
  });
});

describe('绑定补上之后再进页面', () => {
  it('模块后来绑定了，再进入时服务器列表更新；勾选后才探测出节点', async () => {
    useConfig().saveProjects([makeProject({ id: 'p1', name: 'DemoProject', rootPath: ROOT, modules: [] })]);
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    expect(hot.nodes.value).toHaveLength(0);
    expect(hot.moduleNotice.value).not.toBe('');

    useConfig().saveProjects(projects);
    await hot.init();

    expect(hot.moduleNotice.value).toBe('');
    expect(hot.module.value?.moduleDir).toBe('demo-order');
    // 服务器列出来了，节点要等用户勾选
    expect(hot.boundServers.value).toHaveLength(1);
    expect(hot.nodes.value).toHaveLength(0);

    await hot.selectAll();
    expect(hot.nodes.value).toHaveLength(2);
  });
});
