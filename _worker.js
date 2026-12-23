/**
 * page-for-workergithub —— Cloudflare Pages 入口层
 *
 * 部署形态：Pages 项目输出目录根的 _worker.js（Advanced Mode，Module Worker 语法）
 * 作用：接管 *.pages.dev 上的所有请求，经 Service Binding 转发给同账号下的 Worker
 * 依赖：Pages 项目 Settings → Bindings 中配置 Service binding
 *       Variable name = EDGE   Service = githubm-edge
 *
 * 设计约束（为什么这么写）：
 *   1. 不复用 wrangler.toml —— 仓库里一旦出现 wrangler.toml，Pages 会把它当成
 *      项目配置的唯一来源，覆盖 Dashboard 里配好的绑定，所以这里保持零配置。
 *   2. 不做缓存、不改写 body —— 上游有 SSE 流式接口，任何包装都会破坏流。
 *   3. 绑定缺失时给 503 + 明确指引，而不是抛未捕获异常变成 500，
 *      否则根本看不出是「没绑」还是「Worker 挂了」。
 */

const ENTRY_VERSION = '1.0.0';
const TARGET_SERVICE = 'githubm-edge';

// 允许穿透到 Worker 的路径。其余一律 404，挡掉公网扫描器白嫖配额。
const PASS_THROUGH = ['/health', '/gh/', '/v1/'];

function isPassThrough(path) {
  return PASS_THROUGH.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));
}

function json(status, body) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function html(body) {
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function homePage(bound) {
  const badge = bound
    ? '<div class="badge ok"><span class="dot"></span>Service Binding 已就绪</div>'
    : '<div class="badge bad"><span class="dot"></span>Service Binding 未绑定</div>';

  const hint = bound
    ? ''
    : '<div class="hint">尚未绑定 <code>EDGE</code>。到 Pages 项目 Settings → Bindings → Add → Service binding，Variable name 填 <code>EDGE</code>，Service 选 <code>githubm-edge</code>，保存后必须 Retry deployment。</div>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>page-for-workergithub</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:#0b0f14;color:#e6edf3;
font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
display:flex;align-items:center;justify-content:center;padding:24px}
.card{width:100%;max-width:640px;background:#111820;border:1px solid #22303c;border-radius:14px;padding:28px}
h1{margin:0 0 6px;font-size:20px;letter-spacing:.2px}
.sub{margin:0 0 22px;color:#8b9bab;font-size:13px}
.badge{display:inline-flex;align-items:center;gap:8px;padding:7px 13px;border-radius:999px;font-size:13px;margin-bottom:24px}
.badge.ok{background:#0f2f1d;color:#4ade80;border:1px solid #1c5133}
.badge.bad{background:#3a1418;color:#f87171;border:1px solid #5c1f26}
.dot{width:8px;height:8px;border-radius:50%;background:currentColor}
table{width:100%;border-collapse:collapse;font-size:13px}
td{padding:10px 0;border-bottom:1px solid #1b2733;vertical-align:top}
td:first-child{width:40%;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#9fb0c0;white-space:nowrap}
td:last-child{color:#c3d0dc}
code{background:#0d141b;border:1px solid #1e2b38;border-radius:6px;padding:2px 6px;font-size:12px;
font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.hint{margin-top:20px;padding:13px 15px;border-radius:10px;background:#2a1f0e;
border:1px solid #4a3413;color:#fbbf24;font-size:13px;line-height:1.6}
.foot{margin:24px 0 0;font-size:12px;color:#6f8090;line-height:1.7}
</style>
</head>
<body>
<div class="card">
  <h1>page-for-workergithub</h1>
  <p class="sub">Cloudflare Pages 入口层 → Service Binding → <code>${TARGET_SERVICE}</code></p>
  ${badge}
  <table>
    <tr><td><code>/health</code></td><td>Worker 健康检查</td></tr>
    <tr><td><code>/gh/*</code></td><td>GitHub 上游网关（八类上游写死，带点数/字节配额）</td></tr>
    <tr><td><code>/v1/*</code></td><td>LLM 兼容接口，SSE 流式透传</td></tr>
    <tr><td><code>/__entry</code></td><td>本入口层自检，不经过 Worker</td></tr>
  </table>
  ${hint}
  <p class="foot">
    请求在 Cloudflare 账号内部转发，不经过公网，出口是 Worker 原生 fetch。<br>
    入口版本 v${ENTRY_VERSION} · 目标服务 ${TARGET_SERVICE}
  </p>
</div>
</body>
</html>`;
}

export default {
  async fetch(request, env) {
    const started = Date.now();
    const url = new URL(request.url);
    const path = url.pathname;
    const bound = !!(env && env.EDGE);

    // 入口自检：永远不依赖 Worker，用来区分「入口问题」和「Worker 问题」
    if (path === '/__entry') {
      return json(200, {
        ok: bound,
        entry: 'cloudflare-pages',
        version: ENTRY_VERSION,
        target: TARGET_SERVICE,
        binding: bound ? 'EDGE' : null,
      });
    }

    if (path === '/' || path === '/index.html') {
      return html(homePage(bound));
    }

    if (!isPassThrough(path)) {
      return json(404, {
        error: 'entry_path_not_allowed',
        path,
        allowed: ['/', '/__entry', ...PASS_THROUGH],
      });
    }

    if (!bound) {
      return json(503, {
        error: 'service_binding_missing',
        message: 'env.EDGE 未绑定，请求无法转发',
        fix: [
          'Pages 项目 → Settings → Bindings → Add → Service binding',
          'Variable name: EDGE',
          `Service: ${TARGET_SERVICE}`,
          '保存后 → Deployments → ⋯ → Retry deployment（不重新部署不生效）',
        ],
      });
    }

    let upstream;
    try {
      upstream = await env.EDGE.fetch(request);
    } catch (err) {
      return json(502, {
        error: 'upstream_worker_unreachable',
        message: String((err && err.message) || err),
        fix: [
          '确认 binding 的 Service 名与 Worker 实际名字完全一致',
          '确认 Pages 项目与 Worker 在同一个 Cloudflare 账号',
          '确认 Worker 已成功部署且没有脚本错误',
        ],
      });
    }

    // 原样透传 body，只追加入口标记头。不删 content-encoding，
    // 避免上游压缩体被当成明文返回。
    const res = new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: upstream.headers,
    });
    res.headers.set('x-entry', 'pages');
    res.headers.set('x-entry-version', ENTRY_VERSION);
    res.headers.set('x-entry-ms', String(Date.now() - started));
    return res;
  },
};
