#!/usr/bin/env node
// WPT Record Monitor — monitors and controls HyperDecks, a TASCAM DA-6400 and
// REAPER, follows vMix program tally, and writes an edit decision list.
// No dependencies: Node 18.15+.
//
//   node server.js                 use ./config.json
//   node server.js my-show.json    use another config
//   node server.js --demo          simulated devices + simulated vMix
//   node server.js --debug         also print raw TASCAM / vMix traffic

'use strict';
const net = require('net');
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const args = process.argv.slice(2);
const DEMO = args.includes('--demo');
const DEBUG = args.includes('--debug');
let cfgPath = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, 'config.json'));
if (DEMO && !fs.existsSync(cfgPath)) cfgPath = path.join(__dirname, 'config.example.json');
if (!fs.existsSync(cfgPath)) {
  console.error(`\nNo config file at ${cfgPath}\nCopy config.example.json to config.json and put your device IPs in it.\n`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const W = Object.assign({ lowRemainingMinutes: 30, criticalRemainingMinutes: 10, staleTimecodeSeconds: 3 }, cfg.warnings || {});
const POLL = cfg.pollMs || 250;
const SLOW = cfg.slowPollMs || 5000;
const TIMEOUT = cfg.timeoutMs || 4000;
const EDL_CFG = Object.assign({ fps: 29.97, dropFrame: null, folder: 'edl', splitAt999: false, recordStart: null }, cfg.edl || {});
const EDL_DIR = path.resolve(path.dirname(cfgPath), EDL_CFG.folder);
// edl.splitAt999: true writes the .edl in 999-event parts instead of one file.
// edl.recordStart: "01:00:00:00" starts the EDL timeline there instead of following line timecode.
const SPLIT = !!EDL_CFG.splitAt999;
let REC_START = EDL_CFG.recordStart || null;
if (REC_START && !/^\d\d[:;]\d\d[:;]\d\d[:;]\d\d$/.test(REC_START)) {
  console.error(`\nconfig: edl.recordStart "${REC_START}" isn't a timecode like 01:00:00:00, so the EDL follows line timecode.\n`);
  REC_START = null;
}
const RUNTIME = path.join(path.dirname(cfgPath), 'runtime-state.json');

// ---------- persistent runtime state (armed, bypass, names, vMix mapping) ----------
let runtime = { armed: cfg.startArmed !== false, bypass: {}, showName: cfg.showName || 'WPT', vmixMap: {}, prefix: {}, edlRef: '', edlOffset: 0, names: {}, labels: {} };
for (const d of cfg.devices) if (d.vmixInput) runtime.vmixMap[d.id] = d.vmixInput;
try { runtime = Object.assign(runtime, JSON.parse(fs.readFileSync(RUNTIME, 'utf8'))); } catch {}
const saveRuntime = () => fs.writeFile(RUNTIME, JSON.stringify(runtime, null, 2), () => {});

const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);
const pad = (n, w = 2) => String(n).padStart(w, '0');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const secToTc = (s, fps) => {
  const f = Math.floor((s % 1) * fps); s = Math.floor(s);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(f)}`;
};
const bytesPerSec = d => (d.channels || 2) * (d.sampleRate || 48000) * ((d.bitDepth || 24) / 8);
const safeName = (s, max = 64) => String(s || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, max);

// ---------- timecode math (NDF + drop frame) ----------
const NOM = Math.round(EDL_CFG.fps);
function tcToFrames(tc, df) {
  const [h, m, s, f] = tc.split(/[:;.]/).map(Number);
  let fr = (h * 3600 + m * 60 + s) * NOM + f;
  if (df) { const d = NOM / 15, tm = h * 60 + m; fr -= d * (tm - Math.floor(tm / 10)); }
  return fr;
}
function framesToTc(fr, df) {
  const d = NOM / 15;
  const day = NOM * 86400 - (df ? d * (1440 - 144) : 0);
  fr = ((Math.round(fr) % day) + day) % day;
  if (df) {
    const per10 = NOM * 600 - d * 9, per1 = NOM * 60 - d;
    const D = Math.floor(fr / per10), M = fr % per10;
    fr += d * 9 * D + (M > d ? d * Math.floor((M - d) / per1) : 0);
  }
  const f = fr % NOM, s = Math.floor(fr / NOM) % 60, m = Math.floor(fr / (NOM * 60)) % 60, h = Math.floor(fr / (NOM * 3600));
  return `${pad(h)}:${pad(m)}:${pad(s)}${df ? ';' : ':'}${pad(f)}`;
}
const dayFrames = df => NOM * 86400 - (df ? (NOM / 15) * (1440 - 144) : 0);
// like framesToTc, but past midnight it carries on (24:00:00:00, 24:00:01:00 …) instead of going back to 00
function framesToTcLong(fr, df) {
  fr = Math.max(0, Math.round(fr));
  const day = dayFrames(df), days = Math.floor(fr / day), tc = framesToTc(fr - days * day, df);
  return days ? pad(+tc.slice(0, 2) + 24 * days) + tc.slice(2) : tc;
}
const isDf = tc => EDL_CFG.dropFrame != null ? !!EDL_CFG.dropFrame : (tc ? tc.includes(';') : (NOM !== EDL_CFG.fps && NOM % 30 === 0));
function todTc(ms, df) {
  const t = new Date(ms), sec = t.getHours() * 3600 + t.getMinutes() * 60 + t.getSeconds() + t.getMilliseconds() / 1000;
  return framesToTc(df ? Math.floor(sec * EDL_CFG.fps) : Math.floor(sec * NOM), df);
}

class Device {
  constructor(c) {
    this.c = c;
    this.s = {
      id: c.id, name: c.name, type: c.type, group: c.group || '', host: c.host,
      online: false, state: 'unknown', stateLabel: '—', recording: false,
      timecode: null, remainingSec: null, remainingNote: '', detail: '', model: '', error: 'connecting…',
      slots: [], caps: [],
    };
    this._tc = null; this._tcAt = Date.now(); this._tcRxAt = 0;
  }
  set(patch) { Object.assign(this.s, patch); }
  noteTc(tc) {
    if (tc !== this._tc) { this._tc = tc; this._tcAt = Date.now(); }
    this._tcRxAt = Date.now();
    this.s.timecode = tc;
  }
  // timecode at a given moment, extrapolated from the last reading while rolling
  tcAt(ms) {
    if (!this._tc || !this.s.online) return null;
    const df = isDf(this._tc);
    if (!this.s.recording) return framesToTc(tcToFrames(this._tc, df), df);
    const elapsed = Math.max(0, ms - this._tcRxAt) / 1000;
    return framesToTc(tcToFrames(this._tc, df) + Math.round(elapsed * EDL_CFG.fps), df);
  }
  async do(b) { throw new Error('not supported on this device'); }
  snapshot() {
    const s = Object.assign({}, this.s);
    s.bypassed = !!runtime.bypass[s.id];
    s.vmixInput = runtime.vmixMap[s.id] || null;
    s.prefix = runtime.prefix[s.id] || '';
    s.renamed = !!runtime.names[s.id];
    s.label = runtime.labels[s.id] || '';
    s.tcStale = s.recording && s.online && (Date.now() - this._tcAt) / 1000 > W.staleTimecodeSeconds;
    const issues = [];
    let level = 'ok';
    const bump = l => { if (l === 'alarm' || (l === 'warn' && level === 'ok')) level = l; };
    if (!s.online) { issues.push('OFFLINE'); bump(runtime.armed ? 'alarm' : 'warn'); }
    else if (!s.recording) { issues.push('NOT RECORDING'); if (runtime.armed) bump('alarm'); }
    if (s.online && s.remainingSec != null) {
      const m = s.remainingSec / 60;
      if (m < W.criticalRemainingMinutes) { issues.push('MEDIA CRITICAL'); bump('alarm'); }
      else if (m < W.lowRemainingMinutes) { issues.push('MEDIA LOW'); bump('warn'); }
    }
    if (s.tcStale) { issues.push('TC NOT ADVANCING'); bump('warn'); }
    if (!runtime.armed && s.online && !s.recording && level === 'ok') level = 'idle';
    if (s.bypassed) level = 'bypass';
    s.level = level; s.issues = issues;
    return s;
  }
}

// ---------- line-based TCP base with reconnect, backoff + watchdog ----------
class TcpDevice extends Device {
  start() { this.fails = 0; this.connect(); }
  connect() {
    clearTimeout(this._retry);
    this.buf = '';
    const sock = this.sock = net.createConnection({ host: this.c.host, port: this.c.port });
    sock.setNoDelay(true); sock.setKeepAlive(true, 2000);
    sock.on('connect', () => { this.lastRx = Date.now(); this.onConnect(); });
    sock.on('data', d => { this.lastRx = Date.now(); this.onData(d); });
    sock.on('error', e => this.set({ error: e.code || e.message }));
    sock.on('close', () => this.drop());
    this._wd = setInterval(() => {
      if (this.s.online && Date.now() - this.lastRx > (this.watchdogMs || TIMEOUT)) { this.set({ error: 'no response' }); sock.destroy(); }
    }, 1000);
    this._connTimer = setTimeout(() => {
      if (!this.s.online) { if (this.s.error === 'connecting…') this.set({ error: 'timed out' }); sock.destroy(); }
    }, this.connectTimeout || TIMEOUT);
  }
  drop() {
    if (this._dropped === this.sock) return;
    this._dropped = this.sock;
    const wasOnline = this.s.online;
    if (wasOnline) log(`${this.c.name}: disconnected${this.s.error ? ' (' + this.s.error + ')' : ''}`);
    clearInterval(this._wd); clearInterval(this._fast); clearInterval(this._slow); clearTimeout(this._connTimer);
    this._fast = this._slow = null;
    this.set({ online: false, recording: false, state: 'offline', stateLabel: 'OFFLINE' });
    this.onDrop && this.onDrop();
    this.fails = wasOnline ? 0 : this.fails + 1;
    const delay = this.nextRetry || Math.min(2000 * 2 ** Math.min(this.fails, 3), 15000);
    this.nextRetry = 0;
    if (!this.stopped) this._retry = setTimeout(() => this.connect(), delay);
  }
  write(str) { if (this.sock && this.sock.writable) this.sock.write(str); }
  stop() { this.stopped = true; clearTimeout(this._retry); if (this.sock) this.sock.destroy(); }
}

// ---------- Blackmagic HyperDeck Ethernet Protocol (TCP 9993) ----------
// Every command we send goes into a FIFO; each reply below 500 answers the oldest
// command that can accept it (5xx are unsolicited notifications). Media are keyed by
// device name when the deck reports one, so a USB drive seen both as "slot 3" and as an
// external device is counted once.
const HD_STATES = { record: 'REC', play: 'PLAY', preview: 'PREVIEW', stopped: 'STOPPED', forward: 'FWD', rewind: 'REW', jog: 'JOG', shuttle: 'SHUTTLE' };
const EXPECT = { transport: 208, slot: 202, dev: 202, devinfo: 204, extlist: 226, user: 0 };
class HyperDeck extends TcpDevice {
  constructor(c) { super(c); this.s.caps = ['record', 'stop', 'prefix', 'format']; }
  onConnect() {
    this.media = {}; this.extDevices = []; this.extSupported = true; this.slotCount = 2;
    this.block = null; this.fifo = []; this.awaitToken = null; this.activeKey = null;
    this.q('device info', { kind: 'devinfo' });
    this._fast = setInterval(() => { if (!this.formatting && this.fifo.length < 20) this.q('transport info', { kind: 'transport' }); }, POLL);
    this._slow = setInterval(() => this.pollMedia(), Math.max(2000, POLL * 8));
    setTimeout(() => this.pollMedia(), 300);
  }
  onDrop() { (this.fifo || []).forEach(e => e.reject && e.reject(new Error('disconnected'))); this.fifo = []; }
  q(line, e) { e.line = line; e.at = Date.now(); this.fifo.push(e); this.write(line + '\r\n'); }
  pollMedia() {
    if (this.formatting || this.fifo.length > 30) return;
    for (let i = 1; i <= this.slotCount; i++) this.q(`slot info: slot id: ${i}`, { kind: 'slot', slot: i });
    if (this.extSupported) this.q('external drive list', { kind: 'extlist' });
    for (const dev of this.extDevices) this.q(`slot info: device: ${dev}`, { kind: 'dev', device: dev });
  }
  // user command: resolves with the 200/216 reply, rejects on 1xx
  cmd(line, timeoutMs = 5000) {
    if (!this.s.online) return Promise.reject(new Error('offline'));
    return new Promise((resolve, reject) => {
      const e = { kind: 'user', resolve, reject };
      e.t = setTimeout(() => { this.fifo = this.fifo.filter(x => x !== e); reject(new Error('no reply')); }, timeoutMs);
      log(`${this.c.name} >> ${line}`);
      this.q(line, e);
    });
  }
  take(code) {
    const accepts = e => (code >= 100 && code < 200) || (e.kind === 'user' ? code === 200 || code === 216 : EXPECT[e.kind] === code);
    const i = this.fifo.findIndex(accepts);
    if (i < 0) return null;
    const e = this.fifo[i];
    // polls older than this reply never got answered: drop them to resync.
    // User commands are never dropped here: they wait for their own reply or time out.
    this.fifo = this.fifo.filter((x, j) => j > i || (j < i && x.kind === 'user'));
    return e;
  }
  onData(d) {
    this.buf += d.toString('utf8');
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, ''); this.buf = this.buf.slice(i + 1);
      if (this.awaitToken && line.trim() && !/^\d{3} /.test(line) && !line.includes(':')) {
        const r = this.awaitToken; this.awaitToken = null; r.token = line.trim(); this.reply(r); continue;
      }
      if (this.block) {
        if (line === '') { const b = this.block; this.block = null; this.reply(b); }
        else {
          const k = line.indexOf(':');
          if (k > 0) { const key = line.slice(0, k).trim(), val = line.slice(k + 1).trim(); this.block.f[key] = val; this.block.list.push([key, val]); }
        }
      } else if (/^\d{3}( |$)/.test(line)) {
        const code = +line.slice(0, 3);
        if (code === 216) { this.awaitToken = { code, text: line, f: {}, list: [] }; continue; }
        if (line.endsWith(':')) this.block = { code, text: line, f: {}, list: [] };
        else this.reply({ code, text: line, f: {}, list: [] });
      }
    }
  }
  reply(r) {
    const { code, f } = r;
    if (!this.s.online) { this.set({ online: true, error: '' }); log(`${this.c.name}: online`); }
    const e = code < 500 ? this.take(code) : null;
    if (e && e.kind === 'user') {
      clearTimeout(e.t);
      if (code >= 100 && code < 200) e.reject(new Error(r.text.replace(/^\d{3}\s*/, '') || `error ${code}`));
      else e.resolve(r);
      return;
    }
    if (code >= 100 && code < 200) { if (e && e.kind === 'extlist') this.extSupported = false; return; }
    if (code === 500 || code === 204) {
      if (f.model) this.set({ model: f.model });
      if (f['slot count']) this.slotCount = Math.min(+f['slot count'] || 2, 8);
    } else if (code === 208 || code === 508) {
      if (f.status) this.set({ state: f.status, stateLabel: HD_STATES[f.status] || f.status.toUpperCase(), recording: f.status === 'record' });
      const tc = f['display timecode'] || f.timecode;
      if (tc) this.noteTc(tc);
      if (f['device name']) this.activeKey = 'dev:' + f['device name'];
      else if (f['slot id'] && f['slot id'] !== 'none') this.activeKey = this.keyForSlot(f['slot id']);
      this.updateRemaining();
    } else if (code === 226) {
      this.extDevices = r.list.filter(([k]) => k === 'device').map(([, v]) => v).filter(Boolean);
    } else if (code === 202 || code === 502) {
      const dev = f['device name'] || (e && e.kind === 'dev' ? e.device : '');
      const slot = f['slot id'] && f['slot id'] !== 'none' ? +f['slot id'] : (e && e.slot) || null;
      const ext = !!(e && e.kind === 'dev') || this.extDevices.includes(dev);
      const key = dev ? 'dev:' + dev : 'slot:' + slot;
      if (!dev && !slot) return;
      if (dev && slot) delete this.media['slot:' + slot];
      const prev = this.media[key] || {};
      this.media[key] = {
        key, slot, device: dev, ext: ext || prev.ext || false,
        mounted: f.status === 'mounted', name: f['volume name'] || '', sec: +f['recording time'] || 0,
        slotName: f['slot name'] || '',
      };
      this.updateRemaining();
    }
  }
  keyForSlot(id) { const m = Object.values(this.media).find(x => String(x.slot) === String(id)); return m ? m.key : 'slot:' + id; }
  updateRemaining() {
    const all = Object.values(this.media).sort((a, b) => (a.ext - b.ext) || ((a.slot || 99) - (b.slot || 99)));
    const slots = all.map(m => ({
      key: m.key, slot: m.slot, device: m.device, ext: m.ext, mounted: m.mounted, name: m.name, active: m.key === this.activeKey,
      label: m.ext ? `USB ${m.device}` : `Slot ${m.slot}${m.slotName ? ' (' + m.slotName + ')' : ''}`,
    }));
    const mounted = all.filter(m => m.mounted);
    if (!mounted.length) { this.set({ slots, remainingSec: slots.length ? 0 : null, remainingNote: 'no media', detail: '' }); return; }
    const act = this.media[this.activeKey];
    this.set({
      slots, remainingSec: mounted.reduce((a, m) => a + m.sec, 0),
      remainingNote: mounted.length === 1 ? (mounted[0].ext ? 'USB' : '1 slot') : `${mounted.length} drives`,
      detail: act ? `${act.ext ? 'USB' : 'Slot ' + act.slot}${act.name ? ' · ' + act.name : ''}` : '',
    });
  }
  async do(b) {
    if (b.action === 'record') { if (this.s.recording) return 'already recording'; await this.cmd('record'); this.set({ recording: true, state: 'record', stateLabel: 'REC' }); return 'recording'; }
    if (b.action === 'stop') { if (!this.s.recording) return 'already stopped'; await this.cmd('stop'); this.set({ recording: false, state: 'stopped', stateLabel: 'STOPPED' }); return 'stopped'; }
    if (b.action === 'prefix') {
      const name = safeName(b.name);
      if (!name) throw new Error('empty name');
      await this.cmd(`configuration: record prefix: ${name}`);
      runtime.prefix[this.c.id] = name; saveRuntime();
      return `next clips named ${name}…`;
    }
    if (b.action === 'format') {
      const live = await new Promise((resolve, reject) => {
        const e = { kind: 'transport', resolve: null };
        const t = setTimeout(() => reject(new Error('no reply')), 3000);
        const iv = setInterval(() => { if (!this.fifo.includes(e)) { clearInterval(iv); clearTimeout(t); resolve(this.s.state); } }, 20);
        this.q('transport info', e);
      });
      if (live === 'record' || this.s.recording) throw new Error('refused: deck is recording');
      const fsType = b.filesystem === 'HFS+' ? 'HFS+' : 'exFAT';
      const jobs = (b.slots || []).filter(j => j && (j.slot || j.device));
      if (!jobs.length) throw new Error('no drives chosen');
      const done = [];
      this.watchdogMs = 330000; this.formatting = true;
      try {
      for (const j of jobs) {
        const vol = safeName(j.name, fsType === 'exFAT' ? 11 : 27) || 'Untitled';
        const target = j.device ? `device: ${j.device}` : `slot id: ${+j.slot}`;
        const what = j.device ? `USB ${j.device}` : `slot ${j.slot}`;
        const prep = await this.cmd(`format: ${target} prepare: ${fsType} name: ${vol}`, 8000).catch(e => { throw new Error(`${what}: ${e.message}`); });
        if (!prep.token) throw new Error(`${what}: no format token returned`);
        await this.cmd(`format: confirm: ${prep.token}`, 300000).catch(e => { throw new Error(`${what}: ${e.message}`); });
        log(`${this.c.name}: ${what} formatted ${fsType} "${vol}"`);
        done.push(`${what} → ${vol}`);
      }
      } finally { this.watchdogMs = 0; this.formatting = false; this.lastRx = Date.now(); }
      setTimeout(() => this.pollMedia(), 1500);
      return `formatted ${done.join(', ')}`;
    }
    return super.do(b);
  }
}

// ---------- TASCAM DA-6400 TELNET protocol (TCP 23) ----------
// Login (owner's manual): connect, press Enter → "Enter Password" → send password
// → "Login Successful". Default password is DA-6400 (case-sensitive).
const TC_MECHA = { '00': 'NO MEDIA', '10': 'STOPPED', '11': 'PLAY', '12': 'PAUSED', '28': 'CUE', '29': 'REVIEW', '81': 'REC', '82': 'REC READY', '83': 'WRITING', 'FF': 'OTHER' };
const FS = { '44': 44100, '48': 48000, '88': 88200, '96': 96000 };
const dec4 = s => parseInt(s[2] + s[3] + s[0] + s[1], 10); // TASCAM digit order: tens, ones, thousands, hundreds
class Tascam extends TcpDevice {
  constructor(c) { super(c); this.connectTimeout = TIMEOUT * 2; this.s.caps = ['record', 'stop', 'prefix', 'format']; }
  dbg(dir, data) { if (DEBUG) log(`${this.c.name} ${dir}`, JSON.stringify(String(data))); }
  write(str) { this.dbg('>>', str); super.write(str); }
  onConnect() {
    this.q = []; this.phase = 'login'; this.sentPw = false; this.acks = [];
    this.mediaMB = null; this.armed = null; this.fs = null; this.bits = null; this.recRemain = null;
    this.set({ error: 'waiting for password prompt' });
    clearInterval(this._tx);
    this._tx = setInterval(() => { // ≥20 ms between commands
      if (this.phase !== 'ready') return;
      const c = this.q.shift(); if (c) this.write('0' + c + '\n\r');
    }, 30);
    this.write('\r\n'); // the unit shows "Enter Password" after Enter is pressed
    clearTimeout(this._nudge);
    this._nudge = setTimeout(() => { if (this.phase === 'login' && !this.sentPw) this.write('\r\n'); }, 1500);
  }
  onDrop() { clearInterval(this._tx); clearTimeout(this._nudge); this.phase = 'closed'; (this.acks || []).forEach(a => a.reject(new Error('disconnected'))); this.acks = []; }
  send(c) { if (this.q.length < 40 && !this.q.includes(c)) this.q.push(c); }
  sendNow(c) { log(`${this.c.name} >> 0${c}`); this.q.unshift(c); }
  waitAck(key, timeoutMs) {
    return new Promise((resolve, reject) => {
      const a = { key, resolve, reject };
      a.t = setTimeout(() => { this.acks = this.acks.filter(x => x !== a); reject(new Error('no acknowledgement')); }, timeoutMs);
      this.acks.push(a);
    });
  }
  fail(msg, retryMs) {
    log(`${this.c.name}: ${msg}`);
    this.set({ error: msg }); this.nextRetry = retryMs; this.sock.destroy();
  }
  startPolling() {
    if (this.phase === 'ready') return;
    this.phase = 'ready'; this.fails = 0;
    this.set({ online: true, error: '' }); log(`${this.c.name}: online`);
    this.send('0F');
    this._fast = setInterval(() => { this.send('50'); this.send('5814'); if (this.s.recording) this.send('5813'); }, POLL);
    const slow = () => { this.send('7F1001'); this.send('7F0800FF'); this.send('7F0850FF'); this.send('7F0822FF'); };
    this._slow = setInterval(slow, SLOW); slow();
  }
  onData(d) {
    // strip telnet IAC negotiation and refuse every option, so the unit isn't left waiting
    const bytes = [];
    for (let i = 0; i < d.length; i++) {
      if (d[i] !== 0xff) { bytes.push(d[i]); continue; }
      const cmd = d[i + 1], opt = d[i + 2];
      if (cmd === 0xfd) this.sock.write(Buffer.from([0xff, 0xfc, opt]));      // DO   → WONT
      else if (cmd === 0xfb) this.sock.write(Buffer.from([0xff, 0xfe, opt])); // WILL → DONT
      if (cmd === 0xfa) { while (i < d.length && !(d[i] === 0xff && d[i + 1] === 0xf0)) i++; i++; }
      else if (cmd === 0xff) { bytes.push(0xff); i++; }
      else i += 2;
    }
    const text = Buffer.from(bytes).toString('utf8');
    if (text) this.dbg('<<', text);
    this.buf += text;

    if (this.phase === 'login') {
      if (/another user/i.test(this.buf)) return this.fail('another client is already connected (DA-6400 Control app, Companion, or a second copy of this monitor?)', 15000);
      if (/login fail|incorrect|invalid/i.test(this.buf)) return this.fail('login failed: check "password" in config.json (default DA-6400)', 10000);
      if (/login success/i.test(this.buf)) { this.buf = this.buf.slice(this.buf.search(/login success/i)).replace(/^[^\r\n]*/, ''); this.startPolling(); }
      else if (/password/i.test(this.buf) && !this.sentPw) {
        this.sentPw = true; this.buf = '';
        this.set({ error: 'logging in…' });
        this.write((this.c.password ?? 'DA-6400') + '\r\n');
        return;
      } else if (/^0[0-9A-F]{2}/m.test(this.buf)) this.startPolling();
      else return;
    }
    const lines = this.buf.split(/[\r\n]+/); this.buf = lines.pop();
    for (const l of lines) this.parse(l.trim());
  }
  parse(l) {
    if (l.length < 3 || l[0] !== '0') return;
    const cmd = l.slice(1, 3), data = l.slice(3);
    if (cmd === 'D0') {
      const code = data.slice(0, 2);
      this.set({ state: code, stateLabel: TC_MECHA[code] || code, recording: code === '81' });
      this.updateRemaining();
    } else if (cmd === 'D8' && data.length >= 10) {
      const mode = data.slice(0, 2), t = data.slice(2, 10);
      const tc = `${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}:${t.slice(6, 8)}`;
      if (mode === '14') this.noteTc(tc);
      if (mode === '13') { const [h, m, s] = tc.split(':').map(Number); this.recRemain = h * 3600 + m * 60 + s; this.updateRemaining(); }
    } else if (cmd === 'F6') { this.send('50'); }
    else if (cmd === '8F') { this.set({ model: `DA-6400 v${+data.slice(0, 2)}.${data.slice(2, 4)}` }); }
    else if (cmd === 'FF') {
      const key = data.slice(0, 4), p = data.slice(4);
      const ack = this.acks.find(a => a.key === key);
      if (ack) {
        const st = p.slice(-2);
        if (st === '00') return; // execution started — wait for the end
        this.acks = this.acks.filter(x => x !== ack); clearTimeout(ack.t);
        return st === '12' ? ack.reject(new Error('unit reported failure (NG)')) : ack.resolve(st);
      }
      if (key === '1081' && p.length >= 10) { this.mediaMB = dec4(p.slice(2, 6)) * 1024 + dec4(p.slice(6, 10)); this.updateRemaining(); }
      else if (key === '0880') { this.armed = (p.slice(4).match(/1/g) || []).length; this.updateRemaining(); }
      else if (key === '08D0') this.fs = FS[p.slice(0, 2)] || this.fs;
      else if (key === '08A2') this.bits = +p.slice(0, 2) || this.bits;
    }
  }
  updateRemaining() {
    const ch = this.armed || this.c.channels || 64;
    const detail = `${ch} ch armed · ${((this.fs || this.c.sampleRate || 48000) / 1000)}k/${this.bits || this.c.bitDepth || 24}`;
    if (this.s.recording && this.recRemain != null) { this.set({ remainingSec: this.recRemain, remainingNote: 'media', detail }); return; }
    if (this.mediaMB == null) return;
    const bps = ch * (this.fs || this.c.sampleRate || 48000) * ((this.bits || this.c.bitDepth || 24) / 8);
    this.set({ remainingSec: Math.floor(this.mediaMB * 1048576 / bps), remainingNote: `${(this.mediaMB / 1024).toFixed(0)} GB free`, detail });
  }
  async do(b) {
    if (!this.s.online) throw new Error('offline');
    if (b.action === 'record') {
      if (this.s.recording) return 'already recording';
      if (this.s.state !== '82') { this.sendNow('1301'); await sleep(600); } // record ready first
      this.sendNow('1300');
      await sleep(1500);
      if (!this.s.recording) throw new Error('did not enter record — check armed tracks and media');
      return 'recording';
    }
    if (b.action === 'stop') {
      if (!this.s.recording && this.s.state !== '82') return 'already stopped';
      this.sendNow('10'); await sleep(1000);
      return this.s.recording ? 'stop sent' : 'stopped';
    }
    if (b.action === 'prefix') {
      const name = safeName(b.name, 31);
      if (!name) throw new Error('empty name');
      this.sendNow('7F086011');          // FILE NAME: user word
      this.sendNow('7F082A' + name);     // USER WORD
      runtime.prefix[this.c.id] = name; saveRuntime();
      return `file names set to ${name}`;
    }
    if (b.action === 'format') {
      if (this.s.recording || this.s.state === '82') throw new Error('refused: unit is recording or in record ready');
      const ack = this.waitAck('10C4', 180000);
      this.sendNow('7F10440000');        // quick format, SSD
      await ack;
      log(`${this.c.name}: SSD formatted`);
      return 'SSD formatted (quick)';
    }
    return super.do(b);
  }
  stop() { if (this.phase === 'ready') this.write('exit\r\n'); super.stop(); }
}

// ---------- REAPER web interface (HTTP) ----------
const RP_STATES = { 0: 'STOPPED', 1: 'PLAY', 2: 'PAUSED', 5: 'REC', 6: 'REC PAUSED' };
class Reaper extends Device {
  constructor(c) { super(c); this.s.caps = ['record', 'stop']; }
  start() {
    this.fails = 0;
    this._fast = setInterval(() => this.poll(), POLL);
    if (this.c.recordPath) { this.disk(); setInterval(() => this.disk(), SLOW); }
    else this.set({ remainingNote: 'set recordPath' });
  }
  get(p) {
    return new Promise((resolve, reject) => {
      const headers = {};
      if (this.c.username) headers.Authorization = 'Basic ' + Buffer.from(`${this.c.username}:${this.c.password || ''}`).toString('base64');
      const req = http.get({ host: this.c.host, port: this.c.port || 8080, path: p, headers, timeout: TIMEOUT }, res => {
        let body = ''; res.on('data', c => body += c);
        res.on('end', () => res.statusCode === 200 ? resolve(body) : reject(new Error(`HTTP ${res.statusCode}`)));
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', e => reject(new Error(e.code || e.message)));
    });
  }
  async poll() {
    if (this.busy) return; this.busy = true;
    try {
      const body = await this.get('/_/TRANSPORT');
      const line = body.split('\n').find(l => l.startsWith('TRANSPORT'));
      if (!line) throw new Error('bad reply');
      const [, ps, pos, , posStr] = line.split('\t');
      const st = +ps;
      if (!this.s.online) log(`${this.c.name}: online`);
      this.fails = 0;
      this.set({ online: true, error: '', state: String(st), stateLabel: RP_STATES[st] || `STATE ${st}`, recording: st === 5, model: 'REAPER' });
      this.noteTc(/^\d+:\d\d:\d\d:\d\d$/.test(posStr || '') ? posStr.padStart(11, '0') : secToTc(+pos || 0, this.c.fps || 30));
    } catch (e) { this.fail(e.message); }
    this.busy = false;
  }
  fail(err) {
    if (++this.fails >= 3) {
      if (this.s.online) log(`${this.c.name}: offline (${err})`);
      this.set({ online: false, recording: false, state: 'offline', stateLabel: 'OFFLINE', error: err });
    }
  }
  async disk() {
    try {
      const st = await fs.promises.statfs(this.c.recordPath);
      const free = st.bavail * st.bsize;
      this.set({ remainingSec: Math.floor(free / bytesPerSec(this.c)), remainingNote: `${(free / 1073741824).toFixed(0)} GB free`, detail: `${this.c.channels} ch · ${this.c.sampleRate / 1000}k/${this.c.bitDepth}` });
    } catch (e) { this.set({ remainingSec: null, remainingNote: 'path unreadable' }); }
  }
  async do(b) {
    if (!this.s.online) throw new Error('offline');
    if (b.action === 'record') { if (this.s.recording) return 'already recording'; await this.get('/_/1013'); return 'recording'; }
    if (b.action === 'stop') { if (!this.s.recording) return 'already stopped'; await this.get('/_/1016'); return 'stopped'; }
    return super.do(b);
  }
}

// ---------- vMix TCP API (port 8099): program tally ----------
class VMix extends TcpDevice {
  constructor(c) { super(Object.assign({ id: 'vmix', name: 'vMix', port: 8099 }, c)); this.program = null; this.inputs = {}; this.tally = ''; }
  onConnect() {
    this.bbuf = Buffer.alloc(0); this.xmlLen = 0;
    this.set({ online: true, error: '' }); log('vMix: online');
    this.write('SUBSCRIBE TALLY\r\nSUBSCRIBE ACTS\r\nXML\r\nXMLTEXT vmix/active\r\n');
    this._fast = setInterval(() => this.write('XMLTEXT vmix/active\r\n'), 500); // backstop for missed ACTS events
    this._slow = setInterval(() => this.write('XML\r\n'), 5000);                 // input titles
  }
  onData(d) {
    this.bbuf = Buffer.concat([this.bbuf, d]);
    for (;;) {
      if (this.xmlLen) {
        if (this.bbuf.length < this.xmlLen) return;
        const x = this.bbuf.subarray(0, this.xmlLen).toString('utf8');
        this.bbuf = this.bbuf.subarray(this.xmlLen); this.xmlLen = 0; this.onXml(x); continue;
      }
      const i = this.bbuf.indexOf(10); if (i < 0) return;
      const line = this.bbuf.subarray(0, i).toString('utf8').replace(/\r$/, ''); this.bbuf = this.bbuf.subarray(i + 1);
      if (DEBUG && !/^XMLTEXT OK \d+$/.test(line)) log('vMix <<', line);
      const m = line.match(/^XML (\d+)$/); if (m) { this.xmlLen = +m[1]; continue; }
      let a;
      if ((a = line.match(/^TALLY OK (\d*)/))) this.tally = a[1];
      else if ((a = line.match(/^ACTS OK Input (\d+) 1/))) this.setProgram(+a[1]);
      else if ((a = line.match(/^XMLTEXT OK (\d+)$/))) this.setProgram(+a[1]);
    }
  }
  onXml(x) {
    const dec = s => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const inputs = {};
    for (const tag of x.match(/<input\s[^>]*>/g) || []) {
      const n = tag.match(/\snumber="(\d+)"/), t = tag.match(/\stitle="([^"]*)"/);
      if (n) inputs[n[1]] = t ? dec(t[1]) : `Input ${n[1]}`;
    }
    if (Object.keys(inputs).length) this.inputs = inputs;
    const act = x.match(/<active>(\d+)<\/active>/); if (act) this.setProgram(+act[1]);
  }
  setProgram(n, at = Date.now()) {
    if (!n || n === this.program) return;
    this.program = n;
    try { edl.onCut(n, at); } catch (e) { log(`EDL: error logging the cut to vMix ${n}: ${e.message}`); } // never stop the server
  }
  title(n) { return this.inputs[n] || (n ? `Input ${n}` : ''); }
  info() {
    return {
      configured: true, online: this.s.online, error: this.s.error, host: this.c.host,
      program: this.program, programTitle: this.title(this.program), tally: this.tally,
      inputs: Object.entries(this.inputs).map(([n, t]) => ({ n: +n, title: t })),
    };
  }
}

// ---------- EDL files: append-only, and a failed write never stops the server ----------
// Text that can't be written (file open in Excel, network folder gone, disk full) waits in memory
// and is saved with the next cut or the 3-second retry. If the file on disk isn't what was last
// written (deleted, moved, or a write cut short), it is written again in full from memory.
const WRITE_ERR = {
  EBUSY: 'locked by another program (open in Excel?)', EPERM: 'locked or read-only (open in Excel?)',
  EACCES: 'no permission to write there', ENOENT: 'folder not found', ENOSPC: 'disk full', EROFS: 'drive is read-only',
};
class LogFile {
  constructor(file) { this.file = file; this.text = ''; this.savedChars = 0; this.savedBytes = 0; this.error = ''; }
  get name() { return path.basename(this.file); }
  get unsaved() { return this.savedChars < this.text.length; }
  add(s) { this.text += s; this.flush(); }
  flush() {
    if (!this.unsaved) return true;
    try {
      let size = -1;
      try { size = fs.statSync(this.file).size; } catch {}
      if (size > 0 && size === this.savedBytes) {
        const more = this.text.slice(this.savedChars);
        fs.appendFileSync(this.file, more);
        this.savedBytes += Buffer.byteLength(more);
      } else {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file, this.text);
        this.savedBytes = Buffer.byteLength(this.text);
      }
      this.savedChars = this.text.length;
      if (this.error) { log(`EDL: ${this.name} is saving again, nothing lost`); this.error = ''; }
      return true;
    } catch (e) {
      const why = WRITE_ERR[e.code] || e.code || e.message;
      if (why !== this.error) log(`EDL: CAN'T SAVE ${this.name}: ${why}. Cuts are kept in memory and saved as soon as the file can be written.`);
      this.error = why;
      return false;
    }
  }
}

