/**
 * @file Java 路径解析的测试：工程最长前缀匹配、模块目录、类全名、布局校验
 */
import { describe, expect, it } from 'vitest';
import {
  bindingKeyOf,
  findModuleBinding,
  identifyTarget,
  isJavaFilePath,
  matchProject,
  moduleUnboundNoticeOf,
  normalizeModuleDir,
  normalizePath,
  parseJavaFileIn,
} from '../../../src/core/java/path';
import { makeModule, makeProject } from '../../helpers';

/** DemoProject 工程的根目录与示例文件 */
const ROOT = '/Users/dev/code/demo-project';
const SAMPLE = `${ROOT}/demo-order/src/main/java/com/example/demo/order/service/SaleOrderService.java`;

describe('normalizePath', () => {
  it('统一分隔符、去掉重复斜杠与结尾斜杠', () => {
    expect(normalizePath('  /a//b/c/  ')).toBe('/a/b/c');
    expect(normalizePath('C:\\code\\demo')).toBe('C:/code/demo');
    expect(normalizePath('/a/b')).toBe('/a/b');
  });
});

describe('isJavaFilePath', () => {
  it('只看后缀（不查磁盘）', () => {
    expect(isJavaFilePath('/a/b/C.java')).toBe(true);
    expect(isJavaFilePath('/a/b/C.JAVA')).toBe(true);
    expect(isJavaFilePath('/a/b/C.class')).toBe(false);
    expect(isJavaFilePath('')).toBe(false);
  });
});

describe('matchProject', () => {
  it('按工程根目录前缀匹配，命中文件所在的那个工程', () => {
    const project = makeProject({ id: 'p1', rootPath: ROOT });
    expect(matchProject(SAMPLE, [project])?.id).toBe('p1');
  });

  it('多个工程都命中时取根目录最长的那个', () => {
    const outer = makeProject({ id: 'outer', rootPath: '/Users/dev/code' });
    const inner = makeProject({ id: 'inner', rootPath: `${ROOT}/demo-order` });
    expect(matchProject(SAMPLE, [outer, inner])?.id).toBe('inner');
    expect(matchProject(SAMPLE, [inner, outer])?.id).toBe('inner');
  });

  it('文件不在任何工程根目录之下时为 null', () => {
    const project = makeProject({ id: 'p1', rootPath: ROOT });
    expect(matchProject('/other/place/A.java', [project])).toBeNull();
    // 工程根目录本身不算命中：根目录不是 .java 文件
    expect(matchProject(`${ROOT}/other/A.java`, [project])?.id).toBe('p1');
  });
});

describe('parseJavaFileIn', () => {
  it('拆出模块目录、包路径与类全名', () => {
    const parsed = parseJavaFileIn(SAMPLE, ROOT);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.info.moduleName).toBe('demo-order');
    expect(parsed.info.packagePath).toBe('com/example/demo/order/service');
    expect(parsed.info.simpleName).toBe('SaleOrderService');
    expect(parsed.info.className).toBe('com.example.demo.order.service.SaleOrderService');
    expect(parsed.info.fileName).toBe('SaleOrderService.java');
  });

  it('嵌套模块目录取 src/main/java 的上一级', () => {
    const parsed = parseJavaFileIn(`${ROOT}/a/b/src/main/java/com/x/A.java`, ROOT);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.info.moduleName).toBe('a/b');
    expect(parsed.info.className).toBe('com.x.A');
  });

  it('工程根目录本身就是模块时，模块目录为空串', () => {
    const parsed = parseJavaFileIn(`${ROOT}/src/main/java/com/x/A.java`, ROOT);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.info.moduleName).toBe('');
    expect(parsed.info.className).toBe('com.x.A');
  });

  it('默认包（没有包路径）时类全名就是类简名', () => {
    const parsed = parseJavaFileIn(`${ROOT}/demo-order/src/main/java/A.java`, ROOT);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.info.packagePath).toBe('');
    expect(parsed.info.className).toBe('A');
  });

  it('不是 .java 文件时给出原因', () => {
    const parsed = parseJavaFileIn(`${ROOT}/demo-order/src/main/java/com/x/A.class`, ROOT);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain('不是 .java 文件');
  });

  it('不是标准 Maven 布局（缺少 src/main/java）时给出原因', () => {
    const parsed = parseJavaFileIn(`${ROOT}/demo-order/src/com/x/A.java`, ROOT);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain('src/main/java');
  });

  it('文件不在工程根目录之下时给出原因', () => {
    const parsed = parseJavaFileIn('/other/A.java', ROOT);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain('不在工程根目录');
  });
});

