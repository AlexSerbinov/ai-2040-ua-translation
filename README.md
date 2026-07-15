# AI 2040 · UA — Ukrainian Translation Pipeline

> Повний конвеєр локалізації інтерактивного веб-документа «AI 2040: Plan A» українською —
> сайт, 104-сторінковий PDF і 82-хвилинна озвучка.

An end-to-end localization pipeline that produced the **unofficial Ukrainian translation**
of [AI 2040: Plan A](https://ai-2040.com) by the [AI Futures Project](https://ai-futures.org) —
a fully interactive scrollytelling web document, its typeset PDF, and an AI-voiced narration.

**Live:** [ai-2040-ua.xyz](https://ai-2040-ua.xyz)

## What was built

| Deliverable | Result |
|---|---|
| Translated interactive site | Full mirror with live D3/SVG charts, decision trees and web components translated at runtime — 11,400-entry dictionary, 18 pages incl. all supplements |
| Typeset PDF (Tufte-style) | 104 pages, pixel-faithful to the original 90-page layout, Cyrillic type paired via `unicode-range` |
| Voiced narration | 82 min Ukrainian TTS, verified against the script by round-trip STT (100.3% coverage) |

## Architecture

```mermaid
flowchart LR
  A[Original site] -->|mirror-site.js\nnetwork capture| B[Local mirror]
  A -->|print route| C[snapshot.js]
  C --> D[extract-texts.js\n2,549 text nodes]
  D --> E[LLM translation\nbatched + glossary]
  E --> F[uk-dict.json]
  F --> G[uk-inject.js\nruntime DOM translator]
  B --> G
  E --> H[build-uk-pdf.js\ninject + Chromium print]
  A -->|audio| I[transcribe.js\nSoniox STT]
  I --> J[LLM correction + translation]
  J --> K[tts.js\nSoniox TTS, chunked]
  K -->|round-trip STT verify| J
```

### Key engineering decisions

- **Runtime DOM translation instead of static rewrite.** The site is a hydrated Next.js app
  with charts rendered by JS (including shadow-DOM web components like `number-flow`).
  A static snapshot kills them. Instead, `uk-inject.js` translates text nodes on the live DOM:
  exact-match dictionary + `MutationObserver` + periodic shadow-root sweeps. Charts stay alive.
- **PDF via the site's own print pipeline.** The original PDF turned out to be
  Chromium print-to-PDF of a hidden `/print` route. Reproducing that route with translations
  injected gives a pixel-faithful Ukrainian PDF — same engine, same CSS, same pagination rules.
- **Cyrillic in a Latin-only typeface.** The document is set in ET Book (no Cyrillic).
  PT Serif is grafted in via `@font-face` with Cyrillic `unicode-range` under the *same*
  family name — per-glyph fallback, zero layout rewrites.
- **TTS with self-verification.** Soniox TTS silently caps a stream at ~120 s of audio,
  which truncated long paragraphs. The pipeline chunks text under both byte and duration
  caps, validates every chunk's duration against its text length, then verifies the final
  mix by transcribing it back (STT) and aligning it paragraph-by-paragraph with the script.
- **Serving with HTTP Range.** Seeking and duration detection in the custom audio player
  (variable playback speed 1–2×) require `206 Partial Content` — mandatory on iOS Safari.

## Repo layout

```
scripts/   mirroring, text extraction, PDF build, STT/TTS pipeline
site/      static server (Range + proxy fallback) and runtime translator
docs/      translation guide: glossary and style rules used by all LLM translators
```

Generated content (dictionary, PDF, audio) is intentionally not committed — see the live site.

## Stack

Node.js · puppeteer-core (system Chrome) · Soniox STT/TTS · Claude (batched translation
with a shared glossary) · Caddy (auto-TLS) · vanilla JS injector, zero frontend deps.

## Attribution

The original document © [AI Futures Project](https://ai-futures.org). This is an unofficial
community translation with attribution, linked to the original throughout.
Translation contact: alex.serbinov.dci@gmail.com
