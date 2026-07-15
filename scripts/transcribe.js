#!/usr/bin/env node
/**
 * Async Soniox transcription for the AI-2040 voiceover audio.
 *
 * Flow:
 *   POST /v1/files                          (multipart upload local audio)
 *   POST /v1/transcriptions                 (model: stt-async-v4, file_id)
 *   GET  /v1/transcriptions/{id}            (poll until status=completed)
 *   GET  /v1/transcriptions/{id}/transcript (final text + tokens with timings)
 *   DELETE file + transcription afterwards  (cleanup)
 *
 * Usage: node scripts/transcribe.js <path-to-audio> <output-json>
 * Reads SONIOX_API_KEY from project .env.
 */

const fs = require('fs');
const path = require('path');

// Minimal .env loader (no dotenv dependency in this folder)
const envPath = path.join(__dirname, '..', '.env');
for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

const API_BASE = 'https://api.soniox.com';
const MODEL = 'stt-async-v4';
const POLL_INTERVAL_MS = 5000;
const MAX_WAIT_MS = 45 * 60 * 1000; // 45 min for a 64-min file

function getApiKey() {
  const key = process.env.SONIOX_API_KEY;
  if (!key) throw new Error('SONIOX_API_KEY not set in .env');
  return key;
}

async function apiFetch(endpoint, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(`${API_BASE}${endpoint}`, {
    method,
    headers: { Authorization: `Bearer ${getApiKey()}`, ...headers },
    body,
  });
  if (!res.ok) {
    const msg = await res.text();
    throw new Error(`Soniox HTTP ${res.status} ${res.statusText} @ ${method} ${endpoint}: ${msg}`);
  }
  if (method === 'DELETE') return null;
  return res.json();
}

async function uploadFile(audioPath) {
  const form = new FormData();
  const buf = fs.readFileSync(audioPath);
  form.append('file', new Blob([buf]), path.basename(audioPath));
  console.error(`[${new Date().toISOString()}] uploading ${(buf.length / 1e6).toFixed(1)}MB...`);
  const res = await apiFetch('/v1/files', { method: 'POST', body: form });
  console.error(`[${new Date().toISOString()}] uploaded, file_id=${res.id}`);
  return res.id;
}

async function createTranscription(fileId, lang) {
  const res = await apiFetch('/v1/transcriptions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      file_id: fileId,
      language_hints: [lang || 'en'],
    }),
  });
  console.error(`[${new Date().toISOString()}] transcription started, id=${res.id}`);
  return res.id;
}

async function waitUntilCompleted(transcriptionId) {
  const start = Date.now();
  while (true) {
    const res = await apiFetch(`/v1/transcriptions/${transcriptionId}`);
    if (res.status === 'completed') return res;
    if (res.status === 'error') {
      throw new Error(`Soniox transcription error: ${res.error_message || 'unknown'}`);
    }
    if (Date.now() - start > MAX_WAIT_MS) {
      throw new Error(`Timed out after ${MAX_WAIT_MS}ms`);
    }
    console.error(`[${new Date().toISOString()}] status=${res.status}, waiting...`);
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

async function safeDelete(endpoint) {
  try { await apiFetch(endpoint, { method: 'DELETE' }); } catch (_) { /* ignore */ }
}

async function main() {
  const [audioPath, outPath, lang] = process.argv.slice(2);
  if (!audioPath || !outPath) {
    console.error('Usage: node scripts/transcribe.js <audio> <out.json> [lang]');
    process.exit(2);
  }
  let fileId = null;
  let transcriptionId = null;
  try {
    fileId = await uploadFile(audioPath);
    transcriptionId = await createTranscription(fileId, lang);
    await waitUntilCompleted(transcriptionId);
    const result = await apiFetch(`/v1/transcriptions/${transcriptionId}/transcript`);
    fs.writeFileSync(outPath, JSON.stringify(result, null, 2));
    console.error(`[${new Date().toISOString()}] done. text length: ${(result.text || '').length} chars -> ${outPath}`);
  } finally {
    if (transcriptionId) await safeDelete(`/v1/transcriptions/${transcriptionId}`);
    if (fileId) await safeDelete(`/v1/files/${fileId}`);
  }
}

main().catch((err) => { console.error('Error:', err.message || err); process.exit(1); });
