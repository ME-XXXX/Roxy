/**
 * 生成 Ed25519 签名密钥对。
 *
 *   node tools/keygen.mjs
 *
 * 产出：
 *   update_priv.pem  私钥 → 只留在你的电脑 + 离线备份，永不进 git、永不进 App
 *   update_pub.pem   公钥 PEM（给 Node 脚本自检用）
 *   update_pub.raw   公钥裸 32 字节（内置进 App，用于验签）
 */
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync, existsSync } from 'node:fs';

if (existsSync('update_priv.pem')) {
  console.error('update_priv.pem 已存在。');
  console.error('覆盖会导致已发布的版本全部验签失败 —— 确认要换密钥的话，先手动备份并删除它。');
  process.exit(1);
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519');

writeFileSync('update_priv.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
writeFileSync('update_pub.pem', publicKey.export({ type: 'spki', format: 'pem' }));

const spki = publicKey.export({ type: 'spki', format: 'der' });
const raw = spki.subarray(spki.length - 32); // Ed25519 裸公钥固定 32 字节
writeFileSync('update_pub.raw', raw);

console.log('✓ update_priv.pem  —— 私钥，立刻备份到离线介质');
console.log('✓ update_pub.pem   —— 公钥 PEM，脚本自检用');
console.log('✓ update_pub.raw   —— 公钥 32 字节，内置进 App');
console.log('');
console.log('  公钥 base64:', raw.toString('base64'));
console.log('  公钥 hex   :', raw.toString('hex'));