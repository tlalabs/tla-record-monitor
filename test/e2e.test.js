// npm test: end to end against the mock devices, on this PC only (127.0.0.1). It starts tools/mock-devices.js and
// the monitor on a scratch copy of tools/mock-config.json in a temp folder (port 3119), then records, jumps a
// deck's timecode (MOCKTC), takes a deck off the network (MOCKDROP), logs 3,000 fast cuts, stops, formats a drive
// through the load check, and checks the EDL files with tools/check-edl.js. Nothing in this folder is read or
// written (not config.json, not runtime-state.json). The mock ports must be free: close any mock-devices window
// first. About three minutes.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

const APP = path.join(__dirname, '..'), PORT = 3119, U = `http://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const api = async (url, body) => {
  const r = await fetch(U + url, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const state = async () => (await api('/api/state')).body;
const dev = (s, id) => s.devices.find(d => d.id === id);
async function until(what, fn, ms) { // waits for fn() to be true, or fails naming what it waited for
  const end = Date.now() + ms;
  for (;;) { const v = await fn().catch(() => false); if (v) return v; if (Date.now() > end) assert.fail(`timed out waiting for: ${what}`); await sleep(250); }
}
// a test command to a mock device's port (MOCKTC, MOCKDROP, FASTCUTS …)
const mock = (port, line) => new Promise(res => {
  const s = net.connect(port, '127.0.0.1', () => s.write(line + '\r\n'));
  s.on('error', () => res()); setTimeout(() => { s.destroy(); res(); }, 400);
});
const portFree = port => new Promise(res => { const s = net.createServer().once('error', () => res(false)).once('listening', () => s.close(() => res(true))).listen(port, '127.0.0.1'); });

test('end to end against the mock devices', { timeout: 300000 }, async t => {
  for (const p of [19901, 19902, 19923, 18099, PORT]) if (!(await portFree(p))) assert.fail(`port ${p} is in use: close the mock-devices window (or another monitor on ${PORT}) and run npm test again`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'record-monitor-e2e-'));
  const cfg = JSON.parse(fs.readFileSync(path.join(APP, 'tools', 'mock-config.json'), 'utf8'));
  cfg.httpPort = PORT; cfg.startArmed = true;
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2));
  const out = fs.openSync(path.join(dir, 'mocks.log'), 'w'), srvOut = fs.openSync(path.join(dir, 'server.log'), 'w');
  const mocks = spawn(process.execPath, [path.join(APP, 'tools', 'mock-devices.js')], { cwd: dir, stdio: ['pipe', out, out] });
  await sleep(1000);
  const srv = spawn(process.execPath, [path.join(APP, 'server.js'), path.join(dir, 'config.json')], { cwd: dir, stdio: ['ignore', srvOut, srvOut] });
  let passed = false; // the temp folder is deleted when everything passed, and kept (its logs) when something failed
  t.after(async () => {
    srv.kill(); mocks.kill(); await sleep(800);
    if (passed) fs.rmSync(dir, { recursive: true, force: true }); else console.log(`# the monitor's and the mocks' logs are in ${dir}`);
  });
  const ALL = [{ id: 'hd01' }, { id: 'hd02' }, { id: 'tascam' }];

  await t.test('the devices connect', async () => {
    await until('the server', () => state().then(() => true), 10000);
    await until('both decks and the TASCAM online, with drives', async () => { const s = await state(); return s.devices.every(d => d.online) && dev(s, 'hd01').slots && dev(s, 'hd01').slots.length; }, 20000);
  });

  await t.test('the pages\' shared files (/assets): only from that folder, only GET and HEAD', async () => {
    let r = await fetch(U + '/assets/common.css');
    assert.strictEqual(r.status, 200); assert.match(r.headers.get('content-type'), /^text\/css/); assert.match(await r.text(), /--rec:/);
    r = await fetch(U + '/assets/common.js', { method: 'HEAD' });
    assert.strictEqual(r.status, 200); assert.match(r.headers.get('content-type'), /^text\/javascript/);
    for (const bad of ['/assets/../server.js', '/assets/%2e%2e/server.js', '/assets/..%2fserver.js', '/assets/common.json', '/assets/nothing.css', '/assets/a/b/c.css'])
      assert.strictEqual((await fetch(U + bad)).status, 404, bad);
    r = await fetch(U + '/assets/common.css', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.notStrictEqual(r.status, 200);
    for (const pg of ['/', '/control', '/settings']) assert.match(await (await fetch(U + pg)).text(), /\/assets\/common\.js/, pg);
  });

  await t.test('record', async () => {
    const r = await api('/api/cmd', { action: 'record', targets: ALL });
    assert.strictEqual(r.status, 200);
    assert.ok(r.body.results.every(x => x.ok), JSON.stringify(r.body));
    await until('everything recording', async () => (await state()).devices.every(d => d.recording), 8000);
    await api('/api/edl', { ref: 'hd01' }); // the line TC deck
  });

  await t.test('a deck\'s timecode jumps: the timecode check flags it, and clears when it matches again', async () => {
    const s0 = await state(), tc = dev(s0, 'hd01').timecode;
    const [h, m, sec, f] = tc.split(/[:;]/).map(Number);
    await mock(19902, `MOCKTC ${String((h + 1) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}:${String(f).padStart(2, '0')}`);
    await until('HD 02 flagged by the timecode check', async () => dev(await state(), 'hd02').issues.some(i => /^TC /.test(i)), 8000);
    await mock(19901, 'MOCKSYNC');
    await until('HD 02 matching again', async () => !dev(await state(), 'hd02').issues.some(i => /^TC /.test(i)), 8000);
  });

  await t.test('a deck drops off the network and comes back', async () => {
    await mock(19902, 'MOCKDROP 4000');
    await until('HD 02 offline, alarmed (armed)', async () => { const d = dev(await state(), 'hd02'); return !d.online && d.level === 'alarm'; }, 10000);
    await until('HD 02 back online and recording', async () => { const d = dev(await state(), 'hd02'); return d.online && d.recording; }, 15000);
  });

  let log;
  await t.test('3,000 fast cuts: the EDL keeps every one', async () => {
    const st = await api('/api/edl', { action: 'start' });
    assert.strictEqual(st.status, 200); log = st.body.name;
    await mock(18099, 'FASTCUTS 3000 40');
    let last = -1;
    for (;;) { await sleep(3000); const c = (await state()).edl.count; if (c === last) break; last = c; }
    const r = await api('/api/edl', { action: 'stop' });
    assert.strictEqual(r.body.count, 3001, `cuts logged: ${r.body.count} (1 at start + 3,000 fast)`);
  });

  await t.test('stop', async () => {
    const r = await api('/api/cmd', { action: 'stop', targets: ALL });
    assert.ok(r.body.results.every(x => x.ok), JSON.stringify(r.body));
    await until('nothing recording', async () => (await state()).devices.every(d => !d.recording), 8000);
  });

  await t.test('the record report: a row a device, the HyperDecks\' clips listed (review 3.3)', async () => {
    const rep = await until('the record report written, with the clip lists', async () => {
      try {
        const f = fs.readdirSync(path.join(dir, 'reports')).find(n => n.endsWith('.json'));
        const j = f && JSON.parse(fs.readFileSync(path.join(dir, 'reports', f), 'utf8'));
        return j && j.takes.length >= 3 && j.takes.every(x => x.stopAt) && j.takes.filter(x => x.type === 'hyperdeck').every(x => x.clips) ? j : null;
      } catch { return null; }
    }, 10000);
    for (const x of rep.takes.filter(x => x.type === 'hyperdeck')) assert.ok(x.clips.length >= 1 && x.volume && x.startTc && x.endTc, JSON.stringify(x).slice(0, 300));
    assert.ok(fs.readdirSync(path.join(dir, 'reports')).some(n => n.endsWith('.csv')));
  });

  await t.test('format through the load check: a warning must be acknowledged', async () => {
    const s = await state(), act = dev(s, 'hd01').slots.find(x => x.active);
    const where = act.device ? { device: act.device } : { slot: act.slot };
    const targets = [{ id: 'hd01', slots: [Object.assign({ name: 'DCK01_LOAD1' }, where)] }];
    const chk = (await api('/api/format/check', { filesystem: 'exFAT', load: 1, targets })).body;
    assert.deepStrictEqual(chk.problems, []);
    assert.ok(chk.warnings.length >= 1, 'HD 01 already shows Load 1: a warning');
    let r = await api('/api/cmd', { action: 'format', confirm: 'FORMAT', filesystem: 'exFAT', load: 1, targets });
    assert.strictEqual(r.status, 409, 'refused until the warning is acknowledged');
    r = await api('/api/cmd', { action: 'format', confirm: 'FORMAT', filesystem: 'exFAT', load: 1, targets, ack: chk.warnings.map(w => w.key) });
    assert.strictEqual(r.status, 200);
    assert.ok(r.body.results[0].ok && /DCK01_LOAD1/.test(r.body.results[0].msg), JSON.stringify(r.body));
    r = await api('/api/cmd', { action: 'format', filesystem: 'exFAT', load: 1, targets });
    assert.notStrictEqual(r.status, 200, 'refused without the typed FORMAT');
  });

  await t.test('the day\'s plan from a helper: the load check warns, then says when the plan is out of date (Part 7)', async () => {
    const s = await state(), act = dev(s, 'hd01').slots.find(x => x.active);
    const where = act.device ? { device: act.device } : { slot: act.slot };
    const targets = [{ id: 'hd01', slots: [Object.assign({ name: 'DCK01_LOAD3' }, where)] }];
    const plan = { source: 'npm test', staleAfterSec: 10, day: { name: 'D03', load: 2 }, holds: [{ load: 1, day: 'D02', status: 'not offloaded' }] };
    assert.strictEqual((await api('/api/plan', { source: 'x', day: { load: 12 } })).status, 400);
    let r = await api('/api/plan', plan);
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await state()).plan.day.load, 2);
    let chk = (await api('/api/format/check', { filesystem: 'exFAT', load: 3, targets })).body;
    const keys = chk.warnings.map(w => w.key.split(':')[0]);
    assert.ok(keys.includes('hold') && keys.includes('planload'), keys.join(', '));
    assert.deepStrictEqual(chk.problems, [], 'warnings only, never blocking');
    r = await api('/api/cmd', { action: 'format', confirm: 'FORMAT', filesystem: 'exFAT', load: 3, targets, ack: chk.warnings.filter(w => !/^(hold|planload):/.test(w.key)).map(w => w.key) });
    assert.strictEqual(r.status, 409, 'refused until the plan\'s warnings are acknowledged');
    await until('the plan out of date (no post for 10 s)', async () => (await state()).plan.stale, 15000);
    chk = (await api('/api/format/check', { filesystem: 'exFAT', load: 3, targets })).body;
    assert.ok(chk.warnings.some(w => w.key === 'planstale:npm test' && /couldn't be checked/.test(w.msg)), JSON.stringify(chk.warnings));
    r = await api('/api/plan', { clear: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await state()).plan, null);
  });

  await t.test('the EDL files check out (tools/check-edl.js)', () => {
    const files = fs.readdirSync(path.join(dir, 'mock-edl'));
    assert.ok(files.includes(log + '.txt') && files.includes(log + '.edl'), files.join(', '));
    const r = spawnSync(process.execPath, [path.join(APP, 'tools', 'check-edl.js'), path.join(dir, 'mock-edl', log + '.txt')], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /all checks passed/);
    passed = true;
  });

});
