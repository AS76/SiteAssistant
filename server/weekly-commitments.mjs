// Weekly commitment cycle, phase one (backend only).
//
// A commitment is the promise a crew or a company takes about one reference
// task: the result, an observable criterion, the promised operational day and
// the form of the required confirmation. The coordinator proposes it, an
// authorised representative takes it, a verifier closes it. The published
// snapshot freezes the week and its cohort; the PPC is computed from the frozen
// cohort and the live outcomes, never from an average of percentages.
//
// See docs/weekly-commitment-cycle.md, sections 1-8. Phase one deliberately
// omits the lookahead import, corrections, consolidation versions, the UI and
// the demo data.

import { randomUUID } from 'node:crypto';
import { moduleAllowed, requireModule } from './module-access.mjs';
import { calendarDateFormatter, weekStart as mondayOf } from './operational-day.mjs';
import { EDIT_ROLES, RepositoryError, requireRole } from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;
const MAX_RESULT = 4000;
const MAX_CRITERION = 4000;
const MAX_NAME = 300;
const MAX_NOTE = 5000;
const MAX_SOURCE = 1000;
const MAX_DAY = 10;
const MAX_CONSTRAINTS = 10;
const MAX_CONSTRAINT_NOTE = 2000;
const MAX_CONSTRAINT_LABEL = 300;

// The module that coordinates the plan: the same tasks module the promise is
// about. Phase one adds no navigation entry, so the existing module gate is the
// honest authorisation for both proposing and reading.
const MODULE = 'tasks';
// The editor with access to the module proposes and coordinates.
const PROPOSE_ROLES = EDIT_ROLES;
// The owner or the editor with publication delegation freezes the plan.
const PUBLISH_ROLES = ['owner', 'editor'];
// The owner or the designated verifier closes and records the causes.
const VERIFY_ROLES = ['owner', 'verifier'];
// Roles that may transcribe a confirmation or a taking on behalf of a person
// without an account.
const TRANSCRIBE_ROLES = ['owner', 'editor', 'demo_user'];

// Stable causes of non-fulfilment, docs section 4.
export const REASON_CODES = Object.freeze([
  'predecessor_incomplete', 'materials', 'equipment', 'crew_availability',
  'access_permit', 'decision_information', 'interference', 'environmental',
  'priority_change', 'insufficient_confirmation', 'to_determine', 'other',
]);
const NOTE_REQUIRED_REASONS = new Set(['other', 'to_determine']);
export const CONSTRAINT_KINDS = Object.freeze(['material', 'access', 'hold', 'resource']);
// The record a constraint may name, per kind. A material line and an ITP hold
// always name theirs; a resource names an asset, a team or a company, or only a
// label; an access condition is a label, because no record describes it.
const CONSTRAINT_REFS = Object.freeze({
  material: Object.freeze(['purchase_order_item']),
  hold: Object.freeze(['itp_point']),
  resource: Object.freeze(['asset', 'team', 'company']),
  access: Object.freeze([]),
});
const REQUIRED_REF = new Set(['material', 'hold']);
// Existence and label of the record a constraint names, both scoped to the site.
const REF_SOURCES = Object.freeze({
  purchase_order_item: Object.freeze({
    select: `i.id AS id, p.po_no || ' \u00b7 ' || COALESCE(i.material_no || ' \u00b7 ', '') || i.description AS label`,
    from: 'purchase_order_items i JOIN purchase_orders p ON p.id = i.purchase_order_id',
    site: 'p.site_id', id: 'i.id',
  }),
  itp_point: Object.freeze({
    select: `id, code || ' \u00b7 ' || title AS label`, from: 'itp_points', site: 'site_id', id: 'id',
  }),
  asset: Object.freeze({
    select: `id, tag || ' \u00b7 ' || name AS label`, from: 'assets', site: 'site_id', id: 'id',
  }),
  team: Object.freeze({ select: 'id, name AS label', from: 'registry_teams', site: 'site_id', id: 'id' }),
  company: Object.freeze({ select: 'id, name AS label', from: 'registry_companies', site: 'site_id', id: 'id' }),
});
// Resolved label of the record a constraint names, read at the moment that
// matters (live read, or publication for the frozen copy).
async function referenceLabel(db, siteId, refKind, refId) {
  if (!refKind || !refId) return null;
  const source = REF_SOURCES[refKind];
  if (!source) return null;
  const rows = await db.all(`SELECT ${source.select} FROM ${source.from}
    WHERE ${source.site} = ? AND ${source.id} = ?`, siteId, refId);
  return rows[0]?.label ?? null;
}
// A reference label is data of its source module: a member without that module
// must not read it, even when the label was frozen in a published snapshot.
const REF_MODULES = Object.freeze({
  purchase_order_item: 'logistics', itp_point: 'quality',
  team: 'registry', company: 'registry',
});
async function allowedReferenceKinds(db, siteId, user) {
  const allowed = new Map();
  for (const [refKind, module] of Object.entries(REF_MODULES)) {
    allowed.set(refKind, user ? await moduleAllowed(db, siteId, user, module) : true);
  }
  return allowed;
}
// The constraint content kept in the append-only event trail, so a removed
// constraint is not lost when its live row is deleted.
const constraintEventNote = row => JSON.stringify({
  constraint_id: row.id ?? row.constraint_id ?? null, kind: row.kind, ref_kind: row.ref_kind ?? null,
  ref_id: row.ref_id ?? null, label: row.label ?? null, note: row.note ?? null,
});
export const CONFIRMATION_FORMS = Object.freeze(['structured_confirmation', 'diary_entry', 'attachment']);
export const OUTCOMES = Object.freeze(['mantenuto', 'mancato', 'annullato']);
export const STATUSES = Object.freeze(['proposto', 'preso', 'mantenuto', 'mancato', 'annullato']);

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const notFound = () => fail(404, 'Commitment not found.', 'COMMITMENT_NOT_FOUND');

// The write may run inside the caller's transaction (idempotent replay) or own
// one. The transaction executor has no `transaction` of its own, so this never
// nests a transaction on a driver that would not support it.
function transact(db, fn) {
  return typeof db.transaction === 'function' ? db.transaction(fn) : fn(db);
}

function object(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail(400, 'Expected a JSON object.', 'VALIDATION_ERROR');
  }
  return input;
}

function validId(value, field = 'id') {
  if (typeof value !== 'string' || !uuid.test(value)) fail(400, `Invalid ${field}.`, 'VALIDATION_ERROR');
  return value.toLowerCase();
}

function text(value, field, { required = false, max = MAX_NOTE } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') fail(400, `${field} is required.`, 'VALIDATION_ERROR');
  const result = value.trim();
  if (required && !result) fail(400, `${field} is required.`, 'VALIDATION_ERROR');
  if (result.length > max) fail(400, `${field} is too long.`, 'VALIDATION_ERROR');
  if (!result.isWellFormed()) fail(400, `Invalid ${field}.`, 'VALIDATION_ERROR');
  return result || null;
}

