// Zensical's scroll-spy also marks the section being read --passed; this class exempts it from the dimming
function updateCurrentTocItem() {
  var toc = document.querySelector(".md-sidebar--secondary .md-nav");
  if (!toc) return;

  toc.querySelectorAll(".md-nav__link--current").forEach(function(el) {
    el.classList.remove("md-nav__link--current");
  });

  var active = toc.querySelector(".md-nav__link--active");
  if (active) active.classList.add("md-nav__link--current");
}

var TEXT_SCALE_KEY = "mommyship-text-scale";
var FONT_KEY = "mommyship-font";
var TEXT_SCALE_MIN = 0.7;
var TEXT_SCALE_MAX = 1.5;
var TEXT_SCALE_STEP = 0.1;
var root = document.documentElement;

function getTextScale() {
  return parseFloat(getComputedStyle(root).getPropertyValue("--md-text-scale")) || 1;
}

function savePreference(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch (e) { /* localStorage unavailable */ }
}

/* Keeps the line under the header in place while change() reflows the page */
function holdPlace(change) {
  var header = document.querySelector(".md-header");
  var line = (header ? header.offsetHeight : 0) + 10;
  var anchor = window.scrollY > 0 && Array.from(document.querySelectorAll(".md-content :is(h1, h2, h3, h4, p, li, tr, img)")).find(function(el) {
    var box = el.getBoundingClientRect();
    return box.height > 0 && box.bottom > line;
  });
  var before = anchor && anchor.getBoundingClientRect();
  change();
  if (!anchor) return;
  var after = anchor.getBoundingClientRect();
  var read = Math.max(0, line - before.top) / before.height;
  window.scrollBy({ top: after.top - before.top + read * (after.height - before.height), behavior: "instant" });
}

function updateTextRocker() {
  var rocker = document.querySelector(".text-size-rocker");
  if (!rocker) return;
  var scale = getTextScale();
  var size = Math.round(scale * 100) + "%";
  var reset = rocker.querySelector('[data-text="reset"]');
  reset.textContent = size;
  reset.setAttribute("aria-label", size + " text size, reset");
  /* Not disabled, which drops the keyboard focus */
  rocker.querySelector('[data-text="decrease"]').setAttribute("aria-disabled", scale <= TEXT_SCALE_MIN);
  rocker.querySelector('[data-text="increase"]').setAttribute("aria-disabled", scale >= TEXT_SCALE_MAX);
  rocker.querySelector('[data-text="font"]').setAttribute("aria-pressed", root.dataset.font === "dyslexic");
}

function announceText(message) {
  var status = document.getElementById("text-status");
  if (status) status.textContent = message;
}

function adjustTextScale(action) {
  var scale = null;
  if (action !== "reset") {
    scale = getTextScale() + (action === "increase" ? TEXT_SCALE_STEP : -TEXT_SCALE_STEP);
    scale = Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, Math.round(scale * 10) / 10));
  }
  holdPlace(function() {
    if (scale === null) root.style.removeProperty("--md-text-scale");
    else root.style.setProperty("--md-text-scale", scale);
  });
  savePreference(TEXT_SCALE_KEY, scale);
  updateTextRocker();
  announceText(Math.round(getTextScale() * 100) + "% text size");
}

/* The last press; the font may still be loading */
var wantsDyslexic = root.dataset.font === "dyslexic";

function toggleFont() {
  var dyslexic = wantsDyslexic = !wantsDyslexic;
  /* Loaded first, so the page reflows once */
  (dyslexic ? document.fonts.load("1em OpenDyslexic") : Promise.resolve()).then(function() {
    if (dyslexic !== wantsDyslexic || dyslexic === (root.dataset.font === "dyslexic")) return;
    holdPlace(function() {
      if (dyslexic) root.dataset.font = "dyslexic";
      else delete root.dataset.font;
    });
    savePreference(FONT_KEY, dyslexic ? "dyslexic" : null);
    updateTextRocker();
    announceText(dyslexic ? "OpenDyslexic font" : "Standard font");
    /* The page jump retakes its snapshot on a resize, and can't see a font change */
    window.dispatchEvent(new Event("resize"));
  }, function() {
    if (!wantsDyslexic) return;
    wantsDyslexic = false;
    announceText("The OpenDyslexic font didn't load");
  });
}

