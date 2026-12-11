// Phone access: the same window.hw contract, served over the home network so a phone can open the dashboard.
//
// The desktop page and the phone page are the same files (renderer/). On the phone, renderer/hw-remote.js builds
// window.hw from HTTP instead of IPC: a method is POST /api/<name> with the arguments as a JSON array, and push
// events arrive on one Server-Sent Events stream, GET /api/events. Answers use the IPC envelope (src/ipc.js).
//
// Only the page's own files are served without a key. Every /api request needs the pairing key, which the desktop
// shows as a QR code. Phone access is off until the user turns it on, and a new key unpairs every phone.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { envelope } = require('./ipc');

const DEFAULT_PORT = 47615;
const MAX_BODY = 64 * 1024;

// The served tree: the page, the rules it shares with the main process, its fonts and its icon. Nothing else.
const PUBLIC = [
  'renderer/',
  'shared/',
  'node_modules/@fontsource-variable/bricolage-grotesque/',
  'node_modules/@fontsource/atkinson-hyperlegible/',
  'build/icon.png',
];
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

/** A new pairing key: 128 random bits, URL-safe. */
const newKey = () => crypto.randomBytes(16).toString('base64url');

function sameKey(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** The path under `root` that `urlPath` names, or null when it is outside the public files. */
function publicFile(root, urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath).replace(/^\/+/, ''); } catch { return null; }
  if (!rel || rel.includes('\0') || rel.split(/[\\/]/).includes('..')) return null;
  const norm = rel.replace(/\\/g, '/');
  if (!PUBLIC.some((p) => (p.endsWith('/') ? norm.startsWith(p) : norm === p))) return null;
  const full = path.resolve(root, norm);
  return full.startsWith(path.resolve(root) + path.sep) ? full : null;
}

/**
 * The IPv4 addresses a phone on the same network can reach, most likely first.
 * Virtual adapters (Hyper-V, WSL, VirtualBox, VPNs) are left out: a phone can't reach them.
 */
function lanAddresses(ifaces = os.networkInterfaces()) {
  const VIRTUAL = /vEthernet|virtual|vmware|hyper-v|wsl|loopback|tailscale|zerotier|vpn|bluetooth/i;
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  const out = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (VIRTUAL.test(name)) continue;
    for (const a of list || []) {
      const v4 = a.family === 'IPv4' || a.family === 4;
      if (v4 && !a.internal && !a.address.startsWith('169.254.')) out.push(a.address);
    }
  }
  return [...new Set(out)].sort((a, b) => rank(a) - rank(b));
}

/** Remembers whether phone access is on and the pairing key, in one JSON file. */
function createSettings(file) {
  let s;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { s = {}; }
  if (typeof s.key !== 'string' || s.key.length < 16) s.key = newKey();
  s.enabled = Boolean(s.enabled);
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(s)); } catch { /* read-only profile: keep it in memory */ } };
  save();
  return {
    get enabled() { return s.enabled; },
    get key() { return s.key; },
    setEnabled(on) { s.enabled = Boolean(on); save(); },
    renewKey() { s.key = newKey(); save(); return s.key; },
  };
}

/**
 * createPhoneServer({ root, methods, events, getKey })
 *   root     the app folder; only PUBLIC paths under it are served
 *   methods  { name: (...args) => value }: what the phone may call. Leave out what only makes sense at the PC.
 *   events   names of the push events, as in registerApi
 *   getKey() the current pairing key
 * Returns { listen(port, host) → Promise<port>, close(), emit(name, data), handler, get clients }.
 */
