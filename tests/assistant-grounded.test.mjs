import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSite, updateSiteAssistant } from '../server/repository.mjs';
import { assistantApiKey, assistantProviderConfig, chat as chatDirect, claimGuard, dataIntent, requestedFamilies, requestedPeriods } from '../server/assistant.mjs';
import { authFixture } from './helpers/auth.mjs';
import { openSqliteTestDb } from './helpers/db.mjs';
import { authorizationAck, governanceFor, governancePrivacyConfig } from './helpers/assistant-governance.mjs';

// Fixed instant: in Europe/Rome this is 2026-12-02, a Wednesday. Its Monday-based week
// runs from 2026-11-30 to 2026-12-06.
const NOW = new Date('2026-12-02T10:00:00.000Z');

const reply = message => ({ ok: true, json: async () => ({ model: 'fake', choices: [{ message }], usage: { total_tokens: 10 } }) });
const toolCall = (name, args) => ({ id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
// The gate the enable and the chat calls agree on: the legacy endpoint origin,
// the default model, no provider routing. Every direct chat call receives it
// explicitly instead of relying on process-wide assistant environment variables.
const gate = governanceFor({ privacyConfig: governancePrivacyConfig() });
const chat = (db, input, options = {}) => chatDirect(db, input, { governance: gate, ...options });

async function fixture() {
  const database = await openSqliteTestDb();
  const db = database.db;
  const auth = await authFixture(db);
  const site = await createSite(db, { code: randomUUID(), name: 'Synthetic grounded site' });
  for (const role of ['owner', 'viewer']) await db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, auth.users[role].id, role);
  await updateSiteAssistant(db, site.id, { enabled: true, ...authorizationAck(gate) }, auth.users.owner, gate);

  const createdAt = '2026-11-01T08:00:00.000Z';
  await db.run(`INSERT INTO deviations (id, site_id, deviation_no, title, status, creation_date, created_at)
    VALUES (?, ?, 'DEV-701', 'Synthetic open deviation', 'open', '2026-12-01', ?)`, randomUUID(), site.id, createdAt);
  await db.run(`INSERT INTO deviations (id, site_id, deviation_no, title, status, creation_date, created_at)
    VALUES (?, ?, 'DEV-702', 'Synthetic closed deviation', 'closed', '2026-11-02', ?)`, randomUUID(), site.id, createdAt);

  await db.run(`INSERT INTO diary (id, site_id, operational_date, shift, actual, created_at)
    VALUES (?, ?, '2026-12-02', 'day', 'Concrete pour', ?)`, randomUUID(), site.id, createdAt);
  await db.run(`INSERT INTO diary (id, site_id, operational_date, shift, actual, created_at)
    VALUES (?, ?, '2026-11-25', 'day', 'Excavation', ?)`, randomUUID(), site.id, createdAt);

  const item = randomUUID();
  await db.run(`INSERT INTO site_progress_items (id, site_id, description, source_row, created_at)
    VALUES (?, ?, 'Synthetic item', 1, ?)`, item, site.id, createdAt);
  for (const [day, hours] of [['2026-12-02', 4], ['2026-11-20', 3]]) {
    const workDay = randomUUID();
    await db.run(`INSERT INTO work_days (id, site_id, operational_date, shift, created_at)
      VALUES (?, ?, ?, 'day', ?)`, workDay, site.id, day, createdAt);
    await db.run(`INSERT INTO time_bookings (id, site_id, work_day_id, site_progress_item_id, hours, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`, randomUUID(), site.id, workDay, item, hours, createdAt);
  }
  return { db, auth, site, close: database.close };
}

function provider(responses) {
  const bodies = [];
  const fetchImpl = async (url, options) => {
    bodies.push(JSON.parse(options.body));
    const next = responses[bodies.length - 1];
    if (!next) throw new Error(`Unexpected provider call ${bodies.length}`);
    return reply(next);
  };
  return { bodies, fetchImpl };
}

const ask = (db, site, user, content, language, options) => chat(db,
  { siteId: site.id, user, messages: [{ role: 'user', content }], language },
  { governance: gate, ...options });

test('assistant: ASSISTANT_API_KEY wins over the legacy variable and each works alone', async t => {
  assert.equal(assistantApiKey({ ASSISTANT_API_KEY: 'current', DEEPSEEK_API_KEY: 'legacy' }), 'current');
  assert.equal(assistantApiKey({ DEEPSEEK_API_KEY: 'legacy' }), 'legacy');
  assert.equal(assistantApiKey({ ASSISTANT_API_KEY: '   ', DEEPSEEK_API_KEY: 'legacy' }), 'legacy');
  assert.equal(assistantApiKey({ DEEPSEEK_API_KEY: 'legacy', ASSISTANT_BASE_URL: 'https://eu.example.invalid/v1' }), '');
  assert.equal(assistantApiKey({}), '');

  const { db, auth, site, close } = await fixture();
  const environment = ['ASSISTANT_API_KEY', 'DEEPSEEK_API_KEY', 'ASSISTANT_BASE_URL'].map(name => [name, process.env[name]]);
  t.after(async () => {
    for (const [name, value] of environment) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await close();
  });
  const sent = [];
  const fetchImpl = async (url, options) => {
    sent.push(options.headers.Authorization);
    return reply({ role: 'assistant', content: 'ok' });
  };

  process.env.ASSISTANT_BASE_URL = 'https://provider.example.invalid/v1';
  process.env.ASSISTANT_API_KEY = 'current-key';
  process.env.DEEPSEEK_API_KEY = 'legacy-key';
  await ask(db, site, auth.users.viewer, 'x', 'it', { fetchImpl, now: NOW });
  assert.equal(sent.at(-1), 'Bearer current-key');

  delete process.env.ASSISTANT_API_KEY;
  process.env.ASSISTANT_BASE_URL = 'https://api.deepseek.com/v1';
  await ask(db, site, auth.users.viewer, 'x', 'it', { fetchImpl, now: NOW });
  assert.equal(sent.at(-1), 'Bearer legacy-key');
});

test('assistant: selects the destination for each credential source', () => {
  const config = env => assistantProviderConfig({ env });
  assert.deepEqual(config({ ASSISTANT_API_KEY: 'generic' }),
    { key: 'generic', baseUrl: null, source: 'env', mismatch: false });
  assert.deepEqual(config({ ASSISTANT_API_KEY: 'generic', ASSISTANT_BASE_URL: 'https://eu.example.invalid/v1' }),
    { key: 'generic', baseUrl: 'https://eu.example.invalid/v1', source: 'env', mismatch: false });
  assert.deepEqual(config({ ASSISTANT_API_KEY: 'generic', DEEPSEEK_API_KEY: 'legacy' }),
    { key: 'generic', baseUrl: null, source: 'env', mismatch: false });
  assert.deepEqual(config({ DEEPSEEK_API_KEY: 'legacy' }),
    { key: 'legacy', baseUrl: 'https://api.deepseek.com', source: 'legacy', mismatch: false });
  for (const baseUrl of ['https://api.deepseek.com/v1', 'https://API.DEEPSEEK.COM/v1?example=1']) {
    assert.deepEqual(config({ DEEPSEEK_API_KEY: 'legacy', ASSISTANT_BASE_URL: baseUrl }),
      { key: 'legacy', baseUrl, source: 'legacy', mismatch: false });
  }
  assert.deepEqual(config({}), { key: '', baseUrl: null, source: 'legacy', mismatch: false });
  assert.deepEqual(config({ DEEPSEEK_API_KEY: '   ', ASSISTANT_BASE_URL: 'https://eu.example.invalid/v1' }),
    { key: '', baseUrl: 'https://eu.example.invalid/v1', source: 'legacy', mismatch: false });

  const env = { ASSISTANT_API_KEY: 'generic', DEEPSEEK_API_KEY: 'legacy', ASSISTANT_BASE_URL: 'https://eu.example.invalid/v1' };
  // An explicit key always follows the environment endpoint unless one is passed: unchanged.
  assert.deepEqual(assistantProviderConfig({ apiKey: 'option', env }),
    { key: 'option', baseUrl: 'https://eu.example.invalid/v1', source: 'option', mismatch: false });
  assert.deepEqual(assistantProviderConfig({ apiKey: 'option', baseUrl: 'https://option.example.invalid/v1', env }),
    { key: 'option', baseUrl: 'https://option.example.invalid/v1', source: 'option', mismatch: false });
  assert.deepEqual(assistantProviderConfig({ apiKey: 'option', env: {} }),
    { key: 'option', baseUrl: 'https://api.deepseek.com', source: 'option', mismatch: false });
});

test('assistant: refuses a legacy key with an invalid or non-DeepSeek base URL', () => {
  for (const baseUrl of [
    'https://eu.example.invalid/v1',
    'http://api.deepseek.com',
    'https://api.deepseek.com.evil.example',
    'https://evil.example/api.deepseek.com',
    'https://api.deepseek.com@evil.example/v1',
    '//api.deepseek.com/v1',
    '   ',
  ]) {
    assert.deepEqual(assistantProviderConfig({ env: { DEEPSEEK_API_KEY: 'legacy', ASSISTANT_BASE_URL: baseUrl } }),
      { key: '', baseUrl: null, source: 'legacy', mismatch: true }, JSON.stringify(baseUrl));
  }
});

test('assistant: checks the credential and endpoint before calling the provider', async t => {
  const { db, auth, site, close } = await fixture();
  const environment = ['ASSISTANT_API_KEY', 'DEEPSEEK_API_KEY', 'ASSISTANT_BASE_URL'].map(name => [name, process.env[name]]);
  t.after(async () => {
    for (const [name, value] of environment) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await close();
  });
  const urls = [];
  const fetchImpl = async url => { urls.push(url); return reply({ role: 'assistant', content: 'ok' }); };

  process.env.ASSISTANT_API_KEY = 'generic-key';
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.ASSISTANT_BASE_URL;
  await assert.rejects(() => ask(db, site, auth.users.viewer, 'x', 'it', { fetchImpl, now: NOW }),
    { status: 503, code: 'ASSISTANT_NOT_CONFIGURED' });
  assert.deepEqual(urls, []);

  delete process.env.ASSISTANT_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'legacy-key';
  process.env.ASSISTANT_BASE_URL = 'https://eu.example.invalid/v1';
  await assert.rejects(() => ask(db, site, auth.users.viewer, 'x', 'it', { fetchImpl, now: NOW }),
    { status: 503, code: 'ASSISTANT_CREDENTIAL_MISMATCH' });
  assert.deepEqual(urls, []);

  await ask(db, site, auth.users.viewer, 'x', 'it', { fetchImpl, apiKey: 'option-key', baseUrl: 'https://api.deepseek.com/v1', now: NOW });
  assert.deepEqual(urls, ['https://api.deepseek.com/v1/chat/completions']);

  process.env.ASSISTANT_API_KEY = 'generic-key';
  await ask(db, site, auth.users.viewer, 'x', 'it', { fetchImpl, now: NOW });
  assert.equal(urls.at(-1), 'https://eu.example.invalid/v1/chat/completions');

  delete process.env.ASSISTANT_API_KEY;
  delete process.env.ASSISTANT_BASE_URL;
  await ask(db, site, auth.users.viewer, 'x', 'it', { fetchImpl, now: NOW });
  assert.equal(urls.at(-1), 'https://api.deepseek.com/chat/completions');
});

test('assistant: "today" resolves to the site calendar date and filters the diary (IT)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const { bodies, fetchImpl } = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'diary', period: 'today' })] },
    { role: 'assistant', content: 'Oggi risulta la gettata [2026-12-02].' },
  ]);
  const result = await ask(db, site, auth.users.viewer, 'Cosa è stato registrato oggi in diario?', 'it',
    { fetchImpl, apiKey: 'test-key', now: NOW });

  assert.equal(bodies[0].tool_choice, 'required');
  assert.match(bodies[0].messages[0].content, /Oggi è il 2026-12-02\./);
  assert.match(bodies[0].messages[0].content, /Europe\/Rome/);
  const outcome = JSON.parse(bodies[1].messages.at(-1).content);
  assert.deepEqual(outcome.period, { from: '2026-12-02', to: '2026-12-02' });
  assert.deepEqual(outcome.rows.map(row => row.operational_date), ['2026-12-02']);
  assert.match(result.reply, /2026-12-02/);
});