var textRockerBound = false;

function bindTextRocker() {
  updateTextRocker();
  if (textRockerBound) return;
  var rocker = document.querySelector(".text-size-rocker");
  if (!rocker) return;
  textRockerBound = true;

  rocker.addEventListener("click", function(e) {
    var btn = e.target.closest("[data-text]");
    if (!btn || btn.getAttribute("aria-disabled") === "true") return;
    if (navigator.vibrate) navigator.vibrate(8);
    if (btn.dataset.text === "font") toggleFont();
    else adjustTextScale(btn.dataset.text);
  });
  rocker.addEventListener("keydown", function(e) {
    if (e.repeat && e.key === "Enter") e.preventDefault();
  });
  window.matchMedia("screen and (width < 45em)").addEventListener("change", updateTextRocker);
}

var smoothScroll = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function getScrollBehavior() {
  return smoothScroll ? "smooth" : "auto";
}

function navigateSection(direction) {
  var header = document.querySelector(".md-header");
  var headerH = header ? header.offsetHeight : 0;
  var content = document.querySelector(".md-content");
  if (!content) { followPageLink(direction); return; }

  var headings = content.querySelectorAll("h1, h2, h3");
  if (headings.length === 0) { followPageLink(direction); return; }

  var scrollTop = window.scrollY + headerH;
  var maxScroll = document.documentElement.scrollHeight - window.innerHeight;

  if (direction === 1) {
    if (window.scrollY >= maxScroll - 10) {
      followPageLink(direction);
      return;
    }
    for (var i = 0; i < headings.length; i++) {
      var pos = headings[i].getBoundingClientRect().top + window.scrollY;
      if (pos > scrollTop + 10) {
        window.scrollTo({ top: pos - headerH, behavior: getScrollBehavior() });
        return;
      }
    }
    followPageLink(direction);
  } else {
    if (window.scrollY <= 10) {
      followPageLink(direction);
      return;
    }
    for (var i = headings.length - 1; i >= 0; i--) {
      var pos = headings[i].getBoundingClientRect().top + window.scrollY;
      if (pos < scrollTop - 30) {
        window.scrollTo({ top: pos - headerH, behavior: getScrollBehavior() });
        return;
      }
    }
    followPageLink(direction);
  }
}

function followPageLink(direction) {
  var rel = direction === 1 ? "next" : "prev";
  var link = document.querySelector('link[rel="' + rel + '"]');
  if (!link) return;
  var href = link.getAttribute("href");
  if (direction === -1) href += "#__nav-bottom";
  window.location.href = href;
}

function handleNavBottom() {
  if (window.location.hash !== "#__nav-bottom") return;
  history.replaceState(null, "", window.location.pathname);
  var content = document.querySelector(".md-content");
  if (!content) return;
  var headings = content.querySelectorAll("h1, h2, h3");
  if (headings.length === 0) return;
  var last = headings[headings.length - 1];
  var header = document.querySelector(".md-header");
  var headerH = header ? header.offsetHeight : 0;
  var pos = last.getBoundingClientRect().top + window.scrollY;
  window.scrollTo({ top: pos - headerH, behavior: "auto" });
}

var scrollListenerBound = false;
var scrollTicking = false;

function onScrollThrottled() {
  if (scrollTicking) return;
  scrollTicking = true;
  requestAnimationFrame(function() { updateCurrentTocItem(); scrollTicking = false; });
}

var keyboardShortcutsBound = false;

