const STYLE = `
#osm-dev-toggle { position: fixed; inset: auto auto 0.6rem 0.6rem; z-index: 210; font: 12px/1.2 ui-monospace, monospace;
  color: #cfe; background: rgb(8 12 20 / 0.85); border: 1px solid #2a4a5a; border-radius: 6px; padding: 0.35rem 0.55rem; cursor: pointer; }
#osm-dev-toggle[aria-expanded="true"] { background: #2b6a7a; color: #fff; }
#osm-dev-panel { position: fixed; inset: auto auto 2.8rem 0.6rem; z-index: 210; inline-size: min(24rem, calc(100vw - 1.2rem));
  max-block-size: min(80dvh, 46rem); overflow: auto; overscroll-behavior: contain; background: rgb(8 12 20 / 0.92); color: #cfe;
  font: 12px/1.45 ui-monospace, monospace; border: 1px solid #2a4a5a; border-radius: 8px; padding: 0.4rem 0.6rem; }
#osm-dev-panel[hidden] { display: none; }
#osm-dev-panel details { border-block-start: 1px solid #1d3340; padding-block: 0.25rem; }
#osm-dev-panel summary { cursor: pointer; color: #9fd; }
#osm-dev-panel .row { display: grid; grid-template-columns: 7.5rem 1fr 3.6rem; gap: 0.4rem; align-items: center; margin-block: 0.15rem; }
#osm-dev-panel .row.wide { grid-template-columns: 7.5rem 1fr; }
#osm-dev-panel input[type="range"] { inline-size: 100%; accent-color: #41c8d4; }
#osm-dev-panel input[type="color"] { inline-size: 100%; block-size: 1.4rem; background: none; border: 1px solid #2f5566; }
#osm-dev-panel output { text-align: end; color: #ffe9a8; }
#osm-dev-panel button { font: inherit; color: #cfe; background: #13222c; border: 1px solid #2f5566; border-radius: 4px; padding: 0.2rem 0.45rem; margin: 0.1rem; cursor: pointer; }
#osm-dev-panel button[aria-pressed="true"] { background: #2b6a7a; color: #fff; }
#osm-dev-panel pre { margin: 0.3rem 0 0; white-space: pre-wrap; font: inherit; color: #9fd; }
`;

const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(2) : v.toPrecision(3));

/* api = { groups(): [{ title, open, rows }], actions(): [{ label, run }], readout(): string };
   a row is { label, kind: 'range' | 'color' | 'buttons', get, set, min, max, step, options } */
export function createPanel(api) {
  let toggle = null, panel = null, timer = 0;

  function row(r) {
    const el = document.createElement('div');
    el.className = r.kind === 'range' ? 'row' : 'row wide';
    const label = document.createElement('span');
    label.textContent = r.label;
    el.append(label);
    if (r.kind === 'range') {
      const input = Object.assign(document.createElement('input'), { type: 'range', min: r.min, max: r.max, step: r.step ?? (r.max - r.min) / 200 });
      const out = document.createElement('output');
      input.value = r.get();
      out.textContent = fmt(r.get());
      input.addEventListener('input', () => { r.set(+input.value); out.textContent = fmt(+input.value); });
      el.append(input, out);
    } else if (r.kind === 'color') {
      const input = Object.assign(document.createElement('input'), { type: 'color', value: r.get() });
      input.addEventListener('input', () => r.set(input.value));
      el.append(input);
    } else {
      const box = document.createElement('span');
      for (const [value, text] of r.options) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.setAttribute('aria-pressed', String(r.get() === value));
        b.addEventListener('click', () => { r.set(value); render(); });
        box.append(b);
      }
      el.append(box);
    }
    return el;
  }

  function render() {
    if (!panel) return;
    const open = new Set([...panel.querySelectorAll('details[open]')].map((d) => d.dataset.title));
    const first = panel.childElementCount === 0;
    panel.replaceChildren();
    for (const g of api.groups()) {
      const d = document.createElement('details');
      d.dataset.title = g.title;
      d.open = first ? !!g.open : open.has(g.title);
      const s = document.createElement('summary');
      s.textContent = g.title;
      d.append(s, ...g.rows.map(row));
      panel.append(d);
    }
    const bar = document.createElement('div');
    for (const a of api.actions()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = a.label;
      b.addEventListener('click', async () => { await a.run(); render(); });
      bar.append(b);
    }
    const pre = document.createElement('pre');
    pre.id = 'osm-dev-read';
    panel.append(bar, pre);
    tick();
  }

  function tick() {
    const pre = panel?.querySelector('#osm-dev-read');
    if (pre) pre.textContent = api.readout();
  }

  function setOpen(open) {
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    clearInterval(timer);
    if (open) { render(); timer = setInterval(tick, 500); }
  }

  return {
    mount() {
      if (!document.getElementById('osm-dev-style')) {
        const st = document.createElement('style');
        st.id = 'osm-dev-style';
        st.textContent = STYLE;
        document.head.append(st);
      }
      if (!toggle) {
        toggle = Object.assign(document.createElement('button'), { id: 'osm-dev-toggle', type: 'button', textContent: 'Ocean dev' });
        toggle.setAttribute('aria-controls', 'osm-dev-panel');
        toggle.setAttribute('aria-expanded', 'false');
        panel = Object.assign(document.createElement('div'), { id: 'osm-dev-panel', hidden: true });
        toggle.addEventListener('click', () => setOpen(panel.hidden));
      }
      if (!toggle.isConnected) document.body.append(toggle);
      if (!panel.isConnected) document.body.append(panel);
    },
    unmount() {
      clearInterval(timer);
      toggle?.remove();
      panel?.remove();
      toggle = panel = null;
      document.getElementById('osm-dev-style')?.remove();
    },
    /* Instant navigation can drop body children; the engine's observer calls this */
    reattach() {
      if (toggle && !toggle.isConnected) document.body.append(toggle);
      if (panel && !panel.isConnected) document.body.append(panel);
    },
    /* True from mount() to unmount(), even while instant navigation has the toggle detached */
    get mounted() { return !!toggle; },
    render,
    /* Redraws an open panel, so its controls show values the engine set by itself */
    refresh() { if (panel && !panel.hidden) render(); },
  };
}
