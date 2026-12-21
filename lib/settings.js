// the settings model: defaults, normalize / serialize (the config.json layout), validate, the labels, and the
// three-way merge a save uses (review 6.2: moved out of server.js unchanged). Nothing here reads or writes a
// file or touches a device.
'use strict';
const { pad, clone, isObj } = require('./util');
const { safeName, FS_LIMIT, FS_KEY, DRIVE_TOKENS, VOL_RE, ymd, tplTokens, fillDrive, validHost } = require('./names');
// ---------- settings: defaults, checks, and the config.json layout ----------
// config.json holds the whole show setup, including each device's name, source label and switcher source.
// runtime-state.json holds operating state: armed, bypass, clip names, line TC deck and offset.
const DEFAULTS = {
  title: 'RECORD MONITOR', showName: '', day: '', nameTemplate: '{show}_{deck}', theme: '', httpPort: 3000, pollMs: 250, slowPollMs: 5000, timeoutMs: 4000,
  startArmed: true, allowFormat: true, pinForStop: false, alarmWebhook: '',
  warnings: { lowRemainingMinutes: 30, criticalRemainingMinutes: 10, staleTimecodeSeconds: 3, tcCheck: true, codecCheck: true, noInput: true, videoCheck: true },
  switcher: { type: 'vmix', transitionAt: 'start' },
  vmix: { host: '', port: 8099 },
  tsl: { port: 40001, version: 'auto', tally31: 1, side: 'any', color: 'red', from: '', longestDissolve: 5 },
  atem: { host: '', port: 9910, me: 1, reentry: true, superSource: true, keyComments: false },
  edl: { fps: 29.97, dropFrame: null, folder: 'edl', splitAt999: false, recordStart: null },
  drives: { exfat: 'DCK{drive}_LOAD{load}', hfs: 'Deck{drive}_Load{load}', loads: 9 }, // loads: the sets of drives the show carries (review 4.2)
  // the HyperDecks' house settings (review 3.2): '' = the same as most decks, 'off' = not checked (not for the
  // codec: Alarms → Codec check), or the value every deck should report
  house: { codec: '', videoInput: '', audioInput: '', audioChannels: '', tcInput: '' },
};
// the HyperDeck `configuration` fields checked against the house setting (review 3.2): [key, protocol
// field, tile tag, label, the values the protocol lists (a deck may report others)]
const DECK_SETUP = [
  ['videoInput', 'video input', 'VIDEO IN', 'Video input', ['SDI', 'HDMI', 'component', 'composite', 'optical']],
  ['audioInput', 'audio input', 'AUDIO IN', 'Audio input', ['embedded', 'XLR', 'RCA']],
  ['audioChannels', 'audio input channels', 'AUDIO CH', 'Audio channels', ['2', '4', '8', '16']],
  ['tcInput', 'timecode input', 'TC IN', 'Timecode input', ['external', 'embedded', 'preset', 'clip', 'internal']],
];
const DEVICE_TYPES = {
  hyperdeck: { label: 'HyperDeck', port: 9993, group: 'Video', fields: {} },
  tascam: { label: 'TASCAM DA-6400', port: 23, group: 'Audio', fields: { password: 'DA-6400' } },
  reaper: { label: 'REAPER', port: 8080, group: 'Audio', fields: { username: '', password: '', recordPath: '', channels: 64, sampleRate: 48000, bitDepth: 24, fps: 30 } },
};
// the switchers the EDL can follow, and the device field that maps a deck to each one's sources
const SW_TYPES = { none: 'None', vmix: 'vMix', tsl: 'TSL', atem: 'ATEM' };
const SRC_FIELD = { vmix: 'vmixInput', tsl: 'tslSource', atem: 'atemInput' };
const SRC_WORD = { vmix: 'vMix input', tsl: 'TSL source', atem: 'ATEM input' };
const SRC_RANGE = { vmixInput: [1, 1000], tslSource: [0, 65534], atemInput: [1, 65535] };
const TSL_SIDES = ['any', 'left', 'text', 'right'], TSL_COLORS = { red: 1, green: 2, amber: 3 };
const FPS_LIST = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
const SAMPLE_RATES = [44100, 48000, 88200, 96000, 176400, 192000];
const TC_RE = /^\d\d[:;]\d\d[:;]\d\d[:;]\d\d$/;
const NUMERIC = ['httpPort', 'pollMs', 'slowPollMs', 'timeoutMs'];
const numify = v => typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : v;

