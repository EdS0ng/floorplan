// Changes (fp2): a change plan drawn over the map (graph.plans, from floorplan/plans/*.json). The header button puts
// what a plan touches on one board, at the level of its altitude: planned parts and links dashed, parts to be removed
// struck through, and the altitude with its reasons in the panel. While a plan is shown, opening a card shows it on
// the real boards too, until "Hide the plan". The planned parts live in the page's memory only (SC.setPlanned): they
// are never in the graph. Plans that are done or dropped are not drawn. Talks to the viewer only through
// window.Floorplan.
(() => {
  const SC = window.Floorplan;
  const { h, hk, iconI, plural, state } = SC || {};
  // the ones with work left first
  const left = (p) => p.ops.some((o) => !o.landed);
  const plans = ((SC && SC.graph.plans) || []).filter((p) => p.status === 'proposed' || p.status === 'approved').sort((a, b) => left(b) - left(a));
  if (!plans.length) return;

  SC.icons.changes = '<rect x="3.5" y="3.5" width="17" height="17" rx="4" stroke-dasharray="3.4 3"/><path d="M12 8.5v7M8.5 12h7"/>';

  const style = document.createElement('style');
  style.textContent = `
    :root { --plan: #8fb4ff; }
    :root[data-theme="light"] { --plan: #2f5fc4; }
    #btn-changes svg.i { color: var(--plan); }
    #btn-changes .badge { background: var(--plan); color: var(--on-text); }
    .rw.plan { color: var(--plan); background: color-mix(in srgb, var(--plan) 14%, transparent); }
    body.no-recent .rw.plan { display: inline-flex; }
    .card.plan-add, .card.plan-change, .card.plan-remove { outline: 1.5px dashed var(--plan); outline-offset: -1.5px; }
    .card.plan-add { background: color-mix(in srgb, var(--plan) 6%, transparent); box-shadow: none; }
    .card.plan-change { outline-style: solid; }
    .card.plan-remove { outline-color: var(--sev-high); }
    .card.plan-remove .title { text-decoration: line-through; text-decoration-thickness: 1.5px; }
    .card.plan-remove .rw.plan { color: var(--sev-high); background: color-mix(in srgb, var(--sev-high) 14%, transparent); }
    .edge.plan-add .trace { stroke: var(--plan); stroke-dasharray: 8 7; stroke-opacity: .95; }
    .edge.plan-remove .trace { stroke: var(--sev-high); stroke-dasharray: 3 6; stroke-opacity: .85; }
    .ch-alt { display: inline-block; font-weight: 600; color: var(--plan); }
    .ch-why { margin: 6px 0 0; padding-left: 18px; color: var(--text-2); font-size: 13px; line-height: 1.55; }
    .ch-a { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
    .ch-a .btn { height: 30px; padding: 0 12px; font-size: 12.5px; }
    .ch-a .btn.on { background: var(--on); color: var(--on-text); }
    .ch-s { color: var(--text-3); font-size: 12.5px; line-height: 1.5; margin-top: 8px; }
  `;
  document.head.appendChild(style);

  // ---------- levels ----------
  const LEVELS = ['system', 'domain', 'module'];
  const LEVEL_NAMES = { system: 'Systems', domain: 'Domains', module: 'Modules' };
  const EMPTY = { nodes: [], links: [], gone: new Set(), marks: new Map() };
  let active = null; // { plan, level, more } while a plan is shown
  let answer = null; // the answer board it replaced, put back when it goes
  const ours = () => state.answer?.icon === 'changes';
  const levelOf = (plan) => (LEVELS.includes(plan.altitude) ? plan.altitude : 'module');
  /** The card a part shows as at a level: itself, or the part around it at that level. An outside service is always itself. */
  function cardAt(id, level) {
    for (const x of SC.chain('n:' + id)) {
      const n = SC.nodes.get(x.slice(2));
      if (n && (!n.level || LEVELS.indexOf(n.level) <= LEVELS.indexOf(level))) return x;
    }
    return null;
  }

  // ---------- the plan over the map ----------
  /** Hands the viewer a plan: its new parts and links, the links that go, and a mark for each card it touches. */
  function overlay(plan) {
    const stats = { files: 0, loc: 0, langs: {}, repos: [] };
    const nodes = plan.nodes.map((n) => ({ details: '', tags: [], paths: [], packages: [], hosts: [], ...n, stats }));
    const links = plan.links.map((l) => ({ a: l.a, b: l.b, k: l.k, w: 1, plan: 'add', desc: `Planned, not in the code yet. ${plan.ops[l.op]?.note || ''}`.trim() }));
    SC.setPlanned({ ...EMPTY, nodes, links }); // the parts have to be there before the marks can climb from them
    const marks = new Map(), gone = new Set();
    const under = (x, id) => SC.chain(x).includes('n:' + id);
    for (const o of plan.ops) {
      const id = 'n:' + o.node;
      if (o.op === 'link' || o.op === 'unlink') {
        if (o.op === 'unlink' && !o.landed) for (const l of SC.graph.links) if (l.k === o.kind && under(l.a, o.from) && under(l.b, o.to)) gone.add(l);
        continue;
      }
      if (!SC.nodes.has(o.node)) continue; // removed already
      if (o.op === 'remove') {
        for (const n of SC.nodes.values()) if (under('n:' + n.id, o.node)) marks.set('n:' + n.id, { cls: 'plan-remove', label: 'To be removed' });
        for (const l of SC.graph.links) if (under(l.a, o.node) || under(l.b, o.node)) gone.add(l);
      } else if (marks.get(id)?.cls === 'plan-remove') continue;
      else if (o.landed) marks.set(id, { cls: 'plan-landed', label: 'Landed' });
      else if (o.differs) marks.set(id, { cls: 'plan-change', label: 'Not as planned' });
      else if (o.op === 'add') marks.set(id, { cls: 'plan-add', label: 'Planned', ghost: true });
      else marks.set(id, { cls: 'plan-change', label: 'Planned change' });
    }
    // a part that isn't touched itself says how much is planned inside it
    const inside = new Map();
    for (const [id, m] of marks) if (m.cls !== 'plan-landed') for (const up of SC.chain(id).slice(1)) if (up !== 'root' && !marks.has(up)) inside.set(up, (inside.get(up) || 0) + 1);
    for (const [id, n] of inside) marks.set(id, { cls: 'plan-in', label: `${n} planned inside` });
    SC.setPlanned({ nodes, links, gone, marks });
  }

  const MAX_CARDS = 24; // as on every board of this kind
  /** The cards a plan's board holds at a level, each with what the plan says about it, and how many didn't fit. */
  function cardsOf(plan, level) {
    const cards = new Map();
    for (const o of plan.ops) {
      for (const id of o.node ? [o.node] : [o.from, o.to]) {
        const card = SC.nodes.has(id) && cardAt(id, level);
        if (!card) continue;
        if (!cards.has(card)) cards.set(card, []);
        const note = card === 'n:' + id && o.node && o.note ? o.note : [o.text, o.note].filter(Boolean).join('. ');
        cards.get(card).push(`${o.landed ? 'Landed: ' : ''}${note}`);
      }
    }
    const items = [...cards].map(([id, notes]) => ({ id, note: notes.join(' · ') }));
    return { items: items.slice(0, MAX_CARDS), more: Math.max(0, items.length - MAX_CARDS) };
  }

  /** Shows a plan: on its own board, or in the panel when nothing it touches is on the map any more. */
  function show(plan = active?.plan || plans[0], level = levelOf(plan)) {
    overlay(plan);
    const { items, more } = cardsOf(plan, level);
    active = { plan, level, more };
    btn.classList.add('on');
    if (!items.length) { if (state.container.startsWith('q:')) SC.go('root'); SC.showPanel(planHTML(), bind); return; }
    if (!ours()) answer = state.answer;
    // not showBoard: that takes only parts the graph has
    state.answer = { kind: `Change plan, ${plan.altitude} altitude`, icon: 'changes', title: plan.title, question: plan.request, answer: '', items, steps: [], followups: [] };
    SC.go('q:answer', { force: true });
  }
  function hide() {
    // a board or a selected card of the plan's goes with it
    const planned = new Set(active.plan.nodes.map((n) => 'n:' + n.id));
    const leave = (ours() && state.container === 'q:answer') || SC.chain(state.container).some((x) => planned.has(x));
    active = null;
    btn.classList.remove('on');
    if (ours()) state.answer = answer;
    SC.setPlanned(EMPTY);
    if (leave) SC.go('root');
    else { if (state.selected) SC.select(null); SC.render(); SC.refreshPanel(); }
  }

  // ---------- header button ----------
  const btn = SC.addHeaderButton({ id: 'btn-changes', label: 'Changes', icon: 'changes', title: 'What a change plan does to the map, on one board', onClick: () => show() });
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = String(plans.length);
  btn.appendChild(badge);

  // ---------- the panel ----------
  const landedWords = (p) => `${p.landed} of ${plural(p.ops.length, 'step')} landed`;
  const row = (dot, title, sub, go = '') => `<a class="row"${go ? ` data-ch-go="${hk(go)}"` : ' style="cursor:default"'}><span class="dot" style="background:var(--${dot})"></span><span class="rt"><div class="rn">${h(title)}</div>${sub ? `<div class="rd">${h(sub)}</div>` : ''}</span></a>`;
  const section = (title, rows) => (rows.length ? `<div class="sec"><h3>${h(title)} <span class="c">${rows.length}</span></h3><div class="list">${rows.join('')}</div></div>` : '');
  const opState = (o) => (o.landed ? 'Landed' : o.differs ? `On the map, but with another ${o.differs.join(' and ')}` : o.landed === null ? 'The map alone can’t tell whether this is done' : 'Not done yet');
  const target = (o) => { const id = o.node || o.from; return id && SC.nodes.has(id) ? 'n:' + id : ''; };
  const switches = () => `<button class="btn soft" data-ch-board>${iconI('changes')}Changes board</button><button class="btn soft" data-ch-hide>Hide the plan</button>`;

  /** Everything about the plan that is shown: its altitude and why, its steps, and how the code change compares with it. */
  function planHTML() {
    const { plan: p, level, more } = active;
    const d = SC.graph.delta?.plan?.id === p.id ? SC.graph.delta : null;
    return `<div class="sec"><h3>Altitude</h3><div class="ch-alt">${h(p.altitude)}</div><ul class="ch-why">${p.why.map((w) => `<li>${h(w)}</li>`).join('')}</ul>
        <div class="ch-s">${h(p.status === 'approved' ? 'Approved' : 'Proposed')} · ${h(landedWords(p))}${p.leftOut ? ` · ${h(plural(p.leftOut, 'step'))} left out, see the build’s warnings` : ''}${more ? ` · ${h(plural(more, 'card'))} more than fit on the board` : ''}</div>
        <div class="ch-a">${LEVELS.map((l) => `<button class="btn soft${l === level ? ' on' : ''}" data-ch-level="${l}" aria-pressed="${l === level}">${LEVEL_NAMES[l]}</button>`).join('')}<button class="btn soft" data-ch-hide>Hide the plan</button></div></div>
      ${section('Planned steps', p.ops.map((o) => row(o.landed ? 'ok' : 'plan', o.text, [opState(o), o.note].filter(Boolean).join(' · '), target(o))))}
      ${d ? section('Done, and not in the plan', (d.unplanned || []).map((o) => row('sev-medium', o.text, '', target(o)))) : ''}
      ${d ? section('In the plan, and not done', (d.untouched || []).map((o) => row('text-3', o.text, '', target(o)))) : ''}
      ${section('Other plans', plans.flatMap((x, i) => (x === p ? [] : [planRow(x, i)])))}`;
  }
  const planRow = (p, i) => `<a class="row" data-ch-plan="${i}"><span class="dot" style="background:var(--plan)"></span><span class="rt"><div class="rn">${h(p.title)}</div><div class="rd">${h(`${p.altitude} altitude · ${landedWords(p)}`)}</div></span></a>`;
  function bind(el) {
    const on = (attr, run) => el.querySelectorAll(`[data-ch-${attr}]`).forEach((x) => x.addEventListener('click', () => run(x.getAttribute(`data-ch-${attr}`))));
    on('go', (id) => SC.reveal(id));
    on('plan', (i) => show(plans[+i]));
    on('level', (l) => show(active.plan, l));
    on('board', () => show(active.plan, active.level));
    on('hide', hide);
  }

  // the board's own panel: extensions add no sections to it, so this goes in after its heading
  SC.on('panel', ({ selected, container }) => {
    if (!active || selected || container !== 'q:answer' || !ours()) return;
    const box = document.createElement('div');
    box.innerHTML = planHTML();
    document.getElementById('panel').querySelector('.sec').after(box);
    bind(box);
  });
  // the overview: every open plan
  SC.addPanelSection('overview', () => ({ top: true, html: `${section('Change plans', plans.map(planRow))}${active ? `<div class="sec"><div class="ch-s">Drawn on the map: ${h(active.plan.title)}</div><div class="ch-a">${switches()}</div></div>` : ''}`, bind }));
  // a part the shown plan touches: what it says about it
  SC.addPanelSection('item', (item) => {
    if (!active) return '';
    const steps = active.plan.ops.filter((o) => ['node', 'from', 'to'].some((k) => o[k] && 'n:' + o[k] === item));
    return { top: true, html: `${section(`In the plan: ${active.plan.title}`, steps.map((o) => row(o.landed ? 'ok' : 'plan', o.text, [opState(o), o.note].filter(Boolean).join(' · '))))}<div class="sec"><div class="ch-a" style="margin-top:0">${switches()}</div></div>`, bind };
  });

  window.FloorplanChanges = { show, hide, plans };
})();
