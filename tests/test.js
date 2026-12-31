// End-to-end checks of the app in a phone-sized Chromium, against the local stand-in database (mockdb.js) or, with EMU
// set to the address of a running Firebase Realtime Database emulator, against Google's own database server code.
// Needs Node 18+ and Playwright with Chromium. A full run takes a minute or two.
// Usage: [EMU=http://127.0.0.1:9000] node tests/test.js [site-dir] [only-pattern]
//   site-dir      the folder holding index.html; the repository root by default
//   only-pattern  a regular expression choosing sections, e.g. '^(setup|join|log)$'; later sections build on these three
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const { makeDb } = require('./mockdb.js');
const { makeEmuDb } = require('./emudb.js');
const EMU = process.env.EMU || '';

const SITE = path.resolve(process.argv[2] || path.join(__dirname, '..')), ONLY = process.argv[3] ? new RegExp(process.argv[3]) : null;
const APP_PORT = 4173, DB_PORT = 9123, BASE = '/poop-league-2027/';
const APP = 'http://localhost:' + APP_PORT + BASE, DBURL = 'http://127.0.0.1:' + DB_PORT;
const OUT = path.join(__dirname, 'out'); fs.mkdirSync(OUT, { recursive: true });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const site = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (!p.startsWith(BASE)) { res.writeHead(404); res.end('not found'); return; }
  p = p.slice(BASE.length) || 'index.html';
  const f = path.join(SITE, p);
  if (!f.startsWith(SITE) || f.includes('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
  fs.createReadStream(f).pipe(res);
});

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok || detail === undefined ? '' : '   -> ' + String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400)));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, step) { const t0 = Date.now(); for (;;) { let v; try { v = await fn(); } catch (e) { v = false; } if (v) return v; if (Date.now() - t0 > (ms || 4000)) return false; await sleep(step || 50); } }
const link = (key, hash) => APP + '?d=' + encodeURIComponent(DBURL) + '&k=' + key + (hash || '');
const PRE = () => new Date().getFullYear() < 2027;

async function phone(browser, o) {
  o = o || {};
  const ctx = await browser.newContext({ viewport: { width: o.width || 390, height: o.height || 844 }, colorScheme: o.scheme || 'light', userAgent: o.ua, serviceWorkers: o.sw ? 'allow' : 'block', permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) errs.push('console: ' + m.text()); });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  if (o.time) await page.clock.setFixedTime(new Date(o.time));
  return { ctx, page, errs };
}
async function open(page, url) { await page.goto(url); await page.waitForFunction(() => { const s = document.querySelector('.poster .status'); return !s || s.textContent !== 'Loading…'; }); }
async function ready(page) { await page.waitForSelector('.season', { timeout: 8000 }); }
async function addPlayer(page, name, emo) {
  await page.click('#btn-join'); await page.waitForSelector('#dlg-pl[open]');
  await page.fill('#pl-name', name); if (emo != null) await page.check('#emo-' + emo);
  await page.click('#pl-save'); await page.waitForSelector('#btn-log');
}
async function logOne(page, o) {
  o = o || {};
  await page.click('#btn-log'); await page.waitForSelector('#dlg-log[open]');
  if (o.size) await page.check('#size-' + o.size);
  if (o.liq) await page.check('#liq-' + o.liq);
  if (o.when) { await page.check('#when-custom'); await page.fill('#log-when', o.when); }
  if (o.note) await page.fill('#log-note', o.note);
  if (o.enter) await page.press('#log-note', 'Enter'); else await page.click('#log-save');
  if (!o.stay) await page.waitForSelector('#dlg-log:not([open])', { state: 'attached' });
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const text = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); return el ? el.textContent : null; }, sel);
const ls = (page, k) => page.evaluate((key) => localStorage.getItem(key), k);

