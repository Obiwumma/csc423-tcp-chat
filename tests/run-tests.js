// tests/run-tests.js
// ---------------------------------------------------------------------------
// Automated test suite. Starts a fresh server on test ports, connects real TCP
// and WebSocket clients, and checks behaviour. Prints a test log.
//
//   npm test                 (local server, started automatically)
//   node tests/run-tests.js --host <ip> --tcp 5000 --web 8080
//                            (run against an already running server, e.g. the cloud one)
// ---------------------------------------------------------------------------

const net = require('net');
const { spawn } = require('child_process');
const path = require('path');
const WebSocket = require('ws');
const { LineFramer, encode } = require('../src/protocol');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : fallback;
}
const REMOTE = arg('host', null);
const HOST = REMOTE || '127.0.0.1';
const TCP_PORT = Number(arg('tcp', REMOTE ? 5000 : 5101));
const WEB_PORT = Number(arg('web', REMOTE ? 8080 : 8181));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Poll until at least `n` received messages match `pred`, or `ms` passes.
// Used instead of a fixed sleep so tests also work over a slow Internet path.
async function waitCount(client, pred, n, ms = 3000) {
  const end = Date.now() + ms;
  while (client.messages.filter(pred).length < n && Date.now() < end) await sleep(25);
  return client.messages.filter(pred);
}
const uniq = () => Math.random().toString(36).slice(2, 7);

// ---------------------------------------------------------------------------
// A tiny test client: connects, collects every message, lets us wait for one.
// ---------------------------------------------------------------------------
class TcpTestClient {
  constructor() {
    this.messages = [];
    this.waiters = [];
    this.closed = false;
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.socket = net.connect({ host: HOST, port: TCP_PORT }, resolve);
      this.socket.on('error', (e) => { this.error = e; reject(e); });
      const framer = new LineFramer();
      this.socket.on('data', (chunk) => {
        for (const line of framer.push(chunk)) this._got(JSON.parse(line));
      });
      this.socket.on('close', () => { this.closed = true; this._check(); });
    });
  }
  _got(m) { this.messages.push(m); this._check(); }
  _check() {
    this.waiters = this.waiters.filter((w) => {
      const found = this.messages.slice(w.from).find(w.pred);
      if (found) { w.resolve(found); return false; }
      if (w.allowClose && this.closed) { w.resolve('CLOSED'); return false; }
      return true;
    });
  }
  waitFor(pred, ms = 2000, { allowClose = false, from = 0 } = {}) {
    return new Promise((resolve, reject) => {
      const w = { pred, resolve, allowClose, from };
      this.waiters.push(w);
      this._check();
      setTimeout(() => reject(new Error('timeout waiting for message')), ms);
    });
  }
  sendRaw(s) { this.socket.write(s); }
  send(obj) { this.socket.write(encode(obj)); }
  async join(name) {
    const from = this.messages.length; // only look at replies to THIS join
    this.send({ type: 'join', username: name });
    return this.waitFor((m) => m.type === 'welcome' || m.type === 'error', 2000, { from });
  }
  has(pred) { return this.messages.some(pred); }
  end() { this.socket.end(); }
  reset() { this.socket.resetAndDestroy(); }
}

