import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nextVersion, section } from '../scripts/release.mjs';

test('nächste Version folgt den Einträgen', () => {
  const fix = '- Korrigiert (Mobil): a', change = '- Geändert (Web): b', add = '- Neu (Server): c';
  assert.equal(nextVersion('1.1.4.0', fix), '1.1.4.1');
  assert.equal(nextVersion('1.1.4.2', fix + '\n' + change), '1.1.5.0');
  assert.equal(nextVersion('1.1.4.2', [fix, add, change].join('\n')), '1.2.0.0');
  assert.equal(nextVersion('1.9.4.2', fix, true), '2.0.0.0');
  assert.throws(() => nextVersion('1.1.4.0', ''), /nachfragen/);
  assert.throws(() => nextVersion('1.1.4.0', null), /nachfragen/);
  assert.throws(() => nextVersion('1.1.4.0', '- Neu: ohne Bereich'), /Bereich/);
  assert.throws(() => nextVersion('1.1.4.0', '- Neu (Handy): x'), /Bereich/);
  assert.throws(() => nextVersion('v1.1.4', fix), /Ungültige/);
});

test('Changelog, version.json und package.json passen zusammen', () => {
  const read = f => readFileSync(f, 'utf8'), log = read('CHANGELOG.md'), { version } = JSON.parse(read('version.json'));
  assert.equal(log.match(/^## .*$/m)[0], '## Unveröffentlicht');
  assert.ok(section(log, version));
  assert.equal(JSON.parse(read('package.json')).version, version.split('.').slice(0, 3).join('.'));
  if (section(log, 'Unveröffentlicht')) nextVersion(version, section(log, 'Unveröffentlicht')); // Einträge sind gültig
  assert.equal(section('## 1.1.1.10 – x\na\n## 1.1.1.1 – y\nb', '1.1.1.1'), 'b');
});
