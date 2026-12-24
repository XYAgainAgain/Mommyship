import { Vector4 } from 'three';
import { abs, atan, Break, cameraPosition, cos, dot, exp, float, Fn, If, length, log, Loop, max, min, mix, normalize, positionWorld, sin, smoothstep, sqrt, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { dither } from '../glsl/dither.tsl.js';
import { uVolume } from './dust-torus.tsl.js';

/* World units; HEIGHT is the half-height at the core */
export const RADIUS = 440, HEIGHT = 69;

const DENSITY = 0.0286, LANES = 0.1166, ARMS = 0.1166, WARMTH = 95;
const MAX_STEPS = 48, SLICES = 13, STRIDE = 0.12;
const TAU = Math.PI * 2;

const MAGENTA = vec3(0.78, 0.26, 0.84), BLUE = vec3(0.32, 0.4, 1), GOLD = vec3(1, 0.69, 0.36), FLASH = vec3(1.1, 1, 1.69);

export const u = {
  churn: uniform(float(0)),
  /* Radians: the disk, the magenta layer, the blue layer */
  spin: uniform(float(0)), spinMagenta: uniform(float(0)), spinBlue: uniform(float(0)),
  /* xyz in the world, w brightness */
  flashes: [0, 1, 2].map(() => uniform(new Vector4()))
};

export const main = /*@__PURE__*/ Fn(() => {
  const ro = cameraPosition;
  const rd = normalize(positionWorld.sub(cameraPosition)).toVar();

  const squash = vec3(RADIUS, HEIGHT, RADIUS);
  const o = ro.div(squash).toVar(), d = rd.div(squash).toVar();
  const qa = dot(d, d).toVar(), qb = dot(o, d).toVar();
  const disc = qb.mul(qb).sub(qa.mul(dot(o, o).sub(1))).toVar();
  const root = sqrt(max(disc, 0)).toVar();
  /* 20 matches envelope's camera fade below */
  const near = max(qb.negate().sub(root).div(qa), 20).toVar();
  const span = qb.negate().add(root).div(qa).sub(near).toVar();

  const light = vec3(0).toVar(), through = float(1).toVar();

  If(disc.greaterThan(0).and(span.greaterThan(0)), () => {
    const jitter = dither().toVar();
    const longest = span.div(SLICES).toVar();
    const along = float(0).toVar();
    const ca = cos(u.spin).toVar(), sa = sin(u.spin).toVar();

    Loop({ start: 0, end: MAX_STEPS }, () => {
      If(along.greaterThanEqual(span), () => { Break(); });

      /* The spiral's features grow away from the core, so the steps do too */
      const stride = min(length(ro.add(rd.mul(near.add(along))).xz).add(130).mul(STRIDE), longest).toVar();
      const dt = min(stride, span.sub(along)).toVar();
      const away = near.add(along).add(dt.mul(jitter)).toVar();
      along.addAssign(stride);
      const p = ro.add(rd.mul(away)).toVar();
      const r = length(p.xz).toVar(), q = r.div(RADIUS).toVar();
      const y = p.y.div(HEIGHT).div(exp(q.mul(q).mul(-5)).mul(0.69).add(0.31)).toVar();

      const rim = float(1).sub(smoothstep(0.25, 1, q));
      const eye = smoothstep(17, 90, length(p.mul(vec3(1, 0.42, 1)))).toVar();
      const lens = max(float(1).sub(q.mul(q)).sub(p.y.mul(p.y).div(HEIGHT * HEIGHT)), 0);
      const envelope = rim.mul(eye).mul(eye).mul(smoothstep(0, 0.42, lens)).mul(smoothstep(20, 169, away)).toVar();

      If(envelope.greaterThan(0.01), () => {
        const flat = vec2(p.x.mul(ca).add(p.z.mul(sa)), p.z.mul(ca).sub(p.x.mul(sa))).mul(0.00169);
        const bend = uVolume.sample(vec3(flat.x, p.y.mul(0.002).add(u.churn.mul(0.31)), flat.y)).r.sub(0.5).toVar();

        /* The disk's arms follow −5 ln(r/10 + 1), so turn is constant along an arm */
        const run = log(r.div(10).add(1)).toVar();
        const turn = atan(p.z, p.x).add(run.mul(5)).add(bend.mul(4.2)).toVar();
        const flow = run.mul(0.69).add(bend.mul(0.42)).add(u.churn).toVar();
        const rise = p.y.mul(0.0042).toVar();
        /* Whole repeats per turn, or the seam in atan shows */
        const spiral = (angle, repeats, offset) => vec3(turn.sub(angle).div(TAU).mul(repeats), flow.mul(repeats).add(offset), rise.mul(repeats).add(offset * 1.69));

        /* Near the core the spiral is too tight for the steps to follow, so its contrast fades */
        const crisp = smoothstep(20, 150, r).mul(0.8).add(0.2).toVar();
        const n1 = mix(0.55, uVolume.sample(spiral(u.spinMagenta, 1, 0.42)).r, crisp).toVar();
        const n2 = mix(0.53, uVolume.sample(spiral(u.spinBlue, 1, 0.69)).r, crisp).toVar();
        const billow = abs(uVolume.sample(spiral(u.spin, 2, 0.169)).r.sub(0.5)).mul(2).mul(crisp).toVar();

        const arm = cos(turn.sub(u.spin).mul(3)).mul(ARMS).mul(smoothstep(40, 160, r)).toVar();
        const lift = arm.add(billow.mul(0.42)).add(bend.mul(0.3)).sub(y.mul(y).mul(0.3)).toVar();
        const m = smoothstep(0.42, 0.72, n1.add(lift)).toVar();
        const b = smoothstep(0.42, 0.72, n2.add(lift)).toVar();
        const cloud = m.add(b).mul(envelope).mul(DENSITY).toVar();

        const lane = float(1).sub(smoothstep(0.02, 0.169, billow)).mul(smoothstep(0.48, 0.6, n2.add(arm).sub(y.mul(y).mul(0.2)))).mul(smoothstep(50, 130, r)).mul(envelope).mul(LANES);

        const extinction = cloud.add(lane).toVar();
        If(extinction.greaterThan(0.0002), () => {
          const warm = exp(r.mul(r).div(WARMTH * WARMTH).negate()).toVar();
          const tint = mix(mix(MAGENTA, BLUE, b.div(m.add(b).add(0.001))), GOLD, warm);

          const inward = uVolume.sample(spiral(u.spinMagenta, 1, 0.42).sub(vec3(0, 0.042, 0))).r;
          const shadow = mix(1, exp(max(inward.sub(0.44), 0).mul(-9)), crisp);

          const flash = float(0).toVar();
          for (const spot of u.flashes) {
            const gap = p.sub(spot.xyz).toVar();
            flash.addAssign(spot.w.mul(exp(dot(gap, gap).div(-2400))));
          }

          const glow = tint.mul(shadow).mul(warm.mul(0.42).add(1)).add(FLASH.mul(flash));
          const passed = exp(extinction.mul(dt).negate()).toVar();
          light.addAssign(glow.mul(cloud.div(max(extinction, 0.00001))).mul(through).mul(float(1).sub(passed)));
          through.mulAssign(passed);
          If(through.lessThan(0.042), () => { Break(); });
        });
      });
    });
  });

  /* From near the core, the cloud fills the view and washes out the hole */
  const close = smoothstep(40, 300, length(ro)).mul(0.58).add(0.42);

  return vec4(light.mul(1.1).mul(close), float(1).sub(through));
});
