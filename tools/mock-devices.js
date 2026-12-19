#!/usr/bin/env node
// Mock devices for testing the monitor without hardware.
// These imitate each protocol as far as we know it from the manufacturers' documentation.
// They are NOT proof that real hardware behaves the same: always confirm on the real kit.
//
//   node tools/mock-devices.js
//   node tools/mock-devices.js --tc 23:58:00:00   HyperDeck timecode starts there (to test midnight)
//   node tools/mock-devices.js --decks 16         16 HyperDecks, 19901–19916 (use tools/mock-config-16.json)
//   node server.js tools/mock-config.json      (in a second window)
//
// Drive names: each mock HyperDeck's USB drive starts as DCKnn_LOAD1 (nn = its number, 19907 → 07).
// Type  name 7 DCK07_LOAD3  and Enter to rename deck 7's USB drive, to test the Format dialog's load
// check. A test script can send MOCKNAME DCK07_LOAD3 (or MOCKNAME slot 1 <name>) to the deck's port, and
// MOCKCUT 10 to make that deck keep only the first 10 characters of names it formats (MOCKCUT 0: off),
// to test the warning when a deck shortens a name.
//
// Fast cutting, for testing long EDLs: type  fast 3000  and Enter in this window, and the mock
// vMix cuts 3,000 times, one every 80 ms (fast 3000 50 for every 50 ms), then holds still until
// you type  auto . Start logging first.
// A test script can send the line FASTCUTS 3000 80 to the vMix port instead, and AUTO to resume.
//
// Ports (all on 127.0.0.1):
//   19901  HyperDeck, current firmware, USB drive in use (also reported as slot 3)
//   19902  HyperDeck, older firmware: no "external drive list", no slot-id format
//   19903  HyperDeck, current firmware, plus an SD card in slot 1 (a spare, for adding a device on the
//          Settings page, and for a deck with two drives)
//   19904…  more HyperDecks with current firmware, with --decks
//   19923  TASCAM DA-6400 (Enter → "Enter Password" → password → "Login Successful")
//   19924  TASCAM DA-6400, a second one (a spare, for the Settings page's Test button)
//   18099  vMix TCP API (cuts between inputs 1–3 every 1.5 s)
//   18100  the same vMix on a second port (to test moving vMix to another address)
// Each HyperDeck and vMix connection is logged, so a test can see which devices reconnected.

'use strict';
const net = require('net');
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);
const p2 = n => String(n).padStart(2, '0');

// HyperDeck timecode: starts at --tc (default 11:00:00:00) and runs in real time while recording,
// 29.97 frames a second labelled non-drop like a 29.97 NDF deck, going from 23:59:59:29 to 00:00:00:00.
const tcArg = process.argv.indexOf('--tc');
const START_TC = tcArg > 0 ? process.argv[tcArg + 1] || '' : '11:00:00:00';
if (!/^\d\d[:;]\d\d[:;]\d\d[:;]\d\d$/.test(START_TC)) { console.error(`--tc needs a timecode like 23:58:00:00, not "${START_TC}"`); process.exit(1); }
const TC_START = (([h, m, s, f]) => ((h * 60 + m) * 60 + s) * 30 + f)(START_TC.split(/[:;]/).map(Number));
const tcString = fr => { fr %= 30 * 86400; return `${p2(Math.floor(fr / 108000))}:${p2(Math.floor(fr / 1800) % 60)}:${p2(Math.floor(fr / 30) % 60)}:${p2(fr % 30)}`; };

