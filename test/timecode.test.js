// npm test: the timecode math (lib/timecode.js), non-drop and drop frame, and past midnight
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const T = require('../lib/timecode');

test('29.97 non-drop: frames and back', () => {
  T.setNom(30);
  assert.strictEqual(T.tcToFrames('00:00:01:00', false), 30);
  assert.strictEqual(T.tcToFrames('01:00:00:00', false), 108000);
  for (const tc of ['00:00:00:00', '00:59:59:29', '10:00:00:00', '23:59:59:29']) assert.strictEqual(T.framesToTc(T.tcToFrames(tc, false), false), tc);
});

test('29.97 drop frame: the dropped numbers and the ten-minute rule', () => {
  T.setNom(30);
  assert.strictEqual(T.tcToFrames('00:01:00;02', true), 1800); // ;00 and ;01 don't exist at minute 1
  assert.strictEqual(T.framesToTc(1800, true), '00:01:00;02');
  assert.strictEqual(T.framesToTc(1799, true), '00:00:59;29');
  assert.strictEqual(T.tcToFrames('00:10:00;00', true), 17982); // every tenth minute keeps its numbers
  assert.strictEqual(T.framesToTc(17982, true), '00:10:00;00');
  assert.strictEqual(T.tcToFrames('01:00:00;00', true), 107892);
  for (let f = 0; f < 20000; f += 7) assert.strictEqual(T.tcToFrames(T.framesToTc(f, true), true), f);
});

test('a day of frames, and midnight', () => {
  T.setNom(30);
  assert.strictEqual(T.dayFrames(false), 2592000);
  assert.strictEqual(T.dayFrames(true), 2589408);
  assert.strictEqual(T.framesToTc(T.dayFrames(true) - 1, true), '23:59:59;29');
  assert.strictEqual(T.framesToTc(T.dayFrames(false), false), '00:00:00:00'); // wraps
  assert.strictEqual(T.framesToTc(-1, false), '23:59:59:29'); // and backwards
  // the EDL's record timecode carries on past midnight instead
  assert.strictEqual(T.framesToTcLong(T.dayFrames(false), false), '24:00:00:00');
  assert.strictEqual(T.framesToTcLong(T.dayFrames(true) + 1800, true), '24:01:00;02');
  assert.strictEqual(T.framesToTcLong(T.tcToFrames('23:59:59:29', false) + 1, false), '24:00:00:00');
});

test('25 fps and 59.94 drop frame', () => {
  T.setNom(25);
  assert.strictEqual(T.tcToFrames('01:00:00:00', false), 90000);
  assert.strictEqual(T.framesToTc(90024, false), '01:00:00:24');
  T.setNom(60);
  assert.strictEqual(T.tcToFrames('00:01:00;04', true), 3600); // 4 numbers dropped a minute at 59.94
  assert.strictEqual(T.framesToTc(3600, true), '00:01:00;04');
  T.setNom(30);
});

test('seconds as timecode (REAPER)', () => {
  assert.strictEqual(T.secToTc(3661.5, 30), '01:01:01:15');
  assert.strictEqual(T.secToTc(0, 25), '00:00:00:00');
});
