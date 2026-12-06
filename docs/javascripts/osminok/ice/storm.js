import { color, exp, max, min } from 'three/tsl';
import { SKYLIGHT } from '../core/index.js';
import { ICE_PALETTE } from './palette.js';


// m; how far one strike's light spreads sideways through cloud and ice
const FLASH_SPREAD = 60;
// Light under the ice per unit of sky light, so the kit's default level 0.3 reads as a dim storm
const SKY_GAIN = 1.6;

/* Lightning reaching the ice at world x (a node), 0 to about 1.1: a soft knee, so a close strike near 2 blazes
   without flattening everything to white, then the falloff around flashX */
export function flashAt(x) {
  const d = x.sub(SKYLIGHT.flashX).mul(1 / FLASH_SPREAD);
  const f = SKYLIGHT.flash.div(SKYLIGHT.flash.mul(0.4).add(1));
  return f.mul(exp(d.mul(d).negate()).mul(0.7).add(0.3));
}

/* Sky light reaching the top of the ice at world x (a node): storm level, lightning (scaled by `flash`, a JS
   number), and aurora */
export function skyAt(x, flash = 1) {
  const strike = color(ICE_PALETTE.flashLight).mul(SKYLIGHT.flashColor).mul(flashAt(x));
  return color(ICE_PALETTE.stormLight).mul(SKYLIGHT.level).add(flash === 1 ? strike : strike.mul(flash))
    .add(SKYLIGHT.aurora).mul(SKY_GAIN);
}

/* Under-ice light on ice of 0–1 thinness (a node, or a JS number folded here): water-scattered ambient plus what
   the ice transmits */
export const iceLight = (sky, thin) => sky.mul(typeof thin === 'number' ? thin * 0.6 + 0.4 : thin.mul(0.6).add(0.4)).add(0.3);

/* Per channel, bright values roll off toward 1 without clipping */
export function knee(c) {
  const over = max(c.sub(0.7), 0);
  return min(c, 0.7).add(over.div(over.mul(3.2).add(1)));
}
