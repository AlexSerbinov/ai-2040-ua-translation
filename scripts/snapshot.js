#!/usr/bin/env node
/**
 * Snapshot the fully hydrated /print page into a self-contained local copy:
 *   work/print-page/index.html  — serialized DOM (charts are inline SVG)
 *   work/print-page/assets/     — CSS, fonts, images with rewritten URLs
 *
 * After this, translation + printing work fully offline.
 *
 * Usage: node scripts/snapshot.js <url> <out-dir>
 */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ORIGIN = 'https://ai-2040.com';

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return buf;
}

function assetName(url) {
  const u = new URL(url, ORIGIN);
  const base = path.basename(u.pathname) || 'asset';
  // prefix with a short hash of the path to avoid collisions
  const hash = require('crypto').createHash('md5').update(u.pathname).digest('hex').slice(0, 8);
  return `${hash}-${base}`;
}

async function main() {
  const [url, outDir] = process.argv.slice(2);
  if (!url || !outDir) {
    console.error('Usage: node scripts/snapshot.js <url> <out-dir>');
    process.exit(2);
  }
  fs.mkdirSync(path.join(outDir, 'assets'), { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    console.error(`[snapshot] loading ${url}`);
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 180000 });
    await page.waitForFunction(
      () => document.body && document.body.innerText.length > 100000,
      { timeout: 180000 },
    );
    await page.waitForFunction(
      () => !/preparing/i.test(document.body.innerText.slice(0, 2000)),
      { timeout: 180000 },
    ).catch(() => console.error('[snapshot] warn: preparing badge still present'));
    await new Promise((r) => setTimeout(r, 8000));

    // Remove scripts (page is fully hydrated; keep it static from here on)
    // and collect referenced assets.
    const { html, cssUrls, imgUrls } = await page.evaluate(() => {
      document.querySelectorAll('script').forEach((s) => s.remove());
      const cssUrls = [...document.querySelectorAll('link[rel="stylesheet"]')]
        .map((l) => l.href);
      const imgUrls = [...document.querySelectorAll('img')]
        .map((i) => i.src)
        .filter((s) => s && !s.startsWith('data:'));
      return {
        html: '<!DOCTYPE html>\n' + document.documentElement.outerHTML,
        cssUrls: [...new Set(cssUrls)],
        imgUrls: [...new Set(imgUrls)],
      };
    });

    let outHtml = html;

    // Download CSS, rewrite font/asset urls inside CSS, save locally
    for (const cssUrl of cssUrls) {
      const cssName = assetName(cssUrl);
      const res = await fetch(cssUrl);
      let css = await res.text();

      // find url(...) refs (fonts etc.)
      const refs = [...css.matchAll(/url\(([^)]+)\)/g)]
        .map((m) => m[1].replace(/["']/g, ''))
        .filter((u) => !u.startsWith('data:'));
      for (const ref of [...new Set(refs)]) {
        const abs = new URL(ref, cssUrl).href;
        const name = assetName(abs);
        try {
          await download(abs, path.join(outDir, 'assets', name));
          css = css.split(ref).join(name);
          console.error(`[snapshot] font/asset: ${name}`);
        } catch (e) {
          console.error(`[snapshot] skip ${abs}: ${e.message}`);
        }
      }
      fs.writeFileSync(path.join(outDir, 'assets', cssName), css);
      outHtml = outHtml.split(cssUrl).join(`assets/${cssName}`);
      // also handle relative href forms
      const rel = cssUrl.replace(ORIGIN, '');
      outHtml = outHtml.split(`"${rel}"`).join(`"assets/${cssName}"`);
      console.error(`[snapshot] css: ${cssName}`);
    }

    // Download images referenced by <img>
    for (const imgUrl of imgUrls) {
      const name = assetName(imgUrl);
      try {
        await download(imgUrl, path.join(outDir, 'assets', name));
        outHtml = outHtml.split(imgUrl).join(`assets/${name}`);
        const rel = imgUrl.replace(ORIGIN, '');
        outHtml = outHtml.split(`"${rel}"`).join(`"assets/${name}"`);
        console.error(`[snapshot] img: ${name}`);
      } catch (e) {
        console.error(`[snapshot] skip ${imgUrl}: ${e.message}`);
      }
    }

    fs.writeFileSync(path.join(outDir, 'index.html'), outHtml);
    console.error(`[snapshot] wrote ${path.join(outDir, 'index.html')} (${outHtml.length} bytes)`);
  } finally {
    await browser.close();
  }
}

main().catch((e) => { console.error('Error:', e); process.exit(1); });
