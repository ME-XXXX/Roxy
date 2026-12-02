/**
 * 调灰度比例。
 *
 *   node tools/rollout.mjs 10     10% 用户拿到新版
 *   node tools/rollout.mjs 100    全量
 *   node tools/rollout.mjs 0      回退（所有人拿上一版）
 *
 * 比例是 0-100 的整数，按 client_id 稳定分桶，不会有人来回横跳。
 */
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const raw = process.argv[2];
const pct = Number(raw);

if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
  console.error('用法: node tools/rollout.mjs <0-100 的整数>');
  process.exit(1);
}

writeFileSync('.rollout.tmp', String(pct), 'utf8');
execSync('npx wrangler kv key put rollout:stable --binding=KV --remote --path=.rollout.tmp', {
  stdio: 'inherit',
});

console.log(`✓ 灰度已设为 ${pct}%`);
if (pct === 0) console.log('  所有人都拿到 manifest:stable:prev');
if (pct === 100) console.log('  全量发布，别忘了继续盯新版本的崩溃率');