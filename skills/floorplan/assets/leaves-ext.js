// floorplan leaves (fp2): reading the declarations in a file's `s`, on a map whose architecture.json declares
// "lanes". Plain script like graph-query.js: no imports, no exports, no DOM. build.mjs puts it after
// graph-query.js, so the page and floorplan/query.mjs both carry it.
// It adds one name, floorplanLeaves. Everything else stays inside it, so nothing here can clash with the page.
//
// A row of `s` is [name, kind, line, default, doc], one per export. A leaf's row goes on with
// [end, exported, sig, as?] (scripts/lib/graph-leaves.mjs), and the rows of one file are all of one shape.
//
// floorplanLeaves() returns:
//   is(row)            whether a row is a leaf
//   has(file)          whether a file of the graph lists leaves
//   offers(row, name)  whether `name` in an import from the leaf's file means this leaf. Only an exported one can,
//                      by the names importers use
//   around(file, line) the index of the innermost leaf around a line, or -1
//   ref(ref, files)    the item id of "sym:<path>#<name>" (the first leaf or export of that name), or null
//   card(item, map)    the card that stands for an item: the module of a test file or of what is in it, the endpoint
//                      that a handler answers, and otherwise the item itself. `map` is { files, routes }, files a Map by path
//   where(row)         "L12", or for a leaf "L12–40 · exported"
//   weight(row)        how much it counts in the search. A leaf that is not exported comes after the modules, files,
//                      endpoints and exports that match as well
//   word(row)          the kind the search shows for a leaf, '' for another row
//   words(file)        what the rows of a file are called, and how many the side panel lists: { list, count, max }
//   left(file, view)   the sentences about the cards that were left off a file's board, or ''. `view` has how many in
//                      all (hidden), and how many of them have call links that didn't fit (cut)
function floorplanLeaves() {
  const is = (row) => row.length > 5;
  const has = (file) => !!file?.s?.length && is(file.s[0]);
  const offers = (row, name) => !!row[6] && (row[8] ? row[8].includes(name) : row[0] === name);
  function around(file, line) {
    let best = -1;
    file.s.forEach((row, i) => {
      // a row of one of these two kinds is a name declared in another file. No leaf has them (graph-leaves.mjs)
      if (row[1] === 'export' || row[1] === 'default' || row[2] > line || row[5] < line) return;
      const b = file.s[best];
      if (!b || row[2] > b[2] || (row[2] === b[2] && row[5] < b[5])) best = i;
    });
    return best;
  }
  function ref(ref, files) {
    // a path and a name can both hold a "#" (Till.#count), so each one is tried
    for (let at = ref.indexOf('#', 4); at >= 0; at = ref.indexOf('#', at + 1)) {
      const path = ref.slice(4, at), name = ref.slice(at + 1), rows = files.get(path)?.s || [];
      let i = rows.findIndex((row) => row[0] === name);
      if (i < 0) i = rows.findIndex((row) => row[8] && offers(row, name)); // a flow saved before the map had leaves
      if (i >= 0) return `s:${path}#${i}`;
    }
    return null;
  }
  function card(item, { files, routes }) {
    const m = typeof item === 'string' && /^(?:f:(.*)|s:(.*)#(\d+))$/s.exec(item), path = m && (m[1] ?? m[2]), file = m && files.get(path);
    if (!file) return item;
    if (file.t) return file.n ? `n:${file.n}` : item;
    const row = m[3] && file.s?.[+m[3]], r = row && is(row) ? routes.findIndex((x) => x.f === path && x.h === row[0]) : -1;
    return r < 0 ? item : `r:${r}`;
  }
  const weight = (row) => (is(row) && !row[6] ? -4 : 1);
  const word = (row) => (is(row) ? row[1] : '');
  const where = (row) => (is(row) ? `L${row[2]}${row[5] > row[2] ? `–${row[5]}` : ''}${row[6] ? ' · exported' : ''}` : `L${row[2]}`);
  const words = (file) => (has(file)
    ? { list: 'Declarations', count: 'declarations', max: Infinity }
    : { list: 'Exports', count: 'exports', max: 60 });
  function left(file, { hidden = 0, cut = 0 } = {}) {
    if (!hidden) return '';
    if (!has(file)) return `${hidden} more exports aren't imported by name anywhere; they're listed in the details panel.`;
    const n = hidden - cut, these = (x) => `${x} more declaration${x === 1 ? '' : 's'}`;
    return [cut && `This board shows the call links used most. ${these(cut)} with call links ${cut === 1 ? 'is' : 'are'} listed in the details panel.`,
      n && `${these(n)} ${n === 1 ? 'has' : 'have'} no connection of the kinds shown here; ${n === 1 ? "it's" : "they're"} listed in the details panel.`].filter(Boolean).join(' ');
  }
  return { is, has, offers, around, ref, card, where, weight, word, words, left };
}
