/**
 * @file 台账里记的代码差异的强类型定义
 *
 * 台账回答的是「这次热更到底改了什么」：把服务器当前运行版本与本地编译结果的反编译源码
 * 先算成行级差异，只把变更块及其上下各几行存进库。
 *
 * 不存整份反编译源码：台账是长期累积的清单，一次热更多个类、多台服务器各一份源码，
 * 全文存下来会很快把存储撑大；行级差异只有真正改动的那几行加上少量上下文。
 *
 * 类型放在 types 里而不是 core：core/diff-view.ts 与 types/config.ts 都要用它，
 * 放 core 会让 types 反向依赖 core。
 */

/** 台账里记的一行差异 */
export interface LedgerDiffLine {
  /** 行类型：context 是未变更的上下文行，add 是新增行，del 是删除行 */
  readonly change: 'context' | 'add' | 'del';
  /** 行号：上下文行与新增行取新版本行号，删除行取旧版本行号 */
  readonly lineNumber: number;
  /** 这一行的源码文本 */
  readonly text: string;
}

/** 台账里记的一个类的差异：某台服务器的某个类 */
export interface LedgerDiff {
  /** 取的是哪个类的差异：一次热更多个文件时，一条记录里有多个类 */
  readonly className: string;
  readonly serverId: string;
  /** 服务器名称：服务器被删除后仍要显示得出是哪台机器（与节点结果里的 serverName 同理） */
  readonly serverName: string;
  /** 取差异的那个节点的进程号 */
  readonly pid: number;
  /** 取差异失败时的原因；成功时为 null */
  readonly error: string | null;
  /** 差异行：变更块及其上下各几行上下文 */
  readonly lines: readonly LedgerDiffLine[];
}