function bindKeyboardShortcuts() {
  if (keyboardShortcutsBound) return;
  keyboardShortcutsBound = true;

  document.addEventListener("keydown", function(e) {
    if (e.target.matches("input, textarea, select, [contenteditable]")) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.repeat && "-+=0".includes(e.key)) return;

    switch (e.key) {
      case "-":
        adjustTextScale("decrease");
        break;
      case "+":
      case "=":
        adjustTextScale("increase");
        break;
      case "0":
        adjustTextScale("reset");
        break;
      case "ArrowRight":
        if (e.target.closest(".table-scrolls")) return;
        e.preventDefault();
        navigateSection(1);
        break;
      case "ArrowLeft":
        if (e.target.closest(".table-scrolls")) return;
        e.preventDefault();
        navigateSection(-1);
        break;
    }
  });
}

/* The abbr extension needs word boundaries, which [+], 100cr, and 2d5 don't have */
var NOTATION_SKIP = { CODE: 1, PRE: 1, SCRIPT: 1, STYLE: 1, ABBR: 1 };
var NOTATION_RE = /\[\+\]|\[-\]|(?<=\d)[kmb]?cr\b|\d+d5\b/g;
var NOTATION_TITLES = {
  "[+]": "Advantage \u2014 roll twice, take the better result",
  "[-]": "Disadvantage \u2014 roll twice, take the worse result",
  "cr": "Credits",
  "kcr": "Thousand credits",
  "mcr": "Million credits",
  "bcr": "Billion credits"
};

function notationTitle(token) {
  var dice = /^(\d+)d5$/.exec(token);
  if (!dice) return NOTATION_TITLES[token];
  return dice[1] === "1" ? "1d10 halved & rounded up" : dice[1] + "d10, each die halved & rounded up";
}

function wrapNotation() {
  /* Not .md-typeset: Zensical also puts it on nav labels, which come first */
  var content = document.querySelector(".md-content__inner");
  if (!content) return;

  var walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
    acceptNode: function(node) {
      if (NOTATION_SKIP[node.parentElement.tagName]) return NodeFilter.FILTER_REJECT;
      /* A /g regex's test() resumes from lastIndex */
      NOTATION_RE.lastIndex = 0;
      return NOTATION_RE.test(node.data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    }
  });

  var nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);

  nodes.forEach(function(textNode) {
    var frag = document.createDocumentFragment();
    var text = textNode.data;
    var lastIdx = 0;
    var match;
    NOTATION_RE.lastIndex = 0;
    while ((match = NOTATION_RE.exec(text)) !== null) {
      if (match.index > lastIdx) frag.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
      var abbr = document.createElement("abbr");
      abbr.setAttribute("data-title", notationTitle(match[0]));
      abbr.setAttribute("aria-description", notationTitle(match[0]));
      abbr.textContent = match[0];
      frag.appendChild(abbr);
      lastIdx = NOTATION_RE.lastIndex;
    }
    if (lastIdx < text.length) frag.appendChild(document.createTextNode(text.slice(lastIdx)));
    textNode.parentNode.replaceChild(frag, textNode);
  });
}

/* A clone sheds Zensical's hover listener, which pops an empty tooltip once title is gone */
function unifyAbbrTooltips() {
  document.querySelectorAll(".md-typeset abbr[title]").forEach(function(abbr) {
    var clean = abbr.cloneNode(true);
    clean.setAttribute("data-title", abbr.getAttribute("title"));
    /* Screen readers miss the ::after tooltip */
    clean.setAttribute("aria-description", abbr.getAttribute("title"));
    clean.removeAttribute("title");
    abbr.replaceWith(clean);
  });
}

function applyQuickGuideWidth() {
  var path = window.location.pathname;
  var el = document.querySelector(".md-content");
  if (!el) return;
  if (path.includes("quick-guide")) {
    el.style.maxWidth = "40rem";
    el.style.margin = "0 auto";
  } else {
    el.style.maxWidth = "";
    el.style.margin = "";
  }
}

