/**
 * @file 「开始时发送文本」的命令包装测试（preload 侧纯函数）
 *
 * 要验的是：每条远端命令都被包进 su 的 -c 参数里，而不是「连上后发一次 su」。
 * SSH 的 exec 通道每次都是独立的非交互会话，没有会话状态 ——
 * 发一次 su 只会开启一个立刻因标准输入 EOF 而退出的登录 shell，下一条命令又回到 root。
 */
import { describe, expect, it } from 'vitest';
import {
  effectiveUserOf,
  switchUserOf,
  wrapCommand,
} from '../../../public/host/ssh/command-wrap.js';
import { shellQuote } from '../../../public/host/ssh/shell-quote.js';

describe('switchUserOf', () => {
  it('认得 su 的各种写法', () => {
    expect(switchUserOf('su - appuser')).toBe('appuser');
    expect(switchUserOf('su appuser')).toBe('appuser');
    expect(switchUserOf('su -l appuser')).toBe('appuser');
  });

  it('空与不认识的形式都表示没有切换', () => {
    expect(switchUserOf('')).toBeNull();
    expect(switchUserOf(undefined)).toBeNull();
    expect(switchUserOf('cd /opt')).toBeNull();
  });
});

describe('wrapCommand', () => {
  it('不切换时原样返回', () => {
    const command = 'bash -c \'echo hi\' hr';
    expect(wrapCommand(command, shellQuote, '')).toBe(command);
    expect(wrapCommand(command, shellQuote, 'cd /opt')).toBe(command);
  });

  it('切换时把命令包进 su 的 -c 参数', () => {
    const command = 'bash -c \'echo hi\' hr';
    expect(wrapCommand(command, shellQuote, 'su - appuser')).toBe(
      `su - appuser -c ${shellQuote(command)}`,
    );
  });

  it('命令里的单引号被转义，参数不会被拆坏', () => {
    const command = 'bash -c \'echo "$1"\' hr /tmp/hot deploy';
    const wrapped = wrapCommand(command, shellQuote, 'su - appuser');
    // 包在最外层的是 su 的 -c 参数，整条命令是一个参数
    expect(wrapped.startsWith('su - appuser -c ')).toBe(true);
    expect(wrapped).toContain('echo');
    // 原命令里的单引号已被 shellQuote 转义（' 变成 '\''），外层不会提前闭合
    expect(wrapped).toContain("'\\''");
  });

  it('su 后面还有别的内容时不包装（不能安全地与 -c 组合）', () => {
    const command = 'echo hi';
    expect(wrapCommand(command, shellQuote, 'su - appuser && cd /opt')).toBe(command);
  });
});

describe('effectiveUserOf', () => {
  it('没切换时是 SSH 登录用户', () => {
    expect(effectiveUserOf('root', '')).toBe('root');
    expect(effectiveUserOf('root', undefined)).toBe('root');
  });

  it('切换了是目标用户', () => {
    expect(effectiveUserOf('root', 'su - appuser')).toBe('appuser');
  });
});