// fills in anything missing; keeps keys it doesn't know, so nothing hand-added to config.json is lost
function normalize(raw) {
  const c = isObj(raw) ? clone(raw) : {};
  delete c.configVersion;
  for (const k of Object.keys(DEFAULTS)) if (!isObj(DEFAULTS[k]) && c[k] === undefined) c[k] = DEFAULTS[k];
  for (const k of NUMERIC) c[k] = numify(c[k]);
  // a config from before the switcher setting: vMix if it has a vMix address (or nothing yet: a fresh install starts on vMix)
  if (!isObj(c.switcher)) c.switcher = { type: (isObj(c.vmix) && c.vmix.host) || !(Array.isArray(c.devices) && c.devices.length) ? 'vmix' : 'none' };
  for (const k of ['warnings', 'switcher', 'vmix', 'tsl', 'atem', 'edl', 'drives', 'house']) c[k] = Object.assign({}, DEFAULTS[k], isObj(c[k]) ? c[k] : {});
  for (const k of ['port', 'tally31', 'longestDissolve']) c.tsl[k] = numify(c.tsl[k]);
  if (c.tsl.from == null) c.tsl.from = '';
  for (const k of ['port', 'me']) c.atem[k] = numify(c.atem[k]);
  if (c.atem.host == null) c.atem.host = '';
  for (const k of Object.keys(c.warnings)) c.warnings[k] = numify(c.warnings[k]);
  c.vmix.port = numify(c.vmix.port); if (c.vmix.host == null) c.vmix.host = '';
  c.edl.fps = numify(c.edl.fps);
  if (c.edl.recordStart === '') c.edl.recordStart = null;
  c.devices = (Array.isArray(c.devices) ? c.devices : []).filter(isObj).map(d => {
    const t = DEVICE_TYPES[d.type] || { port: '', group: '', fields: {} };
    const o = Object.assign({ id: '', name: '', type: d.type, host: '', port: t.port, group: t.group }, clone(t.fields), d);
    for (const k of ['port', 'channels', 'sampleRate', 'bitDepth', 'fps', ...Object.values(SRC_FIELD)]) if (k in o) o[k] = numify(o[k]);
    if (o.label == null) o.label = '';
    if (!o.vmixInput) o.vmixInput = null;
    for (const f of Object.values(SRC_FIELD)) if (o[f] === undefined || o[f] === '') o[f] = null; // a TSL source can be 0
    return o;
  });
  fillDriveIds(c.devices);
  return c;
}
// Each HyperDeck has a drive ID for its drive names (DCK01_LOAD2), separate from its display name, so a
// renamed or reordered deck keeps its drive names. A missing one comes from the number in the device ID
// (hd01 → 01), or else the next free number.
function fillDriveIds(devs) {
  const hds = devs.filter(d => d.type === 'hyperdeck');
  for (const d of hds) if (typeof d.driveId === 'number' && Number.isInteger(d.driveId) && d.driveId >= 0) d.driveId = pad(d.driveId);
  const used = new Set(hds.map(d => typeof d.driveId === 'string' ? d.driveId.trim().toLowerCase() : '').filter(Boolean));
  for (const d of hds) {
    if (typeof d.driveId === 'string' && d.driveId.trim()) { d.driveId = d.driveId.trim(); continue; }
    const m = String(d.id).match(/(\d+)(?!.*\d)/);
    let id = m ? pad(m[1]) : '';
    if (!id || used.has(id.toLowerCase())) { let n = 1; while (used.has(pad(n))) n++; id = pad(n); }
    d.driveId = id; used.add(id.toLowerCase());
  }
  for (const d of devs) if (d.type !== 'hyperdeck') delete d.driveId;
}
// the config.json layout: known settings first, in a fixed order, then anything else that was in the file
function serialize(c) {
  const out = { configVersion: 3 };
  for (const k of ['title', 'showName', 'day', 'nameTemplate', 'theme', 'httpPort', 'pollMs', 'slowPollMs', 'timeoutMs', 'startArmed', 'allowFormat', 'pinForStop', 'alarmWebhook', 'pin', 'warnings', 'switcher', 'vmix', 'tsl', 'atem', 'edl', 'drives', 'house'])
    if (c[k] !== undefined) out[k] = c[k];
  for (const k of Object.keys(c)) if (!(k in out) && k !== 'devices') out[k] = c[k];
  out.devices = (c.devices || []).map(d => {
    const o = {};
    const src = Object.values(SRC_FIELD);
    for (const k of ['id', 'name', 'type', 'host', 'port', 'group', 'driveId', 'label', ...src]) if (d[k] !== undefined && d[k] !== null && !(k === 'label' && d[k] === '')) o[k] = d[k];
    for (const k of Object.keys(d)) if (!(k in o) && !['label', ...src].includes(k)) o[k] = d[k];
    return o;
  });
  return out;
}
const clientView = c => { const v = clone(c); delete v.pin; return v; };