// ---------- EDL logger ----------
// Record TC = line TC. Past midnight it carries on as 24:00:00:00, 24:00:01:00 … so the timeline
// stays in order (or the timeline starts at edl.recordStart, if set). One .edl per show, with
// 4-digit event numbers after 999 (or 999-event parts with edl.splitAt999). Each event is written
// once, when the next cut gives it an out point; the last one at Stop. Nothing is rewritten.
const edl = {
  active: false, events: [], name: '', startedAt: 0, txt: null, cmx: [], open: [], df: false, days: 0,
  deckFor(input) { return devices.filter(d => +runtime.vmixMap[d.c.id] === +input); },
  refDeck() { return devices.find(d => d.c.id === runtime.edlRef && d.s.online && d._tc); },
  stamp(ms) {
    const ref = this.refDeck();
    const off = +runtime.edlOffset || 0;
    let lineTc = ref ? ref.tcAt(ms) : null;
    const df = isDf(lineTc || (devices.find(d => d._tc) || {})._tc);
    if (!lineTc) lineTc = todTc(ms, df);
    if (off) lineTc = framesToTc(tcToFrames(lineTc, df) + off, df);
    return { lineTc, df, refStill: !!(ref && !ref.s.recording) };
  },
  newFile(name) { const f = new LogFile(path.join(EDL_DIR, name)); this.open.push(f); return f; },
  start() {
    if (this.active) return;
    const t = new Date();
    const stem = `${safeName(runtime.showName) || 'SHOW'}_${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}_${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}`;
    let name = stem;
    for (let i = 2; fs.existsSync(path.join(EDL_DIR, name + '.txt')); i++) name = `${stem}-${i}`; // never overwrite a log
    this.name = name; this.events = []; this.cmx = []; this.days = 0; this.df = false;
    this.active = true; this.startedAt = Date.now();
    this.open = this.open.filter(f => f.unsaved); // an earlier log that still couldn't be saved keeps retrying
    this.txt = this.newFile(name + '.txt');
    const ref = this.refDeck();
    this.txt.add([
      `EDIT LOG — ${runtime.showName}`,
      `Started ${t.toLocaleString()}`,
      `Line TC source: ${ref ? ref.c.name + ' timecode' : 'computer time of day'}${runtime.edlOffset ? `  (offset ${runtime.edlOffset} frames)` : ''}`,
      `ISO TC = timecode on the deck recording that camera at the moment of the cut`,
      '',
      'DECKS',
      ...devices.map(d => `  ${d.c.name.padEnd(14)}${(runtime.labels[d.c.id] || '').padEnd(20)}${runtime.vmixMap[d.c.id] ? 'vMix input ' + runtime.vmixMap[d.c.id] : ''}`),
      '',
      ['#', 'TIME OF DAY ', 'LINE TC    ', 'ISO TC     ', 'vMIX', 'vMIX INPUT TITLE        ', 'ISO DECK(S)'].join('\t'),
      '',
    ].join('\r\n'));
    log(`EDL: logging to ${this.txt.file}`);
    if (vmix && vmix.program) this.onCut(vmix.program, Date.now(), true);
  },
  stop() {
    if (!this.active) return;
    const now = Date.now();
    this.active = false;
    const { lineTc } = this.stamp(now);
    const last = this.events[this.events.length - 1];
    if (last) this.writeEvent(last, this.place(lineTc).abs);
    this.txt.add(`\r\nEND\t${new Date(now).toTimeString().slice(0, 8)}\t${lineTc}\r\n`);
    const unsaved = this.open.filter(f => f.unsaved).map(f => f.name);
    log(`EDL: stopped (${this.events.length} events)${unsaved.length ? `. NOT SAVED YET: ${unsaved.join(', ')}; still retrying` : ''}`);
  },
  flushAll() { for (const f of this.open) f.flush(); },
  // at shutdown, anything still unsaved goes into a _recovered copy, so nothing is lost
  rescue() {
    for (const f of this.open) {
      if (f.flush()) continue;
      const copy = f.name.replace(/\.(txt|edl)$/, '_recovered.$1');
      const where = [path.join(path.dirname(f.file), copy), path.join(__dirname, copy)].find(p => { try { fs.writeFileSync(p, f.text); return true; } catch { return false; } });
      log(where ? `EDL: ${f.name} could not be saved; a full copy is in ${where}` : `EDL: ${f.name} COULD NOT BE SAVED ANYWHERE`);
    }
  },
  // position on the EDL timeline, in frames: line TC, counting on past midnight
  place(lineTc) {
    const DAY = dayFrames(this.df), prev = this.events[this.events.length - 1];
    let abs = tcToFrames(lineTc, this.df) + this.days * DAY, midnight = false;
    if (prev && abs < prev.abs - DAY / 2) { this.days++; abs += DAY; midnight = true; }
    if (prev && abs < prev.abs && prev.abs - abs <= NOM) abs = prev.abs; // a frame of jitter backwards: hold still
    return { abs, midnight };
  },
  recPos(abs) { return REC_START ? tcToFrames(REC_START, this.df) + abs - this.events[0].abs : abs; },
  part(n) { return SPLIT ? Math.ceil(n / 999) : 1; },
  cmxFor(n) {
    const k = this.part(n);
    if (!this.cmx[k - 1]) {
      const f = this.cmx[k - 1] = this.newFile(`${this.name}${SPLIT ? '_part' + pad(k, 2) : ''}.edl`);
      f.add(`TITLE: ${safeName(runtime.showName) || 'SHOW'}${SPLIT ? ' PART ' + pad(k, 2) : ''}\r\nFCM: ${this.df ? 'DROP FRAME' : 'NON-DROP FRAME'}\r\n\r\n`);
      if (k > 1) log(`EDL: part ${pad(k - 1, 2)} complete (999 events), now writing ${f.name}`);
    }
    return this.cmx[k - 1];
  },
  onCut(input, at, initial = false) {
    if (!this.active) return;
    const decks = this.deckFor(input);
    const { lineTc, refStill } = this.stamp(at);
    if (!this.events.length) this.df = isDf(lineTc);
    const { abs, midnight } = this.place(lineTc);
    const prev = this.events[this.events.length - 1];
    const ev = {
      n: this.events.length + 1, at, abs, input, title: vmix ? vmix.title(input) : `Input ${input}`,
      lineTc, decks: decks.map(d => ({ id: d.c.id, name: d.c.name, label: runtime.labels[d.c.id] || '', tc: d.tcAt(at), recording: d.s.recording })),
    };
    this.events.push(ev);
    const t = new Date(at);
    const tod = `${t.toTimeString().slice(0, 8)}.${pad(t.getMilliseconds(), 3)}`;
    const p = ev.decks[0];
    const deckTxt = ev.decks.length ? ev.decks.map(d => d.name + (d.label ? ` [${d.label}]` : '') + (d.recording ? '' : ' (NOT RECORDING)')).join(', ') : '— no ISO —';
    let txt = '';
    if (midnight) txt += `-- MIDNIGHT${REC_START ? '' : ': in the .edl, record timecode carries on past 23:59:59:29 as 24:00:00:00 and up'}\r\n`;
    if (SPLIT && ev.n % 999 === 1 && ev.n > 1) txt += `-- EDL PART ${pad(this.part(ev.n), 2)} STARTS: cut ${pad(ev.n, 4)} is event 001 in ${this.name}_part${pad(this.part(ev.n), 2)}.edl\r\n`;
    txt += [pad(ev.n, 4), tod, lineTc, (p && p.tc) || '--:--:--:--', String(input).padStart(4), ev.title.padEnd(24), deckTxt + (refStill ? '   [line TC deck not rolling]' : '')].join('\t') + '\r\n';
    this.txt.add(txt);
    if (prev) this.writeEvent(prev, abs); // the previous cut now has its out point
    this.cmxFor(ev.n);                    // the .edl (or a new part) exists from its first cut
    if (!initial) log(`EDL ${pad(ev.n, 4)}: vMix ${input} ${ev.title} → ${deckTxt}`);
    if (midnight) log(`EDL: passed midnight; record timecode carries on as ${framesToTcLong(this.recPos(abs), this.df)}`);
  },
  // CMX 3600: record TC = line TC, source TC = ISO deck TC. Up to 999 the event number is 3 digits
  // and two spaces; from 1000 it's 4 digits and one space, so every other column stays in place.
  writeEvent(e, endAbs) {
    const df = this.df, dur = endAbs - e.abs;
    if (dur < 1) return; // cut away again within the same frame: nothing to put on the timeline
    const recIn = this.recPos(e.abs), p = e.decks[0];
    const reel = p ? safeName(p.name).replace(/_/g, '').slice(0, 8) || 'AX' : 'AX';
    const srcIn = p && p.tc ? tcToFrames(p.tc, df) : recIn;
    const num = SPLIT ? (e.n - 1) % 999 + 1 : e.n;
    const tc = f => framesToTcLong(f, df);
    this.cmxFor(e.n).add([
      `${num < 1000 ? pad(num, 3) + '  ' : pad(num, 4) + ' '}${reel.padEnd(8)} V     C        ${tc(srcIn)} ${tc(srcIn + dur)} ${tc(recIn)} ${tc(recIn + dur)}`,
      `* FROM CLIP NAME: ${p ? p.name : 'vMix ' + e.input}`,
      `* COMMENT: ${SPLIT ? `CUT ${pad(e.n, 4)}: ` : ''}vMix input ${e.input} ${e.title}${p ? '' : ' (no ISO recording)'}${e.decks.length > 1 ? ' — also on ' + e.decks.slice(1).map(d => d.name).join(', ') : ''}`,
      '', '',
    ].join('\r\n'));
  },
  info() {
    const bad = this.open.find(f => f.error), cur = this.cmx[this.cmx.length - 1];
    return {
      active: this.active, name: this.name, startedAt: this.startedAt, count: this.events.length,
      edlFile: cur ? cur.name : this.name ? `${this.name}${SPLIT ? '_part01' : ''}.edl` : '',
      saveError: bad ? `${bad.name}: ${bad.error}` : '',
      recent: this.events.slice(-15).reverse().map(e => ({ n: e.n, at: e.at, input: e.input, title: e.title, lineTc: e.lineTc, decks: e.decks })),
    };
  },
};
setInterval(() => edl.flushAll(), 3000);

