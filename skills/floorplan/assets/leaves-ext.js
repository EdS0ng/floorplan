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
//   where(row)         "L12", or for a leaf "L12–40 · exported"
//   words(file)        what the rows of a file are called, and how many the side panel lists: { list, count, max, hidden }
function floorplanLeaves() {
  const is = (row) => row.length > 5;
  const has = (file) => !!file?.s?.length && is(file.s[0]);
  const offers = (row, name) => !!row[6] && (row[8] ? row[8].includes(name) : row[0] === name);
  function around(file, line) {
    let best = -1;
    file.s.forEach((row, i) => {
      if (!row[7] || row[2] > line || row[5] < line) return; // no signature: declared in another file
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
  const where = (row) => (is(row) ? `L${row[2]}${row[5] > row[2] ? `–${row[5]}` : ''}${row[6] ? ' · exported' : ''}` : `L${row[2]}`);
  const words = (file) => (has(file)
    ? { list: 'Declarations', count: 'declarations', max: Infinity, hidden: "more declarations have no link on this board; they're" }
    : { list: 'Exports', count: 'exports', max: 60, hidden: "more exports aren't imported by name anywhere; they're" });
  return { is, has, offers, around, ref, where, words };
}
