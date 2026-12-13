import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from '../server/http.mjs';
import { createSite } from '../server/repository.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const now = '2030-02-01T10:00:00.000Z';
const openFrom = '2030-02-01T09:00:00.000Z';
const cutoff = '2030-02-01T11:00:00.000Z';
const closedFrom = '2029-01-01T09:00:00.000Z';
const closedTo = '2029-01-01T11:00:00.000Z';

function checked(response, status, code) {
  assert.equal(response.status, status, JSON.stringify(response.body));
  if (code) assert.equal(response.body.code, code);
  return response.body;
}

for (const driver of ['sqlite', 'pg']) test(`company operational roles (${driver})`, async t => {
  const db = await wbsDatabase(t, driver);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
  const site = await createSite(db, { code: 'EXAMPLE-ROLES', name: 'Example operational roles site' });
  const { users, cookies } = await authFixture(db, site);
  const request = requestListener(createServer(db, { authBypassUser: users.owner.email, allowAuthBypass: true, production: false }));
  const send = (path, { method = 'GET', body, role = 'owner' } = {}) =>
    request(`/api/sites/${site.id}/${path}`, { method, body, cookie: cookies[role] });
  const create = async (path, body) =>
    checked(await send(path, { method: 'POST', body: { reason: 'Synthetic example', ...body } }), 201);

  for (const role of ['contractor', 'subcontractor', 'inspection_body', 'supplier']) {
    const company = await create('companies', { name: `Example ${role} company` });
    const row = await create('company-roles', {
      companyId: company.id, role, validFrom: openFrom, validTo: cutoff,
    });
    assert.equal(row.role, role);
  }

  const company = await create('companies', { name: 'Example multi-role company' });
  const manufacturer = await create('company-roles', {
    companyId: company.id, role: 'manufacturer', validFrom: openFrom,
  });
  await create('company-roles', { companyId: company.id, role: 'contractor', validFrom: openFrom });
  checked(await send('company-roles', { method: 'POST', body: {
    companyId: company.id, role: 'manufacturer', validFrom: openFrom, reason: 'Synthetic overlap',
  } }), 409, 'REGISTRY_INTERVAL_OVERLAP');
  const warranty = await create('company-roles', {
    companyId: company.id, role: 'warranty_provider', validFrom: openFrom,
  });
  assert.equal(manufacturer.role, 'manufacturer');
  assert.equal(warranty.role, 'warranty_provider');
  const roles = checked(await send(`company-roles?companyId=${company.id}`, { role: 'viewer' }), 200);
  assert.deepEqual(roles.map(row => row.role).sort(), ['contractor', 'manufacturer', 'warranty_provider']);

  checked(await send('company-roles', { method: 'POST', body: {
    companyId: company.id, role: 'distributor', validFrom: openFrom, reason: 'Synthetic invalid role',
  } }), 400, 'VALIDATION_ERROR');

  const historyCompany = await create('companies', { name: 'Example warranty history company' });
  const closed = await create('company-roles', {
    companyId: historyCompany.id, role: 'warranty_provider', validFrom: closedFrom, validTo: closedTo,
  });
  const open = await create('company-roles', {
    companyId: historyCompany.id, role: 'warranty_provider', validFrom: openFrom,
  });
  const history = checked(await send(`company-roles?companyId=${historyCompany.id}`, { role: 'viewer' }), 200);
  assert.equal(history.length, 2);
  assert.equal(history.find(row => row.id === closed.id).valid_to, closedTo);
  assert.equal(history.find(row => row.id === open.id).valid_to, null);

  const snapshot = await db.get(`SELECT after_state FROM registry_history
    WHERE site_id = ? AND collection = 'company-roles' AND record_id = ? AND revision = 1`,
  site.id, manufacturer.id);
  assert.match(snapshot.after_state, /"role":"manufacturer"/);
});
