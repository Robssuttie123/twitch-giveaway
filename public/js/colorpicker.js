/*
 * ColorPicker: a small, self-contained colour picker (no libraries, no <input type=color>).
 *   ColorPicker.open(anchorElement, '#a64ff0', (hex) => { ... });   // called while dragging
 *   ColorPicker.close();
 * Pointer + keyboard friendly; shows as a bottom sheet on narrow screens.
 */
(function () {
  'use strict';

  const QUICK = [
    '#ffffff', '#f0f0f0', '#9aa0a6', '#000000',
    '#ffd700', '#ffe14d', '#ff9f43', '#ff4d4f',
    '#ff6ec7', '#a64ff0', '#7c3aed', '#8e44ad',
    '#4facfe', '#3b82f6', '#00e5ff', '#00f5a0',
    '#2ecc71', '#7cfc00', '#2c3e50', '#111827'
  ];
  const RECENT_KEY = 'overlayRecentColors';

  let pop = null;          // the popover element (built once)
  let els = {};
  let anchor = null;
  let onChange = null;
  let hsv = { h: 0, s: 0, v: 1 };
  let lastHex = '#ffffff';
  let changed = false;

  // ---------- colour maths ----------
  function hexToHsv(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return { h: h, s: max ? d / max : 0, v: max };
  }
  function hsvToHex(h, s, v) {
    const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; } else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; } else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
    return '#' + [r + m, g + m, b + m].map(function (t) { return Math.round(t * 255).toString(16).padStart(2, '0'); }).join('');
  }
  function normalizeHex(text) {
    let t = String(text || '').trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(t)) t = t.split('').map(function (c) { return c + c; }).join('');
    return /^[0-9a-fA-F]{6}$/.test(t) ? '#' + t.toLowerCase() : null;
  }

  // ---------- recent colours (nice to have: never required) ----------
  function getRecent() {
    try { const a = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(a) ? a.filter(function (c) { return normalizeHex(c); }).slice(0, 8) : []; }
    catch (_) { return []; }
  }
  function pushRecent(hex) {
    try {
      const list = [hex].concat(getRecent().filter(function (c) { return c !== hex; })).slice(0, 8);
      localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch (_) { /* private mode etc. */ }
  }

  // ---------- build the popover once ----------
  function build() {
    pop = document.createElement('div');
    pop.className = 'cp-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Colour picker');
    pop.hidden = true;
    pop.innerHTML =
      '<div class="cp-sv" tabindex="0" role="slider" aria-label="Saturation and brightness" aria-valuetext="">' +
        '<div class="cp-sv-handle"></div></div>' +
      '<input class="cp-hue" type="range" min="0" max="360" step="1" aria-label="Hue">' +
      '<div class="cp-row">' +
        '<span class="cp-preview"></span>' +
        '<input class="cp-hex" type="text" spellcheck="false" autocomplete="off" maxlength="7" aria-label="Hex colour">' +
        '<button type="button" class="cp-eye" title="Pick a colour from your screen" aria-label="Pick a colour from your screen" hidden>' +
          '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/></svg>' +
        '</button>' +
      '</div>' +
      '<div class="cp-group"><div class="cp-label">Quick colours</div><div class="cp-swatches cp-quick"></div></div>' +
      '<div class="cp-group cp-recent-group"><div class="cp-label">Recent</div><div class="cp-swatches cp-recent"></div></div>';
    document.body.appendChild(pop);

    els = {
      sv: pop.querySelector('.cp-sv'), svHandle: pop.querySelector('.cp-sv-handle'),
      hue: pop.querySelector('.cp-hue'), preview: pop.querySelector('.cp-preview'),
      hex: pop.querySelector('.cp-hex'), eye: pop.querySelector('.cp-eye'),
      quick: pop.querySelector('.cp-quick'), recent: pop.querySelector('.cp-recent'),
      recentGroup: pop.querySelector('.cp-recent-group')
    };

    fillSwatches(els.quick, QUICK);

    // Saturation / brightness square
    let dragging = false;
    function svFromEvent(e) {
      const r = els.sv.getBoundingClientRect();
      hsv.s = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      hsv.v = 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
      emit();
    }
    els.sv.addEventListener('pointerdown', function (e) {
      dragging = true; els.sv.setPointerCapture(e.pointerId); els.sv.focus({ preventScroll: true }); svFromEvent(e); e.preventDefault();
    });
    els.sv.addEventListener('pointermove', function (e) { if (dragging) svFromEvent(e); });
    els.sv.addEventListener('pointerup', function () { dragging = false; });
    els.sv.addEventListener('pointercancel', function () { dragging = false; });
    els.sv.addEventListener('keydown', function (e) {
      const step = e.shiftKey ? 0.1 : 0.01;
      let used = true;
      if (e.key === 'ArrowLeft') hsv.s = Math.max(0, hsv.s - step);
      else if (e.key === 'ArrowRight') hsv.s = Math.min(1, hsv.s + step);
      else if (e.key === 'ArrowUp') hsv.v = Math.min(1, hsv.v + step);
      else if (e.key === 'ArrowDown') hsv.v = Math.max(0, hsv.v - step);
      else used = false;
      if (used) { e.preventDefault(); emit(); }
    });

    els.hue.addEventListener('input', function () { hsv.h = Number(els.hue.value); emit(); });

    els.hex.addEventListener('input', function () {
      const hex = normalizeHex(els.hex.value);
      if (hex) { hsv = hexToHsv(hex); emit(true); }
    });
    els.hex.addEventListener('blur', function () { els.hex.value = lastHex; });
    els.hex.addEventListener('keydown', function (e) { if (e.key === 'Enter') { els.hex.blur(); close(); } });

    if ('EyeDropper' in window) {
      els.eye.hidden = false;
      els.eye.addEventListener('click', function () {
        new window.EyeDropper().open().then(function (res) {
          const hex = normalizeHex(res.sRGBHex);
          if (hex) { hsv = hexToHsv(hex); emit(); }
        }).catch(function () { /* cancelled */ });
      });
    }

    pop.addEventListener('click', function (e) {
      const sw = e.target.closest('.cp-sw');
      if (sw) { hsv = hexToHsv(sw.dataset.color); emit(); }
    });

    document.addEventListener('pointerdown', function (e) {
      if (pop.hidden) return;
      if (pop.contains(e.target) || (anchor && anchor.contains(e.target))) return;
      close();
    }, true);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !pop.hidden) { e.stopPropagation(); close(true); } }, true);
    window.addEventListener('resize', function () { if (!pop.hidden) place(); });
    window.addEventListener('scroll', function () { if (!pop.hidden) place(); }, true);
  }

  function fillSwatches(container, colors) {
    container.innerHTML = '';
    colors.forEach(function (c) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'cp-sw'; b.dataset.color = c; b.style.background = c;
      b.title = c; b.setAttribute('aria-label', 'Use ' + c);
      container.appendChild(b);
    });
  }

  // ---------- render + notify ----------
  function render(skipHexField) {
    const hex = hsvToHex(hsv.h, hsv.s, hsv.v);
    lastHex = hex;
    els.sv.style.background =
      'linear-gradient(to top, #000, rgba(0,0,0,0)), linear-gradient(to right, #fff, hsl(' + hsv.h + ', 100%, 50%))';
    els.svHandle.style.left = (hsv.s * 100) + '%';
    els.svHandle.style.top = ((1 - hsv.v) * 100) + '%';
    els.svHandle.style.background = hex;
    els.sv.setAttribute('aria-valuetext', hex);
    els.hue.value = Math.round(hsv.h);
    els.preview.style.background = hex;
    if (!skipHexField) els.hex.value = hex;
    return hex;
  }
  function emit(skipHexField) {
    const hex = render(skipHexField);
    changed = true;
    if (onChange) onChange(hex);
  }

  function place() {
    if (!anchor) return;
    const narrow = window.innerWidth < 560;
    pop.classList.toggle('cp-sheet', narrow);
    if (narrow) { pop.style.left = ''; pop.style.top = ''; return; }
    const a = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth, ph = pop.offsetHeight, gap = 8, margin = 10;
    let left = Math.min(Math.max(margin, a.left), window.innerWidth - pw - margin);
    let top = a.bottom + gap;
    if (top + ph > window.innerHeight - margin) top = Math.max(margin, a.top - ph - gap);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }

  // ---------- public ----------
  function open(anchorEl, hex, cb) {
    if (!pop) build();
    if (anchor === anchorEl && !pop.hidden) { close(true); return; }
    if (!pop.hidden) close();
    anchor = anchorEl;
    onChange = cb;
    changed = false;
    const start = normalizeHex(hex) || '#ffffff';
    hsv = hexToHsv(start);
    const recent = getRecent();
    els.recentGroup.hidden = recent.length === 0;
    fillSwatches(els.recent, recent);
    pop.hidden = false;
    render();
    place();
    anchor.setAttribute('aria-expanded', 'true');
    els.sv.focus({ preventScroll: true });
  }

  function close(refocus) {
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    if (changed) pushRecent(lastHex);
    if (anchor) {
      anchor.setAttribute('aria-expanded', 'false');
      if (refocus) anchor.focus({ preventScroll: true });
    }
    anchor = null;
    onChange = null;
  }

  window.ColorPicker = { open: open, close: close };
})();
