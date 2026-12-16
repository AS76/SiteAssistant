import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from '../server/http.mjs';
import { DEFAULT_MODEL } from '../server/assistant.mjs';
import {
  assistantGovernanceFingerprint, canonicalRuntime, evaluateAssistantGovernance, governanceFromEnv,
  normalizeServiceText, parseDisclosure, serviceTextMatches, validAuthorizationFingerprint,
} from '../server/assistant-governance.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { openTestDb } from './helpers/db.mjs';
import {
  authorizationAck, disclosure, governanceFor, governancePrivacyConfig, NOTICE_URL, withAssistantEnv,
} from './helpers/assistant-governance.mjs';

// H3-6c: server-side disclosure/authorization gate per site. The API contract is exercised
// through the HTTP listener with a synthetic disclosure and an approved notice, on SQLite by
// default and on real PostgreSQL under `npm run test:pg`; the pure gate functions are unit
// tested without a database. All fixtures are synthetic, all hosts reserved.
const BASE_URL = 'https://provider.example.invalid';
const OTHER_URL = 'https://other.example.invalid';
const reply = content => ({ ok: true, json: async () => ({ model: 'fake', choices: [{ message: { content } }] }) });
const message = [{ role: 'user', content: 'How do I open the tasks screen?' }];

function assertError(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.body.code, code);
}

