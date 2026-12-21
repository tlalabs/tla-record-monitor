#!/usr/bin/env node
// Mock devices for testing the monitor without hardware.
// These imitate each protocol as far as we know it from the manufacturers' documentation.
// They are NOT proof that real hardware behaves the same: always confirm on the real kit.
//
//   node tools/mock-devices.js
//   node tools/mock-devices.js --tc 23:58:00:00   HyperDeck timecode starts there (to test midnight)
//   node tools/mock-devices.js --decks 16         16 HyperDecks, 19901–19916 (use tools/mock-config-16.json)
//   node tools/mock-devices.js --tsl 5.0 --tsl-tcp   the mock TSL switcher sends 5.0 over TCP (default 3.1 over UDP)
//   node server.js tools/mock-config.json      (in a second window)
//   node server.js tools/mock-config-tsl.json  the same decks, with the mock TSL switcher instead of vMix
//   node server.js tools/mock-config-atem.json the same decks, with the mock ATEM (needs the ATEM library: npm ci)
//
// Drive names: each mock HyperDeck's USB drive starts as DCKnn_LOAD1 (nn = its number, 19907 → 07).
// Type  name 7 DCK07_LOAD3  and Enter to rename deck 7's USB drive, to test the Format dialog's load
// check. A test script can send MOCKNAME DCK07_LOAD3 (or MOCKNAME slot 1 <name>) to the deck's port, and
// MOCKCUT 10 to make that deck keep only the first 10 characters of names it formats (MOCKCUT 0: off),
// to test the warning when a deck shortens a name.
//
// A deck dropping off the network (it keeps recording): type  deck 1 drop  and Enter, and deck 1 closes
// its connection and refuses new ones until  deck 1 up . A test script can send MOCKDROP 8000 to the
// deck's port instead (back after 8 s), to test the EDL's line TC counting on while its deck is gone
// (MOCKDROP 8000 STOP: it also stops recording while it's gone). MOCKTC 11:05:00:00 to a deck's port
// jumps its timecode there, as a deck on other timecode would be (the timecode check).
//
// Codec: each mock HyperDeck records QuickTimeProResHQ and answers `configuration` with it. It takes
// `configuration: file format: …` for the ProRes, DNxHD and H.264 codecs (the protocol's list for every
// model), refuses it while recording (150 invalid state) and for H.265, DNxHR or anything else (151
// invalid codec). MOCKCODEC QuickTimeProResLT to a deck's port changes it as if from the deck's front
// panel (the codec check). MOCKRESET 4000 makes its codec changes answer 213 deck rebooting and take it
// off the network for 4 s, as the protocol says a codec change may (MOCKRESET 0: off).

// Video: transport info says `video format: 1080i5994`, and on current firmware `input video format:`
// too. MOCKINPUT none to a deck's port unplugs its input (`input video format: none`; it keeps
// recording); MOCKINPUT 1080p25 plugs in another format (the deck's video format follows it).
// Setup: `configuration` also says audio input embedded, video input SDI, audio input channels 16,
// timecode input external and the record prefix last set. MOCKCONF timecode input: internal (any of
// those fields) changes one as if from the front panel.
// Clips (the record report): `clips get` lists the clips on its USB drive, one per Record, as
// "<id>: <name> <start TC> <duration>" (the name is the record prefix, or HyperDeck, and a number). A format
// gives the new drive an empty list. MOCKCLIPS 150 adds 150 ten-second clips to the drive (a full drive);
// MOCKCLIPS off makes it answer `clips get` with 100 syntax error (MOCKCLIPS on: back).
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
//   TSL    a mock TSL switcher (Carbonite-like) SENDING tally to the monitor at 127.0.0.1:40001.
//          Sources: 1 CAM 1, 2 CAM 2, 3 CAM 3, 4 LOWER 3RD (a key), 5 GFX FULL, 6 VT 1. Program = tally 1
//          (3.1) or red on both sides and the text (5.0); preview = tally 2 / green. It goes through cuts,
//          mixes, a key, full-screen graphics and a box every few seconds, and resends everything every 3 s.
//          In this window:  tsl cut 2 · tsl mix 3 1000 · tsl box 1 2 · tsl key on · tsl key off · tsl hold ·
//          tsl auto · tsl fast 500 80 · tsl mode 5.0 tcp.  A test script sends the same as lines to TCP
//          19940 (CUT 2, MIX 3 1000, BOX 1 2, ON 4, OFF 4, HOLD, AUTO, FAST 500 80, MODE 5.0 TCP 40001,
//          RAW <hex>, REFRESH 0, ALLOFF); each line is answered OK.
//   9910   a mock ATEM (2 M/E; UDP, the ATEM protocol as the atem-connection library speaks it). Inputs 1–8
//          CAM 1–8, 9 GFX, 10 VT 1, 3010 Media Player 1, 6000 SuperSource (boxes CAM 1 + CAM 2), 10020 M/E 2's
//          program (re-entry; M/E 2 has CAM 3 on program). With a monitor connected it cuts, mixes, keys,
//          goes to SuperSource, a DSK, GFX and M/E 2 every 2 s. In this window:  atem cut 2 · atem mix 3 1000 ·
//          atem key 1 on · atem dsk 1 on · atem box 1 2 · atem hold · atem auto · atem drop · atem up.  A test
//          script sends the same as lines to TCP 19950 (CUT 2, MIX 3 1000, TBAR 4 5000, TBAR OFF, KEY 1 ON,
//          DSK 1 OFF, BOX 1 2 3, NAME 1 WIDE, HOLD, AUTO, FAST 300 100, DROP, UP, RAWCMD <hex>).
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
const tcSync = []; // MOCKSYNC: every mock deck's and the TASCAM's timecode set to one value (a generator jam)
// the codecs a mock deck takes (`configuration: file format:`): the protocol's list for every model (a
// Studio HD Plus); anything else (H.265, DNxHR …) gets 151 invalid codec
const MOCK_CODECS = ['H.264High_SDI', 'H.264High', 'H.264Medium', 'H.264Low', 'QuickTimeProResHQ', 'QuickTimeProRes', 'QuickTimeProResLT',
  'QuickTimeProResProxy', 'QuickTimeDNxHD220x', 'DNxHD220x', 'QuickTimeDNxHD145', 'DNxHD145', 'QuickTimeDNxHD45', 'DNxHD45'];
