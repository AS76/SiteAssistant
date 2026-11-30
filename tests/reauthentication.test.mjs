import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer } from '../server/http.mjs';
import { createSite } from '../server/repository.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { openTestDb } from './helpers/db.mjs';

async function fixture(t) {
  const database = await openTestDb(':memory:');
  t.after(database.close);
  const site = await createSite(database.db, {
    code: `REAUTH-${randomUUID().slice(0, 8)}`, name: 'Synthetic re-authentication site',
  });
  const { users, cookies } = await authFixture(database.db, site);
  const server = createServer(database.db);
  t.after(() => server.close());
  return { db: database.db, users, cookies, request: requestListener(server) };
}

test('concurrent re-authentication attempts are serialized before the limiter', async t => {
  const { cookies, request } = await fixture(t);
  const attempt = () => request('/api/auth/reauthenticate', {
    method: 'POST', cookie: cookies.owner, body: { password: 'Wrong-password!' },
  });
  const results = await Promise.all(Array.from({ length: 20 }, attempt));
  const statuses = results.map(result => result.status);
  // Ten attempts reach the password check and fail; the remaining ten see the
  // recorded failures and are rate limited instead of passing the check.
  t.assert.equal(statuses.filter(status => status === 401).length, 10);
  t.assert.equal(statuses.filter(status => status === 429).length, 10);
  t.assert.ok(results.filter(result => result.status === 401)
    .every(result => result.body.code === 'REAUTHENTICATION_FAILED'));
  t.assert.ok(results.filter(result => result.status === 429)
    .every(result => result.body.code === 'RATE_LIMITED'));
});

test('a wrong attempt is counted and a later correct password still succeeds', async t => {
  const { db, users, cookies, request } = await fixture(t);
  const submit = password => request('/api/auth/reauthenticate', {
    method: 'POST', cookie: cookies.owner, body: { password },
  });
  const rejected = await submit('Wrong-password!');
  t.assert.equal(rejected.status, 401);
  t.assert.equal(rejected.body.code, 'REAUTHENTICATION_FAILED');
  t.assert.equal((await db.get('SELECT reauthenticated_at FROM sessions WHERE user_id = ?', users.owner.id))
    .reauthenticated_at, null);

  const accepted = await submit('Synthetic-test-password!');
  t.assert.equal(accepted.status, 200);
  t.assert.match(accepted.body.reauthenticated_at, /^\d{4}-\d{2}-\d{2}T/);
  t.assert.equal((await db.get('SELECT reauthenticated_at FROM sessions WHERE user_id = ?', users.owner.id))
    .reauthenticated_at, accepted.body.reauthenticated_at);
});
