// experiments/scripted-client.js
// A non-interactive chat client used for the packet-capture experiments.
//
//   node experiments/scripted-client.js --host 127.0.0.1 --port 5000 \
//        --name alice --messages 5 --interval 100 --close fin
//
//   --close fin   graceful close: socket.end()  -> TCP FIN
//   --close rst   abrupt close:   socket.resetAndDestroy() -> TCP RST
//                 (what the server sees when a client crashes or is killed hard)

const net = require('net');
const { LineFramer, encode } = require('../src/protocol');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i !== -1 ? process.argv[i + 1] : d; };
const HOST = arg('host', '127.0.0.1');
const PORT = Number(arg('port', 5000));
const NAME = arg('name', 'tester' + Math.floor(Math.random() * 1000));
const COUNT = Number(arg('messages', 3));
const INTERVAL = Number(arg('interval', 100));
const CLOSE = arg('close', 'fin');

const socket = net.connect({ host: HOST, port: PORT }, async () => {
  console.log(`connected local ${socket.localAddress}:${socket.localPort} -> ${socket.remoteAddress}:${socket.remotePort}`);
  socket.write(encode({ type: 'join', username: NAME }));
  for (let i = 1; i <= COUNT; i++) {
    await new Promise((r) => setTimeout(r, INTERVAL));
    socket.write(encode({ type: 'chat', text: `message ${i} of ${COUNT}` }));
  }
  await new Promise((r) => setTimeout(r, 500));
  if (CLOSE === 'rst') {
    console.log('closing with RST');
    socket.resetAndDestroy();
  } else {
    console.log('closing with FIN');
    socket.end();
  }
});
socket.setNoDelay(true);
const framer = new LineFramer();
let received = 0;
socket.on('data', (c) => { received += framer.push(c).length; });
socket.on('close', () => { console.log(`closed. messages received from server: ${received}`); });
socket.on('error', (e) => console.log('error', e.code));