function day(value, field) {
  const result = text(value, field, { required: true, max: MAX_DAY });
  const parsed = Date.parse(`${result}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result) || !Number.isFinite(parsed) ||
      new Date(parsed).toISOString().slice(0, 10) !== result) {
    fail(400, `${field} must be a valid YYYY-MM-DD date.`, 'VALIDATION_ERROR');
  }
  return result;
}

function instant(value, field) {
  const result = text(value, field, { required: true, max: 60 });
  // An offset-less timestamp would be read in the server's time zone: the same
  // payload would then pass or fail depending on where the process runs. Require
  // an explicit Z or numeric offset.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(result)) {
    fail(400, `${field} must be an ISO instant with Z or a numeric offset.`, 'VALIDATION_ERROR');
  }
  const parsed = Date.parse(result);
  if (!Number.isFinite(parsed)) fail(400, `${field} must be an ISO instant.`, 'VALIDATION_ERROR');
  return new Date(parsed).toISOString();
}

function addDays(value, days) {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function localFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone, calendar: 'iso8601', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
}

// The UTC instant of a local wall clock on a given day, using the same
// bracket-and-offset rule as calendarDayStart: a clock that does not exist
// because of a DST jump resolves to the first instant at or after it, so the
// declared deadline is never earlier than the local wall clock says.
function wallClockInstant(value, clock, timeZone) {
  const target = Date.parse(`${value}T${clock}:00.000Z`);
  const formatter = localFormatter(timeZone);
  const parts = at => Object.fromEntries(formatter.formatToParts(new Date(at))
    .map(part => [part.type, part.value]));
  const wallAt = at => {
    const local = parts(at);
    return Date.parse(`${local.year.padStart(4, '0')}-${local.month}-${local.day}T${local.hour}:${local.minute}:00.000Z`);
  };
  const offsetAt = at => wallAt(at) - at;
  const before = offsetAt(target - DAY_MS);
  const after = offsetAt(target + DAY_MS);
  const candidates = [...new Set([target - before, target - after])].sort((left, right) => left - right);
  const exact = candidates.find(candidate => Number.isFinite(wallAt(candidate)) && wallAt(candidate) === target);
  if (exact !== undefined) return exact;
  // The wall clock does not exist on that day: a daylight-saving jump skipped
  // it. In a gap the two offset-derived candidates bracket the transition: one
  // lands before it with a wall clock below the requested time, the other after
  // it with a wall clock above. Binary search between them for the first instant
  // whose wall clock has reached the requested time, whatever the site's offset.
  let [low, high] = candidates;
  if (wallAt(low) >= target) return low;
  if (wallAt(high) < target) return high;
  for (let step = 0; step < 48; step++) {
    const middle = (low + high) / 2;
    if (wallAt(middle) >= target) high = middle; else low = middle;
  }
  return high;
}

// The deadline is the opening cutoff of the operational day after the promised
// one, excluded: work after it is late even when verified later.
export function commitmentDeadline(promisedDay, { timeZone, cutoff }) {
  return new Date(wallClockInstant(addDays(promisedDay, 1), cutoff, timeZone)).toISOString();
}

async function calendar(db, siteId) {
  const row = await db.get('SELECT time_zone, day_cutoff_time, demo_sandbox FROM sites WHERE id = ?', siteId);
  if (!row) fail(404, 'Site not found.', 'SITE_NOT_FOUND');
  return row;
}

async function memberRole(db, siteId, userId) {
  const row = await db.get('SELECT role FROM accessible_site_members WHERE site_id = ? AND user_id = ?', siteId, userId);
  return row?.role ?? null;
}

// Verification is a second act by someone other than the taker. If the current
// memberships and module presets offer no such person, the promise cannot be
// taken: no silent default and no automatic verifier.
async function distinctVerifierAvailable(db, siteId, takerId) {
  const candidates = await db.all(`SELECT m.user_id FROM accessible_site_members m
    JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL AND u.restricted_at IS NULL
    WHERE m.site_id = ? AND m.user_id <> ? AND m.role IN ('owner', 'verifier')`, siteId, takerId);
  for (const candidate of candidates) {
    if (await moduleAllowed(db, siteId, { id: candidate.user_id }, MODULE)) return true;
  }
  return false;
}

async function loadCommitment(db, siteId, commitmentId) {
  const row = await db.get(`SELECT * FROM weekly_commitments WHERE id = ? AND site_id = ?`, commitmentId, siteId);
  if (!row) notFound();
  return row;
}

function publicCommitment(row) {
  return {
    id: row.id,
    site_id: row.site_id,
    task_id: row.task_id,
    supersedes_id: row.supersedes_id,
    proposed_by_id: row.proposed_by_id,
    taken_by_id: row.taken_by_id,
    recorded_by_id: row.recorded_by_id,
    responsible_kind: row.responsible_kind,
    responsible_name: row.responsible_name,
    result: row.result,
    criterion: row.criterion,
    confirmation_form: row.confirmation_form,
    promised_day: row.promised_day,
    taken_at: row.taken_at,
    status: row.status,
    status_reason_code: row.status_reason_code,
    status_reason_note: row.status_reason_note,
    closed_by_id: row.closed_by_id,
    closed_at: row.closed_at,
    confirmed_by_id: row.confirmed_by_id,
    confirmed_at: row.confirmed_at,
    confirmation_source: row.confirmation_source,
    confirmation_admissible: row.confirmation_admissible === true || row.confirmation_admissible === 1,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function appendEvent(tx, { siteId, commitmentId = null, snapshotId = null, action, fromStatus = null,
  toStatus = null, actorId, recordedById, at, reasonCode = null, reasonNote = null, source = null }) {
  await tx.run(`INSERT INTO weekly_commitment_events
    (id, site_id, commitment_id, snapshot_id, action, from_status, to_status, actor_id, recorded_by_id,
     at, reason_code, reason_note, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  randomUUID(), siteId, commitmentId, snapshotId, action, fromStatus, toStatus, actorId, recordedById,
  at, reasonCode, reasonNote, source);
}

function reasonCode(value) {
  const code = text(value, 'reason_code', { required: true, max: 80 });
  if (!REASON_CODES.includes(code)) fail(400, 'reason_code is not in the catalogue.', 'VALIDATION_ERROR');
  return code;
}

function confirmationForm(value) {
  const form = text(value, 'confirmation_form', { required: true, max: 40 });
  if (!CONFIRMATION_FORMS.includes(form)) fail(400, 'confirmation_form is invalid.', 'VALIDATION_ERROR');
  return form;
}

function weekKey(value) {
  const week = day(value, 'week_start');
  if (mondayOf(week) !== week) fail(400, 'week_start must be a Monday.', 'VALIDATION_ERROR');
  return week;
}

// The planning week of a request: the ISO week (Monday first) read on the site's
// own calendar. An instant belongs to the local week of the site, so the same
// instant can open a different week in Rome and in London.
export function planningWeekStart(instant, timeZone) {
  return mondayOf(calendarDateFormatter(timeZone)(instant));
}

// The horizon is explicit: the promised day belongs to the planning week of the
// request, the one the caller declares or the local week of the site containing
// the request. Proposing and taking a promise share this rule, so the same day
// is admissible in both acts or in neither.
function assertWithinPlanningHorizon(promisedDay, planningWeek, timeZone) {
  if (promisedDay === null) return;
  const week = planningWeek ?? planningWeekStart(new Date(), timeZone);
  if (promisedDay < week || promisedDay >= addDays(week, 7)) {
    fail(422, `promised_day must fall in the planning week ${week} to ${addDays(week, 6)} (${timeZone}).`,
      'COMMITMENT_OUTSIDE_HORIZON');
  }
}

// The coordinator proposes a commitment for one task of the site. The task
// belongs to the same site: a task of another site, even with double
// membership, is not linkable and leaves no aggregate effect.
export async function createCommitment(db, siteId, input, user) {
  object(input);
  siteId = validId(siteId, 'site_id');
  const taskId = validId(input.task_id, 'task_id');
  const result = text(input.result, 'result', { required: true, max: MAX_RESULT });
  const criterion = text(input.criterion, 'criterion', { required: true, max: MAX_CRITERION });
  const promisedDay = input.promised_day == null ? null : day(input.promised_day, 'promised_day');
  const kind = text(input.responsible_kind, 'responsible_kind', { max: 20 });
  const name = text(input.responsible_name, 'responsible_name', { max: MAX_NAME });
  if ((kind === null) !== (name === null)) {
    fail(400, 'responsible_kind and responsible_name must be provided together.', 'VALIDATION_ERROR');
  }
  if (kind !== null && !['crew', 'company'].includes(kind)) {
    fail(400, 'responsible_kind must be crew or company.', 'VALIDATION_ERROR');
  }
  return transact(db, async tx => {
    await requireRole(tx, siteId, user, PROPOSE_ROLES);
    await requireModule(tx, siteId, user, MODULE);
    const task = await tx.get('SELECT id FROM tasks WHERE id = ? AND site_id = ?', taskId, siteId);
    if (!task) fail(404, 'Task not found on this site.', 'TASK_NOT_FOUND');
    // Seeded demo tasks are rebuilt from scratch by the reference-day refresh,
    // which deletes and re-inserts them. A commitment would block that rebuild
    // through its foreign key, so a disposable fixture task cannot be promised
    // until phase two integrates the commitment rows into the seed lifecycle.
    const fixture = await tx.get(
      `SELECT 1 AS found FROM demo_seed_records WHERE table_name = 'tasks' AND record_id = ?`, taskId);
    if (fixture) fail(409, 'A disposable demo task cannot take a commitment.', 'TASK_NOT_PERSISTENT');
    const now = new Date().toISOString();
    const id = randomUUID();
    const site = await calendar(tx, siteId);
    // The horizon is explicit: the promised day belongs to the planning week of
    // the request, the one the caller declares or the local week containing the
    // request. Recording stays at the instant of the write, never backdated.
    const planningWeek = input.week_start == null ? null : weekKey(input.week_start);
    assertWithinPlanningHorizon(promisedDay, planningWeek, site.time_zone);
    await tx.run(`INSERT INTO weekly_commitments
      (id, site_id, task_id, proposed_by_id, recorded_by_id, responsible_kind, responsible_name,
       result, criterion, promised_day, promised_time_zone, promised_day_cutoff,
       status, version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposto', 1, ?, ?)`,
    id, siteId, taskId, user.id, user.id, kind, name, result, criterion, promisedDay,
    site.time_zone, site.day_cutoff_time, now, now);
    await appendEvent(tx, {
      siteId, commitmentId: id, action: 'proposed', toStatus: 'proposto',
      actorId: user.id, recordedById: user.id, at: now,
    });
    return publicCommitment(await loadCommitment(tx, siteId, id));
  });
}

// An authorised representative takes the promise. An editor may transcribe it
// for a person without an account: the account records, the person stays named
// as the taker.
export async function takeCommitment(db, siteId, commitmentId, input, user) {
  object(input);
  siteId = validId(siteId, 'site_id');
  commitmentId = validId(commitmentId, 'commitment_id');
  const takenById = input.taken_by_id == null ? user.id : validId(input.taken_by_id, 'taken_by_id');
  const promisedDay = day(input.promised_day, 'promised_day');
  // The planning week the taking declares, validated with the other input: an
  // invalid week is refused before any read or write happens.
  const planningWeek = input.week_start == null ? null : weekKey(input.week_start);
  const form = confirmationForm(input.confirmation_form);
  const result = input.result == null ? null : text(input.result, 'result', { required: true, max: MAX_RESULT });
  const criterion = input.criterion == null ? null : text(input.criterion, 'criterion', { required: true, max: MAX_CRITERION });
  let kind = text(input.responsible_kind, 'responsible_kind', { max: 20 });
  let name = text(input.responsible_name, 'responsible_name', { max: MAX_NAME });
  if ((kind === null) !== (name === null)) {
    fail(400, 'responsible_kind and responsible_name must be provided together.', 'VALIDATION_ERROR');
  }
  if (kind !== null && !['crew', 'company'].includes(kind)) {
    fail(400, 'responsible_kind must be crew or company.', 'VALIDATION_ERROR');
  }
  return transact(db, async tx => {
    const actorRole = await memberRole(tx, siteId, user.id);
    if (!actorRole) fail(403, 'Insufficient site role.', 'FORBIDDEN');
    await requireModule(tx, siteId, user, MODULE);
    // Takings and publication share the site lock: a taking that overlaps a
    // publication must either precede the frozen cohort or follow the
    // published_at boundary, never fall in between and disappear from both.
    await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
    if (takenById !== user.id && !TRANSCRIBE_ROLES.includes(actorRole)) {
      fail(403, 'Only an editor may transcribe a taking.', 'FORBIDDEN');
    }
    if (takenById !== user.id) {
      const takerRole = await memberRole(tx, siteId, takenById);
      if (!takerRole) fail(400, 'The taker must be a member of the site.', 'TAKER_NOT_MEMBER');
      if (takerRole === 'viewer') fail(403, 'A viewer cannot take a commitment.', 'FORBIDDEN');
    } else if (actorRole === 'viewer') {
      fail(403, 'A viewer cannot take a commitment.', 'FORBIDDEN');
    }
    const current = await loadCommitment(tx, siteId, commitmentId);
    if (current.status !== 'proposto') {
      fail(409, 'Only a proposed commitment can be taken.', 'COMMITMENT_CONFLICT');
    }
    if (kind === null && current.responsible_kind !== null) {
      // The proposal already named the operational owner: taking the promise
      // without repeating the fields keeps that owner instead of falling back
      // to the task's company.
      kind = current.responsible_kind;
      name = current.responsible_name;
    } else if (kind === null) {
      const task = await tx.get('SELECT company FROM tasks WHERE id = ? AND site_id = ?', current.task_id, siteId);
      if (task?.company && task.company.trim()) {
        kind = 'company';
        name = text(task.company, 'responsible_name', { max: MAX_NAME });
      } else {
        fail(400, 'responsible_kind and responsible_name are required to take a commitment.', 'VALIDATION_ERROR');
      }
    }
    if (!await distinctVerifierAvailable(tx, siteId, takenById)) {
      fail(409, 'No site member other than the taker can verify this commitment; add an owner or verifier with access to the plan first.',
        'VERIFIER_NOT_AVAILABLE');
    }
    const now = new Date().toISOString();
    // The applicable calendar is the one in force when the promise is taken,
    // not the one stored when it was proposed: a site change in between must
    // not leave the commitment on a calendar nobody agreed to.
    const site = await calendar(tx, siteId);
    // Taking obeys the same horizon as proposing: the promised day belongs to
    // the planning week of the request, so a taking cannot move a promise into
    // a week the coordinator never planned. Nothing is written when it is
    // refused: the proposal stays proposed.
    assertWithinPlanningHorizon(promisedDay, planningWeek, site.time_zone);
    const written = await tx.run(`UPDATE weekly_commitments SET
      status = 'preso', taken_by_id = ?, recorded_by_id = ?, promised_day = ?, taken_at = ?,
      promised_time_zone = ?, promised_day_cutoff = ?,
      confirmation_form = ?, responsible_kind = ?, responsible_name = ?,
      result = COALESCE(?, result), criterion = COALESCE(?, criterion),
      version = version + 1, updated_at = ?
      WHERE id = ? AND site_id = ? AND status = 'proposto' AND version = ?`,
    takenById, user.id, promisedDay, now, site.time_zone, site.day_cutoff_time,
    form, kind, name, result, criterion, now,
    commitmentId, siteId, current.version);
    if (Number(written.rowCount) !== 1) fail(409, 'The commitment was changed concurrently.', 'COMMITMENT_CONFLICT');
    await appendEvent(tx, {
      siteId, commitmentId, action: 'taken', fromStatus: 'proposto', toStatus: 'preso',
      actorId: user.id, recordedById: user.id, at: now,
    });
    return publicCommitment(await loadCommitment(tx, siteId, commitmentId));
  });
}

// Closes a proposal (withdrawal) or a taken promise (kept, missed, cancelled).
// Closure atomically validates permission, status, site and the proof.
export async function closeCommitment(db, siteId, commitmentId, input, user) {
  object(input);
  siteId = validId(siteId, 'site_id');
  commitmentId = validId(commitmentId, 'commitment_id');
  const outcome = text(input.outcome, 'outcome', { required: true, max: 40 });
  if (!OUTCOMES.includes(outcome)) {
    fail(400, 'outcome must be mantenuto, mancato or annullato.', 'VALIDATION_ERROR');
  }
  return transact(db, async tx => {
    await requireModule(tx, siteId, user, MODULE);
    const current = await loadCommitment(tx, siteId, commitmentId);

    if (outcome === 'annullato') {
      // A withdrawn proposal may be cancelled while preserving the trail; a
      // taken promise may be cancelled with a reason before or after the
      // publication (after publication it stays in the cohort at zero).
      const actorRole = await memberRole(tx, siteId, user.id);
      if (!actorRole) fail(403, 'Insufficient site role.', 'FORBIDDEN');
      // A proposal is withdrawn by its author or an editor. A taken promise is
      // cancelled only by the owner or the verifier: an editor cannot zero its
      // own promise without an independent verification.
      const allowed = current.status === 'proposto'
        ? (TRANSCRIBE_ROLES.includes(actorRole) || current.proposed_by_id === user.id)
        : VERIFY_ROLES.includes(actorRole);
      if (!allowed) fail(403, 'Insufficient site role to cancel this commitment.', 'FORBIDDEN');
      if (!['proposto', 'preso'].includes(current.status)) {
        fail(409, 'Only a proposal or a taken commitment can be cancelled.', 'COMMITMENT_CONFLICT');
      }
      // The reason is structured: the PPC reports cancellations by code, so a
      // free note alone would collapse every cancellation into one bucket.
      const code = reasonCode(input.reason_code);
      const note = text(input.reason_note ?? input.reason, 'reason_note',
        { required: NOTE_REQUIRED_REASONS.has(code), max: MAX_NOTE });
      const now = new Date().toISOString();
      const written = await tx.run(`UPDATE weekly_commitments SET
        status = 'annullato', status_reason_code = ?, status_reason_note = ?,
        closed_by_id = ?, closed_at = ?,
        version = version + 1, updated_at = ?
        WHERE id = ? AND site_id = ? AND status = ? AND version = ?`,
      code, note, user.id, now, now, commitmentId, siteId, current.status, current.version);
      if (Number(written.rowCount) !== 1) fail(409, 'The commitment was changed concurrently.', 'COMMITMENT_CONFLICT');
      await appendEvent(tx, {
        siteId, commitmentId, action: 'cancelled', fromStatus: current.status, toStatus: 'annullato',
        actorId: user.id, recordedById: user.id, at: now, reasonCode: code, reasonNote: note,
      });
      return publicCommitment(await loadCommitment(tx, siteId, commitmentId));
    }

    await requireRole(tx, siteId, user, VERIFY_ROLES);
    if (current.status !== 'preso') {
      fail(409, 'Only a taken commitment can receive an outcome.', 'COMMITMENT_CONFLICT');
    }
    // The calendar frozen with the promise, not the site's current one: changing the
    // time zone or cutoff later must not redefine whether this promise was kept.
    const deadline = commitmentDeadline(current.promised_day, {
      timeZone: current.promised_time_zone, cutoff: current.promised_day_cutoff,
    });
    const now = new Date().toISOString();

    if (outcome === 'mancato') {
      if (Date.parse(now) < Date.parse(deadline)) {
        fail(409, 'A commitment can be missed only after its deadline.', 'NOT_YET_MISSED');
      }
      const code = reasonCode(input.reason_code);
      const note = text(input.reason_note, 'reason_note', { required: NOTE_REQUIRED_REASONS.has(code), max: MAX_NOTE });
      const written = await tx.run(`UPDATE weekly_commitments SET
        status = 'mancato', status_reason_code = ?, status_reason_note = ?,
        closed_by_id = ?, closed_at = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND site_id = ? AND status = 'preso' AND version = ?`,
      code, note, user.id, now, now, commitmentId, siteId, current.version);
      if (Number(written.rowCount) !== 1) fail(409, 'The commitment was changed concurrently.', 'COMMITMENT_CONFLICT');
      await appendEvent(tx, {
        siteId, commitmentId, action: 'missed', fromStatus: 'preso', toStatus: 'mancato',
        actorId: user.id, recordedById: user.id, at: now, reasonCode: code, reasonNote: note,
      });
      return { ...publicCommitment(await loadCommitment(tx, siteId, commitmentId)), deadline_at: deadline };
    }

    // mantenuto: the proof must attest the entire original result before the
    // original deadline, be attributed to a member of the site, and be declared
    // by someone other than the verifier (and other than the taker).
    const confirmedById = validId(input.confirmed_by_id, 'confirmed_by_id');
    const confirmedAt = instant(input.confirmed_at, 'confirmed_at');
    // The form of the confirmation is part of the promise fixed when it was
    // taken. Closing must not raise the numerator by rewriting an attachment
    // into a structured confirmation.
    const requestedForm = input.confirmation_form == null ? null : confirmationForm(input.confirmation_form);
    if (requestedForm !== null && requestedForm !== current.confirmation_form) {
      fail(409, 'The confirmation form was fixed when the promise was taken.', 'CONFIRMATION_FORM_LOCKED');
    }
    const form = current.confirmation_form;
    if (!form) fail(409, 'The commitment has no confirmation form.', 'CONFIRMATION_NOT_ADMISSIBLE');
    if (confirmedById === user.id) {
      fail(409, 'The verifier cannot also declare execution.', 'CONFIRMATION_NOT_ADMISSIBLE');
    }
    if (confirmedById === current.taken_by_id) {
      fail(409, 'The taker cannot verify their own promise.', 'CONFIRMATION_NOT_ADMISSIBLE');
    }
    if (current.taken_by_id === user.id) {
      fail(409, 'Whoever took the promise cannot close it, even by naming another confirmer.',
        'CONFIRMATION_NOT_ADMISSIBLE');
    }
    const confirmerRole = await memberRole(tx, siteId, confirmedById);
    if (!confirmerRole) {
      fail(409, 'The confirmation must come from a member of the site.', 'CONFIRMATION_NOT_ADMISSIBLE');
    }
    // A form alone is not evidence: every kept outcome needs an attributable
    // source to consult.
    const source = text(input.confirmation_source, 'confirmation_source',
      { required: true, max: MAX_SOURCE });
    if (Date.parse(confirmedAt) > Date.parse(new Date().toISOString())) {
      fail(409, 'A completion cannot be recorded in the future.', 'CONFIRMATION_IN_FUTURE');
    }
    if (Date.parse(confirmedAt) >= Date.parse(deadline)) {
      fail(409, 'Work completed after the excluded cutoff cannot be kept.', 'CONFIRMATION_LATE');
    }
    const written = await tx.run(`UPDATE weekly_commitments SET
      status = 'mantenuto', confirmed_by_id = ?, confirmed_at = ?, confirmation_form = ?,
      confirmation_source = ?, confirmation_admissible = TRUE,
      closed_by_id = ?, closed_at = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND site_id = ? AND status = 'preso' AND version = ?`,
    confirmedById, confirmedAt, form, source, user.id, now, now, commitmentId, siteId, current.version);
    if (Number(written.rowCount) !== 1) fail(409, 'The commitment was changed concurrently.', 'COMMITMENT_CONFLICT');
    await appendEvent(tx, {
      siteId, commitmentId, action: 'kept', fromStatus: 'preso', toStatus: 'mantenuto',
      actorId: user.id, recordedById: user.id, at: now, source,
    });
    return { ...publicCommitment(await loadCommitment(tx, siteId, commitmentId)), deadline_at: deadline };
  });
}

// Publishes the plan of a week. The snapshot fixes the calendar, the cohort and
// the original promises: one publication per site and week, and later changes
// never rewrite it.
export async function publishWeek(db, siteId, weekStart, input, user) {
  object(input);
  siteId = validId(siteId, 'site_id');
  const week = weekKey(weekStart);
  const weekEnd = addDays(week, 7);
  return transact(db, async tx => {
    await requireRole(tx, siteId, user, PUBLISH_ROLES);
    await requireModule(tx, siteId, user, MODULE);
    // Serialise with takings (see takeCommitment): the cohort SELECT and the
    // published_at boundary must be observed under the same site lock.
    await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
    const existing = await tx.get('SELECT id FROM weekly_commitment_snapshots WHERE site_id = ? AND week_start = ?', siteId, week);
    if (existing) fail(409, 'This week is already published.', 'WEEK_ALREADY_PUBLISHED');
    const cohort = await tx.all(`SELECT * FROM weekly_commitments
      WHERE site_id = ? AND status = 'preso' AND promised_day >= ? AND promised_day < ?
      ORDER BY created_at, id`, siteId, week, weekEnd);
    const now = new Date().toISOString();
    const snapshotId = randomUUID();
    try {
      await tx.run(`INSERT INTO weekly_commitment_snapshots
        (id, site_id, week_start, version, published_by_id, published_at, item_count)
        VALUES (?, ?, ?, 1, ?, ?, ?)`, snapshotId, siteId, week, user.id, now, cohort.length);
    } catch (error) {
      // A concurrent publication of the same week loses the unique race and
      // receives the same conflict as the sequential second call.
      if (tx.isUniqueViolation(error)) fail(409, 'This week is already published.', 'WEEK_ALREADY_PUBLISHED');
      throw error;
    }
    for (const commitment of cohort) {
      await tx.run(`INSERT INTO weekly_commitment_snapshot_items
        (id, snapshot_id, site_id, commitment_id, task_id, taken_by_id, responsible_kind,
         responsible_name, result, criterion, confirmation_form, promised_day, taken_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      randomUUID(), snapshotId, siteId, commitment.id, commitment.task_id, commitment.taken_by_id,
      commitment.responsible_kind, commitment.responsible_name, commitment.result, commitment.criterion,
      commitment.confirmation_form, commitment.promised_day, commitment.taken_at);
    }
    // The constraints of the cohort freeze with it: a published week reads its
    // frozen copy, never the live row that may have moved on since.
    const frozen = await tx.all(`SELECT c.* FROM weekly_commitment_constraints c
      JOIN weekly_commitment_snapshot_items i ON i.commitment_id = c.commitment_id AND i.snapshot_id = ?
      WHERE c.site_id = ? ORDER BY c.created_at, c.id`, snapshotId, siteId);
    for (const constraint of frozen) {
      // The resolved reference label is frozen with the row: later edits or
      // removals of the referenced record must not rewrite the published week.
      const refLabel = await referenceLabel(tx, siteId, constraint.ref_kind, constraint.ref_id);
      await tx.run(`INSERT INTO weekly_commitment_snapshot_constraints
        (id, snapshot_id, site_id, commitment_id, constraint_id, kind, ref_kind, ref_id, label, ref_label,
         note, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      randomUUID(), snapshotId, siteId, constraint.commitment_id, constraint.id, constraint.kind,
      constraint.ref_kind, constraint.ref_id, constraint.label, refLabel, constraint.note, constraint.created_by,
      constraint.created_at);
    }
    await appendEvent(tx, {
      siteId, snapshotId, action: 'published', actorId: user.id, recordedById: user.id, at: now,
    });
    return {
      id: snapshotId, site_id: siteId, week_start: week, week_end: weekEnd, version: 1,
      published_by_id: user.id, published_at: now, item_count: cohort.length,
    };
  });
}

// PPC = 100 * numerator / denominator on the frozen cohort. Zero denominator is
// not applicable (0/0), never a false 100%.
export async function getWeekPpc(db, siteId, weekStart, user) {
  siteId = validId(siteId, 'site_id');
  const week = weekKey(weekStart);
  const weekEnd = addDays(week, 7);
  await requireRole(db, siteId, user);
  await requireModule(db, siteId, user, MODULE);
  const site = await calendar(db, siteId);
  const snapshot = await db.get('SELECT * FROM weekly_commitment_snapshots WHERE site_id = ? AND week_start = ?', siteId, week);
  const provisional = Date.parse(new Date().toISOString()) <
    wallClockInstant(weekEnd, site.day_cutoff_time, site.time_zone);
  if (!snapshot) {
    return {
      site_id: siteId, week_start: week, week_end: weekEnd, published: false,
      status: 'no_plan', consolidated: false, applicable: false, numerator: 0, denominator: 0, percentage: null,
      open_outcomes: 0, cancellations: [], added_after_publication: { total: 0, open: 0, kept: 0 },
      provisional,
    };
  }
  const denominator = Number((await db.get(
    'SELECT count(*) AS total FROM weekly_commitment_snapshot_items WHERE snapshot_id = ?', snapshot.id))?.total ?? 0);
  // One statement reads every cohort outcome, so the report cannot mix states
  // that never coexisted: a closure committed between two separate queries
  // would otherwise let a "consolidated" answer omit the very outcome that
  // allowed consolidation.
  const outcomes = await db.all(`SELECT i.commitment_id AS commitment_id,
      c.status AS status, c.confirmation_admissible AS admissible,
      COALESCE(c.status_reason_code, 'cancelled') AS reason
    FROM weekly_commitment_snapshot_items i
    JOIN weekly_commitments c ON c.id = i.commitment_id AND c.site_id = i.site_id
    WHERE i.snapshot_id = ?`, snapshot.id);
  let numerator = 0;
  const openIds = [];
  const cancelCounts = new Map();
  for (const row of outcomes) {
    if (row.status === 'preso') openIds.push(row.commitment_id);
    else if (row.status === 'mantenuto' && (row.admissible === true || row.admissible === 1)) numerator++;
    else if (row.status === 'annullato') cancelCounts.set(row.reason, (cancelCounts.get(row.reason) ?? 0) + 1);
  }
  const open = openIds.length;
  const cancellations = [...cancelCounts.entries()].sort(([left], [right]) => left < right ? -1 : 1)
    .map(([reason, count]) => ({ reason, count }));
  // Promises added during the week are manageable and closable, but they are
  // counted apart: the frozen cohort stays the denominator. Only a promise
  // actually taken after the publication is an addition: a proposal withdrawn
  // or a promise cancelled before the snapshot was never in the week's plan.
  const added = await db.get(`SELECT count(*) AS total,
      sum(CASE WHEN status = 'preso' THEN 1 ELSE 0 END) AS open,
      sum(CASE WHEN status = 'mantenuto' AND confirmation_admissible = TRUE THEN 1 ELSE 0 END) AS kept
    FROM weekly_commitments
    WHERE site_id = ? AND promised_day >= ? AND promised_day < ?
      AND status IN ('preso', 'mantenuto', 'mancato', 'annullato')
      AND taken_at IS NOT NULL AND taken_at >= ?
      AND id NOT IN (SELECT commitment_id FROM weekly_commitment_snapshot_items WHERE snapshot_id = ?)`,
  siteId, week, weekEnd, snapshot.published_at, snapshot.id);
  const addedTotal = Number(added?.total ?? 0);
  const applicable = denominator > 0;
  // Consolidation is blocked while the week is over and any outcome is still
  // undecided: the caller receives the count and the identifiers to close.
  if (!provisional && open > 0) {
    fail(409, `Cannot consolidate the week: ${open} outcome(s) still open (${openIds.join(', ')}).`,
      'WEEK_OUTCOMES_OPEN');
  }
  const consolidated = applicable && !provisional;
  return {
    site_id: siteId, week_start: week, week_end: weekEnd, published: true,
    snapshot_id: snapshot.id, version: Number(snapshot.version), published_at: snapshot.published_at,
    status: !applicable ? 'not_applicable' : provisional ? 'provisional' : 'consolidated',
    consolidated,
    applicable,
    numerator, denominator,
    percentage: applicable ? Math.round(1000 * numerator / denominator) / 10 : null,
    open_outcomes: open,
    cancellations,
    added_after_publication: {
      total: addedTotal, open: Number(added?.open ?? 0), kept: Number(added?.kept ?? 0),
    },
    provisional,
  };
}

// ---------------------------------------------------------------------------
// Read model (slice A): list and detail of the promises. Both are read-only
// and gated exactly like the existing week PPC read: any site member with
// the tasks module in force.
// ---------------------------------------------------------------------------

// The list filters: `week_start` is a shortcut for [week, week + 7); `from`
// and `to` form an interval on the promised day; `status` narrows the
// status; `limit` bounds the result (max 500).
function commitmentListFilters(input) {
  const filters = {};
  if (input.week_start != null && input.week_start !== '') {
    const week = day(input.week_start, 'week_start');
    if (mondayOf(week) !== week) fail(400, 'week_start must be a Monday.', 'VALIDATION_ERROR');
    filters.from = week;
    filters.to = addDays(week, 7);
  }
  if ((input.from != null && input.from !== '') || (input.to != null && input.to !== '')) {
    if (input.from == null || input.from === '' || input.to == null || input.to === '') {
      fail(400, 'from and to must be provided together.', 'VALIDATION_ERROR');
    }
    filters.from = day(input.from, 'from');
    filters.to = day(input.to, 'to');
    if (filters.to < filters.from) fail(400, 'to must not be before from.', 'VALIDATION_ERROR');
  }
  if (input.status != null && input.status !== '') {
    if (!STATUSES.includes(input.status)) fail(400, 'status is not a known status.', 'VALIDATION_ERROR');
    filters.status = input.status;
  }
  let limit = 500;
  if (input.limit != null && input.limit !== '') {
    if (!/^\d+$/.test(input.limit)) fail(400, 'limit must be a positive integer.', 'VALIDATION_ERROR');
    limit = Number(input.limit);
    if (limit < 1 || limit > 500) fail(400, 'limit must be between 1 and 500.', 'VALIDATION_ERROR');
  }
  filters.limit = limit;
  return filters;
}

// The task of the commitment, joined read-only. A task of another site is not
// linkable, so the join keeps the task inside the site perimeter.
function commitmentTaskFields(row) {
  return {
    task_title: row?.task_title ?? null,
    task_status: row?.task_status ?? null,
    task_company: row?.task_company ?? null,
  };
}

// The WBS of the commitment is the one of its task: nothing is duplicated on
// the promise, and a task without a WBS simply has none.
function commitmentWbs(row) {
  return { wbs: row?.task_wbs_id ? { id: row.task_wbs_id, code: row.task_wbs_code ?? null } : null };
}

const TASK_JOIN = `LEFT JOIN tasks t ON t.id = c.task_id AND t.site_id = c.site_id
    LEFT JOIN project_structure p ON p.id = t.wbs_id AND p.site_id = c.site_id`;
const TASK_COLUMNS = `c.*, t.title AS task_title, t.status AS task_status, t.company AS task_company,
    t.wbs_id AS task_wbs_id, p.wbs_code AS task_wbs_code`;

// Reads the constraints of several commitments. A commitment that is part of a
// published week shows its frozen copy from the snapshot; what was added after
// the publication follows it, marked as not frozen.
async function constraintsByCommitment(db, siteId, commitmentIds, user = null) {
  const result = new Map(commitmentIds.map(id => [id, []]));
  if (!commitmentIds.length) return result;
  const ids = commitmentIds.map(() => '?').join(', ');
  const live = await db.all(`SELECT * FROM weekly_commitment_constraints
    WHERE site_id = ? AND commitment_id IN (${ids}) ORDER BY created_at, id`, siteId, ...commitmentIds);
  const frozen = await db.all(`SELECT * FROM weekly_commitment_snapshot_constraints
    WHERE site_id = ? AND commitment_id IN (${ids}) ORDER BY created_at, id`, siteId, ...commitmentIds);
  const allowed = await allowedReferenceKinds(db, siteId, user);
  const labels = new Map();
  for (const refKind of Object.keys(REF_SOURCES)) {
    // Frozen rows carry the label resolved at publication; only live rows are
    // resolved against the current reference tables. A source module the member
    // cannot read is not looked up at all.
    if (allowed.get(refKind) === false) continue;
    const wanted = [...new Set(live
      .filter(row => row.ref_kind === refKind && row.ref_id).map(row => row.ref_id))];
    if (!wanted.length) continue;
    const source = REF_SOURCES[refKind];
    const rows = await db.all(`SELECT ${source.select} FROM ${source.from}
      WHERE ${source.site} = ? AND ${source.id} IN (${wanted.map(() => '?').join(', ')})`, siteId, ...wanted);
    for (const row of rows) labels.set(`${refKind}:${row.id}`, row.label);
  }
  const frozenIds = new Set();
  for (const row of frozen) {
    const item = publicConstraint(row, true, labels, allowed);
    frozenIds.add(item.id);
    result.get(row.commitment_id)?.push(item);
  }
  for (const row of live) {
    if (frozenIds.has(row.id)) continue;
    result.get(row.commitment_id)?.push(publicConstraint(row, false, labels, allowed));
  }
  return result;
}

function publicConstraint(row, frozen, refLabels, allowed) {
  const id = frozen ? row.constraint_id : row.id;
  const readable = !allowed || allowed.get(row.ref_kind) !== false;
  const refLabel = !readable ? null : frozen ? (row.ref_label ?? null)
    : (row.ref_kind && row.ref_id ? (refLabels.get(`${row.ref_kind}:${row.ref_id}`) ?? null) : null);
  return {
    id,
    commitment_id: row.commitment_id,
    kind: row.kind,
    ref_kind: row.ref_kind ?? null,
    ref_id: row.ref_id ?? null,
    label: row.label ?? null,
    ref_label: refLabel,
    display_label: row.label ?? refLabel,
    note: row.note ?? null,
    created_by: row.created_by,
    created_at: row.created_at,
    frozen,
  };
}

function publicCommitmentWithTask(row, site) {
  const commitment = publicCommitment(row);
  if (row.promised_day) {
    commitment.deadline_at = commitmentDeadline(row.promised_day, {
      timeZone: row.promised_time_zone || site.time_zone,
      cutoff: row.promised_day_cutoff || site.day_cutoff_time,
    });
  }
  return { ...commitment, ...commitmentTaskFields(row), ...commitmentWbs(row) };
}

// The list keeps the proposals without a promised day: they have no day to
// fall in the interval, but they must not disappear from the list.
export async function listCommitments(db, siteId, input, user) {
  siteId = validId(siteId, 'site_id');
  const filters = commitmentListFilters(input ?? {});
  await requireRole(db, siteId, user);
  await requireModule(db, siteId, user, MODULE);
  const site = await calendar(db, siteId);
  const conditions = ['c.site_id = ?'];
  const values = [siteId];
  if (filters.from != null) {
    conditions.push('((c.promised_day >= ? AND c.promised_day < ?) OR (c.status = ? AND c.promised_day IS NULL))');
    values.push(filters.from, filters.to, 'proposto');
  }
  if (filters.status != null) {
    conditions.push('c.status = ?');
    values.push(filters.status);
  }
  const rows = await db.all(`SELECT ${TASK_COLUMNS}
    FROM weekly_commitments c
    ${TASK_JOIN}
    WHERE ${conditions.join(' AND ')}
    ORDER BY c.promised_day IS NULL, c.promised_day, c.created_at, c.id
    LIMIT ?`, ...values, filters.limit);
  const constraints = await constraintsByCommitment(db, siteId, rows.map(row => row.id), user);
  return rows.map(row => ({ ...publicCommitmentWithTask(row, site), constraints: constraints.get(row.id) ?? [] }));
}

function publicCommitmentEvent(row) {
  return {
    id: row.id,
    action: row.action,
    from_status: row.from_status,
    to_status: row.to_status,
    actor_id: row.actor_id,
    recorded_by_id: row.recorded_by_id,
    at: row.at,
    reason_code: row.reason_code,
    reason_note: row.reason_note,
    source: row.source,
  };
}

// The detail adds the task fields (joined inside the site perimeter), the WBS
// of the task, the constraints (frozen ones from the published week), the
// deadline of the promised day (when there is one) and the append-only events,
// ordered by instant then id.
export async function getCommitment(db, siteId, commitmentId, user) {
  siteId = validId(siteId, 'site_id');
  commitmentId = validId(commitmentId, 'commitment_id');
  await requireRole(db, siteId, user);
  await requireModule(db, siteId, user, MODULE);
  const row = await db.get(`SELECT ${TASK_COLUMNS}
    FROM weekly_commitments c
    ${TASK_JOIN}
    WHERE c.id = ? AND c.site_id = ?`, commitmentId, siteId);
  if (!row) notFound();
  const site = await calendar(db, siteId);
  const commitment = publicCommitmentWithTask(row, site);
  const events = await db.all('SELECT * FROM weekly_commitment_events WHERE commitment_id = ? AND site_id = ? ORDER BY at, id', commitmentId, siteId);
  commitment.events = events.map(publicCommitmentEvent);
  commitment.constraints = (await constraintsByCommitment(db, siteId, [commitmentId], user)).get(commitmentId) ?? [];
  return commitment;
}

// ---------------------------------------------------------------------------
// Constraints (F-12a): the preconditions of a promise. Reading is gated like
// the other reads of the module; adding and removing are gated like proposing.
// ---------------------------------------------------------------------------

const constraintNotFound = () => fail(404, 'Constraint not found.', 'CONSTRAINT_NOT_FOUND');

export async function listCommitmentConstraints(db, siteId, commitmentId, user) {
  siteId = validId(siteId, 'site_id');
  commitmentId = validId(commitmentId, 'commitment_id');
  await requireRole(db, siteId, user);
  await requireModule(db, siteId, user, MODULE);
  await loadCommitment(db, siteId, commitmentId);
  return (await constraintsByCommitment(db, siteId, [commitmentId], user)).get(commitmentId) ?? [];
}

// Adds one constraint to a commitment of the site. A reference must name a
// record of the same site: a record of another site is not linkable.
export async function addCommitmentConstraint(db, siteId, commitmentId, input, user) {
  object(input);
  siteId = validId(siteId, 'site_id');
  commitmentId = validId(commitmentId, 'commitment_id');
  const kind = text(input.kind, 'kind', { required: true, max: 20 });
  if (!CONSTRAINT_KINDS.includes(kind)) {
    fail(400, 'kind must be material, access, hold or resource.', 'VALIDATION_ERROR');
  }
  const refKind = text(input.ref_kind, 'ref_kind', { max: 40 });
  const refId = input.ref_id == null ? null : validId(input.ref_id, 'ref_id');
  const label = text(input.label, 'label', { max: MAX_CONSTRAINT_LABEL });
  const note = text(input.note, 'note', { max: MAX_CONSTRAINT_NOTE });
  if ((refKind === null) !== (refId === null)) {
    fail(400, 'ref_kind and ref_id must be provided together.', 'VALIDATION_ERROR');
  }
  if (refKind !== null && !CONSTRAINT_REFS[kind].includes(refKind)) {
    fail(400, `A ${kind} constraint cannot name a ${refKind}.`, 'VALIDATION_ERROR');
  }
  if (REQUIRED_REF.has(kind) && refId === null) {
    fail(400, `A ${kind} constraint must name its ${CONSTRAINT_REFS[kind][0]}.`, 'VALIDATION_ERROR');
  }
  if (refId === null && label === null) {
    fail(400, 'A constraint needs a reference or a label.', 'VALIDATION_ERROR');
  }
  return transact(db, async tx => {
    await requireRole(tx, siteId, user, PROPOSE_ROLES);
    await requireModule(tx, siteId, user, MODULE);
    await loadCommitment(tx, siteId, commitmentId);
    // Shares the site lock with publication: a constraint of a week being frozen
    // either precedes the snapshot or is an addition, never in between.
    await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
    if (refId !== null) {
      const source = REF_SOURCES[refKind];
      const found = await tx.get(`SELECT ${source.id} AS id FROM ${source.from}
        WHERE ${source.site} = ? AND ${source.id} = ?`, siteId, refId);
      if (!found) fail(404, 'The referenced record does not exist on this site.', 'CONSTRAINT_REF_NOT_FOUND');
    }
    const total = await tx.get(`SELECT count(*) AS total FROM weekly_commitment_constraints
      WHERE site_id = ? AND commitment_id = ?`, siteId, commitmentId);
    if (Number(total?.total ?? 0) >= MAX_CONSTRAINTS) {
      fail(409, `A commitment takes at most ${MAX_CONSTRAINTS} constraints.`, 'CONSTRAINT_LIMIT_REACHED');
    }
    const duplicate = await tx.get(`SELECT id FROM weekly_commitment_constraints
      WHERE commitment_id = ? AND kind = ? AND COALESCE(ref_kind, '') = ? AND COALESCE(ref_id, '') = ?
        AND lower(COALESCE(label, '')) = lower(?)`,
    commitmentId, kind, refKind ?? '', refId ?? '', label ?? '');
    if (duplicate) fail(409, 'This constraint is already recorded.', 'CONSTRAINT_DUPLICATE');
    const now = new Date().toISOString();
    const id = randomUUID();
    try {
      await tx.run(`INSERT INTO weekly_commitment_constraints
        (id, site_id, commitment_id, kind, ref_kind, ref_id, label, note, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, siteId, commitmentId, kind, refKind, refId, label, note, user.id, now);
    } catch (error) {
      if (tx.isUniqueViolation(error)) fail(409, 'This constraint is already recorded.', 'CONSTRAINT_DUPLICATE');
      throw error;
    }
    await appendEvent(tx, {
      siteId, commitmentId, action: 'constraint_added', actorId: user.id, recordedById: user.id, at: now,
      reasonCode: kind, source: refKind === null ? null : `${refKind}:${refId}`,
      reasonNote: constraintEventNote({ id, kind, ref_kind: refKind, ref_id: refId, label, note }),
    });
    const constraints = (await constraintsByCommitment(tx, siteId, [commitmentId], user)).get(commitmentId) ?? [];
    return constraints.find(row => row.id === id);
  });
}

// Removes a constraint that no published week froze. Once a snapshot contains
// it, the frozen copy is the published plan and the live row is not removable.
export async function removeCommitmentConstraint(db, siteId, id, user, commitmentId = null) {
  siteId = validId(siteId, 'site_id');
  id = validId(id, 'id');
  if (commitmentId !== null) commitmentId = validId(commitmentId, 'commitment_id');
  return transact(db, async tx => {
    await requireRole(tx, siteId, user, PROPOSE_ROLES);
    await requireModule(tx, siteId, user, MODULE);
    await tx.run('UPDATE sites SET id = id WHERE id = ?', siteId);
    const row = await tx.get('SELECT * FROM weekly_commitment_constraints WHERE id = ? AND site_id = ?', id, siteId);
    if (!row || (commitmentId !== null && row.commitment_id !== commitmentId)) constraintNotFound();
    const frozen = await tx.get(`SELECT snapshot_id FROM weekly_commitment_snapshot_constraints
      WHERE site_id = ? AND constraint_id = ?`, siteId, id);
    if (frozen) {
      fail(409, 'A constraint frozen by a published week cannot be removed.', 'CONSTRAINT_FROZEN');
    }
    await tx.run('DELETE FROM weekly_commitment_constraints WHERE id = ? AND site_id = ?', id, siteId);
    await appendEvent(tx, {
      siteId, commitmentId: row.commitment_id, action: 'constraint_removed', actorId: user.id,
      recordedById: user.id, at: new Date().toISOString(), reasonCode: row.kind,
      source: row.ref_kind === null ? null : `${row.ref_kind}:${row.ref_id}`,
      reasonNote: constraintEventNote(row),
    });
    return { id, commitment_id: row.commitment_id, removed: true };
  });
}
