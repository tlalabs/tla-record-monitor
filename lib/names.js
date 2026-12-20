// clip names, drive (volume) names and addresses (review 6.2: moved out of server.js unchanged; loadOf() is
// given the drive templates instead of reading the settings itself)
'use strict';
const { pad } = require('./util');
const safeName = (s, max = 64) => String(s || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, max);
// clip names (Name clips): the TASCAM's file-name user word is 31 characters; 64 is this monitor's own cap for a
// HyperDeck record prefix (no HyperDeck limit is documented). A name that doesn't fit is refused, never cut short.
const NAME_MAX = { hyperdeck: 64, tascam: 31 };
function clipName(raw, type) {
  const name = safeName(raw, 1000), max = NAME_MAX[type] || 64;
  if (!name) throw new Error('empty name');
  if (name.length > max) throw new Error(`refused: ${name} is ${name.length} characters, and ${type === 'tascam' ? 'the TASCAM takes' : 'a HyperDeck prefix here is'} up to ${max} (not cut short: shorten it)`);
  return name;
}

// ---------- drive (volume) names ----------
// One template per filesystem, e.g. DCK{drive}_LOAD{load} for exFAT. HyperDecks take letters, numbers,
// _ and - in a volume name; a name that doesn't fit is refused, never cut short.
const FS_LIMIT = { exFAT: 11, 'HFS+': 27 };
const FS_KEY = { exFAT: 'exfat', 'HFS+': 'hfs' };
const DRIVE_TOKENS = ['drive', 'load', 'slot', 'show', 'date'];
const VOL_RE = /^[A-Za-z0-9_-]+$/;
const ymd = (t = new Date()) => `${String(t.getFullYear()).slice(2)}${pad(t.getMonth() + 1)}${pad(t.getDate())}`;
const tplTokens = tpl => [...String(tpl).matchAll(/\{([^{}]*)\}/g)].map(m => m[1]);
const fillDrive = (tpl, v) => String(tpl).replace(/\{(\w+)\}/g, (m, k) => k in v ? String(v[k]) : m);
// a template as a pattern, to read the load number back out of a drive's current volume name
const tplCache = new Map();
function tplPattern(tpl) {
  if (!tplCache.has(tpl)) {
    let re = '';
    for (const part of String(tpl).split(/(\{\w+\})/)) {
      const k = (part.match(/^\{(\w+)\}$/) || [])[1];
      if (k === 'load') re += '([1-9])';
      else if (k === 'date') re += '\\d{6}';
      else if (k) re += '[A-Za-z0-9_-]+?';
      else re += part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    tplCache.set(tpl, tplTokens(tpl).includes('load') ? new RegExp(`^${re}$`, 'i') : null);
  }
  return tplCache.get(tpl);
}
// the load a volume name shows (from either filesystem's template), or null
function loadOf(name, drives) { // drives: the settings' drives (exfat and hfs templates)
  for (const key of Object.values(FS_KEY)) {
    const re = tplPattern(drives[key]), m = re && String(name || '').match(re);
    if (m) return +m[1];
  }
  return null;
}
const nameProblem = (name, fsType) => !name ? 'no name'
  : !VOL_RE.test(name) ? `"${name}" has characters a volume name can't use (letters, numbers, _ and - only)`
  : name.length > FS_LIMIT[fsType] ? `"${name}" is ${name.length} characters; ${fsType} allows ${FS_LIMIT[fsType]}` : '';
// an IPv4 address (a typo like 192.168.10.1011 is caught) or a plain host name
const validHost = h => typeof h === 'string' && (/^[\d.]+$/.test(h)
  ? /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) && h.split('.').every(n => +n <= 255)
  : h.length <= 253 && /^[A-Za-z0-9]([A-Za-z0-9-]{0,62})(\.[A-Za-z0-9]([A-Za-z0-9-]{0,62}))*$/.test(h));
module.exports = { safeName, NAME_MAX, clipName, FS_LIMIT, FS_KEY, DRIVE_TOKENS, VOL_RE, ymd, tplTokens, fillDrive, tplPattern, loadOf, nameProblem, validHost };
