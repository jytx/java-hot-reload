/**
 * @file 远端命令构造的单测
 *
 * 约定 §5.1：远端命令统一用 `bash -c '<脚本>' hr <参数…>`，脚本与每个参数各自做单引号转义。
 * 这里重点验证「参数位」带来的安全性：内部类文件名里的 $ 不会被远端 shell 展开。
 */
import { describe, expect, it } from 'vitest';
import {
  ARTHAS_TIMEOUT_SECONDS,
  arthasBootCommand,
  bashCommand,
  decompileCommand,
  jadCommand,
  listVersionsCommand,
  probeCommand,
  retransformCommand,
  scCommand,
} from '../../../public/host/arthas/remote-script.js';

describe('bashCommand', () => {
  it('脚本与参数各自单引号转义', () => {
    const command = bashCommand('echo "$1"', ["it's here", 'a b']);
    expect(command).toBe(`bash -c 'echo "$1"' hr 'it'\\''s here' 'a b'`);
  });

  it('没有参数时只留 hr 作为 $0', () => {
    expect(bashCommand('ls', [])).toBe("bash -c 'ls' hr");
  });
});

describe('probeCommand', () => {
  it('包含 ps 与各段标记，java 路径与 boot jar 路径走参数位', () => {
    const command = probeCommand('/usr/bin/java', '/app/arthas/arthas-boot.jar');
    // ps 的列名后面不帶「=」：procps-ng 3.x 不认空表头写法（只打印 pid 一列）
    expect(command).toContain('LC_ALL=C ps -ww -eo pid,user,lstart,args');
    expect(command).not.toContain('pid=,');
    expect(command).toContain('@@HR:JAVA');
    expect(command).toContain('@@HR:LIB');
    expect(command).toContain('@@HR:BOOT');
    expect(command).toContain('@@HR:UNZIP');
    expect(command).toContain('@@HR:JAR');
    expect(command).toContain('@@HR:END');
    expect(command).toContain("'/usr/bin/java'");
    expect(command).toContain("'/app/arthas/arthas-boot.jar'");
  });

  it('java -version 的输出不截断：设了 JAVA_TOOL_OPTIONS 时版本号在第二行，只看第一行就取不到', () => {
    const command = probeCommand('/usr/bin/java', '/app/arthas/arthas-boot.jar');
    expect(command).not.toContain('head -n 1');
    expect(command).toContain('{ "$1" -version; } 2>&1');
  });
});

describe('arthasBootCommand', () => {
  const command = arthasBootCommand({
    javaPath: 'java',
    bootJarPath: '/app/arthas/arthas-boot.jar',
    version: '3.7.3',
    pid: 31012,
    telnetPort: 51012,
    command: 'sc -d demo.MathGame',
    timeoutSeconds: ARTHAS_TIMEOUT_SECONDS,
  });

  it('带上约定的那些参数', () => {
    expect(command).toContain('--use-version');
    expect(command).toContain('--select');
    expect(command).toContain('--telnet-port');
    expect(command).toContain('--http-port -1');
    expect(command).toContain('-c "$7"');
    expect(command).toContain('timeout "$1"');
  });

  it('JVM 以 UTF-8 输出：-Dfile.encoding 必须在 -jar 之前，否则会被当成应用的参数', () => {
    expect(command).toContain('"$2" -Dfile.encoding=UTF-8 -jar "$3"');
  });

  it('Arthas 命令放在参数位上（内部类文件名里的 $ 不会被展开）', () => {
    const withInner = arthasBootCommand({
      javaPath: 'java',
      bootJarPath: '/app/arthas/arthas-boot.jar',
      version: '3.7.3',
      pid: 31012,
      telnetPort: 51012,
      command: 'retransform -c 70dea4e /tmp/x/A$1.class',
      timeoutSeconds: ARTHAS_TIMEOUT_SECONDS,
    });
    expect(withInner).toContain("'retransform -c 70dea4e /tmp/x/A$1.class'");
    // 脚本里只有 $1..$7，没有出现类文件名
    expect(withInner).not.toContain('/tmp/x/A$1.class /');
  });
});

describe('Arthas 子命令', () => {
  it('sc / jad / retransform', () => {
    expect(scCommand('demo.MathGame')).toBe('sc -d demo.MathGame');
    expect(jadCommand('70dea4e', 'demo.MathGame')).toBe(
      'jad -c 70dea4e --source-only --lineNumber false demo.MathGame',
    );
    expect(retransformCommand('70dea4e', ['/tmp/x/A.class', '/tmp/x/A$1.class'])).toBe(
      "retransform -c 70dea4e '/tmp/x/A.class' '/tmp/x/A$1.class'",
    );
  });

  it('retransform 的每个路径都带单引号：Arthas 按空白切分命令，带空格的上传目录不能被拆开', () => {
    expect(retransformCommand('70dea4e', ['/tmp/hot deploy/A.class'])).toBe(
      "retransform -c 70dea4e '/tmp/hot deploy/A.class'",
    );
    // 引号里的 $ 原样保留：内部类文件名不会被改写
    expect(retransformCommand('70dea4e', ['/tmp/hot deploy/A$1.class'])).toContain("'/tmp/hot deploy/A$1.class'");
  });

  it('路径里有 Arthas 分词无法安全表达的字符时直接拒绝，不悄悄换成另一个路径', () => {
    expect(() => retransformCommand('70dea4e', ["/tmp/it's/A.class"])).toThrow('无法安全表达');
    expect(() => retransformCommand('70dea4e', ['/tmp/a\\b/A.class'])).toThrow('无法安全表达');
    expect(() => retransformCommand('70dea4e', ['/tmp/a\nb/A.class'])).toThrow('无法安全表达');
  });
});

describe('decompileCommand', () => {
  it('classpath 里的 HOME 由远端 bash 展开，版本与目录走参数位', () => {
    const command = decompileCommand({
      javaPath: 'java',
      version: '3.7.3',
      remoteDir: '/tmp/hotdeploy/A-1',
      classFilePath: '/tmp/hotdeploy/A-1/A.class',
      timeoutSeconds: ARTHAS_TIMEOUT_SECONDS,
    });
    expect(command).toContain('"$HOME/.arthas/lib/$3/arthas/arthas-core.jar:$4"');
    expect(command).toContain('HrDecompile "$5"');
    expect(command).toContain("'3.7.3'");
    expect(command).toContain("'/tmp/hotdeploy/A-1'");
    expect(command).toContain("'/tmp/hotdeploy/A-1/A.class'");
  });

  it('独立反编译的 JVM 同样以 UTF-8 输出：与 jad 两侧一致，中文才不会被报成差异或被掩盖', () => {
    const command = decompileCommand({
      javaPath: 'java',
      version: '3.7.3',
      remoteDir: '/tmp/hotdeploy/A-1',
      classFilePath: '/tmp/hotdeploy/A-1/A.class',
      timeoutSeconds: ARTHAS_TIMEOUT_SECONDS,
    });
    expect(command).toContain('"$2" -Dfile.encoding=UTF-8 -cp ');
  });
});

describe('listVersionsCommand', () => {
  it('列登录用户已装的版本，并顺带读出 boot jar 自己的版本号', () => {
    const command = listVersionsCommand('/app/arthas/arthas-boot.jar');
    expect(command).toContain('ls -1 "$HOME/.arthas/lib"');
    expect(command).toContain("@@HR:LIB");
    expect(command).toContain("@@HR:BOOTVER");
    expect(command).toContain('Implementation-Version');
    expect(command).toContain("'/app/arthas/arthas-boot.jar'");
  });
});
