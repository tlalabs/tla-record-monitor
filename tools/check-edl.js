#!/usr/bin/env node
// Checks a show's EDL files: the .txt cut log and its .edl (one file, or _part01, _part02 ... parts).
//
//   node tools/check-edl.js edl                                  newest show in the edl folder
//   node tools/check-edl.js edl/WPT_2026-12-18_190000.txt        one show
//   node tools/check-edl.js edl --fps 25                         a 25 fps show (default 29.97)
//
// It checks the .txt numbering, the CMX 3600 layout (columns, event numbers, FCM), that source
// and record durations match, that every event starts where the one before it ends (across parts
// too), and that record and source timecode agree with the .txt log, including box (multi-camera)
// events, whose reel and ISO TC are the ones in the .txt's "-- BOX" line. Read-only: changes nothing.

'use strict';
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const fpsAt = args.indexOf('--fps');
const FPS = fpsAt >= 0 ? +args[fpsAt + 1] : 29.97;
const target = args.find((a, i) => !a.startsWith('--') && !(fpsAt >= 0 && i === fpsAt + 1)) || 'edl';
const NOM = Math.round(FPS);
const p = (n, w) => String(n).padStart(w, '0');
const die = msg => { console.error(msg); process.exit(2); };

const dayFrames = df => NOM * 86400 - (df ? (NOM / 15) * 1296 : 0);
function frames(tc, df) { // also takes 24:00:00:00 and up (an EDL carrying on past midnight)
  const [h, m, s, f] = tc.split(/[:;]/).map(Number), hh = h % 24;
  let fr = (hh * 3600 + m * 60 + s) * NOM + f;
  if (df) { const d = NOM / 15, tm = hh * 60 + m; fr -= d * (tm - Math.floor(tm / 10)); }
  return fr + Math.floor(h / 24) * dayFrames(df);
}

// ---------- which show ----------
let dir, base;
if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
  dir = target;
  const logs = fs.readdirSync(dir).filter(f => f.endsWith('.txt') && !f.includes('_recovered'))
    .map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
  if (!logs.length) die(`No .txt logs in ${dir}`);
  base = logs[0].f.slice(0, -4);
} else {
  dir = path.dirname(target);
  base = path.basename(target).replace(/\.(txt|edl)$/, '').replace(/_part\d+$/, '');
}
const problems = [];
const problem = msg => problems.push(msg);
console.log(`Show: ${base}  (${path.resolve(dir)})`);

