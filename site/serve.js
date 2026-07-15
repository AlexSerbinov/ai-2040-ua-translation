#!/usr/bin/env node
/**
 * Static server for the Ukrainian ai-2040.com mirror.
 *  - extensionless routes map to .html files (/about -> about.html)
 *  - anything not mirrored is proxied from the original site
 *    (so deep supplement pages still work, untranslated for now)
 *
 * Usage: node serve.js [port]   (default 8642)
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = parseInt(process.argv[2], 10) || 8642;
const ORIGIN = 'ai-2040.com';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript',
  '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.mp3': 'audio/mpeg', '.pdf': 'application/pdf',
  '.ico': 'image/x-icon', '.txt': 'text/plain',
};

function tryFiles(urlPath) {
  const p = decodeURIComponent(urlPath.split('?')[0]);
  const cands = [];
  if (p === '/') cands.push('index.html');
  else {
    cands.push(p.slice(1));
    if (!path.extname(p)) {
      cands.push(p.slice(1) + '.html');
      cands.push(p.slice(1) + '/index.html');
    }
  }
  for (const c of cands) {
    const full = path.join(ROOT, c);
    if (!full.startsWith(ROOT)) continue;
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  }
  return null;
}

function sendFile(req, res, file) {
  const stat = fs.statSync(file);
  const type = MIME[path.extname(file)] || 'application/octet-stream';
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  if (range) {
    // Range support — required for audio seeking + duration (esp. iOS Safari)
    const start = range[1] ? parseInt(range[1], 10) : 0;
    const end = range[2] ? Math.min(parseInt(range[2], 10), stat.size - 1) : stat.size - 1;
    if (isNaN(start) || start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': type,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': end - start + 1,
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
  });
  fs.createReadStream(file).pipe(res);
}

http.createServer((req, res) => {
  const file = tryFiles(req.url);
  if (file) {
    sendFile(req, res, file);
    return;
  }
  // proxy fallback to the original site
  const preq = https.request({
    hostname: ORIGIN, path: req.url, method: req.method,
    headers: { ...req.headers, host: ORIGIN },
  }, (pres) => {
    res.writeHead(pres.statusCode, pres.headers);
    pres.pipe(res);
  });
  preq.on('error', () => { res.writeHead(502); res.end('proxy error'); });
  req.pipe(preq);
}).listen(PORT, () => console.log(`UA mirror on http://localhost:${PORT} (fallback -> https://${ORIGIN})`));
