#!/usr/bin/env node
// Posts a day's plan to the monitor (review Part 7): a starting point for a production's own helper, and a way to
// try the plan line and the Format load check by hand. Runs on the monitor PC (the monitor takes the plan from
// 127.0.0.1 only). A real helper reads the production's database instead of a file and posts the same shape.
//
//   node tools\post-plan.js tools\plan-example.json              post it now and every 30 s (Ctrl+C stops)
//   node tools\post-plan.js tools\plan-example.json --once       post it once
//   node tools\post-plan.js --clear                              take the plan off the monitor
//   --port 3009                                                  the monitor's port (default 3000)
//   --every 60                                                   seconds between posts (default 30)
//
// The file is read again before each post, so an edit shows on the monitor at the next one. Stop this and the
// monitor marks the plan out of date after its staleAfterSec. The shape:
//   { "source": "…", "staleAfterSec": 300, "problem": "",
//     "day": { "name": "D03", "show": "WPT", "date": "2026-12-21", "plan": "…", "load": 2, "offload": "…", "note": "…" },
//     "holds": [ { "load": 1, "day": "D02", "status": "not offloaded" } ] }
'use strict';
const fs = require('fs'), http = require('http');
const args = process.argv.slice(2), opt = k => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const port = +(opt('--port') || 3000), every = Math.max(5, +(opt('--every') || 30));
const once = args.includes('--once'), clear = args.includes('--clear'), file = args.find(a => !a.startsWith('--'));
if (!clear && !file) { console.log('Usage: node tools\\post-plan.js <plan.json> [--once] [--port 3000] [--every 30]   or   --clear'); process.exit(2); }
function post(body) {
  return new Promise(resolve => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, path: '/api/plan', method: 'POST', timeout: 5000, headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } }, r => {
      let t = ''; r.on('data', c => { t += c; }); r.on('end', () => resolve(`${r.statusCode} ${t.slice(0, 300)}`));
    });
    req.on('timeout', () => req.destroy(new Error('no answer in 5 s')));
    req.on('error', e => resolve(`not sent: ${e.code === 'ECONNREFUSED' ? `no monitor on port ${port}` : e.message}`));
    req.end(data);
  });
}
async function send() {
  let body;
  if (clear) body = { clear: true };
  else {
    try { body = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.log(`${new Date().toLocaleTimeString()}  can't read ${file}: ${e.message}`); return; }
  }
  console.log(`${new Date().toLocaleTimeString()}  ${await post(body)}`);
}
(async () => {
  await send();
  if (once || clear) return;
  setInterval(send, every * 1000);
})();