test('assistant: "this week" resolves to Monday–Sunday and filters the count (EN)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const { bodies, fetchImpl } = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', period: 'this_week' })] },
    { role: 'assistant', content: 'One deviation was created this week.' },
  ]);
  await ask(db, site, auth.users.viewer, 'How many deviations were created this week?', 'en',
    { fetchImpl, apiKey: 'test-key', now: NOW });

  assert.match(bodies[0].messages[0].content, /Today is 2026-12-02\./);
  const outcome = JSON.parse(bodies[1].messages.at(-1).content);
  assert.deepEqual(outcome.period, { from: '2026-11-30', to: '2026-12-06' });
  assert.equal(outcome.total, 1);
});

test('assistant: "this week" filters booked hours by the work day (IT)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const { bodies, fetchImpl } = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('sum_hours', { period: 'this_week' })] },
    { role: 'assistant', content: 'Questa settimana sono 4 ore.' },
  ]);
  await ask(db, site, auth.users.viewer, 'Quante ore sono state prenotate questa settimana?', 'it',
    { fetchImpl, apiKey: 'test-key', now: NOW });

  const outcome = JSON.parse(bodies[1].messages.at(-1).content);
  assert.deepEqual(outcome.period, { from: '2026-11-30', to: '2026-12-06' });
  assert.equal(outcome.total_hours, 4);
});

test('assistant: a successful empty search always answers "no such data in this site"', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  for (const [language, question, fabricated, expected] of [
    ['it', 'Ci sono deviazioni rifiutate?', 'Ci sono 3 deviazioni rifiutate.', /^non risulta nei dati di questo cantiere$/],
    ['en', 'Are there any rejected deviations?', 'There are three rejected deviations.', /^no such data in this site$/],
  ]) {
    const { fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'deviations', status: 'rejected' })] },
      { role: 'assistant', content: fabricated },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.match(result.reply, expected);
    assert.deepEqual(result.citations, []);
  }
});

test('assistant: a failing tool always answers "I could not verify it"', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  for (const [language, question, expected] of [
    ['it', 'Quante deviazioni aperte ci sono?', /^non ho potuto verificarlo$/],
    ['en', 'How many open deviations are there?', /^I could not verify it$/],
  ]) {
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'unknown_family' })] },
      { role: 'assistant', content: 'There are two open deviations.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.match(result.reply, expected);
    assert.deepEqual(result.citations, []);
    assert.equal(JSON.parse(bodies[1].messages.at(-1).content).error, 'UNKNOWN_FAMILY');
  }
});

test('assistant: navigation questions are answered directly, without forcing a tool', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const { bodies, fetchImpl } = provider([{ role: 'assistant', content: 'Apri la vista Deviazioni dal menu.' }]);
  const result = await ask(db, site, auth.users.viewer, 'Come si usa la schermata delle deviazioni?', 'it',
    { fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(bodies[0].tool_choice, 'auto');
  assert.equal(result.reply, 'Apri la vista Deviazioni dal menu.');
});

test('assistant: data intent separates site questions from navigation', () => {
  for (const question of ['Quante deviazioni sono aperte?', 'Cosa è in ritardo in questo cantiere?',
    'Cosa scade nei prossimi giorni?', 'Riassumi il diario della settimana.', 'Ci sono giorni senza prenotazioni?',
    'How many hours were booked this week?', 'What is due in the next days?', 'Which tasks are blocked?',
    'How are deviations distributed by area?', 'Are there days without bookings?',
    // A retrieval verb aimed at the data, with no how-to phrasing in the same question.
    'Show me the open deviations', 'Mostrami le deviazioni aperte', 'Tell me the open deviations']) {
    assert.equal(dataIntent(question), true, question);
  }
  // A data marker wins over a navigation phrase in the same question.
  for (const question of ['Help me count the open deviations', 'Come posso sapere quante deviazioni sono aperte?',
    'Where can I see how many tasks are blocked?', 'Dimmi quante deviazioni sono aperte']) {
    assert.equal(dataIntent(question), true, question);
  }
  for (const question of ['Come si usa la schermata delle deviazioni?', 'How do I create a task?',
    'Dove trovo il pulsante AI?', 'Where is the diary screen?', 'Come si usa la schermata Deviazioni?',
    // A retrieval verb opening a how-to request: the verb asks for the procedure, not the data.
    'Show me how to use the diary screen', 'Tell me how to create a task',
    'Mostrami come si usa la schermata del diario', 'Dimmi come si crea un’attività']) {
    assert.equal(dataIntent(question), false, question);
  }
});

test('assistant: a data question phrased with a navigation opening still forces a tool round', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  for (const [language, question] of [['en', 'Help me count the open deviations'],
    ['it', 'Come posso sapere quante deviazioni sono aperte?']]) {
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', status: 'open' })] },
      { role: 'assistant', content: 'One open deviation.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(bodies[0].tool_choice, 'required', question);
    assert.equal(bodies[1].messages.at(-1).role, 'tool', question);
    assert.equal(result.reply, 'One open deviation.');
  }
});

test('assistant: a how-to question about the deviations screen stays a direct answer', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const { bodies, fetchImpl } = provider([{ role: 'assistant', content: 'Apri la vista Deviazioni dal menu.' }]);
  const result = await ask(db, site, auth.users.viewer, 'Come si usa la schermata Deviazioni?', 'it',
    { fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(bodies[0].tool_choice, 'auto');
  assert.equal(result.reply, 'Apri la vista Deviazioni dal menu.');
});

test('assistant: the claim guard keeps answers grounded on successful results', () => {
  const question = 'Quali deviazioni sono aperte?';
  const calls = [{ name: 'find_records', args: { family: 'deviations', status: 'open' } },
    { name: 'count_records', args: { family: 'tasks' } }];
  const success = [{ family: 'deviations', count: 1, rows: [{ id: 'x' }] }, { family: 'tasks', total: 2 }];
  const round = (call, result) => ({ name: call.name, args: call.args, result });
  const guard = ({ calls: c = calls, results, lastRound, text = question } = {}) => claimGuard({
    reply: 'ok', lang: 'it', intent: true, question: text, calls: c, results, lastRound,
  });
  assert.equal(guard({ results: success, lastRound: [round(calls[0], success[0]), round(calls[1], success[1])] }), 'ok');
  // A recovered conversation stays usable: the earlier error is not the last round.
  assert.equal(guard({ results: [success[0], { error: 'MODULE_FORBIDDEN', message: 'x' }],
    lastRound: [round(calls[1], success[1])] }), 'ok');
  // A rejected write next to a successful search does not invalidate the finding.
  const write = { name: 'update_task', args: { id: 'x' } };
  assert.equal(guard({ results: [success[0], { error: 'UNKNOWN_TOOL', message: 'x' }],
    lastRound: [round(calls[0], success[0]), round(write, { error: 'UNKNOWN_TOOL', message: 'x' })] }), 'ok');
  // An error with nothing usable in the last round cannot support an answer.
  const emptyDeviations = { family: 'deviations', count: 0, rows: [] };
  assert.equal(guard({ results: [success[0], { error: 'MODULE_FORBIDDEN', message: 'x' }],
    lastRound: [round(calls[0], emptyDeviations), round(calls[1], { error: 'MODULE_FORBIDDEN', message: 'x' })] }),
  'non ho potuto verificarlo');
  assert.equal(claimGuard({ reply: 'ok', lang: 'it', intent: false, question, calls, results: success, lastRound: [] }), 'ok');
});

test('assistant: a successful result on another family cannot support the answer', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The diary row exists: the search succeeded and was not empty, but it is not about deviations.
  const { fetchImpl } = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'diary' })] },
    { role: 'assistant', content: 'Ci sono due deviazioni aperte.' },
  ]);
  const result = await ask(db, site, auth.users.viewer, 'Ci sono deviazioni aperte?', 'it',
    { fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(result.reply, 'non ho potuto verificarlo');
  assert.deepEqual(result.citations, []);
});

test('assistant: absence may only rest on a pertinent search with zero rows', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Pertinent question, pertinent status filter, no matching record: absence is supported.
  const absent = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', status: 'rejected' })] },
    { role: 'assistant', content: 'Ci sono molte deviazioni rifiutate.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Ci sono deviazioni rifiutate?', 'it',
    { fetchImpl: absent.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'non risulta nei dati di questo cantiere');
  assert.deepEqual(JSON.parse(absent.bodies[1].messages.at(-1).content), { family: 'deviations', total: 0 });

  // The requested status filter is missing from the call: the empty count proves nothing.
  const unfiltered = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations' })] },
    { role: 'assistant', content: 'Nessuna deviazione aperta.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Quante deviazioni aperte ci sono?', 'it',
    { fetchImpl: unfiltered.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'non ho potuto verificarlo');
});

test('assistant: a result over another period cannot support the answer', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const zeroRow = { family: 'deviations', total: 0 };
  // The question asks for this week; the successful count covers today only. An empty result
  // over the wrong window proves nothing about the requested one.
  const wrongWindow = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', period: 'today' })] },
    { role: 'assistant', content: 'Nessuna deviazione questa settimana.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Quante deviazioni ci sono questa settimana?', 'it',
    { fetchImpl: wrongWindow.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.deepEqual(JSON.parse(wrongWindow.bodies[1].messages.at(-1).content), { ...zeroRow, period: { from: '2026-12-02', to: '2026-12-02' } });
  assert.equal(first.reply, 'non ho potuto verificarlo');

  // No period at all is just as unsupported as a different one.
  const noWindow = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations' })] },
    { role: 'assistant', content: 'Nessuna deviazione questa settimana.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Quante deviazioni ci sono questa settimana?', 'it',
    { fetchImpl: noWindow.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'non ho potuto verificarlo');

  // A pertinent search over the requested week that finds nothing supports the absence.
  const correctWindow = provider([
    { role: 'assistant', content: '',
      tool_calls: [toolCall('find_records', { family: 'deviations', status: 'rejected', period: 'this_week' })] },
    { role: 'assistant', content: 'Ci sono deviazioni rifiutate questa settimana.' },
  ]);
  const third = await ask(db, site, auth.users.viewer, 'Ci sono deviazioni rifiutate questa settimana?', 'it',
    { fetchImpl: correctWindow.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(third.reply, 'non risulta nei dati di questo cantiere');
  assert.deepEqual(JSON.parse(correctWindow.bodies[1].messages.at(-1).content).period,
    { from: '2026-11-30', to: '2026-12-06' });
});

test('assistant: a subject without a read tool cannot be answered from another family', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  for (const [language, question, expected] of [['en', 'Are there inspections?', 'I could not verify it'],
    ['it', 'Ci sono ispezioni?', 'non ho potuto verificarlo']]) {
    assert.deepEqual(requestedFamilies(question), []);
    const { fetchImpl } = provider([
      // The diary has rows: the search succeeds and is not empty, but it is about another subject.
      { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'diary' })] },
      { role: 'assistant', content: 'Yes, there are three inspections.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, expected, question);
    assert.deepEqual(result.citations, []);
  }
  // A zero count on a readable family is not evidence about inspections either: the question
  // names no queryable family, so the empty result is unverified, not "no such data".
  for (const [language, question, expected] of [['en', 'Are there inspections?', 'I could not verify it'],
    ['it', 'Ci sono ispezioni?', 'non ho potuto verificarlo']]) {
    assert.deepEqual(requestedFamilies(question), []);
    assert.equal(dataIntent(question), true, question);
    const { fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'tasks' })] },
      { role: 'assistant', content: 'No, there are no inspections.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, expected, question);
    assert.deepEqual(result.citations, []);
  }
});

test('assistant: a data question with no queryable family is never answered from another family', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // A subject the assistant cannot read is not the same as an unrestricted request: a zero
  // count on another family must not become "no such data in this site".
  for (const [language, question, expected] of [['en', 'Are there non-conformities?', 'I could not verify it'],
    ['it', 'Ci sono permessi?', 'non ho potuto verificarlo']]) {
    assert.deepEqual(requestedFamilies(question), [], question);
    assert.equal(dataIntent(question), true, question);
    const { fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'tasks' })] },
      { role: 'assistant', content: 'Yes, there are three.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, expected, question);
    assert.deepEqual(result.citations, []);
  }
  // A supported family next to an unsupported subject does not make the subject readable.
  const mixed = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations' })] },
    { role: 'assistant', content: 'There are no deviations or inspections.' },
  ]);
  const result = await ask(db, site, auth.users.viewer, 'Are there inspections and deviations?', 'en',
    { fetchImpl: mixed.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(result.reply, 'I could not verify it');
});

