#!/usr/bin/env node
// Mock devices for testing the monitor without hardware.
// These imitate each protocol as far as we know it from the manufacturers' documentation.
// They are NOT proof that real hardware behaves the same: always confirm on the real kit.
//
//   node tools/mock-devices.js
//   node server.js tools/mock-config.json      (in a second window)
//
// Ports (all on 127.0.0.1):
//   19901  HyperDeck, current firmware, USB drive in use (also reported as slot 3)
//   19902  HyperDeck, older firmware: no "external drive list", no slot-id format
//   19923  TASCAM DA-6400 (Enter → "Enter Password" → password → "Login Successful")
//   18099  vMix TCP API (cuts between inputs 1–3 every 1.5 s)

'use strict';
const net = require('net');
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);
const p2 = n => String(n).padStart(2, '0');

// ---------- HyperDeck (TCP 9993 protocol) ----------
function hyperdeck(port, modern) {
  const tag = `HD:${port}`;
  let status = 'stopped', frames = 0, usbName = 'DCK01_LOAD1';
  const usbDev = 'usb-SanDisk_Extreme_1';
  net.createServer(s => {
    s.on('error', () => {});
    s.write('500 connection info:\r\nprotocol version: 1.13\r\nmodel: HyperDeck Studio HD Plus\r\n\r\n');
    let buf = '';
    s.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); let m;
        if (l === 'device info') s.write('204 device info:\r\nmodel: HyperDeck Studio HD Plus\r\nslot count: 3\r\n\r\n');
        else if (l === 'transport info') {
          if (status === 'record') frames += 7;
          const tc = `11:00:${p2(Math.floor(frames / 30) % 60)}:${p2(frames % 30)}`;
          s.write(`208 transport info:\r\nstatus: ${status}\r\nslot id: 3\r\n${modern ? `device name: ${usbDev}\r\n` : ''}display timecode: ${tc}\r\ntimecode: ${tc}\r\n\r\n`);
        } else if ((m = l.match(/^slot info: slot id: (\d)/))) {
          if (m[1] === '3') s.write(`202 slot info:\r\nslot id: 3\r\nslot name: external\r\n${modern ? `device name: ${usbDev}\r\n` : ''}status: mounted\r\nvolume name: ${usbName}\r\nrecording time: 12000\r\n\r\n`);
          else s.write(`202 slot info:\r\nslot id: ${m[1]}\r\nslot name: sd${m[1]}\r\nstatus: empty\r\nvolume name: \r\nrecording time: 0\r\n\r\n`);
        } else if (l === 'external drive list') {
          if (modern) s.write(`226 external drive info:\r\ndevice: ${usbDev}\r\n\r\n`); else s.write('100 syntax error\r\n');
        } else if ((m = l.match(/^slot info: device: (\S+)/))) {
          s.write(`202 slot info:\r\nslot id: 3\r\nslot name: external\r\ndevice name: ${m[1]}\r\nstatus: mounted\r\nvolume name: ${usbName}\r\nrecording time: 12000\r\n\r\n`);
        } else if (l === 'record') { status = 'record'; s.write('200 ok\r\n'); log(tag, 'record'); }
        else if (l === 'stop') { status = 'stopped'; s.write('200 ok\r\n'); log(tag, 'stop'); }
        else if (l.startsWith('configuration: record prefix:')) { s.write('200 ok\r\n'); log(tag, l); }
        else if (modern && (m = l.match(/^format: device: (\S+) prepare: (\S+) name: (.*)$/))) {
          if (status === 'record') { s.write('112 media in use\r\n'); continue; }
          s.fmtName = m[3]; log(tag, 'format prepare', l);
          s.write('216 format ready\r\nTOKUSB\r\n');
        } else if ((m = l.match(/^format: confirm: (\S+)/))) {
          if (m[1] === 'TOKUSB' && s.fmtName) setTimeout(() => { usbName = s.fmtName; s.write('200 ok\r\n'); log(tag, 'format done', usbName); }, 2500);
          else s.write('161 invalid token\r\n');
        } else s.write('100 syntax error\r\n');
      }
    });
  }).listen(port, () => log(`${tag} ${modern ? 'current firmware + USB' : 'older firmware'}`));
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
function vmix(port) {
  let active = 1;
  const titles = { 1: 'Cam 1 &amp; Wide', 2: 'Cam 2 Dealer', 3: 'Lower Third' };
  const xml = () => `<vmix><version>27</version><inputs>${Object.entries(titles).map(([n, t]) => `<input key="k${n}" number="${n}" type="Capture" title="${t}" state="Running"/>`).join('')}</inputs><active>${active}</active></vmix>`;
  const clients = new Set();
  net.createServer(s => {
    s.on('error', () => {}); clients.add(s); s.on('close', () => clients.delete(s));
    let buf = '';
    s.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (l === 'XML') { const x = Buffer.from(xml()); s.write(`XML ${x.length}\r\n`); s.write(x); }
        else if (l === 'XMLTEXT vmix/active') s.write(`XMLTEXT OK ${active}\r\n`);
        else if (l.startsWith('SUBSCRIBE')) s.write(`SUBSCRIBE OK ${l.split(' ')[1]}\r\n`);
      }
    });
  }).listen(port, () => log(`vMix:${port} (cuts every 1.5 s)`));
  const seq = [2, 3, 1, 2]; let k = 0;
  setInterval(() => {
    const prev = active; active = seq[k++ % seq.length];
    for (const s of clients) s.write(`ACTS OK Input ${prev} 0\r\nACTS OK Input ${active} 1\r\nTALLY OK ${[1, 2, 3].map(n => (n === active ? 1 : 0)).join('')}\r\n`);
  }, 1500);
}

hyperdeck(19901, true);
hyperdeck(19902, false);
tascam(19923);
vmix(18099);
