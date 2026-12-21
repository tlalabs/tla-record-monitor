// review 3.3: the record report's pure parts (lib/report.js)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/report');

const reply = lines => ({ code: 205, list: lines.map(l => { const k = l.indexOf(':'); return [l.slice(0, k), l.slice(k + 1).trim()]; }) });

test('a clip list: names with spaces, read from the end of the line', () => {
  const c = R.parseClips(reply(['clip count: 3', '1: CAM 1 WIDE_0001 10:00:00:00 00:01:00:00', '2: CAM_0002 10:01:00:00 00:00:30:15', '3: Odd 00:00:10:00']));
  assert.deepStrictEqual(c.map(x => [x.id, x.name, x.start, x.dur]), [[1, 'CAM 1 WIDE_0001', '10:00:00:00', '00:01:00:00'], [2, 'CAM_0002', '10:01:00:00', '00:00:30:15'], [3, 'Odd', '', '00:00:10:00']]);
  assert.strictEqual(R.parseClips({ code: 100, list: [] }), null, 'a deck that refuses the command');
  assert.deepStrictEqual(R.parseClips(reply(['clip count: 0'])), [], 'an empty drive');
});

test("this recording's clips: the ones that weren't on the drive before", () => {
  const before = [{ name: 'A_0001', start: '10:00:00:00' }, { name: 'A_0002', start: '10:05:00:00' }].map(R.clipKey);
  const now = [{ name: 'A_0001', start: '10:00:00:00' }, { name: 'A_0002', start: '10:05:00:00' }, { name: 'A_0003', start: '10:09:00:00' }];
  assert.deepStrictEqual(R.newClips(before, now).map(c => c.name), ['A_0003']);
  // a drive formatted and reused: a clip with the same name but another start is new
  assert.deepStrictEqual(R.newClips(before, [{ name: 'A_0001', start: '11:00:00:00' }]).map(c => c.name), ['A_0001']);
});

test('the clip summary: first start, last end, total duration', () => {
  const s = R.clipSummary([{ name: 'X_1', start: '10:00:00:00', dur: '00:01:00:00' }, { name: 'X_2', start: '10:02:00:00', dur: '00:00:30:15' }], 30);
  assert.deepStrictEqual(s, { count: 2, names: 'X_1 | X_2', firstTc: '10:00:00:00', lastEndTc: '10:02:30:15', total: '00:01:30:15' });
  assert.strictEqual(R.clipSummary(null).count, null);
  assert.strictEqual(R.clipSummary([]).count, 0);
});

test("the day's file: this run's rows replace the file's, others are kept, in time order", () => {
  const old = { takes: [{ id: 'a@1', startAt: 1, name: 'HD 01', stopAt: null }, { id: 'b@2', startAt: 2, name: 'HD 02', stopAt: 5 }], drives: [{ device: 'a', volume: 'V1', name: 'HD 01', at: 1, clips: [] }] };
  const m = R.mergeDay(old, [{ id: 'a@1', startAt: 1, name: 'HD 01', stopAt: 9 }, { id: 'c@0', startAt: 0, name: 'HD 03' }], [{ device: 'a', volume: 'V1', name: 'HD 01', at: 3, clips: [{}] }]);
  assert.deepStrictEqual(m.takes.map(t => [t.id, t.stopAt]), [['c@0', undefined], ['a@1', 9], ['b@2', 5]]);
  assert.strictEqual(m.drives.length, 1); assert.strictEqual(m.drives[0].at, 3);
});

test('the .csv: quoted where it must be, never a formula, a BOM and CRLF', () => {
  assert.strictEqual(R.cell('a,b'), '"a,b"');
  assert.strictEqual(R.cell('say "hi"'), '"say ""hi"""');
  assert.strictEqual(R.cell('=SUM(A1)'), "'=SUM(A1)");
  assert.strictEqual(R.cell('-WIDE'), "'-WIDE");
  const t = { name: 'HD 01', type: 'hyperdeck', driveId: '01', volume: 'DCK01_LOAD2', load: 2, prefix: 'SHOW_CAM1', startAt: new Date(2026, 11, 20, 19, 0, 0).getTime(), stopAt: new Date(2026, 11, 20, 21, 30, 5).getTime(),
    startTc: '19:00:00:00', endTc: '21:30:05:00', roomAtStop: 3600, clips: [{ name: 'SHOW_CAM1_0001', start: '19:00:00:00', dur: '02:30:05:00' }], clipsNote: '', alarms: [{ at: new Date(2026, 11, 20, 20, 0, 0).getTime(), text: 'WARNING, MEDIA LOW' }], iso: { gap: 2, count: 1 }, tc: [], notes: [] };
  const csv = R.reportCsv([t], 30);
  assert.ok(csv.startsWith('\ufeffDevice,Type,'));
  const row = csv.split('\r\n')[1].split(',');
  assert.deepStrictEqual(row.slice(0, 12), ['HD 01', 'HyperDeck', '01', 'DCK01_LOAD2', '2', 'SHOW_CAM1', '2026-12-20 19:00:00', '2026-12-20 21:30:05', '2:30:05', '19:00:00:00', '21:30:05:00', '1']);
  assert.strictEqual(row[16], '1:00:00', 'room left at stop');
  assert.ok(csv.includes('"20:00:00 WARNING, MEDIA LOW"'));
  assert.ok(csv.endsWith('\r\n'));
});