/* Markdown can't colspan, so title rows and ———— bands arrive as one label plus padding cells */
function spanTableBands() {
  var FILLER = "————";
  var rows = document.querySelectorAll(".md-typeset table:not([class]) tr");
  for (var i = 0; i < rows.length; i++) {
    var cells = rows[i].children;
    if (cells.length < 2 || cells[0].hasAttribute("colspan")) continue;
    var label = cells[0].textContent.trim();
    if (!label) continue;
    /* A body row that ends in blanks is data, not a band */
    var blankOk = rows[i].parentElement.tagName === "THEAD";
    var isBand = true;
    for (var j = 1; j < cells.length; j++) {
      var text = cells[j].textContent.trim();
      if (text !== FILLER && !(blankOk && text === "")) { isBand = false; break; }
    }
    if (!isBand) continue;
    cells[0].setAttribute("colspan", cells.length);
    cells[0].classList.add("table-band");
    /* Markdown writes its alignment inline, which beats the stylesheet */
    cells[0].style.textAlign = "";
    while (cells.length > 1) rows[i].removeChild(cells[1]);
  }
}

/* In a frame, because marking a table can resize it */
var tableSizes = new ResizeObserver(function() {
  requestAnimationFrame(function() { document.querySelectorAll(".md-typeset__scrollwrap").forEach(markTable); });
});

function markTable(wrap) {
  var room = wrap.scrollWidth - wrap.clientWidth, scrolls = room > 1;
  wrap.classList.toggle("table-more", scrolls && wrap.scrollLeft < room - 1);
  if (scrolls === wrap.classList.contains("table-scrolls")) return;
  wrap.classList.toggle("table-scrolls", scrolls);
  if (!scrolls) {
    ["tabindex", "role", "aria-label"].forEach(function(name) { wrap.removeAttribute(name); });
    return;
  }
  /* "0 | Item | 25 | Item": a fixed first column would sit beside the wrong items */
  var dice = /^\d+(–\d+)?$/;
  wrap.classList.toggle("table-pairs", Array.from(wrap.querySelectorAll("tbody tr")).some(function(row) {
    return row.cells.length > 2 && dice.test(row.cells[0].textContent.trim()) && dice.test(row.cells[2].textContent.trim());
  }));
  wrap.tabIndex = 0;
  wrap.setAttribute("role", "region");
  for (var el = wrap; el && !/^H[1-6]$/.test(el.tagName);) el = el.previousElementSibling;
  wrap.setAttribute("aria-label", (el ? el.firstChild.textContent.trim() : "Table") + ", scrolls sideways");
}

function bindTableScroll() {
  tableSizes.disconnect();
  /* The column changes on rotation, the tables on a new text size */
  document.querySelectorAll(".md-content__inner, .md-typeset table:not([class])").forEach(function(el) { tableSizes.observe(el); });
}

document.addEventListener("scroll", function(e) {
  if (e.target.classList && e.target.classList.contains("table-scrolls")) markTable(e.target);
}, { capture: true, passive: true });

var TRAY_GROUPS = [".galacticity-control", ".text-size-rocker", ".open-page-control"];

function placeHeaderTray() {
  var tray = document.getElementById("header-tray");
  if (!tray) return;
  TRAY_GROUPS.forEach(function(sel) {
    var el = document.querySelector(sel);
    if (el && el.parentElement !== tray) tray.appendChild(el);
  });
}

/* Some mobile browsers only light-dismiss a popover on a real click, not a touch or scroll */
document.addEventListener("pointerdown", function(e) {
  var tray = document.getElementById("header-tray");
  if (!tray || !tray.matches(":popover-open")) return;
  if (e.target.closest("#header-tray, .header-tray__toggle")) return;
  tray.hidePopover();
}, { passive: true });

