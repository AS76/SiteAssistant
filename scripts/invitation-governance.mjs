// Operator CLI for the invitation governance ledger (slice 2). No HTTP
// routes, no UI: every subcommand prints exactly one JSON line (audit style)
// and exits non-zero with the repository error code on failure.

import { pathToFileURL } from 'node:url';
import { openDb, closeDb } from '../server/db.mjs';
import {
  createInvitationRequest,
  verifyInvitationRequest,
  approveInvitationRequest,
  issueInvitationRequest,
  recordActivationInvitationRequest,
  expireDueInvitationRequests,
  expireApprovalInvitationRequest,
  suspendInvitationRequest,
  reinstateInvitationRequest,
  denyInvitationRequest,
  revokeInvitationRequest,
  getInvitationRequest,
  listInvitationRequests,
  purgeLedgerOlderThan,
} from '../server/invitation-governance.mjs';
import { RepositoryError } from '../server/repository.mjs';

// flag -> input key, per command.
const COMMANDS = {
  request: {
    positional: [],
    flags: {
      '--email': 'email',
      '--requester-ref': 'requester_ref',
      '--subject-organisation': 'subject_organisation',
      '--purpose': 'purpose',
      '--requester-kind': 'requester_kind',
      '--site-id': 'site_id',
      '--site-role': 'site_role',
      '--hmac-key-id': 'hmacKeyId',
    },
    required: ['email', 'requester_ref', 'subject_organisation', 'purpose'],
  },
  verify: { positional: ['id'], flags: {}, required: [] },
  approve: {
    positional: ['id'],
    flags: {
      '--approver-ref': 'approver_ref',
      '--approval-ref': 'approval_ref',
      '--note': 'note',
    },
    required: ['approver_ref', 'approval_ref'],
  },
  deny: { positional: ['id'], flags: { '--reason': 'reason', '--note': 'note' }, required: [] },
  issue: { positional: ['id'], flags: {}, required: [] },
  'record-activation': { positional: ['id'], flags: { '--access-expires-at': 'access_expires_at' }, required: [] },
  'expire-due': { positional: [], flags: {}, required: [] },
  'expire-approval': { positional: ['id'], flags: {}, required: [] },
  suspend: { positional: ['id'], flags: {}, required: [] },
  reinstate: { positional: ['id'], flags: {}, required: [] },
  revoke: { positional: ['id'], flags: { '--reason': 'reason' }, required: ['reason'] },
  show: { positional: ['id'], flags: {}, required: [] },
  list: { positional: [], flags: {}, required: [] },
  'purge-ledger': { positional: [], flags: { '--days': 'days' }, required: [] },
};

function parseCommandLine(argv) {
  const command = argv.shift();
  if (!command || !Object.hasOwn(COMMANDS, command)) {
    throw new RepositoryError(400, 'Unknown command.', 'INVALID_COMMAND');
  }
  const spec = COMMANDS[command];
  const positional = [];
  const input = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    let name = token;
    let value;
    const eq = token.indexOf('=');
    if (eq !== -1) {
      name = token.slice(0, eq);
      value = token.slice(eq + 1);
    } else {
      value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new RepositoryError(400, `Missing value for ${name}.`, 'VALIDATION_ERROR');
      }
      i += 1;
    }
    if (!Object.hasOwn(spec.flags, name)) {
      throw new RepositoryError(400, `Unknown option ${name} for command ${command}.`, 'VALIDATION_ERROR');
    }
    input[spec.flags[name]] = value;
  }
  if (positional.length !== spec.positional.length) {
    throw new RepositoryError(400, `Wrong number of arguments for command ${command}.`, 'VALIDATION_ERROR');
  }
  for (const required of spec.required) {
    if (input[required] === undefined) {
      const flags = spec.required.filter(key => key === required).map(key => Object.keys(spec.flags).find(flag => spec.flags[flag] === key));
      throw new RepositoryError(400, `Command ${command} requires ${flags.join(' and ')}.`, 'VALIDATION_ERROR');
    }
  }
  return { command, input, id: spec.positional.length ? positional[0] : undefined };
}

const actions = {
  request: (db, { input }) => createInvitationRequest(db, input),
  verify: (db, { id }) => verifyInvitationRequest(db, id),
  approve: (db, { id, input }) => approveInvitationRequest(db, id, input),
  deny: (db, { id, input }) => denyInvitationRequest(db, id, input),
  issue: (db, { id }) => issueInvitationRequest(db, id),
  'record-activation': (db, { id, input }) => recordActivationInvitationRequest(db, id, input),
  'expire-due': db => expireDueInvitationRequests(db),
  'expire-approval': (db, { id }) => expireApprovalInvitationRequest(db, id),
  suspend: (db, { id }) => suspendInvitationRequest(db, id),
  reinstate: (db, { id }) => reinstateInvitationRequest(db, id),
  revoke: (db, { id, input }) => revokeInvitationRequest(db, id, input),
  show: (db, { id }) => getInvitationRequest(db, id),
  list: db => listInvitationRequests(db),
  'purge-ledger': (db, { input }) => purgeLedgerOlderThan(db, input.days === undefined ? {} : { days: Number(input.days) }),
};

async function main() {
  const { command, input, id } = parseCommandLine(process.argv.slice(2));
  const db = await openDb();
  try {
    const result = await actions[command](db, { id, input });
    console.log(JSON.stringify(result));
  } finally {
    await closeDb(db);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    if (error instanceof RepositoryError) {
      console.log(JSON.stringify({ error: { code: error.code, message: error.message } }));
      process.exitCode = 1;
    } else {
      console.error(error?.message ?? String(error));
      process.exitCode = 1;
    }
  }
}
