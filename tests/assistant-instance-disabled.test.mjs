import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSite, updateSiteAssistant } from '../server/repository.mjs';
import { chat, assistantInstanceDisabled } from '../server/assistant.mjs';
import { authFixture } from './helpers/auth.mjs';
import { openSqliteTestDb } from './helpers/db.mjs';
import { authorizationAck, governanceFor, governancePrivacyConfig } from './helpers/assistant-governance.mjs';

const reply = message => ({ ok: true, json: async () => ({ model: 'fake', choices: [{ message }], usage: { total_tokens: 10 } }) });
const messages = [{ role: 'user', content: 'Ciao, ci sono novità?' }];
const gate = governanceFor({ privacyConfig: governancePrivacyConfig() });

async function fixture() {
  const database = await openSqliteTestDb();
  const db = database.db;
  const auth = await authFixture(db);
  const site = await createSite(db, { code: randomUUID(), name: 'Synthetic assistant instance site' });
  for (const role of ['owner', 'viewer']) await db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, auth.users[role].id, role);
  await updateSiteAssistant(db, site.id, { enabled: true, ...authorizationAck(gate) }, auth.users.owner, gate);
  return { db, auth, site, close: database.close };
}

test('assistantInstanceDisabled parses only explicit 1/true, trimmed and case-insensitive', () => {
  assert.equal(assistantInstanceDisabled({}), false);
  assert.equal(assistantInstanceDisabled({ ASSISTANT_INSTANCE_DISABLED: undefined }), false);
  assert.equal(assistantInstanceDisabled({ ASSISTANT_INSTANCE_DISABLED: '' }), false);
  assert.equal(assistantInstanceDisabled({ ASSISTANT_INSTANCE_DISABLED: '0' }), false);
  assert.equal(assistantInstanceDisabled({ ASSISTANT_INSTANCE_DISABLED: 'false' }), false);
  assert.equal(assistantInstanceDisabled({ ASSISTANT_INSTANCE_DISABLED: 'yes' }), false);
  assert.equal(assistantInstanceDisabled({ ASSISTANT_INSTANCE_DISABLED: '2' }), false);
  assert.equal(assistantInstanceDisabled({ ASSISTANT_INSTANCE_DISABLED: '1' }), true);
  assert.equal(assistantInstanceDisabled({ ASSISTANT_INSTANCE_DISABLED: 'true' }), true);
  assert.equal(assistantInstanceDisabled({ ASSISTANT_INSTANCE_DISABLED: 'TRUE' }), true);
  assert.equal(assistantInstanceDisabled({ ASSISTANT_INSTANCE_DISABLED: '  True  ' }), true);
  assert.equal(assistantInstanceDisabled({ ASSISTANT_INSTANCE_DISABLED: 1 }), false);
});

test('assistant: instance-disabled env rejects chat for an owner with assistant_enabled=true before any fetch', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  let fetches = 0;
  const fetchImpl = async () => { fetches += 1; return reply({ content: 'must not be reached' }); };
  await assert.rejects(
    () => chat(db, { siteId: site.id, user: auth.users.owner, messages },
      { fetchImpl, apiKey: 'test-key', env: { ASSISTANT_INSTANCE_DISABLED: ' true ' }, governance: gate }),
    { status: 409, code: 'ASSISTANT_DISABLED', message: 'Assistente disattivato su questa istanza demo.' });
  assert.equal(fetches, 0);
});

test('assistant: instance-disabled env rejects a viewer too, and does not reach the budget gate', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  // A budget at the monthly block threshold would make the budget gate throw 429; the
  // instance kill switch must fire first, proving it runs before assertAssistantBudget.
  await db.run(`INSERT INTO assistant_usage (id, site_id, user_id, requested_at, model, input_tokens, output_tokens, cost_nanousd, reason)
    VALUES (?, ?, ?, ?, 'fake', 10, 10, ?, NULL)`,
    randomUUID(), site.id, auth.users.owner.id, new Date().toISOString(), 25_000_000_000);
  let fetches = 0;
  const fetchImpl = async () => { fetches += 1; return reply({ content: 'must not be reached' }); };
  await assert.rejects(
    () => chat(db, { siteId: site.id, user: auth.users.viewer, messages },
      { fetchImpl, apiKey: 'test-key', env: { ASSISTANT_INSTANCE_DISABLED: '1' }, governance: gate }),
    { status: 409, code: 'ASSISTANT_DISABLED' });
  assert.equal(fetches, 0);
});

test('assistant: instance-disabled env writes nothing to assistant_usage', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const fetchImpl = async () => reply({ content: 'must not be reached' });
  await assert.rejects(
    () => chat(db, { siteId: site.id, user: auth.users.owner, messages },
      { fetchImpl, apiKey: 'test-key', env: { ASSISTANT_INSTANCE_DISABLED: 'TRUE' }, governance: gate }),
    { status: 409, code: 'ASSISTANT_DISABLED' });
  const row = await db.get('SELECT COUNT(*) AS n FROM assistant_usage WHERE site_id = ?', site.id);
  assert.equal(Number(row.n), 0);
});

test('assistant: instance-disabled via process.env default applies when no env option is passed', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  const saved = process.env.ASSISTANT_INSTANCE_DISABLED;
  process.env.ASSISTANT_INSTANCE_DISABLED = '1';
  t.after(() => { if (saved === undefined) delete process.env.ASSISTANT_INSTANCE_DISABLED; else process.env.ASSISTANT_INSTANCE_DISABLED = saved; });
  let fetches = 0;
  const fetchImpl = async () => { fetches += 1; return reply({ content: 'must not be reached' }); };
  await assert.rejects(
    () => chat(db, { siteId: site.id, user: auth.users.owner, messages }, { fetchImpl, apiKey: 'test-key', governance: gate }),
    { status: 409, code: 'ASSISTANT_DISABLED' });
  assert.equal(fetches, 0);
});

test('assistant: env absent leaves the per-site gate untouched', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  await updateSiteAssistant(db, site.id, { enabled: false }, auth.users.owner, gate);
  let fetches = 0;
  const fetchImpl = async () => { fetches += 1; return reply({ content: 'must not be reached' }); };
  await assert.rejects(
    () => chat(db, { siteId: site.id, user: auth.users.owner, messages },
      { fetchImpl, apiKey: 'test-key', env: {}, governance: gate }),
    { status: 409, code: 'ASSISTANT_DISABLED', message: 'Assistente disattivato per questo cantiere.' });
  assert.equal(fetches, 0);
});

test('assistant: env set to 0 leaves an assistant_enabled site working as before', async t => {
  const { db, auth, site, close } = await fixture();
  t.after(close);
  let fetches = 0;
  const fetchImpl = async () => {
    fetches += 1;
    return reply({ role: 'assistant', content: 'Sintetico.' });
  };
  // A purely social question bypasses the data claim guard, so the provider reply is kept as written.
  const result = await chat(db, { siteId: site.id, user: auth.users.owner, messages: [{ role: 'user', content: 'Grazie!' }] },
    { fetchImpl, apiKey: 'test-key', env: { ASSISTANT_INSTANCE_DISABLED: '0' }, governance: gate });
  assert.equal(result.reply, 'Sintetico.');
  assert.equal(fetches, 1);
});
