/**
 * @file 服务器 / 项目表单校验测试
 */
import { describe, expect, it } from 'vitest';
import { validateServer, validateProject, validateModule } from '../../src/core/validation';
import { makeModule, makeProject, makeServer } from '../helpers';

describe('validateServer', () => {
  it('完整配置通过校验（密码与私钥两种认证）', () => {
    expect(validateServer(makeServer({}))).toEqual([]);
    expect(validateServer(makeServer({ authType: 'privateKey', password: '' }))).toEqual([]);
  });

  it('名称与主机不能为空（含纯空白）', () => {
    const errors = validateServer(makeServer({ name: '   ', host: '' }));
    expect(errors).toContain('名称不能为空');
    expect(errors).toContain('主机地址不能为空');
  });

  it('端口范围校验（0 / 65536 / 非整数）', () => {
    for (const port of [0, 65536, 22.5, Number.NaN]) {
      expect(validateServer(makeServer({ port }))).toContain('SSH 端口须为 1-65535 的整数');
    }
    expect(validateServer(makeServer({ port: 1 }))).toEqual([]);
    expect(validateServer(makeServer({ port: 65535 }))).toEqual([]);
  });

  it('凭据缺失按认证方式报错', () => {
    expect(validateServer(makeServer({ password: '' }))).toEqual(['密码不能为空']);
    expect(validateServer(makeServer({ authType: 'privateKey', privateKeyPath: ' ' }))).toEqual(['私钥路径不能为空']);
  });

  it('用户名与启动 boot 的 java 不能为空', () => {
    const errors = validateServer(makeServer({ username: '', javaPath: ' ' }));
    expect(errors).toContain('用户名不能为空');
    expect(errors).toContain('启动 boot 的 java 不能为空');
  });

  it('远端路径须为服务器上的绝对路径', () => {
    const errors = validateServer(makeServer({ bootJarPath: 'arthas-boot.jar', remoteWorkDir: ' ' }));
    expect(errors).toContain('arthas-boot.jar 须为服务器上的绝对路径（以 / 开头）');
    expect(errors).toContain('上传目录须为服务器上的绝对路径（以 / 开头）');
  });

  it('上传目录含单引号、反斜杠或换行时在保存前就拦住：retransform 命令里无法安全表达', () => {
    for (const remoteWorkDir of ["/tmp/it's", '/tmp/a\\b', '/tmp/a\nb']) {
      expect(validateServer(makeServer({ remoteWorkDir }))).toEqual([
        '上传目录不能含单引号、反斜杠或换行（retransform 命令里无法安全表达这样的路径）',
      ]);
    }
    // 带空格是允许的：命令里会给路径加单引号
    expect(validateServer(makeServer({ remoteWorkDir: '/tmp/hot deploy' }))).toEqual([]);
  });

  it('使用版本：留空表示自动；填了须形如 x.y.z', () => {
    expect(validateServer(makeServer({ arthasVersion: '' }))).toEqual([]);
    expect(validateServer(makeServer({ arthasVersion: '3.7.3' }))).toEqual([]);
    expect(validateServer(makeServer({ arthasVersion: '4.3.6' }))).toEqual([]);
    for (const arthasVersion of ['3.7', 'v3.7.3', 'latest', '3.7.3 ']) {
      expect(validateServer(makeServer({ arthasVersion }))).toEqual(['使用版本须形如 3.7.3，留空表示自动']);
    }
  });
});

describe('validateModule', () => {
  it('完整绑定通过校验', () => {
    expect(validateModule(makeModule({}))).toEqual([]);
  });

  it('全空的绑定报三条错误', () => {
    expect(validateModule(makeModule({ moduleDir: '', processPattern: '', serverIds: [] }))).toEqual([
      '模块目录不能为空',
      '进程特征不能为空',
      '至少选择一台部署服务器',
    ]);
  });

  it('模块目录须为相对工程根目录的子目录', () => {
    const badDirs = ['/demo-order', 'C:\\code\\demo-order', '../demo-order', 'a/../b'];
    for (const moduleDir of badDirs) {
      expect(validateModule(makeModule({ moduleDir }))).toEqual(['模块目录须为相对工程根目录的子目录，如 demo-order']);
    }
    // 嵌套一层的相对目录是合法的
    expect(validateModule(makeModule({ moduleDir: 'server/demo-order' }))).toEqual([]);
  });

  it('进程特征须为合法的正则表达式', () => {
    expect(validateModule(makeModule({ processPattern: 'java.*demo-order' }))).toEqual([]);
    expect(validateModule(makeModule({ processPattern: '[' }))).toEqual(['进程特征不是合法的正则表达式']);
  });
});

describe('validateProject', () => {
  it('完整配置通过校验', () => {
    expect(validateProject(makeProject({}))).toEqual([]);
  });

  it('基本字段不能为空', () => {
    const errors = validateProject(makeProject({ name: ' ', rootPath: '', mvnPath: '', javaHome: '' }));
    expect(errors).toContain('名称不能为空');
    expect(errors).toContain('工程根目录不能为空');
    expect(errors).toContain('mvn 路径不能为空');
    expect(errors).toContain('JAVA_HOME 不能为空');
  });

  it('工程根目录与 JAVA_HOME 须为本机绝对路径（POSIX 或 Windows）', () => {
    const errors = validateProject(makeProject({ rootPath: 'code/demo', javaHome: 'jdk8' }));
    expect(errors).toContain('工程根目录须为本机绝对路径');
    expect(errors).toContain('JAVA_HOME 须为本机绝对路径');
    expect(validateProject(makeProject({ rootPath: 'C:\\code\\demo', javaHome: 'C:/jdk8' }))).toEqual([]);
  });

  it('模块绑定逐条校验，错误前带上模块目录名', () => {
    const errors = validateProject(makeProject({ modules: [makeModule({ moduleDir: '', processPattern: '', serverIds: [] })] }));
    expect(errors).toEqual([
      '第 1 个模块：模块目录不能为空',
      '第 1 个模块：进程特征不能为空',
      '第 1 个模块：至少选择一台部署服务器',
    ]);
    expect(validateProject(makeProject({ modules: [makeModule({ processPattern: '(' })] }))).toEqual([
      '模块「demo-order」：进程特征不是合法的正则表达式',
    ]);
  });

  it('模块目录重复报错，一串空目录之间不报重复', () => {
    const empty = makeModule({ moduleDir: '' });
    const duplicated = makeModule({ moduleDir: 'demo-order' });
    const errors = validateProject(makeProject({ modules: [makeModule({}), duplicated, empty, { ...empty }] }));
    expect(errors.filter((item) => item.includes('重复'))).toEqual(['模块「demo-order」：模块目录与其他模块重复']);
  });
});
