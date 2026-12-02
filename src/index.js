/**
 * app-backend — Cloudflare Worker
 *
 * 路由：
 *   GET  /v1/manifest   下发热更新清单（原文 + x-signature 头）
 *   POST /v1/logs       接收日志（HMAC 校验 → R2 / KV）
 *   GET  /v1/health     健康检查
 *
 * 设计要点：
 *   1. manifest 不在这里生成，只做「原样吐出 KV 里的字节」，
 *      这样客户端拿到的字节 = 当初签名的字节，验签不会有歧义。
 *   2. 灰度按 client_id 稳定分桶，同一个用户不会来回横跳。
 *   3. 没配 R2 时自动降级写 KV（一个小包一个 key，只增不改）。
 */

const enc = new TextEncoder();

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'content-type,x-client-id,x-ts,x-sign',
  'access-control-expose-headers': 'x-signature,x-channel',
};

const json = (obj, status = 200, headers = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...CORS, ...headers },
  });

/** Uint8Array -> base64 */
function b64e(u8) {
  let s = '';
  for (const x of u8) s += String.fromCharCode(x);
  return btoa(s);
}

/** HMAC-SHA256，返回小写 hex */
async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
  return [...sig].map(x => x.toString(16).padStart(2, '0')).join('');
}

/** SHA-256，返回小写 hex */
async function sha256Hex(buf) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return [...d].map(x => x.toString(16).padStart(2, '0')).join('');
}

/** 常量时间比较，避免时序侧信道 */
function ctEq(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** djb2 稳定哈希分桶 0-99 */
function bucketOf(id) {
  let h = 5381;
  for (let i = 0; i < id.length; i++) h = ((h << 5) + h + id.charCodeAt(i)) >>> 0;
  return h % 100;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    if (req.method === 'GET' && url.pathname === '/v1/manifest') {
      return handleManifest(url, env);
    }
    if (req.method === 'POST' && url.pathname === '/v1/logs') {
      return handleLogs(req, env, ctx);
    }
    if (req.method === 'GET' && url.pathname === '/v1/health') {
      return json({ ok: true, now: new Date().toISOString() });
    }
    return json({ e: 'not_found' }, 404);
  },
};

/* ------------------------------------------------------------------ */
/* 热更新清单                                                          */
/* ------------------------------------------------------------------ */

async function handleManifest(url, env) {
  const channel = url.searchParams.get('channel') === 'canary' ? 'canary' : 'stable';
  const cid = url.searchParams.get('cid') ?? '';

  const rolloutRaw = await env.KV.get(`rollout:${channel}`);
  const rollout = rolloutRaw === null ? 100 : Number(rolloutRaw);

  // 没传 cid 时一律给全量版本（方便浏览器手工调试）
  const inRollout = !cid || bucketOf(cid) < rollout;
  const suffix = inRollout ? '' : ':prev';

  const text = await env.KV.get(`manifest:${channel}${suffix}`);
  const sig = await env.KV.get(`sig:${channel}${suffix}`);

  if (!text || !sig) {
    return json({ e: 'no_manifest', channel, hint: '先跑 npm run keygen + sign + publish' }, 404);
  }

  // 关键：原样返回字节，客户端用 x-signature 头验签
  return new Response(text, {
    headers: {
      ...CORS,
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, max-age=0',
      'x-signature': sig.trim(),
      'x-channel': inRollout ? channel : `${channel}-prev`,
    },
  });
}

/* ------------------------------------------------------------------ */
/* 日志上报                                                            */
/* ------------------------------------------------------------------ */

async function handleLogs(req, env, ctx) {
  const cid = req.headers.get('x-client-id') ?? '';
  const ts = req.headers.get('x-ts') ?? '';
  const sign = (req.headers.get('x-sign') ?? '').toLowerCase();

  if (!/^[A-Za-z0-9_-]{8,64}$/.test(cid)) {
    return json({ e: 'bad_client' }, 400);
  }

  const now = Math.floor(Date.now() / 1000);
  if (!/^\d{10}$/.test(ts) || Math.abs(now - Number(ts)) > 300) {
    return json({ e: 'bad_ts', now }, 401);
  }

  const body = await req.arrayBuffer();
  const max = Number(env.MAX_BODY ?? 2097152);
  if (body.byteLength === 0) return json({ e: 'empty' }, 400);
  if (body.byteLength > max) return json({ e: 'too_large', max }, 413);

  if (!env.HMAC_SECRET) {
    return json({ e: 'server_misconfigured', hint: 'wrangler secret put HMAC_SECRET' }, 500);
  }

  // 签名覆盖：client_id \n ts \n sha256(body)
  const digest = await sha256Hex(body);
  const expect = await hmacHex(env.HMAC_SECRET, `${cid}\n${ts}\n${digest}`);
  if (!ctEq(expect, sign)) return json({ e: 'bad_sig' }, 401);

  // 可选：每 client 每日配额（会消耗 KV 写额度，默认关）
  const day = new Date().toISOString().slice(0, 10);
  const quota = Number(env.DAILY_QUOTA ?? 0);
  if (quota > 0) {
    const qk = `q:${cid}:${day}`;
    const used = Number((await env.KV.get(qk)) ?? '0');
    if (used >= quota) return json({ e: 'quota', quota }, 429);
    ctx.waitUntil(env.KV.put(qk, String(used + 1), { expirationTtl: 172800 }));
  }

  const id = crypto.randomUUID();
  const key = `logs/${day}/${cid}/${ts}-${id}.jsonl.zst`;

  if (env.LOGS) {
    await env.LOGS.put(key, body, {
      httpMetadata: { contentType: 'application/octet-stream' },
      customMetadata: { cid, ts, sha256: digest },
    });
  } else {
    // 降级：没有 R2 时写 KV。只用于小流量内测！
    await env.KV.put(`log:${day}:${cid}:${ts}-${id}`, b64e(new Uint8Array(body)), {
      metadata: { cid, ts, sha256: digest, size: body.byteLength },
    });
  }

  return json({ ok: true, key, bytes: body.byteLength }, 200, { 'cache-control': 'no-store' });
}