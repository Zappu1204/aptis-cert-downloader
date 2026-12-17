// Web server tối giản: trang dán link + hàng đợi "có vé" để render ảnh chứng chỉ.
//
//   POST /api/jobs            {url}  -> 202 {id, status, position, etaSec}
//   GET  /api/jobs/:id               -> {status: queued|running|done|error, position, etaSec, error}
//   GET  /api/jobs/:id/image         -> image/png (giữ trong RAM vài phút rồi xoá)
//
// Không request nào phải treo lâu (tránh timeout 100 s của Cloudflare); người dùng thấy vị trí trong hàng.
// Không ghi file, không log link/key (chứng chỉ chứa số giấy tờ tùy thân).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { renderCertificate, closeBrowser, RenderError } from './render.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = (k, d) => Number(process.env[k] || d);
const HOST = process.env.HOST || '127.0.0.1';
const PORT = env('PORT', 3000);
const CONCURRENCY = env('RENDER_CONCURRENCY', 1); // số ảnh render song song (tăng khi VPS nhiều RAM/CPU)
const MAX_QUEUE = env('MAX_QUEUE', 200);          // số vé chờ tối đa
const JOB_TIMEOUT_MS = 75000;
const ABANDON_MS = 45000;                         // vé không được hỏi lại trong 45 s -> coi như người dùng đã rời đi
const RESULT_TTL_MS = 5 * 60 * 1000;              // giữ ảnh xong trong 5 phút
const MAX_RESULTS = env('MAX_RESULTS', 40);       // tối đa ảnh giữ trong RAM (~1.3 MB/ảnh)
const RATE_MAX = 10;                              // tối đa 10 vé / 10 phút / IP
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

// ---- Hàng đợi có vé ----
/** @type {Map<string, {id:string, urlHash:string, url:string|null, status:string, createdAt:number, lastSeen:number, finishedAt?:number, png?:Buffer, error?:string, code?:string}>} */
const jobs = new Map();
const byUrl = new Map(); // urlHash -> id (gộp yêu cầu trùng: bấm lại / tải lại trang)
const queue = [];        // id theo thứ tự chờ
let running = 0;
let avgMs = 6000;        // thời gian render trung bình (EMA) để ước lượng thời gian chờ

const hashUrl = (u) => crypto.createHash('sha256').update(u).digest('hex');

function position(job) {
  if (job.status !== 'queued') return 0;
  return queue.indexOf(job.id) + 1;
}
function etaSec(job) {
  if (job.status === 'running') return Math.ceil(avgMs / 1000);
  if (job.status !== 'queued') return 0;
  const ahead = position(job) - 1 + running;           // số job đang chờ trước + đang chạy
  return Math.ceil(((Math.floor(ahead / CONCURRENCY) + 1) * avgMs) / 1000);
}
function view(job) {
  return { id: job.id, status: job.status, position: position(job), etaSec: etaSec(job), ...(job.error ? { error: job.error } : {}) };
}

function finish(job, patch) {
  Object.assign(job, patch, { url: null, finishedAt: Date.now() });
  if (byUrl.get(job.urlHash) === job.id && job.status === 'error') byUrl.delete(job.urlHash);
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const id = queue.shift();
    const job = jobs.get(id);
    if (!job || job.status !== 'queued') continue;
    if (Date.now() - job.lastSeen > ABANDON_MS) { // người dùng đã rời trang -> bỏ, không tốn công render
      finish(job, { status: 'error', code: 'ABANDONED', error: 'Vé đã hết hạn do không còn chờ.' });
      continue;
    }
    running++;
    job.status = 'running';
    const started = Date.now();
    runWithTimeout(job.url)
      .then((png) => {
        avgMs = Math.round(avgMs * 0.7 + (Date.now() - started) * 0.3);
        finish(job, { status: 'done', png });
        console.log(`render ok ${Date.now() - started}ms (queue ${queue.length})`);
      })
      .catch((e) => {
        const code = e instanceof RenderError ? e.code : 'ERROR';
        finish(job, { status: 'error', code, error: e instanceof RenderError ? e.message : 'Có lỗi khi tạo ảnh, vui lòng thử lại.' });
        console.log(`render fail ${code} ${Date.now() - started}ms${code === 'ERROR' ? ' ' + String(e.message).slice(0, 200) : ''}`);
      })
      .finally(() => { running--; pump(); });
  }
}