function createPhoneServer({ root, methods, events, getKey, now = Date.now }) {
  const streams = new Set();
  const failures = new Map(); // address → { count, since }: slows down anyone guessing keys

  const send = (res, status, body, headers = {}) => {
    const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': typeof body === 'object' && !Buffer.isBuffer(body) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...headers,
    });
    res.end(data);
  };

  function tooManyFailures(addr) {
    const f = failures.get(addr);
    if (!f) return false;
    if (now() - f.since > 60000) { failures.delete(addr); return false; }
    return f.count >= 20;
  }
  function authorized(req, url) {
    const addr = req.socket.remoteAddress || '';
    if (tooManyFailures(addr)) return 'slow';
    const auth = req.headers.authorization || '';
    const given = auth.startsWith('Bearer ') ? auth.slice(7) : url.searchParams.get('key');
    if (sameKey(given, getKey())) return 'ok';
    const f = failures.get(addr) || { count: 0, since: now() };
    f.count++;
    failures.set(addr, f);
    return 'no';
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { reject(new Error('That request is too large.')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function serveFile(res, urlPath) {
    const file = publicFile(root, urlPath);
    if (!file) return send(res, 404, 'Not found');
    fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, 'Not found');
      const headers = { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' };
      // The page sets its own CSP in a meta tag; the header adds what a meta tag can't.
      if (file.endsWith('.html')) headers['X-Frame-Options'] = 'DENY';
      send(res, 200, data, headers);
    });
  }

  function openStream(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
    });
    res.write('retry: 3000\n\n');
    streams.add(res);
    // A comment line every 20 s keeps phones and routers from dropping a quiet connection.
    const beat = setInterval(() => res.write(': beat\n\n'), 20000);
    req.on('close', () => { clearInterval(beat); streams.delete(res); });
  }

  async function handler(req, res) {
    const url = new URL(req.url, 'http://phone.local');
    const p = url.pathname;

    if (!p.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Only GET');
      if (p === '/' || p === '/index.html') return send(res, 302, '', { Location: '/renderer/index.html' });
      return serveFile(res, p);
    }

    const auth = authorized(req, url);
    if (auth === 'slow') return send(res, 429, { ok: false, error: 'Too many wrong pairing keys. Wait a minute, then scan the QR code again.' });
    if (auth === 'no') return send(res, 401, { ok: false, error: 'This phone isn’t paired. Scan the QR code under “Phone” in Hardware Dashboard on your PC.' });

    const name = p.slice('/api/'.length);
    if (name === 'events' && req.method === 'GET') return openStream(req, res);
    if (name === 'ping' && req.method === 'GET') return send(res, 200, { ok: true, value: now() });
    if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Use POST.' });
    if (!Object.prototype.hasOwnProperty.call(methods, name)) {
      return send(res, 404, { ok: false, error: `“${name}” isn’t available from a phone.` });
    }
    let args;
    try {
      const body = await readBody(req);
      args = body ? JSON.parse(body) : [];
      if (!Array.isArray(args)) throw new Error('not a list');
    } catch {
      return send(res, 400, { ok: false, error: 'The phone sent a request the PC couldn’t read.' });
    }
    send(res, 200, await envelope(methods[name], args));
  }

  const server = http.createServer((req, res) => {
    handler(req, res).catch((e) => { if (!res.headersSent) send(res, 500, { ok: false, error: e.message }); });
  });

  return {
    handler,
    listen(port = DEFAULT_PORT, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        const onError = (e) => {
          server.off('listening', onListen);
          reject(new Error(e.code === 'EADDRINUSE'
            ? `Port ${port} is already in use by another program, so phones can't connect.`
            : `Phone access couldn't start: ${e.message}`));
        };
        const onListen = () => { server.off('error', onError); resolve(server.address().port); };
        server.once('error', onError);
        server.once('listening', onListen);
        server.listen(port, host);
      });
    },
    close() {
      for (const s of streams) s.end();
      streams.clear();
      return new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
    },
    /** Sends a push event to every connected phone. */
    emit(name, data) {
      if (!events.includes(name)) throw new Error(`Unknown event "${name}"`);
      const line = `data: ${JSON.stringify({ name, data })}\n\n`;
      for (const s of streams) s.write(line);
    },
    /** Disconnects every phone, e.g. after a new pairing key. Phones with the old key can't reconnect. */
    dropClients() { for (const s of streams) s.end(); streams.clear(); },
    get clients() { return streams.size; },
  };
}

module.exports = { createPhoneServer, createSettings, lanAddresses, publicFile, newKey, DEFAULT_PORT, PUBLIC };
