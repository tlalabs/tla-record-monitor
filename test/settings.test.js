// npm test: the settings model (lib/settings.js): defaults, the config.json layout, validate, and the merge a
// Settings save uses (only what the page changed; a field changed on another screen too is a conflict)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const S = require('../lib/settings');
const example = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.example.json'), 'utf8'));
const mock = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tools', 'mock-config.json'), 'utf8'));
const paths = errs => errs.map(e => e.path.join('.'));

test('normalize fills the defaults and keeps what it doesn\'t know', () => {
  const c = S.normalize({ devices: [{ id: 'hd07', type: 'hyperdeck', host: '10.0.0.7' }, { id: 'tc', type: 'tascam', host: '10.0.0.20' }], myNote: 'kept' });
  assert.strictEqual(c.httpPort, S.DEFAULTS.httpPort);
  assert.deepStrictEqual(c.warnings, S.DEFAULTS.warnings);
  assert.strictEqual(c.myNote, 'kept');
  assert.strictEqual(c.devices[0].port, 9993);
  assert.strictEqual(c.devices[0].driveId, '07'); // from the number in the ID
  assert.strictEqual(c.devices[1].port, 23);
  assert.strictEqual(c.devices[1].password, 'DA-6400');
  assert.ok(!('driveId' in c.devices[1]));
  assert.strictEqual(S.normalize({ httpPort: '3005' }).httpPort, 3005); // a number typed as text
});

test('drive IDs: kept, or the next free number', () => {
  const c = S.normalize({ devices: [{ id: 'hd01', type: 'hyperdeck' }, { id: 'spare', type: 'hyperdeck' }, { id: 'b', type: 'hyperdeck', driveId: 'X9' }, { id: 'hd04', type: 'hyperdeck', driveId: 3 }] });
  assert.deepStrictEqual(c.devices.map(d => d.driveId), ['01', '02', 'X9', '03']);
});

test('the shipped configs are valid', () => {
  assert.deepStrictEqual(S.validate(S.normalize(example())), []);
  assert.deepStrictEqual(S.validate(S.normalize(mock())), []);
});

test('validate names each problem', () => {
  const c = S.normalize(mock());
  c.devices[0].host = '192.168.10.1011';
  c.devices[1].port = 70000;
  c.devices.push(Object.assign({}, c.devices[2], { id: 'tascam2', name: 'TASCAM 2' })); // same address as the TASCAM
  c.warnings.criticalRemainingMinutes = 45; // more than low media (30)
  c.edl.recordStart = '25:00:00:00';
  c.drives.loads = 10;
  const e = S.validate(c), p = paths(e);
  for (const want of ['devices.hd01.host', 'devices.hd02.port', 'devices.tascam2.host', 'warnings.criticalRemainingMinutes', 'edl.recordStart', 'drives.loads'])
    assert.ok(p.includes(want), `${want} in ${p.join(', ')}`);
  assert.match(e.find(x => x.path.join('.') === 'devices.tascam2.host').msg, /same address as TASCAM/);
});

