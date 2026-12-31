// Version und Changelog für ein Release (Regeln: CLAUDE.md)
//   node scripts/release.mjs prepare          nächste Version aus „Unveröffentlicht“ bestimmen und eintragen
//   node scripts/release.mjs prepare major    1. Stelle erhöhen, nur auf ausdrückliche Anweisung
//   node scripts/release.mjs notes            Changelog-Text der aktuellen Version ausgeben
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const HEAD = '## Unveröffentlicht';
const AREAS = ['Mobil', 'Web', 'Server', 'Windows', 'macOS', 'Desktop', 'iOS', 'Alle'];

/** Text unter der Überschrift, die mit title beginnt, bis zur nächsten; null, wenn es sie nicht gibt. */
export function section(changelog, title) {
  const lines = changelog.split('\n'), start = lines.findIndex(l => l === '## ' + title || l.startsWith('## ' + title + ' '));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
}

export function nextVersion(version, text, major = false) {
  if (!/^\d+(\.\d+){3}$/.test(version)) throw new Error('Ungültige Version: ' + version);
  const kinds = (text || '').split('\n').filter(l => l.startsWith('- ')).map(line => {
    const [, kind, area] = line.match(/^- (Neu|Geändert|Korrigiert) \(([^)]+)\): \S/) || [];
    if (!AREAS.includes(area)) throw new Error('Eintrag ohne gültiges Präfix oder Bereich: ' + line);
    return kind;
  });
  if (!kinds.length) throw new Error('Unter „Unveröffentlicht“ steht nichts. Bitte nachfragen.');
  const [a, b, c, d] = version.split('.').map(Number);
  if (major) return [a + 1, 0, 0, 0].join('.');
  if (kinds.includes('Neu')) return [a, b + 1, 0, 0].join('.');
  if (kinds.includes('Geändert')) return [a, b, c + 1, 0].join('.');
  return [a, b, c, d + 1].join('.');
}

function main([command, level]) {
  const info = JSON.parse(readFileSync('version.json', 'utf8')), changelog = readFileSync('CHANGELOG.md', 'utf8');
  if (command === 'notes') {
    const notes = section(changelog, info.version);
    if (!notes) throw new Error('Kein Changelog-Text für ' + info.version);
    console.log(notes);
  } else if (command === 'prepare' && [undefined, 'major'].includes(level)) {
    info.version = nextVersion(info.version, section(changelog, 'Unveröffentlicht'), level === 'major');
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    pkg.version = info.version.split('.').slice(0, 3).join('.');
    const date = new Date().toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' });
    writeFileSync('version.json', JSON.stringify(info, null, 2) + '\n');
    writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
    writeFileSync('CHANGELOG.md', changelog.replace(HEAD, `${HEAD}\n\n## ${info.version} – ${date}`));
    console.log(info.version);
  } else throw new Error('Aufruf: node scripts/release.mjs prepare [major] | notes');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); }
}