test('assistant: a status phrase does not add the progress family', async t => {
  // "in progress" is a task status; it must not also name the progress family.
  assert.deepEqual(requestedFamilies('Are there tasks in progress?'), ['tasks']);
  assert.deepEqual(requestedFamilies('Ci sono attività in corso?'), ['tasks']);
  // A hyphenated status phrase is the same phrase: it names one family and keeps its status.
  assert.deepEqual(requestedFamilies('Are there tasks in-progress?'), ['tasks']);
  assert.deepEqual(requestedFamilies('Are there tasks work-in-progress?'), ['tasks']);
  assert.deepEqual(requestedFamilies("Come va l'avanzamento per sezione?"), ['site_progress_items']);
  assert.deepEqual(requestedFamilies('How is progress going by section?'), ['site_progress_items']);

  const { db, auth, site, close } = await fixture();
  t.after(close);
  // One family and one status, so the status filter is validated: a count of closed tasks
  // proves nothing about the tasks in progress the question asked for.
  const wrongStatus = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'tasks', status: 'closed' })] },
    { role: 'assistant', content: 'No tasks are in progress.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Are there tasks in progress?', 'en',
    { fetchImpl: wrongStatus.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'I could not verify it');

  const rightStatus = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'tasks', status: 'in_progress' })] },
    { role: 'assistant', content: 'No tasks are in progress.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Are there tasks in progress?', 'en',
    { fetchImpl: rightStatus.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'no such data in this site');

  // The hyphenated phrase keeps the same status: a closed count is still not an answer, and
  // the in-progress count is still accepted.
  const hyphenWrong = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'tasks', status: 'closed' })] },
    { role: 'assistant', content: 'No tasks are in progress.' },
  ]);
  const third = await ask(db, site, auth.users.viewer, 'Are there tasks in-progress?', 'en',
    { fetchImpl: hyphenWrong.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(third.reply, 'I could not verify it');

  const hyphenRight = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'tasks', status: 'in_progress' })] },
    { role: 'assistant', content: 'No tasks are in progress.' },
  ]);
  const fourth = await ask(db, site, auth.users.viewer, 'Are there tasks in-progress?', 'en',
    { fetchImpl: hyphenRight.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(fourth.reply, 'no such data in this site');
});

