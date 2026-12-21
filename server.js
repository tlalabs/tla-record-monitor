#!/usr/bin/env node
// TLA Record Monitor — monitors and controls HyperDecks, a TASCAM DA-6400 and
// REAPER, follows the switcher's program tally (vMix, TSL from a Carbonite, Ultrix …, or a Blackmagic
// ATEM), and writes an edit decision list.
// No dependencies (Node 18.15+), except the ATEM library (atem-connection, in node_modules), which is
// only loaded when the switcher is an ATEM.
//
//   node server.js                 use ./config.json (if there isn't one yet, set up on the Settings page)
//   node server.js my-show.json    use another config
//   node server.js --demo          simulated devices and switcher (vMix, TSL or ATEM; writes nothing but EDL logs)
//   node server.js --debug         also print raw TASCAM / switcher traffic, and save the switcher's
//                                  tally to captures/ (replay it with tools/replay-tally.js)
//   node server.js --shortcut      Windows: desktop and Start menu shortcuts that start the monitor (with
//                                  this config: add its name after); --startup also starts it at sign-in

'use strict';
const net = require('net');
const dgram = require('dgram');
const os = require('os');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
// the pure parts, in lib/ (review 6.2): no file, device or network access, so npm test can load them
const { pad, isObj } = require('./lib/util');
const TCM = require('./lib/timecode');
const { secToTc, tcToFrames, framesToTc, dayFrames, framesToTcLong } = TCM;
const NAMES = require('./lib/names');
const { safeName, NAME_MAX, clipName, FS_LIMIT, FS_KEY, ymd, fillDrive, tplPattern, nameProblem, validHost } = NAMES;
const loadOf = name => NAMES.loadOf(name, cfg.drives); // the load a volume name shows, from this show's templates
const { DEFAULTS, DECK_SETUP, DEVICE_TYPES, SW_TYPES, SRC_FIELD, SRC_WORD, SRC_RANGE, TSL_COLORS, FPS_LIST, SAMPLE_RATES, TC_RE,
  normalize, serialize, clientView, validate, FIELD, TOP, getPath, showVal, mergeSettings, hookOk, hookShow } = require('./lib/settings');

// the version: shown on every page, in the server window and in each EDL log (package.json says the same).
// Every release zip gets a new one (review 1.7): never two builds with the same number.
const VERSION = '4.0.1';
const V_SHORT = VERSION.replace(/\.0$/, ''); // 3.4
// the product's name (review 8.1): in the server window, the shortcuts, each .txt header, the start-up line and
// monitor-crash.log. A theme (Settings → Theme, review 8.2) changes the look of the pages, never this.
const PRODUCT = 'TLA Record Monitor';
// which build this is (review 1.7). build.json, written into the release zip when it's made, says the
// commit and date it was built from. Run from a git checkout instead, it's the commit there ("dev
// build": it may have changes since). Neither: "build unknown". Shown with the version in Settings →
// Advanced, the server window's first line, each .txt header and monitor-crash.log.
function buildInfo() {
  try {
    const b = JSON.parse(fs.readFileSync(path.join(__dirname, 'build.json'), 'utf8'));
    if (b && /^[0-9a-f]{7,40}$/.test(b.commit)) return { commit: b.commit.slice(0, 7), date: /^\d{4}-\d\d-\d\d$/.test(b.date) ? b.date : '', dev: false };
  } catch {}
  try {
    const git = path.join(__dirname, '.git');
    let head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    const ref = head.match(/^ref: (\S+)$/);
    if (ref) {
      const f = path.join(git, ...ref[1].split('/'));
      head = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim()
        : ((fs.readFileSync(path.join(git, 'packed-refs'), 'utf8').split(/\r?\n/).find(l => l.endsWith(' ' + ref[1])) || '').split(' ')[0]);
    }
    if (/^[0-9a-f]{40}$/.test(head)) return { commit: head.slice(0, 7), date: '', dev: true };
  } catch {}
  return { commit: '', date: '', dev: false };
}
const BUILD = buildInfo();
const BUILD_TEXT = BUILD.commit ? `${BUILD.dev ? 'dev build' : 'build'} ${BUILD.commit}${BUILD.date ? ' ' + BUILD.date : ''}` : 'build unknown';
const args = process.argv.slice(2);
const DEMO = args.includes('--demo');
const DEBUG = args.includes('--debug');
const cfgArg = args.find(a => !a.startsWith('--'));
let cfgPath = path.resolve(cfgArg || path.join(__dirname, 'config.json'));
if (DEMO && !fs.existsSync(cfgPath)) cfgPath = path.join(__dirname, 'config.example.json');
// the server window's title (Windows), so it's easy to find on the taskbar, and to tell a second copy from the show's
if (process.platform === 'win32') try {
  const away = path.dirname(cfgPath) !== __dirname ? ` — ${path.dirname(cfgPath)}` : '';
  process.title = `${PRODUCT} ${V_SHORT}${DEMO ? ' (demo)' : ''}${away}`;
} catch {}
if (cfgArg && !fs.existsSync(cfgPath)) {
  console.error(`\nNo config file at ${cfgPath}\nCheck the file name, or start with just "node server.js" and set the devices up on the Settings page.\n`);
  process.exit(2); // 2: a problem to fix first, so --keep-running doesn't start it again
}

// ---------- Windows shortcuts: node server.js --shortcut [config] (--startup: also start with Windows) ----------
// Each shortcut opens a command prompt that runs this PC's node.exe with the full path to server.js and the
// config, the same as typing it (cmd /k: the window stays open after the monitor stops, so any message stays
// readable). cmd.exe and node.exe are signed, so Smart App Control lets them run, and the shortcuts are written
// here, on this PC, so they carry no "downloaded" mark. The .lnk is written byte by byte (Microsoft's
// MS-SHLLINK format): a script tool such as PowerShell may be locked down where Smart App Control is on.
const lnkFat = d => { // FAT date and time, as shell items hold them
  const b = Buffer.alloc(4);
  if (d && d.getFullYear() >= 1980 && d.getFullYear() < 2108) {
    b.writeUInt16LE(((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(), 0);
    b.writeUInt16LE((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), 2);
  }
  return b;
};
const lnkFileTime = d => { const b = Buffer.alloc(8); if (d) b.writeBigUInt64LE(BigInt(Math.max(0, Math.round(d.getTime()))) * 10000n + 116444736000000000n); return b; };
const lnkU16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const lnkU32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const lnkAnsi = s => Buffer.from(s.replace(/[^\x20-\x7e]/g, '?') + '\0', 'latin1');
const lnkWide = s => Buffer.from(s + '\0', 'utf16le');
// target: the program, a full Windows path (C:\Program Files\nodejs\node.exe); stat(p): fs.Stats or null;
// lnkDir: the folder the shortcut goes in, for the relative path to the program (what Windows uses if the
// ID list doesn't lead to it)
function shellLink({ target, args = '', workDir = '', desc = '', icon = '', lnkDir = '', stat = () => null }) {
  const parts = target.split('\\').filter(Boolean), drive = (parts[0] || '').toUpperCase();
  if (!/^[A-Z]:$/.test(drive) || parts.length < 2) throw new Error(`the program for a shortcut has to be on a drive letter (C:\\…), not ${target}`);
  let rel = '';
  if (/^[A-Za-z]:\\/.test(lnkDir) && lnkDir[0].toUpperCase() === drive[0]) { // only on the same drive
    rel = path.win32.relative(lnkDir, target);
    if (!rel.startsWith('..\\')) rel = '.\\' + rel; // Windows writes .\ for a path down from the folder
  }
  for (const [what, v] of [['description', desc], ['relative path', rel], ['start-in folder', workDir], ['arguments', args], ['icon', icon]]) if (v.length > 1023) throw new Error(`the shortcut's ${what} is too long (${v.length} characters)`);
  const item = body => Buffer.concat([lnkU16(body.length + 2), body]);
  // where the program is, as the shell names it: This PC, the drive, then each folder and the file
  const ids = [item(Buffer.from('1f50e04fd020ea3a6910a2d808002b30309d', 'hex')), item(Buffer.concat([Buffer.from([0x2f]), Buffer.from(drive + '\\', 'latin1'), Buffer.alloc(19)]))];
  for (let i = 1; i < parts.length; i++) {
    const name = parts[i], isDir = i < parts.length - 1, st = stat(parts.slice(0, i + 1).join('\\'));
    const head = Buffer.concat([Buffer.from([isDir ? 0x31 : 0x32, 0]), lnkU32(isDir || !st ? 0 : Math.min(st.size, 0xffffffff)), lnkFat(st && st.mtime), lnkU16(isDir ? 0x10 : 0x20)]);
    let short = lnkAnsi(name); if (short.length % 2) short = Buffer.concat([short, Buffer.alloc(1)]);
    const long = lnkWide(name), extAt = 2 + head.length + short.length;
    const ext = Buffer.concat([lnkU16(22 + long.length), lnkU16(3), lnkU32(0xbeef0004), lnkFat(st && st.birthtime), lnkFat(st && st.atime), lnkU16(0x14), lnkU16(0), long, lnkU16(extAt)]);
    ids.push(item(Buffer.concat([head, short, ext])));
  }
  const idList = Buffer.concat([lnkU16(ids.reduce((n, b) => n + b.length, 0) + 2), ...ids, lnkU16(0)]);
  // the same, as a path (what Windows falls back on)
  const VOL = Buffer.concat([lnkU32(17), lnkU32(3), lnkU32(0), lnkU32(0x10), Buffer.alloc(1)]); // fixed drive, no label
  const lbp = lnkAnsi(target), suffix = Buffer.alloc(1), pad = (0x24 + VOL.length + lbp.length + 1) % 2 ? Buffer.alloc(1) : Buffer.alloc(0);
  const lbpW = lnkWide(target), suffixW = lnkWide('');
  const at = { vol: 0x24 }; at.lbp = at.vol + VOL.length; at.suf = at.lbp + lbp.length; at.lbpW = at.suf + 1 + pad.length; at.sufW = at.lbpW + lbpW.length;
  const infoLen = at.sufW + suffixW.length;
  const linkInfo = Buffer.concat([lnkU32(infoLen), lnkU32(0x24), lnkU32(1), lnkU32(at.vol), lnkU32(at.lbp), lnkU32(0), lnkU32(at.suf), lnkU32(at.lbpW), lnkU32(at.sufW), VOL, lbp, suffix, pad, lbpW, suffixW]);
  const str = s => Buffer.concat([lnkU16(s.length), Buffer.from(s, 'utf16le')]);
  // HasLinkTargetIDList, HasLinkInfo, HasName, HasRelativePath, HasWorkingDir, HasArguments, HasIconLocation, IsUnicode
  const flags = 0x01 | 0x02 | (desc ? 0x04 : 0) | (rel ? 0x08 : 0) | (workDir ? 0x10 : 0) | (args ? 0x20 : 0) | (icon ? 0x40 : 0) | 0x80;
  const st = stat(target);
  const header = Buffer.concat([
    lnkU32(0x4c), Buffer.from('0114020000000000c000000000000046', 'hex'), lnkU32(flags), lnkU32(0x20),
    lnkFileTime(st && st.birthtime), lnkFileTime(st && st.atime), lnkFileTime(st && st.mtime), lnkU32(st ? Math.min(st.size, 0xffffffff) : 0),
    lnkU32(0), lnkU32(1), lnkU16(0), Buffer.alloc(10), // icon 0, show normal, no hotkey, reserved
  ]);
  return Buffer.concat([header, idList, linkInfo, ...[desc, rel, workDir, args, icon].filter(Boolean).map(str), lnkU32(0)]);
}
// the user's Desktop, Start menu Programs and Startup folders (moved by OneDrive or a policy, perhaps)
function shellFolders() {
  const found = {}, ok = p => p && !p.includes('%') && fs.existsSync(p);
  try {
    const txt = require('child_process').execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    for (const m of txt.matchAll(/^\s+(Desktop|Programs|Startup)\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/gm)) found[m[1]] = m[2].replace(/%([^%]+)%/g, (x, v) => process.env[v] || x);
  } catch {}
  const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), menu = path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  return {
    Desktop: ok(found.Desktop) ? found.Desktop : [process.env.OneDrive && path.join(process.env.OneDrive, 'Desktop')].find(ok) || path.join(os.homedir(), 'Desktop'),
    'Start menu': ok(found.Programs) ? found.Programs : menu,
    Startup: ok(found.Startup) ? found.Startup : path.join(menu, 'Startup'),
  };
}
function makeShortcuts(startup) {
  if (process.platform !== 'win32') { console.error('\n--shortcut makes Windows shortcuts: run it on the Windows PC.\n'); process.exit(1); }
  const q = s => `"${s}"`, cfgDir = path.dirname(cfgPath), cfgFile = path.basename(cfgPath);
  const tag = [DEMO && 'demo', cfgDir !== __dirname && path.basename(cfgDir), cfgFile !== 'config.json' && !(DEMO && cfgFile === 'config.example.json') && path.basename(cfgFile, '.json')].filter(Boolean).join(', ');
  const name = `${PRODUCT}${tag ? ` (${tag})` : ''}.lnk`;
  // --keep-running: started again if it stops unexpectedly (review 2.5)
  const cmd = [q(process.execPath), q(path.join(__dirname, 'server.js')), '--keep-running', DEMO && '--demo', q(cfgPath)].filter(Boolean).join(' ');
  const shell = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  const desc = `Starts the ${PRODUCT} with ${cfgPath}${DEMO ? ' (demo)' : ''}`;
  const stat = p => { try { return fs.statSync(p); } catch { return null; } };
  const lnk = lnkDir => shellLink({ target: shell, args: `/k "${cmd}"`, workDir: __dirname, desc, icon: process.execPath, lnkDir, stat });
  try { lnk(''); } catch (e) { console.error(`\nNo shortcut made: ${e.message}\n`); process.exit(1); }
  const dirs = shellFolders(), made = [];
  for (const where of ['Desktop', 'Start menu', ...(startup ? ['Startup'] : [])]) {
    const file = path.join(dirs[where], name), had = fs.existsSync(file);
    try { fs.mkdirSync(dirs[where], { recursive: true }); fs.writeFileSync(file, lnk(dirs[where])); made.push(`  ${where.padEnd(11)} ${file}${had ? '  (updated)' : ''}`); }
    catch (e) { made.push(`  ${where.padEnd(11)} NOT MADE: ${e.code || e.message} (${file})`); }
  }
  console.log([
    '', `${PRODUCT} ${V_SHORT}: shortcuts that open a command prompt running`, `  ${cmd}`, ...made, '',
    startup ? 'The Startup one starts the monitor each time you sign in to Windows. To stop that, delete it.' : 'Add --startup to also start the monitor each time you sign in to Windows.',
    'If you move the monitor\'s folder, or install a new Node.js somewhere else, make them again.', '',
  ].join('\n'));
  process.exit(made.some(l => l.includes('NOT MADE')) ? 1 : 0);
}
if (args.includes('--shortcut') || args.includes('--startup')) makeShortcuts(args.includes('--startup'));

// ---------- --keep-running: start the monitor again if it stops unexpectedly (review 2.5) ----------
// This process only watches: the monitor runs as a second node process in the same window. Exit code 0 is
// a clean stop (Ctrl+C, the window's X), 2 a problem to fix first (no config, port in use): both end here.
// Anything else (a crash, taskkill /f) starts it again after 2 s, unless it keeps stopping straight away.
function keepRunning() {
  const { spawn } = require('child_process');
  const say = s => {
    const d = new Date(), p2 = n => String(n).padStart(2, '0'), day = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
    console.log(`${d.toTimeString().slice(0, 8)} ${s}`);
    if (!DEMO) try { // the same log on disk as the monitor's (review 2.2)
      const dir = path.join(path.dirname(cfgPath), 'logs'); fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, `monitor_${day}.log`), `${day} ${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, '0')}  ${s}\r\n`);
    } catch {}
  };
  const childArgs = [__filename, ...args.filter(a => a !== '--keep-running')];
  let child = null, stopping = false, quick = 0, starts = 0;
  const run = () => {
    const t0 = Date.now(); starts++;
    child = spawn(process.execPath, childArgs, { stdio: 'inherit', env: Object.assign({}, process.env, { TLA_KEEP_RUNNING: String(starts) }) });
    child.on('error', e => { say(`The monitor couldn't be started: ${e.message}`); process.exit(1); });
    child.on('exit', (code, sig) => {
      if (stopping || code === 0) process.exit(0);
      if (code === 2) { say('Not starting the monitor again: fix the problem above, then start it again.'); process.exit(2); }
      quick = Date.now() - t0 < 30000 ? quick + 1 : 0;
      const why = sig ? `ended by ${sig}` : `exit code ${code}`;
      if (quick >= 3) { say(`THE MONITOR STOPPED AGAIN (${why}), the third time in a row within 30 s of starting: not starting it again. Read the messages above, then start it again.`); process.exit(1); }
      say(`THE MONITOR STOPPED UNEXPECTEDLY (${why}). Starting it again in 2 s. The decks keep recording; an EDL log that was on carries on in the same files.`);
      setTimeout(run, 2000);
    });
  };
  // Ctrl+C and the window's X reach both processes on Windows: the monitor shuts down cleanly and this one
  // waits for it. Elsewhere, pass the signal on.
  const stop = sig => { stopping = true; if (process.platform !== 'win32' && child && child.exitCode === null) try { child.kill(sig); } catch {} };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => stop(sig));
  run();
}
// WPT_KEEP_RUNNING: the name before review 8.1 (a 3.3 watcher still running across an update)
const KEPT = process.env.TLA_KEEP_RUNNING || process.env.WPT_KEEP_RUNNING;
if (args.includes('--keep-running') && !KEPT) return keepRunning();

const CFG_DIR = path.dirname(cfgPath);
const RUNTIME = path.join(CFG_DIR, 'runtime-state.json');
const BACKUP = path.join(CFG_DIR, 'config.backup.json');
const PROFILES = path.join(CFG_DIR, 'profiles');

const log = (...a) => {
  const t = Date.now();
  console.log(new Date(t).toTimeString().slice(0, 8), ...a);
  try { diskLog.add(t, require('util').format(...a)); } catch {}
};
// ---------- the log on disk (review 2.2) ----------
// Every log() line also goes to logs/monitor_<yyyy-mm-dd>.log next to the config (not in demo mode), so
// after a show there's a record of who pressed what and when a deck dropped. Written in the background,
// one append at a time, and it never throws (log() is called from the cut path): a failed write keeps
// the lines in memory (the newest 20,000) and tries again every 3 s. No line may carry a password:
// --debug shows the TASCAM login as •••• (Tascam.login()).
const logDay = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const logStamp = t => { const d = new Date(t); return `${logDay(t)} ${d.toTimeString().slice(0, 8)}.${pad(d.getMilliseconds(), 3)}`; };
const LOG_DIR = path.join(CFG_DIR, 'logs');
const diskLog = {
  q: [], busy: false, failing: '',
  file: t => path.join(LOG_DIR, `monitor_${logDay(t)}.log`),
  add(t, text) {
    if (DEMO) return;
    if (this.q.length >= 20000) this.q.shift();
    this.q.push([t, String(text).replace(/\r?\n/g, '\r\n    ')]);
    if (!this.busy) { this.busy = true; setImmediate(() => this.flush()); }
  },
  // the oldest lines of one day, up to 2000 at a time
  batch() {
    const day = logDay(this.q[0][0]);
    let n = 0, text = '';
    while (n < this.q.length && n < 2000 && logDay(this.q[n][0]) === day) { text += `${logStamp(this.q[n][0])}  ${this.q[n][1]}\r\n`; n++; }
    return { n, text, file: this.file(this.q[0][0]) };
  },
  flush() {
    try {
      if (!this.q.length) { this.busy = false; return; }
      const { n, text, file } = this.batch();
      fs.mkdir(LOG_DIR, { recursive: true }, () => fs.appendFile(file, text, e => {
        try {
          if (e) {
            if (this.failing !== e.code) { this.failing = e.code; console.log(`${new Date().toTimeString().slice(0, 8)} Log file: can't write ${file} (${e.code || e.message}); trying again every 3 s`); }
            setTimeout(() => this.flush(), 3000); return;
          }
          if (this.failing) { this.failing = ''; console.log(`${new Date().toTimeString().slice(0, 8)} Log file: writing again, nothing lost`); }
          this.q.splice(0, n);
          if (this.q.length) setImmediate(() => this.flush()); else this.busy = false;
        } catch { this.busy = false; }
      }));
    } catch { this.busy = false; }
  },
  flushSync() { // at shutdown and in a crash
    if (!this.q.length) return;
    try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch {}
    while (this.q.length) { const { n, text, file } = this.batch(); try { fs.appendFileSync(file, text); } catch {} this.q.splice(0, n); }
  },
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const bytesPerSec = d => (d.channels || 2) * (d.sampleRate || 48000) * ((d.bitDepth || 24) / 8);
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const writeAtomic = (file, text) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); };

// the settings model (DEFAULTS, normalize, serialize, validate, the merge) is in lib/settings.js, drive and
// clip names in lib/names.js, the timecode math in lib/timecode.js (review 6.2)

// ---------- load config.json (none yet on a fresh install) and runtime-state.json ----------
let SETUP = !fs.existsSync(cfgPath); // fresh install: no config.json yet, the Settings page creates it
let cfgText = '', cfgRaw = {};
if (!SETUP) {
  cfgText = fs.readFileSync(cfgPath, 'utf8');
  try { cfgRaw = JSON.parse(cfgText); } catch (e) {
    console.error(`\n${cfgPath} can't be read: ${e.message}\n${fs.existsSync(BACKUP) ? 'The settings from before the last save are in config.backup.json: copy it over config.json to go back to them.\n' : ''}`);
    process.exit(2);
  }
}
let cfg = normalize(cfgRaw);
let cfgDisk = { v3: cfgRaw.configVersion === 3, hash: SETUP ? null : sha(cfgText) }; // what config.json on disk holds
let diskNames = Object.fromEntries((Array.isArray(cfgRaw.devices) ? cfgRaw.devices : []).filter(isObj).map(d => [d.id, d.name]));

let runtime = { armed: cfg.startArmed !== false, bypass: {}, prefix: {}, edlRef: '', edlOffset: 0, lastLoad: null, lastLoadAt: null, lastFs: '', edlRun: null, pinNudgeOff: false };
let savedRt = {};
try { savedRt = JSON.parse(fs.readFileSync(RUNTIME, 'utf8')); } catch {}
if (!isObj(savedRt)) savedRt = {};
for (const k of Object.keys(runtime)) if (savedRt[k] !== undefined) runtime[k] = savedRt[k];
// A runtime-state.json written by v2.4 (or by this version before config.json was first saved) holds the
// names, labels, vMix mapping and show name, and they win over config.json, as they did in v2.4. They move
// into config.json at the next save, and runtime-state.json then keeps only a copy of the labels for v2.4.
let pendingFold = ['names', 'vmixMap', 'showName'].some(k => k in savedRt);
if (pendingFold) {
  const names = isObj(savedRt.names) ? savedRt.names : {}, labels = isObj(savedRt.labels) ? savedRt.labels : {};
  for (const d of cfg.devices) {
    if (names[d.id]) d.name = String(names[d.id]);
    d.label = labels[d.id] ? String(labels[d.id]) : '';
    if (isObj(savedRt.vmixMap)) d.vmixInput = +savedRt.vmixMap[d.id] || null;
  }
  if (typeof savedRt.showName === 'string') cfg.showName = savedRt.showName;
}
let rtError = '';
function saveRuntime() {
  if (DEMO) return; // demo mode writes nothing to disk
  const out = { armed: runtime.armed, bypass: runtime.bypass, prefix: runtime.prefix, edlRef: runtime.edlRef, edlOffset: runtime.edlOffset,
    lastLoad: runtime.lastLoad, lastLoadAt: runtime.lastLoadAt, lastFs: runtime.lastFs,
    ...(runtime.edlRun ? { edlRun: runtime.edlRun } : {}), // EDL logging is on, to these files (review 2.5)
    ...(runtime.pinNudgeOff ? { pinNudgeOff: true } : {}), // the "no PIN" notice was dismissed (review 2.4)
    labels: Object.fromEntries(cfg.devices.filter(d => d.label).map(d => [d.id, d.label])) };
  if (!cfgDisk.v3 || pendingFold) Object.assign(out, { // config.json doesn't hold these yet
    showName: cfg.showName,
    names: Object.fromEntries(cfg.devices.filter(d => d.name !== diskNames[d.id]).map(d => [d.id, d.name])),
    vmixMap: Object.fromEntries(cfg.devices.filter(d => d.vmixInput).map(d => [d.id, d.vmixInput])),
  });
  try { writeAtomic(RUNTIME, JSON.stringify(out, null, 2)); rtError = ''; }
  catch (e) { const why = e.code || e.message; if (why !== rtError) log(`can't save runtime-state.json: ${why}`); rtError = why; }
}

// live copies of the settings the drivers read (updated by a Settings save)
const W = {}, T = {};
let EDL_CFG, EDL_DIR, SPLIT, REC_START, NOM;
const RESUME_MS = 5 * 60 * 1000; // a log left open by a crash carries on by itself if the monitor is back within this (review 2.5)
const LINE_WAIT_MS = 5000; // logging waits this long for the chosen line TC deck to report, then uses the PC clock
const okNum = (v, lo, hi, def) => typeof v === 'number' && isFinite(v) && v >= lo && v <= hi ? v : def;
function applyGlobals() {
  Object.assign(W, DEFAULTS.warnings, cfg.warnings);
  T.poll = okNum(cfg.pollMs, 100, 5000, DEFAULTS.pollMs);
  T.slow = okNum(cfg.slowPollMs, 1000, 60000, DEFAULTS.slowPollMs);
  T.timeout = okNum(cfg.timeoutMs, 1000, 60000, DEFAULTS.timeoutMs);
}
// edl.splitAt999: true writes the .edl in 999-event parts instead of one file.
// edl.recordStart: "01:00:00:00" starts the EDL timeline there instead of following line timecode.
// Only changed while the EDL isn't logging.
function applyEdlSettings() {
  EDL_CFG = Object.assign({}, DEFAULTS.edl, cfg.edl);
  if (!FPS_LIST.includes(EDL_CFG.fps)) { log(`config: frame rate "${EDL_CFG.fps}" isn't one of ${FPS_LIST.join(', ')}, so 29.97 is used`); EDL_CFG.fps = 29.97; }
  EDL_DIR = path.resolve(CFG_DIR, DEMO ? 'edl-demo' : String(EDL_CFG.folder || 'edl'));
  SPLIT = !!EDL_CFG.splitAt999;
  REC_START = EDL_CFG.recordStart || null;
  if (REC_START && !TC_RE.test(REC_START)) {
    log(`config: edl.recordStart "${REC_START}" isn't a timecode like 01:00:00:00, so the EDL follows line timecode.`);
    REC_START = null;
  }
  NOM = Math.round(EDL_CFG.fps); TCM.setNom(NOM);
}
applyGlobals();
applyEdlSettings();

// ---------- timecode: drop frame or not, and the PC clock as timecode (the math is in lib/timecode.js) ----------
const isDf = tc => EDL_CFG.dropFrame != null ? !!EDL_CFG.dropFrame : (tc ? tc.includes(';') : (NOM !== EDL_CFG.fps && NOM % 30 === 0));
function todTc(ms, df) {
  const t = new Date(ms), sec = t.getHours() * 3600 + t.getMinutes() * 60 + t.getSeconds() + t.getMilliseconds() / 1000;
  return framesToTc(df ? Math.floor(sec * EDL_CFG.fps) : Math.floor(sec * NOM), df);
}

