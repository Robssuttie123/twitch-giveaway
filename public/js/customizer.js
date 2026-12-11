/*
 * Dashboard overlay customiser.
 * - keeps the streamer's style in `state` (always run through OverlayStyle.sanitize)
 * - shows a live preview: the real overlay page in an iframe, driven by postMessage
 * - changes go live only when the streamer presses Save (the server re-checks everything)
 */
(function () {
  'use strict';

  const OS = window.OverlayStyle;
  const CP = window.ColorPicker;
  const mount = document.getElementById('styler');
  if (!mount || !OS || !CP) return;

  const cfg = window.__STYLER__ || {};
  let state = OS.sanitize(cfg.style);
  let lastBg = state.bg !== 'none' ? state.bg : 'twitch'; // what "Transparent off" goes back to
  const updaters = [];

  // ---------- tiny DOM helper ----------
  function h(tag, props, kids) {
    const e = document.createElement(tag);
    if (props) Object.keys(props).forEach(function (k) {
      const v = props[k];
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.indexOf('on') === 0) e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else if (v !== false && v != null) e.setAttribute(k, v);
    });
    (kids || []).forEach(function (c) { if (c) e.append(c); });
    return e;
  }

  // ---------- state ----------
  function set(key, value) {
    if (state[key] === value) return;
    state[key] = value;
    afterChange();
  }
  function afterChange() {
    if (state.bg !== 'none') lastBg = state.bg;
    updaters.forEach(function (u) { u(); });
    sendPreview();
    markDirty();
  }

  // ---------- control builders ----------
  function register(rowEl, sync, opts) {
    updaters.push(function () {
      sync();
      if (opts && opts.disabled) rowEl.classList.toggle('off', !!opts.disabled());
      if (opts && opts.hide) rowEl.hidden = !!opts.hide();
    });
  }

  function row(label, control, opts) {
    opts = opts || {};
    const r = h('div', { class: 'st-row' + (opts.stack ? ' stack' : '') + (opts.inline ? ' inline' : '') });
    const l = h('div', {}, [h('div', { class: 'st-label', text: label })]);
    if (opts.hint) l.append(h('div', { class: 'st-hint', text: opts.hint }));
    r.append(l, control);
    return r;
  }

  function slider(key, label, min, max, step, unit, opts) {
    const input = h('input', { type: 'range', class: 'st-range', min: min, max: max, step: step, 'aria-label': label });
    const val = h('span', { class: 'st-val' });
    input.addEventListener('input', function () { set(key, Number(input.value)); });
    const r = row(label, h('div', { class: 'st-ctl' }, [input, val]), opts);
    register(r, function () {
      input.value = state[key];
      input.style.setProperty('--pct', ((state[key] - min) / (max - min) * 100) + '%');
      val.textContent = state[key] + unit;
    }, opts);
    return r;
  }

  function colorField(key, label, opts) {
    const chip = h('span', { class: 'st-chip' });
    const hex = h('span', { class: 'st-hexlabel' });
    const btn = h('button', { type: 'button', class: 'st-color', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': label }, [chip, hex]);
    btn.addEventListener('click', function () {
      CP.open(btn, state[key], function (value) { set(key, value); });
    });
    const r = row(label, btn, opts);
    register(r, function () { chip.style.background = state[key]; hex.textContent = state[key]; }, opts);
    return r;
  }

  function toggle(key, label, opts) {
    const input = h('input', { type: 'checkbox', role: 'switch', 'aria-label': label });
    input.addEventListener('change', function () { set(key, input.checked); });
    const r = row(label, h('label', { class: 'st-switch' }, [input, h('span', { class: 'st-track' })]), opts);
    register(r, function () { input.checked = !!state[key]; }, opts);
    return r;
  }

  function segmented(key, label, items, opts) {
    const group = h('div', { class: 'st-seg', role: 'radiogroup', 'aria-label': label });
    const buttons = items.map(function (it) {
      const b = h('button', { type: 'button', class: 'st-seg-btn', role: 'radio', 'aria-checked': 'false', text: it[1] });
      b.addEventListener('click', function () { set(key, it[0]); });
      b.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const i = items.findIndex(function (x) { return x[0] === state[key]; });
        const n = items[(i + (e.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length];
        set(key, n[0]);
        group.querySelector('[aria-checked="true"]').focus();
      });
      group.append(b);
      return b;
    });
    const r = row(label, group, opts);
    register(r, function () {
      buttons.forEach(function (b, i) { b.setAttribute('aria-checked', String(items[i][0] === state[key])); });
    }, opts);
    return r;
  }

  // ---------- fonts ----------
  function loadFontSamples() {
    // One tiny request: only the letters needed to show each font's own name in that font.
    const fams = OS.FONTS.filter(function (f) { return f.css; }).map(function (f) { return 'family=' + f.css.split(':')[0]; });
    const letters = Array.from(new Set(OS.FONTS.map(function (f) { return f.name; }).join('') + ' ')).join('');
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?' + fams.join('&') + '&display=swap&text=' + encodeURIComponent(letters);
    document.head.appendChild(link);
  }

  function fontGrid() {
    loadFontSamples();
    const grid = h('div', { class: 'st-fonts', role: 'radiogroup', 'aria-label': 'Font' });
    const buttons = OS.FONTS.map(function (f) {
      const b = h('button', { type: 'button', class: 'st-font', role: 'radio', 'aria-checked': 'false', text: f.name });
      b.style.fontFamily = f.stack || ("'" + f.name + "', sans-serif");
      b.addEventListener('click', function () { set('font', f.name); });
      grid.append(b);
      return b;
    });
    const r = h('div', { class: 'st-row stack' }, [h('div', { class: 'st-label', text: 'Font' }), grid]);
    register(r, function () {
      buttons.forEach(function (b, i) { b.setAttribute('aria-checked', String(OS.FONTS[i].name === state.font)); });
    });
    return r;
  }

  // ---------- background ----------
  function backgroundPanel(panel) {
    // Transparent on/off. Picking a gradient switches transparent off; switching it on removes the gradient.
    const tInput = h('input', { type: 'checkbox', role: 'switch', 'aria-label': 'Transparent background' });
    tInput.addEventListener('change', function () { set('bg', tInput.checked ? 'none' : (lastBg || 'twitch')); });
    const tRow = row('Transparent', h('label', { class: 'st-switch' }, [tInput, h('span', { class: 'st-track' })]),
      { hint: 'See-through, so your game or camera shows behind the names.' });
    register(tRow, function () { tInput.checked = state.bg === 'none'; });
    panel.append(tRow);

    const grid = h('div', { class: 'st-presets', role: 'radiogroup', 'aria-label': 'Background gradient' });
    const tiles = OS.BG_PRESETS.concat([{ id: 'custom', name: 'Custom' }]).map(function (p) {
      const swatch = h('span', { class: 'st-swatch' });
      if (p.id === 'custom') {
        swatch.innerHTML = '<svg class="st-pen" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
      } else {
        swatch.style.background = OS.backgroundCss({ bg: p.id });
      }
      const b = h('button', { type: 'button', class: 'st-preset', role: 'radio', 'aria-checked': 'false', 'aria-label': p.name }, [swatch, h('span', { class: 'st-pname', text: p.name })]);
      b.addEventListener('click', function () { set('bg', p.id); });
      grid.append(b);
      return { id: p.id, el: b, swatch: swatch };
    });
    const gRow = h('div', { class: 'st-row stack' }, [h('div', { class: 'st-label', text: 'Gradient' }), grid]);
    register(gRow, function () {
      tiles.forEach(function (t) {
        t.el.setAttribute('aria-checked', String(state.bg === t.id));
        if (t.id === 'custom') t.swatch.style.background = OS.backgroundCss({ bg: 'custom', bgColor1: state.bgColor1, bgColor2: state.bgColor2, bgAngle: state.bgAngle });
      });
    });
    panel.append(gRow);

    const off = function () { return state.bg === 'none'; };
    const notCustom = function () { return state.bg !== 'custom'; };
    panel.append(
      colorField('bgColor1', 'Gradient colour 1', { hide: notCustom }),
      colorField('bgColor2', 'Gradient colour 2', { hide: notCustom }),
      slider('bgAngle', 'Gradient angle', 0, 360, 5, '°', { hide: notCustom }),
      slider('bgOpacity', 'Background opacity', 10, 100, 5, '%', { disabled: off })
    );
  }

  // ---------- tabs ----------
  const TABS = [
    ['text', 'Text', function (p) {
      p.append(
        fontGrid(),
        slider('size', 'Text size', 60, 170, 5, '%'),
        colorField('textColor', 'Text colour'),
        toggle('textShadow', 'Text shadow', { hint: 'A soft dark glow that keeps text readable on busy scenes.' })
      );
    }],
    ['names', 'Names', function (p) {
      p.append(
        colorField('chipColor', 'Name box colour'),
        slider('chipOpacity', 'Name box opacity', 0, 100, 5, '%'),
        slider('chipRadius', 'Corner roundness', 0, 30, 1, 'px'),
        segmented('entryAnim', 'Entry animation', [['pop', 'Pop'], ['fade', 'Fade'], ['slide', 'Slide'], ['none', 'None']])
      );
    }],
    ['winners', 'Winners', function (p) {
      p.append(
        colorField('winnerColor', 'Winner name colour'),
        segmented('confetti', 'Confetti', [['rainbow', 'Rainbow'], ['custom', 'One colour'], ['off', 'Off']]),
        colorField('confettiColor', 'Confetti colour', { disabled: function () { return state.confetti !== 'custom'; } })
      );
    }],
    ['divider', 'Divider', function (p) {
      p.append(
        colorField('dividerColor', 'Divider colour'),
        slider('dividerThickness', 'Thickness', 2, 16, 1, 'px'),
        toggle('dividerGlow', 'Glow'),
        toggle('dividerPulse', 'Pulse', { disabled: function () { return !state.dividerGlow; } })
      );
    }],
    ['background', 'Background', backgroundPanel],
    ['layout', 'Layout', function (p) {
      p.append(
        segmented('position', 'Position', [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']]),
        segmented('align', 'Alignment', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']]),
        slider('perPage', 'Names per page', 8, 100, 1, ''),
        slider('pageSeconds', 'Seconds per page', 3, 60, 1, 's')
      );
    }]
  ];

  // ---------- preview ----------
  const ICON_EXPAND = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
  const ICON_CLOSE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

  const frame = h('iframe', { class: 'st-frame', src: cfg.previewUrl, title: 'Overlay preview', 'aria-hidden': 'true', tabindex: '-1' });
  const wrap = h('div', { class: 'st-frame-wrap' }, [frame]);
  const expandBtn = h('button', { type: 'button', class: 'st-btn st-expand', 'aria-label': 'Enlarge preview', title: 'Enlarge preview' });
  expandBtn.innerHTML = ICON_EXPAND;
  const preview = h('div', { class: 'st-preview' }, [wrap, expandBtn]);

  let backdrop = 'dark';
  function post(msg) {
    try { if (frame.contentWindow) frame.contentWindow.postMessage(msg, window.location.origin); } catch (_) { /* frame not ready */ }
  }
  function sendPreview() { post({ type: 'style', style: state }); }
  function sendAll() { post({ type: 'backdrop', value: backdrop }); sendPreview(); }

  window.addEventListener('message', function (e) {
    if (e.origin !== window.location.origin || e.source !== frame.contentWindow) return;
    if (e.data && e.data.type === 'overlay-ready') sendAll();
  });
  frame.addEventListener('load', sendAll);

  function fit() {
    const w = wrap.clientWidth;
    if (w) frame.style.transform = 'scale(' + (w / 1920) + ')';
  }
  if (window.ResizeObserver) new ResizeObserver(fit).observe(wrap);
  window.addEventListener('resize', fit);

  function setExpanded(on) {
    preview.classList.toggle('expanded', on);
    expandBtn.innerHTML = on ? ICON_CLOSE : ICON_EXPAND;
    expandBtn.setAttribute('aria-label', on ? 'Close enlarged preview' : 'Enlarge preview');
    expandBtn.title = on ? 'Close' : 'Enlarge preview';
    requestAnimationFrame(fit);
  }
  expandBtn.addEventListener('click', function () { setExpanded(!preview.classList.contains('expanded')); });
  preview.addEventListener('click', function (e) { if (e.target === preview && preview.classList.contains('expanded')) setExpanded(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && preview.classList.contains('expanded')) setExpanded(false); });

  // ---------- save ----------
  // Nothing reaches your live overlay until you press Save. The preview here updates instantly.
  const statusDot = h('span', { class: 'st-dot' });
  const statusText = h('span', { text: 'All changes saved' });
  const status = h('div', { class: 'st-status', role: 'status', 'aria-live': 'polite' }, [statusDot, statusText]);
  function setStatus(text, cls) {
    statusText.textContent = text;
    status.className = 'st-status' + (cls ? ' ' + cls : '');
  }

  let dirty = false, saving = null, signedOut = false;
  const saveBtns = [];
  function makeSaveButton() {
    const b = h('button', { type: 'button', class: 'st-btn st-save', text: 'Save changes' });
    b.addEventListener('click', function () { save(); });
    saveBtns.push(b);
    return b;
  }
  function refreshButtons() {
    saveBtns.forEach(function (b) {
      b.disabled = !!saving || !dirty;
      b.textContent = saving ? 'Saving…' : 'Save changes';
    });
  }
  function markDirty() {
    dirty = true;
    setStatus('Unsaved changes', 'unsaved');
    refreshButtons();
  }

  // Resolves true once everything is saved, false if it couldn't be.
  function save() {
    if (saving) return saving;
    if (!dirty) return Promise.resolve(true);
    const sent = JSON.stringify(state);
    setStatus('Saving…', 'saving');
    saving = fetch('/dashboard/overlay-style', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: sent
    }).then(function (res) {
      const isJson = (res.headers.get('content-type') || '').indexOf('application/json') !== -1;
      if (res.ok && isJson) return;
      if (!isJson && res.ok) { // redirected to the home page: the session ended
        const err = new Error('signed out'); err.fatal = true; throw err;
      }
      throw new Error('http ' + res.status);
    }).then(function () {
      if (JSON.stringify(state) === sent) { dirty = false; setStatus('All changes saved'); }
      else setStatus('Unsaved changes', 'unsaved'); // edited again while saving
      return true;
    }).catch(function (err) {
      if (err.fatal) { signedOut = true; setStatus('Not saved. Log in again, then redo your last changes.', 'bad'); }
      else setStatus("Couldn't save. Check your connection and press Save changes again.", 'bad');
      return false;
    }).then(function (ok) {
      saving = null;
      refreshButtons();
      return ok;
    });
    refreshButtons();
    return saving;
  }

  // Leaving with unsaved changes: the browser asks first. (Save and return skips this: nothing is unsaved by then.)
  window.addEventListener('beforeunload', function (e) {
    if (!dirty) return;
    e.preventDefault();
    e.returnValue = '';
  });
  // Ctrl/Cmd + S saves
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) { e.preventDefault(); save(); }
  });

  // ---------- reset (two clicks, no pop-up dialogs). Like any other change, it only goes live when you save. ----------
  const resetBtn = h('button', { type: 'button', class: 'st-btn', text: 'Reset to default' });
  let resetTimer = null;
  resetBtn.addEventListener('click', function () {
    if (!resetBtn.classList.contains('danger')) {
      resetBtn.classList.add('danger');
      resetBtn.textContent = 'Click again to reset';
      resetTimer = setTimeout(cancelReset, 3500);
      return;
    }
    cancelReset();
    state = OS.sanitize({});
    lastBg = 'twitch';
    updaters.forEach(function (u) { u(); });
    sendPreview();
    markDirty();
  });
  function cancelReset() {
    clearTimeout(resetTimer);
    resetBtn.classList.remove('danger');
    resetBtn.textContent = 'Reset to default';
  }

  // ---------- "Save and return to dashboard" ----------
  Array.prototype.forEach.call(document.querySelectorAll('[data-save-return]'), function (btn) {
    const label = btn.textContent;
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      if (btn.getAttribute('aria-disabled') === 'true') return;
      const all = document.querySelectorAll('[data-save-return]');
      all.forEach(function (b) { b.setAttribute('aria-disabled', 'true'); });
      btn.textContent = 'Saving…';
      save().then(function (ok) {
        if (ok && !dirty) { window.location.assign(btn.getAttribute('href') || '/dashboard'); return; }
        btn.textContent = label;
        all.forEach(function (b) { b.removeAttribute('aria-disabled'); });
      });
    });
  });

  // ---------- assemble ----------
  const head = h('div', { class: 'st-head' }, [h('h2', { class: 'st-title', text: 'Overlay style' }), status, makeSaveButton(), resetBtn]);

  const tools = h('div', { class: 'st-tools' });
  [['Show winner', function () { post({ type: 'winners', count: 1 }); }],
   ['Show 3 winners', function () { post({ type: 'winners', count: 3 }); }],
   ['Replay entries', function () { post({ type: 'entries' }); }]
  ].forEach(function (t) { tools.append(h('button', { type: 'button', class: 'st-btn', text: t[0], onclick: t[1] })); });
  tools.append(h('span', { class: 'grow' }));
  const bdGroup = h('div', { class: 'st-bd-group' }, [h('span', { text: 'Preview backdrop' })]);
  const bdButtons = [['dark', 'Dark'], ['light', 'Light'], ['game', 'Game scene']].map(function (b) {
    const el = h('button', { type: 'button', class: 'st-bd ' + b[0], 'aria-label': b[1] + ' backdrop', title: b[1], 'aria-pressed': String(b[0] === backdrop) });
    el.addEventListener('click', function () {
      backdrop = b[0];
      bdButtons.forEach(function (x) { x.setAttribute('aria-pressed', String(x === el)); });
      post({ type: 'backdrop', value: backdrop });
    });
    bdGroup.append(el);
    return el;
  });
  tools.append(bdGroup);

  const tabList = h('div', { class: 'st-tabs', role: 'tablist', 'aria-label': 'Style sections' });
  const panels = [];
  const tabEls = TABS.map(function (t, i) {
    const tab = h('button', { type: 'button', class: 'st-tab', role: 'tab', id: 'st-tab-' + t[0], 'aria-controls': 'st-panel-' + t[0], 'aria-selected': String(i === 0), tabindex: i === 0 ? '0' : '-1', text: t[1] });
    const panel = h('div', { class: 'st-panel', role: 'tabpanel', id: 'st-panel-' + t[0], 'aria-labelledby': 'st-tab-' + t[0] });
    panel.hidden = i !== 0;
    t[2](panel);
    tab.addEventListener('click', function () { selectTab(i); });
    tab.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      selectTab((i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length, true);
    });
    tabList.append(tab);
    panels.push(panel);
    return tab;
  });
  function selectTab(n, focus) {
    tabEls.forEach(function (tab, i) {
      tab.setAttribute('aria-selected', String(i === n));
      tab.tabIndex = i === n ? 0 : -1;
      panels[i].hidden = i !== n;
    });
    if (focus) tabEls[n].focus();
  }

  // Two columns on wide screens: preview + preview tools on one side, the controls on the other.
  const colPreview = h('div', { class: 'st-col st-col-preview' }, [preview, tools, h('div', { class: 'st-savebar' }, [makeSaveButton()])]);
  const colControls = h('div', { class: 'st-col st-col-controls' }, [tabList]);
  panels.forEach(function (p) { colControls.append(p); });
  mount.append(head, colPreview, colControls);
  updaters.forEach(function (u) { u(); });
  refreshButtons();
  fit();
})();
