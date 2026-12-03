/**
 * @file javac 精确编译的单测：版本号、编码、classpath、命令拼装
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cleanOutputDir,
  encodingOf,
  javaMajorOfHome,
  javacCommandOf,
  outputDirOf,
  parametersEnabledOf,
  sourceVersionOf,
} from '../../../public/host/build/javac-build.js';

/**
 * 造一个临时工程目录：<root>/<module>/{pom.xml,src/main/java}
 * @param pomContent - pom.xml 的内容
 * @returns 工程根目录与模块目录
 */
const makeProject = (pomContent: string): { root: string; moduleDir: string } => {
  const root = mkdtempSync(join(tmpdir(), 'hr-javac-'));
  const moduleDir = 'demo-order';
  mkdirSync(join(root, moduleDir, 'src', 'main', 'java'), { recursive: true });
  writeFileSync(join(root, moduleDir, 'pom.xml'), pomContent, 'utf8');
  return { root, moduleDir };
};

describe('sourceVersionOf', () => {
  it('JDK 8 用 1.8，其它用主版本号本身', () => {
    expect(sourceVersionOf(8)).toBe('1.8');
    expect(sourceVersionOf(11)).toBe('11');
    expect(sourceVersionOf(17)).toBe('17');
    expect(sourceVersionOf(null)).toBe('1.8');
  });
});

describe('javaMajorOfHome', () => {
  it('从 release 文件里读主版本号：1.8.0_332 这种写法取次版本', () => {
    const home = mkdtempSync(join(tmpdir(), 'hr-jdk-'));
    writeFileSync(join(home, 'release'), 'JAVA_VERSION="1.8.0_332"\n', 'utf8');
    expect(javaMajorOfHome(home)).toBe(8);

    const home17 = mkdtempSync(join(tmpdir(), 'hr-jdk-'));
    writeFileSync(join(home17, 'release'), 'JAVA_VERSION="17.0.1"\n', 'utf8');
    expect(javaMajorOfHome(home17)).toBe(17);
  });

  it('读不到 release 文件时为 null', () => {
    expect(javaMajorOfHome('/nonexistent/jdk')).toBeNull();
  });
});

describe('encodingOf', () => {
  it('认 pom 里的 sourceEncoding 属性与 encoding 配置项', () => {
    const { root, moduleDir } = makeProject(
      '<project><properties><project.build.sourceEncoding>GBK</project.build.sourceEncoding></properties></project>',
    );
    expect(encodingOf(join(root, moduleDir, 'pom.xml'))).toBe('GBK');

    const second = makeProject('<project><build><plugins><plugin><configuration><encoding>UTF-8</encoding></configuration></plugin></plugins></build></project>');
    expect(encodingOf(join(second.root, second.moduleDir, 'pom.xml'))).toBe('UTF-8');
  });

  it('pom 里没有就读不到，默认 UTF-8', () => {
    const { root, moduleDir } = makeProject('<project></project>');
    expect(encodingOf(join(root, moduleDir, 'pom.xml'))).toBe('UTF-8');
    expect(encodingOf('/nonexistent/pom.xml')).toBe('UTF-8');
  });
});

describe('parametersEnabledOf', () => {
  it('pom 里开了 <parameters>true</parameters> 就要带上 -parameters', () => {
    const { root, moduleDir } = makeProject(
      '<project><build><plugins><plugin><configuration><parameters>true</parameters></configuration></plugin></plugins></build></project>',
    );
    expect(parametersEnabledOf(join(root, moduleDir, 'pom.xml'))).toBe(true);
  });

  it('没开或不带这个文件就是 false', () => {
    const { root, moduleDir } = makeProject('<project></project>');
    expect(parametersEnabledOf(join(root, moduleDir, 'pom.xml'))).toBe(false);
    expect(parametersEnabledOf('/nonexistent/pom.xml')).toBe(false);
  });
});

describe('javacCommandOf', () => {
  it('拼出完整的 javac 命令：编码、版本、classpath、sourcepath、输出目录与源文件', () => {
    const { root, moduleDir } = makeProject('<project></project>');
    const javaFile = join(root, moduleDir, 'src', 'main', 'java', 'com', 'x', 'A.java');
    const command = javacCommandOf({
      project: { javaHome: '/jdk8', rootPath: root },
      moduleDir,
      javaFiles: [javaFile],
      classpath: '/deps/a.jar:/deps/b.jar',
      javaMajor: 8,
    });

    expect(command.command).toBe('/jdk8/bin/javac');
    expect(command.args).toContain('-encoding');
    expect(command.args).toContain('UTF-8');
    expect(command.args).toContain('-source');
    expect(command.args).toContain('1.8');
    expect(command.args).toContain('-target');
    expect(command.args).toContain('1.8');
    // 模块自己的 target/classes 也要进 classpath：同模块其它类从那里取
    expect(command.args[command.args.indexOf('-cp') + 1]).toBe(
      `/deps/a.jar:/deps/b.jar:${join(root, moduleDir, 'target', 'classes')}`,
    );
    expect(command.args).toContain(join(root, moduleDir, 'src', 'main', 'java'));
    expect(command.args[command.args.indexOf('-d') + 1]).toBe(outputDirOf(root, moduleDir));
    // 只编译选中的那几个源文件
    expect(command.args[command.args.length - 1]).toBe(javaFile);
  });

  it('pom 里开了 parameters 时带上 -parameters：少了它 Spring 的 @Value 按参数名注入会拿不到值', () => {
    const { root, moduleDir } = makeProject(
      '<project><build><plugins><plugin><configuration><parameters>true</parameters></configuration></plugin></plugins></build></project>',
    );
    const command = javacCommandOf({
      project: { javaHome: '/jdk8', rootPath: root },
      moduleDir,
      javaFiles: [join(root, moduleDir, 'src', 'main', 'java', 'A.java')],
      classpath: '',
      javaMajor: 8,
    });
    expect(command.args).toContain('-parameters');
  });

  it('classpath 为空时也带上模块自己的 target/classes', () => {
    const { root, moduleDir } = makeProject('<project></project>');
    const command = javacCommandOf({
      project: { javaHome: '/jdk8', rootPath: root },
      moduleDir,
      javaFiles: [join(root, moduleDir, 'src', 'main', 'java', 'A.java')],
      classpath: '',
      javaMajor: 8,
    });
    expect(command.args[command.args.indexOf('-cp') + 1]).toBe(join(root, moduleDir, 'target', 'classes'));
  });

  it('输出目录在模块的 target 下，与 mvn 的 target/classes 分开', () => {
    const { root, moduleDir } = makeProject('<project></project>');
    expect(outputDirOf(root, moduleDir)).toBe(join(root, moduleDir, 'target', 'hot-reload-classes'));
  });
});

describe('cleanOutputDir', () => {
  it('清空输出目录：上一次编译留下的 class 不能混进这一次的产物', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'hr-out-')), 'classes');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'Old.class'), 'x', 'utf8');

    cleanOutputDir(dir);

    expect(existsSync(join(dir, 'Old.class'))).toBe(false);
    // 目录本身留着（javac 的 -d 指向它）
    expect(existsSync(dir)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });
});
