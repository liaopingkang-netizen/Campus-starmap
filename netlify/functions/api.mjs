/* 校招星图 · Netlify Function（v2 格式）
 * 所有 /api/* 请求经 netlify.toml 重定向到此函数；数据存于 Netlify Blobs（强一致）。
 * 采用 Functions 2.0 语法（默认导出 + 标准 Request/Response）。
 * 存储初始化：优先自动注入上下文；若缺失则显式从 NETLIFY_BLOBS_CONTEXT 环境变量构造（官方支持的手动方式）。
 */
import { getStore } from '@netlify/blobs';
import { createCore } from '../../shared/core.js';
import MAP from '../../shared/map.json' with { type: 'json' };
import SEED from '../../shared/seed.json' with { type: 'json' };

// 解析 Netlify 注入的 Blobs 上下文（base64 JSON），用于自动注入失效时兜底
function readEnvContext() {
  try {
    const raw = process.env.NETLIFY_BLOBS_CONTEXT;
    if (!raw) return null;
    const json = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
    if (json && json.siteID && json.token) return { siteID: json.siteID, token: json.token, edgeURL: json.edgeURL, uncachedEdgeURL: json.uncachedEdgeURL };
  } catch (e) { /* ignore */ }
  return null;
}

let core = null;
let initError = null;
function getCore() {
  if (core) return core;
  if (initError) throw initError;
  let blobStore;
  try {
    // 先尝试自动注入上下文
    blobStore = getStore({ name: 'starmap', consistency: 'strong' });
  } catch (e) {
    // 自动注入失效 → 显式从环境变量构造
    const ctx = readEnvContext();
    if (!ctx) { initError = new Error('Blobs 上下文缺失（自动注入与环境变量均不可用）: ' + (e && e.message)); throw initError; }
    blobStore = getStore({ name: 'starmap', consistency: 'strong', siteID: ctx.siteID, token: ctx.token, edgeURL: ctx.edgeURL, uncachedEdgeURL: ctx.uncachedEdgeURL });
  }
  const store = {
    async get(key) { return await blobStore.get(key, { type: 'json' }); },
    async set(key, value) { await blobStore.setJSON(key, value); }
  };
  core = createCore({ store, MAP, SEED });
  return core;
}

export default async (req) => {
  const url = new URL(req.url);
  let path = url.pathname;
  const fnPrefix = '/.netlify/functions/api';
  if (path.startsWith(fnPrefix)) path = path.slice(fnPrefix.length) || '/';
  if (!path.startsWith('/')) path = '/' + path;

  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const raw = await req.text();
    if (raw) {
      let c; try { c = getCore(); } catch (e) { return diag(e); }
      if (raw.length > c.MAX_BODY) {
        return new Response(JSON.stringify({ error: '请求体过大' }), { status: 413, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
      }
      try { body = JSON.parse(raw); }
      catch (e) {
        return new Response(JSON.stringify({ error: '请求体不是合法 JSON' }), { status: 400, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
      }
    }
  }
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : (req.headers.get('x-session') || '');
  const ip = req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-forwarded-for') || 'unknown';

  let res;
  try {
    res = await getCore().handle({ method: req.method, path, query: url.searchParams, body, token, ip });
  } catch (e) {
    return diag(e);
  }
  return new Response(res.body, { status: res.status, headers: res.headers });
};

function diag(e) {
  console.error('函数错误:', e);
  const hasCtx = !!process.env.NETLIFY_BLOBS_CONTEXT;
  const msg = /Blobs|environment|上下文/i.test(String(e && e.message))
    ? '存储未就绪（NETLIFY_BLOBS_CONTEXT ' + (hasCtx ? '存在' : '缺失') + '）：' + (e && e.message)
    : '服务器内部错误：' + (e && e.message);
  return new Response(JSON.stringify({ error: msg }), { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}