// ---------- .txt log ----------
const txtPath = path.join(dir, base + '.txt');
const cuts = [];
let midnightMarks = 0, partMarks = 0, endTc = null, isoLines = 0, restarts = 0;
const lineMarks = { 'counted on': 0, held: 0, 'from PC clock': 0 }; // cuts whose line TC deck wasn't reporting
const boxes = new Map(); // cut number → ISO TC, from "-- BOX (cut 0012) ISO TC 01:00:00:10: …" lines
if (!fs.existsSync(txtPath)) problem(`no .txt log (${base}.txt)`);
else {
  for (const l of fs.readFileSync(txtPath, 'utf8').split(/\r?\n/)) {
    if (l.startsWith('-- MIDNIGHT')) midnightMarks++;
    if (l.startsWith('-- EDL PART')) partMarks++;
    const bx = l.match(/^-- BOX \(cut (\d+)\) ISO TC (\S+):/);
    if (bx) boxes.set(+bx[1], bx[2]);
    const c = l.split('\t');
    if (c[0] === 'END') endTc = c[2];
    const lm = /^\d+$/.test(c[0]) && (c[6] || '').match(/\[line TC (counted on|held|from PC clock): /);
    if (lm) lineMarks[lm[1]]++;
    if (c[0] === '-- ISO TC') isoLines++;
    if (c[0] === '-- RESTART') restarts++;
    if (/^\d+$/.test(c[0])) cuts.push({ n: +c[0], raw: c[0], lineTc: c[2], isoTc: c[3], input: c[4] && c[4].trim(), box: /^BOX: /.test(c[6] || ''), noIso: /^— no ISO —/.test(c[6] || ''),
      counted: /\(OFFLINE: TC counted on\)/.test(c[6] || ''), gapTag: /\((NOT RECORDING|OFFLINE|NO TIMECODE)\)/.test(c[6] || '') });
  }
  cuts.forEach((c, i) => { if (c.n !== i + 1) problem(`.txt: cut ${i + 1} is numbered ${c.n}`); });
  for (const [n, tc] of boxes) { if (cuts[n - 1]) Object.assign(cuts[n - 1], { isoTc: tc, box: true }); else problem(`.txt: a BOX line for cut ${n}, which isn't in the log`); }
  const nBox = cuts.filter(c => c.box).length;
  if (nBox) console.log(`.txt  ${nBox} cut${nBox === 1 ? '' : 's'} logged as a box (two or more cameras on air)${boxes.size ? `, ${boxes.size} of them by a BOX line` : ''}`);
  const nLine = Object.values(lineMarks).reduce((a, b) => a + b, 0);
  if (nLine) console.log(`.txt  ${nLine} cut${nLine === 1 ? '' : 's'} stamped while the line TC deck wasn't reporting (${Object.entries(lineMarks).filter(([, n]) => n).map(([k, n]) => `${k}: ${n}`).join(', ')}): see the "-- LINE TC" lines`);
  const nCount = cuts.filter(c => c.counted).length;
  if (nCount || isoLines) console.log(`.txt  ${nCount} cut${nCount === 1 ? '' : 's'} to an ISO deck counted on while it wasn't reporting, ${isoLines} "-- ISO TC" line${isoLines === 1 ? '' : 's'}: see them for whether each matched when it was back`);
  if (restarts) console.log(`.txt  ${restarts} "-- RESTART" line${restarts === 1 ? '' : 's'}: the monitor stopped while logging and this log carried on (or was closed) after it; see them for the time with nothing logged`);
  const v24 = cuts.length && cuts[0].raw.length < 4;
  console.log(`.txt  ${cuts.length} cuts, numbered ${cuts.length ? cuts[0].raw + '-' + cuts[cuts.length - 1].raw : '-'}${v24 ? ' (3-digit numbers: a v2.4 log)' : ''}, END line: ${endTc ? 'yes' : 'NO (still logging, or the server stopped without closing it)'}`);
}

// ---------- .edl file(s) ----------
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const partRe = new RegExp(`^${esc(base)}_part(\\d+)\\.edl$`);
const names = fs.readdirSync(dir);
const parts = names.filter(f => partRe.test(f)).sort((a, b) => +a.match(partRe)[1] - +b.match(partRe)[1]);
const single = names.includes(base + '.edl') ? [base + '.edl'] : [];
if (parts.length && single.length) problem(`both ${base}.edl and _part files exist`);
const split = parts.length > 0;
const files = split ? parts : single;
if (!files.length) die(`No .edl for ${base}`);

const TC = '(\\d{2,}[:;]\\d\\d[:;]\\d\\d[:;]\\d\\d)';
const EV = new RegExp(`^(\\d{3,}) +(\\S{1,8}) +V +C +${TC} ${TC} ${TC} ${TC}$`);
const events = [];
let df = null;
files.forEach((name, fi) => {
  const lines = fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/);
  if (!/^TITLE: \S/.test(lines[0])) problem(`${name}: first line isn't TITLE:`);
  const fcm = (lines[1] || '').match(/^FCM: (DROP FRAME|NON-DROP FRAME)$/);
  if (!fcm) problem(`${name}: second line isn't FCM: DROP FRAME / NON-DROP FRAME`);
  const fdf = !!fcm && fcm[1] === 'DROP FRAME';
  if (df != null && fdf !== df) problem(`${name}: FCM differs from the first file`);
  df ??= fdf;
  const mine = [];
  for (let i = 2; i < lines.length; i++) {
    const l = lines[i];
    if (!l || l.startsWith('* ')) continue;
    const m = l.match(EV);
    if (!m) { problem(`${name} line ${i + 1}: not a CMX event line: "${l}"`); continue; }
    const num = +m[1];
    // CMX 3600 columns: reel at 6, V at 15, C at 21, timecodes at 30, 42, 54 and 66
    const field = num < 1000 ? p(num, 3) + '  ' : p(num, 4) + ' ';
    if (num < 10000 && (l.slice(0, 5) !== field || l.slice(5, 13) !== m[2].padEnd(8) || l[14] !== 'V' || l[20] !== 'C' ||
        l.substr(29, 11) !== m[3] || l.substr(41, 11) !== m[4] || l.substr(53, 11) !== m[5] || l.substr(65, 11) !== m[6])) problem(`${name} line ${i + 1}: columns out of place: "${l}"`);
    if (!(lines[i + 1] || '').startsWith('* FROM CLIP NAME:')) problem(`${name} line ${i + 2}: no FROM CLIP NAME`);
    const comment = (lines[i + 2] || '').startsWith('* COMMENT:') ? lines[i + 2] : '';
    if (!comment) problem(`${name} line ${i + 3}: no COMMENT`);
    let box = false;
    for (let j = i + 2; (lines[j] || '').startsWith('* '); j++) if (/^\* COMMENT: (CUT \d+: )?BOX: /.test(lines[j])) box = true;
    const e = {
      name, line: i + 1, num, reel: m[2], text: l, global: split ? fi * 999 + num : num, box,
      srcIn: frames(m[3], fdf), srcOut: frames(m[4], fdf), recIn: frames(m[5], fdf), recOut: frames(m[6], fdf), recInTc: m[5], recOutTc: m[6],
    };
    if (split) {
      if (num > 999) problem(`${name} line ${i + 1}: event ${num} in a 999-event part`);
      const cut = (comment.match(/^\* COMMENT: CUT (\d+):/) || [])[1];
      if (+cut !== e.global) problem(`${name} line ${i + 1}: comment says CUT ${cut}, expected ${e.global}`);
    }
    if (mine.length && num <= mine[mine.length - 1].num) problem(`${name} line ${i + 1}: event ${num} after ${mine[mine.length - 1].num}`);
    mine.push(e);
  }
  if (split && fi < files.length - 1 && mine.length && mine[mine.length - 1].global !== (fi + 1) * 999) problem(`${name}: part doesn't end at cut ${(fi + 1) * 999}`);
  console.log(`.edl  ${name}: ${mine.length} events${mine.length ? `, ${p(mine[0].num, 3)}-${p(mine[mine.length - 1].num, mine[mine.length - 1].num < 1000 ? 3 : 4)}` : ''}, ${fdf ? 'DROP FRAME' : 'NON-DROP FRAME'}`);
  events.push(...mine);
});