function hyperdeck(port, modern) {
  const tag = `HD:${port}`, num = p2(port - 19900);
  let dfOut = false; // MOCKDF 1: report drop-frame timecode (a ; before the frames)
  const conf = { 'audio input': 'embedded', 'video input': 'SDI', 'audio input channels': '16', 'timecode input': 'external', 'record prefix': '' }; // MOCKCONF <field>: <value>
  let vinput = '1080i5994', vformat = '1080i5994'; // MOCKINPUT none | <format>: the picture on its input (current firmware reports it)
  let status = 'stopped', tcBase = TC_START, recSince = 0, usbName = `DCK${num}_LOAD1`, cutTo = 0, codec = 'QuickTimeProResHQ', codecReset = 0;
  const sd = { 1: port === 19903 ? `DCK${num}_LOAD1` : null, 2: null }; // a mounted SD card has a name; null = empty slot
  const frames = () => status === 'record' ? tcBase + Math.floor((Date.now() - recSince) * 0.02997) : tcBase;
  const usbDev = 'usb-SanDisk_Extreme_1';
  const clipsOn = {}; let clipsOk = true; // the clips on each drive, by volume name (the record report)
  const clips = () => clipsOn[usbName] || (clipsOn[usbName] = []);
  const clipDur = c => c.dur != null ? c.dur : Math.max(0, frames() - c.startF);
  tcSync.push(f => { tcBase = f; recSince = Date.now(); });
  const socks = new Set(); let downUntil = 0;
  const drop = ms => { downUntil = ms ? Date.now() + ms : Infinity; for (const x of socks) x.destroy(); log(tag, `off the network${ms ? ` for ${ms / 1000} s` : ''} (still ${status === 'record' ? 'recording' : status})`); };
  decks[+num] = { setName: n => { usbName = n; log(tag, 'USB drive renamed', n); }, drop, up: () => { downUntil = 0; log(tag, 'back on the network'); } };
  const slotInfo = id => id === 3
    ? `202 slot info:\r\nslot id: 3\r\nslot name: external\r\n${modern ? `device name: ${usbDev}\r\n` : ''}status: mounted\r\nvolume name: ${usbName}\r\nrecording time: 12000\r\n\r\n`
    : `202 slot info:\r\nslot id: ${id}\r\nslot name: sd${id}\r\nstatus: ${sd[id] != null ? 'mounted' : 'empty'}\r\nvolume name: ${sd[id] || ''}\r\nrecording time: ${sd[id] != null ? 9000 : 0}\r\n\r\n`;
  net.createServer(s => {
    s.on('error', () => {});
    if (Date.now() < downUntil) { s.destroy(); return; }
    socks.add(s);
    log(tag, 'client connected'); s.on('close', () => { socks.delete(s); log(tag, 'client disconnected'); });
    s.write('500 connection info:\r\nprotocol version: 1.13\r\nmodel: HyperDeck Studio HD Plus\r\n\r\n');
    let buf = '';
    s.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); let m;
        if (l === 'device info') s.write(`204 device info:\r\nmodel: HyperDeck Studio HD Plus\r\nsoftware version: ${modern ? '8.4' : '7.1'}\r\nslot count: 3\r\n\r\n`);
        else if (l === 'transport info') {
          const tc = dfOut ? tcString(frames()).replace(/:(\d\d)$/, ';$1') : tcString(frames());
          s.write(`208 transport info:\r\nstatus: ${status}\r\nslot id: 3\r\n${modern ? `device name: ${usbDev}\r\n` : ''}display timecode: ${tc}\r\ntimecode: ${tc}\r\nvideo format: ${vformat}\r\n${modern ? `input video format: ${vinput}\r\n` : ''}\r\n`);
        } else if ((m = l.match(/^slot info: slot id: (\d)/))) s.write(slotInfo(+m[1]));
        else if (l === 'external drive list') {
          if (modern) s.write(`226 external drive info:\r\ndevice: ${usbDev}\r\n\r\n`); else s.write('100 syntax error\r\n');
        } else if ((m = l.match(/^slot info: device: (\S+)/))) {
          s.write(`202 slot info:\r\nslot id: 3\r\nslot name: external\r\ndevice name: ${m[1]}\r\nstatus: mounted\r\nvolume name: ${usbName}\r\nrecording time: 12000\r\n\r\n`);
        } else if (l === 'record') {
          if (status !== 'record') { tcBase = frames(); recSince = Date.now(); status = 'record'; const n = clips().length + 1; clips().push({ name: `${conf['record prefix'] || 'HyperDeck'}_${String(n).padStart(4, '0')}`, startF: tcBase, dur: null }); }
          s.write('200 ok\r\n'); log(tag, 'record');
        }
        else if (l === 'stop') { if (status === 'record') { const c = clips()[clips().length - 1]; if (c && c.dur == null) c.dur = frames() - c.startF; } tcBase = frames(); status = 'stopped'; s.write('200 ok\r\n'); log(tag, 'stop'); }
        else if (l === 'clips get') {
          if (!clipsOk) { s.write('100 syntax error\r\n'); continue; }
          s.write(`205 clips info:\r\nclip count: ${clips().length}\r\n${clips().map((c, i) => `${i + 1}: ${c.name} ${tcString(c.startF)} ${tcString(clipDur(c))}\r\n`).join('')}\r\n`);
        }
        else if ((m = l.match(/^MOCKCLIPS (\d+|on|off)$/))) {
          if (m[1] === 'off' || m[1] === 'on') clipsOk = m[1] === 'on';
          else for (let k = 0; k < +m[1]; k++) { const n = clips().length + 1; clips().push({ name: `FILL_${String(n).padStart(4, '0')}`, startF: n * 300, dur: 300 }); }
          s.write('200 ok\r\n'); log(tag, `clips: ${m[1]}`);
        }
        else if (l.startsWith('configuration: record prefix:')) { conf['record prefix'] = l.slice('configuration: record prefix:'.length).trim(); s.write('200 ok\r\n'); log(tag, l); }
        else if (l === 'configuration') s.write(`211 configuration:\r\naudio input: ${conf['audio input']}\r\nvideo input: ${conf['video input']}\r\nfile format: ${codec}\r\naudio input channels: ${conf['audio input channels']}\r\ntimecode input: ${conf['timecode input']}\r\nrecord prefix: ${conf['record prefix']}\r\n\r\n`);
        else if ((m = l.match(/^configuration: file format: (\S+)$/))) { // like a Studio HD Plus
          if (status === 'record') { s.write('150 invalid state\r\n'); log(tag, 'codec change refused: recording'); }
          else if (!MOCK_CODECS.includes(m[1])) { s.write('151 invalid codec\r\n'); log(tag, `codec ${m[1]} refused: invalid codec`); }
          else if (codecReset) { // "changes to the file format may require the deck to reset": 213, then it closes the connection
            codec = m[1]; s.write('213 deck rebooting\r\n'); log(tag, `codec set to ${codec}, restarting`);
            setTimeout(() => drop(codecReset), 100);
          }
          else { codec = m[1]; s.write('200 ok\r\n'); log(tag, `codec set to ${codec}`); }
        }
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
            if (!f.slot || f.slot === 3) { usbName = name; clipsOn[name] = []; } else sd[f.slot] = name;
            s.fmt = null; s.write('200 ok\r\n'); log(tag, 'format done', f.slot ? `slot ${f.slot}` : 'USB', name);
          }, 2500);
          else s.write('161 invalid token\r\n');
        }
        // mock only: rename a drive, or make this deck shorten the names it formats
        else if ((m = l.match(/^MOCKNAME (?:slot (\d) )?(\S+)$/))) { if (m[1] && +m[1] !== 3) sd[+m[1]] = m[2]; else usbName = m[2]; s.write('200 ok\r\n'); log(tag, 'drive renamed', m[1] ? `slot ${m[1]}` : 'USB', m[2]); }
        else if ((m = l.match(/^MOCKDROP (\d+)( STOP)?$/))) { // STOP: it also stops recording a second after it drops
          s.write('200 ok\r\n'); setTimeout(() => drop(+m[1] || 5000), 50);
          if (m[2]) setTimeout(() => { if (status === 'record') { tcBase = frames(); status = 'stopped'; log(tag, 'stopped recording while off the network'); } }, 1050);
        }
        else if ((m = l.match(/^MOCKTC (\d\d)[:;](\d\d)[:;](\d\d)[:;](\d\d)$/))) { // jump its timecode (a deck on other timecode)
          tcBase = ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 30 + +m[4]; recSince = Date.now(); s.write('200 ok\r\n'); log(tag, `timecode set to ${tcString(tcBase)}`);
        }
        else if ((m = l.match(/^MOCKDF ([01])$/))) { dfOut = m[1] === '1'; s.write('200 ok\r\n'); log(tag, `reports ${dfOut ? 'drop-frame' : 'non-drop'} timecode`); }
        else if ((m = l.match(/^MOCKNUDGE (-?\d+)$/))) { tcBase += +m[1]; s.write('200 ok\r\n'); log(tag, `timecode moved ${m[1]} frames`); }
        else if (l === 'MOCKSYNC') { const f = frames(); for (const set of tcSync) set(f); s.write('200 ok\r\n'); log(tag, `every mock deck's timecode set to ${tcString(f)} (MOCKSYNC)`); }
        else if ((m = l.match(/^MOCKRESET (\d+)$/))) { codecReset = +m[1]; s.write('200 ok\r\n'); log(tag, codecReset ? `a codec change restarts it (off the network for ${codecReset / 1000} s)` : 'a codec change no longer restarts it'); }
        else if ((m = l.match(/^MOCKCONF ([a-z ]+):\s*(.*)$/)) && m[1] in conf) { conf[m[1]] = m[2]; s.write('200 ok\r\n'); log(tag, `${m[1]} set to ${m[2]} on the front panel`); }
        else if ((m = l.match(/^MOCKINPUT (\S+)$/))) { // the picture on its input: none, or a format (the deck follows it)
          vinput = m[1]; if (vinput !== 'none') vformat = vinput; s.write('200 ok\r\n'); log(tag, vinput === 'none' ? 'video input unplugged' : `video input ${vinput}`);
        }
        else if ((m = l.match(/^MOCKCODEC (\S+)$/))) { codec = m[1]; s.write('200 ok\r\n'); log(tag, `codec changed on the front panel to ${codec}`); }
        else if ((m = l.match(/^MOCKCUT (\d+)$/))) { cutTo = +m[1]; s.write('200 ok\r\n'); log(tag, cutTo ? `formats keep only ${cutTo} characters of a name` : 'formats keep the whole name'); }
        else s.write('100 syntax error\r\n');
      }
    });
  }).listen(port, () => log(`${tag} ${modern ? 'current firmware + USB' : 'older firmware'}${sd[1] ? ' + SD card in slot 1' : ''}, drive ${usbName}`));
}

