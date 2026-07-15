#!/usr/bin/env node
/**
 * Extract all translatable text nodes from the snapshot HTML, grouped by
 * their closest block-level ancestor so translators see whole sentences.
 *
 * Output JSON: [{ block: n, tag: 'p', nodes: [{ id, text }] }]
 *   id   — global sequential text-node index (document order)
 *   text — raw text node content (trimmed check, original preserved)
 *
 * Usage: node scripts/extract-texts.js work/print-page/index.html work/segments-en.json
 */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

async function main() {
  const [htmlPath, outPath] = process.argv.slice(2);
  if (!htmlPath || !outPath) {
    console.error('Usage: node scripts/extract-texts.js <index.html> <out.json>');
    process.exit(2);
  }
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.goto('file://' + path.resolve(htmlPath), { waitUntil: 'load', timeout: 120000 });

    const blocks = await page.evaluate(() => {
      const BLOCK_TAGS = new Set([
        'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TD', 'TH', 'CAPTION',
        'FIGCAPTION', 'BLOCKQUOTE', 'DT', 'DD', 'SUMMARY', 'ASIDE', 'SECTION',
        'DIV', 'ARTICLE', 'BODY', 'TABLE', 'UL', 'OL', 'TR', 'THEAD', 'TBODY',
      ]);
      const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

      function blockAncestor(node) {
        let el = node.parentElement;
        while (el) {
          if (BLOCK_TAGS.has(el.tagName)) return el;
          el = el.parentElement;
        }
        return document.body;
      }

      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
          let el = n.parentElement;
          while (el) {
            if (SKIP_TAGS.has(el.tagName)) return NodeFilter.FILTER_REJECT;
            el = el.parentElement;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });

      const blockMap = new Map(); // element -> {tag, nodes: []}
      const order = [];
      let id = 0;
      while (walker.nextNode()) {
        const n = walker.currentNode;
        const t = n.data;
        const curId = id++;
        if (!t || !t.trim()) continue;
        const anc = blockAncestor(n);
        if (!blockMap.has(anc)) {
          blockMap.set(anc, { tag: anc.tagName.toLowerCase(), cls: anc.className && String(anc.className).slice(0, 60) || '', nodes: [] });
          order.push(anc);
        }
        blockMap.get(anc).nodes.push({ id: curId, text: t });
      }
      return order.map((el, i) => ({ block: i, ...blockMap.get(el) }));
    });

    fs.writeFileSync(outPath, JSON.stringify(blocks, null, 1));
    const nNodes = blocks.reduce((a, b) => a + b.nodes.length, 0);
    const nChars = blocks.reduce((a, b) => a + b.nodes.reduce((x, y) => x + y.text.length, 0), 0);
    console.error(`[extract] blocks: ${blocks.length}, text nodes: ${nNodes}, chars: ${nChars}`);
  } finally {
    await browser.close();
  }
}

main().catch((e) => { console.error('Error:', e); process.exit(1); });
