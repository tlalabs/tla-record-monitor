#!/usr/bin/env node
// Replays a switcher tally capture (made with node server.js --debug, saved in captures\) into the
// monitor, with the original timing, so a show's cuts can be logged again without the switcher.
// Use a copy of the config (or the mocks), never the live show, and start logging before you replay.
//
//   node tools/replay-tally.js captures\tally_2026-12-19_200102.jsonl
//   node tools/replay-tally.js <capture> --speed 4       four times faster (dissolve and box timing shrink too)
//   node tools/replay-tally.js <capture> --port 18199    vMix: listen on this port (default 18199)
//   node tools/replay-tally.js <capture> --from 120      start 120 seconds into the capture
//   node tools/replay-tally.js <capture> --to 127.0.0.1:40001   TSL: where to send (default 127.0.0.1 and the port in Settings, 40001)
//
// vMix capture: this acts as vMix. Set Settings → Switcher → vMix to 127.0.0.1 port 18199; the replay
// starts when the monitor connects, and holds the last picture at the end.
// TSL capture: this acts as the switcher and sends the captured packets (UDP as UDP, TCP as TCP) to the
// monitor, as they came from it. A monitor with "Only from" set needs it emptied for the replay, as the
// packets now come from this PC.

'use strict';
const fs = require('fs');
const net = require('net');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!file || !fs.existsSync(file)) { console.error('Usage: node tools/replay-tally.js <capture .jsonl> [--speed 1] [--port 18199] [--from seconds]'); process.exit(1); }
const speed = Math.max(0.05, +opt('speed', 1) || 1), from = Math.max(0, +opt('from', 0) || 0) * 1000;
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);

const recs = [];
for (const [i, line] of fs.readFileSync(file, 'utf8').split(/\r?\n/).entries()) {
  if (!line.trim()) continue;
  try { recs.push(JSON.parse(line)); } catch { console.error(`line ${i + 1} isn't valid JSON: skipped`); }
}
const head = recs.find(r => r.kind === 'start') || {};
const kinds = new Set(recs.map(r => r.kind).filter(k => k !== 'start'));
const span = recs.length ? recs[recs.length - 1].t : 0;
log(`${file}: ${recs.length} records, ${(span / 1000).toFixed(1)} s, captured ${head.at || '?'}${speed !== 1 ? `, playing ${speed}× speed` : ''}`);

// plays records of one kind in time order; send(r) does the sending
function play(list, send, onDone) {
  const todo = list.filter(r => r.t >= from), t0 = Date.now(), base = todo.length ? todo[0].t : 0;
  let i = 0;
  const step = () => {
    while (i < todo.length && (todo[i].t - base) / speed <= Date.now() - t0) send(todo[i++]);
    if (i < todo.length) setTimeout(step, Math.max(1, Math.min(50, (todo[i].t - base) / speed - (Date.now() - t0))));
    else onDone();
  };
  step();
  return () => { i = todo.length; };
}

// ---------- vMix: act as vMix and send the captured lines to the monitor ----------
if (kinds.has('vmix')) {
  const port = +opt('port', 18199);
  const lines = recs.filter(r => r.kind === 'vmix');
  let names = {}, active = 0;
  const xml = () => `<vmix><version>replay</version><edition>Replay</edition>${Object.entries(names).map(([n, t]) => `<input key="r${n}" number="${n}" type="Capture" title="${String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}"/>`).join('')}<active>${active}</active></vmix>`;
  // the names and picture as they were where the replay starts
  for (const r of recs) { if (r.t >= from) break; if (r.names) names = r.names; const m = (r.line || '').match(/^(?:ACTS OK Input (\d+) 1|XMLTEXT OK (\d+))/); if (m) active = +(m[1] || m[2]); }
  net.createServer(s => {
    log(`monitor connected from ${s.remoteAddress}: replaying ${lines.length} vMix messages`);
    s.on('error', () => {});
    let buf = '', stop = null;
    s.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const cmd = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (/^XML$/i.test(cmd)) { const x = Buffer.from(xml()); s.write(`XML ${x.length}\r\n`); s.write(x); }
        else if (/^XMLTEXT vmix\/active/i.test(cmd)) s.write(`XMLTEXT OK ${active}\r\n`);
        else if (/^SUBSCRIBE/i.test(cmd)) s.write(`SUBSCRIBE OK ${cmd.split(/\s+/)[1] || ''}\r\n`);
      }
    });
    stop = play(recs.filter(r => r.kind === 'vmix' || r.kind === 'vmix-names'), r => {
      if (r.names) { names = r.names; return; }
      const m = r.line.match(/^(?:ACTS OK Input (\d+) 1|XMLTEXT OK (\d+))/); if (m) active = +(m[1] || m[2]);
      if (!r.line.startsWith('XMLTEXT')) s.write(r.line + '\r\n');
    }, () => log('replay finished: holding the last picture (Ctrl+C to quit)'));
    s.on('close', () => { if (stop) stop(); log('monitor disconnected'); });
  }).listen(port, '127.0.0.1', () => log(`vMix replay listening on 127.0.0.1:${port}: set Settings → Switcher → vMix to 127.0.0.1 port ${port}`));
}

// ---------- TSL: send the captured packets to the monitor ----------
if (kinds.has('tsl')) {
  const [host, port] = (opt('to', '127.0.0.1:40001').includes(':') ? opt('to', '127.0.0.1:40001') : '127.0.0.1:' + opt('to')).split(':');
  const dgram = require('dgram'), udp = dgram.createSocket('udp4');
  const list = recs.filter(r => r.kind === 'tsl'), froms = [...new Set(list.map(r => r.from))];
  let tcp = null, tcpUp = false, queue = [];
  const needTcp = list.some(r => r.proto === 'tcp');
  const connect = () => {
    tcp = net.connect(+port, host, () => { tcpUp = true; log(`TCP connected to ${host}:${port}`); for (const b of queue) tcp.write(b); queue = []; });
    tcp.on('error', e => log(`TCP: ${e.code || e.message}`)); tcp.on('close', () => { tcpUp = false; });
  };
  if (needTcp) connect();
  log(`TSL replay: ${list.length} packets (captured from ${froms.join(', ')}) to ${host}:${port}`);
  setTimeout(() => play(list, r => {
    const b = Buffer.from(r.hex, 'hex');
    if (r.proto === 'tcp') { if (tcpUp) tcp.write(b); else queue.push(b); }
    else udp.send(b, +port, host);
  }, () => { log('replay finished'); setTimeout(() => process.exit(0), 500); }), needTcp ? 500 : 0);
}

if (!kinds.size) { console.error('Nothing to replay in this capture.'); process.exit(1); }