// ---------- HyperDeck (TCP 9993 protocol) ----------
const decks = {};
function hyperdeck(port, modern) {
  const tag = `HD:${port}`, num = p2(port - 19900);
  let status = 'stopped', tcBase = TC_START, recSince = 0, usbName = `DCK${num}_LOAD1`, cutTo = 0;
  const sd = { 1: port === 19903 ? `DCK${num}_LOAD1` : null, 2: null }; // a mounted SD card has a name; null = empty slot
  const frames = () => status === 'record' ? tcBase + Math.floor((Date.now() - recSince) * 0.02997) : tcBase;
  const usbDev = 'usb-SanDisk_Extreme_1';
  decks[+num] = { setName: n => { usbName = n; log(tag, 'USB drive renamed', n); } };
  const slotInfo = id => id === 3
    ? `202 slot info:\r\nslot id: 3\r\nslot name: external\r\n${modern ? `device name: ${usbDev}\r\n` : ''}status: mounted\r\nvolume name: ${usbName}\r\nrecording time: 12000\r\n\r\n`
    : `202 slot info:\r\nslot id: ${id}\r\nslot name: sd${id}\r\nstatus: ${sd[id] != null ? 'mounted' : 'empty'}\r\nvolume name: ${sd[id] || ''}\r\nrecording time: ${sd[id] != null ? 9000 : 0}\r\n\r\n`;
  net.createServer(s => {
    s.on('error', () => {});
    log(tag, 'client connected'); s.on('close', () => log(tag, 'client disconnected'));
    s.write('500 connection info:\r\nprotocol version: 1.13\r\nmodel: HyperDeck Studio HD Plus\r\n\r\n');
    let buf = '';
    s.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); let m;
        if (l === 'device info') s.write(`204 device info:\r\nmodel: HyperDeck Studio HD Plus\r\nsoftware version: ${modern ? '8.4' : '7.1'}\r\nslot count: 3\r\n\r\n`);
        else if (l === 'transport info') {
          const tc = tcString(frames());
          s.write(`208 transport info:\r\nstatus: ${status}\r\nslot id: 3\r\n${modern ? `device name: ${usbDev}\r\n` : ''}display timecode: ${tc}\r\ntimecode: ${tc}\r\n\r\n`);
        } else if ((m = l.match(/^slot info: slot id: (\d)/))) s.write(slotInfo(+m[1]));
        else if (l === 'external drive list') {
          if (modern) s.write(`226 external drive info:\r\ndevice: ${usbDev}\r\n\r\n`); else s.write('100 syntax error\r\n');
        } else if ((m = l.match(/^slot info: device: (\S+)/))) {
          s.write(`202 slot info:\r\nslot id: 3\r\nslot name: external\r\ndevice name: ${m[1]}\r\nstatus: mounted\r\nvolume name: ${usbName}\r\nrecording time: 12000\r\n\r\n`);
        } else if (l === 'record') { if (status !== 'record') { tcBase = frames(); recSince = Date.now(); status = 'record'; } s.write('200 ok\r\n'); log(tag, 'record'); }
        else if (l === 'stop') { tcBase = frames(); status = 'stopped'; s.write('200 ok\r\n'); log(tag, 'stop'); }
        else if (l.startsWith('configuration: record prefix:')) { s.write('200 ok\r\n'); log(tag, l); }
        else if (modern && (m = l.match(/^format: (device: (\S+)|slot id: (\d)) prepare: (\S+) name: (.*)$/))) {
          if (status === 'record') { s.write('112 media in use\r\n'); continue; }
          const slot = m[3] ? +m[3] : 0;
          if (slot && slot !== 3 && sd[slot] == null) { s.write('103 no media\r\n'); continue; }
          s.fmt = { slot, name: m[5] }; log(tag, 'format prepare', l);
          s.write(`216 format ready\r\nTOK${slot || 'USB'}\r\n`);
        } else if ((m = l.match(/^format: confirm: (\S+)/))) {
          const f = s.fmt;
          if (f && m[1] === `TOK${f.slot || 'USB'}`) setTimeout(() => {
            const name = cutTo ? f.name.slice(0, cutTo) : f.name;
            if (!f.slot || f.slot === 3) usbName = name; else sd[f.slot] = name;
            s.fmt = null; s.write('200 ok\r\n'); log(tag, 'format done', f.slot ? `slot ${f.slot}` : 'USB', name);
          }, 2500);
          else s.write('161 invalid token\r\n');
        }
        // mock only: rename a drive, or make this deck shorten the names it formats
        else if ((m = l.match(/^MOCKNAME (?:slot (\d) )?(\S+)$/))) { if (m[1] && +m[1] !== 3) sd[+m[1]] = m[2]; else usbName = m[2]; s.write('200 ok\r\n'); log(tag, 'drive renamed', m[1] ? `slot ${m[1]}` : 'USB', m[2]); }
        else if ((m = l.match(/^MOCKCUT (\d+)$/))) { cutTo = +m[1]; s.write('200 ok\r\n'); log(tag, cutTo ? `formats keep only ${cutTo} characters of a name` : 'formats keep the whole name'); }
        else s.write('100 syntax error\r\n');
      }
    });
  }).listen(port, () => log(`${tag} ${modern ? 'current firmware + USB' : 'older firmware'}${sd[1] ? ' + SD card in slot 1' : ''}, drive ${usbName}`));
}

