import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { messages } from '../app/i18n.mjs';

const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');

const navItems = [...appSource.match(/const NAV_ITEMS = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)]
  .map(match => match[1]);
const aliasSource = appSource.match(/const navLabel = key => t\(\(\{([\s\S]*?)\}\)\[key\]/)[1];

// The progress alias switches between rail and narrow layouts; every other
// alias is a single literal. Both progress keys are checked as labels.
const aliases = Object.fromEntries([...aliasSource.matchAll(/(\w+):\s*(?:rail \? )?'([^']+)'(?:\s*:\s*'([^']+)')?/g)]
  .map(match => [match[1], match[3] ? [match[2], match[3]] : [match[2]]]));
const resolvedKeys = key => aliases[key] ?? [key];

test('every navigation entry resolves to a real, human label in both languages', () => {
  for (const key of navItems) {
    for (const labelKey of resolvedKeys(key)) {
      for (const language of ['it', 'en']) {
        const label = messages[language][labelKey];
        assert.ok(label, `${language}: ${key} resolves to missing key ${labelKey}`);
        assert.notEqual(label, key, `${language}: ${key} renders its raw key`);
        assert.doesNotMatch(label, /_/, `${language}: ${key} renders a technical key`);
      }
    }
  }
});

test('the attendance empty state does not advise filters that do not exist', () => {
  const renderer = appSource.slice(appSource.indexOf('function renderWorkforcePresence('),
    appSource.indexOf('function renderBookings('));
  assert.match(renderer, /empty\('presenceEmpty', 'presenceEmptyHint'\)/);
  assert.doesNotMatch(renderer, /noResultsHint/);
  for (const language of ['it', 'en']) {
    assert.ok(messages[language].presenceEmpty);
    assert.ok(messages[language].presenceEmptyHint);
    assert.doesNotMatch(messages[language].presenceEmptyHint, /filtri|filters/i);
  }
  // Shared keys keep serving the task list, where the filters do exist.
  assert.equal(messages.it.noResultsHint, 'Prova a cambiare i filtri.');
  assert.equal(messages.en.noResultsHint, 'Try changing your filters.');
});
