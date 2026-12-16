import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { messages } from '../app/i18n.mjs';

// H3-6c: the owner-facing activation gate. The server decides eligibility and the
// fingerprint; the settings UI only displays the disclosure, collects the explicit
// acknowledgement and echoes the server-computed values back.

const keys = language => Object.keys(language).filter(key =>
  key.startsWith('aiDisclosure') || key.startsWith('aiAuthorization')
  || ['aiErrorAuthorizationRequired', 'aiErrorAuthorizationStale'].includes(key)).sort();

test('assistant authorization UI texts have matching Italian and English keys and placeholders', () => {
  assert.deepEqual(keys(messages.it), keys(messages.en));
  assert.ok(keys(messages.it).length >= 15, 'the disclosure and authorization strings must exist');
  for (const key of keys(messages.it)) {
    assert.equal(typeof messages.it[key], 'string', `it: ${key}`);
    assert.ok(messages.it[key].trim().length > 0 && messages.en[key].trim().length > 0, key);
    assert.deepEqual(messages.it[key].match(/\{\w+\}/g), messages.en[key].match(/\{\w+\}/g), key);
  }
  // The checkbox wording matches the owner decision: "Ho preso visione" / "Authorized".
  assert.match(messages.it.aiDisclosureAcknowledge, /Ho preso visione/);
  assert.match(messages.en.aiDisclosureAcknowledge, /Authorized/);
});

test('the settings form and the API client carry the activation gate', async () => {
  const [source, api] = await Promise.all([
    readFile(new URL('../app/app.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../app/api.mjs', import.meta.url), 'utf8'),
  ]);
  assert.match(source, /id="site-assistant-authorization"/, 'the settings form must host the disclosure panel');
  assert.match(source, /name="authorization"/, 'the explicit acknowledgement checkbox must exist');
  assert.match(source, /aiDisclosureAcknowledge/, 'the acknowledgement label must be translated');
  assert.match(source, /ackFingerprint/, 'the client must echo the server-computed fingerprint');
  assert.match(source, /payload\.acknowledge = true/, 'the client must send the explicit acknowledgement');
  assert.match(source, /aiDisclosureUnavailable/, 'an ineligible disclosure must be shown and block enabling');
  assert.match(source, /enabledInput\.disabled = true/, 'an ineligible site that is off must not be switchable on');
  assert.match(source, /dataset\.assistantEnabled/, 'the form must remember whether the site was already on');
  assert.match(source, /dataset\.authorizationCurrent/, 'the form must carry whether the stored authorization is current');
  assert.match(source, /payload\.acknowledge = true/, 'the client must send the explicit acknowledgement');
  assert.match(source, /if \(enabled && \(!wasEnabled \|\| !authorizationCurrent\)\)/,
    'only enabling from off or reauthorizing a stale/missing site requires acknowledgement');
  assert.match(source, /ASSISTANT_AUTHORIZATION_REQUIRED: 'aiErrorAuthorizationRequired'/,
    'the required-authorization error must map to a translation');
  assert.match(source, /ASSISTANT_AUTHORIZATION_STALE: 'aiErrorAuthorizationStale'/,
    'the stale-authorization error must map to a translation');
  assert.match(api, /assistant\/authorization/, 'the API client must expose the authorization read');
});
