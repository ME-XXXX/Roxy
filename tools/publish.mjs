/**
 * 把已经签好名的 manifest 发布到 Cloudflare KV（含上一版备份 + 灰度 10%）。
 *
 *   node tools/publish.mjs <版本号>
 *
 * 前提：manifest.json / manifest.sig 已由 tools/sign.mjs 生成并通过验签，
 *       且 wrangler 已 login、wrangler.toml 里的 KV id 已填好。
 *
 * 做的事：
 *   1. 验签，失败就中止（不能把坏包发出去）
 *   2. 存档到 releases/<version>/
 *   3. 把上一个版本写成 manifest:stable:prev（灰度回退用）
 *   4. 写入 manifest:stable / sig:stable，并把灰度设为 10%
 */
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync, existsSync } from 'node:fs';
import { verify, createPublicKey } from 'node:crypto';

const version = process.argv[2];
if (!version) {
  console.error('用法: node tools/publish.mjs <版本号>   例: node tools/publish.mjs 1.0.1');
  process.exit(1);
}

/* 1. 验签 */
const text = readFileSync('manifest.json');
const sigB64 = readFileSync('manifest.sig', 'utf8').trim();
const ok = verify(null, text, createPublicKey(readFileSync('update_pub.pem')), Buffer.from(sigB64, 'base64'));
if (!ok) {
  console.error('✗ 签名校验失败，已中止发布');
  process.exit(1);
}
console.log('✓ 签名校验通过');

/* 2. 存档 */
const dir = `releases/${version}`;
mkdirSync(dir, { recursive: true });
copyFileSync('manifest.json', `${dir}/manifest.json`);
copyFileSync('manifest.sig', `${dir}/manifest.sig`);
console.log(`✓ 已存档到 ${dir}/`);

/* 3. 找出上一个版本 */
const cmp = (a, b) => {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
};
const prev = readdirSync('releases')
  .filter(v => v !== version && existsSync(`releases/${v}/manifest.json`))
  .sort(cmp)
  .at(-1);

/* 4. 写 KV */
const kvPut = (key, path) => {
  const cmd = `npx wrangler kv key put ${key} --binding=KV --remote --path=${path}`;
  console.log(`  → ${key}`);
  execSync(cmd, { stdio: 'inherit' });
};

kvPut('manifest:stable', `${dir}/manifest.json`);
kvPut('sig:stable', `${dir}/manifest.sig`);

if (prev) {
  kvPut('manifest:stable:prev', `releases/${prev}/manifest.json`);
  kvPut('sig:stable:prev', `releases/${prev}/manifest.sig`);
  console.log(`✓ 上一版已备份: ${prev}`);
} else {
  console.log('（首次发布，没有上一版可备份）');
}

/* 5. 灰度 10% */
writeFileSync('.rollout.tmp', '10', 'utf8');
kvPut('rollout:stable', '.rollout.tmp');

console.log('');
console.log(`✓ 发布完成：${version}，当前灰度 10%`);
console.log('  放量:  node tools/rollout.mjs 100');
console.log('  回退:  node tools/rollout.mjs 0');
console.log('  观察:  curl "https://YOUR_DOMAIN/v1/manifest?cid=test1234" -i');