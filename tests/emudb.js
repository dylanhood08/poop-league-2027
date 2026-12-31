// The same handles as the stand-in database (mockdb.js), but every request is passed on to a running Firebase Realtime
// Database emulator, so reads, writes, rules and the live stream are answered by Google's own server code.
// What the emulator cannot be told to do on demand (a busy server, a stream that fails or stays silent) is injected here,
// in front of it. "denyAll" and "openRoot" are not faked: they publish other rules to the emulator.
// Alongside, this keeps its own copy of what the emulator accepted (db.tree), asks rules-eval.js what it would have
// decided for each request, and notes every case where the emulator decided otherwise.
// Test use only.
const http = require('http');
const fs = require('fs');
const rulesEval = require('./rules-eval.js');
const { set } = rulesEval;

function makeEmuDb(opts) {
  const emu = new URL(opts.emu), ns = opts.ns || 'e2e-' + Date.now().toString(36);
  const RULES = fs.readFileSync(opts.rulesFile, 'utf8');
  const DENY = JSON.stringify({ rules: { '.read': false, '.write': false } });
  const OPEN = JSON.stringify({ rules: { '.read': true, '.write': true } });
  const real = rulesEval.load(opts.rulesFile);
  const owner = { Authorization: 'Bearer owner' };
  const db = { tree: {}, log: [], disagree: [], errors: [], clients: new Set(), server: null, port: 0, ns, published: 0, compared: 0, emulator: true };
  let busy = Promise.resolve(), rulesNow = 'none';
  const queue = (fn) => { busy = busy.then(fn).catch((e) => { db.errors.push(String(e && e.message || e)); }); return busy; };
  const call = (method, path, body, headers) => new Promise((ok, no) => {
    const h = Object.assign({}, headers); if (body != null) h['Content-Length'] = Buffer.byteLength(body);
    const r = http.request({ host: emu.hostname, port: emu.port, method, path: path + (path.includes('?') ? '&' : '?') + 'ns=' + ns, headers: h }, (res) => {
      let raw = ''; res.setEncoding('utf8'); res.on('data', (d) => { raw += d; }); res.on('end', () => ok({ status: res.statusCode, body: raw }));
    });
    r.on('error', no); if (body != null) r.write(body); r.end();
  });
  const publish = (kind) => queue(async () => {
    const r = await call('PUT', '/.settings/rules.json', kind === 'deny' ? DENY : kind === 'open' ? OPEN : RULES, owner);
    if (r.status !== 200) throw new Error('the emulator did not take the ' + kind + ' rules: ' + r.body);
    rulesNow = kind; db.published++;
  });
  const flags = { denyAll: false, openRoot: false };
  const applyRules = () => publish(flags.denyAll ? 'deny' : flags.openRoot ? 'open' : 'std');
  db.mode = {
    writeStatus: 0, sseStatus: 0, mute: false, lag: 0, gone: false,
    get denyAll() { return flags.denyAll; }, set denyAll(v) { flags.denyAll = !!v; applyRules(); },
    get openRoot() { return flags.openRoot; }, set openRoot(v) { flags.openRoot = !!v; applyRules(); },
  };
  const pathOf = (segs) => '/' + segs.map(encodeURIComponent).join('/') + '.json';
  // a change made behind the app's back, with the owner's rights (the rules do not apply to it)
  db.write = (segs, val) => {
    set(db.tree, segs, val);
    return queue(async () => { const r = await call(val == null ? 'DELETE' : 'PUT', pathOf(segs), val == null ? null : JSON.stringify(val), owner); if (r.status !== 200) throw new Error('owner write refused at ' + segs.join('/') + ': ' + r.status + ' ' + r.body.slice(0, 120)); });
  };
  db.seed = db.write;
  db.dropStreams = () => { for (const c of db.clients) { try { c.res.destroy(); } catch (e) { /* gone */ } if (c.up) c.up.destroy(); } db.clients.clear(); };
  const canon = (v) => (v && typeof v === 'object' ? Object.keys(v).sort().reduce((o, k) => { o[k] = canon(v[k]); return o; }, Array.isArray(v) ? [] : {}) : v);
  db.verify = async () => {                               // is the emulator holding exactly what this copy says it holds?
    await busy;
    const r = await call('GET', '/.json', null, owner);
    const theirs = JSON.stringify(canon(JSON.parse(r.body) || {})), mine = JSON.stringify(canon(JSON.parse(JSON.stringify(db.tree)) || {}));
    return { same: theirs === mine, bytes: theirs.length, mineBytes: mine.length };
  };

  db.server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), m = /^\/(.*)\.json$/.exec(u.pathname);
    const cors = { 'Access-Control-Allow-Origin': req.headers.origin || '*' };
    const answer = (status, body) => { db.log.push({ method: req.method, path: u.pathname, status, sse: false, injected: true }); res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' }, cors)); res.end(JSON.stringify(body)); };
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    await busy;
    if (db.mode.lag) await new Promise((r) => setTimeout(r, db.mode.lag));
    const segs = m ? m[1].split('/').filter(Boolean).map(decodeURIComponent) : null;
    const sse = req.method === 'GET' && /text\/event-stream/.test(req.headers.accept || '');
    const writing = req.method === 'PUT' || req.method === 'DELETE' || req.method === 'PATCH';
    if (req.method !== 'OPTIONS') {
      if (db.mode.gone) return answer(404, { error: 'no such database' });
      if (sse && db.mode.sseStatus) return answer(db.mode.sseStatus, { error: 'no streaming here' });
      if (sse && db.mode.mute) {                             // headers only, never a first answer
        db.log.push({ method: 'GET', path: u.pathname, status: 200, sse: true, injected: true });
        res.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }, cors));
        const c = { res, up: null }; db.clients.add(c); req.on('close', () => db.clients.delete(c)); return;
      }
      if (writing && db.mode.writeStatus) return answer(db.mode.writeStatus, { error: db.mode.writeStatus === 401 ? 'Permission denied' : 'unavailable' });
    }
    let val; if (req.method === 'PUT' || req.method === 'PATCH') { try { val = JSON.parse(raw); } catch (e) { val = undefined; } }
    // what rules-eval.js says about this request, to compare with the emulator's verdict
    let expect = null;
    if (segs && rulesNow === 'std') {
      if (req.method === 'GET') expect = real.canRead(db.tree, segs);
      else if (req.method === 'DELETE') expect = real.canWrite(db.tree, segs, null);
      else if (req.method === 'PUT' && val !== undefined) expect = real.canWrite(db.tree, segs, val);
    }
    const headers = {};
    for (const k of ['accept', 'origin', 'content-type', 'access-control-request-method', 'access-control-request-headers', 'cache-control', 'pragma']) if (req.headers[k]) headers[k] = req.headers[k];
    if (writing && raw) headers['Content-Length'] = Buffer.byteLength(raw);
    const up = http.request({ host: emu.hostname, port: emu.port, method: req.method, path: u.pathname + (u.search ? u.search + '&' : '?') + 'ns=' + ns, headers }, (ur) => {
      const verdict = ur.statusCode === 200 ? true : ur.statusCode === 401 ? false : null;
      if (expect !== null && verdict !== null) { db.compared++; if (verdict !== expect) db.disagree.push({ method: req.method, path: u.pathname, val, emulator: verdict, mine: expect }); }
      if (/text\/event-stream/.test(ur.headers['content-type'] || '')) {
        db.log.push({ method: 'GET', path: u.pathname, status: ur.statusCode, sse: true });
        res.writeHead(ur.statusCode, ur.headers); ur.pipe(res);
        const c = { res, up }; db.clients.add(c);
        const bye = () => { db.clients.delete(c); up.destroy(); };
        req.on('close', bye); res.on('close', bye);
        return;
      }
      const parts = []; ur.on('data', (d) => parts.push(d));
      ur.on('end', () => {
        if (ur.statusCode === 200 && segs && (req.method === 'PUT' || req.method === 'DELETE')) set(db.tree, segs, req.method === 'DELETE' ? null : val);
        if (req.method !== 'OPTIONS') db.log.push({ method: req.method, path: u.pathname, status: ur.statusCode, sse: false });
        res.writeHead(ur.statusCode, ur.headers); res.end(Buffer.concat(parts));
      });
    });
    up.on('error', (e) => { db.errors.push('emulator unreachable: ' + e.message); try { res.writeHead(502, cors); res.end(); } catch (x) { /* already answered */ } });
    if (writing && raw) up.write(raw);
    up.end();
  });
  db.listen = async (port) => {
    await publish('std'); await busy;
    if (db.errors.length) throw new Error(db.errors.join('; '));
    await new Promise((ok, no) => { db.server.once('error', no); db.server.listen(port, '127.0.0.1', () => { db.port = db.server.address().port; ok(); }); });
    return db;
  };
  db.close = () => new Promise((ok) => { db.dropStreams(); db.server.close(() => ok()); if (db.server.closeAllConnections) db.server.closeAllConnections(); });
  return db;
}
module.exports = { makeEmuDb };