// ---------- TASCAM DA-6400 (TELNET, TCP 23) ----------
function tascam(port, password = 'DA-6400') {
  // timecode as a mock HyperDeck's: from --tc, running while recording, counted from record-ready (the
  // monitor sends Record 600 ms after it, while the decks start at once: on a shared generator they'd agree)
  let mecha = '10', busy = false, tcBase = TC_START, recSince = 0, readyAt = 0;
  const frames = () => mecha === '81' ? tcBase + Math.floor((Date.now() - recSince) * 0.02997) : tcBase;
  tcSync.push(f => { tcBase = f; recSince = Date.now(); });
  net.createServer(s => {
    s.on('error', () => {}); // (also on a second client turned away: it may reset the connection)
    if (busy) { s.end('Another User Already Connected\r\n'); return; }
    busy = true; s.on('close', () => { busy = false; });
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
        else if (c === '5814') { const f = frames(); send(`D814${p2(Math.floor(f / 108000) % 24)}${p2(Math.floor(f / 1800) % 60)}${p2(Math.floor(f / 30) % 60)}${p2(f % 30)}`); }
        else if (c === '5813') send('D81302150000');
        else if (c === '0F') send('8F0130');
        else if (c === '7F1001') send('FF1081002401' + '0005');
        else if (c === '7F0800FF') send('FF08800100' + '1'.repeat(48) + '0'.repeat(16));
        else if (c === '7F0850FF') send('FF08D0480000');
        else if (c === '7F0822FF') send('FF08A224');
        else if (c === '1301') { mecha = '82'; readyAt = Date.now(); send('F600'); log('TASCAM rec ready'); }
        else if (c === '1300') { if (mecha === '82') { mecha = '81'; recSince = readyAt || Date.now(); send('F600'); } log('TASCAM record'); }
        else if (c === '10') { tcBase = frames(); mecha = '10'; log('TASCAM stop'); }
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
    const l = String(d).trim(), m = l.match(/^fast (\d+)(?: (\d+))?$/i), n = l.match(/^name (\d+) (\S+)$/i), dk = l.match(/^deck (\d+) (drop|up)$/i);
    if (/^tsl /i.test(l)) { if (!tslCommand(l)) log('TSL: commands are cut N, mix N ms, box A B, key on, key off, on N, off N, hold, auto, fast N ms, mode 3.1|5.0 udp|tcp'); }
    else if (/^atem /i.test(l)) { if (!atemCommand(l)) log('ATEM: commands are cut N [me], mix N ms [me], pvw N [me], tbar N pos [me], tbar off, key K on|off [me], dsk K on|off, box A B [C D], name N text, hold, auto, fast N ms, drop, up'); }
    else if (m) fastCuts(+m[1], +m[2] || 80);
    else if (/^auto$/i.test(l)) { auto = true; log('vMix: cutting every 1.5 s again'); }
    else if (n) { if (decks[+n[1]]) decks[+n[1]].setName(n[2]); else log(`there's no mock deck ${n[1]}`); }
    else if (dk) { if (decks[+dk[1]]) decks[+dk[1]][dk[2].toLowerCase()](0); else log(`there's no mock deck ${dk[1]}`); }
  });
}

