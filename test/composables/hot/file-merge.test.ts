/**
 * @file 文件列表合并规则的单测（纯函数）：追加、去重、同模块、移除、提示文案
 *
 * 规则本身在 src/composables/hot/file-merge.ts；状态机层面的用例在 use-hot-run-multi-file.test.ts。
 */
import { describe, expect, it } from 'vitest';
import {
  linesOf,
  moduleNoticeOf,
  planFileMerge,
  rejectionNoticeOf,
  removeFileOf,
} from '../../../src/composables/hot/file-merge';
import { EMPTY_HOT_TARGET, type HotFile, type HotTarget } from '../../../src/components/hot/hot-rules';
import { makeProject } from '../../helpers';

/** 工程根目录 */
const ROOT = '/Users/dev/code/demo-project';

/** demo-order 模块下的两个文件 */
const ORDER_A = `${ROOT}/demo-order/src/main/java/com/example/order/A.java`;
const ORDER_B = `${ROOT}/demo-order/src/main/java/com/example/order/dao/B.java`;
/** demo-base 模块下的文件 */
const BASE_C = `${ROOT}/demo-base/src/main/java/com/example/base/C.java`;

/** 项目：demo-order 有绑定，demo-base 没有 */
const projects = [makeProject({})];

/** 由路径造一个已选文件 */
const fileOf = (path: string): HotFile => ({
  path,
  className: `${path.split('/').slice(-1)[0]?.replace('.java', '') ?? ''}`,
});

/** demo-order 模块的归属 */
const orderTarget: HotTarget = {
  project: projects[0] ?? null,
  module: projects[0]?.modules[0] ?? null,
  moduleName: 'demo-order',
};

describe('planFileMerge', () => {
  it('列表为空时，一批路径全部加入，归属取第一个文件的模块', () => {
    const plan = planFileMerge([], EMPTY_HOT_TARGET, [ORDER_A, ORDER_B], projects);
    expect(plan.files.map((file) => file.path)).toEqual([ORDER_A, ORDER_B]);
    expect(plan.files.map((file) => file.className)).toEqual(['com.example.order.A', 'com.example.order.dao.B']);
    expect(plan.target.moduleName).toBe('demo-order');
    expect(plan.target.module?.moduleDir).toBe('demo-order');
    expect(plan.rejected).toEqual([]);
    expect(plan.duplicates).toBe(0);
  });

  it('追加：原有的在前、新加入的在后，归属不变', () => {
    const plan = planFileMerge([fileOf(ORDER_A)], orderTarget, [ORDER_B], projects);
    expect(plan.files.map((file) => file.path)).toEqual([ORDER_A, ORDER_B]);
    expect(plan.target).toBe(orderTarget);
  });

  it('已经在列表里的文件跳过，不重复（同一批里出现两次也一样）', () => {
    const plan = planFileMerge([fileOf(ORDER_A)], orderTarget, [ORDER_A, ORDER_B, ORDER_B], projects);
    expect(plan.files.map((file) => file.path)).toEqual([ORDER_A, ORDER_B]);
    expect(plan.duplicates).toBe(2);
    expect(plan.rejected).toEqual([]);
  });

  it('不同模块的文件拒绝加入，原因说清楚列表里的文件属于哪个模块；原有选择不变', () => {
    const plan = planFileMerge([fileOf(ORDER_A)], orderTarget, [BASE_C], projects);
    expect(plan.files.map((file) => file.path)).toEqual([ORDER_A]);
    expect(plan.target).toBe(orderTarget);
    expect(plan.rejected).toHaveLength(1);
    expect(plan.rejected[0]?.path).toBe(BASE_C);
    expect(plan.rejected[0]?.reason).toContain('一次只能热更同一个模块的文件');
    expect(plan.rejected[0]?.reason).toContain('demo-order');
  });

  it('同一批里有别的模块的文件：第一个合法的文件定模块，后面的必须跟它同模块', () => {
    const plan = planFileMerge([], EMPTY_HOT_TARGET, [BASE_C, ORDER_A], projects);
    expect(plan.files.map((file) => file.path)).toEqual([BASE_C]);
    expect(plan.target.moduleName).toBe('demo-base');
    expect(plan.rejected[0]?.path).toBe(ORDER_A);
  });

  it('不是 .java、不在任何项目下、不是标准布局的文件被拒绝，原因沿用识别的文案', () => {
    const plan = planFileMerge(
      [],
      EMPTY_HOT_TARGET,
      [`${ROOT}/demo-order/README.md`, '/other/place/A.java', `${ROOT}/demo-order/src/test/java/T.java`],
      projects,
    );
    expect(plan.files).toEqual([]);
    expect(plan.rejected.map((item) => item.reason)).toEqual([
      expect.stringContaining('不是 .java 文件'),
      expect.stringContaining('不在任何已配置项目'),
      expect.stringContaining('不是标准 Maven 布局'),
    ]);
  });

  it('模块还没绑定的文件也能加入：归属记下模块，module 为 null', () => {
    const plan = planFileMerge([], EMPTY_HOT_TARGET, [BASE_C], projects);
    expect(plan.files).toHaveLength(1);
    expect(plan.target.module).toBeNull();
    expect(plan.target.moduleName).toBe('demo-base');
  });

  it('路径先规范化再去重：写法不同但指向同一个文件的只算一个', () => {
    const plan = planFileMerge([fileOf(ORDER_A)], orderTarget, [`${ORDER_A.replace('/demo-order/', '/demo-order//')}`], projects);
    expect(plan.files).toHaveLength(1);
    expect(plan.duplicates).toBe(1);
  });
});

