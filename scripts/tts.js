#!/usr/bin/env node
/**
 * Synthesize the Ukrainian narration with Soniox TTS (tts-rt-v1).
 *
 * Reads work/transcript-uk.md, synthesizes paragraph by paragraph over the
 * realtime websocket (each paragraph = its own stream for robustness),
 * inserts a short silence between paragraphs, writes a single WAV.
 *
 * Usage:
 *   node scripts/tts.js <transcript.md> <out.wav> [--voice Maya] [--limit N]
 *     --limit N  — only first N paragraphs (for a quick voice test)
 */

const fs = require('fs');
const path = require('path');

const envPath = path.join(__dirname, '..', '.env');
for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

const API_KEY = process.env.SONIOX_TTS_API_KEY || process.env.SONIOX_API_KEY;
if (!API_KEY) { console.error('No SONIOX_API_KEY in .env'); process.exit(1); }

const SAMPLE_RATE = 24000;
const PAUSE_MS = 650; // silence between paragraphs
// Soniox limits: 5000 bytes text per stream AND ~120s audio per stream.
// 2600 bytes ≈ 1370 UA chars ≈ 90-105s speech — safely under both caps.
const MAX_CHUNK_BYTES = 2600;

// Split a paragraph into sentence-boundary chunks under the byte limit.
function chunkParagraph(text) {
  if (Buffer.byteLength(text, 'utf8') <= MAX_CHUNK_BYTES) return [text];
  const sentences = text.match(/[^.!?…]+[.!?…]+["»)\]]?\s*|[^.!?…]+$/g) || [text];
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && Buffer.byteLength(cur + s, 'utf8') > MAX_CHUNK_BYTES) {
      chunks.push(cur.trim());
      cur = s;
    } else {
      cur += s;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

function synthesizeParagraph(text, voice, idx) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('wss://tts-rt.soniox.com/tts-websocket');
    const chunks = [];
    const streamId = `ai2040-${idx}-${process.pid}`;
    const timer = setTimeout(() => { ws.close(); reject(new Error(`timeout para ${idx}`)); }, 180000);

    ws.onopen = () => {
      ws.send(JSON.stringify({
        api_key: API_KEY,
        stream_id: streamId,
        model: 'tts-rt-v1',
        voice,
        language: 'uk',
        audio_format: 'pcm_s16le',
        sample_rate: SAMPLE_RATE,
      }));
      ws.send(JSON.stringify({ text, text_end: false, stream_id: streamId }));
      ws.send(JSON.stringify({ text: '', text_end: true, stream_id: streamId }));
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data.toString()); } catch { return; }
      if (msg.error_code || msg.error_message) {
        clearTimeout(timer);
        ws.close();
        reject(new Error(`Soniox TTS: ${msg.error_code} ${msg.error_message}`));
        return;
      }
      if (msg.audio) chunks.push(Buffer.from(msg.audio, 'base64'));
      if (msg.finished || msg.audio_end || msg.text_end_ack) {
        clearTimeout(timer);
        ws.close();
        resolve(Buffer.concat(chunks));
      }
    };
    ws.onclose = () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks)); // server closes after final audio
    };
    ws.onerror = (e) => {
      clearTimeout(timer);
      reject(new Error(`ws error para ${idx}: ${e.message || e}`));
    };
  });
}

function wavHeader(dataLen) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + dataLen, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22); h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(SAMPLE_RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(dataLen, 40);
  return h;
}

async function main() {
  const [inFile, outWav] = process.argv.slice(2);
  if (!inFile || !outWav) {
    console.error('Usage: node scripts/tts.js <transcript.md> <out.wav> [--voice Maya] [--limit N]');
    process.exit(2);
  }
  const vIdx = process.argv.indexOf('--voice');
  const voice = vIdx > -1 ? process.argv[vIdx + 1] : 'Maya';
  const lIdx = process.argv.indexOf('--limit');
  const limit = lIdx > -1 ? parseInt(process.argv[lIdx + 1], 10) : Infinity;

  let paras = fs.readFileSync(inFile, 'utf8').split('\n\n').map((p) => p.trim()).filter(Boolean);
  if (paras.length > limit) paras = paras.slice(0, limit);
  console.error(`[tts] paragraphs: ${paras.length}, voice: ${voice}`);

  const silence = Buffer.alloc(Math.round(SAMPLE_RATE * 2 * PAUSE_MS / 1000));
  const partsDir = path.join(path.dirname(outWav), 'tts-parts');
  fs.mkdirSync(partsDir, { recursive: true });

  const parts = [];
  for (let i = 0; i < paras.length; i++) {
    const partFile = path.join(partsDir, `para-${String(i).padStart(3, '0')}.pcm`);
    if (fs.existsSync(partFile) && fs.statSync(partFile).size > 0) {
      parts.push(fs.readFileSync(partFile), silence);
      console.error(`[tts] para ${i + 1}/${paras.length}: cached`);
      continue;
    }
    const t0 = Date.now();
    const chunks = chunkParagraph(paras[i]);
    const pcms = [];
    for (let c = 0; c < chunks.length; c++) {
      let pcm = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          pcm = await synthesizeParagraph(chunks[c], voice, `${i}-${c}`);
          // guard against silently truncated synthesis (ws closed early or
          // the ~120s per-stream cap): UA speech is ~13-18 chars/sec, so
          // audio shorter than chars/22 sec means the chunk was cut off.
          const sec = pcm.length / (SAMPLE_RATE * 2);
          const minSec = chunks[c].length / 22;
          if (sec < minSec) throw new Error(`truncated: ${sec.toFixed(1)}s for ${chunks[c].length} chars (min ${minSec.toFixed(1)}s)`);
          break;
        } catch (e) {
          pcm = null;
          console.error(`[tts] para ${i} chunk ${c} attempt ${attempt} failed: ${e.message}`);
          if (attempt === 3) throw e;
          await new Promise((r) => setTimeout(r, 2000 * attempt));
        }
      }
      if (!pcm || !pcm.length) throw new Error(`para ${i} chunk ${c}: empty audio`);
      pcms.push(pcm);
    }
    const pcm = Buffer.concat(pcms);
    fs.writeFileSync(partFile, pcm);
    parts.push(pcm, silence);
    const sec = pcm.length / (SAMPLE_RATE * 2);
    console.error(`[tts] para ${i + 1}/${paras.length} (${chunks.length} chunk(s)): ${sec.toFixed(1)}s audio in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
  const data = Buffer.concat(parts);
  fs.writeFileSync(outWav, Buffer.concat([wavHeader(data.length), data]));
  const totalSec = data.length / (SAMPLE_RATE * 2);
  console.error(`[tts] wrote ${outWav}: ${(totalSec / 60).toFixed(1)} min`);
}

main().catch((e) => { console.error('Error:', e.message || e); process.exit(1); });
