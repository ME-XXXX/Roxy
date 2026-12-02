# app-backend · 新手从零手册

热更新分发（GitHub + jsDelivr）＋ 日志上传（Cloudflare Worker + R2）的自建后端。
整份手册按顺序做就行，每一步都写了「怎么算成功」。

```
                     ┌──────────────────────────────┐
   App 启动 ─────────►│ GET /v1/manifest?cid=xxxx    │  Cloudflare Worker
                     │  ← manifest 原文 + 签名头     │  （决策：版本、灰度、回滚）
                     └──────────┬───────────────────┘
                                │ manifest.url
                                ▼
                     ┌──────────────────────────────┐
                     │ cdn.jsdelivr.net/gh/用户/仓库 │  GitHub 仓库（tag）
                     │ @v1.0.1/bundles/bundle.zip   │  （分发：静态文件、免费 CDN）
                     └──────────────────────────────┘

   App 运行 ─────────►│ POST /v1/logs                │  Worker 校验签名
                     │  ← HMAC 校验 → 写 R2         │  R2（日志存储，出站免费）
                     └──────────────────────────────┘
```

为什么这么拆：**更新包是死文件，放 CDN 最稳；manifest 要能秒改，必须放 Worker；日志是写接口，只能自己收。** 三者分开，任何一环挂了都不影响另外两环。

---

## 0. 准备清单

| 需要 | 用途 | 花钱吗 |
|---|---|---|
| Node.js 20+ | 跑 wrangler 和脚本 | 免费 |
| Git | 推仓库 | 免费 |
| GitHub 账号 | 存更新包（仓库必须 public） | 免费 |
| Cloudflare 账号 | Worker + KV + R2 | 免费额度够用 |
| 一个域名 | 国内访问必需（`*.workers.dev` 国内打不开） | 约 ¥30-100/年 |
| 编辑器（VS Code） | 改文件 | 免费 |

**唯一必须绑卡的地方**：开通 R2 时 Cloudflare 要求绑支付方式（免费额度内不扣费）。
不想绑卡就先跳过 R2，Worker 会自动降级把日志写 KV（日活 500 以内够用，见第 6 节）。

总耗时：第一次做约 1.5-2 小时。

---

## 1. 装工具

### 1.1 Node.js

打开 https://nodejs.org → 下 LTS 版 → 一路下一步。装完**新开一个** PowerShell 窗口验证：

```powershell
node -v
npm -v
```

> 看到 `v20.x.x` 之类的版本号就成功。看不到说明 PATH 没生效，重启终端或重启电脑。

### 1.2 Git

https://git-scm.com/download/win → 默认选项一路装完。验证：

```powershell
git --version
```

### 1.3 进入项目目录，装依赖

```powershell
cd app-backend
npm install
```

> 这一步会下载 wrangler（Cloudflare 官方命令行）。要几分钟，看到 `added N packages` 就成功。

### 1.4 登录 Cloudflare

```powershell
npx wrangler login
```

浏览器会弹出来让你点 **Allow**。回到终端看到 `Successfully logged in` 就成功。

---

## 2. 先本地跑通（不花一分钱）

```powershell
npm run dev
```

终端会打印 `http://localhost:8787`。**另开一个** PowerShell 窗口测试：

```powershell
curl.exe http://localhost:8787/v1/health
```

看到 `{"ok":true,"now":"2026-..."}` 就成功。

> 注意必须写 `curl.exe`。PowerShell 里的 `curl` 是 `Invoke-WebRequest` 的别名，参数完全不同，新手 90% 栽在这。

现在试 manifest（还没发布，应该返回 404 + 提示）：

```powershell
curl.exe "http://localhost:8787/v1/manifest?cid=test1234" -i
```

看到 `404` 和 `"hint":"先跑 npm run keygen + sign + publish"` 就对了。按 Ctrl+C 停掉 dev。

---

## 3. 建 KV 和 R2，部署上线

### 3.1 建 KV

```powershell
npx wrangler kv namespace create KV
```

输出里有一行 `id = "abc123..."`，**把这串 id 复制**，替换 `wrangler.toml` 里的 `PASTE_KV_ID_HERE`。

### 3.2 建 R2（可选）

