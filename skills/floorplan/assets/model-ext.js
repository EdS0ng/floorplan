// floorplan bands (fp2): the lane and role columns of a board, on a map whose architecture.json declares
// "lanes". Plain script like graph-query.js: no imports, no exports, no DOM. build.mjs puts it after
// graph-query.js, so the page and floorplan/query.mjs both carry it, and the tests run this file as it is.
// It adds one name, floorplanBands. Everything else stays inside it, so nothing here can clash with the page.
//
// floorplanBands(meta, container, cards, nodeOf)
//   meta       graph.meta. Its model.lanes is the list of lanes, callers first.
//   container  the board's id: 'root', 'n:<node id>', 'f:<path>', 'q:answer', ...
//   cards      the ids of the board's cards, in the order the board lists them. No connectors.
//   nodeOf     (card id) => that card's node from graph.nodes, or nothing for a card that is not a node
// returns null for a board without bands, which is then laid out and labelled as it always was. Otherwise:
//   key    'lane' or 'role': the node field the board is banded by
//   bands  [{ type, id, label, partition, cards }], left to right, only the bands that hold a card.
//          type is 'lane', 'role', 'none' (cards the key does not place) or 'external'. id is the lane id or
//          the role, and null for the other two. cards holds the ids of the band's cards.
//   graph  layout options for the board, to go on top of the viewer's own
//   card   Map of card id to that card's layout options, for every card
//
// Which key: by lane when every card that has a level is a module, by role as soon as one is a domain or a
// system. Every node of ours has a role, and only modules are sure to have a lane.
//
// The bands, left to right:
//   by lane  each declared lane in the order written, then "No lane", then "External"
//   by role  Root, Product, Shared, then "No role", then "External", then Tooling
// "External" holds the external nodes. "No lane" and "No role" hold every other card the key does not place:
// a module with no lane (tooling needs none), the Unassigned card, and a file or folder that sits on the
// board beside the nodes.
//
// A board has no bands when:
//   - the map declares no lanes, or it is a blueprint
//   - it is an answer board (an id that starts with 'q:'), which also shows recent work and anything an
//     add-on puts up: its cards are picked from all over the map
//   - none of its cards has a level: a board of files, of a file's endpoints, or of external nodes only
//   - its cards all land in one band. There is then no order to keep, and the layout stays as it was.
//
// The layout options are the set tests/fork-elk.test.mjs proves, and that file says why each one is needed:
// partitions keep the bands in order, every card takes the constraint NONE (an external card loses the
// viewer's LAST), islands of cards are no longer laid out one by one, and cycles are broken depth first.
function floorplanBands(meta, container, cards, nodeOf) {
  const lanes = meta?.model?.lanes;
  if (!Array.isArray(lanes) || meta.blueprint || String(container).startsWith('q:')) return null;
  const isExternal = (n) => n?.kind === 'external';
  const levels = cards.map(nodeOf).filter((n) => n && !isExternal(n) && n.level).map((n) => n.level);
  if (!levels.length) return null;
  const key = levels.every((level) => level === 'module') ? 'lane' : 'role';

  const band = (type, id, label) => ({ type, id, label, partition: 0, cards: [] });
  const role = (id) => band('role', id, id.charAt(0).toUpperCase() + id.slice(1));
  const rest = band('none', null, key === 'lane' ? 'No lane' : 'No role'), outside = band('external', null, 'External');
  const all = key === 'lane'
    ? [...lanes.map((l) => band('lane', l.id, l.label || l.id)), rest, outside]
    : [role('root'), role('product'), role('shared'), rest, outside, role('tooling')];
  // a band's number is its place in the full order, so it is the same on every board of the map
  all.forEach((b, i) => { b.partition = i; });
  const named = new Map(all.filter((b) => b.id !== null).map((b) => [b.id, b]));

  const card = new Map();
  for (const id of cards) {
    const n = nodeOf(id);
    const b = isExternal(n) ? outside : (n?.level && named.get(n[key])) || rest;
    b.cards.push(id);
    card.set(id, { 'elk.partitioning.partition': b.partition, 'elk.layered.layering.layerConstraint': 'NONE' });
  }
  const bands = all.filter((b) => b.cards.length);
  if (bands.length < 2) return null;
  return {
    key, bands, card,
    graph: { 'elk.partitioning.activate': 'true', 'elk.separateConnectedComponents': 'false', 'elk.layered.cycleBreaking.strategy': 'DEPTH_FIRST' },
  };
}
