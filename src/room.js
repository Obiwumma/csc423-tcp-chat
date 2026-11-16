// room.js
// ---------------------------------------------------------------------------
// The chat room: who is online, and what to do with each message.
//
// This file does NOT know about TCP or WebSockets. Each connected user is a
// "client" object with:
//     client.id         unique number
//     client.transport  'tcp' or 'websocket'
//     client.remote     "ip:port" of the other end of the socket
//     client.username   null until they join
//     client.send(obj)  deliver one message object to this user
//     client.close()    end the connection
// So a terminal user (raw TCP) and a browser user (WebSocket) end up in the
// SAME room and can chat with each other.
// ---------------------------------------------------------------------------

const { validateUsername, validateText } = require('./protocol');
const { handleBotCommand } = require('./bot');
const log = require('./logger');

class ChatRoom {
  constructor() {
    this.clients = new Map(); // id -> client (every open connection)
  }

  // ---- connection lifecycle ------------------------------------------------

  addClient(client) {
    this.clients.set(client.id, client);
    log.info(`CONNECT    #${client.id} ${client.transport} from ${client.remote} (open connections: ${this.clients.size})`);
  }

  // Called exactly once per connection when it is finished, whether the user
  // said goodbye politely (FIN) or vanished (RST / timeout).
  removeClient(client, reason) {
    if (!this.clients.has(client.id)) return;
    this.clients.delete(client.id);
    log.info(`DISCONNECT #${client.id} ${client.username || '(not joined)'} ${client.remote} reason=${reason} (open connections: ${this.clients.size})`);
    if (client.username) {
      this.broadcast({ type: 'system', event: 'leave', username: client.username, text: `${client.username} left the chat`, ts: Date.now() });
      this.broadcastUserList();
    }
  }

  // ---- helpers -------------------------------------------------------------

  usernames() {
    return [...this.clients.values()].filter((c) => c.username).map((c) => c.username).sort();
  }

  findByName(name) {
    const lower = String(name).toLowerCase();
    return [...this.clients.values()].find((c) => c.username && c.username.toLowerCase() === lower);
  }

  // Send to every user who has joined (optionally skipping one).
  broadcast(obj, exceptClient = null) {
    for (const c of this.clients.values()) {
      if (c.username && c !== exceptClient) c.send(obj);
    }
  }

  broadcastUserList() {
    this.broadcast({ type: 'users', users: this.usernames() });
  }

  sendError(client, message) {
    log.warn(`ERROR      #${client.id} ${client.remote}: ${message}`);
    client.send({ type: 'error', message });
  }

  // ---- message handling ----------------------------------------------------

  // msg has already been parsed from JSON and has a string "type".
  handleMessage(client, msg) {
    // Before joining, the only allowed messages are "join" and "ping".
    if (!client.username && msg.type !== 'join' && msg.type !== 'ping') {
      return this.sendError(client, 'You must join with a username first');
    }

    switch (msg.type) {
      case 'join': {
        if (client.username) return this.sendError(client, 'You have already joined');
        const problem = validateUsername(msg.username);
        if (problem) return this.sendError(client, problem);
        if (this.findByName(msg.username)) return this.sendError(client, 'Username already taken');

        client.username = msg.username;
        log.info(`JOIN       #${client.id} ${client.username} via ${client.transport} ${client.remote}`);
        client.send({ type: 'welcome', username: client.username, users: this.usernames(), text: 'Welcome! Type @bot help for commands.' });
        this.broadcast({ type: 'system', event: 'join', username: client.username, text: `${client.username} joined the chat`, ts: Date.now() }, client);
        this.broadcastUserList();
        return;
      }

      case 'chat': {
        const problem = validateText(msg.text);
        if (problem) return this.sendError(client, problem);
        const text = msg.text.trim();
        // Group chat: everyone (including the sender) gets the message.
        this.broadcast({ type: 'chat', from: client.username, text, ts: Date.now() });
        // The bot answers messages that start with "@bot".
        const reply = handleBotCommand(text, this);
        if (reply) this.broadcast({ type: 'chat', from: 'bot', text: reply, ts: Date.now() });
        return;
      }

      case 'dm': {
        // One-to-one (private) message.
        const problem = validateText(msg.text);
        if (problem) return this.sendError(client, problem);
        const target = this.findByName(msg.to);
        if (!target) return this.sendError(client, `No user named "${msg.to}" is online`);
        const out = { type: 'dm', from: client.username, to: target.username, text: msg.text.trim(), ts: Date.now() };
        target.send(out);
        if (target !== client) client.send(out); // sender sees a copy
        return;
      }

      case 'list':
        return client.send({ type: 'users', users: this.usernames() });

      case 'ping':
        // Echo the client's timestamp back so it can compute round-trip time.
        return client.send({ type: 'pong', t: msg.t, serverTime: Date.now() });

      case 'leave':
        // Polite goodbye. Closing the socket triggers removeClient().
        client.send({ type: 'system', event: 'bye', text: 'Goodbye!' });
        return client.close();

      default:
        return this.sendError(client, `Unknown message type "${msg.type}"`);
    }
  }
}

module.exports = { ChatRoom };
