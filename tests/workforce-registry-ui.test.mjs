import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../app/api.mjs';
import { bridgeReviewRows } from '../app/registry-ui.mjs';

test('the workforce review list keeps live employees and appends ledger-only disappeared rows', () => {
  const live = [
    { id: 'employee-a', employeeNo: 'SYN-WF-001', firstName: 'Example', lastName: 'Operator' },
    { id: 'employee-b', employeeNo: 'SYN-WF-002', firstName: 'Second', lastName: 'Operator' },
  ];
  const ledger = [
    { id: 'employee-c', employeeNo: 'SYN-WF-003', firstName: 'Gone', lastName: 'Operator',
      company: 'Synthetic company', team: 'Synthetic crew' },
    // A row that is live again must not be duplicated as disappeared.
    { id: 'employee-a', employeeNo: 'SYN-WF-001', firstName: 'Example', lastName: 'Operator' },
  ];
  assert.deepEqual(bridgeReviewRows(live, ledger).map(({ row, disappeared }) => [row.id, disappeared]), [
    ['employee-a', false], ['employee-b', false], ['employee-c', true],
  ]);
  // With every employee removed by a complete promotion the panel still lists
  // the ledger rows instead of showing an empty result.
  assert.deepEqual(bridgeReviewRows([], ledger.slice(0, 1)).map(({ row, disappeared }) => [row.id, disappeared]),
    [['employee-c', true]]);
  assert.deepEqual(bridgeReviewRows(), []);
});

test('the workforce review API loads the disappeared ledger for the site', async () => {
  const calls = [];
  const row = { id: 'employee-c', site_id: 'site-1', employee_no: 'SYN-WF-003',
    first_name: 'Gone', last_name: 'Operator', company: 'Synthetic company', team: 'Synthetic crew',
    observed_at: '2026-01-15T08:00:00.000Z', closed_at: '2026-01-17T08:00:00.000Z' };
  const api = createApi({ baseUrl: 'https://api.example.invalid/', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return Response.json([row]);
  } });
  const rows = await api.listWorkforceLedger({ siteId: 'site 1' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.example.invalid/api/workforce/review?site_id=site+1');
  assert.equal(calls[0].options.method, undefined);
  assert.equal(rows[0].employeeNo, 'SYN-WF-003');
  assert.equal(rows[0].firstName, 'Gone');
  assert.equal(rows[0].closedAt, row.closed_at);
});
