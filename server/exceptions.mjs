// Cross-module exceptions aggregator (epic 5, phase 1 backend slice).
//
// This module is read-only: it never mutates a row and adds no schema. Every
// rule reads existing registers, is gated per site by accessible_site_members
// and moduleAllowed, and reports an explicit `unavailable` state (count null)
// when the underlying source is absent. A missing source is never a zero.
// A rule may also declare a stricter visibility condition (`allowed`): a member
// who may not read the underlying register gets the rule omitted for that
// site, exactly as for a denied module, so not even a count reaches them.

import { moduleAllowed } from './module-access.mjs';
import {
  calendarDateFormatter, calendarDayAge, operationalDate,
} from './operational-day.mjs';
import { RepositoryError, WRITE_ROLES, requireRole } from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;

export const RULE_IDS = Object.freeze([
  'ncr_open_overdue',
  'wir_pending_inspection',
  'itp_hold_blocking',
  'punch_blocking_open',
  'commitments_missed_no_reason',
  'attendance_missing_operational_day',
  'correspondence_unanswered_overdue',
  'hse_certification_expired',
  'task_overdue',
  'verification_stalled',
]);

export const DEFAULT_THRESHOLDS = Object.freeze({
  ncrDays: 7,
  wirDays: 0,
  punchDays: 0,
  correspondenceDays: 7,
  commitmentsDays: 14,
  attendanceGraceMinutes: 0,
  hseCertificationDays: 0,
  taskOverdueDays: 0,
  verificationStalledDays: 3,
});

export const EXCEPTION_QUERY_KEYS = Object.freeze([
  'site_id', 'siteId', 'rule', 'urgency',
  'ncr_days', 'wir_days', 'punch_days', 'correspondence_days',
  'commitments_days', 'attendance_grace_minutes', 'hse_certification_days',
  'task_overdue_days', 'verification_stalled_days', 'limit',
  'include_future_planned',
]);

const URGENCY_RANK = Object.freeze({ critical: 3, high: 2, attention: 1 });
const RULE_PRIORITY = Object.freeze({
  itp_hold_blocking: 1,
  punch_blocking_open: 2,
  wir_pending_inspection: 3,
  ncr_open_overdue: 4,
  correspondence_unanswered_overdue: 5,
  attendance_missing_operational_day: 6,
  commitments_missed_no_reason: 7,
  // Warning only (D-03: never a block): listed after every blocking rule.
  // Every value is distinct so a tie on urgency and age keeps a stable order.
  task_overdue: 8,
  verification_stalled: 9,
  hse_certification_expired: 10,
});

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const unauthenticated = () => new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');

function compareText(left, right) {
  const a = String(left ?? ''), b = String(right ?? '');
  return a < b ? -1 : a > b ? 1 : 0;
}

function optionalInt(value, name, min, max, fallback) {
  if (value === undefined || value === null) return fallback;
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '';
  if (!/^-?\d+$/.test(text)) {
    fail(400, `${name} must be an integer between ${min} and ${max}.`, 'VALIDATION_ERROR');
  }
  const number = Number(text);
  if (!Number.isInteger(number) || number < min || number > max) {
    fail(400, `${name} must be an integer between ${min} and ${max}.`, 'VALIDATION_ERROR');
  }
  return number;
}

function optionalBoolean(value, name, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === '1') return true;
    if (text === 'false' || text === '0') return false;
  }
  fail(400, `${name} must be true or false.`, 'VALIDATION_ERROR');
}

function parseParams(params = {}) {
  const rawSite = params.siteId !== undefined ? params.siteId
    : params.site_id !== undefined ? params.site_id
      : params.siteIdParam !== undefined ? params.siteIdParam : null;
  let siteId = null;
  if (rawSite !== undefined && rawSite !== null) {
    if (typeof rawSite !== 'string' || !uuid.test(rawSite.trim())) {
      fail(400, 'site_id must be a UUID.', 'VALIDATION_ERROR');
    }
    siteId = rawSite.trim().toLowerCase();
  }
  const rawRule = params.rule !== undefined ? params.rule : null;
  let rule = null;
  if (rawRule !== undefined && rawRule !== null && rawRule !== '') {
    if (typeof rawRule !== 'string' || !RULE_IDS.includes(rawRule.trim())) {
      fail(400, `rule must be one of ${RULE_IDS.join(', ')}.`, 'VALIDATION_ERROR');
    }
    rule = rawRule.trim();
  } else if (rawRule !== undefined && rawRule !== null && rawRule === '') {
    fail(400, `rule must be one of ${RULE_IDS.join(', ')}.`, 'VALIDATION_ERROR');
  }
  const rawUrgency = params.urgency !== undefined ? params.urgency : null;
  let urgency = null;
  if (rawUrgency !== undefined && rawUrgency !== null && rawUrgency !== '') {
    const text = typeof rawUrgency === 'string' ? rawUrgency.trim().toLowerCase() : '';
    if (!Object.hasOwn(URGENCY_RANK, text)) {
      fail(400, 'urgency must be critical, high or attention.', 'VALIDATION_ERROR');
    }
    urgency = text;
  } else if (rawUrgency !== undefined && rawUrgency !== null && rawUrgency === '') {
    fail(400, 'urgency must be critical, high or attention.', 'VALIDATION_ERROR');
  }
  const thresholds = {
    ncrDays: optionalInt(params.ncrDays ?? params.ncr_days, 'ncr_days', 1, 365, DEFAULT_THRESHOLDS.ncrDays),
    wirDays: optionalInt(params.wirDays ?? params.wir_days, 'wir_days', 0, 365, DEFAULT_THRESHOLDS.wirDays),
    punchDays: optionalInt(params.punchDays ?? params.punch_days, 'punch_days', 0, 365, DEFAULT_THRESHOLDS.punchDays),
    correspondenceDays: optionalInt(params.correspondenceDays ?? params.correspondence_days,
      'correspondence_days', 1, 365, DEFAULT_THRESHOLDS.correspondenceDays),
    commitmentsDays: optionalInt(params.commitmentsDays ?? params.commitments_days,
      'commitments_days', 7, 90, DEFAULT_THRESHOLDS.commitmentsDays),
    attendanceGraceMinutes: optionalInt(params.attendanceGraceMinutes ?? params.attendance_grace_minutes,
      'attendance_grace_minutes', 0, 720, DEFAULT_THRESHOLDS.attendanceGraceMinutes),
    hseCertificationDays: optionalInt(params.hseCertificationDays ?? params.hse_certification_days,
      'hse_certification_days', 0, 365, DEFAULT_THRESHOLDS.hseCertificationDays),
    taskOverdueDays: optionalInt(params.taskOverdueDays ?? params.task_overdue_days,
      'task_overdue_days', 0, 365, DEFAULT_THRESHOLDS.taskOverdueDays),
    verificationStalledDays: optionalInt(params.verificationStalledDays ?? params.verification_stalled_days,
      'verification_stalled_days', 0, 365, DEFAULT_THRESHOLDS.verificationStalledDays),
  };
  const limit = optionalInt(params.limit, 'limit', 1, 500, 200);
  const includeFuturePlanned = optionalBoolean(
    params.includeFuturePlanned ?? params.include_future_planned, 'include_future_planned', false,
  );
  return { siteId, rule, urgency, thresholds, limit, includeFuturePlanned };
}

