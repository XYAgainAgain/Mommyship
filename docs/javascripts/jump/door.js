const PAGE = new URL('../../galaxy', import.meta.url).href;
/* Needed on arrival, but missing from the page's preload lists */
const MAP_FILES = ['galaxy/arrive-warp.js', 'galaxy/galaxy.json', 'galaxy/textures/galaxy-glow-2k.webp', 'galaxy/textures/galaxy-light.webp'];
const LIT_KEY = 'mommyship-jump-light', RETURN_KEY = 'mommyship-return-url'; // Fly Home reads the second
const LIGHT_MS = 850, AHEAD_MS = 2500;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const put = (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* storage unavailable */ } };
const drop = (k) => { try { sessionStorage.removeItem(k); } catch { /* storage unavailable */ } };

export function createDoor({ lever, onPick, onClose }) {
  const ask = document.createElement('div');
  ask.className = 'jump-ask';
  ask.popover = 'manual';
  ask.setAttribute('role', 'dialog');
  ask.setAttribute('aria-modal', 'true');
  ask.setAttribute('aria-labelledby', 'jump-ask-title');
  ask.innerHTML = `<p id="jump-ask-title">2D or 3D?</p>
<div class="jump-ask__views"><button type="button" data-view="2d">2D</button><button type="button" data-view="3d">3D</button></div>`;
  const light = document.createElement('div');
  light.className = 'jump-light';
  light.popover = 'manual';
  light.setAttribute('aria-hidden', 'true');
  light.innerHTML = '<span></span>';
  const buttons = [...ask.querySelectorAll('button')];
  let up = false, waiting = false, entrance = null, trip = null;
  const shows = () => Number(getComputedStyle(ask).opacity) > 0.5;

  const asked = new Set();
  let lists = null, ruled = false;
  /* Prefetches get a time limit, because a busy page can hold them back */
  function ahead(files) {
    const fresh = files.map((f) => new URL(f, PAGE).href).filter((url) => !asked.has(url) && asked.add(url));
    if (navigator.connection?.saveData || !fresh.length) return Promise.resolve();
    const missed = (url) => asked.delete(url);
    if (!document.createElement('link').relList.supports('prefetch')) {
      return Promise.allSettled(fresh.map((url) => fetch(url, { priority: 'low' }).then((res) => { if (!res.ok) missed(url); }, () => missed(url))));
    }
    const links = fresh.map((href) => Object.assign(document.createElement('link'), { rel: 'prefetch', href }));
    const done = Promise.all(links.map((link) => new Promise((r) => { link.onload = r; link.onerror = () => { missed(link.href); link.remove(); r(); }; })));
    document.head.append(...links);
    return Promise.race([done, wait(AHEAD_MS)]);
  }
  async function readPage() {
    /* The bare address can answer with galaxy/index.html, which only redirects */
    const res = await fetch(`${PAGE}.html`, { priority: 'low' });
    if (!res.ok) throw new Error(`the galaxy page answered ${res.status}`);
    const html = await res.text();
    const styles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
    let named = { map: [], galaxy: [] };
    /* The dev server leaves the lists unfilled, which isn't JSON */
    try { named = JSON.parse(/window\.gxFiles = (\{.*?\});/.exec(html)[1]); } catch { /* unfilled */ }
    return { map: [...styles, ...named.map, ...MAP_FILES], galaxy: named.galaxy };
  }
  async function fetchAhead(view) {
    if (navigator.connection?.saveData) return;
    if (!ruled && HTMLScriptElement.supports?.('speculationrules')) {
      ruled = true;
      const rules = document.createElement('script');
      rules.type = 'speculationrules';
      /* Chromium matches the whole address, fragment included */
      rules.textContent = JSON.stringify({ prefetch: [{ urls: [`${PAGE}#2d`, `${PAGE}#3d`], eagerness: 'immediate' }] });
      document.head.append(rules);
    }
    lists ??= readPage();
    try {
      const files = await lists;
      const light = ahead(files.map);
      if (view !== '3d') await light;
      if (view === '3d' || up) ahead(files.galaxy);
    } catch (e) { lists = null; console.warn('Galaxy door could not fetch ahead:', e); }
  }

  const spared = (el) => el instanceof Element && (ask.contains(el) || lever.root.contains(el));
  function ring(step) {
    const stops = lever.input.checkVisibility() ? [...buttons, lever.input] : buttons;
    stops[(stops.indexOf(document.activeElement) + step + stops.length) % stops.length].focus({ preventScroll: true });
  }
  window.addEventListener('keydown', (e) => {
    if (!up || e.key !== 'Escape' && e.key !== 'Tab') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === 'Escape') onClose(); else if (shows()) ring(e.shiftKey ? -1 : 1);
  }, true);
  window.addEventListener('pointerdown', (e) => { if (up && !spared(e.target)) onClose(); }, true);
  for (const type of ['pointerover', 'focusin']) ask.addEventListener(type, (e) => { if (up && e.target.dataset?.view === '3d') fetchAhead('3d'); });
  ask.addEventListener('click', (e) => {
    const view = e.target.dataset?.view;
    if (!up || !view || !shows()) return;
    fetchAhead(view);
    onPick(view);
  });
  /* A held Enter that fires the lever repeats on the focused button */
  ask.addEventListener('keydown', (e) => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); });

  function place() {
    ask.style.translate = '';
    const a = ask.getBoundingClientRect(), b = lever.root.getBoundingClientRect();
    if (!b.width || a.right < b.left || a.left > b.right || a.top > b.bottom + 12) return;
    ask.style.translate = `0 ${Math.min(b.bottom + 12 - a.top, innerHeight - a.bottom - 12)}px`;
  }
  const focusFirst = () => { if (up && !ask.contains(document.activeElement)) buttons[0].focus({ preventScroll: true }); };
  function close() {
    if (!up) return;
    up = false;
    if (ask.contains(document.activeElement)) lever.input.focus({ preventScroll: true });
    ask.style.transition = shows() ? '' : 'none';
    entrance?.cancel();
    ask.hidePopover();
  }

  return {
    get up() { return up; },
    holds: (el) => ask.contains(el),
    /* Inside the open tray, because a click outside closes it */
    attach(home) { if (ask.parentNode !== home) home.append(ask, light); },
    open(unseen) {
      up = true;
      waiting = unseen;
      ask.style.opacity = unseen ? 0 : '';
      ask.showPopover();
      place();
      if (!unseen) focusFirst();
      fetchAhead('2d');
    },
    show() {
      if (!up || !waiting) return;
      waiting = false;
      ask.style.opacity = '';
      entrance = ask.animate({ opacity: [0, 1], scale: [0.94, 1] }, { duration: 350, easing: 'ease-out' });
      entrance.finished.then(focusFirst, () => {});
    },
    close,
    /* still: no light, here or on the next page */
    async leave(view, still) {
      close();
      const mine = trip = { tint: 0, sent: false };
      if (!still) {
        light.showPopover();
        /* The light can't cover the scroll bar, so it gets a tint */
        mine.tint = setTimeout(() => { document.documentElement.style.scrollbarColor = '#8f70ec #8f70ec'; }, LIGHT_MS * 0.85);
        const full = [
          light.animate({ opacity: [0, 1] }, { duration: LIGHT_MS, easing: 'cubic-bezier(0.6, 0, 0.9, 0.6)', fill: 'forwards' }),
          light.firstChild.animate({ scale: [0.3, 7.5] }, { duration: LIGHT_MS, easing: 'cubic-bezier(0.5, 0, 0.8, 0.4)', fill: 'forwards' }),
        ].map((a) => a.finished);
        /* Timers, because a hidden tab draws no frames */
        await Promise.race([Promise.allSettled(full), wait(LIGHT_MS * 1.5)]);
        await Promise.race([new Promise((r) => requestAnimationFrame(() => setTimeout(r))), wait(200)]);
        if (trip !== mine) return;
        put(LIT_KEY, String(Date.now()));
      }
      mine.sent = true;
      put(RETURN_KEY, location.href);
      location.assign(`${PAGE}#${view}`);
    },
    back() {
      if (trip) {
        clearTimeout(trip.tint);
        /* A slow load can still carry the visitor off later */
        if (trip.sent) { window.stop(); drop(LIT_KEY); drop(RETURN_KEY); }
        trip = null;
      }
      close();
      if (light.matches(':popover-open')) light.hidePopover();
      for (const a of light.getAnimations({ subtree: true })) a.cancel();
      document.documentElement.style.scrollbarColor = '';
    },
  };
}
