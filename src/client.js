// client.js - terminal chat client over a RAW TCP socket.
// ---------------------------------------------------------------------------
// Usage:
//   node src/client.js --host <server-ip> --port 5000 --name ada
//
// Commands once connected:
//   just type text      -> group message to everyone
//   /msg <user> <text>  -> private (one-to-one) message
//   /users              -> list who is online
//   /ping               -> measure round-trip time to the server
//   /quit               -> leave politely (sends FIN)
//   /crash              -> abrupt disconnect (sends RST) - for Experiment 3
//   @bot help           -> ask the chatbot
// ---------------------------------------------------------------------------

const net = require('net');
const readline = require('readline');
const { LineFramer, encode, decode } = require('./protocol');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const HOST = arg('host', process.env.CHAT_HOST || '127.0.0.1');
const PORT = Number(arg('port', process.env.CHAT_PORT || 5000));
const NAME = arg('name', null);

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function print(line) {
  // Print without breaking the line the user is typing.
  readline.clearLine(process.stdout, 0);
  readline.cursorTo(process.stdout, 0);
  console.log(line);
  rl.prompt(true);
}

function time(ts) {
  return new Date(ts || Date.now()).toLocaleTimeString();
}

function start(username) {
  // net.connect() makes the OS send a SYN to HOST:PORT. The OS picks a free
  // temporary ("ephemeral") port on our side for this connection.
  const socket = net.connect({ host: HOST, port: PORT });
  socket.setNoDelay(true);
  const framer = new LineFramer();

  socket.on('connect', () => {
    print(`Connected: local ${socket.localAddress}:${socket.localPort}  ->  server ${socket.remoteAddress}:${socket.remotePort}`);
    socket.write(encode({ type: 'join', username }));
  });

  socket.on('data', (chunk) => {
    for (const line of framer.push(chunk)) {
      const r = decode(line);
      if (!r.ok) continue;
      show(r.msg);
    }
  });

  function show(m) {
    switch (m.type) {
      case 'welcome': print(`*** Joined as ${m.username}. Online: ${m.users.join(', ')}. ${m.text}`); break;
      case 'chat':    print(`[${time(m.ts)}] ${m.from}: ${m.text}`); break;
      case 'dm':      print(`[${time(m.ts)}] (private) ${m.from} -> ${m.to}: ${m.text}`); break;
      case 'system':  print(`*** ${m.text}`); break;
      case 'users':   print(`*** Online: ${m.users.join(', ')}`); break;
      case 'error':   print(`!!! ${m.message}`); break;
      case 'pong':    print(`*** Round-trip time: ${Date.now() - m.t} ms`); break;
      default:        print(JSON.stringify(m));
    }
  }

  socket.on('end', () => print('*** Server closed the connection (FIN received).'));
  socket.on('error', (err) => print(`!!! Connection error: ${err.code || err.message}`));
  socket.on('close', () => {
    print('*** Disconnected.');
    process.exit(0);
  });

  rl.setPrompt('> ');
  rl.prompt();
  rl.on('line', (input) => {
    const text = input.trim();
    if (!text) return rl.prompt();
    if (text === '/quit') {
      socket.write(encode({ type: 'leave' }));
      return;
    }
    if (text === '/crash') {
      // Simulate an ABRUPT termination for Experiment 3: close the socket by
      // sending a TCP RST instead of the polite FIN.
      print('*** Sending RST (abrupt disconnect)...');
      socket.resetAndDestroy();
      return;
    }
    if (text === '/users') socket.write(encode({ type: 'list' }));
    else if (text === '/ping') socket.write(encode({ type: 'ping', t: Date.now() }));
    else if (text.startsWith('/msg ')) {
      const [, to, ...rest] = text.split(' ');
      socket.write(encode({ type: 'dm', to, text: rest.join(' ') }));
    } else socket.write(encode({ type: 'chat', text }));
    rl.prompt();
  });
  // Ctrl+C or end of input: close politely with a FIN.
  rl.on('SIGINT', () => socket.end());
  rl.on('close', () => socket.end());
}

if (NAME) start(NAME);
else rl.question('Choose a username: ', (n) => start(n.trim()));