先去 Cloudflare 控制台 → 左侧 **R2** → 点开通（要绑卡，免费额度 10 GB 不扣费）→ 创建一个桶，名字填 **`app-logs`**。

```powershell
npx wrangler r2 bucket create app-logs
```

（控制台建过的话这条会提示已存在，没关系。）

> 不想绑卡：把 `wrangler.toml` 里 `[[r2_buckets]]` 那三行注释掉，代码会自动降级写 KV。

### 3.3 设置日志签名的密钥

先生成一个 32 字节随机串：

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

复制输出，然后：

```powershell
npx wrangler secret put HMAC_SECRET
```

粘贴那串 hex，回车。看到 `Success` 就成功。

### 3.4 部署

```powershell
npx wrangler deploy
```

输出里会给你一个网址，类似：

```
https://app-backend.你的子域.workers.dev
```

访问它 + `/v1/health` 验证：

```powershell
curl.exe https://app-backend.你的子域.workers.dev/v1/health
```

> **国内网络下这个网址大概率打不开**（workers.dev 被墙）。打不开不用慌，本地 `dev` 能通就说明代码没问题，第 9 节绑域名后就能用。

---

## 4. 生成签名密钥

```powershell
node tools/keygen.mjs
```

产出三个文件：

- `update_priv.pem` — **私钥**。复制一份到 U 盘/密码管理器。丢了就再也发不了更新，泄露了别人能给你的用户投毒。
- `update_pub.raw` — 32 字节公钥，后面要内置进 App。
- `update_pub.pem` — 给脚本自检用。

---

## 5. 建发布仓库 + 打通 jsDelivr

### 5.1 为什么要单独一个仓库

jsDelivr 只服务 **public** 仓库。你的源码可能不想公开，所以：

- 源码仓库：私有，随便
- **`app-releases`**：公开，只放 `bundles/*.zip`

### 5.2 建仓库并推第一个测试包

在 GitHub 网页上新建仓库 `app-releases`（勾 Public）。

```powershell
mkdir C:\app-releases
cd C:\app-releases
git init
mkdir bundles
echo "hello bundle" > bundles/test.txt
git add .
git commit -m "init"
git branch -M main
git remote add origin https://github.com/你的用户名/app-releases.git
git push -u origin main
git tag v0.0.1
git push origin v0.0.1
```

### 5.3 验证 CDN

浏览器打开（把 `你的用户名` 换掉）：

```
https://cdn.jsdelivr.net/gh/你的用户名/app-releases@v0.0.1/bundles/test.txt
```

看到 `hello bundle` 就成功。新仓库第一次可能要等 1-2 分钟。

> 打不开的排查顺序：仓库是不是 public → tag 推上去没有（`git tag` 看）→ 路径大小写对不对 → 文件是否超过 20 MB。

---

## 6. 发布第一个 manifest

假设你要发 `1.0.1`，bundle 在 `C:\app-releases\bundles\bundle-1.0.1.zip`。

```powershell
# 回到 app-backend 目录
cd C:\path\to\app-backend

node tools/sign.mjs "C:\app-releases\bundles\bundle-1.0.1.zip" 1.0.1 "https://cdn.jsdelivr.net/gh/你的用户名/app-releases@v1.0.1/bundles/bundle-1.0.1.zip"

# 自检
node tools/verify.mjs "C:\app-releases\bundles\bundle-1.0.1.zip"
```

看到 `签名校验 ✓ 通过` 和 `文件哈希 ✓ 匹配` 才继续。然后发布：

```powershell
node tools/publish.mjs 1.0.1
```

这条会：验签 → 存档到 `releases/1.0.1/` → 把上一版写成 prev → 写 KV → 灰度设为 10%。

验证（本地 dev 或线上都行）：

```powershell
curl.exe "http://localhost:8787/v1/manifest?cid=test1234" -i
```

看到 200 + `x-signature` 头 + 一段 JSON 就成功。

---

## 7. 客户端接日志上传

### 7.1 先用 curl 验证服务端

PowerShell：

