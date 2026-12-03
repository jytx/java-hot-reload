/**
 * @file 远端部署纯函数的单测：工作目录归一化、批次目录拼接、上传清单的相对路径
 */
import { describe, expect, it } from 'vitest';
import { remoteDirOf, remoteWorkDirOf, uploadPayloadOf } from '../../../public/host/arthas/remote-deploy.js';
import { makeServer } from '../pipeline/pipeline-helpers.js';

/** 一份编译产物 */
const classFileOf = (className: string, name: string): { className: string; name: string; path: string; size: number } => ({
  className,
  name,
  path: `/build/${name}`,
  size: 16,
});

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

describe('uploadPayloadOf', () => {
  it('产物按包路径放：类全名的包路径 + 文件名；默认包的类直接放在批次目录下', () => {
    expect(
      uploadPayloadOf([
        classFileOf('com.x.order.SaleOrderService', 'SaleOrderService.class'),
        classFileOf('com.x.order.SaleOrderService', 'SaleOrderService$1.class'),
        classFileOf('Main', 'Main.class'),
      ]),
    ).toEqual([
      { localPath: '/build/SaleOrderService.class', fileName: 'com/x/order/SaleOrderService.class' },
      { localPath: '/build/SaleOrderService$1.class', fileName: 'com/x/order/SaleOrderService$1.class' },
      { localPath: '/build/Main.class', fileName: 'Main.class' },
    ]);
  });

  it('两份产物会落到同一个远端文件时拒绝：后写的会把先写的盖掉，热更进去的就是另一个类', () => {
    // 同一个类被列了两遍（类名重复时产物就重复）
    expect(() =>
      uploadPayloadOf([classFileOf('com.x.User', 'User.class'), classFileOf('com.x.User', 'User.class')]),
    ).toThrow('有两份编译产物会上传到同一个远端文件：com/x/User.class');
  });

  it('不同包的同名类不会撞：包路径把它们分到了不同的子目录', () => {
    const payload = uploadPayloadOf([classFileOf('com.a.User', 'User.class'), classFileOf('com.b.User', 'User.class')]);
    expect(payload.map((item) => item.fileName)).toEqual(['com/a/User.class', 'com/b/User.class']);
  });
});
