/**
 * @file 热更新页选文件的入口动作：对话框多选 / 拖拽 / 粘贴路径 / 进入插件时自动填入 / 重新探测
 *
 * 从 useHotRun.probe.ts 拆出来：那个文件是「识别与探测」的核心，这里是包在核心之上的用户入口。
 * 状态由 useHotRun.ts 创建后传进来，本模块不持有自己的状态。
 */
import { resetArtifactsOf, type HotFile, type HotState } from '../../components/hot/hot-rules';
import { isJavaFilePath } from '../../core/java/path';
import { classNameOfJavaSource } from '../../core/java/source';
import { fileExists, getPathForFile, pickFiles, readTextFile } from '../../services/hot-client';
import { useConfig } from '../useConfig';
import { useProbe } from '../useProbe';
import { useToast } from '../useToast';
import { createProbeCore, type TargetSource } from '../useHotRun.probe';
import { linesOf } from './file-merge';

/** 热更新页「识别与探测」的动作：核心能力（识别、探测）加上用户入口 */
export interface ProbeActions extends TargetSource {
  /** 用一批路径替换整个文件列表（剪贴板自动填入、恢复上次选择） */
  replaceWith(paths: readonly string[]): Promise<void>;
  /** 把一批路径追加进文件列表（拖拽、粘贴、对话框多选） */
  appendTo(paths: readonly string[]): Promise<void>;
  /** 从列表里移除一个文件 */
  removeFile(path: string): Promise<void>;
  /** 重新读一个文件的内容，按内容里的 package 与类型声明修正类全名 */
  refreshFile(path: string): Promise<void>;
  /** 进入插件时自动填入文件：剪贴板里是新路径就切换过去，否则保留当前选择 */
  autoFill(): Promise<void>;
  /** 重新探测已勾选的服务器（强制连一次，忽略探测缓存） */
  reprobe(): Promise<void>;
  /** 勾选 / 取消勾选某台服务器：勾上就探测它 */
  toggleServer(serverId: string): Promise<void>;
  /** 勾选全部绑定的服务器并逐台探测 */
  selectAll(): Promise<void>;
  /** 取消勾选全部服务器 */
  selectNone(): void;
  /** 用户点了「选择文件」 */
  pick(): Promise<void>;
  /** 用户拖了一组文件进来 */
  drop(files: readonly File[]): Promise<void>;
  /** 用户在输入框里回车提交了路径（多行时每行一个） */
  submit(text: string): Promise<void>;
  /** 清掉模块级的记忆（上次读到的剪贴板、节点列表对应的绑定）：测试之间隔离用 */
  reset(): void;
}

/**
 * 一批路径是不是都存在
 * @param paths - 路径列表
 * @returns 全部存在时为 true
 */
const allExist = async (paths: readonly string[]): Promise<boolean> => {
  const exists = await Promise.all(paths.map((path) => fileExists(path)));
  return exists.every(Boolean);
};

/**
 * 文件选择框打开时的初始目录：首个文件所在的目录
 * @param files - 已选的文件
 * @returns 目录；没有文件时为空串（不指定）
 */
const directoryOf = (files: readonly HotFile[]): string => {
  const first = files[0]?.path ?? '';
  const index = first.lastIndexOf('/');
  return index <= 0 ? '' : first.slice(0, index);
};

