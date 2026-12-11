const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createPhoneServer, createSettings, lanAddresses, publicFile } = require('../src/phone-access');

const ROOT = path.join(__dirname, '..');
const KEY = 'k'.repeat(22);

async function startServer(opts = {}) {
  const server = createPhoneServer({
    root: ROOT,
    events: ['scanDone'],
    getKey: () => KEY,
    methods: {
      add: (a, b) => a + b,
      refuse: () => { throw new Error('That folder doesn\'t exist.'); },
    },
    ...opts,
  });
  const port = await server.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const call = async (name, args, key = KEY) => {
    const res = await fetch(`${base}/api/${name}`, {
      method: 'POST',
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      body: typeof args === 'string' ? args : JSON.stringify(args),
    });
    return { status: res.status, body: await res.json() };
  };
  return { server, base, call };
}

test('only the page, its shared rules, fonts and icon are public; nothing outside them, however the path is spelled', () => {
  assert.ok(publicFile(ROOT, '/renderer/index.html'));
  assert.ok(publicFile(ROOT, '/shared/categories.js'));
  assert.ok(publicFile(ROOT, '/build/icon.png'));
  for (const p of ['/main.js', '/src/phone-access.js', '/package.json', '/build/icon.ico', '/renderer/../main.js',
    '/renderer/%2e%2e/main.js', '/renderer\\..\\main.js', '/node_modules/qrcode/package.json', '/renderer/%E0%A4%A', '/']) {
    assert.equal(publicFile(ROOT, p), null, p);
  }
});

test('methods answer in the IPC envelope, and only with the pairing key', async (t) => {
  const { server, call } = await startServer();
  t.after(() => server.close());
  assert.deepEqual(await call('add', [2, 3]), { status: 200, body: { ok: true, value: 5 } });
  assert.deepEqual(await call('refuse', []), { status: 200, body: { ok: false, error: "That folder doesn't exist." } });
  const noKey = await call('add', [2, 3], null);
  assert.equal(noKey.status, 401);
  assert.match(noKey.body.error, /isn’t paired/);
  assert.equal((await call('add', [2, 3], 'x'.repeat(22))).status, 401);
});

test('a method the PC did not offer to phones, or an unreadable request, gets a readable refusal', async (t) => {
  const { server, call } = await startServer();
  t.after(() => server.close());
  const missing = await call('relaunchAdmin', []);
  assert.equal(missing.status, 404);
  assert.match(missing.body.error, /isn’t available from a phone/);
  // Names that exist on every object must not count as methods.
  assert.equal((await call('constructor', [])).status, 404);
  assert.equal((await call('add', '{"not":"a list"}')).status, 400);
  assert.equal((await call('add', 'not json')).status, 400);
});

test('guessing keys is slowed down after 20 wrong tries from one address', async (t) => {
  const { server, call } = await startServer();
  t.after(() => server.close());
  for (let i = 0; i < 20; i++) assert.equal((await call('add', [1, 1], 'wrong-key-000000000000')).status, 401);
  const blocked = await call('add', [1, 1]);
  assert.equal(blocked.status, 429, 'even the right key waits once the limit is reached');
});

test('the page files are served without a key, and the root sends the browser to the page', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const page = await fetch(`${base}/renderer/index.html`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /hw-remote\.js/);
  const root = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('location'), '/renderer/index.html');
  assert.equal((await fetch(`${base}/main.js`)).status, 404);
});

test('push events reach every connected phone, and dropped phones stop receiving them', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const received = [];
  const req = http.get(`${base}/api/events?key=${KEY}`);
  const res = await new Promise((r) => req.on('response', r));
  assert.equal(res.headers['content-type'], 'text/event-stream; charset=utf-8');
  res.setEncoding('utf8');
  res.on('data', (chunk) => { for (const m of chunk.matchAll(/^data: (.*)$/gm)) received.push(JSON.parse(m[1])); });
  while (server.clients === 0) await new Promise((r) => setTimeout(r, 5));
  server.emit('scanDone', { files: 3 });
  assert.throws(() => server.emit('typo', {}), /Unknown event/);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(received, [{ name: 'scanDone', data: { files: 3 } }]);
  const ended = new Promise((r) => res.on('end', r));
  server.dropClients();
  await ended;
  assert.equal(server.clients, 0);
});

test('the event stream needs the key too', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  assert.equal((await fetch(`${base}/api/events?key=wrong`)).status, 401);
});

test('a port another program holds gives a message the user can act on', async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());
  const port = Number(new URL(base).port);
  const second = createPhoneServer({ root: ROOT, events: [], methods: {}, getKey: () => KEY });
  await assert.rejects(second.listen(port, '127.0.0.1'), /already in use by another program/);
});

test('settings remember whether phone access is on, and a new key replaces the old one', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hd-phone-')), 'phone-access.json');
  const a = createSettings(file);
  assert.equal(a.enabled, false);
  assert.ok(a.key.length >= 16);
  a.setEnabled(true);
  const b = createSettings(file);
  assert.equal(b.enabled, true);
  assert.equal(b.key, a.key);
  const fresh = b.renewKey();
  assert.notEqual(fresh, a.key);
  assert.equal(createSettings(file).key, fresh);
});

test('phones are offered home network addresses first, never virtual adapters or link-local ones', () => {
  const v4 = (address, internal = false) => ({ family: 'IPv4', address, internal });
  const ips = lanAddresses({
    'vEthernet (WSL)': [v4('172.20.16.1')],
    Loopback: [v4('127.0.0.1', true)],
    Ethernet: [v4('10.0.0.5'), { family: 'IPv6', address: 'fe80::1', internal: false }],
    'Wi-Fi': [v4('192.168.1.23')],
    'Ethernet 2': [v4('169.254.10.2')],
    'Tailscale': [v4('100.64.0.2')],
  });
  assert.deepEqual(ips, ['192.168.1.23', '10.0.0.5']);
});