// ---------- the record report (review 3.3) ----------
// What should be on each drive, for whoever offloads at wrap: one row per recording (a device from Record to
// Stop as the monitor saw it), in reports/<show>_<yyyy-mm-dd>.csv and .json next to the config (reports-demo in
// demo mode). Each row: the drive and its load, the clip name, start and stop (clock and timecode), the
// HyperDeck's clips on that drive made in that recording (`clips get` after Stop, against the list from before
// it started), the room left at Stop, the alarm and warning changes while it recorded, the cuts it had no
// usable ISO for and the cuts counted on (item 6), and the timecode check's lines for it. A deck on air while
// not recording gets a row of its own. Written about a second after each Record and Stop, and at shutdown;
// the day's file is read back and merged, so a restart doesn't lose the morning. Only the open recordings are
// read back at start-up: a deck still recording carries on in its row, one seen stopped is closed then (with a
// note saying so). Never in the cut path: a cut only counts, and the file is written from a timer.
const REPORT = require('./lib/report');
const REPORT_DIR = path.join(CFG_DIR, DEMO ? 'reports-demo' : 'reports');
const REPORT_RE = /^[A-Za-z0-9_-]+_\d{4}-\d\d-\d\d\.(csv|json)$/;
// the show and the record day as they go into file names: FINAL_TABLE, or FINAL_TABLE_D03 with a day set (review 4.3)
const showStem = () => `${safeName(cfg.showName || '') || 'SHOW'}${safeName(cfg.day || '') ? '_' + safeName(cfg.day) : ''}`;
const dayOf = ms => { const t = new Date(ms); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
const clock = ms => new Date(ms).toTimeString().slice(0, 8);
const recReport = {
  takes: [], lists: new Map(), timer: null, failSaid: 0, booted: false,
  fileFor: ms => `${showStem()}_${dayOf(ms)}`, // review 4.3: SHOW_D03_2026-12-21 with a day set
  open(id) { return this.takes.find(t => t.device === id && !t.stopAt && !t.idle); },
  drive(d) { // the drive it records to now: its volume name and load
    const sl = d.s.slots || [], act = sl.find(x => x.active && x.mounted) || sl.find(x => x.mounted);
    return act ? { volume: act.name || '', load: loadOf(act.name || '') } : { volume: '', load: null };
  },
  note(t, at, text) { if (t.notes.length < 40) t.notes.push(`${clock(at)} ${text}`); },
  // every transport reading while online (Device.noteRec): only a change of recording does anything
  seen(d) {
    try {
      const rec = !!d.s.recording, was = d._repRec;
      d._repRec = rec;
      if (was === rec) { if (rec && !d._repTc && d._tc) { const t = this.open(d.c.id); d._repTc = true; if (t && !t.startTc) t.startTc = d._tc; } return; } // already recording at first sight: its first reading
      d._repTc = !!d._tc;
      if (rec) this.started(d, was === undefined);
      else this.stopped(d, was === undefined);
    } catch (e) { log(`record report: ${d.c.name}: ${e.message}`); }
  },
  started(d, first) {
    const now = Date.now();
    let t = this.open(d.c.id);
    if (t) { if (t.fromFile) { this.note(t, now, 'still recording when the monitor started again'); t.fromFile = false; } this.soon(); return; }
    const dr = this.drive(d), l = this.lists.get(`${d.c.id}|${dr.volume}`);
    t = {
      id: `${d.c.id}@${now}`, file: this.fileFor(now), device: d.c.id, name: d.c.name, type: d.c.type, driveId: d.c.driveId || '',
      volume: dr.volume, load: dr.load, prefix: (d.s.deckPrefix != null ? d.s.deckPrefix : runtime.prefix[d.c.id]) || '',
      startAt: now, startMin: first, startTc: d._tc || '', stopAt: null, stopLate: false, endTc: '', roomAtStop: null,
      clips: null, clipsNote: '', alarms: [], iso: { gap: 0, count: 0 }, tc: [], notes: [],
      before: l ? l.clips.map(REPORT.clipKey) : null, // the clips on that drive before it: to tell this recording's from the rest
    };
    if (first) this.note(t, now, 'already recording when the monitor first saw it: it started earlier');
    if (runtime.bypass[d.c.id]) this.note(t, now, `bypassed on the monitor${typeof runtime.bypass[d.c.id] === 'string' ? ` (${runtime.bypass[d.c.id]})` : ''}`);
    this.takes.push(t); this.soon();
  },
  stopped(d, first) {
    const now = Date.now(), t = this.open(d.c.id);
    if (!t) { if (first && d.clipList) setTimeout(() => this.readClips(d, null), 1500); return; } // the list before the next recording
    Object.assign(t, { stopAt: now, endTc: d._tc || '', roomAtStop: d.s.remainingSec != null ? d.s.remainingSec : null });
    if (t.fromFile) { t.stopLate = true; t.fromFile = false; this.note(t, now, 'seen stopped when the monitor started: it stopped while the monitor wasn\'t running, so the stop time is when it was seen'); }
    else if (t.offAt) { t.stopLate = true; this.note(t, now, 'back on the network stopped: it stopped while off the network, so the stop time is when it was seen'); }
    if (d.clipList) { t.clipsPending = true; setTimeout(() => this.readClips(d, t), 1500); } // a moment for the deck to close the clip
    this.soon();
  },
  online(d, on) {
    const t = this.open(d.c.id); if (!t) return;
    const now = Date.now();
    if (!on) { t.offAt = now; this.note(t, now, 'off the network'); } else if (t.offAt) this.note(t, now, 'back on the network');
    this.soon();
  },
  // the HyperDeck's clip list: after Stop for that recording (t), and when a deck is first seen stopped
  async readClips(d, t) {
    let clips = null, err = '';
    try { clips = await d.clipList(); } catch (e) { err = e.message; }
    const dr = this.drive(d), now = Date.now();
    if (clips) this.lists.set(`${d.c.id}|${dr.volume}`, { device: d.c.id, name: d.c.name, volume: dr.volume, load: dr.load, at: now, file: this.fileFor(now), clips });
    if (t) {
      t.clipsPending = false;
      if (clips && t.volume && dr.volume !== t.volume) t.clipsNote = `clips not read: the deck records to ${dr.volume || 'another drive'} now`;
      else if (clips) { t.clips = t.before ? REPORT.newClips(t.before, clips) : clips; t.clipsNote = t.before ? '' : 'every clip on the drive (no list from before this recording)'; }
      else t.clipsNote = err ? `clip list not read: ${err}` : 'this deck doesn\'t give a clip list';
      if (clips || err) log(`record report: ${d.c.name}: ${t.clips ? `${t.clips.length} clip${t.clips.length === 1 ? '' : 's'} in this recording` : t.clipsNote}`);
    }
    this.soon();
  },
  // a status change logged by alarmLog (review 2.2) while it records
  // (a change to OK only once there's been a warning or alarm: not the STOPPED → OK at Record)
  alarm(d, text) {
    const t = this.open(d.c.id);
    if (!t || t.alarms.length >= 100 || (!/^(ALARM|WARNING)/.test(text) && !t.alarms.length)) return;
    t.alarms.push({ at: Date.now(), text }); this.soon();
  },
  // each cut (from edl.onPicture: counting only, never throws): the decks on air without a usable ISO recording
  cut(ev) {
    try {
      for (const x of ev.decks || []) {
        if (x.state === 'rec') continue;
        let t = this.open(x.id);
        if (!t && (x.state === 'stopped' || x.state === 'offline')) { // on air while not recording: a row of its own
          t = this.takes.find(y => y.idle && y.device === x.id && ev.at - y.stopAt < 600000);
          if (!t) {
            const d = devices.find(y => y.c.id === x.id), dr = d ? this.drive(d) : { volume: '', load: null };
            t = { id: `${x.id}@idle@${ev.at}`, idle: true, file: this.fileFor(ev.at), device: x.id, name: x.name, type: d ? d.c.type : 'hyperdeck', driveId: d ? d.c.driveId || '' : '',
              volume: dr.volume, load: dr.load, prefix: '', startAt: ev.at, stopAt: ev.at, startTc: '', endTc: '', roomAtStop: null, clips: null, clipsNote: '', alarms: [], iso: { gap: 0, count: 0 }, tc: [], notes: [] };
            this.takes.push(t);
          }
          t.stopAt = ev.at;
        }
        if (!t) continue;
        t.iso[x.state === 'count' ? 'count' : 'gap']++;
        if (t.notes.length < 40) this.note(t, ev.at, `cut ${pad(ev.n, 4)}${ISO_TAG[x.state] || ` (${x.state})`}`);
      }
      this.soon(3000);
    } catch {}
  },
  // a timecode check line (tcCheck.note): for the recordings of the decks it names, or every one
  tcNote(text, at) {
    try {
      const all = /^The recording decks/.test(text);
      for (const t of this.takes) {
        if (t.stopAt || t.idle || t.tc.length >= 40) continue;
        if (all || text.startsWith(t.name + "'") || text.startsWith(t.name + ' ')) t.tc.push({ at, text });
      }
      this.soon();
    } catch {}
  },
  soon(ms = 1000) { if (!this.timer) this.timer = setTimeout(() => this.write(), ms); },
  // the day's .json and .csv for every file with something new: merged with what's there, written whole
  write(final = false) {
    clearTimeout(this.timer); this.timer = null;
    const files = new Map(), add = (f, k, x) => { if (!files.has(f)) files.set(f, { takes: [], drives: [] }); files.get(f)[k].push(x); };
    for (const t of this.takes) add(t.file, 'takes', t);
    for (const l of this.lists.values()) if (files.has(l.file) || l.at > Date.now() - 60000) add(l.file, 'drives', l);
    for (const [file, mem] of files) {
      try {
        let old = null;
        try { old = JSON.parse(fs.readFileSync(path.join(REPORT_DIR, file + '.json'), 'utf8')); } catch {}
        const m = REPORT.mergeDay(old, mem.takes.map(t => this.clean(t, final)), mem.drives.map(({ file: f, ...l }) => l));
        const out = { report: 'record report', show: cfg.showName || '', dayLabel: cfg.day || '', day: file.slice(-10), written: new Date().toString(), by: `${PRODUCT} ${VERSION} (${BUILD_TEXT})`, takes: m.takes, drives: m.drives };
        fs.mkdirSync(REPORT_DIR, { recursive: true });
        for (const [ext, text] of [['json', JSON.stringify(out, null, 1) + '\n'], ['csv', REPORT.reportCsv(m.takes, NOM)]]) {
          const f = path.join(REPORT_DIR, `${file}.${ext}`);
          fs.writeFileSync(f + '.tmp', text); fs.renameSync(f + '.tmp', f);
        }
      } catch (e) { if (Date.now() - this.failSaid > 60000) { this.failSaid = Date.now(); log(`RECORD REPORT NOT SAVED (${file}): ${e.message}. Trying again at the next Record or Stop.`); } }
    }
    // keep what's still open, and what has just stopped and is waiting for its clips
    const now = Date.now();
    this.takes = this.takes.filter(t => (!t.stopAt && !t.idle) || t.clipsPending || (t.idle && now - t.stopAt < 600000) || now - t.stopAt < 60000);
    for (const [k, l] of this.lists) if (now - l.at > 36 * 3600e3) this.lists.delete(k);
  },
  clean(t, final) {
    const { before, fromFile, clipsPending, offAt, ...o } = t;
    if (final && !t.stopAt && !t.idle) o.notes = [...o.notes, `${clock(Date.now())} still recording when the monitor stopped`];
    return o;
  },
  // at start-up: the recordings still open in today's and yesterday's files
  boot() {
    // every report of today and yesterday, whatever the show and day were then (a deck may still be recording into one)
    const days = [dayOf(Date.now()), dayOf(Date.now() - 86400e3)];
    let names = [];
    try { names = fs.readdirSync(REPORT_DIR).filter(f => /\.json$/.test(f) && REPORT_RE.test(f) && days.includes(f.slice(-15, -5))); } catch {}
    for (const n of names) {
      try {
        const file = n.slice(0, -5), j = JSON.parse(fs.readFileSync(path.join(REPORT_DIR, n), 'utf8'));
        for (const l of j.drives || []) { const k = `${l.device}|${l.volume}`, had = this.lists.get(k); if (!had || had.at < l.at) this.lists.set(k, Object.assign(l, { file })); }
        for (const t of j.takes || []) {
          if (t.stopAt || t.idle || this.open(t.device)) continue;
          const l = this.lists.get(`${t.device}|${t.volume}`); // the list from before it started, to tell its clips from the rest
          this.takes.push(Object.assign(t, { fromFile: true, before: l && l.at <= t.startAt ? l.clips.map(REPORT.clipKey) : null, notes: (t.notes || []).filter(n => !/still recording when the monitor stopped$/.test(n)) }));
        }
      } catch {}
    }
  },
  // the Control page's list: newest first
  files() {
    let names = [];
    try { names = fs.readdirSync(REPORT_DIR).filter(f => REPORT_RE.test(f)); } catch { return []; }
    const by = new Map();
    for (const n of names) {
      const base = n.replace(/\.(csv|json)$/, '');
      let st; try { st = fs.statSync(path.join(REPORT_DIR, n)); } catch { continue; }
      if (!by.has(base)) by.set(base, { base, day: base.slice(-10), mtime: 0, files: [] });
      const b = by.get(base); b.files.push(n); b.mtime = Math.max(b.mtime, st.mtimeMs);
    }
    return [...by.values()].sort((a, b) => b.day.localeCompare(a.day) || b.mtime - a.mtime);
  },
};

class Device {
  constructor(c) {
    this.c = c;
    this.s = {
      id: c.id, name: c.name, type: c.type, group: c.group || '', host: c.host,
      online: false, state: 'unknown', stateLabel: '—', recording: false,
      timecode: null, remainingSec: null, remainingNote: '', detail: '', model: '', firmware: '', error: 'connecting…',
      slots: [], caps: [],
    };
    this._tc = null; this._tcAt = Date.now(); this._tcRxAt = 0;
  }
  // _settled: it has reported, or failed to connect, at least once since the monitor started (a cut in the
  // first seconds waits for unsettled decks on air, so it isn't logged as offline while they connect)
  set(patch) {
    const wasOn = this.s.online;
    Object.assign(this.s, patch); if (patch.online === false) { this._tcFresh = false; this._settled = true; }
    if ('online' in patch && !!patch.online !== !!wasOn) recReport.online(this, !!patch.online); // review 3.3
    if (this.s.online && 'recording' in patch) this.noteRec(); // not on coming back online: it reports its state just after
    if ('remainingSec' in patch) this.noteRoom();
  }
  // review 3.4: when it started recording (as the monitor saw it; `_recMin` when it was already recording
  // the first time the monitor saw it, so the time is "at least"). Off the network doesn't reset it.
  noteRec() {
    if (this.s.recording) { if (!this._recAt) { this._recAt = Date.now(); this._recMin = !this._sawStopped; } }
    else { this._recAt = 0; this._recMin = false; this._sawStopped = true; }
    recReport.seen(this); // review 3.3: the record report
  }
  // the room left as a share of the most seen on these drives (a fresh or bigger drive starts it again)
  noteRoom() {
    const r = this.s.remainingSec;
    if (r == null) { this._roomMax = 0; this._roomLast = null; return; }
    if (this._roomLast == null || r > this._roomLast + 60) this._roomMax = r; // the first reading, or a fresh drive
    else this._roomMax = Math.max(this._roomMax || 0, r);
    this._roomLast = r;
  }
  noteTc(tc) {
    if (tc !== this._tc) { this._tc = tc; this._tcAt = Date.now(); }
    this._tcRxAt = Date.now();
    this._tcRolling = !!this.s.recording; // for counting on if the deck drops off (line TC)
    this._tcFresh = true;                   // read since it last came online
    this._settled = true;
    this.s.timecode = tc;
    if (this.s.recording && !this._repTc && this._repRec) recReport.seen(this); // the record report: a start TC still missing
  }
  // timecode at a given moment, extrapolated from the last reading while rolling
  tcAt(ms) {
    if (!this._tc || !this.s.online) return null;
    const df = isDf(this._tc);
    if (!this.s.recording) return framesToTc(tcToFrames(this._tc, df), df);
    const elapsed = Math.max(-60000, ms - this._tcRxAt) / 1000; // a cut logged a moment after it happened (TSL) counts back
    return framesToTc(tcToFrames(this._tc, df) + Math.round(elapsed * EDL_CFG.fps), df);
  }
  // after the deck has dropped off: its timecode counted on from the last reading, the way a timecode
  // reader freewheels (or held there, if it wasn't recording then)
  tcCountOn(ms) {
    if (!this._tc) return null;
    const df = isDf(this._tc), fr = tcToFrames(this._tc, df);
    return framesToTc(this._tcRolling ? fr + Math.round(Math.max(-60000, ms - this._tcRxAt) / 1000 * EDL_CFG.fps) : fr, df);
  }
  async do(b) { throw new Error('not supported on this device'); }
  snapshot() {
    const s = Object.assign({}, this.s);
    s.bypassed = !!runtime.bypass[s.id];
    s.bypassNote = typeof runtime.bypass[s.id] === 'string' ? runtime.bypass[s.id] : ''; // review 4.4: "spare, no drive"
    s.vmixInput = this.c.vmixInput || null;
    const f = srcField();
    s.src = f && this.c[f] != null ? this.c[f] : null; // the switcher source this deck records
    s.prefix = runtime.prefix[s.id] || '';
    if (NAME_MAX[this.c.type]) s.nameMax = NAME_MAX[this.c.type];
    s.label = this.c.label || '';
    if (this.c.type === 'hyperdeck') {
      s.driveId = this.c.driveId;
      // review 5.3: the drive it records to and its load, for the tile
      const act = (s.slots || []).find(x => x.active && x.mounted) || (s.slots || []).find(x => x.mounted);
      s.driveName = act ? act.name || '' : ''; s.load = act ? loadOf(act.name) : null;
    }
    s.tcStale = s.recording && s.online && (Date.now() - this._tcAt) / 1000 > W.staleTimecodeSeconds;
    // review 3.4: time recorded, and when the media runs out (by this PC's clock)
    s.recFor = s.online && s.recording && this._recAt ? Math.floor((Date.now() - this._recAt) / 1000) : null;
    s.recForMin = s.recFor != null && !!this._recMin;
    s.untilText = s.online && s.recording && s.remainingSec != null ? clockAt(Date.now() + s.remainingSec * 1000) : '';
    s.roomFrac = s.remainingSec != null && this._roomMax > 0 ? Math.max(0, Math.min(1, s.remainingSec / this._roomMax)) : null;
    const issues = [];
    let level = 'ok', lead = '';
    // lead: the issue that set the level, for the banner (stopped and disarmed, NOT RECORDING comes
    // first but isn't what makes the deck a warning)
    const bump = l => { if ((l === 'alarm' && level !== 'alarm') || (l === 'warn' && level === 'ok')) { level = l; lead = issues[issues.length - 1]; } };
    if (!s.online) { issues.push('OFFLINE'); bump(runtime.armed ? 'alarm' : 'warn'); }
    else if (!s.recording) { issues.push('NOT RECORDING'); if (runtime.armed) bump('alarm'); }
    if (s.online && s.remainingSec != null) {
      const m = s.remainingSec / 60;
      if (m < W.criticalRemainingMinutes) { issues.push('MEDIA CRITICAL'); bump('alarm'); }
      else if (m < W.lowRemainingMinutes) { issues.push('MEDIA LOW'); bump('warn'); }
    }
    if (s.tcStale) { issues.push('TC NOT ADVANCING'); bump('warn'); }
    s.tcOff = s.online && this._tcOff ? this._tcOff : null; // the timecode check (item 6)
    if (s.tcOff) { issues.push(s.tcOff.differ ? 'TC DECKS DIFFER' : `TC ${s.tcOff.short} vs ${s.tcOff.label}`); bump('warn'); }
    s.tcMode = s.online && this._tcMode ? this._tcMode : null; // another frame mode from the other decks (review 1.5)
    if (s.tcMode) { issues.push(`TC ${s.tcMode.df ? 'DROP FRAME' : 'NON-DROP'} (${s.tcMode.vs})`); bump('warn'); }
    if (this.c.type === 'hyperdeck') {
      // review 3.1: no picture on the input (current firmware only says), and the video format: the
      // input's when the deck reports it, else the deck's own
      s.noInput = s.online && s.inputFormat === NO_INPUT;
      if (s.noInput && W.noInput !== false) { issues.push('NO VIDEO INPUT'); bump(s.recording ? 'alarm' : 'warn'); }
      s.vf = s.inputFormat && s.inputFormat !== NO_INPUT ? s.inputFormat : s.videoFormat || '';
      s.vfLabel = vfLabel(s.vf);
      s.vfOff = s.online && this._vfOff ? this._vfOff : null; // the video format check: not what most decks see
      if (s.vfOff) { issues.push(s.vfOff.vs ? `VIDEO ${s.vfLabel} vs ${s.vfOff.vs}` : 'VIDEO FORMATS DIFFER'); bump('warn'); }
      s.setupOff = []; // review 3.2: a setting not as the house setting (or most decks)
      for (const [k, , tag, label] of DECK_SETUP) {
        const off = s.online && this._setupOff && this._setupOff[k];
        if (!off) continue;
        s.setupOff.push({ k, label, tag, val: s.setup[k], vs: off.vs, house: off.house });
        issues.push(off.vs ? `${tag} ${s.setup[k]} vs ${off.vs}` : `${tag} DIFFERS`); bump('warn');
      }
      s.codecLabel = codecLabel(s.codec);
      s.codecOff = s.online && this._codecOff ? this._codecOff : null; // the codec check: not what most decks record
      if (s.codecOff) { issues.push(s.codecOff.vs ? `CODEC ${s.codecLabel} vs ${s.codecOff.vs}` : 'CODECS DIFFER'); bump('warn'); }
    }
    if (!runtime.armed && s.online && !s.recording && level === 'ok') level = 'idle';
    if (s.bypassed) level = 'bypass';
    s.level = level; s.issues = issues; s.lead = lead;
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
      if (this.s.online && Date.now() - this.lastRx > (this.watchdogMs || T.timeout)) { this.set({ error: 'no response' }); sock.destroy(); }
    }, 1000);
    this._connTimer = setTimeout(() => {
      if (!this.s.online) { if (this.s.error === 'connecting…') this.set({ error: 'timed out' }); sock.destroy(); }
    }, this.connectTimeout || T.timeout);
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
// Recording codecs (the `file format` value in a HyperDeck's `configuration`), in the order the Control
// page lists them: [value, label, note for the list]. From Blackmagic's HyperDeck Ethernet Protocol
// (December 2024), "File Formats": the first 14 on every model, the rest on the Studio 4K Pro and
// Extreme HDR only. Which ones a deck takes also depends on its video format: it refuses the rest.
// Not yet checked against a real deck's reply.
const CODECS = [
  ['QuickTimeProResHQ', 'ProRes HQ'], ['QuickTimeProRes', 'ProRes 422'], ['QuickTimeProResLT', 'ProRes LT'], ['QuickTimeProResProxy', 'ProRes Proxy'],
  ['QuickTimeDNxHD220x', 'DNxHD 220x MOV'], ['DNxHD220x', 'DNxHD 220x MXF'], ['QuickTimeDNxHD145', 'DNxHD 145 MOV'], ['DNxHD145', 'DNxHD 145 MXF'],
  ['QuickTimeDNxHD45', 'DNxHD 45 MOV'], ['DNxHD45', 'DNxHD 45 MXF'],
  ['H.264High', 'H.264 High'], ['H.264Medium', 'H.264 Medium'], ['H.264Low', 'H.264 Low'], ['H.264High_SDI', 'H.264 High SDI'],
  ...[['H.265High', 'H.265 High'], ['H.265Medium', 'H.265 Medium'], ['H.265Low', 'H.265 Low'], ['H.265High_SDI', 'H.265 High SDI'],
    ['QuickTimeDNxHR_HQX', 'DNxHR HQX MOV'], ['DNxHR_HQX', 'DNxHR HQX MXF'], ['QuickTimeDNxHR_SQ', 'DNxHR SQ MOV'], ['DNxHR_SQ', 'DNxHR SQ MXF'],
    ['QuickTimeDNxHR_LB', 'DNxHR LB MOV'], ['DNxHR_LB', 'DNxHR LB MXF']].map(([v, l]) => [v, l, 'Studio 4K Pro and Extreme only']),
];
const CODEC_LABEL = Object.fromEntries(CODECS);
const codecLabel = v => v ? CODEC_LABEL[v] || v : ''; // a value we don't know is shown as the deck sends it
// what may be sent to a deck: one of the list, or a value a deck reports now (so one deck's codec can be
// copied to another). Never anything else: it goes straight into a protocol line.
const codecAllowed = v => typeof v === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(v)
  && (!!CODEC_LABEL[v] || devices.some(d => d.c.type === 'hyperdeck' && d.s.codec === v));
// Video formats as a HyperDeck reports them in `transport info` (`video format`, and on current
// firmware `input video format`: what's on its input, `none` with nothing there; review 3.1), shown
// with the rate written out: 1080i5994 → 1080i59.94. Not yet checked against a real deck's reply.
const VF_RATE = { 23976: '23.98', 2398: '23.98', 2997: '29.97', 5994: '59.94', 11988: '119.88', 4795: '47.95' };
const vfLabel = v => { const m = /^(.*?[pi]|.*?PsF)(\d+)$/.exec(v || ''); return !v ? '' : m ? m[1] + (VF_RATE[m[2]] || m[2]) : v; };
const NO_INPUT = 'none'; // what `input video format` says with no picture on the input
const EXPECT = { transport: 208, slot: 202, dev: 202, devinfo: 204, extlist: 226, config: 211, clips: 205, user: 0 };
class HyperDeck extends TcpDevice {
  constructor(c) { super(c); this.s.caps = ['record', 'stop', 'prefix', 'format', 'codec']; this.s.codec = ''; }
  onConnect() {
    this.media = {}; this.extDevices = []; this.extSupported = true; this.configSupported = true; this.clipsUnsupported = false; this.slotCount = 2;
    delete this.s.inputFormat; delete this.s.videoFormat; delete this.s.setup; delete this.s.deckPrefix; // read afresh (a spare deck swapped in on the same address)
    this.block = null; this.fifo = []; this.awaitToken = null; this.activeKey = null;
    this.q('device info', { kind: 'devinfo' });
    this.q('configuration', { kind: 'config' });
    this.timers();
    setTimeout(() => this.pollMedia(), 300);
  }
  timers() {
    clearInterval(this._fast); clearInterval(this._slow);
    this._fast = setInterval(() => { if (!this.formatting && this.fifo.length < 20) this.q('transport info', { kind: 'transport' }); }, T.poll);
    this._slow = setInterval(() => this.pollMedia(), Math.max(2000, T.poll * 8));
  }
  retime() { if (this._fast) this.timers(); } // new poll interval from Settings: the connection stays up
  onDrop() { (this.fifo || []).forEach(e => e.reject && e.reject(new Error('disconnected'))); this.fifo = []; }
  q(line, e) { e.line = line; e.at = Date.now(); this.fifo.push(e); this.write(line + '\r\n'); }
  pollMedia() {
    if (this.formatting || this.fifo.length > 30) return;
    for (let i = 1; i <= this.slotCount; i++) this.q(`slot info: slot id: ${i}`, { kind: 'slot', slot: i });
    if (this.extSupported) this.q('external drive list', { kind: 'extlist' });
    for (const dev of this.extDevices) this.q(`slot info: device: ${dev}`, { kind: 'dev', device: dev });
    if (this.configSupported) this.q('configuration', { kind: 'config' }); // the codec, if changed on the deck's front panel
  }
  // a poll whose answer a command waits for: resolves once it's been answered, rejects if it never is
  ask(line, kind, ms = 3000) {
    return new Promise((resolve, reject) => {
      const e = { kind };
      const t = setTimeout(() => { clearInterval(iv); reject(new Error('no reply')); }, ms);
      const iv = setInterval(() => {
        if (this.fifo.includes(e)) return;
        clearInterval(iv); clearTimeout(t);
        e.got ? resolve(e.data) : reject(new Error(this.s.online ? 'no reply' : 'offline'));
      }, 20);
      this.q(line, e);
    });
  }
  // review 6.7: after Record or Stop, read the transport until the deck reports it (up to about a second: a deck
  // can take a moment to roll). It throws if the deck still reports otherwise; with no reply the poll settles it.
  async confirmTransport(rec) {
    for (let i = 0; i < 4; i++) {
      try { await this.ask('transport info', 'transport', 1500); } catch { return rec ? 'Record sent (not yet confirmed by the deck)' : 'Stop sent (not yet confirmed by the deck)'; }
      if (!!this.s.recording === rec) return rec ? 'recording' : 'stopped';
      if (i < 3) await new Promise(r => setTimeout(r, 300));
    }
    throw new Error(`the deck took ${rec ? 'Record' : 'Stop'} but still reports ${this.s.stateLabel || this.s.state || 'another state'}`);
  }
  // review 3.3: the clips on the drive it records to, for the record report (`clips get`: 205 clips info, one
  // line a clip). null when the deck doesn't know the command (asked once a connection after that).
  async clipList() {
    if (!this.s.online) throw new Error('offline');
    if (this.clipsUnsupported) return null;
    const r = await this.ask('clips get', 'clips', 10000);
    const clips = REPORT.parseClips(r);
    if (!clips) { this.clipsUnsupported = true; log(`${this.c.name}: doesn't answer "clips get", so the record report has no clip names for it`); }
    return clips;
  }
  // user command: resolves with the 200/213/216 reply, rejects on 1xx (213: the deck restarts to apply it)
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
    const accepts = e => (code >= 100 && code < 200) || (e.kind === 'user' ? code === 200 || code === 213 || code === 216 : EXPECT[e.kind] === code);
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
    if (code === 120) { // the deck refuses this connection: something else holds its control connection
      if (!String(this.s.error).startsWith('connection rejected')) log(`${this.c.name}: connection rejected by the deck (another client connected?)`);
      this.set({ error: 'connection rejected: another client is connected to this deck' });
      this.sock.destroy(); return;
    }
    if (!this.s.online) { this.set({ online: true, error: '' }); log(`${this.c.name}: online`); }
    const e = code < 500 ? this.take(code) : null;
    if (e && e.kind === 'user') {
      clearTimeout(e.t);
      if (code >= 100 && code < 200) e.reject(new Error(r.text.replace(/^\d{3}\s*/, '') || `error ${code}`));
      else e.resolve(r);
      return;
    }
    if (e) { e.got = true; e.data = r; }
    if (code >= 100 && code < 200) {
      if (e && e.kind === 'extlist') this.extSupported = false;
      if (e && e.kind === 'config') { this.configSupported = false; log(`${this.c.name}: doesn't answer "configuration", so its codec isn't shown`); }
      return;
    }
    if (code === 500 || code === 204) {
      if (f.model) this.set({ model: f.model });
      if (f['software version']) this.set({ firmware: f['software version'] });
      if (f['slot count']) this.slotCount = Math.min(+f['slot count'] || 2, 8);
    } else if (code === 208 || code === 508) {
      if (f.status) this.set({ state: f.status, stateLabel: HD_STATES[f.status] || f.status.toUpperCase(), recording: f.status === 'record' });
      const tc = f['display timecode'] || f.timecode;
      if (tc) this.noteTc(tc);
      if (f['video format'] != null && f['video format'] !== this.s.videoFormat) this.set({ videoFormat: f['video format'] });
      if (f['input video format'] != null && f['input video format'] !== this.s.inputFormat) this.noteInput(f['input video format']);
      if (f['device name']) this.activeKey = 'dev:' + f['device name'];
      else if (f['slot id'] && f['slot id'] !== 'none') this.activeKey = this.keyForSlot(f['slot id']);
      this.updateRemaining();
    } else if (code === 211) {
      this.noteSetup(f);
      const v = f['file format'];
      if (v && v !== this.s.codec) {
        if (this.s.codec && !this.settingCodec) log(`${this.c.name}: recording codec is now ${codecLabel(v)} (was ${codecLabel(this.s.codec)})`);
        this.set({ codec: v });
      }
      if (v && this.codecWanted) { // back after restarting for a codec change
        if (v !== this.codecWanted) log(`${this.c.name}: back after restarting for a codec change, but it records ${codecLabel(v)}, not ${codecLabel(this.codecWanted)}`);
        this.codecWanted = null;
      }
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
  noteSetup(f) { // review 3.2: the inputs and timecode source, and the record prefix the deck has
    const was = this.s.setup || null, setup = {};
    for (const [k, field, , label] of DECK_SETUP) if (f[field] != null && f[field] !== '') setup[k] = f[field];
    if (was) for (const [k, , , label] of DECK_SETUP) if (setup[k] && was[k] && setup[k] !== was[k]) log(`${this.c.name}: ${label.toLowerCase()} is now ${setup[k]} (was ${was[k]})`);
    if (JSON.stringify(setup) !== JSON.stringify(was || {})) this.set({ setup });
    if (f['record prefix'] != null && f['record prefix'] !== this.s.deckPrefix) {
      const sent = runtime.prefix[this.c.id];
      if (this.s.deckPrefix != null && sent && f['record prefix'] !== sent) log(`${this.c.name}: its record prefix is now "${f['record prefix']}" on the deck (the monitor last sent "${sent}")`);
      this.set({ deckPrefix: f['record prefix'] });
    }
  }
  noteInput(v) { // the picture on its input (review 3.1), logged when it goes or comes back
    const was = this.s.inputFormat;
    if (v === NO_INPUT && was && was !== NO_INPUT) log(`${this.c.name}: no video on its input${this.s.recording ? ' while recording' : ''} (it was ${vfLabel(was)})`);
    else if (was === NO_INPUT && v !== NO_INPUT) log(`${this.c.name}: video on its input again (${vfLabel(v)})`);
    else if (v === NO_INPUT && was == null) log(`${this.c.name}: no video on its input`);
    else if (was && was !== NO_INPUT && v !== NO_INPUT) log(`${this.c.name}: input video format is now ${vfLabel(v)} (was ${vfLabel(was)})`);
    this.set({ inputFormat: v });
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
    // review 6.7: the answer is what the deck reports after the command, not what was asked for
    if (b.action === 'record') { if (this.s.recording) return 'already recording'; await this.cmd('record'); return this.confirmTransport(true); }
    if (b.action === 'stop') { if (!this.s.recording) return 'already stopped'; await this.cmd('stop'); return this.confirmTransport(false); }
    if (b.action === 'prefix') {
      const name = clipName(b.name, 'hyperdeck');
      await this.cmd(`configuration: record prefix: ${name}`);
      runtime.prefix[this.c.id] = name; saveRuntime();
      if (this.configSupported) this.q('configuration', { kind: 'config' }); // the Control page shows what the deck has
      return `next clips named ${name}…`;
    }
    // the recording codec: refused while recording (checked with the deck itself, as Format does), then
    // read back, so what's reported is what the deck has
    if (b.action === 'codec') {
      const want = b.codec;
      if (!codecAllowed(want)) throw new Error('refused: not a codec this monitor knows');
      if (!this.s.online) throw new Error('offline');
      if (!this.configSupported) throw new Error("this deck doesn't report its codec, so it isn't changed from here");
      await this.ask('transport info', 'transport');
      if (this.s.state === 'record' || this.s.recording) throw new Error('refused: deck is recording');
      if (this.s.codec === want) return `already ${codecLabel(want)}`;
      const was = this.s.codec;
      this.settingCodec = true; // logged once, below
      let r;
      try {
        r = await this.cmd(`configuration: file format: ${want}`);
        // 213 deck rebooting: the protocol says a codec change may need the deck to restart, and it closes
        // the connection. It's read again when it's back (logged if it isn't the one asked for).
        if (r.code === 213) {
          this.codecWanted = want;
          log(`${this.c.name}: restarting to change its codec to ${codecLabel(want)}${was ? ` (was ${codecLabel(was)})` : ''}`);
          return `restarting to change its codec to ${codecLabel(want)}: it's offline for a moment, and its codec is read again when it's back`;
        }
        await this.ask('configuration', 'config');
      } finally { this.settingCodec = false; }
      if (this.s.codec !== want) throw new Error(`the deck took the command but reports ${codecLabel(this.s.codec) || 'no codec'}, not ${codecLabel(want)}`);
      log(`${this.c.name}: recording codec set to ${codecLabel(want)}${was ? ` (was ${codecLabel(was)})` : ''}`);
      return `codec ${codecLabel(want)}${was ? ` (was ${codecLabel(was)})` : ''}`;
    }
    if (b.action === 'format') {
      await this.ask('transport info', 'transport'); // the deck's state now, not up to a poll ago (no answer: not formatted)
      if (this.s.state === 'record' || this.s.recording) throw new Error('refused: deck is recording');
      const fsType = b.filesystem === 'HFS+' ? 'HFS+' : 'exFAT';
      const jobs = (b.slots || []).filter(j => j && (j.slot || j.device)).map(j => ({ slot: j.slot, device: j.device, vol: String(j.name ?? '') }));
      if (!jobs.length) throw new Error('no drives chosen');
      for (const j of jobs) { const p = nameProblem(j.vol, fsType); if (p) throw new Error(`refused: ${p}`); } // never cut a name short
      const done = [], whatOf = j => j.device ? 'USB' : `slot ${j.slot}`;
      this.watchdogMs = 330000; this.formatting = true;
      try {
        for (const j of jobs) {
          const target = j.device ? `device: ${j.device}` : `slot id: ${+j.slot}`, what = whatOf(j);
          const fail = e => { const x = new Error(`${done.length ? `formatted ${done.join(', ')}, then ` : ''}${what}: ${e.message}`); x.formatted = done.length > 0; throw x; };
          const prep = await this.cmd(`format: ${target} prepare: ${fsType} name: ${j.vol}`, 8000).catch(fail);
          if (!prep.token) fail(new Error('no format token returned'));
          await this.cmd(`format: confirm: ${prep.token}`, 300000).catch(fail);
          log(`${this.c.name}: ${what} formatted ${fsType} "${j.vol}"`);
          done.push(`${what} → ${j.vol}`);
        }
      } finally { this.watchdogMs = 0; this.formatting = false; this.lastRx = Date.now(); }
      // read each name back from the deck: a name the deck shortened or changed is reported, in red
      this.pollMedia();
      const find = j => Object.values(this.media).find(m => j.device ? m.device === j.device : !m.device && +m.slot === +j.slot);
      for (let i = 0; i < 16 && jobs.some(j => { const m = find(j); return !m || m.name !== j.vol; }); i++) await sleep(250);
      const odd = [], lines = jobs.map(j => {
        const m = find(j), what = whatOf(j);
        if (!m || !m.mounted) return `${what} → ${j.vol} (not mounted again yet, so its name wasn't read back)`;
        if (m.name === j.vol) return `${what} → ${j.vol}`;
        odd.push(j); log(`${this.c.name}: ${what} was formatted as "${j.vol}" but the deck reports "${m.name}"`);
        return `${what} → the deck reports "${m.name}", not "${j.vol}"`;
      });
      if (odd.length) { const x = new Error(`formatted, but check the name: ${lines.join(', ')}`); x.formatted = true; throw x; }
      return `formatted ${lines.join(', ')}`;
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
// strip telnet IAC negotiation and refuse every option, so the unit isn't left waiting
function telnetText(d, sock) {
  const bytes = [];
  for (let i = 0; i < d.length; i++) {
    if (d[i] !== 0xff) { bytes.push(d[i]); continue; }
    const cmd = d[i + 1], opt = d[i + 2];
    if (cmd === 0xfd) sock.write(Buffer.from([0xff, 0xfc, opt]));      // DO   → WONT
    else if (cmd === 0xfb) sock.write(Buffer.from([0xff, 0xfe, opt])); // WILL → DONT
    if (cmd === 0xfa) { while (i < d.length && !(d[i] === 0xff && d[i + 1] === 0xf0)) i++; i++; }
    else if (cmd === 0xff) { bytes.push(0xff); i++; }
    else i += 2;
  }
  return Buffer.from(bytes).toString('utf8');
}
class Tascam extends TcpDevice {
  constructor(c) { super(c); this.s.caps = ['record', 'stop', 'prefix', 'format']; }
  get connectTimeout() { return T.timeout * 2; }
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
    this.timers(); this.slowPoll();
  }
  slowPoll() { this.send('7F1001'); this.send('7F0800FF'); this.send('7F0850FF'); this.send('7F0822FF'); }
  timers() {
    clearInterval(this._fast); clearInterval(this._slow);
    this._fast = setInterval(() => { this.send('50'); this.send('5814'); if (this.s.recording) this.send('5813'); }, T.poll);
    this._slow = setInterval(() => this.slowPoll(), T.slow);
  }
  retime() { if (this.phase === 'ready') this.timers(); }
  onData(d) {
    const text = telnetText(d, this.sock);
    if (text) this.dbg('<<', text);
    this.buf += text;

    if (this.phase === 'login') {
      if (/another user/i.test(this.buf)) return this.fail('another client is already connected (DA-6400 Control app, Companion, or a second copy of this monitor?)', 15000);
      if (/login fail|incorrect|invalid/i.test(this.buf)) return this.fail('login failed: check the password in Settings (default DA-6400)', 10000);
      if (/login success/i.test(this.buf)) { this.buf = this.buf.slice(this.buf.search(/login success/i)).replace(/^[^\r\n]*/, ''); this.startPolling(); }
      else if (/password/i.test(this.buf) && !this.sentPw) {
        this.sentPw = true; this.buf = '';
        this.set({ error: 'logging in…' });
        this.dbg('>>', '•••• (the password)'); // never the password itself: --debug lines go to the log file too
        TcpDevice.prototype.write.call(this, (this.c.password ?? 'DA-6400') + '\r\n');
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
      const name = clipName(b.name, 'tascam');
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
    this.timers();
    if (this.c.recordPath) this.disk();
    else this.set({ remainingNote: 'set record path' });
  }
  timers() {
    clearInterval(this._fast); clearInterval(this._disk);
    this._fast = setInterval(() => this.poll(), T.poll);
    this._disk = this.c.recordPath ? setInterval(() => this.disk(), T.slow) : null;
  }
  retime() { if (!this.stopped) this.timers(); }
  stop() { this.stopped = true; clearInterval(this._fast); clearInterval(this._disk); }
  get(p) {
    return new Promise((resolve, reject) => {
      const headers = {};
      if (this.c.username) headers.Authorization = 'Basic ' + Buffer.from(`${this.c.username}:${this.c.password || ''}`).toString('base64');
      const req = http.get({ host: this.c.host, port: this.c.port || 8080, path: p, headers, timeout: T.timeout }, res => {
        let body = ''; res.on('data', c => body += c);
        res.on('end', () => res.statusCode === 200 ? resolve(body) : reject(new Error(`HTTP ${res.statusCode}`)));
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', e => reject(new Error(e.code || e.message)));
    });
  }
  async poll() {
    if (this.polling || this.stopped) return; this.polling = true;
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
    } catch (e) { if (!this.stopped) this.fail(e.message); }
    this.polling = false;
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

// ---------- switchers: what's on program, for the EDL ----------
// Every switcher type reports the same thing: the picture on program (one source, or several in a
// box), as switcher source IDs and names. setPicture() hands a change to the EDL; nothing that can
// throw runs on that path. The live tally list (Settings → Switcher) shows each source's lamps and
// the last 30 changes, so mapping a new switcher takes minutes.
const srcField = () => SRC_FIELD[cfg.switcher.type] || null;
const picKey = p => p ? p.ids.join('+') : '';
const SwitcherBase = Base => class extends Base {
  initSw(kind) { this.kind = kind; this.pic = null; this.changes = []; this.lamps = {}; }
  setPicture(pic, at = Date.now()) {
    if (!pic || !pic.ids.length || picKey(pic) === picKey(this.pic)) return;
    this.pic = pic;
    try { edl.onPicture(pic, at); } catch (e) { log(`EDL: error logging the cut to ${pic.ids.join('+')}: ${e.message}`); } // never stop the server
  }
  // the picture already logged turned out to be a box (TSL): the open event becomes multi-camera, no new cut
  upgradePicture(pic) {
    if (!pic || picKey(pic) === picKey(this.pic)) return;
    const was = this.pic;
    this.pic = pic;
    try { edl.upgrade(was, pic); } catch (e) { log(`EDL: error marking the box ${pic.ids.join('+')}: ${e.message}`); }
  }
  // a source's tally lamps changed (for the live tally list); text is what changed, e.g. "PGM on"
  lamp(id, pgm, pvw, at = Date.now()) {
    const l = this.lamps[id] || (this.lamps[id] = { pgm: false, pvw: false, at: 0 });
    const what = [];
    if (pgm !== l.pgm) what.push(pgm ? 'PGM on' : 'PGM off');
    if (pvw !== l.pvw) what.push(pvw ? 'PVW on' : 'PVW off');
    if (!what.length) return;
    Object.assign(l, { pgm, pvw, at });
    this.changes.unshift({ at, id: +id, name: this.nameOf(id), text: what.join(', ') });
    if (this.changes.length > 30) this.changes.length = 30;
  }
  nameOf(id) { return String(id); }
  carry(o) { this.pic = o.pic; this.lamps = o.lamps; this.changes = o.changes; } // the same switcher at a new address
  reconfig() {}                                                                  // settings that don't need a new connection
  swInfo(extra) {
    const ids = new Set([...Object.keys(this.names || {}), ...Object.keys(this.lamps)].map(Number));
    return Object.assign({
      type: this.kind, label: SW_TYPES[this.kind], configured: true, online: !!this.s.online, error: this.s.error || '',
      program: this.pic ? this.pic.ids : [], programTitle: this.pic ? this.pic.names.join(' + ') : '',
      sources: [...ids].sort((a, b) => a - b).map(id => { const l = this.lamps[id] || {}; return { id, name: this.nameOf(id), pgm: !!l.pgm, pvw: !!l.pvw, at: l.at || 0 }; }),
      changes: this.changes, range: SRC_RANGE[SRC_FIELD[this.kind]], field: SRC_FIELD[this.kind], word: SRC_WORD[this.kind],
    }, extra);
  }
};

// ---------- vMix TCP API (port 8099): program tally ----------
class VMix extends SwitcherBase(TcpDevice) {
  constructor(c) { super(Object.assign({ id: 'vmix', name: 'vMix', port: 8099 }, c)); this.initSw('vmix'); this.program = null; this.inputs = {}; this.tally = ''; }
  get names() { return this.inputs; }
  carry(o) { super.carry(o); this.program = o.program; this.inputs = o.inputs; this.tally = o.tally; this.version = o.version; this.edition = o.edition; }
  reconfig(c) { if (!DEMO) this.c = Object.assign({ id: 'vmix', name: 'vMix' }, c.vmix); }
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
      if ((a = line.match(/^TALLY OK (\d*)/))) { this.tally = a[1]; capture.add('vmix', { line }); this.lampsFromTally(); }
      else if ((a = line.match(/^ACTS OK Input (\d+) 1/))) { capture.add('vmix', { line }); this.setProgram(+a[1]); }
      else if ((a = line.match(/^XMLTEXT OK (\d+)$/))) { if (+a[1] !== this.program) capture.add('vmix', { line }); this.setProgram(+a[1]); }
    }
  }
  // TALLY OK 0120…: one digit per input, 1 = program, 2 = preview
  lampsFromTally() {
    const t = this.tally, at = Date.now();
    for (let i = 0; i < t.length; i++) if (t[i] !== '0' || this.lamps[i + 1]) this.lamp(i + 1, t[i] === '1', t[i] === '2', at);
  }
  onXml(x) {
    const dec = s => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const inputs = {};
    for (const tag of x.match(/<input\s[^>]*>/g) || []) {
      const n = tag.match(/\snumber="(\d+)"/), t = tag.match(/\stitle="([^"]*)"/);
      if (n) inputs[n[1]] = t ? dec(t[1]) : `Input ${n[1]}`;
    }
    if (Object.keys(inputs).length) {
      if (JSON.stringify(inputs) !== JSON.stringify(this.inputs)) capture.add('vmix-names', { names: inputs });
      this.inputs = inputs;
    }
    const ver = x.match(/<version>([^<]*)<\/version>/), ed = x.match(/<edition>([^<]*)<\/edition>/);
    if (ver) this.version = ver[1];
    if (ed) this.edition = ed[1];
    const act = x.match(/<active>(\d+)<\/active>/); if (act) this.setProgram(+act[1]);
  }
  setProgram(n, at = Date.now()) {
    if (!n || n === this.program) return;
    this.program = n;
    this.setPicture({ ids: [n], names: [this.title(n)] }, at);
  }
  title(n) { return this.inputs[n] || (n ? `Input ${n}` : ''); }
  nameOf(n) { return this.title(n); }
  info() {
    return this.swInfo({
      where: `${this.c.host}:${this.c.port}`, host: this.c.host, version: this.version || '', edition: this.edition || '',
      inputs: Object.entries(this.inputs).map(([n, t]) => ({ n: +n, title: t })),
    });
  }
}

// ---------- TSL UMD 3.1 / 5.0 tally (Ross Carbonite, Ultrix, Acuity and other switchers) ----------
// The switcher sends tally to this PC; the monitor only listens, on UDP and TCP on the same port.
// 3.1: 18-byte messages: 0x80 + address, a control byte (bits 0–3 = tally 1–4), 16 characters of name.
// 5.0: PBC (2 bytes, little-endian) VER FLAGS SCREEN(2), then per display INDEX(2) CONTROL(2) LENGTH(2)
// TEXT, CONTROL bits 0–1 right tally, 2–3 text tally, 4–5 left tally (0 off, 1 red, 2 green, 3 amber).
// Over TCP, 5.0 packets are framed with DLE/STX (FE 02) and FE inside is sent twice.
// Program tally is on for everything on air (keys, boxes, both sides of a dissolve), so the picture is
// worked out from it: only sources mapped to a deck count as cameras; a camera that comes on is a cut
// (or, with the mix timing at "end", when the one before goes off); two cameras held together longer
// than the longest dissolve are a box; with no camera on air, what is on (graphics, VT) is logged with
// no ISO. Anything on air for under two frames is ignored.
function tslParse31(buf, off) {
  const a = buf[off], ctl = buf[off + 1];
  if (a < 0x80 || a > 0xfe || ctl & 0x80) return null;
  let name = '';
  for (let i = off + 2; i < off + 18; i++) { const c = buf[i]; name += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : c ? '?' : ' '; }
  return { v: '3.1', id: a - 0x80, bits: ctl & 0x0f, name: name.trim() };
}
// one 5.0 packet (PBC onwards); null if it isn't one
function tslParse50(p) {
  if (p.length < 6 || p.readUInt16LE(0) !== p.length - 2 || p[2] !== 0) return null;
  const flags = p[3], out = [];
  if (flags & 2) return out; // screen control only: no tally
  for (let o = 6; o + 6 <= p.length;) {
    const index = p.readUInt16LE(o), ctl = p.readUInt16LE(o + 2), len = p.readUInt16LE(o + 4);
    if (o + 6 + len > p.length) return out.length ? out : null;
    const raw = p.subarray(o + 6, o + 6 + len);
    o += 6 + len;
    if (ctl & 0x8000) continue; // control data, not a display
    const name = (flags & 1 ? raw.toString('utf16le') : raw.toString('latin1')).replace(/[\u0000-\u001f]/g, ' ').trim();
    out.push({ v: '5.0', id: index, rh: ctl & 3, txt: (ctl >> 2) & 3, lh: (ctl >> 4) & 3, name });
  }
  return out;
}
class TslSwitcher extends SwitcherBase(Device) {
  constructor(c) {
    super({ id: 'tsl', name: 'TSL', type: 'tsl', host: '' });
    this.initSw('tsl');
    this.cfg = c; this.names = {}; this.msg = {}; this.raw = {}; this.air = new Map(); this.pending = new Set();
    this.stats = { packets: 0, v31: 0, v50: 0, bad: 0, ignored: 0, last: 0, lastFrom: '', ignoredFrom: '' };
    this.set({ online: false, error: 'waiting for tally' });
  }
  get settleMs() { return Math.round(2000 / EDL_CFG.fps); } // two frames
  get dissolveMs() { return (+this.cfg.tsl.longestDissolve || 5) * 1000; }
  start() {
    const port = this.cfg.tsl.port;
    this.errs = {};
    const fail = (what, e) => { this.errs[what] = e.code === 'EADDRINUSE' ? `${what} port ${port} is in use by another program` : `${what} ${port}: ${e.code || e.message}`; this.showErr(); };
    this.udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.udp.on('error', e => fail('UDP', e));
    this.udp.on('message', (b, r) => this.safe(() => this.onUdp(b, r.address)));
    this.udp.bind(port, () => log(`TSL: listening on UDP ${port}`));
    this.conns = new Set();
    this.tcp = net.createServer(sock => {
      const from = String(sock.remoteAddress || '').replace(/^::ffff:/, '');
      this.conns.add(sock); log(`TSL: TCP connection from ${from}`);
      const st = { buf: Buffer.alloc(0), mode: null };
      sock.on('data', d => this.safe(() => this.onTcp(st, d, from)));
      sock.on('error', () => {});
      sock.on('close', () => { this.conns.delete(sock); log(`TSL: TCP connection from ${from} closed`); });
    });
    this.tcp.on('error', e => fail('TCP', e));
    this.tcp.listen(port, () => log(`TSL: listening on TCP ${port}`));
  }
  stop() {
    this.stopped = true;
    try { this.udp && this.udp.close(); } catch {}
    try { this.tcp && this.tcp.close(); } catch {}
    for (const s of this.conns || []) s.destroy();
    for (const r of Object.values(this.raw)) clearTimeout(r.timer);
    clearTimeout(this._box);
  }
  carry(o) { super.carry(o); this.names = o.names; }
  reconfig(c) { // tally meaning, sender, dissolve timing: applied to what's already been received
    this.cfg = c;
    const at = Date.now();
    for (const m of Object.values(this.msg)) this.apply(m, at, true);
  }
  showErr() {
    const e = Object.values(this.errs).join('; ');
    this.set({ error: e || (this.stats.packets ? '' : 'waiting for tally'), online: !e && this.s.online });
  }
  safe(fn) { try { fn(); } catch (e) { this.stats.bad++; if (DEBUG) log('TSL: unreadable data:', e.message); } } // bad data never stops the server
  allowed(from) {
    const list = String(this.cfg.tsl.from || '').split(',').map(x => x.trim()).filter(Boolean);
    if (!list.length || list.includes(from)) return true;
    this.stats.ignored++; this.stats.ignoredFrom = from;
    return false;
  }
  onUdp(b, from) {
    from = String(from).replace(/^::ffff:/, '');
    if (!this.allowed(from)) return;
    capture.add('tsl', { proto: 'udp', from, hex: b.toString('hex') });
    if (DEBUG) log(`TSL << UDP ${from} ${b.toString('hex').slice(0, 80)}`);
    const v = this.cfg.tsl.version, at = Date.now();
    const m50 = v !== '3.1' ? tslParse50(b) : null;
    if (m50) return this.got(m50, from, at);
    if (v !== '5.0' && b.length >= 18 && b.length % 18 === 0) {
      const ms = [];
      for (let o = 0; o < b.length; o += 18) { const m = tslParse31(b, o); if (!m) { this.stats.bad++; return; } ms.push(m); }
      return this.got(ms, from, at);
    }
    this.stats.bad++;
  }
  onTcp(st, d, from) {
    if (!this.allowed(from)) return;
    capture.add('tsl', { proto: 'tcp', from, hex: d.toString('hex') });
    if (DEBUG) log(`TSL << TCP ${from} ${d.toString('hex').slice(0, 80)}`);
    st.buf = Buffer.concat([st.buf, d]);
    if (st.buf.length > 1 << 20) { st.buf = Buffer.alloc(0); this.stats.bad++; return; } // a megabyte of nothing readable
    const v = this.cfg.tsl.version, at = Date.now(), ms = [];
    if (!st.mode) {
      if (st.buf.length < 5) return;
      const fe = st.buf[0] === 0xfe && st.buf[1] === 0x02;
      st.mode = v === '3.1' ? '31' : fe && (v === '5.0' || this.dleLooks(st.buf)) ? 'dle' : v === '5.0' || st.buf[0] < 0x80 ? 'raw50' : '31';
    }
    const b = st.buf;
    if (st.mode === '31') {
      let o = 0;
      while (b.length - o >= 18) {
        const m = tslParse31(b, o);
        if (m) { ms.push(m); o += 18; } else { o++; this.stats.bad++; } // out of step: look for the next message start
      }
      st.buf = b.subarray(o);
    } else if (st.mode === 'dle') {
      // FE 02 starts a packet, FE FE is one FE; the packet ends when its byte count (PBC) is reached
      let i = 0, cur = null, from0 = 0;
      const done = () => { const p = tslParse50(Buffer.from(cur)); if (p) ms.push(...p); else this.stats.bad++; cur = null; };
      while (i < b.length) {
        if (b[i] === 0xfe) {
          if (i + 1 >= b.length) break; // the next byte decides
          if (b[i + 1] === 0x02) { if (cur) this.stats.bad++; cur = []; from0 = i; i += 2; continue; }
          if (b[i + 1] === 0xfe) { if (cur) cur.push(0xfe); i += 2; }
          else { if (cur) cur.push(0xfe); i++; }
        } else { if (cur) cur.push(b[i]); i++; }
        if (cur && cur.length >= 2 && cur.length === (cur[0] | cur[1] << 8) + 2) done();
      }
      st.buf = cur ? b.subarray(from0) : b.subarray(i);
    } else {
      let o = 0;
      while (b.length - o >= 2) {
        const n = b.readUInt16LE(o) + 2;
        if (b.length - o < n) break;
        const p = tslParse50(b.subarray(o, o + n));
        if (!p) { this.stats.bad++; o = b.length; st.mode = null; break; } // lost: throw it away and look again
        ms.push(...p); o += n;
      }
      st.buf = b.subarray(o);
    }
    if (ms.length) this.got(ms, from, at);
  }
  dleLooks(b) { const u = []; for (let j = 2; j < b.length && u.length < 3; j++) { if (b[j] === 0xfe && b[j + 1] === 0xfe) j++; u.push(b[j]); } return u.length < 3 || u[2] === 0; }
  got(ms, from, at) {
    if (!ms.length) return;
    this.stats.packets++; this.stats.last = at; this.stats.lastFrom = from;
    for (const m of ms) { this.stats[m.v === '3.1' ? 'v31' : 'v50']++; this.apply(m, at); }
    if (!this.s.online && !Object.keys(this.errs || {}).length) { this.set({ online: true, error: '' }); log(`TSL: receiving tally from ${from} (${ms[0].v})`); }
  }
  // what one message means with the current settings: program and preview lamps
  apply(m, at, again = false) {
    if (m.id === 0xffff) { for (const id of Object.keys(this.msg)) this.apply(Object.assign({}, m, { id: +id, name: '' }), at, again); return; } // 5.0 broadcast
    if (!again) { this.msg[m.id] = m; if (m.name) this.names[m.id] = m.name; }
    const t = this.cfg.tsl;
    let pgm, pvw;
    if (m.v === '3.1') { const bit = n => !!(m.bits & (1 << (n - 1))); pgm = bit(t.tally31); pvw = bit(t.tally31 === 1 ? 2 : 1); }
    else {
      const lamps = t.side === 'left' ? [m.lh] : t.side === 'text' ? [m.txt] : t.side === 'right' ? [m.rh] : [m.rh, m.txt, m.lh];
      const col = TSL_COLORS[t.color] || 1;
      pgm = lamps.includes(col); pvw = lamps.includes(col === 2 ? 1 : 2);
    }
    this.lamp(m.id, pgm, pvw, at);
    this.rawTally(m.id, pgm, at);
  }
  nameOf(id) { return this.names[id] || `TSL ${id}`; }
  // ---- the picture: tally is settled for two frames, then the rules above decide what's on program ----
  rawTally(id, on, at) {
    const r = this.raw[id] || (this.raw[id] = { on: false, eff: false, at: 0, timer: null });
    if (r.on === on) return;
    r.on = on; r.at = at;
    clearTimeout(r.timer);
    r.timer = setTimeout(() => { if (r.on !== r.eff && !this.stopped) { r.eff = r.on; this.safe(() => this.edge(+id, r.on, r.at)); } }, this.settleMs);
  }
  mapped(id) { return edl.deckFor(id).length > 0; }
  onAir() { // mapped cameras and other sources on air, each in the order it came on
    const all = [...this.air.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
    return { M: all.filter(id => this.mapped(id)), U: all.filter(id => !this.mapped(id)) };
  }
  show(ids, at) { this.setPicture({ ids, names: ids.map(id => this.nameOf(id)) }, at); }
  edge(id, on, t) {
    if (on) this.air.set(id, t); else { this.air.delete(id); this.pending.delete(id); }
    const { M, U } = this.onAir(), cur = this.pic ? this.pic.ids : [], end = this.cfg.switcher.transitionAt === 'end';
    if (this.mapped(id)) {
      if (on) {
        const others = M.filter(x => x !== id);
        if (!others.length) return this.show([id], t);               // a cut (from graphics, VT or nothing)
        if (!end) this.show([id], t); else this.pending.add(id);      // a dissolve or a box: which one shows in a moment
        clearTimeout(this._box);
        this._box = setTimeout(() => this.safe(() => this.boxCheck(id, t)), Math.max(0, t + this.dissolveMs - Date.now()));
        return;
      }
      if (!cur.includes(id)) return;                                  // the outgoing side of a dissolve already logged
      if (M.length) { this.pending.clear(); return this.show(M, t); } // what's left on air: the next camera, or a smaller box
      if (U.length) return this.show(U, this.mixStart(U, t, end));     // no camera on air: graphics, VT … (no ISO)
      return;                                                         // nothing on air at all (yet): wait
    }
    if (M.length || !U.length) return;                                // a key over a camera, or nothing on air
    if (cur.some(x => U.includes(x))) return;                         // still on air: a key over it, or a dissolve in progress
    this.show(U, this.mixStart(U, t, end));
  }
  // a change to graphics or VT (not a camera) is only known when the source before goes off: with the mix
  // timing at "start", it's logged from when the newest of them came on, if that was within a dissolve
  mixStart(U, t, end) {
    const newest = this.air.get(U[U.length - 1]);
    return !end && newest >= t - this.dissolveMs ? Math.max(newest, this.picAt || 0) : t;
  }
  // a camera that came on with another still on air: still both on after the longest dissolve = a box
  boxCheck(id, t) {
    const { M } = this.onAir();
    if (!M.includes(id) || M.length < 2) return;
    if (this.cfg.switcher.transitionAt === 'end') { if (this.pending.has(id)) { this.pending.clear(); this.show(M, t); } return; }
    if (this.pic && picKey(this.pic) === String(id)) this.upgradePicture({ ids: M, names: M.map(x => this.nameOf(x)) });
  }
  setPicture(pic, at) { if (picKey(pic) !== picKey(this.pic)) this.picAt = at; super.setPicture(pic, at); }
  info() {
    const st = this.stats, ago = st.last ? Math.round((Date.now() - st.last) / 1000) : null;
    return this.swInfo({
      where: `UDP/TCP ${this.cfg.tsl.port}`, stats: st,
      extra: st.packets ? `${st.packets} packets from ${st.lastFrom}${st.v31 && st.v50 ? ' (3.1 and 5.0)' : st.v50 ? ' (5.0)' : ' (3.1)'}, last ${ago < 2 ? 'just now' : ago + ' s ago'}${st.bad ? `, ${st.bad} unreadable` : ''}${st.ignored ? `, ${st.ignored} ignored from ${st.ignoredFrom}` : ''}`
        : `nothing received yet${st.ignored ? ` (${st.ignored} packets ignored from ${st.ignoredFrom}: not in "Only from")` : ''}`,
    });
  }
}
const localIps = () => Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);

// ---------- Blackmagic ATEM (UDP 9910, through the atem-connection library): read-only ----------
// The monitor only reads the switcher's state; it never sends it a command. The picture is the program
// M/E's background: a cut is logged when its program input changes; a mix, wipe or dip when it starts
// (the incoming source is preview while the transition runs), or with the mix timing at "end", when the
// program input changes at its end. Keys and DSKs are never cuts (with "key comments" on, a line in the
// .txt says when one goes on or off). Another M/E's program on the program M/E (re-entry) is followed to
// what that M/E shows, and SuperSource is a box of the sources in its boxes, in box order.
let atemLib = null;
function loadAtemLib() {
  if (atemLib) return atemLib;
  let lib;
  try { lib = require('atem-connection'); }
  catch (e) {
    const missing = e.code === 'MODULE_NOT_FOUND' && /'atem-connection'/.test(String(e.message).split('\n')[0]);
    throw new Error(missing ? "the ATEM library isn't installed in this folder: use the release zip, which has it in the node_modules folder (or run  npm ci  here)"
      : `the ATEM library didn't load (${String(e.message).split('\n')[0]}): reinstall the release zip`);
  }
  // left to itself, the library takes over Ctrl+C and quits at once, before the EDL is closed and the TASCAM logged out
  try { const tc = require(require.resolve('threadedclass', { paths: [path.dirname(require.resolve('atem-connection'))] })); tc.ThreadedClassManager.handleExit = tc.RegisterExitHandlers.NO; } catch {}
  return (atemLib = lib);
}
const ATEM_ME_OUT = id => id >= 10010 && id < 10100 && id % 10 === 0 ? id / 10 - 1001 : -1; // M/E n's program output
const ATEM_SSRC = id => id >= 6000 && id < 6010 ? id - 6000 : -1;
// sources a picture can be made of in the live list: cameras and other inputs, black, bars, colours, media players, SuperSource
const ATEM_LISTED = i => i && [0, 1, 2, 3, 4, 6].includes(i.internalPortType) && i.inputId < 10000;
// the program picture from the switcher's state: the source IDs on air, in order (several = SuperSource)
function atemPicture(st, a, end) {
  const mes = (st && st.video && st.video.mixEffects) || [], out = [], seen = new Set();
  const add = (id, depth) => {
    if (depth > 6) return;
    const k = ATEM_ME_OUT(id), s = ATEM_SSRC(id);
    if (k >= 0 && a.reentry && mes[k] && !seen.has(k)) return me(k, depth + 1);
    if (s >= 0 && a.superSource) {
      const on = ((((st.video.superSources || [])[s]) || {}).boxes || []).filter(b => b && b.enabled);
      if (on.length) { for (const b of on) add(b.source, depth + 1); return; }
    }
    if (!out.includes(id)) out.push(id);
  };
  const me = (k, depth) => {
    seen.add(k);
    const m = mes[k], tp = m.transitionPosition || {}, sel = (m.transitionProperties || {}).selection;
    const bg = Array.isArray(sel) ? sel.includes(1) : sel === undefined || !!(sel & 1);
    add(!end && tp.inTransition && bg ? m.previewInput : m.programInput, depth);
  };
  if (mes[a.me - 1]) me(a.me - 1, 0);
  return out;
}
// tally lamps as the ATEM's multiviewer shows them: everything visible on the program M/E, and its preview
function atemLamps(st, a) {
  const mes = (st && st.video && st.video.mixEffects) || [], pgm = new Set(), pvw = new Set();
  const walk = (id, set, seen, depth = 0) => {
    if (id == null || depth > 6) return;
    set.add(id);
    const k = ATEM_ME_OUT(id), s = ATEM_SSRC(id);
    if (k >= 0 && mes[k] && !seen.has(k)) me(k, set, seen, depth + 1);
    if (s >= 0) for (const b of (((st.video.superSources || [])[s]) || {}).boxes || []) if (b && b.enabled) walk(b.source, set, seen, depth + 1);
  };
  const me = (k, set, seen, depth) => {
    seen.add(k);
    const m = mes[k];
    walk(m.programInput, set, seen, depth);
    if (m.transitionPosition && m.transitionPosition.inTransition) walk(m.previewInput, set, seen, depth);
    for (const u of m.upstreamKeyers || []) if (u && u.onAir) walk(u.fillSource, set, seen, depth);
    if (k === 0) for (const d of st.video.downstreamKeyers || []) if (d && (d.onAir || d.inTransition) && d.sources) walk(d.sources.fillSource, set, seen, depth);
  };
  const m = mes[a.me - 1];
  if (m) { me(a.me - 1, pgm, new Set(), 0); walk(m.previewInput, pvw, new Set([a.me - 1])); }
  return { pgm, pvw };
}
class AtemSwitcher extends SwitcherBase(Device) {
  constructor(c) {
    super({ id: 'atem', name: 'ATEM', type: 'atem', host: c.atem.host });
    this.initSw('atem');
    this.cfg = c; this.names = {}; this.st = null; this.cand = null; this.keys = null; this.libErrors = 0;
    this.set({ online: false, error: 'connecting' });
  }
  get settleMs() { return Math.round(2000 / EDL_CFG.fps); } // two frames
  start() {
    const a = this.cfg.atem;
    let lib;
    try { lib = loadAtemLib(); } catch (e) { this.set({ online: false, error: e.message }); log(`ATEM: ${e.message}`); return; }
    try {
      const atem = this.atem = new lib.BasicAtem({ disableMultithreaded: true, disableExitHandlers: true, maxReconnectDelay: 5000, debugBuffers: DEBUG });
      atem.on('connected', () => this.safe(() => {
        if (this.stopped) return;
        this.set({ online: true, error: '' });
        log(`ATEM: connected to ${a.host} (${this.model()})`);
        this.onState(atem.state);
      }));
      atem.on('disconnected', () => this.safe(() => { if (!this.stopped) { this.set({ online: false, error: 'connection lost: reconnecting' }); log(`ATEM: lost the connection to ${a.host}; reconnecting`); } }));
      atem.on('stateChanged', st => this.safe(() => { if (!this.stopped && atem.status === 2) this.onState(st); }));
      atem.on('error', e => { this.libErrors++; if (DEBUG || this.libErrors <= 5) log(`ATEM: ${e}`); });
      atem.on('info', m => this.safe(() => { // with --debug: every packet from the ATEM, for the capture
        const r = DEBUG && /^RECV ([0-9a-f]+)$/.exec(m);
        if (r && r[1].length > 24) capture.add('atem', { hex: r[1].slice(24) }); else if (DEBUG && !r && !/^SEND /.test(m)) log(`ATEM: ${m}`);
      }));
      atem.connect(a.host, +a.port || 9910).catch(e => this.set({ online: false, error: String(e && e.message || e) }));
      this._wait = setTimeout(() => { if (!this.s.online && this.s.error === 'connecting') this.set({ error: `no answer from ${a.host} (still trying)` }); }, 6000);
    } catch (e) { this.set({ online: false, error: `the ATEM library failed: ${e.message}` }); }
  }
  stop() {
    this.stopped = true;
    clearTimeout(this._settle); clearTimeout(this._wait);
    if (this.atem) { const atem = this.atem; this.atem = null; atem.removeAllListeners(); atem.on('error', () => {}); atem.destroy().catch(() => {}); }
  }
  safe(fn) { try { fn(); } catch (e) { log(`ATEM: ${e.message}`); } } // nothing from the ATEM stops the server
  model() { const i = (this.st || (this.atem && this.atem.state) || {}).info || {}; return [i.productIdentifier || 'ATEM', i.apiVersion ? `protocol ${i.apiVersion >> 16}.${i.apiVersion & 0xffff}` : ''].filter(Boolean).join(', '); }
  carry(o) { super.carry(o); this.names = o.names; }
  reconfig(c) { this.cfg = c; if (this.st) this.onState(this.st); } // M/E, re-entry, SuperSource, mix timing: applied to the state as it is
  nameOf(id) { return this.names[id] || ((this.st && this.st.inputs && this.st.inputs[id]) || {}).longName || `ATEM ${id}`; }
  meCount() { return ((this.st && this.st.video && this.st.video.mixEffects) || []).filter(Boolean).length; }
  onState(st) {
    if (!st || !st.video) return;
    this.st = st;
    const a = this.cfg.atem, at = Date.now(), names = {};
    for (const i of Object.values(st.inputs || {})) if (ATEM_LISTED(i)) names[i.inputId] = i.longName || i.shortName || `ATEM ${i.inputId}`;
    this.names = names;
    const meOk = !!(st.video.mixEffects || [])[a.me - 1];
    const err = meOk ? '' : `this ATEM has no M/E ${a.me} (it has ${this.meCount()}): change the program M/E in Settings`;
    if (this.s.online && this.s.error !== err) { this.set({ error: err }); if (err) log(`ATEM: ${err}`); }
    // lamps for the live tally list
    const { pgm, pvw } = atemLamps(st, a);
    for (const id of new Set([...Object.keys(names).map(Number), ...pgm, ...pvw, ...Object.keys(this.lamps).map(Number)])) this.lamp(id, pgm.has(id), pvw.has(id), at);
    if (!meOk) return;
    // keys: never a cut; with key comments on, a line in the .txt
    const m = st.video.mixEffects[a.me - 1], now = {};
    (m.upstreamKeyers || []).forEach((u, i) => { if (u) now[`KEY ${i + 1}`] = [!!u.onAir, u.fillSource]; });
    if (a.me === 1) (st.video.downstreamKeyers || []).forEach((d, i) => { if (d) now[`DSK ${i + 1}`] = [!!d.onAir, d.sources && d.sources.fillSource]; });
    if (this.keys && a.keyComments) for (const [k, [on, fill]] of Object.entries(now)) if (this.keys[k] && this.keys[k][0] !== on) edl.note(`${k} ${on ? 'on' : 'off'}${fill != null ? `: ${this.nameOf(fill)} (${SRC_WORD.atem} ${fill})` : ''}`, at);
    this.keys = now;
    // the picture, once it has held for two frames
    const ids = atemPicture(st, a, this.cfg.switcher.transitionAt === 'end');
    if (!ids.length) return;
    const pic = { ids, names: ids.map(id => this.nameOf(id)) }, key = picKey(pic);
    if (this.cand && this.cand.key === key) return;
    clearTimeout(this._settle);
    this.cand = { key, pic, at };
    if (!this.pic) return this.setPicture(pic, at);   // the first picture after connecting
    if (key === picKey(this.pic)) return;           // back to what's logged within two frames: nothing
    this._settle = setTimeout(() => this.safe(() => { if (this.cand && this.cand.key === key && !this.stopped) this.setPicture(this.cand.pic, this.cand.at); }), this.settleMs);
  }
  info() {
    const a = this.cfg.atem, n = this.meCount();
    return this.swInfo({
      where: DEMO ? '' : `${a.host}${+a.port !== 9910 ? ':' + a.port : ''}`,
      extra: this.st ? `${this.model()}, M/E ${a.me} of ${n || '?'}${this.libErrors ? `, ${this.libErrors} unreadable` : ''}` : '',
    });
  }
}

// ---------- --debug: the switcher's tally, saved to captures/ for tools/replay-tally.js ----------
// One JSON line per message: { t: ms since the capture started, kind, … }. Written in the background
// a second at a time, and a failed write is only logged: it never touches the cut path.
const capture = {
  file: '', buf: [], t0: 0, error: '',
  add(kind, o) {
    if (!DEBUG || DEMO) return;
    if (!this.t0) {
      this.t0 = Date.now();
      const t = new Date();
      this.file = path.join(CFG_DIR, 'captures', `tally_${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}_${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}.jsonl`);
      this.buf.push(JSON.stringify({ t: 0, kind: 'start', at: t.toISOString(), fps: EDL_CFG.fps }));
      log(`DEBUG: saving the switcher's tally to ${this.file}`);
    }
    this.buf.push(JSON.stringify(Object.assign({ t: Date.now() - this.t0, kind }, o)));
  },
  flush() {
    if (!this.buf.length || this.writing) return;
    const text = this.buf.join('\n') + '\n'; this.buf = []; this.writing = true;
    fs.mkdir(path.dirname(this.file), { recursive: true }, () => fs.appendFile(this.file, text, e => {
      this.writing = false;
      const why = e ? e.code || e.message : '';
      if (why && why !== this.error) log(`DEBUG: can't save the tally capture: ${why}`);
      this.error = why;
    }));
  },
  flushSync() { // at shutdown
    if (!this.buf.length) return;
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.appendFileSync(this.file, this.buf.join('\n') + '\n'); this.buf = []; } catch {}
  },
};
setInterval(() => capture.flush(), 1000);

// ---------- EDL files: append-only, and a failed write never stops the server ----------
// Text that can't be written (file open in Excel, network folder gone, disk full) waits in memory
// and is saved with the next cut or the 3-second retry. If the file on disk isn't what was last
// written (deleted, moved, or a write cut short), it is written again in full from memory.
const WRITE_ERR = {
  EBUSY: 'locked by another program (open in Excel?)', EPERM: 'locked or read-only (open in Excel?)',
  EACCES: 'no permission to write there', ENOENT: 'folder not found', ENOSPC: 'disk full', EROFS: 'drive is read-only',
  EISDIR: 'a folder is in the way where the file should be', ENOTDIR: 'part of the path is a file, not a folder',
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
// the .txt log's source columns, per switcher (4 and 24 wide, as for vMix)
const COL = { vmix: ['vMIX', 'vMIX INPUT TITLE        '], tsl: ['TSL ', 'TSL SOURCE NAME         '], atem: ['ATEM', 'ATEM INPUT NAME         '] };
// Record TC = line TC. Past midnight it carries on as 24:00:00:00, 24:00:01:00 … so the timeline
// stays in order (or the timeline starts at edl.recordStart, if set). One .edl per show, with
// 4-digit event numbers after 999 (or 999-event parts with edl.splitAt999). Each event is written
// once, when the next cut gives it an out point; the last one at Stop. Nothing is rewritten.
// An ISO deck's state at a cut (item 6): rec (recording: its timecode), count (stopped reporting while it was
// recording, during this log: its timecode counted on from its last reading), stopped (reporting, not
// recording), offline (not reporting, nothing to count from), notc (recording, but no timecode). Only rec and
// count give an event its reel; a cut whose decks are all stopped or offline is a gap (AX) naming them.
const ISO_TAG = { rec: '', count: ' (OFFLINE: TC counted on)', stopped: ' (NOT RECORDING)', offline: ' (OFFLINE)', notc: ' (NO TIMECODE)' };
const ISO_WHY = { stopped: 'NOT RECORDING', offline: 'OFFLINE', notc: 'NO TIMECODE' };
const ISO_WHY_LONG = { stopped: 'was not recording', offline: 'was off the network, not checked', notc: 'sent no timecode' };
const isoOk = d => d.state === 'rec' || d.state === 'count';
const primeDeck = ev => ev.decks.find(isoOk); // the deck that gives the event its reel and source TC
const nameList = a => a.length > 3 ? `${a.slice(0, 3).join(', ')} and ${a.length - 3} more` : a.join(', ');
const hms = ms => new Date(ms).toTimeString().slice(0, 8);
const ago = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`; };
const edl = {
  active: false, events: [], name: '', startedAt: 0, txt: null, cmx: [], open: [], df: false, days: 0, kind: 'vmix', swMoved: false,
  waitUntil: 0, held: [], seenRef: '', lineKey: '', countFrom: null, waited: 0, waitIso: [], isoGone: {},
  // n0: cuts logged before the monitor restarted (events holds only the last few of those, then the new ones);
  // firstAbs: the first cut's place on the timeline; firstStart: when this log started; pending: a log left
  // open when the monitor stopped, not carried on yet (asked on the Control page)
  n0: 0, firstAbs: 0, firstStart: 0, pending: null,
  total() { return this.n0 + this.events.length; },
  // the decks recording a switcher source (by the active switcher's mapping field)
  deckFor(id) { const f = srcField(); return f ? devices.filter(d => d.c[f] != null && +d.c[f] === +id) : []; },
  refDeck() { return devices.find(d => d.c.id === runtime.edlRef && d.s.online && d._tc && d._tcFresh); },
  // the deck chosen for line TC on the Control page, whether it's reporting or not
  chosen() { return runtime.edlRef ? devices.find(d => d.c.id === runtime.edlRef) || null : null; },
  // where line TC comes from now: deck (its timecode), count (it dropped off while logging: counted on
  // from its last reading), clock (it isn't reporting, and hasn't since logging started: the PC clock),
  // pc (no deck chosen: the PC clock, as set up)
  lineSrc() {
    const ref = this.refDeck();
    if (ref) return { src: 'deck', d: ref };
    const c = this.chosen();
    if (!c) return { src: 'pc', d: null };
    return { src: c._tc && this.seenRef === c.c.id ? 'count' : 'clock', d: c };
  },
  stamp(ms) {
    const { src, d } = this.lineSrc();
    const off = +runtime.edlOffset || 0;
    if (src === 'deck') this.seenRef = d.c.id;
    let lineTc = src === 'deck' ? d.tcAt(ms) : src === 'count' ? d.tcCountOn(ms) : null;
    const df = isDf(lineTc || (d && d._tc) || (devices.find(x => x._tc) || {})._tc);
    if (!lineTc) lineTc = todTc(ms, df);
    if (off) lineTc = framesToTc(tcToFrames(lineTc, df) + off, df);
    return { lineTc, df, refStill: !!(src === 'deck' && !d.s.recording), src, name: d ? d.c.name : '', rolling: !!(d && d._tcRolling) };
  },
  // the mark on a cut whose line TC didn't come from the chosen deck
  lineMark(st) {
    if (st.refStill) return '   [line TC deck not rolling]';
    if (st.src === 'count') return st.rolling ? `   [line TC counted on: ${st.name} not reporting]` : `   [line TC held: ${st.name} not reporting]`;
    if (st.src === 'clock') return `   [line TC from PC clock: ${st.name} not reporting]`;
    return '';
  },
  // a line in the .txt (and the server window) when the line TC source changes while logging
  lineCheck(at = Date.now()) {
    if (!this.active || this.waitUntil) return;
    try {
      const { src, d } = this.lineSrc();
      if (src === 'deck') this.seenRef = d.c.id;
      const key = `${src}:${d ? d.c.id : ''}`, was = this.lineKey;
      if (key === was) return;
      this.lineKey = key;
      const [wasSrc, wasId] = was.split(':'), name = d ? d.c.name : '';
      const t = new Date(at), tod = `${t.toTimeString().slice(0, 8)}.${pad(t.getMilliseconds(), 3)}`;
      const st = this.stamp(at), moved = was && wasId !== (d ? d.c.id : '');
      const from = this.countFrom; this.countFrom = null;
      let text = moved ? (d ? `line TC source is now ${name} timecode. ` : 'line TC source is now the computer time of day. ') : '';
      if (src === 'deck') {
        if (wasSrc === 'wait' && !moved) text += `${name} reporting: logging waited ${(this.waited / 1000).toFixed(1)} s for its timecode; cuts in that time are stamped at the moment they happened.`;
        else if (wasSrc === 'count' && !moved && from) {
          // what the count had reached, against what the deck reads now
          const df = isDf(d._tc), now = tcToFrames(d.tcAt(at), df), f0 = tcToFrames(from.tc, isDf(from.tc));
          const counted = from.rolling ? f0 + Math.round((at - from.rx) / 1000 * EDL_CFG.fps) : f0, DAY = dayFrames(df);
          const diff = ((now - counted) % DAY + DAY + DAY / 2) % DAY - DAY / 2; // either side of midnight
          text += `${name} reporting again: its timecode reads ${d.tcAt(at)} and the count had reached ${framesToTc(counted, df)}` +
            (Math.abs(diff) <= 2 ? ' (they match).' : ` (${framesToTc(Math.abs(diff), false)} ${diff > 0 ? 'ahead of' : 'behind'} the count: cuts marked [line TC counted on] may be off by up to that).`);
        } else if (wasSrc === 'clock' && !moved) text += `${name} reporting now: its timecode reads ${d.tcAt(at)} where the PC clock reads ${todTc(at, st.df)}. Cuts marked [line TC from PC clock] used the PC clock.`;
      } else if (src === 'count') {
        this.countFrom = { tc: d._tc, rx: d._tcRxAt, rolling: d._tcRolling };
        text += `${name} stopped reporting: line TC ${d._tcRolling ? 'counts on from' : 'holds at'} its last reading (${d._tc} at ${new Date(d._tcRxAt).toTimeString().slice(0, 8)}${d._tcRolling ? '' : ', not recording'}) until it's back. Those cuts are marked.`;
      } else if (src === 'clock') text += `${name} isn't reporting timecode: line TC comes from the PC clock (time of day) until it does. Those cuts are marked.`;
      if (!text) return;
      this.txt.add(`-- LINE TC\t${tod}\t${st.lineTc}\t${text}\r\n`);
      log(`EDL: ${text}`);
    } catch (e) { log(`EDL: error noting a line TC change: ${e.message}`); }
  },
  // the decks mapped to a source on the active switcher
  mapped() { const f = srcField(); return f ? devices.filter(d => d.c[f] != null) : []; },
  // what logging is waiting for at the start: the line TC deck not reporting yet, and mapped decks that
  // haven't connected (or failed to) since the monitor started
  waitingFor() {
    const out = [], c = this.chosen();
    if (c && !this.refDeck()) out.push({ d: c, line: true });
    for (const d of this.mapped()) if (!d._settled && !out.some(x => x.d === d)) out.push({ d, line: false });
    return out;
  },
  // logging started while the line TC deck wasn't reporting, or decks were still connecting: cuts wait
  // (up to 5 s) for them, then go in stamped at the moment they happened
  hold(fn) { if (!this.waitUntil) return false; this.held.push(fn); return true; },
  release(force) {
    if (!this.waitUntil || (!force && this.waitingFor().length && Date.now() < this.waitUntil)) return;
    clearInterval(this._wait);
    const now = Date.now(), still = this.waitingFor().filter(x => !x.line).map(x => x.d.c.name);
    this.waited = this.refDeck() ? now - this.startedAt : 0;
    this.waitUntil = 0;
    const held = this.held; this.held = [];
    if (this.firstNote) { const f = this.firstNote; this.firstNote = null; f(); }
    this.lineCheck(this.startedAt);
    if (this.waitIso.length) try {
      this.isoLine(this.startedAt, `logging waited ${((now - this.startedAt) / 1000).toFixed(1)} s for ${nameList(this.waitIso)} to connect` +
        (still.length ? `; ${nameList(still)} still not connected, so cuts to ${still.length > 1 ? 'them' : 'it'} are logged as OFFLINE until ${still.length > 1 ? "they're" : "it's"} back` : '') +
        '. Cuts in that time are stamped at the moment they happened.');
    } catch (e) { log(`EDL: error noting the wait: ${e.message}`); }
    this.waitIso = [];
    for (const fn of held) try { fn(); } catch (e) { log(`EDL: error logging a held cut: ${e.message}`); }
  },
  // for the Control page and the monitor: a warning while line TC isn't coming from the chosen deck
  lineInfo() {
    if (!this.active) return null;
    const w = this.waitUntil ? this.waitingFor() : [];
    if (w.length) {
      const left = Math.max(0, Math.ceil((this.waitUntil - Date.now()) / 1000)), line = w.find(x => x.line), iso = w.filter(x => !x.line).map(x => x.d.c.name);
      return line ? { state: 'waiting', what: 'line', deck: line.d.c.name, warn: `Waiting for ${line.d.c.name}'s timecode${iso.length ? ` and for ${nameList(iso)} to connect` : ''} before logging the first cut (up to ${left} s more)` }
        : { state: 'waiting', what: 'decks', deck: nameList(iso), warn: `Waiting for ${nameList(iso)} to connect before logging the first cut (up to ${left} s more)` };
    }
    const { src, d } = this.lineSrc(), name = d ? d.c.name : '';
    const warn = src === 'count' ? `${name} isn't reporting: line TC ${d._tcRolling ? 'is counted on from' : 'holds at'} its last reading until it's back. Those cuts are marked in the .txt.`
      : src === 'clock' ? `${name} isn't reporting: line TC comes from the PC clock (time of day), so record timecode jumps when it's back. Those cuts are marked in the .txt.` : '';
    return { state: src, deck: name, warn };
  },
  // an ISO deck's state at a cut (see ISO_TAG). Counting on needs a reading from this log (or just before)
  deckAt(d, src, at) {
    let state = 'offline', tc = null;
    if (d.s.online && d._tcFresh) { if (!d.s.recording) state = 'stopped'; else { tc = d.tcAt(at); state = tc ? 'rec' : 'notc'; } }
    else if (d._tc && d._tcRolling && d._tcRxAt >= this.startedAt - LINE_WAIT_MS) { tc = d.tcCountOn(at); state = 'count'; }
    return { id: d.c.id, src, name: d.c.name, label: d.c.label || '', tc, state, recording: state === 'rec' };
  },
  // the first cut to a deck being counted on: remember where the count started (until it reports again)
  isoNote(x, at) {
    const d = devices.find(y => y.c.id === x.id);
    if (x.state !== 'count' || this.isoGone[x.id] || !d) return '';
    const g = this.isoGone[x.id] = { tc: d._tc, rx: d._tcRxAt, name: x.name, since: at };
    return `${x.name} isn't reporting, but was recording when it stopped: its timecode is counted on from its last reading (${g.tc} at ${hms(g.rx)}) until it's back. Its cuts say (OFFLINE: TC counted on).`;
  },
  isoLine(at, text) {
    const t = new Date(at);
    this.txt.add(`-- ISO TC\t${t.toTimeString().slice(0, 8)}.${pad(t.getMilliseconds(), 3)}\t${this.stamp(at).lineTc}\t${text}\r\n`);
    log(`EDL: ${text}`);
  },
  // a deck counted on is back (each cut, and every 250 ms): does its timecode match the count?
  isoCheck(at = Date.now()) {
    if (!this.active || this.waitUntil) return;
    for (const id of Object.keys(this.isoGone)) {
      try {
        const g = this.isoGone[id], d = devices.find(x => x.c.id === id);
        if (d && !(d.s.online && d._tcFresh)) continue;
        delete this.isoGone[id];
        let text;
        if (!d) text = `${g.name} was removed in Settings: its cuts marked (OFFLINE: TC counted on) weren't checked.`;
        else if (!d.s.recording) text = `${g.name} reporting again, but not recording: it may have stopped while it was gone, so its cuts marked (OFFLINE: TC counted on) since ${hms(g.since)} may not have been recorded. Check them in the edit.`;
        else {
          const df = isDf(d._tc), now = tcToFrames(d.tcAt(at), df), DAY = dayFrames(df);
          const counted = tcToFrames(g.tc, isDf(g.tc)) + Math.round((at - g.rx) / 1000 * EDL_CFG.fps);
          const diff = ((now - counted) % DAY + DAY + DAY / 2) % DAY - DAY / 2; // either side of midnight
          text = `${g.name} reporting again: its timecode reads ${d.tcAt(at)} and the count had reached ${framesToTc(counted, df)}` +
            (Math.abs(diff) <= 2 ? ' (they match).' : ` (${framesToTc(Math.abs(diff), false)} ${diff > 0 ? 'ahead of' : 'behind'} the count: its cuts marked (OFFLINE: TC counted on) since ${hms(g.since)} may be off by up to that. Check them in the edit.)`);
        }
        this.isoLine(at, text);
      } catch (e) { log(`EDL: error checking an ISO deck: ${e.message}`); }
    }
  },
  newFile(name) { const f = new LogFile(path.join(EDL_DIR, name)); this.open.push(f); return f; },
  // the line TC deck's timecode isn't in yet (the server has just started, or the deck is reconnecting),
  // or decks are still connecting after the server started: cuts wait for them (up to LINE_WAIT_MS)
  waitStart() {
    const waitFor = this.waitingFor();
    this.waitIso = waitFor.filter(x => !x.line).map(x => x.d.c.name);
    if (waitFor.length) {
      this.waitUntil = this.startedAt + LINE_WAIT_MS;
      this._wait = setInterval(() => this.release(), 100);
      log(`EDL: waiting up to ${LINE_WAIT_MS / 1000} s for ${waitFor.map(x => x.line ? `${x.d.c.name}'s timecode (line TC)` : x.d.c.name).join(', ')} before logging the first cut`);
    }
  },
  // ---- carrying on after a crash (review 2.5) ----
  // While logging, runtime-state.json says so (edlRun): the files, the cut count, the last few cuts and the
  // last moment the monitor was known to be running (each cut, and every 2 s). A clean Stop or Ctrl+C clears it.
  persist() {
    if (DEMO || !this.active) return;
    try {
      runtime.edlRun = { name: this.name, kind: this.kind, startedAt: this.firstStart, df: this.df, days: this.days, firstAbs: this.firstAbs,
        count: this.total(), parts: this.cmx.length, aliveAt: Date.now(), recent: this.events.slice(-15) };
      saveRuntime();
    } catch (e) { log(`EDL: couldn't note the log in runtime-state.json: ${e.message}`); }
  },
  // an existing log file, to write on at its end
  reopen(name) {
    const file = path.join(EDL_DIR, name);
    if (!fs.existsSync(file)) return null;
    const f = new LogFile(file), text = fs.readFileSync(file, 'utf8');
    f.text = text; f.savedChars = text.length; f.savedBytes = fs.statSync(file).size;
    this.open.push(f);
    if (text && !text.endsWith('\n')) f.add('\r\n'); // a line cut short when the monitor stopped
    return f;
  },
  // at start-up: was a log left open? Back within RESUME_MS: carry on in the same files. Later (or if the files
  // don't match the note): the Control page asks.
  boot() {
    const run = runtime.edlRun;
    if (DEMO || !isObj(run) || !run.name) return;
    let problem = '';
    try {
      const txt = path.join(EDL_DIR, run.name + '.txt'), n = fs.existsSync(txt) ? cutCount(txt) : -1;
      if (n < 0) problem = `${run.name}.txt isn't in the EDL folder any more`;
      else if (n !== run.count) problem = `${run.name}.txt has ${n} cuts where the monitor last noted ${run.count}, so it can't safely carry on in the same files`;
      else if (!Array.isArray(run.recent) || (run.count && !run.recent.length)) problem = 'the note of it in runtime-state.json is incomplete';
    } catch (e) { problem = `its files couldn't be read (${e.code || e.message})`; }
    this.pending = { run, problem };
    const age = Date.now() - (+run.aliveAt || 0);
    if (!problem && age >= 0 && age <= RESUME_MS) return this.resume('restarted, and back within 5 minutes, so it carried on by itself');
    log(`EDL: logging was on when the monitor stopped at ${hms(+run.aliveAt || 0)} (${run.name}), ${problem || `${ago(age)} ago`}. The Control page asks what to do with that log.`);
  },
  // carry on in the files of the log left open
  resume(how) {
    const p = this.pending, run = p && p.run;
    if (this.active || !run || p.problem) return false;
    applyEdlSettings();
    if (!fs.existsSync(path.join(EDL_DIR, run.name + '.txt'))) { p.problem = `${run.name}.txt isn't in the EDL folder (${EDL_DIR})`; return false; }
    this.pending = null;
    const now = Date.now(), stopped = Math.min(+run.aliveAt || now, now);
    Object.assign(this, { name: run.name, kind: run.kind in COL ? run.kind : 'vmix', df: !!run.df, days: +run.days || 0, firstAbs: +run.firstAbs || 0,
      events: run.recent.slice(), cmx: [], swMoved: false, firstStart: +run.startedAt || now });
    this.n0 = run.count - this.events.length;
    this.open = this.open.filter(f => f.unsaved);
    this.txt = this.reopen(run.name + '.txt');
    for (let k = 1; k <= (+run.parts || 0); k++) { const f = this.reopen(`${run.name}${SPLIT ? '_part' + pad(k, 2) : ''}.edl`); if (f) this.cmx[k - 1] = f; }
    const last = this.events[this.events.length - 1];
    if (last) last.restart = { from: Math.max(stopped, last.at), to: now }; // its .edl event says so when the next cut ends it
    this.active = true; this.startedAt = now;
    const ref = this.refDeck(), chosen = this.chosen();
    this.seenRef = ref ? ref.c.id : ''; this.countFrom = null; this.waited = 0; this.held = []; this.isoGone = {};
    this.lineKey = ref ? `deck:${ref.c.id}` : chosen ? `wait:${chosen.c.id}` : 'pc:';
    const text = `The monitor stopped at ${hms(stopped)} (when it was last known to be running${last ? `, with cut ${pad(last.n, 4)} on air` : ''}) and logs again from ${hms(now)}: ${ago(now - stopped)} with nothing logged. It was ${how}.` +
      (last ? ` In the .edl, cut ${pad(last.n, 4)} runs on to the next cut, with a comment saying so: check that stretch against the line cut.` : '');
    log(`EDL: carrying on in ${run.name}.txt: ${text}`);
    this.waitStart();
    const note = () => {
      try {
        const t = new Date(now), tod = `${t.toTimeString().slice(0, 8)}.${pad(t.getMilliseconds(), 3)}`, lineTc = this.stamp(now).lineTc;
        this.txt.add(`-- RESTART\t${tod}\t${lineTc}\t${text}\r\n`);
        for (const s of tcCheck.summary('as logging carries on')) this.txt.add(`-- TC CHECK\t${tod}\t${lineTc}\t${s}\r\n`);
      } catch (e) { log(`EDL: error noting the restart: ${e.message}`); }
    };
    if (this.waitUntil) this.firstNote = note; else note(); // after the wait for the decks, before anything else
    this.persist();
    if (sw && sw.pic) this.onPicture(sw.pic, now, true);
    return true;
  },
  // close the log left open without carrying on: its last cut ends when the monitor was last known to be running
  closeOld(why) {
    const p = this.pending; this.pending = null;
    if (!p || this.active) return;
    const run = p.run;
    runtime.edlRun = null; saveRuntime();
    try {
      applyEdlSettings();
      this.open = this.open.filter(f => f.unsaved);
      const txt = this.reopen(run.name + '.txt');
      if (!txt) { log(`EDL: ${run.name}.txt isn't there to close`); return; }
      const at = +run.aliveAt || Date.now(), t = new Date(at), tod = `${t.toTimeString().slice(0, 8)}.${pad(t.getMilliseconds(), 3)}`;
      Object.assign(this, { name: run.name, events: [], cmx: [], n0: +run.count || 0 });
      if (!p.problem && Array.isArray(run.recent) && run.recent.length) {
        Object.assign(this, { kind: run.kind in COL ? run.kind : 'vmix', df: !!run.df, days: +run.days || 0, firstAbs: +run.firstAbs || 0, events: run.recent.slice() });
        this.n0 = run.count - this.events.length;
        for (let k = 1; k <= (+run.parts || 0); k++) { const f = this.reopen(`${run.name}${SPLIT ? '_part' + pad(k, 2) : ''}.edl`); if (f) this.cmx[k - 1] = f; }
        const last = this.events[this.events.length - 1], DAY = dayFrames(this.df);
        const endAbs = last.abs + Math.max(1, Math.round(Math.max(0, at - last.at) / 1000 * EDL_CFG.fps));
        this.writeEvent(last, endAbs);
        const endTc = framesToTc(((endAbs - this.days * DAY) % DAY + DAY) % DAY, this.df);
        txt.add(`-- RESTART\t${tod}\t${endTc}\tThe monitor stopped at ${hms(at)} (when it was last known to be running, with cut ${pad(last.n, 4)} on air), and this log was closed without carrying on (${why}). Cut ${pad(last.n, 4)} ends there in the .edl.\r\n\r\nEND\t${hms(at)}\t${endTc}\r\n`);
      } else txt.add(`-- RESTART\t${tod}\t--:--:--:--\tThe monitor stopped at ${hms(at)}, and this log was closed without carrying on (${why}${p.problem ? ': ' + p.problem : ''}).${run.count ? ' Its last cut has no out point, so it isn\'t in the .edl.' : ''}\r\n`);
      log(`EDL: closed ${run.name} without carrying on (${why})`);
      this.events = []; this.n0 = +run.count || 0;
    } catch (e) { log(`EDL: error closing ${run.name}: ${e.message}`); }
  },
  start() {
    if (this.active) return;
    if (this.pending) this.closeOld('a new log was started instead');
    applyEdlSettings();
    const t = new Date();
    const stem = `${showStem()}_${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}_${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}`;
    let name = stem;
    for (let i = 2; fs.existsSync(path.join(EDL_DIR, name + '.txt')); i++) name = `${stem}-${i}`; // never overwrite a log
    this.name = name; this.events = []; this.cmx = []; this.days = 0; this.df = false; this.swMoved = false; this.n0 = 0; this.firstAbs = 0; this.firstNote = null;
    this.kind = cfg.switcher.type in COL ? cfg.switcher.type : 'vmix';
    const f = srcField();
    this.active = true; this.startedAt = this.firstStart = Date.now();
    this.open = this.open.filter(f => f.unsaved); // an earlier log that still couldn't be saved keeps retrying
    this.txt = this.newFile(name + '.txt');
    const ref = this.refDeck(), chosen = this.chosen();
    this.seenRef = ref ? ref.c.id : ''; this.countFrom = null; this.waited = 0; this.held = []; this.isoGone = {};
    this.lineKey = ref ? `deck:${ref.c.id}` : chosen ? `wait:${chosen.c.id}` : 'pc:';
    this.txt.add([
      `EDIT LOG — ${cfg.showName}${cfg.day ? `  ·  Day ${cfg.day}` : ''}`,
      `Started ${t.toLocaleString()}`,
      `Logged by ${PRODUCT} ${V_SHORT} (${BUILD_TEXT})`,
      `Line TC source: ${chosen ? chosen.c.name + ' timecode' : 'computer time of day'}${runtime.edlOffset ? `  (offset ${runtime.edlOffset} frames)` : ''}`,
      `ISO TC = timecode on the deck recording that camera at the moment of the cut`,
      '',
      'DECKS',
      ...devices.map(d => `  ${d.c.name.padEnd(14)}${(d.c.label || '').padEnd(20)}${f && d.c[f] != null ? SRC_WORD[this.kind] + ' ' + d.c[f] : ''}`),
      '',
      ['#', 'TIME OF DAY ', 'LINE TC    ', 'ISO TC     ', ...COL[this.kind], 'ISO DECK(S)'].join('\t'),
      '',
    ].join('\r\n'));
    log(`EDL: logging to ${this.txt.file}`);
    try {
      for (const text of tcCheck.summary('as logging starts')) this.txt.add(`-- TC CHECK\t${t.toTimeString().slice(0, 8)}.${pad(t.getMilliseconds(), 3)}\t${this.stamp(this.startedAt).lineTc}\t${text}\r\n`);
    } catch (e) { log(`EDL: error noting the timecode check: ${e.message}`); }
    this.waitStart();
    this.persist();
    if (sw && sw.pic) this.onPicture(sw.pic, this.startedAt, true);
  },
  stop() {
    if (!this.active) return;
    this.release(true); // cuts still waiting for the line TC deck go in first
    const now = Date.now();
    this.isoCheck(now);
    for (const g of Object.values(this.isoGone)) try {
      this.isoLine(now, `${g.name} still not reporting when logging stopped: its cuts since ${hms(g.since)} are counted on, not checked. Check them in the edit.`);
    } catch (e) { log(`EDL: error noting ${g.name}: ${e.message}`); }
    this.isoGone = {};
    try { for (const text of tcCheck.summary('when logging stopped')) tcCheck.note(text, now); } catch (e) { log(`EDL: error noting the timecode check: ${e.message}`); }
    this.active = false;
    const { lineTc } = this.stamp(now);
    const last = this.events[this.events.length - 1];
    if (last) this.writeEvent(last, this.place(lineTc).abs);
    this.txt.add(`\r\nEND\t${new Date(now).toTimeString().slice(0, 8)}\t${lineTc}\r\n`);
    const unsaved = this.open.filter(f => f.unsaved).map(f => f.name);
    runtime.edlRun = null; saveRuntime(); // closed: nothing to carry on after a restart
    log(`EDL: stopped (${this.total()} events)${unsaved.length ? `. NOT SAVED YET: ${unsaved.join(', ')}; still retrying` : ''}`);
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
  recPos(abs) { return REC_START ? tcToFrames(REC_START, this.df) + abs - this.firstAbs : abs; },
  part(n) { return SPLIT ? Math.ceil(n / 999) : 1; },
  cmxFor(n) {
    const k = this.part(n);
    if (!this.cmx[k - 1]) {
      const f = this.cmx[k - 1] = this.newFile(`${this.name}${SPLIT ? '_part' + pad(k, 2) : ''}.edl`);
      f.add(`TITLE: ${showStem()}${SPLIT ? ' PART ' + pad(k, 2) : ''}\r\nFCM: ${this.df ? 'DROP FRAME' : 'NON-DROP FRAME'}\r\n\r\n`);
      if (k > 1) log(`EDL: part ${pad(k - 1, 2)} complete (999 events), now writing ${f.name}`);
    }
    return this.cmx[k - 1];
  },
  // a new picture on program: pic = { ids: [switcher source IDs], names: [their names] }. One source is
  // a cut; two or more mapped cameras is a box (one multi-camera event, the first camera as the reel);
  // a source no deck records is logged with no ISO, so the line cut is complete.
  onPicture(pic, at, initial = false) {
    if (!this.active || this.hold(() => this.onPicture(pic, at, initial))) return;
    this.lineCheck(at);
    this.isoCheck(at);
    const prev = this.events[this.events.length - 1];
    if (prev && at < prev.at) at = prev.at; // a backdated cut never goes before the one before it
    const decks = [];
    for (const id of pic.ids) for (const d of this.deckFor(id))
      if (!decks.some(x => x.id === d.c.id)) decks.push(this.deckAt(d, id, at));
    // the switcher was changed in Settings while logging: the new one's first picture is only a cut if it's different decks
    if (this.swMoved && prev) {
      this.swMoved = false;
      const ids = x => x.map(d => d.id).sort().join();
      if (decks.length && ids(decks) === ids(prev.decks)) return;
    }
    this.swMoved = false;
    const st = this.stamp(at), { lineTc } = st;
    if (!this.total()) this.df = isDf(lineTc);
    const { abs, midnight } = this.place(lineTc);
    if (!this.total()) this.firstAbs = abs;
    const cams = pic.ids.filter(id => decks.some(d => d.src === id));
    const ev = {
      n: this.total() + 1, at, abs, kind: sw ? sw.kind : this.kind, ids: pic.ids.slice(), names: pic.names.slice(),
      input: pic.ids.join('+'), title: pic.names.join(' + '), lineTc, decks, multi: cams.length > 1, mark: this.lineMark(st),
    };
    this.events.push(ev);
    const t = new Date(at);
    const tod = `${t.toTimeString().slice(0, 8)}.${pad(t.getMilliseconds(), 3)}`;
    const p = primeDeck(ev), deckTxt = this.deckText(ev);
    let txt = '';
    if (midnight) txt += `-- MIDNIGHT${REC_START ? '' : ': in the .edl, record timecode carries on past 23:59:59:29 as 24:00:00:00 and up'}\r\n`;
    if (SPLIT && ev.n % 999 === 1 && ev.n > 1) txt += `-- EDL PART ${pad(this.part(ev.n), 2)} STARTS: cut ${pad(ev.n, 4)} is event 001 in ${this.name}_part${pad(this.part(ev.n), 2)}.edl\r\n`;
    for (const x of decks) { const note = this.isoNote(x, at); if (note) { txt += `-- ISO TC\t${tod}\t${lineTc}\t${note}\r\n`; log(`EDL: ${note}`); } }
    txt += [pad(ev.n, 4), tod, lineTc, (p && p.tc) || '--:--:--:--', ev.input.padStart(4), ev.title.padEnd(24), deckTxt + ev.mark].join('\t') + '\r\n';
    this.txt.add(txt);
    recReport.cut(ev); // review 3.3: counts only (never throws)
    if (prev) this.writeEvent(prev, abs); // the previous cut now has its out point
    this.cmxFor(ev.n);                    // the .edl (or a new part) exists from its first cut
    if (!initial) log(`EDL ${pad(ev.n, 4)}: ${SW_TYPES[ev.kind]} ${ev.input} ${ev.title} → ${deckTxt}`);
    if (midnight) log(`EDL: passed midnight; record timecode carries on as ${framesToTcLong(this.recPos(abs), this.df)}`);
    this.persist(); // so a restart carries on from this cut
  },
  // the open event turned out to be a box (TSL: two cameras still on air after the longest dissolve):
  // it becomes one multi-camera event from the same moment, with the first camera on air as the reel
  upgrade(was, pic) {
    if (this.hold(() => this.upgrade(was, pic))) return;
    const ev = this.events[this.events.length - 1];
    if (!this.active || !ev || ev.input !== picKey(was)) return;
    const decks = [];
    for (const id of pic.ids) for (const d of this.deckFor(id)) {
      if (decks.some(x => x.id === d.c.id)) continue;
      const had = ev.decks.find(x => x.id === d.c.id);
      decks.push(had || this.deckAt(d, id, ev.at));
    }
    const cams = pic.ids.filter(id => decks.some(d => d.src === id));
    Object.assign(ev, { ids: pic.ids.slice(), names: pic.names.slice(), input: pic.ids.join('+'), title: pic.names.join(' + '), decks, multi: cams.length > 1 });
    const p = primeDeck(ev), deckTxt = this.deckText(ev);
    for (const x of decks) { const note = this.isoNote(x, ev.at); if (note) this.isoLine(Date.now(), note); }
    this.txt.add(`-- BOX (cut ${pad(ev.n, 4)}) ISO TC ${(p && p.tc) || '--:--:--:--'}: ${ev.input} ${ev.title} → ${deckTxt}. In the .edl, cut ${pad(ev.n, 4)} is one event on ${p ? reelOf(p.name) : 'AX'}'s reel\r\n`);
    log(`EDL ${pad(ev.n, 4)}: is a box: ${SW_TYPES[ev.kind]} ${ev.input} ${ev.title} → ${deckTxt}`);
    this.persist();
  },
  // a line in the .txt only (ATEM key comments: "DSK 1 on: Lower Third"); not a cut, not in the .edl
  note(text, at = Date.now()) {
    if (!this.active || this.hold(() => this.note(text, at)) || !this.total()) return;
    try {
      const t = new Date(at);
      this.txt.add(`-- KEY\t${t.toTimeString().slice(0, 8)}.${pad(t.getMilliseconds(), 3)}\t${this.stamp(at).lineTc}\t${text}\r\n`);
    } catch (e) { log(`EDL: error noting "${text}": ${e.message}`); } // runs just before a cut is worked out: never throws
  },
  deckText(ev) {
    const one = d => d.name + (d.label ? ` [${d.label}]` : '') + (ISO_TAG[d.state] || '');
    if (!ev.decks.length) return '— no ISO —';
    if (!ev.multi) return ev.decks.map(one).join(', ');
    return 'BOX: ' + ev.ids.map(id => ev.decks.filter(d => d.src === id).map(one).join(', ')).filter(Boolean).join(' + ');
  },
  // CMX 3600: record TC = line TC, source TC = ISO deck TC. Up to 999 the event number is 3 digits
  // and two spaces; from 1000 it's 4 digits and one space, so every other column stays in place.
  writeEvent(e, endAbs) {
    const df = this.df, dur = endAbs - e.abs;
    if (dur < 1) return; // cut away again within the same frame: nothing to put on the timeline
    // the reel: the first deck on air that was recording (or counted on); none: a gap (AX) naming the decks
    const recIn = this.recPos(e.abs), p = primeDeck(e), others = e.decks.filter(d => d !== p);
    const reel = p ? safeName(p.name).replace(/_/g, '').slice(0, 8) || 'AX' : 'AX';
    const srcIn = p ? tcToFrames(p.tc, df) : recIn;
    const tag = d => d.state === 'count' ? ' (TC counted on)' : ISO_WHY[d.state] ? ` (${ISO_WHY[d.state].toLowerCase()})` : '';
    const noIso = e.decks.map(d => `${d.name} ${ISO_WHY_LONG[d.state]}`).join(', ');
    const num = SPLIT ? (e.n - 1) % 999 + 1 : e.n;
    const tc = f => framesToTcLong(f, df);
    const cut = SPLIT ? `CUT ${pad(e.n, 4)}: ` : '';
    const src = (id, name) => `${SRC_WORD[e.kind] || 'vMix input'} ${id} ${name}`;
    const lines = [
      `${num < 1000 ? pad(num, 3) + '  ' : pad(num, 4) + ' '}${reel.padEnd(8)} V     C        ${tc(srcIn)} ${tc(srcIn + dur)} ${tc(recIn)} ${tc(recIn + dur)}`,
      `* FROM CLIP NAME: ${p ? p.name : e.decks.length ? `${e.title} - ${e.decks.map(d => `${d.name} ${ISO_WHY[d.state]}`).join(', ')}` : e.kind === 'vmix' ? 'vMix ' + e.input : e.title}`,
    ];
    if (e.multi) {
      lines.push(`* COMMENT: ${cut}BOX: ${e.ids.map((id, i) => src(id, e.names[i])).join(' + ')}`);
      lines.push(p ? `* COMMENT: ALSO ON AIR: ${others.map(d => `${d.name}${d.tc ? ' ' + d.tc : ''}${tag(d)}`).join(', ')}` : `* COMMENT: NO ISO: ${noIso}`);
    } else lines.push(`* COMMENT: ${cut}${e.ids && e.ids.length > 1 ? e.ids.map((id, i) => src(id, e.names[i])).join(' + ') : src(e.input, e.title)}${p ? '' : e.decks.length ? ` (no ISO: ${noIso})` : ' (no ISO recording)'}${p && others.length ? ' — also on ' + others.map(d => d.name + tag(d)).join(', ') : ''}`);
    if (p && p.state === 'count') lines.push(`* COMMENT: ISO TC COUNTED ON: ${p.name} wasn't reporting, so its timecode is counted on from its last reading`);
    if (e.restart) lines.push(`* COMMENT: MONITOR RESTARTED: nothing was logged from ${hms(e.restart.from)} to ${hms(e.restart.to)}, so this shot may have been cut away from in that time`);
    this.cmxFor(e.n).add([...lines, '', ''].join('\r\n'));
  },
  info() {
    const bad = this.open.find(f => f.error), cur = this.cmx[this.cmx.length - 1];
    return {
      active: this.active, name: this.name, startedAt: this.firstStart || this.startedAt, count: this.total(),
      resumable: this.pending ? { name: this.pending.run.name, stoppedAt: this.pending.run.aliveAt, count: this.pending.run.count, canResume: !this.pending.problem, why: this.pending.problem || '' } : null,
      edlFile: cur ? cur.name : this.name ? `${this.name}${SPLIT ? '_part01' : ''}.edl` : '',
      saveError: bad ? `${bad.name}: ${bad.error}` : '',
      line: this.lineInfo(),
      iso: this.active ? Object.values(this.isoGone).map(g => g.name) : [],
      recent: this.events.slice(-15).reverse().map(e => ({ n: e.n, at: e.at, kind: e.kind, input: e.input, title: e.title, lineTc: e.lineTc, mark: e.mark.trim().replace(/^\[|\]$/g, ''), decks: e.decks, multi: e.multi })),
    };
  },
};
setInterval(() => edl.flushAll(), 3000);
setInterval(() => { if (edl.active) edl.persist(); }, 2000); // when the monitor was last known to be running, for a restart
// ---------- timecode check (item 6; review 1.2 to 1.6) ----------
// The decks are fed the same timecode (a generator looped through them), so every deck that's recording
// should read the same. Compared every second: the recording HyperDecks, and the TASCAM when it reports
// timecode (REAPER's position isn't timecode, so it's left out). Against the line TC deck when one is
// chosen; with none, against the majority (most of the decks within the margin of each other). If most
// of the others agree with each other but not with the line TC deck, the line TC deck is the odd one out
// and is flagged instead of all the others. More than TC_CHECK_FRAMES apart, twice running, is a warning
// on the deck's tile, on the Control page, and as a -- TC CHECK line in the EDL log. A deck in another
// frame mode (drop / non-drop) from the others is flagged for that and not compared.
// A broken timecode loop or a deck on internal timecode shows up here before it shows up in the edit.
const TC_CHECK_FRAMES = 10;
const offText = fr => { const a = Math.abs(fr), s = Math.floor(a / NOM), f = a % NOM; return s >= 60 ? framesToTc(a, false) : `${s ? s + ' s ' : ''}${f} fr`; };
const rawDf = tc => String(tc || '').includes(';'); // the deck's own frame mode, as it reports it
const tcCheck = {
  pending: {}, // deck id → frames off at the last check (out once it's off twice running)
  last: {},    // deck id → { name, text, ref, at }: out when last compared (at), not compared since
  modeSaid: {}, // deck id → the frame-mode warning last logged
  state: { mode: 'off', text: '', agree: 0, compared: 0, spread: null, maxSpread: null, maxAt: 0, quietSince: 0 },
  // Each deck gets one of three outcomes every second: compared and within the margin (match), compared
  // and out (out), or not compared (unchecked: the check is off, nothing to compare with, it isn't
  // recording or reporting, or it's in another frame mode). Only a real match says "matches".
  run(now = Date.now()) {
    const chosen = runtime.edlRef ? devices.find(d => d.c.id === runtime.edlRef) : null;
    const kinds = d => d.c.type === 'hyperdeck' || d.c.type === 'tascam';
    const live = d => d.s.online && d._tcFresh && d.s.recording && d._tc;
    const idle = d => !d.s.online || !d._tcFresh ? "isn't reporting" : !d.s.recording ? 'stopped recording' : 'has no timecode';
    const checked = devices.filter(kinds);
    const L = checked.filter(d => live(d));
    const voters = L.filter(d => !runtime.bypass[d.c.id]);
    // frame modes (review 1.5): the HyperDecks' own (the TASCAM doesn't say), the one most of them use
    const modeOf = d => d.c.type === 'hyperdeck' ? rawDf(d._tc) : null;
    const nDf = voters.filter(d => modeOf(d) === true).length, nNd = voters.filter(d => modeOf(d) === false).length;
    const refLive = chosen && live(chosen);
    const stdMode = nDf > nNd ? true : nNd > nDf ? false : refLive && modeOf(chosen) != null ? modeOf(chosen) : null;
    const modeOk = d => modeOf(d) == null || stdMode == null || modeOf(d) === stdMode;
    const M = TC_CHECK_FRAMES, df = stdMode != null ? stdMode : isDf(L[0] && L[0]._tc), DAY = dayFrames(df);
    const wrap = x => ((x % DAY) + DAY + DAY / 2) % DAY - DAY / 2;
    const fr = d => tcToFrames(d.tcAt(now), df);
    const cluster = list => { // the biggest group within the margin of one deck (its centre)
      let best = null;
      for (const c of list) {
        const m = list.filter(d => Math.abs(wrap(fr(d) - fr(c))) <= M);
        const sp = m.length ? Math.max(...m.map(d => wrap(fr(d) - fr(c)))) - Math.min(...m.map(d => wrap(fr(d) - fr(c)))) : 0;
        if (!best || m.length > best.m.length || (m.length === best.m.length && sp < best.sp)) best = { c, m, sp };
      }
      return best;
    };
    const cmp = voters.filter(modeOk); // compared with each other
    // the reference: { deck, label (for the tile), text (for sentences) } or why there's none
    let ref = null, off = '', oddRef = null, noMajority = false;
    if (W.tcCheck === false) off = 'The timecode check was switched off in Settings';
    else if (chosen && !refLive) off = `${chosen.c.name} (line TC) ${idle(chosen)}, so the timecode check is off until it records again`;
    else if (chosen && !modeOk(chosen)) {
      const b = cluster(cmp);
      if (b && b.m.length >= 2) { ref = { deck: b.c, label: 'others', text: 'the other decks', many: b.m.length }; }
      else off = `${chosen.c.name} (line TC) is in another frame mode from the other decks, so they can't be compared with it`;
    } else if (chosen) {
      const others = cmp.filter(d => d !== chosen);
      const b = others.length >= 2 ? cluster(others) : null;
      if (b && b.m.length > others.length / 2 && Math.abs(wrap(fr(chosen) - fr(b.c))) > M) { // review 1.3: the line TC deck is the odd one out
        oddRef = { deck: chosen, n: b.m.length, center: b.c };
        ref = { deck: b.c, label: 'others', text: 'the other decks', many: b.m.length };
      } else ref = { deck: chosen, label: chosen.c.name, text: `${chosen.c.name} (line TC)` };
    } else if (cmp.length < 2) off = cmp.length ? `Only ${cmp[0].c.name} is recording, so there's nothing to compare its timecode with` : '';
    else { // review 1.2: no line TC deck chosen: the majority
      const b = cluster(cmp);
      if (b.m.length > cmp.length / 2) ref = { deck: b.c, label: 'others', text: 'the other decks', many: b.m.length };
      else noMajority = true;
    }
    // frame mode flags
    for (const d of checked) {
      try {
        const bad = W.tcCheck !== false && live(d) && !modeOk(d);
        const others = stdMode ? 'drop frame' : 'non-drop';
        d._tcMode = bad ? { df: modeOf(d), vs: chosen && refLive && modeOk(chosen) && d !== chosen ? `${chosen.c.name} is ${others}` : `the others are ${others}` } : null;
        const say = bad ? `${d.c.name} is recording ${modeOf(d) ? 'drop-frame' : 'non-drop'} timecode (${d._tc}); ${d._tcMode.vs}. Check its timecode settings: a deck in another frame mode can't be compared, and its clips won't line up by timecode in the edit.` : '';
        if (say !== (this.modeSaid[d.c.id] || '')) {
          if (say) this.note(say, now);
          else if (this.modeSaid[d.c.id] && live(d)) this.note(`${d.c.name} is in the same frame mode as the other decks again (${modeOf(d) ? 'drop frame' : 'non-drop'}).`, now);
          this.modeSaid[d.c.id] = say;
        }
      } catch (e) { log(`timecode check: ${d.c.name}: ${e.message}`); }
    }
    // the spread among the decks that agree (review 1.6), and the most seen while they record
    const st = this.state, base = ref ? ref.deck : null;
    const agreeing = base ? cmp.filter(d => Math.abs(wrap(fr(d) - fr(base))) <= M) : [];
    st.spread = agreeing.length >= 2 ? Math.max(...agreeing.map(fr)) - Math.min(...agreeing.map(fr)) : null;
    if (agreeing.length >= 2) {
      st.quietSince = 0;
      if (st.maxSpread == null || st.spread > st.maxSpread) { st.maxSpread = st.spread; st.maxAt = now; }
    } else if (!L.length) { if (!st.quietSince) st.quietSince = now; else if (now - st.quietSince > 5000) { st.maxSpread = null; st.maxAt = 0; } }
    st.compared = cmp.length;
    st.agree = agreeing.length - (ref && ref.deck === chosen ? 1 : 0); // with a line TC deck: the others that agree with it
    st.mode = W.tcCheck === false ? 'off' : off ? 'waiting' : noMajority ? 'nomajority' : !ref ? 'waiting' : oddRef ? 'oddref' : chosen ? 'ref' : 'majority';
    st.text = off; st.ref = ref ? ref.text : ''; st.refName = chosen ? chosen.c.name : '';
    st.oddRef = oddRef ? oddRef.deck.c.name : '';

    for (const d of checked) {
      try {
        let was = d._tcOff;
        if (chosen && d === chosen && !oddRef && modeOk(chosen)) { // the line TC deck itself, when it's the reference
          delete this.pending[d.c.id];
          if (was && was.line) { // it was the odd one out
            if (!live(d)) this.park(d, was, now, `${d.c.name} (line TC) ${idle(d)}`, true);
            else if (ref && ref.deck === chosen) { d._tcOff = null; this.note(`${d.c.name} (line TC) matches the other decks again; they're compared with it again.`, now); }
            else d._tcOff = null;
          } else if (was) d._tcOff = null;
          continue;
        }
        let result = 'unchecked', diff = 0, why = off, own = false, label = ref ? ref.label : '', text2 = ref ? ref.text : '', vsTc = '';
        if (!why && !live(d)) { why = `${d.c.name} ${idle(d)}`; own = true; }
        if (!why && !modeOk(d)) { why = `${d.c.name} is in another frame mode`; own = true; }
        if (!why && noMajority) {
          result = 'differ';
        } else if (!why && ref) {
          if (oddRef && d === oddRef.deck) { label = `the other ${oddRef.n}`; text2 = `the other ${oddRef.n} decks, which agree with each other`; }
          diff = d === ref.deck ? 0 : wrap(fr(d) - fr(ref.deck));
          vsTc = ref.deck.tcAt(now);
          result = Math.abs(diff) > M ? 'out' : 'match';
        } else if (!why) why = 'Nothing to compare with';
        if (result === 'match' || result === 'unchecked') delete this.pending[d.c.id];
        if (result === 'unchecked') { if (was) this.park(d, was, now, why, own); continue; }
        if (result === 'match') {
          const gone = this.last[d.c.id]; delete this.last[d.c.id];
          if (was && was.label !== label) d._tcOff = null; // the reference changed (the line TC deck is the odd one out): the note on that says it
          else if (was) { d._tcOff = null; this.note(`${d.c.name}'s timecode matches ${text2} again.`, now); }
          else if (gone) this.note(`${d.c.name}'s timecode matches ${text2} now: it was ${gone.text} ${gone.ref.replace(/ \(line TC\)$/, '')} when last compared, at ${hms(gone.at)}.`, now);
          continue;
        }
        const key = result === 'differ' ? 'differ' : diff;
        if (!was && this.pending[d.c.id] == null) { this.pending[d.c.id] = key; continue; } // once could be a late reading
        delete this.pending[d.c.id]; delete this.last[d.c.id];
        if (result === 'differ') {
          const moved = !was || !was.differ;
          d._tcOff = { differ: true, frames: 0, short: 'DECKS DIFFER', text: 'not agreeing with', ref: 'the other decks', label: 'no majority', tc: d.tcAt(now), refTc: '', since: was ? was.since : now, at: now };
          if (moved && !this._differSaid) {
            this._differSaid = now;
            this.note(`The recording decks' timecodes don't agree, and no majority of them does: ${cmp.map(x => `${x.c.name} reads ${x.tcAt(now)}`).join(', ')}. With no line TC deck chosen there's no telling which is right: check their timecode feeds, or choose the line TC deck on the Control page.`, now);
          }
          continue;
        }
        const text = `${offText(diff)} ${diff > 0 ? 'ahead of' : 'behind'}`, short = `${diff > 0 ? '+' : '−'}${offText(diff)}`;
        const moved = !was || was.differ || was.label !== label || Math.abs(was.frames - diff) > M;
        d._tcOff = { frames: diff, short, text, ref: text2, label, tc: d.tcAt(now), refTc: vsTc, since: was && !was.differ ? was.since : now, at: now, line: !!(oddRef && d === oddRef.deck) };
        if (!moved) continue;
        if (oddRef && d === oddRef.deck)
          this.note(`${d.c.name} (line TC) is ${offText(diff)} ${diff > 0 ? 'ahead of' : 'behind'} the other ${oddRef.n} decks, which agree with each other: it reads ${d._tcOff.tc} where they read ${vsTc}. ${d.c.name} is probably the one that's off (internal timecode, or its timecode feed): check it. The other decks are compared with each other until it's back. This log's line TC comes from ${d.c.name}.`, now);
        else this.note(`${d.c.name}'s timecode is ${text} ${text2}: it reads ${d._tcOff.tc} where ${ref.deck === chosen ? ref.deck.c.name : 'they'} read${ref.deck === chosen ? 's' : ''} ${vsTc}. Check its timecode feed: its clips won't line up with the other decks by timecode in the edit${edl.active ? ' (its cuts in this log still use its own timecode)' : ''}.`, now);
      } catch (e) { log(`timecode check: ${d.c.name}: ${e.message}`); }
    }
    if (!noMajority) this._differSaid = 0;
    for (const id of Object.keys(this.last)) if (!devices.some(d => d.c.id === id)) delete this.last[id];
  },
  // a deck that was out can't be compared any more: clear its tile, say why, and keep the last offset
  // own: the reason is the deck's own ("HD 02 stopped recording while … ahead of HD 01: not checked since")
  park(d, was, now, why, own = false) {
    d._tcOff = null;
    if (was.differ) return; // "the decks differ" isn't an offset to remember
    this.last[d.c.id] = { name: d.c.name, text: was.text, ref: was.ref, at: was.at }; // at: when it was last compared
    this.note(own ? `${why} while ${was.text} ${was.ref}: not checked since.`
      : `${why}. ${d.c.name} was ${was.text} ${was.ref.replace(/ \(line TC\)$/, '')} when last compared, and hasn't been checked since.`, now);
  },
  // at the start and end of a log: decks out, or out when last compared
  summary(when) {
    const out = [];
    for (const d of devices) if (d._tcOff && !d._tcOff.differ) out.push(`${d.c.name}${d._tcOff.line ? ' (line TC)' : ''}'s timecode is ${d._tcOff.text} ${d._tcOff.ref} ${when}. Check its timecode feed: its clips won't line up with the other decks by timecode in the edit${d._tcOff.line ? '' : ' (its cuts in this log still use its own timecode)'}.`);
    if (devices.some(d => d._tcOff && d._tcOff.differ)) out.push(`The recording decks' timecodes don't agree, and no majority of them does (${when}).`);
    for (const d of devices) if (d._tcMode) out.push(`${d.c.name} is recording ${d._tcMode.df ? 'drop-frame' : 'non-drop'} timecode; ${d._tcMode.vs} (${when}).`);
    for (const g of Object.values(this.last)) out.push(`${g.name} hasn't been checked since ${hms(g.at)} (${when}): it was ${g.text} ${g.ref.replace(/ \(line TC\)$/, '')} when last compared.`);
    return out;
  },
  note(text, at) {
    log(`TC CHECK: ${text}`);
    recReport.tcNote(text, at);
    if (!edl.active) return;
    const t = new Date(at);
    edl.txt.add(`-- TC CHECK\t${t.toTimeString().slice(0, 8)}.${pad(t.getMilliseconds(), 3)}\t${edl.stamp(at).lineTc}\t${text}\r\n`);
  },
  // for the Control page: one line on what the check is doing (review 1.2), and the decks out
  info() {
    const st = this.state, ref = edl.chosen();
    const off = devices.filter(d => d._tcOff && d.s.online && !d._tcOff.differ).map(d => ({ id: d.c.id, name: d.c.name, text: d._tcOff.text, ref: d._tcOff.ref, tc: d._tcOff.tc, refTc: d._tcOff.refTc, line: !!d._tcOff.line }));
    const differ = devices.filter(d => d._tcOff && d._tcOff.differ && d.s.online).map(d => ({ name: d.c.name, tc: d._tcOff.tc }));
    const modes = devices.filter(d => d._tcMode).map(d => ({ name: d.c.name, text: `${d._tcMode.df ? 'drop frame' : 'non-drop'}; ${d._tcMode.vs}` }));
    const sp = st.spread == null ? '' : ` · spread ${st.spread} fr${st.maxSpread != null && st.maxSpread > st.spread ? ` (most ${st.maxSpread} fr while recording)` : ''}`;
    const vs = st.mode === 'ref' ? ` with ${st.refName} (line TC)` : st.mode === 'majority' ? ' (no line TC deck: against the majority)' : st.mode === 'oddref' ? `; ${st.oddRef} (line TC) is the odd one out` : '';
    const line = st.mode === 'off' ? 'off (Settings → Alarms)'
      : st.mode === 'nomajority' ? 'the decks disagree and no majority does: choose the line TC deck'
      : st.mode === 'waiting' ? `waiting: ${st.text ? st.text.replace(/, so .*$/, '').replace(/^Only (.*) is recording.*$/, 'only $1 recording') : 'no decks recording'}`
      : `${st.agree} deck${st.agree === 1 ? '' : 's'} agree${st.agree === 1 ? 's' : ''}${vs}${sp}`;
    return { on: W.tcCheck !== false, ref: ref ? ref.c.name : '', mode: st.mode, line, margin: TC_CHECK_FRAMES, spread: st.spread, maxSpread: st.maxSpread, off, differ, modes,
      note: devices.some(d => d.c.type === 'reaper') ? "REAPER isn't checked (its position isn't timecode)" : '' };
  },
};
setInterval(() => tcCheck.run(), 1000);

// ---------- the codec check and the video format check: a HyperDeck on another one than most ----------
// Every second: the value most of the online HyperDecks report (bypassed decks don't count towards it).
// A deck on another one gets `_codecOff` / `_vfOff` = { vs: that value } (tile issue CODEC ProRes LT vs
// ProRes HQ, VIDEO 1080p25 vs 1080i59.94; warn level). With no single most (two values on the same number
// of decks), every deck gets { vs: '' } (CODECS DIFFER, VIDEO FORMATS DIFFER): there's no telling which is
// right. Off in Settings: no check. A deck with no picture on its input isn't in the video format check.
function sameCheck(o) {
  return {
    said: {}, // deck id → what was last logged, so each change is logged once
    run() {
      const hds = devices.filter(d => d.c.type === 'hyperdeck');
      const known = hds.filter(d => d.s.online && o.val(d));
      const n = new Map();
      for (const d of known) if (!runtime.bypass[d.c.id]) n.set(o.val(d), (n.get(o.val(d)) || 0) + 1);
      const ranked = [...n.entries()].sort((a, b) => b[1] - a[1]);
      const most = ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1]) ? ranked[0][0] : null;
      const house = o.house ? String(o.house() || '') : '', eq = o.eq || ((a, b) => a === b);
      const on = W[o.setting] !== false && house !== 'off';
      const differ = on && (house ? known.some(d => !eq(o.val(d), house)) : new Set(known.map(d => o.val(d))).size > 1);
      for (const d of hds) {
        try {
          const off = !differ || !known.includes(d) ? null : house ? (!eq(o.val(d), house) ? { vs: o.label(house), house: true } : null)
            : !most ? { vs: '' } : o.val(d) !== most ? { vs: o.label(most) } : null;
          o.put(d, off);
          const say = off ? (off.vs ? o.out(d, off.vs, off.house) : o.differ(d, ranked.map(([v, k]) => `${o.label(v)} on ${k}`).join(', '))) : '';
          if (say !== (this.said[d.c.id] || '')) {
            if (say) log(`${o.tag}: ${say}`);
            else if (this.said[d.c.id] && known.includes(d) && on) log(`${o.tag}: ${o.back(d, !!house)}`);
            this.said[d.c.id] = say;
          }
        } catch (e) { log(`${o.tag.toLowerCase()}: ${d.c.name}: ${e.message}`); }
      }
      for (const id of Object.keys(this.said)) if (!hds.some(d => d.c.id === id)) delete this.said[id];
    },
  };
}
const codecCheck = sameCheck({
  tag: 'CODEC CHECK', setting: 'codecCheck', put: (d, off) => { d._codecOff = off; }, val: d => d.s.codec, label: codecLabel, house: () => cfg.house.codec,
  out: (d, vs, house) => `${d.c.name} records ${codecLabel(d.s.codec)}; ${house ? 'the house codec is' : 'most HyperDecks record'} ${vs}`,
  differ: (d, list) => `${d.c.name} records ${codecLabel(d.s.codec)}; the HyperDecks don't all record one codec (${list})`,
  back: (d, house) => `${d.c.name} records ${house ? 'the house codec' : 'the same codec as the other HyperDecks'} again (${codecLabel(d.s.codec)})`,
});
const vfOf = d => d.s.inputFormat && d.s.inputFormat !== NO_INPUT ? d.s.inputFormat : d.s.inputFormat === NO_INPUT ? '' : d.s.videoFormat || '';
const vfCheck = sameCheck({
  tag: 'VIDEO CHECK', setting: 'videoCheck', put: (d, off) => { d._vfOff = off; }, val: vfOf, label: vfLabel,
  out: (d, vs) => `${d.c.name} is on ${vfLabel(vfOf(d))}; most HyperDecks are on ${vs}`,
  differ: (d, list) => `${d.c.name} is on ${vfLabel(vfOf(d))}; the HyperDecks aren't all on one video format (${list})`,
  back: d => `${d.c.name} is on the same video format as the other HyperDecks again (${vfLabel(vfOf(d))})`,
});
setInterval(() => vfCheck.run(), 1000);
// review 3.2: each `configuration` field in DECK_SETUP, against Settings → House settings (or most decks)
const setupChecks = DECK_SETUP.map(([k, , tag, label]) => sameCheck({
  tag: 'SETUP CHECK', put: (d, off) => { (d._setupOff ||= {})[k] = off; }, val: d => d.s.setup && d.s.setup[k], label: v => v,
  house: () => cfg.house[k], eq: (a, b) => String(a).toLowerCase() === String(b).toLowerCase(),
  out: (d, vs, house) => `${d.c.name}: ${label.toLowerCase()} ${d.s.setup[k]}; ${house ? 'the house setting is' : 'most HyperDecks are on'} ${vs}`,
  differ: (d, list) => `${d.c.name}: ${label.toLowerCase()} ${d.s.setup[k]}; the HyperDecks aren't all on one (${list})`,
  back: (d, house) => `${d.c.name}: ${label.toLowerCase()} ${house ? 'as the house setting' : 'the same as the other HyperDecks'} again (${d.s.setup[k]})`,
}));
setInterval(() => { for (const c of setupChecks) c.run(); }, 1000);
setInterval(() => codecCheck.run(), 1000);
setInterval(() => { edl.lineCheck(); edl.isoCheck(); }, 250); // notes a line TC deck dropping off or coming back (and an ISO deck coming back), between cuts too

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
    try { s.cuts = s.base === edl.name ? edl.total() : txt ? cutCount(path.join(EDL_DIR, txt.name)) : null; } catch {}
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
  constructor(c) {
    super(c);
    this.s.caps = c.type === 'reaper' ? ['record', 'stop'] : c.type === 'hyperdeck' ? ['record', 'stop', 'prefix', 'format', 'codec'] : ['record', 'stop', 'prefix', 'format'];
    if (c.type === 'hyperdeck') this.s.codec = c.id === 'hd09' ? 'QuickTimeProResLT' : 'QuickTimeProResHQ'; // HD 09 shows the codec check
    if (c.type === 'hyperdeck') { // HD 10 shows the video format check, HD 14 a deck with nothing on its input
      this.s.videoFormat = c.id === 'hd10' ? '1080p5994' : '1080i5994';
      this.s.inputFormat = c.id === 'hd14' ? NO_INPUT : this.s.videoFormat;
      // HD 06 shows the setup check (review 3.2)
      this.s.setup = { videoInput: 'SDI', audioInput: 'embedded', audioChannels: '16', tcInput: c.id === 'hd06' ? 'internal' : 'external' };
    } else this.clipList = undefined; // only a HyperDeck gives a clip list
    this._clips = [];
  }
  // review 3.3: a made-up clip list, one clip per recording, as a HyperDeck's `clips get` would give
  set(patch) {
    const was = this.s.recording;
    super.set(patch);
    if (this.c.type !== 'hyperdeck' || !('recording' in patch) || !!was === !!this.s.recording) return;
    if (this.s.recording) this._clips.push({ id: this._clips.length + 1, name: `${(this.s.deckPrefix || safeName(this.c.name)) || 'Clip'}_${pad(this._clips.length + 1, 4)}`, start: (() => { const n = new Date(); return secToTc(n.getHours() * 3600 + n.getMinutes() * 60 + n.getSeconds() + n.getMilliseconds() / 1000, NOM); })(), dur: '', at: Date.now() });
    else { const c = this._clips[this._clips.length - 1]; if (c && !c.dur) c.dur = secToTc((Date.now() - c.at) / 1000, NOM); }
  }
  async clipList() {
    await sleep(100);
    return this._clips.map(({ at, ...c }) => Object.assign(c, { dur: c.dur || secToTc((Date.now() - at) / 1000, NOM) }));
  }
  start() {
    const isHd = this.c.type === 'hyperdeck';
    this.t = 3600 * 13 + Math.random() * 600;
    this.rem = isHd ? 3600 * (1 + Math.random() * 4) : 3600 * 9;
    const vol = fillDrive(cfg.drives.exfat, { drive: this.c.driveId || '', load: 1, slot: 'USB', show: safeName(cfg.showName), date: ymd() }); // demo drives are Load 1
    this.set({ online: true, error: '', model: isHd ? 'HyperDeck Studio HD Plus' : this.c.type === 'tascam' ? 'DA-6400 v1.30' : 'REAPER',
      recording: true, state: 'record', stateLabel: 'REC', detail: isHd ? `USB · ${vol}` : '64 ch armed · 48k/24',
      slots: isHd ? [
        { key: 'slot:1', slot: 1, mounted: false, name: '', label: 'Slot 1 (SD1)' },
        { key: 'slot:2', slot: 2, mounted: false, name: '', label: 'Slot 2 (SD2)' },
        { key: 'dev:usb-T7', slot: null, device: 'usb-T7_' + this.c.id, ext: true, mounted: true, name: vol, active: true, label: 'USB usb-T7_' + this.c.id },
      ] : [] });
    if (this.c.id === 'hd07') this.rem = 60 * 22;
    if (this.c.id === 'hd12') this.rem = 60 * 7;
    this.t = 13 * 3600; // demo decks share time-of-day style timecode
    this._tick = setInterval(() => {
      const now = new Date(); this.t = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds() + now.getMilliseconds() / 1000;
      if (this.s.online && this.s.recording) this.rem = Math.max(0, this.rem - 0.25);
      this.noteTc(secToTc(this.t, NOM));
      this.set({ remainingSec: Math.floor(this.rem), remainingNote: isHd ? 'USB' : '1840 GB free' });
    }, 100);
    this._flap = setInterval(() => {
      if (this.c.id === 'hd15' && Math.random() < 0.3) this.set({ online: !this.s.online, stateLabel: this.s.online ? 'OFFLINE' : 'REC', recording: !this.s.online, error: this.s.online ? 'ECONNREFUSED' : '' });
    }, 6000);
  }
  async do(b) {
    if (!this.s.online) throw new Error('offline');
    await sleep(300 + Math.random() * 400);
    if (b.action === 'record') { this.set({ recording: true, state: 'record', stateLabel: 'REC' }); return 'recording'; }
    if (b.action === 'stop') { this.set({ recording: false, state: 'stopped', stateLabel: 'STOPPED' }); return 'stopped'; }
    if (b.action === 'codec') {
      if (this.c.type !== 'hyperdeck') throw new Error('not supported');
      if (!codecAllowed(b.codec)) throw new Error('refused: not a codec this monitor knows');
      if (this.s.recording) throw new Error('refused: deck is recording');
      if (this.s.codec === b.codec) return `already ${codecLabel(b.codec)}`;
      const was = this.s.codec; this.set({ codec: b.codec });
      return `codec ${codecLabel(b.codec)} (was ${codecLabel(was)})`;
    }
    if (b.action === 'prefix') { if (this.c.type === 'reaper') throw new Error('not supported'); const name = clipName(b.name, this.c.type); runtime.prefix[this.c.id] = name; saveRuntime(); if (this.c.type === 'hyperdeck') this.set({ deckPrefix: name }); return `next clips named ${name}…`; }
    if (b.action === 'format') {
      if (this.s.recording) throw new Error('refused: deck is recording');
      const fsType = b.filesystem === 'HFS+' ? 'HFS+' : 'exFAT', jobs = (b.slots || []).filter(j => j && (j.slot || j.device));
      if (this.c.type === 'hyperdeck') {
        if (!jobs.length) throw new Error('no drives chosen');
        for (const j of jobs) { const p = nameProblem(String(j.name ?? ''), fsType); if (p) throw new Error(`refused: ${p}`); }
      }
      await sleep(1500); this.rem = 3600 * 5; this._clips = [];
      if (this.c.type !== 'hyperdeck') return 'SSD formatted (demo)';
      this.set({ slots: this.s.slots.map(s => { const j = jobs.find(x => (x.device && x.device === s.device) || (x.slot && +x.slot === s.slot)); return j ? Object.assign({}, s, { name: String(j.name) }) : s; }) });
      const act = this.s.slots.find(s => s.active);
      if (act) this.set({ detail: `USB · ${act.name}` });
      return `formatted (demo) ${jobs.map(j => `${j.device ? 'USB' : 'slot ' + j.slot} → ${j.name}`).join(', ')}`;
    }
    throw new Error('not supported');
  }
  stop() { clearInterval(this._tick); clearInterval(this._flap); }
}
class SimVMix extends VMix {
  start() {
    this.set({ online: true, error: '' });
    this.inputs = { 1: 'Cam 1 Wide', 2: 'Cam 2 Dealer', 3: 'Cam 3 Seat 1-3', 4: 'Cam 4 Seat 4-6', 5: 'Cam 5 Seat 7-9', 6: 'Cam 6 Jib', 7: 'Cam 7 Rail', 8: 'Cam 8 Hand', 9: 'GFX Leaderboard', 10: 'Replay' };
    let pvw = 2;
    const show = () => { this.tally = Array.from({ length: 10 }, (_, i) => i + 1 === this.program ? '1' : i + 1 === pvw ? '2' : '0').join(''); this.lampsFromTally(); };
    this.setProgram(1); show();
    const cut = () => {
      if (this.stopped) return;
      this.setProgram(pvw); pvw = 1 + Math.floor(Math.random() * 10); show();
      this._t = setTimeout(cut, 2500 + Math.random() * 6000);
    };
    this._t = setTimeout(cut, 3000);
  }
  stop() { this.stopped = true; clearTimeout(this._t); }
}

// demo TSL: a switcher sending tally for 8 cameras, a lower third key, full-screen graphics and replay,
// with cuts, mixes, a box and keys, through the same picture rules as a real one
class SimTsl extends TslSwitcher {
  start() {
    this.set({ online: true, error: '' });
    this.names = { 1: 'CAM 1 WIDE', 2: 'CAM 2 DEALER', 3: 'CAM 3 SEAT 1-3', 4: 'CAM 4 SEAT 4-6', 5: 'CAM 5 SEAT 7-9', 6: 'CAM 6 JIB', 7: 'CAM 7 RAIL', 8: 'CAM 8 HAND', 9: 'LOWER 3RD', 10: 'GFX LEADERBOARD', 11: 'REPLAY' };
    this.stats.packets = 1; this.stats.lastFrom = 'demo'; this.stats.v31 = 1;
    const on = new Set(), pvw = { id: 2 };
    const put = (id, v) => { v ? on.add(id) : on.delete(id); const at = Date.now(); this.stats.last = at; this.lamp(id, v, id === pvw.id && !v, at); this.rawTally(id, v, at); };
    const later = (ms, fn) => { this._t = setTimeout(() => { if (!this.stopped) fn(); }, ms); };
    const cam = () => { let c; do c = 1 + Math.floor(Math.random() * 8); while (on.has(c)); return c; };
    const next = () => later(2500 + Math.random() * 5000, step);
    const step = () => {
      const cur = [...on], r = Math.random(), to = pvw.id && !on.has(pvw.id) ? pvw.id : cam();
      pvw.id = cam(); for (const id of Object.keys(this.names)) this.lamp(+id, on.has(+id), +id === pvw.id && !on.has(+id));
      if (r < 0.45) { put(to, true); cur.forEach(id => put(id, false)); return next(); }                       // cut
      if (r < 0.65) { put(to, true); return later(1000, () => { cur.forEach(id => put(id, false)); next(); }); } // 1 s mix
      if (r < 0.75) { put(9, true); return later(4000, () => { put(9, false); next(); }); }                    // lower third over the camera
      if (r < 0.85) { put(10, true); cur.forEach(id => put(id, false)); return later(4000, () => { put(to, true); put(10, false); next(); }); } // full-screen graphics
      if (r < 0.92) { put(11, true); return later(800, () => { cur.forEach(id => put(id, false)); later(5000, () => { put(to, true); later(800, () => { put(11, false); next(); }); }); }); } // replay, mixed in and out
      put(to, true); later(9000, () => { cur.forEach(id => put(id, false)); next(); });                        // a box: two cameras for 9 s
    };
    put(1, true); this.lamp(2, false, true);
    later(3000, step);
  }
  stop() { this.stopped = true; clearTimeout(this._t); for (const r of Object.values(this.raw)) clearTimeout(r.timer); clearTimeout(this._box); }
}

// demo: an ATEM 2 M/E, as its state would come from the library (cameras 1–8, GFX, replay, a lower third
// on the media player, SuperSource, M/E 2 re-entered)
class SimAtem extends AtemSwitcher {
  start() {
    this.set({ online: true, error: '' });
    const names = { 1: 'CAM 1 WIDE', 2: 'CAM 2 DEALER', 3: 'CAM 3 SEAT 1-3', 4: 'CAM 4 SEAT 4-6', 5: 'CAM 5 SEAT 7-9', 6: 'CAM 6 JIB', 7: 'CAM 7 RAIL', 8: 'CAM 8 HAND',
      9: 'GFX LEADERBOARD', 10: 'REPLAY', 0: 'Black', 3010: 'LOWER 3RD', 6000: 'SuperSource', 10020: 'ME 2 Program' };
    const st = { info: { productIdentifier: 'ATEM (demo)', apiVersion: 0x2001e }, inputs: {}, video: {} };
    for (const [id, n] of Object.entries(names)) st.inputs[id] = { inputId: +id, longName: n, internalPortType: +id === 0 ? 1 : +id < 1000 ? 0 : +id === 3010 ? 4 : +id === 6000 ? 6 : 128 };
    const me = (pgm, pvw) => ({ programInput: pgm, previewInput: pvw, transitionPosition: { inTransition: false, handlePosition: 0 }, transitionProperties: { style: 0, selection: [1] }, upstreamKeyers: [{ upstreamKeyerId: 0, onAir: false, fillSource: 3010 }] });
    st.video.mixEffects = [me(1, 2), me(5, 6)];
    st.video.downstreamKeyers = [{ onAir: false, inTransition: false, sources: { fillSource: 9, cutSource: 9 } }];
    st.video.superSources = [{ boxes: [{ enabled: true, source: 1 }, { enabled: true, source: 2 }, { enabled: false, source: 3 }, { enabled: false, source: 4 }] }];
    const m = st.video.mixEffects[0], tp = m.transitionPosition;
    const upd = () => this.safe(() => this.onState(st));
    const later = (ms, fn) => { this._t = setTimeout(() => { if (!this.stopped) fn(); }, ms); };
    const cam = () => { let c; do c = 1 + Math.floor(Math.random() * 8); while (c === m.programInput); return c; };
    const cut = to => { m.previewInput = m.programInput; m.programInput = to; upd(); };
    const next = () => { m.previewInput = cam(); upd(); later(2500 + Math.random() * 5000, step); };
    const step = () => {
      const r = Math.random(), to = m.previewInput >= 1 && m.previewInput <= 8 && m.previewInput !== m.programInput ? m.previewInput : cam();
      if (r < 0.45) { cut(to); return next(); }                                                             // cut
      if (r < 0.65) { // 1 s mix: the incoming camera is preview while the transition runs
        m.previewInput = to; tp.inTransition = true; const t0 = Date.now();
        const go = () => { const p = (Date.now() - t0) / 1000; if (p < 1) { tp.handlePosition = Math.round(p * 10000); upd(); later(40, go); } else { tp.inTransition = false; tp.handlePosition = 0; cut(to); next(); } };
        return later(40, go);
      }
      if (r < 0.75) { m.upstreamKeyers[0].onAir = true; upd(); return later(4000, () => { m.upstreamKeyers[0].onAir = false; upd(); next(); }); } // lower third
      if (r < 0.82) { st.video.downstreamKeyers[0].onAir = true; upd(); return later(4000, () => { st.video.downstreamKeyers[0].onAir = false; upd(); next(); }); } // DSK bug
      if (r < 0.88) { cut(9); return later(4000, () => { cut(to); next(); }); }                             // full-screen graphics
      if (r < 0.93) { cut(10); return later(5000, () => { cut(to); next(); }); }                            // replay
      if (r < 0.97) { const b = st.video.superSources[0].boxes; b[0].source = to; b[1].source = cam(); cut(6000); return later(9000, () => { cut(cam()); next(); }); } // SuperSource: two cameras
      st.video.mixEffects[1].programInput = 1 + Math.floor(Math.random() * 8); cut(10020); later(5000, () => { cut(to); next(); }); // M/E 2 re-entered
    };
    this.st = st; upd();
    later(3000, step);
  }
  stop() { this.stopped = true; clearTimeout(this._t); clearTimeout(this._settle); }
}

// ---------- boot ----------
const TYPES = { hyperdeck: HyperDeck, tascam: Tascam, reaper: Reaper };
const devices = [];
// each device holds its own entry of cfg.devices as .c, so a change on either page is seen by the driver at once
const makeDevice = c => new (DEMO ? Sim : TYPES[c.type])(c);
// the switcher the EDL follows (demo mode: a simulated one of the same type)
function makeSwitcher() {
  const t = cfg.switcher.type;
  if (DEMO) return t === 'vmix' ? new SimVMix({ host: 'demo' }) : t === 'tsl' ? new SimTsl(cfg) : t === 'atem' ? new SimAtem(cfg) : null;
  if (t === 'vmix') return cfg.vmix.host ? new VMix(cfg.vmix) : null;
  if (t === 'tsl') return new TslSwitcher(cfg);
  if (t === 'atem') return cfg.atem.host ? new AtemSwitcher(cfg) : null;
  return null;
}
if (!SETUP) recReport.boot(); // review 3.3: recordings still open in today's report carry on
for (const c of cfg.devices) {
  if (!TYPES[c.type]) { log(`config: ${c.name || c.id} has an unknown type "${c.type}" and is left out`); continue; }
  devices.push(makeDevice(c));
}
if (DEMO && !isObj(cfgRaw.switcher)) cfg.switcher.type = 'vmix'; // demo mode has always simulated vMix
let sw = makeSwitcher();
{
  const problems = validate(cfg);
  if (problems.length) log(`config: ${problems.length} setting${problems.length > 1 ? 's need' : ' needs'} fixing on the Settings page: ${problems.slice(0, 5).map(p => p.msg).join('; ')}${problems.length > 5 ? '; …' : ''}`);
}
devices.forEach(d => d.start());
if (sw) sw.start();
edl.boot(); // a log left open when the monitor stopped: carry on in it, or ask
const LISTEN_PORT = okNum(cfg.httpPort, 1, 65535, 3000);

// ---------- settings: saving config.json ----------
// Written to a temporary file and swapped in, so a crash or power cut can't leave half a file.
// If it can't be written, the change is still live and it keeps retrying (like the EDL files).
let cfgSave = { error: '', pending: false, backup: false };
function writeConfig(backup) {
  if (DEMO) return true; // demo mode writes nothing to disk
  cfgSave.pending = true; cfgSave.backup = cfgSave.backup || !!backup;
  return flushConfig();
}
function flushConfig() {
  if (!cfgSave.pending) return true;
  const text = JSON.stringify(serialize(cfg), null, 2) + '\n';
  try {
    let cur = null;
    try { cur = fs.readFileSync(cfgPath, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (cur != null && cfgDisk.hash && sha(cur) !== cfgDisk.hash) { // someone edited config.json by hand while the monitor was running
      fs.writeFileSync(path.join(CFG_DIR, 'config.outside-edit.json'), cur);
      log('Settings: config.json had been edited outside the monitor; that version is kept as config.outside-edit.json');
    }
    if (cur != null && (cfgSave.backup || !cfgDisk.v3)) fs.writeFileSync(BACKUP, cur); // the first v3 save always keeps the original
    writeAtomic(cfgPath, text);
    cfgDisk = { v3: true, hash: sha(text) };
    diskNames = Object.fromEntries(cfg.devices.map(d => [d.id, d.name]));
    pendingFold = false;
    if (cfgSave.error) log('Settings: config.json is saving again, nothing lost');
    cfgSave = { error: '', pending: false, backup: false };
    SETUP = false;
    return true;
  } catch (e) {
    const why = WRITE_ERR[e.code] || e.code || e.message;
    if (why !== cfgSave.error) log(`Settings: CAN'T SAVE config.json: ${why}. The changes are live, and are saved as soon as the file can be written.`);
    cfgSave.error = why;
    return false;
  }
}
setInterval(flushConfig, 5000);
// a name, label, mapping or show name changed on the Control page
function saveShowData() { if (cfgDisk.v3) writeConfig(false); saveRuntime(); }

// ---------- settings: what a save will do, and doing it live ----------
const reelOf = name => safeName(name).replace(/_/g, '').slice(0, 8) || 'AX';
const isBusy = d => !!d && (d.busy > 0 || !!d.formatting);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// why a device must disconnect and connect again for these settings ('' if it doesn't)
function reconnectReason(d, c) {
  const o = d.c;
  if (o.type !== c.type) return 'type';
  if (o.host !== c.host || +o.port !== +c.port) return 'address';
  if (c.type === 'reaper' && (o.username !== c.username || o.password !== c.password || o.recordPath !== c.recordPath)) return 'login';
  if (c.type === 'tascam' && o.password !== c.password && !d.s.online) return 'password'; // a working connection is kept
  return '';
}
function folderProblem(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, `.write-test-${process.pid}`); fs.writeFileSync(f, ''); fs.unlinkSync(f); return ''; }
  catch (e) { return WRITE_ERR[e.code] || e.code || e.message; }
}
// the switcher settings that need a new connection (demo mode: only the type, everything else is simulated)
const swConn = c => JSON.stringify(DEMO ? [c.switcher.type] : c.switcher.type === 'vmix' ? ['vmix', c.vmix.host, +c.vmix.port] : c.switcher.type === 'tsl' ? ['tsl', +c.tsl.port]
  : c.switcher.type === 'atem' ? ['atem', c.atem.host, +c.atem.port] : [c.switcher.type]);
function planChanges(cur, next) {
  const lines = [], confirm = [], refuse = [], restart = [];
  const ask = (key, msg) => confirm.push({ key, msg });
  const logging = edl.active, live = id => devices.find(d => d.c.id === id);
  for (const [k, label] of Object.entries(TOP)) {
    const a = getPath(cur, k), b = getPath(next, k);
    if (same(a, b)) continue;
    lines.push(`${label}: ${showVal(a, k)} → ${showVal(b, k)}`);
    if (k.startsWith('edl.') && logging) refuse.push(`${label} can't change while the EDL is logging. Stop logging first, or put it back as it was.`);
  }
  if (next.httpPort !== cur.httpPort && next.httpPort !== LISTEN_PORT) restart.push(`The pages move to port ${next.httpPort} the next time the server starts (they stay on ${LISTEN_PORT} until then).`);
  const curT = cur.switcher.type, nextT = next.switcher.type, fo = SRC_FIELD[curT], f = SRC_FIELD[nextT];
  if (logging && curT !== nextT) ask('switcher', SRC_FIELD[nextT]
    ? `The EDL is logging: from now on it follows ${SW_TYPES[nextT]} instead of ${SW_TYPES[curT] || curT}. A cut made while it connects is missed, and decks are matched by their ${SRC_WORD[nextT]}: a cut to a source no deck is mapped to is logged with no ISO.`
    : `The EDL is logging and the switcher is being removed (${SW_TYPES[curT] || curT} → None): no more cuts will be logged.`);
  const vmixChanged = !DEMO && curT === 'vmix' && nextT === 'vmix' && (cur.vmix.host !== next.vmix.host || +cur.vmix.port !== +next.vmix.port);
  if (vmixChanged && logging) ask('vmix', next.vmix.host ? 'The EDL is logging: a cut made while vMix reconnects is missed.' : 'The EDL is logging and vMix is being removed: no more cuts will be logged.');
  const tslMeaning = ['port', 'version', 'tally31', 'side', 'color', 'from'].filter(k => !same(cur.tsl[k], next.tsl[k]));
  if (logging && curT === 'tsl' && nextT === 'tsl' && tslMeaning.length)
    ask('tsl', tslMeaning.includes('port') ? 'The EDL is logging: tally sent while the monitor moves to the new TSL port is missed, and the switcher must send to the new port.'
      : 'The EDL is logging: which tally counts as program changes now, so the picture may change and be logged as a cut.');
  if (logging && curT === 'atem' && nextT === 'atem' && !DEMO && (cur.atem.host !== next.atem.host || +cur.atem.port !== +next.atem.port))
    ask('atem', next.atem.host ? 'The EDL is logging: a cut made while the monitor connects to the ATEM at the new address is missed.' : 'The EDL is logging and the ATEM is being removed: no more cuts will be logged.');
  else if (logging && curT === 'atem' && nextT === 'atem' && ['me', 'reentry', 'superSource'].some(k => !same(cur.atem[k], next.atem[k])))
    ask('atem', 'The EDL is logging: what counts as the program picture changes now, so it may change and be logged as a cut.');
  if (!DEMO && !logging && cur.edl.folder !== next.edl.folder) {
    const dir = path.resolve(CFG_DIR, next.edl.folder), why = folderProblem(dir);
    if (why) ask(`folder:${dir}`, `The EDL folder ${dir} can't be written to (${why}). Logs started there will show EDL NOT SAVING until it can.`);
    else lines.push(`New logs go to ${dir}; logs already saved stay in the old folder`);
  }
  const curById = new Map(cur.devices.map(d => [d.id, d])), nextById = new Map(next.devices.map(d => [d.id, d]));
  for (const [id, c] of curById) {
    if (nextById.has(id)) continue;
    const d = live(id);
    if (isBusy(d)) refuse.push(`${c.name} is busy (a format or other command is running). Wait for it to finish before removing it.`);
    lines.push(`${c.name}: removed (disconnects)`);
    if (d && d.s.recording) ask(`rm-rec:${id}`, `${c.name} is recording. It will no longer be monitored; recording on the deck isn't affected.`);
    if (logging && fo && c[fo] != null) ask(`rm-map:${id}`, `The EDL is logging and ${c.name} is mapped to ${SRC_WORD[curT]} ${c[fo]}: cuts to that ${curT === 'vmix' ? 'input' : 'source'} will be logged with no ISO deck.`);
    if (logging && runtime.edlRef === id) ask(`rm-ref:${id}`, `${c.name} is the EDL's line timecode source: cuts will be stamped from this PC's clock instead, so record timecode jumps.`);
  }
  for (const c of next.devices) {
    const o = curById.get(c.id);
    if (!o) { lines.push(`${c.name}: added (connects to ${c.host}:${c.port})`); continue; }
    const changed = Object.keys(FIELD).filter(k => !same(o[k], c[k]));
    if (!changed.length) continue;
    const d = live(c.id), why = d ? reconnectReason(d, c) : '';
    const desc = changed.map(k => k === 'password' ? 'password changed' : `${FIELD[k]} ${showVal(o[k])} → ${showVal(c[k])}`).join(', ');
    if (why) {
      if (isBusy(d)) refuse.push(`${o.name} is busy (a format or other command is running). Wait for it to finish before changing its connection.`);
      lines.push(`${c.name}: ${desc} (reconnects)`);
      if (d.s.recording) ask(`re-rec:${c.id}`, `${c.name} is recording: it shows offline for a few seconds while it reconnects. Recording on the deck isn't affected.`);
      if (logging && runtime.edlRef === c.id) ask(`re-ref:${c.id}`, `${c.name} is the EDL's line timecode source: until it's back, cuts are stamped from this PC's clock and record timecode jumps.`);
    } else {
      const keep = c.type === 'tascam' && changed.includes('password') && d && d.s.online ? ' (the working connection stays up; the new password is used the next time it logs in)' : '';
      lines.push(`${c.name}: ${desc}${keep}`);
    }
    if (logging && changed.includes('name') && f && (o[f] != null || c[f] != null) && reelOf(o.name) !== reelOf(c.name))
      ask(`rename:${c.id}`, `The EDL is logging: ${o.name}'s reel name changes from ${reelOf(o.name)} to ${reelOf(c.name)} from the next cut, so the NLE sees two reels for that deck.`);
    if (logging && f && changed.includes(f))
      ask(`remap:${c.id}`, `The EDL is logging: ${c.name} ${c[f] != null ? `goes to ${SRC_WORD[nextT]} ${c[f]}` : 'is unmapped'} from the next cut${o[f] != null ? ` (it was on ${nextT === 'vmix' ? 'input' : 'source'} ${o[f]})` : ''}.`);
  }
  const kept = ds => ds.map(d => d.id).filter(id => curById.has(id) && nextById.has(id)).join();
  if (kept(cur.devices) !== kept(next.devices)) lines.push('Device order changed');
  // two decks with the same reel name: the NLE can't tell their clips apart (asked only when it's new)
  const reels = list => { const m = {}; for (const d of list) (m[reelOf(d.name)] ||= []).push(d.name); return Object.entries(m).filter(([, n]) => n.length > 1).map(([r, n]) => `${r}:${n.join(' and ')}`); };
  const before = new Set(reels(cur.devices));
  for (const r of reels(next.devices)) if (!before.has(r)) { const [reel, names] = r.split(/:(.*)/); ask(`reel:${r}`, `${names} have the same EDL reel name (${reel}), so the NLE can't tell their clips apart.`); }
  return { lines, confirm, refuse, restart };
}
function applySettings(next) {
  const prev = cfg;
  cfg = next;
  applyGlobals();
  if (!edl.active) applyEdlSettings();
  const retime = prev.pollMs !== next.pollMs || prev.slowPollMs !== next.slowPollMs;
  const ids = new Set(next.devices.map(c => c.id));
  for (const d of devices) if (!ids.has(d.c.id)) { log(`${d.c.name}: removed in Settings`); d.stop(); }
  const list = [];
  for (const c of next.devices) {
    if (!TYPES[c.type]) continue;
    let d = devices.find(x => x.c.id === c.id);
    const why = d ? reconnectReason(d, c) : 'new';
    if (why === 'new') log(`${c.name}: added in Settings (${c.host}:${c.port})`);
    else if (why) { log(`${d.c.name}: reconnecting (${why} changed in Settings)`); d.stop(); }
    if (why) { d = makeDevice(c); d.start(); }
    else { d.c = c; d.set({ name: c.name, group: c.group || '', host: c.host }); if (retime && d.retime) d.retime(); }
    list.push(d);
  }
  devices.splice(0, devices.length, ...list);
  if (swConn(prev) !== swConn(next)) {
    const old = sw, same = old && next.switcher.type === old.kind;
    if (old) old.stop();
    sw = makeSwitcher();
    if (sw) { if (same) sw.carry(old); sw.start(); } // same type: same program, so no false cut on reconnect
    if (!same && edl.active) edl.swMoved = true;     // a new type: its first picture is only a cut if it's different decks
    if (prev.switcher.type !== next.switcher.type) log(`Switcher: ${SW_TYPES[prev.switcher.type] || prev.switcher.type} → ${SW_TYPES[next.switcher.type]} in Settings`);
    else if (next.switcher.type === 'vmix') log(sw ? `vMix: ${old ? 'moved' : 'added'} in Settings (${next.vmix.host}:${next.vmix.port})` : 'vMix: removed in Settings');
    else if (next.switcher.type === 'atem') log(sw ? `ATEM: ${old ? 'moved' : 'added'} in Settings (${next.atem.host})` : 'ATEM: removed in Settings');
  } else if (sw) sw.reconfig(next);
}

// Two screens can have Settings open, and the Control page edits names, labels and mapping too, so a save
// changes only the fields that were changed on that page: a label typed elsewhere meanwhile isn't undone.
// Each setting is keyed by its path; devices by their ID.
function saveSettings(b, from = '') {
  if (!isObj(b.base) || !isObj(b.next)) return [400, { error: 'bad request' }];
  // devices are matched by ID, so two with the same ID can't be saved (they'd merge into one)
  const seen = new Set(), dups = (Array.isArray(b.next.devices) ? b.next.devices : []).filter(d => isObj(d) && (seen.has(d.id) || !seen.add(d.id)));
  if (dups.length) return [400, { errors: dups.map(d => ({ path: ['devices', d.id, 'id'], msg: `${d.name || d.id}: the ID "${d.id}" is used twice; remove one of them` })) }];
  const cur = clientView(cfg);
  const { merged, conflicts } = mergeSettings(cur, b.base, b.next, b.resolve);
  if (conflicts.length) return [409, { conflicts }];
  const next = normalize(merged);
  if (cfg.pin) next.pin = cfg.pin; else delete next.pin;
  const errors = validate(next);
  if (errors.length) return [400, { errors }];
  const plan = planChanges(cfg, next);
  if (plan.refuse.length) return [400, { refused: plan.refuse, lines: plan.lines }];
  const ok = new Set(Array.isArray(b.confirmed) ? b.confirmed : []);
  if (plan.confirm.some(x => !ok.has(x.key))) return [200, { needConfirm: plan.confirm, lines: plan.lines, restart: plan.restart }];
  if (!plan.lines.length && !SETUP && !cfgSave.pending) return [200, { ok: true, nothing: true, settings: clientView(cfg) }];
  applySettings(next);
  const saved = writeConfig(true);
  saveRuntime();
  act(`Settings saved${plan.lines.length ? ': ' + plan.lines.join('; ') : ''}`, from);
  return [200, { ok: true, saved, saveError: cfgSave.error, lines: plan.lines, restart: plan.restart, settings: clientView(cfg),
    edl: edl.active ? `The EDL kept logging (${edl.total()} cut${edl.total() === 1 ? '' : 's'}).` : '' }];
}

// ---------- settings: Test button (read-only: never record, stop or format) ----------
const netError = (e, host, port) => ({
  ECONNREFUSED: `connection refused: ${host} is there, but nothing is listening on port ${port} (wrong port, or its control protocol is off?)`,
  EHOSTUNREACH: `no route to ${host}: check the IP address, and that this PC is on the show network`,
  ENETUNREACH: `this PC has no route to ${host}'s network`,
  ETIMEDOUT: `no answer from ${host}:${port}`,
  ENOTFOUND: `no device called "${host}" found on the network`,
  EAI_AGAIN: `couldn't look up "${host}"`,
  ECONNRESET: 'the device closed the connection',
}[e.code] || e.code || e.message);
function tcpProbe(host, port, ms, start) {
  return new Promise(resolve => {
    let done = false, connected = false;
    const ctx = { silent: 'connected, but there was no answer' };
    const sock = net.createConnection({ host, port });
    const finish = (ok, text) => {
      if (done) return; done = true; clearTimeout(t);
      sock.end(); setTimeout(() => sock.destroy(), 500);
      resolve({ ok, text });
    };
    const t = setTimeout(() => finish(false, connected ? ctx.silent : `no answer from ${host}:${port} within ${Math.round(ms / 1000)} s: wrong IP address, device off, or not on this network`), ms);
    let onData = () => {};
    sock.on('connect', () => { connected = true; onData = start(sock, finish, ctx); });
    sock.on('data', d => onData(d));
    sock.on('error', e => finish(false, netError(e, host, port)));
    sock.on('close', () => finish(false, connected ? 'the device closed the connection without answering' : `no connection to ${host}:${port}`));
  });
}
const probeHyperDeck = (host, port, ms) => tcpProbe(host, port, ms, (sock, finish, ctx) => {
  ctx.silent = "connected, but it didn't answer like a HyperDeck (wrong port? HyperDecks use 9993)";
  let buf = '', block = 0;
  const info = {};
  sock.write('device info\r\n');
  return d => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
      if (/^120\b/.test(line)) return finish(false, 'connection rejected: another client is already connected to this deck');
      if (block) {
        if (line !== '') { const k = line.indexOf(':'); if (k > 0) info[line.slice(0, k).trim()] = line.slice(k + 1).trim(); continue; }
        if (block === 204) {
          sock.write('quit\r\n');
          return finish(true, `HyperDeck answering: ${info.model || 'model not reported'}${info['software version'] ? ', software ' + info['software version'] : ''}${info['protocol version'] ? ', protocol ' + info['protocol version'] : ''}`);
        }
        block = 0;
      } else if (/^(204|500) .*:$/.test(line)) block = +line.slice(0, 3);
    }
  };
});
const probeTascam = (host, port, password, ms) => tcpProbe(host, port, ms, (sock, finish, ctx) => {
  ctx.silent = "connected, but no password prompt: is this the TASCAM's telnet port (23)?";
  let buf = '', phase = 'login', sentPw = false;
  sock.write('\r\n');
  const nudge = setTimeout(() => { if (!sentPw) sock.write('\r\n'); }, 1500);
  sock.on('close', () => clearTimeout(nudge));
  return d => {
    buf += telnetText(d, sock);
    if (phase === 'login') {
      if (/another user/i.test(buf)) return finish(false, 'another client is already connected (DA-6400 Control app, Companion, or another monitor?). The DA-6400 takes one control session.');
      if (/login fail|incorrect|invalid/i.test(buf)) return finish(false, 'login failed: wrong password (the default is DA-6400)');
      if (/login success/i.test(buf)) { phase = 'version'; buf = ''; ctx.silent = 'logged in, but it gave no firmware version'; sock.write('00F\n\r'); return; }
      if (/password/i.test(buf) && !sentPw) { sentPw = true; clearTimeout(nudge); buf = ''; ctx.silent = 'no reply after the password was sent'; sock.write(password + '\r\n'); }
      return;
    }
    const m = buf.match(/08F(\d\d)(\d\d)/);
    if (m) { sock.write('exit\r\n'); finish(true, `TASCAM logged in: DA-6400 firmware v${+m[1]}.${m[2]} (logged out again)`); }
  };
});
const probeVmix = (host, port, ms) => tcpProbe(host, port, ms, (sock, finish, ctx) => {
  ctx.silent = "connected, but it didn't answer like vMix (wrong port? vMix's TCP API is 8099)";
  let b = Buffer.alloc(0), len = 0, ver = '';
  sock.write('XML\r\n');
  return d => {
    b = Buffer.concat([b, d]);
    for (;;) {
      if (len) {
        if (b.length < len) return;
        const x = b.subarray(0, len).toString('utf8');
        const v = (x.match(/<version>([^<]*)<\/version>/) || [])[1] || ver, e = (x.match(/<edition>([^<]*)<\/edition>/) || [])[1], n = (x.match(/<input\s/g) || []).length;
        sock.write('QUIT\r\n');
        return finish(true, `vMix answering: version ${v || '?'}${e ? ', ' + e + ' edition' : ''}, ${n} input${n === 1 ? '' : 's'}`);
      }
      const i = b.indexOf(10); if (i < 0) return;
      const line = b.subarray(0, i).toString('utf8').trim(); b = b.subarray(i + 1);
      let m;
      if ((m = line.match(/^VERSION OK (.+)/))) ver = m[1];
      else if ((m = line.match(/^XML (\d+)$/))) len = +m[1];
    }
  };
});
async function probeReaper(c, ms) {
  const r = await new Promise(resolve => {
    const headers = {};
    if (c.username) headers.Authorization = 'Basic ' + Buffer.from(`${c.username}:${c.password || ''}`).toString('base64');
    const req = http.get({ host: c.host, port: c.port, path: '/_/TRANSPORT', headers, timeout: ms }, res => {
      let body = ''; res.on('data', x => { if (body.length < 8192) body += x; }); res.on('end', () => resolve({ code: res.statusCode, body }));
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })));
    req.on('error', e => resolve({ err: e }));
  });
  let ok = false, text;
  if (r.err) text = r.err.code === 'TIMEOUT' ? `no answer from ${c.host}:${c.port} within ${Math.round(ms / 1000)} s: wrong IP address, REAPER not running, or its web interface is off` : netError(r.err, c.host, c.port);
  else if (r.code === 401) text = 'REAPER answered, but rejected the username or password';
  else if (r.code !== 200) text = `a web server answered (HTTP ${r.code}), but not REAPER's web interface: wrong port?`;
  else {
    const line = r.body.split('\n').find(l => l.startsWith('TRANSPORT'));
    if (!line) text = "a web server answered, but not REAPER's web interface: wrong port?";
    else { ok = true; text = `REAPER web interface answering (${RP_STATES[+line.split('\t')[1]] || 'unknown state'})`; }
  }
  if (ok) {
    if (!c.recordPath) text += "; no record path set, so remaining time isn't shown";
    else try { const st = await fs.promises.statfs(c.recordPath); text += `; record path OK, ${(st.bavail * st.bsize / 1073741824).toFixed(0)} GB free`; }
    catch (e) { ok = 'warn'; text += `; but the record path can't be read from this PC (${e.code || e.message}), so remaining time isn't shown`; }
  }
  return { ok, text };
}
const testing = new Set();
// TSL Test: the monitor listens, so it reports what has arrived (the live listener, or 4 s on the port if
// TSL isn't running yet), and this PC's addresses for the switcher's TSL output
async function probeTsl(c) {
  const port = +c.port, ips = localIps(), where = `Set the switcher's TSL output to ${ips.length ? ips.join(' or ') : "this PC's IP address"}, port ${port}.`;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, text: 'the port must be 1 to 65535' };
  if (port === LISTEN_PORT) return { ok: false, text: `${port} is the monitor's own HTTP port: use another (TSL is often 40001)` };
  const live = sw && sw.kind === 'tsl' && +sw.cfg.tsl.port === port ? sw : null;
  if (live) {
    const st = live.stats, n = Object.keys(live.names).length;
    if (live.s.error && !st.packets) return { ok: false, text: `${live.s.error}. ${where}` };
    if (!st.packets) return { ok: 'warn', text: `listening on UDP and TCP ${port}, nothing received yet${st.ignored ? ` (${st.ignored} packets from ${st.ignoredFrom} ignored: not in "Only from")` : ''}. ${where} If it is, check Windows Firewall lets Node.js receive on this port.` };
    return { ok: true, text: `receiving: ${live.info().extra}; ${n} source${n === 1 ? '' : 's'} named. ${where}` };
  }
  const got = { n: 0, from: new Set(), v: new Set() };
  const note = (b, from) => { got.n++; got.from.add(String(from).replace(/^::ffff:/, '')); got.v.add(tslParse50(b) ? '5.0' : b.length % 18 === 0 && b[0] >= 0x80 ? '3.1' : b[0] === 0xfe ? '5.0' : '?'); };
  const errs = [];
  const u = dgram.createSocket({ type: 'udp4', reuseAddr: true }), t = net.createServer(s => { s.on('data', d => note(d, s.remoteAddress)); s.on('error', () => {}); setTimeout(() => s.destroy(), 4000); });
  u.on('message', (b, r) => note(b, r.address));
  await Promise.all([
    new Promise(r => { u.once('error', e => { errs.push(`UDP: ${e.code === 'EADDRINUSE' ? 'port in use by another program' : e.code}`); r(); }); u.bind(port, r); }),
    new Promise(r => { t.once('error', e => { errs.push(`TCP: ${e.code === 'EADDRINUSE' ? 'port in use by another program' : e.code}`); r(); }); t.listen(port, r); }),
  ]);
  await sleep(4000);
  try { u.close(); } catch {} try { t.close(); } catch {}
  if (errs.length === 2) return { ok: false, text: `can't listen on ${port}: ${errs.join('; ')}` };
  if (!got.n) return { ok: 'warn', text: `listened on ${port} for 4 s: nothing received${errs.length ? ` (${errs.join('; ')})` : ''}. ${where} Also check Windows Firewall lets Node.js receive on this port.` };
  return { ok: true, text: `listened on ${port} for 4 s: ${got.n} packet${got.n === 1 ? '' : 's'} from ${[...got.from].join(', ')} (TSL ${[...got.v].join(', ')}). Save to start using it.` };
}
// read-only: connects, reads what the ATEM is and what's on program, and disconnects (or answers from the live connection)
async function probeAtem(c) {
  const host = String(c.host || '').trim(), port = +c.port || 9910, me = +c.me || 1;
  if (!validHost(host)) return { ok: false, text: host ? `"${host}" isn't a valid IP address` : "enter the ATEM's IP address first" };
  const describe = st => {
    const i = st.info || {}, mes = (st.video.mixEffects || []).filter(Boolean).length, m = (st.video.mixEffects || [])[me - 1];
    const ins = Object.values(st.inputs || {}).filter(x => x && x.internalPortType === 0).length, nm = id => ((st.inputs || {})[id] || {}).longName || '';
    return `${i.productIdentifier || 'ATEM'}${i.apiVersion ? ` (protocol ${i.apiVersion >> 16}.${i.apiVersion & 0xffff})` : ''}, ${mes} M/E${mes === 1 ? '' : 's'}, ${ins} inputs; ${m ? `M/E ${me} program: input ${m.programInput} ${nm(m.programInput)}` : `there's no M/E ${me}: choose another program M/E`}`;
  };
  const live = sw && sw.kind === 'atem' && !DEMO && String(sw.cfg.atem.host).toLowerCase() === host.toLowerCase() && +sw.cfg.atem.port === port ? sw : null;
  if (live) {
    if (!live.s.online || !live.st) return { ok: false, text: `the monitor is trying to connect to ${host}: ${live.s.error || 'no answer yet'}. Check the address, the network, and that the ATEM is on.` };
    return { ok: true, text: `connected: ${describe(live.st)}` };
  }
  let lib;
  try { lib = loadAtemLib(); } catch (e) { return { ok: false, text: e.message }; }
  let atem;
  try {
    atem = new lib.BasicAtem({ disableMultithreaded: true, disableExitHandlers: true, maxReconnectDelay: 5000 });
    atem.on('error', () => {});
    const ok = await new Promise(res => {
      const t = setTimeout(() => res(false), 5000);
      atem.once('connected', () => { clearTimeout(t); res(true); });
      atem.connect(host, port).catch(() => { clearTimeout(t); res(false); });
    });
    if (!ok) return { ok: false, text: `no answer from ${host} in 5 s. Check the address (ATEM Setup shows it), the network, and that the ATEM is on.` };
    return { ok: true, text: `${describe(atem.state)}. Read only: nothing on the ATEM was changed. Save to start using it.` };
  } catch (e) { return { ok: false, text: `the ATEM library failed: ${e.message}` }; }
  finally { if (atem) { atem.removeAllListeners(); atem.on('error', () => {}); atem.destroy().catch(() => {}); } }
}
async function testTarget(b) {
  if (DEMO) return { ok: 'warn', text: "Demo mode: devices are simulated, so there's nothing real to test." };
  if (isObj(b.tsl)) return probeTsl(b.tsl);
  if (isObj(b.atem)) return probeAtem(b.atem);
  const isVmix = isObj(b.vmix), c = isVmix ? b.vmix : isObj(b.device) ? b.device : {};
  const type = isVmix ? 'vmix' : c.type, host = String(c.host || '').trim(), port = +c.port;
  const typeName = t => t === 'vmix' ? 'vMix' : (DEVICE_TYPES[t] || {}).label || t;
  if (!validHost(host)) return { ok: false, text: host ? `"${host}" isn't a valid IP address` : 'enter an IP address first' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, text: 'the port must be 1 to 65535' };
  if (!isVmix && !DEVICE_TYPES[type]) return { ok: false, text: 'unknown device type' };
  // Never open a second control connection to something the monitor is already connected to: the TASCAM
  // takes one session and HyperDecks may refuse a second, so it could knock the monitor off a live device.
  // (REAPER is plain HTTP, so it's always asked directly.)
  const at = x => x && String(x.c.host).toLowerCase() === host.toLowerCase() && +x.c.port === port;
  const vmix = sw && sw.kind === 'vmix' ? sw : null;
  const live = type === 'reaper' ? null : [...devices, vmix].find(at);
  if (live && !(DEMO && live === vmix)) {
    const liveType = live === vmix ? 'vmix' : live.c.type;
    if (liveType !== type) return { ok: false, text: `the monitor is already connected to ${host}:${port} as ${live.c.name} (${typeName(liveType)})` };
    if (!live.s.online) return { ok: false, text: `not connected: ${live.s.error || 'offline'} (the monitor keeps retrying)` };
    let text;
    if (live === vmix) { const i = vmix.info(); text = `vMix connected now: version ${i.version || '?'}${i.edition ? ', ' + i.edition + ' edition' : ''}, ${i.inputs.length} input${i.inputs.length === 1 ? '' : 's'}`; }
    else text = `connected now: ${live.s.model || 'model not reported'}${live.s.firmware ? ', software ' + live.s.firmware : ''}`;
    text += " (checked on the monitor's own connection)";
    if (type === 'tascam' && (c.password ?? 'DA-6400') !== (live.c.password ?? 'DA-6400'))
      return { ok: 'warn', text: `${text}. The new password can't be tried while the monitor is logged in: it's used the next time the TASCAM logs in.` };
    return { ok: true, text };
  }
  const key = `${host.toLowerCase()}:${port}`;
  if (testing.has(key)) return { ok: false, text: 'a test of this address is already running' };
  testing.add(key);
  try {
    const ms = Math.max(3000, T.timeout);
    if (isVmix) return await probeVmix(host, port, ms);
    if (type === 'hyperdeck') return await probeHyperDeck(host, port, ms);
    if (type === 'tascam') return await probeTascam(host, port, String(c.password ?? 'DA-6400'), ms + 3000);
    return await probeReaper(Object.assign({}, c, { host, port }), ms);
  } finally { testing.delete(key); }
}

