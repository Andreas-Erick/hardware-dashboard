// ---------- Phone access dialog (desktop window only) ----------
// The Phone button turns phone access on or off and shows the QR code a phone scans to pair (src/phone-access.js).
(() => {
  if (window.HD_REMOTE) return;
  const dlg = $('#phone-dialog');
  let poll = null;
  let back = null;

  function render(s) {
    $('#phone-on').checked = s.enabled;
    $('#phone-btn').classList.toggle('on', s.running);
    const body = $('#phone-body');
    if (s.error) {
      body.innerHTML = `<div class="phone-error">${ICON.bad}<p>${fmt.esc(s.error)}</p></div>`;
      return;
    }
    if (!s.running) {
      body.innerHTML = '<p class="muted">Turn this on to open Hardware Dashboard in your phone’s browser: the same pages, live readings, health checks, disk map and clean up, plus a page about the phone itself.</p>';
      return;
    }
    if (!s.urls.length) {
      body.innerHTML = '<div class="phone-error">' + ICON.warn + '<p>This PC isn’t connected to a home network right now, so a phone can’t find it. Connect to Wi-Fi or a cable, then reopen this window.</p></div>';
      return;
    }
    body.innerHTML = `<div class="phone-pair">
        <div class="qr" aria-label="QR code with the address for your phone">${s.qr}</div>
        <ol>
          <li>Connect your phone to the same Wi-Fi as this PC.</li>
          <li>Point the phone’s camera at the code and open the link.</li>
          <li>To keep it, choose <b>Add to Home Screen</b> in the browser’s menu.</li>
        </ol>
      </div>
      <p class="phone-url">Or type this address on the phone:<br><code>${fmt.esc(s.urls[0])}</code></p>
      ${s.urls.length > 1 ? `<p class="fine">If that doesn’t open, try: ${s.urls.slice(1).map((u) => `<code>${fmt.esc(u.replace(/#.*/, ''))}</code>`).join(', ')}</p>` : ''}
      <div class="row-between phone-foot">
        <span class="muted small" id="phone-count">${count(s.phones)}</span>
        <button class="btn ghost small" id="phone-renew">Unpair all phones</button>
      </div>`;
  }
  const count = (n) => (n ? `${n} phone${n === 1 ? ' is' : 's are'} connected right now.` : 'No phone is connected right now.');

  async function refresh() {
    const s = await attempt(() => hw.phoneStatus());
    if (s) render(s);
  }

  function open() {
    back = document.activeElement;
    dlg.classList.remove('closing');
    dlg.hidden = false;
    $('#phone-close').focus();
    refresh();
    // Only the count changes while it's open; redrawing everything would restart the QR code's fade.
    poll = setInterval(async () => {
      const s = await hw.phoneStatus().catch(() => null);
      const el = $('#phone-count');
      if (s && el) el.textContent = count(s.phones);
    }, 3000);
  }
  function close() {
    clearInterval(poll);
    playExit(dlg, 'closing', () => { dlg.hidden = true; if (back && back.isConnected) back.focus(); });
  }

  $('#phone-btn').addEventListener('click', open);
  $('#phone-close').addEventListener('click', close);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !dlg.hidden && $('#modal').hidden) close(); });
  $('#phone-on').addEventListener('change', async (e) => {
    e.target.disabled = true;
    const s = await attempt(() => hw.phoneEnable(e.target.checked));
    e.target.disabled = false;
    if (s) render(s);
  });
  $('#phone-body').addEventListener('click', async (e) => {
    if (!e.target.closest('#phone-renew')) return;
    const ok = await confirmModal({
      title: 'Unpair all phones?',
      body: 'Every phone that has connected so far stops working until it scans the new QR code.',
      ok: 'Unpair all phones',
    });
    if (!ok) return;
    const s = await attempt(() => hw.phoneNewKey());
    if (s) { render(s); toast('All phones were unpaired. Scan the new code to connect again.'); }
  });

  // Show at a glance whether phones can connect.
  hw.phoneStatus().then((s) => $('#phone-btn').classList.toggle('on', s.running), () => {});
})();