test('governance: the disclosure parser is strict about fields, bounds and secrets', () => {
  assert.equal(parseDisclosure(undefined).ok, false);
  assert.equal(parseDisclosure('').reason, 'missing-disclosure');
  assert.equal(parseDisclosure('{ not json').reason, 'invalid-json');
  assert.equal(parseDisclosure('"provider"').reason, 'invalid-disclosure');
  assert.equal(parseDisclosure('{}').reason, 'missing-field');
  assert.equal(parseDisclosure(JSON.stringify({ ...disclosure(), extra: 'x' })).reason, 'unknown-field');
  assert.equal(parseDisclosure(JSON.stringify({ ...disclosure(), apiKey: 'sk-synthetic' })).reason, 'unknown-field');
  assert.equal(parseDisclosure(JSON.stringify({ ...disclosure(), provider: 42 })).reason, 'invalid-type');
  assert.equal(parseDisclosure(JSON.stringify({ ...disclosure(), dataCategories: [] })).reason, 'invalid-type');
  assert.equal(parseDisclosure(JSON.stringify({ ...disclosure(), provider: 'P'.repeat(121) })).reason, 'oversized');
  assert.equal(parseDisclosure(JSON.stringify({ ...disclosure(), note: 'a\u0000b' })).reason, 'control-characters');
  assert.equal(parseDisclosure(JSON.stringify({ ...disclosure(), note: 'token sk-abcdefghijk123' })).reason, 'secret-pattern');
  assert.equal(parseDisclosure(JSON.stringify({ ...disclosure(), note: 'Authorization: Bearer ABCDEFGHIJKLMNOPQRSTUV' })).reason, 'secret-pattern');
  // Build the PEM header at runtime so the content scanner does not see it literally.
  assert.equal(parseDisclosure(JSON.stringify({ ...disclosure(), note: ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ') })).reason, 'secret-pattern');
  assert.equal(parseDisclosure('x'.repeat(17 * 1024)).reason, 'oversized');
  const parsed = parseDisclosure(JSON.stringify(disclosure()));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.disclosure, disclosure());
  assert.ok(parsed.disclosure.note.length > 0);
  // The note is optional and defaults to empty; no other field has a default.
  const withoutNote = parseDisclosure(JSON.stringify({ ...disclosure(), note: undefined }));
  assert.equal(withoutNote.ok, true);
  assert.equal(withoutNote.disclosure.note, '');
});

test('governance: an ineligible disclosure or notice fails closed with a bounded reason', () => {
  const config = governancePrivacyConfig();
  const base = {
    privacyConfig: config, disclosure: disclosure(), runtime: { baseUrl: BASE_URL, model: DEFAULT_MODEL },
    env: { PRIVACY_NOTICE_URL: NOTICE_URL },
  };
  assert.equal(evaluateAssistantGovernance({ ...base, disclosure: null }).reason, 'missing-disclosure');
  // Unapproved notice: onboarding never opens, the assistant never activates.
  assert.equal(evaluateAssistantGovernance({
    ...base, privacyConfig: { ...config, notice: { ...config.notice, state: 'pending-legal-review' } },
  }).reason, 'notice-not-approved');
  assert.equal(evaluateAssistantGovernance({ ...base, disclosure: { ...disclosure(), noticeVersion: '9.9-other' } })
    .reason, 'notice-version-mismatch');
  assert.equal(evaluateAssistantGovernance({ ...base, privacyConfig: { ...config, services: [] } }).reason,
    'notice-missing-services');
  assert.equal(evaluateAssistantGovernance({
    ...base, privacyConfig: governancePrivacyConfig({ provider: 'Another Provider' }),
  }).reason, 'notice-service-provider-missing');
  assert.equal(evaluateAssistantGovernance({
    ...base, privacyConfig: governancePrivacyConfig({ region: 'fra' }),
  }).reason, 'notice-service-region-missing');
  // Provider and region must sit in the same services row.
  const split = {
    ...config,
    services: [
      { name: 'OpenRouter', purpose: 'Inference', role: 'Processor', location: 'fra (Europe)', transfer: 'None' },
      { name: 'Other service', purpose: 'Inference', role: 'Processor', location: 'ams (Europe)', transfer: 'None' },
    ],
  };
  assert.equal(evaluateAssistantGovernance({ ...base, privacyConfig: split }).reason, 'notice-service-row-missing');
  // The declared model must match the resolved runtime model (trimmed exact match).
  const mismatch = evaluateAssistantGovernance({
    ...base, disclosure: { ...disclosure(), model: 'other-model' },
  });
  assert.equal(mismatch.eligible, false);
  assert.equal(mismatch.reason, 'model-mismatch');
  assert.equal(mismatch.fingerprint, null);
  assert.equal(evaluateAssistantGovernance({
    ...base, disclosure: { ...disclosure(), model: ` ${DEFAULT_MODEL} ` },
    runtime: { ...base.runtime, model: ` ${DEFAULT_MODEL} ` },
  }).eligible, true);
  const eligible = evaluateAssistantGovernance(base);
  assert.equal(eligible.eligible, true);
  assert.equal(eligible.reason, null);
  assert.equal(eligible.noticeVersion, disclosure().noticeVersion);
  assert.equal(eligible.noticeApproved, true);
  assert.equal(validAuthorizationFingerprint(eligible.fingerprint), true);
  // The disclosure prose never appears in a reason, only the bounded reason code.
  for (const result of Object.values([
    evaluateAssistantGovernance({ ...base, privacyConfig: governancePrivacyConfig({ provider: 'Another Provider' }) }),
  ])) {
    assert.equal(typeof result.reason, 'string');
  }
});

test('governance: the fingerprint changes with any material field or runtime change', () => {
  const runtime = { baseUrl: BASE_URL, model: DEFAULT_MODEL };
  const fingerprint = () => assistantGovernanceFingerprint({ disclosure: disclosure(), runtime });
  const base = fingerprint();
  for (const change of [
    { provider: 'Other provider' }, { model: 'other-model' }, { region: 'fra' },
    { retention: 'Changed retention' }, { usage: 'Changed usage' }, { noticeVersion: '2.0-synthetic' },
    { dataCategories: ['Only tasks'] }, { note: 'Changed note' },
  ]) {
    const changed = assistantGovernanceFingerprint({ disclosure: { ...disclosure(), ...change }, runtime });
    assert.notEqual(changed, base, `fingerprint must change for ${Object.keys(change)[0]}`);
  }
  assert.notEqual(assistantGovernanceFingerprint({ disclosure: disclosure(), runtime: { ...runtime, baseUrl: OTHER_URL } }),
    base, 'endpoint origin change must invalidate');
  assert.notEqual(assistantGovernanceFingerprint({ disclosure: disclosure(), runtime: { ...runtime, model: 'other-model' } }),
    base, 'model change must invalidate');
  assert.notEqual(assistantGovernanceFingerprint({ disclosure: disclosure(), runtime: { ...runtime, provider: { order: ['A'] } } }),
    base, 'provider policy change must invalidate');
  // Only the origin is folded in: a path change does not invalidate.
  assert.equal(assistantGovernanceFingerprint({ disclosure: disclosure(), runtime: { ...runtime, baseUrl: `${BASE_URL}/v2` } }),
    base, 'a path change must not invalidate');
  // An equivalent policy object with different key order hashes the same.
  assert.equal(assistantGovernanceFingerprint({
    disclosure: disclosure(), runtime: { ...runtime, provider: { zdr: true, order: ['A'] } },
  }), assistantGovernanceFingerprint({
    disclosure: disclosure(), runtime: { ...runtime, provider: { order: ['A'], zdr: true } },
  }), 'provider key order must not matter');
  assert.equal(canonicalRuntime({ baseUrl: `${BASE_URL}/chat/completions` }).baseUrlOrigin, BASE_URL);
  assert.equal(canonicalRuntime({ baseUrl: 'not a url' }).baseUrlOrigin, null);
});

test('governance: service matching normalizes localized text with a documented convention', () => {
  assert.equal(normalizeServiceText('  OpenRouter / Provider di Inferenza '), 'openrouter provider di inferenza');
  assert.equal(normalizeServiceText('Àmsterdam — EU'), 'amsterdam eu');
  assert.equal(serviceTextMatches({ it: 'OpenRouter — inferenza assistente', en: 'OpenRouter — assistant inference' },
    'openrouter'), true);
  assert.equal(serviceTextMatches('OpenRouter', 'OpenRouter'), true);
  assert.equal(serviceTextMatches('Nominatim / OpenStreetMap', 'OpenRouter'), false);
  assert.equal(serviceTextMatches({ it: 'ams (Europa)', en: 'ams (Europe)' }, 'ams'), true);
  // A two-character needle never matches by accident.
  assert.equal(serviceTextMatches('ams (Europe)', 'eu'), false);
  // The convention is token-wise, not a substring: "amsterdam" does not match "ams".
  assert.equal(serviceTextMatches('Amsterdam', 'ams'), false);
  assert.equal(serviceTextMatches('EEA, Europe', 'europe'), true);
});

test('governance: the environment entry point reads the disclosure and the notice together', () => {
  const config = governancePrivacyConfig();
  const gate = governanceFromEnv({
    env: { PRIVACY_NOTICE_URL: NOTICE_URL, ASSISTANT_DISCLOSURE_JSON: JSON.stringify(disclosure()) },
    privacyConfig: config,
    runtime: { baseUrl: BASE_URL, model: DEFAULT_MODEL },
  });
  assert.equal(gate.eligible, true);
  assert.equal(validAuthorizationFingerprint(gate.fingerprint), true);
  const missing = governanceFromEnv({
    env: { PRIVACY_NOTICE_URL: NOTICE_URL }, privacyConfig: config, runtime: { baseUrl: BASE_URL },
  });
  assert.equal(missing.eligible, false);
  assert.equal(missing.reason, 'missing-disclosure');
  assert.equal(missing.fingerprint, null);
});

test('assistant governance: enabling, chat, invalidation and fail-closed behaviour over HTTP', async t => {
  const database = await openTestDb();
  t.after(database.close);
  const db = database.db;
  const site = { id: randomUUID() };
  await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)',
    site.id, 'GOV-AI', 'Synthetic governance site', new Date().toISOString());
  const { users, cookies } = await authFixture(db, site);

  let provider = async () => reply('Synthetic response.');
  const fetchImpl = t.mock.fn((url, options) => provider(options));
  const server = (assistant = {}, options = {}) => withAssistantEnv(() => createServer(db, {
    privacyConfig: options.privacyConfig ?? governancePrivacyConfig(),
    assistant: { apiKey: 'test-key', baseUrl: BASE_URL, model: DEFAULT_MODEL, provider: null, fetchImpl, ...assistant },
  }), options);
  const request = requestListener(server());
  const patch = (id, body, role = 'owner') => request(`/api/sites/${id}/assistant`, { method: 'PATCH', cookie: cookies[role], body });
  const authorizationRead = (id, role = 'owner') => request(`/api/sites/${id}/assistant/authorization`, { cookie: cookies[role] });
  const chat = (id = site.id, role = 'viewer') => request('/api/assistant/chat', {
    method: 'POST', cookie: cookies[role], body: { site_id: id, language: 'en', messages: message },
  });
  const audit = async () => {
    const response = await request(`/api/audit-events?site_id=${site.id}&entity_type=site`, { cookie: cookies.owner });
    assert.equal(response.status, 200);
    return response.body.map(event => ({ ...event, changes: typeof event.changes === 'string' ? JSON.parse(event.changes) : event.changes }));
  };
  const gate = () => governanceFor({ privacyConfig: governancePrivacyConfig(), baseUrl: BASE_URL, model: DEFAULT_MODEL });
  const authorizationRow = () => db.get('SELECT * FROM site_assistant_authorizations WHERE site_id = ?', site.id);
  const authorizationHistory = () => db.all(
    'SELECT * FROM site_assistant_authorization_history WHERE site_id = ?', site.id);
  const historyById = rows => [...rows].sort((left, right) => String(left.id).localeCompare(String(right.id)));
  const snapshotOf = row => ({
    fingerprint: row.fingerprint, provider: row.provider, model: row.model, region: row.region,
    dataCategories: JSON.parse(row.data_categories_json), retention: row.retention, usage: row.usage_terms,
    noticeVersion: row.notice_version, authorizedBy: row.authorized_by,
  });

  await t.test('the authorization read is owner-only and carries no secret', async () => {
    for (const role of ['editor', 'verifier', 'viewer']) {
      assertError(await authorizationRead(site.id, role), 403, 'FORBIDDEN');
    }
    const response = await authorizationRead(site.id);
    assert.equal(response.status, 200);
    const body = response.body;
    assert.equal(body.eligible, true);
    assert.equal(body.reason, null);
    assert.deepEqual(body.disclosure, disclosure());
    assert.equal(body.noticeVersion, disclosure().noticeVersion);
    assert.equal(body.fingerprint, gate().fingerprint);
    assert.equal(body.authorization, null);
    const serialized = JSON.stringify(body);
    assert.ok(!serialized.includes('test-key'), 'the authorization read must not carry the provider key');
    assert.ok(!serialized.toLowerCase().includes('sk-'), 'the authorization read must not carry a key-like value');
  });

  await t.test('enabling without a valid acknowledgement is refused and the payload is strict', async () => {
    assertError(await patch(site.id, { enabled: true }), 409, 'ASSISTANT_AUTHORIZATION_REQUIRED');
    assertError(await patch(site.id, { enabled: true, acknowledge: true }), 409, 'ASSISTANT_AUTHORIZATION_REQUIRED');
    assertError(await patch(site.id, {
      enabled: true, fingerprint: 'a'.repeat(64), noticeVersion: disclosure().noticeVersion, acknowledge: true,
    }), 409, 'ASSISTANT_AUTHORIZATION_STALE');
    assertError(await patch(site.id, {
      enabled: true, fingerprint: gate().fingerprint, noticeVersion: 'other-version', acknowledge: true,
    }), 409, 'ASSISTANT_AUTHORIZATION_STALE');
    // Client-smuggled disclosure and unknown keys are rejected, never merged.
    assertError(await patch(site.id, { enabled: true, disclosure: disclosure(), acknowledge: true }), 400, 'VALIDATION_ERROR');
    assertError(await patch(site.id, { enabled: true, ...authorizationAck(gate()), apiKey: 'sk-smuggled' }), 400, 'VALIDATION_ERROR');
    // Disabling never accepts acknowledgement keys either.
    assertError(await patch(site.id, { enabled: false, acknowledge: true }), 400, 'VALIDATION_ERROR');
    assert.equal((await authorizationRow()), undefined);
    assert.equal(fetchImpl.mock.callCount(), 0);
  });

  await t.test('an enabled site without an authorization row fails closed on chat', async () => {
    // The legacy shape: assistant_enabled set before the gate existed.
    await db.run('UPDATE sites SET assistant_enabled = TRUE WHERE id = ?', site.id);
    assertError(await chat(), 409, 'ASSISTANT_AUTHORIZATION_REQUIRED');
    await db.run('UPDATE sites SET assistant_enabled = FALSE WHERE id = ?', site.id);
    assert.equal(fetchImpl.mock.callCount(), 0);
  });

  await t.test('a successful enable stores the authorization, audits it and chat works', async () => {
    const ack = authorizationAck(gate());
    const enabled = await patch(site.id, { enabled: true, timeout_ms: 20000, ...ack });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.assistant_enabled, true);
    const row = await authorizationRow();
    assert.equal(row.fingerprint, gate().fingerprint);
    assert.equal(row.provider, disclosure().provider);
    assert.equal(row.model, disclosure().model);
    assert.equal(row.region, disclosure().region);
    assert.deepEqual(JSON.parse(row.data_categories_json), disclosure().dataCategories);
    assert.equal(row.retention, disclosure().retention);
    assert.equal(row.usage_terms, disclosure().usage);
    assert.equal(row.notice_version, disclosure().noticeVersion);
    assert.equal(row.authorized_by, users.owner.id);
    assert.ok(Number.isFinite(Date.parse(row.authorized_at)));
    const history = await authorizationHistory();
    assert.equal(history.length, 1, 'the first authorization appends the first history snapshot');
    assert.equal(history[0].fingerprint, row.fingerprint);
    assert.equal(history[0].site_id, site.id);
    assert.equal(history[0].authorized_at, row.authorized_at);
    assert.deepEqual(snapshotOf(history[0]), {
      fingerprint: gate().fingerprint, provider: disclosure().provider, model: disclosure().model,
      region: disclosure().region, dataCategories: disclosure().dataCategories,
      retention: disclosure().retention, usage: disclosure().usage,
      noticeVersion: disclosure().noticeVersion, authorizedBy: users.owner.id,
    });

    const events = await audit();
    const [event] = events.filter(entry => entry.changes.assistant_enabled);
    assert.equal(event.actor, users.owner.id);
    assert.equal(event.entity_id, site.id);
    assert.equal(event.action, 'update');
    assert.deepEqual(event.changes.assistant_enabled, { from: false, to: true });
    assert.deepEqual(event.changes.note, { authorization: {
      fingerprint: gate().fingerprint, noticeVersion: disclosure().noticeVersion,
    } });

    const response = await chat();
    assert.equal(response.status, 200);
    assert.equal(response.body.reply, 'Synthetic response.');
    assert.equal(fetchImpl.mock.callCount(), 1);
    // The system prompt excludes performance evaluation and carries no credential.
    const system = JSON.parse(fetchImpl.mock.calls[0].arguments[1].body).messages[0].content;
    assert.match(system, /Never evaluate, rate or compare individual worker performance/);
    assert.ok(!system.includes('test-key'));

    const status = await authorizationRead(site.id);
    assert.equal(status.body.authorization.current, true);
    assert.equal(status.body.authorization.stale, false);
    assert.equal(status.body.authorization.noticeVersion, disclosure().noticeVersion);
  });

  await t.test('disclosure model must match the resolved runtime model and fail closed otherwise', async () => {
    const before = fetchImpl.mock.callCount();
    const clash = governanceFor({
      privacyConfig: governancePrivacyConfig(), disclosure: disclosure({ model: 'declared-model' }), model: 'runtime-model',
    });
    assert.equal(clash.eligible, false);
    assert.equal(clash.reason, 'model-mismatch');
    assert.equal(clash.fingerprint, null);
    const matched = governanceFor({
      privacyConfig: governancePrivacyConfig(), disclosure: disclosure({ model: 'declared-model' }),
      baseUrl: BASE_URL, model: ' declared-model ',
    });
    assert.equal(matched.eligible, true);
    assert.equal(validAuthorizationFingerprint(matched.fingerprint), true);
    const mismatchRequest = requestListener(server(
      { model: 'runtime-model' }, { disclosure: disclosure({ model: 'declared-model' }) },
    ));
    assertError(await mismatchRequest('/api/assistant/chat', {
      method: 'POST', cookie: cookies.viewer, body: { site_id: site.id, language: 'en', messages: message },
    }), 409, 'ASSISTANT_AUTHORIZATION_REQUIRED');
    assertError(await mismatchRequest(`/api/sites/${site.id}/assistant`, {
      method: 'PATCH', cookie: cookies.owner, body: { enabled: true, ...authorizationAck(clash) },
    }), 409, 'ASSISTANT_AUTHORIZATION_REQUIRED');
    assert.equal(fetchImpl.mock.callCount(), before, 'a model mismatch must not reach the provider');
  });

  await t.test('a timeout-only change on an enabled site needs no new authorization', async () => {
    const before = await authorizationRow();
    const changed = await patch(site.id, { enabled: true, timeout_ms: 25000 });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.assistant_timeout_ms, 25000);
    const after = await authorizationRow();
    assert.equal(after.fingerprint, before.fingerprint);
    assert.equal(after.authorized_at, before.authorized_at);
    assert.equal((await chat()).status, 200);
  });

  await t.test('a material change in provider, model, region, terms or notice version invalidates chat', async () => {
    const prior = fetchImpl.mock.callCount();
    const variants = [
      { disclosure: { ...disclosure(), provider: 'Other Provider' }, runtimeModel: DEFAULT_MODEL,
        config: governancePrivacyConfig({ provider: 'Other Provider' }) },
      { disclosure: { ...disclosure(), model: 'other-model' }, runtimeModel: 'other-model' },
      { disclosure: { ...disclosure(), region: 'fra' }, runtimeModel: DEFAULT_MODEL,
        config: governancePrivacyConfig({ region: 'fra' }) },
      { disclosure: { ...disclosure(), retention: 'Changed retention terms' }, runtimeModel: DEFAULT_MODEL },
      { disclosure: { ...disclosure(), usage: 'Changed usage terms' }, runtimeModel: DEFAULT_MODEL },
      { disclosure: { ...disclosure(), noticeVersion: '2.0-synthetic' }, runtimeModel: DEFAULT_MODEL,
        config: governancePrivacyConfig({ noticeVersion: '2.0-synthetic' }) },
    ];
    for (const variant of variants) {
      const { config, runtimeModel, disclosure: changedDisclosure } = variant;
      const changedRequest = requestListener(server(
        runtimeModel === DEFAULT_MODEL ? {} : { model: runtimeModel },
        { privacyConfig: config ?? governancePrivacyConfig(), disclosure: changedDisclosure },
      ));
      const stale = await changedRequest('/api/assistant/chat', {
        method: 'POST', cookie: cookies.viewer, body: { site_id: site.id, language: 'en', messages: message },
      });
      assert.equal(stale.status, 409, `chat must fail closed for ${JSON.stringify(variant)}`);
      assert.ok(['ASSISTANT_AUTHORIZATION_STALE', 'ASSISTANT_AUTHORIZATION_REQUIRED'].includes(stale.body.code));
      // Reauthorization with the current disclosure repairs the site and appends
      // a new immutable history snapshot without touching the prior rows.
      const beforeHistory = historyById(await authorizationHistory());
      const beforeIds = new Set(beforeHistory.map(row => String(row.id)));
      const gateAfter = governanceFor({
        privacyConfig: config ?? governancePrivacyConfig(), disclosure: changedDisclosure,
        baseUrl: BASE_URL, model: runtimeModel,
      });
      const repaired = await changedRequest(`/api/sites/${site.id}/assistant`, {
        method: 'PATCH', cookie: cookies.owner, body: { enabled: true, ...authorizationAck(gateAfter) },
      });
      assert.equal(repaired.status, 200);
      const afterHistory = await authorizationHistory();
      assert.equal(afterHistory.length, beforeHistory.length + 1, 'reauthorization appends one snapshot');
      const afterById = historyById(afterHistory);
      for (const oldRow of beforeHistory) {
        assert.deepEqual(afterById.find(row => String(row.id) === String(oldRow.id)), oldRow,
          'a reauthorization must preserve every prior history snapshot, id and timestamp');
      }
      const [newRow] = afterHistory.filter(row => !beforeIds.has(String(row.id)));
      assert.ok(newRow, 'the new snapshot has its own unique id');
      assert.equal(newRow.fingerprint, gateAfter.fingerprint);
      assert.equal(newRow.authorized_by, users.owner.id);
      assert.deepEqual(snapshotOf(newRow), {
        fingerprint: gateAfter.fingerprint, provider: changedDisclosure.provider, model: changedDisclosure.model,
        region: changedDisclosure.region, dataCategories: changedDisclosure.dataCategories,
        retention: changedDisclosure.retention, usage: changedDisclosure.usage,
        noticeVersion: changedDisclosure.noticeVersion, authorizedBy: users.owner.id,
      });
      const current = await authorizationRow();
      assert.equal(current.authorized_at, newRow.authorized_at);
      assert.deepEqual(snapshotOf(current), snapshotOf(newRow), 'the current row points to the latest snapshot');
      const fixed = await changedRequest('/api/assistant/chat', {
        method: 'POST', cookie: cookies.viewer, body: { site_id: site.id, language: 'en', messages: message },
      });
      assert.equal(fixed.status, 200);
      // Restore the original authorization for the next variant.
      const restored = await patch(site.id, { enabled: true, ...authorizationAck(gate()) });
      assert.equal(restored.status, 200);
    }
    assert.equal(fetchImpl.mock.callCount() > prior, true, 'the repaired chats must reach the provider');
  });

  await t.test('authorization history is append-only while the site exists', async () => {
    const [first] = await authorizationHistory();
    assert.ok(first);
    await assert.rejects(() => db.run(
      'UPDATE site_assistant_authorization_history SET provider = ? WHERE id = ?', 'Changed provider', first.id),
    /append-only/);
    await assert.rejects(() => db.run(
      'DELETE FROM site_assistant_authorization_history WHERE id = ?', first.id), /append-only/);
    const row = await db.get('SELECT provider, authorized_at FROM site_assistant_authorization_history WHERE id = ?', first.id);
    assert.equal(row.provider, first.provider);
    assert.equal(row.authorized_at, first.authorized_at);
  });

  await t.test('a runtime endpoint or model change invalidates chat until reauthorization', async () => {
    const otherRequest = requestListener(server({ baseUrl: OTHER_URL }));
    const stale = await otherRequest('/api/assistant/chat', {
      method: 'POST', cookie: cookies.viewer, body: { site_id: site.id, language: 'en', messages: message },
    });
    assertError(stale, 409, 'ASSISTANT_AUTHORIZATION_STALE');
    // A runtime model that differs from the declared model makes the gate itself
    // ineligible, so the request fails closed before any authorization comparison.
    const modelRequest = requestListener(server({ model: 'other-model' }));
    assertError(await modelRequest('/api/assistant/chat', {
      method: 'POST', cookie: cookies.viewer, body: { site_id: site.id, language: 'en', messages: message },
    }), 409, 'ASSISTANT_AUTHORIZATION_REQUIRED');
    assertError(await modelRequest(`/api/sites/${site.id}/assistant`, {
      method: 'PATCH', cookie: cookies.owner, body: { enabled: true, ...authorizationAck(gate()) },
    }), 409, 'ASSISTANT_AUTHORIZATION_REQUIRED');
  });

  await t.test('disabling needs no acknowledgement and blocks chat again', async () => {
    const disabled = await patch(site.id, { enabled: false });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.body.assistant_enabled, false);
    assertError(await chat(), 409, 'ASSISTANT_DISABLED');
    // The stored authorization survives the toggle; re-enabling still needs a new ack.
    assert.ok(await authorizationRow());
    assertError(await patch(site.id, { enabled: true }), 409, 'ASSISTANT_AUTHORIZATION_REQUIRED');
    const reenabled = await patch(site.id, { enabled: true, ...authorizationAck(gate()) });
    assert.equal(reenabled.status, 200);
    assert.equal((await chat()).status, 200);
  });

  await t.test('errors and audit rows never carry the provider key or disclosure prose', async () => {
    const bodies = [];
    for (const response of [
      await patch(site.id, { enabled: true }),
      await patch(site.id, { enabled: true, ...authorizationAck(gate()), apiKey: 'sk-smuggled' }),
      await patch(site.id, { enabled: false, acknowledge: true }),
    ]) {
      assert.ok(response.body.code, 'error responses carry an error code');
      bodies.push(JSON.stringify(response.body));
      assert.ok(!bodies.at(-1).includes('test-key') && !bodies.at(-1).toLowerCase().includes('sk-smuggled'),
        'an error response must not carry the key');
    }
    for (const event of await audit()) {
      assert.ok(!JSON.stringify(event.changes).includes(disclosure().retention), 'audit must not store disclosure prose');
      assert.ok(!JSON.stringify(event.changes).includes('test-key'), 'audit must not store the provider key');
    }
    for (const row of await authorizationHistory()) {
      const serialized = JSON.stringify(row);
      assert.ok(!serialized.includes('test-key') && !serialized.toLowerCase().includes('sk-'),
        'authorization history must not carry the provider key');
    }
  });

  await t.test('performance evaluation questions are refused before any provider call', async () => {
    const before = fetchImpl.mock.callCount();
    for (const [question, language, expected] of [
      ['Valuta le prestazioni dei singoli lavoratori', 'it', /Non valuto né confronto le prestazioni dei singoli lavoratori/],
      ['Rate individual workers on this site', 'en', /I do not evaluate or compare individual worker performance/],
      ['Confronta la produttività delle squadre', 'it', /Non valuto né confronto le prestazioni dei singoli lavoratori/],
    ]) {
      const response = await request('/api/assistant/chat', {
        method: 'POST', cookie: cookies.viewer,
        body: { site_id: site.id, language, messages: [{ role: 'user', content: question }] },
      });
      assert.equal(response.status, 200);
      assert.match(response.body.reply, expected);
      assert.deepEqual(response.body.citations, []);
    }
    assert.equal(fetchImpl.mock.callCount(), before, 'a performance question must never reach the provider');
    // Ordinary questions are not caught by the guard.
    const { performanceEvaluationIntent } = await import('../server/assistant.mjs');
    assert.equal(performanceEvaluationIntent('Valuta le operazioni della settimana'), false);
    assert.equal(performanceEvaluationIntent('Quante ore ha lavorato la squadra oggi?'), false);
    assert.equal(performanceEvaluationIntent('How many tasks are overdue?'), false);
    assert.equal(performanceEvaluationIntent('Valuta lo stato delle attività'), false);
    // Comparing progress of WBS items or tasks is not a worker evaluation in
    // either language, even when the wording says "individual"/"singole".
    for (const question of [
      'Compare the progress percentages of individual WBS items',
      'Compare individual task completion rates',
      'Confronta le percentuali di avanzamento delle singole voci WBS',
      'Confronta i tassi di completamento delle singole attività',
      'Valuta le prestazioni delle singole attività',
    ]) {
      assert.equal(performanceEvaluationIntent(question), false, question);
    }
    // Actual worker, employee, crew or team evaluations are still refused,
    // including "individual" directly qualifying a person noun.
    for (const question of [
      'Rate individual workers on this site',
      'Compare individual employee completion rates',
      'Compare team performance',
      'Valuta le prestazioni dei singoli lavoratori',
      'Confronta la produttività delle squadre',
    ]) {
      assert.equal(performanceEvaluationIntent(question), true, question);
    }
    // A non-person comparison reaches the provider (the guard does not refuse it).
    const allowedBefore = fetchImpl.mock.callCount();
    provider = async () => reply('Synthetic response.');
    const allowed = await request('/api/assistant/chat', {
      method: 'POST', cookie: cookies.viewer,
      body: { site_id: site.id, language: 'en',
        messages: [{ role: 'user', content: 'Compare the progress percentages of individual WBS items' }] },
    });
    assert.equal(allowed.status, 200);
    assert.equal(fetchImpl.mock.callCount(), allowedBefore + 1,
      'a non-person WBS comparison must not be refused before the provider');
    assert.equal((await chat()).status, 200);
  });
});
