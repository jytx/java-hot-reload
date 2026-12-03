/**
 * @file Arthas attach 属主校验的单测（纯函数）
 */
import { describe, expect, it } from 'vitest';
import { attachOwnerError } from '../../../public/host/arthas/attach-guard.js';

describe('attachOwnerError', () => {
  it('root 可以 attach 任意用户的 JVM', () => {
    expect(attachOwnerError('root', 'app')).toBeNull();
  });

  it('非 root 只能 attach 自己启动的 JVM', () => {
    expect(attachOwnerError('deploy', 'deploy')).toBeNull();
    expect(attachOwnerError('deploy', 'app')).toContain('非 root 只能 attach 自己启动的 JVM');
  });

  it('目标进程属主未知时拒绝 attach', () => {
    expect(attachOwnerError('deploy', '')).toContain('无法确认目标 JVM 的属主');
  });
});