test('assistant: a zero count on another status cannot deny tasks in progress', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // A task really is in progress, so a zero count of closed tasks says nothing about the
  // status the question asked for.
  await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, status, created_at)
    VALUES (?, ?, 'Synthetic in-progress task', 'Synthetic crew', 'Synthetic checker', 'in_progress', '2026-12-01T08:00:00.000Z')`,
  randomUUID(), site.id);
  // The status phrase is not a mention of the progress family: the sentence holds one family.
  assert.deepEqual(requestedFamilies('Are there tasks in progress?'), ['tasks']);
  assert.deepEqual(requestedFamilies('Ci sono attività in corso?'), ['tasks']);
  for (const [language, question, expected] of [
    ['en', 'Are there tasks in progress?', 'I could not verify it'],
    ['it', 'Ci sono attività in corso?', 'non ho potuto verificarlo'],
  ]) {
    const { fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'tasks', status: 'closed' })] },
      { role: 'assistant', content: 'No tasks are in progress.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, expected, question);
    assert.deepEqual(result.citations, [], question);
  }

  // The count of the status the question named keeps the answer.
  const rightStatus = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'tasks', status: 'in_progress' })] },
    { role: 'assistant', content: 'One task is in progress.' },
  ]);
  const kept = await ask(db, site, auth.users.viewer, 'Are there tasks in progress?', 'en',
    { fetchImpl: rightStatus.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(kept.reply, 'One task is in progress.');
});

test('assistant: multi-part status questions accept each requested filter', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Two families, the same requested status: each filtered count answers its own part.
  const multiFamily = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'tasks', status: 'closed' }),
      toolCall('count_records', { family: 'deviations', status: 'closed' }),
    ] },
    { role: 'assistant', content: 'One closed task and one closed deviation.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'How many closed tasks and closed deviations are there?', 'en',
    { fetchImpl: multiFamily.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'One closed task and one closed deviation.');

  // One family, two requested statuses: separate filtered counts are both pertinent.
  const multiStatus = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', status: 'open' }),
      toolCall('count_records', { family: 'deviations', status: 'closed' }),
    ] },
    { role: 'assistant', content: 'One open and one closed deviation.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'How many open and closed deviations are there?', 'en',
    { fetchImpl: multiStatus.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'One open and one closed deviation.');
});

test('assistant: every requested status must be queried before claiming absence', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Only the open subset was queried: closed cost impacts may still exist.
  const partial = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'cost_impacts', status: 'open' })] },
    { role: 'assistant', content: 'There are no open or closed cost impacts.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Are there open or closed cost impacts?', 'en',
    { fetchImpl: partial.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'I could not verify it');

  // Both requested statuses queried and empty: the absence is supported.
  const full = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'cost_impacts', status: 'open' }),
      toolCall('count_records', { family: 'cost_impacts', status: 'closed' }),
    ] },
    { role: 'assistant', content: 'There are no open or closed cost impacts.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Are there open or closed cost impacts?', 'en',
    { fetchImpl: full.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'no such data in this site');
});

test('assistant: every supported status value is recognized in the question', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The UI statuses todo and submitted are valid filters: a filtered count is pertinent.
  const todo = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'tasks', status: 'todo' })] },
    { role: 'assistant', content: 'Nessuna attività da fare.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Quante attività da fare ci sono?', 'it',
    { fetchImpl: todo.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'non risulta nei dati di questo cantiere');

  const submitted = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'cost_impacts', status: 'submitted' })] },
    { role: 'assistant', content: 'No submitted cost impacts.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'How many submitted cost impacts are there?', 'en',
    { fetchImpl: submitted.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'no such data in this site');

  // The remaining UI statuses are recognized in both languages as well: a to-do task and a
  // cost impact whose notification was sent are supported filters, not unknown wording.
  for (const [language, question, family, status, expected, answer] of [
    ['en', 'How many to-do tasks are there?', 'tasks', 'todo', 'no such data in this site', 'There are none.'],
    ['en', 'How many cost impacts with a notification sent are there?', 'cost_impacts', 'notification_sent',
      'no such data in this site', 'There are none.'],
    ['it', 'Quanti impatti con notifiche inviate ci sono?', 'cost_impacts', 'notification_sent',
      'non risulta nei dati di questo cantiere', 'Non ce ne sono.'],
  ]) {
    const wording = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family, status })] },
      { role: 'assistant', content: answer },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: wording.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, expected, question);
  }

  // The wording the interface uses for the same values is recognized as well: the singular
  // "lavoro completato", "respinto" and "presentato" name a supported status.
  for (const [question, family, status] of [
    ['Quante deviazioni con lavoro completato ci sono?', 'deviations', 'work_completed'],
    ['Quante deviazioni respinte ci sono?', 'deviations', 'rejected'],
    ['Quanti impatti presentati ci sono?', 'cost_impacts', 'submitted'],
    ['Quante deviazioni approvate ci sono?', 'deviations', 'approved'],
    ['Quante attività da verificare ci sono?', 'tasks', 'to_verify'],
  ]) {
    const wording = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family, status })] },
      { role: 'assistant', content: 'Ce ne sono alcune.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, 'it',
      { fetchImpl: wording.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, 'non risulta nei dati di questo cantiere', question);
  }
});

test('assistant: a positive result on one family keeps a mixed answer', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // No rejected deviation exists, but seven hours are booked. The empty family must not
  // discard the successful total of the other family named by the same question.
  for (const [language, question] of [
    ['en', 'How many rejected deviations and how many booked hours are there?'],
    ['it', 'Quante deviazioni respinte e quante ore prenotate ci sono?'],
  ]) {
    const answer = language === 'en' ? 'No rejected deviations; 7 hours booked.'
      : 'Nessuna deviazione respinta; 7 ore prenotate.';
    const { fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'rejected' }),
        toolCall('sum_hours', {}),
      ] },
      { role: 'assistant', content: answer },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, answer, question);
  }
});

test('assistant: a factual follow-up inherits the subject from the conversation', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The follow-up names no family; the guard resolves it against the previous question.
  const { fetchImpl } = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', status: 'closed' })] },
    { role: 'assistant', content: 'One closed deviation.' },
  ]);
  const result = await chat(db, { siteId: site.id, user: auth.users.viewer, language: 'en', messages: [
    { role: 'user', content: 'How many open deviations are there?' },
    { role: 'assistant', content: 'One open deviation.' },
    { role: 'user', content: 'How many closed ones?' },
  ] }, { fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(result.reply, 'One closed deviation.');
});

test('assistant: a follow-up without a data marker keeps the conversation scope', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // A factual follow-up of a question about deviations is a data question even when it names
  // no family and no counting verb: a how-to follow-up is not.
  assert.equal(dataIntent('And the closed ones?'), false);
  const messages = [
    { role: 'user', content: 'How many open deviations are there?' },
    { role: 'assistant', content: 'One open deviation.' },
    { role: 'user', content: 'And the closed ones?' },
  ];
  // The provider answers without a tool result: the answer is not grounded.
  const ungrounded = provider([{ role: 'assistant', content: 'Two closed deviations.' }]);
  const first = await chat(db, { siteId: site.id, user: auth.users.viewer, language: 'en', messages },
    { fetchImpl: ungrounded.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(ungrounded.bodies[0].tool_choice, 'required');
  assert.equal(first.reply, 'I could not verify it');
  assert.deepEqual(first.citations, []);

  // With the borrowed family and status, the same follow-up keeps its supported answer.
  const grounded = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', status: 'closed' })] },
    { role: 'assistant', content: 'One closed deviation.' },
  ]);
  const second = await chat(db, { siteId: site.id, user: auth.users.viewer, language: 'en', messages },
    { fetchImpl: grounded.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'One closed deviation.');

  // A how-to follow-up stays a direct answer, without a forced tool round.
  const navigation = provider([{ role: 'assistant', content: 'Open the Deviations view from the menu.' }]);
  const third = await chat(db, { siteId: site.id, user: auth.users.viewer, language: 'en', messages: [
    { role: 'user', content: 'How many open deviations are there?' },
    { role: 'assistant', content: 'One open deviation.' },
    { role: 'user', content: 'How do I open that screen?' },
  ] }, { fetchImpl: navigation.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(navigation.bodies[0].tool_choice, 'auto');
  assert.equal(third.reply, 'Open the Deviations view from the menu.');
});

test('assistant: separate results answer multiple requested periods', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Only today was queried: the week part is still unanswered.
  const partial = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', period: 'today' })] },
    { role: 'assistant', content: 'No deviations today or this week.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'How many deviations today and this week?', 'en',
    { fetchImpl: partial.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'I could not verify it');

  // Each requested window has its own successful count: both answers are supported.
  const full = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', period: 'today' }),
      toolCall('count_records', { family: 'deviations', period: 'this_week' }),
    ] },
    { role: 'assistant', content: 'None today, one this week.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'How many deviations today and this week?', 'en',
    { fetchImpl: full.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'None today, one this week.');
});

test('assistant: a grouped count filtered by status covers only that status', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The grouped call is also filtered to todo: its zero says nothing about blocked tasks.
  const partial = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'tasks', status: 'todo', group_by_status: true }),
    ] },
    { role: 'assistant', content: 'There are no todo or blocked tasks.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Are there todo or blocked tasks?', 'en',
    { fetchImpl: partial.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'I could not verify it');

  const full = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'tasks', status: 'todo' }),
      toolCall('count_records', { family: 'tasks', status: 'blocked' }),
    ] },
    { role: 'assistant', content: 'There are no todo or blocked tasks.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Are there todo or blocked tasks?', 'en',
    { fetchImpl: full.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'no such data in this site');
});

test('assistant: a requested period stays with the family that names it', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Two pairs, not four: deviations today and tasks this week answer the question.
  const paired = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', period: 'today' }),
      toolCall('count_records', { family: 'tasks', period: 'this_week' }),
    ] },
    { role: 'assistant', content: 'None today and none this week.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Are there deviations today and tasks this week?', 'en',
    { fetchImpl: paired.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'no such data in this site');

  // The other family's window does not cover the pair: the calls are crossed.
  const crossed = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', period: 'this_week' }),
      toolCall('count_records', { family: 'tasks', period: 'today' }),
    ] },
    { role: 'assistant', content: 'None today and none this week.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Are there deviations today and tasks this week?', 'en',
    { fetchImpl: crossed.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'I could not verify it');

  // A family named without a period is not forced into the other family's window.
  const unrestricted = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', period: 'today' }),
      toolCall('count_records', { family: 'tasks' }),
    ] },
    { role: 'assistant', content: 'No deviations today and no tasks.' },
  ]);
  const third = await ask(db, site, auth.users.viewer, 'Are there deviations today and tasks?', 'en',
    { fetchImpl: unrestricted.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(third.reply, 'no such data in this site');

  // The same association in Italian: "oggi" belongs to the deviations, "questa settimana" to
  // the tasks.
  const italian = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', period: 'today' }),
      toolCall('count_records', { family: 'tasks', period: 'this_week' }),
    ] },
    { role: 'assistant', content: 'Nessuna deviazione oggi e nessuna attività questa settimana.' },
  ]);
  const fourth = await ask(db, site, auth.users.viewer, 'Ci sono deviazioni oggi e attività questa settimana?', 'it',
    { fetchImpl: italian.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(fourth.reply, 'non risulta nei dati di questo cantiere');
});

test('assistant: a family keeps its period in a follow-up that names none', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The follow-up names neither a family nor a period: the resolved pairs still apply, so
  // each family is answered over the window named next to it in the earlier question.
  const messages = (language) => language === 'en' ? [
    { role: 'user', content: 'Are there deviations today and tasks this week?' },
    { role: 'assistant', content: 'None today and none this week.' },
    { role: 'user', content: 'And how many?' },
  ] : [
    { role: 'user', content: 'Ci sono deviazioni oggi e attività questa settimana?' },
    { role: 'assistant', content: 'Nessuna deviazione oggi e nessuna attività questa settimana.' },
    { role: 'user', content: 'E quante sono?' },
  ];
  const paired = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', period: 'today' }),
      toolCall('count_records', { family: 'tasks', period: 'this_week' }),
    ] },
    { role: 'assistant', content: 'None today and none this week.' },
  ]);
  const first = await chat(db, { siteId: site.id, user: auth.users.viewer, language: 'en', messages: messages('en') },
    { fetchImpl: paired.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'no such data in this site');

  // The crossed windows are not the pairs the earlier question asked for.
  const crossed = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', period: 'this_week' }),
      toolCall('count_records', { family: 'tasks', period: 'today' }),
    ] },
    { role: 'assistant', content: 'None today and none this week.' },
  ]);
  const second = await chat(db, { siteId: site.id, user: auth.users.viewer, language: 'en', messages: messages('en') },
    { fetchImpl: crossed.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'I could not verify it');

  // The same follow-up in Italian.
  const italian = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', period: 'today' }),
      toolCall('count_records', { family: 'tasks', period: 'this_week' }),
    ] },
    { role: 'assistant', content: 'Nessuna deviazione oggi e nessuna attività questa settimana.' },
  ]);
  const third = await chat(db, { siteId: site.id, user: auth.users.viewer, language: 'it', messages: messages('it') },
    { fetchImpl: italian.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(third.reply, 'non risulta nei dati di questo cantiere');
});

test('assistant: status and period coverage is joint, not separate', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Two of the requested pairs are missing: the absence is not established.
  const partial = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'tasks', status: 'todo', period: 'today' }),
      toolCall('count_records', { family: 'tasks', status: 'blocked', period: 'this_week' }),
    ] },
    { role: 'assistant', content: 'There are no todo or blocked tasks today or this week.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Are there todo or blocked tasks today or this week?', 'en',
    { fetchImpl: partial.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'I could not verify it');

  const full = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'tasks', status: 'todo', period: 'today' }),
      toolCall('count_records', { family: 'tasks', status: 'todo', period: 'this_week' }),
      toolCall('count_records', { family: 'tasks', status: 'blocked', period: 'today' }),
      toolCall('count_records', { family: 'tasks', status: 'blocked', period: 'this_week' }),
    ] },
    { role: 'assistant', content: 'There are no todo or blocked tasks today or this week.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Are there todo or blocked tasks today or this week?', 'en',
    { fetchImpl: full.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'no such data in this site');
});

test('assistant: a follow-up inherits the scope through intermediate questions', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The second turn changes the status; the third changes only the period. The scope of
  // the last question is closed deviations today, not open deviations today.
  const { fetchImpl } = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', status: 'closed', period: 'today' }),
    ] },
    { role: 'assistant', content: 'None closed today.' },
  ]);
  const result = await chat(db, { siteId: site.id, user: auth.users.viewer, language: 'en', messages: [
    { role: 'user', content: 'How many open deviations are there?' },
    { role: 'assistant', content: 'One open deviation.' },
    { role: 'user', content: 'How many closed ones?' },
    { role: 'assistant', content: 'One closed deviation.' },
    { role: 'user', content: 'How many today?' },
  ] }, { fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(result.reply, 'no such data in this site');
});

test('assistant: an unlimited follow-up drops the inherited window', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The follow-up names no family and no period, but "at all"/"in generale" is the same
  // clause marker a named clause carries: the earlier "today" is not inherited, so the zero
  // of the closed deviations recorded today says nothing about the site's history.
  for (const [language, first, followUp, absent, cautious] of [
    ['en', 'Are there open deviations today?', 'Are there any closed ones at all?',
      'no such data in this site', 'I could not verify it'],
    ['it', 'Ci sono deviazioni aperte oggi?', 'Ce ne sono di chiuse in generale?',
      'non risulta nei dati di questo cantiere', 'non ho potuto verificarlo'],
  ]) {
    const messages = [
      { role: 'user', content: first },
      { role: 'assistant', content: 'One open deviation.' },
      { role: 'user', content: followUp },
    ];
    // The count over the inherited window is zero and must not be read as an absence: the
    // closed deviation of the fixture was recorded on 2026-11-02.
    const windowed = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'closed', period: 'today' })] },
      { role: 'assistant', content: absent },
    ]);
    const firstTurn = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages },
      { fetchImpl: windowed.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(firstTurn.reply, cautious, followUp);
    assert.deepEqual(firstTurn.citations, [], followUp);

    // The explicitly unlimited clause is a window-less query, and the guard asks for it.
    const unlimited = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'closed' })] },
      { role: 'assistant', content: 'One closed deviation, none today.' },
    ]);
    const secondTurn = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages },
      { fetchImpl: unlimited.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(secondTurn.reply, 'One closed deviation, none today.', followUp);
  }
});

test('assistant: a follow-up without the unlimited wording keeps the inherited window', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The same follow-up without "at all"/"in generale" still asks about the earlier window, so
  // an unrestricted count that finds the older closed deviation cannot rewrite its scope.
  for (const [language, first, followUp, absent, cautious] of [
    ['en', 'Are there open deviations today?', 'And the closed ones?',
      'no such data in this site', 'I could not verify it'],
    ['it', 'Ci sono deviazioni aperte oggi?', 'E quelle chiuse?',
      'non risulta nei dati di questo cantiere', 'non ho potuto verificarlo'],
  ]) {
    const messages = [
      { role: 'user', content: first },
      { role: 'assistant', content: 'One open deviation.' },
      { role: 'user', content: followUp },
    ];
    const windowed = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'closed', period: 'today' })] },
      { role: 'assistant', content: 'None closed today.' },
    ]);
    const kept = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages },
      { fetchImpl: windowed.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(kept.reply, absent, followUp);

    // A window-less count does not answer the inherited window.
    const unrestricted = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'closed' })] },
      { role: 'assistant', content: 'None closed today.' },
    ]);
    const narrowed = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages },
      { fetchImpl: unrestricted.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(narrowed.reply, cautious, followUp);
  }
});

test('assistant: a status belongs to the family named next to it', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Rejected deviations and closed tasks are both empty. The question never asked about
  // closed deviations, so their existence does not make the answer unverified.
  const { fetchImpl } = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', status: 'rejected' }),
      toolCall('count_records', { family: 'tasks', status: 'closed' }),
    ] },
    { role: 'assistant', content: 'No rejected deviations and no closed tasks.' },
  ]);
  const result = await ask(db, site, auth.users.viewer, 'Are there rejected deviations and closed tasks?', 'en',
    { fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(result.reply, 'no such data in this site');
});

test('assistant: a notification phrase is not also a submitted status', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const { fetchImpl } = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'cost_impacts', status: 'notification_sent' }),
    ] },
    { role: 'assistant', content: 'Nessun impatto con notifica inviata.' },
  ]);
  const result = await ask(db, site, auth.users.viewer, 'Quanti impatti con notifica inviata ci sono?', 'it',
    { fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(result.reply, 'non risulta nei dati di questo cantiere');
});

test('assistant: a narrowed count cannot prove a site-wide absence', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const question = 'Are there deviations?';
  // Unrestricted question, status-filtered zero: the rejected subset says nothing about all.
  const filtered = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', status: 'rejected' })] },
    { role: 'assistant', content: 'There are no deviations.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, question, 'en', { fetchImpl: filtered.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.deepEqual(JSON.parse(filtered.bodies[1].messages.at(-1).content), { family: 'deviations', total: 0 });
  assert.equal(first.reply, 'I could not verify it');

  // Same for a period the question did not ask for.
  const narrowedWindow = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'deviations', period: 'today' })] },
    { role: 'assistant', content: 'There are no deviations.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, question, 'en',
    { fetchImpl: narrowedWindow.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'I could not verify it');

  // The unrestricted query does answer it.
  const unrestricted = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations' })] },
    { role: 'assistant', content: 'There are two deviations.' },
  ]);
  const third = await ask(db, site, auth.users.viewer, question, 'en',
    { fetchImpl: unrestricted.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(third.reply, 'There are two deviations.');
});

test('assistant: grouped counts establish the requested status', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Grouped counts list every status, so the open count is established without a status filter.
  const grouped = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', group_by_status: true })] },
    { role: 'assistant', content: 'One deviation is open.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'How many open deviations are there?', 'en',
    { fetchImpl: grouped.fetchImpl, apiKey: 'test-key', now: NOW });
  const byStatus = JSON.parse(grouped.bodies[1].messages.at(-1).content).by_status;
  assert.equal(byStatus.find(entry => entry.status === 'open').count, 1);
  assert.equal(first.reply, 'One deviation is open.');

  // A status with no row at all is also established by grouped counts.
  const absent = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', group_by_status: true })] },
    { role: 'assistant', content: 'No rejected deviations.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'How many rejected deviations are there?', 'en',
    { fetchImpl: absent.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'No rejected deviations.');
});

test('assistant: a status filter narrows the count instead of counting every row', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const { bodies, fetchImpl } = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', status: 'open' })] },
    { role: 'assistant', content: 'Una deviazione aperta.' },
  ]);
  await ask(db, site, auth.users.viewer, 'Quante deviazioni aperte ci sono?', 'it',
    { fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(JSON.parse(bodies[1].messages.at(-1).content).total, 1);
});

test('assistant: deviation periods use site-zone timestamp boundaries', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const createdAt = '2026-11-01T08:00:00.000Z';
  // Imported deviations store instants: 2026-12-02 starts at 23:00Z on December 1 in Rome.
  const rows = [
    ['DEV-703', '2026-12-01T23:30:00.000000Z'], // 00:30 on December 2 in Rome: today
    ['DEV-704', '2026-12-02T22:59:59.000000Z'], // 23:59:59 on December 2 in Rome: today
    ['DEV-705', '2026-12-02T23:00:00.000000Z'], // 00:00 on December 3 in Rome: not today
    ['DEV-706', '2026-12-06T12:00:00.000000Z'], // Sunday: the last day of the week
  ];
  for (const [number, date] of rows) {
    await db.run(`INSERT INTO deviations (id, site_id, deviation_no, title, status, creation_date, created_at)
      VALUES (?, ?, ?, 'Synthetic boundary deviation', 'open', ?, ?)`, randomUUID(), site.id, number, date, createdAt);
  }

  const today = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'deviations', period: 'today' })] },
    { role: 'assistant', content: 'Due deviazioni oggi.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Quante deviazioni ci sono oggi?', 'it',
    { fetchImpl: today.fetchImpl, apiKey: 'test-key', now: NOW });
  const todayRows = JSON.parse(today.bodies[1].messages.at(-1).content).rows;
  assert.deepEqual(todayRows.map(row => row.deviation_no).sort(), ['DEV-703', 'DEV-704']);
  assert.equal(first.reply, 'Due deviazioni oggi.');

  // The week runs to Sunday midnight in the site zone: a Sunday record is covered, and the
  // fixture's DEV-701 (December 1) is covered too.
  const week = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', period: 'this_week' })] },
    { role: 'assistant', content: 'Cinque deviazioni questa settimana.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Quante deviazioni ci sono questa settimana?', 'it',
    { fetchImpl: week.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(JSON.parse(week.bodies[1].messages.at(-1).content).total, 5);
  assert.equal(second.reply, 'Cinque deviazioni questa settimana.');
});

test('assistant: every requested family must be queried before claiming absence', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const partial = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'cost_impacts' })] },
    { role: 'assistant', content: 'There are no cost impacts or tasks.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Are there cost impacts or tasks?', 'en',
    { fetchImpl: partial.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'I could not verify it');

  const full = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'cost_impacts' }),
      toolCall('count_records', { family: 'tasks' }),
    ] },
    { role: 'assistant', content: 'There are no cost impacts or tasks.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Are there cost impacts or tasks?', 'en',
    { fetchImpl: full.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'no such data in this site');
});

test('assistant: a text filter the question did not ask for cannot prove absence', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const narrowed = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'deviations', text: 'scaffold' })] },
    { role: 'assistant', content: 'There are no deviations.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Are there deviations?', 'en',
    { fetchImpl: narrowed.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'I could not verify it');

  // The question asked for that text, so the empty search does answer it.
  const requested = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'deviations', text: 'scaffold' })] },
    { role: 'assistant', content: 'There are no deviations about scaffold.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Are there deviations about scaffold?', 'en',
    { fetchImpl: requested.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'no such data in this site');
});

test('assistant: a status keeps the period named next to it in the same family', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Two requested pairs inside one family: open today and closed this week. The other two
  // combinations of the family's statuses and periods were never asked for.
  for (const [language, question, answer, expected] of [
    ['en', 'Are there open deviations today and closed deviations this week?',
      'None open today and none closed this week.', 'no such data in this site'],
    ['it', 'Ci sono deviazioni aperte oggi e deviazioni chiuse questa settimana?',
      'Nessuna aperta oggi e nessuna chiusa questa settimana.', 'non risulta nei dati di questo cantiere'],
  ]) {
    const { fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'open', period: 'today' }),
        toolCall('count_records', { family: 'deviations', status: 'closed', period: 'this_week' }),
      ] },
      { role: 'assistant', content: answer },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, expected, question);
  }

  // The crossed pairs are not the requested ones: the task family is empty, so the absence
  // can only rest on the two pairs the question asked for (todo today, blocked this week).
  const matched = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'tasks', status: 'todo', period: 'today' }),
      toolCall('count_records', { family: 'tasks', status: 'blocked', period: 'this_week' }),
    ] },
    { role: 'assistant', content: 'None to do today and none blocked this week.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Are there todo tasks today and blocked tasks this week?', 'en',
    { fetchImpl: matched.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'no such data in this site');

  const crossed = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'tasks', status: 'todo', period: 'this_week' }),
      toolCall('count_records', { family: 'tasks', status: 'blocked', period: 'today' }),
    ] },
    { role: 'assistant', content: 'None to do today and none blocked this week.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Are there todo tasks today and blocked tasks this week?', 'en',
    { fetchImpl: crossed.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'I could not verify it');

  // The resolved pairs survive a follow-up that names neither a status nor a period.
  const followUp = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', status: 'open', period: 'today' }),
      toolCall('count_records', { family: 'deviations', status: 'closed', period: 'this_week' }),
    ] },
    { role: 'assistant', content: 'None open today and none closed this week.' },
  ]);
  const third = await chat(db, { siteId: site.id, user: auth.users.viewer, language: 'en', messages: [
    { role: 'user', content: 'Are there open deviations today and closed deviations this week?' },
    { role: 'assistant', content: 'None open today and none closed this week.' },
    { role: 'user', content: 'And how many?' },
  ] }, { fetchImpl: followUp.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(third.reply, 'no such data in this site');
});

test('assistant: a successful filtered count is kept, not replaced', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const createdAt = '2026-12-01T08:00:00.000Z';
  await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, status, created_at)
    VALUES (?, ?, 'Synthetic todo task', 'Synthetic crew', 'Synthetic checker', 'todo', ?)`,
  randomUUID(), site.id, createdAt);
  for (const status of ['submitted', 'notification_sent']) {
    await db.run(`INSERT INTO cost_impacts (id, site_id, title, status, created_at)
      VALUES (?, ?, ?, ?, ?)`, randomUUID(), site.id, `Synthetic ${status} claim`, status, createdAt);
  }
  for (const [language, question, family, status, answer] of [
    ['it', 'Quante attività da fare ci sono?', 'tasks', 'todo', 'Una attività da fare.'],
    ['en', 'How many submitted cost impacts are there?', 'cost_impacts', 'submitted', 'One submitted cost impact.'],
    ['it', 'Quanti impatti con notifica inviata ci sono?', 'cost_impacts', 'notification_sent',
      'Un impatto con notifica inviata.'],
  ]) {
    const { fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family, status })] },
      { role: 'assistant', content: answer },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, answer, question);
  }
});

