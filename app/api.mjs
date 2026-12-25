import { sitePayload, taskPayload, diaryPayload, transitionPayload } from './domain.mjs';

// No built-in host: without an explicit base URL the client calls the origin
// that served the page, so a self-hosted build cannot silently reach the demo API.
export const DEFAULT_BASE_URL = '';
const siteFromApi = site => ({ ...site, start: site.start_date, end: site.end_date });
const taskFromApi = task => ({ ...task, siteId: task.site_id, wbsId: task.wbs_id, wbsCode: task.wbs_code, wbsDescription: task.wbs_description, assignee: task.executor, reviewer: task.verifier, due: task.due_date });
const diaryFromApi = entry => ({ ...entry, siteId: entry.site_id, date: entry.operational_date, blockers: entry.impediments, next: entry.next_step, createdAt: entry.created_at });

// Map only contract fields; nested raw/source payloads retain their original keys and values.
const camelRecord = row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
  [key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()), value]));
const inspectionFromApi = row => ({ ...camelRecord(row), items: row.items.map(camelRecord), asset: row.asset ? camelRecord(row.asset) : null });
const findingFromApi = row => ({ ...camelRecord(row), item: camelRecord(row.item),
  task: row.task ? camelRecord(row.task) : null,
  deviation: row.deviation ? camelRecord(row.deviation) : null,
  hseEvent: row.hse_event ? camelRecord(row.hse_event) : null,
});
const auditEventFromApi = event => ({ ...camelRecord(event),
  changes: camelRecord(typeof event.changes === 'string' ? JSON.parse(event.changes) : event.changes),
});
export const deviationFromApi = row => ({ ...camelRecord(row), ...(row.links ? { links: row.links.map(camelRecord) } : {}) });
export const progressFromApi = camelRecord;
export const progressStatusFromApi = camelRecord;
export const progressDeclarationFromApi = camelRecord;
export const bookingFromApi = camelRecord;
const documentRevisionFromApi = row => ({ ...camelRecord(row), file: row?.file ? camelRecord(row.file) : null });
// A document carries its revision list and the current revision as nested
// objects; the list route and the detail route return the same shape.
export const documentFromApi = row => {
  const mapped = camelRecord(row);
  const revisions = Array.isArray(row?.revisions) ? row.revisions.map(documentRevisionFromApi) : [];
  const current = row?.current_revision ?? row?.currentRevision
    ?? revisions.find(revision => revision.id === mapped.currentRevisionId) ?? null;
  return { ...mapped, revisions, currentRevision: current ? documentRevisionFromApi(current) : null };
};
// Correspondence is already camelCase on the wire, but the nested arrays are
// rebuilt explicitly so a snake_case row cannot leak a different shape.
const correspondenceObject = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return camelRecord(value);
};
const correspondenceSnapshotFromApi = row => ({
  ...camelRecord(row),
  content: correspondenceObject(typeof row?.content === 'string' ? JSON.parse(row.content) : row.content),
  recipients: Array.isArray(row?.recipients) ? row.recipients.map(correspondenceObject) : [],
  attachments: Array.isArray(row?.attachments) ? row.attachments.map(correspondenceObject) : [],
});
export const correspondenceFromApi = row => {
  if (!row) return row;
  return {
    ...camelRecord(row),
    recipients: Array.isArray(row.recipients) ? row.recipients.map(correspondenceObject) : [],
    items: Array.isArray(row.items) ? row.items.map(correspondenceObject) : [],
    events: Array.isArray(row.events) ? row.events.map(correspondenceObject) : [],
    snapshots: Array.isArray(row.snapshots) ? row.snapshots.map(correspondenceSnapshotFromApi) : [],
    attachments: Array.isArray(row.attachments) ? row.attachments.map(correspondenceObject) : [],
  };
};
// The wire uses snake_case. A blank optional field is sent as null only when the
// caller asks for it, so an omitted field never erases a stored value.
const correspondenceFields = {
  siteId: 'site_id', kind: 'kind', number: 'number', subject: 'subject', body: 'body',
  direction: 'direction', counterparty: 'counterparty', responseRequired: 'response_required',
  dueDate: 'due_date', documentRevisionId: 'document_revision_id',
  amendsCorrespondenceId: 'amends_correspondence_id', version: 'version', event: 'event',
  channel: 'channel', effectiveAt: 'effective_at', note: 'note',
};
export const correspondencePayload = input => {
  const result = {};
  for (const [camel, wire] of Object.entries(correspondenceFields)) {
    if (Object.hasOwn(input, camel)) result[wire] = input[camel];
    else if (Object.hasOwn(input, wire)) result[wire] = input[wire];
  }
  if (input.recipients !== undefined) {
    result.recipients = input.recipients.map(({ kind, name, email }) => ({
      kind, ...(name !== undefined && { name }), ...(email !== undefined && { email }),
    }));
  }
  if (input.items !== undefined) {
    result.items = input.items.map(entry => (typeof entry === 'string'
      ? { document_revision_id: entry }
      : { document_revision_id: entry.documentRevisionId ?? entry.document_revision_id }));
  } else if (input.documentRevisionIds !== undefined || input.document_revision_ids !== undefined) {
    result.document_revision_ids = [...(input.documentRevisionIds ?? input.document_revision_ids)];
  }
  return result;
};
// An NCR arrives with its responses, events and attachments: the nested arrays
// are rebuilt so a snake_case record cannot leak a different shape into the UI.
const qualityNcrObject = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return camelRecord(value);
};
export const qualityNcrFromApi = row => {
  if (!row) return row;
  return {
    ...camelRecord(row),
    responses: Array.isArray(row.responses) ? row.responses.map(qualityNcrObject) : [],
    events: Array.isArray(row.events) ? row.events.map(qualityNcrObject) : [],
    attachments: Array.isArray(row.attachments) ? row.attachments.map(qualityNcrObject) : [],
  };
};
// Only the fields the caller supplied travel: an omitted optional reference never
// erases a stored value, and every transition carries the version it read.
const qualityNcrFields = {
  siteId: 'site_id', title: 'title', description: 'description', severity: 'severity', source: 'source',
  placeId: 'place_id', assetId: 'asset_id', responsibleCompanyId: 'responsible_company_id',
  responsibleCompanyName: 'responsible_company_name', documentRevisionId: 'document_revision_id',
  externalReference: 'external_reference', version: 'version', event: 'event',
  disposition: 'disposition', note: 'note', technicalAuthorizationRef: 'technical_authorization_ref',
  resolutionEvidenceNote: 'resolution_evidence_note', responseId: 'response_id',
};
export const qualityNcrPayload = input => {
  const result = {};
  for (const [camel, wire] of Object.entries(qualityNcrFields)) {
    if (Object.hasOwn(input, camel)) result[wire] = input[camel];
    else if (Object.hasOwn(input, wire)) result[wire] = input[wire];
  }
  return result;
};
// A WIR arrives with its append-only events and its evidence attachments: the
// nested arrays are rebuilt so a snake_case record cannot leak a different shape.
const qualityWirObject = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return camelRecord(value);
};
export const qualityWirFromApi = row => {
  if (!row) return row;
  return {
    ...camelRecord(row),
    events: Array.isArray(row.events) ? row.events.map(qualityWirObject) : [],
    attachments: Array.isArray(row.attachments) ? row.attachments.map(qualityWirObject) : [],
  };
};
// Only the fields the caller supplied travel: an omitted optional reference never
// erases a stored value, and every event carries the version it read.
const qualityWirFields = {
  siteId: 'site_id', title: 'title', description: 'description', externalReference: 'external_reference',
  placeId: 'place_id', assetId: 'asset_id', documentRevisionId: 'document_revision_id',
  itpPointCode: 'itp_point_code', itpPointId: 'itp_point_id', supersedesWirId: 'supersedes_wir_id', version: 'version',
  event: 'event', outcome: 'outcome', note: 'note', qualityNcrId: 'quality_ncr_id',
};
export const qualityWirPayload = input => {
  const result = {};
  for (const [camel, wire] of Object.entries(qualityWirFields)) {
    if (Object.hasOwn(input, camel)) result[wire] = input[camel];
    else if (Object.hasOwn(input, wire)) result[wire] = input[wire];
  }
  return result;
};
// ITP heads and details share the same field names; only the append-only event
// collection needs rebuilding for snake_case responses used by contract tests.
export const qualityItpFromApi = row => row ? {
  ...camelRecord(row),
  events: Array.isArray(row.events) ? row.events.map(camelRecord) : [],
  wirs: Array.isArray(row.wirs) ? row.wirs.map(camelRecord) : [],
} : row;
const qualityItpFields = {
  siteId: 'site_id', code: 'code', type: 'type', title: 'title',
  acceptanceCriteria: 'acceptance_criteria', placeId: 'place_id',
  siteProgressItemId: 'site_progress_item_id', documentRevisionId: 'document_revision_id',
  version: 'version', event: 'event', note: 'note',
};
export const qualityItpPayload = input => {
  const result = {};
  for (const [camel, wire] of Object.entries(qualityItpFields)) {
    if (Object.hasOwn(input, camel)) result[wire] = input[camel];
    else if (Object.hasOwn(input, wire)) result[wire] = input[wire];
  }
  return result;
};
// Punch list heads and details share the same field names; events are append-only.
export const punchItemFromApi = row => row ? {
  ...camelRecord(row),
  events: Array.isArray(row.events) ? row.events.map(camelRecord) : [],
} : row;
const punchFields = {
  siteId: 'site_id', placeId: 'place_id', assetId: 'asset_id', title: 'title',
  description: 'description', severity: 'severity',
  responsibleTeamId: 'responsible_team_id', responsibleCompanyId: 'responsible_company_id',
  version: 'version', event: 'event', note: 'note', resolutionNote: 'resolution_note',
};
export const punchPayload = input => {
  const result = {};
  for (const [camel, wire] of Object.entries(punchFields)) {
    if (Object.hasOwn(input, camel)) result[wire] = input[camel];
    else if (Object.hasOwn(input, wire)) result[wire] = input[wire];
  }
  return result;
};
// Weekly commitments: the wire keeps snake_case; the UI consumes camelCase
// with the nested events rebuilt.
export const weeklyCommitmentFromApi = row => row ? {
  ...camelRecord(row),
  events: Array.isArray(row.events) ? row.events.map(camelRecord) : [],
} : row;
const weeklyCommitmentFields = {
  id: 'id', siteId: 'site_id', taskId: 'task_id', supersedesId: 'supersedes_id',
  proposedById: 'proposed_by_id', takenById: 'taken_by_id', recordedById: 'recorded_by_id',
  responsibleKind: 'responsible_kind', responsibleName: 'responsible_name',
  result: 'result', criterion: 'criterion', confirmationForm: 'confirmation_form',
  promisedDay: 'promised_day', weekStart: 'week_start', takenAt: 'taken_at', status: 'status',
  statusReasonCode: 'status_reason_code', statusReasonNote: 'status_reason_note',
  closedById: 'closed_by_id', closedAt: 'closed_at',
  confirmedById: 'confirmed_by_id', confirmedAt: 'confirmed_at',
  confirmationSource: 'confirmation_source', confirmationAdmissible: 'confirmation_admissible',
  reasonCode: 'reason_code', reasonNote: 'reason_note', outcome: 'outcome',
  version: 'version', createdAt: 'created_at', updatedAt: 'updated_at',
  deadlineAt: 'deadline_at',
};
export const weeklyCommitmentPayload = input => {
  const result = {};
  for (const [camel, wire] of Object.entries(weeklyCommitmentFields)) {
    if (Object.hasOwn(input, camel)) result[wire] = input[camel];
    else if (Object.hasOwn(input, wire)) result[wire] = input[wire];
  }
  return result;
};
// The preconditions of a commitment (F-12a): snake_case on the wire, camelCase
// for the UI, and only the fields the caller supplied travel.
export const weeklyConstraintFromApi = row => row ? camelRecord(row) : row;
const weeklyConstraintFields = {
  kind: 'kind', refKind: 'ref_kind', refId: 'ref_id', label: 'label', note: 'note',
};
export const weeklyConstraintPayload = input => {
  const result = {};
  for (const [camel, wire] of Object.entries(weeklyConstraintFields)) {
    if (Object.hasOwn(input, camel)) result[wire] = input[camel];
    else if (Object.hasOwn(input, wire)) result[wire] = input[wire];
  }
  return result;
};
// The PPC row is mostly camelCase already; the counters of cancellations and
// of the additions after publication are rebuilt as explicit objects.
export const weeklyPpcFromApi = row => {
  if (!row) return row;
  const mapped = camelRecord(row);
  return {
    ...mapped,
    cancellations: Array.isArray(mapped.cancellations) ? mapped.cancellations : [],
    addedAfterPublication: mapped.addedAfterPublication
      ?? { total: 0, open: 0, kept: 0 },
  };
};
export const impactFromApi = row => ({ ...camelRecord(row), ...(row.deviations ? { deviations: row.deviations.map(deviationFromApi) } : {}) });
export const toolFromApi = camelRecord;
const toolFields = ['name', 'code', 'company', 'status', 'location', 'notes'];
export const toolPayload = input => {
  const result = {};
  if (Object.hasOwn(input, 'siteId') || Object.hasOwn(input, 'site_id')) result.site_id = input.siteId ?? input.site_id;
  for (const field of toolFields) if (Object.hasOwn(input, field)) result[field] = input[field];
  return result;
};
export const certificationFromApi = camelRecord;
export const hseFromApi = camelRecord;
export function hsePayload(input) {
  const result = {};
  for (const key of ['siteId', 'eventNo', 'type', 'severity', 'occurredOn', 'location', 'personsInvolved', 'measures', 'notes', 'deviationId']) {
    const wire = key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
    if (Object.hasOwn(input, key) || Object.hasOwn(input, wire)) result[wire] = Object.hasOwn(input, key) ? input[key] : input[wire];
  }
  return result;
}
// Purchase-order JSON bodies use camelCase; responses and the list query use snake_case.
export const purchaseOrderFromApi = row => ({ ...camelRecord(row), ...(row.items ? { items: row.items.map(camelRecord) } : {}) });
export const packageFromApi = row => ({ ...camelRecord(row), ...(row.items ? { items: row.items.map(camelRecord) } : {}) });
export const shipmentFromApi = row => ({ ...camelRecord(row),
  ...(row.packages ? { packages: row.packages.map(packageFromApi) } : {}),
  ...(row.receipts ? { receipts: row.receipts.map(camelRecord) } : {}),
});
const purchaseOrderPayload = (input, fields) => Object.fromEntries(fields.flatMap(key => {
  const wire = key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
  return Object.hasOwn(input, key) ? [[key, input[key]]] : Object.hasOwn(input, wire) ? [[key, input[wire]]] : [];
}));
const purchaseOrderHeaderFields = ['siteId', 'poNo', 'supplierName', 'orderedOn', 'notes'];
const purchaseOrderItemFields = ['lineNo', 'materialNo', 'description', 'unit', 'quantity', 'wbsId'];
const certificationFields = ['name', 'category', 'issuer', 'issuedOn', 'expiresOn', 'outcome', 'notes'];
export const certificationPayload = input => {
  const result = {};
  if (Object.hasOwn(input, 'siteId') || Object.hasOwn(input, 'site_id')) result.site_id = input.siteId ?? input.site_id;
  if (Object.hasOwn(input, 'employeeId') || Object.hasOwn(input, 'employee_id')) result.employee_id = input.employeeId ?? input.employee_id;
  for (const field of certificationFields) if (Object.hasOwn(input, field)) result[field] = input[field];
  return result;
};
const wireFilters = filters => Object.fromEntries(Object.entries(filters).map(([key, value]) =>
  [key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`), value]));
// The message body is prose and the site comes from the path, so the payload
// carries only the fields the route reads. The recipient rows carry the
// composer's display ordinal; the server assigns its own, so it is not sent.
// `version` travels on update only: it pins the revision the composer opened, so a
// stale save is a conflict instead of a silent overwrite.
const clientMessageFields = ['subject', 'body', 'locale', 'version'];
export const clientMessagePayload = input => {
  const result = {};
  for (const field of clientMessageFields) if (Object.hasOwn(input, field)) result[field] = input[field];
  if (Object.hasOwn(input, 'activityRef')) result.activity_ref = input.activityRef;
  else if (Object.hasOwn(input, 'activity_ref')) result.activity_ref = input.activity_ref;
  if (input.recipients !== undefined) {
    result.recipients = input.recipients.map(({ email, name, kind }) => ({
      email, ...(name !== undefined && { name }), ...(kind !== undefined && { kind }),
    }));
  }
  return result;
};

async function base64File(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(binary);
}

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'NETWORK_ERROR', retryAfter } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    if (retryAfter !== undefined) this.retryAfter = retryAfter;
  }
}

function retrySeconds(value) {
  const seconds = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined;
}

function dispositionFilename(value) {
  const header = String(value || '');
  const encoded = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header);
  if (encoded) {
    try { return decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, '')); } catch { /* fall through */ }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  const name = plain ? (plain[1] ?? plain[2]) : '';
  return name.trim().replace(/^"|"$/g, '') || null;
}

// Override via <meta name="siteassistant-api-base" content="…"> or createApi({ baseUrl }).
export function createApi({ baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch, onUnauthorized = () => {}, fresh = false } = {}) {
  const base = baseUrl.replace(/\/+$/, '');
  async function request(path, input, { idempotencyKey, method = 'POST', binary = false } = {}) {
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, input === undefined && method !== 'DELETE' ? { credentials: 'include', ...(fresh ? { cache: 'reload' } : {}) } : {
        credentials: 'include',
        method, headers: { 'Content-Type': 'application/json', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) }, body: JSON.stringify(input),
      });
    } catch {
      throw new ApiError('apiUnavailable');
    }
    if (response.status === 204) return null;
    if (binary && response.ok) {
      const blob = await response.blob();
      if (binary === 'evidence') return { blob, sha256: response.headers.get('X-Content-SHA256') };
      if (binary === 'handover-export') {
        return {
          blob,
          filename: dispositionFilename(response.headers.get('Content-Disposition')),
          sha256: response.headers.get('X-Export-SHA256'),
          generatedAt: response.headers.get('X-Export-Generated-At'),
        };
      }
      return blob;
    }
    const retryAfter = response.status === 429 ? retrySeconds(response.headers.get('Retry-After')) : undefined;
    let data;
    try { data = await response.json(); }
    catch { throw new ApiError('apiError', { status: response.status, code: 'INVALID_RESPONSE', retryAfter }); }
    // A wrong password on a confirmation is not an expired session: it must not clear the session.
    const credentialFailure = (path === '/api/auth/password' && data.code === 'INVALID_CREDENTIALS')
      || (path === '/api/auth/reauthenticate' && data.code === 'REAUTHENTICATION_FAILED');
    if (response.status === 401 && !credentialFailure && !['/api/auth/login', '/api/auth/logout'].includes(path)
      && !path.startsWith('/api/auth/webauthn/login/') && path !== '/api/auth/webauthn/register/verify') onUnauthorized();
    if (!response.ok) throw new ApiError(data.error || 'apiError', { status: response.status, code: data.code || 'API_ERROR',
      retryAfter: retryAfter ?? (response.status === 429 ? retrySeconds(data.retry_after) : undefined),
    });
    return data;
  }
  const query = filters => {
    const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value != null && value !== ''));
    return params.size ? `?${params}` : '';
  };
  const registryPath = (siteId, collection, id, action) =>
    '/api/sites/' + [siteId, collection, id, action].filter(value => value != null).map(encodeURIComponent).join('/');
  const handoverPath = (siteId, dossierId, revisionId, action) =>
    '/api/sites/' + [siteId, 'handover', 'dossiers', dossierId, revisionId == null ? null : 'revisions', revisionId, action]
      .filter(value => value != null).map(encodeURIComponent).join('/');
  // C-13: the execution links hang off the dossier, not off a revision.
  const executionLinksPath = (siteId, dossierId, linkId, action) =>
    '/api/sites/' + [siteId, 'handover', 'dossiers', dossierId, 'execution-links', linkId, action]
      .filter(value => value != null).map(encodeURIComponent).join('/');
  const reconciliationPath = (siteId, module, ...segments) =>
    '/api/sites/' + [siteId, 'people-reconciliation', module, ...segments].map(encodeURIComponent).join('/');
  const toolReconciliationPath = (siteId, ...segments) => reconciliationPath(siteId, 'tools', ...segments);
  const reconciliation = module => {
    const path = (siteId, ...segments) => reconciliationPath(siteId, module, ...segments);
    return {
      preview: (siteId, occurrences) => request(path(siteId, 'previews'), { occurrences }),
      candidates: (siteId, field, q) => request(path(siteId, 'candidates') + query({ field, q })),
      activate: siteId => request(path(siteId, 'adoption'), {}),
      decide: (siteId, input) => request(path(siteId, 'batches'), input),
      list: (siteId, recordId) => request(path(siteId, 'batches') + query({ recordId })),
      read: (siteId, id) => request(path(siteId, 'batches', id)),
      apply: (siteId, id) => request(path(siteId, 'batches', id, 'apply'), {}),
      rollback: (siteId, id, reason) => request(path(siteId, 'batches', id, 'rollback'), { reason }),
    };
  };
  async function listAll(path, filters, fromApi, label) {
    const { limit: requestedLimit, offset: startOffset, ...criteria } = filters ?? {};
    const limit = requestedLimit == null || requestedLimit === '' ? 200 : requestedLimit;
    const maxPages = 20;
    const entries = [];
    let offset = startOffset ?? 0;
    for (let page = 0; page < maxPages; page++) {
      const rows = await request(`${path}${query({ limit, offset, ...criteria })}`);
      entries.push(...rows);
      if (rows.length < Number(limit)) return entries.map(fromApi);
      offset = Number(offset) + rows.length;
    }
    throw new ApiError(`${label} pagination reached the ${maxPages}-page limit before all entries were loaded.`,
      { code: 'PAGINATION_LIMIT' });
  }
  return {
    baseUrl: base,
    login: input => request('/api/auth/login', input),
    passkeyLoginOptions: input => request('/api/auth/webauthn/login/options', input),
    passkeyLoginVerify: input => request('/api/auth/webauthn/login/verify', input),
    passkeyRegisterOptions: () => request('/api/auth/webauthn/register/options', {}),
    passkeyRegisterVerify: input => request('/api/auth/webauthn/register/verify', input),
    listCredentials: () => request('/api/auth/credentials'),
    renameCredential: (id, name) => request(`/api/auth/credentials/${encodeURIComponent(id)}`, { name }, { method: 'PATCH' }),
    deleteCredential: id => request(`/api/auth/credentials/${encodeURIComponent(id)}`, undefined, { method: 'DELETE' }),
    listSessions: () => request('/api/auth/sessions'),
    revokeSession: id => request(`/api/auth/sessions/${encodeURIComponent(id)}`, undefined, { method: 'DELETE' }),
    logout: () => request('/api/auth/logout', {}),
    me: () => request('/api/auth/me'),
    privacyNoticeStatus: language => request(`/api/privacy/notice${language ? `?lang=${encodeURIComponent(language)}` : ''}`),
    acknowledgePrivacyNotice: input => request('/api/privacy/notice/ack', input, { method: 'POST' }),
    decidePrivacyConsent: input => request('/api/privacy/consent', input, { method: 'POST' }),
    reauthenticate: input => request('/api/auth/reauthenticate', input),
    updatePreferences: input => request('/api/auth/me/preferences', input, { method: 'PATCH' }),
    changePassword: input => request('/api/auth/password', input),
    forgotPassword: input => request('/api/auth/forgot', input),
    listModuleAccess: siteId => request(`/api/member-access${query({ site_id: siteId })}`),
    saveModuleAccess: input => request('/api/member-access', input, { method: 'PUT' }),
    listSiteRoles: siteId => request(`/api/sites/${encodeURIComponent(siteId)}/roles`),
    assignSiteRole: (siteId, input) => request(`/api/sites/${encodeURIComponent(siteId)}/roles`, input),
    revokeSiteRole: (siteId, id, input) => request(`/api/sites/${encodeURIComponent(siteId)}/roles/${encodeURIComponent(id)}/revoke`, input),
    correctSiteRole: (siteId, id, { role_key, ...input }) => request(`/api/sites/${encodeURIComponent(siteId)}/roles/${encodeURIComponent(id)}/correct`, { ...input, role: role_key }),
    saveSiteOverride: (siteId, input) => request(`/api/sites/${encodeURIComponent(siteId)}/overrides`, input),
    listJurisdictions: () => request('/api/jurisdictions'),
    listRegistry: (siteId, collection, filters) => request(registryPath(siteId, collection) + query(filters)),
    getRegistry: (siteId, collection, id) => request(registryPath(siteId, collection, id)),
    registryHistory: (siteId, collection, id, filters) => request(registryPath(siteId, collection, id, 'history') + query(filters)),
    saveRegistry: (siteId, collection, input, { id, action, idempotencyKey } = {}) =>
      request(registryPath(siteId, collection, id, action), input, { method: id && !action ? 'PATCH' : 'POST', idempotencyKey }),
    listSites: async () => (await request('/api/sites')).map(siteFromApi),
    listAssignable: (siteId, purpose) => request(`/api/sites/${encodeURIComponent(siteId)}/assignable${query({ purpose })}`),
    createSite: async input => siteFromApi(await request('/api/sites', sitePayload(input))),
    updateSite: async (siteId, input) => siteFromApi(await request(`/api/sites/${encodeURIComponent(siteId)}`, input, { method: 'PATCH' })),
    updateSiteAssistant: (siteId, input) => request(`/api/sites/${encodeURIComponent(siteId)}/assistant`, input, { method: 'PATCH' }),
    siteAssistantAuthorization: siteId => request(`/api/sites/${encodeURIComponent(siteId)}/assistant/authorization`),
    getModulePreset: siteId => request(`/api/sites/${encodeURIComponent(siteId)}/module-preset`),
    updateModulePreset: (siteId, input) => request(`/api/sites/${encodeURIComponent(siteId)}/module-preset`, input, { method: 'PUT' }),
    listPlaces: (siteId, { includeArchived = false, q, parentId, status, wbsId } = {}) =>
      request(`/api/places${query({ siteId, includeArchived: includeArchived ? 1 : undefined, q, parentId, status, wbs_id: wbsId })}`),
    getPlace: id => request(`/api/places/${encodeURIComponent(id)}`),
    listPlaceWbs: (id, { includeHistory, asOf } = {}) =>
      request(`/api/places/${encodeURIComponent(id)}/wbs${query({ include_history: includeHistory ? 1 : undefined, as_of: asOf })}`),
    listPlaceEvidence: id => request(`/api/places/${encodeURIComponent(id)}/evidence`),
    listPlaceHistory: id => request(`/api/places/${encodeURIComponent(id)}/history`),
    createPlace: input => request('/api/places', input),
    updatePlace: (id, input) => request(`/api/places/${encodeURIComponent(id)}`, input, { method: 'PATCH' }),
    archivePlace: (id, input) => request(`/api/places/${encodeURIComponent(id)}/archive`, input),
    listAssets: (siteId, { includeArchived = false, asOf, tag, serial, status, placeId } = {}) =>
      request(`/api/assets${query({ siteId, includeArchived: includeArchived ? 1 : undefined, asOf, tag, serial, status, placeId })}`),
    getAsset: id => request(`/api/assets/${encodeURIComponent(id)}`),
    listAssetEvidence: id => request(`/api/assets/${encodeURIComponent(id)}/evidence`),
    listAssetHistory: id => request(`/api/assets/${encodeURIComponent(id)}/history`),
    listAssetPositions: id => request(`/api/assets/${encodeURIComponent(id)}/positions`),
    createAsset: (input, idempotencyKey) => request('/api/assets', input, { idempotencyKey }),
    installAsset: (id, input, idempotencyKey) => request(`/api/assets/${encodeURIComponent(id)}/install`, input, { idempotencyKey }),
    replaceAsset: (id, input, idempotencyKey) => request(`/api/assets/${encodeURIComponent(id)}/replace`, input, { idempotencyKey }),
    proposeAssetTagTransfer: (id, input = {}, idempotencyKey) =>
      request(`/api/assets/${encodeURIComponent(id)}/tag-transfer-proposal`, input, { idempotencyKey }),
    updateAsset: (id, input, idempotencyKey) => request(`/api/assets/${encodeURIComponent(id)}`, input, { method: 'PATCH', idempotencyKey }),
    moveAsset: (id, input, idempotencyKey) => request(`/api/assets/${encodeURIComponent(id)}/move`, input, { idempotencyKey }),
    archiveAsset: (id, input, idempotencyKey) => request(`/api/assets/${encodeURIComponent(id)}/archive`, input, { idempotencyKey }),
    listTasks: filters => listAll('/api/tasks', filters, taskFromApi, 'Task'),
    listViews: (siteId, module) => request(`/api/views${query({ site_id: siteId, module })}`),
    createView: input => request('/api/views', input),
    updateView: (id, input) => request(`/api/views/${encodeURIComponent(id)}`, input, { method: 'PATCH' }),
    deleteView: id => request(`/api/views/${encodeURIComponent(id)}`, undefined, { method: 'DELETE' }),
    listTools: async (filters = {}) => (await request(`/api/tools${query(wireFilters(filters))}`)).map(toolFromApi),
    createTool: async input => toolFromApi(await request('/api/tools', toolPayload(input))),
    updateTool: async (id, input) => toolFromApi(await request(`/api/tools/${encodeURIComponent(id)}`, toolPayload(input), { method: 'PATCH' })),
    deleteTool: id => request(`/api/tools/${encodeURIComponent(id)}`, undefined, { method: 'DELETE' }),
    previewToolCompanies: (siteId, occurrences) => request(toolReconciliationPath(siteId, 'previews'), { occurrences }),
    activateToolCompanies: siteId => request(toolReconciliationPath(siteId, 'adoption'), {}),
    decideToolCompanies: (siteId, input) => request(toolReconciliationPath(siteId, 'batches'), input),
    listToolCompanyBatches: (siteId, recordId) => request(toolReconciliationPath(siteId, 'batches') + query({ recordId })),
    getToolCompanyBatch: (siteId, id) => request(toolReconciliationPath(siteId, 'batches', id)),
    applyToolCompanyBatch: (siteId, id) => request(toolReconciliationPath(siteId, 'batches', id, 'apply'), {}),
    rollbackToolCompanyBatch: (siteId, id, reason) => request(toolReconciliationPath(siteId, 'batches', id, 'rollback'), { reason }),
    listShipments: async ({ siteId, status } = {}) => (await request(`/api/shipments${query({ site_id: siteId, status })}`)).map(shipmentFromApi),
    getShipment: async id => shipmentFromApi(await request(`/api/shipments/${encodeURIComponent(id)}`)),
    createShipment: async input => shipmentFromApi(await request('/api/shipments', purchaseOrderPayload(input, ['siteId', 'shipmentNo', 'carrier', 'shippedOn', 'expectedOn', 'notes', 'packageIds']))),
    transitionShipment: async (id, status, note) => shipmentFromApi(await request(`/api/shipments/${encodeURIComponent(id)}/status`, { status, ...(note !== undefined ? { note } : {}) })),
    addShipmentReceipt: async (id, input) => camelRecord(await request(`/api/shipments/${encodeURIComponent(id)}/receipts`, purchaseOrderPayload(input, ['purchaseOrderItemId', 'quantityReceived', 'note']))),
    listPackages: async ({ siteId, purchaseOrderId } = {}) => (await request(`/api/packages${query({ site_id: siteId, purchase_order_id: purchaseOrderId })}`)).map(packageFromApi),
    getPackage: async id => packageFromApi(await request(`/api/packages/${encodeURIComponent(id)}`)),
    createPackage: async input => packageFromApi(await request('/api/packages', {
      ...purchaseOrderPayload(input, ['siteId', 'purchaseOrderId', 'packageNo', 'notes']),
      items: input.items.map(item => purchaseOrderPayload(item, ['purchaseOrderItemId', 'quantityPacked'])),
    })),
    closePackage: async id => packageFromApi(await request(`/api/packages/${encodeURIComponent(id)}/close`, {})),
    listPurchaseOrders: async ({ siteId, status } = {}) => (await request(`/api/purchase-orders${query({ site_id: siteId, status })}`)).map(purchaseOrderFromApi),
    getPurchaseOrder: async id => purchaseOrderFromApi(await request(`/api/purchase-orders/${encodeURIComponent(id)}`)),
    createPurchaseOrder: async input => purchaseOrderFromApi(await request('/api/purchase-orders', purchaseOrderPayload(input, purchaseOrderHeaderFields))),
    updatePurchaseOrder: async (id, input) => purchaseOrderFromApi(await request(`/api/purchase-orders/${encodeURIComponent(id)}`, purchaseOrderPayload(input, ['supplierName', 'orderedOn', 'notes']), { method: 'PATCH' })),
    transitionPurchaseOrder: async (id, status) => purchaseOrderFromApi(await request(`/api/purchase-orders/${encodeURIComponent(id)}/status`, { status })),
    addPurchaseOrderItem: async (poId, input) => camelRecord(await request(`/api/purchase-orders/${encodeURIComponent(poId)}/items`, purchaseOrderPayload(input, purchaseOrderItemFields))),
    updatePurchaseOrderItem: async (poId, itemId, input) => camelRecord(await request(`/api/purchase-orders/${encodeURIComponent(poId)}/items/${encodeURIComponent(itemId)}`, purchaseOrderPayload(input, purchaseOrderItemFields), { method: 'PATCH' })),
    transitionPurchaseOrderItem: async (poId, itemId, status) => camelRecord(await request(`/api/purchase-orders/${encodeURIComponent(poId)}/items/${encodeURIComponent(itemId)}/status`, { status })),
    listCertifications: async (filters = {}) => (await request(`/api/certifications${query(wireFilters(filters))}`)).map(certificationFromApi),
    expiringCertifications: async (filters = {}) => (await request(`/api/certifications/expiring${query(wireFilters(filters))}`)).map(certificationFromApi),
    createCertification: async input => certificationFromApi(await request('/api/certifications', certificationPayload(input))),
    updateCertification: async (id, input) => certificationFromApi(await request(`/api/certifications/${encodeURIComponent(id)}`, certificationPayload(input), { method: 'PATCH' })),
    deleteCertification: id => request(`/api/certifications/${encodeURIComponent(id)}`, undefined, { method: 'DELETE' }),
    listClientMessages: siteId => request(`/api/sites/${encodeURIComponent(siteId)}/client-messages`),
    getClientMessage: (siteId, id) =>
      request(`/api/sites/${encodeURIComponent(siteId)}/client-messages/${encodeURIComponent(id)}`),
    createClientMessage: (siteId, input) =>
      request(`/api/sites/${encodeURIComponent(siteId)}/client-messages`, clientMessagePayload(input), { method: 'POST' }),
    updateClientMessage: (siteId, id, input) =>
      request(`/api/sites/${encodeURIComponent(siteId)}/client-messages/${encodeURIComponent(id)}`, clientMessagePayload(input), { method: 'PATCH' }),
    deleteClientMessage: (siteId, id) =>
      request(`/api/sites/${encodeURIComponent(siteId)}/client-messages/${encodeURIComponent(id)}`, undefined, { method: 'DELETE' }),
    transitionClientMessage: (siteId, id, input) =>
      request(`/api/sites/${encodeURIComponent(siteId)}/client-messages/${encodeURIComponent(id)}/transition`, input, { method: 'POST' }),
    sendClientMessage: (siteId, id, input = {}) =>
      request(`/api/sites/${encodeURIComponent(siteId)}/client-messages/${encodeURIComponent(id)}/send`, input, { method: 'POST' }),
    retryClientMessage: (siteId, id, input = {}) =>
      request(`/api/sites/${encodeURIComponent(siteId)}/client-messages/${encodeURIComponent(id)}/retry`, input, { method: 'POST' }),
    closeStuckClientMessage: (siteId, id, input = {}) =>
      request(`/api/sites/${encodeURIComponent(siteId)}/client-messages/${encodeURIComponent(id)}/close-stuck`, input, { method: 'POST' }),
    listClientMessageEvents: (siteId, id) =>
      request(`/api/sites/${encodeURIComponent(siteId)}/client-messages/${encodeURIComponent(id)}/events`),
    listClientMessageDeliveries: (siteId, id) =>
      request(`/api/sites/${encodeURIComponent(siteId)}/client-messages/${encodeURIComponent(id)}/deliveries`),
    listClientMessageTemplates: siteId =>
      request(`/api/sites/${encodeURIComponent(siteId)}/client-message-templates`),
    listHseAssets: async (filters = {}) => (await request(`/api/hse/assets${query({ siteId: filters.siteId })}`)).map(camelRecord),
    listInspectionTemplates: siteId => request(`/api/hse/inspection-templates${query({ siteId })}`),
    createInspection: async (input, options) => inspectionFromApi(await request('/api/hse/inspections', input, options)),
    listInspections: async (filters = {}) => (await request(`/api/hse/inspections${query({ siteId: filters.siteId, assetId: filters.assetId })}`)).map(camelRecord),
    getInspection: async id => inspectionFromApi(await request(`/api/hse/inspections/${encodeURIComponent(id)}`)),
    transitionInspection: async (id, input) => inspectionFromApi(await request(
      `/api/hse/inspections/${encodeURIComponent(id)}/status`, input, { method: 'PATCH' })),
    inspectionHistory: async id => {
      const { inspection, history } = await request(`/api/hse/inspections/${encodeURIComponent(id)}/history`);
      return { inspection: inspectionFromApi(inspection), history: history.map(auditEventFromApi) };
    },
    linkInspectionEvidence: async (id, input) => inspectionFromApi(await request(
      `/api/hse/inspections/${encodeURIComponent(id)}/evidence`, input, { method: 'PATCH' })),
    listFindings: async ({ siteId, inspectionId }) =>
      (await request(`/api/hse/findings${query({ siteId, inspectionId })}`)).map(findingFromApi),
    createFinding: async (input, options) => findingFromApi(await request('/api/hse/findings', input, options)),
    transitionFinding: async (id, input) => findingFromApi(await request(
      `/api/hse/findings/${encodeURIComponent(id)}/status`, input, { method: 'PATCH' })),
    findingHistory: async id => {
      const { finding, history } = await request(`/api/hse/findings/${encodeURIComponent(id)}/history`);
      return { finding: findingFromApi(finding), history: history.map(auditEventFromApi) };
    },
    createHseAsset: async input => camelRecord(await request('/api/hse/assets', input)),
    updateHseAsset: async (id, input) => camelRecord(await request(`/api/hse/assets/${encodeURIComponent(id)}`, input, { method: 'PATCH' })),
    listHseEvents: async (filters = {}) => (await request(`/api/hse-events${query(wireFilters(filters))}`)).map(hseFromApi),
    listAuditEvents: ({ siteId, entityType, limit = 20 }) => request(`/api/audit-events${query({ site_id: siteId, entity_type: entityType, limit })}`),
    hseSummary: async siteId => camelRecord(await request(`/api/hse-events${query({ site_id: siteId, summary: 1 })}`)),
    createHseEvent: async input => hseFromApi(await request('/api/hse-events', hsePayload(input))),
    updateHseEvent: async (id, input) => hseFromApi(await request(`/api/hse-events/${encodeURIComponent(id)}`, hsePayload(input), { method: 'PATCH' })),
    deleteHseEvent: id => request(`/api/hse-events/${encodeURIComponent(id)}`, undefined, { method: 'DELETE' }),
    evidenceExport: id => request(`/api/sites/${encodeURIComponent(id)}/evidence-export`, undefined, { binary: 'evidence' }),
    exportHandoverDossier: (siteId, dossierId, { language = 'it', lang, revisionId } = {}) =>
      request(`${handoverPath(siteId, dossierId, null, 'export')}${query({ lang: lang ?? language, revisionId })}`,
        undefined, { binary: 'handover-export' }),
    listHandoverDossiers: siteId => request(handoverPath(siteId)),
    createHandoverDossier: (siteId, input) => request(handoverPath(siteId), input),
    getHandoverDossier: (siteId, dossierId) => request(handoverPath(siteId, dossierId)),
    updateHandoverDossier: (siteId, dossierId, input) => request(handoverPath(siteId, dossierId), input, { method: 'PATCH' }),
    createHandoverRevision: (siteId, dossierId, input) =>
      request(handoverPath(siteId, dossierId, null, 'revisions'), input),
    getHandoverRevision: (siteId, dossierId, revisionId) => request(handoverPath(siteId, dossierId, revisionId)),
    updateHandoverRevision: (siteId, dossierId, revisionId, input) =>
      request(handoverPath(siteId, dossierId, revisionId), input, { method: 'PATCH' }),
    addHandoverRef: (siteId, dossierId, revisionId, input) =>
      request(handoverPath(siteId, dossierId, revisionId, 'refs'), input),
    removeHandoverRef: (siteId, dossierId, revisionId, refId) =>
      request(`${handoverPath(siteId, dossierId, revisionId, 'refs')}/${encodeURIComponent(refId)}`, undefined, { method: 'DELETE' }),
    publishHandoverRevision: (siteId, dossierId, revisionId) =>
      request(handoverPath(siteId, dossierId, revisionId, 'publish'), {}),
    supersedeHandoverRevision: (siteId, dossierId, revisionId, input = {}) =>
      request(handoverPath(siteId, dossierId, revisionId, 'supersede'), input),
    getHandoverAttestations: (siteId, dossierId, revisionId) =>
      request(handoverPath(siteId, dossierId, revisionId, 'attestations')),
    attestHandoverRevision: (siteId, dossierId, revisionId, input, idempotencyKey) =>
      request(handoverPath(siteId, dossierId, revisionId, 'attestations'), input, { idempotencyKey }),
    setHandoverAttestationRequirement: (siteId, dossierId, revisionId, input) =>
      request(handoverPath(siteId, dossierId, revisionId, 'attestation-requirement'), input, { method: 'PUT' }),
    listHandoverReleases: (siteId, dossierId) => request(handoverPath(siteId, dossierId, null, 'releases')),
    latestHandoverRelease: (siteId, dossierId) =>
      request(`${handoverPath(siteId, dossierId, null, 'releases')}/latest`),
    createHandoverRelease: (siteId, dossierId, input) =>
      request(handoverPath(siteId, dossierId, null, 'releases'), input),
    getHandoverReleaseState: (siteId, dossierId) =>
      request(handoverPath(siteId, dossierId, null, 'release-state'), undefined),
    listHandoverAreas: siteId => request(`/api/sites/${encodeURIComponent(siteId)}/handover/areas`, undefined),
    recordHandoverReleaseState: (siteId, dossierId, input) =>
      request(`${handoverPath(siteId, dossierId, null, 'release-state')}/events`, input),
    listHandoverExecutionLinks: (siteId, dossierId, filters = {}) =>
      request(executionLinksPath(siteId, dossierId) + query(wireFilters(filters))),
    createHandoverExecutionLink: (siteId, dossierId, input) =>
      request(executionLinksPath(siteId, dossierId), input),
    revokeHandoverExecutionLink: (siteId, dossierId, linkId, input) =>
      request(executionLinksPath(siteId, dossierId, linkId, 'revoke'), input),
    handoverExecutionAccess: (siteId, { targetKind, targetId, requirement = 'access' } = {}) =>
      request(`/api/sites/${encodeURIComponent(siteId)}/handover/execution-access` +
        query(wireFilters({ targetKind, targetId, requirement }))),
    acceptTask: async (id, input) => taskFromApi(await request(`/api/tasks/${encodeURIComponent(id)}/acceptance`, input, { method: 'PATCH' })),
    getTask: async (id, { assignmentHistory = false } = {}) => taskFromApi(await request(
      `/api/tasks/${encodeURIComponent(id)}${assignmentHistory ? '?include=assignment_history' : ''}`)),
    taskAssignments: reconciliation('tasks'),
    deviationRegistry: reconciliation('deviations'),
    workforceBridge: reconciliation('workforce'),
    createTask: async (input, options) => taskFromApi(await request('/api/tasks', taskPayload(input), options)),
    transitionTask: async (task, input, options) => taskFromApi(await request(`/api/tasks/${encodeURIComponent(task.id)}/transition`, transitionPayload(task, input), options)),
    listDeviations: async (filters = {}) => (await request(`/api/deviations${query(wireFilters({ limit: 200, ...filters }))}`)).map(deviationFromApi),
    getDeviation: async (id, { registryHistory = false } = {}) => deviationFromApi(await request(
      `/api/deviations/${encodeURIComponent(id)}${registryHistory ? '?include=registry_history' : ''}`)),
    listDeviationEvents: id => request(`/api/deviations/${encodeURIComponent(id)}/events`),
    updateDeviationOwner: (id, userId) => request(`/api/deviations/${encodeURIComponent(id)}/owner`, { userId }, { method: 'PATCH' }),
    updateDeviationAttribution: (id, input) => request(`/api/deviations/${encodeURIComponent(id)}/attribution`, input, { method: 'PATCH' }),
    importDeviationWorkbook: async (siteId, file, meta) => request('/api/deviations/import', {
      site_id: siteId, filename: file.name, data_base64: await base64File(file), meta,
    }),
    deviationReconciliation: siteId => request(`/api/deviations/reconciliation${query({ site_id: siteId })}`),
    listProgress: async (filters = {}) => (await request(`/api/site-progress${query(wireFilters({ limit: 200, ...filters }))}`)).map(progressFromApi),
    listProgressStatus: async siteId => (await request(
      `/api/site-progress/status${query({ site_id: siteId })}`)).map(progressStatusFromApi),
    getProgress: async id => progressFromApi(await request(`/api/site-progress/${encodeURIComponent(id)}`)),
    updateProgress: async (id, input) => progressFromApi(await request(
      `/api/site-progress/${encodeURIComponent(id)}`, input, { method: 'PATCH' })),
    listBookings: async (filters = {}) => (await request(`/api/time-bookings${query(wireFilters({ limit: 200, ...filters }))}`)).map(bookingFromApi),
    createBooking: async input => bookingFromApi(await request('/api/time-bookings', {
      work_day_id: input.workDayId, site_progress_item_id: input.siteProgressItemId, hours: input.hours,
    })),
    deleteBooking: id => request(`/api/time-bookings/${encodeURIComponent(id)}`, undefined, { method: 'DELETE' }),
    listImpacts: async (filters = {}) => (await request(`/api/cost-impacts${query(wireFilters(filters))}`)).map(impactFromApi),
    getImpact: async id => impactFromApi(await request(`/api/cost-impacts/${encodeURIComponent(id)}`)),
    createImpact: async input => impactFromApi(await request('/api/cost-impacts', {
      site_id: input.siteId, title: input.title, deviation_ids: input.deviationIds,
      claim_amount: input.claimAmount, settlement_amount: input.settlementAmount,
    })),
    transitionImpact: async (id, input) => impactFromApi(await request(`/api/cost-impacts/${encodeURIComponent(id)}/transition`, {
      to: input.to, ...(input.to === 'closed' ? { result: input.result } : {}),
    })),
    listWorkDays: async (filters = {}) => (await request(`/api/work-days${query(wireFilters(filters))}`)).map(camelRecord),
    listEmployees: async (filters = {}) => (await request(`/api/employees${query(wireFilters(filters))}`)).map(camelRecord),
    listWorkforceLedger: async ({ siteId }) => (await request(
      `/api/workforce/review${query({ site_id: siteId })}`)).map(camelRecord),
    workforceSummary: async ({ siteId, groupBy, from, to }) => (await request(
      `/api/workforce/summary${query({ site_id: siteId, group_by: groupBy, from, to })}`)).map(camelRecord),
    workforcePresence: async ({ siteId, date }) => (await request(
      `/api/workforce/presence${query({ site_id: siteId, date })}`)).map(camelRecord),
    assistantChat: input => request('/api/assistant/chat', input),
    assistantUsage: siteId => request(`/api/assistant/usage${query({ site_id: siteId })}`),
    searchLocations: async query => request('/api/location/search', { q: query }),
    dashboard: siteId => request(`/api/dashboard?site_id=${encodeURIComponent(siteId)}`),
    dashboardLayout: siteId => request(`/api/dashboard/layout${query({ site_id: siteId })}`),
    saveDashboardLayout: (siteId, widgets) => request('/api/dashboard/layout', { site_id: siteId, widgets }, { method: 'PUT' }),
    deleteDashboardLayout: siteId => request(`/api/dashboard/layout${query({ site_id: siteId })}`, undefined, { method: 'DELETE' }),
    report: siteId => request(`/api/report?site_id=${encodeURIComponent(siteId)}`),
    reportingOverview: () => request('/api/reporting/overview'),
    listImportMappings: siteId => request(`/api/import-mappings${query({ site_id: siteId })}`),
    saveImportMapping: input => request('/api/import-mappings', input, { method: 'PUT' }),
    deleteImportMapping: (siteId, family) => request(`/api/import-mappings/${encodeURIComponent(family)}${query({ site_id: siteId })}`, undefined, { method: 'DELETE' }),
    previewImport: input => request('/api/import/preview', input),
    applyImport: input => request('/api/import/apply', input),
    importTemplate: async family => ({
      blob: await request(`/api/import/template${query({ family })}`, undefined, { binary: true }),
      filename: `SiteAssistant-${family}-modello.xlsx`,
    }),
    listProgressTypes: async siteId => request(`/api/progress-types${query({ site_id: siteId })}`),
    assignProgressType: async (id, progressTypeId) => progressFromApi(await request(
      `/api/site-progress/${encodeURIComponent(id)}/progress-type`, { progress_type_id: progressTypeId }, { method: 'PATCH' })),
    setStepProgress: async (id, steps) => progressFromApi(await request(
      `/api/site-progress/${encodeURIComponent(id)}/steps`, { steps }, { method: 'PUT' })),
    listProgressDeclarations: async id => (await request(
      `/api/site-progress/${encodeURIComponent(id)}/declarations`)).map(progressDeclarationFromApi),
    declareProgress: async (id, { percent, note, version } = {}) => progressDeclarationFromApi(await request(
      `/api/site-progress/${encodeURIComponent(id)}/declarations`, {
        percent, ...(note === undefined ? {} : { note }), ...(version == null ? {} : { version }),
      })),
    reconcileProgressDeclaration: async (id, input = {}) => progressDeclarationFromApi(await request(
      `/api/site-progress/declarations/${encodeURIComponent(id)}/reconcile`, {
        decision: input.decision,
        ...(input.decision === 'verified' ? { verified_percent: input.verifiedPercent ?? input.verified_percent } : {}),
        ...(input.note === undefined ? {} : { note: input.note }),
        version: input.version,
      })),
    listProgressDeclarationEvents: id => request(
      `/api/site-progress/declarations/${encodeURIComponent(id)}/events`),
    listWbs: (siteId, flat = false, { placeId } = {}) =>
      request(`/api/wbs${query({ site_id: siteId, flat: flat ? 1 : undefined, place_id: placeId })}`),
    getWbs: id => request(`/api/wbs/${encodeURIComponent(id)}`),
    listWbsPlaces: (id, { includeHistory, asOf } = {}) =>
      request(`/api/wbs/${encodeURIComponent(id)}/places${query({ include_history: includeHistory ? 1 : undefined, as_of: asOf })}`),
    linkWbsPlace: (id, input, idempotencyKey) =>
      request(`/api/wbs/${encodeURIComponent(id)}/places`, input, { idempotencyKey }),
    unlinkWbsPlace: (id, linkId, input, idempotencyKey) =>
      request(`/api/wbs/${encodeURIComponent(id)}/places/${encodeURIComponent(linkId)}/unlink`, input, { idempotencyKey }),
    createWbs: input => request('/api/wbs', input),
    updateWbs: (id, input) => request(`/api/wbs/${encodeURIComponent(id)}`, input, { method: 'PATCH' }),
    updateTaskWbs: async (id, wbsId) => taskFromApi(await request(`/api/tasks/${encodeURIComponent(id)}`, { wbsId }, { method: 'PATCH' })),
    listTaskLocations: id => request(`/api/tasks/${encodeURIComponent(id)}/location`),
    setTaskLocation: (id, input, idempotencyKey) => request(`/api/tasks/${encodeURIComponent(id)}/location`, input,
      { method: 'PUT', idempotencyKey }),
    removeTaskLocation: (id, linkId, idempotencyKey) => request(`/api/tasks/${encodeURIComponent(id)}/location${query({ linkId })}`,
      undefined, { method: 'DELETE', idempotencyKey }),
    listDiary: filters => listAll('/api/diary', filters, diaryFromApi, 'Diary'),
    updateDiary: async (id, input) => diaryFromApi(await request(`/api/diary/${encodeURIComponent(id)}`, input, { method: 'PATCH' })),
    listDiaryVersions: id => request(`/api/diary/${encodeURIComponent(id)}/versions`),
    createDiary: async (input, options) => diaryFromApi(await request('/api/diary', diaryPayload(input), options)),
    // Document register: camelCase at the boundary, snake_case on the wire.
    listDocuments: async (siteId, { limit = 500 } = {}) => (await request(
      `/api/documents${query({ site_id: siteId, limit })}`)).map(documentFromApi),
    getDocument: async id => documentFromApi(await request(`/api/documents/${encodeURIComponent(id)}`)),
    createDocument: async input => documentFromApi(await request('/api/documents', {
      site_id: input.siteId ?? input.site_id, number: input.number, title: input.title,
      category: input.category, issuer: input.issuer,
    })),
    addDocumentRevision: async (id, input = {}) => documentRevisionFromApi(await request(
      `/api/documents/${encodeURIComponent(id)}/revisions`, {
        ...(input.label === undefined ? {} : { label: input.label }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.note === undefined ? {} : { note: input.note }),
        ...((input.supersedesRevisionId ?? input.supersedes_revision_id) === undefined ? {}
          : { supersedes_revision_id: input.supersedesRevisionId ?? input.supersedes_revision_id }),
      })),
    issueDocumentRevision: async (id, input = {}) => documentRevisionFromApi(await request(
      `/api/documents/revisions/${encodeURIComponent(id)}/issue`,
      input.note === undefined ? {} : { note: input.note })),
    withdrawDocument: async (id, input) => documentFromApi(await request(
      `/api/documents/${encodeURIComponent(id)}/withdraw`,
      typeof input === 'string' ? { reason: input } : { reason: input?.reason })),
    uploadDocumentRevisionFile: async (id, upload) => camelRecord(await request(
      `/api/documents/revisions/${encodeURIComponent(id)}/attachment`, upload?.data_base64 ? upload : {
        filename: upload.name, content_type: upload.type, data_base64: await base64File(upload),
      })),
    documentRevisionFileUrl: id => `${base}/api/documents/revisions/${encodeURIComponent(id)}/attachment`,
    // Correspondence register: the list is bounded by the server, the detail
    // carries recipients, items, events, snapshots and attachments.
    listCorrespondence: async (siteId, { kind, status, limit = 500 } = {}) => (await request(
      `/api/correspondence${query({ site_id: siteId, kind, status, limit })}`)).map(correspondenceFromApi),
    getCorrespondence: async id => correspondenceFromApi(
      await request(`/api/correspondence/${encodeURIComponent(id)}`)),
    createCorrespondence: async input => correspondenceFromApi(
      await request('/api/correspondence', correspondencePayload(input))),
    updateCorrespondence: async (id, input) => correspondenceFromApi(
      await request(`/api/correspondence/${encodeURIComponent(id)}`, correspondencePayload(input), { method: 'PATCH' })),
    recordCorrespondenceEvent: async (id, input) => correspondenceFromApi(
      await request(`/api/correspondence/${encodeURIComponent(id)}/events`, correspondencePayload(input))),
    setCorrespondenceItems: async (id, input) => correspondenceFromApi(
      await request(`/api/correspondence/${encodeURIComponent(id)}/transmittal-items`, correspondencePayload(input))),
    uploadCorrespondenceAttachment: async (id, upload) => camelRecord(await request(
      `/api/correspondence/${encodeURIComponent(id)}/attachment`,
      upload?.data_base64 ? upload : {
        filename: upload.name, content_type: upload.type, data_base64: await base64File(upload),
      })),
    correspondenceAttachmentUrl: (id, attachmentId) =>
      `${base}/api/correspondence/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`,
    deleteCorrespondenceAttachment: (id, attachmentId) => request(
      `/api/correspondence/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`,
      undefined, { method: 'DELETE' }),
    // Quality register: the list is bounded by the server; the detail carries the
    // immutable responses, the append-only events and the evidence attachments.
    listQualityNcrs: async (siteId, { status, severity, placeId, limit = 500 } = {}) => (await request(
      `/api/quality/ncrs${query({ site_id: siteId, status, severity, place_id: placeId, limit })}`)).map(qualityNcrFromApi),
    getQualityNcr: async id => qualityNcrFromApi(
      await request(`/api/quality/ncrs/${encodeURIComponent(id)}`)),
    createQualityNcr: async input => qualityNcrFromApi(
      await request('/api/quality/ncrs', qualityNcrPayload(input))),
    updateQualityNcr: async (id, input) => qualityNcrFromApi(
      await request(`/api/quality/ncrs/${encodeURIComponent(id)}`, qualityNcrPayload(input), { method: 'PATCH' })),
    recordQualityNcrEvent: async (id, input) => qualityNcrFromApi(
      await request(`/api/quality/ncrs/${encodeURIComponent(id)}/events`, qualityNcrPayload(input))),
    uploadQualityNcrAttachment: async (id, upload) => camelRecord(await request(
      `/api/quality/ncrs/${encodeURIComponent(id)}/attachment`,
      upload?.data_base64 ? upload : {
        filename: upload.name, content_type: upload.type, data_base64: await base64File(upload),
      })),
    qualityNcrAttachmentUrl: (id, attachmentId) =>
      `${base}/api/quality/ncrs/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`,
    deleteQualityNcrAttachment: (id, attachmentId) => request(
      `/api/quality/ncrs/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`,
      undefined, { method: 'DELETE' }),
    // Work inspection request register: the list carries only the heads, the
    // detail adds the append-only events and the evidence attachments.
    listQualityWirs: async (siteId, { status, placeId, limit = 500 } = {}) => (await request(
      `/api/quality/wirs${query({ site_id: siteId, status, place_id: placeId, limit })}`)).map(qualityWirFromApi),
    getQualityWir: async id => qualityWirFromApi(
      await request(`/api/quality/wirs/${encodeURIComponent(id)}`)),
    createQualityWir: async input => qualityWirFromApi(
      await request('/api/quality/wirs', qualityWirPayload(input))),
    recordQualityWirEvent: async (id, input) => qualityWirFromApi(
      await request(`/api/quality/wirs/${encodeURIComponent(id)}/events`, qualityWirPayload(input))),
    // Inspection and test plan points remain online-only. There is deliberately
    // no PATCH mapper here: editing planned points belongs to a later slice.
    listQualityItpPoints: async (siteId, { status, type, limit = 500 } = {}) => (await request(
      `/api/quality/itp-points${query({ site_id: siteId, status, type, limit })}`)).map(qualityItpFromApi),
    getQualityItpPoint: async id => qualityItpFromApi(
      await request(`/api/quality/itp-points/${encodeURIComponent(id)}`)),
    createQualityItpPoint: async input => qualityItpFromApi(
      await request('/api/quality/itp-points', qualityItpPayload(input))),
    recordQualityItpEvent: async (id, input) => qualityItpFromApi(
      await request(`/api/quality/itp-points/${encodeURIComponent(id)}/events`, qualityItpPayload(input))),
    // Punch list register: the list carries only the heads, the detail adds the
    // append-only events. Editing is limited to open items.
    listPunchItems: async (siteId, { status, severity, placeId, assetId, limit = 500 } = {}) => (await request(
      `/api/quality/punch-items${query({ site_id: siteId, status, severity, place_id: placeId, asset_id: assetId, limit })}`)).map(punchItemFromApi),
    getPunchItem: async id => punchItemFromApi(
      await request(`/api/quality/punch-items/${encodeURIComponent(id)}`)),
    createPunchItem: async input => punchItemFromApi(
      await request('/api/quality/punch-items', punchPayload(input))),
    recordPunchItemEvent: async (id, input) => punchItemFromApi(
      await request(`/api/quality/punch-items/${encodeURIComponent(id)}/events`, punchPayload(input))),
    updatePunchItem: async (id, input) => punchItemFromApi(
      await request(`/api/quality/punch-items/${encodeURIComponent(id)}`, punchPayload(input), { method: 'PATCH' })),
    uploadQualityWirAttachment: async (id, upload) => camelRecord(await request(
      `/api/quality/wirs/${encodeURIComponent(id)}/attachment`,
      upload?.data_base64 ? upload : {
        filename: upload.name, content_type: upload.type, data_base64: await base64File(upload),
      })),
    qualityWirAttachmentUrl: (id, attachmentId) =>
      `${base}/api/quality/wirs/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`,
    deleteQualityWirAttachment: (id, attachmentId) => request(
      `/api/quality/wirs/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`,
      undefined, { method: 'DELETE' }),
    // Weekly commitments read model: list with the week/day/status filters
    // (the proposals without a day are kept), detail with the deadline and
    // the events, and the PPC of a published week.
    listCommitments: async (siteId, filters = {}) => (await request(
      `/api/sites/${encodeURIComponent(siteId)}/commitments${query(filters)}`)).map(weeklyCommitmentFromApi),
    getCommitment: async (siteId, id) => weeklyCommitmentFromApi(await request(
      `/api/sites/${encodeURIComponent(siteId)}/commitments/${encodeURIComponent(id)}`)),
    getWeekPpc: async (siteId, weekStart) => weeklyPpcFromApi(await request(
      `/api/sites/${encodeURIComponent(siteId)}/commitments/weeks/${encodeURIComponent(weekStart)}/ppc`)),
    // Slice B writes against the existing server routes. Every mutation
    // carries the caller-supplied Idempotency-Key, generated once per form by
    // the shell and kept across retries.
    createCommitment: async (siteId, input, idempotencyKey) => weeklyCommitmentFromApi(await request(
      `/api/sites/${encodeURIComponent(siteId)}/commitments`,
      weeklyCommitmentPayload(input), { idempotencyKey })),
    takeCommitment: async (siteId, id, input, idempotencyKey) => weeklyCommitmentFromApi(await request(
      `/api/sites/${encodeURIComponent(siteId)}/commitments/${encodeURIComponent(id)}/take`,
      weeklyCommitmentPayload(input), { idempotencyKey })),
    closeCommitment: async (siteId, id, input, idempotencyKey) => weeklyCommitmentFromApi(await request(
      `/api/sites/${encodeURIComponent(siteId)}/commitments/${encodeURIComponent(id)}/outcome`,
      weeklyCommitmentPayload(input), { idempotencyKey })),
    publishWeek: async (siteId, weekStart, idempotencyKey) => request(
      `/api/sites/${encodeURIComponent(siteId)}/commitments/weeks/${encodeURIComponent(weekStart)}/publish`,
      {}, { idempotencyKey }),
    // The constraints of one commitment, nested like the other acts on it. The
    // add carries the caller-supplied Idempotency-Key, like every other write
    // of the module; the remove is a plain DELETE and is never retried.
    listCommitmentConstraints: async (siteId, commitmentId) => (await request(
      `/api/sites/${encodeURIComponent(siteId)}/commitments/${encodeURIComponent(commitmentId)}/constraints`))
      .map(weeklyConstraintFromApi),
    addCommitmentConstraint: async (siteId, commitmentId, input, idempotencyKey) => weeklyConstraintFromApi(await request(
      `/api/sites/${encodeURIComponent(siteId)}/commitments/${encodeURIComponent(commitmentId)}/constraints`,
      weeklyConstraintPayload(input), { idempotencyKey })),
    removeCommitmentConstraint: async (siteId, commitmentId, constraintId) => camelRecord(await request(
      `/api/sites/${encodeURIComponent(siteId)}/commitments/${encodeURIComponent(commitmentId)}/constraints/${encodeURIComponent(constraintId)}`,
      undefined, { method: 'DELETE' })),
    // Cross-module exceptions dashboard: read-only aggregate, online only.
    // Query parameters are snake_case on the wire and validated by the server.
    getExceptions: (params = {}) => request(`/api/exceptions${query(wireFilters(params))}`),
    listAttachments: (filters = {}) => request(`/api/attachments${query(filters)}`),
    createAttachment: async ({ blob, ...input }, options) => request('/api/attachments', {
      ...input, content_type: blob.type, data_base64: await base64File(blob),
    }, options),
  };
}
