#!/usr/bin/env node
/**
 * Build the Ukrainian PDF:
 *   1. Merge work/translations/batch-*.json into an id->uk map.
 *   2. Open the live print page (charts hydrate with real JS).
 *   3. Replace every matching text node with its Ukrainian translation
 *      (matched by exact original text, FIFO for duplicates).
 *   4. Inject PT Serif @font-face (family: et-book, unicode-range Cyrillic)
 *      so Cyrillic glyphs render in a matching old-style serif.
 *   5. Print to PDF with the same settings as the shipped original.
 *
 * Usage: node scripts/build-uk-pdf.js <url> <out.pdf> [--report work/inject-report.json]
 */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROOT = path.join(__dirname, '..');

function buildTranslationQueues() {
  const segments = JSON.parse(fs.readFileSync(path.join(ROOT, 'work/segments-en.json'), 'utf8'));
  const idToUk = {};
  for (const f of fs.readdirSync(path.join(ROOT, 'work/translations')).sort()) {
    if (!f.endsWith('.json')) continue;
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'work/translations', f), 'utf8'));
    Object.assign(idToUk, m);
  }
  // en text -> ordered list of translations (document order)
  const queues = {};
  let missing = 0;
  const nodes = [];
  for (const b of segments) for (const n of b.nodes) nodes.push(n);
  nodes.sort((a, b) => a.id - b.id);
  for (const n of nodes) {
    const uk = idToUk[String(n.id)];
    if (uk === undefined) { missing++; continue; }
    (queues[n.text] = queues[n.text] || []).push(uk);
  }
  return { queues, missing, total: nodes.length };
}