test('assistant: a crossed status-period result cannot support an answer', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // One pair per status was asked for: open today and closed this week. The calls are crossed
  // instead, and the crossed one is positive: the open deviation was recorded yesterday, so it
  // falls in this week but not today. A positive count over a window the question did not pair
  // with that status cannot keep "seven open today" standing.
  for (const [language, question, answer, expected] of [
    ['en', 'How many open deviations today and closed deviations this week?',
      'There are seven open deviations today.', 'I could not verify it'],
    ['it', 'Quante deviazioni aperte oggi e deviazioni chiuse questa settimana?',
      'Ci sono sette deviazioni aperte oggi.', 'non ho potuto verificarlo'],
  ]) {
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'open', period: 'this_week' }),
        toolCall('count_records', { family: 'deviations', status: 'closed', period: 'today' }),
      ] },
      { role: 'assistant', content: answer },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.deepEqual(JSON.parse(bodies[1].messages.at(-2).content),
      { family: 'deviations', total: 1, period: { from: '2026-11-30', to: '2026-12-06' } }, question);
    assert.equal(result.reply, expected, question);
  }

  // The pairs the question actually named answer it, and both are empty in this site.
  const matched = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', status: 'open', period: 'today' }),
      toolCall('count_records', { family: 'deviations', status: 'closed', period: 'this_week' }),
    ] },
    { role: 'assistant', content: 'None open today and none closed this week.' },
  ]);
  const result = await ask(db, site, auth.users.viewer, 'How many open deviations today and closed deviations this week?',
    'en', { fetchImpl: matched.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(result.reply, 'no such data in this site');
});

test('assistant: a clause without a period blocks a whole-question absence', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The question asks twice: open deviations today, and open deviations without a window. The
  // zero over today says nothing about the open deviation recorded yesterday, so the absence
  // stated over the whole question is not established by that one count.
  for (const [language, question, answer, expected] of [
    ['en', 'Are there open deviations today or any open deviations at all?',
      'No, there are no open deviations today.', 'I could not verify it'],
    ['it', 'Ci sono deviazioni aperte oggi o qualche deviazione aperta in assoluto?',
      'No, non ci sono deviazioni aperte oggi.', 'non ho potuto verificarlo'],
  ]) {
    const { fetchImpl } = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'open', period: 'today' })] },
      { role: 'assistant', content: answer },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, expected, question);
  }

  // The window-less query answers the second clause: a positive count keeps the reply, and two
  // zero counts support the absence the question asks about.
  const positive = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', status: 'open', period: 'today' }),
      toolCall('count_records', { family: 'deviations', status: 'open' }),
    ] },
    { role: 'assistant', content: 'One open deviation, none today.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'Are there open deviations today or any open deviations at all?',
    'en', { fetchImpl: positive.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(first.reply, 'One open deviation, none today.');

  for (const [language, question, expected] of [
    ['en', 'Are there rejected deviations today or any rejected deviations at all?', 'no such data in this site'],
    ['it', 'Ci sono deviazioni rifiutate oggi o qualche deviazione rifiutata in assoluto?',
      'non risulta nei dati di questo cantiere'],
  ]) {
    const { fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'rejected', period: 'today' }),
        toolCall('count_records', { family: 'deviations', status: 'rejected' }),
      ] },
      { role: 'assistant', content: 'None rejected today or otherwise.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, expected, question);
  }
});

