// The record report's pure parts (review 3.3): reading a HyperDeck clip list, telling one recording's clips from
// the rest on the drive, merging with the day's file, and the .csv. No file, device or network access.
'use strict';
const { pad } = require('./util');
const TC = require('./timecode');

const TC_RE = /^\d\d:\d\d:\d\d[:;.]\d\d$/;
// `clips get` answers "205 clips info:" with "clip count: N" and one line per clip, "<id>: <name> <start TC>
// <duration>". A name can have spaces in it, so the timecodes are read from the end of the line. null: not a
// clip list (an older deck that doesn't know the command answers 1xx).
function parseClips(r) {
  if (!r || r.code !== 205) return null;
  const clips = [];
  for (const [k, v] of r.list || []) {
    if (!/^\d+$/.test(k)) continue;
    const t = String(v).trim().split(/\s+/);
    let dur = '', start = '';
    if (t.length > 1 && TC_RE.test(t[t.length - 1])) dur = t.pop();
    if (t.length > 1 && TC_RE.test(t[t.length - 1])) start = t.pop();
    clips.push({ id: +k, name: t.join(' '), start, dur });
  }
  return clips.sort((a, b) => a.id - b.id);
}
const clipKey = c => `${c.name}|${c.start}`;
// this recording's clips: the ones on the drive now that weren't there before it started
const newClips = (beforeKeys, clips) => { const had = new Set(beforeKeys); return clips.filter(c => !had.has(clipKey(c))); };
// frames as a duration, HH:MM:SS:FF (a count of frames: no drop-frame numbering)
const tcFrames = tc => TC_RE.test(tc || '') ? TC.tcToFrames(tc.replace(/[;.]/, ':'), false) : null;
function durText(fr, nom) {
  if (fr == null) return '';
  const s = Math.floor(fr / nom);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(fr % nom)}`;
}
// count, names, the first clip's start, the last clip's end and the total duration (nom: frames a second)
function clipSummary(clips, nom = 30) {
  if (!clips || !clips.length) return { count: clips ? 0 : null, names: '', firstTc: '', lastEndTc: '', total: '' };
  const last = clips[clips.length - 1], lf = tcFrames(last.start), ld = tcFrames(last.dur);
  const durs = clips.map(c => tcFrames(c.dur));
  const df = /;/.test(last.start);
  return {
    count: clips.length, names: clips.map(c => c.name).join(' | '), firstTc: clips[0].start || '',
    lastEndTc: lf != null && ld != null ? TC.framesToTc(TC.tcToFrames(last.start, df) + ld, df) : '',
    total: durs.every(x => x != null) ? durText(durs.reduce((a, b) => a + b, 0), nom) : '',
  };
}
// the day's file and what this run of the monitor has: takes by id, drives by device and volume (this run's
// version wins: it's newer)
function mergeDay(old, takes, drives) {
  const byId = new Map(); for (const t of (old && old.takes) || []) byId.set(t.id, t); for (const t of takes) byId.set(t.id, t);
  const byDrive = new Map(); for (const l of (old && old.drives) || []) byDrive.set(`${l.device}|${l.volume}`, l); for (const l of drives) byDrive.set(`${l.device}|${l.volume}`, l);
  return {
    takes: [...byId.values()].sort((a, b) => a.startAt - b.startAt || String(a.name).localeCompare(String(b.name))),
    drives: [...byDrive.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.at - b.at),
  };
}

const when = ms => { if (!ms) return ''; const t = new Date(ms); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${t.toTimeString().slice(0, 8)}`; };
const hms = sec => sec == null ? '' : `${Math.floor(sec / 3600)}:${pad(Math.floor(sec / 60) % 60)}:${pad(Math.floor(sec) % 60)}`;
// a CSV cell: quoted when it needs to be, and never read as a formula by a spreadsheet (a name such as
// =CAM1 or -WIDE gets a ' in front)
const cell = v => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const COLS = ['Device', 'Type', 'Drive ID', 'Drive', 'Load', 'Clip name', 'Recorded from', 'Recorded to', 'Time recorded',
  'Start TC', 'End TC', 'Clips', 'Clip names', 'First clip TC', 'Last clip end TC', 'Clips duration', 'Room left at stop',
  'Alarms and warnings', 'Cuts with no ISO', 'Cuts counted on', 'TC check', 'Notes'];
const TYPE = { hyperdeck: 'HyperDeck', tascam: 'TASCAM', reaper: 'REAPER' };
function takeRow(t, nom) {
  const cs = clipSummary(t.clips, nom);
  const rec = t.idle ? 'not recording (on air)' : t.stopAt ? hms((t.stopAt - t.startAt) / 1000) + (t.startMin || t.stopLate ? ' (at least)' : '') : 'still recording';
  return [t.name, TYPE[t.type] || t.type, t.driveId, t.volume, t.load, t.prefix, when(t.startAt), t.idle ? when(t.stopAt) : t.stopAt ? when(t.stopAt) : '',
    rec, t.startTc, t.endTc, cs.count == null ? '' : cs.count, cs.names, cs.firstTc, cs.lastEndTc, cs.total,
    t.roomAtStop == null ? '' : hms(t.roomAtStop),
    (t.alarms || []).map(a => `${when(a.at).slice(11)} ${a.text}`).join(' | '),
    t.iso ? t.iso.gap : '', t.iso ? t.iso.count : '', (t.tc || []).map(a => `${when(a.at).slice(11)} ${a.text}`).join(' | '),
    [t.clipsNote, ...(t.notes || [])].filter(Boolean).join(' | ')];
}
// the .csv: one row per recording (and per stretch a deck was on air while not recording), for Excel: a BOM so
// it opens as UTF-8, CRLF line ends
const reportCsv = (takes, nom = 30) => '\ufeff' + [COLS, ...takes.map(t => takeRow(t, nom))].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';

module.exports = { parseClips, clipKey, newClips, clipSummary, mergeDay, reportCsv, takeRow, COLS, cell, when, hms };