function instantString(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

// PostgreSQL returns DATE as a local-midnight Date; read its calendar parts
// instead of converting to an instant, which could move the day.
function dateOnly(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const pad = part => String(part).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text);
  return match ? match[1] : text.slice(0, 10);
}

function addDays(day, days) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function betweenDays(fromDay, toDay) {
  if (!fromDay || !toDay) return 0;
  const value = calendarDayAge(fromDay, toDay);
  return Number.isFinite(value) ? Math.round(value) : 0;
}

function siteCalendar(site) {
  return {
    timeZone: site.time_zone || 'Europe/Rome',
    cutoff: site.day_cutoff_time || '06:00',
  };
}

function operationalDayOf(value, site) {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const { timeZone, cutoff } = siteCalendar(site);
  return operationalDate(date, { timeZone, cutoff });
}

function localFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone, calendar: 'iso8601', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
}

// The UTC instant of a local wall clock, matching the DST-safe rule used by
// the weekly commitment deadline resolver.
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
  let [low, high] = candidates;
  if (wallAt(low) >= target) return low;
  if (wallAt(high) < target) return high;
  for (let step = 0; step < 48; step++) {
    const middle = (low + high) / 2;
    if (wallAt(middle) >= target) high = middle; else low = middle;
  }
  return high;
}

function classifyQueryError(error) {
  const code = String(error?.code ?? '');
  const message = String(error?.message ?? '');
  if (['ETIMEDOUT', '57014'].includes(code) || /timeout|timed out/i.test(message)) return 'query_timeout';
  return 'query_error';
}

function baseItem(site, ruleId, module, value) {
  return {
    id: value.id,
    siteId: site.id,
    siteCode: site.code,
    siteName: site.name,
    ruleId,
    module,
    urgency: value.urgency,
    reference: value.reference ?? null,
    title: value.title ?? '',
    status: value.status ?? null,
    ageDays: value.ageDays,
    ageKind: value.ageKind,
    occurredAt: value.occurredAt ?? null,
    expectedOwner: value.expectedOwner,
    target: value.target,
    meta: value.meta ?? {},
  };
}

function roleOwner(key) {
  return { kind: 'role', key };
}

function ncrOwner(row) {
  if (row.status === 'issued' || row.status === 'response_accepted') {
    return { kind: 'company', key: 'responsible_company', name: row.responsible_company_name };
  }
  if (row.status === 'response_recorded') return roleOwner('ncr_verifier');
  if (row.status === 'resolution_verified') return roleOwner('owner_or_verifier');
  return roleOwner('ncr_author');
}

function punchOwner(row) {
  if (row.status === 'open' || row.status === 'in_progress') {
    if (row.responsible_team_id) {
      return { kind: 'team', key: 'responsible_team', name: row.team_name ?? null };
    }
    return { kind: 'company', key: 'responsible_company', name: row.company_name ?? null };
  }
  if (row.status === 'resolved') return roleOwner('punch_verifier');
  return roleOwner('owner_or_editor');
}

function itpOwner(status) {
  if (status === 'rejected') return roleOwner('editor_or_company');
  if (status === 'verified') return roleOwner('owner_or_release');
  return roleOwner('itp_verifier');
}

async function evaluateNcr(db, site, ctx) {
  const days = ctx.thresholds.ncrDays;
  const rows = await db.all(`SELECT * FROM quality_ncrs
    WHERE site_id = ? AND status NOT IN ('closed', 'cancelled')
    ORDER BY created_at, id`, site.id);
  const items = [];
  for (const row of rows) {
    const createdDay = operationalDayOf(row.created_at, site);
    if (!createdDay) continue;
    const ageDays = betweenDays(createdDay, ctx.operationalDate);
    if (ageDays < days) continue;
    const urgency = row.severity === 'critical' || ageDays >= 2 * days ? 'critical'
      : row.severity === 'high' || ageDays >= days ? 'high' : 'attention';
    items.push(baseItem(site, 'ncr_open_overdue', 'quality', {
      id: row.id,
      urgency,
      reference: row.display_number,
      title: row.title,
      status: row.status,
      ageDays,
      ageKind: 'since_created',
      occurredAt: instantString(row.created_at),
      expectedOwner: ncrOwner(row),
      target: { view: 'quality', id: row.id },
      meta: {
        displayNumber: row.display_number,
        severity: row.severity,
        responsibleCompanyName: row.responsible_company_name,
      },
    }));
  }
  return { items };
}