// ---------- EDL file list (grouped by show) and .zip downloads ----------
const showOf = f => f.replace(/\.(txt|edl)$/, '').replace(/_recovered$/, '').replace(/_part\d+$/, '');
const cutCache = new Map();
function cutCount(file) { // cuts in a .txt log, re-counted only when the file changes
  const st = fs.statSync(file), k = `${st.size}:${st.mtimeMs}`, c = cutCache.get(file);
  if (c && c.k === k) return c.n;
  const n = (fs.readFileSync(file, 'latin1').match(/^\d+\t/gm) || []).length;
  cutCache.set(file, { k, n });
  return n;
}
function edlShows() {
  let names = [];
  try { names = fs.readdirSync(EDL_DIR).filter(f => /\.(txt|edl)$/.test(f)); } catch { return []; }
  const shows = new Map();
  for (const name of names) {
    let st; try { st = fs.statSync(path.join(EDL_DIR, name)); } catch { continue; }
    const base = showOf(name);
    if (!shows.has(base)) shows.set(base, { base, mtime: 0, cuts: null, active: false, files: [] });
    const s = shows.get(base), part = name.match(/_part(\d+)/);
    s.files.push({ name, size: st.size, mtime: st.mtimeMs, kind: name.slice(-3), part: part ? +part[1] : null, recovered: /_recovered\./.test(name) });
    s.mtime = Math.max(s.mtime, st.mtimeMs);
  }
  for (const s of shows.values()) {
    s.files.sort((a, b) => (a.kind === 'txt' ? 0 : 1) - (b.kind === 'txt' ? 0 : 1) || (a.part || 0) - (b.part || 0) || a.recovered - b.recovered);
    const txt = s.files.find(f => f.kind === 'txt' && !f.recovered);
    s.active = edl.active && s.base === edl.name;
    try { s.cuts = s.base === edl.name ? edl.events.length : txt ? cutCount(path.join(EDL_DIR, txt.name)) : null; } catch {}
  }
  return [...shows.values()].sort((a, b) => b.mtime - a.mtime);
}
// minimal .zip writer: deflate from Node's built-in zlib, so still no dependencies
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zipFiles(files) {
  const local = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name), packed = zlib.deflateRawSync(f.data), crc = crc32(f.data), t = new Date(f.mtime || Date.now());
    const time = (t.getHours() << 11) | (t.getMinutes() << 5) | (t.getSeconds() >> 1);
    const date = ((t.getFullYear() - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate();
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    local.push(h, name, packed); central.push(c, name);
    offset += 30 + name.length + packed.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dir, end]);
}

