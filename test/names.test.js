// npm test: clip names, drive (volume) names and addresses (lib/names.js)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const N = require('../lib/names');
const DRIVES = { exfat: 'DCK{drive}_LOAD{load}', hfs: 'Deck{drive}_Load{load}' };

test('file-safe names', () => {
  assert.strictEqual(N.safeName('WPT Main Event #3!'), 'WPT_Main_Event_3');
  assert.strictEqual(N.safeName('  _x_  '), 'x');
  assert.strictEqual(N.safeName(''), '');
});

test('clip names are refused, never cut short', () => {
  assert.strictEqual(N.clipName('MAIN EVENT CAM 1', 'hyperdeck'), 'MAIN_EVENT_CAM_1');
  assert.strictEqual(N.clipName('A'.repeat(31), 'tascam'), 'A'.repeat(31));
  assert.throws(() => N.clipName('A'.repeat(32), 'tascam'), /32 characters.*up to 31/);
  assert.throws(() => N.clipName('B'.repeat(65), 'hyperdeck'), /65 characters.*up to 64/);
  assert.throws(() => N.clipName('!!!', 'hyperdeck'), /empty name/);
});

test('volume names: the filesystem limits', () => {
  assert.strictEqual(N.nameProblem('DCK01_LOAD2', 'exFAT'), '');
  assert.match(N.nameProblem('DCK01_LOAD10', 'exFAT'), /12 characters; exFAT allows 11/);
  assert.strictEqual(N.nameProblem('Deck01_Load2_ABCDEFGHIJKLMN', 'HFS+'), ''); // 27
  assert.match(N.nameProblem('DCK 01', 'exFAT'), /characters a volume name can't use/);
  assert.strictEqual(N.nameProblem('', 'exFAT'), 'no name');
});

test('templates: filled in, and the load read back from a name', () => {
  assert.strictEqual(N.fillDrive(DRIVES.exfat, { drive: '07', load: 3 }), 'DCK07_LOAD3');
  assert.deepStrictEqual(N.tplTokens('D{drive}_L{load}_{slot}'), ['drive', 'load', 'slot']);
  assert.strictEqual(N.loadOf('DCK07_LOAD3', DRIVES), 3);
  assert.strictEqual(N.loadOf('dck07_load3', DRIVES), 3); // any case
  assert.strictEqual(N.loadOf('Deck12_Load9', DRIVES), 9);
  assert.strictEqual(N.loadOf('Untitled', DRIVES), null);
  assert.strictEqual(N.loadOf('', DRIVES), null);
  assert.strictEqual(N.loadOf('X_L4_USB', { exfat: 'X_L{load}_{slot}', hfs: 'none' }), 4);
  assert.strictEqual(N.tplPattern('DCK{drive}'), null); // no {load}: nothing to read back
});

test('addresses', () => {
  for (const h of ['192.168.10.101', '10.0.0.1', 'hyperdeck-01', 'deck1.show.local']) assert.ok(N.validHost(h), h);
  for (const h of ['192.168.10.1011', '256.1.1.1', '192.168.1', '', 'bad host', '-x']) assert.ok(!N.validHost(h), h);
});