async function evaluateWir(db, site, ctx) {
  const days = ctx.thresholds.wirDays;
  const rows = await db.all(`SELECT w.*, p.type AS itp_type, p.code AS itp_code,
      pl.name AS place_name
    FROM quality_wirs w
    LEFT JOIN itp_points p ON p.id = w.itp_point_id AND p.site_id = w.site_id
    LEFT JOIN places pl ON pl.id = w.place_id AND pl.site_id = w.site_id
    WHERE w.site_id = ? AND w.status = 'requested'
    ORDER BY w.requested_at, w.id`, site.id);
  const items = [];
  for (const row of rows) {
    const requestedDay = operationalDayOf(row.requested_at, site);
    if (!requestedDay) continue;
    const ageDays = betweenDays(requestedDay, ctx.operationalDate);
    if (ageDays < days) continue;
    const urgency = row.itp_type === 'hold' || ageDays >= 3 ? 'critical'
      : ageDays >= 1 ? 'high' : 'attention';
    items.push(baseItem(site, 'wir_pending_inspection', 'wirs', {
      id: row.id,
      urgency,
      reference: row.display_number,
      title: row.title,
      status: row.status,
      ageDays,
      ageKind: 'since_requested',
      occurredAt: instantString(row.requested_at),
      expectedOwner: roleOwner('independent_verifier'),
      target: { view: 'wirs', id: row.id },
      meta: {
        displayNumber: row.display_number,
        placeName: row.place_name ?? null,
        itpPointCode: row.itp_point_code ?? row.itp_code ?? null,
        itpPointId: row.itp_point_id ?? null,
      },
    }));
  }
  return { items };
}

async function evaluateItp(db, site, ctx) {
  const rows = await db.all(`SELECT p.*, spi.description AS progress_title,
      spi.planned_start AS progress_planned_start, pl.name AS place_name
    FROM itp_points p
    LEFT JOIN site_progress_items spi ON spi.id = p.site_progress_item_id AND spi.site_id = p.site_id
    LEFT JOIN places pl ON pl.id = p.place_id AND pl.site_id = p.site_id
    WHERE p.site_id = ? AND p.type = 'hold' AND p.status <> 'released'
    ORDER BY p.created_at, p.id`, site.id);
  const formatter = calendarDateFormatter(siteCalendar(site).timeZone);
  // The linked progress item is a separate register (listSiteProgress requires
  // the progress module): without it its title/planned start never reach the
  // item, and a merely planned hold — whose inclusion depends on that planned
  // start — is not reported at all.
  const progressVisible = await moduleVisible(db, site, ctx.user, 'progress');
  const items = [];
  for (const row of rows) {
    if (!progressVisible && row.status === 'planned') continue;
    const plannedDay = !progressVisible || row.progress_planned_start == null ? null
      : typeof row.progress_planned_start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.progress_planned_start)
        ? row.progress_planned_start
        : formatter(new Date(row.progress_planned_start));
    const activeStatus = ['ready', 'verified', 'rejected'].includes(row.status);
    const plannedActive = row.status === 'planned'
      && (plannedDay == null || plannedDay <= ctx.operationalDate || ctx.includeFuturePlanned);
    if (!activeStatus && !plannedActive) continue;

    let ageDays, ageKind, occurredAt;
    if (row.status === 'rejected') {
      const base = row.rejected_at ?? row.updated_at;
      ageDays = betweenDays(operationalDayOf(base, site), ctx.operationalDate);
      ageKind = 'since_rejected';
      occurredAt = instantString(base);
    } else if (row.status === 'verified') {
      const base = row.verified_at ?? row.updated_at;
      ageDays = betweenDays(operationalDayOf(base, site), ctx.operationalDate);
      ageKind = 'since_verified';
      occurredAt = instantString(base);
    } else if (row.status === 'planned' && plannedDay != null && plannedDay < ctx.operationalDate) {
      ageDays = betweenDays(plannedDay, ctx.operationalDate);
      ageKind = 'past_planned_start';
      occurredAt = instantString(row.progress_planned_start);
    } else {
      const base = row.updated_at ?? row.created_at;
      ageDays = betweenDays(operationalDayOf(base, site), ctx.operationalDate);
      ageKind = 'since_updated';
      occurredAt = instantString(base);
    }

    const urgency = row.status === 'rejected' || row.status === 'verified'
      || (plannedDay != null && plannedDay < ctx.operationalDate)
      ? 'critical' : 'high';
    items.push(baseItem(site, 'itp_hold_blocking', 'itp', {
      id: row.id,
      urgency,
      reference: row.code,
      title: row.title,
      status: row.status,
      ageDays,
      ageKind,
      occurredAt,
      expectedOwner: itpOwner(row.status),
      target: { view: 'itp', id: row.id },
      meta: {
        progressTitle: progressVisible ? row.progress_title ?? null : null,
        placeName: row.place_name ?? null,
        plannedStart: progressVisible ? instantString(row.progress_planned_start) : null,
      },
    }));
  }
  return { items };
}

async function evaluatePunch(db, site, ctx) {
  const days = ctx.thresholds.punchDays;
  // The published-handover signal reads the dossier registers (documents
  // module) and the responsible names come from the registry collections:
  // without those grants neither signal nor name reaches the item.
  const documentsVisible = await moduleVisible(db, site, ctx.user, 'documents');
  const registryVisible = await moduleVisible(db, site, ctx.user, 'registry');
  // Same perimeter as the handover area register: the latest issued revision
  // of each dossier, published or superseded by a draft not yet issued.
  const refs = !documentsVisible ? [] : await db.all(`SELECT DISTINCT hr.ref_kind, hr.ref_id
    FROM handover_revision_refs hr
    JOIN handover_dossier_revisions rev ON rev.id = hr.revision_id
    JOIN handover_dossiers hd ON hd.id = rev.dossier_id
    WHERE hd.site_id = ? AND rev.status IN ('published', 'superseded')
      AND NOT EXISTS (SELECT 1 FROM handover_dossier_revisions newer
        WHERE newer.dossier_id = hd.id AND newer.status IN ('published', 'superseded')
          AND newer.revision > rev.revision)`, site.id);
  const publishedAreas = new Set(refs.map(ref => `${ref.ref_kind}:${String(ref.ref_id).toLowerCase()}`));
  const rows = await db.all(`SELECT p.*, pl.name AS place_name, a.name AS asset_name,
      rt.name AS team_name, rc.name AS company_name
    FROM punch_items p
    LEFT JOIN places pl ON pl.id = p.place_id AND pl.site_id = p.site_id
    LEFT JOIN assets a ON a.id = p.asset_id AND a.site_id = p.site_id
    LEFT JOIN registry_teams rt ON rt.id = p.responsible_team_id AND rt.site_id = p.site_id
    LEFT JOIN registry_companies rc ON rc.id = p.responsible_company_id AND rc.site_id = p.site_id
    WHERE p.site_id = ? AND p.severity = 'blocking'
      AND p.status IN ('open', 'in_progress', 'resolved', 'verified')
    ORDER BY p.requested_at, p.id`, site.id);
  const items = [];
  for (const row of rows) {
    const requestedDay = operationalDayOf(row.requested_at, site);
    if (!requestedDay) continue;
    const ageDays = betweenDays(requestedDay, ctx.operationalDate);
    if (ageDays < days) continue;
    const areaKind = row.place_id ? 'place' : 'asset';
    const areaId = row.place_id ?? row.asset_id;
    const inPublishedHandover = publishedAreas.has(`${areaKind}:${String(areaId).toLowerCase()}`);
    const critical = ((row.status === 'open' || row.status === 'in_progress') && ageDays > 3)
      || inPublishedHandover;
    const urgency = critical ? 'critical' : 'high';
    const areaName = areaKind === 'place' ? row.place_name : row.asset_name;
    const owner = punchOwner(row);
    if (!registryVisible) delete owner.name;
    items.push(baseItem(site, 'punch_blocking_open', 'punch', {
      id: row.id,
      urgency,
      reference: row.title,
      title: row.title,
      status: row.status,
      ageDays,
      ageKind: 'since_requested',
      occurredAt: instantString(row.requested_at),
      expectedOwner: owner,
      target: { view: 'punch', id: row.id },
      meta: {
        areaKind,
        areaId,
        areaName: areaName ?? null,
        description: row.description,
        ...(documentsVisible ? { inPublishedHandover } : {}),
      },
    }));
  }
  return { items };
}