const decksArg = process.argv.indexOf('--decks');
const DECKS = decksArg > 0 ? Math.max(3, Math.min(20, parseInt(process.argv[decksArg + 1], 10) || 3)) : 3;
for (let n = 1; n <= DECKS; n++) hyperdeck(19900 + n, n !== 2);
tascam(19923);
tascam(19924);
vmix([18099, 18100]);

// ---------- TSL switcher (sends tally to the monitor) ----------
function tslSender() {
  const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
  const st = { v: arg('--tsl') === '5.0' ? '5.0' : '3.1', tcp: process.argv.includes('--tsl-tcp'), port: +(arg('--tsl-port') || 40001), refresh: 3000 };
  const names = { 1: 'CAM 1', 2: 'CAM 2', 3: 'CAM 3', 4: 'LOWER 3RD', 5: 'GFX FULL', 6: 'VT 1' };
  const on = new Set([1]); let pvw = 2, auto = true, fast = 0, timers = [];
  const udp = require('dgram').createSocket('udp4');
  let tcp = null, tcpUp = false;
  const tcpConnect = () => {
    if (!st.tcp) return;
    tcp = net.connect(st.port, '127.0.0.1', () => { tcpUp = true; log(`TSL: TCP connected to the monitor on ${st.port}`); sendAll(); });
    tcp.on('error', () => {}); tcp.on('close', () => { if (tcpUp) log('TSL: TCP connection closed'); tcpUp = false; setTimeout(tcpConnect, 1000); });
  };
  const msg31 = id => { const b = Buffer.alloc(18, 0x20); b[0] = 0x80 + id; b[1] = (on.has(id) ? 1 : 0) | (id === pvw && !on.has(id) ? 2 : 0) | 0x30; b.write((names[id] || '').slice(0, 16), 2, 'latin1'); return b; };
  const pkt50 = ids => {
    const d = ids.map(id => { const t = Buffer.from(names[id] || '', 'latin1'), lamp = on.has(id) ? 1 : id === pvw ? 2 : 0, h = Buffer.alloc(6); h.writeUInt16LE(id, 0); h.writeUInt16LE(lamp | lamp << 2 | lamp << 4 | 3 << 6, 2); h.writeUInt16LE(t.length, 4); return Buffer.concat([h, t]); });
    const body = Buffer.concat([Buffer.from([0, 0, 0, 0]), ...d]), p = Buffer.alloc(2); p.writeUInt16LE(body.length, 0);
    return Buffer.concat([p, body]);
  };
  const dle = b => { const out = [0xfe, 0x02]; for (const c of b) { out.push(c); if (c === 0xfe) out.push(0xfe); } return Buffer.from(out); };
  const sendRaw = b => { if (st.tcp) { if (tcpUp) tcp.write(b); } else udp.send(b, st.port, '127.0.0.1'); };
  const send = ids => {
    if (!ids.length) return;
    if (st.v === '3.1') sendRaw(Buffer.concat(ids.map(msg31)));
    else sendRaw(st.tcp ? dle(pkt50(ids)) : pkt50(ids));
  };
  const sendAll = () => send(Object.keys(names).map(Number));
  const set = (add, del) => { const ch = new Set([...add, ...del]); for (const id of del) on.delete(id); for (const id of add) on.add(id); send([...ch]); };
  const cut = n => { const old = [...on].filter(x => x !== n), was = pvw; pvw = old[0] || pvw; set([n], old); if (was !== pvw && !old.includes(was) && was !== n) send([was]); }; // the old preview's lamp goes off too
  const mix = (n, ms) => { const old = [...on].filter(x => x !== n); set([n], []); timers.push(setTimeout(() => set([], old), ms)); };
  const seq = [() => cut(2), () => cut(1), () => mix(3, 1000), () => set([4], []), () => set([], [4]), () => cut(5), () => cut(1), () => set([2], []), null, null, () => set([], [1]), () => cut(6), () => cut(1)];
  let k = 0;
  setInterval(() => { if (auto && !fast) { const f = seq[k++ % seq.length]; if (f) f(); } }, 2000);
  setInterval(() => { if (st.refresh) sendAll(); }, 3000);
  const fastCuts = (n, ms) => { if (fast) return; fast = n; const iv = setInterval(() => { cut(on.has(1) ? 2 : 1); if (--fast <= 0) { clearInterval(iv); auto = false; log('TSL: fast cuts done, holding'); } }, ms); };
  const command = l => {
    let m; const w = l.trim().split(/\s+/), c = (w[0] || '').toUpperCase(), n = w.slice(1).map(Number);
    if (c === 'CUT') cut(n[0]);
    else if (c === 'MIX') mix(n[0], n[1] || 1000);
    else if (c === 'ON') set([n[0]], []);
    else if (c === 'OFF') set([], [n[0]]);
    else if (c === 'BOX') set(n, []);
    else if (c === 'ALLOFF') set([], [...on]);
    else if (c === 'HOLD') { auto = false; timers.forEach(clearTimeout); timers = []; }
    else if (c === 'AUTO') auto = true;
    else if (c === 'FAST') fastCuts(n[0] || 100, n[1] || 80);
    else if (c === 'REFRESH') st.refresh = n[0] || 0;
    else if (c === 'RAW') sendRaw(Buffer.from(w[1] || '', 'hex'));
    else if (c === 'NAME') { names[n[0]] = w.slice(2).join(' '); send([n[0]]); }
    else if (c === 'MODE') {
      st.v = w[1] === '5.0' ? '5.0' : '3.1'; const t = /tcp/i.test(w[2] || ''); st.port = +(w[3] || st.port);
      if (tcp) { tcp.removeAllListeners('close'); tcp.destroy(); tcp = null; tcpUp = false; }
      st.tcp = t; tcpConnect(); log(`TSL: now ${st.v} over ${t ? 'TCP' : 'UDP'} to ${st.port}`);
    } else if ((m = l.match(/^KEY (ON|OFF)$/i))) set(m[1].toUpperCase() === 'ON' ? [4] : [], m[1].toUpperCase() === 'ON' ? [] : [4]);
    else return false;
    return true;
  };
  net.createServer(s => {
    s.on('error', () => {});
    let buf = '';
    s.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) s.write(command(l) ? 'OK\r\n' : 'ERROR\r\n'); } });
  }).listen(19940, '127.0.0.1', () => log(`TSL: sending ${st.v} over ${st.tcp ? 'TCP' : 'UDP'} to 127.0.0.1:${st.port} (control on 19940)`));
  tcpConnect();
  return l => { const m = l.match(/^tsl (.+)$/i); return m ? command(m[1]) : false; };
}
const tslCommand = tslSender();

