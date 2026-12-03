/**
 * @file 「开始时发送文本」的解析与校验测试（渲染层纯函数）
 *
 * 三件事：
 * 1. 从文本里认 su 切换（su - 用户 / su 用户 / su -l 用户），认不出就是没有切换；
 * 2. 实际执行命令的用户：切了就是目标用户，没切就是 SSH 登录用户；
 * 3. 校验：只认 su 形式，别的写法给出原因。
 */
import { describe, expect, it } from 'vitest';
import {
  effectiveUserOf,
  switchUserOf,
  validateStartText,
} from '../../src/core/server-identity';

describe('switchUserOf', () => {
  it('认得 su - 用户、su 用户、su -l 用户', () => {
    expect(switchUserOf('su - appuser')).toBe('appuser');
    expect(switchUserOf('su appuser')).toBe('appuser');
    expect(switchUserOf('su -l appuser')).toBe('appuser');
  });

  it('前后有空白也认得', () => {
    expect(switchUserOf('  su - appuser  ')).toBe('appuser');
  });

  it('空串表示不切换', () => {
    expect(switchUserOf('')).toBeNull();
    expect(switchUserOf('   ')).toBeNull();
    expect(switchUserOf(undefined)).toBeNull();
  });

  it('不是 su 形式就认不出', () => {
    expect(switchUserOf('cd /opt')).toBeNull();
    expect(switchUserOf('sudo -u appuser')).toBeNull();
    expect(switchUserOf('echo su - appuser')).toBeNull();
  });

  it('su 后面还有别的内容时认不出（不能安全地与 -c 组合）', () => {
    expect(switchUserOf('su - appuser && cd /opt')).toBeNull();
  });
});

describe('effectiveUserOf', () => {
  it('没切换时就是 SSH 登录用户', () => {
    expect(effectiveUserOf('root', '')).toBe('root');
    expect(effectiveUserOf('dev', undefined)).toBe('dev');
  });

  it('切换了就是目标用户', () => {
    expect(effectiveUserOf('root', 'su - appuser')).toBe('appuser');
  });
});

describe('validateStartText', () => {
  it('留空通过', () => {
    expect(validateStartText('')).toBe('');
    expect(validateStartText('  ')).toBe('');
  });

  it('su 形式通过', () => {
    expect(validateStartText('su - appuser')).toBe('');
    expect(validateStartText('su appuser')).toBe('');
  });

  it('别的写法给出原因', () => {
    expect(validateStartText('cd /opt')).toContain('只支持 su 切换用户');
  });
});
