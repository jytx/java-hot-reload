/**
 * @file 远端环境探测输出解析的单测
 *
 * 样本是 test/fixtures/arthas/probe-output.txt：按实施约定 §5.2 的命令与格式整理，
 * 段序与真机一致（ps 段 → JAVA → LIB → BOOT → UNZIP → JAR → END）。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  latestVersionOf,
  parseArthasVersions,
  parseBootJarMajorVersion,
  parseJavaVersion,
  parseLibAndBoot,
  parseProbeOutput,
  parsePsProcesses,
} from '../../../public/host/arthas/probe-parse.js';

/** 本测试文件的 file URL。先存进变量再用：直接写 new URL('…', import.meta.url) 会被 Vite 当成静态资源引用而改写 */
const TEST_FILE_URL = import.meta.url;

/** 探测输出样本 */
const PROBE_OUTPUT = readFileSync(
  fileURLToPath(new URL('../../fixtures/arthas/probe-output.txt', TEST_FILE_URL)),
  'utf8',
);

describe('parsePsProcesses', () => {
  it('只返回命令行含 java 的进程', () => {
    const processes = parsePsProcesses(PROBE_OUTPUT);
    expect(processes).toHaveLength(7);
    expect(processes.every((item) => item.command.includes('java'))).toBe(true);
  });

  it('pid 比列宽短的进程行首带前导空格，也必须解析出来（否则真实服务器上会漏节点）', () => {
    const processes = parsePsProcesses(PROBE_OUTPUT);
    // 最大 pid 是 5 位：4 位的 7001 前有一个空格，3 位的 123 前有两个
    expect(processes.map((item) => item.pid)).toEqual([31012, 31055, 22031, 22104, 31200, 7001, 123]);
    expect(processes[5]).toEqual({
      pid: 7001,
      user: 'app',
      command: 'java -Xms512m -Xmx2g -jar /app/demo/demo-order.jar',
      startedAt: 'Fri Nov 27 21:00:12 2026',
    });
    expect(processes[6]?.pid).toBe(123);
    expect(processes[6]?.command).toBe('java -jar /app/demo/job/scheduler.jar');
  });

  it('pid、user、命令行与 lstart 原文都对得上', () => {
    const processes = parsePsProcesses(PROBE_OUTPUT);
    expect(processes[0]).toEqual({
      pid: 31012,
      user: 'app',
      command: 'java -Xms512m -Xmx2g -jar /app/demo/demo-order.jar',
      startedAt: 'Sat Nov 28 09:12:10 2026',
    });
    expect(processes[1].command).toBe(
      'java -Dfile.encoding=UTF-8 -jar /app/demo-2/demo-order.jar --spring.profiles.active=test',
    );
  });

  it('日数只占一位的 lstart（Nov  7，两个空格）也能正确切分', () => {
    const processes = parsePsProcesses(PROBE_OUTPUT);
    expect(processes[2]).toEqual({
      pid: 22031,
      user: 'base',
      command: 'java -jar /app/base/demo-base.jar',
      startedAt: 'Sun Nov  7 03:04:55 2026',
    });
  });

  it(' Arthas 自身的进程也在列表里（渲染层再按特征排除）', () => {
    const processes = parsePsProcesses(PROBE_OUTPUT);
    const arthas = processes.find((item) => item.pid === 31200);
    expect(arthas?.command).toContain('arthas-boot.jar');
  });

  it('不是 ps 格式的行直接跳过', () => {
    expect(parsePsProcesses('这不是一行进程\n')).toEqual([]);
  });
});

describe('parseProbeOutput', () => {
  it('按标记切段：环境信息逐项对上', () => {
    const parsed = parseProbeOutput(PROBE_OUTPUT);
    expect(parsed).not.toBeNull();
    expect(parsed?.env.javaVersion).toBe('1.8.0_332');
    expect(parsed?.env.arthasVersions).toEqual(['3.7.3']);
    expect(parsed?.env.bootJarExists).toBe(true);
    expect(parsed?.env.hasUnzip).toBe(true);
    expect(parsed?.env.hasJar).toBe(true);
    // 样本里没有 BOOTVER 段，契约允许取不到时为 null
    expect(parsed?.env.bootJarMajorVersion).toBeNull();
    expect(parsed?.processes).toHaveLength(7);
  });

  it('缺少 END 标记时返回 null（输出不完整）', () => {
    expect(parseProbeOutput(PROBE_OUTPUT.replace('@@HR:END\n', ''))).toBeNull();
  });

  it('带 BOOTVER 段时能读出 boot jar 的大版本', () => {
    const withVersion = PROBE_OUTPUT.replace(
      '@@HR:END',
      '@@HR:BOOTVER\nImplementation-Version: 3.7.3\n@@HR:END',
    );
    const parsed = parseProbeOutput(withVersion);
    expect(parsed?.env.bootJarMajorVersion).toBe(3);
    expect(parsed?.env.hasJar).toBe(true);
  });
});

