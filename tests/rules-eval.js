// Reads a Firebase Realtime Database rules file and decides reads and writes from its actual text, following the
// behaviour the Firebase documentation describes:
//   .read / .write   granted as soon as one rule on the way from the root to the place says yes; a rule deeper than the
//                    place that is read or written never grants it.
//   .validate        every rule at the written place, above it and inside the new value must say yes; places whose
//                    new value is empty (a delete) are not validated.
//   $name            matches any key that no literal sibling matches.
// Test use only. It is a reading of the documentation, not Firebase's own code; rules-test.js and test.js can check it
// against the Firebase emulator (see the README).
const fs = require('fs');

const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
function get(tree, segs) { let n = tree; for (const s of segs) { if (n == null || typeof n !== 'object' || !Object.prototype.hasOwnProperty.call(n, s)) return null; n = n[s]; } return n == null ? null : n; }
function set(tree, segs, val) {
  if (!segs.length) { for (const k of Object.keys(tree)) delete tree[k]; if (val && typeof val === 'object') Object.assign(tree, clone(val)); return; }
  if (val == null) {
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

// The string methods the rules language has and JavaScript lacks (endsWith is already there, with the same meaning).
for (const [name, fn] of Object.entries({
  matches(re) { return re.test(String(this)); },
  contains(s) { return String(this).includes(s); },
  beginsWith(s) { return String(this).startsWith(s); },
})) if (!(name in String.prototype)) Object.defineProperty(String.prototype, name, { value: fn, enumerable: false });

const parts = (p) => String(p).split('/').filter(Boolean);
function snap(tree, segs) {
  const v = get(tree, segs);
  return {
    val: () => clone(v),
    exists: () => v != null,
    isNumber: () => typeof v === 'number',
    isString: () => typeof v === 'string',
    isBoolean: () => typeof v === 'boolean',
    hasChild: (k) => get(tree, segs.concat(parts(k))) != null,
    hasChildren: (list) => (list === undefined ? v != null && typeof v === 'object' && Object.keys(v).length > 0 : list.every((k) => get(tree, segs.concat(parts(k))) != null)),
    child: (p) => snap(tree, segs.concat(parts(p))),
    parent: () => snap(tree, segs.slice(0, -1)),
  };
}

function load(file) {
  const rules = JSON.parse(fs.readFileSync(file, 'utf8')).rules;
  const cache = new Map();
  const test = (expr, env) => {
    if (expr === true || expr === false) return expr;
    const names = Object.keys(env), key = names.join(',') + '|' + expr;
    if (!cache.has(key)) cache.set(key, new Function(...names, '"use strict"; return (' + expr + ');'));
    return cache.get(key)(...names.map((n) => env[n])) === true;
  };
  const step = (node, seg, vars) => {                    // the rule node for one more path segment, or null
    if (!node) return null;
    if (!seg.startsWith('.') && !seg.startsWith('$') && Object.prototype.hasOwnProperty.call(node, seg)) return { node: node[seg], vars };
    const wild = Object.keys(node).find((k) => k.startsWith('$'));
    return wild ? { node: node[wild], vars: Object.assign({}, vars, { [wild]: seg }) } : null;
  };
  const along = (segs) => {                              // rule nodes from the root down the path, while rules exist
    const out = [{ node: rules, vars: {}, depth: 0 }]; let cur = out[0];
    for (let i = 0; i < segs.length; i++) { const nx = step(cur.node, segs[i], cur.vars); if (!nx) break; cur = { node: nx.node, vars: nx.vars, depth: i + 1 }; out.push(cur); }
    return out;
  };
  const env = (tree, next, segs, vars) => Object.assign({ data: snap(tree, segs), newData: snap(next, segs), root: snap(tree, []), now: Date.now(), auth: null }, vars);

  function canRead(tree, segs) {
    return along(segs).some((r) => r.node['.read'] !== undefined && test(r.node['.read'], env(tree, tree, segs.slice(0, r.depth), r.vars)));
  }
  function canWrite(tree, segs, val) {
    const next = clone(tree) || {}; set(next, segs, val);
    const path = along(segs);
    if (!path.some((r) => r.node['.write'] !== undefined && test(r.node['.write'], env(tree, next, segs.slice(0, r.depth), r.vars)))) return false;
    for (const r of path) {                              // validation at and above the written place
      const at = segs.slice(0, r.depth);
      if (r.node['.validate'] !== undefined && get(next, at) != null && !test(r.node['.validate'], env(tree, next, at, r.vars))) return false;
    }
    const last = path[path.length - 1];
    if (last.depth < segs.length) return true;           // no rules reach the written place: nothing below it to validate
    const inside = (node, vars, at) => {                 // validation inside the new value
      const v = get(next, at);
      if (v == null || typeof v !== 'object') return true;
      for (const k of Object.keys(v)) {
        const nx = step(node, k, vars); if (!nx) continue;
        const here = at.concat(k);
        if (nx.node['.validate'] !== undefined && get(next, here) != null && !test(nx.node['.validate'], env(tree, next, here, nx.vars))) return false;
        if (!inside(nx.node, nx.vars, here)) return false;
      }
      return true;
    };
    return inside(last.node, last.vars, segs);
  }
  return { canRead, canWrite };
}
module.exports = { load, get, set, clone };
