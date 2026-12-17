// Render chứng chỉ British Council (Accredible) thành PNG 2481x3509 (A4 @ 300 dpi).
// Chứng chỉ trên web là khung HTML A4 793.688 x 1122.52 CSS px bị thu nhỏ bằng transform;
// ta bỏ transform và chụp với deviceScaleFactor = 2481 / 793.688 để chữ/QR/biểu đồ được vẽ lại nét.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const OUT_W = 2481;
export const OUT_H = 3509;
const CERT_W = 793.688; // kích thước CSS của khung .certificate-inner (A4 @ 96 dpi)
const CERT_H = 1122.52;
const DSF = OUT_W / CERT_W;
const IDLE_CLOSE_MS = 5 * 60 * 1000;

// Các domain theo dõi/quảng cáo không cần cho việc hiển thị chứng chỉ -> chặn để nhẹ RAM, nhanh hơn
const BLOCKED_HOSTS = [
  'posthog.com', 'clarity.ms', 'aptrinsic.com', 'google-analytics.com', 'analytics.google.com',
  'googletagmanager.com', 'doubleclick.net', 'googleadservices.com', 'googlesyndication.com',
  'hubspot.com', 'hs-scripts.com', 'hs-analytics.net', 'hs-banner.com', 'hscollectedforms.net',
  'hubapi.com', 'zi-scripts.com', 'plausible.io', 'stonly.com', 'en25.com',
  'cloudflareinsights.com', 'grafana.net', 'accredishare.api.accredible.com',
];

export class RenderError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  // Tìm file chạy trong ./browser (cấu trúc thư mục của @puppeteer/browsers thay đổi theo phiên bản)
  const search = (dir, depth) => {
    if (depth < 0 || !fs.existsSync(dir)) return null;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isFile() && /^chrome-headless-shell(\.exe)?$/.test(ent.name)) return p;
      if (ent.isDirectory()) { const r = search(p, depth - 1); if (r) return r; }
    }
    return null;
  };
  const found = search(path.join(__dirname, 'browser'), 4);
  if (found) return found;
  throw new Error('Không tìm thấy Chrome. Chạy "npm run install-browser" hoặc đặt CHROME_PATH.');
}

let browserPromise = null;
let idleTimer = null;

async function getBrowser() {
  clearTimeout(idleTimer);
  if (!browserPromise) {
    const executablePath = findChrome();
    browserPromise = puppeteer.launch({
      executablePath,
      headless: /headless-shell/i.test(executablePath) ? 'shell' : true,
      args: [
        '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
        '--no-zygote', '--disable-extensions', '--mute-audio', '--no-first-run',
        '--disable-background-networking', '--disable-default-apps', '--disable-sync',
        '--hide-scrollbars', '--font-render-hinting=none',
      ],
    });
    const b = await browserPromise.catch((e) => { browserPromise = null; throw e; });
    b.on('disconnected', () => { browserPromise = null; });
  }
  return browserPromise;
}

function scheduleIdleClose() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    const p = browserPromise; browserPromise = null;
    if (p) (await p.catch(() => null))?.close().catch(() => {});
  }, IDLE_CLOSE_MS);
  idleTimer.unref?.();
}

export async function closeBrowser() {
  clearTimeout(idleTimer);
  const p = browserPromise; browserPromise = null;
  if (p) await (await p.catch(() => null))?.close().catch(() => {});
}

