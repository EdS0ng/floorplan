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
//   of(id)          { callers, callees } of a declaration, each [{ id, count, test }]. The ones in test files last,
//                   and otherwise the most used first
//   draw(path, on)  puts the call links of a file on its board (buildView in viewer.html). `on` is
//                     has(item)            whether a card is on the board
//                     outside(path)        what another file shows as beside this board: the file, or a part around it
//                     conn(side, item)     the card for that in the Used by ('in') or Uses ('out') column
//                     add(a, b, link, w)   draws one line
//
// A board gets at most CARDS declarations with call links and LINES lines between cards, those with the most links
// first. Layout time grows with the lines: a file of 100 declarations with 400 lines took 20 seconds, and it can't be
// read anyway. The viewer leaves out the cards without a line on a board this big, and says how many.
function floorplanCalls(G) {
  const CARDS = 40, LINES = 100;
  const rows = G.calls || [];
  const id = (path, leaf) => `s:${path}#${leaf}`;
  const tests = new Set(rows.length ? G.files.filter((f) => f.t).map((f) => f.p) : []);
  const files = new Map(rows.length ? G.files.map((f) => [f.p, f]) : []);
  const into = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };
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
      line.w += count;
      line.says.push(`${name(a, i)} → ${name(b, j)}${count > 1 ? ` (${count})` : ''}`);
      for (const c of [from, to]) if (c) links.set(c, (links.get(c) || 0) + 1);
    }
    const kept = new Set(), left = new Set(lines.values()), drawn = [];
    for (const card of [...links.keys()].sort((x, y) => links.get(y) - links.get(x))) {
      kept.add(card);
      const more = [...left].filter((l) => (!l.from || kept.has(l.from)) && (!l.to || kept.has(l.to)));
      if (kept.size > CARDS || (drawn.length && drawn.length + more.length > LINES)) break;
      for (const l of more) { left.delete(l); drawn.push(l); }
    }
    for (const { from, to, caller, callee, w, says } of drawn) {
      const a = from || on.conn('in', caller), b = to || on.conn('out', callee);
      const desc = `${says.slice(0, 8).join(', ')}${says.length > 8 ? ` and ${says.length - 8} more` : ''}.`;
      on.add(a, b, { k: 'call', a, b, w, desc }, w);
    }
  }
  return { on: rows.length > 0, of, draw };
}
