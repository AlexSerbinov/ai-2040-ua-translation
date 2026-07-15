/**
 * Ukrainian runtime translator for the ai-2040.com mirror.
 * Loads /uk-dict.json (exact text-node -> translation), translates the DOM
 * after hydration, keeps translating dynamically rendered content via a
 * MutationObserver + periodic shadow-root sweeps (number-flow web components).
 * Also injects Cyrillic font faces, an attribution banner, and swaps the
 * narration audio to the Ukrainian one when available.
 */
(function () {
  'use strict';

  var DICT = null;
  var translatedValues = null;
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1 };

  // The page is cloaked by an inline <style id="uk-cloak"> in <head>
  // (prevents the English flash). Reveal after the first translation pass.
  function uncloak() {
    var c = document.getElementById('uk-cloak');
    if (c) c.remove();
  }
  setTimeout(uncloak, 4000); // failsafe if the dictionary fetch stalls

  /* ---------- fonts + banner styles ---------- */
  var FONT_META = [
    ['fonts/ptserif-cyrillic-ext-normal-400.woff2', 'normal', 400, 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F'],
    ['fonts/ptserif-cyrillic-normal-400.woff2', 'normal', 400, 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'],
    ['fonts/ptserif-cyrillic-ext-normal-700.woff2', 'normal', 700, 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F'],
    ['fonts/ptserif-cyrillic-normal-700.woff2', 'normal', 700, 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'],
    ['fonts/ptserif-cyrillic-ext-italic-400.woff2', 'italic', 400, 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F'],
    ['fonts/ptserif-cyrillic-italic-400.woff2', 'italic', 400, 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'],
    ['fonts/ptserif-cyrillic-ext-italic-700.woff2', 'italic', 700, 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F'],
    ['fonts/ptserif-cyrillic-italic-700.woff2', 'italic', 700, 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'],
  ];

  function injectStyles() {
    var css = '';
    for (var i = 0; i < FONT_META.length; i++) {
      var m = FONT_META[i];
      ['et-book', 'et-book-roman-old-style'].forEach(function (fam) {
        css += "@font-face{font-family:'" + fam + "';font-style:" + m[1] +
          ';font-weight:' + m[2] + ";src:url('/" + m[0] + "') format('woff2');unicode-range:" + m[3] + ';}\n';
      });
    }
    css += [
      '#uk-banner{position:fixed;top:0;left:0;right:0;z-index:99999;',
      'background:#7b1f1f;color:#f7f3e8;font:13px/1.5 Menlo,Consolas,monospace;',
      'padding:6px 40px 6px 14px;text-align:center;}',
      '#uk-banner a{color:#f7f3e8;text-decoration:underline;}',
      '#uk-banner button{position:absolute;right:8px;top:4px;background:none;border:none;',
      'color:#f7f3e8;font-size:16px;cursor:pointer;line-height:1;}',
      '@media (max-width:640px){',
      '#uk-banner{font-size:11px;padding:4px 32px 4px 8px;}',
      '#uk-banner .uk-contact{display:none;}',
      '}',
      /* floating narration player — below the site header so it never covers it */
      '#uk-player{position:fixed;top:110px;right:16px;z-index:99998;width:330px;',
      'background:#faf6ee;border:1px solid #111;box-shadow:5px 5px 0 #7b1f1f;',
      "font-family:et-book,Palatino,Georgia,serif;color:#111;padding:12px 14px 10px;}",
      '#uk-player .ukp-title{font-variant:small-caps;letter-spacing:.06em;font-size:15px;margin:0 0 8px;}',
      '#uk-player .ukp-row{display:flex;align-items:center;gap:10px;}',
      '#uk-player .ukp-btn{width:42px;height:42px;border-radius:50%;border:none;cursor:pointer;',
      'background:#7b1f1f;color:#f7f3e8;flex:0 0 auto;',
      'display:flex;align-items:center;justify-content:center;padding:0;}',
      '#uk-player .ukp-btn svg{display:block;}',
      '#uk-player .ukp-btn:hover{background:#5d1717;}',
      '#uk-player input[type=range]{flex:1;accent-color:#7b1f1f;height:4px;cursor:pointer;}',
      '#uk-player .ukp-time{font:11px/1 Menlo,Consolas,monospace;color:#444;white-space:nowrap;}',
      '#uk-player .ukp-speeds{display:flex;gap:4px;margin-top:9px;}',
      '#uk-player .ukp-speeds button{flex:1;border:1px solid #7b1f1f;background:transparent;',
      "color:#7b1f1f;font:11px/1 Menlo,Consolas,monospace;padding:4px 0;cursor:pointer;}",
      '#uk-player .ukp-speeds button.on{background:#7b1f1f;color:#f7f3e8;}',
      '#uk-player .ukp-close{position:absolute;top:4px;right:8px;border:none;background:none;',
      'font-size:15px;color:#7b1f1f;cursor:pointer;line-height:1;}',
    ].join('');
    var st = document.createElement('style');
    st.textContent = css;
    document.head.appendChild(st);
  }

  function injectBanner() {
    try { if (sessionStorage.getItem('uk-banner-dismissed')) return; } catch (e) {}
    if (document.getElementById('uk-banner')) return;
    var b = document.createElement('div');
    b.id = 'uk-banner';
    b.innerHTML = '<b>AI 2040 · UA</b> — неофіційний український переклад. ' +
      'Оригінал: <a href="https://ai-2040.com" target="_blank" rel="noopener">ai-2040.com</a> · ' +
      '<a href="https://ai-2040.com/AI-2040.pdf" target="_blank" rel="noopener">PDF (EN)</a>' +
      '<span class="uk-contact"> · Контакт: <a href="mailto:alex.serbinov.dci@gmail.com">alex.serbinov.dci@gmail.com</a></span>' +
      '<button aria-label="Закрити">×</button>';
    b.querySelector('button').addEventListener('click', function () {
      try { sessionStorage.setItem('uk-banner-dismissed', '1'); } catch (e) {}
      b.remove();
      document.body.style.paddingTop = '';
    });
    document.body.appendChild(b);
    // push content down so the fixed banner never covers the site header
    document.body.style.paddingTop = b.offsetHeight + 'px';
  }

  /* ---------- translation core ---------- */
  function translateTextNode(n) {
    var t = n.data;
    if (!t || !t.trim()) return;
    if (translatedValues.has(t)) return; // already Ukrainian
    var uk = DICT[t];
    if (uk === undefined) {
      var trimmed = t.trim();
      uk = DICT[trimmed];
      if (uk !== undefined) {
        var lead = t.match(/^\s*/)[0];
        var trail = t.match(/\s*$/)[0];
        if (lead && !/^\s/.test(uk)) uk = lead + uk;
        if (trail && !/\s$/.test(uk)) uk = uk + trail;
      }
    }
    if (uk !== undefined && uk !== t) n.data = uk;
  }

  function walk(root) {
    if (!root) return;
    var doc = root.ownerDocument || document;
    var w = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var n;
    while ((n = w.nextNode())) {
      var el = n.parentElement, skip = false;
      while (el) {
        if (SKIP[el.tagName]) { skip = true; break; }
        el = el.parentElement;
      }
      if (!skip) translateTextNode(n);
    }
    if (root.querySelectorAll) {
      var els = root.querySelectorAll('*');
      for (var i = 0; i < els.length; i++) {
        if (els[i].shadowRoot) walk(els[i].shadowRoot);
      }
    }
  }

  /* ---------- narration player (speed control) ---------- */
  var ukAudio = null; // survives React re-renders (audio needs no DOM)
  var ukPlayerOpen = false; // opened via the site's own headphones button

  function fmtTime(s) {
    if (!isFinite(s)) return '--:--';
    s = Math.floor(s);
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    var mm = (m < 10 && h ? '0' : '') + m, ss = (sec < 10 ? '0' : '') + sec;
    return (h ? h + ':' : '') + mm + ':' + ss;
  }

  function getAudio() {
    if (ukAudio) return ukAudio;
    ukAudio = new Audio('/audio/narration-uk.mp3');
    ukAudio.preload = 'metadata';
    try {
      var pos = parseFloat(localStorage.getItem('uk-player-pos') || '0');
      var rate = parseFloat(localStorage.getItem('uk-player-rate') || '1');
      if (pos > 5) ukAudio.currentTime = pos;
      ukAudio.playbackRate = rate;
    } catch (e) {}
    setInterval(function () {
      if (!ukAudio.paused) {
        try { localStorage.setItem('uk-player-pos', String(ukAudio.currentTime)); } catch (e) {}
      }
    }, 5000);
    return ukAudio;
  }

  function injectPlayer() {
    if (!ukPlayerOpen) return;
    if (document.getElementById('uk-player')) return;
    var a = getAudio();

    var SVG_PLAY = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
    var SVG_PAUSE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>';

    var box = document.createElement('div');
    box.id = 'uk-player';
    box.innerHTML =
      '<button class="ukp-close" aria-label="Згорнути">–</button>' +
      '<div class="ukp-title">Озвучка українською · 82 хв</div>' +
      '<div class="ukp-row">' +
        '<button class="ukp-btn" aria-label="Відтворити/пауза"></button>' +
        '<input type="range" min="0" max="100" step="0.1" value="0" aria-label="Перемотка">' +
        '<span class="ukp-time">--:-- / --:--</span>' +
      '</div>' +
      '<div class="ukp-speeds"></div>';

    var playBtn = box.querySelector('.ukp-btn');
    var range = box.querySelector('input');
    var time = box.querySelector('.ukp-time');
    var speeds = box.querySelector('.ukp-speeds');

    function syncPlayBtn() { playBtn.innerHTML = a.paused ? SVG_PLAY : SVG_PAUSE; }
    playBtn.addEventListener('click', function () { a.paused ? a.play() : a.pause(); });
    a.addEventListener('play', syncPlayBtn);
    a.addEventListener('pause', syncPlayBtn);
    syncPlayBtn();

    var seeking = false;
    range.addEventListener('input', function () {
      seeking = true;
      // live preview of the target time while dragging
      if (isFinite(a.duration)) {
        time.textContent = fmtTime(a.duration * range.value / 100) + ' / ' + fmtTime(a.duration);
      }
    });
    range.addEventListener('change', function () {
      if (isFinite(a.duration)) a.currentTime = a.duration * range.value / 100;
      seeking = false;
    });
    function tick() {
      if (!document.body.contains(box)) return;
      if (!seeking && isFinite(a.duration) && a.duration > 0) {
        range.value = String(a.currentTime / a.duration * 100);
        time.textContent = fmtTime(a.currentTime) + ' / ' + fmtTime(a.duration);
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);

    [1, 1.25, 1.5, 1.75, 2].forEach(function (r) {
      var btn = document.createElement('button');
      btn.textContent = r + '×';
      if (Math.abs(a.playbackRate - r) < 0.01) btn.className = 'on';
      btn.addEventListener('click', function () {
        a.playbackRate = r;
        try { localStorage.setItem('uk-player-rate', String(r)); } catch (e) {}
        speeds.querySelectorAll('button').forEach(function (x) { x.className = ''; });
        btn.className = 'on';
      });
      speeds.appendChild(btn);
    });

    box.querySelector('.ukp-close').addEventListener('click', function () {
      ukPlayerOpen = false; box.remove();
    });

    document.body.appendChild(box);
  }

  // Hijack the site's own headphones button: it toggles OUR player
  // (no duplicate controls; the original English player never opens).
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest &&
      e.target.closest('button[aria-label="Listen to narration"]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    ukPlayerOpen = !ukPlayerOpen;
    var box = document.getElementById('uk-player');
    if (box) box.remove();
    injectPlayer();
  }, true);

  /* ---------- audio swap ---------- */
  function swapAudio() {
    fetch('/audio/narration-uk.mp3', { method: 'HEAD' }).then(function (r) {
      if (!r.ok) return;
      var patch = function () {
        document.querySelectorAll('audio, audio source').forEach(function (el) {
          var src = el.getAttribute('src') || '';
          if (src.indexOf('ai-2040-vo-edited') !== -1) {
            el.setAttribute('src', '/audio/narration-uk.mp3');
            if (el.tagName === 'AUDIO') el.load();
            else if (el.parentElement && el.parentElement.tagName === 'AUDIO') el.parentElement.load();
          }
        });
      };
      patch();
      setInterval(patch, 3000); // player mounts lazily
    }).catch(function () {});
  }

  /* ---------- boot ---------- */
  fetch('/uk-dict.json').then(function (r) { return r.json(); }).then(function (d) {
    DICT = d;
    translatedValues = new Set();
    Object.keys(d).forEach(function (k) { if (d[k]) translatedValues.add(d[k]); });

    injectStyles();
    document.documentElement.lang = 'uk';
    document.title = 'AI 2040 · UA';

    var boot = function () {
      walk(document.body);
      uncloak(); // first translation pass done — reveal the page
      injectBanner();
      injectPlayer();
      swapAudio();

      var mo = new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var m = muts[i];
          if (m.type === 'characterData') translateTextNode(m.target);
          for (var j = 0; j < m.addedNodes.length; j++) {
            var node = m.addedNodes[j];
            if (node.nodeType === 3) translateTextNode(node);
            else if (node.nodeType === 1 && !SKIP[node.tagName]) walk(node);
          }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true, characterData: true });

      // shadow roots are invisible to the observer — sweep them periodically
      var sweeps = 0;
      var iv = setInterval(function () {
        walk(document.body);
        injectBanner(); // React hydration can wipe these — re-add
        injectPlayer();
        if (++sweeps > 20) {
          clearInterval(iv);
          setInterval(function () { walk(document.body); injectBanner(); injectPlayer(); }, 5000);
        }
      }, 1000);
    };

    if (document.readyState === 'complete' || document.readyState === 'interactive') boot();
    else document.addEventListener('DOMContentLoaded', boot);
  });
})();