function runWithTimeout(url) {
  let t;
  return Promise.race([
    renderCertificate(url, { timeoutMs: 60000 }),
    new Promise((_, rej) => { t = setTimeout(() => rej(new RenderError('TIMEOUT', 'Quá thời gian tạo ảnh, vui lòng thử lại.')), JOB_TIMEOUT_MS); }),
  ]).catch(async (e) => {
    if (e.code === 'TIMEOUT') await closeBrowser(); // giải phóng trình duyệt bị treo
    throw e;
  }).finally(() => clearTimeout(t));
}

// Dọn vé cũ, ảnh hết hạn, bộ đếm IP
setInterval(() => {
  const now = Date.now();
  for (const [id, j] of jobs) {
    const expired = j.finishedAt && now - j.finishedAt > RESULT_TTL_MS;
    if (expired) { jobs.delete(id); if (byUrl.get(j.urlHash) === id) byUrl.delete(j.urlHash); }
  }
  // giới hạn số ảnh trong RAM: xoá ảnh cũ nhất trước
  const done = [...jobs.values()].filter((j) => j.png).sort((a, b) => a.finishedAt - b.finishedAt);
  for (const j of done.slice(0, Math.max(0, done.length - MAX_RESULTS))) {
    jobs.delete(j.id); if (byUrl.get(j.urlHash) === j.id) byUrl.delete(j.urlHash);
  }
  for (const [ip, arr] of hits) if (!arr.some((t) => now - t < RATE_WINDOW_MS)) hits.delete(ip);
}, 15000).unref();

// ---- HTTP ----
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const JOB_RE = /^\/api\/jobs\/([0-9a-f-]{36})(\/image)?$/;

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(indexHtml);
    }
    if (req.method === 'GET' && pathname === '/healthz') {
      return sendJson(res, 200, { ok: true, running, queued: queue.length, concurrency: CONCURRENCY, avgMs, jobs: jobs.size });
    }

    // Tạo vé
    if (req.method === 'POST' && pathname === '/api/jobs') {
      const ip = req.headers['x-real-ip'] || req.socket.remoteAddress || '?';
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'Yêu cầu không hợp lệ.' }); }
      const url = normalizeUrl(body?.url);
      if (!url) return sendJson(res, 400, { error: 'Link không hợp lệ. Hãy dán đúng link chứng chỉ dạng https://credentials.britishcouncil.org/…?key=…' });

      // Gộp với vé đang chờ/đang chạy/vừa xong của cùng link (không tính vào giới hạn)
      const urlHash = hashUrl(url);
      const existing = jobs.get(byUrl.get(urlHash));
      if (existing && existing.status !== 'error') {
        existing.lastSeen = Date.now();
        return sendJson(res, 202, view(existing));
      }

      if (queue.length >= MAX_QUEUE) return sendJson(res, 503, { error: 'Hàng đợi đang đầy, vui lòng thử lại sau ít phút.' });
      if (rateLimited(ip)) return sendJson(res, 429, { error: 'Bạn đã tạo quá nhiều ảnh, vui lòng thử lại sau 10 phút.' });

      const job = { id: crypto.randomUUID(), urlHash, url, status: 'queued', createdAt: Date.now(), lastSeen: Date.now() };
      jobs.set(job.id, job); byUrl.set(urlHash, job.id); queue.push(job.id);
      pump();
      return sendJson(res, 202, view(job));
    }

    // Hỏi tiến độ / tải ảnh
    const m = req.method === 'GET' && pathname.match(JOB_RE);
    if (m) {
      const job = jobs.get(m[1]);
      if (!job) return sendJson(res, 404, { error: 'Không tìm thấy vé (có thể đã hết hạn), vui lòng tạo lại.' });
      job.lastSeen = Date.now();
      if (!m[2]) return sendJson(res, 200, view(job));
      if (job.status !== 'done' || !job.png) return sendJson(res, 409, { error: 'Ảnh chưa sẵn sàng.' });
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': job.png.length,
        'Content-Disposition': 'attachment; filename="chung-chi-aptis.png"',
        'Cache-Control': 'no-store',
      });
      return res.end(job.png);
    }

    sendJson(res, 404, { error: 'Không tìm thấy.' });
  } catch (e) {
    console.error('server error', e?.message);
    if (!res.headersSent) sendJson(res, 500, { error: 'Lỗi máy chủ.' });
  }
});

server.requestTimeout = 60000;
server.listen(PORT, HOST, () => console.log(`cert-app listening on http://${HOST}:${PORT} (concurrency ${CONCURRENCY})`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => { server.close(); await closeBrowser(); process.exit(0); });
}
