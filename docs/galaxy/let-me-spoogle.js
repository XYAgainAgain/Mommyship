import { PALETTE, POSES } from './let-me-spoogle-glove.js';

const styles = document.createElement('link');
styles.rel = 'stylesheet';
styles.href = new URL('./let-me-spoogle.css', import.meta.url).href;
await new Promise((resolve, reject) => {
  styles.onload = resolve;
  styles.onerror = () => reject(new Error('let-me-spoogle.css failed to load'));
  document.head.append(styles);
});

/* Earth against the cosmic microwave background */
const EARTH_KM_S = 370, KM_PER_LY = 9.4607e12;
/* s per Sploridian */
const GATOR_PACE = 1.69;

/* One significant digit, without an exponent */
const tiny = (n) => n.toFixed(Math.max(0, -n.toExponential(0).split('e')[1]));

/* Each takes the joke's length in s; null when the line makes no sense at that length */
const LINES = [
  () => 'Somewhere on a distant industrial moon, a worker was paid 0.005 credits to do that for you',
  (s) => `In the time that took, you traveled ${tiny(s * EARTH_KM_S / KM_PER_LY)}\u00a0light years IRL`,
  () => 'Mommyless behavior tbh',
  (s) => s < 2 * GATOR_PACE ? null : `While you were busy not typing, ${Math.floor(s / GATOR_PACE).toLocaleString('en-US')}\u00a0Sploridians were eaten by gators.`
];
const SEEN_KEY = 'mommyship-spoogle-lines';

/* No line repeats until every one has run */
function pickLine(seconds) {
  const texts = LINES.map((line) => line(seconds));
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(SEEN_KEY)) ?? []; } catch { }
  if (!Array.isArray(seen)) seen = [];
  const unseen = (list) => [...texts.keys()].filter((i) => texts[i] && !list.includes(i));
  let left = unseen(seen);
  if (!left.length) {
    left = unseen(seen.slice(-1));
    seen = [];
  }
  const i = left[Math.floor(Math.random() * left.length)];
  try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seen, i])); } catch { }
  return texts[i];
}

/* ms */
const SETTLE = 1000, DRIFT_TO_BAR = 2100, DRIFT_TO_RESULT = 1350, HOVER = 380;
const BEFORE_TYPING = 520, AFTER_TYPING = 900, LINE_GROW = 1100, LINE_FADE = 450;
const PECK_DOWN = 70, PECK_HOLD = 70, PECK_UP = 90, FIST_HOLD = 420, THUMB_RISE = 170, LINGER = 900, SINK = 1100;
/* CSS px */
const HOVER_GAP = 9;
/* ms */
const LETTER = 240, TYPING_MAX = 6200;
/* ms; twice through */
const readingTime = (text) => Math.max(3200, 900 + text.split(' ').length * 2 * 240);

const between = (low, high) => low + Math.random() * (high - low);

/* ms from the start at which each letter lands */
function typingTimes(letters) {
  const gaps = letters.map((_, i) => LETTER * between(0.55, 1.45) * (letters[i - 1] === ' ' ? 1.5 : 1) + (Math.random() < 0.12 ? between(180, 420) : 0));
  let at = 0;
  const times = gaps.map((gap) => at += gap);
  return times.map((time) => time * Math.min(1, TYPING_MAX / at));
}

const FLIGHT = 'cubic-bezier(0.45, 0, 0.15, 1)';
const glide = (t) => t * t * t * (t * (t * 6 - 15) + 10);

function tiredPath(from, to) {
  const dx = to.x - from.x, dy = to.y - from.y, far = Math.hypot(dx, dy) || 1;
  const loose = Math.min(1, far / 300), past = Math.min(20, far * 0.05), bow = far * between(0.05, 0.1);
  const near = { x: to.x + dx / far * past + 5 * loose, y: to.y + dy / far * past + 7 * loose };
  const frames = [];
  for (let i = 0; i <= 72; i++) {
    const t = i / 72;
    let x, y;
    if (t < 0.72) {
      const p = glide(t / 0.72), side = Math.sin(Math.PI * p) * bow, shake = Math.sin(t * 41) * 0.9 * loose * (1 - p);
      x = from.x + (near.x - from.x) * p - dy / far * side + shake;
      y = from.y + (near.y - from.y) * p + dx / far * side - shake;
    } else {
      const sag = Math.min(1, (t - 0.72) / 0.1) * 2 * loose, p = glide(Math.max(0, (t - 0.82) / 0.18));
      x = near.x + (to.x - near.x) * p;
      y = (near.y + sag) + (to.y - near.y - sag) * p;
    }
    frames.push({ translate: x.toFixed(1) + 'px ' + y.toFixed(1) + 'px' });
  }
  return frames;
}

