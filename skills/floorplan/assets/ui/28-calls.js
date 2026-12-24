// Calls (fp2): on the side panel of a declaration, what refers to it and what it refers to, from graph.calls. The lines
// on a file's board are drawn by floorplanCalls (assets/calls-ext.js), which the viewer calls itself. Only on a map
// that has call links (scripts/calls.mjs). Talks to the viewer only through window.Floorplan.
(() => {
  const SC = window.Floorplan;
  if (!SC || !SC.graph.calls?.length) return;
  const { h, hk } = SC;
  const calls = floorplanCalls(SC.graph);
  const MAX = 40;

  /** One declaration of a list. One in a test file is on no board, so it opens in the panel and the board stays. */
  const row = ({ id, count, test }) => {
    const i = SC.info(id);
    return `<a class="row" ${test ? 'data-call-test' : 'data-go'}="${hk(id)}"><span class="dot" style="background:var(--k-call)"></span><span class="rt"><div class="rn" style="font-family:var(--mono);font-size:12px">${h(i.name)}</div><div class="rp">${h(i.path)}</div></span>${count > 1 ? `<span class="rc">${count}×</span>` : ''}</a>`;
  };
  const list = (title, items) => (items.length ? `<div class="sec"><h3>${title} <span class="c">${items.length}</span></h3><div class="list">${items.slice(0, MAX).map(row).join('')}${items.length > MAX ? `<div class="more">+${items.length - MAX} more</div>` : ''}</div></div>` : '');

  // after 27-code.js, so these come under the code
  SC.addPanelSection('item', (id) => {
    if (SC.info(id).type !== 'symbol') return '';
    const { callers, callees } = calls.of(id);
    const html = list('Called from', callers.filter((c) => !c.test)) + list('Calls', callees) + list('Called from tests', callers.filter((c) => c.test));
    return html ? { top: true, html, bind: (el) => el.querySelectorAll('[data-call-test]').forEach((a) => { a.onclick = () => SC.select(a.dataset.callTest); }) } : '';
  });
})();
