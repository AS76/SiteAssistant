import { createHash, randomUUID } from 'node:crypto';
import { requireModule } from './module-access.mjs';
import { requireRole } from './repository.mjs';
import { fail, instant, invalid, lockSite, text, uuid, validateInput } from './place-asset-scope.mjs';
import { listWbs } from './wbs.mjs';

// The current schedule is project_structure plus its explicit local overrides.
// Baselines and freezes are separate append-only evidence: imports reconcile the
// current projection and never rewrite these tables.
const SNAPSHOT_FIELDS = [
  'schedule_item_id', 'wbs_code', 'description', 'parent_item_id', 'level', 'sort_order',
  'summary_task', 'planned_start', 'planned_finish', 'actual_start', 'actual_finish',
  'planned_hours', 'progress_pct', 'section', 'plc_area', 'assigned_to', 'archived',
];
const BOOLEAN_FIELDS = new Set(['summary_task', 'archived']);
const MAX_LABEL = 200;
const MAX_MOTIVATION = 4000;
const MAX_KPI_RULES_BYTES = 32768;

function compareText(a, b) {
  const left = String(a ?? ''), right = String(b ?? '');
  return left < right ? -1 : left > right ? 1 : 0;
}

// Use one explicit, locale-independent order for hashing and export. Database
// collation and JavaScript localeCompare can disagree on case, so neither is
// used as the canonical order.
function compareSnapshot(a, b) {
  const level = Number(a.level) - Number(b.level);
  if (level) return level;
  const leftNull = a.sort_order == null, rightNull = b.sort_order == null;
  if (leftNull !== rightNull) return leftNull ? 1 : -1;
  if (!leftNull) {
    const sort = Number(a.sort_order) - Number(b.sort_order);
    if (sort) return sort;
  }
  return compareText(a.wbs_code, b.wbs_code)
    || compareText(a.schedule_item_id, b.schedule_item_id);
}

function siteId(value) {
  return uuid(value, 'site_id');
}

function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Expected a JSON object.');
}

function optionalLabel(value) {
  return value == null ? null : text(value, 'label', { max: MAX_LABEL });
}

function motivation(value, required) {
  if (value == null) {
    if (required) invalid('motivation is required.');
    return null;
  }
  return text(value, 'motivation', { max: MAX_MOTIVATION });
}

function timeZone(value) {
  const zone = text(value, 'time_zone', { max: 100 });
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    invalid('time_zone must be a valid IANA time zone.');
  }
  return zone;
}

function canonicalValue(value, depth = 0) {
  if (depth > 8) invalid('kpi_rules nests too deeply.');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => canonicalValue(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort()
      .map(key => [key, canonicalValue(value[key], depth + 1)]));
  }
  invalid('kpi_rules must contain only JSON values.');
}

function kpiRules(value) {
  object(value);
  if (!Object.keys(value).length) invalid('kpi_rules must declare at least one rule.');
  const canonical = canonicalValue(value);
  const json = JSON.stringify(canonical);
  if (Buffer.byteLength(json, 'utf8') > MAX_KPI_RULES_BYTES) {
    invalid(`kpi_rules must not exceed ${MAX_KPI_RULES_BYTES} bytes.`);
  }
  return json;
}

