#!/usr/bin/env node
// Releases (review 6.6). Two steps, so the version change is committed before the zip is built from it:
//
//   node tools\release.js set 3.7.0     sets the version in server.js, package.json and package-lock.json (the
//                                       three must agree). Refuses a number that isn't above the current one:
//                                       never two builds with the same number. Then add its CHANGELOG.md entry
//                                       and commit.
//   node tools\release.js zip           checks the working tree is clean (everything committed), the three files
//                                       agree, CHANGELOG.md has an entry for this version, and that no zip for it
//                                       was made before; runs npm test; then writes release\tla-record-monitor-v3.7.zip:
//                                       every committed file, build.json (the commit and its date, review 1.7)
//                                       and node_modules (run npm ci first).
//   node tools\release.js zip --no-test skips npm test (for a second try after a test run you've just seen pass)
//   node tools\release.js check         the checks alone, nothing written
//
// Needs git. Plain Node, no dependency. config.json, runtime-state.json and the other files the monitor writes
// next to its config are git-ignored, so they're never in the zip (and the zip is refused if one ever is).
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), { spawnSync } = require('child_process');
const APP = path.join(__dirname, '..'), OUT = path.join(APP, 'release'), TOP = 'tla-record-monitor/';
const NEVER = new Set(['config.json', 'runtime-state.json', 'config.backup.json', 'config_unsaved.json', 'config.outside-edit.json', 'build.json']);
const say = t => console.log(t), fail = t => { console.log(`\nNOT DONE: ${t}\n`); process.exit(1); };
const git = (...a) => { const r = spawnSync('git', a, { cwd: APP, encoding: 'utf8', maxBuffer: 64 << 20 }); if (r.error || r.status !== 0) fail(`git ${a[0]}: ${(r.error && r.error.message) || r.stderr.trim()}`); return r.stdout; };
const read = f => fs.readFileSync(path.join(APP, f), 'utf8');
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const cmp = (a, b) => { const x = a.match(SEMVER).slice(1).map(Number), y = b.match(SEMVER).slice(1).map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

function versions() {
  const m = read('server.js').match(/^const VERSION = '([^']+)';/m), pkg = JSON.parse(read('package.json')), lock = JSON.parse(read('package-lock.json'));
  return { server: m && m[1], pkg: pkg.version, lock: lock.version, lockRoot: lock.packages && lock.packages[''] && lock.packages[''].version };
}
function current() {
  const v = versions(), all = [...new Set(Object.values(v))];
  if (all.length !== 1 || !SEMVER.test(all[0])) fail(`the version isn't the same in all three files: server.js ${v.server}, package.json ${v.pkg}, package-lock.json ${v.lock} / ${v.lockRoot}`);
  return all[0];
}
const short = v => v.split('.').slice(0, 2).join('.'), shown = v => v.replace(/\.0$/, ''); // shown: as the pages show it (V_SHORT)
const zipName = v => `tla-record-monitor-v${short(v)}${v.endsWith('.0') ? '' : '.' + v.split('.')[2]}.zip`;
const logged = v => new RegExp(`^## ${v.replace(/\./g, '\\.')}(\\.0)?\\s*$`, 'm').test(read('CHANGELOG.md')) || (v.endsWith('.0') && new RegExp(`^## ${short(v).replace('.', '\\.')}\\s*$`, 'm').test(read('CHANGELOG.md')));

