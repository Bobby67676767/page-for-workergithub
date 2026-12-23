# page-for-workergithub

`githubm-edge` Worker 的**入口层**。部署在 Cloudflare Pages 上，用 `*.pages.dev` 域名接收请求，再通过 Service Binding 转发给同账号下的 Worker。

它存在的唯一原因：`workers.dev` 在部分网络下不可达，而 Pages 自带的 `*.pages.dev` 域名可用，且 Pages **不需要 zone**，因此完全绕开「Worker 自定义域必须与 zone 同账号」的限制。

## 架构

```
客户端
 └─ https://<project>.pages.dev        入口层（本项目，Pages）
      └─ _worker.js                    接管全部请求，白名单 + 转发
           └─ Service Binding: EDGE    账号内部调用，不过公网
                └─ githubm-edge        Worker（业务逻辑 + DO 配额 + SSE）
                     └─ fetch          GitHub / LLM 上游，Cloudflare 原生出口
```

请求不出 Cloudflare 账号，所以没有跨域、没有跨账号 1014、没有 TLS 证书问题。

## 仓库里为什么没有 wrangler.toml

**不要加。**

Pages 在构建时如果发现仓库根有 `wrangler.toml`，会把它当作项目配置的唯一来源，从而**覆盖 Dashboard 里已配置的 Service Binding**。表现出来就是「明明绑了，还是 503 service_binding_missing」。

本项目刻意保持零配置文件，所有绑定走 Dashboard。

## 部署参数

| 项 | 值 |
|---|---|
| Framework preset | `None` |
| Build command | **留空** |
| Build output directory | `/` |
| Production branch | `main` |

## 必须配置的绑定

Pages 项目 → **Settings → Bindings → Add → Service binding**：

| 字段 | 值 |
|---|---|
| Variable name | `EDGE` |
| Service | `githubm-edge`（必须与 Worker 实际名字一字不差） |

保存后 **必须重新部署**：Deployments → 最新一条 → `⋯` → **Retry deployment**。

绑定是部署期配置，不重新构建不会生效。

**前提**：Pages 项目与 Worker 必须属于同一个 Cloudflare 账号，Service Binding 不支持跨账号。

## 接口

| 路径 | 说明 |
|---|---|
| `/` | 入口状态页（纯内联 HTML，无外部资源） |
| `/__entry` | 入口自检，不经过 Worker，用于区分「入口问题」与「Worker 问题」 |
| `/health` | 转发到 Worker 健康检查 |
| `/gh/*` | 转发到 GitHub 上游网关 |
| `/v1/*` | 转发到 LLM 兼容接口（SSE 原样透传） |

白名单之外一律 `404 entry_path_not_allowed`，挡掉公网扫描器消耗配额。

## 验证

按顺序三步，每步失败代表不同环节：

**1. 入口是否活着（不依赖 Worker）**

```
GET https://<project>.pages.dev/__entry
→ {"ok":true,"entry":"cloudflare-pages","version":"1.0.0","target":"githubm-edge","binding":"EDGE"}
```

`ok:false` / `binding:null` → 绑定没配或没重新部署。

**2. 转发是否通**

```
GET https://<project>.pages.dev/health
→ {"ok":true,"service":"githubm-edge","version":"2.0.0","gateway":"enabled"}
```

503 → 绑定缺失；502 → Worker 名字不对或不在同账号。

**3. 业务逻辑是否生效**

```
GET https://<project>.pages.dev/gh/status
→ 401 {"error":"missing_authorization"}
```

这个 401 是 Worker 网关代码产生的，拿到它说明请求真的穿过了业务逻辑，不是入口层伪造的响应。

所有经转发的响应都会带 `x-entry: pages` 和 `x-entry-ms`，可用来确认流量确实经过这一层。

## 排障

| 现象 | 原因 | 处理 |
|---|---|---|
| `503 service_binding_missing` | 未绑定，或绑定后没重新部署 | 加 Service binding → Retry deployment |
| `502 upstream_worker_unreachable` | Service 名写错、Worker 不在同账号、Worker 部署失败 | 核对名字与账号 |
| `404 entry_path_not_allowed` | 路径不在白名单 | 正常行为，防止被扫 |
| 首页一直显示「未绑定」 | 同上，绑定未生效 | 同上 |
| 部署失败 | Build command 填了东西，或输出目录不是 `/` | 清空 Build command |

## 限制

- Pages Functions 请求计入 Workers 免费额度 **10 万次/天**（共享池），个人使用远达不到。
- 免费计划单次调用 CPU 上限 **10 ms**；转发属于等待上游，不消耗 CPU，不影响 SSE 长连接。
- 经 Service Binding 转发后，Worker 看到的来源 IP 可能统一，按 IP 哈希的日配额会退化为「单份全局额度」——自用无影响，多设备分额度需另行处理。
- 不缓存任何响应（`cache-control: no-store` 用于入口自身响应，上游响应头原样透传）。

## 版本

`1.0.0` —— 入口层初版。改动请同步提升 `ENTRY_VERSION`，方便从 `x-entry-version` 响应头判断线上跑的是哪一版。

> （注：部分内容由豆包 AI 生成）