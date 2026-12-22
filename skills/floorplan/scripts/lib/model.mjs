// floorplan model (fp2): lanes, roles and levels, for a map whose architecture.json declares "lanes".
//
// A map without "lanes" is built as before: nothing here applies to it, except that a node which uses
// lane, role or level is told to declare lanes first.
//
// prepareModel(arch, opts)        — reads "lanes", and gives a node with a lane and no kind the lane's kind.
//                                   build.mjs calls it before it checks each node's kind. opts are
//                                   { nodeKinds, didYouMean }, both from build.mjs.
// checkModel(model, nodes, opts)  — checks lane, role and level on every node, and works out each node's
//                                   level and role. build.mjs calls it once ids and parents are checked.
// nodeFields(model, node)         — what graph.json carries for a node: { level, role, lane? }, or {}.
//
// Everything here is pure: it reads no file and keeps no state, so the tests call it directly.

/** Levels, outermost first. A node's level comes from its parent unless the node sets one. */
export const LEVELS = ['system', 'domain', 'module'];
/** Roles. A node without one takes its nearest ancestor's, and "product" when none of them has one. */
export const ROLES = ['product', 'shared', 'root', 'tooling'];
export const DEFAULT_ROLE = 'product';
/** The node fields that are only read on a map that declares lanes. */
export const NODE_FIELDS = ['lane', 'role', 'level'];

const ID_RULE = /^[A-Za-z0-9_.\-]+$/; // the same rule build.mjs has for node ids
const isStr = (v) => typeof v === 'string' && v.length > 0;
const isNode = (n) => !!n && typeof n === 'object' && !Array.isArray(n) && isStr(n.id);
const isExternal = (n) => n.kind === 'external';
const indexNodes = (nodes) => new Map((Array.isArray(nodes) ? nodes : []).filter(isNode).map((n) => [n.id, n]));
const parentOf = (n, byId) => (n.parent === undefined ? undefined : byId.get(n.parent));
const listWords = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

/** True when the map uses the model: architecture.json has a "lanes" key (even a wrong one, which is then an error). */
export const modelOn = (arch) => !!arch && typeof arch === 'object' && !Array.isArray(arch) && arch.lanes !== undefined;

/**
 * Checks the "lanes" list: [{ id, label, kind }], ids unique, in order from callers to callees.
 * `nodeKinds` is build.mjs's NODE_KINDS: a lane's kind is any of them but "external".
 * Returns { lanes, declared, errors }. `lanes` holds the sound lanes as { id, label, kind }, in the order
 * written. `declared` holds every lane id that was written, sound or not, so one bad lane doesn't also make
 * every node in it an error.
 */
export function readLanes(value, { nodeKinds = [], didYouMean = () => '' } = {}) {
  const lanes = [], declared = new Set(), errors = [];
  if (!Array.isArray(value) || !value.length) return { lanes, declared, errors: ['lanes must be a non-empty array of { id, label, kind }'] };
  const kinds = nodeKinds.filter((k) => k !== 'external');
  value.forEach((l, i) => {
    const where = `lanes[${i}]${isStr(l?.id) ? ` ("${l.id}")` : ''}`;
    if (!l || typeof l !== 'object' || Array.isArray(l)) return errors.push(`${where} must be an object`);
    if (!isStr(l.id)) return errors.push(`${where}.id is required`);
    let ok = true;
    const bad = (msg) => { ok = false; errors.push(msg); };
    if (!ID_RULE.test(l.id)) bad(`${where}.id may only use letters, digits, "_", "-" and "."`);
    if (declared.has(l.id)) bad(`${where}.id duplicates an earlier lane`);
    declared.add(l.id);
    if (!isStr(l.label)) bad(`${where}.label is required`);
    if (l.kind === 'external') bad(`${where}.kind can't be "external": a lane holds the project's own code. Use an external node for an outside service.`);
    else if (!kinds.includes(l.kind)) bad(`${where}.kind "${l.kind}" must be one of ${kinds.join(', ')}${didYouMean(String(l.kind), kinds)}`);
    if (ok) lanes.push({ id: l.id, label: l.label, kind: l.kind });
  });
  return { lanes, declared, errors };
}

