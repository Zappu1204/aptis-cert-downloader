// Web server tối giản: trang dán link + API render ảnh chứng chỉ.
// Không lưu ảnh, không ghi log link/key (chứng chỉ chứa số giấy tờ tùy thân).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCertificate, closeBrowser, RenderError } from './render.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);
const MAX_WAITING = 5;          // số job chờ tối đa (chạy 1 job một lúc)
const JOB_TIMEOUT_MS = 75000;
const RATE_MAX = 10;            // tối đa 10 lượt / 10 phút / IP
const RATE_WINDOW_MS = 10 * 60 * 1000;
const ALLOWED_HOST = 'credentials.britishcouncil.org';
const UUID_RE = /^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i;

const indexHtml = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));

// ---- Kiểm tra link ----
function normalizeUrl(input) {
  let u;
  try { u = new URL(String(input || '').trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== ALLOWED_HOST) return null;
  if (!UUID_RE.test(u.pathname)) return null;
  const key = u.searchParams.get('key');
  if (!key || !/^[0-9a-zA-Z]{16,128}$/.test(key)) return null;
  return `https://${ALLOWED_HOST}${u.pathname.replace(/\/$/, '')}?key=${key}`;
}

// ---- Giới hạn tần suất theo IP ----
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (arr.length >= RATE_MAX) { hits.set(ip, arr); return true; }
  arr.push(now); hits.set(ip, arr);
  return false;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, arr] of hits) if (!arr.some((t) => now - t < RATE_WINDOW_MS)) hits.delete(ip);
}, 60000).unref();

// ---- Hàng đợi: 1 job một lúc ----
let running = false;
const waiting = [];
function enqueue(fn) {
  return new Promise((resolve, reject) => {
    if (waiting.length >= MAX_WAITING) return reject(new RenderError('BUSY', 'Máy chủ đang bận, vui lòng thử lại sau ít phút.'));
    waiting.push({ fn, resolve, reject });
    pump();
  });
}
async function pump() {
  if (running || !waiting.length) return;
  running = true;
  const { fn, resolve, reject } = waiting.shift();
  try { resolve(await fn()); } catch (e) { reject(e); } finally { running = false; pump(); }
}

function withTimeout(promise, ms) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new RenderError('TIMEOUT', 'Quá thời gian tạo ảnh, vui lòng thử lại.')), ms); }),
  ]).finally(() => clearTimeout(t));
}

// ---- HTTP ----
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const STATUS = { NOT_FOUND: 404, LAYOUT: 502, SIZE: 502, BUSY: 503, TIMEOUT: 504 };

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(indexHtml);
    }
    if (req.method === 'GET' && pathname === '/healthz') return sendJson(res, 200, { ok: true, running, waiting: waiting.length });

    if (req.method === 'POST' && pathname === '/api/render') {
      const ip = req.headers['x-real-ip'] || req.socket.remoteAddress || '?';
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'Yêu cầu không hợp lệ.' }); }
      const url = normalizeUrl(body?.url);
      if (!url) return sendJson(res, 400, { error: 'Link không hợp lệ. Hãy dán đúng link chứng chỉ dạng https://credentials.britishcouncil.org/…?key=…' });
      if (rateLimited(ip)) return sendJson(res, 429, { error: 'Bạn đã tạo quá nhiều ảnh, vui lòng thử lại sau 10 phút.' });

      const started = Date.now();
      try {
        const png = await enqueue(() => withTimeout(renderCertificate(url, { timeoutMs: 60000 }), JOB_TIMEOUT_MS).catch(async (e) => {
          if (e.code === 'TIMEOUT') await closeBrowser(); // giải phóng trình duyệt bị treo
          throw e;
        }));
        console.log(`render ok ${Date.now() - started}ms`);
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': png.length,
          'Content-Disposition': 'attachment; filename="chung-chi-aptis.png"',
          'Cache-Control': 'no-store',
        });
        return res.end(png);
      } catch (e) {
        const code = e instanceof RenderError ? e.code : 'ERROR';
        console.log(`render fail ${code} ${Date.now() - started}ms${code === 'ERROR' ? ' ' + String(e.message).slice(0, 200) : ''}`);
        return sendJson(res, STATUS[code] || 500, { error: e instanceof RenderError ? e.message : 'Có lỗi khi tạo ảnh, vui lòng thử lại.' });
      }
    }
    sendJson(res, 404, { error: 'Không tìm thấy.' });
  } catch (e) {
    console.error('server error', e?.message);
    if (!res.headersSent) sendJson(res, 500, { error: 'Lỗi máy chủ.' });
  }
});

server.requestTimeout = 150000;
server.listen(PORT, HOST, () => console.log(`cert-app listening on http://${HOST}:${PORT}`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => { server.close(); await closeBrowser(); process.exit(0); });
}
