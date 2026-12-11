// ---------- Phone tab bar (phones only) ----------
// Eight pages don't fit across a phone. The bottom bar keeps the four used most and puts the rest in a "More" sheet,
// each with a line saying what it's for. The sheet's buttons only call show(); the pages themselves don't change.
(() => {
  if (!window.HD_REMOTE) return;
  const MORE = [
    ['cleanup', 'Clear caches and temp files'],
    ['drivers', 'Versions and devices with problems'],
    ['network', 'Connection details and speed test'],
    ['bluetooth', 'Paired devices and their batteries'],
  ];
  const navBtn = (v) => $(`.nav [data-view="${v}"]`);
  MORE.forEach(([v]) => navBtn(v).classList.add('in-more'));

  const more = document.createElement('button');
  more.className = 'nav-more';
  more.type = 'button';
  more.setAttribute('aria-haspopup', 'dialog');
  more.setAttribute('aria-expanded', 'false');
  more.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 10a2 2 0 110 4 2 2 0 010-4zm7 0a2 2 0 110 4 2 2 0 010-4zm7 0a2 2 0 110 4 2 2 0 010-4z"/></svg><span>More</span>';
  $('.nav').appendChild(more);

  const back = document.createElement('div');
  back.className = 'sheet-back';
  back.hidden = true;
  back.innerHTML = `<div class="sheet" tabindex="-1" role="dialog" aria-modal="true" aria-label="More pages">
    ${MORE.map(([v, what]) => {
      const b = navBtn(v);
      return `<button data-sheet-view="${v}">${b.querySelector('svg').outerHTML}<span><b>${fmt.esc(b.textContent.trim())}</b><small>${fmt.esc(what)}</small></span></button>`;
    }).join('')}
  </div>`;
  document.body.appendChild(back);

  function open() {
    back.classList.remove('closing');
    back.hidden = false;
    more.setAttribute('aria-expanded', 'true');
    // The sheet itself takes focus, so a tap doesn't draw a focus ring on the first page; Tab moves on from there.
    back.querySelector('.sheet').focus();
  }
  function close(refocus = true) {
    if (back.hidden) return;
    more.setAttribute('aria-expanded', 'false');
    playExit(back, 'closing', () => { back.hidden = true; if (refocus) more.focus(); });
  }
  more.addEventListener('click', () => (back.hidden ? open() : close()));
  back.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sheet-view]');
    if (b) { close(false); show(b.dataset.sheetView); return; }
    if (e.target === back) close();
  });
  // Escape closes; Tab and Shift+Tab stay on the sheet's pages while it is open.
  document.addEventListener('keydown', (e) => {
    if (back.hidden) return;
    if (e.key === 'Escape') { close(); return; }
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const items = $$('[data-sheet-view]', back);
    const i = items.indexOf(document.activeElement);
    const next = i < 0 ? (e.shiftKey ? items.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + items.length) % items.length;
    items[next].focus();
  });

  // "More" lights up while one of its pages is open, wherever show() was called from.
  const sync = () => {
    const cur = MORE.find(([v]) => navBtn(v).classList.contains('active'));
    more.classList.toggle('active', Boolean(cur));
    $$('[data-sheet-view]', back).forEach((b) => b.classList.toggle('active', Boolean(cur) && b.dataset.sheetView === cur[0]));
  };
  new MutationObserver(sync).observe($('.nav'), { subtree: true, attributes: true, attributeFilter: ['class'] });
})();
