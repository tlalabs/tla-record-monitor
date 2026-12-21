// The version is the same in server.js, package.json and package-lock.json, README.md says it, and
// CHANGELOG.md has an entry for it (review 6.6: tools/release.js checks the same before a zip).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(APP, f), 'utf8');

test('one version everywhere, with a changelog entry', () => {
  const v = read('server.js').match(/^const VERSION = '([^']+)';/m)[1];
  const pkg = JSON.parse(read('package.json')), lock = JSON.parse(read('package-lock.json'));
  assert.match(v, /^\d+\.\d+\.\d+$/);
  assert.strictEqual(pkg.version, v, 'package.json');
  assert.strictEqual(lock.version, v, 'package-lock.json');
  assert.strictEqual(lock.packages[''].version, v, 'package-lock.json (packages[""])');
  const short = v.split('.').slice(0, 2).join('.');
  const shown = v.replace(/\.0$/, ''); // as the pages show it (V_SHORT)
  assert.ok(read('README.md').includes(`This is version **${shown}**`), `README.md says version ${shown}`);
  const log = read('CHANGELOG.md');
  assert.ok(log.includes(`\n## ${v}\n`) || (v.endsWith('.0') && log.includes(`\n## ${short}\n`)), `CHANGELOG.md has "## ${v}"`);
});
