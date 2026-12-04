// server.js
// ---------------------------------------------------------------------------
// One Node.js process, two listening TCP ports, one chat room:
//
//   TCP_PORT  (default 5000)  raw TCP sockets, newline-delimited JSON.
//                             Used by the terminal client (src/client.js).
//                             This is the "core TCP socket programming" part.
//
//   WEB_PORT  (default 8080)  HTTP + WebSocket. Serves the browser page
//                             (public/index.html), then upgrades the same TCP
//                             connection to a WebSocket for chat.
//
// Both ports are TCP. The difference: on port 5000 WE do the message framing
// (see protocol.js); on port 8080 the WebSocket protocol does the framing for us.
//
// Voice calls: the server only forwards the call SETUP messages (over TCP).
// The audio itself goes directly between the two browsers over UDP (WebRTC),
// so this server never opens a UDP port. See room.js handleCall().
//
// Run:  node src/server.js        (settings come from environment variables)
// ---------------------------------------------------------------------------

const net = require('net');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const { LineFramer, encode, decode } = require('./protocol');
const { ChatRoom } = require('./room');
const log = require('./logger');

// Configuration comes from environment variables, never hard-coded secrets.
const HOST = process.env.HOST || '0.0.0.0';          // 0.0.0.0 = listen on every network interface
const TCP_PORT = Number(process.env.TCP_PORT || 5000);
const WEB_PORT = Number(process.env.WEB_PORT || 8080);
const IDLE_TIMEOUT_MS = Number(process.env.IDLE_TIMEOUT_MS || 10 * 60 * 1000); // 10 min

const room = new ChatRoom();
let nextId = 1;

// ===========================================================================
// PART 1 - RAW TCP SERVER (port 5000)
// ===========================================================================
// net.createServer() creates a LISTENING socket. Each time a client finishes
// the 3-way handshake (SYN, SYN-ACK, ACK) the operating system hands Node a
// NEW connected socket, and our callback runs with it.
//
// A TCP connection is identified by 4 values:
//   (client IP, client port, server IP, server port)
// Every client connects to the same server port (5000), but each has its own
// client IP/port pair, so each gets its own socket.
const tcpServer = net.createServer((socket) => {
  const client = {
    id: nextId++,
    transport: 'tcp',
    remote: `${socket.remoteAddress}:${socket.remotePort}`,
    username: null,
    send(obj) {
      // write() hands bytes to the OS's TCP send buffer. TCP then takes care
      // of segmenting, sequence numbers, ACKs and retransmission.
      if (!socket.destroyed && socket.writable) socket.write(encode(obj));
    },
    close() {
      socket.end(); // sends our FIN: a graceful close
    },
  };
  room.addClient(client);

  // Disable Nagle's algorithm so small chat messages go out immediately
  // instead of waiting to be bundled with later data.
  socket.setNoDelay(true);
  // TCP keep-alive: if the connection is silent, the OS sends small probe
  // packets. If the other computer is gone (e.g. its Wi-Fi died) the probes
  // fail and we eventually get an error instead of holding a dead connection forever.
  socket.setKeepAlive(true, 30_000);
  // Application-level idle timeout as a second safety net.
  socket.setTimeout(IDLE_TIMEOUT_MS);

  const framer = new LineFramer();

  // 'data' fires whenever SOME bytes arrive. That might be half a message,
  // exactly one, or several. The framer sorts that out.
  socket.on('data', (chunk) => {
    let lines;
    try {
      lines = framer.push(chunk);
    } catch (err) {
      room.sendError(client, 'Message too long (no newline found) - closing connection');
      return socket.end();
    }
    for (const line of lines) {
      const result = decode(line);
      if (!result.ok) {
        room.sendError(client, result.error); // bad input: reply with an error, keep the server alive
        continue;
      }
      room.handleMessage(client, result.msg);
    }
  });

  // 'end' = the client sent a FIN: "I have nothing more to send".
  // This is a GRACEFUL close (e.g. the user typed /quit).
  socket.on('end', () => {
    log.info(`FIN        #${client.id} ${client.remote} closed its side gracefully`);
    socket.end(); // send our own FIN back to finish the 4-way close
  });

  socket.on('timeout', () => {
    log.warn(`TIMEOUT    #${client.id} ${client.remote} idle too long`);
    socket.destroy();
  });

  // 'error' = something went wrong, most often ECONNRESET: the peer sent an
  // RST because its process was killed or crashed. No FIN was sent.
  socket.on('error', (err) => {
    log.warn(`SOCKET-ERR #${client.id} ${client.remote} ${err.code || err.message}`);
  });

  // 'close' ALWAYS fires last, however the connection ended. It is the one
  // place we clean up, so nobody is left in the user list.
  socket.on('close', (hadError) => {
    room.removeClient(client, hadError ? 'error/reset' : 'closed');
  });
});

