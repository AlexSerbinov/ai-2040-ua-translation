#!/usr/bin/env node
/**
 * Render an ai-2040.com print route (or a local HTML file) in headless Chrome
 * and save it as a paginated PDF — same pipeline the authors used for the
 * shipped PDFs (Chromium print engine).
 *
 * Usage:
 *   node scripts/print-pdf.js <url-or-file> <out.pdf> [--wait-extra ms]
 *
 * Waits for the page's own "preparing" badge to clear (the /print pages show
 * one while charts hydrate) plus network idle before printing.
 */

const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

async function main() {
  const [target, outPdf] = process.argv.slice(2);
  if (!target || !outPdf) {
    console.error('Usage: node scripts/print-pdf.js <url-or-file> <out.pdf>');
    process.exit(2);
  }
  const extraIdx = process.argv.indexOf('--wait-extra');
  const waitExtra = extraIdx > -1 ? parseInt(process.argv[extraIdx + 1], 10) : 3000;

  const url = /^https?:/.test(target)
    ? target
    : 'file://' + path.resolve(target);

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--disable-gpu', '--hide-scrollbars', '--font-render-hinting=none'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    console.error(`[print-pdf] loading ${url}`);
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 180000 });

    // Wait until the document body has substantial content (charts + text hydrated)
    await page.waitForFunction(
      () => document.body && document.body.innerText.length > 10000,
      { timeout: 180000 },
    );

    // Wait for any "preparing" badge/overlay to disappear
    await page.waitForFunction(
      () => !/preparing/i.test(document.body.innerText.slice(0, 2000)),
      { timeout: 180000 },
    ).catch(() => console.error('[print-pdf] warn: preparing badge still present'));

    // Give charts a moment to finish animating/settling
    await new Promise((r) => setTimeout(r, waitExtra));

    const textLen = await page.evaluate(() => document.body.innerText.length);
    console.error(`[print-pdf] body text length: ${textLen}`);

    await page.pdf({
      path: outPdf,
      format: 'letter',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
      timeout: 300000,
    });
    console.error(`[print-pdf] wrote ${outPdf} (${fs.statSync(outPdf).size} bytes)`);
  } finally {
    await browser.close();
  }
}

main().catch((e) => { console.error('Error:', e); process.exit(1); });