// ---------- timeline ----------
for (let i = 0; i < events.length; i++) {
  const e = events[i], prev = events[i - 1], where = `${e.name} line ${e.line}`;
  if (e.recOut - e.recIn < 1) problem(`${where}: no duration`);
  if (e.srcOut - e.srcIn !== e.recOut - e.recIn) problem(`${where}: source and record durations differ`);
  if (prev && e.recIn !== prev.recOut) problem(`${where}: starts at ${e.recInTc} but the event before ends at ${prev.recOutTc}`);
  if (prev && e.global <= prev.global) problem(`${where}: cut ${e.global} comes after cut ${prev.global}`);
  if (e.global > cuts.length && cuts.length) problem(`${where}: cut ${e.global} isn't in the .txt (${cuts.length} cuts)`);
}
const first = events[0], last = events[events.length - 1];
const pastMidnight = events.findIndex(e => +e.recInTc.slice(0, 2) >= 24 || +e.recOutTc.slice(0, 2) >= 24);
if (!events.length) {
  console.log('Record TC: the .edl has no events');
  if (cuts.length > 1) problem(`the .txt has ${cuts.length} cuts but the .edl has no events: did line timecode move? (a line TC deck that isn't rolling gives every cut the same timecode)`);
} else console.log(`Record TC ${first.recInTc} -> ${last.recOutTc}, ${problems.some(x => x.includes('starts at')) ? 'NOT continuous' : 'every event starts where the one before ends'}`);
if (pastMidnight >= 0) console.log(`  passes midnight at cut ${events[pastMidnight].global}: record TC carries on as 24:00:00:00 and up`);