// ---------- settings: show profiles ----------
// Each profile is a complete config file in the profiles folder (without the PIN), so it could also be
// started directly: node server.js profiles\Show_kit.json
const profileFile = name => path.join(PROFILES, safeName(name, 40) + '.json');
function listProfiles() {
  let files = [];
  try { files = fs.readdirSync(PROFILES).filter(f => /\.json$/i.test(f)); } catch { return []; }
  return files.map(f => {
    const p = path.join(PROFILES, f);
    let n = null, mtime = 0;
    try { mtime = fs.statSync(p).mtimeMs; const j = JSON.parse(fs.readFileSync(p, 'utf8')); n = Array.isArray(j.devices) ? j.devices.length : 0; } catch {}
    return { name: f.replace(/\.json$/i, ''), mtime, devices: n };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
// a profile or export holds neither the PIN nor the alarm webhook's address (it can hold a key: review 3.5)
const profileText = c => { const o = serialize(c); delete o.pin; delete o.alarmWebhook; return JSON.stringify(o, null, 2) + '\n'; };
// a profile or an imported file goes into the Settings page to be checked; nothing changes until Save
function settingsFromText(text) {
  let raw;
  try { raw = JSON.parse(text); } catch (e) { return [400, { error: `That isn't a settings file: ${e.message}` }]; }
  if (!isObj(raw) || !Array.isArray(raw.devices)) return [400, { error: "That isn't a settings file: it has no device list" }];
  const c = normalize(raw); delete c.pin;
  c.alarmWebhook = cfg.alarmWebhook || ''; // not in profiles: loading one keeps the address set now
  // give a device with a missing or repeated ID a new one (IDs can't be edited on the page)
  const used = new Set(), fixed = [];
  for (const d of c.devices) {
    if (typeof d.id === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(d.id) && !used.has(d.id)) { used.add(d.id); continue; }
    const stem = safeName(d.id, 20) || (d.type === 'hyperdeck' ? 'hd' : safeName(d.type, 20) || 'dev');
    let n = 2; while (used.has(`${stem}-${n}`)) n++;
    fixed.push(`${d.name || d.id || 'a device'} is now ${stem}-${n}`); d.id = `${stem}-${n}`; used.add(d.id);
  }
  const notes = [];
  if (raw.configVersion !== 3) notes.push("This is a v2.4 config: its IP addresses and settings are here, but its deck names, labels and vMix mapping may have been kept in that PC's runtime-state.json.");
  if (fixed.length) notes.push(`Some device IDs were missing or repeated, so they were given new ones: ${fixed.join(', ')}.`);
  return [200, { settings: c, errors: validate(c), note: notes.join(' ') }];
}

// ---------- settings: optional PIN for the Settings page and Format ----------
// Stored hashed. An unlock lasts 12 hours on that browser, or until the server restarts.
// Plain HTTP, so it keeps the crew out of Settings, but isn't protection against someone determined on the network.
const PIN_HOURS = 12;
const pinSessions = new Map(), pinFails = new Map();
const scrypt = (pin, salt) => new Promise((res, rej) => crypto.scrypt(String(pin), salt, 32, (e, k) => e ? rej(e) : res(k.toString('hex'))));
const hashPin = async pin => { const salt = crypto.randomBytes(16).toString('hex'); return `scrypt$${salt}$${await scrypt(pin, salt)}`; };
async function pinMatches(pin) {
  const [kind, salt, h] = String(cfg.pin || '').split('$');
  if (kind !== 'scrypt' || !salt || !h) return false;
  const a = Buffer.from(await scrypt(pin, salt)), b = Buffer.from(h);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const cookies = req => Object.fromEntries(String(req.headers.cookie || '').split(';').map(s => s.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, v.join('=')]));
// the PIN session cookie (wptpin before review 8.1). Sessions are kept in memory, so a restart ends them all
// anyway: nothing to carry over from the old name.
const PIN_COOKIE = 'tlapin';
const pinCookie = req => cookies(req)[PIN_COOKIE];
function unlocked(req) {
  if (!cfg.pin) return true;
  const t = pinCookie(req), exp = t && pinSessions.get(t);
  if (exp && exp > Date.now()) return true;
  if (t) pinSessions.delete(t);
  return false;
}
// review 2.3: with Settings → PIN for Stop on (and a PIN set), stopping a device that is recording needs an
// unlocked session, as Format does. Record never needs anything, nor does a Stop that stops nothing.
function stopNeedsPin(b, req) {
  if (!cfg.pinForStop || !cfg.pin || unlocked(req)) return false;
  const ids = new Set((Array.isArray(b.targets) ? b.targets : []).filter(isObj).map(t => t.id));
  return devices.some(d => ids.has(d.c.id) && d.s.recording);
}
// review 2.4: with Format allowed and no PIN, anyone who can open the pages can change settings and erase media,
// so Control and Settings say so in one line until it's dismissed (kept in runtime-state.json)
const pinNudge = () => cfg.allowFormat !== false && !cfg.pin && !SETUP && !runtime.pinNudgeOff;
function newPinSession(res) {
  const t = crypto.randomBytes(24).toString('hex');
  pinSessions.set(t, Date.now() + PIN_HOURS * 3600e3);
  res.setHeader('Set-Cookie', `${PIN_COOKIE}=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${PIN_HOURS * 3600}`);
  return t;
}
async function tryUnlock(req, res, pin) {
  const who = req.socket.remoteAddress || '?', f = pinFails.get(who) || { n: 0, until: 0 };
  if (f.until > Date.now()) return [429, { error: `Too many wrong PINs. Try again in ${Math.ceil((f.until - Date.now()) / 1000)} s.` }];
  if (!cfg.pin) return [200, { ok: true }];
  if (!(await pinMatches(pin))) {
    if (++f.n >= 5) { f.until = Date.now() + 60000; f.n = 0; log(`Settings: 5 wrong PINs from ${who}; that screen is locked out for a minute`); }
    pinFails.set(who, f);
    return [401, { error: f.until > Date.now() ? 'Wrong PIN. Too many tries: wait a minute.' : 'Wrong PIN', pin: true }];
  }
  pinFails.delete(who);
  newPinSession(res);
  return [200, { ok: true }];
}

// ---------- what happened, for every screen (review 2.2) ----------
// Actions (commands, arm, bypass, EDL, renames, mapping, settings) with the address they came from, and
// alarm changes, kept in memory (the last 500) for GET /api/log and the Control page's Activity list.
// Each is a log() line as well, so it's in the log file too.
const activity = {
  seq: 0, list: [],
  add(kind, text) { this.list.push({ seq: ++this.seq, t: Date.now(), kind, text }); if (this.list.length > 500) this.list.shift(); },
};
// who sent a request: "this PC" for the monitor's own machine, otherwise its address
const who = req => { const a = String((req && req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, ''); return a === '127.0.0.1' || a === '::1' ? 'this PC' : a || 'unknown'; };
const act = (text, from) => { const line = from ? `${text} (from ${from})` : text; log(line); activity.add('action', line); };
// Alarm changes: once a second, each device's level and issues against the last state logged. A warning
// counts once it's been seen two seconds running (so the second a deck takes to show its timecode moving
// after Record isn't a line of its own); an alarm, or a device back to OK, is logged at once. Devices that
// change the same way in the same second share a line ("STATUS HD 01, HD 02: ALARM, OFFLINE (was OK)").
// Not in the first 10 s after start.
const LEVEL_WORD = { ok: 'OK', idle: 'STOPPED', warn: 'WARNING', alarm: 'ALARM', bypass: 'BYPASSED' };
const alarmLog = {
  last: new Map(), startAt: Date.now(),
  // a timecode check's offset moves a frame or two from second to second: one state, not many
  key: s => s.level === 'bypass' ? 'bypass' : `${s.level}|${s.issues.map(i => i.replace(/^TC .+ vs /, 'TC OUT vs ')).join('|')}`,
  desc: s => s.level === 'bypass' ? 'BYPASSED' : `${LEVEL_WORD[s.level] || s.level.toUpperCase()}${s.issues.length ? ', ' + s.issues.join(' · ') : ''}`,
  run() {
    const groups = new Map(), early = Date.now() - this.startAt < 10000;
    for (const d of devices) {
      try {
        const s = d.snapshot(), k = this.key(s), was = this.last.get(d.c.id);
        if (early || !was) { this.last.set(d.c.id, { k, desc: this.desc(s) }); continue; }
        if (was.k === k) { was.pend = null; continue; }
        if (s.level === 'warn' && was.pend !== k) { was.pend = k; continue; } // a warning seen once: wait for the next second
        this.last.set(d.c.id, { k, desc: this.desc(s) });
        recReport.alarm(d, this.desc(s)); // review 3.3: kept with its recording in the record report
        const g = `${was.k}>${k}`;
        if (!groups.has(g)) groups.set(g, { names: [], now: this.desc(s), was: was.desc });
        groups.get(g).names.push(d.c.name);
      } catch (e) { log(`status log: ${d.c.name}: ${e.message}`); }
    }
    for (const id of [...this.last.keys()]) if (!devices.some(d => d.c.id === id)) this.last.delete(id);
    for (const g of groups.values()) {
      const line = `STATUS ${g.names.join(', ')}: ${g.now} (was ${g.was})`;
      log(line); activity.add('alarm', line);
    }
  },
};
setInterval(() => alarmLog.run(), 1000);

// a clock time on this PC, HH:MM, with the day when it isn't today (review 3.4)
function clockAt(ms) {
  const t = new Date(ms), now = new Date(), hm = t.toTimeString().slice(0, 5);
  const days = Math.round((new Date(t.getFullYear(), t.getMonth(), t.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  return days === 0 ? hm : days === 1 ? `${hm} tomorrow` : `${hm} ${t.toDateString().slice(0, 10)}`;
}
// the recording device with the least room left (review 3.4): the banner's "least room"
function leastRoom(list) {
  const rec = list.filter(d => d.level !== 'bypass' && d.online && d.recording && d.remainingSec != null);
  if (!rec.length) return null;
  const d = rec.reduce((a, b) => b.remainingSec < a.remainingSec ? b : a);
  return { name: d.name, sec: d.remainingSec, until: d.untilText };
}
// review 4.1: the pre-roll check for the Control page's "Ready to roll" strip and Rec + EDL. Each open item is
// { k, text }. 'rolling' once every active device is recording (the check is for before the roll). Never
// blocks anything: Rec + EDL asks once.
function readyCheck(list) {
  const act = list.filter(d => !d.bypassed), items = [];
  const names = l => l.length <= 4 ? l.join(', ') : `${l.slice(0, 3).join(', ')} and ${l.length - 3} more`;
  const add = (k, text, l) => { if (l.length) items.push({ k, text: `${text}: ${names(l)}`, who: l }); };
  if (act.length && act.every(d => d.online && d.recording)) return { state: 'rolling', items: [] };
  add('offline', 'Offline', act.filter(d => !d.online).map(d => d.name));
  add('recording', 'Already recording', act.filter(d => d.online && d.recording).map(d => d.name));
  const ls = loadSummary();
  if (ls && (Object.keys(ls.loads).length > 1 || ls.unknown.length)) items.push({ k: 'loads', text: `Drives not all from one load: ${Object.entries(ls.loads).map(([l, w]) => `LOAD ${l} on ${w.length}`).concat(ls.unknown.length ? [`${ls.unknown.length} not named for a load`] : []).join(', ')}`, who: [] });
  add('room', `Under ${W.lowRemainingMinutes} min of room`, act.filter(d => d.online && d.remainingSec != null && d.remainingSec < W.lowRemainingMinutes * 60).map(d => `${d.name} (${Math.floor(d.remainingSec / 60)} min)`));
  const show = safeName(cfg.showName || '').toLowerCase();
  if (!show) items.push({ k: 'noshow', text: 'No show name (the Show box above)', who: [] }); // review 8.1: no default show name
  const named = d => (d.deckPrefix != null ? d.deckPrefix : d.prefix) || '';
  const canName = act.filter(d => d.online && d.caps && d.caps.includes('prefix'));
  add('names', 'Clip names not set', canName.filter(d => !named(d)).map(d => d.name));
  if (show) add('show', `Clip names not for ${cfg.showName}`, canName.filter(d => named(d) && !named(d).toLowerCase().includes(show)).map(d => `${d.name} (${named(d)})`));
  // review 4.3: with {day} in the template, a name from another day (New day not done, or a deck renamed by hand)
  const day = safeName(cfg.day || '').toLowerCase();
  if (day && /\{day\}/.test(cfg.nameTemplate || '')) add('day', `Clip names not for day ${cfg.day}`, canName.filter(d => named(d) && !named(d).toLowerCase().includes(day)).map(d => `${d.name} (${named(d)})`));
  add('input', 'No video input', act.filter(d => d.noInput).map(d => d.name));
  add('setup', 'Set up differently', act.filter(d => d.online && (d.codecOff || d.vfOff || (d.setupOff && d.setupOff.length) || d.tcMode))
    .map(d => `${d.name} (${[d.codecOff && 'codec', d.vfOff && 'video format', ...(d.setupOff || []).map(o => o.tag), d.tcMode && 'TC mode'].filter(Boolean).join(', ')})`));
  if (sw && cfg.switcher.type !== 'none') {
    const si = sw.info();
    if (!si.online) items.push({ k: 'switcher', text: `${si.label || 'The switcher'} isn't ${cfg.switcher.type === 'tsl' ? 'sending tally' : 'connected'}`, who: [] });
    add('mapping', `No ${SRC_WORD[cfg.switcher.type] || 'switcher source'}`, act.filter(d => d.type === 'hyperdeck' && d.src == null && d.id !== runtime.edlRef).map(d => d.name));
  }
  if (!runtime.edlRef || !list.some(d => d.id === runtime.edlRef)) items.push({ k: 'linetc', text: 'No line TC deck chosen (the EDL uses the PC clock)', who: [] });
  if (!runtime.armed) items.push({ k: 'armed', text: 'Disarmed', who: [] });
  return { state: items.length ? 'open' : 'ready', items };
}
const snapshot = () => {
  const list = devices.map(d => d.snapshot());
  const active = list.filter(d => d.level !== 'bypass');
  return {
    title: cfg.title || 'RECORD MONITOR', version: V_SHORT, build: BUILD_TEXT, demo: DEMO, armed: runtime.armed, now: Date.now(), warnings: W,
    showName: cfg.showName, day: cfg.day || '', nameTemplate: cfg.nameTemplate || '{show}_{deck}', theme: theme(), edlRef: runtime.edlRef, edlOffset: runtime.edlOffset,
    setup: SETUP, pinRequired: !!cfg.pin, pinNudge: pinNudge(), settingsError: cfgSave.error, restartPort: cfg.httpPort !== LISTEN_PORT ? cfg.httpPort : null,
    sw: sw ? sw.info() : { configured: false, type: cfg.switcher.type, label: SW_TYPES[cfg.switcher.type] || '', field: srcField(), word: SRC_WORD[cfg.switcher.type] || '', range: SRC_RANGE[srcField()] || null, program: [], sources: [], changes: [] },
    edl: edl.info(),
    tcCheck: tcCheck.info(),
    codecs: CODECS, setupFields: DECK_SETUP.map(([k, , tag, label, opts]) => ({ k, tag, label, opts })),
    format: { templates: cfg.drives, limits: FS_LIMIT, loads: loadCount(), lastLoad: runtime.lastLoad, lastLoadAt: runtime.lastLoadAt, lastWhen: whenText(runtime.lastLoadAt), lastFs: runtime.lastFs, allowed: cfg.allowFormat !== false },
    drives: loadSummary(),
    plan: dayPlan.info(),
    summary: {
      total: list.length, recording: active.filter(d => d.recording && d.online).length, active: active.length,
      alarms: list.filter(d => d.level === 'alarm').map(d => `${d.name} ${d.lead || d.issues[0] || ''}`.trim()),
      warns: list.filter(d => d.level === 'warn').map(d => `${d.name} ${d.lead || d.issues[0] || ''}`.trim()),
      least: leastRoom(list),
    },
    devices: list,
    ready: readyCheck(list),
  };
};

// ---------- review 3.5: /api/health and the alarm webhook ----------
// /api/health: a small summary that stays the same shape from version to version, for Companion, a Stream Deck
// button or an uptime checker (/api/state is the pages' own and changes whenever they do). ?fail=alarm answers
// 503 while anything is in alarm, ?fail=warn while anything is in alarm or warning (for checkers that only look
// at the status code).
function health() {
  const list = devices.map(d => d.snapshot()), active = list.filter(d => d.level !== 'bypass');
  const line = d => `${d.name} ${d.lead || d.issues[0] || ''}`.trim();
  const alarms = list.filter(d => d.level === 'alarm'), warns = list.filter(d => d.level === 'warn'), lr = leastRoom(list);
  return {
    product: PRODUCT, version: V_SHORT, title: cfg.title || '', show: cfg.showName || '', demo: DEMO, at: new Date().toISOString(),
    status: alarms.length ? 'alarm' : warns.length ? 'warn' : 'ok',
    armed: !!runtime.armed, total: list.length, active: active.length, bypassed: list.length - active.length,
    recording: active.filter(d => d.recording && d.online).length, offline: active.filter(d => !d.online).length,
    alarms: alarms.map(line), warns: warns.map(line),
    edl: { active: !!edl.active, cuts: edl.active ? edl.total() : 0, name: edl.active ? edl.name || '' : '' },
    leastRemainingSec: lr ? lr.sec : null, leastRemaining: lr ? { name: lr.name, sec: lr.sec, until: lr.until } : null,
    webhook: alarmHook.state(),
  };
}

// The alarm webhook (Settings → Alarms): one POST when a device goes into alarm and one when it comes out,
// to an address the user sets (a helper on this PC, a tally light, a chat channel's incoming webhook). It runs
// on its own timer, so no device or EDL code waits for it; each post has 5 s to be answered, posts go one at a
// time in order, and a failed one is tried twice more, 5 s apart, unless a newer one is waiting (each post
// carries every alarm at that moment, so the newest says it all). Failures are logged once a minute. Not sent
// in demo mode (a copied config would post made-up alarms to the real channel): Send a test still works.
// The address can hold a token (a Slack one does): it's never logged, shown on the monitor page, put in a
// profile or an export, or shown in a settings change; only its host is.
const hookHost = u => { try { return new URL(u).host; } catch { return '(not an address)'; } };
const alarmHook = {
  last: new Map(), startAt: Date.now(), queue: [], busy: false, status: null, failLogAt: 0, failing: false, demoNoted: false,
  state() { return !cfg.alarmWebhook ? 'off' : DEMO ? 'demo' : !this.status ? 'waiting' : this.status.ok ? 'ok' : 'failing'; },
  run() {
    if (Date.now() - this.startAt < 10000) return; // as the status log: devices settle after start
    const now = new Map();
    for (const d of devices) {
      try { const s = d.snapshot(); if (s.level === 'alarm') now.set(d.c.id, { name: d.c.name, issues: s.issues.slice(), text: `${d.c.name} ${s.lead || s.issues[0] || ''}`.trim() }); } catch {}
    }
    const started = [...now].filter(([id]) => !this.last.has(id)).map(([, a]) => a);
    const cleared = [...this.last].filter(([id]) => !now.has(id)).map(([, a]) => a);
    this.last = now;
    if (started.length || cleared.length) this.send(now.size ? 'alarm' : 'clear', started, cleared, [...now.values()]);
  },
  body(event, started, cleared, alarms) {
    const who = cfg.showName || cfg.title || PRODUCT, parts = [];
    if (event === 'test') parts.push(`Test from ${PRODUCT}: the alarm webhook works`);
    if (started.length) parts.push(`ALARM ${started.map(a => a.text).join(', ')}`);
    if (cleared.length) parts.push(`${cleared.map(a => a.name).join(', ')} out of alarm`);
    const rest = alarms.filter(a => !started.includes(a));
    if (event === 'clear') parts.push('no alarms now');
    else if (rest.length && event !== 'test') parts.push(`still in alarm: ${rest.map(a => a.text).join(', ')}`);
    return {
      event, text: `[${who}] ${parts.join('. ')}`, product: PRODUCT, version: V_SHORT, title: cfg.title || '', show: cfg.showName || '',
      at: new Date().toISOString(), started: started.map(a => ({ name: a.name, issues: a.issues })), cleared: cleared.map(a => a.name),
      alarms: alarms.map(a => a.text), health: health(),
    };
  },
  send(event, started, cleared, alarms) {
    if (!cfg.alarmWebhook) return;
    if (DEMO) { if (!this.demoNoted) { this.demoNoted = true; log('alarm webhook: not sent in demo mode (Send a test in Settings still sends one)'); } return; }
    this.queue.push({ body: this.body(event, started, cleared, alarms), tries: 0 });
    if (this.queue.length > 20) this.queue.splice(0, this.queue.length - 20); // the newest say it all
    this.pump();
  },
  async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length && cfg.alarmWebhook) {
        const job = this.queue.shift(), url = cfg.alarmWebhook, r = await postHook(url, job.body);
        job.tries++;
        const bd = job.body, what = `${bd.event.toUpperCase()}${bd.started.length ? ' (' + bd.started.map(a => a.name).join(', ') + ')' : ''}${bd.event === 'alarm' && bd.cleared.length ? ` (${bd.cleared.join(', ')} out of alarm)` : ''}`;
        this.status = { at: Date.now(), ok: r.ok, text: r.text, event: job.body.event };
        if (r.ok) {
          log(`alarm webhook: sent ${what} to ${hookHost(url)} (${r.text})${this.failing ? ': working again' : ''}`);
          this.failing = false; continue;
        }
        if (!this.failing || Date.now() - this.failLogAt > 60000) {
          log(`alarm webhook: couldn't send ${what} to ${hookHost(url)}: ${r.text}${job.tries < 3 && !this.queue.length ? ' (trying again in 5 s)' : ''}. Further failures are logged once a minute.`);
          this.failLogAt = Date.now();
        }
        this.failing = true;
        if (job.tries < 3 && !this.queue.length) {
          this.queue.push(job); await new Promise(res => setTimeout(res, 5000));
          if (this.queue.length > 1 && this.queue[0] === job) this.queue.shift(); // a newer one came meanwhile: it says it all
        }
      }
    } catch (e) { log(`alarm webhook: ${e.message}`); } finally { this.busy = false; }
  },
};
// one POST of JSON, answered within 5 s; never throws. { ok, text }
function postHook(url, body, ms = 5000) {
  return new Promise(resolve => {
    let u, done = false;
    const end = r => { if (!done) { done = true; resolve(r); } };
    try { u = new URL(url); } catch { return end({ ok: false, text: "that isn't a web address" }); }
    if (!/^https?:$/.test(u.protocol)) return end({ ok: false, text: 'the address must start http:// or https://' });
    const data = Buffer.from(JSON.stringify(body));
    try {
      const req = (u.protocol === 'https:' ? https : http).request(u, { method: 'POST', timeout: ms,
        headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'User-Agent': `${PRODUCT.replace(/ /g, '-')}/${V_SHORT}` } }, r => {
        r.resume();
        end(r.statusCode >= 200 && r.statusCode < 300 ? { ok: true, text: `answered ${r.statusCode}` } : { ok: false, text: `answered ${r.statusCode}${r.statusMessage ? ' ' + r.statusMessage : ''}` });
      });
      req.on('timeout', () => { end({ ok: false, text: `no answer in ${ms / 1000} s` }); req.destroy(); });
      req.on('error', e => end({ ok: false, text: e.code === 'ECONNREFUSED' ? 'nothing is listening there (connection refused)' : e.code === 'ENOTFOUND' ? `no such host (${u.hostname})` : e.message }));
      req.end(data);
    } catch (e) { end({ ok: false, text: e.message }); }
  });
}
setInterval(() => { try { alarmHook.run(); } catch (e) { log(`alarm webhook: ${e.message}`); } }, 1000);

// ---------- review Part 7: the day's plan, from a production's own helper ----------
// A production that keeps its schedule, drive sets and offload status elsewhere (a spreadsheet, Airtable, a MAM)
// runs a small helper on the monitor PC that posts the day's plan here. The monitor never talks to that database
// and holds no address or key for it. The plan is reference only: kept in memory (gone at a restart until the
// helper posts again), shown on the Control page, and used by the Format load check as warnings, never to block.
// Taken from the monitor PC itself only (127.0.0.1). Stale when the helper hasn't posted for staleAfterSec.
// Nothing in device or EDL code reads it.
const dayPlan = {
  data: null, at: 0, sig: '', staleSaid: false,
  // a helper's POST /api/plan: [status, body]
  take(b, req) {
    const a = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
    if (a !== '127.0.0.1' && a !== '::1') return [403, { error: 'The plan is taken only from a helper on the monitor PC itself (127.0.0.1)' }];
    if (b.clear === true) {
      if (this.data) act(`PLAN from ${this.data.source} cleared`, 'this PC');
      this.data = null; this.sig = ''; this.at = 0;
      return [200, { plan: null }];
    }
    const str = (v, n) => typeof v === 'string' || typeof v === 'number' ? cleanText(v, n) : '';
    const loadNum = v => { const n = Number(v); return v !== '' && v !== null && v !== undefined && Number.isInteger(n) && n >= 1 && n <= 9 ? n : null; };
    const errs = [], source = str(b.source, 40);
    if (!source) errs.push('source: who sent it, e.g. "Airtable helper"');
    const after = b.staleAfterSec === undefined ? 300 : Number(b.staleAfterSec);
    if (!(Number.isFinite(after) && after >= 10 && after <= 86400)) errs.push('staleAfterSec: 10 to 86400');
    const d = b.day === undefined || b.day === null ? {} : isObj(b.day) ? b.day : null;
    if (!d) errs.push('day: an object');
    else if (d.load !== undefined && d.load !== null && d.load !== '' && loadNum(d.load) === null) errs.push('day.load: 1 to 9');
    if (b.holds !== undefined && b.holds !== null && !Array.isArray(b.holds)) errs.push('holds: a list');
    const holds = [];
    for (const h of Array.isArray(b.holds) ? b.holds.slice(0, 50) : []) {
      if (!isObj(h) || loadNum(h.load) === null) { errs.push('holds: each one {"load": 1 to 9, "day": "…", "status": "…"}'); break; }
      holds.push({ load: loadNum(h.load), day: str(h.day, 12), status: str(h.status, 40) });
    }
    if (errs.length) return [400, { error: `Plan not taken: ${errs.join('; ')}` }];
    const day = { name: str(d.name, 12), show: str(d.show, 40), date: str(d.date, 20), plan: str(d.plan, 120), load: loadNum(d.load), offload: str(d.offload, 40), note: str(d.note, 200) };
    const data = { source, staleAfterSec: Math.round(after), problem: str(b.problem, 200), day, holds };
    const sig = JSON.stringify(data), wasStale = this.stale();
    this.data = data; this.at = Date.now();
    if (sig !== this.sig) { this.sig = sig; this.staleSaid = false; act(`PLAN from ${source}: ${this.text()}`, 'this PC'); }
    else if (wasStale || this.staleSaid) { this.staleSaid = false; act(`PLAN from ${source} is up to date again`, 'this PC'); }
    return [200, { plan: this.info() }];
  },
  stale() { return !!this.data && Date.now() - this.at > this.data.staleAfterSec * 1000; },
  ago() { const m = Math.round((Date.now() - this.at) / 60000); return m < 1 ? 'under a minute' : m < 120 ? `${m} min` : `${Math.round(m / 60)} h`; },
  text() { // one line for the log
    const p = this.data, d = p.day;
    const bits = [d.name && `day ${d.name}`, d.show, d.date, d.load && `Load ${d.load}`, d.plan, d.offload && `offload ${d.offload}`].filter(Boolean);
    if (p.holds.length) bits.push(`holds: ${p.holds.map(h => `Load ${h.load}${h.day ? ' ' + h.day : ''}${h.status ? ' ' + h.status : ''}`).join(', ')}`);
    if (p.problem) bits.push(`problem: ${p.problem}`);
    return bits.join(' · ') || 'empty';
  },
  info() { // the pages' copy (and GET /api/plan)
    if (!this.data) return null;
    return { ...this.data, at: this.at, ageSec: Math.round((Date.now() - this.at) / 1000), ago: this.ago(), stale: this.stale() };
  },
  tick() { if (this.stale() && !this.staleSaid) { this.staleSaid = true; act(`PLAN from ${this.data.source} is out of date: nothing for ${this.ago()} (out of date after ${Math.round(this.data.staleAfterSec / 60) || 1} min)`); } },
  // the load check's warnings (review 7.2): like the others, acknowledged, never blocking. known: the drives
  // with a load in their name; load: the load about to be written; list / sig: formatPlan's helpers
  warnings(known, load, list, sig) {
    const p = this.data, out = [];
    if (!p) return out;
    const old = this.stale() ? ` (the plan is ${this.ago()} old)` : '';
    for (const l of [...new Set(p.holds.map(h => h.load))]) {
      const xs = known.filter(x => x.curLoad === l);
      if (!xs.length) continue;
      const hs = p.holds.filter(h => h.load === l).map(h => [h.day, h.status].filter(Boolean).join(' ')).filter(Boolean);
      out.push({ key: `hold:${l}:` + sig(xs), msg: `${xs.length === 1 ? '1 drive shows' : `${xs.length} drives show`} Load ${l}, which the plan from ${p.source} says is still held${hs.length ? ` (${hs.join('; ')})` : ''}: ${list(xs)}. Formatting erases what hasn't been offloaded${old}.` });
    }
    if (p.day.load && Number.isInteger(load) && load !== p.day.load) out.push({ key: `planload:${load}:${p.day.load}`, msg: `The plan from ${p.source} says Load ${p.day.load} for ${p.day.name || 'today'}; this writes Load ${load}${old}.` });
    if (this.stale()) out.push({ key: `planstale:${p.source}`, msg: `The plan couldn't be checked: nothing from ${p.source} for ${this.ago()}. The holds and today's load may have changed since.` });
    else if (p.problem) out.push({ key: `planproblem:${p.source}:${p.problem}`, msg: `The plan couldn't be checked: ${p.source} says "${p.problem}".` });
    return out;
  },
};
setInterval(() => { try { dayPlan.tick(); } catch (e) { log(`plan: ${e.message}`); } }, 1000);

// ---------- HTTP + server-sent events ----------
const clients = new Set();
// review 6.7: built only while a page is open
setInterval(() => { if (!clients.size) return; const msg = `data: ${JSON.stringify(snapshot())}\n\n`; for (const r of clients) r.write(msg); }, 250);

// a POST's JSON body. A body that isn't a JSON object, or is over 2 MB, is answered 400 / 413 (review 6.5):
// a mangled command must not run as a command with no options.
const BAD_BODY = { 400: 'The request isn\'t valid JSON (an object such as {"armed": true})', 413: 'The request is too big (over 2 MB)' };
const readBody = req => new Promise(res => {
  let b = '', big = false;
  req.on('data', c => { if (big || b.length + c.length > 2e6) { big = true; b = ''; } else b += c; });
  req.on('end', () => { if (big) return res({ err: 413 }); try { const j = JSON.parse(b || '{}'); res(isObj(j) ? { b: j } : { err: 400 }); } catch { res({ err: 400 }); } });
  req.on('error', () => res({ err: 400 }));
});
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(obj)); };
// frame: false for Control and Settings, so another page can't show them inside itself with something
// drawn over the buttons. The monitor page stays frameable (people put it in dashboards).
const page = (res, f, frame = true) => {
  const h = { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };
  if (!frame) Object.assign(h, { 'Content-Security-Policy': "frame-ancestors 'self'", 'X-Frame-Options': 'SAMEORIGIN' });
  // the theme (review 8.2) goes in before the page is sent, so it never shows in the standard look first
  fs.readFile(path.join(__dirname, 'public', f), 'utf8', (e, html) => {
    if (e) { res.writeHead(500); return res.end(); }
    const t = theme();
    if (t) html = html.replace('</head>', `<link id="themeCss" rel="stylesheet" href="${t.css}">\n</head>`)
      .replace('<span class="brand" id="brand" hidden></span>', `<span class="brand" id="brand">${brandHtml(t)}</span>`);
    res.writeHead(200, h); res.end(html);
  });
};
// review 6.4: the pages' shared stylesheet and scripts, from public/assets and nowhere else. GET and HEAD only,
// a fixed list of file types, names of letters, numbers, . _ and - (one folder down at most), never a path
// that leaves the folder. no-cache: a page always checks for a newer copy, so an update shows straight away.
const ASSET_DIR = path.join(__dirname, 'public', 'assets');
const ASSET_TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
function asset(req, res, name) {
  const type = ASSET_TYPES[path.extname(name).toLowerCase()], file = path.join(ASSET_DIR, name);
  const nope = () => { res.writeHead(404); res.end(); };
  if (!['GET', 'HEAD'].includes(req.method) || !type || !/^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)?$/.test(name) || !file.startsWith(ASSET_DIR + path.sep)) return nope();
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) return nope();
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
}
// ---------- themes (review 8.2) ----------
// A theme is public/assets/themes/<name>.css, loaded after each page's own styles: the colours, the fonts and
// the header only (the status colours stay as they are, so a tile means the same on every show). Optional:
// <name>.json ({"label": "WPT", "mark": "WPT"}: the name in Settings, and the text shown in the header when
// there's no logo) and a logo, <name>-logo.svg or <name>-logo.png. cfg.theme '' is the standard look.
const THEME_DIR = path.join(ASSET_DIR, 'themes');
const THEME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const themeMeta = name => { try { const j = JSON.parse(fs.readFileSync(path.join(THEME_DIR, name + '.json'), 'utf8')); return isObj(j) ? j : {}; } catch { return {}; } };
function listThemes() {
  let files = [];
  try { files = fs.readdirSync(THEME_DIR); } catch {}
  return files.filter(f => f.endsWith('.css') && THEME_RE.test(f.slice(0, -4))).map(f => f.slice(0, -4)).sort()
    .map(name => { const m = themeMeta(name); return { name, label: typeof m.label === 'string' && m.label ? m.label.slice(0, 40) : name }; });
}
// the theme now: { name, label, css, logo, mark } with ?v= the file's time, so an edited file shows at once;
// null for the standard look or a missing file. Read again at most every 2 s (the snapshot asks 4×/s).
let themeMemo = { at: 0 };
function theme() {
  const name = cfg.theme || '';
  if (themeMemo.name === name && Date.now() - themeMemo.at < 2000) return themeMemo.t;
  let t = null;
  const mt = f => { try { return Math.round(fs.statSync(path.join(THEME_DIR, f)).mtimeMs); } catch { return 0; } };
  if (THEME_RE.test(name) && mt(name + '.css')) {
    const m = themeMeta(name), logo = [`${name}-logo.svg`, `${name}-logo.png`].find(mt);
    t = { name, label: typeof m.label === 'string' && m.label ? m.label.slice(0, 40) : name, css: `/assets/themes/${name}.css?v=${mt(name + '.css')}`,
      logo: logo ? `/assets/themes/${logo}?v=${mt(logo)}` : null, mark: typeof m.mark === 'string' ? m.mark.slice(0, 20) : '' };
  }
  themeMemo = { name, at: Date.now(), t };
  return t;
}
// the header's logo, or the theme's mark as text (common.js brandHtml() is the same for live changes)
const escHtml = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const brandHtml = t => !t ? '' : t.logo ? `<img src="${escHtml(t.logo)}" alt="${escHtml(t.mark || t.label)}">` : t.mark ? `<span class="mark">${escHtml(t.mark)}</span>` : '';
// Every POST must be JSON, and must not come from another web site. A page on another site open in a
// browser on the show network could otherwise press Record or Stop here without anyone seeing it:
// browsers send Origin and Sec-Fetch-Site with a POST, and can't send a JSON one to another site
// without the monitor's permission (which it never gives). Scripts (curl, Companion) send neither
// header and keep working, as long as they send Content-Type: application/json.
// [status, error] or null when the POST may go ahead.
const postRefused = req => {
  const h = req.headers, host = String(h.host || '').toLowerCase();
  if (h.origin !== undefined) {
    let from = '';
    try { from = new URL(h.origin).host.toLowerCase(); } catch {}
    if (!from || from !== host) return [403, `came from another web page (${String(h.origin).slice(0, 80)})`];
  }
  const site = h['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return [403, `came from another web page (Sec-Fetch-Site: ${String(site).slice(0, 20)})`];
  const type = String(h['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return [415, `wasn't sent as JSON (Content-Type: ${type.slice(0, 40) || 'none'})`];
  return null;
};
const refusedLogged = new Map(); // what + where → when last logged, so a page sending many is logged once a minute
const redirect = (res, to) => { res.writeHead(302, { Location: to }); res.end(); };
const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);

// review 4.3 + 4.4: New day. Sets the day, gives the decks their clip names for it (the page works them out from
// the template, as Name clips does), and restores the bypassed devices not kept. The record report goes on in a
// file for the new day. Refused while the EDL logs: its files are named for the day they started.
async function newDay(b, from) {
  const day = cleanText(b.day, 12);
  if (edl.active) return [409, { error: 'Stop the EDL log first: its files are named for the day it started' }];
  if (!day) return [400, { error: 'Type the new day (for example D04)' }];
  if ((b.names !== undefined && !Array.isArray(b.names)) || (b.restore !== undefined && !Array.isArray(b.restore))) return [400, { error: 'names and restore must be lists' }];
  const was = cfg.day;
  act(`NEW DAY ${day}${was ? ` (was ${was})` : ''}`, from);
  recReport.write(); // the old day's rows, saved under its name
  cfg.day = day; saveShowData();
  const restored = [];
  for (const id of b.restore || []) {
    const d = devices.find(x => x.c.id === id);
    if (d && runtime.bypass[id]) { delete runtime.bypass[id]; restored.push(d.c.name); act(`${d.c.name} restored at New day: alarms on again`, from); }
  }
  if (restored.length) saveRuntime();
  const names = (b.names || []).filter(t => isObj(t) && typeof t.id === 'string' && typeof t.name === 'string' && t.name);
  const results = names.length ? await runCommand({ action: 'prefix', targets: names }, from) : [];
  return [200, { ok: true, day, restored, results, bypassed: devices.filter(d => runtime.bypass[d.c.id]).map(d => d.c.name) }];
}
async function runCommand(b, from = '') {
  const ACTIONS = ['record', 'stop', 'prefix', 'format', 'codec'];
  if (!ACTIONS.includes(b.action)) throw new Error('unknown action');
  if (b.action === 'codec' && !codecAllowed(b.codec)) throw new Error('not a codec this monitor knows');
  if (b.action === 'format' && b.confirm !== 'FORMAT') throw new Error('format needs confirmation');
  if (b.action === 'format' && cfg.allowFormat === false) throw new Error('formatting is turned off in Settings (Allow format)');
  if (b.targets !== undefined && !Array.isArray(b.targets)) throw new Error('targets must be a list, such as [{"id": "hd01"}]');
  const asked = (b.targets || []).map(t => ({ t: isObj(t) ? t : {}, d: isObj(t) ? devices.find(x => x.c.id === t.id) : null }));
  const targets = asked.filter(x => x.d), unknown = asked.filter(x => !x.d); // unknown ones are reported, not dropped (review 6.5)
  act(`COMMAND ${b.action.toUpperCase()}${b.action === 'codec' ? ' ' + codecLabel(b.codec) : ''} → ${targets.map(x => x.d.c.name).join(', ') || 'nothing'}`, from);
  const results = await Promise.all(targets.map(({ t, d }) => {
    d.busy = (d.busy || 0) + 1; // a Settings save won't reconnect or remove a device mid-command
    return d.do(Object.assign({}, b, t)).then(msg => ({ id: d.c.id, name: d.c.name, ok: true, msg }), e => ({ id: d.c.id, name: d.c.name, ok: false, msg: e.message, formatted: !!e.formatted }))
      .then(r => { d.busy--; const line = `  ${r.name}: ${r.ok ? 'OK' : 'FAILED'} — ${r.msg}`; log(line); activity.add('action', line.trim()); return r; });
  }));
  if (b.action === 'codec') codecCheck.run(); // the tiles show the new codecs checked now, not up to a second later
  for (const { t } of unknown) {
    const r = { id: t.id == null ? null : String(t.id), name: t.id == null ? '(no id)' : String(t.id).slice(0, 40), ok: false, msg: 'no such device' };
    log(`  ${r.name}: FAILED — no such device`); activity.add('action', `${r.name}: FAILED — no such device`); results.push(r);
  }
  return results;
}

// ---------- Format: drive names and the load check ----------
// A load is a whole set of drives, one per deck, all with the same load number. Before formatting, the load
// each chosen drive shows now is read from its volume name, and three things are flagged: drives that
// aren't all from one load, drives already showing the load about to be written, and drives showing the
// load formatted last (they may be the set that was just recorded on). The Control page shows the same
// check, and Format is refused unless the warnings were acknowledged (a drive swapped meanwhile changes
// the warning, so it has to be acknowledged again).
function whenText(ts) {
  if (!ts) return 'earlier';
  const t = new Date(ts), now = new Date(), hm = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  const day = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), diff = Math.round((day(now) - day(t)) / 86400000);
  return diff === 0 ? `today ${hm}` : diff === 1 ? `yesterday ${hm}` : `${t.getDate()} ${t.toLocaleString('en', { month: 'short' })} ${hm}`;
}
function formatPlan(b) {
  const fsType = b.filesystem === 'HFS+' ? 'HFS+' : 'exFAT', load = Number(b.load);
  const drives = [], problems = [];
  for (const t of Array.isArray(b.targets) ? b.targets : []) {
    const d = devices.find(x => x.c.id === t.id);
    if (!d || d.c.type !== 'hyperdeck') continue;
    for (const j of Array.isArray(t.slots) ? t.slots : []) {
      if (!j || !(j.slot || j.device)) continue;
      const cur = (d.s.slots || []).find(m => j.device ? m.device === j.device : !m.device && +m.slot === +j.slot);
      const what = `${d.c.name} ${j.device ? 'USB' : 'slot ' + j.slot}`, name = String(j.name ?? '');
      const p = nameProblem(name, fsType); if (p) problems.push(`${what}: ${p}`);
      drives.push({ id: d.c.id, what, name, cur: cur ? cur.name || '' : '', curLoad: cur ? loadOf(cur.name) : null });
    }
  }
  const seen = new Map();
  for (const x of drives) {
    const k = x.name.toLowerCase();
    if (k && seen.has(k)) problems.push(`${x.what}: same name as ${seen.get(k)} (${x.name})`); else seen.set(k, x.what);
  }
  const loads = loadCount();
  if (drives.length && !(Number.isInteger(load) && load >= 1 && load <= loads)) problems.push(loads < 9 ? `Load must be 1 to ${loads}: this show carries ${loads} set${loads === 1 ? '' : 's'} of drives (Settings → Drive names → Loads)` : 'Load must be 1 to 9');
  const known = drives.filter(x => x.curLoad), warnings = [];
  const list = xs => xs.length <= 4 ? xs.map(x => `${x.what} (${x.cur})`).join(', ') : `${xs.slice(0, 3).map(x => x.what).join(', ')} and ${xs.length - 3} more`;
  const sig = xs => xs.map(x => `${x.what}=${x.cur}`).join('|');
  const byLoad = new Map();
  for (const x of known) { if (!byLoad.has(x.curLoad)) byLoad.set(x.curLoad, []); byLoad.get(x.curLoad).push(x); }
  if (byLoad.size > 1) {
    const groups = [...byLoad.entries()].sort((a, c) => c[1].length - a[1].length);
    warnings.push({ key: 'mixed:' + sig(known), msg: `These drives aren't all from one load: ${groups.map(([l, xs]) => `Load ${l} on ${xs.length === 1 ? `${xs[0].what} (${xs[0].cur})` : `${xs.length} drives`}`).join(', ')}. A drive from another set may be in.` });
  }
  const same = known.filter(x => x.curLoad === load);
  if (same.length) warnings.push({ key: `same:${load}:` + sig(same), msg: `${same.length === 1 ? '1 drive already shows' : `${same.length} drives already show`} Load ${load}, the load about to be written: ${list(same)}. Formatting the same load again usually means the wrong set is in.` });
  const last = runtime.lastLoad;
  if (last && last !== load) {
    const prev = known.filter(x => x.curLoad === last);
    if (prev.length) warnings.push({ key: `last:${last}:` + sig(prev), msg: `${prev.length === 1 ? '1 drive shows' : `${prev.length} drives show`} Load ${last}, the load formatted last (${whenText(runtime.lastLoadAt)}): ${list(prev)}. They may be the set that was just recorded on.` });
  }
  if (drives.length) warnings.push(...dayPlan.warnings(known, load, list, sig)); // review 7.2: the offload interlock
  return { filesystem: fsType, load, drives, problems, warnings, unknown: drives.filter(x => x.cur && !x.curLoad).map(x => ({ what: x.what, cur: x.cur })) };
}
async function formatRoute(req, res, b, from = '') {
  if (!unlocked(req)) return json(res, 401, { error: 'Format needs the PIN', pin: true });
  if (b.confirm !== 'FORMAT') return json(res, 400, { error: 'format needs confirmation' });
  if (cfg.allowFormat === false) return json(res, 400, { error: 'formatting is turned off in Settings (Allow format)' });
  const plan = formatPlan(b);
  if (plan.problems.length) return json(res, 400, { error: `Not formatted: ${plan.problems.join('; ')}` });
  const ack = new Set(Array.isArray(b.ack) ? b.ack : []);
  if (plan.warnings.some(w => !ack.has(w.key))) {
    act(`COMMAND FORMAT refused: the load check changed or wasn't acknowledged (${plan.warnings.map(w => w.key.split(':')[0]).join(', ')})`, from);
    return json(res, 409, { error: 'Not formatted: the load check found something to look at first', check: plan });
  }
  const results = await runCommand(b, from);
  if (plan.drives.length && results.some(r => (r.ok || r.formatted) && plan.drives.some(x => x.id === r.id))) {
    runtime.lastLoad = plan.load; runtime.lastLoadAt = Date.now(); runtime.lastFs = plan.filesystem; saveRuntime();
    log(`Format: Load ${plan.load} (${plan.filesystem}) is now the load formatted last`);
  }
  return json(res, 200, { results });
}
// which load the drives in the decks show, for the Control page ("LOAD 2 in 16 decks")
// the sets of drives the show carries (Settings → Drive names → Loads, 1 to 9; review 4.2)
const loadCount = () => { const n = cfg.drives && cfg.drives.loads; return Number.isInteger(n) && n >= 1 && n <= 9 ? n : 9; };
function loadSummary() {
  const loads = {}, unknown = [];
  let any = false;
  for (const d of devices) {
    if (d.c.type !== 'hyperdeck' || !d.s.online) continue;
    for (const m of (d.s.slots || []).filter(x => x.mounted)) {
      any = true;
      const l = loadOf(m.name), who = `${d.c.name}${(d.s.slots || []).filter(x => x.mounted).length > 1 ? (m.ext ? ' USB' : ' slot ' + m.slot) : ''}`;
      if (l) (loads[l] ||= []).push(who); else unknown.push({ who, name: m.name || '' });
    }
  }
  const usable = Object.values(FS_KEY).some(k => tplPattern(cfg.drives[k]));
  return any && usable ? { loads, unknown } : null;
}

function settingsInfo() {
  return {
    settings: clientView(cfg), pinSet: !!cfg.pin, demo: DEMO, setup: SETUP, fromRuntime: !DEMO && pendingFold, oldLayout: !DEMO && !SETUP && !cfgDisk.v3,
    edlLogging: edl.active, cfgFile: cfgPath, edlDir: EDL_DIR, listenPort: LISTEN_PORT, saveError: cfgSave.error,
    profiles: listProfiles(), profilesDir: PROFILES, types: DEVICE_TYPES, fpsList: FPS_LIST, sampleRates: SAMPLE_RATES, codecs: CODECS, setupFields: DECK_SETUP.map(([k, , tag, label, opts]) => ({ k, tag, label, opts })),
    switchers: { types: SW_TYPES, field: SRC_FIELD, word: SRC_WORD, range: SRC_RANGE },
    versions: versions(), themes: listThemes(), themeMissing: !!cfg.theme && !theme(),
    webhook: { state: alarmHook.state(), last: alarmHook.status && { when: clockAt(alarmHook.status.at), ok: alarmHook.status.ok, text: alarmHook.status.text, event: alarmHook.status.event } },
  };
}
// what's running, for Settings → Advanced: this monitor, Node.js, and the ATEM library (read from its
// package.json, so the library itself isn't loaded just to show this)
function versions() {
  let atem = '';
  try { atem = JSON.parse(fs.readFileSync(path.join(__dirname, 'node_modules', 'atem-connection', 'package.json'), 'utf8')).version || ''; } catch {}
  return { product: PRODUCT, app: V_SHORT, build: BUILD_TEXT, node: process.version.replace(/^v/, ''), atem };
}
// the Settings page, profiles, Test and the PIN itself; [status, body] or null if it isn't one of these
async function settingsRoute(req, res, url, q, b) {
  const post = req.method === 'POST';
  if (url === '/api/unlock') return post ? tryUnlock(req, res, b.pin) : [200, { required: !!cfg.pin, unlocked: unlocked(req) }];
  if (url === '/api/lock' && post) {
    const t = pinCookie(req); if (t) pinSessions.delete(t);
    res.setHeader('Set-Cookie', `${PIN_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    return [200, { ok: true }];
  }
  if (!url.startsWith('/api/settings') && !url.startsWith('/api/profiles') && url !== '/api/pin') return null;
  if (!unlocked(req)) return [401, { error: 'Settings are locked: enter the PIN', pin: true }];
  if (url === '/api/settings' && !post) return [200, settingsInfo()];
  if (url === '/api/settings' && post) return saveSettings(b, who(req));
  if (url === '/api/settings/test' && post) {
    const r = await testTarget(b), c = b.vmix || b.tsl || b.atem || b.device || {};
    log(`TEST (from ${who(req)}) ${c.name || (b.vmix ? 'vMix' : b.tsl ? 'TSL' : b.atem ? 'ATEM' : c.type)} ${b.tsl ? 'port ' + c.port : c.host + (c.port ? ':' + c.port : '')}: ${r.ok === true ? 'OK' : r.ok ? 'CHECK' : 'FAILED'}: ${r.text}`);
    return [200, r];
  }
  if (url === '/api/settings/webhook-test' && post) { // review 3.5: Send a test, to the address on the page (saved or not)
    const u = String(b.url || '').trim();
    const r = !u ? { ok: false, text: 'Type the address first' } : !hookOk(u) ? { ok: false, text: 'the address must start http:// or https://' }
      : await postHook(u, alarmHook.body('test', [], [], []));
    log(`TEST (from ${who(req)}) alarm webhook ${hookShow(u)}: ${r.ok ? 'OK' : 'FAILED'}: ${r.text}`);
    return [200, r];
  }
  if (url === '/api/settings/import' && post) return settingsFromText(String(b.text || ''));
  if (url === '/api/settings/export') {
    const t = new Date(), name = `settings-${safeName(cfg.title, 30) || 'monitor'}-${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}.json`;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${name}"` });
    res.end(profileText(cfg));
    return 'sent';
  }
  if (url === '/api/profiles' && !post) return [200, { profiles: listProfiles() }];
  if (url === '/api/profiles/load') {
    const f = profileFile(q.get('name') || '');
    if (!safeName(q.get('name') || '', 40) || !fs.existsSync(f)) return [404, { error: 'No such profile' }];
    return settingsFromText(fs.readFileSync(f, 'utf8'));
  }
  if (url === '/api/profiles/save' && post) {
    if (DEMO) return [403, { error: "Demo mode doesn't save files" }];
    const name = safeName(b.name, 40);
    if (!name) return [400, { error: 'Give the profile a name' }];
    const c = normalize(b.settings); delete c.pin;
    const errors = validate(c);
    if (errors.length) return [400, { error: 'Fix the settings marked in red before saving them as a profile', errors }];
    const f = profileFile(name);
    if (fs.existsSync(f) && !b.overwrite) return [409, { exists: true, name }];
    fs.mkdirSync(PROFILES, { recursive: true });
    writeAtomic(f, profileText(c));
    act(`Settings: profile "${name}" saved`, who(req));
    return [200, { ok: true, name, profiles: listProfiles() }];
  }
  if (url === '/api/profiles/delete' && post) {
    if (DEMO) return [403, { error: "Demo mode doesn't change files" }];
    const f = profileFile(b.name || '');
    if (!safeName(b.name || '', 40) || !fs.existsSync(f)) return [404, { error: 'No such profile' }];
    fs.unlinkSync(f);
    act(`Settings: profile "${safeName(b.name, 40)}" deleted`, who(req));
    return [200, { ok: true, profiles: listProfiles() }];
  }
  if (url === '/api/pin' && post) {
    const pin = String(b.pin ?? '');
    if (pin && !/^\d{4,8}$/.test(pin)) return [400, { error: 'The PIN must be 4 to 8 digits' }];
    if (pin) { cfg.pin = await hashPin(pin); pinSessions.clear(); newPinSession(res); act('Settings: PIN set', who(req)); }
    else { delete cfg.pin; pinSessions.clear(); act('Settings: PIN turned off', who(req)); }
    const saved = writeConfig(false); saveRuntime();
    return [200, { ok: true, pinSet: !!cfg.pin, saved, saveError: cfgSave.error }];
  }
  return [404, { error: 'not found' }];
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  let url;
  try { url = decodeURIComponent(u.pathname); } catch { res.writeHead(400); return res.end(); }
  try {
    if (url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
      clients.add(res); req.on('close', () => clients.delete(res)); return;
    }
    if (url === '/api/state') return json(res, 200, snapshot());
    if (url === '/api/health') { // review 3.5: ?fail=alarm / ?fail=warn answer 503 then, for checkers that only read the code
      const h = health(), f = u.searchParams.get('fail');
      return json(res, (f === 'alarm' && h.status === 'alarm') || (f === 'warn' && h.status !== 'ok') ? 503 : 200, h);
    }
    if (url === '/api/plan' && req.method === 'GET') return json(res, 200, { plan: dayPlan.info() });
    if (url === '/api/log') { // the recent actions and alarm changes (review 2.2): ?n=100, or ?since=<seq> for the newer ones
      const since = +u.searchParams.get('since') || 0, n = Math.max(1, Math.min(500, +u.searchParams.get('n') || 100));
      const lines = since ? activity.list.filter(x => x.seq > since) : activity.list.slice(-n);
      return json(res, 200, { seq: activity.seq, lines });
    }
    if (req.method === 'POST') {
      const no = postRefused(req);
      if (no) {
        const key = `${url} ${no[1]} ${req.socket.remoteAddress}`, now = Date.now();
        if (!(refusedLogged.get(key) > now - 60000)) {
          if (refusedLogged.size > 200) refusedLogged.clear();
          refusedLogged.set(key, now);
          log(`REFUSED a POST to ${url} from ${req.socket.remoteAddress}: it ${no[1]}`);
        }
        return json(res, no[0], { error: no[0] === 403 ? 'Refused: commands are only taken from the monitor\'s own pages, or from a script' : 'Refused: send the request as JSON (Content-Type: application/json)' });
      }
    }
    const rb = req.method === 'POST' ? await readBody(req) : { b: {} };
    if (rb.err) return json(res, rb.err, { error: BAD_BODY[rb.err] });
    const b = rb.b;
    const sr = await settingsRoute(req, res, url, u.searchParams, b);
    if (sr === 'sent') return;
    if (sr) return json(res, sr[0], sr[1]);
    if (req.method === 'POST') {
      const from = who(req);
      // each answers with the new state (review 6.5)
      if (url === '/api/arm') {
        if (typeof b.armed !== 'boolean') return json(res, 400, { error: 'Send {"armed": true} or {"armed": false}', armed: runtime.armed });
        const was = runtime.armed; runtime.armed = b.armed; saveRuntime();
        act(`show ${runtime.armed ? 'ARMED' : 'DISARMED'}${was === runtime.armed ? ' (it already was)' : ''}`, from);
        return json(res, 200, { armed: runtime.armed });
      }
      if (url === '/api/pin-nudge') { // review 2.4: the "no PIN" notice, dismissed (or brought back) for every screen
        if (typeof b.dismissed !== 'boolean') return json(res, 400, { error: 'Send {"dismissed": true} or {"dismissed": false}' });
        if (runtime.pinNudgeOff !== b.dismissed) { runtime.pinNudgeOff = b.dismissed; saveRuntime(); act(`the "no PIN set" notice ${b.dismissed ? 'dismissed' : 'brought back'}`, from); }
        return json(res, 200, { dismissed: runtime.pinNudgeOff, pinNudge: pinNudge() });
      }
      if (url === '/api/bypass') {
        const d = devices.find(x => x.c.id === b.id);
        if (!d) return json(res, 404, { error: 'no such device' });
        const was = !!runtime.bypass[b.id], note = cleanText(b.note, 40); // review 4.4: a short note ("spare, no drive") kept with it
        if (b.bypass) runtime.bypass[b.id] = note || (typeof runtime.bypass[b.id] === 'string' && b.note === undefined ? runtime.bypass[b.id] : true); else delete runtime.bypass[b.id];
        saveRuntime();
        if (was !== !!b.bypass) act(`${d.c.name} ${b.bypass ? `BYPASSED${note ? ` (${note})` : ''}: ignored by all alarms until restored` : 'restored: alarms on again'}`, from);
        else if (b.bypass && b.note !== undefined) act(`${d.c.name} bypass note ${note ? `"${note}"` : 'cleared'}`, from);
        return json(res, 200, { id: d.c.id, bypass: !!runtime.bypass[b.id], note: typeof runtime.bypass[b.id] === 'string' ? runtime.bypass[b.id] : '' });
      }
      // names, labels, mapping and show name are settings too: the Control page edits them in place
      if (url === '/api/rename') {
        const d = devices.find(x => x.c.id === b.id);
        if (!d) return json(res, 404, { error: 'no such device' });
        const name = cleanText(b.name, 24);
        if (!name) return json(res, 400, { error: 'a device needs a name', name: d.c.name });
        if (name !== d.c.name) { act(`${d.c.id} renamed from "${d.c.name}" to "${name}"`, from); d.c.name = name; d.set({ name }); saveShowData(); }
        return json(res, 200, { name });
      }
      if (url === '/api/label') {
        const d = devices.find(x => x.c.id === b.id);
        if (!d) return json(res, 404, { error: 'no such device' });
        const label = cleanText(b.label, 32).toUpperCase();
        if (label !== (d.c.label || '')) { d.c.label = label; saveShowData(); act(`${d.c.name} source label ${label ? `"${label}"` : 'cleared'}`, from); }
        return json(res, 200, { label });
      }
      if (url === '/api/show') { // the show name, and the record day and clip name template (review 4.3): any of them
        const keys = ['showName', 'day', 'nameTemplate'].filter(k => b[k] !== undefined);
        if (!keys.length || keys.some(k => typeof b[k] !== 'string')) return json(res, 400, { error: 'Send {"showName": "…"}, {"day": "…"} or {"nameTemplate": "…"}', showName: cfg.showName, day: cfg.day, nameTemplate: cfg.nameTemplate });
        let changed = false;
        const set = (k, v, what) => { if (v !== cfg[k]) { act(`${what} "${v}" (was "${cfg[k]}")`, from); cfg[k] = v; changed = true; } };
        if (keys.includes('showName')) set('showName', cleanText(b.showName, 40), 'show name');
        if (keys.includes('day')) set('day', cleanText(b.day, 12), 'day');
        if (keys.includes('nameTemplate')) set('nameTemplate', cleanText(b.nameTemplate, 120) || '{show}_{deck}', 'clip name template');
        if (changed) saveShowData();
        return json(res, 200, { showName: cfg.showName, day: cfg.day, nameTemplate: cfg.nameTemplate });
      }
      if (url === '/api/newday') return json(res, ...await newDay(b, from)); // review 4.3
      if (url === '/api/plan') return json(res, ...dayPlan.take(b, req)); // review Part 7: from a helper on this PC
      if (url === '/api/map') { // a deck's source on the active switcher ({ input: null } = none)
        const d = devices.find(x => x.c.id === b.id), t = cfg.switcher.type, f = srcField();
        if (!d) return json(res, 404, { error: 'no such device' });
        if (!f) return json(res, 400, { error: 'No switcher is set up (Settings → Switcher)' });
        if (b.type && b.type !== t) return json(res, 409, { error: `The switcher is now ${SW_TYPES[t]}: reload the page` });
        const [lo, hi] = SRC_RANGE[f], n = b.input === null || b.input === '' || b.input === undefined ? NaN : +b.input;
        const v = Number.isInteger(n) && n >= lo && n <= hi ? n : null; // vMix: 0 is none, as before
        if (v !== d.c[f]) { d.c[f] = v; saveShowData(); act(`${d.c.name} mapped to ${v != null ? SRC_WORD[t] + ' ' + v : 'no ' + SRC_WORD[t]}`, from); }
        return json(res, 200, {});
      }
      if (url === '/api/edl') {
        if ('ref' in b && String(b.ref || '') !== runtime.edlRef) {
          runtime.edlRef = String(b.ref || ''); const r = devices.find(x => x.c.id === runtime.edlRef);
          act(`EDL: line TC from ${r ? r.c.name : 'the computer clock'}`, from);
        }
        if ('offset' in b) {
          const o = Math.max(-300, Math.min(300, parseInt(b.offset, 10) || 0));
          if (o !== runtime.edlOffset) act(`EDL: line TC offset ${o} frames (was ${runtime.edlOffset})`, from);
          runtime.edlOffset = o;
        }
        saveRuntime();
        if (b.action === 'start') { act(`EDL: Start logging${edl.active ? ' (it already was)' : ''}`, from); edl.start(); }
        if (b.action === 'stop') { act(`EDL: Stop logging${edl.active ? ` (${edl.total()} cuts)` : ' (it wasn\'t logging)'}`, from); edl.stop(); }
        if (b.action === 'resume' || b.action === 'close-old') act(`EDL: ${b.action === 'resume' ? 'carry on in the log left open' : 'close the log left open'}`, from);
        if (b.action === 'resume' && !edl.resume('carried on from the Control page')) return json(res, 409, Object.assign(edl.info(), { error: edl.active ? 'Logging is already on' : 'There is no log to carry on' }));
        if (b.action === 'close-old') edl.closeOld('closed from the Control page');
        return json(res, 200, edl.info());
      }
      if (url === '/api/cmd') {
        if (b.action === 'format') return await formatRoute(req, res, b, from); // await: an error is answered, not a crash
        if (b.action === 'stop' && stopNeedsPin(b, req)) { act('COMMAND STOP refused: Stop needs the PIN (Settings → PIN for Stop)', from); return json(res, 401, { error: 'Stop needs the PIN', pin: true }); }
        return json(res, 200, { results: await runCommand(b, from) });
      }
      if (url === '/api/format/check') return json(res, 200, formatPlan(b));
    }
    if (url === '/api/edl/files') {
      const shows = edlShows();
      const reps = recReport.files(); // review 3.3: the record reports, newest day first
      return json(res, 200, { folder: EDL_DIR, shows: shows.slice(0, 25), more: Math.max(0, shows.length - 25), reports: reps.slice(0, 10), reportsMore: Math.max(0, reps.length - 10), reportFolder: REPORT_DIR });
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
    if (url.startsWith('/reports/')) { // review 3.3: a record report, written fresh first
      const f = path.basename(url.slice(9)), p = path.join(REPORT_DIR, f);
      if (!REPORT_RE.test(f)) { res.writeHead(404); return res.end(); }
      try { recReport.write(); } catch {}
      if (!fs.existsSync(p)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': f.endsWith('.csv') ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${f}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return fs.createReadStream(p).pipe(res);
    }
    if (url.startsWith('/assets/')) return asset(req, res, url.slice(8));
    // a fresh install has no devices yet: Monitor and Control send you to Settings until the first save
    if (url === '/' || url === '/index.html') return SETUP ? redirect(res, '/settings') : page(res, 'index.html');
    if (url === '/control' || url === '/control.html') return SETUP ? redirect(res, '/settings') : page(res, 'control.html', false);
    if (url === '/settings' || url === '/settings.html') return page(res, 'settings.html', false);
    res.writeHead(404); res.end();
  } catch (e) { if (!res.headersSent) json(res, 400, { error: e.message }); else res.end(); }
}).listen(LISTEN_PORT, () => {
  log(`${PRODUCT} ${V_SHORT} (${BUILD_TEXT}) · ${cfg.title || 'Record monitor'} ${DEMO ? '(DEMO MODE: settings are not saved; EDL logs go to edl-demo) ' : ''}${DEBUG ? '(DEBUG) ' : ''}— monitor http://localhost:${LISTEN_PORT}   control http://localhost:${LISTEN_PORT}/control   settings http://localhost:${LISTEN_PORT}/settings  (${devices.length} devices${sw ? ', ' + SW_TYPES[sw.kind] : ''})`);
  if (SETUP) log(`No config file yet (${cfgPath}). Open http://localhost:${LISTEN_PORT}/settings to add the devices; Save creates it.`);
  else if (!DEMO && pendingFold) log('Settings: deck names, labels and vMix mapping are read from runtime-state.json, as in v2.4. The next settings save moves them into config.json (the current one is kept as config.backup.json).');
  else if (!DEMO && !cfgDisk.v3) log('Settings: config.json is in the v2.4 layout. The next settings save rewrites it in the new layout (the current one is kept as config.backup.json).');
  if (SPLIT || REC_START) log(`EDL: ${[SPLIT && 'split into 999-event parts', REC_START && `timeline starts at ${REC_START}`].filter(Boolean).join(', ')}`);
  if (cfg.pin) log('Settings: the Settings page and Format are behind a PIN');
  if (KEPT) log(`Started with --keep-running: if this monitor (process ${process.pid}) stops unexpectedly, it's started again${+KEPT > 1 ? ` (started again: ${+KEPT - 1} time${+KEPT > 2 ? 's' : ''} so far)` : ''}`);
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE') { console.error(`\nPort ${LISTEN_PORT} is already in use — the monitor is probably already running in another window. Close that one first.\n`); process.exit(2); }
  throw e;
});

// close sessions cleanly on Ctrl+C: finish the EDL, free the TASCAM's telnet slot, and save any settings still unsaved
const shutdown = sig => {
  log(`Shutting down (${sig === 'SIGHUP' ? 'the window was closed' : sig === 'SIGINT' ? 'Ctrl+C' : sig || 'asked to stop'})`);
  try { edl.stop(); } catch {}
  try { edl.rescue(); } catch {}
  try { recReport.write(true); } catch {}
  try {
    if (!flushConfig()) {
      const copy = [path.join(CFG_DIR, 'config_unsaved.json'), path.join(__dirname, 'config_unsaved.json')].find(p => { try { fs.writeFileSync(p, JSON.stringify(serialize(cfg), null, 2) + '\n'); return true; } catch { return false; } });
      log(copy ? `Settings: config.json could not be saved; the settings are in ${copy}` : 'Settings: config.json COULD NOT BE SAVED ANYWHERE');
    }
  } catch {}
  devices.forEach(d => d.stop && d.stop()); if (sw) sw.stop();
  capture.flushSync();
  setTimeout(() => { diskLog.flushSync(); process.exit(0); }, 200);
};
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown); // Windows: the server window closed with its X (Windows allows about 10 s)

// An error nothing else caught (review 2.5): never carry on in an unknown state. Say what happened, keep
// the EDL (what's unsaved goes to _recovered copies; runtime-state.json says logging was on, so the next
// start carries on in the same files), and exit with code 1, so --keep-running starts the monitor again.
let crashing = false;
function crash(kind, e) {
  if (crashing) process.exit(1); // a second error while handling the first
  crashing = true;
  const text = (e && e.stack) || String(e);
  try { log(`THE MONITOR HIT AN ERROR IT CAN'T CARRY ON FROM (${kind}):\n${text}`); } catch {}
  if (!DEMO) try { fs.appendFileSync(path.join(CFG_DIR, 'monitor-crash.log'), `${new Date().toString()}  ${PRODUCT} ${VERSION} (${BUILD_TEXT}), ${kind}${edl.active ? `, while logging to ${edl.name}` : ''}\n${text}\n\n`); } catch {}
  try { edl.persist(); } catch {}
  try { edl.rescue(); } catch {}
  try { recReport.write(true); } catch {}
  try { capture.flushSync(); } catch {}
  try { flushConfig(); } catch {}
  try {
    log(KEPT ? 'The error is in monitor-crash.log next to the config. Starting the monitor again…'
      : `The monitor has stopped (the error is in monitor-crash.log next to the config). The decks keep recording. Start it again${edl.active ? ': the EDL log carries on in the same files if that is within 5 minutes' : ''}.`);
  } catch {}
  diskLog.flushSync();
  process.exit(1);
}
process.on('uncaughtException', e => crash('uncaught exception', e));
process.on('unhandledRejection', e => crash('unhandled promise rejection', e));