// ---------- TASCAM DA-6400 (TELNET, TCP 23) ----------
function tascam(port, password = 'DA-6400') {
  let mecha = '10', frames = 0, busy = false;
  net.createServer(s => {
    if (busy) { s.end('Another User Already Connected\r\n'); return; }
    busy = true; s.on('close', () => { busy = false; }); s.on('error', () => {});
    s.write(Buffer.from([0xff, 0xfb, 0x01])); // a telnet negotiation, to check it's stripped
    let st = 'enter', buf = '';
    s.on('data', d => {
      buf += d.toString('latin1').replace(/\xff[\xfb-\xfe]./g, '');
      if (st === 'enter') { if (buf.includes('\n')) { s.write('Enter Password\r\n'); st = 'pw'; buf = ''; } return; }
      if (st === 'pw') {
        if (!buf.includes('\n')) return;
        if (buf.trim() === password) { s.write('Login Successful\r\n'); st = 'ok'; log('TASCAM login ok'); }
        else { s.write('Login Failed\r\n'); s.end(); log('TASCAM login failed'); }
        buf = ''; return;
      }
      const parts = buf.split(/[\r\n]+/); buf = parts.pop();
      for (const l of parts) {
        if (!l) continue;
        const c = l.slice(1), send = x => s.write('0' + x + '\n\r');
        if (c === '50') send('D0' + mecha);
        else if (c === '5814') { if (mecha === '81') frames += 7; send(`D8141100${p2(Math.floor(frames / 30) % 60)}${p2(frames % 30)}`); }
        else if (c === '5813') send('D81302150000');
        else if (c === '0F') send('8F0130');
        else if (c === '7F1001') send('FF1081002401' + '0005');
        else if (c === '7F0800FF') send('FF08800100' + '1'.repeat(48) + '0'.repeat(16));
        else if (c === '7F0850FF') send('FF08D0480000');
        else if (c === '7F0822FF') send('FF08A224');
        else if (c === '1301') { mecha = '82'; send('F600'); log('TASCAM rec ready'); }
        else if (c === '1300') { if (mecha === '82') { mecha = '81'; send('F600'); } log('TASCAM record'); }
        else if (c === '10') { mecha = '10'; log('TASCAM stop'); }
        else if (c === '7F10440000') { send('FF10C400'); setTimeout(() => send('FF10C411'), 1000); log('TASCAM format'); }
        else if (c.startsWith('7F082A') || c === '7F086011') log('TASCAM name', c);
        else if (c === 'exit') s.end();
        else send('F2');
      }
    });
  }).listen(port, () => log(`TASCAM:${port} (password ${password}, one session at a time)`));
}

// ---------- vMix TCP API (port 8099) ----------
function vmix(ports) {
  let active = 1;
  const titles = { 1: 'Cam 1 &amp; Wide', 2: 'Cam 2 Dealer', 3: 'Lower Third' };
  const xml = () => `<vmix><version>27</version><inputs>${Object.entries(titles).map(([n, t]) => `<input key="k${n}" number="${n}" type="Capture" title="${t}" state="Running"/>`).join('')}</inputs><active>${active}</active></vmix>`;
  const clients = new Set();
  for (const port of ports) net.createServer(s => {
    s.on('error', () => {}); clients.add(s); log(`vMix:${port} client connected`);
    s.on('close', () => { clients.delete(s); log(`vMix:${port} client disconnected`); });
    let buf = '';
    s.on('data', d => {
      buf += d; let i, m;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (l === 'XML') { const x = Buffer.from(xml()); s.write(`XML ${x.length}\r\n`); s.write(x); }
        else if (l === 'XMLTEXT vmix/active') s.write(`XMLTEXT OK ${active}\r\n`);
        else if (l.startsWith('SUBSCRIBE')) s.write(`SUBSCRIBE OK ${l.split(' ')[1]}\r\n`);
        else if ((m = l.match(/^FASTCUTS (\d+)(?: (\d+))?$/))) s.write(fastCuts(+m[1], +m[2] || 80) ? 'FASTCUTS OK\r\n' : 'FASTCUTS BUSY\r\n'); // mock only
        else if (l === 'AUTO') { auto = true; s.write('AUTO OK\r\n'); log('vMix: cutting every 1.5 s again'); } // mock only
      }
    });
  }).listen(port, () => log(`vMix:${port} (cuts every 1.5 s)`));
  // (the same vMix answers on every port in the list)
  const cut = n => {
    const prev = active; active = n;
    for (const s of clients) s.write(`ACTS OK Input ${prev} 0\r\nACTS OK Input ${active} 1\r\nTALLY OK ${[1, 2, 3].map(n => (n === active ? 1 : 0)).join('')}\r\n`);
  };
  const seq = [2, 3, 1, 2]; let k = 0, fast = 0, auto = true;
  setInterval(() => { if (auto && !fast) cut(seq[k++ % seq.length]); }, 1500);
  // fast cutting: every cut goes to a different input, so each one is a real program change
  const fastCuts = (n, ms) => {
    if (fast || !(n > 0)) return false;
    fast = n; log(`vMix: ${n} fast cuts, one every ${ms} ms`);
    const iv = setInterval(() => {
      cut(active % 3 + 1);
      if (--fast <= 0) { clearInterval(iv); auto = false; log('vMix: fast cuts done. Cutting has stopped so the count holds: type  auto  to cut every 1.5 s again'); }
    }, ms);
    return true;
  };
  process.stdin.on('data', d => {
    const l = String(d).trim(), m = l.match(/^fast (\d+)(?: (\d+))?$/i), n = l.match(/^name (\d+) (\S+)$/i);
    if (m) fastCuts(+m[1], +m[2] || 80);
    else if (/^auto$/i.test(l)) { auto = true; log('vMix: cutting every 1.5 s again'); }
    else if (n) { if (decks[+n[1]]) decks[+n[1]].setName(n[2]); else log(`there's no mock deck ${n[1]}`); }
  });
}

const decksArg = process.argv.indexOf('--decks');
const DECKS = decksArg > 0 ? Math.max(3, Math.min(20, parseInt(process.argv[decksArg + 1], 10) || 3)) : 3;
for (let n = 1; n <= DECKS; n++) hyperdeck(19900 + n, n !== 2);
tascam(19923);
tascam(19924);
vmix([18099, 18100]);