// ---------- demo simulators ----------
class Sim extends Device {
  constructor(c) { super(c); this.s.caps = c.type === 'reaper' ? ['record', 'stop'] : ['record', 'stop', 'prefix', 'format']; }
  start() {
    const isHd = this.c.type === 'hyperdeck';
    this.t = 3600 * 13 + Math.random() * 600;
    this.rem = isHd ? 3600 * (1 + Math.random() * 4) : 3600 * 9;
    this.set({ online: true, error: '', model: isHd ? 'HyperDeck Studio HD Plus' : this.c.type === 'tascam' ? 'DA-6400 v1.30' : 'REAPER',
      recording: true, state: 'record', stateLabel: 'REC', detail: isHd ? 'USB · WPT_D2' : '64 ch armed · 48k/24',
      slots: isHd ? [
        { key: 'slot:1', slot: 1, mounted: false, name: '', label: 'Slot 1 (SD1)' },
        { key: 'slot:2', slot: 2, mounted: false, name: '', label: 'Slot 2 (SD2)' },
        { key: 'dev:usb-T7', slot: null, device: 'usb-T7_' + this.c.id, ext: true, mounted: true, name: 'WPT_D2', active: true, label: 'USB usb-T7_' + this.c.id },
      ] : [] });
    if (this.c.id === 'hd07') this.rem = 60 * 22;
    if (this.c.id === 'hd12') this.rem = 60 * 7;
    this.t = 13 * 3600; // demo decks share time-of-day style timecode
    setInterval(() => {
      const now = new Date(); this.t = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds() + now.getMilliseconds() / 1000;
      if (this.s.online && this.s.recording) this.rem = Math.max(0, this.rem - 0.25);
      this.noteTc(secToTc(this.t, NOM));
      this.set({ remainingSec: Math.floor(this.rem), remainingNote: isHd ? 'USB' : '1840 GB free' });
    }, 100);
    setInterval(() => {
      if (this.c.id === 'hd15' && Math.random() < 0.3) this.set({ online: !this.s.online, stateLabel: this.s.online ? 'OFFLINE' : 'REC', recording: !this.s.online, error: this.s.online ? 'ECONNREFUSED' : '' });
    }, 6000);
  }
  async do(b) {
    if (!this.s.online) throw new Error('offline');
    await sleep(300 + Math.random() * 400);
    if (b.action === 'record') { this.set({ recording: true, state: 'record', stateLabel: 'REC' }); return 'recording'; }
    if (b.action === 'stop') { this.set({ recording: false, state: 'stopped', stateLabel: 'STOPPED' }); return 'stopped'; }
    if (b.action === 'prefix') { if (this.c.type === 'reaper') throw new Error('not supported'); runtime.prefix[this.c.id] = safeName(b.name); saveRuntime(); return `next clips named ${safeName(b.name)}…`; }
    if (b.action === 'format') {
      if (this.s.recording) throw new Error('refused: deck is recording');
      await sleep(1500); this.rem = 3600 * 5;
      if (b.slots) this.set({ slots: this.s.slots.map(s => { const j = b.slots.find(x => (x.device && x.device === s.device) || (x.slot && +x.slot === s.slot)); return j ? Object.assign({}, s, { name: safeName(j.name, 11) }) : s; }) });
      return 'formatted (demo)';
    }
    throw new Error('not supported');
  }
}
class SimVMix extends VMix {
  start() {
    this.set({ online: true, error: '' });
    this.inputs = { 1: 'Cam 1 Wide', 2: 'Cam 2 Dealer', 3: 'Cam 3 Seat 1-3', 4: 'Cam 4 Seat 4-6', 5: 'Cam 5 Seat 7-9', 6: 'Cam 6 Jib', 7: 'Cam 7 Rail', 8: 'Cam 8 Hand', 9: 'GFX Leaderboard', 10: 'Replay' };
    this.setProgram(1);
    const cut = () => { this.setProgram(1 + Math.floor(Math.random() * 10)); setTimeout(cut, 2500 + Math.random() * 6000); };
    setTimeout(cut, 3000);
  }
  stop() {}
}

