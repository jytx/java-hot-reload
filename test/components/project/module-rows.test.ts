/**
 * @file 项目页纯函数测试：模块行的默认进程特征、扫描模块的合并、mvn 参数的文本与数组互转
 */
import { describe, expect, it } from 'vitest';
import {
  createModuleRow,
  defaultProcessPattern,
  escapeRegExp,
  formatMvnArgs,
  mergeScannedModules,
  parseMvnArgs,
} from '../../../src/components/project/module-rows';
import { makeModule } from '../../helpers';

describe('defaultProcessPattern', () => {
  it('默认特征是 java.*<模块目录>', () => {
    expect(defaultProcessPattern('demo-order')).toBe('java.*demo-order');
    expect(defaultProcessPattern('demo-base')).toBe('java.*demo-base');
  });

  it('模块目录两边的空白先去掉', () => {
    expect(defaultProcessPattern('  demo-order  ')).toBe('java.*demo-order');
  });

  it('模块目录里的正则元字符要转义：生成的特征是合法正则，且不会放宽匹配范围', () => {
    expect(defaultProcessPattern('demo.order')).toBe('java.*demo\\.order');
    // 目录里带未配对的括号时，生成的仍然是能编译的正则
    expect(defaultProcessPattern('demo(v2')).toBe('java.*demo\\(v2');
    expect(defaultProcessPattern('app[1')).toBe('java.*app\\[1');
    expect(() => new RegExp(defaultProcessPattern('demo(v2'))).not.toThrow();
    // 点不再当通配：demoXorder.jar 不该被当成 demo.order
    expect(new RegExp(defaultProcessPattern('demo.order')).test('java -jar /app/demoXorder.jar')).toBe(false);
    expect(new RegExp(defaultProcessPattern('demo.order')).test('java -jar /app/demo.order.jar')).toBe(true);
  });
});

describe('escapeRegExp', () => {
  it('把正则元字符转义掉，其它字符原样保留', () => {
    expect(escapeRegExp('demo-order')).toBe('demo-order');
    expect(escapeRegExp('a.b*c')).toBe('a\\.b\\*c');
    expect(escapeRegExp('(x)[y]{z}')).toBe('\\(x\\)\\[y\\]\\{z\\}');
  });
});

describe('createModuleRow', () => {
  it('模块目录去掉空白，特征用默认值，服务器先不选', () => {
    const row = createModuleRow(' demo-order ');
    expect(row.moduleDir).toBe('demo-order');
    expect(row.processPattern).toBe('java.*demo-order');
    expect(row.serverIds).toEqual([]);
    expect(row.id).not.toBe('');
  });

  it('每次调用都是新对象，id 不重复', () => {
    const first = createModuleRow('demo-order');
    const second = createModuleRow('demo-order');
    expect(first).not.toBe(second);
    expect(first.id).not.toBe(second.id);
  });
});

describe('mergeScannedModules', () => {
  it('扫描结果填成新行，特征用默认值', () => {
    const merged = mergeScannedModules([], ['demo-order', 'demo-base']);
    expect(merged).toHaveLength(2);
    expect(merged.map((item) => item.moduleDir)).toEqual(['demo-order', 'demo-base']);
    expect(merged.map((item) => item.processPattern)).toEqual(['java.*demo-order', 'java.*demo-base']);
    expect(merged.every((item) => item.serverIds.length === 0)).toBe(true);
  });

  it('已绑定的模块不重复添加，也不覆盖用户改过的特征与服务器', () => {
    const existing = [makeModule({ moduleDir: 'demo-order', processPattern: '自定义特征', serverIds: ['s1'] })];
    const merged = mergeScannedModules(existing, ['demo-order', 'demo-base']);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.processPattern).toBe('自定义特征');
    expect(merged[0]?.serverIds).toEqual(['s1']);
    expect(merged[1]?.moduleDir).toBe('demo-base');
  });

  it('扫描结果里的重复项与空项只算一次', () => {
    const merged = mergeScannedModules([], ['demo-order', 'demo-order', '  ', ' demo-base ']);
    expect(merged.map((item) => item.moduleDir)).toEqual(['demo-order', 'demo-base']);
  });

  it('没有新增时返回新数组，入参不被改动', () => {
    const existing = [makeModule({ moduleDir: 'demo-order' })];
    const merged = mergeScannedModules(existing, ['demo-order']);
    expect(merged).not.toBe(existing);
    expect(existing).toHaveLength(1);
  });
});

describe('parseMvnArgs / formatMvnArgs', () => {
  it('文本按空白拆成参数数组', () => {
    const result = parseMvnArgs('-o -Dcheckstyle.skip=true -q');
    expect(result).toEqual({ ok: true, args: ['-o', '-Dcheckstyle.skip=true', '-q'] });
    expect(parseMvnArgs('  -o   -q  ')).toEqual({ ok: true, args: ['-o', '-q'] });
  });

  it('空文本得到空数组', () => {
    expect(parseMvnArgs('')).toEqual({ ok: true, args: [] });
    expect(parseMvnArgs('   ')).toEqual({ ok: true, args: [] });
  });

  it('含空格的参数用引号括起来时是一个参数，不会被拆坏', () => {
    expect(parseMvnArgs('-Dfoo="a b" -o')).toEqual({ ok: true, args: ['-Dfoo=a b', '-o'] });
    expect(parseMvnArgs("-Dfoo='a b' -o")).toEqual({ ok: true, args: ['-Dfoo=a b', '-o'] });
  });

  it('引号没闭合时给出原因，不抛异常', () => {
    const result = parseMvnArgs('-Dfoo="a b');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('没闭合的引号');
  });

  it('以反斜杠结尾的转义也给出原因', () => {
    const result = parseMvnArgs('-Dfoo=a\\');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('反斜杠');
  });

  it('数组拼回一行文本', () => {
    expect(formatMvnArgs(['-o', '-Dcheckstyle.skip=true', '-q'])).toBe('-o -Dcheckstyle.skip=true -q');
    expect(formatMvnArgs([])).toBe('');
  });

  it('含空格的参数还原时被引号括起来', () => {
    expect(formatMvnArgs(['-Dfoo=a b', '-o'])).toBe('"-Dfoo=a b" -o');
    expect(formatMvnArgs(['say "hi"'])).toBe('"say \\"hi\\""');
  });

  it('文本与数组互转是闭合的', () => {
    const args = ['-o', '-q'];
    expect(parseMvnArgs(formatMvnArgs(args))).toEqual({ ok: true, args });
    // 含空格的参数也要闭合：这是「参数被无声拆坏」那条缺陷的回归
    const withSpace = ['-Dfoo=a b', '-o'];
    expect(parseMvnArgs(formatMvnArgs(withSpace))).toEqual({ ok: true, args: withSpace });
    const withQuote = ['say "hi"', '-o'];
    expect(parseMvnArgs(formatMvnArgs(withQuote))).toEqual({ ok: true, args: withQuote });
  });
});
