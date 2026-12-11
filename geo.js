// geo.js: distance and shape math. Points are [lat, lon] unless named ...X (local metres).

export const M2YD = 1 / 0.9144;
const RAD = Math.PI / 180;

// Great-circle distance in metres (Haversine).
export function hav(a, b) {
  const dLat = (b[0] - a[0]) * RAD, dLon = (b[1] - a[1]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

// A flat local frame (metres east/north) centred on a course. Over a golf course
// (a couple of km) it agrees with Haversine to well under a yard.
export function frame(points) {
  const lat0 = points.reduce((s, p) => s + p[0], 0) / points.length;
  const lon0 = points.reduce((s, p) => s + p[1], 0) / points.length;
  const kx = 111320 * Math.cos(lat0 * RAD), ky = 110574;
  return {
    lat0, lon0,
    xy: p => [(p[1] - lon0) * kx, (p[0] - lat0) * ky],
    ll: q => [q[1] / ky + lat0, q[0] / kx + lon0],
  };
}

export const d2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function centroid(r) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i], q = r[(i + 1) % r.length], f = p[0] * q[1] - q[0] * p[1];
    a += f; cx += (p[0] + q[0]) * f; cy += (p[1] + q[1]) * f;
  }
  if (Math.abs(a) < 1e-9) return [r.reduce((s, p) => s + p[0], 0) / r.length, r.reduce((s, p) => s + p[1], 0) / r.length];
  return [cx / (3 * a), cy / (3 * a)];
}

export function inside(p, r) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i], b = r[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

// Front and back of the green along YOUR line to its centre: where the ray from
// you through the centre enters and leaves the outline. Correct from any angle.
export function frontBack(p, ring, c) {
  const d0 = d2(p, c);
  if (d0 < 0.5) return [0, 0];
  const d = [(c[0] - p[0]) / d0, (c[1] - p[1]) / d0], ts = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], e = [b[0] - a[0], b[1] - a[1]];
    const den = d[0] * e[1] - d[1] * e[0];
    if (Math.abs(den) < 1e-12) continue;
    const w = [a[0] - p[0], a[1] - p[1]];
    const t = (w[0] * e[1] - w[1] * e[0]) / den, u = (w[0] * d[1] - w[1] * d[0]) / den;
    if (u >= 0 && u <= 1 && t >= 0) ts.push(t);
  }
  const f = inside(p, ring) ? 0 : ts.length ? Math.min(...ts) : d0;
  return [f, ts.length ? Math.max(...ts) : d0];
}

export function segDist(p, a, b) {
  const e = [b[0] - a[0], b[1] - a[1]], L = e[0] * e[0] + e[1] * e[1];
  const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * e[0] + (p[1] - a[1]) * e[1]) / L)) : 0;
  return d2(p, [a[0] + t * e[0], a[1] + t * e[1]]);
}

// Web Mercator tile maths for the optional imagery layer.
export const lon2tx = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
export const lat2ty = (lat, z) => { const r = lat * RAD; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); };
export const tx2lon = (x, z) => x / 2 ** z * 360 - 180;
export const ty2lat = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) / RAD;
