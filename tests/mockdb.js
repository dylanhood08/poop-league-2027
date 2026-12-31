// A local stand-in for the Firebase Realtime Database REST API (GET / PUT / PATCH / DELETE on <path>.json, plus
// server-sent-event streaming). Given a rules file it decides reads and writes from that file's own text (rules-eval.js)
// and notes every request on which its hand-written copy of the rules would have decided differently. Test use only.
const http = require('http');
const rulesEval = require('./rules-eval.js');

const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
function get(tree, segs) { let n = tree; for (const s of segs) { if (n == null || typeof n !== 'object' || !Object.prototype.hasOwnProperty.call(n, s)) return null; n = n[s]; } return n == null ? null : n; }
function set(tree, segs, val) {
  if (!segs.length) { for (const k of Object.keys(tree)) delete tree[k]; if (val && typeof val === 'object') Object.assign(tree, clone(val)); return; }
  if (val == null) {                                   // delete, then prune empty parents like the real thing
    const chain = [tree]; let n = tree;
    for (let i = 0; i < segs.length - 1; i++) { if (n == null || typeof n[segs[i]] !== 'object') return; n = n[segs[i]]; chain.push(n); }
    delete n[segs[segs.length - 1]];
    for (let i = chain.length - 1; i > 0; i--) if (!Object.keys(chain[i]).length) delete chain[i - 1][segs[i - 1]]; else break;
    return;
  }
  let n = tree;
  for (let i = 0; i < segs.length - 1; i++) { if (n[segs[i]] == null || typeof n[segs[i]] !== 'object') n[segs[i]] = {}; n = n[segs[i]]; }
  n[segs[segs.length - 1]] = clone(val);
}
const isNum = (x) => typeof x === 'number' && isFinite(x);
const only = (o, keys) => Object.keys(o).every((k) => keys.includes(k));
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const validMeta = (o) => isObj(o) && only(o, ['v', 'c']) && isNum(o.v) && isNum(o.c);
const validPlayer = (o) => isObj(o) && only(o, ['name', 'emoji', 'c']) && typeof o.name === 'string' && o.name.length > 0 && o.name.length <= 60
  && typeof o.emoji === 'string' && o.emoji.length > 0 && o.emoji.length <= 16 && isNum(o.c);
const validLog = (o) => isObj(o) && only(o, ['t', 'd', 'm', 's', 'l', 'n']) && isNum(o.t)
  && typeof o.d === 'string' && /^20[0-9][0-9]-(0[1-9]|1[012])-(0[1-9]|[12][0-9]|3[01])$/.test(o.d)
  && isNum(o.m) && o.m >= 0 && o.m < 1440 && isNum(o.s) && o.s >= 1 && o.s <= 5 && isNum(o.l) && o.l >= 1 && o.l <= 7
  && (o.n === undefined || (typeof o.n === 'string' && o.n.length <= 240));

// The rules, by hand: who may read, and what a write must look like at the place its rule sits.
const canRead = (segs) => segs[0] === 'leagues' && segs.length >= 2 && segs[1].length >= 16;
function canWrite(tree, segs, val) {
  if (segs[0] !== 'leagues' || segs.length < 3 || segs[1].length < 16) return false;
  const area = segs[2];
  let depth, valid;
  if (area === 'meta') { depth = 3; valid = validMeta; if (get(tree, segs.slice(0, 3)) != null) return false; }
  else if (area === 'players') { depth = 4; valid = validPlayer; if (segs.length < 4 || segs[3].length > 24) return false; }
  else if (area === 'logs') { depth = 5; valid = validLog; if (segs.length < 5 || segs[3].length > 24 || segs[4].length > 24) return false; }
  else return false;
  const loc = segs.slice(0, depth), box = { v: clone(get(tree, loc)) };
  if (segs.length === depth) box.v = clone(val);
  else { if (!isObj(box.v)) box.v = {}; set(box.v, segs.slice(depth), val); if (!Object.keys(box.v).length) box.v = null; }
  return box.v == null ? true : valid(box.v);
}

