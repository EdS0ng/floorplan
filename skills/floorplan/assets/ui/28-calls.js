// Calls (fp2): on the side panel of a declaration, what refers to it and what it refers to, from graph.calls, and a
// sentence when some of that may be missing. The lines on a file's board are drawn by floorplanCalls
// (assets/calls-ext.js), which the viewer calls itself. Only on a map that has call links (scripts/calls.mjs), and only
// for TypeScript. Talks to the viewer only through window.Floorplan.
(() => {
  const SC = window.Floorplan;
  if (!SC || !SC.graph.meta?.calls?.on) return;
  const { h, hk } = SC;
  const calls = floorplanCalls(SC.graph);
  const MAX = 40; // rows of a list shown at first

  const style = document.createElement('style');
  style.textContent = `
    .calls-more { border: 0; background: none; font: inherit; font-size: 12.5px; color: var(--text-2); text-align: left; cursor: pointer; border-radius: 14px; }
    .calls-more:hover { color: var(--text); background: rgba(var(--ink), .06); }
    .calls-more:focus-visible { outline: 2px solid var(--ring); }
    .calls-rest { display: contents; }
    .calls-rest[hidden] { display: none; }
    .calls-note p { margin: 0; color: var(--text-3); font-size: 12.5px; line-height: 1.5; }
  `;
  document.head.appendChild(style);

  /** One declaration of a list. One in a test file is on no board, so it opens in the panel and the board stays. */
  const row = ({ id, count, test }) => {
    const i = SC.info(id);
    return `<a class="row" ${test ? 'data-call-test' : 'data-go'}="${hk(id)}"><span class="dot" style="background:var(--k-call)"></span><span class="rt"><div class="rn" style="font-family:var(--mono);font-size:12px">${h(i.name)}</div><div class="rp">${h(i.path)}</div></span>${count > 1 ? `<span class="rc">${h(count)}×</span>` : ''}</a>`;
  };
  const rest = (items) => (items.length ? `<button type="button" class="more calls-more" data-calls-more>Show ${items.length} more</button><div class="calls-rest" hidden>${items.map(row).join('')}</div>` : '');
  const list = (title, items) => (items.length ? `<div class="sec"><h3>${title} <span class="c">${items.length}</span></h3><div class="list">${items.slice(0, MAX).map(row).join('')}${rest(items.slice(MAX))}</div></div>` : '');
  const NOTE = '<div class="sec calls-note"><p>Some call links of this file are out of date or missing, and running calls.mjs brings back all it can find.</p></div>';

  // after 27-code.js, so these come under the code
  SC.addPanelSection('item', (id) => {
    const i = SC.info(id), known = i.type === 'symbol' ? calls.known(i.f.p) : '';
    if (!['yes', 'unknown'].includes(known)) return '';
    const { callers, callees } = calls.of(id);
    const html = (known === 'unknown' ? NOTE : '') + list('Called from', callers.filter((c) => !c.test)) + list('Calls', callees) + list('Called from tests', callers.filter((c) => c.test));
    return html ? { top: true, html, bind: (el) => {
      el.querySelectorAll('[data-call-test]').forEach((a) => { a.onclick = () => SC.select(a.dataset.callTest); });
      el.querySelectorAll('[data-calls-more]').forEach((b) => { b.onclick = () => { b.nextElementSibling.hidden = false; b.remove(); }; });
    } } : '';
  });
})();
