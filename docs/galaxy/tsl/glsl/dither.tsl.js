import { abs, floor, screenCoordinate } from 'three/tsl';

const bayer = (size) => {
  const cell = floor(screenCoordinate.xy.div(size)).mod(2);
  return abs(cell.x.sub(cell.y)).mul(2).add(cell.y);
};

/* 0–1, sixteen ray offsets over each 4×4 block of pixels, which backdrop.js averages away */
export const dither = () => bayer(1).mul(4).add(bayer(2)).add(0.5).div(16);
