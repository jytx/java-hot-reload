/**
 * @file Java 版本号解析的测试：目标 JVM 主版本号、class 主版本号、JDK 主目录
 */
import { describe, expect, it } from 'vitest';
import {
  isClassAboveTarget,
  javaMajorOfJdkHome,
  javaVersionOfClassMajor,
  parseJavaMajorVersion,
} from '../../src/core/java-version';

describe('parseJavaMajorVersion', () => {
  it('1.x 的次版本号才是真正的 Java 版本', () => {
    expect(parseJavaMajorVersion('1.8.0_332')).toBe(8);
    expect(parseJavaMajorVersion('1.7.0_80')).toBe(7);
  });

  it('9 以上的版本直接取主版本号', () => {
    expect(parseJavaMajorVersion('11.0.2')).toBe(11);
    expect(parseJavaMajorVersion('17')).toBe(17);
    expect(parseJavaMajorVersion('21.0.1')).toBe(21);
  });

  it('能处理 java -version 的整行输出（取引号里的版本号）', () => {
    expect(parseJavaMajorVersion('java version "1.8.0_332"')).toBe(8);
    expect(parseJavaMajorVersion('openjdk version "11.0.2" 2021-01-19')).toBe(11);
  });

  it('取不到或认不出来时为 null', () => {
    expect(parseJavaMajorVersion(null)).toBeNull();
    expect(parseJavaMajorVersion('')).toBeNull();
    expect(parseJavaMajorVersion('   ')).toBeNull();
    expect(parseJavaMajorVersion('unknown')).toBeNull();
    // 只有 1 的时候看不出是 Java 1.x 的哪个小版本
    expect(parseJavaMajorVersion('1')).toBeNull();
  });
});

describe('javaVersionOfClassMajor', () => {
  it('class 主版本号比 Java 版本号大 44', () => {
    expect(javaVersionOfClassMajor(52)).toBe(8);
    expect(javaVersionOfClassMajor(55)).toBe(11);
    expect(javaVersionOfClassMajor(61)).toBe(17);
    expect(javaVersionOfClassMajor(45)).toBe(1);
  });

  it('主版本号早于 Java 1.1 时为 null', () => {
    expect(javaVersionOfClassMajor(44)).toBeNull();
    expect(javaVersionOfClassMajor(0)).toBeNull();
  });
});

describe('javaMajorOfJdkHome', () => {
  it('认得常见的 JDK 主目录写法', () => {
    expect(javaMajorOfJdkHome('/Library/Java/JavaVirtualMachines/zulu-8.jdk/Contents/Home')).toBe(8);
    expect(javaMajorOfJdkHome('/Library/Java/JavaVirtualMachines/jdk-17.0.1.jdk/Contents/Home')).toBe(17);
    expect(javaMajorOfJdkHome('/Library/Java/JavaVirtualMachines/jdk1.8.0_332.jdk/Contents/Home')).toBe(8);
    expect(javaMajorOfJdkHome('/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home')).toBe(17);
    expect(javaMajorOfJdkHome('/Library/Java/JavaVirtualMachines/17.0.1.jdk/Contents/Home')).toBe(17);
  });

  it('认不出来时为 null（不猜就不拦）', () => {
    expect(javaMajorOfJdkHome('')).toBeNull();
    expect(javaMajorOfJdkHome('/usr/lib/jvm/some-folder')).toBeNull();
  });
});

describe('isClassAboveTarget', () => {
  it('class 版本高于目标 JVM 时为 true', () => {
    expect(isClassAboveTarget(61, 8)).toBe(true);
    expect(isClassAboveTarget(52, 8)).toBe(false);
    expect(isClassAboveTarget(52, 17)).toBe(false);
  });

  it('class 主版本号认不出来时按「不高」处理', () => {
    expect(isClassAboveTarget(44, 8)).toBe(false);
  });
});
