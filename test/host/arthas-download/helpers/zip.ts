/**
 * @file 测试用 ZIP 构造器：生成结构完整、CRC 正确的单文件 stored ZIP
 */

/**
 * 计算 CRC32，让测试 Zip 在结构之外也具备正确校验值
 * @param content - 待校验字节
 * @returns 无符号 CRC32
 */
const crc32 = (content: Buffer): number => {
  let crc = 0xffffffff;
  for (const byte of content) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
};

/**
 * 造一个结构完整的单文件 ZIP（stored，无压缩），可精确控制总字节数
 * @param size - 总字节数，最小为 100
 * @returns 内容
 */
export const makeZipContent = (size: number): Buffer => {
  const minimum = 100;
  if (!Number.isInteger(size) || size < minimum) throw new Error(`测试 ZIP 大小不能小于 ${minimum}`);
  const content = Buffer.alloc(size);
  const name = Buffer.from('a');
  const dataLength = size - minimum;
  const centralOffset = 31 + dataLength;
  const eocdOffset = centralOffset + 47;
  const checksum = crc32(content.subarray(31, centralOffset));

  // 本地文件头：一个名为 a 的 stored 文件
  content.writeUInt32LE(0x04034b50, 0);
  content.writeUInt16LE(20, 4);
  content.writeUInt16LE(0, 6);
  content.writeUInt16LE(0, 8);
  content.writeUInt16LE(0, 10);
  content.writeUInt16LE(0x21, 12);
  content.writeUInt32LE(checksum, 14);
  content.writeUInt32LE(dataLength, 18);
  content.writeUInt32LE(dataLength, 22);
  content.writeUInt16LE(name.length, 26);
  content.writeUInt16LE(0, 28);
  name.copy(content, 30);

  // 中央目录头
  content.writeUInt32LE(0x02014b50, centralOffset);
  content.writeUInt16LE(20, centralOffset + 4);
  content.writeUInt16LE(20, centralOffset + 6);
  content.writeUInt16LE(0, centralOffset + 8);
  content.writeUInt16LE(0, centralOffset + 10);
  content.writeUInt16LE(0, centralOffset + 12);
  content.writeUInt16LE(0x21, centralOffset + 14);
  content.writeUInt32LE(checksum, centralOffset + 16);
  content.writeUInt32LE(dataLength, centralOffset + 20);
  content.writeUInt32LE(dataLength, centralOffset + 24);
  content.writeUInt16LE(name.length, centralOffset + 28);
  content.writeUInt16LE(0, centralOffset + 30);
  content.writeUInt16LE(0, centralOffset + 32);
  content.writeUInt16LE(0, centralOffset + 34);
  content.writeUInt16LE(0, centralOffset + 36);
  content.writeUInt32LE(0, centralOffset + 38);
  content.writeUInt32LE(0, centralOffset + 42);
  name.copy(content, centralOffset + 46);

  // EOCD：一个条目、单盘、中央目录紧接着结束记录
  content.writeUInt32LE(0x06054b50, eocdOffset);
  content.writeUInt16LE(0, eocdOffset + 4);
  content.writeUInt16LE(0, eocdOffset + 6);
  content.writeUInt16LE(1, eocdOffset + 8);
  content.writeUInt16LE(1, eocdOffset + 10);
  content.writeUInt32LE(47, eocdOffset + 12);
  content.writeUInt32LE(centralOffset, eocdOffset + 16);
  content.writeUInt16LE(0, eocdOffset + 20);
  return content;
};