/**
 * A lane's kind is the default kind of the nodes in it: a node with a lane and no kind takes the lane's.
 * A node's own kind always wins. Changes the nodes in place and returns how many it filled.
 */
export function applyLaneKinds(nodes, lanes) {
  const kindOf = new Map((lanes || []).map((l) => [l.id, l.kind]));
  let filled = 0;
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (!n || typeof n !== 'object' || n.kind !== undefined || !kindOf.has(n.lane)) continue;
    n.kind = kindOf.get(n.lane);
    filled++;
  }
  return filled;
}

/**
 * Reads the model from architecture.json. Returns { on, lanes, declared, errors, kindPending, levels, roles }.
 * When the map declares lanes, nodes with a lane and no kind get the lane's kind (in place).
 * `kindPending` holds the nodes that still have no kind: their lane is unknown or wrong, or they have none.
 * checkModel (or readLanes) reports that as a matter of the lane, so build.mjs does not also report a missing
 * kind for them. When no lane is declared at all there is none to offer, and build.mjs reports the kind.
 * `levels` and `roles` are filled by checkModel.
 */
export function prepareModel(arch, opts = {}) {
  const model = { on: modelOn(arch), lanes: [], declared: new Set(), errors: [], kindPending: new Set(), levels: new Map(), roles: new Map() };
  if (!model.on) return model;
  Object.assign(model, readLanes(arch.lanes, opts));
  applyLaneKinds(arch.nodes, model.lanes);
  for (const n of Array.isArray(arch.nodes) ? arch.nodes : []) if (n && typeof n === 'object' && n.kind === undefined && (n.lane !== undefined || model.declared.size)) model.kindPending.add(n);
  return model;
}

const BELOW = { system: 'domain', domain: 'module', module: 'module' };

/**
 * Walks every node up to its ancestors once. `levels` is each node's level (null for an external node).
 * `above` is the nearest ancestor that has a level, as { id, level }, or null. An external node passes
 * the one above it down to its children. A missing parent or a parent cycle counts as no parent (build.mjs
 * reports both).
 */
function walkLevels(nodes) {
  const byId = indexNodes(nodes);
  const levels = new Map(), above = new Map(), passes = new Map();
  const visit = (n, seen) => {
    if (passes.has(n.id)) return passes.get(n.id);
    if (seen.has(n.id)) return null;
    seen.add(n.id);
    const p = parentOf(n, byId);
    const up = p ? visit(p, seen) : null;
    const level = isExternal(n) ? null : LEVELS.includes(n.level) ? n.level : up ? BELOW[up.level] : LEVELS[0];
    levels.set(n.id, level);
    above.set(n.id, up);
    passes.set(n.id, level ? { id: n.id, level } : up);
    return passes.get(n.id);
  };
  for (const n of byId.values()) visit(n, new Set());
  return { levels, above };
}

/**
 * The level of every node, as a Map of id to "system", "domain", "module" or null:
 * no parent is a system, a child of a system is a domain, a child of a domain or of a module is a module,
 * and an external node has none. A node's own `level` wins, and its children go by it.
 */
export const deriveLevels = (nodes) => walkLevels(nodes).levels;

/** Whether a level a node set for itself may sit under the level above it: the order holds, and only modules nest. */
export const levelFits = (level, above) => !above || LEVELS.indexOf(level) > LEVELS.indexOf(above) || (level === 'module' && above === 'module');

/**
 * The role of every node, as a Map of id to role, or null for an external node: the node's own role, else its
 * nearest ancestor's, else "product". An external node passes the role above it down to its children.
 */
export function effectiveRoles(nodes) {
  const byId = indexNodes(nodes);
  const roles = new Map(), passes = new Map();
  const visit = (n, seen) => {
    if (passes.has(n.id)) return passes.get(n.id);
    if (seen.has(n.id)) return DEFAULT_ROLE;
    seen.add(n.id);
    const p = parentOf(n, byId);
    const up = p ? visit(p, seen) : DEFAULT_ROLE;
    const role = isExternal(n) ? null : ROLES.includes(n.role) ? n.role : up;
    roles.set(n.id, role);
    passes.set(n.id, role || up);
    return passes.get(n.id);
  };
  for (const n of byId.values()) visit(n, new Set());
  return roles;
}

