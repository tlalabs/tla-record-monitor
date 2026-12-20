// timecode math, NDF and drop frame (review 6.2: moved out of server.js unchanged). NOM is the nominal frame
// rate (30 for 29.97), from Settings → EDL frame rate: server.js sets it with setNom() whenever that changes.
'use strict';
const { pad } = require('./util');
let NOM = 30;
const setNom = n => { NOM = n; };
const secToTc = (s, fps) => {
  const f = Math.floor((s % 1) * fps); s = Math.floor(s);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(f)}`;
};
// ---------- timecode math (NDF + drop frame) ----------
function tcToFrames(tc, df) {
  const [h, m, s, f] = tc.split(/[:;.]/).map(Number);
  let fr = (h * 3600 + m * 60 + s) * NOM + f;
  if (df) { const d = NOM / 15, tm = h * 60 + m; fr -= d * (tm - Math.floor(tm / 10)); }
  return fr;
}
function framesToTc(fr, df) {
  const d = NOM / 15;
  const day = NOM * 86400 - (df ? d * (1440 - 144) : 0);
  fr = ((Math.round(fr) % day) + day) % day;
  if (df) {
    const per10 = NOM * 600 - d * 9, per1 = NOM * 60 - d;
    const D = Math.floor(fr / per10), M = fr % per10;
    fr += d * 9 * D + (M > d ? d * Math.floor((M - d) / per1) : 0);
  }
  const f = fr % NOM, s = Math.floor(fr / NOM) % 60, m = Math.floor(fr / (NOM * 60)) % 60, h = Math.floor(fr / (NOM * 3600));
  return `${pad(h)}:${pad(m)}:${pad(s)}${df ? ';' : ':'}${pad(f)}`;
}
const dayFrames = df => NOM * 86400 - (df ? (NOM / 15) * (1440 - 144) : 0);
// like framesToTc, but past midnight it carries on (24:00:00:00, 24:00:01:00 …) instead of going back to 00
function framesToTcLong(fr, df) {
  fr = Math.max(0, Math.round(fr));
  const day = dayFrames(df), days = Math.floor(fr / day), tc = framesToTc(fr - days * day, df);
  return days ? pad(+tc.slice(0, 2) + 24 * days) + tc.slice(2) : tc;
}

module.exports = { setNom, secToTc, tcToFrames, framesToTc, dayFrames, framesToTcLong };
