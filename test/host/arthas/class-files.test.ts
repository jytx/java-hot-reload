/**
 * @file 编译产物收集与 class 主版本号的单测
 */
import { mkdtemp, mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  classFileNamesOf,
  classesDirOf,
  collectArtifactsOf,
  collectClassFiles,
  isClassTooNew,
  majorVersionOf,
  maxClassMajorOf,
  packagePathOf,
  readMajorVersion,
  remoteRelativePathOf,
  simpleNameOf,
  splitStaleClassFiles,
  uniqueClassNames,
} from '../../../public/host/arthas/class-files.js';

/** 本测试文件的 file URL。先存进变量再用：直接写 new URL('…', import.meta.url) 会被 Vite 当成静态资源引用而改写 */
const TEST_FILE_URL = import.meta.url;

/** 造一个最小可读的 class 文件头：魔数 + 次版本号 + 主版本号 */
const classHeaderOf = (majorVersion: number): Buffer => {
  const buffer = Buffer.alloc(16);
  buffer.writeUInt32BE(0xcafebabe, 0);
  buffer.writeUInt16BE(0, 4);
  buffer.writeUInt16BE(majorVersion, 6);
  return buffer;
};

describe('类名与包路径', () => {
  it('类简名：取最后一段，内部类的 $ 之前的部分', () => {
    expect(simpleNameOf('com.example.demo.order.SaleOrderService')).toBe('SaleOrderService');
    expect(simpleNameOf('com.example.demo.order.SaleOrderService$Inner')).toBe('SaleOrderService');
  });

  it('包路径：点分转斜杠', () => {
    expect(packagePathOf('com.example.demo.order.SaleOrderService')).toBe('com/example/demo/order');
    expect(packagePathOf('SaleOrderService')).toBe('');
  });

  it('产物目录：<rootPath>/<moduleDir>/target/classes', () => {
    expect(classesDirOf('/code/demo', 'demo-order')).toBe('/code/demo/demo-order/target/classes');
  });
});

describe('classFileNamesOf', () => {
  it('主 class 在前，内部类按名字排在后面', () => {
    const names = classFileNamesOf(
      ['SaleOrderService$1.class', 'SaleOrderService.class', 'SaleOrderService$2.class'],
      'SaleOrderService',
    );
    expect(names).toEqual([
      'SaleOrderService.class',
      'SaleOrderService$1.class',
      'SaleOrderService$2.class',
    ]);
  });

  it('不误收同前缀的别的类（Xy.class）', () => {
    const names = classFileNamesOf(['SaleOrderService.class', 'SaleOrderServiceX.class'], 'SaleOrderService');
    expect(names).toEqual(['SaleOrderService.class']);
  });

  it('主 class 不在时只给内部类（由调用方判断要不要报错）', () => {
    expect(classFileNamesOf(['A$1.class'], 'A')).toEqual(['A$1.class']);
    expect(classFileNamesOf([], 'A')).toEqual([]);
  });
});

describe('collectClassFiles', () => {
  it('收集主 class 与内部类，带上大小', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hr-class-'));
    const dir = join(root, 'com', 'example');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'A.class'), classHeaderOf(52));
    await writeFile(join(dir, 'A$1.class'), classHeaderOf(52));
    await writeFile(join(dir, 'AB.class'), classHeaderOf(52));

    const { files, staleNames } = await collectClassFiles(dir, 'A');
    expect(files.map((file) => file.name)).toEqual(['A.class', 'A$1.class']);
    expect(files[0].path).toBe(join(dir, 'A.class'));
    expect(files[0].size).toBe(16);
    expect(staleNames).toEqual([]);
  });

  it('mvn compile 不删旧内部类：比主 class 旧得多的 X$N.class 是上次编译的残留，不当成产物', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hr-class-'));
    await mkdir(root, { recursive: true });
    const old = new Date(Date.now() - 10 * 60 * 1000);
    await writeFile(join(root, 'A.class'), classHeaderOf(52));
    await writeFile(join(root, 'A$1.class'), classHeaderOf(52));
    // A$2.class 是十分钟前那次编译留下的：源码里早已删掉这个内部类，mvn 不会清它
    await writeFile(join(root, 'A$2.class'), classHeaderOf(52));
    await utimes(join(root, 'A$2.class'), old, old);

    const { files, staleNames } = await collectClassFiles(root, 'A');
    expect(files.map((file) => file.name)).toEqual(['A.class', 'A$1.class']);
    expect(staleNames).toEqual(['A$2.class']);
  });
});

