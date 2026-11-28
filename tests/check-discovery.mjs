import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const testDir = import.meta.dirname;
const files = readdirSync(testDir, { recursive: true, withFileTypes: true })
  .filter(entry => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.test.mjs'))
  .map(entry => relative(testDir, join(entry.parentPath, entry.name)).split(sep).join('/'))
  .sort();
const discovered = new Set(files);
const indexLines = readFileSync(join(testDir, 'index.js'), 'utf8').split(/\r?\n/);
const exclusions = JSON.parse(readFileSync(join(testDir, 'test-discovery-exclusions.json'), 'utf8'));
if (!exclusions || typeof exclusions !== 'object' || Array.isArray(exclusions)) {
  throw new Error('test-discovery-exclusions.json must map relative test paths to reasons.');
}

const errors = [];
const imports = new Set();
// This entry point is a list of static, side-effect imports, one per line.
for (const [index, rawLine] of indexLines.entries()) {
  const line = rawLine.trim();
  if (!line || line.startsWith('//')) continue;
  const match = /^import\s+(['"])\.\/([^'"\\%?#]*\.test\.mjs)\1;?\s*(?:\/\/.*)?$/.exec(line);
  if (!match) {
    errors.push(`tests/index.js:${index + 1}: expected a direct relative import of a .test.mjs file`);
    continue;
  }
  const path = match[2];
  if (imports.has(path)) errors.push(`Duplicate import: tests/${path}`);
  if (!discovered.has(path)) errors.push(`Import does not name a discovered test file: tests/${path}`);
  imports.add(path);
}

for (const [path, reason] of Object.entries(exclusions)) {
  if (!discovered.has(path)) errors.push(`Stale exclusion (file missing): tests/${path}`);
  if (imports.has(path)) errors.push(`Stale exclusion (already imported): tests/${path}`);
  if (typeof reason !== 'string' || !reason.trim()) errors.push(`Missing exclusion reason: tests/${path}`);
}

for (const path of files) {
  if (!imports.has(path) && !Object.hasOwn(exclusions, path)) {
    errors.push(`Unaccounted test file: tests/${path}`);
  }
}

if (errors.length) {
  console.error(`Test discovery failed:\n${errors.map(error => `- ${error}`).join('\n')}`);
  process.exitCode = 1;
} else {
  console.log(`Test discovery OK: ${files.length} files, ${imports.size} imports, ${Object.keys(exclusions).length} exclusions.`);
}
