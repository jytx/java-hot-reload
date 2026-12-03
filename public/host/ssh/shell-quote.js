/**
 * @file 单引号转义（CommonJS，preload 侧共享模块）
 *
 * 远端命令统一用 `bash -c '<脚本>' hr <参数…>` 的形式：脚本与每个参数各自做单引号转义。
 * 单独成文件的原因：SSH 通道、上传、Arthas 命令构造、下载组的安装脚本都要用它，
 * 各抄一份迟早会抄出不一致的版本。
 *
 * 放进单引号里的内容原样传给远端：空格、$、反引号都不会被展开，
 * 这正是内部类文件名（X$1.class）能安全传过去的前提。
 */

/**
 * 单引号转义：把值包进单引号，里面的单引号按 '\'' 的写法转义
 * @param {string} value - 原值
 * @returns {string} 转义后的值
 */
const shellQuote = (value) => `'${value.split("'").join("'\\''")}'`;

module.exports = { shellQuote };