describe('parseJavaVersion', () => {
  it('取版本号', () => {
    expect(parseJavaVersion('openjdk version "1.8.0_332"')).toBe('1.8.0_332');
    expect(parseJavaVersion('openjdk version "17.0.1" 2021-10-19')).toBe('17.0.1');
  });

  it('第一行是 Picked up JAVA_TOOL_OPTIONS 时也能取到', () => {
    expect(parseJavaVersion('Picked up JAVA_TOOL_OPTIONS: -Xmx512m\nopenjdk version "1.8.0_332"')).toBe(
      '1.8.0_332',
    );
  });

  it('没有版本号时返回 null', () => {
    expect(parseJavaVersion('')).toBeNull();
  });
});

describe('parseArthasVersions 与版本比较', () => {
  it('只保留形如 x.y.z 的目录名', () => {
    expect(parseArthasVersions('3.7.3\n4.3.6\nREADME\n')).toEqual(['3.7.3', '4.3.6']);
  });

  it('按数字分段比较：3.10.0 比 3.9.0 新', () => {
    expect(compareVersions('3.10.0', '3.9.0')).toBe(1);
    expect(compareVersions('3.9.0', '3.10.0')).toBe(-1);
    expect(compareVersions('3.7.3', '3.7.3')).toBe(0);
  });

  it('取最高的版本', () => {
    expect(latestVersionOf(['3.7.3', '4.3.6', '3.10.0'])).toBe('4.3.6');
    expect(latestVersionOf([])).toBeNull();
  });
});

describe('parseBootJarMajorVersion', () => {
  it('认 Implementation-Version 与 pom.properties 的 version', () => {
    expect(parseBootJarMajorVersion('Implementation-Version: 3.7.3')).toBe(3);
    expect(parseBootJarMajorVersion('version=4.3.6')).toBe(4);
  });

  it('不把 manifest 里别的数字当成版本', () => {
    expect(parseBootJarMajorVersion('Build-Jdk-Spec: 1.8')).toBeNull();
    expect(parseBootJarMajorVersion('')).toBeNull();
  });
});

describe('parseLibAndBoot', () => {
  it('按 @@HR:LIB 与 @@HR:BOOTVER 两段标记分开取', () => {
    expect(parseLibAndBoot('@@HR:LIB\n3.7.3\n4.3.6\n@@HR:BOOTVER\nImplementation-Version: 3.7.3\n')).toEqual({
      versions: ['3.7.3', '4.3.6'],
      bootMajor: 3,
    });
  });

  it('BOOTVER 段为空（读不到 boot jar 的版本）时大版本为 null', () => {
    expect(parseLibAndBoot('@@HR:LIB\n3.7.3\n@@HR:BOOTVER\n')).toEqual({ versions: ['3.7.3'], bootMajor: null });
  });

  it('一个标记都没有时整段都当版本列表', () => {
    expect(parseLibAndBoot('3.7.3\n4.3.6\n')).toEqual({ versions: ['3.7.3', '4.3.6'], bootMajor: null });
    expect(parseLibAndBoot('')).toEqual({ versions: [], bootMajor: null });
  });
});

describe('ps 输出格式的兼容性', () => {
  /** procps-ng 3.3.10 的 ps -eo pid,user,lstart,args 输出：带表头 */
  const OLD_PROCPS_OUTPUT = [
    '    PID USER                      STARTED             COMMAND',
    ' 431804 linkcrm   Sun Jan 11 10:14:00 2026 java -Xms2048m -Xmx2048m -jar /app/link/link-base/1/link-base.jar',
    ' 434921 linkcrm   Sun Jan 11 10:14:00 2026 java -Xms2048m -Xmx2048m -jar /app/link/link-base/2/link-base.jar',
    '      1 root     Sun Jan 11 10:14:00 2026 /usr/lib/systemd/systemd --switched-root',
  ].join('\n');

  it('带表头的 ps 输出照样能解析出进程（表头行被跳过）', () => {
    const processes = parsePsProcesses(OLD_PROCPS_OUTPUT);
    expect(processes.map((item) => item.pid)).toEqual([431804, 434921]);
    expect(processes[0]?.user).toBe('linkcrm');
    expect(processes[0]?.command).toContain('/app/link/link-base/1/link-base.jar');
    expect(processes[0]?.startedAt).toBe('Sun Jan 11 10:14:00 2026');
  });

  it('探测命令自己的进程不算目标进程：命令行里带着 @@HR: 标记', () => {
    const probeOutput = [
      ' 499938 root     Thu Dec  3 11:35:14 2026 su - linkcrm -c bash -c \'echo \'\'@@HR:JAVA\'\'\' hr java',
      ' 499945 linkcrm  Thu Dec  3 11:35:14 2026 bash -c LC_ALL=C ps -ww -eo pid,user,lstart,args echo \'@@HR:JAVA\'',
      ' 431804 linkcrm  Sun Jan 11 10:14:00 2026 java -jar /app/link/link-base/1/link-base.jar',
    ].join('\n');
    const processes = parsePsProcesses(probeOutput);
    expect(processes.map((item) => item.pid)).toEqual([431804]);
  });
});
