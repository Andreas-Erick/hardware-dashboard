/* Phone access: builds window.hw over HTTP when the page is opened from a phone (see src/phone-access.js).
 * In the desktop window preload.js has already built window.hw from IPC, and this file does nothing.
 *
 * hw.<name>(...args) is POST /api/<name>, and hw.on<Event>(fn) listens on the one event stream. Method names aren't
 * listed here: the PC decides what a phone may call and answers anything else with a readable refusal.
 * The pairing key comes from the QR code (#pair=<key>). It stays in the address so "Add to Home Screen" keeps it. */
(() => {
  if (window.hw) return;
  window.HD_REMOTE = true;
  document.documentElement.classList.add('remote');

  const STORE = 'hd.pairKey';
  const keyFrom = (text) => {
    const m = /[#&?]pair=([\w-]{16,})/.exec(text || '');
    return m ? m[1] : /^[\w-]{16,}$/.test((text || '').trim()) ? text.trim() : '';
  };
  let key = keyFrom(location.hash);
  try {
    if (key) localStorage.setItem(STORE, key);
    else key = localStorage.getItem(STORE) || '';
  } catch { /* storage unavailable: the address still holds the key */ }
  if (key && !location.hash.includes(key)) history.replaceState(null, '', `${location.pathname}#pair=${key}`);

  const NOT_PAIRED = 'This phone isn’t paired yet.';
  const OFFLINE = 'Can’t reach your PC. Check that Hardware Dashboard is open on it and that this phone is on the same Wi-Fi.';
  const ON_PC = {
    openTool: 'Opened on your PC.',
    reveal: 'Shown in File Explorer on your PC.',
    batteryReport: 'The battery report opened on your PC.',
  };
  const say = (msg, err) => { if (typeof window.toast === 'function') window.toast(msg, err); };

  // ---- Connection banner: shown while the PC can't be reached ----
  let banner = null;
  let link = 'ok';
  function setLink(state) {
    if (state === link) return;
    link = state;
    if (!banner) {
      banner = document.createElement('div');
      banner.className = 'remote-banner';
      banner.setAttribute('role', 'status');
      document.body.appendChild(banner);
    }
    banner.textContent = state === 'offline' ? OFFLINE : '';
    banner.hidden = state !== 'offline';
  }

  // ---- Pairing screen: shown when there is no key or the PC refuses it ----
  let pairing = null;
  function showPairing(reason) {
    if (pairing) return;
    pairing = document.createElement('div');
    pairing.className = 'pairing';
    pairing.innerHTML = `<div class="pairing-card">
      <img src="logo.svg" alt="" width="48" height="48">
      <h1>Connect to your PC</h1>
      <p>${reason === 'refused' ? 'Your PC no longer accepts this phone. It may have been unpaired.' : 'This phone isn’t paired with a PC yet.'}</p>
      <ol>
        <li>On your PC, open Hardware Dashboard and click <b>Phone</b> at the top.</li>
        <li>Turn on <b>Let phones on my Wi-Fi connect</b>.</li>
        <li>Point this phone’s camera at the QR code and open the link.</li>
      </ol>
      <label for="pair-input">Or paste the address shown under the QR code</label>
      <input id="pair-input" type="url" inputmode="url" autocomplete="off" placeholder="http://192.168.…/#pair=…">
      <button class="btn primary" id="pair-go">Connect</button>
      <p class="fine" id="pair-msg"></p>
    </div>`;
    document.body.appendChild(pairing);
    pairing.querySelector('#pair-go').addEventListener('click', () => {
      const text = pairing.querySelector('#pair-input').value;
      const k = keyFrom(text);
      if (!k) { pairing.querySelector('#pair-msg').textContent = 'That address doesn’t contain a pairing key. Copy the whole address from the PC.'; return; }
      try { localStorage.setItem(STORE, k); } catch { /* the address keeps it */ }
      // A pasted address may point at a different PC: go there. Otherwise reload here with the key.
      let target = null;
      try { target = new URL(text.trim()); } catch { /* just a key */ }
      if (target && target.origin !== location.origin) { location.replace(target.href); return; }
      history.replaceState(null, '', `${location.pathname}#pair=${k}`);
      location.reload();
    });
  }

  async function call(name, args) {
    if (!key) { showPairing('none'); throw new Error(NOT_PAIRED); }
    let res;
    try {
      res = await fetch(`/api/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
        cache: 'no-store',
      });
    } catch {
      setLink('offline');
      throw new Error(OFFLINE);
    }
    setLink('ok');
    let r;
    try { r = await res.json(); } catch { r = { ok: false, error: `Your PC answered with an error (${res.status}).` }; }
    if (res.status === 401) showPairing('refused');
    if (!r.ok) throw new Error(r.error);
    return r.value;
  }

  // ---- Push events: one stream for all of them ----
  const subs = {};
  let stream = null;
  function connect() {
    if (!key || (stream && stream.readyState !== EventSource.CLOSED)) return;
    stream = new EventSource(`/api/events?key=${encodeURIComponent(key)}`);
    stream.onopen = () => setLink('ok');
    stream.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      (subs[m.name] || []).forEach((fn) => fn(m.data));
    };
    // CONNECTING means the browser is retrying by itself. CLOSED means the PC refused the stream: ask why.
    stream.onerror = () => {
      if (stream.readyState === EventSource.CONNECTING) setLink('offline');
      else call('ping', []).catch(() => {});
    };
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) connect(); });

  // Web pages (driver downloads) open on the phone. The list is fetched up front so the tap still counts as the
  // user's own action when window.open runs; browsers block pop-ups opened after a network round trip.
  let webLinks = {};

  const special = {
    openLink: (k) => {
      if (webLinks[k]) { window.open(webLinks[k], '_blank', 'noopener'); return Promise.resolve(); }
      return call('openLink', [k]).then((v) => {
        if (v && v.url) location.assign(v.url);
        else say('Opened on your PC.');
      });
    },
    relaunchAdmin: async () => { throw new Error('Restart as administrator from the PC itself: Windows asks for permission there.'); },
    // A phone can't show the PC's folder picker, so it asks for the path.
    pickFolder: async () => {
      const p = window.prompt('Which folder on your PC should be scanned?\nFor example: C:\\Users\\you\\Videos');
      return p && p.trim() ? p.trim().replace(/^"(.*)"$/, '$1') : null;
    },
  };
  const NOT_METHODS = new Set(['then', 'toJSON', 'constructor', 'valueOf', 'toString']);
  const made = {};
  window.hw = new Proxy({}, {
    get(_t, prop) {
      if (typeof prop !== 'string' || NOT_METHODS.has(prop)) return undefined;
      if (made[prop]) return made[prop];
      const ev = /^on([A-Z]\w*)$/.exec(prop);
      let fn;
      if (ev) {
        const name = ev[1][0].toLowerCase() + ev[1].slice(1);
        fn = (cb) => { (subs[name] = subs[name] || []).push(cb); return () => { subs[name] = subs[name].filter((x) => x !== cb); }; };
      } else if (special[prop]) {
        fn = special[prop];
      } else {
        fn = (...args) => call(prop, args).then((v) => { if (ON_PC[prop]) say(ON_PC[prop]); return v; });
      }
      return (made[prop] = fn);
    },
  });

  // Small round trips to the PC, timed by the "This phone" page.
  window.HD_PING = async () => {
    const t = performance.now();
    const res = await fetch('/api/ping', { headers: { Authorization: `Bearer ${key}` }, cache: 'no-store' });
    if (!res.ok) throw new Error(`Your PC answered with an error (${res.status}).`);
    return performance.now() - t;
  };

  if (!key) {
    document.addEventListener('DOMContentLoaded', () => showPairing('none'));
  } else {
    connect();
    call('webLinks', []).then((l) => { webLinks = l || {}; }, () => {});
  }
})();
