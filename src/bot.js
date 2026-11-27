// bot.js
// A tiny rule-based chatbot. Any chat message that starts with "@bot" is a
// command. It is plain string matching - no AI, no API keys.

function handleBotCommand(text, room) {
  // Not for the bot? Return null = "no reply".
  if (!text.toLowerCase().startsWith('@bot')) return null;

  // "@bot echo hello there" -> words = ["echo", "hello", "there"]
  const words = text.slice(4).trim().split(/\s+/);
  const command = (words[0] || 'help').toLowerCase();
  const rest = words.slice(1).join(' ');

  if (command === 'help') {
    return 'Commands: @bot help | @bot time | @bot users | @bot echo <text> | @bot tcp';
  }
  if (command === 'time') {
    return 'Server time is ' + new Date().toUTCString();
  }
  if (command === 'users') {
    const names = room.usernames();
    return 'Online (' + names.length + '): ' + names.join(', ');
  }
  if (command === 'echo') {
    return rest || '(nothing to echo)';
  }
  if (command === 'tcp') {
    return 'Every message you send travels over a TCP connection: reliable, ordered bytes. We split the stream into messages with newline-delimited JSON.';
  }
  return 'I don\'t know "' + command + '". Try @bot help';
}

module.exports = { handleBotCommand };
