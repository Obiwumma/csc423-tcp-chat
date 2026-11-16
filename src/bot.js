// bot.js
// A tiny rule-based chatbot. Any chat message starting with "@bot" is a
// command. It is plain string matching - no AI, no API keys.

function handleBotCommand(text, room) {
  if (!/^@bot\b/i.test(text)) return null;
  const [cmd = 'help', ...rest] = text.slice(4).trim().split(/\s+/);

  switch (cmd.toLowerCase()) {
    case 'help':
      return 'Commands: @bot help | @bot time | @bot users | @bot echo <text> | @bot tcp';
    case 'time':
      return `Server time is ${new Date().toUTCString()}`;
    case 'users':
      return `Online (${room.usernames().length}): ${room.usernames().join(', ')}`;
    case 'echo':
      return rest.join(' ') || '(nothing to echo)';
    case 'tcp':
      return 'Every message you send travels over a TCP connection: reliable, ordered bytes. We split the stream into messages with newline-delimited JSON.';
    default:
      return `I don't know "${cmd}". Try @bot help`;
  }
}

module.exports = { handleBotCommand };
