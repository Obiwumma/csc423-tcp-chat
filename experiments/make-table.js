// experiments/make-table.js - turns compare-results.jsonl into a Markdown table.
const fs = require('fs');
const rows = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map((l) => JSON.parse(l));
console.log('| Protocol | Condition | Sent | Received | Lost | Missing seq numbers | Duplicates | Out of order | Latency min / avg / p95 / max (ms) |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  const m = r.missing.length ? r.missing.join(', ') : '-';
  const l = r.latencyMs;
  console.log(`| ${r.protocol} | ${r.label} | ${r.sent} | ${r.received} | ${r.lost} | ${m} | ${r.duplicates} | ${r.outOfOrder} | ${l.min} / ${l.avg} / ${l.p95} / ${l.max} |`);
}
