// logger.js - timestamped server log lines (console + optional file).
// Set LOG_FILE=logs/server.log to also write to a file.
const fs = require('fs');
const path = require('path');

const file = process.env.LOG_FILE;
if (file) fs.mkdirSync(path.dirname(file), { recursive: true });

function write(level, text) {
  const line = `${new Date().toISOString()} [${level}] ${text}`;
  console.log(line);
  if (file) fs.appendFile(file, line + '\n', () => {});
}

module.exports = {
  info: (t) => write('INFO', t),
  warn: (t) => write('WARN', t),
  error: (t) => write('ERROR', t),
};