function validate(c) {
  const errs = [], bad = (p, msg) => errs.push({ path: p, msg });
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  const num = (v, lo, hi) => typeof v === 'number' && isFinite(v) && v >= lo && v <= hi;
  const str = (v, max) => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f]/.test(v);
  if (!str(c.title, 60)) bad(['title'], 'Title: up to 60 characters');
  if (!str(c.showName, 40)) bad(['showName'], 'Show name: up to 40 characters');
  // review 4.3: the record day (D03), and the clip name template the Name clips and New day dialogs fill in
  if (!str(c.day, 12)) bad(['day'], 'Day: up to 12 characters');
  if (!str(c.nameTemplate, 120)) bad(['nameTemplate'], 'Clip name template: up to 120 characters');
  // review 8.2: a theme's name is its file in public/assets/themes ('' = the standard look). A missing file isn't
  // an error here: the pages just keep the standard look, and Settings says the file is missing.
  if (typeof c.theme !== 'string' || !/^([a-z0-9][a-z0-9_-]{0,39})?$/i.test(c.theme)) bad(['theme'], 'Theme: a theme name (letters, numbers, _ and -), or none');
  if (!int(c.httpPort, 1, 65535)) bad(['httpPort'], 'HTTP port: a number from 1 to 65535');
  if (!int(c.pollMs, 100, 5000)) bad(['pollMs'], 'Poll interval: 100 to 5000 ms');
  if (!int(c.slowPollMs, 1000, 60000)) bad(['slowPollMs'], 'Slow poll: 1000 to 60000 ms');
  if (!int(c.timeoutMs, 1000, 60000)) bad(['timeoutMs'], 'Timeout: 1000 to 60000 ms');
  if (typeof c.startArmed !== 'boolean') bad(['startArmed'], 'Start armed: on or off');
  if (typeof c.allowFormat !== 'boolean') bad(['allowFormat'], 'Allow format: on or off');
  if (typeof c.pinForStop !== 'boolean') bad(['pinForStop'], 'PIN for Stop: on or off');
  // review 3.5: empty (off), or a web address the alarm posts go to
  if (typeof c.alarmWebhook !== 'string' || (c.alarmWebhook && !hookOk(c.alarmWebhook))) bad(['alarmWebhook'], 'Alarm webhook: a web address starting http:// or https:// (up to 500 characters), or empty for none');
  const w = c.warnings;
  const lowOk = num(w.lowRemainingMinutes, 0, 1440);
  if (!lowOk) bad(['warnings', 'lowRemainingMinutes'], 'Low media: 0 to 1440 minutes');
  if (!num(w.criticalRemainingMinutes, 0, 1440)) bad(['warnings', 'criticalRemainingMinutes'], 'Critical media: 0 to 1440 minutes');
  else if (lowOk && w.criticalRemainingMinutes > w.lowRemainingMinutes) bad(['warnings', 'criticalRemainingMinutes'], 'Critical media must be no more than low media');
  if (!num(w.staleTimecodeSeconds, 1, 60)) bad(['warnings', 'staleTimecodeSeconds'], 'Timecode stalled: 1 to 60 seconds');
  if (typeof w.tcCheck !== 'boolean') bad(['warnings', 'tcCheck'], 'Timecode check: on or off');
  if (typeof w.codecCheck !== 'boolean') bad(['warnings', 'codecCheck'], 'Codec check: on or off');
  if (typeof w.noInput !== 'boolean') bad(['warnings', 'noInput'], 'No video input: on or off');
  if (typeof w.videoCheck !== 'boolean') bad(['warnings', 'videoCheck'], 'Video format check: on or off');
  const houseOk = v => typeof v === 'string' && v.length <= 40 && /^[A-Za-z0-9._ -]*$/.test(v);
  if (!houseOk(c.house.codec) || c.house.codec === 'off') bad(['house', 'codec'], 'House codec: one of the codecs, or the same as most decks');
  for (const [k, , , label] of DECK_SETUP) if (!houseOk(c.house[k])) bad(['house', k], `House ${label.toLowerCase()}: a value a deck reports (letters, numbers, . _ -), "off", or blank`);
  if (!SW_TYPES[c.switcher.type]) bad(['switcher', 'type'], `Switcher: one of ${Object.values(SW_TYPES).join(', ')}`);
  if (!['start', 'end'].includes(c.switcher.transitionAt)) bad(['switcher', 'transitionAt'], 'Log a mix: at the start or at the end');
  const ts = c.tsl;
  if (!int(ts.port, 1, 65535)) bad(['tsl', 'port'], 'TSL port: 1 to 65535');
  else if (c.switcher.type === 'tsl' && ts.port === c.httpPort) bad(['tsl', 'port'], `TSL port: ${ts.port} is the monitor's HTTP port; use another (TSL is often 40001)`);
  if (!['auto', '3.1', '5.0'].includes(ts.version)) bad(['tsl', 'version'], 'TSL version: auto, 3.1 or 5.0');
  if (!int(ts.tally31, 1, 4)) bad(['tsl', 'tally31'], 'TSL 3.1 program tally: 1 to 4');
  if (!TSL_SIDES.includes(ts.side)) bad(['tsl', 'side'], 'TSL 5.0 tally: any, left, text or right');
  if (!TSL_COLORS[ts.color]) bad(['tsl', 'color'], 'TSL 5.0 program colour: red, green or amber');
  if (typeof ts.from !== 'string' || ts.from.split(',').map(x => x.trim()).filter(Boolean).some(h => !validHost(h))) bad(['tsl', 'from'], 'Only from: IP addresses separated by commas, or empty for any');
  if (!num(ts.longestDissolve, 0.5, 30)) bad(['tsl', 'longestDissolve'], 'Longest dissolve: 0.5 to 30 seconds');
  const at = c.atem;
  if (typeof at.host !== 'string' || (at.host !== '' && !validHost(at.host))) bad(['atem', 'host'], `ATEM IP address "${at.host}" isn't valid`);
  if (!int(at.port, 1, 65535)) bad(['atem', 'port'], 'ATEM port: 1 to 65535 (an ATEM is always 9910)');
  if (!int(at.me, 1, 4)) bad(['atem', 'me'], 'ATEM program M/E: 1 to 4');
  for (const k of ['reentry', 'superSource', 'keyComments']) if (typeof at[k] !== 'boolean') bad(['atem', k], `ATEM ${k}: on or off`);
  const v = c.vmix;
  if (typeof v.host !== 'string' || (v.host !== '' && !validHost(v.host))) bad(['vmix', 'host'], `vMix IP address "${v.host}" isn't valid`);
  if (v.host && !int(v.port, 1, 65535)) bad(['vmix', 'port'], 'vMix port: 1 to 65535');
  const e = c.edl;
  if (!FPS_LIST.includes(e.fps)) bad(['edl', 'fps'], `Frame rate: one of ${FPS_LIST.join(', ')}`);
  if (![null, true, false].includes(e.dropFrame)) bad(['edl', 'dropFrame'], 'Drop frame: auto, on or off');
  else if (e.dropFrame === true && ![29.97, 59.94].includes(e.fps)) bad(['edl', 'dropFrame'], 'Drop frame is only used at 29.97 and 59.94');
  if (!str(e.folder, 260) || !e.folder.trim()) bad(['edl', 'folder'], 'EDL folder: a folder name or path');
  if (typeof e.splitAt999 !== 'boolean') bad(['edl', 'splitAt999'], '999-cut parts: on or off');
  if (e.recordStart !== null && !(typeof e.recordStart === 'string' && /^([01]\d|2[0-3])[:;][0-5]\d[:;][0-5]\d[:;]\d\d$/.test(e.recordStart)))
    bad(['edl', 'recordStart'], 'Timeline start: a timecode like 01:00:00:00, or empty to follow line timecode');
  const ids = new Set(), addrs = new Map(), driveIds = new Map();
  c.devices.forEach((d, i) => {
    const P = k => ['devices', d.id, k], who = (typeof d.name === 'string' && d.name.trim()) || d.id || `Device ${i + 1}`;
    if (typeof d.id !== 'string' || !/^[A-Za-z0-9_-]{1,24}$/.test(d.id)) bad(P('id'), `${who}: the ID must be 1 to 24 letters, numbers, _ or -`);
    else if (ids.has(d.id)) bad(P('id'), `${who}: the ID "${d.id}" is used twice`);
    ids.add(d.id);
    if (!str(d.name, 24) || !d.name.trim()) bad(P('name'), `${who}: a name is needed (up to 24 characters)`);
    if (!DEVICE_TYPES[d.type]) bad(P('type'), `${who}: unknown type "${d.type}"`);
    if (!validHost(d.host)) bad(P('host'), d.host ? `${who}: IP address "${d.host}" isn't valid` : `${who}: IP address needed`);
    if (!int(d.port, 1, 65535)) bad(P('port'), `${who}: port must be 1 to 65535`);
    else if (validHost(d.host)) {
      const a = `${d.host.toLowerCase()}:${d.port}`;
      if (addrs.has(a)) bad(P('host'), `${who}: same address as ${addrs.get(a)} (${a})`); else addrs.set(a, who);
    }
    if (!str(d.group, 24)) bad(P('group'), `${who}: group up to 24 characters`);
    if (!str(d.label, 32)) bad(P('label'), `${who}: source label up to 32 characters`);
    for (const [t, f] of Object.entries(SRC_FIELD)) {
      const [lo, hi] = SRC_RANGE[f];
      if (d[f] !== null && !int(d[f], lo, hi)) bad(P(f), `${who}: ${SRC_WORD[t]} ${lo} to ${hi}, or none`);
    }
    if (d.type === 'hyperdeck') {
      if (typeof d.driveId !== 'string' || !/^[A-Za-z0-9]{1,4}$/.test(d.driveId)) bad(P('driveId'), `${who}: drive ID must be 1 to 4 letters or numbers`);
      else if (driveIds.has(d.driveId.toLowerCase())) bad(P('driveId'), `${who}: drive ID "${d.driveId}" is also ${driveIds.get(d.driveId.toLowerCase())}'s`);
      else driveIds.set(d.driveId.toLowerCase(), who);
    }
    if (d.type === 'tascam' && !str(d.password, 64)) bad(P('password'), `${who}: password up to 64 characters`);
    if (d.type === 'reaper') {
      if (!str(d.username, 64)) bad(P('username'), `${who}: username up to 64 characters`);
      if (!str(d.password, 64)) bad(P('password'), `${who}: password up to 64 characters`);
      if (!str(d.recordPath, 260)) bad(P('recordPath'), `${who}: record path up to 260 characters`);
      if (!int(d.channels, 1, 1024)) bad(P('channels'), `${who}: channels 1 to 1024`);
      if (!SAMPLE_RATES.includes(d.sampleRate)) bad(P('sampleRate'), `${who}: sample rate one of ${SAMPLE_RATES.join(', ')}`);
      if (![16, 24, 32].includes(d.bitDepth)) bad(P('bitDepth'), `${who}: bit depth 16, 24 or 32`);
      if (!num(d.fps, 1, 120)) bad(P('fps'), `${who}: timecode fps 1 to 120`);
    }
  });
  const hds = c.devices.filter(d => d.type === 'hyperdeck' && typeof d.driveId === 'string' && /^[A-Za-z0-9]{1,4}$/.test(d.driveId));
  const loadsOk = Number.isInteger(c.drives.loads) && c.drives.loads >= 1 && c.drives.loads <= 9;
  if (!loadsOk) bad(['drives', 'loads'], 'Loads: 1 to 9 sets of drives');
  const topLoad = loadsOk ? c.drives.loads : 9; // templates must fit at the highest load in use
  for (const [fsType, key] of Object.entries(FS_KEY)) {
    const t = c.drives[key], P = ['drives', key], label = `${fsType} drive names`;
    if (!str(t, 60) || !t.trim()) { bad(P, `${label}: a template such as ${DEFAULTS.drives[key]}`); continue; }
    const unknown = tplTokens(t).find(k => !DRIVE_TOKENS.includes(k));
    if (unknown !== undefined) { bad(P, `${label}: {${unknown}} isn't a token (use {drive} {load} {slot} {show} {date})`); continue; }
    if (!tplTokens(t).includes('drive')) { bad(P, `${label}: needs {drive}, or every deck's drive gets the same name`); continue; }
    if (!VOL_RE.test(fillDrive(t, { drive: '0', load: 1, slot: 1, show: 'X', date: '000000' }))) { bad(P, `${label}: letters, numbers, _ and - only, plus the tokens`); continue; }
    let worst = null;
    for (const d of hds) {
      const n = fillDrive(t, { drive: d.driveId, load: topLoad, slot: 'USB', show: safeName(c.showName) || 'SHOW', date: ymd() });
      if (!worst || n.length > worst.n.length) worst = { n, d };
    }
    if (worst && worst.n.length > FS_LIMIT[fsType])
      bad(P, `${label}: ${worst.d.name}'s drive would be ${worst.n} at Load ${topLoad}, ${worst.n.length} characters; ${fsType} allows ${FS_LIMIT[fsType]}`);
  }
  return errs;
}


