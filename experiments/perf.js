// experiments/perf.js
// ---------------------------------------------------------------------------
// Experiment 4: latency (round-trip time) and throughput.
//
// RTT to the chat server (uses the chat protocol's ping/pong):
//   node experiments/perf.js rtt --host <server> --port 5000 --count 50
//
// Throughput (bulk data over one TCP connection):
//   node experiments/perf.js sink --port 6003 [--pause-ms 3000]
//   node experiments/perf.js bulk --host <sink> --port 6003 --mb 50
//
//   --pause-ms makes the receiver STOP READING for a while. Its receive
//   buffer fills, the advertised TCP window shrinks to zero, and the sender
//   is forced to wait: that is TCP flow control, visible in Wireshark as
//   "TCP ZeroWindow" / "TCP Window Full".
// ---------------------------------------------------------------------------

const net = require('net');
const { LineFramer, encode } = require('../src/protocol');

const role = process.argv[2];
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i !== -1 ? process.argv[i + 1] : d; };
const HOST = arg('host', '127.0.0.1');
const PORT = Number(arg('port', role === 'rtt' ? 5000 : 6003));

if (role === 'rtt') {
  // Send a ping, wait for the pong, measure the time, repeat.
  const COUNT = Number(arg('count', 50));
  const sock = net.connect({ host: HOST, port: PORT });
  sock.setNoDelay(true);
  const f = new LineFramer();
  const rtts = [];
  let sentAt = 0n; // high-resolution time of the last ping

  const next = () => {
    if (rtts.length >= COUNT) {
      rtts.sort((a, b) => a - b);
      const avg = rtts.reduce((a, b) => a + b, 0) / rtts.length;
      console.log(JSON.stringify({ test: 'rtt', label: arg('label', 'run'), samples: rtts.length,
        minMs: +rtts[0].toFixed(3), avgMs: +avg.toFixed(3),
        p95Ms: +rtts[Math.floor(0.95 * rtts.length)].toFixed(3), maxMs: +rtts[rtts.length - 1].toFixed(3) }));
      return sock.end();
    }
    sentAt = process.hrtime.bigint();
    sock.write(encode({ type: 'ping', t: Date.now() }));
  };

  sock.on('connect', next);
  sock.on('data', (c) => {
    for (const line of f.push(c)) {
      if (JSON.parse(line).type !== 'pong') continue;
      rtts.push(Number(process.hrtime.bigint() - sentAt) / 1e6); // nanoseconds -> ms
      setTimeout(next, 20);
    }
  });
} else if (role === 'sink') {
  const PAUSE = Number(arg('pause-ms', 0));
  net.createServer((sock) => {
    let bytes = 0;
    const t0 = Date.now();
    if (PAUSE) {
      // Stop reading: data piles up in the kernel receive buffer -> window shrinks.
      sock.pause();
      console.log(`[sink] not reading for ${PAUSE} ms (receiver is "slow")`);
      setTimeout(() => { console.log('[sink] reading again'); sock.resume(); }, PAUSE);
    }
    sock.on('data', (c) => { bytes += c.length; });
    sock.on('end', () => {
      const secs = (Date.now() - t0) / 1000;
      console.log(JSON.stringify({ test: 'throughput', label: arg('label', 'run'), bytes, seconds: secs, MBps: +(bytes / 1e6 / secs).toFixed(2), Mbps: +((bytes * 8) / 1e6 / secs).toFixed(2) }));
      process.exit(0);
    });
  }).listen(PORT, '0.0.0.0', () => console.log(`[sink] listening on ${PORT}`));
} else if (role === 'bulk') {
  const MB = Number(arg('mb', 50));
  const chunk = Buffer.alloc(64 * 1024, 'x');
  const total = MB * 1024 * 1024;
  const sock = net.connect({ host: HOST, port: PORT }, () => {
    let sent = 0;
    const t0 = Date.now();
    const pump = () => {
      // write() returns false when the local send buffer is full. That is
      // back-pressure: we wait for 'drain' instead of piling up memory.
      while (sent < total) {
        sent += chunk.length;
        if (!sock.write(chunk)) return sock.once('drain', pump);
      }
      sock.end(() => console.log(`[bulk] sent ${MB} MB in ${(Date.now() - t0) / 1000}s`));
    };
    pump();
  });
} else {
  console.log('usage: node experiments/perf.js rtt|sink|bulk [options]');
}
