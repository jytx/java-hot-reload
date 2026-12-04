/**
 * @file 「刷新」这个动作的测试：重新读文件内容，按内容里的 package 与类名修正类全名
 *
 * 类全名默认按路径推（包路径 + 文件名），源码里的 package 才是 javac 算产物路径的依据，
 * 两者不一致时按路径推的类全名会找不到产物。刷新按内容修正它。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useHotRun } from '../../src/composables/useHotRun';
import { useToast } from '../../src/composables/useToast';
import { installHotHost, SAMPLE, type HotHostMock } from './use-hot-run.fixture';

let host: HotHostMock;

/** 提示框的当前文案 */
const toastText = (): string => useToast().message.value;

beforeEach(() => {
  useHotRun().reset();
  host = installHotHost();
});

describe('刷新', () => {
  it('按文件内容修正类全名：源码里的 package 与路径不一致时以源码为准', async () => {
    host.readTextFile.mockResolvedValue('package com.other.pkg;\n\npublic class SaleOrderService { }\n');
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    expect(hot.files.value[0]?.className).toBe(
      'com.example.demo.order.service.SaleOrderService',
    );

    await hot.refreshFile(SAMPLE);

    expect(hot.files.value[0]?.className).toBe('com.other.pkg.SaleOrderService');
    expect(toastText()).toContain('com.other.pkg.SaleOrderService');
  });

  it('内容里的类名与文件名不同时取 public 的那个', async () => {
    host.readTextFile.mockResolvedValue('package p;\n\npublic class Renamed { }\n');
    const hot = useHotRun();
    await hot.submit(SAMPLE);

    await hot.refreshFile(SAMPLE);

    expect(hot.files.value[0]?.className).toBe('p.Renamed');
  });

  it('类全名没变时也说一声（用户知道确实读过了）', async () => {
    host.readTextFile.mockResolvedValue(
      'package com.example.demo.order.service;\n\npublic class SaleOrderService { }\n',
    );
    const hot = useHotRun();
    await hot.submit(SAMPLE);

    await hot.refreshFile(SAMPLE);

    expect(hot.files.value[0]?.className).toBe(
      'com.example.demo.order.service.SaleOrderService',
    );
    expect(toastText()).toContain('类全名没有变化');
  });

  it('文件读不到时从列表里移除（它已经不能热更了）', async () => {
    host.readTextFile.mockResolvedValue(null);
    const hot = useHotRun();
    await hot.submit(SAMPLE);

    await hot.refreshFile(SAMPLE);

    expect(hot.files.value).toHaveLength(0);
    expect(toastText()).toContain('文件读不到');
  });

  it('认不出顶层类型时不改类全名，只提示', async () => {
    host.readTextFile.mockResolvedValue('package p;\n');
    const hot = useHotRun();
    await hot.submit(SAMPLE);

    await hot.refreshFile(SAMPLE);

    expect(hot.files.value[0]?.className).toBe(
      'com.example.demo.order.service.SaleOrderService',
    );
    expect(toastText()).toContain('认不出');
  });

  it('刷新后清掉上一轮的产物：类全名变了就与旧产物对不上号', async () => {
    host.readTextFile.mockResolvedValue('package com.other.pkg;\n\npublic class SaleOrderService { }\n');
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    // 造一份上一轮编译留下的产物
    hot.classFiles.value = [
      {
        className: 'com.example.demo.order.service.SaleOrderService',
        name: 'SaleOrderService.class',
        path: '/tmp/a.class',
        size: 1,
      },
    ];

    await hot.refreshFile(SAMPLE);

    expect(hot.classFiles.value).toHaveLength(0);
    expect(hot.majorVersion.value).toBeNull();
  });

  it('列表里没有这个文件时什么都不做', async () => {
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    host.readTextFile.mockClear();

    await hot.refreshFile('/tmp/别的文件.java');

    expect(host.readTextFile).not.toHaveBeenCalled();
    expect(hot.files.value).toHaveLength(1);
  });

  it('重新识别（项目配置改过之后）不会把按内容修正的类全名覆盖回路径推导的值', async () => {
    host.readTextFile.mockResolvedValue('package com.other.pkg;\n\npublic class SaleOrderService { }\n');
    const hot = useHotRun();
    await hot.submit(SAMPLE);
    await hot.refreshFile(SAMPLE);
    expect(hot.files.value[0]?.className).toBe('com.other.pkg.SaleOrderService');
    await hot.selectAll();

    // 执行前会重新识别一次（syncTarget）：类全名要保持住
    await hot.start();
    await vi.waitFor(() => expect(host.prepare).toHaveBeenCalledTimes(1));

    expect(hot.files.value[0]?.className).toBe('com.other.pkg.SaleOrderService');
    // 准备请求里带的也是修正后的类全名
    const request = host.prepare.mock.calls[0]?.[0] as { classNames: string[] };
    expect(request.classNames).toEqual(['com.other.pkg.SaleOrderService']);
  });
});
