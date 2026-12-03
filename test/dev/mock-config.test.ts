/**
 * @file 假宿主配置测试：URL 参数解析与各步时长
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_MOCK_OPTIONS, parseMockOptions, stepDelayOf } from '../../src/dev/mock-config';

describe('parseMockOptions', () => {
  it('空查询串全部取默认值', () => {
    expect(parseMockOptions('')).toEqual({
      options: {
        scenario: 'default',
        tab: '',
        pickFiles: [],
        pickDirs: [],
        clipboard: '',
        prodDeploy: false,
        empty: false,
        failure: '',
      },
      errors: [],
    });
    expect(parseMockOptions('').options).toEqual(DEFAULT_MOCK_OPTIONS);
  });

  it('解析 scenario、pick（可重复）、pickDir 与 clipboard，并做 URL 解码', () => {
    const search = '?scenario=fail&tab=ledger&pick=/a/SaleOrderService.java&pick=/b/MenuService.java&pickDir=/demo&clipboard=%2Fa%2FSaleOrderService.java';
    expect(parseMockOptions(search)).toEqual({
      options: {
        scenario: 'fail',
        tab: 'ledger',
        pickFiles: ['/a/SaleOrderService.java', '/b/MenuService.java'],
        pickDirs: ['/demo'],
        clipboard: '/a/SaleOrderService.java',
        prodDeploy: false,
        empty: false,
        failure: '',
      },
      errors: [],
    });
  });

  it('四个约定的场景名都能识别；未知的 scenario 记入 errors 并按默认场景处理', () => {
    for (const scenario of ['default', 'fail', 'diff-error', 'slow']) {
      expect(parseMockOptions(`?scenario=${scenario}`).options.scenario).toBe(scenario);
    }
    const unknown = parseMockOptions('?scenario=exploded');
    expect(unknown.options.scenario).toBe('default');
    expect(unknown.errors).toHaveLength(1);
    expect(unknown.errors[0]).toContain('exploded');
  });

  it('tab：五个页签 id 都能定位；未知的 tab 记入 errors 并停在默认页签', () => {
    for (const tab of ['hot', 'ledger', 'servers', 'projects', 'arthas']) {
      expect(parseMockOptions(`?tab=${tab}`).options.tab).toBe(tab);
    }
    const unknown = parseMockOptions('?tab=settings');
    expect(unknown.options.tab).toBe('');
    expect(unknown.errors).toHaveLength(1);
    expect(unknown.errors[0]).toContain('settings');
  });

  it('prod=1 与 empty=1：生产部署预置与空数据开关', () => {
    expect(parseMockOptions('?prod=1').options.prodDeploy).toBe(true);
    expect(parseMockOptions('?prod=1').errors).toEqual([]);
    expect(parseMockOptions('?prod=0').options.prodDeploy).toBe(false);
    expect(parseMockOptions('?empty=1').options.empty).toBe(true);
    expect(parseMockOptions('').options.empty).toBe(false);
  });

  it('fail：六个失败点都能识别；未知的 fail 记入 errors 并按不失败处理', () => {
    for (const failure of ['probe', 'connect', 'compile', 'upload', 'download', 'versions']) {
      expect(parseMockOptions(`?fail=${failure}`).options.failure).toBe(failure);
      expect(parseMockOptions(`?fail=${failure}`).errors).toEqual([]);
    }
    const unknown = parseMockOptions('?fail=explode');
    expect(unknown.options.failure).toBe('');
    expect(unknown.errors).toHaveLength(1);
    expect(unknown.errors[0]).toContain('explode');
  });
});

describe('stepDelayOf', () => {
  it('默认每步 120 毫秒；slow 场景放大到 2 秒以上', () => {
    expect(stepDelayOf(DEFAULT_MOCK_OPTIONS)).toBe(120);
    expect(stepDelayOf({ ...DEFAULT_MOCK_OPTIONS, scenario: 'slow' })).toBeGreaterThanOrEqual(2000);
  });
});
