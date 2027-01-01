/* #place, #2d/place, #3d/place, #2d, or #3d. The head script in galaxy.html reads the view the same way. */
/* A place is a body's id, ?id for the sassy version, or a search like spoogle=red+w&class=S,A&show=port&faction=cuck */
const SEARCH = /(?:^|&)(?:spoogle|show|class|faction)=/i;
const ESCAPED_KEY = /(^|&)(spoogle|show|class|faction)%3d/gi;
const FILTERS = ['class', 'show', 'faction'];
const TEXT_MAX = 100;

function decode(text) {
  try { return decodeURIComponent(text); } catch { return text; }
}

/* null when the place isn't a search. Filter values are unchecked, in lowercase. */
function readSearch(place) {
  if (!SEARCH.test(place)) return null;
  const parts = new Map();
  for (const [key, value] of new URLSearchParams(place)) parts.set(key.toLowerCase(), value.trim());
  const picks = Object.fromEntries(FILTERS.map((group) => [group, (parts.get(group) ?? '').toLowerCase().split(/\s*,\s*/).filter(Boolean)]));
  return { text: (parts.get('spoogle') ?? '').slice(0, TEXT_MAX), picks };
}

/* Each null when the address lacks it; sassy is the text after the question mark */
export function readAddress() {
  const raw = location.hash.slice(1), text = decode(raw);
  const [, view = null, sassy, rest] = /^(?:([23]d)(?:\/|$))?(\??)(.*)$/is.exec(text);
  /* Split before decoding, or an & inside the search ends it. Some apps escape the = too. */
  const search = sassy ? null
    : readSearch((raw.includes('=') ? raw : text).replace(/^[23]d(?:\/|%2f)/i, '').replace(ESCAPED_KEY, '$1$2='));
  const name = rest.trim();
  return {
    view: view?.toLowerCase() ?? null, search,
    id: !sassy && !search && name.toLowerCase() || null,
    sassy: sassy && name.slice(0, TEXT_MAX) || null
  };
}

export const bodyPlace = (id) => encodeURIComponent(id);
export const sassyPlace = (id) => '?' + encodeURIComponent(id);

export function searchPlace(text, picks) {
  const query = new URLSearchParams();
  if (text) query.set('spoogle', text);
  for (const group of FILTERS) if (picks[group].length) query.set(group, picks[group].join(','));
  /* Chat apps cut a period or comma off the end of a link, and some read * and _ as formatting */
  return query.toString().replaceAll('%2C', ',').replaceAll('*', '%2A').replaceAll('_', '%5F').replace(/[.,]$/, (c) => c === '.' ? '%2E' : '%2C');
}

export const hashFor = (view, place) => place ? view + '/' + place : view;

/* Replaces the entry, so the Back button doesn't fill up with bodies */
export function writeAddress(view, place) {
  const url = new URL(location.href);
  url.searchParams.delete('view');
  url.hash = hashFor(view, place);
  /* Safari throws past 100 calls in 30 seconds */
  try { history.replaceState(history.state, '', url); } catch { }
}

/* Leaves out the view, so it opens in the visitor's usual one */
export const linkTo = (place) => new URL('galaxy#' + place, document.baseURI).href;