test('assistant: a positive result over the wrong window does not answer the paired clause', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Seven open deviations fall in this week (one fixture row plus six more), none of them
  // today; the closed deviation predates this week. The question pairs open with today and
  // closed with this week, so the crossed counts are both wrong, even though one is positive.
  const createdAt = '2026-12-01T08:00:00.000Z';
  for (let index = 0; index < 6; index++) {
    await db.run(`INSERT INTO deviations (id, site_id, deviation_no, title, status, creation_date, created_at)
      VALUES (?, ?, ?, 'Synthetic weekly deviation', 'open', '2026-12-01', ?)`,
    randomUUID(), site.id, `DEV-71${index}`, createdAt);
  }
  const crossed = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', status: 'open', period: 'this_week' }),
      toolCall('count_records', { family: 'deviations', status: 'closed', period: 'today' }),
    ] },
    { role: 'assistant', content: 'There are seven open deviations today.' },
  ]);
  const first = await ask(db, site, auth.users.viewer, 'How many open deviations today and closed deviations this week?',
    'en', { fetchImpl: crossed.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(JSON.parse(crossed.bodies[1].messages.at(-2).content).total, 7);
  assert.equal(JSON.parse(crossed.bodies[1].messages.at(-1).content).total, 0);
  assert.equal(first.reply, 'I could not verify it');

  const crossedIt = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('count_records', { family: 'deviations', status: 'open', period: 'this_week' }),
      toolCall('count_records', { family: 'deviations', status: 'closed', period: 'today' }),
    ] },
    { role: 'assistant', content: 'Ci sono sette deviazioni aperte oggi.' },
  ]);
  const second = await ask(db, site, auth.users.viewer, 'Quante deviazioni aperte oggi e deviazioni chiuse questa settimana?',
    'it', { fetchImpl: crossedIt.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(second.reply, 'non ho potuto verificarlo');

  // The pairs the question actually named are the only ones that can support the absence:
  // open today and closed this week are both empty here.
  for (const [language, question, answer] of [
    ['en', 'How many open deviations today and closed deviations this week?', 'None open today and none closed this week.'],
    ['it', 'Quante deviazioni aperte oggi e deviazioni chiuse questa settimana?',
      'Nessuna aperta oggi e nessuna chiusa questa settimana.'],
  ]) {
    const matched = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'open', period: 'today' }),
        toolCall('count_records', { family: 'deviations', status: 'closed', period: 'this_week' }),
      ] },
      { role: 'assistant', content: answer },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: matched.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, language === 'en' ? 'no such data in this site' : 'non risulta nei dati di questo cantiere', question);
  }
});

test('assistant: a window-less clause keeps its own query apart from the windowed one', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  for (const [language, question, cautious, positive] of [
    ['en', 'Are there open deviations today or any open deviations at all?', 'I could not verify it', 'One open deviation, none today.'],
    ['it', 'Ci sono deviazioni aperte oggi o qualche deviazione aperta in assoluto?',
      'non ho potuto verificarlo', 'Una deviazione aperta, nessuna oggi.'],
  ]) {
    // Only the windowed clause was queried: the zero over today says nothing about the
    // explicitly unlimited clause, so the answer stays cautious.
    const partial = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'open', period: 'today' })] },
      { role: 'assistant', content: 'No, there are no open deviations today.' },
    ]);
    const first = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: partial.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(first.reply, cautious, question);

    // The unlimited clause has its own result and it is positive: the reply stands.
    const full = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'open', period: 'today' }),
        toolCall('count_records', { family: 'deviations', status: 'open' }),
      ] },
      { role: 'assistant', content: positive },
    ]);
    const second = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: full.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(second.reply, positive, question);
  }

  // With no open deviation anywhere, both clauses are empty and the absence is supported.
  await db.run('DELETE FROM deviations WHERE site_id = ?', site.id);
  for (const [language, question, expected] of [
    ['en', 'Are there open deviations today or any open deviations at all?', 'no such data in this site'],
    ['it', 'Ci sono deviazioni aperte oggi o qualche deviazione aperta in assoluto?',
      'non risulta nei dati di questo cantiere'],
  ]) {
    const absent = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'open', period: 'today' }),
        toolCall('count_records', { family: 'deviations', status: 'open' }),
      ] },
      { role: 'assistant', content: 'No, there are no open deviations.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: absent.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, expected, question);
  }
});

test('assistant: a status-less question keeps the windowed and unlimited clauses apart', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // No deviation exists, so the question can only end in an absence once both the windowed
  // and the unlimited clause have been queried.
  await db.run('DELETE FROM deviations WHERE site_id = ?', site.id);
  for (const [language, question, cautious, absent] of [
    ['en', 'Are there deviations today or any deviations at all?', 'I could not verify it', 'no such data in this site'],
    ['it', 'Ci sono deviazioni oggi o qualche deviazione in assoluto?',
      'non ho potuto verificarlo', 'non risulta nei dati di questo cantiere'],
  ]) {
    const partial = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations', period: 'today' })] },
      { role: 'assistant', content: 'There are no deviations today.' },
    ]);
    const first = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: partial.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(first.reply, cautious, question);

    const full = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', period: 'today' }),
        toolCall('count_records', { family: 'deviations' }),
      ] },
      { role: 'assistant', content: 'There are no deviations.' },
    ]);
    const second = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: full.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(second.reply, absent, question);
  }
});

test('assistant: a follow-up that names no period keeps the family-period pairs', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  for (const [language, first, followUp, answer, absent, cautious] of [
    ['en', 'Are there open deviations today and closed deviations this week?', 'And how many?',
      'None open today and none closed this week.', 'no such data in this site', 'I could not verify it'],
    ['it', 'Ci sono deviazioni aperte oggi e deviazioni chiuse questa settimana?', 'E quante sono?',
      'Nessuna aperta oggi e nessuna chiusa questa settimana.', 'non risulta nei dati di questo cantiere',
      'non ho potuto verificarlo'],
  ]) {
    const messages = [
      { role: 'user', content: first },
      { role: 'assistant', content: answer },
      { role: 'user', content: followUp },
    ];
    // The follow-up names no period: the resolved pairs still apply, so the matching queries
    // are the only ones that can support the absence.
    const paired = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'open', period: 'today' }),
        toolCall('count_records', { family: 'deviations', status: 'closed', period: 'this_week' }),
      ] },
      { role: 'assistant', content: 'None open today and none closed this week.' },
    ]);
    const matched = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages },
      { fetchImpl: paired.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(matched.reply, absent, followUp);

    // The crossed windows were never asked for, even though the earlier question named both.
    const crossed = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'open', period: 'this_week' }),
        toolCall('count_records', { family: 'deviations', status: 'closed', period: 'today' }),
      ] },
      { role: 'assistant', content: 'None open today and none closed this week.' },
    ]);
    const wrong = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages },
      { fetchImpl: crossed.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(wrong.reply, cautious, followUp);
  }
});

test('assistant: an unrestricted clause survives a status filter on the same family', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // No deviation is open, but one is closed: a zero over the status filter says nothing about
  // the unrestricted clause the same question asks for. The two clauses are two scopes, and
  // the absence is declared only once the wider one has been queried as well.
  await db.run('DELETE FROM deviations WHERE site_id = ?', site.id);
  await db.run(`INSERT INTO deviations (id, site_id, deviation_no, title, status, creation_date, created_at)
    VALUES (?, ?, 'DEV-707', 'Synthetic closed deviation', 'closed', '2026-12-01', '2026-11-01T08:00:00.000Z')`,
  randomUUID(), site.id);
  for (const [language, question, cautious, positive] of [
    ['en', 'Are there open deviations or any deviations at all?', 'I could not verify it',
      'One deviation is closed, none is open.'],
    ['it', 'Ci sono deviazioni aperte o qualsiasi deviazione in assoluto?',
      'non ho potuto verificarlo', 'Una deviazione chiusa, nessuna aperta.'],
  ]) {
    // Only the status-filtered clause was queried: the closed deviation stays invisible, so
    // "no such data" would deny a record that exists.
    const partial = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'open' })] },
      { role: 'assistant', content: 'No, there are no open deviations.' },
    ]);
    const first = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: partial.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(first.reply, cautious, question);
    assert.deepEqual(first.citations, [], question);

    // Both scopes have their own result: the unrestricted count is positive and the reply
    // stands. The filtered clause must not have absorbed the unlimited one.
    const full = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'open' }),
        toolCall('count_records', { family: 'deviations' }),
      ] },
      { role: 'assistant', content: positive },
    ]);
    const second = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: full.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.deepEqual(JSON.parse(full.bodies[1].messages.at(-1).content), { family: 'deviations', total: 1 }, question);
    assert.equal(second.reply, positive, question);
  }

  // With no deviation at all, both clauses are empty and the absence is established.
  await db.run('DELETE FROM deviations WHERE site_id = ?', site.id);
  for (const [language, question, absent] of [
    ['en', 'Are there open deviations or any deviations at all?', 'no such data in this site'],
    ['it', 'Ci sono deviazioni aperte o qualsiasi deviazione in assoluto?',
      'non risulta nei dati di questo cantiere'],
  ]) {
    const empty = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'open' }),
        toolCall('count_records', { family: 'deviations' }),
      ] },
      { role: 'assistant', content: 'No, there are no deviations.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: empty.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, absent, question);
  }
});

