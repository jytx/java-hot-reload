/**
 * @file 远端部署纯函数的单测：工作目录归一化与批次目录拼接
 */
import { describe, expect, it } from 'vitest';
import { remoteDirOf, remoteWorkDirOf } from '../../../public/host/arthas/remote-deploy.js';
import { makeServer } from '../pipeline/pipeline-helpers.js';

describe('remoteWorkDirOf', () => {
  it('去掉尾部斜杠，空值按根目录处理', () => {
    expect(remoteWorkDirOf(makeServer({ remoteWorkDir: '/tmp/hotdeploy///' }))).toBe('/tmp/hotdeploy');
    expect(remoteWorkDirOf(makeServer({ remoteWorkDir: '' }))).toBe('/');
  });
});

describe('remoteDirOf', () => {
  it('批次目录位于工作目录下，名字带时间戳与随机后缀', () => {
    const dir = remoteDirOf(makeServer({ remoteWorkDir: '/tmp/hotdeploy/' }), 'A');
    expect(dir).toMatch(/^\/tmp\/hotdeploy\/A-\d{14}-[0-9a-f]{6}$/);
  });
});