// ---------- boot ----------
const TYPES = { hyperdeck: HyperDeck, tascam: Tascam, reaper: Reaper };
const devices = cfg.devices.map(c => new (DEMO ? Sim : TYPES[c.type])(c));
const vmix = DEMO ? new SimVMix({ host: 'demo' }) : (cfg.vmix && cfg.vmix.host ? new VMix(cfg.vmix) : null);
// names changed in the interface override config.json
const applyName = (d, name) => { d.c.name = name; d.s.name = name; };
devices.forEach(d => { d.configName = d.c.name; if (runtime.names[d.c.id]) applyName(d, runtime.names[d.c.id]); });
devices.forEach(d => d.start());
if (vmix) vmix.start();

const snapshot = () => {
  const list = devices.map(d => d.snapshot());
  const active = list.filter(d => d.level !== 'bypass');
  return {
    title: cfg.title || 'RECORD MONITOR', demo: DEMO, armed: runtime.armed, now: Date.now(), warnings: W,
    showName: runtime.showName, edlRef: runtime.edlRef, edlOffset: runtime.edlOffset,
    vmix: vmix ? vmix.info() : { configured: false },
    edl: edl.info(),
    summary: {
      total: list.length, recording: active.filter(d => d.recording && d.online).length, active: active.length,
      alarms: list.filter(d => d.level === 'alarm').map(d => `${d.name} ${d.issues[0] || ''}`.trim()),
      warns: list.filter(d => d.level === 'warn').map(d => `${d.name} ${d.issues[0] || ''}`.trim()),
    },
    devices: list,
  };
};

