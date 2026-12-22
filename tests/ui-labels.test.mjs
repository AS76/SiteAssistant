import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { messages } from '../app/i18n.mjs';
import { NAV_ITEMS, navLabel } from '../app/navigation.mjs';
import { NAV_HUBS } from '../app/domain.mjs';

const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');

test('every navigation entry resolves to a real, human label in both languages and in both label modes', () => {
  for (const key of NAV_ITEMS) {
    for (const compact of [false, true]) {
      const labelKey = navLabel(key, { compact });
      for (const language of ['it', 'en']) {
        const label = messages[language][labelKey];
        assert.ok(label, `${language}: ${key} (compact=${compact}) resolves to missing key ${labelKey}`);
        assert.notEqual(label, key, `${language}: ${key} renders its raw key`);
        assert.doesNotMatch(label, /_/, `${language}: ${key} renders a technical key`);
      }
    }
  }
});

test('the five hub labels and the D4 shell labels are real labels in both languages', () => {
  const hubKeys = NAV_HUBS.map(hub => hub.label);
  assert.deepEqual(hubKeys, ['hubRegia', 'hubExecution', 'hubAssurance', 'hubLogistics', 'hubGovernance']);
  for (const key of [...hubKeys, 'manageSites', 'hubNavLabel', 'hubViewsLabel', 'online', 'offline', 'reportingEntryHint']) {
    for (const language of ['it', 'en']) {
      const label = messages[language][key];
      assert.ok(label, `${language}: missing hub label ${key}`);
      assert.notEqual(label, key, `${language}: ${key} renders its raw key`);
      assert.doesNotMatch(label, /_/, `${language}: ${key} renders a technical key`);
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