function fontFaceCss() {
  const dir = path.join(ROOT, 'work/fonts');
  const meta = [
    ['ptserif-cyrillic-ext-normal-400.woff2', 'normal', 400, 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F'],
    ['ptserif-cyrillic-normal-400.woff2', 'normal', 400, 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'],
    ['ptserif-cyrillic-ext-normal-700.woff2', 'normal', 700, 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F'],
    ['ptserif-cyrillic-normal-700.woff2', 'normal', 700, 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'],
    ['ptserif-cyrillic-ext-italic-400.woff2', 'italic', 400, 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F'],
    ['ptserif-cyrillic-italic-400.woff2', 'italic', 400, 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'],
    ['ptserif-cyrillic-ext-italic-700.woff2', 'italic', 700, 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F'],
    ['ptserif-cyrillic-italic-700.woff2', 'italic', 700, 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'],
  ];
  let css = '';
  for (const [file, style, weight, range] of meta) {
    const b64 = fs.readFileSync(path.join(dir, file)).toString('base64');
    // Register for every serif family the page uses so Cyrillic always hits PT Serif
    for (const fam of ['et-book', 'et-book-roman-old-style']) {
      css += `@font-face{font-family:'${fam}';font-style:${style};font-weight:${weight};` +
        `src:url(data:font/woff2;base64,${b64}) format('woff2');unicode-range:${range};}\n`;
    }
  }
  return css;
}

async function main() {
  const [url, outPdf] = process.argv.slice(2);
  if (!url || !outPdf) {
    console.error('Usage: node scripts/build-uk-pdf.js <url> <out.pdf>');
    process.exit(2);
  }
  const repIdx = process.argv.indexOf('--report');
  const reportPath = repIdx > -1 ? process.argv[repIdx + 1] : null;

  const { queues, missing, total } = buildTranslationQueues();
  console.error(`[build] translation nodes: ${total}, missing translations: ${missing}`);

  // Overlay dictionary: exact text -> translation, reusable (not FIFO-limited).
  // Fills gaps where the live page splits nodes differently than the snapshot.
  let overlay = {};
  const overlayPath = path.join(ROOT, 'work/extra-translations.json');
  if (fs.existsSync(overlayPath)) {
    overlay = JSON.parse(fs.readFileSync(overlayPath, 'utf8'));
    console.error(`[build] overlay entries: ${Object.keys(overlay).length}`);
  }

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--disable-gpu', '--hide-scrollbars', '--font-render-hinting=none'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    console.error(`[build] loading ${url}`);
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 180000 });
    await page.waitForFunction(
      () => document.body && document.body.innerText.length > 100000,
      { timeout: 180000 },
    );
    await page.waitForFunction(
      () => !/preparing/i.test(document.body.innerText.slice(0, 2000)),
      { timeout: 180000 },
    ).catch(() => console.error('[build] warn: preparing badge still present'));
    await new Promise((r) => setTimeout(r, 8000));

    // Inject Cyrillic font faces before text replacement (fonts start loading)
    await page.addStyleTag({ content: fontFaceCss() });

    const stats = await page.evaluate((queues, overlay) => {
      const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
      // Collect text nodes recursively, descending into shadow roots
      // (number-flow-react and other web components render there).
      const nodes = [];
      function collect(root) {
        const walker = (root.ownerDocument || document).createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const n = walker.currentNode;
          let el = n.parentElement, skip = false;
          while (el) {
            if (SKIP.has(el.tagName)) { skip = true; break; }
            el = el.parentElement;
          }
          if (!skip) nodes.push(n);
        }
        const els = root.querySelectorAll ? root.querySelectorAll('*') : [];
        for (const el of els) if (el.shadowRoot) collect(el.shadowRoot);
      }
      collect(document.body);
      let matched = 0, unmatched = 0;
      const unmatchedSamples = [];
      for (const n of nodes) {
        const t = n.data;
        if (!t || !t.trim()) continue;
        const q = queues[t];
        let uk = null;
        if (q && q.length) {
          uk = q.shift();
        } else if (overlay[t] !== undefined) {
          uk = overlay[t];
        } else if (overlay[t.trim()] !== undefined) {
          uk = overlay[t.trim()];
        }
        if (uk !== null) {
          // restore original edge whitespace if the translation lost it
          const lead = (t.match(/^\s*/) || [''])[0];
          const trail = (t.match(/\s*$/) || [''])[0];
          if (lead && !/^\s/.test(uk)) uk = lead + uk;
          if (trail && !/\s$/.test(uk)) uk = uk + trail;
          n.data = uk;
          matched++;
        } else {
          unmatched++;
          if (/[A-Za-z]{2,}/.test(t)) unmatchedSamples.push(t);
        }
      }
      // Post-fixes: exact-node replacements after main injection
      // (shorter legend label so it fits the fixed-width chart legend).
      const postFix = { 'Людська праця': 'Праця людей' };
      for (const n of nodes) {
        const key = (n.data || '').trim();
        if (postFix[key] !== undefined) {
          n.data = n.data.replace(key, postFix[key]);
        }
      }

      // Remove orphaned apostrophe text nodes left from split contractions
      // (it + ’ + s) once both neighbours became Cyrillic translations.
      for (const n of nodes) {
        if (n.data !== '’' || !n.parentNode) continue;
        const prevTxt = (n.parentNode.previousSibling && n.parentNode.previousSibling.textContent) || '';
        const nextTxt = (n.parentNode.nextSibling && n.parentNode.nextSibling.textContent) || '';
        const around = prevTxt.slice(-20) + nextTxt.slice(0, 20);
        if (/[а-яіїєґА-ЯІЇЄҐ]/.test(around)) n.data = '';
      }
      document.documentElement.lang = 'uk';
      document.title = 'AI 2040: План А';
      return { matched, unmatched, unmatchedSamples: [...new Set(unmatchedSamples)] };
    }, queues, overlay);

    console.error(`[build] matched: ${stats.matched}, unmatched: ${stats.unmatched}`);
    if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(stats, null, 2));

    await page.evaluateHandle('document.fonts.ready');
    await new Promise((r) => setTimeout(r, 4000));

    await page.pdf({
      path: outPdf,
      format: 'letter',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
      timeout: 300000,
    });
    console.error(`[build] wrote ${outPdf} (${fs.statSync(outPdf).size} bytes)`);
  } finally {
    await browser.close();
  }
}

main().catch((e) => { console.error('Error:', e); process.exit(1); });