function numberOrNull(value) {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function timestampOrNull(value) {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function snapItem(row) {
  return {
    schedule_item_id: row.id,
    wbs_code: row.wbs_code,
    description: row.description ?? null,
    parent_item_id: row.parent_id ?? null,
    level: Number(row.level),
    sort_order: row.sort_order == null ? null : Number(row.sort_order),
    summary_task: row.summary_task == null ? null : Boolean(row.summary_task),
    planned_start: timestampOrNull(row.planned_start),
    planned_finish: timestampOrNull(row.planned_finish),
    actual_start: timestampOrNull(row.actual_start),
    actual_finish: timestampOrNull(row.actual_finish),
    planned_hours: numberOrNull(row.planned_hours),
    progress_pct: numberOrNull(row.progress_pct),
    section: row.section ?? null,
    plc_area: row.plc_area ?? null,
    assigned_to: row.assigned_to ?? null,
    archived: row.archived_at != null,
  };
}

function digest(items) {
  const ordered = items.slice().sort(compareSnapshot);
  return createHash('sha256')
    .update(JSON.stringify(ordered.map(item => SNAPSHOT_FIELDS.map(field => item[field]))))
    .digest('hex');
}

function iso(value) {
  return value instanceof Date ? value.toISOString() : value;
}

function publicItem(row) {
  return {
    schedule_item_id: row.schedule_item_id,
    wbs_code: row.wbs_code,
    description: row.description ?? null,
    parent_item_id: row.parent_item_id ?? null,
    level: Number(row.level),
    sort_order: row.sort_order == null ? null : Number(row.sort_order),
    summary_task: row.summary_task == null ? null : Boolean(row.summary_task),
    planned_start: row.planned_start ?? null,
    planned_finish: row.planned_finish ?? null,
    actual_start: row.actual_start ?? null,
    actual_finish: row.actual_finish ?? null,
    planned_hours: numberOrNull(row.planned_hours),
    progress_pct: numberOrNull(row.progress_pct),
    section: row.section ?? null,
    plc_area: row.plc_area ?? null,
    assigned_to: row.assigned_to ?? null,
    archived: row.archived == null ? null : Boolean(row.archived),
  };
}

function publicBaseline(row, currentDigest = null) {
  return {
    id: row.id,
    site_id: row.site_id,
    revision_no: Number(row.revision_no),
    kind: row.kind,
    supersedes_id: row.supersedes_id ?? null,
    label: row.label ?? null,
    motivation: row.motivation ?? null,
    schedule_digest: row.schedule_digest,
    item_count: Number(row.item_count),
    created_by: row.created_by,
    created_at: iso(row.created_at),
    ...(currentDigest == null ? {} : { matches_current: row.schedule_digest === currentDigest }),
  };
}

function publicFreeze(row, currentDigest = null) {
  return {
    id: row.id,
    site_id: row.site_id,
    freeze_no: Number(row.freeze_no),
    supersedes_id: row.supersedes_id ?? null,
    baseline_id: row.baseline_id,
    baseline_revision_no: Number(row.baseline_revision_no),
    cutoff_at: iso(row.cutoff_at),
    time_zone: row.time_zone,
    schedule_digest: row.schedule_digest,
    schedule_item_count: Number(row.schedule_item_count),
    kpi_rules: JSON.parse(row.kpi_rules_json),
    motivation: row.motivation,
    created_by: row.created_by,
    created_at: iso(row.created_at),
    ...(currentDigest == null ? {} : { matches_current: row.schedule_digest === currentDigest }),
  };
}

async function readAccess(db, site, user) {
  await requireRole(db, site, user);
  await requireModule(db, site, user, 'wbs');
}

async function writeAccess(tx, site, user) {
  // Serialize the numbered revisions of a site with one another and with imports.
  await lockSite(tx, site, user, ['owner']);
  await requireModule(tx, site, user, 'wbs');
}

async function currentItems(db, site) {
  const rows = await listWbs(db, { siteId: site, flat: 1 });
  return rows.map(snapItem).sort(compareSnapshot);
}

async function latestBaseline(db, site) {
  return await db.get('SELECT * FROM schedule_baselines WHERE site_id = ? ORDER BY revision_no DESC LIMIT 1', site);
}

async function latestFreeze(db, site) {
  return await db.get('SELECT * FROM schedule_freezes WHERE site_id = ? ORDER BY freeze_no DESC LIMIT 1', site);
}

function insertPlaceholders() {
  return SNAPSHOT_FIELDS.map(field => BOOLEAN_FIELDS.has(field)
    ? "CASE ? WHEN 'true' THEN TRUE WHEN 'false' THEN FALSE ELSE NULL END"
    : '?').join(', ');
}

function insertArgs(item) {
  return SNAPSHOT_FIELDS.map(field => BOOLEAN_FIELDS.has(field)
    ? (item[field] == null ? null : String(item[field]))
    : item[field]);
}

async function insertItems(tx, table, ownerColumn, ownerId, site, items) {
  for (const item of items) {
    await tx.run(`INSERT INTO ${table} (id, ${ownerColumn}, site_id, ${SNAPSHOT_FIELDS.join(', ')})
      VALUES (?, ?, ?, ${insertPlaceholders()})`,
    randomUUID(), ownerId, site, ...insertArgs(item));
  }
}

async function baselineItems(db, id) {
  const rows = await db.all(`SELECT ${SNAPSHOT_FIELDS.join(', ')} FROM schedule_baseline_items
    WHERE baseline_id = ? ORDER BY level, CASE WHEN sort_order IS NULL THEN 1 ELSE 0 END,
      sort_order, wbs_code, schedule_item_id`, id);
  return rows.sort(compareSnapshot);
}

async function freezeItems(db, id) {
  const rows = await db.all(`SELECT ${SNAPSHOT_FIELDS.join(', ')} FROM schedule_freeze_items
    WHERE freeze_id = ? ORDER BY level, CASE WHEN sort_order IS NULL THEN 1 ELSE 0 END,
      sort_order, wbs_code, schedule_item_id`, id);
  return rows.sort(compareSnapshot);
}

export async function scheduleOverview(db, inputSite, user) {
  const site = siteId(inputSite);
  await readAccess(db, site, user);
  const items = await currentItems(db, site), current = digest(items);
  const original = await db.get("SELECT * FROM schedule_baselines WHERE site_id = ? AND kind = 'original'", site);
  const baseline = await latestBaseline(db, site), freeze = await latestFreeze(db, site);
  return {
    site_id: site,
    current: { schedule_digest: current, item_count: items.length },
    original_baseline: original ? publicBaseline(original, current) : null,
    latest_baseline: baseline ? publicBaseline(baseline, current) : null,
    latest_freeze: freeze ? publicFreeze(freeze, current) : null,
    changed_since_original: Boolean(original && original.schedule_digest !== current),
    changed_since_latest_baseline: Boolean(baseline && baseline.schedule_digest !== current),
    changed_since_latest_freeze: Boolean(freeze && freeze.schedule_digest !== current),
  };
}

export async function listBaselines(db, inputSite, user) {
  const site = siteId(inputSite);
  await readAccess(db, site, user);
  const current = digest(await currentItems(db, site));
  const rows = await db.all('SELECT * FROM schedule_baselines WHERE site_id = ? ORDER BY revision_no', site);
  return rows.map(row => publicBaseline(row, current));
}

export async function getBaseline(db, inputSite, id, user) {
  const site = siteId(inputSite), baselineId = uuid(id, 'baseline_id');
  await readAccess(db, site, user);
  const row = await db.get('SELECT * FROM schedule_baselines WHERE id = ? AND site_id = ?', baselineId, site);
  if (!row) fail(404, 'BASELINE_NOT_FOUND', 'Schedule baseline not found.');
  const items = (await baselineItems(db, baselineId)).map(publicItem);
  const current = digest(await currentItems(db, site));
  return { ...publicBaseline(row, current), items };
}

export async function createBaseline(db, inputSite, input, user) {
  const site = siteId(inputSite);
  object(input);
  validateInput(input, ['kind', 'supersedes_id', 'label', 'motivation']);
  if (!['original', 'revised'].includes(input.kind)) {
    invalid('kind must be original or revised.');
  }
  const label = optionalLabel(input.label);
  return await db.transaction(async tx => {
    await writeAccess(tx, site, user);
    const items = await currentItems(tx, site);
    if (!items.length) fail(409, 'SCHEDULE_EMPTY', 'The current schedule has no items to baseline.');
    const previous = await latestBaseline(tx, site);
    let revisionNo, supersedes, reason;
    if (input.kind === 'original') {
      if (previous) fail(409, 'BASELINE_EXISTS', 'An original baseline already exists; create a revised baseline.');
      if (input.supersedes_id != null) invalid('An original baseline cannot supersede another baseline.');
      revisionNo = 0;
      supersedes = null;
      reason = motivation(input.motivation, false);
    } else {
      if (!previous) fail(409, 'BASELINE_REQUIRED', 'Create the original baseline before revising it.');
      if (input.supersedes_id == null) invalid('supersedes_id is required for a revised baseline.');
      supersedes = uuid(input.supersedes_id, 'supersedes_id');
      if (supersedes !== previous.id) {
        fail(409, 'BASELINE_REVISION_CONFLICT', 'A revised baseline must supersede the latest baseline revision.');
      }
      revisionNo = Number(previous.revision_no) + 1;
      reason = motivation(input.motivation, true);
    }
    const id = randomUUID(), at = new Date().toISOString(), scheduleDigest = digest(items);
    await tx.run(`INSERT INTO schedule_baselines
      (id, site_id, revision_no, kind, supersedes_id, label, motivation, schedule_digest, item_count, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, site, revisionNo, input.kind, supersedes, label, reason, scheduleDigest, items.length, user.id, at);
    await insertItems(tx, 'schedule_baseline_items', 'baseline_id', id, site, items);
    const row = await tx.get('SELECT * FROM schedule_baselines WHERE id = ?', id);
    return { ...publicBaseline(row, scheduleDigest), items: items.map(publicItem) };
  });
}

export async function listFreezes(db, inputSite, user) {
  const site = siteId(inputSite);
  await readAccess(db, site, user);
  const current = digest(await currentItems(db, site));
  const rows = await db.all('SELECT * FROM schedule_freezes WHERE site_id = ? ORDER BY freeze_no', site);
  return rows.map(row => publicFreeze(row, current));
}

async function freezeDetail(db, site, id) {
  const row = await db.get('SELECT * FROM schedule_freezes WHERE id = ? AND site_id = ?', id, site);
  if (!row) fail(404, 'FREEZE_NOT_FOUND', 'Schedule freeze not found.');
  const items = (await freezeItems(db, id)).map(publicItem);
  const baseline = await db.get('SELECT * FROM schedule_baselines WHERE id = ? AND site_id = ?', row.baseline_id, site);
  return { row, items, baseline };
}

export async function getFreeze(db, inputSite, id, user) {
  const site = siteId(inputSite), freezeId = uuid(id, 'freeze_id');
  await readAccess(db, site, user);
  const { row, items, baseline } = await freezeDetail(db, site, freezeId);
  const current = digest(await currentItems(db, site));
  return {
    ...publicFreeze(row, current),
    baseline: baseline ? publicBaseline(baseline) : null,
    items,
  };
}

export async function createFreeze(db, inputSite, input, user) {
  const site = siteId(inputSite);
  object(input);
  validateInput(input, ['cutoff_at', 'time_zone', 'baseline_id', 'kpi_rules', 'motivation', 'supersedes_id']);
  const cutoff = instant(input.cutoff_at, 'cutoff_at');
  const zone = timeZone(input.time_zone);
  const rules = kpiRules(input.kpi_rules);
  const reason = motivation(input.motivation, true);
  return await db.transaction(async tx => {
    await writeAccess(tx, site, user);
    const now = new Date().toISOString();
    if (cutoff > now) invalid('cutoff_at cannot be later than the freeze declaration.');
    const previous = await latestFreeze(tx, site);
    let freezeNo, supersedes;
    if (input.supersedes_id != null) {
      supersedes = uuid(input.supersedes_id, 'supersedes_id');
      if (!previous || supersedes !== previous.id) {
        fail(409, 'FREEZE_REVISION_CONFLICT', 'A freeze revision must supersede the latest freeze.');
      }
      freezeNo = Number(previous.freeze_no) + 1;
    } else {
      if (previous) fail(409, 'FREEZE_EXISTS', 'A freeze already exists; create a motivated revision.');
      freezeNo = 1;
      supersedes = null;
    }
    let baseline;
    if (input.baseline_id != null) {
      const baselineId = uuid(input.baseline_id, 'baseline_id');
      baseline = await tx.get('SELECT * FROM schedule_baselines WHERE id = ? AND site_id = ?', baselineId, site);
      if (!baseline) fail(404, 'BASELINE_NOT_FOUND', 'Schedule baseline not found.');
    } else {
      baseline = await latestBaseline(tx, site);
      if (!baseline) fail(409, 'BASELINE_REQUIRED', 'Create a baseline before freezing the schedule.');
    }
    const items = await currentItems(tx, site);
    if (!items.length) fail(409, 'SCHEDULE_EMPTY', 'The current schedule has no items to freeze.');
    const id = randomUUID(), at = new Date().toISOString(), scheduleDigest = digest(items);
    await tx.run(`INSERT INTO schedule_freezes
      (id, site_id, freeze_no, supersedes_id, baseline_id, baseline_revision_no, cutoff_at, time_zone,
       schedule_digest, schedule_item_count, kpi_rules_json, motivation, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, site, freezeNo, supersedes, baseline.id, baseline.revision_no, cutoff, zone,
    scheduleDigest, items.length, rules, reason, user.id, at);
    await insertItems(tx, 'schedule_freeze_items', 'freeze_id', id, site, items);
    const row = await tx.get('SELECT * FROM schedule_freezes WHERE id = ?', id);
    return {
      ...publicFreeze(row, scheduleDigest),
      baseline: publicBaseline(baseline),
      items: items.map(publicItem),
    };
  });
}

function exportBody(payload) {
  return JSON.stringify(payload, null, 2) + '\n';
}

export async function exportBaseline(db, inputSite, id, user) {
  const site = siteId(inputSite), baselineId = uuid(id, 'baseline_id');
  await readAccess(db, site, user);
  const row = await db.get('SELECT * FROM schedule_baselines WHERE id = ? AND site_id = ?', baselineId, site);
  if (!row) fail(404, 'BASELINE_NOT_FOUND', 'Schedule baseline not found.');
  const items = (await baselineItems(db, baselineId)).map(publicItem);
  const body = exportBody({
    format: 'siteassistant.schedule-baseline.v1',
    baseline: publicBaseline(row),
    items,
  });
  return {
    body,
    sha256: createHash('sha256').update(body, 'utf8').digest('hex'),
    filename: `schedule-baseline-r${row.revision_no}.json`,
  };
}

export async function exportFreeze(db, inputSite, id, user) {
  const site = siteId(inputSite), freezeId = uuid(id, 'freeze_id');
  await readAccess(db, site, user);
  const { row, items, baseline } = await freezeDetail(db, site, freezeId);
  const body = exportBody({
    format: 'siteassistant.schedule-freeze.v1',
    freeze: publicFreeze(row),
    baseline: baseline ? publicBaseline(baseline) : null,
    items: items.map(publicItem),
  });
  return {
    body,
    sha256: createHash('sha256').update(body, 'utf8').digest('hex'),
    filename: `schedule-freeze-${row.freeze_no}.json`,
  };
}