function makeDb(opts) {
  opts = opts || {};
  const db = { tree: {}, log: [], clients: new Set(), mode: {}, keepAliveMs: opts.keepAliveMs || 30000, server: null, port: 0, disagree: [] };
  const real = opts.rulesFile ? rulesEval.load(opts.rulesFile) : null;
  const mayRead = (segs) => { const mine = canRead(segs); if (!real) return mine; const r = real.canRead(db.tree, segs); if (r !== mine) db.disagree.push({ read: segs.join('/'), rules: r, copy: mine }); return r; };
  const mayWrite = (tree, segs, val) => { const mine = canWrite(tree, segs, val); if (!real) return mine; const r = real.canWrite(tree, segs, val); if (r !== mine) db.disagree.push({ write: segs.join('/'), val, rules: r, copy: mine }); return r; };
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, PATCH, DELETE, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' };
  const say = (res, ev, data) => { try { res.write('event: ' + ev + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch (e) { /* gone */ } };
  function changed(segs) {
    if (db.mode.silent) return;
    for (const c of db.clients) {
      const b = c.segs;
      if (segs.length >= b.length && b.every((s, i) => segs[i] === s)) say(c.res, 'put', { path: '/' + segs.slice(b.length).join('/'), data: get(db.tree, segs) });
      else if (segs.every((s, i) => b[i] === s)) say(c.res, 'put', { path: '/', data: get(db.tree, b) });
    }
  }
  db.write = (segs, val) => { set(db.tree, segs, val); changed(segs); };          // a change made behind the app's back, as another device would
  db.seed = async (segs, val) => db.write(segs, val);
  db.dropStreams = () => { for (const c of db.clients) { clearInterval(c.timer); c.res.destroy(); } db.clients.clear(); };
  db.server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), m = /^\/(.*)\.json$/.exec(u.pathname);
    const done = (status, body, extra) => {
      db.log.push({ method: req.method, path: u.pathname, status, sse: false });
      const go = () => { res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' }, CORS, extra)); res.end(body === undefined ? '' : JSON.stringify(body)); };
      if (db.mode.lag) setTimeout(go, db.mode.lag); else go();
    };
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
    if (!m) return done(404, { error: 'not a database path' });
    const segs = m[1].split('/').filter(Boolean).map(decodeURIComponent);
    if (db.mode.gone) return done(404, { error: 'no such database' });
    if (req.method === 'GET') {
      const sse = /text\/event-stream/.test(req.headers.accept || '');
      if (sse && db.mode.sseStatus) return done(db.mode.sseStatus, { error: 'no streaming here' });
      if (db.mode.openRoot && !segs.length && !sse) return done(200, u.searchParams.get('shallow') === 'true' && db.tree.leagues ? { leagues: true } : null);   // a database left in test mode
      if (db.mode.denyAll || !mayRead(segs)) return done(401, { error: 'Permission denied' });
      if (!sse) return done(200, get(db.tree, segs));
      db.log.push({ method: 'GET', path: u.pathname, status: 200, sse: true });
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }, CORS));
      if (db.mode.mute) return;                                                   // headers only, never a first answer
      say(res, 'put', { path: '/', data: get(db.tree, segs) });
      const c = { res, segs, timer: setInterval(() => { if (!db.mode.silent) say(res, 'keep-alive', null); }, db.keepAliveMs) };
      db.clients.add(c);
      req.on('close', () => { clearInterval(c.timer); db.clients.delete(c); });
      return;
    }
    if (req.method !== 'PUT' && req.method !== 'PATCH' && req.method !== 'DELETE') return done(405, { error: 'method' });
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      if (db.mode.writeStatus) return done(db.mode.writeStatus, { error: db.mode.writeStatus === 401 ? 'Permission denied' : 'unavailable' });
      let val = null;
      if (req.method !== 'DELETE') { try { val = JSON.parse(raw); } catch (e) { return done(400, { error: 'Invalid data; couldn\'t parse JSON object.' }); } }
      if (db.mode.denyAll) return done(401, { error: 'Permission denied' });
      if (req.method === 'PATCH') {
        if (!isObj(val)) return done(400, { error: 'patch needs an object' });
        const writes = Object.keys(val).map((k) => [segs.concat(k.split('/').filter(Boolean)), val[k]]);
        const trial = clone(db.tree) || {};
        for (const [p, v] of writes) { if (!mayWrite(trial, p, v)) return done(401, { error: 'Permission denied' }); set(trial, p, v); }
        for (const [p, v] of writes) db.write(p, v);
        return done(200, val);
      }
      if (!mayWrite(db.tree, segs, val)) return done(401, { error: 'Permission denied' });
      db.write(segs, val);
      done(200, val);
    });
  });
  db.listen = (port) => new Promise((ok, no) => { db.server.once('error', no); db.server.listen(port, '127.0.0.1', () => { db.port = db.server.address().port; ok(db); }); });
  db.close = () => new Promise((ok) => { db.dropStreams(); db.server.close(() => ok()); if (db.server.closeAllConnections) db.server.closeAllConnections(); });
  return db;
}
module.exports = { makeDb, canRead, canWrite, get, set };