/* Puts the pose's tip at the canvas's place; whole device px per art px keep it crisp */
function drawPose(canvas, name) {
  const { tip, grid } = POSES[name], rows = grid.trim().split('\n'), step = Math.max(1, Math.round(2 * devicePixelRatio)) / devicePixelRatio;
  canvas.width = rows[0].length;
  canvas.height = rows.length;
  canvas.style.cssText += ';width:' + canvas.width * step + 'px;height:' + canvas.height * step + 'px;left:' + -(tip[0] + 0.5) * step + 'px;top:' + -tip[1] * step + 'px';
  const c = canvas.getContext('2d');
  rows.forEach((row, y) => [...row].forEach((color, x) => {
    if (color === '.') return;
    c.fillStyle = PALETTE[color];
    c.fillRect(x, y, 1, 1);
  }));
}

/* Calls onPick after the pick, or only onEnd if it can't finish. Returns a function that ends it. */
export function play({ id, text, touch, closeList, onPick, onEnd }) {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const box = document.getElementById('gx-search');
  const input = document.getElementById('search-input');
  const list = document.getElementById('search-results');

  const layer = document.createElement('div');
  layer.className = 'gx-lms';
  layer.innerHTML = '<span class="gx-lms-ring" aria-hidden="true"></span><p class="gx-lms-line" role="status"></p><canvas class="gx-lms-glove" aria-hidden="true"></canvas>';
  document.body.append(layer);
  const [ring, line, glove] = layer.children;
  const pose = (name) => drawPose(glove, name);
  let at = { x: innerWidth * 0.66, y: innerHeight * 0.82 };

  let over = false, picked = false, timer = 0;
  /* Neither settles after stop(), since a canceled animation can report a finish */
  const wait = (ms) => new Promise((resolve) => { timer = setTimeout(resolve, ms); });
  const run = (el, frames, options) => new Promise((resolve) => {
    el.animate(frames, { fill: 'forwards', ...options }).onfinish = () => { if (!over) resolve(); };
  });

  const search = (value) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    /* An unfocused box doesn't follow its text */
    input.scrollLeft = input.scrollWidth;
  };
  const row = () => list.querySelector('[data-id="' + CSS.escape(id) + '"]');

  /* The aim is measured once, so a resize ends the act, except a phone's address bar, which changes only the height */
  const width = innerWidth, height = innerHeight;
  const onResize = () => { if (innerWidth !== width || (!touch && innerHeight !== height)) onEnd(); };
  addEventListener('resize', onResize);

  function freeBar() {
    removeEventListener('resize', onResize);
    box.classList.remove('gx-lms-typing');
    list.removeAttribute('aria-hidden');
  }
  function stop() {
    if (over) return;
    over = true;
    clearTimeout(timer);
    layer.remove();
    /* After the pick, the bar belongs to the visitor */
    if (picked) return;
    freeBar();
    search('');
    input.blur();
    closeList();
  }

  const spot = ({ x, y }) => x + 'px ' + y + 'px';
  function slide(to, options) {
    const frames = [{ translate: spot(at) }, { translate: spot(to) }];
    at = to;
    return run(glove, frames, options);
  }
  async function moveTo(to, ms) {
    const path = tiredPath(at, to);
    at = to;
    await run(glove, path, { duration: ms });
    await wait(HOVER);
  }
  async function press() {
    pose('press');
    ring.style.translate = spot(at);
    ring.animate([{ opacity: 0.9, scale: 0.2 }, { opacity: 0, scale: 1 }], { duration: 460, easing: 'ease-out' });
    await wait(230);
  }

  const ruler = document.createElement('canvas').getContext('2d');
  function caret(value) {
    const style = getComputedStyle(input), { left, right } = input.getBoundingClientRect();
    ruler.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    return Math.min(left + parseFloat(style.paddingLeft) + ruler.measureText(value).width, right - parseFloat(style.paddingRight));
  }

  async function act() {
    if (document.hidden) await new Promise((resolve) => document.addEventListener('visibilitychange', resolve, { once: true }));
    if (over) return;
    const began = performance.now();
    await wait(SETTLE);
    let from = input.getBoundingClientRect();

    if (!calm) {
      pose('point');
      glove.style.translate = spot(at);
      await run(glove, [{ opacity: 0 }, { opacity: 1 }], { duration: 350 });
      const bar = input.getBoundingClientRect();
      await moveTo({ x: bar.left + bar.width * 0.36, y: bar.top + bar.height * 0.56 }, DRIFT_TO_BAR);
      await press();
      box.classList.add('gx-lms-typing');
      if (!touch) input.focus({ preventScroll: true });
      /* Focus opens the whole list while a filter is on */
      closeList();
      pose('point');
      const low = bar.bottom + HOVER_GAP, tap = bar.bottom - HOVER_GAP;
      slide({ x: caret(''), y: low }, { duration: BEFORE_TYPING, easing: 'ease-in-out' });
      await wait(BEFORE_TYPING);
      const letters = [...text], times = typingTimes(letters), typing = performance.now();
      /* By the clock, because browsers stretch short timers */
      const until = (ms) => wait(Math.max(0, ms - (performance.now() - typing)));
      for (let typed = 0; typed < letters.length;) {
        await until(times[typed] - PECK_DOWN);
        slide({ x: caret(letters.slice(0, typed + 1).join('')), y: tap }, { duration: PECK_DOWN, easing: 'ease-in' });
        await until(times[typed]);
        const now = performance.now() - typing;
        do typed++; while (typed < letters.length && times[typed] <= now);
        search(letters.slice(0, typed).join(''));
        pose('press');
        await wait(PECK_HOLD);
        pose('point');
        slide({ x: at.x, y: low }, { duration: PECK_UP, easing: 'ease-out' });
      }
      await wait(AFTER_TYPING);

      /* Leaving the window closes the list */
      if (!row()) search(text);
      const target = row();
      if (target) {
        target.scrollIntoView({ block: 'nearest' });
        const { left, top, width, height } = from = target.getBoundingClientRect();
        await moveTo({ x: left + Math.min(110, width * 0.4), y: top + height * 0.6 }, DRIFT_TO_RESULT);
        target.classList.add('highlighted');
        await press();
      }
    }

    const said = pickLine((performance.now() - began) / 1000);
    picked = true;
    freeBar();
    line.style.top = document.querySelector('.gx-nav').getBoundingClientRect().bottom + 8 + 'px';
    line.textContent = said;
    /* Balanced text leaves its box too wide */
    const words = document.createRange();
    words.selectNodeContents(line);
    line.style.inlineSize = Math.ceil(words.getBoundingClientRect().width) + 'px';
    onPick();
    const to = line.getBoundingClientRect();
    const dx = from.left + from.width / 2 - to.left - to.width / 2, dy = from.top + from.height / 2 - to.top - to.height / 2;
    const corner = { x: to.right - 40, y: to.bottom - 6 };
    if (calm) {
      pose('thumb');
      glove.style.translate = spot(corner);
      glove.animate([{ opacity: 0 }, { opacity: 1 }], { duration: LINE_FADE, fill: 'forwards' });
      await run(line, [{ opacity: 0 }, { opacity: 1 }], { duration: LINE_FADE });
      await wait(readingTime(said));
      await run(layer, [{ opacity: 1 }, { opacity: 0 }], { duration: LINE_FADE });
      stop();
      return;
    }
    pose('fist');
    slide(corner, { duration: LINE_GROW, easing: FLIGHT });
    await run(line, [{ opacity: 0, translate: dx + 'px ' + dy + 'px', scale: Math.min(1, from.width / to.width) }, { opacity: 1, offset: 0.3 }, { opacity: 1, translate: '0 0', scale: 1 }], { duration: LINE_GROW, easing: FLIGHT });
    await wait(FIST_HOLD);
    pose('rising');
    await wait(THUMB_RISE);
    pose('thumb');
    await wait(readingTime(said) - FIST_HOLD);
    await run(line, [{ opacity: 0 }], { duration: LINE_FADE });
    await wait(LINGER);
    await slide({ x: at.x, y: innerHeight + 60 }, { duration: SINK, easing: 'cubic-bezier(0.5, 0, 0.9, 0.6)' });
    stop();
  }

  /* Or a screen reader hears the list change with every letter */
  list.setAttribute('aria-hidden', 'true');
  search('');
  closeList();
  act();
  return stop;
}
