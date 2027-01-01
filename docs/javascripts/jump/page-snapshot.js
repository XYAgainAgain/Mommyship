const CLEAR = /^transparent$|[,/]\s*0(?:\.0+)?\s*\)$/;
const COLOR = /(?:rgba?|hsla?|oklab|oklch|lab|lch|color)\([^)]*\)/;
const SHAPES = 'path,circle,ellipse,rect,line,polyline,polygon';
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'LINK', 'META', 'TITLE', 'IFRAME', 'VIDEO', 'AUDIO', 'OBJECT']);
const GLOW_MARGIN = 36; // css px
const LAYER_BOX = 0, LAYER_TEXT = 1;

const GECKO = CSS.supports('-moz-appearance', 'none');
const WEBKIT = !GECKO && CSS.supports('-webkit-hyphens', 'none');

const px = (v) => parseFloat(v) || 0;
const isClear = (c) => !c || CLEAR.test(c);
const opaque = (c) => !isClear(c) && !/[,/] ?0?\.\d+\)$/.test(c);

/* A cross-origin image taints the canvas for good */
const foreign = (url) => !/^(data|blob):/.test(url) && new URL(url, document.baseURI).origin !== location.origin;
const images = new Map();
function image(url) {
  let entry = images.get(url);
  if (!entry) {
    const img = new Image();
    img.src = sized(url);
    entry = { img, ready: img.decode().catch(() => { images.delete(url); }) };
    images.set(url, entry);
  }
  return entry;
}
/* Firefox stretches an SVG with no width or height to 2:1 on a canvas */
function sized(url) {
  const box = /viewBox=['"]([\d.\s-]+)['"]/.exec(url)?.[1].trim().split(/\s+/);
  if (!box || !url.startsWith('data:image/svg') || /<svg[^>]*\swidth=/.test(url)) return url;
  return url.replace('<svg', `<svg width='${box[2]}' height='${box[3]}'`);
}
const cssUrl = (v) => /^url\((["']?)(.*)\1\)$/s.exec(v)?.[2].replace(/\\(["'\\])/g, '$1') ?? null;

function roundRectPath(path, x0, y0, x1, y1, r) {
  if (r.every((v) => v <= 0)) path.rect(x0, y0, x1 - x0, y1 - y0);
  else path.roundRect(x0, y0, x1 - x0, y1 - y0, r);
}

/* A box with a transform lands on whole device px; Firefox counts even a zero translate */
const layered = (cs) => cs.transform !== 'none' || (cs.translate !== 'none' && (GECKO || cs.translate !== '0px'));

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const lettersOf = (word) => (/^[\x20-\x7e]*$/.test(word) ? word.split('') : Array.from(GRAPHEMES.segment(word), (s) => s.segment));

const measureCtx = document.createElement('canvas').getContext('2d');
const cutCache = new Map();
/* Letter edges, 0–1 of the word's width */
function letterCuts(style, word) {
  const key = style.font + style.spacing + word;
  let cuts = cutCache.get(key);
  if (cuts) return cuts;
  if (cutCache.size > 6000) cutCache.clear();
  const letters = lettersOf(word);
  cuts = new Float32Array(letters.length + 1);
  if (letters.length > 1) {
    measureCtx.font = style.font;
    if ('letterSpacing' in measureCtx) measureCtx.letterSpacing = `${style.spacing}px`;
    const full = measureCtx.measureText(word).width || 1;
    let head = '';
    for (let i = 1; i < letters.length; i++) {
      head += letters[i - 1];
      cuts[i] = Math.min(measureCtx.measureText(head).width / full, 1);
    }
  }
  cuts[letters.length] = 1;
  cutCache.set(key, cuts);
  return cuts;
}

/* Engines round font ascents differently, so a hidden sample measures each font's baseline */
const ascents = new Map();
let bench = null;
function fontBox(cs, extra = '') {
  const key = `${extra}|${cs.fontStyle}|${cs.fontWeight}|${cs.fontSize}|${cs.fontFamily}|${devicePixelRatio}`;
  let a = ascents.get(key);
  if (a !== undefined) return a;
  if (!bench?.isConnected) {
    bench = document.createElement('div');
    bench.setAttribute('aria-hidden', 'true');
    bench.style.cssText = 'position:fixed;top:0;left:0;width:200px;height:200px;visibility:hidden;contain:strict;pointer-events:none;line-height:1';
    bench.innerHTML = 'Hg<i style="display:inline-block;width:0;height:0"></i>';
    document.body.append(bench);
  }
  bench.firstChild.data = 'Hg' + extra;
  for (const k of ['fontStyle', 'fontWeight', 'fontSize', 'fontFamily']) bench.style[k] = cs[k];
  const range = document.createRange();
  range.selectNodeContents(bench.firstChild);
  const box = range.getBoundingClientRect();
  a = { ascent: bench.lastChild.getBoundingClientRect().bottom - box.top, height: box.height };
  ascents.set(key, a);
  return a;
}
document.fonts?.addEventListener('loadingdone', () => { ascents.clear(); cutCache.clear(); });

export function without(rects, occluders) {
  for (const { box: [a0, b0, a1, b1] } of occluders) {
    rects = rects.flatMap((r) => {
      const [x0, y0, x1, y1] = r;
      if (x1 <= a0 || x0 >= a1 || y1 <= b0 || y0 >= b1) return [r];
      const top = Math.max(y0, b0), low = Math.min(y1, b1);
      return [[x0, y0, x1, top], [x0, low, x1, y1], [x0, top, Math.max(x0, a0), low], [Math.min(x1, a1), top, x1, low]].filter((q) => q[2] > q[0] && q[3] > q[1]);
    });
  }
  return rects;
}

/* All in device px; generators yield so the caller sets the pace */
export class PageSnapshot {
  constructor({ width, height, dpr, skip }) {
    this.dpr = dpr;
    this.w = Math.round(width * dpr);
    this.h = Math.round(height * dpr);
    this.skip = skip;
    this.ops = [[], []];
    this.boxes = [];     // x0, y0, x1, y1, screenBlend
    this.letters = [];   // x0, y0, x1, y1
    this.glows = [];
    this.pending = [];
    this.occluders = [];
    this.clip = [0, 0, this.w, this.h];
    this.alpha = 1;
    this.ox = this.oy = 0;
    this.styles = new Map();
    this.range = document.createRange();
    this.seen = 0;
  }

  * collect() {
    const header = document.querySelector('.md-header');
    const top = [...document.querySelectorAll(':popover-open')].filter((el) => !el.closest(this.skip));
    this.top = top;
    const headerStyle = header && getComputedStyle(header);
    if (header && headerStyle.visibility !== 'hidden') this.occlude(header, headerStyle);
    const contentOccluders = this.occluders.length;
    for (const el of top) this.occlude(el, getComputedStyle(el));
    const topOnly = this.occluders.slice(contentOccluders);
    this.lids = [...this.occluders];

    for (const el of document.body.children) {
      if (el !== header && !top.includes(el)) yield* this.element(el, null);
    }
    this.occluders = topOnly;
    if (header) yield* this.element(header, null);
    this.occluders = [];
    for (const el of top) yield* this.element(el, null);
  }

  rectOf(r) {
    const { ox, oy } = this;
    if (!r || (!ox && !oy)) return r;
    return { left: r.left + ox, top: r.top + oy, right: r.right + ox, bottom: r.bottom + oy, width: r.width, height: r.height };
  }
  rectsOf(el) { return Array.from(el.getClientRects(), (r) => this.rectOf(r)); }

  snap(rect) {
    const d = this.dpr;
    return [Math.round(rect.left * d), Math.round(rect.top * d), Math.round(rect.right * d), Math.round(rect.bottom * d)];
  }

  occlude(el, cs) {
    if (isClear(cs.backgroundColor) || px(cs.opacity) < 1) return;
    const box = this.snap(el.getBoundingClientRect());
    if (box[2] > box[0] && box[3] > box[1]) this.occluders.push({ box, radius: px(cs.borderTopLeftRadius) * this.dpr });
  }

  /* Clips to one side of each occluder; null when nothing is left */
  trim(x0, y0, x1, y1) {
    x0 = Math.max(x0, this.clip[0]); y0 = Math.max(y0, this.clip[1]);
    x1 = Math.min(x1, this.clip[2]); y1 = Math.min(y1, this.clip[3]);
    for (const { box: [a0, b0, a1, b1] } of this.occluders) {
      if (x1 <= a0 || x0 >= a1 || y1 <= b0 || y0 >= b1) continue;
      const cuts = [a0 - x0, x1 - a1, b0 - y0, y1 - b1];
      const best = cuts.indexOf(Math.max(...cuts));
      if (cuts[best] <= 0) return null;
      if (best === 0) x1 = a0; else if (best === 1) x0 = a1; else if (best === 2) y1 = b0; else y0 = b1;
    }
    return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
  }

  op(layer, x0, y0, x1, y1, draw, clip = this.clip) {
    x0 = Math.floor(x0); y0 = Math.floor(y0); x1 = Math.ceil(x1); y1 = Math.ceil(y1);
    const [c0, d0, c1, d1] = clip;
    if (x1 <= c0 || y1 <= d0 || x0 >= c1 || y0 >= d1) return false;
    let path = null;
    if (x0 < c0 || y0 < d0 || x1 > c1 || y1 > d1) { path = new Path2D(); path.rect(c0, d0, c1 - c0, d1 - d0); }
    let holes = null;
    for (const { box, radius } of this.occluders) {
      if (x1 <= box[0] || y1 <= box[1] || x0 >= box[2] || y0 >= box[3]) continue;
      if (!holes) { holes = new Path2D(); holes.rect(-10, -10, this.w + 20, this.h + 20); }
      roundRectPath(holes, ...box, [radius]);
    }
    this.ops[layer].push({ x0, y0, x1, y1, path, holes, alpha: this.alpha, draw });
    return true;
  }

  cover(x0, y0, x1, y1, screen = 0) {
    const c = this.clip, whole = [Math.max(Math.floor(x0), c[0]), Math.max(Math.floor(y0), c[1]), Math.min(Math.ceil(x1), c[2]), Math.min(Math.ceil(y1), c[3])];
    if (whole[2] <= whole[0] || whole[3] <= whole[1]) return;
    for (const r of without([whole], this.occluders)) this.boxes.push(...r, screen);
  }

  * element(el, parentStyle) {
    if (++this.seen % 8 === 0) yield;
    if (SKIP.has(el.tagName) || el.id === 'warp-bg' || el.matches(this.skip)) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.contentVisibility === 'hidden') return;
    const opacity = px(cs.opacity);
    if (opacity === 0) return;
    if (!parentStyle && el.matches(':popover-open') === false && el.hasAttribute('popover')) return;

    const boxless = cs.display === 'contents';
    const plain = el.getBoundingClientRect(), d = this.dpr, shift = [this.ox, this.oy];
    let rect = this.rectOf(plain);
    if (!boxless && rect.width && rect.height) {
      const pad = GLOW_MARGIN;
      if (rect.bottom * d < -pad * d || rect.top * d > this.h + pad * d || rect.right < -pad || rect.left * d > this.w + pad * d) return;
    }
    if (rect.width <= 1 && rect.height <= 1 && cs.overflow !== 'visible') return;
    yield;

    const saved = [this.alpha, this.clip];
    this.alpha *= opacity;
    if (layered(cs)) {
      this.ox = Math.round(plain.left * d) / d - plain.left; this.oy = Math.round(plain.top * d) / d - plain.top;
      rect = this.rectOf(plain);
    } else if (!GECKO && cs.position === 'sticky') {
      /* Chromium moves a stuck box by whole device px, from its rounded loose place to its rounded stuck one */
      const up = getComputedStyle(el.parentElement);
      const slid = (plain.top - el.parentElement.getBoundingClientRect().top - px(up.borderTopWidth) - px(up.paddingTop) - px(cs.marginTop)) * d;
      const top = plain.top * d, moved = Math.round(top) - Math.round(top - slid);
      if (slid > 0.5) { this.oy += (moved - slid) / d; rect = this.rectOf(plain); }
    }
    const visible = cs.visibility === 'visible';
    const svg = el.tagName === 'svg' || el.tagName === 'SVG';
    if (visible && !boxless) {
      if (!svg) { this.box(cs, rect, this.snap(rect)); this.pseudo(el, cs, rect, '::before'); }
      if (svg) this.svg(el, cs, rect);
      else if (el.tagName === 'IMG') this.img(el, cs, rect);
      else if (el.tagName === 'INPUT') this.input(el, cs, rect);
      else if (el.tagName === 'SELECT') this.select(el, cs, rect);
      else if (cs.display === 'list-item') this.marker(el, cs, rect);
    }
    if (!svg && el.tagName !== 'SELECT') {
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const bl = px(cs.borderLeftWidth), bt = px(cs.borderTopWidth), br = px(cs.borderRightWidth), bb = px(cs.borderBottomWidth);
        /* Scroll bar in px; under 2 is rounding */
        const bar = (all, inner) => (inner && all - inner > 2 ? all - inner : 0), scrolls = /auto|scroll/.test(cs.overflow);
        const barX = scrolls ? bar(el.offsetWidth - bl - br, el.clientWidth) : 0, barY = scrolls ? bar(el.offsetHeight - bt - bb, el.clientHeight) : 0;
        const x0 = (rect.left + bl) * d, y0 = (rect.top + bt) * d, x1 = (rect.right - br - barX) * d, y1 = (rect.bottom - bb - barY) * d;
        const c = this.clip;
        this.clip = [
          cs.overflowX === 'visible' ? c[0] : Math.max(c[0], Math.round(x0)), cs.overflowY === 'visible' ? c[1] : Math.max(c[1], Math.round(y0)),
          cs.overflowX === 'visible' ? c[2] : Math.min(c[2], Math.round(x1)), cs.overflowY === 'visible' ? c[3] : Math.min(c[3], Math.round(y1)),
        ];
      }
      if (this.clip[2] > this.clip[0] && this.clip[3] > this.clip[1]) {
        const lids = this.occluders.length;
        for (const node of el.childNodes) {
          if (node.nodeType === 3) { if (visible && /\S/.test(node.data)) yield* this.text(node, el, cs, rect); }
          else if (node.nodeType === 1 && !this.top.includes(node)) {
            const lid = yield* this.element(node, cs);
            if (lid) this.occlude(node, lid);
          }
        }
        this.occluders.length = lids;
      }
      if (visible && !boxless) { this.clip = saved[1]; this.pseudo(el, cs, rect, '::after'); }
    }
    [this.alpha, this.clip] = saved;
    [this.ox, this.oy] = shift;
    return visible && cs.position === 'sticky' && opaque(cs.backgroundColor) ? cs : null;
  }

  radii(cs, w, h) {
    const d = this.dpr;
    const one = (v) => (v.endsWith('%') ? px(v) / 100 * Math.min(w, h) : px(v) * d);
    const r = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(one);
    const max = Math.min(w, h) / 2;
    return r.map((v) => Math.min(v, max));
  }

  box(cs, rect, [x0, y0, x1, y1]) {
    if (x1 <= x0 || y1 <= y0) return;
    const d = this.dpr, r = this.radii(cs, x1 - x0, y1 - y0);
    if (cs.boxShadow !== 'none') this.boxShadow(cs.boxShadow, x0, y0, x1, y1, r);
    const fill = cs.backgroundColor;
    if (!isClear(fill)) {
      const paint = (ctx) => {
        ctx.fillStyle = fill;
        ctx.beginPath();
        roundRectPath(ctx, x0, y0, x1, y1, r);
        ctx.fill();
      };
      if (this.op(LAYER_BOX, x0, y0, x1, y1, paint)) this.cover(x0, y0, x1, y1);
      /* A see-through floating button also tints the text it covers */
      if (cs.position === 'fixed') this.op(LAYER_TEXT, x0, y0, x1, y1, (ctx) => { ctx.globalCompositeOperation = 'source-atop'; paint(ctx); });
    }
    const sides = ['Top', 'Right', 'Bottom', 'Left'].map((s) => {
      const style = cs[`border${s}Style`], color = cs[`border${s}Color`];
      const width = style === 'none' || style === 'hidden' || isClear(color) ? 0 : Math.max(Math.floor(px(cs[`border${s}Width`]) * d + 0.01), px(cs[`border${s}Width`]) > 0 ? 1 : 0);
      return { width, color, dotted: style === 'dotted' };
    });
    if (sides.every((s) => s.width === 0)) return;
    const [t, ri, b, l] = sides;
    const even = sides.every((s) => s.width === t.width && s.color === t.color);
    if (even) {
      const w = t.width, inner = r.map((v) => Math.max(v - w, 0));
      const drawn = this.op(LAYER_BOX, x0, y0, x1, y1, (ctx) => {
        ctx.fillStyle = t.color;
        ctx.beginPath();
        roundRectPath(ctx, x0, y0, x1, y1, r);
        if (x1 - x0 > 2 * w && y1 - y0 > 2 * w) roundRectPath(ctx, x0 + w, y0 + w, x1 - w, y1 - w, inner);
        ctx.fill('evenodd');
      });
      if (!drawn) return;
      const e = Math.max(w, ...r);
      this.cover(x0, y0, x1, y0 + e); this.cover(x0, y1 - e, x1, y1);
      this.cover(x0, y0, x0 + w, y1); this.cover(x1 - w, y0, x1, y1);
      return;
    }
    const strip = (s, a0, b0, a1, b1) => {
      if (!s.width) return;
      this.op(LAYER_BOX, a0, b0, a1, b1, (ctx) => {
        ctx.fillStyle = s.color;
        if (s.dotted && a1 - a0 > b1 - b0) for (let a = a0 + (GECKO ? 1 : 0); a < a1; a += s.width * 2) ctx.fillRect(a, b0, Math.min(s.width, a1 - a), b1 - b0);
        else ctx.fillRect(a0, b0, a1 - a0, b1 - b0);
      }) && this.cover(a0, b0, a1, b1);
    };
    strip(t, x0, y0, x1, y0 + t.width);
    strip(b, x0, y1 - b.width, x1, y1);
    strip(l, x0, y0 + t.width, x0 + l.width, y1 - b.width);
    strip(ri, x1 - ri.width, y0 + t.width, x1, y1 - b.width);
  }

  boxShadow(value, x0, y0, x1, y1, r) {
    const d = this.dpr;
    const shadows = value.split(/,(?![^(]*\))/).map((s) => {
      const color = COLOR.exec(s)?.[0], n = (s.replace(COLOR, '').match(/-?[\d.]+px/g) || []).map((v) => px(v) * d);
      return { color, inset: /inset/.test(s), dx: n[0] || 0, dy: n[1] || 0, blur: n[2] || 0, spread: n[3] || 0 };
    }).filter((s) => !s.inset && !isClear(s.color) && (s.blur || s.spread || s.dx || s.dy));
    for (const s of shadows.reverse()) {
      const g = s.blur * 1.1 + s.spread;
      const a0 = x0 + s.dx - g, b0 = y0 + s.dy - g, a1 = x1 + s.dx + g, b1 = y1 + s.dy + g;
      const draw = (mode) => (ctx, ox) => {
        const OFF = 20000;
        const out = new Path2D();
        out.rect(a0 - 2, b0 - 2, a1 - a0 + 4, b1 - b0 + 4);
        roundRectPath(out, x0, y0, x1, y1, r);
        ctx.clip(out, 'evenodd');
        ctx.globalCompositeOperation = mode;
        ctx.shadowColor = s.color; ctx.shadowBlur = s.blur;
        ctx.shadowOffsetX = OFF + s.dx; ctx.shadowOffsetY = s.dy;
        ctx.fillStyle = '#000';
        ctx.beginPath();
        roundRectPath(ctx, x0 - s.spread - OFF, y0 - s.spread, x1 + s.spread - OFF, y1 + s.spread, r.map((v) => (v ? v + s.spread : 0)));
        ctx.fill();
      };
      if (!this.op(LAYER_BOX, a0, b0, a1, b1, draw('source-over'))) continue;
      /* The atlas keeps text above the shadow, so the text layer gets the shadow too */
      this.op(LAYER_TEXT, a0, b0, a1, b1, draw('source-atop'));
      this.cover(a0, b0, a1, y0); this.cover(a0, y1, a1, b1); this.cover(a0, y0, x0, y1); this.cover(x1, y0, a1, y1);
    }
  }

  img(el, cs, rect) {
    if (!el.complete || !el.naturalWidth || foreign(el.currentSrc) && !el.crossOrigin) return;
    const [x0, y0, x1, y1] = this.snap(rect), r = this.radii(cs, x1 - x0, y1 - y0);
    const drawn = this.op(LAYER_BOX, x0, y0, x1, y1, (ctx) => {
      if (r.some((v) => v > 0)) { ctx.beginPath(); roundRectPath(ctx, x0, y0, x1, y1, r); ctx.clip(); }
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(el, x0, y0, x1 - x0, y1 - y0);
    });
    if (!drawn) return;
    /* A loaded image draws as nothing until it's decoded */
    this.pending.push(el.decode().catch(() => {}));
    this.cover(x0, y0, x1, y1, cs.mixBlendMode === 'screen' ? 1 : 0);
  }

  svg(el, cs, rect) {
    if (!rect.width || !rect.height) return;
    const d = this.dpr;
    /* getScreenCTM leaves out the browser's snap to whole pixels */
    const nx = Math.round(rect.left * d) - (rect.left - this.ox) * d, ny = Math.round(rect.top * d) - (rect.top - this.oy) * d;
    const shapes = [];
    for (const s of el.querySelectorAll(SHAPES)) {
      if (s.closest('defs,clipPath,mask,symbol')) continue;
      const sc = getComputedStyle(s), m = s.getScreenCTM();
      if (!m || sc.display === 'none' || sc.visibility !== 'visible') continue;
      const path = shapePath(s);
      if (!path) continue;
      const fill = sc.fill === 'none' || isClear(sc.fill) ? null : sc.fill;
      const stroke = sc.stroke === 'none' || isClear(sc.stroke) ? null : sc.stroke;
      if (!fill && !stroke) continue;
      shapes.push({
        path, fill, stroke, m: [m.a * d, m.b * d, m.c * d, m.d * d, m.e * d + nx, m.f * d + ny], alpha: px(sc.opacity),
        rule: sc.fillRule, width: px(sc.strokeWidth), cap: sc.strokeLinecap, join: sc.strokeLinejoin,
      });
    }
    if (!shapes.length) return;
    const [x0, y0, x1, y1] = [rect.left * d, rect.top * d, rect.right * d, rect.bottom * d];
    this.op(LAYER_BOX, x0, y0, x1, y1, (ctx) => {
      const alpha = ctx.globalAlpha;
      for (const s of shapes) {
        ctx.save();
        ctx.globalAlpha = alpha * s.alpha;
        ctx.transform(...s.m);
        if (s.fill) { ctx.fillStyle = s.fill; ctx.fill(s.path, s.rule); }
        if (s.stroke) { ctx.strokeStyle = s.stroke; ctx.lineWidth = s.width; ctx.lineCap = s.cap; ctx.lineJoin = s.join; ctx.stroke(s.path); }
        ctx.restore();
      }
    }) && this.cover(x0, y0, x1, y1);
  }

  /* Range thumbs have no box to read: mirrors the slider rules in extra.css */
  input(el, cs, rect) {
    if (el.type === 'range') {
      const d = this.dpr, size = (GECKO ? 16 : 12) * d, f = (el.value - el.min) / ((el.max - el.min) || 1);
      const cx = (rect.left * d) + size / 2 + f * (rect.width * d - size), cy = (rect.top + rect.height / 2) * d;
      this.op(LAYER_BOX, cx - size, cy - size, cx + size, cy + size, (ctx) => {
        ctx.fillStyle = '#F679E5';
        ctx.beginPath(); ctx.arc(cx, cy, size / 2, 0, 7); ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 2 * d;
        ctx.beginPath(); ctx.arc(cx, cy, size / 2 - d, 0, 7); ctx.stroke();
      }) && this.cover(cx - size, cy - size, cx + size, cy + size);
      return;
    }
    if (!/^(text|search|email|url|)$/.test(el.type)) return;
    const value = el.value || el.placeholder;
    if (value) this.label(value, cs, rect, el.value ? cs.color : getComputedStyle(el, '::placeholder').color);
  }

  select(el, cs, rect) {
    const value = el.selectedOptions[0]?.textContent.trim();
    if (value) this.label(value, cs, rect, cs.color);
  }

  label(value, cs, rect, color) {
    const s = this.style(null, cs), d = this.dpr;
    measureCtx.font = s.font;
    const m = measureCtx.measureText(value);
    const x = (rect.left + px(cs.borderLeftWidth) + px(cs.paddingLeft)) * d;
    const height = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
    const top = (rect.top + rect.height / 2) * d - height / 2;
    this.run([{ text: value, x0: x, x1: x + m.width, top, bottom: top + height }], { ...s, fill: color });
  }

  marker(el, cs, rect) {
    if (cs.listStyleType === 'none' || cs.listStyleImage !== 'none') return;
    const line = this.firstLine(el);
    if (!line) return;
    const d = this.dpr, s = this.style(el, cs);
    const mc = getComputedStyle(el, '::marker'), fill = mc.color || cs.color;
    const left = (rect.left + px(cs.borderLeftWidth) + px(cs.paddingLeft)) * d;
    const base = line.top * d + s.ascent;
    if (/^(disc|circle|square)$/.test(cs.listStyleType)) {
      const size = Math.max(Math.round(s.ascent * 0.35), 2);
      const x0 = Math.round(left - size - s.size * 0.42), y0 = Math.round(base - s.ascent * 0.5);
      const shape = cs.listStyleType;
      this.op(LAYER_TEXT, x0 - 1, y0 - 1, x0 + size + 1, y0 + size + 1, (ctx) => {
        ctx.fillStyle = ctx.strokeStyle = fill;
        ctx.beginPath();
        if (shape === 'square') ctx.rect(x0, y0, size, size); else ctx.arc(x0 + size / 2, y0 + size / 2, size / 2, 0, 7);
        if (shape === 'circle') { ctx.lineWidth = d; ctx.stroke(); } else ctx.fill();
      });
      const r = this.trim(x0 - 1, y0 - 1, x0 + size + 1, y0 + size + 1);
      if (r) this.letters.push(...r);
      return;
    }
    const n = 'value' in el && el.value ? el.value : [...el.parentElement.children].filter((c) => c.tagName === 'LI').indexOf(el) + (el.parentElement.start || 1);
    const type = cs.listStyleType;
    const text = (type === 'lower-alpha' ? String.fromCharCode(96 + n) : type === 'lower-roman' ? ROMAN[n - 1] || n : String(n)) + '.';
    measureCtx.font = s.font;
    const end = left - measureCtx.measureText(' ').width;
    this.run([{ text, x0: end - measureCtx.measureText(text).width, x1: end, top: line.top * d, bottom: line.bottom * d }], { ...s, fill });
  }

  firstLine(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (!/\S/.test(walker.currentNode.data)) continue;
      this.range.selectNodeContents(walker.currentNode);
      const r = this.rectsOf(this.range)[0];
      if (r) return r;
    }
    return null;
  }

  pseudo(el, cs, rect, which) {
    const ps = getComputedStyle(el, which);
    if (ps.content === 'none' || ps.content === 'normal' || ps.display === 'none' || ps.visibility !== 'visible') return;
    const opacity = px(ps.opacity);
    if (!opacity) return;
    const w = px(ps.width), h = px(ps.height);
    const inX = rect.left + px(cs.borderLeftWidth), inY = rect.top + px(cs.borderTopWidth);
    let x = inX + px(cs.paddingLeft), y = inY + px(cs.paddingTop);
    if (cs.display === 'inline' && ps.position === 'static') {
      const lines = this.rectsOf(el), line = which === '::after' ? lines[lines.length - 1] : lines[0];
      if (!line) return;
      x = which === '::after' ? line.right - px(cs.paddingRight) - px(ps.marginRight) - w : line.left + px(cs.paddingLeft) + px(ps.marginLeft);
      y = line.top;
    }
    if (ps.position === 'absolute') {
      if (cs.position === 'static') return;
      x = inX + px(ps.left) + px(ps.marginLeft); y = inY + px(ps.top) + px(ps.marginTop);
    }
    const shift = ps.translate && ps.translate !== 'none' ? ps.translate.split(' ') : null;
    if (shift) {
      x += shift[0].endsWith('%') ? px(shift[0]) / 100 * w : px(shift[0]);
      if (shift[1]) y += shift[1].endsWith('%') ? px(shift[1]) / 100 * h : px(shift[1]);
    }
    const saved = this.alpha;
    this.alpha *= opacity;
    const text = /^"(.*)"$/s.exec(ps.content)?.[1];
    if (text) {
      if (ps.position === 'absolute' && /\S/.test(text)) {
        const s = this.style(null, ps), d = this.dpr;
        this.box(ps, null, this.snap({ left: x, top: y, right: x + w, bottom: y + h }));
        measureCtx.font = s.font;
        const m = measureCtx.measureText(text), tall = Math.round(m.fontBoundingBoxAscent) + Math.round(m.fontBoundingBoxDescent);
        const left = (x + px(ps.borderLeftWidth) + px(ps.paddingLeft)) * d;
        const top = (y + px(ps.borderTopWidth) + px(ps.paddingTop)) * d + ((px(ps.lineHeight) * d || tall) - tall) / 2;
        this.run([{ text, x0: left, x1: left + m.width, top, bottom: top + tall }], s);
      }
    } else if (w && h) {
      const mask = cssUrl(ps.maskImage || ps.webkitMaskImage || ''), fill = cssUrl(ps.backgroundImage);
      if (mask) this.icon(mask, ps, x, y, w, h);
      else if (fill) this.strip(fill, ps, x, y, w, h);
      else if (ps.transform === 'none') this.box(ps, null, this.snap({ left: x, top: y, right: x + w, bottom: y + h }));
    }
    this.alpha = saved;
  }

  icon(url, ps, x, y, w, h) {
    if (isClear(ps.backgroundColor) || foreign(url)) return;
    const { img, ready } = image(url), d = this.dpr, color = ps.backgroundColor;
    this.pending.push(ready);
    const m = ps.transform !== 'none' ? new DOMMatrix(ps.transform) : null;
    const reach = m ? 1.5 : 1;
    const cx = (x + w / 2) * d, cy = (y + h / 2) * d, sw = w * d, sh = h * d;
    const fit = /contain/.test(ps.maskSize || ps.webkitMaskSize || '') ? Math.min(sw, sh) : null;
    this.op(LAYER_BOX, cx - sw / 2 * reach, cy - sh / 2 * reach, cx + sw / 2 * reach, cy + sh / 2 * reach, (ctx) => {
      if (!img.naturalWidth) return;
      const iw = Math.ceil(fit ?? sw), ih = Math.ceil(fit ?? sh);
      const tint = new OffscreenCanvas(iw, ih), t = tint.getContext('2d');
      t.drawImage(img, 0, 0, iw, ih);
      t.globalCompositeOperation = 'source-in';
      t.fillStyle = color;
      t.fillRect(0, 0, iw, ih);
      ctx.translate(cx, cy);
      if (m) ctx.transform(m.a, m.b, m.c, m.d, m.e * d, m.f * d);
      ctx.drawImage(tint, -(fit ?? sw) / 2, -(fit ?? sh) / 2, fit ?? sw, fit ?? sh);
    }) && this.cover(cx - sw / 2, cy - sh / 2, cx + sw / 2, cy + sh / 2);
  }

  /* For the footer's greebles; the fade mirrors their mask in extra.css */
  strip(url, ps, x, y, w, h) {
    if (foreign(url)) return;
    const { img, ready } = image(url), d = this.dpr;
    this.pending.push(ready);
    const size = ps.backgroundSize.split(' ').map((v) => px(v) * d);
    const [x0, y0, x1, y1] = this.snap({ left: x, top: y, right: x + w, bottom: y + h });
    const faded = /gradient/.test(ps.maskImage || ps.webkitMaskImage || '');
    this.op(LAYER_BOX, x0, y0, x1, y1, (ctx) => {
      if (!img.naturalWidth) return;
      const tw = size[0] || img.naturalWidth * d, th = size[1] || img.naturalHeight * d;
      const tmp = new OffscreenCanvas(x1 - x0, y1 - y0), t = tmp.getContext('2d');
      for (let b = 0; b < y1 - y0; b += th) for (let a = 0; a < x1 - x0; a += tw) t.drawImage(img, a, b, tw, th);
      if (faded) {
        const g = t.createLinearGradient(0, 0, x1 - x0, 0);
        g.addColorStop(0, 'transparent'); g.addColorStop(0.1, '#000'); g.addColorStop(0.9, '#000'); g.addColorStop(1, 'transparent');
        t.globalCompositeOperation = 'destination-in';
        t.fillStyle = g;
        t.fillRect(0, 0, x1 - x0, y1 - y0);
      }
      ctx.drawImage(tmp, x0, y0);
    }) && this.cover(x0, y0, x1, y1);
  }

  style(el, cs) {
    let s = el && this.styles.get(el);
    if (s) return s;
    const d = this.dpr, size = px(cs.fontSize) * d;
    const font = `${cs.fontStyle} ${cs.fontWeight} ${size}px ${cs.fontFamily}`;
    const box = fontBox(cs);
    s = {
      font, size, ascent: box.ascent * d, height: box.height, italic: cs.fontStyle !== 'normal', fill: cs.webkitTextFillColor || cs.color,
      spacing: px(cs.letterSpacing) * d,
      stroke: px(cs.webkitTextStrokeWidth) * d, strokeColor: cs.webkitTextStrokeColor,
      lineHeight: px(cs.lineHeight) * d, transform: cs.textTransform, shadow: cs.textShadow,
    };
    if (el) this.styles.set(el, s);
    return s;
  }

  underlineOf(el) {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (/underline/.test(cs.textDecorationLine)) return { cs };
      if (cs.display !== 'inline') return null;
    }
    return null;
  }

  * text(node, el, cs, box) {
    const { range } = this, d = this.dpr;
    range.selectNodeContents(node);
    const whole = this.rectOf(range.getBoundingClientRect()), [c0, d0, c1, d1] = this.clip;
    if (!whole.width || whole.bottom * d <= d0 || whole.top * d >= d1 || whole.right * d <= c0 || whole.left * d >= c1) return;
    const data = node.data, odd = data.replace(/[\x00-\x7f\u2013-\u201d]+/g, '');
    let s = this.style(el, cs);
    /* A symbol from another font stretches the whole line's box in Firefox */
    if (odd && Math.abs(range.getClientRects()[0].height - s.height) > 0.5) s = { ...s, ascent: fontBox(cs, odd).ascent * d };
    const line = this.underlineOf(el);
    let ellipsisAt = Infinity;
    if (cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth) {
      measureCtx.font = s.font;
      ellipsisAt = (box.right - px(cs.paddingRight)) * d - measureCtx.measureText('…').width;
    }
    const glow = s.shadow !== 'none' ? { el, runs: [], cuts: [], s, clip: this.clip, alpha: this.alpha } : null;
    let run = [], last = -1, count = 0;
    const flush = () => { if (run.length) this.line(run, s, line, glow); run = []; };
    for (const m of data.matchAll(/\S+/g)) {
      if (++count % 8 === 0) yield;
      const start = m.index, end = start + m[0].length;
      range.setStart(node, start); range.setEnd(node, end);
      const rects = this.rectsOf(range);
      if (rects.length !== 1) {
        flush();
        let i = start;
        for (const letter of lettersOf(m[0])) {
          range.setStart(node, i); range.setEnd(node, i += letter.length);
          const r = this.rectsOf(range)[0];
          if (r?.width) this.run([this.piece(cased(letter, s.transform), r)], s, null, glow);
        }
        continue;
      }
      const r = rects[0];
      if (r.bottom * d <= d0 || r.top * d >= d1) { flush(); continue; }
      if (r.right * d > ellipsisAt) {
        flush();
        this.cutWord(node, start, end, s, ellipsisAt, glow);
        break;
      }
      if (run.length && Math.abs(r.top - last) > 1) flush();
      last = r.top;
      run.push(this.piece(cased(m[0], s.transform), r));
    }
    flush();
    if (glow?.runs.length) this.glow(glow);
  }

  piece(text, r) {
    const d = this.dpr;
    return { text, x0: r.left * d, x1: r.right * d, top: r.top * d, bottom: r.bottom * d };
  }

  /* Firefox rounds each word's place, so its words draw alone; others lay letters along the whole line */
  line(words, s, under, glow) {
    const nudge = this.nudge(words, s);
    if (GECKO || Math.abs(nudge) > 0.12) {
      words.forEach((w, i) => this.run([w], s, under, glow, this.nudge([w], s), words[i + 1]));
    } else this.run(words, s, under, glow, nudge);
  }

  /* Letter spacing in device px that makes up for the page rounding every advance */
  nudge(words, s) {
    const text = words.map((w) => w.text).join(' ');
    measureCtx.font = s.font;
    if ('letterSpacing' in measureCtx) measureCtx.letterSpacing = `${s.spacing}px`;
    return (words.at(-1).x1 - words[0].x0 - measureCtx.measureText(text).width) / text.length;
  }

  cutWord(node, start, end, s, limit, glow) {
    const { range } = this, d = this.dpr;
    let last = null, i = start;
    for (const letter of lettersOf(node.data.slice(start, end))) {
      range.setStart(node, start); range.setEnd(node, i + letter.length);
      const r = this.rectOf(range.getBoundingClientRect());
      if (r.right * d > limit) break;
      last = r;
      i += letter.length;
    }
    const r = last || (range.setStart(node, start), range.setEnd(node, start), this.rectOf(range.getBoundingClientRect()));
    const text = node.data.slice(start, last ? i : start) + '…';
    this.run([{ text: cased(text, s.transform), x0: r.left * d, x1: limit + s.size, top: r.top * d, bottom: r.bottom * d }], s, null, glow);
  }

  run(words, s, under = null, glow = null, nudge = 0, after = null) {
    const first = words[0], end = words.at(-1), { top, bottom } = first;
    const text = words.map((w) => w.text).join(' '), x = first.x0, y = top + s.ascent;
    const spare = Math.max((s.lineHeight - (bottom - top)) / 2, 0);
    const up = Math.ceil(Math.min(spare, s.size * 0.3) + s.stroke), down = Math.ceil(Math.min(spare, s.size * 0.35) + s.stroke);
    const lead = Math.ceil(s.size * 0.09 + s.stroke), tail = Math.ceil(s.size * (s.italic ? 0.28 : 0.09) + s.stroke);
    const stop = after ? after.x0 : end.x1;
    const line = under && this.underline(under.cs, x, stop, y);
    const drawn = this.op(LAYER_TEXT, x - lead, top - up, Math.max(end.x1 + tail, stop), bottom + down, (ctx) => {
      setFont(ctx, s, nudge);
      if (line) this.drawUnderline(ctx, line, text, x, y);
      ctx.fillStyle = s.fill;
      ctx.fillText(text, x, y);
      if (s.stroke) { ctx.lineWidth = s.stroke; ctx.strokeStyle = s.strokeColor; ctx.lineJoin = 'miter'; ctx.strokeText(text, x, y); }
    });
    if (!drawn) return;
    if (glow) glow.runs.push({ text, x, y, nudge });
    const y0 = Math.round(top) - up, y1 = Math.round(bottom) + down;
    words.forEach((w, k) => {
      const cuts = letterCuts(s, w.text), n = cuts.length - 1, next = words[k + 1] || after;
      const wide = w.x1 - w.x0;
      for (let i = 0; i < n; i++) {
        const a = i ? Math.round(w.x0 + wide * cuts[i]) : Math.floor(w.x0) - lead;
        const b = i < n - 1 ? Math.round(w.x0 + wide * cuts[i + 1]) : next ? Math.floor(next.x0) - lead : Math.ceil(w.x1) + tail;
        const r = b > a && this.trim(a, y0, b, y1);
        if (!r) continue;
        if (!k && !i) this.part(r);
        this.letters.push(r[0], r[1], r[2], r[3]);
        if (glow) glow.cuts.push(r[0], r[2], (r[0] + r[2]) / 2, (r[1] + r[3]) / 2);
      }
    });
  }

  /* Neighboring quads are trimmed to meet, because a pixel under both blends twice */
  part(r) {
    const { letters } = this, p = letters.length - 4;
    if (p < 0 || letters[p] >= r[0] || letters[p + 2] <= r[0] || letters[p + 1] >= r[3] || letters[p + 3] <= r[1]) return;
    if (letters[p + 1] >= r[1] && letters[p + 3] <= r[3]) letters[p + 2] = r[0];
    else if (r[1] >= letters[p + 1] && r[3] <= letters[p + 3] && letters[p + 2] < r[2]) r[0] = letters[p + 2];
  }

  underline(cs, x0, x1, baseline) {
    const d = this.dpr, size = px(cs.fontSize) * d;
    const thick = cs.textDecorationThickness.endsWith('px') ? px(cs.textDecorationThickness) * d : Math.max(size / 10, 1);
    const gap = cs.textUnderlineOffset.endsWith('px') ? px(cs.textUnderlineOffset) * d : GECKO ? size * 0.05 : Math.max(Math.ceil(thick / 2), 1);
    return { x0, x1, y: baseline + gap, thick, dotted: cs.textDecorationStyle === 'dotted', color: cs.textDecorationColor, skip: cs.textDecorationSkipInk !== 'none' };
  }

  drawUnderline(ctx, u, text, x, y) {
    const h = Math.max(Math.floor(u.thick), 1), y0 = Math.floor(u.y);
    ctx.fillStyle = u.color;
    if (u.dotted) this.drawDots(ctx, u);
    else ctx.fillRect(u.x0, y0, u.x1 - u.x0, h);
    if (!u.skip) return;
    ctx.save();
    ctx.beginPath(); ctx.rect(u.x0 - 2, y0, u.x1 - u.x0 + 4, h); ctx.clip();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000';
    for (let i = -2; i <= 2; i++) ctx.fillText(text, x + i * u.thick / 2, y);
    ctx.restore();
  }

  /* Firefox and WebKit draw dotted underlines as short dashes, Chromium as disks from 2.5 device px thick */
  drawDots(ctx, u) {
    const wide = u.x1 - u.x0;
    if (GECKO || WEBKIT || u.thick < 2.5) {
      const step = GECKO ? 1 : Math.max(Math.round(WEBKIT ? u.thick * 0.625 : u.thick), 1);
      const [top, tall] = GECKO ? (this.dpr > 1 ? [u.y + 0.95, 0.69] : [Math.floor(u.y), 1]) : WEBKIT ? [Math.round(u.y), step] : [Math.floor(u.y) - u.thick / 2, u.thick];
      for (let a = Math.floor(u.x0); a < u.x1; a += step * 2) ctx.fillRect(a, top, Math.min(step, u.x1 - a), tall);
      return;
    }
    const size = Math.floor(u.thick), gaps = Math.max(Math.round((wide - size) / (u.thick * 2)), 1), y = Math.floor(u.y) + u.thick / 2;
    ctx.beginPath();
    for (let i = 0; i <= gaps; i++) { const a = u.x0 + size / 2 + (wide - size) * i / gaps; ctx.moveTo(a + size / 2, y); ctx.arc(a, y, size / 2, 0, 7); }
    ctx.fill();
  }

  /* One block per line; each letter carries a strip of it */
  glow({ el, runs, cuts, s, clip, alpha }) {
    if (!cuts.length) return;
    const d = this.dpr, margin = GLOW_MARGIN * d;
    const lines = new Map();
    for (const r of runs) { const k = Math.round(r.y); if (!lines.has(k)) lines.set(k, []); lines.get(k).push(r); }
    let used = 0;
    for (const [y, words] of [...lines].sort((a, b) => a[0] - b[0])) {
      const mine = [];
      for (; used < cuts.length && Math.abs(cuts[used + 3] - (y - s.ascent / 2)) < s.size; used += 4) mine.push(cuts.slice(used, used + 4));
      if (!mine.length) continue;
      const y0 = Math.max(Math.floor(y - s.ascent - margin), clip[1]), y1 = Math.min(Math.ceil(y + s.size * 0.4 + margin), clip[3]);
      const x0 = Math.max(Math.floor(mine[0][0] - margin), clip[0]), x1 = Math.min(Math.ceil(mine.at(-1)[1] + margin), clip[2]);
      if (x1 > x0 && y1 > y0) this.glows.push({ el, x0, y0, x1, y1, words, s, alpha, cuts: mine });
    }
  }

  /* ctx's origin is the region's corner; false when nothing was drawn */
  paint(ctx, layer, rx, ry, rw, rh) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, rw, rh);
    let any = false;
    for (const o of this.ops[layer]) {
      if (o.x1 <= rx || o.y1 <= ry || o.x0 >= rx + rw || o.y0 >= ry + rh) continue;
      any = true;
      ctx.save();
      ctx.translate(-rx, -ry);
      if (o.path) ctx.clip(o.path);
      if (o.holes) ctx.clip(o.holes, 'evenodd');
      ctx.globalAlpha = o.alpha;
      o.draw(ctx, rx);
      ctx.restore();
    }
    return any;
  }

  /* Read late, because the glow pulses until the lever is held */
  shadowsOf(el) {
    const d = this.dpr;
    return [...getComputedStyle(el).textShadow.matchAll(new RegExp(`(${COLOR.source}) (-?[\\d.]+)px (-?[\\d.]+)px ([\\d.]+)px`, 'g'))]
      .map((m) => ({ color: m[1], dx: m[2] * d, dy: m[3] * d, blur: m[4] * d })).filter((v) => !isClear(v.color)).reverse();
  }

  * paintGlow(ctx, g) {
    const OFF = 30000;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, g.x1 - g.x0, g.y1 - g.y0);
    for (const sh of this.shadowsOf(g.el)) {
      ctx.save();
      ctx.translate(-g.x0, -g.y0);
      ctx.globalAlpha = g.alpha;
      ctx.shadowColor = sh.color; ctx.shadowBlur = sh.blur;
      ctx.shadowOffsetX = OFF + sh.dx; ctx.shadowOffsetY = sh.dy;
      ctx.fillStyle = '#000';
      for (const w of g.words) { setFont(ctx, g.s, w.nudge); ctx.fillText(w.text, w.x - OFF, w.y); }
      ctx.restore();
      yield;
    }
  }
}