async function evaluateCommitments(db, site, ctx) {
  const days = ctx.thresholds.commitmentsDays;
  const startDay = addDays(ctx.operationalDate, -days);
  const rows = await db.all(`SELECT c.*, t.title AS task_title, t.status AS task_status,
      t.company AS task_company
    FROM weekly_commitments c
    LEFT JOIN tasks t ON t.id = c.task_id AND t.site_id = c.site_id
    WHERE c.site_id = ? AND c.promised_day IS NOT NULL
      AND c.promised_day >= ? AND c.promised_day <= ?
    ORDER BY c.promised_day, c.id`, site.id, startDay, ctx.operationalDate);
  if (rows.length === 0) return { unavailableReason: 'no_commitments_in_window' };
  const named = await workforceNamesVisible(db, site, ctx.user);
  const items = [];
  for (const row of rows) {
    if (row.status !== 'mancato') continue;
    const code = row.status_reason_code;
    const note = String(row.status_reason_note ?? '').trim();
    const unreasoned = code == null || code === 'to_determine' || (code === 'other' && note === '');
    if (!unreasoned) continue;
    const promisedDay = dateOnly(row.promised_day);
    const closedDay = row.closed_at ? operationalDayOf(row.closed_at, site) : null;
    const ageDays = betweenDays(closedDay ?? promisedDay, ctx.operationalDate);
    const urgency = ageDays >= 3 ? 'high' : 'attention';
    items.push(baseItem(site, 'commitments_missed_no_reason', 'tasks', {
      id: row.id,
      urgency,
      reference: row.task_title ?? row.id,
      title: row.result,
      status: row.status,
      ageDays,
      ageKind: closedDay ? 'since_closed' : 'since_promised',
      occurredAt: row.closed_at ? instantString(row.closed_at) : promisedDay,
      expectedOwner: roleOwner('owner_or_verifier'),
      target: { view: 'tasks', id: row.task_id },
      meta: {
        taskId: row.task_id,
        taskTitle: row.task_title ?? null,
        taskStatus: row.task_status ?? null,
        promisedDay,
        result: row.result,
        ...(named ? { responsibleName: row.responsible_name ?? null } : {}),
        reasonCode: code ?? null,
      },
    }));
  }
  return { items };
}

async function evaluateAttendance(db, site, ctx) {
  const source = await db.get('SELECT promoted_at FROM hr_import_sources WHERE site_id = ?', site.id);
  const history = await db.get(`SELECT COUNT(*) AS total, MAX(operational_date) AS last_date
    FROM work_days WHERE site_id = ?`, site.id);
  const historyCount = Number(history?.total ?? 0);
  const sourceActive = Boolean(source?.promoted_at) || historyCount > 0;
  if (!sourceActive) return { unavailableReason: 'hr_source_not_configured' };

  const today = await db.get(`SELECT COUNT(*) AS total
    FROM work_days w
    JOIN employees e ON e.id = w.employee_id AND e.site_id = w.site_id
    WHERE w.site_id = ? AND w.operational_date = ?`, site.id, ctx.operationalDate);
  if (Number(today?.total ?? 0) > 0) return { items: [] };

  const { timeZone, cutoff } = siteCalendar(site);
  const startMs = wallClockInstant(ctx.operationalDate, cutoff, timeZone);
  const elapsedMs = Math.max(0, ctx.now.getTime() - startMs);
  if (elapsedMs < ctx.thresholds.attendanceGraceMinutes * 60_000) return { items: [] };

  const previousDay = addDays(ctx.operationalDate, -1);
  const previous = await db.get(`SELECT COUNT(*) AS total
    FROM work_days w
    JOIN employees e ON e.id = w.employee_id AND e.site_id = w.site_id
    WHERE w.site_id = ? AND w.operational_date = ?`, site.id, previousDay);
  const previousPresent = Number(previous?.total ?? 0) > 0;
  const hoursOpen = elapsedMs / 3_600_000;
  const urgency = hoursOpen > 4 || !previousPresent ? 'high' : 'attention';
  const item = baseItem(site, 'attendance_missing_operational_day', 'workforce_presence', {
    id: site.id,
    urgency,
    reference: `Presenze mancanti · ${ctx.operationalDate}`,
    title: 'Presenze mancanti sul giorno operativo',
    status: 'missing',
    ageDays: 0,
    ageKind: 'since_operational_day_start',
    occurredAt: new Date(startMs).toISOString(),
    expectedOwner: roleOwner('owner_presence_import'),
    target: { view: 'workforce_presence', id: site.id },
    meta: {
      operationalDate: ctx.operationalDate,
      previousOperationalDate: previousDay,
      previousDayPresent: previousPresent,
      hoursOpen: Number(hoursOpen.toFixed(2)),
      graceMinutes: ctx.thresholds.attendanceGraceMinutes,
      lastWorkDate: dateOnly(history?.last_date),
      promotedAt: instantString(source?.promoted_at),
    },
  });
  return { items: [item] };
}

