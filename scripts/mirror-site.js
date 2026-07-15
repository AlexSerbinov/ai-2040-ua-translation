#!/usr/bin/env node
/**
 * Mirror ai-2040.com locally by capturing every network response while
 * scrolling through the page (captures lazy-loaded chunks, chart data,
 * images, audio). Saves files under <out-dir> preserving URL paths.
 *
 * Usage: node scripts/mirror-site.js <out-dir> [route ...]
 *   default routes: /  /about
 */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ORIGIN = 'https://ai-2040.com';

function localPath(outDir, urlStr) {
  const u = new URL(urlStr);
  if (u.origin !== ORIGIN) return null; // skip third-party (analytics etc.)
  let p = decodeURIComponent(u.pathname);
  if (p.endsWith('/')) p += 'index.html';
  if (!path.extname(p)) p += '.html';
  return path.join(outDir, p);
}

async function capturePage(browser, route, outDir, saved) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });

  page.on('response', async (res) => {
    try {
      const url = res.url();
      const lp = localPath(outDir, url);
      if (!lp || saved.has(lp)) return;
      const status = res.status();
      if (status < 200 || status >= 300) return;
      const buf = await res.buffer();
      saved.set(lp, buf);
    } catch (_) { /* streamed/failed bodies — ignore */ }
  });

  console.error(`[mirror] loading ${ORIGIN}${route}`);
  await page.goto(`${ORIGIN}${route}`, { waitUntil: 'networkidle2', timeout: 180000 });

  // Scroll through the whole page to trigger lazy loads
  const height = await page.evaluate(() => document.body.scrollHeight);
  const step = 800;
  for (let y = 0; y < height + 2000; y += step) {
    await page.evaluate((yy) => window.scrollTo(0, yy), y);
    await new Promise((r) => setTimeout(r, 120));
    // pick up growing pages
    if (y % 8000 === 0) {
      const h = await page.evaluate(() => document.body.scrollHeight);
      if (h > height) { /* keep going, loop bound already generous */ }
    }
  }
  await new Promise((r) => setTimeout(r, 3000));
  await page.close();
}

async function main() {
  const [outDir, ...routesArg] = process.argv.slice(2);
  if (!outDir) {
    console.error('Usage: node scripts/mirror-site.js <out-dir> [routes...]');
    process.exit(2);
  }
  const routes = routesArg.length ? routesArg : ['/', '/about'];
  const saved = new Map();

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--disable-gpu'],
  });
  try {
    for (const r of routes) {
      await capturePage(browser, r, outDir, saved);
    }
  } finally {
    await browser.close();
  }

  let bytes = 0;
  for (const [lp, buf] of saved) {
    fs.mkdirSync(path.dirname(lp), { recursive: true });
    fs.writeFileSync(lp, buf);
    bytes += buf.length;
  }
  console.error(`[mirror] saved ${saved.size} files, ${(bytes / 1e6).toFixed(1)}MB -> ${outDir}`);
}

main().catch((e) => { console.error('Error:', e); process.exit(1); });
