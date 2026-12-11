// ---------- This phone ----------
// Only offered on a phone (see hw-remote.js). Everything here comes from the browser itself, not from the PC, so it
// shows only what phones let a web page read: battery (Android), connection type, screen, processor threads and
// memory class. Its speed test runs from the phone against the same Cloudflare servers the PC uses.
views.device = (() => {
  const nav = navigator;
  const HKEY = 'hd.phoneSpeedHistory';
  let battery = null;
  let refresh = null;
  let running = false;

  /** "Android 15, Chrome 131" from the browser's own description of itself. */
  function platform() {
    const ua = nav.userAgent;
    const ios = /iPhone|iPad|iPod/.exec(ua);
    const os = ios ? `iOS ${(/OS (\d+)[_.](\d+)/.exec(ua) || []).slice(1, 3).join('.')}`.trim()
      : /Android ([\d.]+)/.test(ua) ? `Android ${/Android ([\d.]+)/.exec(ua)[1]}`
      : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Unknown system';
    // Order matters: Edge and Samsung Internet also call themselves Chrome, and Chrome calls itself Safari.
    const BROWSERS = [['Edge', /EdgA?\/(\d+)/], ['Samsung Internet', /SamsungBrowser\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/],
      ['Chrome', /(?:CriOS|Chrome)\/(\d+)/], ['Safari', /Version\/([\d.]+).*Safari/]];
    const hit = BROWSERS.map(([name, re]) => [name, re.exec(ua)]).find(([, m]) => m);
    const browser = hit ? `${hit[0]} ${hit[1][1]}` : 'Browser';
    return { os, browser, ios: Boolean(ios), model: (/Android [\d.]+; ([^;)]+)/.exec(ua) || [])[1] };
  }

  /** The screen's refresh rate, counted from animation frames over half a second. */
  function refreshRate() {
    return new Promise((resolve) => {
      let n = 0;
      const t0 = performance.now();
      const step = (t) => { n++; if (t - t0 < 500) requestAnimationFrame(step); else resolve(Math.round((n / (t - t0)) * 1000)); };
      requestAnimationFrame(step);
    });
  }
  const nearestHz = (hz) => [60, 90, 120, 144, 165].reduce((a, b) => (Math.abs(b - hz) < Math.abs(a - hz) ? b : a));

  const row = (k, v) => `<dt>${fmt.esc(k)}</dt><dd>${fmt.esc(v)}</dd>`;

  function renderBattery() {
    const el = $('#ph-battery');
    if (!battery) {
      el.innerHTML = `<p class="muted small">${platform().ios
        ? 'iPhones don’t share the battery level with web pages. Settings › Battery shows it, with Battery Health.'
        : 'This browser doesn’t share the battery level with web pages. Chrome on Android does.'}</p>`;
      return;
    }
    const p = Math.round(battery.level * 100);
    const t = battery.charging ? battery.chargingTime : battery.dischargingTime;
    const left = Number.isFinite(t) && t > 0 ? fmt.duration(t) : null;
    el.innerHTML = `<div class="ph-big"><span class="big">${p}</span><span class="unit">%</span></div>
      <div class="meter ${p <= 15 ? 'full' : p <= 30 ? 'warn' : ''}"><i style="${fill(p)}"></i></div>
      <p class="muted small">${battery.charging ? `Charging${left ? `, full in about ${left}` : ''}.` : `On battery${left ? `, about ${left} left` : ''}.`}
      ${!battery.charging && p <= 20 ? ' Charge it soon.' : ''}</p>`;
  }

  async function renderConnection() {
    const c = nav.connection;
    const rows = [['Status', nav.onLine ? 'Online' : 'Offline']];
    if (c) {
      const TYPE = { wifi: 'Wi-Fi', cellular: 'Mobile data', ethernet: 'Cable', bluetooth: 'Bluetooth', none: 'None' };
      if (c.type) rows.push(['Connected through', TYPE[c.type] || c.type]);
      if (c.effectiveType) rows.push(['Speed class', { 'slow-2g': 'Very slow', '2g': 'Slow', '3g': 'Moderate', '4g': 'Fast' }[c.effectiveType] || c.effectiveType]);
      // The browser's own rough guess, rounded and capped; the speed test below measures properly.
      if (c.downlink) rows.push(['Browser’s estimate', `About ${c.downlink} Mbit/s`]);
      if (c.saveData) rows.push(['Data saver', 'On']);
    }
    rows.push(['Response time to your PC', 'Measuring…']);
    $('#ph-conn').innerHTML = rows.map(([k, v]) => row(k, v)).join('');
    const times = [];
    for (let i = 0; i < 5; i++) { try { times.push(await window.HD_PING()); } catch { break; } }
    times.sort((a, b) => a - b);
    const dd = $('#ph-conn dd:last-of-type');
    if (dd) dd.textContent = times.length ? `${Math.round(times[Math.floor(times.length / 2)])} ms over your network` : 'Can’t reach your PC';
  }

  async function renderDevice() {
    const p = platform();
    const scr = window.screen;
    const rows = [
      ['System', p.os],
      ...(p.model && p.model !== 'K' ? [['Model', p.model]] : []),
      ['Browser', p.browser],
      ['Processor', nav.hardwareConcurrency ? `${nav.hardwareConcurrency} threads` : 'Not shared'],
      // deviceMemory is rounded and capped at 8 GB on purpose, so it reads as "at least".
      ['Memory (RAM)', nav.deviceMemory ? `${nav.deviceMemory >= 8 ? 'At least 8' : `About ${nav.deviceMemory}`} GB` : 'Not shared'],
      ['Screen', `${Math.round(scr.width * devicePixelRatio)} × ${Math.round(scr.height * devicePixelRatio)} pixels`],
      ['Refresh rate', 'Measuring…'],
      ['Touch points', nav.maxTouchPoints ? String(nav.maxTouchPoints) : 'None'],
    ];
    $('#ph-sub').textContent = `${[p.model && p.model !== 'K' ? p.model : '', p.os].filter(Boolean).join(', ')}, seen through ${p.browser}.`;
    $('#ph-specs').innerHTML = rows.map(([k, v]) => row(k, v)).join('');
    const hz = await refreshRate();
    const dds = $$('#ph-specs dd');
    if (dds[rows.findIndex((r) => r[0] === 'Refresh rate')]) dds[rows.findIndex((r) => r[0] === 'Refresh rate')].textContent = `${nearestHz(hz)} Hz`;
  }

  // ---- Speed test from the phone, against Cloudflare's public speed test servers (bits per second) ----
  const BASE = 'https://speed.cloudflare.com';
  const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

  async function latency() {
    const t = [];
    for (let i = 0; i < 8; i++) {
      const s = performance.now();
      await fetch(`${BASE}/__down?bytes=0`, { cache: 'no-store' });
      t.push(performance.now() - s);
    }
    t.shift(); // the first one also opens the connection
    const jitter = t.slice(1).reduce((a, x, i) => a + Math.abs(x - t[i]), 0) / Math.max(1, t.length - 1);
    return { ping: median(t), jitter };
  }
  async function download(bytes, onBps) {
    const s = performance.now();
    const r = await fetch(`${BASE}/__down?bytes=${bytes}`, { cache: 'no-store' });
    const reader = r.body.getReader();
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      const secs = (performance.now() - s) / 1000;
      if (secs > 0.2) onBps((n * 8) / secs);
    }
    return (n * 8) / ((performance.now() - s) / 1000);
  }
  async function upload(bytes) {
    const body = new Uint8Array(bytes);
    const s = performance.now();
    await fetch(`${BASE}/__up`, { method: 'POST', body, cache: 'no-store' });
    return (bytes * 8) / ((performance.now() - s) / 1000);
  }

  const readHistory = () => { try { return JSON.parse(localStorage.getItem(HKEY)) || []; } catch { return []; } };
  function renderHistory() {
    const h = readHistory();
    $('#ph-history').innerHTML = h.length
      ? h.map((r) => `<div class="sh-row"><span>${fmt.ago(r.at)}${r.via ? `, ${fmt.esc(r.via)}` : ''}</span><span><b>${fmt.bps(r.download)}</b> down</span><span><b>${fmt.bps(r.upload)}</b> up</span></div>`).join('')
      : '<p class="fine">Results from this phone appear here.</p>';
  }

  async function speedTest() {
    if (running) return;
    running = true;
    const b = $('#ph-speed-start');
    const set = (label, v, p) => { $('#ph-sg-label').textContent = label; if (v != null) { $('#ph-sg-value').textContent = fmt.bps(v); $('#ph-sg-value').classList.remove('idle'); } $('#ph-sg-bar').style.cssText = fill(p * 100); };
    b.disabled = true; b.textContent = 'Testing…';
    try {
      set('Measuring response time', null, 0);
      const l = await latency();
      $('#ph-ping').textContent = `${Math.round(l.ping)} ms`;
      const downs = [];
      const dSizes = [1e6, 1e7, 2.5e7, 2.5e7];
      for (const [i, size] of dSizes.entries()) downs.push(await download(size, (bps) => set('Download', bps, (i + 0.5) / dSizes.length)));
      const down = median(downs.slice(1));
      $('#ph-down').textContent = `${fmt.bps(down)} Mbit/s`;
      const ups = [];
      const uSizes = [1e6, 5e6, 1e7];
      for (const [i, size] of uSizes.entries()) { ups.push(await upload(size)); set('Upload', ups[ups.length - 1], (i + 1) / uSizes.length); }
      const up = median(ups.slice(1));
      $('#ph-up').textContent = `${fmt.bps(up)} Mbit/s`;
      set('Download', down, 0);
      const via = { wifi: 'Wi-Fi', cellular: 'mobile data', ethernet: 'cable' }[nav.connection && nav.connection.type] || '';
      try { localStorage.setItem(HKEY, JSON.stringify([{ at: Date.now(), download: down, upload: up, ping: l.ping, via }, ...readHistory()].slice(0, 12))); } catch { /* storage unavailable */ }
      renderHistory();
    } catch (e) {
      toast(`The phone’s speed test couldn’t finish: ${e.message}. Check the phone’s internet connection.`, true);
      set('Download', null, 0);
    }
    running = false;
    b.disabled = false; b.textContent = 'Test again';
  }
  $('#ph-speed-start').addEventListener('click', speedTest);

  async function enter() {
    if (!battery && nav.getBattery) {
      try {
        battery = await nav.getBattery();
        ['levelchange', 'chargingchange', 'chargingtimechange', 'dischargingtimechange'].forEach((ev) => battery.addEventListener(ev, renderBattery));
      } catch { battery = null; }
    }
    renderBattery();
    renderDevice();
    renderConnection();
    renderHistory();
    refresh = whileVisible(15000, renderConnection);
  }
  function leave() { if (refresh) refresh(); refresh = null; }
  return { enter, leave };
})();