// ---------------------------------------------------------------------------
// Test runner
// ---------------------------------------------------------------------------
const results = [];
async function test(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`PASS  ${name}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, err: e.message });
    console.log(`FAIL  ${name}\n      ${e.message}`);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

async function main() {
  let server;
  if (!REMOTE) {
    server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
      env: { ...process.env, TCP_PORT, WEB_PORT, HOST: '127.0.0.1', HEARTBEAT_MS: 500 },
    });
    server.serverLog = '';
    server.stdout.on('data', (d) => (server.serverLog += d));
    await sleep(600);
  }
  console.log(`Testing server at ${HOST} (TCP ${TCP_PORT}, WebSocket ${WEB_PORT})\n`);

  // --- 1. Framing unit tests ----------------------------------------------
  await test('Framer: one message split across many reads is reassembled', async () => {
    const f = new LineFramer();
    const msg = encode({ type: 'chat', text: 'hello world' });
    let out = [];
    for (const ch of msg) out = out.concat(f.push(Buffer.from(ch)));
    assert(out.length === 1 && JSON.parse(out[0]).text === 'hello world', 'not reassembled');
  });

  await test('Framer: several messages in one read are separated', async () => {
    const f = new LineFramer();
    const out = f.push(Buffer.from(encode({ n: 1 }) + encode({ n: 2 }) + encode({ n: 3 })));
    assert(out.length === 3, `expected 3, got ${out.length}`);
  });

  await test('Framer: a multi-byte UTF-8 character split between reads survives', async () => {
    const f = new LineFramer();
    const bytes = Buffer.from(encode({ text: 'Ẹ káàbọ̀ 🎉' }));
    const cut = bytes.indexOf(0xf0) + 2; // cut in the middle of the emoji
    const a = f.push(bytes.subarray(0, cut));
    const b = f.push(bytes.subarray(cut));
    assert(a.length === 0 && JSON.parse(b[0]).text === 'Ẹ káàbọ̀ 🎉', 'character corrupted');
  });

  // --- 2. Framing over a real TCP connection -------------------------------
  await test('TCP: join message sent 1 byte at a time (split across many TCP segments)', async () => {
    const c = new TcpTestClient(); await c.connect();
    const name = 'split_' + uniq();
    const bytes = encode({ type: 'join', username: name });
    for (const ch of bytes) { c.sendRaw(ch); await sleep(5); }
    const w = await c.waitFor((m) => m.type === 'welcome');
    assert(w.username === name, 'did not join');
    c.end();
  });

  await test('TCP: join + 2 chats combined in ONE write are all processed in order', async () => {
    const c = new TcpTestClient(); await c.connect();
    const name = 'combo_' + uniq();
    c.sendRaw(encode({ type: 'join', username: name }) + encode({ type: 'chat', text: 'first' }) + encode({ type: 'chat', text: 'second' }));
    await c.waitFor((m) => m.type === 'chat' && m.text === 'second');
    const chats = c.messages.filter((m) => m.type === 'chat' && m.from === name).map((m) => m.text);
    assert(chats.join(',') === 'first,second', `got ${chats}`);
    c.end();
  });

  // --- 3. Validation and malformed input -----------------------------------
  await test('Malformed input is rejected with an error and the connection stays usable', async () => {
    const c = new TcpTestClient(); await c.connect();
    const bad = ['this is not json\n', '[1,2,3]\n', '{"no_type":true}\n', '{"type":"chat","text":"before join"}\n', '{"type":"teleport"}\n', '{"type": \n'];
    for (const b of bad) c.sendRaw(b);
    const errors = (await waitCount(c, (m) => m.type === 'error', bad.length)).map((m) => m.message);
    assert(errors.length === bad.length, `expected ${bad.length} errors, got ${errors.length}: ${errors}`);
    const w = await c.join('valid_' + uniq());
    assert(w.type === 'welcome', 'connection unusable after bad input');
    c.end();
  });

  await test('Username validation: invalid, reserved and duplicate names are refused', async () => {
    const a = new TcpTestClient(); await a.connect();
    const b = new TcpTestClient(); await b.connect();
    const name = 'dup_' + uniq();
    assert((await a.join(name)).type === 'welcome', 'first join failed');
    for (const bad of ['a', 'has space', 'x'.repeat(17), 'bot', name.toUpperCase()]) {
      b.messages = [];
      const r = await b.join(bad);
      assert(r.type === 'error', `"${bad}" was accepted`);
    }
    a.end(); b.end();
  });

  await test('Text validation: empty and over-long messages are refused', async () => {
    const c = new TcpTestClient(); await c.connect(); await c.join('txt_' + uniq());
    c.messages = [];
    c.send({ type: 'chat', text: '   ' });
    c.send({ type: 'chat', text: 'y'.repeat(501) });
    const errs = await waitCount(c, (m) => m.type === 'error', 2);
    assert(errs.length === 2, 'invalid text accepted');
    c.end();
  });

  await test('A line longer than 8 KB without a newline closes only that connection', async () => {
    const c = new TcpTestClient(); await c.connect();
    const other = new TcpTestClient(); await other.connect(); await other.join('ok_' + uniq());
    c.sendRaw('x'.repeat(9000));
    const r = await c.waitFor((m) => m.type === 'error', 2000, { allowClose: true });
    await sleep(200);
    assert(r === 'CLOSED' || /too long/.test(r.message), 'no error');
    assert(c.closed, 'flooding connection not closed');
    other.send({ type: 'ping', t: 1 });
    await other.waitFor((m) => m.type === 'pong');
    other.end();
  });

  // --- 4. Multiple users -----------------------------------------------------
  await test('Three simultaneous clients all receive each other\'s group messages', async () => {
    const tag = uniq();
    const [a, b, c] = [new TcpTestClient(), new TcpTestClient(), new TcpTestClient()];
    await Promise.all([a.connect(), b.connect(), c.connect()]);
    await a.join('A_' + tag); await b.join('B_' + tag); await c.join('C_' + tag);
    a.send({ type: 'chat', text: 'from A ' + tag });
    b.send({ type: 'chat', text: 'from B ' + tag });
    c.send({ type: 'chat', text: 'from C ' + tag });
    for (const cl of [a, b, c]) {
      for (const who of ['A', 'B', 'C']) {
        await cl.waitFor((m) => m.type === 'chat' && m.text === `from ${who} ${tag}`);
      }
    }
    a.end(); b.end(); c.end();
  });

  await test('Private message (dm) reaches only the target and the sender', async () => {
    const tag = uniq();
    const [a, b, c] = [new TcpTestClient(), new TcpTestClient(), new TcpTestClient()];
    await Promise.all([a.connect(), b.connect(), c.connect()]);
    await a.join('pa_' + tag); await b.join('pb_' + tag); await c.join('pc_' + tag);
    a.send({ type: 'dm', to: 'pb_' + tag, text: 'secret ' + tag });
    await b.waitFor((m) => m.type === 'dm' && m.text === 'secret ' + tag);
    await a.waitFor((m) => m.type === 'dm' && m.text === 'secret ' + tag);
    await sleep(200);
    assert(!c.has((m) => m.text === 'secret ' + tag), 'third user saw the private message');
    a.end(); b.end(); c.end();
  });

  await test('Reconnect: a client leaves and rejoins with the same name while others stay connected', async () => {
    const tag = uniq();
    const a = new TcpTestClient(); const b = new TcpTestClient(); let c = new TcpTestClient();
    await Promise.all([a.connect(), b.connect(), c.connect()]);
    await a.join('ra_' + tag); await b.join('rb_' + tag); await c.join('rc_' + tag);
    c.end(); // graceful FIN
    await a.waitFor((m) => m.type === 'system' && m.event === 'leave' && m.username === 'rc_' + tag);
    c = new TcpTestClient(); await c.connect();
    const w = await c.join('rc_' + tag);
    assert(w.type === 'welcome', 'name not freed after disconnect');
    await b.waitFor((m) => m.type === 'system' && m.event === 'join' && m.username === 'rc_' + tag);
    a.send({ type: 'chat', text: 'welcome back ' + tag });
    await c.waitFor((m) => m.text === 'welcome back ' + tag);
    a.end(); b.end(); c.end();
  });

  await test('Abrupt termination (TCP RST): server cleans up and notifies others', async () => {
    const tag = uniq();
    const a = new TcpTestClient(); const b = new TcpTestClient();
    await a.connect(); await b.connect();
    await a.join('ka_' + tag); await b.join('kb_' + tag);
    b.reset(); // RST, no FIN, no "leave" message
    await a.waitFor((m) => m.type === 'system' && m.event === 'leave' && m.username === 'kb_' + tag);
    a.send({ type: 'list' });
    const u = await a.waitFor((m) => m.type === 'users' && !m.users.includes('kb_' + tag));
    assert(u, 'user still listed');
    a.end();
  });

  // --- 5. WebSocket + TCP together ----------------------------------------
  await test('Browser (WebSocket) user and terminal (raw TCP) user chat with each other', async () => {
    const tag = uniq();
    const t = new TcpTestClient(); await t.connect(); await t.join('term_' + tag);
    const ws = new WebSocket(`ws://${HOST}:${WEB_PORT}`);
    const wsMsgs = [];
    ws.on('message', (d) => wsMsgs.push(JSON.parse(d)));
    await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
    ws.send(JSON.stringify({ type: 'join', username: 'web_' + tag }));
    await t.waitFor((m) => m.type === 'system' && m.username === 'web_' + tag);
    ws.send(JSON.stringify({ type: 'chat', text: 'hi from browser ' + tag }));
    await t.waitFor((m) => m.text === 'hi from browser ' + tag);
    t.send({ type: 'chat', text: 'hi from terminal ' + tag });
    for (let i = 0; i < 40 && !wsMsgs.some((m) => m.text === 'hi from terminal ' + tag); i++) await sleep(50);
    assert(wsMsgs.some((m) => m.text === 'hi from terminal ' + tag), 'browser did not get terminal message');
    ws.close(); t.end();
  });

  // Helper: open a WebSocket, collect its messages, wait until it is open.
  async function openWs(options) {
    const ws = new WebSocket(`ws://${HOST}:${WEB_PORT}`, options);
    ws.messages = [];
    ws.on('message', (d) => ws.messages.push(JSON.parse(d)));
    await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
    return ws;
  }
  async function wsWaitFor(ws, pred, ms = 3000) {
    const end = Date.now() + ms;
    while (!ws.messages.some(pred) && Date.now() < end) await sleep(25);
    return ws.messages.find(pred);
  }

  await test('Phone reconnect: same browser key takes over its dead connection; other keys are refused', async () => {
    const name = 'phone_' + uniq();
    const t = new TcpTestClient(); await t.connect(); await t.join('lap_' + uniq());
    const old = await openWs();
    old.send(JSON.stringify({ type: 'join', username: name, key: 'k1' }));
    assert(await wsWaitFor(old, (m) => m.type === 'welcome'), 'first join failed');

    // A stranger with a different key cannot steal the name.
    const stranger = await openWs();
    stranger.send(JSON.stringify({ type: 'join', username: name, key: 'other' }));
    assert(await wsWaitFor(stranger, (m) => m.type === 'error' && /taken/.test(m.message)), 'stranger was not refused');

    // The same browser (same key) reconnects while the old socket is still "open".
    const fresh = await openWs();
    fresh.send(JSON.stringify({ type: 'join', username: name, key: 'k1' }));
    assert(await wsWaitFor(fresh, (m) => m.type === 'welcome'), 'rejoin with same key failed');

    // Messages now flow both ways on the new connection.
    fresh.send(JSON.stringify({ type: 'chat', text: 'back again' }));
    await t.waitFor((m) => m.type === 'chat' && m.text === 'back again');
    t.send({ type: 'chat', text: 'welcome back' });
    assert(await wsWaitFor(fresh, (m) => m.text === 'welcome back'), 'reconnected browser did not get message');
    assert(!t.has((m) => m.type === 'system' && m.event === 'leave' && m.username === name), 'should not announce a leave');
    old.close(); stranger.close(); fresh.close(); t.end();
  });

  if (!REMOTE) await test('Heartbeat: a browser that stops answering pings is removed (no ghost users)', async () => {
    const name = 'ghost_' + uniq();
    const t = new TcpTestClient(); await t.connect(); await t.join('watch_' + uniq());
    // autoPong:false = behave like a phone whose network silently died.
    const ws = await openWs({ autoPong: false });
    ws.send(JSON.stringify({ type: 'join', username: name }));
    await wsWaitFor(ws, (m) => m.type === 'welcome');
    await t.waitFor((m) => m.type === 'system' && m.event === 'leave' && m.username === name, 3000);
    t.end();
  });

  // --- 6. Voice call signaling -------------------------------------------
  await test('Voice call: setup messages are forwarded only to the called browser', async () => {
    const tag = uniq();
    const [a, b, c] = [await openWs(), await openWs(), await openWs()];
    a.send(JSON.stringify({ type: 'join', username: 'ca_' + tag }));
    b.send(JSON.stringify({ type: 'join', username: 'cb_' + tag }));
    c.send(JSON.stringify({ type: 'join', username: 'cc_' + tag }));
    for (const ws of [a, b, c]) assert(await wsWaitFor(ws, (m) => m.type === 'welcome'), 'join failed');

    a.send(JSON.stringify({ type: 'call', to: 'cb_' + tag, action: 'offer', data: { sdp: 'fake-offer' } }));
    const offer = await wsWaitFor(b, (m) => m.type === 'call' && m.action === 'offer');
    assert(offer && offer.from === 'ca_' + tag && offer.data.sdp === 'fake-offer', 'offer not forwarded');

    b.send(JSON.stringify({ type: 'call', to: 'ca_' + tag, action: 'answer', data: { sdp: 'fake-answer' } }));
    assert(await wsWaitFor(a, (m) => m.type === 'call' && m.action === 'answer'), 'answer not forwarded');

    a.send(JSON.stringify({ type: 'call', to: 'cb_' + tag, action: 'end' }));
    assert(await wsWaitFor(b, (m) => m.type === 'call' && m.action === 'end'), 'end not forwarded');
    await sleep(200);
    assert(!c.messages.some((m) => m.type === 'call'), 'a third user saw call messages');
    a.close(); b.close(); c.close();
  });

  await test('Voice call: terminal users, unknown users and bad actions are refused', async () => {
    const tag = uniq();
    const t = new TcpTestClient(); await t.connect(); await t.join('ct_' + tag);
    const ws = await openWs();
    ws.send(JSON.stringify({ type: 'join', username: 'cw_' + tag }));
    await wsWaitFor(ws, (m) => m.type === 'welcome');

    ws.send(JSON.stringify({ type: 'call', to: 'ct_' + tag, action: 'offer', data: {} }));
    assert(await wsWaitFor(ws, (m) => m.type === 'error' && /terminal/.test(m.message)), 'call to terminal user not refused');
    ws.send(JSON.stringify({ type: 'call', to: 'nobody_' + tag, action: 'offer', data: {} }));
    assert(await wsWaitFor(ws, (m) => m.type === 'error' && /No user/.test(m.message)), 'call to unknown user not refused');
    ws.send(JSON.stringify({ type: 'call', to: 'ct_' + tag, action: 'explode' }));
    assert(await wsWaitFor(ws, (m) => m.type === 'error' && /Unknown call action/.test(m.message)), 'bad action not refused');
    await sleep(200);
    assert(!t.has((m) => m.type === 'call'), 'terminal user received a call message');
    ws.close(); t.end();
  });

  await test('Chatbot answers @bot commands', async () => {
    const c = new TcpTestClient(); await c.connect(); await c.join('botq_' + uniq());
    c.send({ type: 'chat', text: '@bot echo ping-pong' });
    await c.waitFor((m) => m.type === 'chat' && m.from === 'bot' && m.text === 'ping-pong');
    c.end();
  });

  await test('HTTP page is served on the web port', async () => {
    const res = await fetch(`http://${HOST}:${WEB_PORT}/`);
    const body = await res.text();
    assert(res.status === 200 && body.includes('WebSocket'), 'page not served');
  });

  await sleep(300);
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} tests passed`);

  if (server) {
    console.log('\n----- server log during tests -----\n' + server.serverLog.trim());
    server.kill('SIGTERM');
  }
  process.exit(passed === results.length ? 0 : 1);
}

main();
