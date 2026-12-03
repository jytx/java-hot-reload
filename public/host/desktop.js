/**
 * @file 宿主桌面能力（CommonJS，preload 侧共享模块）：整个 preload 里唯一接触 electron 的模块
 *
 * 只封装插件用到的两项（读剪贴板文本、用系统默认方式打开路径），遵循最小权限原则，
 * 不把整个 electron 模块暴露给渲染进程。读取剪贴板的写法沿用 mybatis-log/public/preload.js：
 * ZTools 官方 API 只提供剪贴板历史与写入，读取当前剪贴板文本要走 Electron 的 clipboard。
 */

const electron = require('electron');

/** 读取系统剪贴板的纯文本内容 */
const readClipboard = () => electron.clipboard.readText();

/**
 * 用系统默认方式打开文件或目录
 * @param {string} target - 文件或目录的路径
 * @returns {Promise<string>} Electron 的约定：成功时 resolve 空串，失败时 resolve 错误信息
 */
const openPath = (target) => electron.shell.openPath(target);

module.exports = { readClipboard, openPath };