async function evaluateCorrespondence(db, site, ctx) {
  const days = ctx.thresholds.correspondenceDays;
  const rows = await db.all(`SELECT * FROM correspondence
    WHERE site_id = ? AND status = 'open' AND response_required = TRUE
    ORDER BY created_at, id`, site.id);
  const events = await db.all(`SELECT correspondence_id, effective_at, recorded_at
    FROM correspondence_events
    WHERE site_id = ? AND event = 'transmitted'`, site.id);
  const transmitted = new Map();
  for (const event of events) {
    const value = event.effective_at ?? event.recorded_at;
    const time = value instanceof Date ? value.getTime() : Date.parse(String(value));
    if (!Number.isFinite(time)) continue;
    const prior = transmitted.get(event.correspondence_id);
    if (prior === undefined || time < prior) transmitted.set(event.correspondence_id, time);
  }
  const items = [];
  for (const row of rows) {
    const dueDay = dateOnly(row.due_date);
    let ageDays, ageKind, occurredAt, urgency;
    if (dueDay != null) {
      if (dueDay >= ctx.operationalDate) continue;
      ageDays = betweenDays(dueDay, ctx.operationalDate);
      ageKind = 'since_due';
      occurredAt = dueDay;
      urgency = ageDays >= days ? 'critical' : 'high';
    } else if (row.direction === 'outgoing') {
      const sent = transmitted.get(row.id);
      if (sent === undefined) continue;
      const sentDay = operationalDayOf(new Date(sent), site);
      ageDays = betweenDays(sentDay, ctx.operationalDate);
      if (ageDays < days) continue;
      ageKind = 'since_transmitted';
      occurredAt = new Date(sent).toISOString();
      urgency = ageDays >= 2 * days ? 'critical' : 'high';
    } else {
      const createdDay = operationalDayOf(row.created_at, site);
      ageDays = betweenDays(createdDay, ctx.operationalDate);
      if (ageDays < days) continue;
      ageKind = 'since_created';
      occurredAt = instantString(row.created_at);
      urgency = ageDays >= 2 * days ? 'critical' : 'high';
    }
    const owner = row.direction === 'outgoing'
      ? { kind: 'counterparty', key: 'counterparty_chase', name: row.counterparty }
      : roleOwner('internal_team');
    items.push(baseItem(site, 'correspondence_unanswered_overdue', 'correspondence', {
      id: row.id,
      urgency,
      reference: row.display_number,
      title: row.subject,
      status: row.status,
      ageDays,
      ageKind,
      occurredAt,
      expectedOwner: owner,
      target: { view: 'correspondence', id: row.id },
      meta: {
        displayNumber: row.display_number,
        counterparty: row.counterparty,
        direction: row.direction,
        dueDate: dueDay,
        kind: row.kind,
      },
    }));
  }
  return { items };
}

// Visibility of the certification register, beyond the HSE module gate of the
// rule: the same perimeter as listCertifications (server/certifications.mjs),
// whose certRole requires a WRITE_ROLES role on the site and the
// certifications module. A refusal (403) or a failing check answers false, so
// a member who cannot read the register never learns that a row exists.
async function certificationsVisible(db, site, user) {
  try {
    await requireRole(db, site.id, user, WRITE_ROLES);
  } catch {
    return false;
  }
  try {
    return await moduleAllowed(db, site.id, user, 'certifications');
  } catch {
    return false;
  }
}

// The identity of the person is a separate grant (listEmployees in
// server/hr.mjs requires workforce_names): without it the item keeps the
// certificate and drops every personal identifier.
async function moduleVisible(db, site, user, module) {
  try {
    return await moduleAllowed(db, site.id, user, module);
  } catch {
    return false;
  }
}

async function workforceNamesVisible(db, site, user) {
  return moduleVisible(db, site, user, 'workforce_names');
}

// Personnel fitness: a certificate whose expiry day is behind the operational
// day by more than the threshold (0 = already expired, i.e. expires_on before
// the operational day). Certifications are optional per site, so a site with no
// rows is an honest zero, never an unavailable source: only a failing query is
// unavailable, and the framework already reports that. The perimeter mirrors the
// read paths of server/certifications.mjs: soft-deleted rows and the legacy
// 'medical' category are never exposed, and the rule itself is visible only to
// the members those paths answer to (certificationsVisible). The employee's
// name and number are exposed only with workforce_names; without that module
// they are not even selected. Warning only (D-03): urgency stays 'attention'
// and nothing blocks.
async function evaluateHseCertifications(db, site, ctx) {
  const days = ctx.thresholds.hseCertificationDays;
  const cutoffDay = addDays(ctx.operationalDate, -days);
  const named = await workforceNamesVisible(db, site, ctx.user);
  const identity = named ? 'e.first_name, e.last_name, e.employee_no'
    : 'NULL AS first_name, NULL AS last_name, NULL AS employee_no';
  const rows = await db.all(`SELECT c.id, c.name, CAST(c.expires_on AS TEXT) AS expires_on,
      ${identity}
    FROM employee_certifications c
    JOIN employees e ON e.id = c.employee_id AND e.site_id = c.site_id
    WHERE c.site_id = ? AND c.expires_on IS NOT NULL AND c.deleted_at IS NULL
      AND c.category NOT IN ('medical')
    ORDER BY c.expires_on, c.name, c.id`, site.id);
  const items = [];
  for (const row of rows) {
    const expiryDay = dateOnly(row.expires_on);
    if (!expiryDay || expiryDay >= cutoffDay) continue;
    const employeeName = named
      ? [row.first_name, row.last_name].filter(Boolean).join(' ').trim() || row.employee_no
      : null;
    items.push(baseItem(site, 'hse_certification_expired', 'hse', {
      id: row.id,
      urgency: 'attention',
      reference: named ? `${row.name} · ${employeeName}` : row.name,
      title: 'Certificazione scaduta',
      status: 'expired',
      ageDays: betweenDays(expiryDay, ctx.operationalDate),
      ageKind: 'since_expiry',
      occurredAt: expiryDay,
      expectedOwner: roleOwner('owner_or_verifier'),
      target: { view: 'certifications', id: row.id },
      meta: named
        ? { employeeName, certificationName: row.name, expiresOn: expiryDay }
        : { certificationName: row.name, expiresOn: expiryDay },
    }));
  }
  return { items };
}