// ---------- labels for what a save changes ----------
const FIELD = { name: 'name', type: 'type', host: 'IP address', port: 'port', group: 'group', driveId: 'drive ID', label: 'source label', vmixInput: 'vMix input', tslSource: 'TSL source', atemInput: 'ATEM input',
  password: 'password', username: 'username', recordPath: 'record path', channels: 'channels', sampleRate: 'sample rate', bitDepth: 'bit depth', fps: 'timecode fps' };
const TOP = { title: 'Title', showName: 'Show name', day: 'Day', nameTemplate: 'Clip name template', theme: 'Theme', httpPort: 'HTTP port', pollMs: 'Poll interval', slowPollMs: 'Slow poll', timeoutMs: 'Timeout',
  startArmed: 'Start armed', allowFormat: 'Allow format', pinForStop: 'PIN for Stop', alarmWebhook: 'Alarm webhook', 'warnings.lowRemainingMinutes': 'Low media (minutes)',
  'warnings.criticalRemainingMinutes': 'Critical media (minutes)', 'warnings.staleTimecodeSeconds': 'Timecode stalled (seconds)', 'warnings.tcCheck': 'Timecode check', 'warnings.codecCheck': 'Codec check', 'warnings.noInput': 'No video input', 'warnings.videoCheck': 'Video format check', 'house.codec': 'House codec', 'house.videoInput': 'House video input', 'house.audioInput': 'House audio input', 'house.audioChannels': 'House audio channels', 'house.tcInput': 'House timecode input',
  'switcher.type': 'Switcher', 'switcher.transitionAt': 'Log a mix at', 'vmix.host': 'vMix IP address', 'vmix.port': 'vMix port',
  'tsl.port': 'TSL port', 'tsl.version': 'TSL version', 'tsl.tally31': 'TSL 3.1 program tally', 'tsl.side': 'TSL 5.0 tally', 'tsl.color': 'TSL 5.0 program colour',
  'tsl.from': 'TSL only from', 'tsl.longestDissolve': 'Longest dissolve (seconds)', 'atem.host': 'ATEM IP address', 'atem.port': 'ATEM port',
  'atem.me': 'ATEM program M/E', 'atem.reentry': 'Follow M/E re-entry', 'atem.superSource': 'SuperSource as a box', 'atem.keyComments': 'Key comments in the .txt', 'edl.fps': 'Frame rate', 'edl.dropFrame': 'Drop frame', 'edl.folder': 'EDL folder',
  'edl.splitAt999': 'EDL in 999-cut parts', 'edl.recordStart': 'EDL timeline start', 'drives.exfat': 'exFAT drive names', 'drives.hfs': 'HFS+ drive names', 'drives.loads': 'Loads' };
