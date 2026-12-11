// app.js: Golf GPS. Plain ES modules, no build step.
import { db } from './db.js';
import * as G from './geo.js';
import COURSES from './courses/index.js';
const ALBANY = COURSES[0];

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const ls = {
  get(k, d) { try { const v = localStorage.getItem('gg.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('gg.' + k, JSON.stringify(v)); } catch {} },
};
const CLUBS = ['Dr', '3W', '5W', 'Hy', '4i', '5i', '6i', '7i', '8i', '9i', 'PW', 'GW', 'SW', 'LW', 'Putt'];
const TILE = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const localDate = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// ---------- state ----------
const S = {
  courseId: ls.get('course', ALBANY.id), course: null, holes: [], F: null,
  hi: ls.get('hole', 0), bi: 0, view: 'play',
  me: null, acc: null, sim: false,
  units: ls.get('units', 'yd'), auto: ls.get('auto', true), sat: ls.get('sat', false), club: ls.get('club', '7i'),
  target: null, pin: null, round: null, shots: [],
};
const U = () => S.units === 'yd' ? 'yd' : 'm';
const fmt = m => m == null ? '–' : String(Math.round(S.units === 'yd' ? m * G.M2YD : m));

// ---------- course model ----------
function derive(rows) {
  const pts = rows.flatMap(r => [r.tee, r.center, r.front, r.back, ...(r.green || []), ...(r.path || [])]).filter(Boolean);
  S.F = G.frame(pts.length ? pts : [S.me || [ALBANY.holes[0].path[0][0], ALBANY.holes[0].path[0][1]]]);
  const F = S.F;
  S.holes = rows.slice().sort((a, b) => a.no - b.no).map(r => {
    const gX = r.green && r.green.length >= 3 ? r.green.map(F.xy) : null;
    const cX = r.center ? F.xy(r.center) : gX ? G.centroid(gX) : null;
    const teeX = r.tee ? F.xy(r.tee) : r.path ? F.xy(r.path[0]) : null;
    let pathX = (r.path && r.path.length >= 2 ? r.path.map(F.xy) : [teeX, cX]).filter(Boolean);
    if (pathX.length >= 2) { if (teeX) pathX[0] = teeX; if (cX) pathX[pathX.length - 1] = cX; }
    let len = 0;
    if (teeX && cX) for (let i = 1; i < pathX.length; i++) len += G.d2(pathX[i - 1], pathX[i]);
    return { raw: r, no: r.no, par: r.par, gX, cX, teeX, pathX, len: len || null,
      frontX: r.front ? F.xy(r.front) : null, backX: r.back ? F.xy(r.back) : null };
  });
}
const H = () => S.holes[S.hi];

function yards(h, p) {
  if (!h || !h.cX || !p) return null;
  const c = G.d2(p, h.cX);
  let f = null, b = null;
  if (h.gX) [f, b] = G.frontBack(p, h.gX, h.cX);
  else { if (h.frontX) f = G.d2(p, h.frontX); if (h.backX) b = G.d2(p, h.backX); }
  return [f, c, b];
}

async function seed(c) {
  await db.insert('courses', { id: c.id, name: c.name, source: c.source || 'built-in', created: new Date().toISOString() });
  await db.insertMany('holes', c.holes.map(h => ({
    id: `${c.id}:${h.no}`, course_id: c.id, no: h.no, par: h.par ?? null,
    tee: h.tee || (h.path ? h.path[0] : null), path: h.path || null, green: h.green || null,
    front: h.front || null, center: h.center || null, back: h.back || null,
  })));
}

async function loadCourse(id) {
  S.course = await db.get('courses', id);
  if (!S.course) { id = ALBANY.id; S.course = await db.get('courses', id); }
  S.courseId = id; ls.set('course', id);
  derive(await db.where('holes', 'course_id', id));
  if (S.hi >= S.holes.length) S.hi = 0;
  S.round = null; S.shots = [];
  const rid = ls.get('round', null);
  const r = rid && await db.get('rounds', rid);
  if (r && r.course_id === id && !r.ended) {
    S.round = r;
    S.shots = (await db.where('shots', 'round_id', r.id)).sort((a, b) => a.ts.localeCompare(b.ts));
  }
  S.target = null; S.pin = null; manual = false;
}

async function ensureRound() {
  if (S.round) return S.round;
  S.round = { id: uid('r_'), course_id: S.courseId, started: new Date().toISOString(), ended: null, scores: {} };
  await db.insert('rounds', S.round); ls.set('round', S.round.id); S.shots = [];
  return S.round;
}

// ---------- map ----------
const svg = $('#map'), gT = $('#tiles'), gV = $('#vec');
let V = null, manual = false, tileKey = '';
function fit(pts, a, W, Hh, pad) {
  const ca = Math.cos(a), sa = Math.sin(a);
  const R = pts.map(q => [q[0] * ca - q[1] * sa, q[0] * sa + q[1] * ca]);
  let x0 = Math.min(...R.map(r => r[0])) - pad, x1 = Math.max(...R.map(r => r[0])) + pad;
  let y0 = Math.min(...R.map(r => r[1])) - pad, y1 = Math.max(...R.map(r => r[1])) + pad;
  const s = Math.min(W / (x1 - x0), Hh / (y1 - y0));
  return { ca, sa, s, cx: W / 2 - (x0 + x1) / 2 * s, cy: Hh / 2 + (y0 + y1) / 2 * s };
}
const toS = q => { const { ca, sa, s, cx, cy } = V; return [cx + s * (q[0] * ca - q[1] * sa), cy - s * (q[0] * sa + q[1] * ca)]; };
const toW = (px, py) => { const { ca, sa, s, cx, cy } = V; const x = (px - cx) / s, y = (cy - py) / s; return [x * ca + y * sa, -x * sa + y * ca]; };
const P = q => toS(q).map(v => v.toFixed(1)).join(',');
const poly = r => r.map(P).join(' ');

function draw() {
  const W = svg.clientWidth, Hh = svg.clientHeight;
  if (!W || !Hh || !S.F || !['play', 'build'].includes(S.view)) return;
  const build = S.view === 'build', h = S.holes[build ? S.bi : S.hi];
  const meX = S.me && S.F.xy(S.me);
  const near = meX && h && h.cX ? G.d2(meX, h.cX) < 650 : !!meX;
  if (!manual || !V) {
    let a = 0, pts = [];
    if (h) {
      if (!build && h.teeX && h.cX) { const v = [h.cX[0] - h.teeX[0], h.cX[1] - h.teeX[1]]; a = Math.atan2(v[0], v[1]); }
      pts = [...h.pathX, ...(h.gX || []), h.teeX, h.cX, h.frontX, h.backX].filter(Boolean);
    }
    if (meX && (near || !pts.length)) pts.push(meX);
    if (!build && S.target) pts.push(S.F.xy(S.target));
    if (build && S.pin) pts.push(S.F.xy(S.pin));
    if (!pts.length) pts = [[0, 0]];
    const span = pts.length > 1 ? 25 : 120;
    V = fit(pts, a, W, Hh, build ? Math.max(span, 40) : span);
  }
  drawTiles(W, Hh);
  gV.innerHTML = build ? drawBuild(h, meX) : drawPlay(h, meX, near);
  $('#recenter').hidden = !manual;
}

function drawPlay(h, meX, near) {
  if (!h) return '';
  let o = '';
  const s = V.s;
  if (h.pathX.length >= 2) o += `<polyline points="${poly(h.pathX)}" fill="none" stroke="var(--fair)" stroke-opacity="${S.sat ? .45 : 1}" stroke-width="${Math.max(8, 32 * s).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  if (h.teeX) { const t = toS(h.teeX); o += `<rect x="${t[0] - 9}" y="${t[1] - 6}" width="18" height="12" rx="3" fill="var(--green)" stroke="#fff" stroke-width="2"/>`; }
  if (h.gX) o += `<polygon points="${poly(h.gX)}" fill="var(--green)" fill-opacity="${S.sat ? .5 : 1}" stroke="#fff" stroke-width="2"/>`;
  else if (h.cX) { const c = toS(h.cX); o += `<circle cx="${c[0]}" cy="${c[1]}" r="${Math.max(8, 12 * s).toFixed(1)}" fill="var(--green)" stroke="#fff" stroke-width="2"/>`; }
  for (const k of ['frontX', 'backX']) if (h[k] && !h.gX) { const q = toS(h[k]); o += `<circle cx="${q[0]}" cy="${q[1]}" r="4" fill="#fff"/>`; }
  if (h.cX) {
    const c = toS(h.cX);
    if (h.teeX) {
      const v = [h.cX[0] - h.teeX[0], h.cX[1] - h.teeX[1]], L = Math.hypot(...v) || 1;
      for (const yd of [100, 150, 200]) {
        const m = yd * 0.9144;
        if (h.len && m < h.len - 10) {
          const q = toS([h.cX[0] - v[0] / L * m, h.cX[1] - v[1] / L * m]);
          o += `<circle cx="${c[0]}" cy="${c[1]}" r="${(m * s).toFixed(1)}" fill="none" stroke="rgba(255,255,255,.45)" stroke-dasharray="3 6"/><text class="lbl sm" x="${q[0] + 8}" y="${q[1] + 4}">${S.units === 'yd' ? yd : Math.round(m)}</text>`;
        }
      }
    }
    o += `<line x1="${c[0]}" y1="${c[1]}" x2="${c[0]}" y2="${c[1] - 26}" stroke="#fff" stroke-width="2"/><path d="M${c[0]} ${c[1] - 26}l14 5-14 5z" fill="var(--acc)"/>`;
  }
  // shots on this hole
  const hs = holeShots(), sp = hs.map(x => toS(S.F.xy([x.lat, x.lon])));
  const o0 = hs.length ? [hs[0].from_lat ?? hs[0].lat, hs[0].from_lon ?? hs[0].lon] : origin(h);
  const chain = (o0 ? [toS(S.F.xy(o0))] : []).concat(sp);
  for (let i = 1; i < chain.length; i++) o += `<line x1="${chain[i - 1][0]}" y1="${chain[i - 1][1]}" x2="${chain[i][0]}" y2="${chain[i][1]}" stroke="#fff" stroke-width="3" stroke-opacity=".9"/>`;
  const live = origin(h);
  if (live && meX && near && G.d2(S.F.xy(live), meX) > 4) { const m = toS(meX), l = toS(S.F.xy(live)); o += `<line x1="${l[0]}" y1="${l[1]}" x2="${m[0]}" y2="${m[1]}" stroke="var(--acc)" stroke-width="3" stroke-dasharray="7 5"/>`; }
  hs.forEach((x, i) => { const q = sp[i]; o += `<circle cx="${q[0]}" cy="${q[1]}" r="7" fill="#fff" stroke="var(--field)" stroke-width="3"/><text class="lbl sm" x="${q[0] + 11}" y="${q[1] + 4}">${esc(x.club)}${x.distance_yd ? ' ' + fmt(x.distance_yd / G.M2YD) : ''}</text>`; });
  if (S.target) {
    const g = toS(S.F.xy(S.target));
    if (meX && near) { const m = toS(meX); o += `<line x1="${m[0]}" y1="${m[1]}" x2="${g[0]}" y2="${g[1]}" stroke="var(--acc)" stroke-width="3"/>`; }
    if (h.cX) { const c = toS(h.cX); o += `<line x1="${g[0]}" y1="${g[1]}" x2="${c[0]}" y2="${c[1]}" stroke="var(--acc)" stroke-width="2" stroke-dasharray="6 5"/>`; }
    o += `<circle cx="${g[0]}" cy="${g[1]}" r="10" fill="none" stroke="var(--acc)" stroke-width="3"/>`;
  } else if (meX && near && h.cX && !hs.length && (!live || G.d2(S.F.xy(live), meX) <= 4)) {
    const m = toS(meX), c = toS(h.cX); o += `<line x1="${m[0]}" y1="${m[1]}" x2="${c[0]}" y2="${c[1]}" stroke="#fff" stroke-width="2" stroke-dasharray="2 6" stroke-linecap="round"/>`;
  }
  if (meX && near) o += meDot(meX);
  return o;
}

function meDot(meX) {
  const m = toS(meX);
  return (S.acc ? `<circle cx="${m[0]}" cy="${m[1]}" r="${Math.max(10, S.acc * V.s).toFixed(1)}" fill="rgba(47,140,255,.2)"/>` : '') +
    `<circle cx="${m[0]}" cy="${m[1]}" r="8" fill="var(--blue)" stroke="#fff" stroke-width="3"/>`;
}

function drawBuild(h, meX) {
  let o = '';
  for (const x of S.holes) {
    if (x === h) continue;
    if (x.gX) o += `<polygon points="${poly(x.gX)}" fill="var(--green)" fill-opacity=".35" stroke="#fff" stroke-opacity=".5"/>`;
    if (x.teeX) { const t = toS(x.teeX); o += `<rect x="${t[0] - 6}" y="${t[1] - 4}" width="12" height="8" rx="2" fill="#fff" fill-opacity=".5"/>`; }
    const lab = x.cX || x.teeX;
    if (lab) { const q = toS(lab); o += `<text class="lbl sm" x="${q[0] + 8}" y="${q[1] - 8}" opacity=".7">${x.no}</text>`; }
  }
  if (h) {
    if (h.pathX.length >= 2) o += `<polyline points="${poly(h.pathX)}" fill="none" stroke="var(--fair)" stroke-width="6" stroke-linecap="round" stroke-dasharray="1 10"/>`;
    const ring = (h.raw.green || []).map(S.F.xy);
    if (ring.length >= 3) o += `<polygon points="${poly(ring)}" fill="var(--green)" fill-opacity=".6" stroke="#fff" stroke-width="2"/>`;
    else if (ring.length === 2) o += `<polyline points="${poly(ring)}" fill="none" stroke="#fff" stroke-width="2"/>`;
    ring.forEach(q => { const p = toS(q); o += `<circle cx="${p[0]}" cy="${p[1]}" r="4" fill="#fff"/>`; });
    const marks = [['tee', 'T'], ['front', 'F'], ['center', 'C'], ['back', 'B']];
    for (const [k, l] of marks) {
      const v = h.raw[k] || (k === 'tee' && h.raw.path ? h.raw.path[0] : null);
      if (!v) continue;
      const q = toS(S.F.xy(v));
      o += `<circle cx="${q[0]}" cy="${q[1]}" r="12" fill="var(--field)" stroke="#fff" stroke-width="2"/><text class="lbl sm" x="${q[0]}" y="${q[1] + 4}" text-anchor="middle" style="stroke:none">${l}</text>`;
    }
  }
  if (meX) o += meDot(meX);
  if (S.pin) {
    const q = toS(S.F.xy(S.pin));
    o += `<g stroke="var(--acc)" stroke-width="3"><line x1="${q[0] - 16}" y1="${q[1]}" x2="${q[0] + 16}" y2="${q[1]}"/><line x1="${q[0]}" y1="${q[1] - 16}" x2="${q[0]}" y2="${q[1] + 16}"/></g><circle cx="${q[0]}" cy="${q[1]}" r="9" fill="none" stroke="var(--acc)" stroke-width="3"/>`;
  }
  return o;
}

// Satellite tiles: drawn under the vector layer, rotated with it.
function drawTiles(W, Hh) {
  if (!S.sat) { if (tileKey) { gT.innerHTML = ''; tileKey = ''; } $('#attr').textContent = ''; return; }
  const lat0 = S.F.lat0 * Math.PI / 180;
  const z = Math.max(13, Math.min(19, Math.round(Math.log2(40075016.686 * Math.cos(lat0) * V.s / 256))));
  const corners = [[0, 0], [W, 0], [0, Hh], [W, Hh]].map(([x, y]) => S.F.ll(toW(x, y)));
  const lats = corners.map(c => c[0]), lons = corners.map(c => c[1]);
  const x0 = G.lon2tx(Math.min(...lons), z), x1 = G.lon2tx(Math.max(...lons), z);
  const y0 = G.lat2ty(Math.max(...lats), z), y1 = G.lat2ty(Math.min(...lats), z);
  const { ca, sa, s, cx, cy } = V;
  const key = [z, x0, x1, y0, y1, s.toFixed(4), cx.toFixed(1), cy.toFixed(1), ca.toFixed(4)].join();
  $('#attr').textContent = 'Imagery © Esri, Maxar, Earthstar Geographics';
  if (key === tileKey) return;
  tileKey = key;
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > 120) { gT.innerHTML = ''; return; }
  let o = `<g transform="matrix(${s * ca} ${-s * sa} ${s * sa} ${s * ca} ${cx} ${cy})">`;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    const nw = S.F.xy([G.ty2lat(y, z), G.tx2lon(x, z)]), se = S.F.xy([G.ty2lat(y + 1, z), G.tx2lon(x + 1, z)]);
    o += `<image href="${TILE(z, x, y)}" x="${nw[0].toFixed(2)}" y="${(-nw[1]).toFixed(2)}" width="${(se[0] - nw[0] + .4).toFixed(2)}" height="${(nw[1] - se[1] + .4).toFixed(2)}" preserveAspectRatio="none"/>`;
  }
  gT.innerHTML = o + '</g>';
}

// Gestures: one finger drags, two fingers pinch, a still tap measures or places.
const ptrs = new Map(); let g0 = null, moved = false;
function snap() {
  const p = [...ptrs.values()], n = p.length;
  const m = p.reduce((a, q) => [a[0] + q[0] / n, a[1] + q[1] / n], [0, 0]);
  return { n, m, d: n > 1 ? Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) : 0, V: { ...V } };
}
svg.addEventListener('pointerdown', e => {
  if (!V) return;
  if (e.isPrimary) { ptrs.clear(); moved = false; }   // a new first finger means nothing else is down: drop anything stale
  try { svg.setPointerCapture(e.pointerId); } catch {}
  ptrs.set(e.pointerId, [e.clientX, e.clientY]); g0 = snap();
});
svg.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.set(e.pointerId, [e.clientX, e.clientY]);
  const c = snap();
  if (c.n !== g0.n) { g0 = c; return; }
  const dx = c.m[0] - g0.m[0], dy = c.m[1] - g0.m[1];
  if (!moved && Math.hypot(dx, dy) < 8 && c.n < 2) return;
  moved = true; manual = true;
  const k = c.n > 1 && g0.d ? c.d / g0.d : 1, r = svg.getBoundingClientRect();
  const fx = g0.m[0] - r.left, fy = g0.m[1] - r.top;
  V = { ...g0.V, s: g0.V.s * k, cx: fx + (g0.V.cx - fx) * k + dx, cy: fy + (g0.V.cy - fy) * k + dy };
  draw();
});
function up(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  if (e.type === 'pointerup' && !moved && ptrs.size === 0) { const r = svg.getBoundingClientRect(); tap(e.clientX - r.left, e.clientY - r.top); }
  g0 = ptrs.size ? snap() : null;
}
svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
svg.addEventListener('lostpointercapture', e => { if (ptrs.has(e.pointerId)) { ptrs.delete(e.pointerId); g0 = ptrs.size ? snap() : null; } });
const resetGesture = () => { ptrs.clear(); g0 = null; moved = false; };
svg.addEventListener('wheel', e => {
  e.preventDefault(); if (!V) return; manual = true;
  const r = svg.getBoundingClientRect(), fx = e.clientX - r.left, fy = e.clientY - r.top, k = Math.exp(-e.deltaY / 400);
  V = { ...V, s: V.s * k, cx: fx + (V.cx - fx) * k, cy: fy + (V.cy - fy) * k }; draw();
}, { passive: false });
$('#recenter').onclick = () => { manual = false; draw(); };

function tap(px, py) {
  const ll = S.F.ll(toW(px, py));
  if (S.view === 'build') { S.pin = ll; renderBuild(); return; }
  if (S.sim) { setMe(ll, 3); return; }
  if (S.target) { const t = toS(S.F.xy(S.target)); if (Math.hypot(t[0] - px, t[1] - py) < 24) { S.target = null; renderPlay(); return; } }
  S.target = ll;
  renderPlay();
}

// ---------- play view ----------
const holeShots = () => { const h = H(); return h ? S.shots.filter(x => x.hole_no === h.no) : []; };

function renderPlay() {
  const h = H();
  if (!h) return;
  $('#hname').textContent = `Hole ${h.no}`;
  $('#hmeta').textContent = [h.par ? `Par ${h.par}` : null, h.len ? `${fmt(h.len)} ${U()}` : null, S.course.name].filter(Boolean).join(' · ');
  const sc = S.round && S.round.scores[h.no];
  $('#pill').textContent = sc && sc.strokes ? `${sc.strokes} · ${sc.putts}p` : 'Score';
  const meX = S.me && S.F.xy(S.me), y = yards(h, meX);
  $('#front').textContent = y ? fmt(y[0]) : '–';
  $('#center').textContent = y ? fmt(y[1]) : '–';
  $('#back').textContent = y ? fmt(y[2]) : '–';
  $('#unit').textContent = !h.cX ? 'Green not mapped · Setup › Edit course' : (S.units === 'yd' ? 'yards to center' : 'metres to center');
  if (S.target) {
    const t1 = S.me ? fmt(G.hav(S.me, S.target)) : null, t2 = h.cX ? fmt(G.d2(S.F.xy(S.target), h.cX)) : null;
    $('#tgt').textContent = [t1 && `To spot ${t1}`, t2 && `spot to center ${t2}`].filter(Boolean).join(' · ');
  } else $('#tgt').textContent = '';
  const hs = holeShots(), from = origin(h);
  $('#strip').hidden = !(S.me && from && (hs.length || G.hav(from, S.me) > 4));
  if (!$('#strip').hidden) {
    $('#shotLbl').textContent = `Shot ${hs.length + 1}`;
    $('#shotYd').textContent = fmt(G.hav(from, S.me));
    $('#shotUnit').textContent = `${U()} so far`;
    $('#chips').innerHTML = hs.map(x => `<span>${esc(x.club)} ${fmt(x.distance_yd / G.M2YD)}</span>`).join('');
  }
  $('#undo').hidden = !hs.length;
  $('#simTee').hidden = $('#simWalk').hidden = !S.sim;
  $('#hint').textContent = S.sim ? 'Mock GPS: tap where the ball landed, then Add Shot · drag or pinch to move' : 'Tap to measure to any spot · tap the yellow ring to clear · drag or pinch to move';
  draw();
}

function go(i) {
  if (!S.holes.length) return;
  resetGesture();
  S.hi = (i + S.holes.length) % S.holes.length; ls.set('hole', S.hi);
  S.target = null; manual = false;
  defaultClub();
  const h = H();
  if (S.sim && h.teeX) { const last = holeShots().at(-1); setMe(last ? [last.lat, last.lon] : S.F.ll(h.teeX), 3); }   // mock marker starts on the tee
  else renderPlay();
}

let lastAuto = 0;
function autoPick(first) {
  if (!S.me || !S.holes.length) return;
  const p = S.F.xy(S.me);
  if (first) {
    let bi = -1, bd = 120;
    S.holes.forEach((h, i) => { for (let k = 1; k < h.pathX.length; k++) { const d = G.segDist(p, h.pathX[k - 1], h.pathX[k]); if (d < bd) { bd = d; bi = i; } } });
    if (bi >= 0 && bi !== S.hi) go(bi);
    return;
  }
  if (S.sim || !S.auto || Date.now() - lastAuto < 15000) return;
  const cur = H();
  if (cur && cur.cX && G.d2(p, cur.cX) < 30) return;
  S.holes.forEach((h, i) => { if (i !== S.hi && h.teeX && G.d2(p, h.teeX) < 23) { lastAuto = Date.now(); go(i); } });
}

// Where the next shot starts: the tee for the first shot, then wherever the last shot ended.
function origin(h) {
  const last = holeShots().at(-1);
  if (last) return [last.lat, last.lon];
  return h.raw.tee || (h.raw.path ? h.raw.path[0] : null);
}
// Add Shot = "my ball ended up here": records the shot from its start to your spot.
async function addShot() {
  if (!S.me) { toast(S.sim ? 'Tap the map where the ball landed' : 'No GPS fix yet'); return; }
  const h = H(); if (!h) return;
  const r = await ensureRound();
  const from = origin(h) || S.me;
  const shot = { id: uid('s_'), round_id: r.id, course_id: S.courseId, hole_no: h.no, shot_no: holeShots().length + 1, club: S.club,
    from_lat: +from[0].toFixed(7), from_lon: +from[1].toFixed(7),
    lat: +S.me[0].toFixed(7), lon: +S.me[1].toFixed(7),
    distance_yd: Math.round(G.hav(from, S.me) * G.M2YD), acc: S.acc ? Math.round(S.acc) : null, ts: new Date().toISOString() };
  await db.insert('shots', shot); S.shots.push(shot);
  if (navigator.vibrate) navigator.vibrate(30);
  renderPlay();
  if (onGreen(h, S.me)) openSheet(h.no, true);   // ball finished on the green: show the hole summary
  else toast(`Shot ${shot.shot_no} · ${fmt(shot.distance_yd / G.M2YD)} ${U()}`);
}
// First shot of a hole: Driver if the hole is over 280 yd, otherwise 5-iron.
function defaultClub() {
  const h = H();
  if (h && !holeShots().length && h.len) setClub(h.len * G.M2YD > 280 ? 'Dr' : '5i');
}
async function undoShot() {
  const hs = holeShots(), last = hs.at(-1); if (!last) return;
  await db.remove('shots', last.id); S.shots = S.shots.filter(x => x.id !== last.id);
  if (S.sim) setMe([last.from_lat ?? last.lat, last.from_lon ?? last.lon], 3);   // put the marker back where that shot started
  renderPlay();
}

// ---------- GPS ----------
let firstFix = true;
function setMe(ll, acc) {
  S.me = ll; S.acc = acc;
  if (S.sim) status('warn', 'Mock GPS position');
  else status(acc <= 8 ? 'ok' : acc <= 20 ? 'warn' : 'bad', `GPS ±${fmt(acc)} ${U()}`);
  autoPick(firstFix); firstFix = false;
  refresh();
}

// Is a [lat, lon] spot on this hole's green? Uses the outline, or 8 m from the center if there is none.
function onGreen(h, ll) {
  if (!h || !ll) return false;
  const p = S.F.xy(ll);
  return h.gX ? G.inside(p, h.gX) : h.cX ? G.d2(p, h.cX) < 8 : false;
}
function startGps() {
  if (!('geolocation' in navigator)) { status('bad', 'No location here · tap to use Mock GPS'); return; }
  try {
    navigator.geolocation.watchPosition(
      p => { if (!S.sim) setMe([p.coords.latitude, p.coords.longitude], p.coords.accuracy); },
      e => { if (!S.sim) status('bad', e.code === 1 ? 'Location blocked · tap to use Mock GPS' : 'Searching for GPS…'); },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
  } catch { status('bad', 'No location here · tap to use Mock GPS'); }
}
function status(k, t) { $('#gdot').className = 'dot ' + k; $('#gtxt').textContent = t; }
function setSim(on) {
  S.sim = on;
  if (on) { firstFix = false; const h = H(); if (h && h.teeX) { const last = holeShots().at(-1); setMe(last ? [last.lat, last.lon] : S.F.ll(h.teeX), 3); } else status('warn', 'Mock GPS: tap the map'); }
  else { S.me = null; S.acc = null; firstFix = true; status('', 'Waiting for GPS…'); }
  syncSetup(); refresh();
}
$('#simTee').onclick = () => { const h = H(); if (h && h.teeX) setMe(S.F.ll(h.teeX), 3); };
$('#simWalk').onclick = () => {
  const h = H(); if (!h || !h.cX) return;
  const p = S.me ? S.F.xy(S.me) : h.teeX, d = G.d2(p, h.cX), step = 9.144;
  setMe(S.F.ll(d <= step ? h.cX : [p[0] + (h.cX[0] - p[0]) / d * step, p[1] + (h.cX[1] - p[1]) / d * step]), 3);
};
$('#gps').onclick = () => { if (!S.me && !S.sim) setSim(true); };

let lock = null;
async function wake(on) {
  try {
    if (on) { lock = await navigator.wakeLock.request('screen'); }
    else if (lock) { await lock.release(); lock = null; }
    $('#wake').setAttribute('aria-pressed', on);
  } catch { $('#wake').setAttribute('aria-pressed', 'false'); toast('Keep-screen-on is not available in this browser'); }
}
$('#wake').onclick = () => wake($('#wake').getAttribute('aria-pressed') !== 'true');
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && $('#wake').getAttribute('aria-pressed') === 'true') wake(true); });

// ---------- score sheet + scorecard ----------
let sheetNo = null, sheetGreen = false;
const autoStrokes = new Set();   // holes whose strokes were prefilled from marked shots
async function openSheet(no, fromGreen = false) {
  sheetNo = no; sheetGreen = fromGreen;
  if (fromGreen) {
    // strokes = shots hit from off the green; the mark on the green is where putting starts
    const h = S.holes.find(x => x.no === no);
    const hs = S.shots.filter(x => x.hole_no === no);
    if (hs.length) {
      const putts = hs.filter(x => x.from_lat != null && onGreen(h, [x.from_lat, x.from_lon])).length;
      const r = await ensureRound(), sc = r.scores[no] || (r.scores[no] = { strokes: 0, putts: 0 });
      if (!sc.strokes) { sc.strokes = hs.length; sc.putts = putts; autoStrokes.add(no); await db.insert('rounds', r); }
    }
  }
  fillSheet();
  if (!$('#sheet').open) { try { $('#sheet').showModal(); } catch { $('#sheet').setAttribute('open', ''); } }
}
function fillSheet() {
  const h = S.holes.find(x => x.no === sheetNo), sc = (S.round && S.round.scores[sheetNo]) || { strokes: 0, putts: 0 };
  const hs = S.shots.filter(x => x.hole_no === sheetNo);
  $('#sheetTitle').textContent = `Hole ${sheetNo}`;
  $('#sheetSub').textContent = sheetGreen ? 'You\'re on the green' : (h.par ? `Par ${h.par}` : '');
  $('#sPar').textContent = h.par ?? '–'; $('#sStr').textContent = sc.strokes; $('#sPut').textContent = sc.putts;
  $('#sheetShots').innerHTML = hs.filter(x => x.distance_yd != null).map(x => `<span>${esc(x.club)}${x.distance_yd != null ? ' ' + fmt(x.distance_yd / G.M2YD) : ''}</span>`).join('');
  $('#sheetNote').textContent = !hs.length ? '' : autoStrokes.has(sheetNo) ? `${hs.length} shot${hs.length === 1 ? '' : 's'} counted · putts add to strokes` : `${hs.length} shot${hs.length > 1 ? 's' : ''} added`;
}
async function step(k, no, d) {
  const h = S.holes.find(x => x.no === no);
  if (k === 'par') {
    h.raw.par = h.raw.par == null ? 4 : Math.max(2, Math.min(6, h.raw.par + d)); h.par = h.raw.par;
    await db.insert('holes', h.raw);
  } else {
    const r = await ensureRound();
    const sc = r.scores[no] || (r.scores[no] = { strokes: 0, putts: 0 });
    if (k === 'strokes') autoStrokes.delete(no);   // you took over the stroke count
    if (k === 'putts' && autoStrokes.has(no)) { const p = Math.max(0, Math.min(15, sc.putts + d)); sc.strokes += p - sc.putts; sc.putts = p; }
    else if (k === 'strokes' && sc.strokes === 0 && d > 0) sc.strokes = h.par || 1; else sc[k] = Math.max(0, Math.min(15, sc[k] + d));
    if (sc.putts > sc.strokes && sc.strokes) sc.putts = sc.strokes;
    await db.insert('rounds', r);
  }
}
$('#sheet').addEventListener('click', async e => {
  const b = e.target.closest('[data-step]'); if (!b) return;
  await step(b.dataset.step, sheetNo, +b.dataset.d); fillSheet(); refresh();
});
// Arrows close the summary and move to the hole before / after (tap outside to just close).
const sheetGo = d => { $('#sheet').close(); go(S.holes.findIndex(x => x.no === sheetNo) + d); if (S.view !== 'play') show('play'); };
$('#sPrev').onclick = () => sheetGo(-1);
$('#sNext').onclick = () => sheetGo(1);

// Map tips stay hidden; the small (i) button shows them for 10 seconds.
let tipTimer;
function hideTip() { clearTimeout(tipTimer); $('#hint').hidden = true; $('#tipBtn').setAttribute('aria-expanded', 'false'); }
$('#tipBtn').onclick = () => {
  if (!$('#hint').hidden) { hideTip(); return; }
  $('#hint').hidden = false; $('#tipBtn').setAttribute('aria-expanded', 'true');
  clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 10000);
};
$('#pill').onclick = () => { const h = H(); if (h) openSheet(h.no); };

async function renderCard() {
  const r = S.round, el = $('#card');
  const rows = S.holes.map(h => {
    const sc = r && r.scores[h.no], n = S.shots.filter(x => x.hole_no === h.no).length, diff = sc && sc.strokes && h.par ? sc.strokes - h.par : null;
    return `<tr data-no="${h.no}" class="${S.holes[S.hi] === h ? 'cur' : ''}"><td><b>${h.no}</b></td><td>${h.par ?? '–'}</td>
      <td><b class="${diff < 0 ? 'u' : diff > 0 ? 'o' : ''}">${sc && sc.strokes ? sc.strokes : '–'}</b></td><td>${sc && sc.strokes ? sc.putts : '–'}</td><td>${n || ''}</td></tr>`;
  }).join('');
  const played = S.holes.filter(h => r && r.scores[h.no] && r.scores[h.no].strokes);
  const tot = played.reduce((s, h) => s + r.scores[h.no].strokes, 0), putts = played.reduce((s, h) => s + r.scores[h.no].putts, 0);
  const parPlayed = played.reduce((s, h) => s + (h.par || 0), 0), allPar = played.length && played.every(h => h.par);
  const toPar = allPar ? tot - parPlayed : null;
  const past = (await db.where('rounds', 'course_id', S.courseId)).filter(x => x.ended).sort((a, b) => b.started.localeCompare(a.started)).slice(0, 8);
  el.innerHTML = `<h1>Scorecard</h1>
    <p class="sub">${esc(S.course.name)} · ${r ? 'Round started ' + new Date(r.started).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'No round yet. Entering a score or marking a shot starts one.'}</p>
    <div class="totals"><div><small>Score</small><span class="num">${tot || '–'}</span></div><div><small>To par</small><span class="num">${toPar == null ? '–' : toPar > 0 ? '+' + toPar : toPar === 0 ? 'E' : toPar}</span></div>
    <div><small>Putts</small><span class="num">${played.length ? putts : '–'}</span></div><div><small>Holes</small><span class="num">${played.length}/${S.holes.length}</span></div></div>
    <table class="sc"><thead><tr><th>Hole</th><th>Par</th><th>Score</th><th>Putts</th><th>Shots</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="note">Tap a hole to enter par, strokes and putts. Par is saved to the course; scores to this round.</p>
    <div class="group"><div class="btns">${r ? '<button id="finish" class="primary">Finish round</button>' : '<button id="start" class="primary">Start round</button>'}<button id="exp2">Export JSON</button></div></div>
    ${past.length ? `<div class="group"><h2>Past rounds here</h2><ul class="past">${past.map(p => { const t = Object.values(p.scores).reduce((s, v) => s + (v.strokes || 0), 0); return `<li><span>${new Date(p.started).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}</span><b>${t || '–'}</b></li>`; }).join('')}</ul></div>` : ''}`;
}
$('#card').addEventListener('click', async e => {
  const tr = e.target.closest('tr[data-no]'); if (tr) { openSheet(+tr.dataset.no); return; }
  if (e.target.id === 'start') { await ensureRound(); renderCard(); }
  if (e.target.id === 'finish') { S.round.ended = new Date().toISOString(); await db.insert('rounds', S.round); S.round = null; S.shots = []; ls.set('round', null); toast('Round saved'); renderCard(); }
  if (e.target.id === 'exp2') exportData();
});

// ---------- builder ----------
function openBuilder() {
  if (!S.holes.length) return;
  S.bi = Math.min(S.hi, S.holes.length - 1); S.pin = null; show('build');
}
function renderBuild() {
  const h = S.holes[S.bi]; if (!h) return;
  const r = h.raw, has = k => !!(r[k] || (k === 'tee' && r.path));
  $('#bname').textContent = `Hole ${h.no} of ${S.holes.length}`;
  $('#bmeta').textContent = `Mapping ${S.course.name}`;
  $('#bstat').innerHTML = [['tee', 'Tee'], ['front', 'Front'], ['center', 'Center'], ['back', 'Back']].map(([k, l]) => `<span class="${has(k) ? 'on' : ''}">${l}</span>`).join('') +
    `<span class="${(r.green || []).length >= 3 ? 'on' : ''}">Green edge ${(r.green || []).length}</span>`;
  $('#bpar').textContent = `Par ${r.par ?? '–'}`;
  $('#bnote').textContent = S.pin ? 'Pin dropped. Tap Tee, Front, Center, Back or Green edge to save it there.'
    : 'Tap the map to drop a pin, or stand on the spot and the buttons use your GPS. Walk the green\'s edge adding points for exact front and back.';
  $('#hint').textContent = 'Tap to drop a pin · drag or pinch to move' + (S.sat ? '' : ' · turn on Satellite in Setup to map from imagery');
  draw();
}
$('#buildAct').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const h = S.holes[S.bi]; if (!h) return; const r = h.raw;
  if (b.dataset.cap) {
    const k = b.dataset.cap;
    if (k === 'undoedge') { if (r.green && r.green.length) r.green = r.green.slice(0, -1); }
    else {
      const p = S.pin || S.me;
      if (!p) { toast('Tap the map to drop a pin, or wait for GPS'); return; }
      const pt = [+p[0].toFixed(7), +p[1].toFixed(7)];
      if (k === 'edge') r.green = (r.green || []).concat([pt]); else r[k] = pt;
      if (k === 'tee' && r.path) r.path = [pt, ...r.path.slice(1)];
      S.pin = null; toast(`${k === 'edge' ? 'Green edge point' : k[0].toUpperCase() + k.slice(1)} saved`);
    }
    await db.insert('holes', r);
  } else if (b.dataset.bpar) {
    r.par = r.par == null ? 4 : Math.max(2, Math.min(6, r.par + +b.dataset.bpar)); await db.insert('holes', r);
  } else if (b.id === 'addHole') {
    const no = Math.max(0, ...S.holes.map(x => x.no)) + 1;
    await db.insert('holes', { id: `${S.courseId}:${no}`, course_id: S.courseId, no, par: null, tee: null, path: null, green: null, front: null, center: null, back: null });
    derive(await db.where('holes', 'course_id', S.courseId)); S.bi = S.holes.length - 1; manual = false; renderBuild(); return;
  } else if (b.id === 'bdone') { S.pin = null; show('play'); return; }
  const keepView = manual;
  derive(S.holes.map(x => x.raw)); manual = keepView; renderBuild();
});
$('#bprev').onclick = () => { S.bi = (S.bi - 1 + S.holes.length) % S.holes.length; S.pin = null; manual = false; renderBuild(); };
$('#bnext').onclick = () => { S.bi = (S.bi + 1) % S.holes.length; S.pin = null; manual = false; renderBuild(); };

// ---------- setup ----------
async function syncSetup() {
  const cs = (await db.all('courses')).sort((a, b) => a.name.localeCompare(b.name));
  $('#courseSel').innerHTML = cs.map(c => `<option value="${esc(c.id)}"${c.id === S.courseId ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
  const mapped = S.holes.filter(h => h.cX).length;
  $('#courseInfo').textContent = `${S.holes.length} holes · ${mapped} with a green mapped · source: ${S.course?.source || '—'}`;
  $('#simBtn').textContent = `Mock GPS: ${S.sim ? 'on' : 'off'}`; $('#simBtn').setAttribute('aria-pressed', S.sim);
  $('#autoBtn').textContent = `Auto-advance: ${S.auto ? 'on' : 'off'}`; $('#autoBtn').setAttribute('aria-pressed', S.auto);
  $('#unitBtn').textContent = `Units: ${S.units === 'yd' ? 'yards' : 'metres'}`;
  $('#satBtn').textContent = `Satellite: ${S.sat ? 'on' : 'off'}`; $('#satBtn').setAttribute('aria-pressed', S.sat);
  const persistent = await db.persistent();
  const [rn, sn] = [(await db.all('rounds')).length, (await db.all('shots')).length];
  $('#dataInfo').textContent = `${rn} round${rn === 1 ? '' : 's'} and ${sn} shot${sn === 1 ? '' : 's'} saved on this phone${persistent ? '' : ' (temporary: this browser has no offline storage)'}.`;
}
$('#courseSel').onchange = async e => { await loadCourse(e.target.value); S.hi = 0; ls.set('hole', 0); syncSetup(); toast(`${S.course.name} loaded`); };
$('#editCourse').onclick = openBuilder;
$('#newCourseBtn').onclick = () => { $('#newCourse').hidden = false; $('#newName').focus(); };
$('#newCourse').onsubmit = async e => {
  e.preventDefault();
  const name = $('#newName').value.trim(); if (!name) return;
  const id = uid('c_');
  await db.insert('courses', { id, name, source: 'mapped on phone', created: new Date().toISOString() });
  await db.insert('holes', { id: `${id}:1`, course_id: id, no: 1, par: null, tee: null, path: null, green: null, front: null, center: null, back: null });
  $('#newName').value = ''; $('#newCourse').hidden = true;
  await loadCourse(id); S.hi = 0; await syncSetup(); openBuilder();
};
$('#delCourse').onclick = async () => {
  const cs = await db.all('courses');
  if (cs.length < 2) { toast('Keep at least one course'); return; }
  const b = $('#delCourse');
  if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = `Tap again to delete ${S.course.name}`; setTimeout(() => { b.dataset.armed = ''; b.textContent = 'Delete course'; }, 4000); return; }
  b.dataset.armed = ''; b.textContent = 'Delete course';
  for (const h of S.holes) await db.remove('holes', h.raw.id);
  await db.remove('courses', S.courseId);
  await loadCourse(cs.find(c => c.id !== S.courseId).id); syncSetup(); toast('Course deleted. Its rounds stay in your export.');
};
$('#file').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const c = fromGeoJSON(JSON.parse(await f.text()), f.name.replace(/\.(geo)?json$/i, ''));
    await seed(c); await loadCourse(c.id); S.hi = 0; await syncSetup(); toast(`Imported ${c.name}: ${c.holes.length} holes`);
  } catch (err) { toast('Could not import: ' + err.message); }
  e.target.value = '';
};
// GeoJSON from OSM or ArcGIS: golf=hole lines (with ref) and golf=green polygons, matched by nearest end.
function fromGeoJSON(gj, name) {
  const fs = (gj.features || []).filter(f => f && f.geometry && f.properties);
  const holes = fs.filter(f => f.properties.golf === 'hole' && f.geometry.type === 'LineString');
  const greens = fs.filter(f => f.properties.golf === 'green' && /Polygon/.test(f.geometry.type));
  if (!holes.length) throw new Error('no golf=hole lines found');
  const rings = greens.map(f => (f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : f.geometry.coordinates[0][0]).map(c => [c[1], c[0]]));
  return { id: uid('c_'), name: gj.name || name || 'Imported course', source: 'GeoJSON import', holes: holes.map((f, i) => {
    const path = f.geometry.coordinates.map(c => [c[1], c[0]]), end = path.at(-1);
    let green = null, bd = 80 / 111000;
    for (const r of rings) { const m = r.reduce((s, p) => [s[0] + p[0] / r.length, s[1] + p[1] / r.length], [0, 0]); const d = Math.hypot(m[0] - end[0], (m[1] - end[1]) * .84); if (d < bd) { bd = d; green = r; } }
    return { no: +f.properties.ref || i + 1, par: +f.properties.par || null, path, green, center: green ? null : end };
  }) };
}
$('#simBtn').onclick = () => setSim(!S.sim);
$('#autoBtn').onclick = () => { S.auto = !S.auto; ls.set('auto', S.auto); syncSetup(); };
$('#unitBtn').onclick = () => { S.units = S.units === 'yd' ? 'm' : 'yd'; ls.set('units', S.units); syncSetup(); };
$('#satBtn').onclick = () => { S.sat = !S.sat; ls.set('sat', S.sat); tileKey = ''; syncSetup(); };
$('#cacheBtn').onclick = precache;

// Download imagery tiles over the course, zoom 15-18, into the same cache the service worker reads.
async function precache() {
  const pts = S.holes.flatMap(h => [...h.pathX, ...(h.gX || [])]);
  if (!pts.length) { toast('Map some holes first'); return; }
  const pad = 150, xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const nw = S.F.ll([Math.min(...xs) - pad, Math.max(...ys) + pad]), se = S.F.ll([Math.max(...xs) + pad, Math.min(...ys) - pad]);
  const urls = [];
  for (let z = 15; z <= 18; z++) for (let x = G.lon2tx(nw[1], z); x <= G.lon2tx(se[1], z); x++) for (let y = G.lat2ty(nw[0], z); y <= G.lat2ty(se[0], z); y++) urls.push(TILE(z, x, y));
  if (urls.length > 3000) { toast('That area is too big to download'); return; }
  const info = $('#cacheInfo'), btn = $('#cacheBtn'); btn.disabled = true;
  let ok = 0, fail = 0;
  try {
    const cache = await caches.open('gg-tiles-v1');
    const queue = urls.slice();
    const worker = async () => {
      while (queue.length) {
        const u = queue.shift();
        try { if (!(await cache.match(u))) { const r = await fetch(u, { mode: 'no-cors' }); await cache.put(u, r); } ok++; } catch { fail++; }
        info.textContent = `Downloading imagery… ${ok + fail} of ${urls.length} tiles`;
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    info.textContent = fail ? `Saved ${ok} of ${urls.length} tiles. ${fail} failed; try again with a better signal.` : `Saved all ${ok} tiles for ${S.course.name}. Imagery now works with no signal.`;
  } catch { info.textContent = 'This browser cannot store imagery offline here.'; }
  btn.disabled = false;
}

// ---------- export ----------
async function buildExport() {
  return { exported_at: new Date().toISOString(), distance_unit: 'yards', coordinate_order: '[lat, lon]',
    courses: await db.all('courses'), holes: await db.all('holes'), rounds: await db.all('rounds'), shots: await db.all('shots') };
}
async function exportData() {
  const name = `golf-gps-${localDate()}.json`, txt = JSON.stringify(await buildExport(), null, 2);
  const file = new File([txt], name, { type: 'application/json' });
  try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; } }
  catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`Exported ${name}`);
}
$('#exportBtn').onclick = exportData;
$('#copyBtn').onclick = async () => {
  try { await navigator.clipboard.writeText(JSON.stringify(await buildExport())); toast('JSON copied'); }
  catch { toast('Copy was blocked; use Export JSON instead'); }
};

