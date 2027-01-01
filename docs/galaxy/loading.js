const screen = document.getElementById('gx-loading');
const exit = document.getElementById('gx-loading-exit');
const ui = document.querySelector('.gx-ui');

const FADE_MS = 1200;
let dropTimer = 0;

function drop() {
  if (screen.classList.contains('fade-out')) screen.remove();
}

screen.addEventListener('transitionend', (e) => { if (e.target === screen) drop(); });

export function showLoading(text, onExit) {
  clearTimeout(dropTimer);
  document.activeElement?.blur();
  ui.inert = true;
  exit.hidden = !onExit;
  exit.onclick = onExit;
  screen.classList.remove('fade-out');
  screen.inert = false;
  if (!screen.isConnected) document.body.prepend(screen);
  window.gxBoot.restart(text);
}

export function liftLoading() {
  ui.inert = false;
  window.gxBoot.done();
  screen.classList.add('fade-out');
  screen.inert = true;
  /* A hidden tab runs no transition */
  clearTimeout(dropTimer);
  dropTimer = setTimeout(drop, FADE_MS);
}

/* The timeout is for a hidden tab, which never runs a frame */
export function painted() {
  return new Promise((resolve) => {
    setTimeout(resolve, 150);
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}