const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];

function setFont(ctx, s, nudge) {
  ctx.font = s.font;
  ctx.textBaseline = 'alphabetic';
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${s.spacing + nudge}px`;
}

function cased(text, transform) {
  if (transform === 'uppercase') return text.toUpperCase();
  if (transform === 'lowercase') return text.toLowerCase();
  if (transform === 'capitalize') return text.charAt(0).toUpperCase() + text.slice(1);
  return text;
}

function shapePath(s) {
  const v = (name) => s[name].baseVal.value;
  if (s.tagName === 'path') return new Path2D(s.getAttribute('d'));
  const p = new Path2D();
  if (s.tagName === 'circle') p.arc(v('cx'), v('cy'), v('r'), 0, 7);
  else if (s.tagName === 'ellipse') p.ellipse(v('cx'), v('cy'), v('rx'), v('ry'), 0, 0, 7);
  else if (s.tagName === 'rect') p.roundRect(v('x'), v('y'), v('width'), v('height'), v('rx') || 0);
  else if (s.tagName === 'line') { p.moveTo(v('x1'), v('y1')); p.lineTo(v('x2'), v('y2')); }
  else {
    const pts = [...s.points];
    pts.forEach((q, i) => (i ? p.lineTo(q.x, q.y) : p.moveTo(q.x, q.y)));
    if (s.tagName === 'polygon') p.closePath();
  }
  return p;
}
