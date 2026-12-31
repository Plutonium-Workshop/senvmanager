import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY = 256 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'senvmanager.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS envs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    content TEXT NOT NULL,
    allowed_origins TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`);

/* ---------- helpers ---------- */

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function tokenMatches(token, storedHash) {
  if (typeof token !== 'string' || !token) return false;
  const a = Buffer.from(sha256(token), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isEscapedBackslash(text, index) {
  let count = 0;
  for (let i = index; i >= 0 && text[i] === '\\'; i--) count++;
  return count % 2 === 0;
}

export function parseEnv(text) {
  const vars = {};
  const source = String(text).replace(/\r\n?/g, '\n');
  for (const rawLine of source.split('\n')) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trimStart();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      let end = -1;
      for (let i = 1; i < value.length; i++) {
        if (value[i] !== quote) continue;
        if (quote === '"' && value[i - 1] === '\\' && !isEscapedBackslash(value, i - 1)) continue;
        end = i;
        break;
      }
      let inner = end === -1 ? value.slice(1) : value.slice(1, end);
      if (quote === '"') {
        inner = inner
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"')
          .replace(/\\\\/g, '\\');
      }
      value = inner;
    } else {
      const commentAt = value.search(/\s+#/);
      if (commentAt !== -1) value = value.slice(0, commentAt).trim();
    }
    vars[key] = value;
  }
  return vars;
}

function normalizeOrigins(input) {
  let list = [];
  if (Array.isArray(input)) list = input;
  else if (typeof input === 'string') list = input.split(/[\s,]+/);
  const out = new Set();
  for (const item of list) {
    const raw = String(item || '').trim();
    if (!raw || raw === '*') continue;
    try {
      const u = new URL(raw);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      out.add(u.origin);
    } catch {
      throw httpError(400, `Invalid origin: ${raw}`);
    }
  }
  return [...out];
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(httpError(413, 'Body is too large (max 256 KB)'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw httpError(400, 'Invalid JSON body');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw httpError(400, 'Body must be a JSON object');
  }
  return value;
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function getToken(req, url) {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  const apiKey = req.headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.trim()) return apiKey.trim();
  return url.searchParams.get('token') || url.searchParams.get('key') || '';
}

function rowToEnv(row) {
  if (!row) return null;
  const env = { ...row, allowedOrigins: JSON.parse(row.allowed_origins || '[]') };
  return env;
}

function getEnv(id) {
  const row = db.prepare('SELECT * FROM envs WHERE id = ?').get(id);
  return rowToEnv(row);
}

function meta(env) {
  const keys = Object.keys(parseEnv(env.content));
  return {
    id: env.id,
    name: env.name,
    keys,
    allowedOrigins: env.allowedOrigins,
    createdAt: env.created_at,
    updatedAt: env.updated_at,
  };
}

/*
 * Sets CORS headers for the request origin.
 * Returns true when the origin is allowed (or there is no browser origin).
 */
function applyCors(req, res, allowedOrigins) {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (!origin) return true;
  if (allowedOrigins.length === 0) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    return false;
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-API-Key');
  res.setHeader('Access-Control-Max-Age', '600');
  return true;
}

/* ---------- API ---------- */

async function handleCreate(req, res) {
  const body = await readJson(req);
  const content = typeof body.content === 'string' ? body.content : '';
  if (!content.trim()) throw httpError(400, 'content is required');
  const vars = parseEnv(content);
  if (Object.keys(vars).length === 0) {
    throw httpError(400, 'No KEY=VALUE pairs found in the env content');
  }
  const rawName = typeof body.name === 'string' ? body.name.trim() : '';
  const name = (rawName || 'untitled').slice(0, 80);
  const allowedOrigins = normalizeOrigins(body.allowedOrigins ?? '');
  const id = crypto.randomBytes(6).toString('hex');
  const token = 'sk_' + crypto.randomBytes(24).toString('hex');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO envs (id, name, token_hash, content, allowed_origins, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, name, sha256(token), content, JSON.stringify(allowedOrigins), now, now);
  const env = getEnv(id);
  sendJson(res, 201, {
    ...meta(env),
    token,
    pullPath: `/api/envs/${id}/pull`,
  });
}

function handlePull(req, res, url, id) {
  const env = getEnv(id);
  if (!env) {
    applyCors(req, res, []);
    throw httpError(404, 'Env not found');
  }
  if (!applyCors(req, res, env.allowedOrigins)) {
    throw httpError(403, 'This origin is not allowed to read this env');
  }
  if (!tokenMatches(getToken(req, url), env.token_hash)) {
    throw httpError(401, 'Missing or wrong access token');
  }
  const format = (url.searchParams.get('format') || 'json').toLowerCase();
  if (format === 'env' || format === 'raw' || format === 'text') {
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(env.content);
    return;
  }
  const vars = parseEnv(env.content);
  sendJson(res, 200, {
    id: env.id,
    name: env.name,
    vars,
    updatedAt: env.updated_at,
  });
}

function requireEnvAuth(req, url, id) {
  const env = getEnv(id);
  if (!env) throw httpError(404, 'Env not found');
  if (!tokenMatches(getToken(req, url), env.token_hash)) {
    throw httpError(401, 'Missing or wrong access token');
  }
  return env;
}

function handleMeta(req, res, url, id) {
  const env = requireEnvAuth(req, url, id);
  sendJson(res, 200, meta(env), { 'Cache-Control': 'no-store' });
}

async function handleUpdate(req, res, url, id) {
  const env = requireEnvAuth(req, url, id);
  const body = await readJson(req);
  let content = env.content;
  if (body.content !== undefined) {
    if (typeof body.content !== 'string' || !body.content.trim()) {
      throw httpError(400, 'content must be a non-empty string');
    }
    if (Object.keys(parseEnv(body.content)).length === 0) {
      throw httpError(400, 'No KEY=VALUE pairs found in the env content');
    }
    content = body.content;
  }
  let name = env.name;
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      throw httpError(400, 'name must be a non-empty string');
    }
    name = body.name.trim().slice(0, 80);
  }
  let allowedOrigins = env.allowedOrigins;
  if (body.allowedOrigins !== undefined) {
    allowedOrigins = normalizeOrigins(body.allowedOrigins);
  }
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE envs SET name = ?, content = ?, allowed_origins = ?, updated_at = ? WHERE id = ?`
  ).run(name, content, JSON.stringify(allowedOrigins), now, id);
  sendJson(res, 200, meta(getEnv(id)));
}

