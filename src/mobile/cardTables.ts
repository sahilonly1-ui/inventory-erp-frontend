/*
 * Phone: tables marked `className="m-cards"` show each row as a card. CSS does the
 * layout; this gives every cell the name of its column (data-label), read from the
 * table's header, so a card reads "STOCK 3" instead of a bare "3".
 */
function label(root: ParentNode) {
  root.querySelectorAll<HTMLTableElement>('table.m-cards').forEach(t => {
    const heads: string[] = [];
    t.querySelectorAll('thead tr:last-child th').forEach(th => {
      const name = (th.textContent || '').replace(/\s+/g, ' ').trim();
      for (let i = 0; i < ((th as HTMLTableCellElement).colSpan || 1); i++) heads.push(name);
    });
    if (!heads.length) return;
    t.querySelectorAll('tbody tr').forEach(tr => {
      let i = 0;
      for (const td of Array.from(tr.children) as HTMLTableCellElement[]) {
        const want = td.colSpan > 1 ? '' : heads[i] ?? '';
        if (td.getAttribute('data-label') !== want) td.setAttribute('data-label', want);
        // Short plain values (a number, a status) sit two to a line, so cards stay compact.
        const text = (td.textContent || '').replace(/\s+/g, ' ').trim();
        const short = !!want && text.length <= 22 && !td.querySelector('button, input, select, textarea, table, a');
        if (td.hasAttribute('data-short') !== short) td.toggleAttribute('data-short', short);
        i += td.colSpan || 1;
      }
    });
  });
}

/** Keeps labels on every card table inside `root` while the page changes. */
export function watchCardTables(root: HTMLElement): () => void {
  let queued = 0;
  const run = () => { queued = 0; label(root); };
  run();
  const mo = new MutationObserver(() => { if (!queued) queued = requestAnimationFrame(run); });
  mo.observe(root, { childList: true, subtree: true, characterData: true });
  return () => { mo.disconnect(); if (queued) cancelAnimationFrame(queued); };
}