tcpServer.on('error', (err) => {
  log.error(`TCP server error: ${err.message}`);
  process.exit(1);
});

// ===========================================================================
// PART 2 - HTTP + WEBSOCKET SERVER (port 8080)
// ===========================================================================
// Browsers cannot open raw TCP sockets, so the browser page uses a WebSocket.
// A WebSocket starts as a normal HTTP request over a TCP connection
// ("GET / ... Upgrade: websocket"). The server answers "101 Switching
// Protocols" and from then on the SAME TCP connection carries WebSocket
// frames in both directions.
const publicDir = path.join(__dirname, '..', 'public');

const httpServer = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, users: room.usernames().length }));
  }
  if (req.url === '/' || req.url === '/index.html') {
    return fs.readFile(path.join(publicDir, 'index.html'), (err, data) => {
      if (err) { res.writeHead(500); return res.end('Server error'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

const wss = new WebSocketServer({ server: httpServer, maxPayload: 16 * 1024 }); // 16 KB: room for voice-call setup messages

wss.on('connection', (ws, req) => {
  const sock = req.socket; // the underlying TCP socket
  sock.setNoDelay(true);
  sock.setKeepAlive(true, 30_000);

  const client = {
    id: nextId++,
    transport: 'websocket',
    remote: `${sock.remoteAddress}:${sock.remotePort}`,
    username: null,
    send(obj) {
      // No "\n" needed: each ws.send() becomes one WebSocket message.
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
    },
    close() {
      ws.close(1000, 'bye'); // WebSocket close handshake, then TCP FIN
    },
  };
  room.addClient(client);

  // Heartbeat (see the timer below): every pong reply proves the browser is still there.
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data) => {
    const result = decode(data.toString());
    if (!result.ok) return room.sendError(client, result.error);
    room.handleMessage(client, result.msg);
  });

  ws.on('error', (err) => log.warn(`WS-ERR     #${client.id} ${client.remote} ${err.code || err.message}`));

  ws.on('close', (code) => {
    // 1000/1001 = normal close; 1006 = connection dropped without a close frame
    room.removeClient(client, `websocket-close-${code}`);
  });
});

// HEARTBEAT for browser connections.
// Phones are the problem here: when the screen locks or the phone switches
// between Wi-Fi and mobile data, the connection can die WITHOUT a FIN or RST
// reaching us. Also, routers and mobile networks silently drop connections
// that carry no traffic for a while. Without a heartbeat the server keeps a
// "ghost" user online forever and messages to it go nowhere.
//
// Every 20 seconds we send each browser a WebSocket "ping" frame. Browsers
// answer with a "pong" frame automatically (no page code needed).
//   - The traffic keeps routers from treating the connection as idle.
//   - If there was no pong since the last ping, the browser is gone, so we
//     terminate() the connection. That fires 'close', which removes the user.
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_MS || 20 * 1000);
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_MS);
wss.on('close', () => clearInterval(heartbeat));

// ===========================================================================
// START + GRACEFUL SHUTDOWN
// ===========================================================================
tcpServer.listen(TCP_PORT, HOST, () => log.info(`TCP chat server listening on ${HOST}:${TCP_PORT}`));
httpServer.listen(WEB_PORT, HOST, () => log.info(`HTTP/WebSocket server listening on ${HOST}:${WEB_PORT}`));

function shutdown(signal) {
  log.info(`${signal} received - notifying clients and shutting down`);
  for (const c of room.clients.values()) {
    c.send({ type: 'system', event: 'shutdown', text: 'Server is shutting down' });
    c.close();
  }
  clearInterval(heartbeat);
  tcpServer.close();
  httpServer.close();
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = { tcpServer, httpServer, room };