// Overdue tasks: a task whose due day is behind the operational day by more
// than the threshold (0 = due before the operational day) and is not closed.
// The task register always exists, so a site without rows is an honest zero,
// never an unavailable source. A due day in the future is never reported,
// whatever includeFuturePlanned says: that flag widens a planned start, and
// nothing planned in the future is overdue. Warning only: nothing blocks.
async function evaluateTaskOverdue(db, site, ctx) {
  const days = ctx.thresholds.taskOverdueDays;
  const cutoffDay = addDays(ctx.operationalDate, -days);
  const named = await workforceNamesVisible(db, site, ctx.user);
  const rows = await db.all(`SELECT t.id, t.title, t.status, t.area, t.company,
      t.executor, t.verifier, CAST(t.due_date AS TEXT) AS due_date
    FROM tasks t
    WHERE t.site_id = ? AND t.due_date IS NOT NULL AND t.status NOT IN ('closed')
    ORDER BY t.due_date, t.id`, site.id);
  const items = [];
  for (const row of rows) {
    const dueDay = dateOnly(row.due_date);
    if (!dueDay || dueDay >= cutoffDay) continue;
    const ageDays = betweenDays(dueDay, ctx.operationalDate);
    items.push(baseItem(site, 'task_overdue', 'tasks', {
      id: row.id,
      urgency: ageDays > days + 7 ? 'high' : 'attention',
      reference: row.title,
      title: row.title,
      status: row.status,
      ageDays,
      ageKind: 'since_due',
      occurredAt: dueDay,
      expectedOwner: roleOwner('owner_or_editor'),
      target: { view: 'tasks', id: row.id },
      meta: {
        dueDate: dueDay,
        area: row.area ?? null,
        company: row.company ?? null,
        ...(named ? { executor: row.executor ?? null, verifier: row.verifier ?? null } : {}),
      },
    }));
  }
  return { items };
}

// Stalled verifications: a task waiting for verification whose latest recorded
// passage to to_verify is older than the threshold (default 3 days). The age is
// read from task_events, not from the task row: a task in to_verify with no
// such event (incomplete data, imported rows) is not reported, because an
// unknown age is not a signal. Warning only (D-03): urgency stays 'attention'.
async function evaluateVerificationStalled(db, site, ctx) {
  const days = ctx.thresholds.verificationStalledDays;
  const named = await workforceNamesVisible(db, site, ctx.user);
  const rows = await db.all(`SELECT t.id, t.title, t.status, t.area, t.company, t.executor, t.verifier
    FROM tasks t WHERE t.site_id = ? AND t.status = 'to_verify'
    ORDER BY t.id`, site.id);
  if (rows.length === 0) return { items: [] };
  const events = await db.all(`SELECT e.task_id, e.at
    FROM task_events e JOIN tasks t ON t.id = e.task_id
    WHERE t.site_id = ? AND e.to_status = 'to_verify'`, site.id);
  const lastToVerify = new Map();
  for (const event of events) {
    const time = event.at instanceof Date ? event.at.getTime() : Date.parse(String(event.at));
    if (!Number.isFinite(time)) continue;
    const prior = lastToVerify.get(event.task_id);
    if (prior === undefined || time > prior) lastToVerify.set(event.task_id, time);
  }
  const items = [];
  for (const row of rows) {
    const at = lastToVerify.get(row.id);
    if (at === undefined) continue;
    const sinceDay = operationalDayOf(new Date(at), site);
    if (!sinceDay) continue;
    const ageDays = betweenDays(sinceDay, ctx.operationalDate);
    if (ageDays <= days) continue;
    items.push(baseItem(site, 'verification_stalled', 'tasks', {
      id: row.id,
      urgency: 'attention',
      reference: row.title,
      title: row.title,
      status: row.status,
      ageDays,
      ageKind: 'since_to_verify',
      occurredAt: new Date(at).toISOString(),
      expectedOwner: roleOwner('owner_or_verifier'),
      target: { view: 'tasks', id: row.id },
      meta: {
        toVerifySince: sinceDay,
        area: row.area ?? null,
        company: row.company ?? null,
        ...(named ? { executor: row.executor ?? null, verifier: row.verifier ?? null } : {}),
      },
    }));
  }
  return { items };
}

export const RULE_DEFS = Object.freeze([
  {
    id: 'ncr_open_overdue',
    module: 'quality',
    threshold: thresholds => ({ kind: 'open_overdue', days: thresholds.ncrDays }),
    evaluate: evaluateNcr,
  },
  {
    id: 'wir_pending_inspection',
    module: 'quality',
    threshold: thresholds => ({ kind: 'pending_inspection', days: thresholds.wirDays }),
    evaluate: evaluateWir,
  },
  {
    id: 'itp_hold_blocking',
    module: 'quality',
    threshold: () => ({ kind: 'active_blocking' }),
    evaluate: evaluateItp,
  },
  {
    id: 'punch_blocking_open',
    module: 'quality',
    threshold: thresholds => ({ kind: 'blocking_open', days: thresholds.punchDays }),
    evaluate: evaluatePunch,
  },
  {
    id: 'commitments_missed_no_reason',
    module: 'tasks',
    threshold: thresholds => ({ kind: 'missed_no_reason', days: thresholds.commitmentsDays }),
    evaluate: evaluateCommitments,
  },
  {
    id: 'attendance_missing_operational_day',
    module: 'workforce_presence',
    threshold: thresholds => ({ kind: 'operational_day', graceMinutes: thresholds.attendanceGraceMinutes }),
    evaluate: evaluateAttendance,
  },
  {
    id: 'correspondence_unanswered_overdue',
    module: 'documents',
    threshold: thresholds => ({ kind: 'unanswered_overdue', days: thresholds.correspondenceDays }),
    evaluate: evaluateCorrespondence,
  },
  {
    id: 'hse_certification_expired',
    module: 'hse',
    threshold: thresholds => ({ kind: 'expired_certification', days: thresholds.hseCertificationDays }),
    // The rule reads employee_certifications, so on top of the HSE module gate
    // it is visible only to the members listCertifications answers to.
    allowed: certificationsVisible,
    evaluate: evaluateHseCertifications,
  },
  {
    id: 'task_overdue',
    module: 'tasks',
    threshold: thresholds => ({ kind: 'overdue_task', days: thresholds.taskOverdueDays }),
    evaluate: evaluateTaskOverdue,
  },
  {
    id: 'verification_stalled',
    module: 'tasks',
    threshold: thresholds => ({ kind: 'verification_stalled', days: thresholds.verificationStalledDays }),
    evaluate: evaluateVerificationStalled,
  },
]);