describe('splitStaleClassFiles', () => {
  const file = (name: string, mtimeMs: number): { name: string; mtimeMs: number } => ({ name, mtimeMs });

  it('以主 class 的修改时间为基准：同一批编译出来的文件（相差毫秒级）都留下', () => {
    const split = splitStaleClassFiles([file('A.class', 100_000), file('A$1.class', 99_998), file('A$2.class', 100_001)]);
    expect(split.kept.map((item) => item.name)).toEqual(['A.class', 'A$1.class', 'A$2.class']);
    expect(split.stale).toEqual([]);
  });

  it('比主 class 早得多的文件是残留', () => {
    const split = splitStaleClassFiles([file('A.class', 100_000), file('A$1.class', 100_000), file('A$2.class', 97_000)]);
    expect(split.kept.map((item) => item.name)).toEqual(['A.class', 'A$1.class']);
    expect(split.stale.map((item) => item.name)).toEqual(['A$2.class']);
  });

  it('没有主 class 时不做区分（由调用方报「未找到编译产物」）', () => {
    const split = splitStaleClassFiles([file('A$1.class', 1), file('A$2.class', 999_999)]);
    expect(split.kept).toHaveLength(2);
    expect(split.stale).toEqual([]);
  });
});

describe('collectArtifactsOf', () => {
  /**
   * 往临时工程里补一个类的产物：<root>/demo-order/target/classes/<包路径>/<简名>.class
   * @param root - 工程根目录
   * @param className - 类全名
   * @param majorVersion - class 主版本号
   */
  const addClass = async (root: string, className: string, majorVersion: number): Promise<void> => {
    const packagePath = className.split('.').slice(0, -1).join('/');
    const simpleName = /** @type {string} */ (className.split('.').pop());
    const dir = join(root, 'demo-order', 'target', 'classes', packagePath);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${simpleName}.class`), classHeaderOf(majorVersion));
  };

  /**
   * 造一个只有一个类的临时工程
   * @param className - 类全名
   * @param majorVersion - class 主版本号
   * @returns 工程根目录
   */
  const makeRootWith = async (className: string, majorVersion: number): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), 'hr-class-'));
    await addClass(root, className, majorVersion);
    return root;
  };

  it('主 class 不存在时报「未找到编译产物」', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hr-class-'));
    await mkdir(join(root, 'demo-order', 'target', 'classes', 'com', 'x'), { recursive: true });
    await writeFile(join(root, 'demo-order', 'target', 'classes', 'com', 'x', 'A$1.class'), classHeaderOf(52));
    await expect(collectArtifactsOf(root, 'demo-order', ['com.x.A'], 8)).rejects.toThrow('未找到编译产物');
  });

  it('产物齐的时候给出文件（带所属的类）与主版本号', async () => {
    const root = await makeRootWith('com.x.A', 52);
    const artifacts = await collectArtifactsOf(root, 'demo-order', ['com.x.A'], 8);
    expect(artifacts.majorVersion).toBe(52);
    expect(artifacts.files.map((file) => [file.className, file.name])).toEqual([['com.x.A', 'A.class']]);
  });

  it('一次收集多个类：每个产物带上它属于哪个类，主版本号取最高的那个', async () => {
    const root = await makeRootWith('com.x.A', 52);
    await addClass(root, 'com.y.order.SaleOrderService', 52);
    await writeFile(
      join(root, 'demo-order', 'target', 'classes', 'com', 'y', 'order', 'SaleOrderService$1.class'),
      classHeaderOf(52),
    );
    const artifacts = await collectArtifactsOf(root, 'demo-order', ['com.x.A', 'com.y.order.SaleOrderService'], 8);
    expect(artifacts.files.map((file) => [file.className, file.name])).toEqual([
      ['com.x.A', 'A.class'],
      ['com.y.order.SaleOrderService', 'SaleOrderService.class'],
      ['com.y.order.SaleOrderService', 'SaleOrderService$1.class'],
    ]);
    expect(artifacts.majorVersion).toBe(52);
  });

  it('类名重复时只收集一遍：收集两遍就会把同一个文件上传两遍', async () => {
    const root = await makeRootWith('com.x.A', 52);
    const artifacts = await collectArtifactsOf(root, 'demo-order', ['com.x.A', 'com.x.A'], 8);
    expect(artifacts.files).toHaveLength(1);
    expect(uniqueClassNames(['a.A', 'b.B', 'a.A'])).toEqual(['a.A', 'b.B']);
  });

  it('多个类里有一个主版本号过高时拦住，报错里点名是哪个类', async () => {
    const root = await makeRootWith('com.x.A', 52);
    await addClass(root, 'com.y.B', 61);
    await expect(collectArtifactsOf(root, 'demo-order', ['com.x.A', 'com.y.B'], 8)).rejects.toThrow(
      '类 com.y.B 的 class 主版本号 61 高于目标 JVM',
    );
  });

  it('多个类里有一个没编译出来时整个批次不收集，报错里点名是哪个类', async () => {
    const root = await makeRootWith('com.x.A', 52);
    await expect(collectArtifactsOf(root, 'demo-order', ['com.x.A', 'com.y.NotThere'], 8)).rejects.toThrow('未找到编译产物');
  });

  it('没有指定任何类时报错', async () => {
    const root = await makeRootWith('com.x.A', 52);
    await expect(collectArtifactsOf(root, 'demo-order', [], 8)).rejects.toThrow('没有指定要热更新的类');
  });
});

describe('remoteRelativePathOf', () => {
  it('包路径 + 文件名；默认包的类就是文件名本身', () => {
    expect(remoteRelativePathOf('com.example.demo.order.SaleOrderService', 'SaleOrderService.class')).toBe(
      'com/example/demo/order/SaleOrderService.class',
    );
    expect(remoteRelativePathOf('com.x.A', 'A$1.class')).toBe('com/x/A$1.class');
    expect(remoteRelativePathOf('Main', 'Main.class')).toBe('Main.class');
  });
});

describe('class 主版本号', () => {
  it('从字节里读主版本号', () => {
    expect(majorVersionOf(classHeaderOf(52))).toBe(52);
    expect(majorVersionOf(classHeaderOf(61))).toBe(61);
  });

  it('内容太短或魔数不对时报错', () => {
    expect(() => majorVersionOf(Buffer.from([0xca, 0xfe]))).toThrow('class 文件太短');
    expect(() => majorVersionOf(Buffer.alloc(16))).toThrow('不是 class 文件');
  });

  it('读真实的 HrDecompile.class：主版本号 52（Java 8）', async () => {
    const path = fileURLToPath(new URL('../../fixtures/arthas/HrDecompile.class', TEST_FILE_URL));
    expect(await readMajorVersion(path)).toBe(52);
    const bytes = await readFile(path);
    expect(bytes.subarray(0, 4).toString('hex')).toBe('cafebabe');
  });

  it('Java 主版本号与 class 主版本号的换算', () => {
    expect(maxClassMajorOf(8)).toBe(52);
    expect(maxClassMajorOf(11)).toBe(55);
    expect(maxClassMajorOf(17)).toBe(61);
  });

  it('class 比目标 JVM 新时报拦截', () => {
    expect(isClassTooNew(52, 8)).toBe(false);
    expect(isClassTooNew(61, 8)).toBe(true);
    expect(isClassTooNew(55, 11)).toBe(false);
  });

  it('目标 JVM 版本未知（null）时跳过这道校验', () => {
    expect(isClassTooNew(65, null)).toBe(false);
  });
});
