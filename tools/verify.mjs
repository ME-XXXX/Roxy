/**
 * 发布前自检：验 manifest 的签名，可选再核对 bundle 的 sha256。
 *
 *   node tools/verify.mjs                   只验签名
 *   node tools/verify.mjs bundles/bundle-1.0.1.zip   签名 + 文件哈希
 */
import { verify, createPublicKey, createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';

if (!existsSync('manifest.json') || !existsSync('manifest.sig')) {
  console.error('缺少 manifest.json 或 manifest.sig，先跑 tools/sign.mjs');
  process.exit(1);
}

const text = readFileSync('manifest.json');           // 原始字节
const sig = Buffer.from(readFileSync('manifest.sig', 'utf8').trim(), 'base64');
const pub = createPublicKey(readFileSync('update_pub.pem'));

const ok = verify(null, text, pub, sig);
const m = JSON.parse(text.toString('utf8'));

console.log('版本      :', m.version);
console.log('sha256    :', m.sha256);
console.log('签名校验  :', ok ? '✓ 通过' : '✗ 失败');

let hashOk = null;
const file = process.argv[2];
if (file) {
  hashOk = createHash('sha256').update(readFileSync(file)).digest('hex') === m.sha256;
  console.log('文件哈希  :', hashOk ? '✓ 匹配' : '✗ 不匹配');
}

process.exit(ok && hashOk !== false ? 0 : 1);