/**
 * Checks lane, role and level on every node. Returns { errors, warnings } and fills model.levels and
 * model.roles. On a map without lanes the only check is that no node uses the three fields.
 */
export function checkModel(model, nodes, { nodeKinds = [], didYouMean = () => '' } = {}) {
  const errors = [], warnings = [];
  const list = (Array.isArray(nodes) ? nodes : []).map((n, i) => [n, `nodes[${i}] ("${n?.id}")`]).filter(([n]) => isNode(n));
  if (!model.on) {
    for (const [n, where] of list) {
      const used = NODE_FIELDS.filter((k) => n[k] !== undefined);
      if (used.length) errors.push(`${where} has ${listWords(used)}, but architecture.json declares no "lanes". Add "lanes" at the top level to use lane, role and level, or take ${used.length > 1 ? 'them' : 'it'} out.`);
    }
    return { errors, warnings };
  }
  const { levels, above } = walkLevels(nodes);
  const roles = effectiveRoles(nodes);
  model.levels = levels;
  model.roles = roles;
  const laneIds = [...model.declared];
  const hasChildren = new Set(list.map(([n]) => n.parent).filter((p) => p !== undefined));
  for (const [n, where] of list) {
    const used = NODE_FIELDS.filter((k) => n[k] !== undefined);
    if (isExternal(n)) {
      if (used.length) warnings.push(`${where} is external but has ${listWords(used)}; external nodes sit outside the lanes, roles and levels, so ${used.length > 1 ? 'they are' : 'it is'} ignored`);
      continue;
    }
    // with no usable "lanes" list there is nothing to check a lane against: that one error says it
    if (laneIds.length) {
      if (n.lane !== undefined && !model.declared.has(n.lane)) errors.push(`${where}.lane "${n.lane}" must be one of the declared lanes: ${laneIds.join(', ')}${didYouMean(String(n.lane), laneIds)}`);
      const ownsFiles = Array.isArray(n.paths) && n.paths.length > 0;
      const needsLane = n.lane === undefined && ownsFiles && !hasChildren.has(n.id) && roles.get(n.id) !== 'tooling';
      // neither a lane nor a kind is one mistake, and the lane is the usual way to put it right
      const noKind = n.lane === undefined && n.kind === undefined;
      if (needsLane) errors.push(`${where} owns files and has no smaller parts, so it needs a lane: one of ${laneIds.join(', ')}. (A node with the role "tooling" needs none.)${noKind ? ' The lane also supplies its kind: it has none of its own.' : ''}`);
      else if (noKind) errors.push(`${where} has no lane and no kind. Give it a lane (one of ${laneIds.join(', ')}), which supplies its kind, or a kind of its own (one of ${nodeKinds.join(', ')}).`);
    }
    if (n.role !== undefined && !ROLES.includes(n.role)) errors.push(`${where}.role "${n.role}" must be one of ${ROLES.join(', ')}${didYouMean(String(n.role), ROLES)}`);
    if (n.level !== undefined && !LEVELS.includes(n.level)) errors.push(`${where}.level "${n.level}" must be one of ${LEVELS.join(', ')}${didYouMean(String(n.level), LEVELS)}`);
    else if (n.level !== undefined) {
      const up = above.get(n.id);
      if (up && !levelFits(n.level, up.level)) errors.push(`${where}.level "${n.level}" does not fit under "${up.id}", which is a ${up.level}: the order is ${LEVELS.join(', ')}, and only a module may sit under another module`);
    }
  }
  return { errors, warnings };
}

/**
 * What graph.json carries for a node on a map that declares lanes: its level, its role (its own or the one
 * it takes from an ancestor), and its lane where it has one. Nothing for an external node, for a node the
 * model has not seen, or on a map without lanes.
 */
export function nodeFields(model, n) {
  if (!model?.on || !isNode(n) || isExternal(n)) return {};
  const level = model.levels.get(n.id);
  if (!level) return {};
  return { level, role: model.roles.get(n.id) || DEFAULT_ROLE, ...(isStr(n.lane) ? { lane: n.lane } : {}) };
}

/** graph.meta.model: the lanes in the order written, callers first. The viewer draws one band per lane. */
export const metaModel = (model) => ({ lanes: model.lanes.map(({ id, label, kind }) => ({ id, label, kind })) });