const getPath = (o, k) => k.split('.').reduce((x, s) => x == null ? x : x[s], o);
// review 3.5: the alarm webhook's address can hold a key (a Slack one does), so it's only ever shown as its start
const hookOk = u => { if (u.length > 500 || /\s/.test(u)) return false; try { const x = new URL(u); return /^https?:$/.test(x.protocol) && !!x.hostname; } catch { return false; } };
const hookShow = u => { if (!u) return '(none)'; try { const x = new URL(u); return `${x.protocol}//${x.host}/…`; } catch { return '(not an address)'; } };
const showVal = (v, k = '') => k === 'alarmWebhook' ? hookShow(v) : k === 'edl.dropFrame' ? (v == null ? 'auto' : v ? 'on' : 'off') : k === 'switcher.type' ? SW_TYPES[v] || String(v)
  : v === true ? 'on' : v === false ? 'off' : v === null || v === undefined || v === '' ? '(none)' : String(v);

// ---------- the three-way merge: only what the page changed, conflicts with another screen's changes ----------
const pkey = p => JSON.stringify(p);
function flatSettings(c) {
  const out = {};
  const walk = (o, p) => { for (const [k, v] of Object.entries(o)) { if (!p.length && k === 'devices') continue; if (isObj(v)) walk(v, [...p, k]); else out[pkey([...p, k])] = JSON.stringify(v); } };
  walk(c, []);
  for (const d of Array.isArray(c.devices) ? c.devices : []) {
    out[pkey(['devices', d.id])] = '1';
    for (const [k, v] of Object.entries(d)) out[pkey(['devices', d.id, k])] = JSON.stringify(v);
  }
  out[pkey(['devices', '@order'])] = JSON.stringify((Array.isArray(c.devices) ? c.devices : []).map(d => d.id));
  return out;
}
function unflatSettings(f) {
  const c = {}, devs = new Map(), has = new Set();
  let order = [];
  for (const [k, v] of Object.entries(f)) {
    const p = JSON.parse(k);
    if (p[0] === 'devices') {
      if (p[1] === '@order') order = JSON.parse(v);
      else if (p.length === 2) has.add(p[1]);
      else { if (!devs.has(p[1])) devs.set(p[1], {}); devs.get(p[1])[p[2]] = JSON.parse(v); }
      continue;
    }
    let o = c;
    for (const s of p.slice(0, -1)) o = isObj(o[s]) ? o[s] : (o[s] = {});
    o[p[p.length - 1]] = JSON.parse(v);
  }
  const ids = [...order.filter(id => has.has(id)), ...[...has].filter(id => !order.includes(id))];
  c.devices = [...new Set(ids)].map(id => Object.assign({ id }, devs.get(id) || {}));
  return c;
}
function describePath(p, cur, next) {
  if (p[0] !== 'devices') return TOP[p.join('.')] || p.join(' ');
  const d = (next.devices || []).find(x => x.id === p[1]) || (cur.devices || []).find(x => x.id === p[1]) || {};
  return `${d.name || p[1]} ${FIELD[p[2]] || p[2] || ''}`.trim();
}
function mergeSettings(cur, base, next, resolve) {
  const C = flatSettings(cur), B = flatSettings(base), N = flatSettings(next), out = Object.assign({}, C), conflicts = [];
  const removedHere = new Set(Object.keys(B).map(k => JSON.parse(k)).filter(p => p[0] === 'devices' && p.length === 2 && p[1] !== '@order' && !(pkey(p) in N)).map(p => p[1]));
  for (const k of new Set([...Object.keys(B), ...Object.keys(N)])) {
    if (B[k] === N[k] || C[k] === N[k]) continue; // not changed on this page, or already the same
    const p = JSON.parse(k);
    const ours = p[0] === 'devices' && (p[1] === '@order' || removedHere.has(p[1]));
    if (C[k] !== B[k] && !ours) { // changed elsewhere too
      if (resolve === 'theirs') continue;
      if (resolve !== 'mine') {
        const hide = p[2] === 'password', v = x => x === undefined ? '(removed)' : hide ? '••••' : showVal(JSON.parse(x), p.join('.'));
        conflicts.push({ path: p, what: describePath(p, cur, next), theirs: v(C[k]), yours: v(N[k]) });
        continue;
      }
    }
    if (N[k] === undefined) delete out[k]; else out[k] = N[k];
  }
  return { merged: unflatSettings(out), conflicts };
}

module.exports = { DEFAULTS, DECK_SETUP, DEVICE_TYPES, SW_TYPES, SRC_FIELD, SRC_WORD, SRC_RANGE, TSL_SIDES, TSL_COLORS, FPS_LIST, SAMPLE_RATES, TC_RE,
  hookOk, hookShow, NUMERIC, numify, normalize, fillDriveIds, serialize, clientView, validate, FIELD, TOP, getPath, showVal, pkey, flatSettings, unflatSettings,
  describePath, mergeSettings };