test('assistant: a positive count cannot stand for a clause that was never queried', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Seven open deviations exist (one fixture row plus six) and no task at all. One successful
  // count of the open deviations leaves the closed tasks unqueried, so a reply that also states
  // "0 closed tasks" asserts a fact no tool result supports.
  const createdAt = '2026-12-01T08:00:00.000Z';
  for (let index = 0; index < 6; index++) {
    await db.run(`INSERT INTO deviations (id, site_id, deviation_no, title, status, creation_date, created_at)
      VALUES (?, ?, ?, 'Synthetic weekly deviation', 'open', '2026-12-01', ?)`,
    randomUUID(), site.id, `DEV-72${index}`, createdAt);
  }
  for (const [language, question, answer, cautious] of [
    ['en', 'How many open deviations and closed tasks are there?',
      'There are 7 open deviations and 0 closed tasks.', 'I could not verify it'],
    ['it', 'Quante deviazioni aperte e attività chiuse ci sono?',
      'Ci sono 7 deviazioni aperte e 0 attività chiuse.', 'non ho potuto verificarlo'],
  ]) {
    const partial = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'open' })] },
      { role: 'assistant', content: answer },
    ]);
    const first = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: partial.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.deepEqual(JSON.parse(partial.bodies[1].messages.at(-1).content),
      { family: 'deviations', total: 7 }, question);
    assert.equal(first.reply, cautious, question);
    assert.deepEqual(first.citations, [], question);

    // Both clauses queried: the positive count is kept.
    const full = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', status: 'open' }),
        toolCall('count_records', { family: 'tasks', status: 'closed' }),
      ] },
      { role: 'assistant', content: answer },
    ]);
    const second = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: full.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(second.reply, answer, question);
  }

  // A summed window is the coverage of the bookings of that window, and of that window only:
  // the sum alone cannot stand for the deviation clause.
  const hoursOnly = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('sum_hours', {})] },
    { role: 'assistant', content: 'There are 7 hours booked and 7 open deviations.' },
  ]);
  const third = await ask(db, site, auth.users.viewer, 'How many open deviations and how many booked hours are there?',
    'en', { fetchImpl: hoursOnly.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(third.reply, 'I could not verify it');

  const covered = provider([
    { role: 'assistant', content: '', tool_calls: [
      toolCall('sum_hours', {}),
      toolCall('count_records', { family: 'deviations', status: 'open' }),
    ] },
    { role: 'assistant', content: '7 open deviations and 7 booked hours.' },
  ]);
  const fourth = await ask(db, site, auth.users.viewer, 'How many open deviations and how many booked hours are there?',
    'en', { fetchImpl: covered.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(fourth.reply, '7 open deviations and 7 booked hours.');
});

test('assistant: an unlimited clause that omits the repeated family still blocks the absence', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Two deviations exist and neither was created today (2026-12-02): one open on 12-01, one
  // closed on 11-02. The second clause names no family, no status and no window, but "or any at
  // all" still asks about the deviations of the clause before it, so the zero over today alone
  // cannot deny the two records that exist.
  for (const [language, question, answer, cautious, positive] of [
    ['en', 'Are there deviations today or any at all?', 'No deviations today.', 'I could not verify it',
      'One open and one closed deviation, none today.'],
    ['it', 'Ci sono deviazioni oggi o in assoluto?', 'Nessuna deviazione oggi.', 'non ho potuto verificarlo',
      'Una deviazione aperta e una chiusa, nessuna oggi.'],
  ]) {
    const partial = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', period: 'today' })] },
      { role: 'assistant', content: answer },
    ]);
    const first = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: partial.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(first.reply, cautious, question);
    assert.deepEqual(first.citations, [], question);

    // The unlimited clause has its own query, resolved on the deviations of the first clause:
    // the wider count finds both records and the reply stands.
    const full = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', period: 'today' }),
        toolCall('count_records', { family: 'deviations' }),
      ] },
      { role: 'assistant', content: positive },
    ]);
    const second = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: full.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.deepEqual(JSON.parse(full.bodies[1].messages.at(-1).content), { family: 'deviations', total: 2 }, question);
    assert.equal(second.reply, positive, question);
  }

  // With no deviation at all both clauses are empty, so the whole-question absence is real.
  await db.run('DELETE FROM deviations WHERE site_id = ?', site.id);
  for (const [language, question, absent] of [
    ['en', 'Are there deviations today or any at all?', 'no such data in this site'],
    ['it', 'Ci sono deviazioni oggi o in assoluto?', 'non risulta nei dati di questo cantiere'],
  ]) {
    const empty = provider([
      { role: 'assistant', content: '', tool_calls: [
        toolCall('count_records', { family: 'deviations', period: 'today' }),
        toolCall('count_records', { family: 'deviations' }),
      ] },
      { role: 'assistant', content: 'There are no deviations.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: empty.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, absent, question);
  }
});

test('assistant: an instructional request is answered directly, without a tool or an absence', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  for (const [language, question, answer] of [
    ['en', 'Show me how to use the diary screen', 'Open the Diary view, choose the day and press New entry.'],
    ['en', 'Tell me how to create a task', 'Open the Tasks view and press New task.'],
    ['it', 'Mostrami come si usa la schermata del diario', 'Apri la vista Diario, scegli il giorno e premi Nuova voce.'],
    ['it', 'Dimmi come si crea un’attività', 'Apri la vista Attività e premi Nuova attività.'],
  ]) {
    // The provider does what a forced round asks for: it searches the diary, which returns no
    // row, and only then answers. Forced, that empty search becomes "no such data"; answered
    // directly, the instruction survives and no tool round is paid for.
    const bodies = [];
    const fetchImpl = async (url, options) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      return body.tool_choice === 'required'
        ? reply({ role: 'assistant', content: '',
          tool_calls: [toolCall('find_records', { family: 'diary', text: 'screen' })] })
        : reply({ role: 'assistant', content: answer });
    };
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(bodies.length, 1, question);
    assert.equal(bodies[0].tool_choice, 'auto', question);
    assert.equal(result.reply, answer, question);
    assert.deepEqual(result.citations, [], question);
  }

  // The same retrieval verb aimed at the data stays a verified question: the tool round is
  // forced, a grounded answer is kept and an answer no result supports is replaced.
  for (const [language, question, grounded, ungrounded] of [
    ['en', 'Show me the open deviations', 'One open deviation [DEV-701].', 'I could not verify it'],
    ['it', 'Mostrami le deviazioni aperte', 'Una deviazione aperta [DEV-701].', 'non ho potuto verificarlo'],
  ]) {
    const searched = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'open' })] },
      { role: 'assistant', content: grounded },
    ]);
    const kept = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: searched.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(searched.bodies[0].tool_choice, 'required', question);
    assert.equal(kept.reply, grounded, question);

    const elsewhere = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'diary' })] },
      { role: 'assistant', content: grounded },
    ]);
    const replaced = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl: elsewhere.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(replaced.reply, ungrounded, question);
  }

  // A pertinent query with zero rows is still an absence: "show me" does not exempt the
  // question from verification, it only opens it.
  for (const [language, question, absent] of [
    ['en', 'Show me the rejected deviations', 'no such data in this site'],
    ['it', 'Mostrami le deviazioni rifiutate', 'non risulta nei dati di questo cantiere'],
  ]) {
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'rejected' })] },
      { role: 'assistant', content: 'There are rejected deviations.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(bodies[0].tool_choice, 'required', question);
    assert.equal(result.reply, absent, question);
  }
});

test('assistant: a window the tools cannot read leaves the verification incomplete (IT/EN)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The question names two windows but only one of them has a tool argument: the count for
  // today is a genuine zero (DEV-701 was recorded yesterday), and it says nothing about the
  // week before. The answer stays cautious instead of becoming an absence.
  for (const [language, question, answer, cautious] of [
    ['en', 'Are there deviations today or last week?', 'There are no deviations today or last week.',
      'I could not verify it'],
    ['it', 'Ci sono deviazioni oggi o la settimana scorsa?', 'Non ci sono deviazioni oggi né la settimana scorsa.',
      'non ho potuto verificarlo'],
  ]) {
    assert.deepEqual(requestedPeriods(question), ['today', 'last_week'], question);
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', period: 'today' })] },
      { role: 'assistant', content: answer },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(bodies[0].tool_choice, 'required', question);
    assert.equal(JSON.parse(bodies[1].messages.at(-1).content).total, 0, question);
    assert.equal(result.reply, cautious, question);
    assert.deepEqual(result.citations, [], question);
  }

  // The same zero over a window the tools can read is still an absence.
  for (const [language, question, absent] of [
    ['en', 'Are there deviations today?', 'no such data in this site'],
    ['it', 'Ci sono deviazioni oggi?', 'non risulta nei dati di questo cantiere'],
  ]) {
    assert.deepEqual(requestedPeriods(question), ['today'], question);
    const { fetchImpl } = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', period: 'today' })] },
      { role: 'assistant', content: 'There are no deviations today.' },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(result.reply, absent, question);
  }

  // A readable window that finds a row keeps its answer.
  const positive = provider([
    { role: 'assistant', content: '',
      tool_calls: [toolCall('count_records', { family: 'deviations', period: 'this_week' })] },
    { role: 'assistant', content: 'One deviation this week.' },
  ]);
  const kept = await ask(db, site, auth.users.viewer, 'Are there deviations this week?', 'en',
    { fetchImpl: positive.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(kept.reply, 'One deviation this week.');

  // A row-level search with no window is a page, not the window: its default ten rows cannot
  // show that the day the tools cannot filter on has been read, so the diary question about
  // yesterday is no longer answered from the rows that happen to sit on the page.
  const unbounded = provider([
    { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'diary' })] },
    { role: 'assistant', content: 'Ieri è stato registrato il getto.' },
  ]);
  const diary = await ask(db, site, auth.users.viewer, 'Cosa è stato registrato ieri in diario?', 'it',
    { fetchImpl: unbounded.fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(diary.reply, 'non ho potuto verificarlo',
    'a window-less page must not stand for a day no tool can filter on');
});

test('assistant: an unbounded positive count cannot answer a day (IT/EN)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // "How many deviations yesterday?" follows a count over today. The window cannot be read by
  // the tools, so the model has to answer it with an unbounded count: a site-wide total of 100
  // deviations says nothing about how many were recorded yesterday, and it cannot keep a reply
  // that states the daily number.
  const createdAt = '2026-12-01T08:00:00.000Z';
  for (let index = 0; index < 98; index++) {
    await db.run(`INSERT INTO deviations (id, site_id, deviation_no, title, status, creation_date, created_at)
      VALUES (?, ?, ?, 'Synthetic site-wide deviation', 'open', '2026-12-01', ?)`,
    randomUUID(), site.id, `DEV-8${String(index).padStart(2, '0')}`, createdAt);
  }
  for (const [language, first, question, answer, cautious] of [
    ['en', 'How many deviations today?', 'How many deviations yesterday?', 'There are 100 deviations.',
      'I could not verify it'],
    ['it', 'Quante deviazioni oggi?', 'Quante deviazioni ieri?', 'Ci sono 100 deviazioni.',
      'non ho potuto verificarlo'],
  ]) {
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'deviations' })] },
      { role: 'assistant', content: answer },
    ]);
    const result = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages: [
      { role: 'user', content: first },
      { role: 'assistant', content: 'Seven deviations today.' },
      { role: 'user', content: question },
    ] }, { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(bodies[0].tool_choice, 'required', question);
    assert.equal(JSON.parse(bodies[1].messages.at(-1).content).total, 100, question);
    assert.equal(result.reply, cautious, question);
    assert.ok(!result.reply.includes('100'), question);
    assert.deepEqual(result.citations, [], question);
  }
});

test('assistant: a count narrowed to the requested window keeps its answer (IT/EN)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The same follow-up, answered by a query that asked for that very window: it speaks for
  // yesterday, so the answer stands. Only today and this week are readable tool arguments, so
  // the rule is checked on the guard itself, where a call can name the window being asked.
  for (const [language, first, question, answer] of [
    ['en', 'How many deviations today?', 'How many deviations yesterday?', 'There are two deviations yesterday.'],
    ['it', 'Quante deviazioni oggi?', 'Quante deviazioni ieri?', 'Ieri ci sono due deviazioni.'],
  ]) {
    const calls = [{ name: 'count_records', args: { family: 'deviations', period: 'yesterday' } }];
    const results = [{ family: 'deviations', total: 2, period: { from: '2026-12-01', to: '2026-12-01' } }];
    assert.equal(claimGuard({ reply: answer, lang: language, intent: true, question, prior: [first],
      calls, results, lastRound: [{ name: calls[0].name, args: calls[0].args, result: results[0] }] }),
    answer, question);
  }
  // The tool surface refuses that argument, so the same conversation through the endpoint stays
  // cautious instead of turning the rejection into a daily number.
  const { fetchImpl } = provider([
    { role: 'assistant', content: '',
      tool_calls: [toolCall('count_records', { family: 'deviations', period: 'yesterday' })] },
    { role: 'assistant', content: 'There are two deviations yesterday.' },
  ]);
  const rejected = await chat(db, { siteId: site.id, user: auth.users.viewer, language: 'en', messages: [
    { role: 'user', content: 'How many deviations today?' },
    { role: 'assistant', content: 'Seven deviations today.' },
    { role: 'user', content: 'How many deviations yesterday?' },
  ] }, { fetchImpl, apiKey: 'test-key', now: NOW });
  assert.equal(rejected.reply, 'I could not verify it');
  assert.deepEqual(rejected.citations, []);
});

