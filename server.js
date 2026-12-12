// FPLscout server — zero dependencies (Node 18+).
// Serves the web app from /public, proxies the public FPL API (which blocks
// browser CORS), caches responses briefly, and stores your squad in data/squad.json.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const SQUAD_FILE = path.join(ROOT, 'data', 'squad.json');
const PORT = Number(process.env.PORT) || 5173;
const FPL = 'https://fantasy.premierleague.com/api/';
const TTL_MS = 2 * 60 * 1000;

// Only these FPL endpoints may be proxied.
const ALLOWED = /^(bootstrap-static|fixtures|event\/\d+\/live|element-summary\/\d+|entry\/\d+|entry\/\d+\/history|entry\/\d+\/event\/\d+\/picks)$/;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const cache = new Map(); // path -> { t, status, body }

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function proxyFpl(res, apiPath) {
  apiPath = apiPath.replace(/\/+$/, '');
  if (!ALLOWED.test(apiPath)) return send(res, 400, { error: 'Endpoint not allowed' });
  const hit = cache.get(apiPath);
  if (hit && Date.now() - hit.t < TTL_MS) return send(res, hit.status, hit.body);
  try {
    const r = await fetch(FPL + apiPath + '/', {
      headers: { 'user-agent': 'Mozilla/5.0 (FPLscout personal app)', accept: 'application/json' },
    });
    const body = await r.text();
    if (r.ok) cache.set(apiPath, { t: Date.now(), status: r.status, body });
    else if (hit) return send(res, hit.status, hit.body); // serve stale on upstream error
    return send(res, r.status, body);
  } catch (err) {
    if (hit) return send(res, hit.status, hit.body);
    return send(res, 502, { error: 'Could not reach the FPL API: ' + err.message });
  }
}

function validSquad(s) {
  if (!s || typeof s !== 'object') return 'Body must be an object';
  if (!Array.isArray(s.players) || s.players.length !== 15) return 'players must be 15 player ids';
  if (!s.players.every((id) => Number.isInteger(id) && id > 0)) return 'player ids must be positive integers';
  if (new Set(s.players).size !== 15) return 'players must be unique';
  if (typeof s.bank !== 'number' || s.bank < 0 || s.bank > 100) return 'bank must be a number (in £m)';
  if (s.teamId != null && !(Number.isInteger(s.teamId) && s.teamId > 0)) return 'teamId must be a positive integer or null';
  return null;
}

async function squadRoute(req, res) {
  if (req.method === 'GET') {
    try {
      return send(res, 200, await fs.readFile(SQUAD_FILE, 'utf8'));
    } catch {
      return send(res, 404, { error: 'data/squad.json not found' });
    }
  }
  if (req.method === 'PUT') {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 20000) return send(res, 413, { error: 'Too large' });
    }
    let s;
    try { s = JSON.parse(raw); } catch { return send(res, 400, { error: 'Invalid JSON' }); }
    const problem = validSquad(s);
    if (problem) return send(res, 400, { error: problem });
    const clean = {
      teamId: s.teamId ?? null,
      bank: Math.round(s.bank * 10) / 10,
      players: s.players,
      names: Array.isArray(s.names) ? s.names.slice(0, 15).map(String) : undefined,
      updated: new Date().toISOString(),
    };
    await fs.mkdir(path.dirname(SQUAD_FILE), { recursive: true });
    await fs.writeFile(SQUAD_FILE, JSON.stringify(clean, null, 2) + '\n');
    return send(res, 200, clean);
  }
  return send(res, 405, { error: 'Method not allowed' });
}

async function staticRoute(res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'Forbidden', 'text/plain');
  try {
    const data = await fs.readFile(file);
    return send(res, 200, data, MIME[path.extname(file)] || 'application/octet-stream');
  } catch {
    return send(res, 404, 'Not found', 'text/plain');
  }
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname.startsWith('/api/fpl/')) return proxyFpl(res, pathname.slice('/api/fpl/'.length));
  if (pathname === '/api/squad') return squadRoute(req, res);
  return staticRoute(res, pathname);
});

server.listen(PORT, () => console.log(`FPLscout running at http://localhost:${PORT}`));
