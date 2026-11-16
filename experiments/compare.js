// experiments/compare.js
// ---------------------------------------------------------------------------
// TCP vs UDP comparison (separate from the chat app, as the brief requires).
// Sends N numbered messages and records: how many arrived, in what order,
// duplicates, and one-way latency.
//
// Two roles. Start the receiver first, then the sender:
//   node experiments/compare.js receiver --proto udp --port 6001
//   node experiments/compare.js sender   --proto udp --host 127.0.0.1 --port 6001 --count 100
//   (same with --proto tcp --port 6002)
//
// Or run both on one machine in one go:
//   node experiments/compare.js local --proto udp --count 100 --label baseline
//
// Latency uses the sender's timestamp, so it is only meaningful when sender
// and receiver run on the SAME machine (same clock).
// ---------------------------------------------------------------------------

const net = require('net');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const { LineFramer, encode } = require('../src/protocol');

const role = process.argv[2];
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i !== -1 ? process.argv[i + 1] : d; };
const PROTO = arg('proto', 'udp');
const HOST = arg('host', '127.0.0.1');
const PORT = Number(arg('port', PROTO === 'udp' ? 6001 : 6002));
const COUNT = Number(arg('count', 100));
const INTERVAL = Number(arg('interval', 10)); // ms between messages
const IDLE_MS = Number(arg('idle', 3000));    // receiver stops after this much silence
const LABEL = arg('label', 'run');

// ----------------------------- receiver -----------------------------------
function receiver(onDone) {
  const arrivals = []; // { seq, latency }
  let idleTimer;
  let server;
  const finish = () => {
    clearTimeout(idleTimer);
    const summary = summarize(arrivals);
    if (server) server.close();
    onDone(summary);
  };
  const bump = () => { clearTimeout(idleTimer); idleTimer = setTimeout(finish, IDLE_MS); };
  const record = (m) => { arrivals.push({ seq: m.seq, latency: Date.now() - m.sent }); bump(); };

  if (PROTO === 'udp') {
    // UDP: no connection. Each datagram arrives whole or not at all.
    server = dgram.createSocket('udp4');
    server.on('message', (buf) => record(JSON.parse(buf.toString())));
    server.bind(PORT, '0.0.0.0', () => console.log(`[receiver] UDP listening on ${PORT}`));
  } else {
    // TCP: one connection, a byte stream, so we need framing (newline JSON).
    server = net.createServer((sock) => {
      const f = new LineFramer();
      sock.on('data', (c) => f.push(c).forEach((l) => record(JSON.parse(l))));
      sock.on('end', () => setTimeout(finish, 100));
      sock.on('error', () => {});
    });
    server.listen(PORT, '0.0.0.0', () => console.log(`[receiver] TCP listening on ${PORT}`));
  }
  return { start: bump };
}

function summarize(arrivals) {
  const seqs = arrivals.map((a) => a.seq);
  const unique = new Set(seqs);
  const missing = [];
  for (let i = 1; i <= COUNT; i++) if (!unique.has(i)) missing.push(i);
  let outOfOrder = 0, maxSeen = 0;
  for (const s of seqs) { if (s < maxSeen) outOfOrder++; maxSeen = Math.max(maxSeen, s); }
  const lat = arrivals.map((a) => a.latency).sort((a, b) => a - b);
  const pct = (p) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : null);
  return {
    label: LABEL,
    protocol: PROTO.toUpperCase(),
    sent: COUNT,
    received: arrivals.length,
    unique: unique.size,
    duplicates: arrivals.length - unique.size,
    lost: missing.length,
    missing,
    outOfOrder,
    latencyMs: {
      min: lat[0] ?? null,
      avg: lat.length ? +(lat.reduce((a, b) => a + b, 0) / lat.length).toFixed(2) : null,
      p95: pct(0.95),
      max: lat[lat.length - 1] ?? null,
    },
  };
}

// ------------------------------ sender ------------------------------------
async function sender() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  if (PROTO === 'udp') {
    const sock = dgram.createSocket('udp4');
    for (let seq = 1; seq <= COUNT; seq++) {
      sock.send(JSON.stringify({ seq, sent: Date.now() }), PORT, HOST);
      await wait(INTERVAL);
    }
    await wait(100);
    sock.close();
  } else {
    const sock = net.connect({ host: HOST, port: PORT });
    sock.setNoDelay(true);
    await new Promise((r) => sock.on('connect', r));
    for (let seq = 1; seq <= COUNT; seq++) {
      sock.write(encode({ seq, sent: Date.now() }));
      await wait(INTERVAL);
    }
    sock.end();
  }
  console.log(`[sender] sent ${COUNT} ${PROTO.toUpperCase()} messages to ${HOST}:${PORT}`);
}

function report(summary) {
  console.log(JSON.stringify(summary, null, 2));
  const out = arg('out', null);
  if (out) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.appendFileSync(out, JSON.stringify(summary) + '\n');
  }
}

if (role === 'receiver') {
  const r = receiver((s) => { report(s); process.exit(0); });
  if (PROTO === 'udp') r.start();
} else if (role === 'sender') {
  sender();
} else if (role === 'local') {
  const r = receiver((s) => { report(s); process.exit(0); });
  setTimeout(() => { r.start(); sender(); }, 300);
} else {
  console.log('usage: node experiments/compare.js receiver|sender|local --proto udp|tcp [--host H] [--port P] [--count 100] [--label name] [--out file.jsonl]');
}
