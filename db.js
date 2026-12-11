// db.js: a small SQL-flavoured wrapper around IndexedDB.
//   Tables (object stores):
//     courses (id, name, source, created)
//     holes   (id = "courseId:no", course_id, no, par, tee, path, green, front, center, back)
//     rounds  (id, course_id, started, ended, scores: { "<hole no>": { strokes, putts } })
//     shots   (id, round_id, course_id, hole_no, club, lat, lon, acc, ts, distance_yd)
//   API: db.insert(table, row)        -> upsert one row
//        db.insertMany(table, rows)
//        db.get(table, id)            -> SELECT * WHERE id = ?
//        db.all(table)                -> SELECT *
//        db.where(table, column, val) -> SELECT * WHERE column = ?  (indexed columns)
//        db.remove(table, id)         -> DELETE WHERE id = ?
// If IndexedDB is unavailable (some private or embedded browsers) it falls back
// to memory, so the app still runs; data then lasts only until the page closes.

const NAME = 'golf-gps', VERSION = 1;
const SCHEMA = {
  courses: [],
  holes: ['course_id'],
  rounds: ['course_id'],
  shots: ['round_id', 'course_id'],
};

const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = t => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = t.onabort = () => rej(t.error); });

let opening = null;
function open() {
  if (!opening) opening = new Promise((res, rej) => {
    try {
      const r = indexedDB.open(NAME, VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const [t, idx] of Object.entries(SCHEMA)) {
          if (d.objectStoreNames.contains(t)) continue;
          const s = d.createObjectStore(t, { keyPath: 'id' });
          idx.forEach(i => s.createIndex(i, i));
        }
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  });
  return opening;
}

const idb = {
  async insert(t, row) { const x = (await open()).transaction(t, 'readwrite'); x.objectStore(t).put(row); await done(x); return row; },
  async insertMany(t, rows) { const x = (await open()).transaction(t, 'readwrite'); const s = x.objectStore(t); rows.forEach(r => s.put(r)); await done(x); return rows.length; },
  async get(t, id) { return req((await open()).transaction(t).objectStore(t).get(id)); },
  async all(t) { return req((await open()).transaction(t).objectStore(t).getAll()); },
  async where(t, col, val) { return req((await open()).transaction(t).objectStore(t).index(col).getAll(val)); },
  async remove(t, id) { const x = (await open()).transaction(t, 'readwrite'); x.objectStore(t).delete(id); await done(x); },
};

const mem = Object.fromEntries(Object.keys(SCHEMA).map(t => [t, new Map()]));
const clone = v => v == null ? v : JSON.parse(JSON.stringify(v));
const memdb = {
  async insert(t, row) { mem[t].set(row.id, clone(row)); return row; },
  async insertMany(t, rows) { rows.forEach(r => mem[t].set(r.id, clone(r))); return rows.length; },
  async get(t, id) { return clone(mem[t].get(id)); },
  async all(t) { return [...mem[t].values()].map(clone); },
  async where(t, col, val) { return [...mem[t].values()].filter(r => r[col] === val).map(clone); },
  async remove(t, id) { mem[t].delete(id); },
};

let backend = null;
async function pick() {
  if (backend) return backend;
  try { await open(); backend = idb; } catch (e) { backend = memdb; }
  return backend;
}

export const db = new Proxy({}, {
  get: (_, fn) => fn === 'persistent'
    ? async () => (await pick()) === idb
    : async (...args) => (await pick())[fn](...args),
});
