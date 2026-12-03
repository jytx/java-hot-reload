/**
 * @file 私钥口令处理的单测：加密私钥缺口令、口令不对、文件不是私钥时的中文说明
 *
 * 这些用例守住的是用户实际撞到的问题：私钥带口令保护时填了路径却没填口令，
 * 点「测试连接」只看到一句英文的 "Cannot parse privateKey: Encrypted private OpenSSH key detected,
 * but no passphrase given" —— 不知道说的是哪个私钥、也不知道该填哪里。
 *
 * 夹具是真实可解析的私钥（test/fixtures/ssh-keys/）：
 * - encrypted_ed25519：加密的 OpenSSH 新格式私钥（用户实际遇到的格式），口令见 PASSPHRASE
 * - plain_rsa：没有口令保护的私钥
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkPrivateKey, describePrivateKeyError } from '../../../public/host/ssh/private-key.js';

/** 本测试文件的 file URL */
const TEST_FILE_URL = import.meta.url;

/** 加密私钥的口令（与生成夹具时用的一致） */
const PASSPHRASE = 'mypass123';

/** 加密的 OpenSSH 私钥文件 */
const ENCRYPTED_KEY = readFileSync(
  fileURLToPath(new URL('../../fixtures/ssh-keys/encrypted_ed25519', TEST_FILE_URL)),
);

/** 没有口令保护的私钥文件 */
const PLAIN_KEY = readFileSync(fileURLToPath(new URL('../../fixtures/ssh-keys/plain_rsa', TEST_FILE_URL)));

describe('checkPrivateKey', () => {
  it('没有口令保护的私钥：没有问题', () => {
    expect(checkPrivateKey(PLAIN_KEY, '')).toBeNull();
    expect(checkPrivateKey(PLAIN_KEY, undefined)).toBeNull();
  });

  it('加密私钥没填口令：提示去填「私钥口令」', () => {
    const problem = checkPrivateKey(ENCRYPTED_KEY, '');
    expect(problem).toContain('私钥口令');
    expect(problem).toContain('没有填');
  });

  it('加密私钥填了正确口令：没有问题', () => {
    expect(checkPrivateKey(ENCRYPTED_KEY, PASSPHRASE)).toBeNull();
  });

  it('加密私钥填了错误口令：提示口令不对', () => {
    const problem = checkPrivateKey(ENCRYPTED_KEY, 'wrong-passphrase');
    expect(problem).toContain('口令');
    expect(problem).toContain('不对');
  });

  it('根本不是私钥的文件：说文件不对，不扯到口令上', () => {
    const problem = checkPrivateKey(Buffer.from('这不是私钥，只是一段文字\n'), '');
    expect(problem).toContain('不是私钥');
    expect(problem).not.toContain('口令');
  });

  it('不是私钥的文件即便填了口令，也说文件不对', () => {
    const problem = checkPrivateKey(Buffer.from('这不是私钥，只是一段文字\n'), 'whatever');
    expect(problem).toContain('不是私钥');
    expect(problem).not.toContain('口令');
  });
});

describe('describePrivateKeyError', () => {
  it('ssh2 的英文报错翻成中文', () => {
    const english = new Error(
      'Cannot parse privateKey: Encrypted private OpenSSH key detected, but no passphrase given',
    );
    expect(describePrivateKeyError(english)).toBe('私钥有口令保护，但没有填「私钥口令」');
  });

  it('口令不对的英文报错也认得', () => {
    expect(describePrivateKeyError(new Error('Cannot parse privateKey: bad passphrase'))).toBe('私钥口令不对');
  });

  it('格式不对的英文报错也认得', () => {
    expect(describePrivateKeyError(new Error('Cannot parse privateKey: Malformed OpenSSH private key'))).toBe(
      '这个文件不是可用的私钥（格式不对或已损坏）',
    );
  });

  it('认不出的报错返回 null：让调用方原样透出，不硬套一个不对的说明', () => {
    expect(describePrivateKeyError(new Error('Cannot parse privateKey: 某个没见过的原因'))).toBeNull();
  });
});