document$.subscribe(function() {
  updateCurrentTocItem();
  spanTableBands();
  bindTableScroll();
  placeHeaderTray();
  if (!scrollListenerBound) {
    scrollListenerBound = true;
    window.addEventListener("scroll", onScrollThrottled, { passive: true });
  }
  bindTextRocker();
  bindKeyboardShortcuts();
  handleNavBottom();
  wrapNotation();
  unifyAbbrTooltips();
  applyQuickGuideWidth();
  bindMassholeNav();
  bindFooterSplit();
  bindOpenPageSelect();
  bindCuckbloxGates();
});

var cuckbloxTyped = "";
var cuckbloxKeysBound = false;

function openCuckblox() {
  if (navigator.vibrate) navigator.vibrate(30);
  window.location.href = "/cuckblox/";
}

function bindCuckbloxGates() {
  if (!cuckbloxKeysBound) {
    cuckbloxKeysBound = true;
    document.addEventListener("keydown", function(e) {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.matches("input, textarea, select, [contenteditable]")) return;
      if (e.key.length !== 1) return;
      cuckbloxTyped = /^[a-z]$/i.test(e.key) ? (cuckbloxTyped + e.key.toUpperCase()).slice(-8) : "";
      if (cuckbloxTyped === "CUCKBLOX") openCuckblox();
    });
  }

  var footer = document.querySelector(".md-footer-meta");
  if (!footer || footer._cuckbloxBound) return;
  footer._cuckbloxBound = true;
  var timer = 0;
  var startX = 0;
  var startY = 0;
  function cancel() {
    clearTimeout(timer);
    timer = 0;
  }
  footer.addEventListener("pointerdown", function(e) {
    if (e.pointerType !== "touch" || e.target.closest("a, button")) return;
    startX = e.clientX;
    startY = e.clientY;
    cancel();
    timer = setTimeout(openCuckblox, 1500);
  });
  footer.addEventListener("pointermove", function(e) {
    if (timer && Math.hypot(e.clientX - startX, e.clientY - startY) > 10) cancel();
  });
  ["pointerup", "pointercancel", "pointerleave"].forEach(function(type) {
    footer.addEventListener(type, cancel);
  });
  /* Android opens its long-press menu partway through the hold */
  footer.addEventListener("contextmenu", function(e) {
    if (timer) e.preventDefault();
  });
}

/* pwa.js is a module, so its global can land after this script runs */
var openPageTries = 0;

function bindOpenPageSelect() {
  var sel = document.getElementById("open-page-select");
  if (!sel || sel._pwaBound) return;
  var api = window.mommyshipPWA;
  if (!api) {
    if (openPageTries++ < 20) setTimeout(bindOpenPageSelect, 250);
    return;
  }
  sel._pwaBound = true;
  sel.value = api.getOpenPage();
  sel.addEventListener("change", function() {
    api.setOpenPage(sel.value);
  });
}

var footerSplitObserver = null;

function bindFooterSplit() {
  var credits = document.querySelector(".footer-credits");
  if (!credits || credits._splitBound) return;
  credits._splitBound = true;
  var parts = credits.querySelectorAll(".footer-credits__part");
  if (parts.length < 2) return;
  if (footerSplitObserver) footerSplitObserver.disconnect();
  footerSplitObserver = new ResizeObserver(function() {
    credits.classList.toggle("footer-credits--split", parts[1].offsetTop > parts[0].offsetTop);
  });
  footerSplitObserver.observe(credits);
}

function bindMassholeNav() {
  var topic = document.querySelector('.md-header__topic');
  if (!topic) return;
  topic.style.cursor = document.querySelector('.osminok-ocean') ? '' : 'pointer';
  if (topic._massholebound) return;
  topic.addEventListener('click', function() {
    /* Checked per click: instant navigation keeps the header */
    if (document.querySelector('.osminok-ocean')) return;
    sessionStorage.setItem('mommyship-return-url', window.location.href);
    /* Absolute: __config.base goes stale under navigation.instant and 404s from nested pages */
    window.location.href = '/galaxy';
  });
  topic._massholebound = true;
}
