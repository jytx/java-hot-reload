# 测试样本说明

## arthas-output/、diff/、HrDecompile.java、HrDecompile.class

2026-12-02 用 Arthas 3.7.3 官方包在本机实测采集的真实输出，逐字节复制自
`discuss/java-hot-reload-samples/`。解析逻辑的单测以它们为准（实施约定 §5）。

其中 `10-dump-success-raw.txt`、`11-dump-no-class-raw.txt`、`diff/` 下的四个文件以及
`HrDecompile.java` / `HrDecompile.class` 是 2026-12-03 重新采集与重新编译的：
dump 的样本取自一个常驻的测试 JVM（Arthas 3.7.2），差异样本是「dump 落盘的当前运行版本」
与「改了几处后重新编译的新版本」各自经 `HrDecompile` 反编译的结果。

## probe-output.txt

**按实施约定 §5.2 的命令与格式整理**的样本，不是真机采集：§5.2 那条探测命令要在服务器上
连同 arthas-boot 一起跑，本机没有那台服务器。段序严格照 §5.2 的命令顺序：

1. 先是 `LC_ALL=C ps -eo pid=,user=,lstart=,args=` 的输出（多行，本样本 7 行）；
2. 然后依次是 `@@HR:JAVA`、`@@HR:LIB`、`@@HR:BOOT`、`@@HR:UNZIP`、`@@HR:JAR` 标记及其输出；
   `@@HR:JAVA` 段有两行：设了 `JAVA_TOOL_OPTIONS` 时 JVM 会先打印一行 `Picked up JAVA_TOOL_OPTIONS: …`，
   版本号在第二行；
3. 最后是 `@@HR:END`。

文件里只有输出本身，没有注释行：解析器按标记切段时，注释行会被当成 ps 行或标记内容。

## diff/

- `current-source.txt` / `local-source.txt`：两段反编译源码（服务器当前运行版本 / 本地新编译版本），
  逐字节复制自 discuss 目录。两段出自同一个 `HrDecompile`：前者是 dump 落盘的字节码，
  后者是同一份源码改了四处（新增字段、改一行、新增方法、删除方法）后重新编译的 class。
- `line-diff.txt`：**经典 diff 的 hunk 文本**（`15,33d14`、`38c19` 这种）。
  它只说明「哪些行是真改动」，**不是 diff 包的输出**——`diff` 包产出的是 `{value, added, removed}` 结构，
  不会生成这种文本。`core/diff-view.ts` 的单测不要拿它当期望输出。
- `diff-lines.json`：**diff 包（9.0.0）的 `diffLines` 对上面两段源码的真实输出**，
  结构化后存下来。`core/diff-view.ts` 的单测拿它当期望输出。

### ps 行的解析（§5.2）

pid、user、lstart 的五个字段（星期、月、日、时间、年，日的位数不固定），其余是命令行。
lstart 形如 `Sat Nov 28 09:12:10 2026`；1 到 9 号的日期在某些 locale 下只占一位，
写成 `Nov  7`（两个空格）——本样本第 3、4 行就是这种，解析时不能按固定宽度切。

pid 列是右对齐的，列宽等于这次输出里最大的 pid 的位数：pid 比它短的进程，行首会有前导空格
（本样本最大 pid 是 5 位，第 6 行 ` 7001 app …` 带一个前导空格，第 7 行 `  123 app …` 带两个）。
解析时行首必须允许空白，否则这些进程会被整行丢掉——真实服务器上漏掉的就是目标节点。