test('a drive template that doesn\'t fit at the highest load is refused', () => {
  const c = S.normalize(mock());
  c.drives.exfat = 'DCK{drive}_LOAD{load}X';
  const e = S.validate(c).find(x => x.path.join('.') === 'drives.exfat');
  assert.ok(e, 'refused');
  assert.match(e.msg, /DCK01_LOAD9X at Load 9, 12 characters; exFAT allows 11/);
  c.drives.loads = 3; c.drives.exfat = 'DCK{drive}L{load}X'; // 9 characters
  assert.ok(!S.validate(c).some(x => x.path[0] === 'drives'));
  c.drives.exfat = 'DCK{drive}_{load}_{bad}';
  assert.match(S.validate(c).find(x => x.path.join('.') === 'drives.exfat').msg, /\{bad\} isn't a token/);
});

test('the config.json layout: version 3, known keys first, no PIN to the pages', () => {
  const c = S.normalize(Object.assign(mock(), { pin: 'scrypt$x', zzz: 1 }));
  const out = S.serialize(c), keys = Object.keys(out);
  assert.strictEqual(out.configVersion, 3);
  assert.deepStrictEqual(keys.slice(0, 3), ['configVersion', 'title', 'showName']);
  assert.strictEqual(keys[keys.length - 1], 'devices');
  assert.ok(keys.indexOf('zzz') > keys.indexOf('house'));
  assert.ok(!('pin' in S.clientView(c)) && 'pin' in c);
  assert.deepStrictEqual(S.normalize(out), c); // read back the same
});

test('merge: only what the page changed', () => {
  const cur = S.normalize(mock()), base = JSON.parse(JSON.stringify(cur)), next = JSON.parse(JSON.stringify(cur));
  next.title = 'NEW TITLE'; next.devices[0].label = 'WIDE';
  cur.showName = 'CHANGED ELSEWHERE'; // another screen, a field this page didn't touch
  const { merged, conflicts } = S.mergeSettings(cur, base, next);
  assert.deepStrictEqual(conflicts, []);
  assert.strictEqual(merged.title, 'NEW TITLE');
  assert.strictEqual(merged.showName, 'CHANGED ELSEWHERE');
  assert.strictEqual(merged.devices[0].label, 'WIDE');
  assert.deepStrictEqual(merged.devices.map(d => d.id), cur.devices.map(d => d.id));
});

test('merge: the same field changed on two screens is a conflict until resolved', () => {
  const cur = S.normalize(mock()), base = JSON.parse(JSON.stringify(cur)), next = JSON.parse(JSON.stringify(cur));
  cur.devices[1].label = 'THEIRS'; next.devices[1].label = 'MINE';
  let r = S.mergeSettings(cur, base, next);
  assert.strictEqual(r.conflicts.length, 1);
  assert.deepStrictEqual([r.conflicts[0].theirs, r.conflicts[0].yours], ['THEIRS', 'MINE']);
  assert.strictEqual(S.mergeSettings(cur, base, next, 'mine').merged.devices[1].label, 'MINE');
  assert.strictEqual(S.mergeSettings(cur, base, next, 'theirs').merged.devices[1].label, 'THEIRS');
  // a password in a conflict is never shown
  cur.devices[2].password = 'a'; next.devices[2].password = 'b';
  r = S.mergeSettings(cur, base, next);
  assert.ok(r.conflicts.some(c => c.theirs === '••••' && c.yours === '••••'));
});

test('merge: a device removed on the page, and a reorder', () => {
  const cur = S.normalize(mock()), base = JSON.parse(JSON.stringify(cur)), next = JSON.parse(JSON.stringify(cur));
  next.devices = next.devices.filter(d => d.id !== 'hd02').reverse();
  const { merged, conflicts } = S.mergeSettings(cur, base, next);
  assert.deepStrictEqual(conflicts, []);
  assert.deepStrictEqual(merged.devices.map(d => d.id), next.devices.map(d => d.id));
});

test('the alarm webhook (review 3.5): checked, and only its start ever shown', () => {
  const c = S.normalize(mock());
  assert.strictEqual(c.alarmWebhook, '');
  assert.deepStrictEqual(paths(S.validate(c)), []);
  for (const bad of ['hooks.example.com/x', 'ftp://example.com/x', 'http://', 'http://a b/', 'https://x/' + 'a'.repeat(500)])
    assert.ok(paths(S.validate(Object.assign(S.normalize(mock()), { alarmWebhook: bad }))).includes('alarmWebhook'), bad);
  const url = 'https://hooks.example.com/services/T000/B000/SECRETKEY';
  assert.deepStrictEqual(paths(S.validate(Object.assign(S.normalize(mock()), { alarmWebhook: url }))), []);
  assert.strictEqual(S.showVal(url, 'alarmWebhook'), 'https://hooks.example.com/…');
  assert.strictEqual(S.showVal('', 'alarmWebhook'), '(none)');
  // a conflict with another screen shows the start only too
  const cur = S.normalize(mock()), base = S.normalize(mock()), next = S.normalize(mock());
  cur.alarmWebhook = url; next.alarmWebhook = url + '2';
  const { conflicts } = S.mergeSettings(cur, base, next);
  assert.strictEqual(conflicts.length, 1);
  assert.ok(!JSON.stringify(conflicts).includes('SECRETKEY'));
});