// ---------- shell ----------
function show(v) {
  S.view = v; document.body.dataset.view = v;
  $('#playTop').hidden = $('#playAct').hidden = v !== 'play';
  $('#buildTop').hidden = $('#buildAct').hidden = v !== 'build';
  $$('.tabs button').forEach(b => b.toggleAttribute('aria-current', b.dataset.tab === (v === 'build' ? 'setup' : v)));
  $$('.tabs button[aria-current]').forEach(b => b.setAttribute('aria-current', 'page'));
  manual = false; tileKey = ''; hideTip(); resetGesture();
  if (v === 'play') renderPlay(); else if (v === 'build') renderBuild(); else if (v === 'card') renderCard(); else syncSetup();
  requestAnimationFrame(draw);
}
function refresh() {
  if (S.view === 'play') renderPlay(); else if (S.view === 'build') renderBuild(); else if (S.view === 'card') renderCard();
}
$$('.tabs button').forEach(b => b.onclick = () => show(b.dataset.tab));
$('#prev').onclick = () => go(S.hi - 1); $('#next').onclick = () => go(S.hi + 1);
$('#mark').onclick = addShot; $('#undo').onclick = undoShot;
// Club picker: a grid, so the choice is saved the instant you tap it.
function setClub(c) {
  S.club = c; ls.set('club', c);
  $('#clubVal').textContent = c;
  $$('#clubGrid button').forEach(b => b.setAttribute('aria-pressed', b.dataset.club === c));
}
$('#clubGrid').innerHTML = CLUBS.map(c => `<button data-club="${c}">${c}</button>`).join('');
$('#clubGrid').onclick = e => { const b = e.target.closest('[data-club]'); if (b) { setClub(b.dataset.club); $('#clubs').close(); } };
$('#clubBtn').onclick = () => { try { $('#clubs').showModal(); } catch { $('#clubs').setAttribute('open', ''); } };
// Tapping outside a dialog (on the dimmed backdrop) closes it.
for (const d of ['#clubs', '#sheet']) $(d).addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });
setClub(S.club);
let tt; function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => el.classList.remove('show'), 2200); }
new ResizeObserver(() => { tileKey = ''; draw(); }).observe(svg);

(async function init() {
  for (const c of COURSES) if (!(await db.get('courses', c.id))) await seed(c);   // adds any new built-in course
  await loadCourse(S.courseId);
  defaultClub();
  show('play');
  startGps();
  if (window.self === window.top && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
})();
