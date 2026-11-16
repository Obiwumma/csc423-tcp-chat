// protocol.js
// ---------------------------------------------------------------------------
// Everything about the *application-layer* message format lives here.
//
// WHY THIS FILE EXISTS
// TCP gives us a reliable, ordered STREAM OF BYTES. It does NOT know where one
// chat message ends and the next begins. If a client sends two messages
// quickly, the server may receive both in one 'data' event; a long message may
// arrive split across two 'data' events. So we add our own rule on top of TCP:
//
//      every message = one JSON object + a newline character "\n"
//
// This is called NEWLINE-DELIMITED JSON (NDJSON). JSON.stringify never emits a
// raw newline (a newline inside a string becomes the two characters \ and n),
// so "\n" can safely mark the end of a message.
// ---------------------------------------------------------------------------

const { StringDecoder } = require('string_decoder');

// Protect the server from a client that sends bytes forever without a "\n".
const MAX_LINE_BYTES = 8 * 1024; // 8 KB per message is plenty for chat text
const MAX_TEXT_LENGTH = 500;     // characters of chat text
const USERNAME_RE = /^[A-Za-z0-9_]{2,16}$/;
const RESERVED_NAMES = new Set(['bot', 'server', 'system', 'admin']);

// ---------------------------------------------------------------------------
// LineFramer: turns a byte stream into complete lines (messages).
//
//   framer.push(chunk) -> returns an array of COMPLETE lines (maybe 0, 1 or many)
//
// Anything after the last "\n" is an incomplete message; we keep it in
// this.buffer until more bytes arrive.
//
// StringDecoder matters for non-English text: a character like "é" or an
// emoji takes 2-4 bytes in UTF-8, and TCP may split those bytes across two
// reads. StringDecoder holds back an incomplete character instead of
// producing garbage.
// ---------------------------------------------------------------------------
class LineFramer {
  constructor(maxLineBytes = MAX_LINE_BYTES) {
    this.decoder = new StringDecoder('utf8');
    this.buffer = '';
    this.maxLineBytes = maxLineBytes;
  }

  push(chunk) {
    this.buffer += this.decoder.write(chunk);
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop(); // last piece has no "\n" yet -> keep it for later

    if (Buffer.byteLength(this.buffer) > this.maxLineBytes) {
      this.buffer = '';
      throw new Error('LINE_TOO_LONG');
    }
    return lines
      .map((l) => l.replace(/\r$/, '')) // tolerate Windows "\r\n"
      .filter((l) => l.trim().length > 0);
  }
}

// Turn an object into one framed message ready to write to a TCP socket.
function encode(obj) {
  return JSON.stringify(obj) + '\n';
}

// Parse one line. Returns { ok: true, msg } or { ok: false, error }.
function decode(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return { ok: false, error: 'Malformed JSON' };
  }
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
    return { ok: false, error: 'Message must be a JSON object' };
  }
  if (typeof msg.type !== 'string') {
    return { ok: false, error: 'Missing "type" field' };
  }
  return { ok: true, msg };
}

function validateUsername(name) {
  if (typeof name !== 'string') return 'Username must be a string';
  if (!USERNAME_RE.test(name)) {
    return 'Username must be 2-16 characters: letters, digits or _';
  }
  if (RESERVED_NAMES.has(name.toLowerCase())) return 'That username is reserved';
  return null; // null = valid
}

function validateText(text) {
  if (typeof text !== 'string') return 'Text must be a string';
  const t = text.trim();
  if (t.length === 0) return 'Message is empty';
  if (t.length > MAX_TEXT_LENGTH) return `Message longer than ${MAX_TEXT_LENGTH} characters`;
  return null;
}

module.exports = {
  LineFramer,
  encode,
  decode,
  validateUsername,
  validateText,
  MAX_LINE_BYTES,
  MAX_TEXT_LENGTH,
};