/** 创建热更新页「识别与探测」的动作 */
export const createProbeActions = (state: HotState): ProbeActions => {
  const core = createProbeCore(state);

  /**
   * 进入插件时自动填入文件：剪贴板里是新复制的 .java 路径就切换过去，否则保留当前选择；
   * 还没有任何选择时恢复上次选择的文件。项目配置变了的话，服务器列表跟着换，用户重新勾选即可。
   */
  const autoFill = async (): Promise<void> => {
    if (core.isLocked()) return;
    const clipboard = core.clipboardPaths();
    // 只在剪贴板内容变了的时候才跟着切换：否则剪贴板里残留的另一个路径会在每次切回本页时盖掉手选的文件
    if (clipboard.changed && clipboard.paths.every(isJavaFilePath) && (await allExist(clipboard.paths))) {
      await core.replaceWith(clipboard.paths);
      return;
    }
    await core.syncTarget();
    if (state.target.value.project !== null) return;
    const last = useConfig().lastFiles.value;
    // 上次的文件有被删掉的就什么都不填，不拿一句「文件不存在」迎接刚进来的用户
    if (last.length > 0 && (await allExist(last))) await core.replaceWith(last);
  };

  /** 重新探测已勾选的服务器：先按当前项目配置重新识别，再强制连一次（忽略探测缓存） */
  const reprobe = async (): Promise<void> => {
    if (core.isLocked()) return;
    await core.syncTarget();
    await core.probeServers(state.selectedServerIds.value, (server) => useProbe().reprobe(server));
  };

  /** 用户点了「选择文件」：对话框可多选，选中的追加进列表 */
  const pick = async (): Promise<void> => {
    const picked = pickFiles('选择要热更新的 .java 文件', directoryOf(state.files.value), [
      { name: 'Java 源文件', extensions: ['java'] },
    ]);
    if (picked.length === 0) return;
    await core.appendTo(picked);
  };

  /** 用户拖了一组文件进来 */
  const drop = async (files: readonly File[]): Promise<void> => {
    const paths = files.map((file) => getPathForFile(file)).filter((path) => path !== '');
    if (paths.length < files.length) {
      useToast().show('有文件取不到真实路径，请用「点击选择文件」');
    }
    if (paths.length === 0) return;
    await core.appendTo(paths);
  };

  /** 用户在输入框里回车提交了路径 */
  const submit = async (text: string): Promise<void> => {
    const paths = linesOf(text);
    if (paths.length === 0) return;
    await core.appendTo(paths);
  };

  /**
   * 重新读一个文件的内容，按内容里的 package 与类型声明修正类全名
   *
   * 类全名默认是按**路径**推的（包路径 + 文件名），但源码里的 package 才是 javac 算产物路径的依据：
   * 两者不一致时按路径推的类全名会找不到产物。改了包名或类名之后点「刷新」，
   * 这里重新读一遍文件、按内容算出类全名并写回列表。
   */
  const refreshFile = async (path: string): Promise<void> => {
    if (core.isLocked()) {
      useToast().show('正在探测或执行热更新，请完成或中止后再刷新文件');
      return;
    }
    const file = state.files.value.find((item) => item.path === path);
    if (file === undefined) return;
    const content = await readTextFile(path);
    if (content === null) {
      // 读不到（文件没了或没权限）：它已经不能热更了，从列表里移除
      const next = state.files.value.filter((item) => item.path !== path);
      state.files.value = next;
      useToast().show(`文件读不到，已从列表移除：${path}`);
      return;
    }
    const fileName = path.split('/').pop() ?? path;
    const className = classNameOfJavaSource(content, fileName);
    if (className === null) {
      useToast().show(`认不出这个文件里的类（没有顶层类型声明）：${fileName}`);
      return;
    }
    if (className === file.className) {
      useToast().show(`已重新读取 ${fileName}，类全名没有变化`);
      return;
    }
    state.files.value = state.files.value.map((item) =>
      item.path === path ? { ...item, className } : item,
    );
    // 产物是上一次编译出来的，类全名变了就对不上号了，清掉
    resetArtifactsOf(state);
    useToast().show(`已按文件内容更新类全名：${file.className} → ${className}`);
  };

  return {
    replaceWith: core.replaceWith,
    appendTo: core.appendTo,
    removeFile: core.removeFile,
    refreshFile,
    probeBound: core.probeBound,
    syncTarget: core.syncTarget,
    autoFill,
    reprobe,
    toggleServer: core.toggleServer,
    selectAll: core.selectAllServers,
    selectNone: core.selectNoServers,
    pick,
    drop,
    submit,
    reset: core.forget,
  };
};