```powershell
$CID="testclient01"
$SECRET="你第3.3步设置的HMAC_SECRET"
$TS=[string][int][double]::Parse((Get-Date -UFormat %s))
$Body="hello log"
$Digest=(Get-FileHash -InputStream ([IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes($Body))) -Algorithm SHA256).Hash.ToLower()
$Sign=[System.BitConverter]::ToString(([Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($SECRET))).ComputeHash([Text.Encoding]::UTF8.GetBytes("$CID`n$TS`n$Digest"))).Replace("-","").ToLower()

curl.exe -X POST "http://localhost:8787/v1/logs" `
  -H "x-client-id: $CID" -H "x-ts: $TS" -H "x-sign: $Sign" `
  --data-binary $Body
```

返回 `{"ok":true,"key":"logs/2026-12-02/testclient01/..."}` 就成功。

### 7.2 客户端代码（Android / Kotlin）

```kotlin
object LogUploader {
    private const val CID = "testclient01"              // 每台设备一个稳定 ID
    private const val SECRET = "你在3.3步设的HMAC_SECRET"
    private const val BASE = "https://YOUR_DOMAIN"

    fun sha256Hex(b: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(b)
            .joinToString("") { "%02x".format(it) }

    fun hmacHex(key: String, msg: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key.toByteArray(), "HmacSHA256"))
        return mac.doFinal(msg.toByteArray()).joinToString("") { "%02x".format(it) }
    }

    fun upload(body: ByteArray, onDone: (Boolean) -> Unit) {
        val ts = (System.currentTimeMillis() / 1000).toString()
        val sign = hmacHex(SECRET, "$CID\n$ts\n${sha256Hex(body)}")

        val req = Request.Builder()
            .url("$BASE/v1/logs")
            .header("x-client-id", CID)
            .header("x-ts", ts)
            .header("x-sign", sign)
            .post(body.toRequestBody("application/octet-stream".toMediaType()))
            .build()

        OkHttpClient().newCall(req).enqueue(object : Callback {
            override fun onFailure(c: Call, e: IOException) = onDone(false)
            override fun onResponse(c: Call, r: Response) {
                r.use { onDone(it.isSuccessful) }
            }
        })
    }
}
```

其他平台同理：算 `sha256(body)` 的 hex → 拼 `cid\nts\nhash` → HMAC-SHA256 → hex 小写 → 三个 header。

### 7.3 只在 Wi-Fi 下上报

新手最容易踩的坑：日志在 4G 下疯狂重试烧流量。上传前判断网络类型，失败进本地队列，用指数退避（1s → 2s → 4s → ... 封顶 5 分钟）。

---

## 8. 客户端接热更新

### 8.1 内置公钥

把 `update_pub.raw` 的 32 字节以 hex 字符串硬编码进 App（就是 `keygen` 打印的那行 hex）。

### 8.2 校验流程

```
1. GET  {BASE}/v1/manifest?cid={deviceId}
2. 读 response 的原始字节 body，和 header x-signature（base64）
3. ed25519Verify(PUBKEY_HEX, bodyBytes, base64Decode(x-signature))
   └─ 失败 → 直接用当前版本，上报一条异常，结束
4. manifest = JSON.parse(bodyBytes)
5. 如果 manifest.version == 当前版本 → 结束
6. 如果 当前App版本 < manifest.min_app_version → 提示用户去商店更新，结束
7. 下载 manifest.url，边下边算 sha256，与 manifest.sha256 比对
   └─ 不匹配 → 删掉临时文件，结束
8. 校验通过 → 解压到 new/ → 原子切换指针 → 旧版留在 prev/
9. 新 bundle 启动失败/异常 → 自动切回 prev/
```

**第 2-3 步是整个方案的核心**：签的是「服务器返回的原始字节」，所以客户端绝对不能 `JSON.parse` 之后再 `JSON.stringify` 去验签 —— 字段顺序会变，永远验不过。

### 8.3 Dockerfile 式的实现要点（伪代码）

```kotlin
val resp = client.newCall(Request.Builder().url("$BASE/v1/manifest?cid=$CID").build()).execute()
val body = resp.body!!.bytes()                     // 原始字节
val sig = Base64.decode(resp.header("x-signature")!!)

if (!Ed25519.verify(pubKey, body, sig)) return       // 验签
val m = JSONObject(String(body, UTF_8))
if (m.getString("version") == currentVersion) return

val tmp = File(cacheDir, "bundle.tmp")
downloadTo(m.getString("url"), tmp)                  // 边下边算 hash
if (sha256Hex(tmp.readBytes()) != m.getString("sha256")) { tmp.delete(); return }

applyBundle(tmp)                                     // 切指针 + 保留 prev
```