function setVersion(v) {
  if (!SEMVER.test(v || '')) fail('give the new version as three numbers, e.g. node tools\\release.js set 3.7.0');
  const was = current();
  if (cmp(v, was) <= 0) fail(`${v} isn't above the current version ${was}: never two builds with the same number`);
  const sub = (f, re, to) => { const t = read(f), n = t.replace(re, to); if (n === t) fail(`couldn't find the version in ${f}`); fs.writeFileSync(path.join(APP, f), n); };
  sub('server.js', /^const VERSION = '[^']+';/m, `const VERSION = '${v}';`);
  sub('package.json', /("version": ")[^"]+(")/, `$1${v}$2`);
  const lock = JSON.parse(read('package-lock.json'));
  lock.version = v; lock.packages[''].version = v;
  fs.writeFileSync(path.join(APP, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n');
  current();
  say(`Version ${was} → ${v} in server.js, package.json and package-lock.json.`);
  say(`Also: the version in README.md ("This is version **${shown(v)}**"), CLAUDE.md and REAL_KIT_CHECKS.md, and a "## ${v}" entry in CHANGELOG.md. Then commit, and: node tools\\release.js zip`);
}

function checks() {
  const v = current();
  say(`Version ${v} in server.js, package.json and package-lock.json`);
  const dirty = git('status', '--porcelain').trim();
  if (dirty) fail(`the working tree has changes that aren't committed:\n${dirty}`);
  say('Working tree clean');
  if (!logged(v)) fail(`CHANGELOG.md has no "## ${v}" entry`);
  say(`CHANGELOG.md has ${v}`);
  if (fs.existsSync(path.join(OUT, zipName(v)))) fail(`release\\${zipName(v)} already exists: a new build needs a new version (node tools\\release.js set …)`);
  const readme = read('README.md');
  if (!readme.includes(`This is version **${shown(v)}**`)) fail(`README.md doesn't say "This is version **${shown(v)}**"`);
  if (!fs.existsSync(path.join(APP, 'node_modules', 'atem-connection', 'package.json'))) fail('node_modules is missing or incomplete: run npm ci first (the zip ships it)');
  return v;
}

// a zip of the files given ({name, data}), deflated (Node's own zlib), with the modern UTF-8 flag on names
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files, when) {
  const local = [], central = [];
  let offset = 0;
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1), date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8'), packed = zlib.deflateRawSync(f.data, { level: 9 }), crc = crc32(f.data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(0x0314, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10); c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE((0o100644 << 16) >>> 0, 38); c.writeUInt32LE(offset, 42);
    local.push(h, name, packed); central.push(c, name);
    offset += 30 + name.length + packed.length;
  }
  if (files.length > 0xffff || offset > 0xffffffff) fail('too many files or too big for a plain zip');
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dir, end]);
}

function makeZip(test) {
  const v = checks();
  if (test) {
    say('npm test (about three minutes; the mock ports must be free) …');
    const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test'], { cwd: APP, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 << 20 });
    const tail = (r.stdout || '').split('\n').filter(l => /^# (tests|pass|fail)/.test(l)).join(', ');
    if (r.status !== 0) fail(`npm test failed (${tail || (r.error && r.error.message) || 'see npm test'})`);
    say(`npm test passed (${tail})`);
  }
  const commit = git('rev-parse', 'HEAD').trim(), cdate = git('log', '-1', '--format=%cs', 'HEAD').trim();
  const files = [];
  for (const f of git('ls-files', '-z').split('\0').filter(Boolean).sort()) {
    if (NEVER.has(path.basename(f))) fail(`${f} is committed: it must never go in a release`);
    const p = path.join(APP, f);
    if (!fs.existsSync(p) || fs.lstatSync(p).isSymbolicLink()) continue;
    files.push({ name: TOP + f, data: fs.readFileSync(p) });
  }
  files.push({ name: TOP + 'build.json', data: Buffer.from(JSON.stringify({ commit, date: cdate }, null, 2) + '\n') });
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (e.isFile()) files.push({ name: TOP + path.relative(APP, p).split(path.sep).join('/'), data: fs.readFileSync(p) });
  } };
  walk(path.join(APP, 'node_modules'));
  fs.mkdirSync(OUT, { recursive: true });
  const out = path.join(OUT, zipName(v)), tmp = out + '.tmp';
  fs.writeFileSync(tmp, zip(files, new Date())); fs.renameSync(tmp, out);
  say(`\n${path.relative(APP, out)}: version ${v}, build ${commit.slice(0, 7)} ${cdate}, ${files.length} files, ${(fs.statSync(out).size / 1048576).toFixed(1)} MB`);
  say(`Tag it if you like: git tag v${v}`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'set') setVersion(arg);
else if (cmd === 'zip') makeZip(!process.argv.includes('--no-test'));
else if (cmd === 'check') { checks(); say('All checks passed.'); }
else { say('Usage: node tools\\release.js set 3.7.0 | zip [--no-test] | check'); process.exit(2); }
