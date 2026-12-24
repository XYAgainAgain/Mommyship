import { color, exp, max, min } from 'three/tsl';
import { SKYLIGHT } from '../core/index.js';
import { ICE_PALETTE } from './palette.js';


// m, sideways
const FLASH_SPREAD = 60;
// Makes SKYLIGHT's default level read as a dim storm
const SKY_GAIN = 1.6;

/* 0 to about 1.1; the soft knee stops a close strike (flash near 2) from flattening to white */
export function flashAt(x) {
  const d = x.sub(SKYLIGHT.flashX).mul(1 / FLASH_SPREAD);
  const f = SKYLIGHT.flash.div(SKYLIGHT.flash.mul(0.4).add(1));
  return f.mul(exp(d.mul(d).negate()).mul(0.7).add(0.3));
}

/* x is a node; `flash` is a JS number that scales the lightning */
export function skyAt(x, flash = 1) {
  const strike = color(ICE_PALETTE.flashLight).mul(SKYLIGHT.flashColor).mul(flashAt(x));
  return color(ICE_PALETTE.stormLight).mul(SKYLIGHT.level).add(flash === 1 ? strike : strike.mul(flash))
    .add(SKYLIGHT.aurora).mul(SKY_GAIN);
}

/* `thin` is 0–1 */
export const iceLight = (sky, thin) => sky.mul(typeof thin === 'number' ? thin * 0.6 + 0.4 : thin.mul(0.6).add(0.4)).add(0.3);

export function knee(c) {
  const over = max(c.sub(0.7), 0);
  return min(c, 0.7).add(over.div(over.mul(3.2).add(1)));
}