describe('removeFileOf', () => {
  it('移除一个文件，其余保留、归属不变', () => {
    const next = removeFileOf([fileOf(ORDER_A), fileOf(ORDER_B)], orderTarget, ORDER_A);
    expect(next.files.map((file) => file.path)).toEqual([ORDER_B]);
    expect(next.target).toBe(orderTarget);
  });

  it('移除最后一个文件时归属也清空', () => {
    const next = removeFileOf([fileOf(ORDER_A)], orderTarget, ORDER_A);
    expect(next.files).toEqual([]);
    expect(next.target).toBe(EMPTY_HOT_TARGET);
  });
});

describe('moduleNoticeOf', () => {
  it('列表里有文件、模块没绑定时给出提示；绑定了或没有文件时为空', () => {
    const unbound: HotTarget = { project: projects[0] ?? null, module: null, moduleName: 'demo-base' };
    expect(moduleNoticeOf(unbound, true)).toContain('demo-base');
    expect(moduleNoticeOf(orderTarget, true)).toBe('');
    expect(moduleNoticeOf(unbound, false)).toBe('');
  });
});

describe('rejectionNoticeOf', () => {
  it('没有被拒绝的文件时为空', () => {
    expect(rejectionNoticeOf([], 0)).toBe('');
  });

  it('原因相同的多个文件只说一遍原因', () => {
    const notice = rejectionNoticeOf(
      [
        { path: '/x/A.java', reason: '文件不在任何已配置项目' },
        { path: '/x/B.java', reason: '文件不在任何已配置项目' },
      ],
      0,
    );
    expect(notice).toBe('2 个文件没有加入（A.java、B.java：文件不在任何已配置项目）');
  });

  it('原因不同的文件各说各的', () => {
    const notice = rejectionNoticeOf(
      [
        { path: '/x/A.java', reason: '原因一' },
        { path: '/x/B.java', reason: '原因二' },
      ],
      0,
    );
    expect(notice).toBe('2 个文件没有加入（A.java：原因一；B.java：原因二）');
  });

  it('重复与被拒绝同时存在时都说到', () => {
    expect(rejectionNoticeOf([{ path: '/x/A.java', reason: '原因一' }], 2)).toBe(
      '1 个文件没有加入（A.java：原因一）；2 个文件已经在列表里，已跳过',
    );
  });
});

describe('linesOf（粘贴的文本拆成路径）', () => {
  it('按行拆开，去掉每行首尾的空白与空行；Windows 的换行也认', () => {
    expect(linesOf(' /x/A.java \r\n\n  /x/B.java\n/x/C.java  ')).toEqual(['/x/A.java', '/x/B.java', '/x/C.java']);
  });

  it('只有空白时得到空列表（回车了但没贴路径）', () => {
    expect(linesOf('   \n \n')).toEqual([]);
  });
});