// ---------- ATEM switcher (UDP 9910, the protocol the monitor reads through the atem-connection library) ----------
// Only what the monitor reads: version, topology, input names, program and preview, transitions, keys,
// DSKs and SuperSource boxes. A 2 M/E switcher: inputs 1–8 cameras, 9 GFX, 10 VT 1; M/E 2's program
// (10020) can be put on M/E 1 (re-entry); SuperSource 6000 starts with boxes CAM 1 and CAM 2.
function atemMock() {
  const dgram = require('dgram');
  const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
  const port = +(arg('--atem-port') || 9910);
  const inputs = { 0: ['Black', 'BLK', 1], 1000: ['Color Bars', 'BARS', 2], 2001: ['Color 1', 'COL1', 3], 2002: ['Color 2', 'COL2', 3],
    3010: ['Media Player 1', 'MP1', 4], 3011: ['Media Player 1 Key', 'MP1K', 5], 3020: ['Media Player 2', 'MP2', 4], 3021: ['Media Player 2 Key', 'MP2K', 5],
    6000: ['SuperSource', 'SSRC', 6], 9: ['GFX', 'GFX', 0], 10: ['VT 1', 'VT1', 0],
    10010: ['Program', 'PGM', 128], 10011: ['Preview', 'PVW', 128], 10020: ['ME 2 Program', 'M2PG', 128], 10021: ['ME 2 Preview', 'M2PV', 128] };
  for (let i = 1; i <= 8; i++) inputs[i] = [`CAM ${i}`, `CAM${i}`, 0];
  const me = [{ pgm: 1, pvw: 2, inT: false, pos: 0, keys: [false, false], fill: [9, 3010] }, { pgm: 3, pvw: 4, inT: false, pos: 0, keys: [false, false], fill: [9, 3020] }];
  const dsk = [{ on: false, fill: 3010, cut: 3011 }, { on: false, fill: 3020, cut: 3021 }];
  const boxes = [{ en: true, src: 1 }, { en: true, src: 2 }, { en: false, src: 3 }, { en: false, src: 4 }];
  const cmd = (name, body) => { const b = Buffer.alloc(8 + body.length); b.writeUInt16BE(b.length, 0); b.write(name, 4, 'ascii'); body.copy(b, 8); return b; };
  const C = {
    ver: () => { const b = Buffer.alloc(4); b.writeUInt16BE(2, 0); b.writeUInt16BE(30, 2); return cmd('_ver', b); }, // protocol 2.30 (8.1.1)
    pin: () => { const b = Buffer.alloc(44); b.write('Mock ATEM 2 M/E', 0, 'latin1'); return cmd('_pin', b); },
    top: () => { const b = Buffer.alloc(28); [2, 24, 2, 6, 0, 2, 1, 1, 4, 1, 1, 1].forEach((v, i) => { b[i] = v; }); return cmd('_top', b); },
    meC: k => cmd('_MeC', Buffer.from([k, 2, 0, 0])),
    inPr: id => { const [n, s, t] = inputs[id], b = Buffer.alloc(36); b.writeUInt16BE(+id, 0); b.write(n.slice(0, 19), 2, 'latin1'); b.write(s.slice(0, 4), 22, 'latin1'); b.writeUInt16BE(t ? 0 : 1, 28); b[32] = t; b[34] = 0x1f; b[35] = 3; return cmd('InPr', b); },
    prgI: k => { const b = Buffer.alloc(4); b[0] = k; b.writeUInt16BE(me[k].pgm, 2); return cmd('PrgI', b); },
    prvI: k => { const b = Buffer.alloc(8); b[0] = k; b.writeUInt16BE(me[k].pvw, 2); return cmd('PrvI', b); },
    trSS: k => cmd('TrSS', Buffer.from([k, 0, 1, 0, 1, 0, 0, 0])), // mix, background
    trPs: k => { const b = Buffer.alloc(8); b[0] = k; b[1] = me[k].inT ? 1 : 0; b[2] = me[k].inT ? 15 : 0; b.writeUInt16BE(me[k].pos, 4); return cmd('TrPs', b); },
    keBP: (k, i) => { const b = Buffer.alloc(20); b[0] = k; b[1] = i; b.writeUInt16BE(me[k].fill[i], 6); b.writeUInt16BE(me[k].fill[i], 8); return cmd('KeBP', b); },
    keOn: (k, i) => cmd('KeOn', Buffer.from([k, i, me[k].keys[i] ? 1 : 0, 0])),
    dskB: i => { const b = Buffer.alloc(8); b[0] = i; b.writeUInt16BE(dsk[i].fill, 2); b.writeUInt16BE(dsk[i].cut, 4); return cmd('DskB', b); },
    dskS: i => cmd('DskS', Buffer.from([i, dsk[i].on ? 1 : 0, 0, 0, 0, 0, 0, 0])),
    ssbp: j => { const b = Buffer.alloc(24); b[1] = j; b[2] = boxes[j].en ? 1 : 0; b.writeUInt16BE(boxes[j].src, 4); return cmd('SSBP', b); },
    inCm: () => cmd('InCm', Buffer.from([1, 0, 0, 0])),
  };
  const dump = () => [C.ver(), C.pin(), C.top(), C.meC(0), C.meC(1), ...Object.keys(inputs).map(C.inPr),
    ...[0, 1].flatMap(k => [C.prgI(k), C.prvI(k), C.trSS(k), C.trPs(k), C.keBP(k, 0), C.keBP(k, 1), C.keOn(k, 0), C.keOn(k, 1)]),
    C.dskB(0), C.dskB(1), C.dskS(0), C.dskS(1), ...[0, 1, 2, 3].map(C.ssbp), C.inCm()];
  const sock = dgram.createSocket('udp4'), clients = new Map();
  let sessN = 0, drop = false;
  const pkt = (cl, flags, payload = Buffer.alloc(0)) => {
    const b = Buffer.alloc(12 + payload.length);
    b.writeUInt16BE((flags << 11) | b.length, 0); b.writeUInt16BE(cl.sess, 2);
    if (flags & 1) { cl.id = (cl.id + 1) % 32768; b.writeUInt16BE(cl.id, 10); }
    payload.copy(b, 12); sock.send(b, cl.port, cl.addr);
  };
  const send = (cl, cmds) => { let cur = [], len = 0; for (const b of cmds) { if (len + b.length > 1300 && cur.length) { pkt(cl, 1, Buffer.concat(cur)); cur = []; len = 0; } cur.push(b); len += b.length; } if (cur.length) pkt(cl, 1, Buffer.concat(cur)); };
  const out = cmds => { if (!drop) for (const cl of clients.values()) if (cl.ready) send(cl, cmds); };
  sock.on('message', (b, r) => {
    if (b.length < 12 || drop) return;
    const key = `${r.address}:${r.port}`, flags = b[0] >> 3;
    let cl = clients.get(key);
    if (flags & 2) { // hello: a new connection
      cl = { addr: r.address, port: r.port, sess: b.readUInt16BE(2), id: 0, last: Date.now(), ready: false };
      clients.set(key, cl);
      const h = Buffer.alloc(20); h.writeUInt16BE((2 << 11) | 20, 0); h.writeUInt16BE(cl.sess, 2); h[12] = 2; sock.send(h, r.port, r.address);
      log(`ATEM: connection from ${key}`);
      return;
    }
    if (!cl) return;
    cl.last = Date.now();
    if (!cl.ready && flags & 16) { cl.ready = true; cl.sess = 0x8000 + (++sessN % 0x7fff); send(cl, dump()); }
    if (flags & 1) { const a = Buffer.alloc(12); a.writeUInt16BE((16 << 11) | 12, 0); a.writeUInt16BE(cl.sess, 2); a.writeUInt16BE(b.readUInt16BE(10), 4); sock.send(a, r.port, r.address); cl.cmds = (cl.cmds || 0) + 1; log(`ATEM: ${key} sent a command packet (${b.length - 12} bytes): ${b.subarray(12, 20).toString('latin1').replace(/[^ -~]/g, '.')}`); }
  });
  setInterval(() => {
    for (const [k, cl] of clients) {
      if (Date.now() - cl.last > 6000) { clients.delete(k); log(`ATEM: ${k} disconnected`); continue; }
      if (cl.ready && !drop) pkt(cl, 1); // keepalive: the client answers each with an ack
    }
  }, 500);
  sock.bind(port, '127.0.0.1', () => log(`ATEM: listening on UDP 127.0.0.1:${port} (control on 19950)`));
  // ---- what the switcher does ----
  let timers = [], auto = true, fast = 0;
  const later = (ms, fn) => timers.push(setTimeout(fn, ms));
  const cut = (n, k = 0) => { const m = me[k]; if (m.pgm === n) return; m.pvw = m.pgm; m.pgm = n; out([C.prgI(k), C.prvI(k)]); };
  const mix = (n, ms, k = 0) => {
    const m = me[k], t0 = Date.now(); m.pvw = n; m.inT = true; m.pos = 0; out([C.prvI(k), C.trPs(k)]);
    const step = () => { const p = Math.min(1, (Date.now() - t0) / ms); if (p < 1) { m.pos = Math.round(p * 10000); out([C.trPs(k)]); later(40, step); } else { const o = m.pgm; m.pgm = n; m.pvw = o; m.inT = false; m.pos = 0; out([C.prgI(k), C.prvI(k), C.trPs(k)]); } };
    later(40, step);
  };
  const seq = [() => cut(2), () => cut(1), () => mix(3, 1000), () => { me[0].keys[0] = true; out([C.keOn(0, 0)]); }, () => { me[0].keys[0] = false; out([C.keOn(0, 0)]); },
    () => cut(6000), () => cut(1), () => { dsk[0].on = true; out([C.dskS(0)]); }, () => { dsk[0].on = false; out([C.dskS(0)]); }, () => cut(9), () => cut(10020), () => cut(1)];
  let s = 0;
  setInterval(() => { if (auto && !fast && clients.size) seq[s++ % seq.length](); }, 2000);
  const command = l => {
    const w = l.trim().split(/\s+/), c = (w[0] || '').toUpperCase(), n = w.slice(1).map(Number), k = x => Math.max(0, Math.min(1, (x || 1) - 1));
    if (c === 'CUT') cut(n[0], k(n[1]));
    else if (c === 'PVW') { me[k(n[1])].pvw = n[0]; out([C.prvI(k(n[1]))]); }
    else if (c === 'MIX') mix(n[0], n[1] || 1000, k(n[2]));
    else if (c === 'TBAR') { const m = me[k(n[2])]; if (/^off$/i.test(w[1])) { m.inT = false; m.pos = 0; } else { m.pvw = n[0]; m.inT = true; m.pos = n[1] || 5000; } out([C.prvI(k(n[2])), C.trPs(k(n[2]))]); }
    else if (c === 'KEY') { const m = me[k(n[2])], i = Math.max(0, Math.min(1, (n[0] || 1) - 1)); m.keys[i] = /^on$/i.test(w[2]); out([C.keOn(k(n[2]), i)]); }
    else if (c === 'DSK') { const i = Math.max(0, Math.min(1, (n[0] || 1) - 1)); dsk[i].on = /^on$/i.test(w[2]); out([C.dskS(i)]); }
    else if (c === 'BOX') { boxes.forEach((b, j) => { b.en = j < n.length && n[j] > 0; if (b.en) b.src = n[j]; }); out([0, 1, 2, 3].map(C.ssbp)); }
    else if (c === 'NAME') { const id = n[0]; inputs[id] = [w.slice(2).join(' '), (inputs[id] || [])[1] || 'SRC', (inputs[id] || [])[2] || 0]; out([C.inPr(id)]); }
    else if (c === 'HOLD') { auto = false; timers.forEach(clearTimeout); timers = []; }
    else if (c === 'AUTO') auto = true;
    else if (c === 'FAST') { if (fast) return true; fast = n[0] || 100; const iv = setInterval(() => { cut(me[0].pgm === 1 ? 2 : 1); if (--fast <= 0) { clearInterval(iv); auto = false; log('ATEM: fast cuts done, holding'); } }, n[1] || 80); }
    else if (c === 'DROP') { drop = true; log('ATEM: not answering (the monitor should show it offline and reconnect)'); }
    else if (c === 'UP') { drop = false; log('ATEM: answering again'); }
    else if (c === 'RAWCMD') out([Buffer.from(w[1] || '', 'hex')]);
    else return false;
    return true;
  };
  net.createServer(sk => {
    sk.on('error', () => {});
    let buf = '';
    sk.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) sk.write(command(l) ? 'OK\r\n' : 'ERROR\r\n'); } });
  }).listen(19950, '127.0.0.1');
  return l => { const m = l.match(/^atem (.+)$/i); return m ? command(m[1]) : false; };
}
const atemCommand = atemMock();
