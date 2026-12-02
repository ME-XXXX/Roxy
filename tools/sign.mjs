/**
 * 为一个更新包生成 manifest.json + manifest.sig。
 *
 *   node tools/sign.mjs <bundle文件> <版本号> <bundle的下载URL>
 *
 * 例：
 *   node tools/sign.mjs bundles/bundle-1.0.1.zip 1.0.1 \
 *     https://cdn.jsdelivr.net/gh/USER/app-releases@v1.0.1/bundles/bundle-1.0.1.zip
 *
 * 签名的对象就是写进 manifest.json 的那段字节（含结尾换行），
 * 客户端必须对「服务器返回的原始字节」验签，不能 parse 后重新序列化。
 */
import { sign, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const [bundlePath, version, url] = process.argv.slice(2);

if (!bundlePath || !version || !url) {
  console.error('用法: node tools/sign.mjs <bundle文件> <版本号> <bundle URL>');
  process.exit(1);
}
if (!existsSync(bundlePath)) {
  console.error(`找不到文件: ${bundlePath}`);
  process.exit(1);
}
if (!existsSync('update_priv.pem')) {
  console.error('缺少 update_priv.pem，先跑: node tools/keygen.mjs');
  process.exit(1);
}

const data = readFileSync(bundlePath);
const sha256 = createHash('sha256').update(data).digest('hex');

const manifest = {
  version,
  url,
  sha256,
  size: data.length,
  min_app_version: '1.0.0',
  rollback_to: null,
  published_at: new Date().toISOString(),
};

// 固定序列化：2 空格缩进 + 结尾换行。客户端验签的是这份字节，别改。
const text = JSON.stringify(manifest, null, 2) + '\n';
writeFileSync('manifest.json', text, 'utf8');

const sig = sign(null, Buffer.from(text, 'utf8'), readFileSync('update_priv.pem')).toString('base64');
writeFileSync('manifest.sig', sig + '\n', 'utf8');

console.log('✓ manifest.json / manifest.sig 已生成');
console.log('  version :', version);
console.log('  sha256  :', sha256);
console.log('  size    :', data.length, 'bytes');
console.log('  sig     :', sig.slice(0, 24) + '...');