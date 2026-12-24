// Code (fp2): the code of the selected file or declaration, in the side panel. The map holds no source text: the map's
// server reads the file as it is on disk now (GET /api/source, assets/source.mjs) each time the panel shows one. Without
// the server there is nothing to ask, so the section says how to get one, and an exported copy, which can't have one,
// gets no section. A declaration has it at the top of the panel, and a file, whose lists matter more, at the end. Only on a map whose architecture.json declares "lanes". Talks to the viewer only through
// window.Floorplan.
(() => {
  const SC = window.Floorplan;
  if (!SC || !SC.graph.meta.model || SC.graph.meta.blueprint) return;
  const S = SC.exported ? null : window.FLOORPLAN_SERVER;
  const { h, plural } = SC;
  const WINDOW = 40; // lines shown for an export whose last line the map doesn't know

  const style = document.createElement('style');
  // the numbers are drawn by the style sheet, so they are never part of what a person selects and copies
  style.textContent = `
    .cv-box { max-height: min(52vh, 460px); overflow: auto; border: 1px solid var(--hair); border-radius: 12px; background: var(--surface); }
    .cv-file .cv-box { max-height: min(40vh, 240px); }
    .cv-box:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
    .cv-box pre { margin: 0; padding: 8px 0; width: max-content; min-width: 100%; font-family: var(--mono); font-size: 11.5px; line-height: 1.6; color: var(--text); font-variant-ligatures: none; white-space: pre; tab-size: 2; cursor: text; }
    .cv-l::before { content: attr(data-n); display: inline-block; position: sticky; left: 0; width: calc(var(--cv-w) * 1ch + 20px); padding-right: 10px; margin-right: 8px; text-align: right; color: var(--text-3); background: var(--surface); user-select: none; -webkit-user-select: none; }
    .cv-s { margin: 8px 0 0; color: var(--text-3); font-size: 12.5px; line-height: 1.5; }
    .cv-sec .callout { margin: 0 0 10px; }
  `;
  document.head.appendChild(style);

  /** What to show for an item of the map: its file and lines, or null when it is neither a file nor a declaration. */
  function target(id) {
    const i = SC.info(id);
    if (i.type === 'file' || i.type === 'module') return { path: i.f.p, from: 1, whole: true };
    if (i.type !== 'symbol') return null;
    const [, , line, , , end] = i.s;
    return { path: i.f.p, from: line, to: end || line + WINDOW - 1, open: !end };
  }

  const say = (text) => `<p class="cv-s">${h(text)}</p>`;
  const lineRange = (a, b) => (a === b ? `Line ${a}` : `Lines ${a}–${b}`);
  const WHY = {
    secret: 'This looks like a settings file or a file for secrets, so the map doesn’t show what is in it.',
    outside: 'This is a link to a file that isn’t on the map, so it isn’t shown.',
    not_on_map: 'This file isn’t on the map any more. Reload the page.',
    gone: 'This file can’t be read. It may have been moved or deleted since the map was built. Ask Claude or Codex to update the floorplan.',
    too_big: 'This file is too big to show here. Open it in your editor.',
    binary: 'This file isn’t text.',
    token: 'The map’s server has restarted since this page opened. Reload the page to see the code.',
    offline: 'Couldn’t reach the map’s server. Ask Claude or Codex to open the floorplan again.',
  };

  /** A reply of the server, as HTML. Every piece of the file goes through h(), which also shows invisible characters. */
  function codeHTML(t, r) {
    const stale = r.changed ? `<div class="callout">${h('This file has changed since the map was built, so these may not be the right lines. Ask Claude or Codex to update the floorplan.')}</div>` : '';
    if (!r.lines.length) return stale + say(r.total ? `The file now ends at line ${r.total}, before this part.` : 'This file is empty.');
    const text = (line, i) => (r.from + i === 1 ? line.replace(/^\uFEFF/, '') : line); // the mark some editors start a file with is no text
    const code = r.lines.map((line, i) => `<span class="cv-l" data-n="${r.from + i}">${h(text(line, i))}\n</span>`).join('');
    const notes = [`${lineRange(r.from, r.to)} of ${r.total}.`];
    if (r.cut) notes.push('The rest is too long to show here. Open the file in your editor to read on.');
    if (r.long) notes.push(`${plural(r.long, 'long line')} cut short.`);
    if (t.open) notes.push('The map doesn’t know where this part ends.');
    return `${stale}<div class="cv-box" tabindex="0" role="region" aria-label="${h(`Code of ${t.path}`)}"><pre style="--cv-w:${String(r.to).length}">${code}</pre></div>${say(notes.join(' '))}`;
  }

  async function load(t) {
    let res;
    try {
      res = await fetch(`/api/source?${new URLSearchParams({ path: t.path, from: t.from, ...(t.to ? { to: t.to } : {}) })}`, { headers: { 'x-floorplan-token': S.token } });
    } catch { return say(WHY.offline); }
    const r = await res.json().catch(() => ({ error: res.status === 403 ? 'token' : '' })); // a refused token has no body
    return res.ok && Array.isArray(r.lines) ? codeHTML(t, r) : say(WHY[r.error] || 'The map’s server couldn’t show this file.');
  }

  let last = { key: '', html: '' }; // what is shown now, so a redraw of the same panel doesn't blink
  SC.addPanelSection('item', (id) => {
    const t = target(id);
    if (!t) return '';
    const top = !t.whole, section = (html) => `<div class="sec cv-sec${top ? '' : ' cv-file'}"><h3>Code</h3>${html}</div>`;
    // the panel has a link to the editor already, except in an exported copy
    if (!S) return SC.editorUrl(t.path, t.from) ? { top, html: section(say('To read the code here, ask Claude or Codex to open the floorplan.')) } : '';
    const key = JSON.stringify(t), shown = last.key === key ? last.html : '';
    return {
      top,
      html: section(`<div data-code>${shown || say('Reading the file…')}</div>`),
      // a reply that comes after the panel has moved on is dropped
      bind: async (el) => {
        const box = el.querySelector('[data-code]'), html = await load(t);
        if (!box.isConnected) return;
        last = { key, html };
        if (html !== shown) box.innerHTML = html;
      },
    };
  });
})();