// ---------- against the .txt ----------
if (cuts.length && events.length) {
  // line TC on one timeline, counted on past midnight, as the server does
  const DAY = dayFrames(df), abs = [];
  let days = 0;
  for (const c of cuts) {
    const prev = abs[abs.length - 1];
    let a = frames(c.lineTc, df) + days * DAY;
    if (prev != null && a < prev - DAY / 2) { days++; a += DAY; }
    if (prev != null && a < prev && prev - a <= NOM) a = prev;
    abs.push(a);
  }
  if (days !== midnightMarks) problem(`.txt crosses midnight ${days} time(s) but has ${midnightMarks} MIDNIGHT line(s)`);
  if (split && partMarks !== files.length - 1) problem(`.txt has ${partMarks} EDL PART line(s), expected ${files.length - 1}`);
  const offset = first.recIn - abs[first.global - 1];
  let iso = 0, ax = 0, noSrc = 0, gap = 0;
  for (const e of events) {
    const c = cuts[e.global - 1];
    if (!c) continue;
    if (e.recIn - abs[e.global - 1] !== offset) problem(`${e.name} line ${e.line}: record TC ${e.recInTc} doesn't match the .txt line TC ${c.lineTc} for cut ${c.n}`);
    if (!!c.box !== e.box && c.isoTc !== '--:--:--:--') problem(`${e.name} line ${e.line}: cut ${c.n} is ${c.box ? '' : 'not '}a box in the .txt, but ${e.box ? 'is' : "isn't"} in the .edl`);
    if (c.isoTc && c.isoTc !== '--:--:--:--') {
      iso++;
      if (e.reel === 'AX') problem(`${e.name} line ${e.line}: AX, but the .txt has an ISO deck for cut ${c.n}`);
      if (e.srcIn % DAY !== frames(c.isoTc, df)) problem(`${e.name} line ${e.line}: source TC doesn't match the .txt ISO TC ${c.isoTc} for cut ${c.n}`);
    } else if (c.noIso === false && c.isoTc === '--:--:--:--' && e.reel === 'AX') {
      // since item 6: its decks were all stopped or not reporting, so a gap (AX) naming them
      gap++;
      if (!c.gapTag || e.srcIn !== e.recIn) problem(`${e.name} line ${e.line}: cut ${c.n} is a gap (AX), so the .txt should mark its decks NOT RECORDING / OFFLINE, with source = record TC`);
    } else if (c.noIso === false && c.isoTc === '--:--:--:--') {
      // a log from before item 6: an ISO deck that wasn't reporting timecode got its reel, with source = record TC
      noSrc++;
      if (e.srcIn !== e.recIn) problem(`${e.name} line ${e.line}: cut ${c.n}'s ISO deck had no timecode, so it should be its reel with source = record TC`);
    } else {
      ax++;
      if (e.reel !== 'AX' || e.srcIn !== e.recIn) problem(`${e.name} line ${e.line}: cut ${c.n} has no ISO deck, so it should be AX with source = record TC`);
    }
  }
  if (endTc) {
    let a = frames(endTc, df) + days * DAY;
    if (a < abs[abs.length - 1] - DAY / 2) a += DAY;
    if (a < abs[abs.length - 1] && abs[abs.length - 1] - a <= NOM) a = abs[abs.length - 1];
    if (last.recOut - a !== offset) problem(`last event ends at ${last.recOutTc}, but the .txt END line says ${endTc}`);
  }
  console.log(offset === 0 ? 'Record TC = line TC from the .txt (clock timecode)'
    : `Record TC starts at ${first.recInTc}; line TC from the .txt is ${offset > 0 ? 'behind' : 'ahead'} by a fixed ${Math.abs(offset)} frames throughout`);
  console.log(`Source TC matches the .txt ISO TC on all ${iso} ISO events (${events.filter(e => e.box).length} of them boxes); ${ax} AX events (no ISO deck)`);
  if (gap) console.log(`  ${gap} gap event${gap === 1 ? '' : 's'} (AX) where the camera's decks weren't recording or reporting (named in the .edl clip name)`);
  if (noSrc) console.log(`  ${noSrc} event${noSrc === 1 ? '' : 's'} on an ISO deck that wasn't reporting timecode at the cut: source TC there is the record TC (a log from before v3's item 6: check those by eye)`);
  const left = cuts.length - events.length;
  console.log(`Cuts left out of the .edl (cut away again within one frame): ${left}${left < 0 ? ' (MORE events than cuts!)' : ''}`);
  if (left < 0) problem('more .edl events than .txt cuts');
}

if (problems.length) {
  console.log(`\nRESULT: ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  for (const x of problems.slice(0, 30)) console.log('  ' + x);
  if (problems.length > 30) console.log(`  ... and ${problems.length - 30} more`);
  process.exit(1);
}
console.log('\nRESULT: all checks passed');