// ---------- HTTP + server-sent events ----------
const clients = new Set();
setInterval(() => { const msg = `data: ${JSON.stringify(snapshot())}\n\n`; for (const r of clients) r.write(msg); }, 250);

const readBody = req => new Promise(res => { let b = ''; req.on('data', c => b += c); req.on('end', () => { try { res(JSON.parse(b || '{}')); } catch { res({}); } }); });
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const page = (res, f) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); fs.createReadStream(path.join(__dirname, 'public', f)).pipe(res); };

async function runCommand(b) {
  const ACTIONS = ['record', 'stop', 'prefix', 'format'];
  if (!ACTIONS.includes(b.action)) throw new Error('unknown action');
  if (b.action === 'format' && b.confirm !== 'FORMAT') throw new Error('format needs confirmation');
  if (b.action === 'format' && cfg.allowFormat === false) throw new Error('formatting is disabled in config.json');
  const targets = (b.targets || []).map(t => ({ t, d: devices.find(x => x.c.id === t.id) })).filter(x => x.d);
  log(`COMMAND ${b.action.toUpperCase()} → ${targets.map(x => x.d.c.name).join(', ')}`);
  return Promise.all(targets.map(({ t, d }) =>
    d.do(Object.assign({}, b, t)).then(msg => ({ id: d.c.id, name: d.c.name, ok: true, msg }), e => ({ id: d.c.id, name: d.c.name, ok: false, msg: e.message }))
      .then(r => { log(`  ${r.name}: ${r.ok ? 'OK' : 'FAILED'} — ${r.msg}`); return r; })));
}

