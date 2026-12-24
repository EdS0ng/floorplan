// floorplan calls (fp2): reading graph.calls, the links between declarations that scripts/calls.mjs finds. Plain
// script like leaves-ext.js: no imports, no exports, no DOM. build.mjs puts it after graph-query.js, so the page and
// floorplan/query.mjs both carry it.
// It adds one name, floorplanCalls. Everything else stays inside it, so nothing here can clash with the page.
//
// A row of graph.calls is [from path, from leaf, to path, to leaf, count]: the first refers to the second, count
// times. A leaf is its place in the file's `s`, so its item id is s:<path>#<leaf>. Without graph.calls there is
// nothing to read, and everything here comes back empty.
//
// floorplanCalls(G) returns:
//   on              whether the map has call links
//   known(path)     whether the call links of a file's declarations are all there: 'yes'; 'unknown' when some may be
//                   missing until calls.mjs runs again; 'none' for a file that isn't TypeScript; 'off' when nobody
//                   looked for call links. '' on a map without lanes
//   of(id)          { callers, callees } of a declaration, each [{ id, count, test }]. The ones in test files last,
//                   and otherwise the most used first
//   draw(path, on)  puts the call links of a file on its board (buildView in viewer.html). `on` is
//                     has(item)            whether a card is on the board
//                     outside(path)        what another file shows as beside this board: the file, or a part around it
//                     conn(side, item)     the card for that in the Used by ('in') or Uses ('out') column
//                     add(a, b, link, w)   draws one line
//                     lines                every line of the board so far, a Map. An import line goes when a call line
//                                          joins the same two cards the same way
//                   Returns the Set of cards whose call links were all left out by the limits below
//
// A board gets at most LINES lines for call links, between at most CARDS declarations: the lines that stand for the
// most uses first, and of equal ones those between cards that are there already. Layout time grows with the lines: a
// file of 100 declarations with 400 lines took 20 seconds, and it can't be read anyway. The viewer leaves out the
// cards without a line on a board this big, and says how many.
function floorplanCalls(G) {
  const CARDS = 40, LINES = 100;
  const rows = G.calls || [];
  const id = (path, leaf) => `s:${path}#${leaf}`;
  const tests = new Set(rows.length ? G.files.filter((f) => f.t).map((f) => f.p) : []);
  const files = new Map(rows.length ? G.files.map((f) => [f.p, f]) : []);
  const into = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };
  const facts = G.meta?.calls, unknown = new Set(facts?.unknown || []), langs = new Map(facts?.on ? G.files.map((f) => [f.p, f.l]) : []);
  const known = (path) => (!facts ? '' : !facts.on ? 'off' : langs.get(path) !== 'typescript' ? 'none' : unknown.has(path) ? 'unknown' : 'yes');
  const callers = new Map(), callees = new Map(), byFile = new Map();
  for (const row of rows) {
    const [a, i, b, j, count] = row;
    into(callees, id(a, i), { id: id(b, j), count, test: tests.has(b) });
    into(callers, id(b, j), { id: id(a, i), count, test: tests.has(a) });
    into(byFile, a, row);
    if (b !== a) into(byFile, b, row);
  }
  const ordered = (list) => (list || []).slice().sort((x, y) => x.test - y.test || y.count - x.count);
  const of = (item) => ({ callers: ordered(callers.get(item)), callees: ordered(callees.get(item)) });

  function draw(path, on) {
    const handler = (name) => (G.routes || []).findIndex((r) => r.f === path && r.h === name);
    /** The card of a declaration of this file: its own, or the endpoint it answers. */
    const cardOf = (leaf) => {
      if (on.has(id(path, leaf))) return id(path, leaf);
      const r = handler(files.get(path).s[leaf][0]);
      return r >= 0 && on.has(`r:${r}`) ? `r:${r}` : null;
    };
    // one line between two cards, whatever number of links it stands for
    const lines = new Map(), links = new Map(), name = (p, leaf) => files.get(p).s[leaf][0];
    for (const [a, i, b, j, count] of byFile.get(path) || []) {
      if (tests.has(a) || tests.has(b)) continue; // tests are on no board
      const from = a === path ? cardOf(i) : null, to = b === path ? cardOf(j) : null;
      if ((a === path && !from) || (b === path && !to) || from === to) continue;
      const caller = from ? null : on.outside(a), callee = to ? null : on.outside(b);
      if ((!from && !caller) || (!to && !callee)) continue;
      const key = JSON.stringify([from || caller, to || callee]);
      if (!lines.has(key)) lines.set(key, { from, to, caller, callee, w: 0, says: [] });
      const line = lines.get(key);
      line.w += Number(count) || 0;
      line.says.push(`${name(a, i)} → ${name(b, j)}${count > 1 ? ` (${count})` : ''}`);
      for (const c of [from, to]) if (c) links.set(c, (links.get(c) || 0) + 1);
    }
    // the best line that still fits, again and again: a line brings its cards along, so no card is there without one
    const kept = new Set(), left = new Set(lines.values()), drawn = [];
    const fresh = (l) => (l.from && !kept.has(l.from) ? 1 : 0) + (l.to && !kept.has(l.to) ? 1 : 0);
    const busy = (l) => (links.get(l.from) || 0) + (links.get(l.to) || 0);
    while (drawn.length < LINES) {
      let best = null, cost = 0;
      for (const l of left) {
        const n = fresh(l);
        if (kept.size + n > CARDS) continue;
        if (!best || l.w > best.w || (l.w === best.w && (n < cost || (n === cost && busy(l) > busy(best))))) { best = l; cost = n; }
      }
      if (!best) break;
      left.delete(best); drawn.push(best);
      for (const c of [best.from, best.to]) if (c) kept.add(c);
    }
    for (const { from, to, caller, callee, w, says } of drawn) {
      const a = from || on.conn('in', caller), b = to || on.conn('out', callee);
      const desc = `${says.slice(0, 8).join(', ')}${says.length > 8 ? ` and ${says.length - 8} more` : ''}.`;
      on.add(a, b, { k: 'call', a, b, w, desc }, w);
    }
    const ends = (e) => JSON.stringify([e.a, e.b]), joined = new Set([...on.lines.values()].filter((e) => e.k === 'call').map(ends));
    for (const [key, e] of on.lines) if (e.k === 'import' && !e.plan && joined.has(ends(e))) on.lines.delete(key);
    return new Set([...links.keys()].filter((c) => !kept.has(c)));
  }
  return { on: rows.length > 0, known, of, draw };
}
