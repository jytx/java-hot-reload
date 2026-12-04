/**
 * @file Java 源文件内容解析的测试：按源码里的 package 与类型声明算类全名
 */
import { describe, expect, it } from 'vitest';
import { classNameOfJavaSource, parseJavaSource } from '../../../src/core/java/source';

describe('parseJavaSource（按源文件内容认包名与顶层类型）', () => {
  it('读出 package 与顶层类', () => {
    const source = `package com.example.demo.order.service;

import java.util.List;

public class SaleOrderService {
    private List<String> names;
}`;
    expect(parseJavaSource(source)).toEqual({
      packageName: 'com.example.demo.order.service',
      types: [{ name: 'SaleOrderService', isPublic: true }],
    });
  });

  it('注释里的类声明不算（行注释与块注释都要跳过）', () => {
    const source = `package p;
/*
class Ghost {
}
*/
// class Ghost2 {
public class Real {
}`;
    expect(parseJavaSource(source).types.map((type) => type.name)).toEqual(['Real']);
  });

  it('类体里的类型不算顶层类型（内部类即使不缩进也不算）', () => {
    const source = `package p;
public class Outer {
class Inner {
}
}`;
    expect(parseJavaSource(source).types.map((type) => type.name)).toEqual(['Outer']);
  });

  it('枚举、接口、record、注解类型都认得出', () => {
    expect(parseJavaSource('package p;\npublic enum Color { RED }').types[0]?.name).toBe('Color');
    expect(parseJavaSource('package p;\npublic interface Shape { }').types[0]?.name).toBe('Shape');
    expect(parseJavaSource('package p;\npublic record Point(int x) { }').types[0]?.name).toBe('Point');
    expect(parseJavaSource('package p;\npublic @interface Marker { }').types[0]?.name).toBe('Marker');
  });

  it('没有 package 声明时包名为空串', () => {
    expect(parseJavaSource('public class Bare { }').packageName).toBe('');
  });
});

describe('classNameOfJavaSource（按内容算类全名）', () => {
  it('package + 与文件名同名的类', () => {
    const source = 'package com.example.demo;\npublic class SaleOrderService { }';
    expect(classNameOfJavaSource(source, 'SaleOrderService.java')).toBe('com.example.demo.SaleOrderService');
  });

  it('源码里的 package 与目录不一致时以源码为准（javac 的产物路径也是按它算的）', () => {
    const source = 'package com.other.pkg;\npublic class A { }';
    expect(classNameOfJavaSource(source, 'A.java')).toBe('com.other.pkg.A');
  });

  it('文件名与类名不同时取第一个 public 的类', () => {
    const source = 'package p;\npublic class Bar { }';
    expect(classNameOfJavaSource(source, 'Foo.java')).toBe('p.Bar');
  });

  it('没有 public 的类时取第一个顶层类', () => {
    const source = 'package p;\nclass First { }\nclass Second { }';
    expect(classNameOfJavaSource(source, 'Whatever.java')).toBe('p.First');
  });

  it('认不出任何顶层类时为 null', () => {
    expect(classNameOfJavaSource('package p;', 'Empty.java')).toBeNull();
    expect(classNameOfJavaSource('', 'Empty.java')).toBeNull();
  });
});
