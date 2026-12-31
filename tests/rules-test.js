// Runs a table of reads and writes through the rules file's actual text, and through the stand-in database's
// hand-written copy of the rules, and checks both against what the app relies on.
// With EMU set to the address of a running Firebase Realtime Database emulator, every case is also sent to it over the
// REST API, so the same table is judged by Google's own rules engine.
// Usage: [EMU=http://127.0.0.1:9000] node tests/rules-test.js [path to database.rules.json]
const { load } = require('./rules-eval.js');
const hand = require('./mockdb.js');
const RULES = process.argv[2] || require('path').join(__dirname, '..', 'database.rules.json');
const R = load(RULES);
const K = 'abcdefghij0123456789', P = 'p123456789', E = 'e123456789';
const meta = { v: 1, c: 1767200000000 }, player = { name: 'Ava', emoji: '🦊', c: 1767200000000 }, log = { t: 1767200000000, d: '2027-01-01', m: 600, s: 3, l: 4 };
const withLeague = () => ({ leagues: { [K]: { meta, players: { [P]: player }, logs: { [P]: { [E]: log } } } } });
const empty = () => ({});
let fails = 0, n = 0;
const cases = [];
function t(kind, name, tree, segs, val, want) {
  n++; cases.push({ kind, name, tree, segs, val, want });
  const real = kind === 'read' ? R.canRead(tree, segs) : R.canWrite(tree, segs, val);
  const copy = kind === 'read' ? hand.canRead(segs) : hand.canWrite(tree, segs, val);
  const ok = real === want, same = copy === real;
  if (!ok || !same) { fails++; console.log('FAIL  ' + name + '   rules=' + real + ' hand-copy=' + copy + ' wanted=' + want); }
}
const L = ['leagues', K];
// reads
t('read', 'root cannot be read', withLeague(), [], null, false);
t('read', 'the list of leagues cannot be read', withLeague(), ['leagues'], null, false);
t('read', 'a league can be read by its key', withLeague(), L, null, true);
t('read', 'a league that does not exist can be asked for', empty(), L, null, true);
t('read', 'part of a league can be read', withLeague(), L.concat('logs', P), null, true);
t('read', 'a short key reads nothing', withLeague(), ['leagues', 'short'], null, false);
t('read', 'another top-level place reads nothing', withLeague(), ['other', K], null, false);
// league marker
t('write', 'a new league marker', empty(), L.concat('meta'), meta, true);
t('write', 'a league marker cannot be overwritten', withLeague(), L.concat('meta'), { v: 2, c: 5 }, false);
t('write', 'a league marker cannot be deleted', withLeague(), L.concat('meta'), null, false);
t('write', 'a marker needs both fields', empty(), L.concat('meta'), { v: 1 }, false);
t('write', 'a marker takes no extra field', empty(), L.concat('meta'), { v: 1, c: 2, x: 3 }, false);
t('write', 'a marker field must be a number', empty(), L.concat('meta'), { v: '1', c: 2 }, false);
t('write', 'a short key cannot start a league', empty(), ['leagues', 'short', 'meta'], meta, false);
// whole-league and root writes
t('write', 'a whole league cannot be written in one go', empty(), L, { meta }, false);
t('write', 'a whole league cannot be deleted', withLeague(), L, null, false);
t('write', 'the list of leagues cannot be deleted', withLeague(), ['leagues'], null, false);
t('write', 'the root cannot be written', withLeague(), [], { a: 1 }, false);
t('write', 'all players cannot be replaced in one go', withLeague(), L.concat('players'), { [P]: player }, false);
t('write', 'all logs cannot be deleted in one go', withLeague(), L.concat('logs'), null, false);
t('write', 'one player’s logs cannot be deleted in one go', withLeague(), L.concat('logs', P), null, false);
t('write', 'an unknown area cannot be written', withLeague(), L.concat('extra', 'x'), 1, false);
// players
t('write', 'add a player', withLeague(), L.concat('players', 'p999999999'), player, true);
t('write', 'add a player to a league with no marker', empty(), L.concat('players', P), player, true);
t('write', 'rename a player', withLeague(), L.concat('players', P), { name: 'Ava B', emoji: '🐻', c: 1 }, true);
t('write', 'delete a player', withLeague(), L.concat('players', P), null, true);
t('write', 'a player needs a name', withLeague(), L.concat('players', P), { emoji: '🦊', c: 1 }, false);
t('write', 'a name cannot be empty', withLeague(), L.concat('players', P), { name: '', emoji: '🦊', c: 1 }, false);
t('write', 'a name of 60 characters is the limit', withLeague(), L.concat('players', P), { name: 'x'.repeat(60), emoji: '🦊', c: 1 }, true);
t('write', 'a name of 61 characters is too long', withLeague(), L.concat('players', P), { name: 'x'.repeat(61), emoji: '🦊', c: 1 }, false);
t('write', 'a name must be text', withLeague(), L.concat('players', P), { name: 5, emoji: '🦊', c: 1 }, false);
t('write', 'an icon of 17 characters is too long', withLeague(), L.concat('players', P), { name: 'A', emoji: 'x'.repeat(17), c: 1 }, false);
t('write', 'a player takes no extra field', withLeague(), L.concat('players', P), { name: 'A', emoji: '🦊', c: 1, admin: true }, false);
t('write', 'a player id of 25 characters is too long', withLeague(), L.concat('players', 'p'.repeat(25)), player, false);
t('write', 'one field of an existing player can be changed', withLeague(), L.concat('players', P, 'name'), 'Zed', true);
t('write', 'one field cannot make a player on its own', empty(), L.concat('players', P, 'name'), 'Zed', false);
// logs
t('write', 'add a log', withLeague(), L.concat('logs', P, 'e999999999'), log, true);
t('write', 'add a log with a note', withLeague(), L.concat('logs', P, 'e999999999'), Object.assign({ n: 'hello' }, log), true);
t('write', 'the first log of a new player', empty(), L.concat('logs', 'pnew', 'e1'), log, true);
t('write', 'edit a log', withLeague(), L.concat('logs', P, E), Object.assign({}, log, { s: 5, l: 7 }), true);
t('write', 'delete a log', withLeague(), L.concat('logs', P, E), null, true);
t('write', 'delete a log that is not there', withLeague(), L.concat('logs', P, 'enothere'), null, true);
t('write', 'a warm-up log from 2026', withLeague(), L.concat('logs', P, 'e2'), Object.assign({}, log, { d: '2026-12-31' }), true);
for (const [why, bad] of [
  ['size 0', { s: 0 }], ['size 6', { s: 6 }], ['size as text', { s: '3' }], ['liquidity 0', { l: 0 }], ['liquidity 8', { l: 8 }],
  ['minute 1440', { m: 1440 }], ['minute -1', { m: -1 }], ['a day with slashes', { d: '2027/01/01' }], ['month 13', { d: '2027-13-01' }], ['day 32', { d: '2027-01-32' }],
  ['a day with trailing text', { d: '2027-01-01x' }], ['a day from 1999', { d: '1999-01-01' }], ['a day as a number', { d: 20270101 }], ['a time as text', { t: 'now' }],
  ['a note of 241 characters', { n: 'x'.repeat(241) }], ['a note as a number', { n: 7 }], ['an extra field', { x: 1 }],
]) t('write', 'a log with ' + why + ' is refused', withLeague(), L.concat('logs', P, 'e3'), Object.assign({}, log, bad), false);
t('write', 'a note of 240 characters is the limit', withLeague(), L.concat('logs', P, 'e3'), Object.assign({}, log, { n: 'x'.repeat(240) }), true);
for (const k of ['t', 'd', 'm', 's', 'l']) { const o = Object.assign({}, log); delete o[k]; t('write', 'a log without "' + k + '" is refused', withLeague(), L.concat('logs', P, 'e3'), o, false); }
t('write', 'a log id of 25 characters is too long', withLeague(), L.concat('logs', P, 'e'.repeat(25)), log, false);
t('write', 'a log under a short league key is refused', withLeague(), ['leagues', 'short', 'logs', P, E], log, false);
console.log((fails ? fails + ' FAILED of ' : '0 failed of ') + n + ' rule checks (the rules file as rules-eval.js reads it, and the stand-in’s hand-written copy)');
const EMU = process.env.EMU || process.argv[3];
if (!EMU) process.exit(fails ? 1 : 0);
(async () => {
  const ns = 'rules-table', owner = { Authorization: 'Bearer owner' };
  const pub = await fetch(EMU + '/.settings/rules.json?ns=' + ns, { method: 'PUT', headers: owner, body: require('fs').readFileSync(RULES, 'utf8') });
  console.log('emulator accepted the rules file:', pub.status === 200, await pub.text());
  let bad = 0, odd = 0;
  for (const c of cases) {
    const reset = await fetch(EMU + '/.json?ns=' + ns, { method: 'PUT', headers: owner, body: JSON.stringify(c.tree) });
    if (reset.status !== 200) { odd++; console.log('could not set up: ' + c.name, reset.status); continue; }
    const url = EMU + '/' + c.segs.map(encodeURIComponent).join('/') + '.json?ns=' + ns;
    const res = c.kind === 'read' ? await fetch(url) : await fetch(url, c.val == null ? { method: 'DELETE' } : { method: 'PUT', body: JSON.stringify(c.val) });
    const body = await res.text();
    if (res.status !== 200 && res.status !== 401) { odd++; console.log('unexpected answer ' + res.status + ' for: ' + c.name + '  ' + body.slice(0, 120)); continue; }
    if ((res.status === 200) !== c.want) { bad++; console.log('EMULATOR DISAGREES  ' + c.name + '   emulator=' + (res.status === 200) + ' wanted=' + c.want + '  ' + body.slice(0, 100)); }
  }
  console.log((bad || odd ? (bad + odd) + ' FAILED of ' : '0 failed of ') + cases.length + ' rule checks judged by the Firebase emulator');
  process.exit(fails || bad || odd ? 1 : 0);
})();