// Declared metadata of every rule: what it reads, who is expected to act and
// where the item opens. RULE_DEFS stays the engine; this catalog is the
// documentation the API publishes, so the coverage a client shows is the one
// the server declares and never one inferred from a response. Tests assert that
// the two lists have the same ids and modules, with no orphan on either side.
// ownerRoleKey is the role expected to act on the rule's baseline case; a few
// rules pick a more specific owner per row (an NCR waiting on the responsible
// company, an outgoing letter waiting on the counterparty). defaultUrgency is
// the urgency the rule assigns when nothing escalates it.
export const RULE_CATALOG = Object.freeze([
  Object.freeze({
    id: 'ncr_open_overdue', module: 'quality', defaultUrgency: 'attention',
    source: 'quality_ncrs', ownerRoleKey: 'ncr_author', targetView: 'quality',
  }),
  Object.freeze({
    id: 'wir_pending_inspection', module: 'quality', defaultUrgency: 'attention',
    source: 'quality_wirs', ownerRoleKey: 'independent_verifier', targetView: 'wirs',
  }),
  Object.freeze({
    id: 'itp_hold_blocking', module: 'quality', defaultUrgency: 'high',
    source: 'itp_points', ownerRoleKey: 'itp_verifier', targetView: 'itp',
  }),
  Object.freeze({
    id: 'punch_blocking_open', module: 'quality', defaultUrgency: 'high',
    source: 'punch_items', ownerRoleKey: 'owner_or_editor', targetView: 'punch',
  }),
  Object.freeze({
    id: 'commitments_missed_no_reason', module: 'tasks', defaultUrgency: 'attention',
    source: 'weekly_commitments', ownerRoleKey: 'owner_or_verifier', targetView: 'tasks',
  }),
  Object.freeze({
    id: 'attendance_missing_operational_day', module: 'workforce_presence', defaultUrgency: 'attention',
    source: 'work_days', ownerRoleKey: 'owner_presence_import', targetView: 'workforce_presence',
  }),
  Object.freeze({
    id: 'correspondence_unanswered_overdue', module: 'documents', defaultUrgency: 'high',
    source: 'correspondence', ownerRoleKey: 'internal_team', targetView: 'correspondence',
  }),
  Object.freeze({
    id: 'hse_certification_expired', module: 'hse', defaultUrgency: 'attention',
    source: 'employee_certifications', ownerRoleKey: 'owner_or_verifier', targetView: 'certifications',
  }),
  Object.freeze({
    id: 'task_overdue', module: 'tasks', defaultUrgency: 'attention',
    source: 'tasks', ownerRoleKey: 'owner_or_editor', targetView: 'tasks',
  }),
  Object.freeze({
    id: 'verification_stalled', module: 'tasks', defaultUrgency: 'attention',
    source: 'tasks + task_events', ownerRoleKey: 'owner_or_verifier', targetView: 'tasks',
  }),
]);

// Areas the aggregate is known not to observe. Declaring them keeps a clean
// dashboard from reading as "nothing is late anywhere": an empty result means
// no exception in the active rules, never full coverage. reason:
// not_implemented (the data is there, the rule is missing), needs_model (the
// register lacks the fields a rule would need), needs_owner_decision (the
// domain rule itself is still an owner decision).
export const NOT_COVERED = Object.freeze([
  Object.freeze({ areaKey: 'deviations_overdue', reason: 'not_implemented', priority: 'medium' }),
  Object.freeze({ areaKey: 'materials_purchase_orders', reason: 'needs_model', priority: 'medium' }),
  Object.freeze({ areaKey: 'hse_actions_deadlines', reason: 'needs_owner_decision', priority: 'medium' }),
]);

// Visibility of one rule on one site: its module gate plus any stricter
// condition the rule declares. A module check that throws is `unavailable`
// for that site; a stricter condition that is not met (or undecidable, which
// fails closed) is an omission, exactly like a denied module, because the
// member is not entitled to the register in the first place.
async function ruleVisibility(rule, db, site, user) {
  let allowed;
  try {
    allowed = await moduleAllowed(db, site.id, user, rule.module);
  } catch (error) {
    return { state: 'unavailable', reason: classifyQueryError(error) };
  }
  if (!allowed) return { state: 'denied' };
  if (rule.allowed) {
    let visible;
    try {
      visible = await rule.allowed(db, site, user);
    } catch {
      visible = false;
    }
    if (!visible) return { state: 'denied' };
  }
  return { state: 'visible' };
}

async function evaluateSiteRule(rule, db, site, ctx, visibility) {
  const check = visibility ?? await ruleVisibility(rule, db, site, ctx.user);
  if (check.state === 'unavailable') return { status: 'unavailable', reason: check.reason, items: [] };
  if (check.state !== 'visible') return null;
  try {
    const result = await rule.evaluate(db, site, ctx);
    if (result?.unavailableReason) {
      return { status: 'unavailable', reason: result.unavailableReason, items: [] };
    }
    return { status: 'ok', items: result?.items ?? [] };
  } catch (error) {
    return { status: 'unavailable', reason: classifyQueryError(error), items: [] };
  }
}