const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  try {
    if (url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
      clients.add(res); req.on('close', () => clients.delete(res)); return;
    }
    if (url === '/api/state') return json(res, 200, snapshot());
    if (req.method === 'POST') {
      const b = await readBody(req);
      if (url === '/api/arm') { runtime.armed = !!b.armed; saveRuntime(); log(`show ${runtime.armed ? 'ARMED' : 'DISARMED'}`); return json(res, 200, {}); }
      if (url === '/api/bypass') { if (b.id) { if (b.bypass) runtime.bypass[b.id] = true; else delete runtime.bypass[b.id]; saveRuntime(); } return json(res, 200, {}); }
      if (url === '/api/rename') {
        const d = devices.find(x => x.c.id === b.id);
        if (!d) return json(res, 404, { error: 'no such device' });
        const name = String(b.name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24);
        if (name && name !== d.configName) runtime.names[d.c.id] = name; else delete runtime.names[d.c.id];
        applyName(d, name || d.configName); saveRuntime();
        log(`${d.c.id} renamed to "${d.c.name}"`);
        return json(res, 200, { name: d.c.name });
      }
      if (url === '/api/label') {
        if (!devices.some(x => x.c.id === b.id)) return json(res, 404, { error: 'no such device' });
        const label = String(b.label || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 32).toUpperCase();
        if (label) runtime.labels[b.id] = label; else delete runtime.labels[b.id];
        saveRuntime(); log(`${b.id} source label "${label}"`);
        return json(res, 200, { label });
      }
      if (url === '/api/show') { runtime.showName = String(b.showName || '').slice(0, 40); saveRuntime(); return json(res, 200, {}); }
      if (url === '/api/map') {
        if (b.id) { if (+b.input > 0) runtime.vmixMap[b.id] = +b.input; else delete runtime.vmixMap[b.id]; saveRuntime(); }
        return json(res, 200, {});
      }
      if (url === '/api/edl') {
        if ('ref' in b) runtime.edlRef = String(b.ref || '');
        if ('offset' in b) runtime.edlOffset = Math.max(-300, Math.min(300, parseInt(b.offset, 10) || 0));
        saveRuntime();
        if (b.action === 'start') edl.start();
        if (b.action === 'stop') edl.stop();
        return json(res, 200, edl.info());
      }
      if (url === '/api/cmd') return json(res, 200, { results: await runCommand(b) });
    }
    if (url === '/api/edl/files') {
      const shows = edlShows();
      return json(res, 200, { folder: EDL_DIR, shows: shows.slice(0, 25), more: Math.max(0, shows.length - 25) });
    }
    if (url.startsWith('/edl-zip/')) { // everything for one show in one download
      const base = path.basename(url.slice(9)).replace(/\.zip$/, '');
      const show = /^[A-Za-z0-9_-]+$/.test(base) && edlShows().find(s => s.base === base);
      if (!show) { res.writeHead(404); return res.end(); }
      edl.flushAll();
      const buf = zipFiles(show.files.map(f => ({ name: f.name, mtime: f.mtime, data: fs.readFileSync(path.join(EDL_DIR, f.name)) })));
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': buf.length, 'Content-Disposition': `attachment; filename="${base}.zip"` });
      return res.end(buf);
    }
    if (url.startsWith('/edl/')) {
      const f = path.basename(url.slice(5));
      const p = path.join(EDL_DIR, f);
      if (!/\.(txt|edl)$/.test(f) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${f}"` });
      return fs.createReadStream(p).pipe(res);
    }
    if (url === '/' || url === '/index.html') return page(res, 'index.html');
    if (url === '/control' || url === '/control.html') return page(res, 'control.html');
    res.writeHead(404); res.end();
  } catch (e) { json(res, 400, { error: e.message }); }
}).listen(cfg.httpPort || 3000, () => {
  log(`${cfg.title || 'Record monitor'} ${DEMO ? '(DEMO MODE) ' : ''}${DEBUG ? '(DEBUG) ' : ''}— monitor http://localhost:${cfg.httpPort || 3000}   control http://localhost:${cfg.httpPort || 3000}/control  (${devices.length} devices${vmix ? ', vMix' : ''})`);
  if (SPLIT || REC_START) log(`EDL: ${[SPLIT && 'split into 999-event parts', REC_START && `timeline starts at ${REC_START}`].filter(Boolean).join(', ')}`);
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE') { console.error(`\nPort ${cfg.httpPort || 3000} is already in use — the monitor is probably already running in another window. Close that one first.\n`); process.exit(1); }
  throw e;
});

// close sessions cleanly on Ctrl+C: finish the EDL, free the TASCAM's telnet slot
const shutdown = () => { try { edl.stop(); } catch {} try { edl.rescue(); } catch {} devices.forEach(d => d.stop && d.stop()); if (vmix) vmix.stop(); setTimeout(() => process.exit(0), 200); };
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