---

## 9. 灰度与回滚（日常操作）

```powershell
node tools/rollout.mjs 10     # 10% 用户拿新版
node tools/rollout.mjs 50     # 观察 24h 没问题，扩到 50%
node tools/rollout.mjs 100    # 全量
node tools/rollout.mjs 0      # 出事了，立刻回退
```

回退是**秒级生效**的，因为 manifest 是 `no-store` 直读 KV，不走任何缓存。

---

## 10. 绑自己的域名（国内必需）

1. 买个域名（阿里云/腾讯云/Namecheap 都行，¥30-100/年）
2. Cloudflare 控制台 → **Add a site** → 输入域名 → 选 Free 计划
3. 到域名注册商把 **NS 记录**改成 Cloudflare 给的两个地址
4. 等生效（几分钟到 24 小时）
5. 控制台 → **Workers & Pages** → 你的 Worker → **Settings** → **Domains & Routes** → **Add custom domain** → 填 `api.你的域名.com`
6. 验证：`curl.exe https://api.你的域名.com/v1/health`

之后把客户端里的 `BASE` 换成这个域名。

> `*.workers.dev` 在国内基本不可用，这一步不是可选项。

---

## 11. 报错对照表

| 现象 | 原因 | 解决 |
|---|---|---|
| `No such module "KV"` / binding not found | wrangler.toml 没填 id 或没重新 deploy | 填 id → `npx wrangler deploy` |
| `KV PUT failed: 429` | 打了免费写额度（1000/天） | 关掉 DAILY_QUOTA，日志改用 R2 |
| `Authentication error` | 没 login 或 token 过期 | `npx wrangler login` |
| `Missing entry-point` | main 路径写错 | 检查 `wrangler.toml` 的 `main = "src/index.js"` |
| `kv key put` 写了但控制台看不到 | 缺 `--remote`，写进本地模拟了 | 加 `--remote` |
| 手机打不开 workers.dev | 国内网络 | 绑自定义域名（第 10 节） |
| 验签一直失败 | 解析后重新序列化 / BOM / 换行差异 | 对原始字节验签；manifest.json 用脚本生成，别用记事本另存 |
| jsDelivr 404 | 仓库私有 / tag 没推 / 文件 >20MB | 改 public、`git push --tags`、拆包 |
| `R2 bucket does not exist` | 没开通 R2 或桶名不对 | 控制台开通，桶名必须是 `app-logs` |
| PowerShell 里 `curl` 行为怪 | 是 Invoke-WebRequest 别名 | 一律写 `curl.exe` |

---

## 12. 上线前检查

```
□ update_priv.pem 已离线备份，且不在 git 里（.gitignore 已挡）
□ HMAC_SECRET 没写进 App 源码（App 里那份只能算「防误报」，不是真鉴权）
□ manifest 响应带 cache-control: no-store（代码里已写）
□ 日志接口有体积上限（MAX_BODY=2MB）和限速
□ 客户端验签覆盖「原始字节」，不是 parse 后的对象
□ 下载后校验 sha256，失败删临时文件
□ 保留上一版 bundle，启动失败能自动回滚
□ R2 桶设了生命周期规则（比如 90 天自动删除旧日志）
□ 生产环境在 Cloudflare 控制台加一条 Rate Limiting 规则挡住暴力上报
```

---

## 13. 常用命令速查

```powershell
npm run dev                          # 本地起服务 localhost:8787
npx wrangler deploy                  # 部署
npx wrangler tail                    # 实时看线上日志（排错神器）
node tools/keygen.mjs                # 生成签名密钥（只做一次）
node tools/sign.mjs <包> <版本> <URL> # 生成 manifest + 签名
node tools/verify.mjs <包>            # 发布前自检
node tools/publish.mjs <版本>         # 发布到 KV（灰度 10%）
node tools/rollout.mjs <0-100>       # 调灰度
npx wrangler kv key list --binding=KV --remote       # 看 KV 里有什么
npx wrangler r2 object list app-logs                 # 看日志有没有进来
```