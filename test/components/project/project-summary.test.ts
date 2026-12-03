/**
 * @file 项目卡片摘要纯函数测试：路径缩略与 JAVA_HOME 显示名
 */
import { describe, expect, it } from 'vitest';
import { javaHomeLabel, shortenPath } from '../../../src/components/project/project-summary';

describe('shortenPath', () => {
  it('只保留末尾几段，前面用 … 代替', () => {
    expect(shortenPath('/Users/dev/Documents/application/maven/bin/mvn', 4)).toBe('…/application/maven/bin/mvn');
    expect(shortenPath('/Users/dev/code/demo-project', 2)).toBe('…/code/demo-project');
  });

  it('路径本来就短时原样返回', () => {
    expect(shortenPath('/opt/maven/bin/mvn', 4)).toBe('/opt/maven/bin/mvn');
    expect(shortenPath('/opt/maven', 4)).toBe('/opt/maven');
  });

  it('Windows 路径也认分隔符', () => {
    expect(shortenPath('C:\\Program Files\\apache-maven-3.9.6\\bin\\mvn', 2)).toBe('…/bin/mvn');
    expect(shortenPath('C:\\Program Files\\Java\\jdk8', 4)).toBe('C:\\Program Files\\Java\\jdk8');
  });

  it('空路径得到空串', () => {
    expect(shortenPath('   ', 4)).toBe('');
  });
});

describe('javaHomeLabel', () => {
  it('macOS 布局取到 JDK 名', () => {
    expect(javaHomeLabel('/Library/Java/JavaVirtualMachines/zulu-8.jdk/Contents/Home')).toBe('zulu-8');
  });

  it('Linux 布局取到 JDK 目录名', () => {
    expect(javaHomeLabel('/usr/lib/jvm/java-8-openjdk')).toBe('java-8-openjdk');
    expect(javaHomeLabel('/usr/lib/jvm/java-8-openjdk/jre')).toBe('java-8-openjdk');
  });

  it('末尾的 Home / Contents 不算数', () => {
    expect(javaHomeLabel('/opt/jdk17')).toBe('jdk17');
    expect(javaHomeLabel('/opt/jdk-17/Contents/Home')).toBe('jdk-17');
  });

  it('认不出是哪套 JDK 时给完整路径，不给 jvm 这种看不出所以然的名字', () => {
    expect(javaHomeLabel('/usr/lib/jvm')).toBe('/usr/lib/jvm');
  });

  it('空路径得到空串', () => {
    expect(javaHomeLabel('  ')).toBe('');
  });
});