export async function computeExceptions(db, user, params = {}, options = {}) {
  if (!user?.id) throw unauthenticated();
  const parsed = parseParams(params);
  const now = options.now !== undefined ? new Date(options.now) : new Date();
  if (!Number.isFinite(now.getTime())) {
    fail(400, 'now must be a valid instant.', 'VALIDATION_ERROR');
  }
  const computedAt = now.toISOString();

  let sites;
  if (parsed.siteId !== null) {
    const site = await db.get(`SELECT s.id, s.code, s.name, s.time_zone, s.day_cutoff_time
      FROM accessible_site_members m JOIN sites s ON s.id = m.site_id
      WHERE m.user_id = ? AND m.site_id = ?`, user.id, parsed.siteId);
    if (!site) fail(404, 'Site not found.', 'SITE_NOT_FOUND');
    sites = [site];
  } else {
    sites = await db.all(`SELECT s.id, s.code, s.name, s.time_zone, s.day_cutoff_time
      FROM accessible_site_members m JOIN sites s ON s.id = m.site_id
      WHERE m.user_id = ? ORDER BY s.code, s.id`, user.id);
  }

  for (const site of sites) {
    const { timeZone, cutoff } = siteCalendar(site);
    site.operationalDate = operationalDate(now, { timeZone, cutoff });
  }

  const rules = [];
  // Rules the member may read on at least one in-scope site. The declared
  // coverage published below is limited to these: a rule behind a denied
  // module (or a stricter visibility condition) does not appear at all, not
  // even as catalog metadata. The set is independent of the rule filter.
  const visibleRuleIds = new Set();
  for (const def of RULE_DEFS) {
    const siteResults = [];
    for (const site of sites) {
      const visibility = await ruleVisibility(def, db, site, user);
      if (visibility.state === 'visible') visibleRuleIds.add(def.id);
      if (parsed.rule && def.id !== parsed.rule) continue;
      const result = await evaluateSiteRule(def, db, site, {
        now, user, thresholds: parsed.thresholds,
        includeFuturePlanned: parsed.includeFuturePlanned,
        operationalDate: site.operationalDate,
      }, visibility);
      if (result) siteResults.push({ site, ...result });
    }
    if (parsed.rule && def.id !== parsed.rule) continue;
    // Module denied on every site in scope: the rule is omitted, not zero.
    if (siteResults.length === 0) continue;
    for (const result of siteResults) {
      if (result.status !== 'ok' || !parsed.urgency) continue;
      result.items = result.items.filter(item => item.urgency === parsed.urgency);
    }
    const okResults = siteResults.filter(result => result.status === 'ok');
    const unavailableResults = siteResults.filter(result => result.status !== 'ok');
    let status, unavailableReason = null, items = [];
    if (okResults.length === 0) {
      status = 'unavailable';
      unavailableReason = unavailableResults[0]?.reason ?? 'query_error';
    } else if (unavailableResults.length > 0) {
      status = 'partial';
      unavailableReason = unavailableResults[0].reason ?? 'query_error';
      items = okResults.flatMap(result => result.items);
    } else {
      status = 'ok';
      items = okResults.flatMap(result => result.items);
    }
    rules.push({
      id: def.id,
      module: def.module,
      status,
      unavailableReason,
      threshold: def.threshold(parsed.thresholds),
      freshness: status === 'unavailable' ? null : computedAt,
      count: status === 'unavailable' ? null : items.length,
      items,
    });
  }

  const allItems = rules.flatMap(rule => rule.items);
  allItems.sort((left, right) =>
    (URGENCY_RANK[right.urgency] ?? 0) - (URGENCY_RANK[left.urgency] ?? 0)
    || (Number(right.ageDays) || 0) - (Number(left.ageDays) || 0)
    || (RULE_PRIORITY[left.ruleId] ?? 99) - (RULE_PRIORITY[right.ruleId] ?? 99)
    || compareText(left.siteCode, right.siteCode)
    || compareText(left.id, right.id));
  const limited = allItems.slice(0, parsed.limit);
  const byRule = new Map();
  for (const item of limited) {
    const bucket = byRule.get(item.ruleId) ?? [];
    bucket.push(item);
    byRule.set(item.ruleId, bucket);
  }
  for (const rule of rules) {
    if (rule.status === 'unavailable') {
      rule.items = [];
      rule.count = null;
    } else {
      rule.items = byRule.get(rule.id) ?? [];
      rule.count = rule.items.length;
    }
  }

  const byUrgency = { critical: 0, high: 0, attention: 0 };
  for (const item of limited) {
    if (Object.hasOwn(byUrgency, item.urgency)) byUrgency[item.urgency]++;
  }
  const evaluatedRules = rules.filter(rule => rule.status === 'ok').length;
  const unavailableRules = rules.filter(rule => rule.status !== 'ok').length;
  const partialData = unavailableRules > 0;
  const summary = { total: limited.length, byUrgency, evaluatedRules, unavailableRules };
  const allClear = !partialData && summary.total === 0 && summary.evaluatedRules > 0
    && rules.every(rule => rule.status === 'ok');

  return {
    computedAt,
    scope: { siteId: parsed.siteId, accessibleSiteCount: sites.length },
    allClear,
    partialData,
    summary,
    // Declared coverage: the catalog entries the member may read (see
    // visibleRuleIds) and the uncovered areas, independent of the rule and
    // urgency filters, so a client never shows a filtered view as if it were
    // the full perimeter. Additive: no existing field changes.
    coverage: {
      rules: RULE_CATALOG.filter(entry => visibleRuleIds.has(entry.id)).map(entry => ({ ...entry })),
      notCovered: NOT_COVERED.map(entry => ({ ...entry })),
      complete: NOT_COVERED.length === 0,
    },
    sites: sites.map(site => ({
      id: site.id, code: site.code, name: site.name, operationalDate: site.operationalDate,
    })),
    rules: rules.map(rule => ({
      id: rule.id,
      module: rule.module,
      status: rule.status,
      unavailableReason: rule.unavailableReason,
      threshold: rule.threshold,
      freshness: rule.freshness,
      count: rule.count,
      items: rule.items,
    })),
  };
}