test('assistant: an unbounded zero count still supports the absence (IT/EN)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // This site has no tasks at all. A zero over the whole site holds inside every window within
  // it, so it does support the absence inside the day the tools cannot filter on.
  for (const [language, first, question, answer, absent] of [
    ['en', 'How many tasks today?', 'How many tasks yesterday?', 'No tasks yesterday.',
      'no such data in this site'],
    ['it', 'Quante attività oggi?', 'Quante attività ieri?', 'Nessuna attività ieri.',
      'non risulta nei dati di questo cantiere'],
  ]) {
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('count_records', { family: 'tasks' })] },
      { role: 'assistant', content: answer },
    ]);
    const result = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages: [
      { role: 'user', content: first },
      { role: 'assistant', content: 'No tasks today.' },
      { role: 'user', content: question },
    ] }, { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(JSON.parse(bodies[1].messages.at(-1).content).total, 0, question);
    assert.equal(result.reply, absent, question);
  }
});

test('assistant: an unbounded sum of hours answers a day only when it is zero (IT/EN)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // Seven hours are booked, one row of them on another day. The total has no date breakdown, so
  // it cannot carry "seven hours yesterday".
  for (const [language, first, question, answer, cautious] of [
    ['en', 'How many hours were booked today?', 'How many hours were booked yesterday?',
      'Seven hours were booked yesterday.', 'I could not verify it'],
    ['it', 'Quante ore sono state prenotate oggi?', 'Quante ore sono state prenotate ieri?',
      'Ieri sono state prenotate sette ore.', 'non ho potuto verificarlo'],
  ]) {
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('sum_hours', {})] },
      { role: 'assistant', content: answer },
    ]);
    const result = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages: [
      { role: 'user', content: first },
      { role: 'assistant', content: 'Seven hours were booked today.' },
      { role: 'user', content: question },
    ] }, { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(JSON.parse(bodies[1].messages.at(-1).content).total_hours, 7, question);
    assert.equal(result.reply, cautious, question);
    assert.deepEqual(result.citations, [], question);
  }

  // A zero over the whole site holds inside every window within it: with no booking at all the
  // same follow-up supports the absence.
  await db.run('DELETE FROM time_bookings');
  for (const [language, first, question, answer] of [
    ['en', 'How many hours were booked today?', 'How many hours were booked yesterday?',
      'No hours were booked yesterday.'],
    ['it', 'Quante ore sono state prenotate oggi?', 'Quante ore sono state prenotate ieri?',
      'Ieri non è stata prenotata nessuna ora.'],
  ]) {
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('sum_hours', {})] },
      { role: 'assistant', content: answer },
    ]);
    const result = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages: [
      { role: 'user', content: first },
      { role: 'assistant', content: 'Seven hours were booked today.' },
      { role: 'user', content: question },
    ] }, { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(JSON.parse(bodies[1].messages.at(-1).content).total_hours, 0, question);
    assert.equal(result.reply, answer, question);
  }
});

test('assistant: a dated page does not cover a day no tool can filter (IT/EN)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The page carries the dates of its rows, and those rows are from yesterday, yet a page is
  // not a window: find_records answers ten rows by default and honours limit: 1, and for a
  // period it cannot filter on it has no window argument, no offset and no cursor. Nothing in
  // the result proves the page holds every row of yesterday, so a reply that counts them is
  // cautious now.
  await db.run(`INSERT INTO deviations (id, site_id, deviation_no, title, status, creation_date, created_at)
    VALUES (?, ?, 'DEV-703', 'Synthetic yesterday deviation', 'open', '2026-12-01', ?)`,
  randomUUID(), site.id, '2026-12-01T08:00:00.000Z');
  for (const [language, first, question, answer, cautious] of [
    ['en', 'How many deviations today?', 'How many deviations yesterday?',
      'Two deviations were recorded yesterday.', 'I could not verify it'],
    ['it', 'Quante deviazioni oggi?', 'Quante deviazioni ieri?',
      'Ieri sono state registrate due deviazioni.', 'non ho potuto verificarlo'],
  ]) {
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'deviations' })] },
      { role: 'assistant', content: answer },
    ]);
    const result = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages: [
      { role: 'user', content: first },
      { role: 'assistant', content: 'Seven deviations today.' },
      { role: 'user', content: question },
    ] }, { fetchImpl, apiKey: 'test-key', now: NOW });
    const found = JSON.parse(bodies[1].messages.at(-1).content);
    assert.equal(found.rows.filter(row => row.creation_date === '2026-12-01').length, 2, question);
    assert.equal(result.reply, cautious,
      'a window-less page does not prove the day, even with dated rows on it');
    assert.deepEqual(result.citations, [], question);
  }

  // The reviewer's repro: a page whose only row is dated today, and a reply that asserts the
  // absence for yesterday. A page that stops at its newest row cannot tell an empty yesterday
  // from a yesterday later in the table, so the absence is refused as well.
  for (const [language, first, question, answer, cautious] of [
    ['en', 'How many deviations today?', 'How many deviations yesterday?',
      'There were no deviations yesterday.', 'I could not verify it'],
    ['it', 'Quante deviazioni oggi?', 'Quante deviazioni ieri?',
      'Ieri non c erano deviazioni.', 'non ho potuto verificarlo'],
  ]) {
    const calls = [{ name: 'find_records', args: { family: 'deviations' } }];
    const results = [{ family: 'deviations', count: 1, rows: [
      { id: 'row-today', deviation_no: 'DEV-900', status: 'open', creation_date: '2026-12-02' }] }];
    assert.equal(claimGuard({ reply: answer, lang: language, intent: true, question, prior: [first],
      calls, results, lastRound: [{ name: calls[0].name, args: calls[0].args, result: results[0] }] }),
    cautious, `${question}: a page dated today says nothing about yesterday`);
  }
});

test('assistant: an empty page does not answer a day no tool can filter (IT/EN)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // This site has no task at all, so an unbounded find_records comes back empty. Its result
  // reports the length of the page, not a total over the family, so the guard cannot tell an
  // exhausted search from a truncated one: the absence for yesterday stays unverified.
  for (const [language, first, question, answer, cautious] of [
    ['en', 'How many tasks today?', 'How many tasks yesterday?', 'No tasks yesterday.',
      'I could not verify it'],
    ['it', 'Quante attività oggi?', 'Quante attività ieri?', 'Nessuna attività ieri.',
      'non ho potuto verificarlo'],
  ]) {
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '', tool_calls: [toolCall('find_records', { family: 'tasks' })] },
      { role: 'assistant', content: answer },
    ]);
    const result = await chat(db, { siteId: site.id, user: auth.users.viewer, language, messages: [
      { role: 'user', content: first },
      { role: 'assistant', content: 'No tasks today.' },
      { role: 'user', content: question },
    ] }, { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(JSON.parse(bodies[1].messages.at(-1).content).count, 0, question);
    assert.equal(result.reply, cautious, 'an empty page is not an absence for the day');
    assert.deepEqual(result.citations, [], question);
  }
});

test('assistant: a row-level search narrowed to the requested window keeps its answer (IT/EN)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // The rule is about the page, not about row-level searches: a search filtered on the asked
  // window speaks for it, because the filter — not the number of rows — is what makes the
  // result cover the window. Only today and this week are readable tool arguments, so the rule
  // is checked on the guard itself, where a call can name the window being asked.
  for (const [language, first, question, answer] of [
    ['en', 'How many deviations today?', 'How many deviations yesterday?',
      'Two deviations were recorded yesterday.'],
    ['it', 'Quante deviazioni oggi?', 'Quante deviazioni ieri?',
      'Ieri sono state registrate due deviazioni.'],
  ]) {
    const calls = [{ name: 'find_records', args: { family: 'deviations', period: 'yesterday' } }];
    const results = [{ family: 'deviations', count: 2, period: { from: '2026-12-01', to: '2026-12-01' },
      rows: [{ id: 'row-a', creation_date: '2026-12-01' }, { id: 'row-b', creation_date: '2026-12-01' }] }];
    assert.equal(claimGuard({ reply: answer, lang: language, intent: true, question, prior: [first],
      calls, results, lastRound: [{ name: calls[0].name, args: calls[0].args, result: results[0] }] }),
    answer, `${question}: a search filtered on the window covers it`);
  }
});

test('assistant: a greeting after a data answer inherits no intent (IT/EN)', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const conversation = (ask, greeting) => [
    { role: 'user', content: ask },
    { role: 'assistant', content: 'One open deviation.' },
    { role: 'user', content: greeting },
  ];
  // "Thanks!" names no subject, no status and no window: it forces no tool round and its direct
  // answer is kept, where the inherited intent used to replace it with the cautious sentence.
  for (const [language, ask_, greeting, answer] of [
    ['en', 'How many open deviations are there?', 'Thanks!', 'You are welcome!'],
    ['it', 'Quante deviazioni aperte ci sono?', 'Grazie!', 'Prego!'],
    ['it', 'Quante deviazioni aperte ci sono?', 'Grazie mille!', 'Di niente!'],
    ['en', 'How many open deviations are there?', 'Good morning, thank you!', 'Good morning!'],
  ]) {
    const { bodies, fetchImpl } = provider([{ role: 'assistant', content: answer }]);
    const result = await chat(db, { siteId: site.id, user: auth.users.viewer, language,
      messages: conversation(ask_, greeting) }, { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(bodies.length, 1, greeting);
    assert.equal(bodies[0].tool_choice, 'auto', greeting);
    assert.equal(result.reply, answer, greeting);
    assert.deepEqual(result.citations, [], greeting);
  }

  // A factual continuation is not a greeting: it still inherits the resolved scope and is
  // still verified by a tool result. "And the closed ones?" carries no data marker at all and
  // borrows the family from the conversation.
  assert.equal(dataIntent('And the closed ones?'), false);
  for (const followUp of ['And how many closed ones?', 'And the closed ones?']) {
    const factual = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'closed' })] },
      { role: 'assistant', content: 'One closed deviation.' },
    ]);
    const inherited = await chat(db, { siteId: site.id, user: auth.users.viewer, language: 'en',
      messages: conversation('How many open deviations are there?', followUp) },
    { fetchImpl: factual.fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(factual.bodies[0].tool_choice, 'required', followUp);
    assert.equal(inherited.reply, 'One closed deviation.', followUp);
  }

  // A pleasantry attached to a real question does not weaken the guard.
  for (const [language, question, answer] of [
    ['en', 'Thanks! How many closed deviations are there?', 'One closed deviation.'],
    ['it', 'Grazie! Quante deviazioni chiuse ci sono?', 'Una deviazione chiusa.'],
  ]) {
    const { bodies, fetchImpl } = provider([
      { role: 'assistant', content: '',
        tool_calls: [toolCall('count_records', { family: 'deviations', status: 'closed' })] },
      { role: 'assistant', content: answer },
    ]);
    const result = await ask(db, site, auth.users.viewer, question, language,
      { fetchImpl, apiKey: 'test-key', now: NOW });
    assert.equal(bodies[0].tool_choice, 'required', question);
    assert.equal(result.reply, answer, question);
  }
});
