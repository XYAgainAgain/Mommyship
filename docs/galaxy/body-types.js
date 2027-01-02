const MK_COLOR_NAMES = {
  O: 'Blue', B: 'Blue-White', A: 'White', F: 'Yellow-White',
  G: 'Yellow', K: 'Orange', M: 'Red',
  L: 'Brown Dwarf', T: 'Brown Dwarf', Y: 'Brown Dwarf',
  C: 'Carbon Star', WN: 'Wolf-Rayet', WC: 'Wolf-Rayet', WO: 'Wolf-Rayet',
  DA: 'White Dwarf', DB: 'White Dwarf', SD: 'Subdwarf',
  TT: 'T Tauri', PSR: 'Pulsar', SGR: 'Magnetar',
};
const MK_LUM_NAMES = { I: 'Supergiant', II: 'Bright Giant', III: 'Giant', IV: 'Subgiant', V: 'Dwarf' };

/* "K5V" → "Orange Dwarf" */
export function mkDescriptor(raw) {
  if (!raw) return '';
  const parsed = parseMKDropdown(raw);
  if (!parsed.type) return raw.toUpperCase();
  const color = MK_COLOR_NAMES[parsed.type] || parsed.type;
  if (['L','T','Y','C','WN','WC','WO','DA','DB','TT','PSR','SGR','SD'].includes(parsed.type)) return color;
  /* A hot main-sequence star would read as a white dwarf */
  const lum = parsed.lum === 'V' && !'GKM'.includes(parsed.type) ? 'Star' : MK_LUM_NAMES[parsed.lum] || '';
  return lum ? (color + ' ' + lum) : color;
}

export function parseMKDropdown(raw) {
  if (!raw) return { type: '', sub: '', lum: '' };
  const s = raw.trim().toUpperCase();
  if (s === 'PSR' || s === 'SGR') return { type: s, sub: '', lum: '' };
  if (s.startsWith('TT')) return { type: 'TT', sub: '', lum: '' };
  if (s.startsWith('SD')) {
    const inner = parseMKDropdown(s.slice(2));
    return { type: 'SD', sub: inner.sub, lum: inner.lum };
  }
  for (const prefix of ['WN', 'WC', 'WO', 'DA', 'DB']) {
    if (s.startsWith(prefix)) {
      const rest = s.slice(prefix.length);
      const digit = rest.match(/[0-9]/);
      return { type: prefix, sub: digit ? digit[0] : '', lum: '' };
    }
  }
  const letter = s.charAt(0);
  const digit = s.match(/\d(?:\.\d)?/);
  /* A suffix may follow, as in A7Vn */
  const lumMatch = s.match(/(IV|I{1,3}|V)[A-Z]*$/);
  return { type: letter, sub: digit ? digit[0] : '', lum: lumMatch ? lumMatch[1] : '' };
}

const subtypeOf = (body) => !body.subtype ? '' : body.subtype === 'wolf-rayet' ? body.subtype : body.subtype.replaceAll('-', ' ');

export function typeName(body) {
  const sub = subtypeOf(body);
  if (body.type === 'star') return sub && sub !== 'binary' ? sub : mkDescriptor(body.spectralClass) || 'star';
  if (!sub) return body.type;
  if (sub === 'gas' && body.type === 'planet') return 'gas giant';
  return sub === 'port' || body.type === 'anomaly' ? sub : `${sub} ${body.type}`;
}

/* Search synonyms */
const ALSO = {
  planet: 'world', moon: 'world',
  ocean: 'water', ice: 'icy frozen', volcanic: 'volcano lava', crystalline: 'crystal',
  terrestrial: 'rocky rock', fungal: 'fungus mushroom', evaporite: 'salt', port: 'spaceport', fueling: 'fuel gas', pulsar: 'neutron', magnetar: 'neutron',
  'baby star': 'protostar', city: 'ecumenopolis'
};
const split = (text) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/* 2: every word starts a word of the body's type. 1: some need its name. 0: no match, or a search too short to count. */
export function typeMatch(body, search) {
  const asked = split(search), name = split(body.name);
  if (!asked.some((w) => w.length > 2 || /^[a-z]+\d/.test(w))) return 0;
  const sub = subtypeOf(body), mk = body.type === 'star' ? body.spectralClass : '';
  const kind = split([body.type, sub, typeName(body), mkDescriptor(mk), mk, ALSO[body.type], ALSO[sub]].filter(Boolean).join(' '));
  const starts = (words, w) => words.some((k) => k.startsWith(w) || w.length > 3 && w.endsWith('s') && k.startsWith(w.slice(0, -1)));
  if (!asked.some((w) => starts(kind, w)) || !asked.every((w) => starts(kind, w) || starts(name, w))) return 0;
  return asked.every((w) => starts(kind, w)) ? 2 : 1;
}
