/*
 * Overlay style: the one place that knows the defaults, the allowed values, the fonts,
 * the background presets and how a style turns into CSS. It runs in Node (the server
 * checks everything it stores) and in the browser (overlay page + dashboard preview).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OverlayStyle = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Google Fonts. `css` is the exact family string the Google API accepts (single-weight
  // fonts must not ask for weights they don't have, or Google rejects the whole request).
  const FONTS = [
    { name: 'Montserrat',        css: 'Montserrat:wght@400;600;700' },
    { name: 'Poppins',           css: 'Poppins:wght@400;600;700' },
    { name: 'Inter',             css: 'Inter:wght@400;600;700' },
    { name: 'Roboto',            css: 'Roboto:wght@400;700' },
    { name: 'Nunito',            css: 'Nunito:wght@400;600;700' },
    { name: 'Rubik',             css: 'Rubik:wght@400;600;700' },
    { name: 'Space Grotesk',     css: 'Space+Grotesk:wght@400;600;700' },
    { name: 'Oswald',            css: 'Oswald:wght@400;600;700' },
    { name: 'Fredoka',           css: 'Fredoka:wght@400;600;700' },
    { name: 'Orbitron',          css: 'Orbitron:wght@400;600;700' },
    { name: 'Chakra Petch',      css: 'Chakra+Petch:wght@400;600;700' },
    { name: 'Playfair Display',  css: 'Playfair+Display:wght@400;600;700' },
    { name: 'Bebas Neue',        css: 'Bebas+Neue', single: true },
    { name: 'Anton',             css: 'Anton', single: true },
    { name: 'Russo One',         css: 'Russo+One', single: true },
    { name: 'Righteous',         css: 'Righteous', single: true },
    { name: 'Bangers',           css: 'Bangers', single: true },
    { name: 'Luckiest Guy',      css: 'Luckiest+Guy', single: true },
    { name: 'Permanent Marker',  css: 'Permanent+Marker', single: true },
    { name: 'Lobster',           css: 'Lobster', single: true },
    { name: 'Pacifico',          css: 'Pacifico', single: true },
    { name: 'Press Start 2P',    css: 'Press+Start+2P', single: true },
    { name: 'System',            css: null, stack: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" }
  ];

  // Subtle two-colour gradients. 'twitch' and 'midnight' are the site's own light/dark backgrounds.
  const BG_PRESETS = [
    { id: 'twitch',   name: 'Home screen', c1: '#4facfe', c2: '#8e44ad', angle: 135 },
    { id: 'midnight', name: 'Midnight',    c1: '#2c3e50', c2: '#000000', angle: 135 },
    { id: 'sunset',   name: 'Sunset',      c1: '#ff8a5c', c2: '#7b2cbf', angle: 135 },
    { id: 'ocean',    name: 'Ocean',       c1: '#00c6ff', c2: '#0a2a66', angle: 160 },
    { id: 'forest',   name: 'Forest',      c1: '#56ab2f', c2: '#0b3d2e', angle: 150 },
    { id: 'candy',    name: 'Candy',       c1: '#ff9ad5', c2: '#7a5cff', angle: 135 },
    { id: 'ember',    name: 'Ember',       c1: '#f5576c', c2: '#3a0d1f', angle: 145 },
    { id: 'aurora',   name: 'Aurora',      c1: '#00f5a0', c2: '#5b4bff', angle: 120 },
    { id: 'twilight', name: 'Twilight',    c1: '#667eea', c2: '#1a1033', angle: 160 },
    { id: 'slate',    name: 'Slate',       c1: '#4a4a4a', c2: '#0b0b0b', angle: 135 }
  ];

  // Defaults reproduce the overlay exactly as it looked before this feature existed
  // (apart from loading the Montserrat font it always asked for).
  const DEFAULTS = {
    font: 'Montserrat',
    size: 100,                // % of the normal text size
    textColor: '#ffffff',
    textShadow: true,

    chipColor: '#ffffff',     // the box around each name
    chipOpacity: 15,          // %
    chipRadius: 4,            // px
    entryAnim: 'pop',         // pop | fade | slide | none
    winnerColor: '#ffd700',

    dividerColor: '#a64ff0',
    dividerThickness: 4,      // px
    dividerGlow: true,
    dividerPulse: true,

    bg: 'none',               // 'none' = transparent, a preset id, or 'custom'
    bgColor1: '#4facfe',
    bgColor2: '#8e44ad',
    bgAngle: 135,
    bgOpacity: 100,           // %

    position: 'top',          // top | middle | bottom
    align: 'center',          // left | center | right
    perPage: 40,
    pageSeconds: 10,

    confetti: 'rainbow',      // rainbow | custom | off
    confettiColor: '#ffd700'
  };

  const ENUMS = {
    entryAnim: ['pop', 'fade', 'slide', 'none'],
    position: ['top', 'middle', 'bottom'],
    align: ['left', 'center', 'right'],
    confetti: ['rainbow', 'custom', 'off']
  };
  const RANGES = {
    size: [60, 170], chipOpacity: [0, 100], chipRadius: [0, 30], dividerThickness: [2, 16],
    bgAngle: [0, 360], bgOpacity: [10, 100], perPage: [8, 100], pageSeconds: [3, 60]
  };
  const COLOR_KEYS = ['textColor', 'chipColor', 'winnerColor', 'dividerColor', 'bgColor1', 'bgColor2', 'confettiColor'];
  const BOOL_KEYS = ['textShadow', 'dividerGlow', 'dividerPulse'];
  const BG_IDS = ['none', 'custom'].concat(BG_PRESETS.map(function (p) { return p.id; }));
  const DEFAULT_DIVIDER_LIGHT = '#d77aff'; // keeps the stock look pixel-identical

  const HEX = /^#[0-9a-fA-F]{6}$/;

  function fontByName(name) {
    for (let i = 0; i < FONTS.length; i++) if (FONTS[i].name === name) return FONTS[i];
    return FONTS[0];
  }

  // Take anything (a saved row, a request body, rubbish) and return a complete, safe style.
  function sanitize(input) {
    const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const out = {};

    out.font = FONTS.some(function (f) { return f.name === src.font; }) ? src.font : DEFAULTS.font;

    Object.keys(RANGES).forEach(function (k) {
      const n = Number(src[k]);
      const lo = RANGES[k][0], hi = RANGES[k][1];
      out[k] = Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : DEFAULTS[k];
    });

    COLOR_KEYS.forEach(function (k) {
      out[k] = typeof src[k] === 'string' && HEX.test(src[k]) ? src[k].toLowerCase() : DEFAULTS[k];
    });

    BOOL_KEYS.forEach(function (k) {
      out[k] = typeof src[k] === 'boolean' ? src[k] : DEFAULTS[k];
    });

    Object.keys(ENUMS).forEach(function (k) {
      out[k] = ENUMS[k].indexOf(src[k]) !== -1 ? src[k] : DEFAULTS[k];
    });

    out.bg = BG_IDS.indexOf(src.bg) !== -1 ? src.bg : DEFAULTS.bg;
    return out;
  }

  // Only what differs from the defaults is stored: most accounts cost a few bytes.
  function compact(style) {
    const full = sanitize(style);
    const out = {};
    Object.keys(DEFAULTS).forEach(function (k) { if (full[k] !== DEFAULTS[k]) out[k] = full[k]; });
    return out;
  }

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map(function (v) { return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'); }).join('');
  }
  // mix(hex, '#ffffff', 0.35) = 35% towards white
  function mix(hex, other, t) {
    const a = hexToRgb(hex), b = hexToRgb(other);
    return rgbToHex(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
  }

  function backgroundCss(s) {
    if (s.bg === 'none') return null;
    let c1 = s.bgColor1, c2 = s.bgColor2, angle = s.bgAngle;
    if (s.bg !== 'custom') {
      const p = BG_PRESETS.filter(function (x) { return x.id === s.bg; })[0];
      if (p) { c1 = p.c1; c2 = p.c2; angle = p.angle; }
    }
    return 'linear-gradient(' + angle + 'deg, ' + c1 + ', ' + c2 + ')';
  }

  function fontUrl(style) {
    const f = fontByName(sanitize(style).font);
    return f.css ? 'https://fonts.googleapis.com/css2?family=' + f.css + '&display=swap' : null;
  }

  // The CSS custom properties the overlay page is built from.
  function toVars(style) {
    const s = sanitize(style);
    const f = fontByName(s.font);
    const rgb = hexToRgb(s.chipColor);
    const light = s.dividerColor === DEFAULTS.dividerColor ? DEFAULT_DIVIDER_LIGHT : mix(s.dividerColor, '#ffffff', 0.4);
    const glow = s.dividerGlow
      ? '0 0 10px ' + s.dividerColor + ', 0 0 20px ' + s.dividerColor
      : 'none';
    const bg = backgroundCss(s);

    return {
      '--font': f.stack || ("'" + f.name + "', sans-serif"),
      '--font-synth': f.single ? 'none' : 'auto',
      '--scale': String(s.size / 100),
      '--text': s.textColor,
      '--tshadow': s.textShadow ? '0 0 6px rgba(0,0,0,0.6)' : 'none',
      '--chip-bg': 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + (s.chipOpacity / 100) + ')',
      '--chip-radius': s.chipRadius + 'px',
      '--winner': s.winnerColor,
      '--anim': { pop: 'popIn', fade: 'fadeIn', slide: 'slideIn', none: 'showIn' }[s.entryAnim],
      '--div': s.dividerColor,
      '--div-light': light,
      '--div-h': s.dividerThickness + 'px',
      '--div-shadow': glow,
      '--div-anim': s.dividerGlow && s.dividerPulse ? 'pulse 2s infinite ease-in-out' : 'none',
      '--bg': bg || 'none',
      '--bg-opacity': bg ? String(s.bgOpacity / 100) : '0'
    };
  }

  // Attributes that switch layout rules in the overlay stylesheet.
  function toAttrs(style) {
    const s = sanitize(style);
    return { 'data-pos': s.position, 'data-align': s.align };
  }

  // Colours for the winner confetti.
  function confettiColors(style) {
    const s = sanitize(style);
    if (s.confetti !== 'custom') return null; // library's own rainbow
    return [s.confettiColor, mix(s.confettiColor, '#ffffff', 0.45), mix(s.confettiColor, '#000000', 0.25), '#ffffff'];
  }

  return {
    FONTS: FONTS, BG_PRESETS: BG_PRESETS, DEFAULTS: DEFAULTS, ENUMS: ENUMS, RANGES: RANGES,
    sanitize: sanitize, compact: compact, toVars: toVars, toAttrs: toAttrs,
    fontUrl: fontUrl, confettiColors: confettiColors, backgroundCss: backgroundCss,
    mix: mix, hexToRgb: hexToRgb, rgbToHex: rgbToHex
  };
});
