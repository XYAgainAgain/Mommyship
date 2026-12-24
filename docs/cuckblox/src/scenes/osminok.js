export const METERS_PER_LINE = 100;
export const SURFACE_LINES = 10;
export const PLUNGE_DEPTH = 200;
// The top of the Living Trenches
const FAINTEST_DEPTH = 7000;

/** In dive order, each starting at `from` meters, after the Osminok lore. */
export const DIVE_ZONES = [
  { id: 'surface', from: 0 },
  { id: 'twilight', from: 200 },
  { id: 'midnight', from: 1000 },
  { id: 'vents', from: 3000 },
  { id: 'crushing', from: 4000 },
  { id: 'trenches', from: 7000 },
  { id: 'forgotten', from: 12000 },
  { id: 'unknowable', from: 20000 },
];

export function depthFor(lines) {
  if (lines <= SURFACE_LINES) return Math.round((lines * PLUNGE_DEPTH) / SURFACE_LINES);
  return PLUNGE_DEPTH + (lines - SURFACE_LINES) * METERS_PER_LINE;
}

export function linesFor(depth) {
  if (depth <= PLUNGE_DEPTH) return Math.ceil((depth * SURFACE_LINES) / PLUNGE_DEPTH);
  return SURFACE_LINES + Math.ceil((depth - PLUNGE_DEPTH) / METERS_PER_LINE);
}

/** Share of a settled block's fill that survives. */
export const clarityAt = (depth) => 1 - 0.85 * Math.sqrt(Math.min(1, Math.max(0, depth - PLUNGE_DEPTH) / (FAINTEST_DEPTH - PLUNGE_DEPTH)));

export function zoneIndexAt(depth) {
  let i = 0;
  while (i + 1 < DIVE_ZONES.length && depth >= DIVE_ZONES[i + 1].from) i++;
  return i;
}
