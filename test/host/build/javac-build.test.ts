/**
 * @file javac 精确编译的单测：版本号、编码、与 mvn 对齐的编译参数（-parameters、调试信息）、classpath、命令拼装
 */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cleanOutputDir,
  debugArgsOf,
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

/**
 * 造一段真实形态的编译插件配置：带 artifactId 的 <plugin> 块
 * @param configuration - <configuration> 里的内容
 * @returns pom 文本
 */
const pomWithCompiler = (configuration: string): string =>
  `<project><build><plugins><plugin><groupId>org.apache.maven.plugins</groupId>` +
  `<artifactId>maven-compiler-plugin</artifactId><configuration>${configuration}</configuration></plugin></plugins></build></project>`;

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
    const { root, moduleDir } = makeProject(pomWithCompiler('<parameters>true</parameters>'));
    expect(parametersEnabledOf(join(root, moduleDir, 'pom.xml'))).toBe(true);
  });

  it('用属性写（maven.compiler.parameters）也一样认', () => {
    const { root, moduleDir } = makeProject('<project><properties><maven.compiler.parameters>true</maven.compiler.parameters></properties></project>');
    expect(parametersEnabledOf(join(root, moduleDir, 'pom.xml'))).toBe(true);
  });

  it('没开或不带这个文件就是 false', () => {
    const { root, moduleDir } = makeProject('<project></project>');
    expect(parametersEnabledOf(join(root, moduleDir, 'pom.xml'))).toBe(false);
    expect(parametersEnabledOf('/nonexistent/pom.xml')).toBe(false);
  });

  it('别的插件里的同名配置项不算', () => {
    const { root, moduleDir } = makeProject(
      '<project><build><plugins><plugin><artifactId>maven-surefire-plugin</artifactId><configuration><parameters>true</parameters></configuration></plugin></plugins></build></project>',
    );
    expect(parametersEnabledOf(join(root, moduleDir, 'pom.xml'))).toBe(false);
  });
});

describe('debugArgsOf（调试信息与 mvn 对齐）', () => {
  it('默认带 -g：maven-compiler-plugin 默认 debug=true，javac 自己的默认值没有局部变量表', () => {
    const { root, moduleDir } = makeProject('<project></project>');
    expect(debugArgsOf(join(root, moduleDir, 'pom.xml'))).toEqual(['-g']);
    // pom 读不到也按 mvn 的默认值来
    expect(debugArgsOf('/nonexistent/pom.xml')).toEqual(['-g']);
  });

  it('pom 里写了编译插件但没动 debug，照样是 -g', () => {
    const { root, moduleDir } = makeProject(pomWithCompiler('<source>1.8</source>'));
    expect(debugArgsOf(join(root, moduleDir, 'pom.xml'))).toEqual(['-g']);
  });

  it('<debug>false</debug>：不带，用 javac 的默认值', () => {
    const { root, moduleDir } = makeProject(pomWithCompiler('<debug>false</debug>'));
    expect(debugArgsOf(join(root, moduleDir, 'pom.xml'))).toEqual([]);
  });

  it('<debuglevel> 指定了级别就只带那些：-g:<级别>', () => {
    const { root, moduleDir } = makeProject(pomWithCompiler('<debuglevel>source,lines</debuglevel>'));
    expect(debugArgsOf(join(root, moduleDir, 'pom.xml'))).toEqual(['-g:source,lines']);
  });

  it('<debuglevel>none</debuglevel> 不带', () => {
    const { root, moduleDir } = makeProject(pomWithCompiler('<debuglevel>none</debuglevel>'));
    expect(debugArgsOf(join(root, moduleDir, 'pom.xml'))).toEqual([]);
  });

  it('用属性写（maven.compiler.debug / debuglevel）也一样认', () => {
    const off = makeProject('<project><properties><maven.compiler.debug>false</maven.compiler.debug></properties></project>');
    expect(debugArgsOf(join(off.root, off.moduleDir, 'pom.xml'))).toEqual([]);

    const narrowed = makeProject('<project><properties><maven.compiler.debuglevel>lines,vars</maven.compiler.debuglevel></properties></project>');
    expect(debugArgsOf(join(narrowed.root, narrowed.moduleDir, 'pom.xml'))).toEqual(['-g:lines,vars']);
  });

  it('别的插件里的 <debug> 不影响编译', () => {
    const { root, moduleDir } = makeProject(
      '<project><build><plugins><plugin><artifactId>maven-surefire-plugin</artifactId><configuration><debug>false</debug></configuration></plugin></plugins></build></project>',
    );
    expect(debugArgsOf(join(root, moduleDir, 'pom.xml'))).toEqual(['-g']);
  });

  it('插件配置块里写的优先于属性', () => {
    const { root, moduleDir } = makeProject(
      '<project><properties><maven.compiler.debuglevel>lines</maven.compiler.debuglevel></properties>' +
        '<build><plugins><plugin><artifactId>maven-compiler-plugin</artifactId><configuration><debuglevel>source,lines,vars</debuglevel></configuration></plugin></plugins></build></project>',
    );
    expect(debugArgsOf(join(root, moduleDir, 'pom.xml'))).toEqual(['-g:source,lines,vars']);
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
    // 调试信息默认与 mvn 一致（-g）
    expect(command.args).toContain('-g');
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
    const { root, moduleDir } = makeProject(pomWithCompiler('<parameters>true</parameters>'));
    const command = javacCommandOf({
      project: { javaHome: '/jdk8', rootPath: root },
      moduleDir,
      javaFiles: [join(root, moduleDir, 'src', 'main', 'java', 'A.java')],
      classpath: '',
      javaMajor: 8,
    });
    expect(command.args).toContain('-parameters');
  });

  it('pom 里关了 debug 时命令里不再有 -g', () => {
    const { root, moduleDir } = makeProject(pomWithCompiler('<debug>false</debug>'));
    const command = javacCommandOf({
      project: { javaHome: '/jdk8', rootPath: root },
      moduleDir,
      javaFiles: [join(root, moduleDir, 'src', 'main', 'java', 'A.java')],
      classpath: '',
      javaMajor: 8,
    });
    // 以 -g 开头的参数一个都没有（-g、-g:… 都算）
    expect(command.args.filter((arg) => arg.startsWith('-g'))).toEqual([]);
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
