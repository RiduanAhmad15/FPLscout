// FPLscout on Cloudflare Workers.
// - Static app from ./public (ASSETS binding)
// - /api/fpl/*  → cached proxy to the public FPL API (it blocks browser CORS)
// - /api/squad  → your squad in KV (SQUAD binding); saving requires the EDIT_KEY secret
import seed from '../data/squad.json';
import { ALLOWED, CACHE_SECONDS, FPL_BASE, FPL_HEADERS, validSquad, cleanSquad } from './shared.js';

const json = (body, status = 200, extra = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

async function proxyFpl(request, apiPath, ctx) {
  apiPath = apiPath.replace(/\/+$/, '');
  if (!ALLOWED.test(apiPath)) return json({ error: 'Endpoint not allowed' }, 400);
  const cache = caches.default;
  const key = new Request(new URL('/api/fpl/' + apiPath, request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  let upstream;
  try {
    upstream = await fetch(FPL_BASE + apiPath + '/', { headers: FPL_HEADERS });
  } catch (err) {
    return json({ error: 'Could not reach the FPL API: ' + err.message }, 502);
  }
  const body = await upstream.text();
  const res = new Response(body, {
    status: upstream.status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${CACHE_SECONDS}` },
  });
  if (upstream.ok) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// Constant-time string comparison for the edit key.
function sameKey(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a || ''), y = enc.encode(b || '');
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

async function squadRoute(request, env) {
  if (request.method === 'GET') {
    const stored = env.SQUAD ? await env.SQUAD.get('squad', 'json') : null;
    // The newer of the saved squad (KV) and the squad committed in data/squad.json wins, so a squad
    // updated in the repo shows up without the edit key; the next save from the app takes over again.
    const newer = stored && (!seed.updated || (stored.updated && stored.updated >= seed.updated)) ? stored : seed;
    return json({ ...newer, needsKey: true });
  }
  if (request.method === 'PUT') {
    if (!env.EDIT_KEY || !env.SQUAD) return json({ error: 'Saving is not set up on this deployment.' }, 403);
    if (!sameKey(request.headers.get('x-edit-key'), env.EDIT_KEY)) return json({ error: 'Wrong or missing edit key.' }, 401);
    const raw = await request.text();
    if (raw.length > 20000) return json({ error: 'Too large' }, 413);
    let s;
    try { s = JSON.parse(raw); } catch { return json({ error: 'Invalid JSON' }, 400); }
    const problem = validSquad(s);
    if (problem) return json({ error: problem }, 400);
    const clean = cleanSquad(s);
    await env.SQUAD.put('squad', JSON.stringify(clean));
    return json({ ...clean, needsKey: true });
  }
  return json({ error: 'Method not allowed' }, 405);
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/fpl/')) return proxyFpl(request, pathname.slice('/api/fpl/'.length), ctx);
    if (pathname === '/api/squad') return squadRoute(request, env);
    return env.ASSETS.fetch(request);
  },
};