(async () => {
  await new Promise((r) => site.listen(APP_PORT, '127.0.0.1', r));
  const rulesFile = path.join(SITE, 'database.rules.json');
  const db = EMU ? await makeEmuDb({ emu: EMU, rulesFile }).listen(DB_PORT) : await makeDb({ keepAliveMs: 1000, rulesFile }).listen(DB_PORT);
  console.log(EMU ? 'database: the Firebase emulator at ' + EMU + ' (namespace ' + db.ns + ')' : 'database: the local stand-in');
  const browser = await chromium.launch();
  const league = (k) => (db.tree.leagues || {})[k] || {};
  const logsOf = (k, pid) => Object.entries((league(k).logs || {})[pid] || {});
  const run = async (name, fn) => { if (ONLY && !ONLY.test(name)) return; try { await fn(); } catch (e) { check(name + ' (threw)', false, e.message.split('\n')[0]); } };
  let KEY = null, P1 = null, P2 = null;
  const A = await phone(browser);                      // the league's founder
  const pageA = A.page;

  await run('setup', async () => {
    await open(pageA, APP);
    check('first run shows the join and start tiles', await pageA.isVisible('#su-join') && await pageA.isVisible('#su-start'));
    check('first run hides the tab bar', await pageA.isHidden('#tabs'));
    check('first run has no sideways scroll', (await overflow(pageA)) === 0, await overflow(pageA));
    await pageA.click('#su-start');
    check('start: empty address is refused', /Paste the database address first/.test(await text(pageA, '#su-start-err')));
    await pageA.fill('#su-db', 'https://example.com/not-a-database'); await pageA.click('#su-start');
    check('start: a non-Firebase address is refused', /doesn’t look like a database address/.test(await text(pageA, '#su-start-err')), await text(pageA, '#su-start-err'));
    await pageA.fill('#su-db', 'https://console.firebase.google.com/project/demo/database/demo-default-rtdb/data'); await pageA.click('#su-start');
    check('start: the console page’s own address gets a pointed hint', /address of the console page itself/.test(await text(pageA, '#su-start-err')), await text(pageA, '#su-start-err'));
    await pageA.fill('#su-db', 'http://127.0.0.1:1'); await pageA.click('#su-start');
    await pageA.waitForFunction(() => /Couldn’t reach/.test(document.querySelector('#su-start-err').textContent), null, { timeout: 20000 }).catch(() => {});
    check('start: an unreachable database says so', /Couldn’t reach that database/.test(await text(pageA, '#su-start-err')), await text(pageA, '#su-start-err'));
    db.mode.denyAll = true;
    await pageA.fill('#su-db', DBURL); await pageA.press('#su-db', 'Enter');
    await pageA.waitForFunction(() => /refused/.test(document.querySelector('#su-start-err').textContent)).catch(() => {});
    check('start: a database without the rules says to publish them', /The database refused\. Open its Rules tab/.test(await text(pageA, '#su-start-err')), await text(pageA, '#su-start-err'));
    db.mode.denyAll = false;
    db.mode.openRoot = true;
    await pageA.click('#su-start');
    await pageA.waitForFunction(() => /open to anyone/.test(document.querySelector('#su-start-err').textContent)).catch(() => {});
    check('start: a database left open (test mode) is turned down, and no league is made in it', /open to anyone who finds it \(test mode\)/.test(await text(pageA, '#su-start-err')) && !db.tree.leagues, await text(pageA, '#su-start-err'));
    db.mode.openRoot = false;
    await pageA.click('#su-how summary');
    const shown = await text(pageA, '#su-rules'), file = fs.readFileSync(path.join(SITE, 'database.rules.json'), 'utf8');
    check('the rules shown in the app are the rules file', JSON.stringify(JSON.parse(shown)) === JSON.stringify(JSON.parse(file)));
    await pageA.click('#su-copy');
    check('copy the rules puts them on the clipboard', JSON.stringify(JSON.parse(await pageA.evaluate(() => navigator.clipboard.readText()))) === JSON.stringify(JSON.parse(file)));
    await pageA.click('#su-start');
    await ready(pageA);
    const u = new URL(pageA.url()); KEY = u.searchParams.get('k');
    check('start: the league opens and its key is in the address', /^[a-z0-9]{20}$/.test(KEY || '') && u.searchParams.get('d') === DBURL, pageA.url());
    check('start: the database holds the league marker', league(KEY).meta && league(KEY).meta.v === 1 && typeof league(KEY).meta.c === 'number', league(KEY));
    check('start: the tab bar is back', await pageA.isVisible('#tabs'));
    check('start: the league is remembered', JSON.parse(await ls(pageA, 'pl27:league')).key === KEY);
  });

  await run('join', async () => {
    check('empty league asks the founder to add themselves', /Add yourself/.test(await text(pageA, '#btn-join')) && /Start the league/.test(await text(pageA, 'main')), await text(pageA, '#btn-join'));
    await addPlayer(pageA, 'Ava', 3);
    P1 = await ls(pageA, 'pl27:me:' + KEY);
    const ok = await until(() => league(KEY).players && league(KEY).players[P1]);
    check('adding yourself writes the player', ok && ok.name === 'Ava' && typeof ok.c === 'number' && Object.keys(ok).sort().join() === 'c,emoji,name', league(KEY).players);
    check('a lone player sees the invite tile on the Log tab', await pageA.isVisible('#invite'));
    check('the invite link names this database and league', (await pageA.inputValue('#invite-url')) === link(KEY), await pageA.inputValue('#invite-url'));
    await pageA.click('#btn-copy');
    check('copy puts the invite link on the clipboard', (await pageA.evaluate(() => navigator.clipboard.readText())) === link(KEY));
    check('the page has no <form>', (await pageA.evaluate(() => document.forms.length)) === 0);
  });

  await run('log', async () => {
    await logOne(pageA, { size: 5, liq: 6 });
    check('a log is confirmed with its size and type', new RegExp((PRE() ? 'Warm-up logged' : 'Logged') + '\\. Colossal, Mushy\\.').test(await text(pageA, '#toast')), await text(pageA, '#toast'));
    check('the count goes up at once', (await text(pageA, '#hero-num')) === '1');
    const tb = await pageA.evaluate(() => { const r = document.querySelector('#toast-act').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
    check('Undo is a full-size tap target', tb[0] >= 44 && tb[1] >= 44, tb);
    const got = await until(() => logsOf(KEY, P1).length === 1 && logsOf(KEY, P1)[0]);
    check('the log reaches the database with exactly its fields', got && got[1].s === 5 && got[1].l === 6 && Object.keys(got[1]).sort().join() === 'd,l,m,s,t', got);
    await logOne(pageA, { size: 2, note: '  Post-burrito   regrets ', enter: true });
    const two = await until(() => logsOf(KEY, P1).length === 2 && logsOf(KEY, P1).find(([, v]) => v.n));
    check('Enter in the note saves, and the note is tidied', two && two[1].n === 'Post-burrito regrets' && two[1].s === 2 && two[1].l === 4, two);
    await pageA.click('#toast-act');
    check('undo takes the log back out of the database', await until(() => logsOf(KEY, P1).length === 1) && (await text(pageA, '#hero-num')) === '1', logsOf(KEY, P1));
    const [eid] = logsOf(KEY, P1)[0];
    await pageA.click('#e-' + eid); await pageA.waitForSelector('#dlg-log[open]');
    check('editing opens with the saved choices', await pageA.isChecked('#size-5') && await pageA.isChecked('#liq-6') && await pageA.isVisible('#log-del'));
    await pageA.check('#size-4'); await pageA.click('#log-save');
    check('an edit rewrites the same log', await until(() => logsOf(KEY, P1).length === 1 && logsOf(KEY, P1)[0][0] === eid && logsOf(KEY, P1)[0][1].s === 4), logsOf(KEY, P1));
    check('an edit says what was saved', /Saved\. Large, Mushy\./.test(await text(pageA, '#toast')), await text(pageA, '#toast'));
    const d = new Date(Date.now() - 26 * 3600 * 1000), p2 = (n) => String(n).padStart(2, '0'), day = d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
    await logOne(pageA, { size: 1, liq: 1, when: day + 'T07:05' });
    const back = await until(() => logsOf(KEY, P1).find(([, v]) => v.d === day));
    check('a backdated log keeps the chosen day and minute', back && back[1].m === 425 && back[1].s === 1, logsOf(KEY, P1));
    await logOne(pageA, { when: '2031-01-01T00:00', stay: true });
    check('a time in the future is refused', /in the future/.test(await text(pageA, '#log-err')), await text(pageA, '#log-err'));
    await pageA.click('#log-x');
    await pageA.click('#e-' + back[0]); await pageA.waitForSelector('#dlg-log[open]');
    await pageA.click('#log-del');
    check('delete asks for a second tap', /Tap again/.test(await text(pageA, '#log-del')) && logsOf(KEY, P1).length === 2);
    await pageA.click('#log-del');
    check('delete removes the log from the database', await until(() => logsOf(KEY, P1).length === 1), logsOf(KEY, P1));
  });

  await run('tabs', async () => {
    await pageA.click('#tab-league');
    check('the league tab lists the standings', /Standings/.test(await text(pageA, 'main')) && await pageA.isVisible('#rk-' + P1));
    await pageA.click('#mode-size'); check('largeness mode shows the average size', /Average size, from 1/.test(await text(pageA, 'main')));
    await pageA.click('#mode-liq'); check('liquidity mode shows the index', /Liquidity index, from 0/.test(await text(pageA, 'main')));
    await pageA.click('#tab-stats');
    check('the stats tab has largeness, liquidity and the calendar', /Largeness/.test(await text(pageA, 'main')) && /Liquidity/.test(await text(pageA, 'main')) && await pageA.isVisible('#cal'));
    await pageA.click('#tab-me');
    check('the me tab has the invite link and the players', await pageA.isVisible('#btn-invite') && /Players/.test(await text(pageA, 'main')));
    await pageA.click('#btn-edit-me'); await pageA.fill('#pl-name', 'Ava B'); await pageA.check('#emo-7'); await pageA.click('#pl-save');
    const c0 = league(KEY).players[P1].c;
    check('renaming rewrites the player and keeps the join date', await until(() => league(KEY).players[P1].name === 'Ava B') && league(KEY).players[P1].c === c0 && Object.keys(league(KEY).players).length === 1, league(KEY).players);
    check('nothing overflows sideways on any tab', (await overflow(pageA)) === 0);
    await pageA.click('#tab-log');
  });

  const B = await phone(browser);                      // a friend with the invite link
  const pageB = B.page;
  await run('friend', async () => {
    await open(pageB, link(KEY)); await ready(pageB);
    check('the invite link opens the league for a friend', await pageB.isVisible('#claim-' + P1) && /I’m new, add me/.test(await text(pageB, '#btn-join')), await text(pageB, 'main'));
    await pageB.click('#btn-join'); await pageB.fill('#pl-name', 'ava b'); await pageB.click('#pl-save');
    check('a name already taken is refused', /already plays as Ava B/.test(await text(pageB, '#pl-err')), await text(pageB, '#pl-err'));
    await pageB.fill('#pl-name', 'Ben'); await pageB.click('#pl-save'); await pageB.waitForSelector('#btn-log');
    P2 = await ls(pageB, 'pl27:me:' + KEY);
    await pageA.click('#tab-league');
    check('the founder sees the friend appear without reloading', !!(await until(() => pageA.isVisible('#rk-' + P2), 5000)));
    await pageA.click('#tab-log');
    check('with two players the invite tile leaves the Log tab', !(await pageA.isVisible('#invite')));
    await logOne(pageB, { size: 3, liq: 7, note: 'hello from Ben' });
    check('the friend’s log shows up live on the founder’s phone', !!(await until(async () => /hello from Ben/.test(await text(pageA, 'main')), 5000)), await text(pageA, 'main'));
    await pageB.click('#tab-me'); await pageB.click('#btn-switch');
    check('“Not you?” goes back to the player list', await pageB.isVisible('#claim-' + P1) && await pageB.isVisible('#claim-' + P2) && (await ls(pageB, 'pl27:me:' + KEY)) === null);
    await pageB.click('#claim-' + P2);
    check('picking your name claims that player again', (await ls(pageB, 'pl27:me:' + KEY)) === P2 && await pageB.isVisible('#btn-edit-me'));
    await pageB.click('#tab-log');
  });

  await run('offline', async () => {
    const before = logsOf(KEY, P1).length;
    await A.ctx.setOffline(true);
    await logOne(pageA, { size: 4, liq: 3, note: 'no signal' });
    check('offline: the log counts on the phone at once', (await text(pageA, '#hero-num')) === String(before + 1), await text(pageA, '#hero-num'));
    check('offline: the phone says a change is waiting', !!(await until(() => pageA.isVisible('#sync-late'), 9000)) && /One change is waiting to sync/.test(await text(pageA, '#sync-late')), await text(pageA, 'main'));
    check('offline: the waiting log is marked', /not synced/.test(await text(pageA, 'main')));
    check('offline: nothing reached the database', logsOf(KEY, P1).length === before);
    check('offline: the queue is kept in storage', JSON.parse(await ls(pageA, 'pl27:out:' + KEY)).length === 1);
    await A.ctx.setOffline(false);
    check('back online: the log goes up by itself', !!(await until(() => logsOf(KEY, P1).length === before + 1, 12000)), logsOf(KEY, P1));
    check('back online: the note and the mark go away', !!(await until(async () => !(await pageA.isVisible('#sync-late')) && !/not synced/.test(await text(pageA, 'main')), 8000)));
    check('back online: the queue is empty', (await ls(pageA, 'pl27:out:' + KEY)) === null);
    check('back online: live updates work again', await (async () => { db.write(['leagues', KEY, 'logs', P2, 'zzlive1'], { t: Date.now(), d: '2026-12-30', m: 600, s: 2, l: 2, n: 'after reconnect' }); return !!(await until(async () => /after reconnect/.test(await text(pageA, 'main')), 12000)); })());
  });

  await run('refusals', async () => {
    const before = logsOf(KEY, P1).length;
    db.mode.writeStatus = 503;
    await logOne(pageA, { size: 3, liq: 4, note: 'busy server' });
    check('a busy server keeps the log queued', !!(await until(() => pageA.isVisible('#sync-late'), 5000)) && logsOf(KEY, P1).length === before);
    db.mode.writeStatus = 0;
    check('…and it is retried without being asked', !!(await until(() => logsOf(KEY, P1).length === before + 1, 12000)));
    db.mode.writeStatus = 401;
    await logOne(pageA, { size: 3, liq: 4, note: 'refused one' });
    check('a refusal is shown with the reason', !!(await until(() => pageA.isVisible('#sync-bad'), 5000)) && /One change wasn’t saved\. The league’s database refused it\. It’s still on this phone\./.test(await text(pageA, '#sync-bad')), await text(pageA, '#sync-bad'));
    check('a refused log is still on the phone', /refused one/.test(await text(pageA, 'main')));
    db.mode.writeStatus = 0;
    await pageA.click('#btn-retry');
    check('“Try again” sends a refused change', !!(await until(() => logsOf(KEY, P1).length === before + 2, 6000)) && !!(await until(async () => !(await pageA.isVisible('#sync-bad')))));
    db.mode.writeStatus = 401;
    await logOne(pageA, { size: 1, liq: 1, note: 'to be dropped' });
    await until(() => pageA.isVisible('#sync-bad'), 5000);
    await pageA.click('#btn-drop');
    check('discard asks for a second tap', /Tap again/.test(await text(pageA, '#btn-drop')));
    await pageA.click('#btn-drop');
    db.mode.writeStatus = 0;
    check('discard drops the refused change from the phone', !!(await until(async () => !(await pageA.isVisible('#sync-bad')) && !/to be dropped/.test(await text(pageA, 'main')))) && logsOf(KEY, P1).length === before + 2 && (await ls(pageA, 'pl27:out:' + KEY)) === null);
  });

  await run('stream', async () => {
    db.dropStreams();
    await sleep(300);
    db.write(['leagues', KEY, 'logs', P2, 'zzdrop1'], { t: Date.now(), d: '2026-12-30', m: 601, s: 2, l: 2, n: 'after the stream dropped' });
    check('a dropped stream reconnects and catches up', !!(await until(async () => /after the stream dropped/.test(await text(pageA, 'main')), 20000)));
    check('no “can’t reach” note is left behind', !!(await until(async () => !(await pageA.isVisible('#sync-stale')), 4000)));
    db.mode.sseStatus = 404;                               // a network where streaming fails but plain reads work
    const C = await phone(browser);
    await open(C.page, link(KEY)); await ready(C.page);
    check('without streaming the league still loads by reading', await C.page.isVisible('#claim-' + P1));
    db.write(['leagues', KEY, 'logs', P2, 'zzpoll1'], { t: Date.now(), d: '2026-12-30', m: 602, s: 2, l: 2, n: 'seen by re-reading' });
    await C.page.click('#claim-' + P2);
    check('…and picks up changes on the next read', !!(await until(async () => /seen by re-reading/.test(await text(C.page, 'main')), 22000)));
    db.mode.sseStatus = 0;
    await C.ctx.close();
    db.mode.mute = true;                                   // a stream that opens and then says nothing
    const M = await phone(browser);
    await open(M.page, link(KEY));
    check('a stream that never answers falls back to reading', !!(await until(() => M.page.isVisible('#claim-' + P1), 20000)));
    db.mode.mute = false;
    await M.ctx.close();
  });

  await run('links', async () => {
    const N = await phone(browser), pg = N.page;
    await open(pg, link('nosuchleague00000000'));
    check('a link to a league that isn’t there says so', !!(await until(async () => /This league doesn’t exist/.test(await text(pg, '#status') || ''), 6000)), await text(pg, 'main'));
    await pg.click('#btn-other');
    check('“Use another league” returns to the first screen and clears the address', await pg.isVisible('#su-join') && new URL(pg.url()).search === '' && (await ls(pg, 'pl27:league')) === null, pg.url());
    await pg.click('#su-join');
    check('join: an empty box is refused', /Paste the invite link first/.test(await text(pg, '#su-join-err')));
    await pg.fill('#su-link', 'come play poop league'); await pg.click('#su-join');
    check('join: text that isn’t a link is refused', /isn’t an invite link/.test(await text(pg, '#su-join-err')));
    await pg.fill('#su-link', link('nosuchleague00000000')); await pg.click('#su-join');
    check('join: a league that isn’t there is refused', !!(await until(async () => /doesn’t exist/.test(await text(pg, '#su-join-err')))), await text(pg, '#su-join-err'));
    await pg.fill('#su-link', 'Join my Poop League for 2027. ' + link(KEY) + '.'); await pg.press('#su-link', 'Enter');
    await ready(pg);
    check('join: a pasted invite, even with words around it, opens the league', await pg.isVisible('#claim-' + P1) && new URL(pg.url()).searchParams.get('k') === KEY);
    await pg.goto(APP); await ready(pg);
    check('coming back without the link reopens the league and restores the address', new URL(pg.url()).searchParams.get('k') === KEY && await pg.isVisible('#claim-' + P1), pg.url());
    await pg.click('#claim-' + P1); await pg.click('#tab-me'); await pg.click('#league-box summary');
    check('“This league” names the database', (await text(pg, '#league-box')).includes('127.0.0.1:' + DB_PORT));
    await pg.click('#btn-leave');
    check('leaving asks for a second tap', /Tap again to leave/.test(await text(pg, '#btn-leave')));
    await pg.click('#btn-leave');
    check('leaving forgets the league on this phone only', await pg.isVisible('#su-join') && (await ls(pg, 'pl27:league')) === null && !!league(KEY).players[P1]);
    await open(pg, APP + '?d=' + encodeURIComponent(DBURL) + '&k=short');
    check('a cut-off link lands on the first screen with a hint', await pg.isVisible('#su-join') && /looks incomplete/.test(await text(pg, '#su-join-err')), await text(pg, '#su-join-err'));
    db.mode.denyAll = true;
    await open(pg, link(KEY));
    check('a database that refuses says whose job the fix is', !!(await until(async () => /refused the connection/.test(await text(pg, '#status') || ''), 20000)), await text(pg, 'main'));
    db.mode.denyAll = false;
    await pg.click('#btn-again');
    check('“Try again” gets in once the database allows it', !!(await until(() => pg.isVisible('.season'), 8000)));
    await N.ctx.close();
  });

  await run('refused-copy', async () => {
    const R = await phone(browser), pg = R.page;
    await open(pg, link(KEY)); await ready(pg);
    await pg.click('#claim-' + P1); await pg.waitForSelector('#btn-log');
    await sleep(1800);                                     // let the phone save its copy of the league
    const count = await text(pg, '#hero-num');
    db.mode.denyAll = true;
    await pg.reload();
    check('a phone the database turns away still shows its saved copy, with a note saying why', !!(await until(() => pg.isVisible('#sync-refused'), 25000)) && (await text(pg, '#hero-num')) === count, await text(pg, 'main'));
    db.mode.denyAll = false;
    check('…and it gets back in by itself once the database allows it', !!(await until(async () => !(await pg.isVisible('#sync-refused')), 40000)));
    db.write(['leagues', KEY, 'logs', P2, 'zzback1'], { t: Date.now(), d: '2026-12-30', m: 603, s: 2, l: 2, n: 'after the refusal' });
    check('…and sees new logs again', !!(await until(async () => /after the refusal/.test(await text(pg, 'main')), 25000)));
    check('that phone raised no errors', R.errs.length === 0, R.errs);
    await R.ctx.close();
  });

  if (EMU) await run('withdrawn', async () => {
    const X = await phone(browser), pg = X.page;
    await open(pg, link(KEY)); await ready(pg);
    await pg.click('#claim-' + P1); await pg.waitForSelector('#btn-log');
    await sleep(1500);
    db.mode.denyAll = true;                                  // the owner replaces the rules while this phone is connected
    check('rules withdrawn while a phone is connected: it says so without being reloaded', !!(await until(() => pg.isVisible('#sync-refused'), 30000)), await text(pg, 'main'));
    db.mode.denyAll = false;
    check('…and it reconnects by itself when the rules are back', !!(await until(async () => !(await pg.isVisible('#sync-refused')), 40000)));
    await db.write(['leagues', KEY, 'logs', P2, 'zzcancel1'], { t: Date.now(), d: '2026-12-30', m: 604, s: 2, l: 2, n: 'after the rules came back' });
    check('…and sees new logs again', !!(await until(async () => /after the rules came back/.test(await text(pg, 'main')), 25000)));
    check('that phone raised no errors', X.errs.length === 0, X.errs);
    await X.ctx.close();
  });

  await run('untrusted', async () => {
    db.write(['leagues', KEY, 'players', 'evil1'], { name: '<img src=x onerror="window.__pwned=1">', emoji: '<b>x</b>', c: 5 });
    db.write(['leagues', KEY, 'logs', 'evil1', 'e1'], { t: Date.now(), d: '2026-12-30', m: 10, s: 3, l: 3, n: '<script>window.__pwned=2</script>' });
    db.write(['leagues', KEY, 'logs', P2, 'junk1'], { t: 'x', d: 'nope', m: -4, s: 99, l: 0 });
    await pageA.click('#tab-league');
    await until(() => pageA.isVisible('#rk-evil1'), 25000);       // a phone that was just turned away re-reads every 15 s for a while
    check('markup in a name or note is shown as text, never run', (await pageA.evaluate(() => window.__pwned)) === undefined && (await pageA.evaluate(() => document.querySelectorAll('main img, main script, main b > b').length)) === 0 && /<img src=x/.test(await text(pageA, '#rk-evil1')), await text(pageA, '#rk-evil1'));
    check('an icon that isn’t one of ours falls back to the default', /🚽/.test(await text(pageA, '#rk-evil1')));
    check('a malformed log is ignored', A.errs.length === 0, A.errs);
    db.write(['leagues', KEY, 'players', 'evil1'], null); db.write(['leagues', KEY, 'logs', 'evil1'], null); db.write(['leagues', KEY, 'logs', P2, 'junk1'], null);
    await until(async () => !(await pageA.isVisible('#rk-evil1')), 25000);
    await pageA.click('#tab-log');
  });

  await run('season', async () => {
    // A league mid-season, seeded straight into the stand-in: three players, logs on 40 days, one warm-up, one stray from 2028.
    const key = 'seasonleague0000001', T = (d, m) => new Date(d + 'T00:00:00').getTime() + m * 60000;
    const Lg = { meta: { v: 1, c: 1 }, players: { pa: { name: 'Ava', emoji: '🦊', c: 1 }, pb: { name: 'Ben', emoji: '🐻', c: 2 }, pc: { name: 'Cy', emoji: '🐼', c: 3 } }, logs: { pa: {}, pb: {}, pc: {} } };
    let n = 0;
    for (let i = 0; i < 40; i++) {
      const d = new Date(Date.UTC(2027, 1, 1 + i)).toISOString().slice(0, 10);
      for (const [pid, per] of [['pa', 2], ['pb', 1], ['pc', i % 3 === 0 ? 3 : 0]]) for (let j = 0; j < per; j++) { const m = 300 + ((i * 37 + j * 211) % 900); Lg.logs[pid]['e' + (n++)] = { t: T(d, m), d, m, s: 1 + ((i + j) % 5), l: 1 + ((i * 3 + j) % 7) }; }
    }
    Lg.logs.pa.warm = { t: T('2026-12-30', 500), d: '2026-12-30', m: 500, s: 3, l: 4 };
    Lg.logs.pa.late = { t: T('2028-01-02', 500), d: '2028-01-02', m: 500, s: 3, l: 4 };
    await db.seed(['leagues', key], Lg);
    const Z = await phone(browser, { time: '2027-03-15T10:30:00' }), pg = Z.page;
    await pg.addInitScript((k) => { localStorage.setItem('pl27:me:' + k, 'pa'); }, key);
    await open(pg, link(key)); await ready(pg);
    check('in season the count is the 2027 logs only', (await text(pg, '#hero-num')) === '80' && /poops in 2027/.test(await text(pg, '.hero-lab')), await text(pg, '.hero'));
    check('in season the strip counts the days', /Day 74 of 365/.test(await text(pg, '.season')), await text(pg, '.season'));
    await logOne(pg, { size: 3, liq: 4 });
    check('in season a log says “Logged.”', /^Logged\. Medium, Smooth\./.test(await text(pg, '#toast')), await text(pg, '#toast'));
    const mine = await until(() => Object.values(db.tree.leagues[key].logs.pa).find((v) => v.d === '2027-03-15'));
    check('in season the log is stamped with the day and minute', mine && mine.m === 630, mine);
    await logOne(pg, { when: '2026-12-31T10:00', stay: true });
    check('in season a time outside 2027 is refused', /Only 2027 counts/.test(await text(pg, '#log-err')), await text(pg, '#log-err'));
    await pg.click('#log-x');
    await pg.click('#tab-league');
    check('the race chart is drawn', await pg.isVisible('#race-svg') && (await pg.evaluate(() => document.querySelectorAll('#race-svg polyline').length)) === 3);
    check('titles are handed out', /Heavyweight/.test(await text(pg, 'main')) && !/Unclaimed/.test((await text(pg, '.titles li:first-child')) || ''), await text(pg, '.titles'));
    await pg.click('#race-tbl'); check('the race has a table view', await pg.isVisible('.tbl'));
    await pg.click('#mode-size'); check('largeness ranks by average size', /est\. total/.test(await text(pg, 'main')));
    await pg.click('#mode-liq'); check('liquidity ranks by index', /in the smooth zone/.test(await text(pg, 'main')));
    await pg.click('#rk-pb');
    check('tapping a player opens their stats', await pg.getAttribute('#who-pb', 'aria-pressed') === 'true' && /Best streak/.test(await text(pg, 'main')));
    await pg.click('#cal [data-d="2027-02-01"]');
    check('a calendar day lists its logs', /Mon, Feb 1/.test(await text(pg, '#cal-read')) && /1 log/.test(await text(pg, '#cal-read')), await text(pg, '#cal-read'));
    await pg.click('#tab-me');
    check('the me tab counts 2027 and lists the strays apart', (await text(pg, '#my-count')) === '81' && /Plus 2 logs from outside the 2027 season/.test(await text(pg, '#my-extra')), (await text(pg, '#my-count')) + ' / ' + (await text(pg, '#my-extra')));
    for (const t of ['log', 'league', 'stats', 'me']) { await pg.click('#tab-' + t); if ((await overflow(pg)) !== 0) check('no sideways scroll on ' + t + ' at 390', false, await overflow(pg)); }
    await pg.screenshot({ path: path.join(OUT, 'season-me.png') });
    check('the season pages raise no errors', Z.errs.length === 0, Z.errs);
    await Z.ctx.close();
    const W = await phone(browser, { time: '2027-03-15T10:30:00', width: 320, height: 640, scheme: 'dark' });
    await W.page.addInitScript((k) => { localStorage.setItem('pl27:me:' + k, 'pa'); }, key);
    await open(W.page, link(key)); await ready(W.page);
    let worst = 0;
    for (const t of ['log', 'league', 'stats', 'me']) { await W.page.click('#tab-' + t); worst = Math.max(worst, await overflow(W.page)); await W.page.screenshot({ path: path.join(OUT, 'dark-320-' + t + '.png'), fullPage: true }); }
    check('at 320 wide in dark mode nothing overflows sideways', worst === 0, worst);
    await W.ctx.close();
  });

  await run('year', async () => {
    // The size of a finished year: six players, about two logs a day each.
    const key = 'yearleague000000001', L = { meta: { v: 1, c: 1 }, players: {}, logs: {} };
    for (let p = 0; p < 6; p++) { L.players['p' + p] = { name: 'Player ' + p, emoji: '🦊', c: p }; L.logs['p' + p] = {}; }
    let n = 0;
    for (let i = 0; i < 365; i++) { const d = new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10); for (let p = 0; p < 6; p++) for (let j = 0; j < 2; j++) { const m = (i * 53 + p * 97 + j * 400) % 1440; L.logs['p' + p]['e' + (n++).toString(36)] = { t: Date.UTC(2027, 0, 1 + i) + m * 60000, d, m, s: 1 + ((i + p + j) % 5), l: 1 + ((i + p * 2 + j) % 7), n: j ? 'a note of ordinary length' : undefined }; } }
    await db.seed(['leagues', key], JSON.parse(JSON.stringify(L)));
    const Y = await phone(browser, { time: '2027-12-31T22:00:00' }), pg = Y.page;
    await pg.addInitScript((k) => { localStorage.setItem('pl27:me:' + k, 'p0'); }, key);
    const t0 = Date.now(); await open(pg, link(key)); await ready(pg); await pg.waitForSelector('#hero-num');
    const ms = Date.now() - t0, bytes = JSON.stringify(db.tree.leagues[key]).length;
    check('a full year (' + n + ' logs, ' + Math.round(bytes / 1024) + ' KB) loads in under 4 s', (await text(pg, '#hero-num')) === '730' && ms < 4000, ms + ' ms');
    const r = await pg.evaluate(() => { const t = performance.now(); document.querySelector('#tab-stats').click(); return performance.now() - t; });
    check('…and a tab draws in under 400 ms', r < 400, Math.round(r) + ' ms');
    await pg.click('#tab-log'); await logOne(pg, { size: 3 });
    check('…and logging still works at that size', (await text(pg, '#hero-num')) === '731');
    await sleep(2200);
    const snap = await ls(pg, 'pl27:snap:' + key);
    check('…and the offline copy fits in storage', !!snap && snap.length > bytes * 0.9, snap ? snap.length : 0);
    check('the full-year pages raise no errors', Y.errs.length === 0, Y.errs);
    await Y.ctx.close();
    const N = await phone(browser, { time: '2027-12-31T22:00:00', width: 320, height: 640 });
    await N.page.addInitScript((k) => { localStorage.setItem('pl27:me:' + k, 'p0'); }, key);
    await open(N.page, link(key)); await ready(N.page); await N.page.waitForSelector('#hero-num');
    const fit = await N.page.evaluate(() => { const e = document.querySelector('#hero-num'), b = document.querySelector('#btn-log').getBoundingClientRect(), r = document.createRange(); r.selectNodeContents(e); const t = r.getBoundingClientRect(); return { text: e.textContent, over: e.scrollWidth - e.clientWidth, gap: Math.round(b.left - t.right), px: getComputedStyle(e).fontSize }; });
    check('on a narrow phone a three-digit count is shrunk to fit beside the button', fit.text === '731' && fit.over <= 0 && fit.gap >= 0 && parseFloat(fit.px) < 72, fit);
    await N.ctx.close();
  });

  await run('offline-open', async () => {
    const O = await phone(browser, { sw: true }), pg = O.page;
    await open(pg, link(KEY)); await ready(pg);
    await pg.click('#claim-' + P1); await pg.waitForSelector('#btn-log');
    const reg = await until(() => pg.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return !!(r && r.active) && !!navigator.serviceWorker.controller; }), 10000);
    check('the offline helper installs and takes over', !!reg);
    await sleep(1800);                                     // let the offline copy of the league be written
    const before = await text(pg, '#hero-num');
    await O.ctx.setOffline(true);
    await pg.reload(); const up = await until(() => pg.isVisible('#btn-log'), 8000);
    check('with no connection the app still opens, in the league, as the same player', !!up && (await text(pg, '#hero-num')) === before, await text(pg, 'body'));
    await logOne(pg, { size: 5, liq: 5, note: 'logged in a tunnel' });
    check('…and takes a log', (await text(pg, '#hero-num')) === String(+before + 1));
    await pg.reload(); await until(() => pg.isVisible('#btn-log'), 8000);
    check('…which survives closing and reopening offline', (await text(pg, '#hero-num')) === String(+before + 1) && /logged in a tunnel/.test(await text(pg, 'main')) && !!(await until(() => pg.isVisible('#sync-late'), 9000)), await text(pg, 'main'));
    const n0 = logsOf(KEY, P1).length;
    await O.ctx.setOffline(false);
    check('…and goes up once the connection is back', !!(await until(() => logsOf(KEY, P1).length === n0 + 1 && logsOf(KEY, P1).some(([, v]) => v.n === 'logged in a tunnel'), 15000)), logsOf(KEY, P1).length + ' vs ' + n0);
    check('the offline pages raise no errors', O.errs.length === 0, O.errs);
    await O.ctx.close();
  });

  await run('iphone', async () => {
    const I = await phone(browser, { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' }), pg = I.page;
    await open(pg, link(KEY)); await ready(pg);
    check('the Home Screen tip waits until you are a player', !(await pg.isVisible('#home-tip')));
    await pg.click('#claim-' + P2);
    check('on an iPhone the Home Screen tip shows', await pg.isVisible('#home-tip'));
    await pg.click('#btn-tip-ok'); await pg.reload(); await ready(pg);
    check('…and stays away once dismissed', !(await pg.isVisible('#home-tip')) && await pg.isVisible('#btn-log'));
    await I.ctx.close();
    check('other phones don’t get the iPhone tip', !(await pageA.isVisible('#home-tip')));
  });

  check('the founder’s phone raised no errors all along', A.errs.length === 0, A.errs);
  check('the friend’s phone raised no errors all along', B.errs.length === 0, B.errs);
  const bad = db.log.filter((r) => r.status >= 400 && ![401, 404, 503].includes(r.status));
  check('the database saw no malformed requests', bad.length === 0, bad.slice(0, 3));
  const writes = db.log.filter((r) => r.method === 'PUT' || r.method === 'DELETE').length;
  if (!EMU) check('every request was decided by the rules file’s own text, and the stand-in’s hand-written copy of the rules agreed each time (' + db.log.length + ' requests, ' + writes + ' writes)', db.disagree.length === 0 && (!!ONLY || writes > 20), db.disagree.slice(0, 3));
  else {
    check('the emulator and rules-eval.js’s reading of the rules file agreed on every request they both judged (' + db.compared + ' of ' + db.log.length + ' requests, ' + writes + ' writes)', db.disagree.length === 0 && (!!ONLY || (db.compared > 40 && writes > 20)), db.disagree.slice(0, 3));
    const v = await db.verify();
    check('the emulator holds exactly what the tests believe was written (' + Math.round(v.bytes / 1024) + ' KB)', v.same, v);
    check('the link to the emulator had no errors', db.errors.length === 0, db.errors.slice(0, 3));
  }
  await pageA.screenshot({ path: path.join(OUT, 'final-log.png') });

  await browser.close(); await db.close(); await new Promise((r) => site.close(r));
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (failed.length ? failed.length + ' FAILED of ' : '0 failed of ') + results.length);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
