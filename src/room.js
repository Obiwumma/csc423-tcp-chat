// room.js
// ---------------------------------------------------------------------------
// The chat room: who is online, and what to do with each message.
//
// This file does NOT know about TCP or WebSockets. Every connected user is a
// plain "client" object that server.js creates:
//
//     client.id         a unique number
//     client.transport  'tcp' or 'websocket'
//     client.remote     "ip:port" of the other end of the socket
//     client.username   null until they join
//     client.send(obj)  send one message object to this user
//     client.close()    end the connection
//
// Because both kinds of client look the same here, a terminal user (raw TCP)
// and a browser user (WebSocket) are in the SAME room and can chat together.
// ---------------------------------------------------------------------------

const { validateUsername, validateText } = require('./protocol');
const { handleBotCommand } = require('./bot');
const log = require('./logger');

class ChatRoom {
  constructor() {
    this.clients = new Map(); // id -> client (every open connection)
  }

  // ---- connecting and disconnecting ----------------------------------------

  addClient(client) {
    this.clients.set(client.id, client);
    log.info(`CONNECT    #${client.id} ${client.transport} from ${client.remote} (open connections: ${this.clients.size})`);
  }

  // Called once when a connection is finished, whether the user left politely
  // (FIN), vanished (RST), or stopped answering heartbeats.
  removeClient(client, reason) {
    if (!this.clients.has(client.id)) return; // already removed
    this.clients.delete(client.id);
    log.info(`DISCONNECT #${client.id} ${client.username || '(not joined)'} ${client.remote} reason=${reason} (open connections: ${this.clients.size})`);

    if (client.username) {
      this.broadcast(systemMessage('leave', client.username, `${client.username} left the chat`));
      this.broadcastUserList();
    }
  }

  // ---- helpers -------------------------------------------------------------

  // A sorted list of the names of everyone who has joined.
  usernames() {
    const names = [];
    for (const c of this.clients.values()) {
      if (c.username) names.push(c.username);
    }
    return names.sort();
  }

  // Find a joined user by name (not case sensitive). Returns null if not found.
  findByName(name) {
    const wanted = String(name).toLowerCase();
    for (const c of this.clients.values()) {
      if (c.username && c.username.toLowerCase() === wanted) return c;
    }
    return null;
  }

  // Send a message to every user who has joined, except `skip` (if given).
  broadcast(obj, skip = null) {
    for (const c of this.clients.values()) {
      if (c.username && c !== skip) c.send(obj);
    }
  }

  broadcastUserList() {
    this.broadcast({ type: 'users', users: this.usernames() });
  }

  sendError(client, message) {
    log.warn(`ERROR      #${client.id} ${client.remote}: ${message}`);
    client.send({ type: 'error', message });
  }

  // ---- handling one message ------------------------------------------------

  // `msg` is already parsed from JSON and has a string `type`.
  handleMessage(client, msg) {
    // Before joining, a user may only "join" or "ping".
    if (!client.username && msg.type !== 'join' && msg.type !== 'ping') {
      return this.sendError(client, 'You must join with a username first');
    }

    if (msg.type === 'join') return this.handleJoin(client, msg);
    if (msg.type === 'chat') return this.handleChat(client, msg);
    if (msg.type === 'dm') return this.handleDirectMessage(client, msg);
    if (msg.type === 'call') return this.handleCall(client, msg);

    if (msg.type === 'list') {
      return client.send({ type: 'users', users: this.usernames() });
    }
    if (msg.type === 'ping') {
      // Send the client's own timestamp back so it can work out round-trip time.
      return client.send({ type: 'pong', t: msg.t, serverTime: Date.now() });
    }
    if (msg.type === 'leave') {
      // Polite goodbye. Closing the socket makes server.js call removeClient().
      client.send({ type: 'system', event: 'bye', text: 'Goodbye!' });
      return client.close();
    }

    this.sendError(client, `Unknown message type "${msg.type}"`);
  }

