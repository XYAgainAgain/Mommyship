/* u: 0–1; leaves a at speed v per u and arrives at b at rest */
export function hermite(u, a, v, b = 0) {
  const w = 1 - u;
  return (a * (1 + 2 * u) + v * u) * w * w + b * u * u * (3 - 2 * u);
}
