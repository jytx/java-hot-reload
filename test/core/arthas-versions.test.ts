/**
 * @file Arthas 版本号处理的测试：只认 x.y.z、语义版本排序、按 boot jar 大版本选默认版本、下拉选项组装
 */
import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  filterVersions,
  isValidVersion,
  majorVersionOf,
  normalizeVersions,
  pickDefaultVersion,
  pickLatestForMajor,
  sortVersions,
  versionOptionsOf,
} from '../../src/core/arthas-versions';

describe('isValidVersion', () => {
  it('只认 x.y.z', () => {
    expect(isValidVersion('3.7.3')).toBe(true);
    expect(isValidVersion('4.3.6')).toBe(true);
    expect(isValidVersion('10.0.0')).toBe(true);
    expect(isValidVersion(' 3.7.3 ')).toBe(true);
  });

  it('两段、带后缀、带前缀、带非数字的都不是版本号', () => {
    expect(isValidVersion('3.7')).toBe(false);
    expect(isValidVersion('3.7.3-SNAPSHOT')).toBe(false);
    expect(isValidVersion('3.8.0-beta')).toBe(false);
    expect(isValidVersion('v3.7.3')).toBe(false);
    expect(isValidVersion('3.7.x')).toBe(false);
    expect(isValidVersion('')).toBe(false);
  });
});

describe('majorVersionOf', () => {
  it('取大版本号', () => {
    expect(majorVersionOf('3.7.3')).toBe(3);
    expect(majorVersionOf('4.3.6')).toBe(4);
    expect(majorVersionOf(' 3.7.3 ')).toBe(3);
  });

  it('不是 x.y.z 时没有大版本', () => {
    expect(majorVersionOf('3.7')).toBeNull();
    expect(majorVersionOf('3.7.3-SNAPSHOT')).toBeNull();
    expect(majorVersionOf('')).toBeNull();
  });
});

describe('compareVersions', () => {
  it('逐段按数字比较', () => {
    expect(compareVersions('3.7.3', '3.7.2')).toBeGreaterThan(0);
    expect(compareVersions('3.7.2', '3.7.3')).toBeLessThan(0);
    expect(compareVersions('4.3.6', '3.7.3')).toBeGreaterThan(0);
    expect(compareVersions('3.7.3', '3.7.3')).toBe(0);
  });

  it('小版本按数字比，不按字符串比：3.10.0 比 3.9.0 新', () => {
    expect(compareVersions('3.10.0', '3.9.0')).toBeGreaterThan(0);
  });

  it('段数不足的部分按 0 处理', () => {
    expect(compareVersions('3.7', '3.7.0')).toBe(0);
    expect(compareVersions('3.7.1', '3.7')).toBeGreaterThan(0);
  });
});

describe('filterVersions', () => {
  it('滤掉非 x.y.z 的，去掉重复，保持原有顺序', () => {
    const input = ['4.3.6', '4.3.6', '3.7', '3.7.3', 'latest', '3.8.0-beta', ' 3.7.2 '];
    expect(filterVersions(input)).toEqual(['4.3.6', '3.7.3', '3.7.2']);
  });

  it('不改入参', () => {
    const input = ['3.7.3', 'x'];
    const snapshot = JSON.stringify(input);
    filterVersions(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('空列表返回空数组', () => {
    expect(filterVersions([])).toEqual([]);
  });
});

describe('sortVersions', () => {
  it('从新到旧、从旧到新两种方向', () => {
    const input = ['3.7.3', '4.3.6', '3.10.0', '4.3.5'];
    expect(sortVersions(input, 'desc')).toEqual(['4.3.6', '4.3.5', '3.10.0', '3.7.3']);
    expect(sortVersions(input, 'asc')).toEqual(['3.7.3', '3.10.0', '4.3.5', '4.3.6']);
  });

  it('不改入参', () => {
    const input = ['3.7.3', '4.3.6'];
    const snapshot = JSON.stringify(input);
    sortVersions(input, 'desc');
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});

describe('normalizeVersions', () => {
  it('过滤 + 排序：官方接口的原始结果直接可用', () => {
    const raw = ['3.7.3\n', '4.3.6', 'master', '3.7', '4.3.5'];
    expect(normalizeVersions(raw, 'desc')).toEqual(['4.3.6', '4.3.5', '3.7.3']);
  });
});

describe('pickLatestForMajor', () => {
  it('取该大版本下的最高版本', () => {
    expect(pickLatestForMajor(['3.7.3', '3.7.1', '4.3.6'], 3)).toBe('3.7.3');
    expect(pickLatestForMajor(['3.7.3', '3.10.0'], 3)).toBe('3.10.0');
    expect(pickLatestForMajor(['4.3.6', '4.3.5'], 4)).toBe('4.3.6');
  });

  it('没有该大版本时为 null', () => {
    expect(pickLatestForMajor(['3.7.3'], 4)).toBeNull();
    expect(pickLatestForMajor([], 3)).toBeNull();
  });
});

describe('pickDefaultVersion', () => {
  it('优先取这台服务器已装的、同大版本的最高版本（与应用用户排障用的版本一致）', () => {
    const installed = ['3.7.1', '3.7.3'];
    const candidates = ['4.3.6', '3.7.3', '3.8.0'];
    expect(pickDefaultVersion(installed, candidates, 3)).toBe('3.7.3');
  });

  it('已装版本的大版本对不上时，退回官方列表里该大版本的最新版', () => {
    const installed = ['4.3.6'];
    const candidates = ['4.3.6', '3.7.3', '3.8.0'];
    expect(pickDefaultVersion(installed, candidates, 3)).toBe('3.8.0');
  });

  it('已装版本与官方列表都没有该大版本时为 null', () => {
    expect(pickDefaultVersion(['4.3.6'], ['4.3.6', '4.3.5'], 3)).toBeNull();
  });

  it('boot jar 的大版本读不出来时：先取已装版本的最高版本，再取官方列表的最高版本', () => {
    expect(pickDefaultVersion(['3.7.1', '3.7.3'], ['4.3.6'], null)).toBe('3.7.3');
    expect(pickDefaultVersion([], ['3.7.1', '4.3.6'], null)).toBe('4.3.6');
    expect(pickDefaultVersion([], [], null)).toBeNull();
  });

  it('已装版本里混进非 x.y.z 的会被忽略', () => {
    expect(pickDefaultVersion(['latest', '3.7.3'], [], 3)).toBe('3.7.3');
  });
});

describe('versionOptionsOf', () => {
  it('官方版本过滤排序后就是下拉的选项', () => {
    expect(versionOptionsOf(['3.7.3', '4.3.6', 'master', '4.3.5'], '')).toEqual([
      '4.3.6',
      '4.3.5',
      '3.7.3',
    ]);
  });

  it('当前版本不在官方列表里时补到最前面：原生 select 找不到 option 就显示空白', () => {
    expect(versionOptionsOf(['4.3.6', '3.7.3'], '3.6.0')).toEqual(['3.6.0', '4.3.6', '3.7.3']);
  });

  it('当前版本已经在官方列表里时不重复添加', () => {
    expect(versionOptionsOf(['4.3.6', '3.7.3'], '3.7.3')).toEqual(['4.3.6', '3.7.3']);
  });

  it('没有当前版本时只给官方列表', () => {
    expect(versionOptionsOf(['3.7.3'], '  ')).toEqual(['3.7.3']);
  });
});