function pngSize(buf) {
  // IHDR: width/height big-endian tại byte 16..23
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {string} url link chứng chỉ đã được kiểm tra hợp lệ */
export async function renderCertificate(url, { timeoutMs = 60000 } = {}) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(1000, deadline - Date.now());
  try {
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      let host = '';
      try { host = new URL(req.url()).hostname; } catch {}
      if (BLOCKED_HOSTS.some((h) => host === h || host.endsWith('.' + h))) req.abort().catch(() => {});
      else req.continue().catch(() => {});
    });

    // API credential của Accredible trả lỗi (404/410…) -> báo ngay, không chờ hết timeout
    let apiFailed = false;
    page.on('response', (r) => {
      if (/\/v1\/recipient\/credentials\/[0-9a-f-]{36}\?/.test(r.url()) && r.status() >= 400) apiFailed = true;
    });

    await page.setViewport({ width: 1280, height: 1400, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: left() });

    // Chờ chứng chỉ (khung trong tabpanel) và ảnh nền tải xong
    const notFound = () => new RenderError('NOT_FOUND', 'Không tìm thấy chứng chỉ ở link này (link sai, hết hạn hoặc đã bị thu hồi).');
    const readyTimeout = Date.now() + Math.min(left(), 45000);
    for (;;) {
      if (apiFailed) throw notFound();
      const ready = await page.evaluate(() => {
        const inner = document.querySelector('[role=tabpanel] .certificate.a4 .certificate-inner');
        const bg = inner?.querySelector('.certificate-bg img');
        return !!(bg && bg.complete && bg.naturalWidth > 0);
      }).catch(() => false);
      if (ready) break;
      if (Date.now() > readyTimeout) throw notFound();
      await sleep(300);
    }

    // Cô lập khung chứng chỉ, đưa lên góc trên-trái, bỏ thu nhỏ
    await page.evaluate(({ W, H }) => {
      const wrap = document.querySelector('[role=tabpanel] .certificate.a4');
      document.body.appendChild(wrap);
      for (const c of [...document.body.children]) {
        if (c !== wrap && !['SCRIPT', 'STYLE', 'LINK'].includes(c.tagName)) c.style.setProperty('display', 'none', 'important');
      }
      document.documentElement.style.cssText = 'margin:0;background:#fff;overflow:hidden';
      document.body.style.cssText = 'margin:0;padding:0;background:#fff;overflow:hidden';
      wrap.style.cssText = `position:fixed;top:0;left:0;width:${W}px;height:${H}px;margin:0;padding:0;box-shadow:none;z-index:2147483647;background:#fff;overflow:hidden;transform:none`;
    }, { W: CERT_W, H: CERT_H });

    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.evaluate(() => Promise.all([...document.images].map((i) => (i.decode ? i.decode().catch(() => 0) : 0))));

    // Đổi sang viewport độ phân giải cao. Angular sẽ tính lại scale khi resize,
    // nên PHẢI reset transform SAU bước này (nếu không ảnh ra trắng).
    // Dùng một CDP session cho cả đổi viewport lẫn chụp: page.screenshot() làm tròn clip -> lệch 1px,
    // còn Emulation trong session khác không áp dụng cho lệnh chụp của session này.
    const cdp = await page.createCDPSession();
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: Math.ceil(CERT_W), height: Math.ceil(OUT_H / DSF), deviceScaleFactor: DSF, mobile: false });
    await sleep(500);
    const ok = await page.evaluate(() => {
      const wrap = document.body.querySelector(':scope > .certificate.a4');
      const inner = wrap?.querySelector('.certificate-inner');
      if (!inner) return false;
      inner.style.setProperty('transform', 'none', 'important');
      inner.style.position = 'absolute'; inner.style.top = '0'; inner.style.left = '0';
      const r = inner.getBoundingClientRect();
      return r.width > 700 && r.height > 1000;
    });
    if (!ok) throw new RenderError('LAYOUT', 'Không dựng được khung chứng chỉ (bố cục trang có thể đã thay đổi).');
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await sleep(300);

    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: 0, y: 0, width: OUT_W / DSF, height: OUT_H / DSF, scale: 1 },
      captureBeyondViewport: false,
    });
    await cdp.detach().catch(() => {});
    const buf = Buffer.from(data, 'base64');
    const { w, h } = pngSize(buf);
    if (w !== OUT_W || h !== OUT_H) throw new RenderError('SIZE', `Ảnh ra sai kích thước (${w}x${h}).`);
    return buf;
  } finally {
    await page.close().catch(() => {});
    scheduleIdleClose();
  }
}