function handleDelete(req, res, url, id) {
  requireEnvAuth(req, url, id);
  db.prepare('DELETE FROM envs WHERE id = ?').run(id);
  sendJson(res, 200, { ok: true });
}

function handleOptions(req, res, url, id) {
  if (id) {
    const env = getEnv(id);
    applyCors(req, res, env ? env.allowedOrigins : []);
  } else {
    applyCors(req, res, []);
  }
  res.writeHead(204);
  res.end();
}

/* ---------- static files ---------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ---------- router ---------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (!pathname.startsWith('/api/')) {
      serveStatic(req, res, pathname);
      return;
    }

    // /api/envs/:id/pull
    let match = pathname.match(/^\/api\/envs\/([A-Za-z0-9_-]+)\/pull\/?$/);
    if (match) {
      const id = match[1];
      if (req.method === 'OPTIONS') return handleOptions(req, res, url, id);
      if (req.method === 'GET') return handlePull(req, res, url, id);
      res.writeHead(405, { Allow: 'GET, OPTIONS' });
      res.end();
      return;
    }

    // /api/envs/:id
    match = pathname.match(/^\/api\/envs\/([A-Za-z0-9_-]+)\/?$/);
    if (match) {
      const id = match[1];
      if (req.method === 'OPTIONS') return handleOptions(req, res, url, id);
      if (req.method === 'GET') return handleMeta(req, res, url, id);
      if (req.method === 'PUT') return await handleUpdate(req, res, url, id);
      if (req.method === 'DELETE') return handleDelete(req, res, url, id);
      res.writeHead(405, { Allow: 'GET, PUT, DELETE, OPTIONS' });
      res.end();
      return;
    }

    // /api/envs
    if (/^\/api\/envs\/?$/.test(pathname)) {
      if (req.method === 'OPTIONS') return handleOptions(req, res, url, null);
      if (req.method === 'POST') return await handleCreate(req, res);
      res.writeHead(405, { Allow: 'POST, OPTIONS' });
      res.end();
      return;
    }

    if (pathname === '/api/health' && req.method === 'GET') {
      sendJson(res, 200, { ok: true });
      return;
    }

    throw httpError(404, 'Not found');
  } catch (err) {
    const status = err.status || 500;
    if (res.headersSent) {
      res.end();
      return;
    }
    if (status >= 500) console.error(err);
    sendJson(res, status, { error: status >= 500 ? 'Internal server error' : err.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`senvmanager is running at http://${HOST}:${PORT}`);
  console.log(`Data file: ${path.join(DATA_DIR, 'senvmanager.db')}`);
});