describe('findModuleBinding', () => {
  it('按模块目录找到绑定', () => {
    const project = makeProject({ modules: [makeModule({ moduleDir: 'demo-order' })] });
    expect(findModuleBinding(project, 'demo-order')?.moduleDir).toBe('demo-order');
  });

  it('模块目录写法不同（前后斜杠）也能找到', () => {
    const project = makeProject({ modules: [makeModule({ moduleDir: '/demo-order/' })] });
    expect(findModuleBinding(project, 'demo-order')).not.toBeNull();
  });

  it('项目里没有这个模块时为 null', () => {
    const project = makeProject({ modules: [makeModule({ moduleDir: 'demo-base' })] });
    expect(findModuleBinding(project, 'demo-order')).toBeNull();
  });
});

describe('normalizeModuleDir', () => {
  it('去掉开头的 ./ 与结尾的斜杠', () => {
    expect(normalizeModuleDir('./demo-order/')).toBe('demo-order');
    expect(normalizeModuleDir('  demo-base  ')).toBe('demo-base');
  });
});

describe('identifyTarget', () => {
  it('文件在项目里且模块已绑定：给出项目、绑定、类全名与模块目录', () => {
    const project = makeProject({ id: 'p1', rootPath: ROOT });
    expect(identifyTarget(SAMPLE, [project])).toEqual({
      ok: true,
      target: {
        project,
        module: project.modules[0],
        className: 'com.example.demo.order.service.SaleOrderService',
        moduleName: 'demo-order',
      },
      notice: '',
    });
  });

  it('模块没绑定到项目：仍算识别成功，module 为 null 并带提示', () => {
    const project = makeProject({ id: 'p1', name: 'DemoProject', rootPath: ROOT, modules: [] });
    const identity = identifyTarget(SAMPLE, [project]);
    expect(identity.ok).toBe(true);
    if (!identity.ok) throw new Error('应当识别成功');
    expect(identity.target.module).toBeNull();
    expect(identity.target.project?.id).toBe('p1');
    expect(identity.notice).toContain('项目「DemoProject」');
  });

  it('不是 .java、不在项目下、项目被删了：给出原因', () => {
    expect(identifyTarget('/x/README.md', [makeProject({ rootPath: ROOT })])).toEqual({
      ok: false,
      error: '不是 .java 文件：/x/README.md',
    });
    expect(identifyTarget(SAMPLE, [])).toEqual({
      ok: false,
      error: `这个文件不在任何已配置项目的工程根目录下，请到「项目」页添加：${SAMPLE}`,
    });
  });
});

describe('bindingKeyOf', () => {
  it('进程特征或部署服务器变了指纹就变；只改与绑定无关的字段不变', () => {
    const before = bindingKeyOf({
      project: makeProject({ id: 'p1' }),
      module: makeModule({ moduleDir: 'demo-order', processPattern: 'java.*demo-order', serverIds: ['s1'] }),
    });
    expect(
      bindingKeyOf({
        project: makeProject({ id: 'p1', mvnPath: '/other/mvn' }),
        module: makeModule({ moduleDir: 'demo-order', processPattern: 'java.*demo-order', serverIds: ['s1'] }),
      }),
    ).toBe(before);
    expect(
      bindingKeyOf({
        project: makeProject({ id: 'p1' }),
        module: makeModule({ moduleDir: 'demo-order', processPattern: 'java.*demo-order', serverIds: ['s1', 's2'] }),
      }),
    ).not.toBe(before);
    expect(bindingKeyOf({ project: null, module: null })).toBe('');
  });
});

describe('moduleUnboundNoticeOf', () => {
  it('模块没绑定时点出模块与项目的名字', () => {
    const project = makeProject({ name: 'DemoProject' });
    const notice = moduleUnboundNoticeOf({ project, moduleName: 'demo-order' });
    expect(notice).toContain('demo-order');
    expect(notice).toContain('DemoProject');
    // 与 identifyTarget 给出的提示是同一句
    expect(
      identifyTarget('/Users/dev/code/demo-project/demo-order/src/main/java/com/x/A.java', [
        { ...project, modules: [] },
      ]),
    ).toMatchObject({ ok: true, notice });
  });
});