  handleJoin(client, msg) {
    if (client.username) return this.sendError(client, 'You have already joined');

    const problem = validateUsername(msg.username);
    if (problem) return this.sendError(client, problem);

    const oldClient = this.findByName(msg.username);
    if (oldClient) {
      // Is this the SAME browser coming back after its connection dropped?
      // (Phones do this a lot: the screen locks or the network changes.)
      // The browser proves it by sending the same secret `key` it used before.
      const sameBrowser = msg.key && oldClient.key === msg.key;
      if (!sameBrowser) return this.sendError(client, 'Username already taken');

      // Throw away the old, dead connection quietly (no "left the chat" message).
      log.info(`REJOIN     ${msg.username}: replacing old connection #${oldClient.id} with #${client.id}`);
      oldClient.username = null;
      this.clients.delete(oldClient.id);
      oldClient.close();
      client.username = msg.username;
      client.key = msg.key;
      client.send({ type: 'welcome', username: client.username, users: this.usernames(), text: 'Reconnected.' });
      return;
    }

    client.username = msg.username;
    client.key = msg.key || null;
    log.info(`JOIN       #${client.id} ${client.username} via ${client.transport} ${client.remote}`);

    client.send({ type: 'welcome', username: client.username, users: this.usernames(), text: 'Welcome! Type @bot help for commands.' });
    this.broadcast(systemMessage('join', client.username, `${client.username} joined the chat`), client);
    this.broadcastUserList();
  }

  handleChat(client, msg) {
    const problem = validateText(msg.text);
    if (problem) return this.sendError(client, problem);

    const text = msg.text.trim();
    // Group chat: everyone, including the sender, gets the message.
    this.broadcast({ type: 'chat', from: client.username, text, ts: Date.now() });

    // The bot answers messages that start with "@bot".
    const reply = handleBotCommand(text, this);
    if (reply) this.broadcast({ type: 'chat', from: 'bot', text: reply, ts: Date.now() });
  }

  handleDirectMessage(client, msg) {
    // One-to-one (private) message.
    const problem = validateText(msg.text);
    if (problem) return this.sendError(client, problem);

    const target = this.findByName(msg.to);
    if (!target) return this.sendError(client, `No user named "${msg.to}" is online`);

    const out = { type: 'dm', from: client.username, to: target.username, text: msg.text.trim(), ts: Date.now() };
    target.send(out);
    if (target !== client) client.send(out); // the sender sees a copy too
  }

  // ---- voice calls ---------------------------------------------------------
  // The voice itself does NOT go through this server. Two browsers send their
  // audio straight to each other with WebRTC, over UDP. The server's only job
  // is "signaling": passing a few small setup messages between the two
  // browsers so they can find each other. We just forward them.
  //
  //   {"type":"call","to":"tobi","action":"offer","data":{...}}
  //
  // action: offer | answer | ice | reject | busy | end
  handleCall(client, msg) {
    if (!CALL_ACTIONS.has(msg.action)) return this.sendError(client, 'Unknown call action');

    const target = this.findByName(msg.to);
    if (!target) return this.sendError(client, `No user named "${msg.to}" is online`);
    if (target === client) return this.sendError(client, 'You cannot call yourself');
    if (target.transport !== 'websocket') {
      // The terminal client cannot play audio.
      return this.sendError(client, `${target.username} uses the terminal client and cannot take voice calls`);
    }

    if (msg.action === 'offer') log.info(`CALL       ${client.username} -> ${target.username}`);
    if (msg.action === 'end') log.info(`CALL-END   ${client.username} -> ${target.username}`);

    target.send({ type: 'call', from: client.username, action: msg.action, data: msg.data || null });
  }
}

const CALL_ACTIONS = new Set(['offer', 'answer', 'ice', 'reject', 'busy', 'end']);

function systemMessage(event, username, text) {
  return { type: 'system', event, username, text, ts: Date.now() };
}

module.exports = { ChatRoom };
