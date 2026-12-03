/**
 * @file 热更新页中止规则（纯函数）的测试：认出「已取消」、中止时的结果与流水线、中止提示文案
 *
 * 对应评审问题 M11（编译阶段中止按失败呈现）：这些规则是渲染层区分「中止」与「失败」的依据。
 */
import { describe, expect, it } from 'vitest';
import {
  cancelNoticeOf,
  cancelledRun,
  isCancelledMessage,
  prepareFailureStages,
  restingStagesOf,
} from '../../../src/composables/hot/run-outcome';

describe('认出用户点了中止', () => {
  it('宿主拒绝 prepare 的文案整条就是「已取消」才算中止', () => {
    expect(isCancelledMessage('已取消')).toBe(true);
  });

  it('编译输出里出现「已取消」几个字的普通错误不算中止', () => {
    expect(isCancelledMessage('编译失败：任务 已取消')).toBe(false);
    expect(isCancelledMessage('已取消的节点')).toBe(false);
    expect(isCancelledMessage('')).toBe(false);
  });
});

describe('中止时的结果与流水线', () => {
  it('中止的结果：没有节点失败、没有错误、全部未执行、不需要重试', () => {
    const result = cancelledRun(3);
    expect(result).toEqual({
      total: 3,
      succeeded: 0,
      failed: 0,
      skipped: 3,
      cancelled: true,
      failure: null,
      error: null,
    });
  });

  it('编译阶段中止：编译标回未开始，不算失败', () => {
    expect(restingStagesOf({ compile: 'active', upload: 'idle', hash: 'idle', replace: 'idle' })).toEqual({
      compile: 'idle',
      upload: 'idle',
      hash: 'idle',
      replace: 'idle',
    });
  });

  it('上传阶段中止：已完成的编译保留完成，上传标回未开始', () => {
    expect(restingStagesOf({ compile: 'done', upload: 'active', hash: 'idle', replace: 'idle' })).toEqual({
      compile: 'done',
      upload: 'idle',
      hash: 'idle',
      replace: 'idle',
    });
  });

  it('取差异之后中止：编译与上传保留完成，解析 Hash 标回未开始', () => {
    expect(restingStagesOf({ compile: 'done', upload: 'done', hash: 'active', replace: 'idle' })).toEqual({
      compile: 'done',
      upload: 'done',
      hash: 'idle',
      replace: 'idle',
    });
  });
});

describe('中止提示文案', () => {
  it('编译上传期间：做完当前这一步就停，不进入节点替换', () => {
    expect(cancelNoticeOf('preparing')).toContain('编译、上传与取差异做完后停下');
    expect(cancelNoticeOf('preparing')).toContain('不会进入节点替换');
  });

  it('替换期间：当前节点做完即停', () => {
    expect(cancelNoticeOf('executing')).toBe('已请求中止：当前节点做完即停');
  });
});

describe('prepare 失败落在哪个阶段', () => {
  it('上传失败落在上传阶段', () => {
    expect(prepareFailureStages('上传失败：连接中断')).toEqual({
      compile: 'done',
      upload: 'fail',
      hash: 'idle',
      replace: 'idle',
    });
  });

  it('class 主版本号不匹配不算编译失败', () => {
    expect(prepareFailureStages('编译产物的 class 主版本号 61 高于目标 JVM').compile).toBe('done');
  });

  it('其余错误算编译失败', () => {
    expect(prepareFailureStages('编译失败').compile).toBe('fail');
  });
});
