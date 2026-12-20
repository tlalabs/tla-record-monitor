// small helpers every part of the monitor uses (review 6.2: moved out of server.js unchanged)
'use strict';
const pad = (n, w = 2) => String(n).padStart(w, '0');
const clone = o => JSON.parse(JSON.stringify(o));
const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);

module.exports = { pad, clone, isObj };
