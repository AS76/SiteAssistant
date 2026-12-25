import { isDemoSandbox } from './demo-sandbox.mjs';
import { messages, assetErrorKey, deviationRegistryErrorKeys, taskReconciliationErrorKeys, toolReconciliationErrorKeys } from '../app/i18n.mjs';
import { requireModule, listModuleAccess, saveModuleAccess, ownModuleAccess } from './module-access.mjs';
import { createServer as createHttpServer } from 'node:http';
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { S3Storage, ObjectStorageError, encodeS3Component } from './s3.mjs';
import { authenticate, assertAuthBypassAllowed, loginFromJson, logout, memberships, publicUser, reauthenticate, updateLanguage, sessionCookie, isSecureRequest, createLoginLimiter, createSessionToken, listAccountSessions, revokeAccountSession } from './auth.mjs';
import { recordLoginFailure } from './auth-events.mjs';
import { createWebAuthn } from './webauthn.mjs';
import { sendMail, MailNotConfiguredError, MailDeliveryError } from './auth-mail.mjs';
import { createStaticHandler } from './static-dev.mjs';
import { languageFromRequest, loadPrivacyConfig, noticeStatus, onboardingNotice, privacyResponse } from './privacy.mjs';
import { acknowledgePrivacyNotice, decidePrivacyConsent, noticeStatusForUser, privacyReackGate } from './privacy-notices.mjs';
import { normalizeEmail, changePassword, forgotPassword, decisionPage, RESET_PATH, readPasswordReset, confirmPasswordReset, resetPage, resetScriptHash } from './signup.mjs';
import { conditionsResponse } from './conditions.mjs';
import { ACTIVATION_PATH, activationContext, activationPage, activationScriptHash, activateInvitation, createInvitation, invitationMessage, readInvitation, revokeInvitation } from './invitations.mjs';
import { assertApprovedForIssue, issueInvitationRequest } from './invitation-governance.mjs';
import { canManageInvitations } from './admin.mjs';
import { createTaskResponse, hasTaskLocation, idempotentResponse } from './idempotency.mjs';
import { listTaskLocations, removeTaskLocation, setTaskLocation, taskLocationWriteScope } from './task-locations.mjs';
import { listAttachmentLocations, listRecordEvidence, removeAttachmentLocation, setAttachmentLocation } from './attachment-evidence.mjs';
import { createClientIpResolver, createRateLimiter } from './limits.mjs';
import { readPagination } from './pagination.mjs';
import { listAuditEvents, countAuditEvents, appendAttachmentRead } from './audit.mjs';
import { listWbs, getWbs, importWbs, createWbs, updateWbs } from './wbs.mjs';
import { createKpiDefinition, listKpiDefinitions, getKpiDefinition, computeKpi } from './kpi-catalogue.mjs';
import {
  listClientMessages, getClientMessage, createClientMessage, updateClientMessage, deleteClientMessage,
  transitionClientMessage, listClientMessageStateEvents, listClientMessageTemplates, upsertClientMessageTemplate,
} from './client-messages.mjs';
import { sendClientMessage, retryClientMessage, closeStuckClientMessage, listClientMessageDeliveries } from './client-message-delivery.mjs';
import {
  createDocument, listDocuments, getDocument, addRevision, issueRevision, withdrawDocument,
  attachRevisionFile, getRevisionAttachment,
} from './documents.mjs';
import {
  createCorrespondence, listCorrespondence, getCorrespondence, updateCorrespondence,
  recordCorrespondenceEvent, setTransmittalItems, attachCorrespondenceFile,
  getCorrespondenceAttachment, deleteCorrespondenceAttachment,
} from './correspondence.mjs';
import {
  createNcr, listNcrs, getNcr, getNcrResponses, updateNcr, recordNcrEvent,
  attachNcrFile, getNcrAttachment, deleteNcrAttachment,
} from './quality.mjs';
import {
  createWir, listWirs, getWir, recordWirEvent,
  attachWirFile, getWirAttachment, deleteWirAttachment,
} from './wir.mjs';
import {
  createItpPoint, getItpPoint, listItpPointEvents, listItpPoints,
  recordItpPointEvent, updateItpPoint,
} from './itp.mjs';
import {
  createPunchItem, getPunchItem, listPunchItemEvents, listPunchItems,
  recordPunchItemEvent, updatePunchItem,
} from './punch-list.mjs';
import { createMemberWorkforceLink, listMemberWorkforceLinks, removeMemberWorkforceLink } from './member-workforce-links.mjs';
import { scheduleOverview, listBaselines, getBaseline, createBaseline, listFreezes, getFreeze, createFreeze,
  exportBaseline, exportFreeze } from './schedule-baselines.mjs';
import {
  createCommitment, takeCommitment, closeCommitment, publishWeek, getWeekPpc,
  listCommitments, getCommitment, listCommitmentConstraints, addCommitmentConstraint,
  removeCommitmentConstraint,
} from './weekly-commitments.mjs';
import { listSiteProgress, countSiteProgress, getSiteProgressItem, importSiteProgress, updateSiteProgressItem } from './site-progress.mjs';
import {
  declareProgress, reconcileProgressDeclaration, listProgressDeclarations, listProgressDeclarationEvents,
} from './progress-declarations.mjs';
import { listProgressStatus } from './progress-status.mjs';
import { listEmployees, listWorkforceLedger, getEmployee, listWorkDays, importEmployees, workforceSummary, workforcePresence } from './hr.mjs';
import {
  listDeviations, countDeviations, getDeviation, importDeviations, listDeviationEvents,
  latestDeviationImports, updateDeviationOwner, updateDeviationAttribution, transitionDeviation,
} from './deviations.mjs';
import { createDeviation, listDeviationDueHistory, extendDeviationDueDate, deviationAging } from './deviations-due.mjs';
import { evidenceExport } from './evidence-export.mjs';
import { deviationReconciliation } from './deviation-reconciliation.mjs';
import { deviationRegistryReconciliation, searchDeviationRegistryTargets, withDeviationRegistryHistory } from './deviation-registry.mjs';
import { listCostImpacts, getCostImpact, listImpactsForDeviation, createCostImpact, transitionCostImpact } from './cost-impacts.mjs';
import {
  listPurchaseOrders, getPurchaseOrder, createPurchaseOrder, updatePurchaseOrder, transitionPurchaseOrder,
  addPurchaseOrderItem, updatePurchaseOrderItem, transitionPurchaseOrderItem,
} from './purchase-orders.mjs';
import { listPackages, getPackage, createPackage, closePackage } from './packages.mjs';
import { listShipments, getShipment, createShipment, transitionShipment, addShipmentReceipt } from './shipments.mjs';
import { listTimeBookings, countTimeBookings, createTimeBooking, deleteTimeBooking, bookedHoursForItem } from './time_bookings.mjs';
import { chat as assistantChat, DEFAULT_MODEL, DEFAULT_PROVIDER, assistantProviderConfig } from './assistant.mjs';
import { getAssistantUsage } from './assistant-usage.mjs';
import { governanceFromEnv } from './assistant-governance.mjs';
import { searchPlaces } from './geocode.mjs';
import { dashboard } from './dashboard.mjs';
import { computeExceptions, EXCEPTION_QUERY_KEYS } from './exceptions.mjs';
import { getDashboardLayout, saveDashboardLayout, deleteDashboardLayout } from './dashboard-layouts.mjs';
import { report } from './report.mjs';
import { reportingOverview, reportingScopeIds } from './reporting.mjs';
import { listProgressTypes, createProgressType, assignProgressType, setStepProgress, deleteProgressType } from './progress-types.mjs';
import { progressCurve } from './progress-curve.mjs';
import { listViews, createView, updateView, deleteView } from './view-settings.mjs';
import { listTools, createTool, updateTool, deleteTool, toolCompanyReconciliation } from './tools.mjs';
import { hseInspectionAttribution } from './hse-inspection-reconciliation.mjs';
import { workforcePersonReconciliation } from './workforce-reconciliation.mjs';
import { listCertifications, createCertification, updateCertification, deleteCertification, certificationSummary, expiringCertifications } from './certifications.mjs';
import { listHseEvents, createHseEvent, updateHseEvent, deleteHseEvent, hseSummary } from './hse.mjs';
import { approveTemplate, createTemplate, getTemplate, listTemplatesForSite, retireTemplate } from './hse-templates.mjs';
import { activePlace, archivePlace, createPlace, getPlace, listPlaceHistory, listPlaces, updatePlace } from './places.mjs';
import { uuid as referenceUuid } from './place-asset-scope.mjs';
import { linkWbsPlace, listPlaceWbs, listWbsPlaces, unlinkWbsPlace } from './wbs-places.mjs';
import { readRegistry, writeRegistry } from './site-registry.mjs';
import { searchTaskAssignmentTargets, taskAssignmentReconciliation, withTaskAssignmentHistory } from './task-reconciliation.mjs';
import { archiveAsset, createAsset, getAsset, installAsset, listAssetHistory, listAssetPositions, listAssets, moveAsset,
  proposeAssetTagTransfer, replaceAsset, updateAsset } from './assets.mjs';
import { listHseAssets, createHseAsset, updateHseAsset, deleteHseAsset } from './hse-assets.mjs';
import { createInspectionResponse, listInspections, getInspection, linkInspectionEvidence,
  getInspectionHistory, transitionInspection } from './hse-inspections.mjs';
import { addRevisionRef, createDossier, createRevision, getDossier, getRevision, listDossiers, publishRevision,
  removeRevisionRef, renameDossier, supersedeRevision, updateDraftRevision } from './handover-dossiers.mjs';
import { createAttestation, getAttestationSet, setAttestationRequirement } from './handover-attestations.mjs';
import { createReleaseDecision, effectiveReleaseState, getLatestReleaseDecision, listReleaseDecisions, recordReleaseStateEvent } from './handover-releases.mjs';
import { createExecutionLink, executionAccess, listExecutionLinks, revokeExecutionLink } from './handover-execution.mjs';
import { listHandoverAreas } from './handover-areas.mjs';
import { prepareHandoverExport, exportZipChunks } from './handover-export.mjs';
import { createFindingResponse, listFindings, getFinding, getFindingHistory, transitionFinding } from './inspection-findings.mjs';
import { importRequest, MAX_IMPORT_BYTES, importDeviationWorkbook, listImportMappings, saveImportMapping, deleteImportMapping } from './planning-import.mjs';
import { importTemplate } from './import-template.mjs';
import {
  RepositoryError, UnsupportedJurisdictionError, listSites, listJurisdictions, createSiteForUser, getSite, updateSite, updateSiteAssistant, getSiteAssistantAuthorization, getModulePreset, updateModulePreset, updateTaskWbs, listTasks, countTasks, getTask,
  transitionTask, acceptTask, listDiary, countDiary, createDiary, updateDiary, listDiaryVersions, requireRole, EDIT_ROLES, WRITE_ROLES, listMembers, setMember, listAssignable,
  assignRole, revokeRole, correctAssignment, setOverride, SITE_ROLE_KEYS,
  createAttachment, listAttachments, getAttachment, deleteAttachment, MAX_ATTACHMENT_BYTES,
  MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES, createClientMessageAttachment, getClientMessageAttachment,
  deleteClientMessageAttachment, MAX_DOCUMENT_REVISION_ATTACHMENT_BYTES,
  MAX_CORRESPONDENCE_ATTACHMENT_BYTES, MAX_QUALITY_NCR_ATTACHMENT_BYTES,
  MAX_QUALITY_WIR_ATTACHMENT_BYTES,
} from './repository.mjs';

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

// The bytes of an attachment are streamed with the same headers on every route.
// A read of an HSE or client-message document is also an audit event: those
// files are evidence of a record someone will be asked about later.
async function sendAttachmentFile(db, response, file, user) {
  if (response.destroyed) { file.stream.destroy(); return; }
  if (['hse_event', 'hse_inspection', 'client_message'].includes(file.entity_type)) {
    try { await appendAttachmentRead(db, file, user); }
    catch {
      console.error(file.entity_type === 'client_message'
        ? 'Client message attachment read audit failed.' : 'HSE attachment read audit failed.');
    }
  }
  response.writeHead(200, {
    'Content-Type': file.mime, 'Content-Length': String(file.size),
    'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${encodeS3Component(file.filename)}`,
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'",
  });
  await pipeline(file.stream, response);
}

function linkHistoryOptions(url) {
  return { includeHistory: url.searchParams.get('include_history') === '1', asOf: url.searchParams.get('as_of') };
}

// The path owns the site. A payload that names another site is a broken
// request, not a move: refusing it here keeps the path authoritative and stops
// a record from being moved by editing a body.
function assertBodySite(input, siteId) {
  if (input?.site_id === undefined) return;
  if (typeof input.site_id !== 'string' || input.site_id.trim().toLowerCase() !== String(siteId).toLowerCase()) {
    throw new RepositoryError(400, 'site_id must match the site in the path.', 'VALIDATION_ERROR');
  }
}

// A replayed commitment mutation must still be read by someone who can read the
// site, even though the original authorization already ran in its transaction.
function commitmentReplayScope(db, siteId, user) {
  return async () => {
    await requireRole(db, siteId, user);
    await requireModule(db, siteId, user, 'tasks');
  };
}

async function paginatedJson(response, url, db, list, count, filters, user) {
  const { limit, offset } = readPagination(url);
  const rows = await list(db, { ...filters, limit, offset }, user);
  const total = await count(db, filters, user);
  response.setHeader('X-Total-Count', String(total));
  response.setHeader('X-Limit', String(limit));
  response.setHeader('X-Offset', String(offset));
  return json(response, 200, rows);
}

const publicRoleAssignment = ({ role, ...assignment }) => ({ ...assignment, role_key: role });

function overrideInput(input) {
  if (typeof input.module !== 'string' || !input.module.trim() ||
      typeof input.action !== 'string' || !input.action.trim() || typeof input.allowed !== 'boolean') {
    throw new RepositoryError(400, 'module, action and a boolean allowed are required.', 'VALIDATION_ERROR');
  }
  const module = input.module.trim(), action = input.action.trim();
  return {
    input: { ...input, permission: module === '*' ? action : module, effect: input.allowed ? 'allow' : 'deny' },
    module, action,
  };
}

const publicOverride = ({ permission, effect, ...override }, module, action) => ({
  ...override, module, action, allowed: effect === 'allow',
});

const activatePath = '/api/auth/activate';
const activateContextPath = '/api/auth/activate/context';
const invitationsPath = '/api/admin/invitations';
const registryPath = /^\/api\/sites\/([^/]+)\/(people|companies|teams|affiliations|company-roles|team-memberships|account-links|authority-roles|authority-delegations|authority-snapshots)(?:\/([^/]+)(?:\/(history|archive|close|revoke|replace-lead))?)?$/;
const reconciliationPath = /^\/api\/sites\/([^/]+)\/people-reconciliation\/(tools|tasks|deviations|hse_inspections|workforce)\/(previews|adoption|batches|candidates)(?:\/([^/]+)(?:\/(apply|rollback))?)?$/;
const hseAttributionErrorKeys = {
  HSE_INSPECTION_FORBIDDEN: 'forbidden', HSE_INSPECTION_NOT_FOUND: 'assetSiteNotFound',
  RECONCILIATION_SOURCE_NOT_FOUND: 'hseFindingInspectionNotFound',
  RECONCILIATION_STALE: 'hseAttributionStale', RECONCILIATION_DISABLED: 'taskAssignmentDisabled',
  HSE_ATTRIBUTION_TARGET_NOT_FOUND: 'deviationRegistryTargetMissing',
  HSE_ATTRIBUTION_TARGET_CHANGED: 'deviationRegistryTargetChanged',
  HSE_ATTRIBUTION_AMBIGUOUS: 'hseAttributionAmbiguous', HSE_ATTRIBUTION_SUPERSEDED: 'taskAssignmentSuperseded',
};
const workforceErrorKeys = {
  WORKFORCE_FORBIDDEN: 'forbidden', WORKFORCE_SITE_NOT_FOUND: 'assetSiteNotFound',
  RECONCILIATION_NOT_FOUND: 'toolBatchNotFound', RECONCILIATION_SOURCE_NOT_FOUND: 'workforceEmployeeNotFound',
  RECONCILIATION_STALE: 'deviationRegistryStale', RECONCILIATION_DISABLED: 'taskAssignmentDisabled',
  RECONCILIATION_DECISION_CONFLICT: 'toolBatchDecisionConflict', RECONCILIATION_NOT_APPLIED: 'toolBatchNotApplied',
  WORKFORCE_PERSON_NOT_FOUND: 'deviationRegistryTargetMissing',
  WORKFORCE_PERSON_CHANGED: 'deviationRegistryTargetChanged',
  WORKFORCE_PERSON_AMBIGUOUS: 'hseAttributionAmbiguous', WORKFORCE_PERSON_SUPERSEDED: 'taskAssignmentSuperseded',
};
const reconciliations = {
  tools: { batch: toolCompanyReconciliation },
  tasks: { batch: taskAssignmentReconciliation, search: searchTaskAssignmentTargets, errors: taskReconciliationErrorKeys },
  deviations: { batch: deviationRegistryReconciliation, search: searchDeviationRegistryTargets, errors: deviationRegistryErrorKeys },
  hse_inspections: { batch: hseInspectionAttribution, errors: hseAttributionErrorKeys },
  workforce: { batch: workforcePersonReconciliation, errors: workforceErrorKeys },
};
const reconciliationHttpErrorKeys = {
  ...toolReconciliationErrorKeys,
  AUTH_REQUIRED: 'authRequired', UNAUTHENTICATED: 'authRequired', PASSWORD_CHANGE_REQUIRED: 'passwordChangeNotice',
  FORBIDDEN: 'forbidden', TOOL_FORBIDDEN: 'forbidden', MODULE_FORBIDDEN: 'moduleUnavailable',
  TOOL_NOT_FOUND: 'toolNotFound', TOOL_INVALID: 'toolInvalid',
  INVALID_JSON: 'invalidData', VALIDATION_ERROR: 'invalidData', RATE_LIMITED: 'rateLimited',
};
const rateLimitExempt = new Set(['/api/auth/login', '/api/auth/forgot', '/api/auth/password', activatePath, activateContextPath, invitationsPath]);
// Cookie-authenticated auth writes covered by the same-origin guard: the POST
// routes in this set plus DELETE of an own-session revoke (matched below).
// Reads, public forms and the rest of the API keep their existing checks.
const sameOriginAuthWrites = new Set([
  '/api/auth/login', '/api/auth/logout', '/api/auth/password', '/api/auth/reauthenticate',
  '/api/privacy/notice/ack', '/api/privacy/consent',
]);
const accountSessionPath = /^\/api\/auth\/sessions\/([^/]+)$/;
// Identity and notice routes that remain reachable while a privacy notice
// re-acknowledgement (or separate consent) is pending. Everything else waits
// behind the gate before any domain data is touched.
const noticeGateExempt = (path, method) =>
  (path === '/api/auth/me' && method === 'GET') ||
  (path === '/api/auth/me/preferences' && method === 'PATCH') ||
  (path === '/api/auth/password' && method === 'POST') ||
  (path === '/api/auth/logout' && method === 'POST') ||
  (path === '/api/auth/reauthenticate' && method === 'POST') ||
  (path === '/api/privacy/notice' && method === 'GET') ||
  (path === '/api/privacy/notice/ack' && method === 'POST') ||
  (path === '/api/privacy/consent' && method === 'POST');
const authBypassExcluded = new Set([
  '/api/auth/login', '/api/auth/logout', '/api/auth/forgot',
  '/api/auth/password', '/api/auth/me', '/api/auth/me/preferences', '/api/health', RESET_PATH, activatePath, activateContextPath,
]);
const browserPolicy = [
  "default-src 'self'", "base-uri 'none'", "frame-ancestors 'none'", "object-src 'none'",
  "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "font-src 'self'", "connect-src 'self'", "worker-src 'self'", "manifest-src 'self'", "form-action 'self'",
].join('; ');

async function readJson(request, { includeHash = false, maxBytes = 65536 } = {}) {
  const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new RepositoryError(400, 'Content-Type must be application/json.', 'INVALID_JSON');
  }
  const decoder = new StringDecoder('utf8');
  const hash = createHash('sha256');
  let body = '';
  let size = 0;
  // Reject oversized input without accumulating the remainder in memory.
  let oversized = false;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) { oversized = true; body = ''; }
    if (!oversized) {
      hash.update(chunk);
      body += decoder.write(chunk);
    }
  }
  if (!oversized) body += decoder.end();
  if (oversized) throw new RepositoryError(maxBytes === 65536 ? 400 : 413, 'JSON body exceeds the size limit.', 'INVALID_JSON');
  let input;
  try {
    input = JSON.parse(body);
  } catch {
    throw new RepositoryError(400, 'Malformed JSON body.', 'INVALID_JSON');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RepositoryError(400, 'Expected a JSON object.', 'INVALID_JSON');
  }
  return includeHash ? { input, requestHash: hash.digest('hex') } : input;
}

async function readLoginJson(db, request, context, method, limiter) {
  try {
    limiter?.attempt(context.ip);
    return await readJson(request);
  } catch (error) {
    const reason = { INVALID_JSON: 'invalid_request', RATE_LIMITED: 'rate_limited' }[error.code];
    if (reason) {
      const key = reason === 'rate_limited'
        ? `rate_limited:${error.auditKey ?? `ip:${context.ip}`}`
        : `invalid_request:ip:${context.ip}`;
      if (!limiter?.claimAudit || limiter.claimAudit(key)) {
        await recordLoginFailure(db, reason, { ...context, method });
      }
    }
    throw error;
  }
}

async function readForm(request, maxBytes = 4096) {
  const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/x-www-form-urlencoded') {
    throw new RepositoryError(400, 'Content-Type must be application/x-www-form-urlencoded.', 'INVALID_FORM');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= maxBytes) chunks.push(chunk);
    else chunks.length = 0;
  }
  if (size > maxBytes) throw new RepositoryError(400, `Form body exceeds ${maxBytes} bytes.`, 'INVALID_FORM');
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function html(response, status, message, review) {
  response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(decisionPage(message, review));
}

function serveActivationPage(response, status, page) {
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${activationScriptHash}'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  });
  response.end(activationPage(page));
}

export function resolvePublicUrl(value) {
  // No default: a public origin is configuration, not a guess. Callers that
  // need it fail closed when it is absent (see requirePublicUrl in signup.mjs).
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
    return { url: null, state: 'missing' };
  }
  if (typeof value !== 'string') return { url: null, state: 'invalid' };
  const url = value.trim();
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      return { url: null, state: 'invalid' };
    }
  } catch {
    return { url: null, state: 'invalid' };
  }
  return { url, state: 'configured' };
}

function isPublicOrigin(request, publicOrigin, production) {
  const host = request.headers.host;
  // A missing Host header cannot establish a mismatch (notably for HTTP/1.0 and listener fixtures).
  if (typeof host !== 'string' || !host.trim()) return true;
  try {
    const protocol = isSecureRequest(request, { production }) ? 'https:' : 'http:';
    return new URL(`${protocol}//${host}`).origin === publicOrigin;
  } catch {
    return false;
  }
}

// Cookie-authenticated auth writes must come from this installation. A browser
// declares where it comes from in `Sec-Fetch-Site` and `Origin`; a value that
// disagrees with the configured public origin is refused before anything is
// read or written. Clients that send neither header (API scripts,
// server-to-server calls, existing fixtures) keep working unchanged.
function assertSameOriginAuthWrite(request, publicOrigin) {
  const forbidden = () => new RepositoryError(403, 'Cookie-authenticated writes must come from the same origin.', 'FORBIDDEN');
  const fetchSite = request.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string' && fetchSite.trim() && fetchSite !== 'same-origin') throw forbidden();
  const origin = request.headers.origin;
  // No Origin header at all means no browser context to validate.
  if (origin === undefined) return;
  // An installation without a public origin cannot approve any browser origin.
  if (publicOrigin === null || origin !== publicOrigin) throw forbidden();
}

// The caller owns the connection and closes it after the HTTP server stops.
// The task and diary lists historically read `siteId`; every other list reads
// `site_id`. Accept both and refuse unknown parameters, so a mistyped filter is
// an error instead of a silently ignored one.
function siteFromQuery(url, allowed) {
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key)) throw new RepositoryError(400, `Unknown query parameter: ${key}.`, 'VALIDATION_ERROR');
  }
  return url.searchParams.get('site_id') ?? url.searchParams.get('siteId');
}

function createAuthRequestLimiter({ ipMax = 50, now = Date.now } = {}) {
  const windowMs = 15 * 60 * 1000;
  const byIp = createRateLimiter({ max: ipMax, windowMs, now });
  const byAccount = createRateLimiter({ max: 10, windowMs, now });
  const audits = new Map();
  let lastAuditSweep;
  function check({ allowed, retryAfter }) {
    if (allowed) return;
    const error = new RepositoryError(429, 'Too many login attempts.', 'RATE_LIMITED');
    error.retryAfter = retryAfter;
    throw error;
  }
  return {
    attemptAccount(key) { check(byAccount.attempt(key)); },
    attempt(ip, key) {
      check(byIp.attempt(ip));
      if (key) check(byAccount.attempt(key));
    },
    claimAudit(key) {
      const at = now();
      if (lastAuditSweep === undefined || at - lastAuditSweep >= windowMs) {
        const cutoff = at - windowMs;
        for (const [entry, last] of audits) {
          if (last <= cutoff) audits.delete(entry);
        }
        lastAuditSweep = at;
      }
      const last = audits.get(key);
      if (last !== undefined && at - last < windowMs) return false;
      audits.set(key, at);
      return true;
    },
  };
}

export function createServer(db, { limiter = createLoginLimiter(), production = process.env.NODE_ENV === 'production',
  authBypassUser = process.env.AUTH_BYPASS_USER || '',
  allowAuthBypass = process.env.ALLOW_AUTH_BYPASS === '1',
  privacyConfig = loadPrivacyConfig(),
  trustedProxyIps = process.env.TRUSTED_PROXY_IPS || '',
  mailer = sendMail, ownerEmail = process.env.OWNER_EMAIL,
  publicUrl = process.env.PUBLIC_URL,
  forgotLimiter = createAuthRequestLimiter(), passwordLimiter = createAuthRequestLimiter(),
  userLimiter = createRateLimiter({ max: Number(process.env.RATE_LIMIT_USER_PER_MIN ?? 600) }),
  anonLimiter = createRateLimiter({ max: Number(process.env.RATE_LIMIT_ANON_PER_MIN ?? 60) }),
  storage = new S3Storage(),
  reporting = reportingOverview,
  reportingGlobalOwnerIds = process.env.REPORTING_GLOBAL_OWNER_IDS || '',
  demoSandbox = isDemoSandbox(),
  assistant = {},
  webauthn = {},
  // Development only: serve the browser client from the same origin as the API.
  staticDir = process.env.SERVE_APP === '1' ? new URL('../app/', import.meta.url).pathname : null,
} = {}) {
  const resolvedPublicUrl = resolvePublicUrl(publicUrl);
  if (resolvedPublicUrl.state === 'invalid') {
    throw new TypeError('PUBLIC_URL must be an HTTPS origin without a path, query or fragment.');
  }
  if (resolvedPublicUrl.state === 'missing' && production) {
    console.error('PUBLIC_URL is not configured; invitation, access-request, password-reset and mail links are disabled and fail closed.');
  }
  publicUrl = resolvedPublicUrl.url;
  // A missing PUBLIC_URL is accepted so login and sessions keep working; every
  // flow that needs an absolute public link checks publicUrl and fails closed.
  const publicOrigin = publicUrl === null ? null : new URL(publicUrl).origin;
  assertAuthBypassAllowed(authBypassUser, production, allowAuthBypass);
  // One authorization gate per process: the disclosure, the approved notice and the
  // resolved assistant runtime (endpoint origin, model, provider routing) fold into a
  // fingerprint shared by the enable endpoint, the authorization read and every chat
  // request, so all three always evaluate the same configuration.
  const assistantGovernance = governanceFromEnv({
    privacyConfig,
    runtime: {
      baseUrl: assistantProviderConfig({ apiKey: assistant.apiKey, baseUrl: assistant.baseUrl }).baseUrl,
      model: assistant.model !== undefined ? assistant.model : DEFAULT_MODEL,
      provider: Object.hasOwn(assistant, 'provider') ? assistant.provider : DEFAULT_PROVIDER,
    },
  });
  const clientIp = createClientIpResolver(trustedProxyIps);
  const passkeys = createWebAuthn(db, webauthn);
  const passkeyLimiter = createAuthRequestLimiter();
  const resetLimiter = createAuthRequestLimiter();
  const passkeyVerifyLimiter = createAuthRequestLimiter({ ipMax: 10 });
  const inviteLimiter = createAuthRequestLimiter({ ipMax: 10 });
  const invitePageLimiter = createAuthRequestLimiter({ ipMax: 10 });
  const activateLimiter = createAuthRequestLimiter({ ipMax: 10 });
  const revokeLimiter = createAuthRequestLimiter({ ipMax: 10 });
  const serveStatic = staticDir ? createStaticHandler(staticDir) : null;
  const authBypassEmail = authBypassUser.trim().toLowerCase();
  const globalReportingOwners = new Set(reportingGlobalOwnerIds.split(',').map(id => id.trim().toLowerCase()));
  let authBypassCount = 0, lastAuthBypassLog = -Infinity;
  return createHttpServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', browserPolicy);
    if (isSecureRequest(request, { production })) response.setHeader('Strict-Transport-Security', 'max-age=31536000');
    response.setHeader('Vary', 'Origin');
    response.setHeader('Cache-Control', 'no-store');
    // CORS is granted only to the configured public origin. There is no legacy
    // special case: an absent or different origin receives no allow header.
    if (publicOrigin !== null && request.headers.origin === publicOrigin) {
      response.setHeader('Access-Control-Allow-Origin', request.headers.origin);
      response.setHeader('Access-Control-Allow-Credentials', 'true');
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key, Authorization, Cookie');
      response.setHeader('Access-Control-Expose-Headers', 'X-Total-Count, X-Limit, X-Offset, X-WBS-Scope, X-RateLimit-Remaining, Retry-After, X-Content-SHA256, Link');
    }
    if (request.method === 'OPTIONS') {
      let preflightPath = null;
      try { preflightPath = new URL(request.url, 'http://127.0.0.1').pathname; } catch { /* handled below */ }
      if (preflightPath === '/api/auth/request' || preflightPath === '/api/auth/request/decide') {
        return json(response, 403, { error: messages.en.accessRequestsClosed, code: 'ACCESS_REQUESTS_CLOSED' });
      }
      response.writeHead(204);
      response.end();
      return;
    }
    let url, path, reconciliationRoute, user = null;
    const errorBody = (error, code) => {
      const assetRoute = path === '/api/assets' || path?.startsWith('/api/assets/');
      if (!reconciliationRoute && !assetRoute) return { error, code };
      const language = ['it', 'en'].includes(user?.language) ? user.language : languageFromRequest(request, url);
      const key = assetRoute ? assetErrorKey(code)
        : reconciliations[reconciliationRoute[2]].errors?.[code] ?? reconciliationHttpErrorKeys[code] ?? 'apiError';
      return { error, code, message: messages[language][key] };
    };
    try {
      try {
        url = new URL(request.url, 'http://127.0.0.1');
      } catch {
        throw new RepositoryError(400, 'Invalid request URL.', 'VALIDATION_ERROR');
      }
      path = url.pathname;
      const registryRoute = registryPath.exec(path);
      reconciliationRoute = reconciliationPath.exec(path);
      const taskAssignmentDetail = /^\/api\/tasks\/[^/]+$/.test(path) && url.searchParams.get('include') === 'assignment_history';
      const deviationRegistryDetail = /^\/api\/deviations\/[^/]+$/.test(path) && url.searchParams.get('include') === 'registry_history';
      const method = request.method;
      // Invite-only policy: the legacy public access-request endpoints are closed
      // in code. Answer before authentication, rate limiting, body reading, any
      // database lookup, mail delivery or token consumption, regardless of
      // ACCESS_REQUESTS_OPEN, notice state or headers. No pending request may be
      // approved or rejected through HTTP.
      if (path === '/api/auth/request' || path === '/api/auth/request/decide') {
        if (path === '/api/auth/request/decide') {
          response.setHeader('Referrer-Policy', 'no-referrer');
          response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
          return html(response, 403, 'Invite-only access: the public form is closed. Accesso su invito personale: il modulo pubblico è chiuso. (ACCESS_REQUESTS_CLOSED)');
        }
        const language = languageFromRequest(request, url);
        return json(response, 403, { error: messages[language].accessRequestsClosed, code: 'ACCESS_REQUESTS_CLOSED' });
      }
      // Origin gate for cookie-authenticated auth writes: before the body is read,
      // before authentication and before any session or password mutation.
      if ((method === 'POST' && sameOriginAuthWrites.has(path))
          || (method === 'DELETE' && accountSessionPath.test(path))) {
        assertSameOriginAuthWrite(request, publicOrigin);
      }
      const ip = clientIp(request);
      if (path === '/api/notice-status' && method === 'GET') {
        response.setHeader('Cache-Control', 'no-store');
        return json(response, 200, noticeStatus(privacyConfig));
      }
      if (!path.startsWith('/api/') && privacyResponse(request, response, url, privacyConfig)) return;
      if (!path.startsWith('/api/') && conditionsResponse(request, response, url)) return;
      const authContext = { ip, userAgent: request.headers['user-agent'] || '' };
      const revoke = /^\/api\/admin\/invitations\/([^/]+)\/revoke$/.exec(path);
      if (path === ACTIVATION_PATH && method === 'GET') {
        // No approved notice means no onboarding: answer before the token is
        // read, so a valid invitation is neither validated nor consumed and the
        // password form is never shown. One read of the gate feeds both the
        // decision and the version the page displays and the acknowledgement
        // will be bound to.
        const notice = onboardingNotice(privacyConfig);
        if (!notice.approved) {
          return serveActivationPage(response, 503, {
            locale: languageFromRequest(request, url), code: 'PRIVACY_NOTICE_UNAVAILABLE',
          });
        }
        const token = url.searchParams.get('token');
        // A newly emailed link carries its bearer only in the fragment, which
        // never reaches this listener. Return a data-free handoff shell; its
        // script validates the token through the same-origin context POST.
        if (token === null) {
          return serveActivationPage(response, 200, { locale: 'en', fragment: true });
        }
        let locale;
        try {
          invitePageLimiter.attempt(ip);
          const invitation = await readInvitation(db, token);
          locale = invitation.locale;
          invitePageLimiter.attemptAccount(invitation.email);
          return serveActivationPage(response, 200, { locale, showForm: true, noticeVersion: notice.version });
        } catch (error) {
          if (!['INVITATION_UNAVAILABLE', 'RATE_LIMITED'].includes(error.code)) throw error;
          if (error.retryAfter) response.setHeader('Retry-After', String(error.retryAfter));
          const code = token && error.code === 'INVITATION_UNAVAILABLE' && publicOrigin !== null
            && !isPublicOrigin(request, publicOrigin, production) ? 'PUBLIC_URL_MISMATCH' : error.code;
          return serveActivationPage(response, error.status, { locale: error.locale ?? locale, code });
        }
      }
      if (serveStatic && !path.startsWith('/api/')) {
        if (await serveStatic(request, response, url)) return;
        // A client-side route (hash routing aside) still gets the shell.
        if (!extname(path) && await serveStatic(request, response, new URL('/', url))) return;
        json(response, 404, { error: 'Not found.', code: 'NOT_FOUND' });
        return;
      }
      let authError;
      if (path.startsWith('/api/')) {
        try { user = await authenticate(db, request.headers.cookie, authContext); }
        catch (error) {
          if (!(error instanceof RepositoryError) || error.status !== 401) throw error;
          if (authBypassEmail && !registryRoute && !reconciliationRoute && !taskAssignmentDetail && !deviationRegistryDetail
              && !authBypassExcluded.has(path) && path !== invitationsPath && !revoke) {
            user = await db.get(`SELECT id, email, name, password_change_required FROM users
              WHERE lower(email) = ? AND disabled_at IS NULL AND restricted_at IS NULL`, authBypassEmail);
            if (user) {
              authBypassCount++;
              const now = Date.now();
              // Count every bypass; log immediately, then at most once per minute per server.
              if (now - lastAuthBypassLog >= 60000) {
                lastAuthBypassLog = now;
                console.warn(JSON.stringify({ event: 'AUTH_BYPASS', authentication: 'bypassed',
                  method, path, count: authBypassCount }));
              }
            }
          }
          // Public routes retain anonymous access; protected routes rethrow below.
          if (!user) authError = error;
        }
        if (!rateLimitExempt.has(path) && !revoke) {
          const result = user ? userLimiter.attempt(`user:${user.id}`)
            : anonLimiter.attempt(`ip:${ip}`);
          response.setHeader('X-RateLimit-Remaining', String(result.remaining));
          if (!result.allowed) {
            response.setHeader('X-RateLimit-Remaining', '0');
            response.setHeader('Retry-After', String(Math.max(1, Math.ceil(result.retryAfter))));
            return json(response, 429, errorBody('Too many requests.', 'RATE_LIMITED'));
          }
        }
      }
      if (path === RESET_PATH && ['GET', 'POST'].includes(method)) {
        response.setHeader('Referrer-Policy', 'no-referrer');
        response.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${resetScriptHash}'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`);
        const form = method === 'POST' ? await readForm(request, 20000) : url.searchParams;
        const token = form.get('token'), language = form.get('lang');
        let status = 200, state = method === 'GET' ? 'ready' : 'done';
        try {
          // No query token means the new fragment handoff. Validation remains a
          // read-only operation for legacy links and no GET ever consumes a reset.
          if (method === 'GET' && token !== null) await readPasswordReset(db, token);
          else if (method === 'POST') {
            resetLimiter.attempt(ip);
            await confirmPasswordReset(db, token, form.get('password'), form.get('confirmation'));
          }
        } catch (error) {
          state = ({ RESET_LINK_EXPIRED: 'expired', RESET_PASSWORD_INVALID: 'invalid', RATE_LIMITED: 'limited' })[error.code];
          if (!state) throw error;
          status = error.status;
          if (error.retryAfter) response.setHeader('Retry-After', String(error.retryAfter));
        }
        response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
        return response.end(resetPage(language, state));
      }
      if (path === '/api/auth/forgot' && method === 'POST') {
        const input = await readJson(request);
        const email = normalizeEmail(input.email);
        forgotLimiter.attempt(ip, email);
        mailer.assertConfigured?.();
        await forgotPassword(db, email, { mailer, publicUrl, language: input.language });
        return json(response, 202, { status: 'accepted' });
      }
      if (path === '/api/health' && method === 'GET') return json(response, 200, {
        status: 'ok', auth_bypass: Boolean(authBypassEmail),
      });
      if (path === '/api/auth/login' && method === 'POST') {
        const result = await loginFromJson(db, () => readJson(request), { ...authContext, limiter });
        response.setHeader('Set-Cookie', sessionCookie(result.token, { production, secure: isSecureRequest(request, { production }) }));
        return json(response, 200, { user: result.user });
      }
      if (path === activateContextPath && method === 'POST') {
        response.setHeader('Referrer-Policy', 'no-referrer');
        const notice = onboardingNotice(privacyConfig);
        if (!notice.approved) {
          const locale = languageFromRequest(request, url);
          return json(response, 503, {
            error: invitationMessage(locale, 'PRIVACY_NOTICE_UNAVAILABLE'), code: 'PRIVACY_NOTICE_UNAVAILABLE',
          });
        }
        let locale;
        try {
          invitePageLimiter.attempt(ip);
          // The fragment bearer is accepted in this bounded JSON body only; it
          // is neither returned nor used to disclose the applicant email.
          const input = await readJson(request, { maxBytes: 4096 });
          const invitation = await readInvitation(db, input?.token);
          locale = invitation.locale;
          invitePageLimiter.attemptAccount(invitation.email);
          return json(response, 200, activationContext(locale, notice.version));
        } catch (error) {
          if (!['INVITATION_UNAVAILABLE', 'RATE_LIMITED'].includes(error.code)) throw error;
          if (error.retryAfter) response.setHeader('Retry-After', String(error.retryAfter));
          locale = error.locale ?? locale ?? 'en';
          const code = error.code === 'INVITATION_UNAVAILABLE' && publicOrigin !== null
            && !isPublicOrigin(request, publicOrigin, production) ? 'PUBLIC_URL_MISMATCH' : error.code;
          return json(response, error.status, { error: invitationMessage(locale, code), code });
        }
      }
      if (path === activatePath && method === 'POST') {
        const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
        const isForm = contentType === 'application/x-www-form-urlencoded';
        let locale;
        try {
          activateLimiter.attempt(ip);
          // Onboarding requires an approved notice served over HTTPS. The check
          // runs before the body, the token and the invitation are read, so a
          // blocked activation consumes nothing and creates no account. The
          // accepted version is the one the page displays and the one recorded
          // with the acknowledgement.
          const notice = onboardingNotice(privacyConfig);
          if (!notice.approved) {
            locale = languageFromRequest(request, url);
            if (isForm) return serveActivationPage(response, 503, { locale, code: 'PRIVACY_NOTICE_UNAVAILABLE' });
            throw new RepositoryError(503, invitationMessage(locale, 'PRIVACY_NOTICE_UNAVAILABLE'), 'PRIVACY_NOTICE_UNAVAILABLE');
          }
          // Without a configured public origin activation is closed outright, for the form and
          // the JSON path alike: no public origin means no activation. A missing origin must
          // never be shadowed by a browser-supplied Sec-Fetch-Site header, nor skipped by a
          // JSON client that sends no origin at all. Nothing is read before this check.
          if (publicOrigin === null) {
            if (isForm) throw new RepositoryError(403, invitationMessage(locale, 'FORBIDDEN'), 'FORBIDDEN');
            throw new RepositoryError(503, 'Activation is unavailable: this installation has no public URL configured.',
              'PUBLIC_URL_MISSING');
          }
          if (isForm && (request.headers['sec-fetch-site']
            ? request.headers['sec-fetch-site'] !== 'same-origin'
            : request.headers.origin !== publicOrigin)) {
            throw new RepositoryError(403, invitationMessage(locale, 'FORBIDDEN'), 'FORBIDDEN');
          }
          const input = isForm ? Object.fromEntries(await readForm(request, 25000)) : await readJson(request);
          // The acknowledgement is bound to the version the invitation page
          // displayed. If the notice changed between the GET and this POST, the
          // person confirmed a text that is no longer current: refuse before the
          // token is read, so the invitation stays unused and a reload shows the
          // new version. A refusal is not an acknowledgement, so no event exists.
          const submittedVersion = isForm ? input?.notice_version : input?.noticeVersion;
          const noticeAcknowledged = isForm ? input?.notice_acknowledged === '1' : input?.noticeAcknowledged === true;
          if (noticeAcknowledged && submittedVersion !== notice.version) {
            const code = 'PRIVACY_NOTICE_CHANGED';
            // The token has not been read yet, so the invitation locale is still
            // unknown: answer in the language the request asked for.
            locale = locale ?? languageFromRequest(request, url);
            throw new RepositoryError(409, invitationMessage(locale, code), code);
          }
          const invitation = await readInvitation(db, input?.token);
          locale = invitation.locale;
          activateLimiter.attemptAccount(invitation.email);
          const result = await activateInvitation(db, invitation, input.password, isForm ? input.confirmation : input.password, {
            ...authContext,
            noticeAcknowledged,
            noticeVersion: submittedVersion,
          });
          response.setHeader('Set-Cookie', sessionCookie(result.token, { production, secure: isSecureRequest(request, { production }) }));
          if (!isForm) return json(response, 200, { user: result.user });
          response.writeHead(303, { Location: '/', 'Referrer-Policy': 'no-referrer' });
          return response.end();
        } catch (error) {
          locale = error.locale ?? locale;
          if (error.retryAfter) response.setHeader('Retry-After', String(error.retryAfter));
          if (isForm) {
            if (!(error instanceof RepositoryError)) console.error('Activation request failed.');
            return serveActivationPage(response, error.status ?? 500, { locale, code: error.code ?? 'INTERNAL_ERROR' });
          }
          if (error.code === 'RATE_LIMITED') error.message = invitationMessage(locale, error.code);
          throw error;
        }
      }
      if (path === '/api/auth/webauthn/login/options' && method === 'POST') {
        const input = await readJson(request);
        passkeyLimiter.attempt(ip, typeof input.email === 'string' ? input.email.trim().toLowerCase() : '');
        return json(response, 200, await passkeys.loginOptions(input));
      }
      if (path === '/api/auth/webauthn/login/verify' && method === 'POST') {
        const input = await readLoginJson(db, request, authContext, 'webauthn', passkeyVerifyLimiter);
        const result = await passkeys.loginVerify(input, authContext);
        response.setHeader('Set-Cookie', sessionCookie(result.token, { production, secure: isSecureRequest(request, { production }) }));
        return json(response, 200, { user: result.user, assurance: result.assurance });
      }
      if (user?.password_change_required && !(
        (path === '/api/auth/me' && method === 'GET') ||
        (path === '/api/auth/me/preferences' && method === 'PATCH') ||
        (['/api/auth/password', '/api/auth/logout'].includes(path) && method === 'POST') ||
        ((path === '/api/privacy/notice' && method === 'GET') || (path === '/api/privacy/notice/ack' && method === 'POST')
          || (path === '/api/privacy/consent' && method === 'POST'))
      )) throw new RepositoryError(403, 'Change your password to continue.', 'PASSWORD_CHANGE_REQUIRED');
      if (path.startsWith('/api/auth/webauthn/register/') || path === '/api/auth/credentials' || path.startsWith('/api/auth/credentials/')) {
        const sessionUser = await authenticate(db, request.headers.cookie, authContext);
        if (path === '/api/auth/webauthn/register/options' && method === 'POST') {
          await readJson(request);
          return json(response, 200, await passkeys.registrationOptions(sessionUser));
        }
        if (path === '/api/auth/webauthn/register/verify' && method === 'POST') {
          return json(response, 200, await passkeys.registrationVerify(sessionUser, await readJson(request), authContext));
        }
        if (path === '/api/auth/credentials' && method === 'GET') return json(response, 200, await passkeys.credentials(sessionUser));
        const credential = /^\/api\/auth\/credentials\/([^/]+)$/.exec(path);
        if (credential && ['PATCH', 'DELETE'].includes(method)) {
          return json(response, 200, await passkeys.manageCredential(sessionUser, credential[1], method === 'PATCH' ? await readJson(request) : null, authContext));
        }
      }
      if (authError) throw authError;
      if (path === '/api/privacy/notice' && method === 'GET') {
        response.setHeader('Cache-Control', 'no-store');
        return json(response, 200, await noticeStatusForUser(db, privacyConfig, user, { language: languageFromRequest(request, url) }));
      }
      if (path === '/api/privacy/notice/ack' && method === 'POST') {
        response.setHeader('Cache-Control', 'no-store');
        return json(response, 200, await acknowledgePrivacyNotice(db, privacyConfig, user, await readJson(request), authContext));
      }
      if (path === '/api/privacy/consent' && method === 'POST') {
        response.setHeader('Cache-Control', 'no-store');
        return json(response, 200, await decidePrivacyConsent(db, privacyConfig, user, await readJson(request), authContext));
      }
      if (path === '/api/auth/reauthenticate' && method === 'POST') {
        const token = createSessionToken();
        // A successful step-up rotates the session bearer: the cookie that carried
        // the request is invalid from here on, and the browser stores the fresh
        // one. The value written below is a local random bearer; the password
        // function only stores its hash.
        const result = await reauthenticate(db, user, await readJson(request), { ...authContext, limiter, token });
        response.setHeader('Set-Cookie', sessionCookie(token, { production, secure: isSecureRequest(request, { production }) }));
        return json(response, 200, result);
      }
      if (user && !noticeGateExempt(path, method)) {
        const pendingNotice = await privacyReackGate(db, privacyConfig, user);
        if (pendingNotice) throw new RepositoryError(pendingNotice.status, pendingNotice.message, pendingNotice.code);
      }
      if (method === 'POST' && (path === invitationsPath || revoke)) {
        if (!await canManageInvitations(db, user.id)) {
          throw new RepositoryError(403, 'Invitation management permission is required.', 'FORBIDDEN');
        }
        if (revoke) {
          revokeLimiter.attempt(ip);
          return json(response, 200, await revokeInvitation(db, revoke[1], user.id, revokeLimiter.attemptAccount));
        }
        inviteLimiter.attempt(ip);
        // No approved notice, no new invitation. The gate runs before the body is
        // read and before createInvitation, so no row and no mail are produced.
        if (!onboardingNotice(privacyConfig).approved) {
          return json(response, 503, {
            error: 'Invitations are unavailable: the privacy notice is not approved or not published at an HTTPS address.',
            code: 'PRIVACY_NOTICE_UNAVAILABLE',
          });
        }
        const input = await readJson(request);
        const email = normalizeEmail(input?.email);
        inviteLimiter.attemptAccount(email);
        const { locale, cantiere_id, role } = input;
        // A request_id links the new invitation to a ledger request and is
        // mandatory: an invitation is issued only from a request that is
        // approved for this email, inside its approval validity, and within
        // the site/role scope of the invitation being created. The check runs
        // before createInvitation, so a missing or rejected request leaves no
        // invitation row, no mail and no ledger state change.
        const requestId = input?.request_id;
        if (typeof requestId !== 'string' || !requestId.trim()) {
          throw new RepositoryError(409, 'An approved invitation request is required.', 'INVITATION_NOT_APPROVED');
        }
        await assertApprovedForIssue(db, requestId, email, {
          siteId: cantiere_id?.toLowerCase?.() ?? null,
          siteRole: role ?? null,
        });
        const { revoked_at, ...invitation } = await createInvitation(db, email, user.id, {
          mailer, publicUrl, locale, cantiere_id, role, demoSandbox, context: authContext,
        });
        // The invitation exists from here on, so the ledger association is
        // saved immediately: the delivery outcome (revoked, acceptance
        // unknown, failed) must not leave an issued invitation without its
        // request link. A failure here leaves the invitation in place: the
        // operator can retry the issue via the CLI.
        await issueInvitationRequest(db, requestId, { invitation_id: invitation.id }, user.id);
        if (revoked_at) return json(response, 409, { ...invitation, code: 'INVITATION_REVOKED', error: 'Invitation was revoked during delivery.' });
        if (invitation.acceptance_state === 'unknown') {
          return json(response, 502, { ...invitation, code: invitation.last_delivery_error, error: 'Invitation email acceptance could not be verified.' });
        }
        if (invitation.delivery_status === 'failed') {
          return json(response, 503, { ...invitation, code: invitation.last_delivery_error, error: 'Invitation email delivery failed.' });
        }
        return json(response, 201, invitation);
      }
      if (path === '/api/exceptions' && method === 'GET') {
        const siteId = siteFromQuery(url, EXCEPTION_QUERY_KEYS);
        const query = key => url.searchParams.has(key) ? url.searchParams.get(key) : null;
        return json(response, 200, await computeExceptions(db, user, {
          siteId,
          rule: query('rule'),
          urgency: query('urgency'),
          ncrDays: query('ncr_days'),
          wirDays: query('wir_days'),
          punchDays: query('punch_days'),
          correspondenceDays: query('correspondence_days'),
          commitmentsDays: query('commitments_days'),
          attendanceGraceMinutes: query('attendance_grace_minutes'),
          hseCertificationDays: query('hse_certification_days'),
          taskOverdueDays: query('task_overdue_days'),
          verificationStalledDays: query('verification_stalled_days'),
          limit: query('limit'),
          includeFuturePlanned: query('include_future_planned'),
        }));
      }
      if (path === '/api/reporting/overview' && method === 'GET') {
        const scopeIds = await reportingScopeIds(db, user, globalReportingOwners);
        return json(response, 200, await reporting({ scopeIds }));
      }
      if (path === '/api/views' && method === 'GET') {
        return json(response, 200, await listViews(db, {
          siteId: url.searchParams.get('site_id'), module: url.searchParams.get('module'),
        }, user));
      }
      if (path === '/api/views' && method === 'POST') {
        const input = await readJson(request);
        return json(response, 201, await createView(db, { siteId: input.site_id, module: input.module,
          name: input.name, shared: input.shared, payload: input.payload }, user));
      }
      const view = /^\/api\/views\/([^/]+)$/.exec(path);
      if (view && method === 'PATCH') {
        return json(response, 200, await updateView(db, view[1], await readJson(request), user));
      }
      if (view && method === 'DELETE') {
        return json(response, 200, await deleteView(db, view[1], user));
      }
      if (path === '/api/member-access' && method === 'GET') {
        return json(response, 200, await listModuleAccess(db, { siteId: url.searchParams.get('site_id') }, user));
      }
      if (path === '/api/member-access' && method === 'PUT') {
        const input = await readJson(request);
        return json(response, 200, await saveModuleAccess(db, {
          siteId: input.site_id, memberId: input.member_id, module: input.module, allowed: input.allowed,
        }, user));
      }
      if ((path === '/api/audit-events' || path === '/api/audit') && method === 'GET') {
        return await paginatedJson(response, url, db, listAuditEvents, countAuditEvents, {
          siteId: url.searchParams.get('site_id'), entityType: url.searchParams.get('entity_type'),
          entityId: url.searchParams.get('entity_id'),
        }, user);
      }
      if (path === '/api/tools' && method === 'GET') {
        return json(response, 200, await listTools(db, {
          siteId: url.searchParams.get('site_id'), company: url.searchParams.get('company'),
        }, user));
      }
      if (path === '/api/tools' && method === 'POST') {
        return json(response, 201, await createTool(db, await readJson(request), user));
      }
      const tool = /^\/api\/tools\/([^/]+)$/.exec(path);
      if (tool && method === 'PATCH') {
        return json(response, 200, await updateTool(db, tool[1], await readJson(request), user));
      }
      if (tool && method === 'DELETE') {
        return json(response, 200, await deleteTool(db, tool[1], user));
      }
      if (reconciliationRoute) {
        const [, siteId, module, resource, batchId, action] = reconciliationRoute;
        const { batch, search } = reconciliations[module];
        if (search && resource === 'candidates' && method === 'GET' && !batchId) {
          const criteria = { field: url.searchParams.get('field'), q: url.searchParams.get('q') };
          return json(response, 200, await search(db, siteId, criteria, user));
        }
        if (resource === 'batches' && method === 'GET' && !action) {
          const result = batchId ? await batch.read(db, siteId, batchId, user)
            : await batch.list(db, siteId, url.searchParams.get('recordId'), user);
          return json(response, 200, result);
        }
        if (method === 'POST') {
          if (resource === 'previews' && !batchId) {
            return json(response, 200, await batch.preview(db, siteId, await readJson(request), user));
          }
          if (resource === 'adoption' && !batchId) {
            return json(response, 200, await batch.activate(db, siteId, user));
          }
          if (resource === 'batches') {
            if (!batchId) return json(response, 200, await batch.decide(db, siteId, await readJson(request), user));
            if (action === 'apply') return json(response, 200, await batch.apply(db, siteId, batchId, user));
            if (action === 'rollback') return json(response, 200, await batch.rollback(db, siteId, batchId, await readJson(request), user));
          }
        }
      }
      if (path === '/api/certifications/expiring' && method === 'GET') {
        return json(response, 200, await expiringCertifications(db, {
          siteId: url.searchParams.get('site_id') ?? url.searchParams.get('siteId'),
        }, user));
      }
      if (path === '/api/certifications' && method === 'GET') {
        const siteId = url.searchParams.get('site_id') ?? url.searchParams.get('siteId');
        if (url.searchParams.get('summary') === '1') {
          return json(response, 200, await certificationSummary(db, { siteId, within: url.searchParams.get('within') }, user));
        }
        return json(response, 200, await listCertifications(db, {
          siteId, employeeId: url.searchParams.get('employee_id') ?? url.searchParams.get('employeeId'),
          status: url.searchParams.get('status'), category: url.searchParams.get('category'),
          within: url.searchParams.get('within'),
        }, user));
      }
      if (path === '/api/certifications' && method === 'POST') {
        return json(response, 201, await createCertification(db, await readJson(request), user));
      }
      const certification = /^\/api\/certifications\/([^/]+)$/.exec(path);
      if (certification && method === 'PATCH') {
        return json(response, 200, await updateCertification(db, certification[1], await readJson(request), user));
      }
      if (certification && method === 'DELETE') {
        return json(response, 200, await deleteCertification(db, certification[1], user));
      }
      if (path === '/api/hse/inspections' && method === 'POST') {
        const { status, body } = await createInspectionResponse(db, await readJson(request), user, request.headers['idempotency-key']);
        return json(response, status, body);
      }
      if (path === '/api/hse/inspections' && method === 'GET') {
        return json(response, 200, await listInspections(db, {
          siteId: url.searchParams.get('siteId'), assetId: url.searchParams.get('assetId'),
        }, user));
      }
      const hseInspectionStatus = /^\/api\/hse\/inspections\/([^/]+)\/status$/.exec(path);
      if (hseInspectionStatus && method === 'PATCH') {
        return json(response, 200, await transitionInspection(db, hseInspectionStatus[1], await readJson(request), user));
      }
      const hseInspectionHistory = /^\/api\/hse\/inspections\/([^/]+)\/history$/.exec(path);
      if (hseInspectionHistory && method === 'GET') {
        return json(response, 200, await getInspectionHistory(db, hseInspectionHistory[1], user));
      }
      const hseInspectionEvidence = /^\/api\/hse\/inspections\/([^/]+)\/evidence$/.exec(path);
      if (hseInspectionEvidence && method === 'PATCH') {
        return json(response, 200, await linkInspectionEvidence(db, hseInspectionEvidence[1], await readJson(request), user));
      }
      const hseInspection = /^\/api\/hse\/inspections\/([^/]+)$/.exec(path);
      if (hseInspection && method === 'GET') {
        return json(response, 200, await getInspection(db, hseInspection[1], user));
      }
      if (path === '/api/hse/findings' && method === 'POST') {
        const { input } = await readJson(request, { includeHash: true });
        const { status, body } = await createFindingResponse(db, input, user, request.headers['idempotency-key']);
        return json(response, status, body);
      }
      if (path === '/api/hse/findings' && method === 'GET') {
        return json(response, 200, await listFindings(db, {
          siteId: url.searchParams.get('siteId'), inspectionId: url.searchParams.get('inspectionId'),
        }, user));
      }
      const hseFindingStatus = /^\/api\/hse\/findings\/([^/]+)\/status$/.exec(path);
      if (hseFindingStatus && method === 'PATCH') {
        return json(response, 200, await transitionFinding(db, hseFindingStatus[1], await readJson(request), user));
      }
      const hseFindingHistory = /^\/api\/hse\/findings\/([^/]+)\/history$/.exec(path);
      if (hseFindingHistory && method === 'GET') {
        return json(response, 200, await getFindingHistory(db, hseFindingHistory[1], user));
      }
      const hseFinding = /^\/api\/hse\/findings\/([^/]+)$/.exec(path);
      if (hseFinding && method === 'GET') {
        return json(response, 200, await getFinding(db, hseFinding[1], user));
      }
      if (registryRoute) {
        const [, siteId, collection, id, action] = registryRoute;
        const master = ['people', 'companies', 'teams'].includes(collection);
        const snapshot = collection === 'authority-snapshots';
        if (method === 'GET' && (!action || (action === 'history' && !snapshot))) {
          const options = { ...readPagination(url), searchParams: url.searchParams, q: url.searchParams.get('q')?.trim(),
            includeArchived: url.searchParams.get('includeArchived') === '1' };
          return json(response, 200, await readRegistry(db, { siteId, collection, id, action }, options, user));
        }
        const patch = method === 'PATCH' && id && !action && master;
        const post = method === 'POST' && (!id || (action === 'archive' && master) ||
          (action === 'replace-lead' && collection === 'teams') ||
          (action === 'revoke' && !master && !snapshot) ||
          (action === 'close' && ['affiliations', 'company-roles', 'team-memberships'].includes(collection)));
        if (patch || post) {
          const { input, requestHash } = await readJson(request, { includeHash: true });
          const status = !id || action === 'replace-lead' ? 201 : 200;
          const result = await writeRegistry(db, { siteId, collection, id, action: action ?? (patch ? 'update' : 'create') },
            input, user, { key: request.headers['idempotency-key'], requestHash });
          return json(response, status, result);
        }
      }
      if ((path === '/api/places' || path === '/api/assets') && method === 'GET') {
        const options = { siteId: url.searchParams.get('siteId'),
          includeArchived: url.searchParams.get('includeArchived') === '1' };
        if (path === '/api/places') {
          const filters = Object.fromEntries(['q', 'parentId', 'status'].map(key => [key, url.searchParams.get(key)]));
          return json(response, 200, await listPlaces(db, { ...options, ...filters, wbsId: url.searchParams.get('wbs_id') }, user));
        }
        const filters = Object.fromEntries(['asOf', 'tag', 'serial', 'status', 'placeId'].map(key => [key, url.searchParams.get(key)]));
        return json(response, 200, await listAssets(db, { ...options, ...filters }, user));
      }
      if (path === '/api/places' && method === 'POST') {
        return json(response, 201, await createPlace(db, await readJson(request), user));
      }
      if (path === '/api/assets' && method === 'POST') {
        return json(response, 201, await createAsset(db, await readJson(request), user, request.headers['idempotency-key']));
      }
      const recordEvidence = /^\/api\/(places|assets)\/([^/]+)\/evidence$/.exec(path);
      if (recordEvidence && method === 'GET') {
        return json(response, 200, await listRecordEvidence(db, recordEvidence[1] === 'places' ? 'place' : 'asset', recordEvidence[2], user));
      }
      const placeWbs = /^\/api\/places\/([^/]+)\/wbs$/.exec(path);
      if (placeWbs && method === 'GET') {
        return json(response, 200, await listPlaceWbs(db, placeWbs[1], linkHistoryOptions(url), user));
      }
      const place = /^\/api\/places\/([^/]+)$/.exec(path);
      if (place && method === 'GET') {
        return json(response, 200, await getPlace(db, place[1], user));
      }
      if (place && method === 'PATCH') {
        return json(response, 200, await updatePlace(db, place[1], await readJson(request), user));
      }
      const placeHistory = /^\/api\/places\/([^/]+)\/history$/.exec(path);
      if (placeHistory && method === 'GET') {
        return json(response, 200, await listPlaceHistory(db, placeHistory[1], user));
      }
      const placeArchive = /^\/api\/places\/([^/]+)\/archive$/.exec(path);
      if (placeArchive && method === 'POST') {
        return json(response, 200, await archivePlace(db, placeArchive[1], await readJson(request), user));
      }
      const installedAsset = /^\/api\/assets\/([^/]+)$/.exec(path);
      if (installedAsset && method === 'GET') {
        return json(response, 200, await getAsset(db, installedAsset[1], user));
      }
      if (installedAsset && method === 'PATCH') {
        return json(response, 200, await updateAsset(db, installedAsset[1], await readJson(request), user, request.headers['idempotency-key']));
      }
      const assetHistory = /^\/api\/assets\/([^/]+)\/history$/.exec(path);
      if (assetHistory && method === 'GET') {
        return json(response, 200, await listAssetHistory(db, assetHistory[1], user));
      }
      const assetPositions = /^\/api\/assets\/([^/]+)\/positions$/.exec(path);
      if (assetPositions && method === 'GET') {
        return json(response, 200, await listAssetPositions(db, assetPositions[1], user));
      }
      const assetInstall = /^\/api\/assets\/([^/]+)\/install$/.exec(path);
      if (assetInstall && method === 'POST') {
        const result = await installAsset(db, assetInstall[1], await readJson(request), user, request.headers['idempotency-key']);
        return json(response, result.status, result.body);
      }
      const assetReplace = /^\/api\/assets\/([^/]+)\/replace$/.exec(path);
      if (assetReplace && method === 'POST') {
        const result = await replaceAsset(db, assetReplace[1], await readJson(request), user, request.headers['idempotency-key']);
        return json(response, result.status, result.body);
      }
      const assetTagProposal = /^\/api\/assets\/([^/]+)\/tag-transfer-proposal$/.exec(path);
      if (assetTagProposal && method === 'POST') {
        return json(response, 200, await proposeAssetTagTransfer(db, assetTagProposal[1], await readJson(request), user, request.headers['idempotency-key']));
      }
      const assetArchive = /^\/api\/assets\/([^/]+)\/archive$/.exec(path);
      if (assetArchive && method === 'POST') {
        return json(response, 200, await archiveAsset(db, assetArchive[1], await readJson(request), user, request.headers['idempotency-key']));
      }
      const assetMove = /^\/api\/assets\/([^/]+)\/move$/.exec(path);
      if (assetMove && method === 'POST') {
        return json(response, 201, await moveAsset(db, assetMove[1], await readJson(request), user, request.headers['idempotency-key']));
      }
      if (path === '/api/hse/assets' && method === 'GET') {
        return json(response, 200, await listHseAssets(db, { siteId: url.searchParams.get('siteId') }, user));
      }
      if (path === '/api/hse/assets' && method === 'POST') {
        return json(response, 201, await createHseAsset(db, await readJson(request), user));
      }
      const hseAsset = /^\/api\/hse\/assets\/([^/]+)$/.exec(path);
      if (hseAsset && method === 'PATCH') {
        return json(response, 200, await updateHseAsset(db, hseAsset[1], await readJson(request), user));
      }
      if (hseAsset && method === 'DELETE') {
        return json(response, 200, await deleteHseAsset(db, hseAsset[1], user));
      }
      if (path === '/api/hse/inspection-templates' && method === 'GET') {
        return json(response, 200, await listTemplatesForSite(db, url.searchParams.get('siteId'), user, { forInspection: true }));
      }
      if (path === '/api/hse/inspection-template-registry' && method === 'GET') {
        return json(response, 200, await listTemplatesForSite(db, url.searchParams.get('siteId'), user));
      }
      if (path === '/api/hse/inspection-template-registry' && method === 'POST') {
        return json(response, 201, await createTemplate(db, await readJson(request), user));
      }
      const templateVersion = /^\/api\/hse\/inspection-template-registry\/([^/]+)$/.exec(path);
      if (templateVersion && method === 'GET') {
        return json(response, 200, await getTemplate(db, templateVersion[1], url.searchParams.get('siteId'), user));
      }
      const templateAction = /^\/api\/hse\/inspection-template-registry\/([^/]+)\/(approve|retire)$/.exec(path);
      if (templateAction && method === 'POST') {
        const [, id, action] = templateAction;
        const approving = action === 'approve';
        const querySiteId = url.searchParams.get('siteId');
        const hasBody = request.headers['content-type'] || request.headers['transfer-encoding'] ||
          Number(request.headers['content-length']) > 0;
        const input = hasBody || querySiteId === null ? await readJson(request) : {};
        const { siteId = querySiteId, partialReferenceConfirmed, ...unknown } = input;
        if (Object.keys(unknown).length || (Object.hasOwn(input, 'partialReferenceConfirmed') &&
            (!approving || typeof partialReferenceConfirmed !== 'boolean')) ||
            (querySiteId !== null && typeof siteId === 'string' && querySiteId.toLowerCase() !== siteId.toLowerCase())) {
          throw new RepositoryError(400, 'Invalid template status change request.', 'VALIDATION_ERROR');
        }
        const result = approving
          ? await approveTemplate(db, id, siteId, user, { partialReferenceConfirmed })
          : await retireTemplate(db, id, siteId, user);
        return json(response, 200, result);
      }
      if (path === '/api/hse-events' && method === 'GET') {
        const siteId = url.searchParams.get('site_id') ?? url.searchParams.get('siteId');
        if (url.searchParams.get('summary') === '1') {
          return json(response, 200, await hseSummary(db, { siteId }, user));
        }
        return json(response, 200, await listHseEvents(db, {
          siteId, type: url.searchParams.get('type'), severity: url.searchParams.get('severity'),
          from: url.searchParams.get('from'), to: url.searchParams.get('to'),
        }, user));
      }
      if (path === '/api/hse-events' && method === 'POST') {
        return json(response, 201, await createHseEvent(db, await readJson(request), user));
      }
      const hseEvent = /^\/api\/hse-events\/([^/]+)$/.exec(path);
      if (hseEvent && method === 'PATCH') {
        return json(response, 200, await updateHseEvent(db, hseEvent[1], await readJson(request), user));
      }
      if (hseEvent && method === 'DELETE') {
        return json(response, 200, await deleteHseEvent(db, hseEvent[1], user));
      }
      if (path === '/api/dashboard/layout' && method === 'GET') {
        return json(response, 200, await getDashboardLayout(db, { siteId: url.searchParams.get('site_id'), user }));
      }
      if (path === '/api/dashboard/layout' && method === 'PUT') {
        const input = await readJson(request);
        return json(response, 200, await saveDashboardLayout(db, { siteId: input.site_id, widgets: input.widgets, user }));
      }
      if (path === '/api/dashboard/layout' && method === 'DELETE') {
        return json(response, 200, await deleteDashboardLayout(db, { siteId: url.searchParams.get('site_id'), user }));
      }
      if (path === '/api/dashboard' && method === 'GET') {
        return json(response, 200, await dashboard(db, { siteId: url.searchParams.get('site_id'), user }));
      }
      if (path === '/api/report' && method === 'GET') {
        return json(response, 200, await report(db, { siteId: url.searchParams.get('site_id'), user }));
      }
      if (path === '/api/progress/curve' && method === 'GET') {
        return json(response, 200, await progressCurve(db, { siteId: url.searchParams.get('site_id'), user,
          from: url.searchParams.get('from'), to: url.searchParams.get('to') }));
      }
      // Address search is a POST so the typed address never lands in an access log
      // or proxy URL. One request per explicit search: no autocomplete.
      if (path === '/api/location/search' && method === 'POST') {
        const input = await readJson(request);
        const query = typeof input?.q === 'string' ? input.q : '';
        return json(response, 200, { results: await searchPlaces(query) });
      }
      if (path === '/api/assistant/usage' && method === 'GET') {
        return json(response, 200, await getAssistantUsage(db, { siteId: siteFromQuery(url, ['site_id']), user }));
      }
      if (path === '/api/assistant/chat' && method === 'POST') {
        const input = await readJson(request);
        const siteId = input.site_id;
        if (!siteId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(siteId)) {
          throw new RepositoryError(400, 'site_id must be a UUID.', 'VALIDATION_ERROR');
        }
        return json(response, 200, await assistantChat(db, { siteId: siteId.toLowerCase(), user,
          messages: input.messages, view: input.view, language: input.language },
        { ...assistant, privacyConfig, governance: assistantGovernance }));
      }
      if (path === '/api/import-mappings' && method === 'GET') {
        return json(response, 200, await listImportMappings(db, url.searchParams.get('site_id'), user));
      }
      if (path === '/api/import-mappings' && method === 'PUT') {
        return json(response, 200, await saveImportMapping(db, await readJson(request), user));
      }
      const importMapping = /^\/api\/import-mappings\/([^/]+)$/.exec(path);
      if (importMapping && method === 'DELETE') {
        return json(response, 200, await deleteImportMapping(db, url.searchParams.get('site_id'), importMapping[1], user));
      }
      // Generic public contract: authentication only; no site data or module scope.
      if (path === '/api/import/template' && method === 'GET') {
        const family = url.searchParams.get('family'), buffer = importTemplate(family);
        response.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="SiteAssistant-${family}-modello.xlsx"`,
          'Cache-Control': 'private, no-store',
        });
        return response.end(buffer);
      }
      if (['/api/import/preview', '/api/import/apply'].includes(path) && method === 'POST') {
        const input = await readJson(request, { maxBytes: 4 * Math.ceil(MAX_IMPORT_BYTES / 3) + 65536 });
        return json(response, 200, await importRequest(db, input, user, { apply: path === '/api/import/apply' }));
      }
      if (path === '/api/auth/sessions' && method === 'GET') {
        response.setHeader('Cache-Control', 'no-store');
        return json(response, 200, await listAccountSessions(db, user));
      }
      const accountSession = accountSessionPath.exec(path);
      if (accountSession && method === 'DELETE') {
        response.setHeader('Cache-Control', 'no-store');
        return json(response, 200, await revokeAccountSession(db, user, accountSession[1], authContext));
      }
      if (path === '/api/auth/password' && method === 'POST') {
        passwordLimiter.attempt(ip, user.id);
        const token = createSessionToken();
        // The session bearer rotates with the password: the browser replaces the
        // cookie it sent, and that old value is already invalid on the server.
        // The value written here is a fresh local random bearer; the password
        // function receives it and only stores its hash.
        await changePassword(db, user, await readJson(request), { token });
        response.setHeader('Set-Cookie', sessionCookie(token, { production, secure: isSecureRequest(request, { production }) }));
        return json(response, 200, { status: 'ok' });
      }
      if (path === '/api/auth/me/preferences' && method === 'PATCH') {
        const { language } = await readJson(request);
        return json(response, 200, { user: await updateLanguage(db, user.id, language) });
      }
      if (path === '/api/auth/me' && method === 'GET') {
        return json(response, 200, { user: publicUser(user), roles: await memberships(db, user.id),
          modules: await ownModuleAccess(db, user), password_change_required: Boolean(user.password_change_required) });
      }
      if (path === '/api/auth/logout' && method === 'POST') {
        await logout(db, user, authContext);
        response.setHeader('Set-Cookie', sessionCookie('', { production, secure: isSecureRequest(request, { production }), clear: true }));
        return json(response, 200, { status: 'ok' });
      }
      if (['/api/employees', '/api/work-days'].includes(path) && method === 'GET') {
        const siteId = url.searchParams.get('site_id');
        const result = path === '/api/employees' ? await listEmployees(db, { siteId }, user)
          : await listWorkDays(db, { siteId, employee_id: url.searchParams.get('employee_id'),
            from: url.searchParams.get('from'), to: url.searchParams.get('to') }, user);
        return json(response, 200, result);
      }
      if (path === '/api/workforce/review' && method === 'GET') {
        return json(response, 200, await listWorkforceLedger(db, {
          siteId: url.searchParams.get('site_id'),
        }, user));
      }
      if (path === '/api/workforce/summary' && method === 'GET') {
        return json(response, 200, await workforceSummary(db, {
          siteId: url.searchParams.get('site_id'), groupBy: url.searchParams.get('group_by'),
          from: url.searchParams.get('from'), to: url.searchParams.get('to'),
        }, user));
      }
      if (path === '/api/workforce/presence' && method === 'GET') {
        return json(response, 200, await workforcePresence(db, {
          siteId: url.searchParams.get('site_id'), date: url.searchParams.get('date'),
        }, user));
      }
      if (path === '/api/employees/import' && method === 'POST') {
        const input = await readJson(request);
        return json(response, 200, await importEmployees(db, input.site_id, user));
      }
      const employee = /^\/api\/employees\/([^/]+)$/.exec(path);
      if (employee && method === 'GET') {
        return json(response, 200, await getEmployee(db, employee[1], user));
      }
      if (path === '/api/wbs' && method === 'GET') {
        const siteId = referenceUuid(url.searchParams.get('site_id'), 'site_id');
        await requireRole(db, siteId, user);
        await requireModule(db, siteId, user, 'wbs');
        const filter = url.searchParams.get('place_id');
        const placeId = filter === null ? null : referenceUuid(filter, 'place_id');
        if (placeId !== null) await activePlace(db, placeId, siteId, user, { includeArchived: true });
        return json(response, 200, await listWbs(db, { siteId, flat: url.searchParams.get('flat'), placeId }));
      }
      if (path === '/api/wbs' && method === 'POST') return json(response, 201, await createWbs(db, await readJson(request), user));
      if (path === '/api/wbs/import' && method === 'POST') {
        const input = await readJson(request);
        return json(response, 200, await importWbs(db, input.site_id, user));
      }
      const wbsPlaces = /^\/api\/wbs\/([^/]+)\/places$/.exec(path);
      if (wbsPlaces && method === 'GET') {
        return json(response, 200, await listWbsPlaces(db, wbsPlaces[1], linkHistoryOptions(url), user));
      }
      if (wbsPlaces && method === 'POST') {
        const { status, body } = await linkWbsPlace(db, wbsPlaces[1], await readJson(request), user, request.headers['idempotency-key']);
        return json(response, status, body);
      }
      const unlinkWbs = /^\/api\/wbs\/([^/]+)\/places\/([^/]+)\/unlink$/.exec(path);
      if (unlinkWbs && method === 'POST') {
        const { status, body } = await unlinkWbsPlace(db, unlinkWbs[1], unlinkWbs[2], await readJson(request), user, request.headers['idempotency-key']);
        return json(response, status, body);
      }
      const wbs = /^\/api\/wbs\/([^/]+)$/.exec(path);
      if (wbs && method === 'PATCH') return json(response, 200, await updateWbs(db, wbs[1], await readJson(request), user));
      if (wbs && method === 'DELETE') return json(response, 200, await updateWbs(db, wbs[1], { archived: true }, user));
      if (wbs && method === 'GET') {
        const node = await getWbs(db, wbs[1]);
        await requireRole(db, node.site_id, user);
        await requireModule(db, node.site_id, user, 'wbs');
        return json(response, 200, node);
      }
      const schedule = /^\/api\/sites\/([^/]+)\/schedule$/.exec(path);
      if (schedule && method === 'GET') {
        return json(response, 200, await scheduleOverview(db, schedule[1], user));
      }
      const kpiCollection = /^\/api\/sites\/([^/]+)\/kpis$/.exec(path);
      if (kpiCollection && method === 'GET') {
        return json(response, 200, await listKpiDefinitions(db, { siteId: kpiCollection[1] }, user));
      }
      if (kpiCollection && method === 'POST') {
        return json(response, 201, await createKpiDefinition(db, { ...(await readJson(request)), site_id: kpiCollection[1] }, user));
      }
      const kpiCode = /^\/api\/sites\/([^/]+)\/kpis\/([^/]+)(?:\/(compute))?$/.exec(path);
      if (kpiCode && !kpiCode[3] && method === 'GET') {
        return json(response, 200, await getKpiDefinition(db, { siteId: kpiCode[1], code: decodeURIComponent(kpiCode[2]) }, user));
      }
      if (kpiCode && kpiCode[3] === 'compute' && method === 'POST') {
        const body = await readJson(request);
        return json(response, 200, await computeKpi(db, {
          siteId: kpiCode[1], code: decodeURIComponent(kpiCode[2]), itemIds: body?.itemIds ?? body?.item_ids,
        }, user));
      }
      const clientMessages = /^\/api\/sites\/([^/]+)\/client-messages$/.exec(path);
      if (clientMessages && method === 'GET') {
        return json(response, 200, await listClientMessages(db, { siteId: clientMessages[1] }, user));
      }
      if (clientMessages && method === 'POST') {
        const input = await readJson(request);
        assertBodySite(input, clientMessages[1]);
        return json(response, 201, await createClientMessage(db, { ...input, site_id: clientMessages[1] }, user));
      }
      const clientMessageAttachment = /^\/api\/sites\/([^/]+)\/client-messages\/([^/]+)\/attachment$/.exec(path);
      if (clientMessageAttachment) {
        const [, siteId, messageId] = clientMessageAttachment;
        if (method === 'POST') {
          const input = await readJson(request, { maxBytes: 4 * Math.ceil(MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES / 3) + 65536 });
          assertBodySite(input, siteId);
          return json(response, 201, await createClientMessageAttachment(db,
            { ...input, site_id: siteId, message_id: messageId }, user, storage, request.headers['idempotency-key']));
        }
        if (method === 'GET') {
          const file = await getClientMessageAttachment(db, siteId, messageId, user, storage);
          await sendAttachmentFile(db, response, file, user);
          return;
        }
        if (method === 'DELETE') {
          await deleteClientMessageAttachment(db, siteId, messageId, user, storage);
          response.writeHead(204);
          response.end();
          return;
        }
      }
      const clientMessage = /^\/api\/sites\/([^/]+)\/client-messages\/([^/]+)(?:\/(transition|send|retry|close-stuck|events|deliveries))?$/.exec(path);
      if (clientMessage) {
        const [, siteId, id, action] = clientMessage;
        if (!action && method === 'GET') {
          return json(response, 200, await getClientMessage(db, id, user));
        }
        if (!action && method === 'PATCH') {
          const input = await readJson(request);
          assertBodySite(input, siteId);
          return json(response, 200, await updateClientMessage(db, id, input, user));
        }
        if (!action && method === 'DELETE') {
          return json(response, 200, await deleteClientMessage(db, id, user, storage));
        }
        if (action === 'transition' && method === 'POST') {
          return json(response, 200, await transitionClientMessage(db, id, await readJson(request), user));
        }
        if (action === 'send' && method === 'POST') {
          // The version is optional: a client that sends without a body is
          // sending the approved revision it read, not an empty request.
          const hasBody = request.headers['content-type'] || request.headers['transfer-encoding'] ||
            Number(request.headers['content-length']) > 0;
          const input = hasBody ? await readJson(request) : {};
          return json(response, 200, await sendClientMessage(db, id, {
            mailer, version: input?.version, siteId,
          }, user));
        }
        if (action === 'retry' && method === 'POST') {
          // A retry names the revision it reviewed, like a send. The path owns
          // the site: a body that disagrees is a broken request, not a move.
          const hasBody = request.headers['content-type'] || request.headers['transfer-encoding'] ||
            Number(request.headers['content-length']) > 0;
          const input = hasBody ? await readJson(request) : {};
          assertBodySite(input, siteId);
          return json(response, 200, await retryClientMessage(db, id, {
            mailer, version: input?.version, siteId,
          }, user));
        }
        if (action === 'close-stuck' && method === 'POST') {
          const hasBody = request.headers['content-type'] || request.headers['transfer-encoding'] ||
            Number(request.headers['content-length']) > 0;
          const input = hasBody ? await readJson(request) : {};
          assertBodySite(input, siteId);
          return json(response, 200, await closeStuckClientMessage(db, id, { siteId }, user));
        }
        if (action === 'events' && method === 'GET') {
          return json(response, 200, await listClientMessageStateEvents(db, id, user));
        }
        if (action === 'deliveries' && method === 'GET') {
          return json(response, 200, await listClientMessageDeliveries(db, id, user));
        }
      }
      const clientMessageTemplates = /^\/api\/sites\/([^/]+)\/client-message-templates$/.exec(path);
      if (clientMessageTemplates && method === 'GET') {
        return json(response, 200, await listClientMessageTemplates(db, { siteId: clientMessageTemplates[1] }, user));
      }
      if (clientMessageTemplates && method === 'PUT') {
        const input = await readJson(request);
        assertBodySite(input, clientMessageTemplates[1]);
        return json(response, 200, await upsertClientMessageTemplate(db, {
          ...input, site_id: clientMessageTemplates[1],
        }, user));
      }
      // Correspondence: the specific sub-routes are matched before the generic
      // :id route, because a correspondence id and an attachment id are both
      // UUIDs and order is what decides.
      const correspondenceAttachment = /^\/api\/correspondence\/([^/]+)\/attachments\/([^/]+)$/.exec(path);
      if (correspondenceAttachment) {
        if (method === 'GET') {
          const file = await getCorrespondenceAttachment(db, correspondenceAttachment[1], correspondenceAttachment[2], user, storage);
          await sendAttachmentFile(db, response, file, user);
          return;
        }
        if (method === 'DELETE') {
          await deleteCorrespondenceAttachment(db, correspondenceAttachment[1], correspondenceAttachment[2], user, storage);
          response.writeHead(204);
          response.end();
          return;
        }
      }
      const correspondenceAttachmentUpload = /^\/api\/correspondence\/([^/]+)\/attachment$/.exec(path);
      if (correspondenceAttachmentUpload && method === 'POST') {
        const input = await readJson(request, { maxBytes: 4 * Math.ceil(MAX_CORRESPONDENCE_ATTACHMENT_BYTES / 3) + 65536 });
        return json(response, 201, await attachCorrespondenceFile(db, correspondenceAttachmentUpload[1], input, user,
          storage, request.headers['idempotency-key']));
      }
      const correspondenceEvents = /^\/api\/correspondence\/([^/]+)\/events$/.exec(path);
      if (correspondenceEvents && method === 'POST') {
        return json(response, 200, await recordCorrespondenceEvent(db, correspondenceEvents[1], await readJson(request), user));
      }
      const correspondenceItems = /^\/api\/correspondence\/([^/]+)\/transmittal-items$/.exec(path);
      if (correspondenceItems && method === 'POST') {
        return json(response, 200, await setTransmittalItems(db, correspondenceItems[1], await readJson(request), user));
      }
      if (path === '/api/correspondence' && method === 'GET') {
        const siteId = siteFromQuery(url, ['site_id', 'siteId', 'kind', 'status', 'due', 'limit', 'now',
          'due_soon_days', 'dueSoonDays']);
        if (!siteId) throw new RepositoryError(400, 'site_id is required.', 'VALIDATION_ERROR');
        return json(response, 200, await listCorrespondence(db, siteId, user, {
          kind: url.searchParams.get('kind') ?? undefined,
          status: url.searchParams.get('status') ?? undefined,
          due: url.searchParams.get('due') ?? undefined,
          limit: url.searchParams.get('limit'),
          now: url.searchParams.get('now') ?? undefined,
          dueSoonDays: url.searchParams.get('due_soon_days') ?? url.searchParams.get('dueSoonDays') ?? undefined,
        }));
      }
      if (path === '/api/correspondence' && method === 'POST') {
        return json(response, 201, await createCorrespondence(db, await readJson(request), user));
      }
      const correspondence = /^\/api\/correspondence\/([^/]+)$/.exec(path);
      if (correspondence && method === 'GET') {
        return json(response, 200, await getCorrespondence(db, correspondence[1], user));
      }
      if (correspondence && method === 'PATCH') {
        return json(response, 200, await updateCorrespondence(db, correspondence[1], await readJson(request), user));
      }
      // Quality and acceptance: the NCR register. Specific sub-routes are
      // matched before the generic :id route because NCR and attachment ids are
      // both UUIDs.
      const qualityNcrAttachment = /^\/api\/quality\/ncrs\/([^/]+)\/attachments\/([^/]+)$/.exec(path);
      if (qualityNcrAttachment) {
        if (method === 'GET') {
          const file = await getNcrAttachment(db, qualityNcrAttachment[1], qualityNcrAttachment[2], user, storage);
          await sendAttachmentFile(db, response, file, user);
          return;
        }
        if (method === 'DELETE') {
          await deleteNcrAttachment(db, qualityNcrAttachment[1], qualityNcrAttachment[2], user, storage);
          response.writeHead(204);
          response.end();
          return;
        }
      }
      const qualityNcrAttachmentUpload = /^\/api\/quality\/ncrs\/([^/]+)\/attachment$/.exec(path);
      if (qualityNcrAttachmentUpload && method === 'POST') {
        const input = await readJson(request, { maxBytes: 4 * Math.ceil(MAX_QUALITY_NCR_ATTACHMENT_BYTES / 3) + 65536 });
        return json(response, 201, await attachNcrFile(db, qualityNcrAttachmentUpload[1], input, user,
          storage, request.headers['idempotency-key']));
      }
      const qualityNcrEvents = /^\/api\/quality\/ncrs\/([^/]+)\/events$/.exec(path);
      if (qualityNcrEvents && method === 'POST') {
        return json(response, 200, await recordNcrEvent(db, qualityNcrEvents[1], await readJson(request), user));
      }
      const qualityNcrResponses = /^\/api\/quality\/ncrs\/([^/]+)\/responses$/.exec(path);
      if (qualityNcrResponses && method === 'GET') {
        return json(response, 200, await getNcrResponses(db, qualityNcrResponses[1], user));
      }
      if (path === '/api/quality/ncrs' && method === 'GET') {
        const siteId = siteFromQuery(url, ['site_id', 'siteId', 'status', 'severity',
          'place_id', 'placeId', 'asset_id', 'assetId', 'limit']);
        if (!siteId) throw new RepositoryError(400, 'site_id is required.', 'VALIDATION_ERROR');
        return json(response, 200, await listNcrs(db, siteId, user, {
          status: url.searchParams.get('status') ?? undefined,
          severity: url.searchParams.get('severity') ?? undefined,
          placeId: url.searchParams.get('place_id') ?? url.searchParams.get('placeId') ?? undefined,
          assetId: url.searchParams.get('asset_id') ?? url.searchParams.get('assetId') ?? undefined,
          limit: url.searchParams.get('limit'),
        }));
      }
      if (path === '/api/quality/ncrs' && method === 'POST') {
        return json(response, 201, await createNcr(db, await readJson(request), user));
      }
      const qualityNcr = /^\/api\/quality\/ncrs\/([^/]+)$/.exec(path);
      if (qualityNcr && method === 'GET') {
        return json(response, 200, await getNcr(db, qualityNcr[1], user));
      }
      if (qualityNcr && method === 'PATCH') {
        return json(response, 200, await updateNcr(db, qualityNcr[1], await readJson(request), user));
      }
      // Quality and acceptance: the work inspection request register. The same
      // ordering rule applies: the :id/... routes are matched before the
      // generic :id route, because a WIR id and an attachment id are both UUIDs.
      const qualityWirAttachment = /^\/api\/quality\/wirs\/([^/]+)\/attachments\/([^/]+)$/.exec(path);
      if (qualityWirAttachment) {
        if (method === 'GET') {
          const file = await getWirAttachment(db, qualityWirAttachment[1], qualityWirAttachment[2], user, storage);
          await sendAttachmentFile(db, response, file, user);
          return;
        }
        if (method === 'DELETE') {
          await deleteWirAttachment(db, qualityWirAttachment[1], qualityWirAttachment[2], user, storage);
          response.writeHead(204);
          response.end();
          return;
        }
      }
      const qualityWirAttachmentUpload = /^\/api\/quality\/wirs\/([^/]+)\/attachment$/.exec(path);
      if (qualityWirAttachmentUpload && method === 'POST') {
        const input = await readJson(request, { maxBytes: 4 * Math.ceil(MAX_QUALITY_WIR_ATTACHMENT_BYTES / 3) + 65536 });
        return json(response, 201, await attachWirFile(db, qualityWirAttachmentUpload[1], input, user,
          storage, request.headers['idempotency-key']));
      }
      const qualityWirEvents = /^\/api\/quality\/wirs\/([^/]+)\/events$/.exec(path);
      if (qualityWirEvents && method === 'POST') {
        return json(response, 200, await recordWirEvent(db, qualityWirEvents[1], await readJson(request), user));
      }
      if (path === '/api/quality/wirs' && method === 'GET') {
        const siteId = siteFromQuery(url, ['site_id', 'siteId', 'status', 'place_id', 'placeId', 'limit']);
        if (!siteId) throw new RepositoryError(400, 'site_id is required.', 'VALIDATION_ERROR');
        return json(response, 200, await listWirs(db, siteId, user, {
          status: url.searchParams.get('status') ?? undefined,
          placeId: url.searchParams.get('place_id') ?? url.searchParams.get('placeId') ?? undefined,
          limit: url.searchParams.get('limit'),
        }));
      }
      if (path === '/api/quality/wirs' && method === 'POST') {
        return json(response, 201, await createWir(db, await readJson(request), user));
      }
      const qualityWir = /^\/api\/quality\/wirs\/([^/]+)$/.exec(path);
      if (qualityWir && method === 'GET') {
        return json(response, 200, await getWir(db, qualityWir[1], user));
      }
      // Inspection and test plan registry. Events are matched before :id.
      const itpPointEvents = /^\/api\/quality\/itp-points\/([^/]+)\/events$/.exec(path);
      if (itpPointEvents && method === 'POST') {
        return json(response, 200, await recordItpPointEvent(db, itpPointEvents[1], await readJson(request), user));
      }
      if (itpPointEvents && method === 'GET') {
        return json(response, 200, await listItpPointEvents(db, itpPointEvents[1], user));
      }
      if (path === '/api/quality/itp-points' && method === 'GET') {
        const siteId = siteFromQuery(url, ['site_id', 'siteId', 'status', 'type',
          'site_progress_item_id', 'siteProgressItemId', 'limit']);
        if (!siteId) throw new RepositoryError(400, 'site_id is required.', 'VALIDATION_ERROR');
        return json(response, 200, await listItpPoints(db, siteId, user, {
          status: url.searchParams.get('status') ?? undefined,
          type: url.searchParams.get('type') ?? undefined,
          siteProgressItemId: url.searchParams.get('site_progress_item_id')
            ?? url.searchParams.get('siteProgressItemId') ?? undefined,
          limit: url.searchParams.get('limit'),
        }));
      }
      if (path === '/api/quality/itp-points' && method === 'POST') {
        return json(response, 201, await createItpPoint(db, await readJson(request), user));
      }
      const itpPoint = /^\/api\/quality\/itp-points\/([^/]+)$/.exec(path);
      if (itpPoint && method === 'GET') {
        return json(response, 200, await getItpPoint(db, itpPoint[1], user));
      }
      if (itpPoint && method === 'PATCH') {
        return json(response, 200, await updateItpPoint(db, itpPoint[1], await readJson(request), user));
      }
      // Punch list registry. Events are matched before :id.
      const punchItemEvents = /^\/api\/quality\/punch-items\/([^/]+)\/events$/.exec(path);
      if (punchItemEvents && method === 'POST') {
        return json(response, 200, await recordPunchItemEvent(db, punchItemEvents[1], await readJson(request), user));
      }
      if (punchItemEvents && method === 'GET') {
        return json(response, 200, await listPunchItemEvents(db, punchItemEvents[1], user));
      }
      if (path === '/api/quality/punch-items' && method === 'GET') {
        const siteId = siteFromQuery(url, ['site_id', 'siteId', 'status', 'severity',
          'place_id', 'placeId', 'asset_id', 'assetId',
          'responsible_team_id', 'responsibleTeamId', 'responsible_company_id', 'responsibleCompanyId', 'limit']);
        if (!siteId) throw new RepositoryError(400, 'site_id is required.', 'VALIDATION_ERROR');
        return json(response, 200, await listPunchItems(db, siteId, user, {
          status: url.searchParams.get('status') ?? undefined,
          severity: url.searchParams.get('severity') ?? undefined,
          placeId: url.searchParams.get('place_id') ?? url.searchParams.get('placeId') ?? undefined,
          assetId: url.searchParams.get('asset_id') ?? url.searchParams.get('assetId') ?? undefined,
          responsibleTeamId: url.searchParams.get('responsible_team_id')
            ?? url.searchParams.get('responsibleTeamId') ?? undefined,
          responsibleCompanyId: url.searchParams.get('responsible_company_id')
            ?? url.searchParams.get('responsibleCompanyId') ?? undefined,
          limit: url.searchParams.get('limit'),
        }));
      }
      if (path === '/api/quality/punch-items' && method === 'POST') {
        return json(response, 201, await createPunchItem(db, await readJson(request), user));
      }
      const punchItem = /^\/api\/quality\/punch-items\/([^/]+)$/.exec(path);
      if (punchItem && method === 'GET') {
        return json(response, 200, await getPunchItem(db, punchItem[1], user));
      }
      if (punchItem && method === 'PATCH') {
        return json(response, 200, await updatePunchItem(db, punchItem[1], await readJson(request), user));
      }
      // The revision routes are matched before the generic :id route: a
      // revision id and a document id are both UUIDs, so order is what decides.
      const documentRevisionAttachment = /^\/api\/documents\/revisions\/([^/]+)\/attachment$/.exec(path);
      if (documentRevisionAttachment) {
        const revisionId = documentRevisionAttachment[1];
        if (method === 'POST') {
          const input = await readJson(request, { maxBytes: 4 * Math.ceil(MAX_DOCUMENT_REVISION_ATTACHMENT_BYTES / 3) + 65536 });
          return json(response, 201, await attachRevisionFile(db, revisionId, input, user, storage,
            request.headers['idempotency-key']));
        }
        if (method === 'GET') {
          const file = await getRevisionAttachment(db, revisionId, user, storage);
          await sendAttachmentFile(db, response, file, user);
          return;
        }
      }
      const documentRevisionIssue = /^\/api\/documents\/revisions\/([^/]+)\/issue$/.exec(path);
      if (documentRevisionIssue && method === 'POST') {
        return json(response, 200, await issueRevision(db, documentRevisionIssue[1], await readJson(request), user));
      }
      const documentRevisions = /^\/api\/documents\/([^/]+)\/revisions$/.exec(path);
      if (documentRevisions && method === 'POST') {
        return json(response, 201, await addRevision(db, documentRevisions[1], await readJson(request), user));
      }
      const documentWithdraw = /^\/api\/documents\/([^/]+)\/withdraw$/.exec(path);
      if (documentWithdraw && method === 'POST') {
        return json(response, 200, await withdrawDocument(db, documentWithdraw[1], await readJson(request), user));
      }
      if (path === '/api/documents' && method === 'GET') {
        const siteId = siteFromQuery(url, ['site_id', 'siteId', 'limit']);
        if (!siteId) throw new RepositoryError(400, 'site_id is required.', 'VALIDATION_ERROR');
        return json(response, 200, await listDocuments(db, siteId, user, { limit: url.searchParams.get('limit') }));
      }
      if (path === '/api/documents' && method === 'POST') {
        return json(response, 201, await createDocument(db, await readJson(request), user));
      }
      const document = /^\/api\/documents\/([^/]+)$/.exec(path);
      if (document && method === 'GET') {
        return json(response, 200, await getDocument(db, document[1], user));
      }
      const memberWorkforceLinks = /^\/api\/sites\/([^/]+)\/member-workforce-links(?:\/([^/]+))?$/.exec(path);
      if (memberWorkforceLinks) {
        // The path owns the site. Only the payload of a write can disagree with
        // it, and that disagreement is a broken request, never a move.
        const [, siteId, memberId] = memberWorkforceLinks;
        if (!memberId && method === 'GET') {
          return json(response, 200, await listMemberWorkforceLinks(db, siteId, user));
        }
        if (memberId && method === 'PUT') {
          const input = await readJson(request);
          assertBodySite(input, siteId);
          return json(response, 201, await createMemberWorkforceLink(db, siteId, {
            memberId, employeeId: input?.employee_id,
          }, user));
        }
        if (memberId && method === 'DELETE') {
          return json(response, 200, await removeMemberWorkforceLink(db, siteId, memberId, user));
        }
      }
      const scheduleBaselines = /^\/api\/sites\/([^/]+)\/schedule\/baselines(?:\/([^/]+)(?:\/(export))?)?$/.exec(path);
      if (scheduleBaselines && !scheduleBaselines[2] && method === 'GET') {
        return json(response, 200, await listBaselines(db, scheduleBaselines[1], user));
      }
      if (scheduleBaselines && !scheduleBaselines[2] && method === 'POST') {
        return json(response, 201, await createBaseline(db, scheduleBaselines[1], await readJson(request), user));
      }
      if (scheduleBaselines && scheduleBaselines[2] && !scheduleBaselines[3] && method === 'GET') {
        return json(response, 200, await getBaseline(db, scheduleBaselines[1], scheduleBaselines[2], user));
      }
      if (scheduleBaselines && scheduleBaselines[2] && scheduleBaselines[3] === 'export' && method === 'GET') {
        const file = await exportBaseline(db, scheduleBaselines[1], scheduleBaselines[2], user);
        response.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${file.filename}"`,
          'X-Content-SHA256': file.sha256,
        });
        response.end(Buffer.from(file.body, 'utf8'));
        return;
      }
      const scheduleFreezes = /^\/api\/sites\/([^/]+)\/schedule\/freezes(?:\/([^/]+)(?:\/(export))?)?$/.exec(path);
      if (scheduleFreezes && !scheduleFreezes[2] && method === 'GET') {
        return json(response, 200, await listFreezes(db, scheduleFreezes[1], user));
      }
      if (scheduleFreezes && !scheduleFreezes[2] && method === 'POST') {
        return json(response, 201, await createFreeze(db, scheduleFreezes[1], await readJson(request), user));
      }
      if (scheduleFreezes && scheduleFreezes[2] && !scheduleFreezes[3] && method === 'GET') {
        return json(response, 200, await getFreeze(db, scheduleFreezes[1], scheduleFreezes[2], user));
      }
      if (scheduleFreezes && scheduleFreezes[2] && scheduleFreezes[3] === 'export' && method === 'GET') {
        const file = await exportFreeze(db, scheduleFreezes[1], scheduleFreezes[2], user);
        response.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${file.filename}"`,
          'X-Content-SHA256': file.sha256,
        });
        response.end(Buffer.from(file.body, 'utf8'));
        return;
      }
      // Weekly commitment cycle (phase one). The week routes are matched before
      // the generic commitment routes, because both carry UUID-shaped ids.
      const commitmentWeekPpc = /^\/api\/sites\/([^/]+)\/commitments\/weeks\/([^/]+)\/ppc$/.exec(path);
      if (commitmentWeekPpc && method === 'GET') {
        return json(response, 200, await getWeekPpc(db, commitmentWeekPpc[1], commitmentWeekPpc[2], user));
      }
      const commitmentWeekPublish = /^\/api\/sites\/([^/]+)\/commitments\/weeks\/([^/]+)\/publish$/.exec(path);
      if (commitmentWeekPublish && method === 'POST') {
        const [, siteId, weekStart] = commitmentWeekPublish;
        const { input, requestHash } = await readJson(request, { includeHash: true });
        assertBodySite(input, siteId);
        const result = await idempotentResponse(db, {
          route: `POST /api/sites/${siteId}/commitments/weeks/${weekStart}/publish`,
          key: request.headers['idempotency-key'],
          requestHash: createHash('sha256').update(user.id).update(requestHash).digest('hex'),
          status: 201,
          authorizeReplay: commitmentReplayScope(db, siteId, user),
        }, tx => publishWeek(tx, siteId, weekStart, input, user));
        return json(response, result.status, result.body);
      }
      // The constraints of one commitment, nested like the other acts on it.
      const commitmentConstraints = /^\/api\/sites\/([^/]+)\/commitments\/([^/]+)\/constraints$/.exec(path);
      if (commitmentConstraints && method === 'GET') {
        const [, siteId, commitmentId] = commitmentConstraints;
        return json(response, 200, await listCommitmentConstraints(db, siteId, commitmentId, user));
      }
      if (commitmentConstraints && method === 'POST') {
        const [, siteId, commitmentId] = commitmentConstraints;
        const { input, requestHash } = await readJson(request, { includeHash: true });
        const result = await idempotentResponse(db, {
          route: `POST /api/sites/${siteId}/commitments/${commitmentId}/constraints`,
          key: request.headers['idempotency-key'],
          requestHash: createHash('sha256').update(user.id).update(requestHash).digest('hex'),
          status: 201,
          authorizeReplay: commitmentReplayScope(db, siteId, user),
        }, tx => addCommitmentConstraint(tx, siteId, commitmentId, input, user));
        return json(response, result.status, result.body);
      }
      const commitmentConstraint = /^\/api\/sites\/([^/]+)\/commitments\/([^/]+)\/constraints\/([^/]+)$/.exec(path);
      if (commitmentConstraint && method === 'DELETE') {
        const [, siteId, commitmentId, constraintId] = commitmentConstraint;
        return json(response, 200, await removeCommitmentConstraint(db, siteId, constraintId, user, commitmentId));
      }
      const commitmentTake = /^\/api\/sites\/([^/]+)\/commitments\/([^/]+)\/take$/.exec(path);
      if (commitmentTake && method === 'POST') {
        const [, siteId, commitmentId] = commitmentTake;
        const { input, requestHash } = await readJson(request, { includeHash: true });
        const result = await idempotentResponse(db, {
          route: `POST /api/sites/${siteId}/commitments/${commitmentId}/take`,
          key: request.headers['idempotency-key'],
          requestHash: createHash('sha256').update(user.id).update(requestHash).digest('hex'),
          status: 200,
          authorizeReplay: commitmentReplayScope(db, siteId, user),
        }, tx => takeCommitment(tx, siteId, commitmentId, input, user));
        return json(response, result.status, result.body);
      }
      const commitmentOutcome = /^\/api\/sites\/([^/]+)\/commitments\/([^/]+)\/outcome$/.exec(path);
      if (commitmentOutcome && method === 'POST') {
        const [, siteId, commitmentId] = commitmentOutcome;
        const { input, requestHash } = await readJson(request, { includeHash: true });
        const result = await idempotentResponse(db, {
          route: `POST /api/sites/${siteId}/commitments/${commitmentId}/outcome`,
          key: request.headers['idempotency-key'],
          requestHash: createHash('sha256').update(user.id).update(requestHash).digest('hex'),
          status: 200,
          authorizeReplay: commitmentReplayScope(db, siteId, user),
        }, tx => closeCommitment(tx, siteId, commitmentId, input, user));
        return json(response, result.status, result.body);
      }
      const commitments = /^\/api\/sites\/([^/]+)\/commitments$/.exec(path);
      if (commitments && method === 'POST') {
        const siteId = commitments[1];
        const { input, requestHash } = await readJson(request, { includeHash: true });
        assertBodySite(input, siteId);
        const result = await idempotentResponse(db, {
          route: `POST /api/sites/${siteId}/commitments`,
          key: request.headers['idempotency-key'],
          requestHash: createHash('sha256').update(user.id).update(requestHash).digest('hex'),
          status: 201,
          authorizeReplay: commitmentReplayScope(db, siteId, user),
        }, tx => createCommitment(tx, siteId, input, user));
        return json(response, result.status, result.body);
      }
      // The list is read-only: week_start is a shortcut for the week interval,
      // from/to an explicit interval on the promised day; proposals without
      // a day are always kept.
      if (commitments && method === 'GET') {
        return json(response, 200, await listCommitments(db, commitments[1], {
          week_start: url.searchParams.get('week_start'),
          from: url.searchParams.get('from'),
          to: url.searchParams.get('to'),
          status: url.searchParams.get('status'),
          limit: url.searchParams.get('limit'),
        }, user));
      }
      // The single commitment: one path segment, a UUID-shaped id.
      const commitment = /^\/api\/sites\/([^/]+)\/commitments\/([^/]+)$/.exec(path);
      if (commitment && method === 'GET') {
        return json(response, 200, await getCommitment(db, commitment[1], commitment[2], user));
      }
      if (path === '/api/site-progress' && method === 'GET') {
        const siteId = url.searchParams.get('site_id');
        if (!siteId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(siteId)) {
          throw new RepositoryError(400, 'site_id must be a UUID.', 'VALIDATION_ERROR');
        }
        await requireRole(db, siteId.toLowerCase(), user);
        await requireModule(db, siteId.toLowerCase(), user, 'progress');
        const wbsId = url.searchParams.get('wbs_id'), descendants = url.searchParams.get('include_descendants');
        if (descendants != null && !['true', 'false'].includes(descendants)) {
          throw new RepositoryError(400, 'include_descendants must be true or false.', 'VALIDATION_ERROR');
        }
        // `own=1` narrows the list to the caller's derived perimeter; `own=0` is
        // the default and selects the whole site. Anything else is a bad request
        // instead of being read as "all".
        const own = url.searchParams.get('own');
        if (own != null && !['0', '1'].includes(own)) {
          throw new RepositoryError(400, 'own must be 0 or 1.', 'VALIDATION_ERROR');
        }
        response.setHeader('X-WBS-Scope', wbsId == null ? 'all' : descendants === 'true' ? 'subtree' : 'exact');
        return await paginatedJson(response, url, db, listSiteProgress, countSiteProgress,
          { siteId, wbsId, includeDescendants: descendants === 'true', own: own === '1' }, user);
      }
      if (path === '/api/site-progress/import' && method === 'POST') {
        const input = await readJson(request);
        return json(response, 200, await importSiteProgress(db, input.site_id, user));
      }
      // Declared before the single-item route below: "status" is not an item id.
      if (path === '/api/site-progress/status' && method === 'GET') {
        const siteId = url.searchParams.get('site_id');
        if (!siteId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(siteId)) {
          throw new RepositoryError(400, 'site_id must be a UUID.', 'VALIDATION_ERROR');
        }
        const stagnationDays = url.searchParams.get('stagnation_days');
        if (stagnationDays != null && !/^\d+(?:\.\d+)?$/.test(stagnationDays)) {
          throw new RepositoryError(400, 'stagnation_days must be a non-negative number.', 'VALIDATION_ERROR');
        }
        return json(response, 200, await listProgressStatus(db, siteId.toLowerCase(), user,
          stagnationDays == null ? {} : { stagnationDays: Number(stagnationDays) }));
      }
      const siteProgress = /^\/api\/site-progress\/([^/]+)$/.exec(path);
      if (siteProgress && method === 'PATCH') {
        return json(response, 200, await updateSiteProgressItem(db, siteProgress[1], await readJson(request), user));
      }
      if (siteProgress && method === 'GET') {
        const item = await getSiteProgressItem(db, siteProgress[1]);
        await requireRole(db, item.site_id, user);
        await requireModule(db, item.site_id, user, 'progress');
        return json(response, 200, { ...item, booked_hours: await bookedHoursForItem(db, item.id) });
      }
      const progressDeclarations = /^\/api\/site-progress\/([^/]+)\/declarations$/.exec(path);
      if (progressDeclarations && method === 'POST') {
        return json(response, 201, await declareProgress(db, progressDeclarations[1], await readJson(request), user));
      }
      if (progressDeclarations && method === 'GET') {
        return json(response, 200, await listProgressDeclarations(db, progressDeclarations[1], user));
      }
      const progressDeclarationReconcile = /^\/api\/site-progress\/declarations\/([^/]+)\/reconcile$/.exec(path);
      if (progressDeclarationReconcile && method === 'POST') {
        return json(response, 200,
          await reconcileProgressDeclaration(db, progressDeclarationReconcile[1], await readJson(request), user));
      }
      const progressDeclarationEvents = /^\/api\/site-progress\/declarations\/([^/]+)\/events$/.exec(path);
      if (progressDeclarationEvents && method === 'GET') {
        return json(response, 200, await listProgressDeclarationEvents(db, progressDeclarationEvents[1], user));
      }
      if (path === '/api/progress-types' && method === 'GET') {
        const siteId = url.searchParams.get('site_id');
        if (!siteId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(siteId)) {
          throw new RepositoryError(400, 'site_id must be a UUID.', 'VALIDATION_ERROR');
        }
        await requireRole(db, siteId.toLowerCase(), user);
        await requireModule(db, siteId.toLowerCase(), user, 'progress');
        return json(response, 200, await listProgressTypes(db, { siteId }));
      }
      if (path === '/api/progress-types' && method === 'POST') {
        return json(response, 201, await createProgressType(db, await readJson(request), user));
      }
      const progressType = /^\/api\/progress-types\/([^/]+)$/.exec(path);
      if (progressType && method === 'DELETE') {
        return json(response, 200, await deleteProgressType(db, progressType[1], user));
      }
      const progressTypeAssignment = /^\/api\/site-progress\/([^/]+)\/progress-type$/.exec(path);
      if (progressTypeAssignment && method === 'PATCH') {
        const input = await readJson(request);
        return json(response, 200, await assignProgressType(db, progressTypeAssignment[1], input.progress_type_id ?? null, user));
      }
      const progressSteps = /^\/api\/site-progress\/([^/]+)\/steps$/.exec(path);
      if (progressSteps && method === 'PUT') {
        const input = await readJson(request);
        return json(response, 200, await setStepProgress(db, progressSteps[1], input.steps, user));
      }
      if (path === '/api/time-bookings' && method === 'GET') {
        return await paginatedJson(response, url, db, listTimeBookings, countTimeBookings, {
          siteId: url.searchParams.get('site_id'),
          siteProgressItemId: url.searchParams.get('site_progress_item_id'),
          workDayId: url.searchParams.get('work_day_id'),
        }, user);
      }
      if (path === '/api/time-bookings' && method === 'POST') {
        return json(response, 201, await createTimeBooking(db, await readJson(request), user));
      }
      const timeBooking = /^\/api\/time-bookings\/([^/]+)$/.exec(path);
      if (timeBooking && method === 'DELETE') {
        return json(response, 200, await deleteTimeBooking(db, timeBooking[1], user));
      }
      if (path === '/api/packages' && method === 'GET') {
        return json(response, 200, await listPackages(db, {
          siteId: url.searchParams.get('site_id'), purchaseOrderId: url.searchParams.get('purchase_order_id'),
        }, user));
      }
      if (path === '/api/packages' && method === 'POST') {
        return json(response, 201, await createPackage(db, await readJson(request), user));
      }
      const packageDetail = /^\/api\/packages\/([^/]+)$/.exec(path);
      if (packageDetail && method === 'GET') {
        return json(response, 200, await getPackage(db, packageDetail[1], user));
      }
      const packageClose = /^\/api\/packages\/([^/]+)\/close$/.exec(path);
      if (packageClose && method === 'POST') {
        return json(response, 200, await closePackage(db, packageClose[1], user));
      }
      if (path === '/api/shipments' && method === 'GET') {
        return json(response, 200, await listShipments(db, {
          siteId: url.searchParams.get('site_id'), status: url.searchParams.get('status'),
        }, user));
      }
      if (path === '/api/shipments' && method === 'POST') {
        return json(response, 201, await createShipment(db, await readJson(request), user));
      }
      const shipmentDetail = /^\/api\/shipments\/([^/]+)$/.exec(path);
      if (shipmentDetail && method === 'GET') {
        return json(response, 200, await getShipment(db, shipmentDetail[1], user));
      }
      const shipmentStatus = /^\/api\/shipments\/([^/]+)\/status$/.exec(path);
      if (shipmentStatus && method === 'POST') {
        return json(response, 200, await transitionShipment(db, shipmentStatus[1], await readJson(request), user));
      }
      const shipmentReceipts = /^\/api\/shipments\/([^/]+)\/receipts$/.exec(path);
      if (shipmentReceipts && method === 'POST') {
        return json(response, 201, await addShipmentReceipt(db, shipmentReceipts[1], await readJson(request), user));
      }
      if (path === '/api/purchase-orders' && method === 'GET') {
        return json(response, 200, await listPurchaseOrders(db, {
          siteId: url.searchParams.get('site_id'), status: url.searchParams.get('status'),
        }, user));
      }
      if (path === '/api/purchase-orders' && method === 'POST') {
        return json(response, 201, await createPurchaseOrder(db, await readJson(request), user));
      }
      const purchaseOrder = /^\/api\/purchase-orders\/([^/]+)$/.exec(path);
      if (purchaseOrder && method === 'GET') {
        return json(response, 200, await getPurchaseOrder(db, purchaseOrder[1], user));
      }
      if (purchaseOrder && method === 'PATCH') {
        return json(response, 200, await updatePurchaseOrder(db, purchaseOrder[1], await readJson(request), user));
      }
      const purchaseOrderStatus = /^\/api\/purchase-orders\/([^/]+)\/status$/.exec(path);
      if (purchaseOrderStatus && method === 'POST') {
        return json(response, 200, await transitionPurchaseOrder(db, purchaseOrderStatus[1], await readJson(request), user));
      }
      const purchaseOrderItems = /^\/api\/purchase-orders\/([^/]+)\/items$/.exec(path);
      if (purchaseOrderItems && method === 'POST') {
        return json(response, 201, await addPurchaseOrderItem(db, purchaseOrderItems[1], await readJson(request), user));
      }
      const purchaseOrderItem = /^\/api\/purchase-orders\/([^/]+)\/items\/([^/]+)(\/status)?$/.exec(path);
      if (purchaseOrderItem && ((!purchaseOrderItem[3] && method === 'PATCH') || (purchaseOrderItem[3] && method === 'POST'))) {
        const order = await getPurchaseOrder(db, purchaseOrderItem[1], user);
        if (!order.items.some(item => item.id === purchaseOrderItem[2].toLowerCase())) {
          throw new RepositoryError(404, 'Purchase order item not found.', 'PO_ITEM_NOT_FOUND');
        }
        const operation = purchaseOrderItem[3] ? transitionPurchaseOrderItem : updatePurchaseOrderItem;
        return json(response, 200, await operation(db, purchaseOrderItem[2], await readJson(request), user));
      }
      if (path === '/api/cost-impacts' && method === 'GET') {
        const siteId = url.searchParams.get('site_id');
        if (!siteId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(siteId)) {
          throw new RepositoryError(400, 'site_id must be a UUID.', 'VALIDATION_ERROR');
        }
        await requireRole(db, siteId.toLowerCase(), user);
        await requireModule(db, siteId.toLowerCase(), user, 'impacts');
        return json(response, 200, await listCostImpacts(db, { siteId, status: url.searchParams.get('status') }));
      }
      if (path === '/api/cost-impacts' && method === 'POST') {
        return json(response, 201, await createCostImpact(db, await readJson(request), user));
      }
      const costImpact = /^\/api\/cost-impacts\/([^/]+)$/.exec(path);
      if (costImpact && method === 'GET') {
        const record = await getCostImpact(db, costImpact[1], user);
        await requireRole(db, record.site_id, user);
        await requireModule(db, record.site_id, user, 'impacts');
        return json(response, 200, record);
      }
      const costImpactTransition = /^\/api\/cost-impacts\/([^/]+)\/transition$/.exec(path);
      if (costImpactTransition && method === 'POST') {
        return json(response, 200, await transitionCostImpact(db, costImpactTransition[1], await readJson(request), user));
      }
      if (path === '/api/deviations' && method === 'GET') {
        const siteId = url.searchParams.get('site_id');
        if (!siteId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(siteId)) {
          throw new RepositoryError(400, 'site_id must be a UUID.', 'VALIDATION_ERROR');
        }
        await requireRole(db, siteId.toLowerCase(), user);
        await requireModule(db, siteId.toLowerCase(), user, 'deviations');
        return await paginatedJson(response, url, db, listDeviations, countDeviations, { siteId,
          status: url.searchParams.get('status'), priority: url.searchParams.get('priority'),
          withoutOwner: url.searchParams.get('without_owner') === 'true', absent: url.searchParams.get('absent') === 'true' });
      }
      if (path === '/api/deviations' && method === 'POST') {
        return json(response, 201, await createDeviation(db, await readJson(request), user));
      }
      const deviationDueDate = /^\/api\/deviations\/([^/]+)\/due-date$/.exec(path);
      if (deviationDueDate && method === 'GET') {
        return json(response, 200, await listDeviationDueHistory(db, deviationDueDate[1], user));
      }
      const deviationDueExtension = /^\/api\/deviations\/([^/]+)\/due-date\/extensions$/.exec(path);
      if (deviationDueExtension && method === 'POST') {
        return json(response, 200, await extendDeviationDueDate(db, deviationDueExtension[1], await readJson(request), user));
      }
      const deviationAgingRoute = /^\/api\/deviations\/([^/]+)\/aging$/.exec(path);
      if (deviationAgingRoute && method === 'GET') {
        return json(response, 200, { days_overdue: await deviationAging(db, {
          siteId: url.searchParams.get('site_id'), id: deviationAgingRoute[1],
        }, user) });
      }
      if (path === '/api/deviations/import' && method === 'POST') {
        const input = await readJson(request, { maxBytes: 4 * Math.ceil(MAX_IMPORT_BYTES / 3) + 65536 });
        const result = Object.hasOwn(input, 'data_base64') ? await importDeviationWorkbook(db, input, user)
          : await importDeviations(db, input.site_id, user, input.meta);
        return json(response, 200, result);
      }
      if (path === '/api/deviation-imports/latest' && method === 'GET') {
        return json(response, 200, await latestDeviationImports(db, url.searchParams.get('site_id'), user));
      }
      const deviationAction = /^\/api\/deviations\/([^/]+)\/(owner|attribution|events|transition)$/.exec(path);
      if (deviationAction) {
        const [, id, action] = deviationAction;
        if (action === 'events' && method === 'GET') return json(response, 200, await listDeviationEvents(db, id, user));
        if (action === 'transition' && method === 'POST') {
          return json(response, 200, await transitionDeviation(db, id, await readJson(request), user));
        }
        if (method === 'PATCH' && action !== 'events' && action !== 'transition') {
          const update = action === 'owner' ? updateDeviationOwner : updateDeviationAttribution;
          return json(response, 200, await update(db, id, await readJson(request), user));
        }
      }
      if (path === '/api/deviations/reconciliation' && method === 'GET') {
        return json(response, 200, await deviationReconciliation(db, { siteId: url.searchParams.get('site_id') }, user));
      }
      const deviation = /^\/api\/deviations\/([^/]+)$/.exec(path);
      if (deviation && method === 'GET') {
        const record = await getDeviation(db, deviation[1]);
        const role = await requireRole(db, record.site_id, user);
        await requireModule(db, record.site_id, user, 'deviations');
        const detail = deviationRegistryDetail
          ? await withDeviationRegistryHistory(db, record, user, role) : record;
        return json(response, 200, { ...detail, impacts: await listImpactsForDeviation(db, record, user) });
      }
      if (path === '/api/attachments' && method === 'POST') {
        const input = await readJson(request, { maxBytes: 4 * Math.ceil(MAX_ATTACHMENT_BYTES / 3) + 65536 });
        return json(response, 201, await createAttachment(db, input, user, storage, request.headers['idempotency-key']));
      }
      if (path === '/api/attachments' && method === 'GET') {
        const input = {};
        for (const key of ['site_id', 'entity_type', 'entity_id']) {
          if (url.searchParams.has(key)) input[key] = url.searchParams.get(key);
        }
        return json(response, 200, await listAttachments(db, input, user));
      }
      const attachmentLocation = /^\/api\/attachments\/([^/]+)\/location$/.exec(path);
      if (attachmentLocation && method === 'GET') {
        return json(response, 200, await listAttachmentLocations(db, attachmentLocation[1], user));
      }
      if (attachmentLocation && method === 'PUT') {
        const { status, body } = await setAttachmentLocation(db, attachmentLocation[1], await readJson(request), user,
          request.headers['idempotency-key']);
        return json(response, status, body);
      }
      if (attachmentLocation && method === 'DELETE') {
        await removeAttachmentLocation(db, attachmentLocation[1], url.searchParams.get('linkId'), user);
        response.writeHead(204);
        response.end();
        return;
      }
      const attachment = /^\/api\/attachments\/([^/]+)$/.exec(path);
      if (attachment && method === 'GET') {
        const file = await getAttachment(db, attachment[1], user, storage);
        await sendAttachmentFile(db, response, file, user);
        return;
      }
      if (attachment && method === 'DELETE') {
        await deleteAttachment(db, attachment[1], user, storage);
        response.writeHead(204);
        response.end();
        return;
      }
      if (path === '/api/jurisdictions' && method === 'GET') return json(response, 200, await listJurisdictions(db));
      if (path === '/api/sites' && method === 'GET') return json(response, 200, await listSites(db, user));
      if (path === '/api/sites' && method === 'POST') {
        return json(response, 201, await createSiteForUser(db, await readJson(request), user, { demoSandbox }));
      }
      const evidence = /^\/api\/sites\/([^/]+)\/evidence-export$/.exec(path);
      if (evidence && method === 'GET') {
        const checksum = url.searchParams.get('checksum');
        const generatedAt = url.searchParams.get('generated_at') ?? undefined;
        const expected = url.searchParams.get('sha256') ?? undefined;
        const sidecar = checksum === 'sidecar';
        if (sidecar && (!generatedAt || !expected)) {
          throw new RepositoryError(400, 'Checksum sidecar requires the paired generated_at and sha256.', 'VALIDATION_ERROR');
        }
        if (!sidecar && (checksum !== null || generatedAt !== undefined || expected !== undefined)) {
          throw new RepositoryError(400, 'Invalid evidence export parameters.', 'VALIDATION_ERROR');
        }
        const { csv, sha256, generatedAt: at } = await evidenceExport(db, evidence[1], user, { generatedAt, expected });
        const paired = new URLSearchParams({ checksum: 'sidecar', generated_at: at, sha256 });
        if (!sidecar) response.setHeader('Link', `<${path}?${paired}>; rel="describedby"; type="text/plain"`);
        response.writeHead(200, {
          'Content-Type': sidecar ? 'text/plain; charset=utf-8' : 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="site-evidence.${sidecar ? 'sha256' : 'csv'}"`,
          'X-Content-SHA256': sha256,
        });
        response.end(Buffer.from(sidecar ? sha256 : csv, 'utf8'));
        return;
      }
      const handoverDossiers = /^\/api\/sites\/([^/]+)\/handover\/dossiers$/.exec(path);
      if (handoverDossiers && method === 'GET') {
        return json(response, 200, await listDossiers(db, { siteId: handoverDossiers[1] }, user));
      }
      if (handoverDossiers && method === 'POST') {
        const input = await readJson(request);
        return json(response, 201, await createDossier(db, { ...input, siteId: handoverDossiers[1] }, user));
      }
      const handoverDossierExport = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/export$/.exec(path);
      if (handoverDossierExport && method === 'GET') {
        for (const key of url.searchParams.keys()) {
          if (!['lang', 'revisionId'].includes(key)) {
            throw new RepositoryError(400, `Unknown query parameter: ${key}.`, 'VALIDATION_ERROR');
          }
        }
        for (const key of ['lang', 'revisionId']) {
          if (url.searchParams.getAll(key).length > 1) {
            throw new RepositoryError(400, `Duplicate query parameter: ${key}.`, 'VALIDATION_ERROR');
          }
        }
        const lang = url.searchParams.get('lang') ?? 'it';
        if (!['it', 'en'].includes(lang)) {
          throw new RepositoryError(400, 'lang must be it or en.', 'VALIDATION_ERROR');
        }
        const revisionId = url.searchParams.has('revisionId') ? url.searchParams.get('revisionId') : undefined;
        const prepared = await prepareHandoverExport(db, {
          siteId: handoverDossierExport[1], dossierId: handoverDossierExport[2], revisionId, lang,
        }, user, storage);
        response.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${prepared.filename}"`,
          'X-Export-SHA256': prepared.manifestSha256,
          'X-Export-Generated-At': prepared.generatedAt,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        await pipeline(Readable.from(exportZipChunks(prepared)), response);
        return;
      }
      const handoverDossier = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)$/.exec(path);
      if (handoverDossier && method === 'GET') {
        return json(response, 200, await getDossier(db, handoverDossier[2], user, { siteId: handoverDossier[1] }));
      }
      if (handoverDossier && method === 'PATCH') {
        return json(response, 200, await renameDossier(db, handoverDossier[2], await readJson(request), user,
          { siteId: handoverDossier[1] }));
      }
      const handoverRevisions = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/revisions$/.exec(path);
      if (handoverRevisions && method === 'POST') {
        const input = await readJson(request);
        return json(response, 201, await createRevision(db, { ...input, dossierId: handoverRevisions[2] }, user,
          { siteId: handoverRevisions[1], dossierId: handoverRevisions[2] }));
      }
      const handoverRevision = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/revisions\/([^/]+)$/.exec(path);
      if (handoverRevision && method === 'GET') {
        return json(response, 200, await getRevision(db, handoverRevision[3], user,
          { siteId: handoverRevision[1], dossierId: handoverRevision[2] }));
      }
      if (handoverRevision && method === 'PATCH') {
        return json(response, 200, await updateDraftRevision(db, handoverRevision[3], await readJson(request), user,
          { siteId: handoverRevision[1], dossierId: handoverRevision[2] }));
      }
      const handoverRefs = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/revisions\/([^/]+)\/refs$/.exec(path);
      if (handoverRefs && method === 'POST') {
        return json(response, 201, await addRevisionRef(db, handoverRefs[3], await readJson(request), user,
          { siteId: handoverRefs[1], dossierId: handoverRefs[2] }));
      }
      const handoverRef = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/revisions\/([^/]+)\/refs\/([^/]+)$/.exec(path);
      if (handoverRef && method === 'DELETE') {
        return json(response, 200, await removeRevisionRef(db, handoverRef[3], handoverRef[4], user,
          { siteId: handoverRef[1], dossierId: handoverRef[2] }));
      }
      const handoverAttestationRequirement = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/revisions\/([^/]+)\/attestation-requirement$/.exec(path);
      if (handoverAttestationRequirement && method === 'PUT') {
        return json(response, 200, await setAttestationRequirement(db, handoverAttestationRequirement[2],
          handoverAttestationRequirement[3], await readJson(request), user, { siteId: handoverAttestationRequirement[1] }));
      }
      const handoverAttestations = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/revisions\/([^/]+)\/attestations$/.exec(path);
      if (handoverAttestations && method === 'GET') {
        return json(response, 200, await getAttestationSet(db, {
          siteId: handoverAttestations[1], dossierId: handoverAttestations[2], revisionId: handoverAttestations[3],
        }, user));
      }
      if (handoverAttestations && method === 'POST') {
        const { input, requestHash } = await readJson(request, { includeHash: true });
        return json(response, 201, await createAttestation(db, handoverAttestations[3], input, user, {
          siteId: handoverAttestations[1], dossierId: handoverAttestations[2],
          key: request.headers['idempotency-key'], requestHash,
        }));
      }
      const handoverReleaseLatest = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/releases\/latest$/.exec(path);
      if (handoverReleaseLatest && method === 'GET') {
        return json(response, 200, await getLatestReleaseDecision(db, {
          siteId: handoverReleaseLatest[1], dossierId: handoverReleaseLatest[2],
        }, user));
      }
      const handoverReleases = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/releases$/.exec(path);
      if (handoverReleases && method === 'GET') {
        return json(response, 200, await listReleaseDecisions(db, {
          siteId: handoverReleases[1], dossierId: handoverReleases[2],
        }, user));
      }
      if (handoverReleases && method === 'POST') {
        return json(response, 201, await createReleaseDecision(db, handoverReleases[2], await readJson(request), user,
          { siteId: handoverReleases[1] }));
      }
      const handoverReleaseState = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/release-state$/.exec(path);
      if (handoverReleaseState && method === 'GET') {
        return json(response, 200, await effectiveReleaseState(db, {
          siteId: handoverReleaseState[1], dossierId: handoverReleaseState[2],
        }, user));
      }
      const handoverReleaseStateEvents = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/release-state\/events$/.exec(path);
      if (handoverReleaseStateEvents && method === 'POST') {
        return json(response, 201, await recordReleaseStateEvent(db, handoverReleaseStateEvents[2],
          await readJson(request), user, { siteId: handoverReleaseStateEvents[1] }));
      }
      const handoverAreas = /^\/api\/sites\/([^/]+)\/handover\/areas$/.exec(path);
      if (handoverAreas && method === 'GET') {
        return json(response, 200, await listHandoverAreas(db, { siteId: handoverAreas[1] }, user));
      }
      const handoverExecutionAccess = /^\/api\/sites\/([^/]+)\/handover\/execution-access$/.exec(path);
      if (handoverExecutionAccess && method === 'GET') {
        return json(response, 200, await executionAccess(db, {
          siteId: handoverExecutionAccess[1],
          targetKind: url.searchParams.get('target_kind'),
          targetId: url.searchParams.get('target_id'),
          requirement: url.searchParams.get('requirement') ?? 'access',
        }, user));
      }
      const handoverExecutionLinks = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/execution-links$/.exec(path);
      if (handoverExecutionLinks && method === 'GET') {
        return json(response, 200, await listExecutionLinks(db, {
          siteId: handoverExecutionLinks[1], dossierId: handoverExecutionLinks[2],
          targetKind: url.searchParams.get('target_kind'),
          targetId: url.searchParams.get('target_id'),
          requirement: url.searchParams.get('requirement'),
        }, user));
      }
      if (handoverExecutionLinks && method === 'POST') {
        return json(response, 201, await createExecutionLink(db, handoverExecutionLinks[2],
          await readJson(request), user, { siteId: handoverExecutionLinks[1] }));
      }
      const handoverExecutionLinkRevoke = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/execution-links\/([^/]+)\/revoke$/.exec(path);
      if (handoverExecutionLinkRevoke && method === 'POST') {
        return json(response, 200, await revokeExecutionLink(db, handoverExecutionLinkRevoke[2],
          handoverExecutionLinkRevoke[3], await readJson(request), user, { siteId: handoverExecutionLinkRevoke[1] }));
      }
      const handoverRevisionAction = /^\/api\/sites\/([^/]+)\/handover\/dossiers\/([^/]+)\/revisions\/([^/]+)\/(publish|supersede)$/.exec(path);
      if (handoverRevisionAction && method === 'POST') {
        const hasBody = request.headers['content-type'] || request.headers['transfer-encoding'] ||
          Number(request.headers['content-length']) > 0;
        const input = handoverRevisionAction[4] === 'supersede' && hasBody ? await readJson(request) : {};
        const operation = handoverRevisionAction[4] === 'publish' ? publishRevision : supersedeRevision;
        const result = handoverRevisionAction[4] === 'publish'
          ? await operation(db, handoverRevisionAction[3], user,
            { siteId: handoverRevisionAction[1], dossierId: handoverRevisionAction[2] })
          : await operation(db, handoverRevisionAction[3], user, input,
            { siteId: handoverRevisionAction[1], dossierId: handoverRevisionAction[2] });
        return json(response, 201, result);
      }
      const site = /^\/api\/sites\/([^/]+)$/.exec(path);
      if (site && method === 'GET') {
        await requireRole(db, site[1], user);
        return json(response, 200, await getSite(db, site[1]));
      }
      if (site && method === 'PATCH') return json(response, 200, await updateSite(db, site[1], await readJson(request), user));
      const siteRoles = /^\/api\/sites\/([^/]+)\/roles$/.exec(path);
      if (siteRoles && method === 'GET') {
        const siteId = siteRoles[1];
        await requireRole(db, siteId, user, ['owner', 'editor']);
        const [history, active, roleTemplates] = await Promise.all([
          db.all('SELECT * FROM site_role_assignments WHERE site_id = ? ORDER BY created_at, id', siteId),
          db.all('SELECT assignment_id FROM effective_site_members WHERE site_id = ?', siteId),
          db.all('SELECT * FROM role_templates ORDER BY role_key, module, action, perimeter'),
        ]);
        const activeIds = new Set(active.map(({ assignment_id: id }) => id));
        return json(response, 200, {
          assignments: history.filter(({ id }) => activeIds.has(id)).map(publicRoleAssignment),
          history: history.map(publicRoleAssignment),
          role_templates: roleTemplates.map(template => ({ ...template, allowed: template.allowed === true || template.allowed === 1 })),
        });
      }
      if (siteRoles && method === 'POST') {
        await requireRole(db, siteRoles[1], user, ['owner']);
        const input = await readJson(request);
        const assignment = await assignRole(db, siteRoles[1], { ...input, role: input.role_key }, user);
        return json(response, 201, publicRoleAssignment(assignment));
      }
      const siteRoleAction = /^\/api\/sites\/([^/]+)\/roles\/([^/]+)\/(revoke|correct)$/.exec(path);
      if (siteRoleAction && method === 'POST') {
        const [, siteId, assignmentId, action] = siteRoleAction;
        await requireRole(db, siteId, user, ['owner']);
        const input = await readJson(request);
        let correction = input;
        if (action === 'correct') {
          const role = input.role_key !== undefined ? input.role_key : input.role;
          if (role !== undefined && !SITE_ROLE_KEYS.includes(role)) {
            throw new RepositoryError(400, 'A valid role is required.', 'VALIDATION_ERROR');
          }
          correction = { ...input, role };
        }
        const assignment = action === 'revoke'
          ? await revokeRole(db, siteId, assignmentId, input, user)
          : await correctAssignment(db, siteId, assignmentId, correction, user);
        return json(response, action === 'revoke' ? 200 : 201, publicRoleAssignment(assignment));
      }
      const siteOverrides = /^\/api\/sites\/([^/]+)\/overrides$/.exec(path);
      if (siteOverrides && method === 'POST') {
        await requireRole(db, siteOverrides[1], user, ['owner']);
        const { input, module, action } = overrideInput(await readJson(request));
        const override = await setOverride(db, siteOverrides[1], input, user);
        return json(response, 201, publicOverride(override, module, action));
      }
      const siteAssistant = /^\/api\/sites\/([^/]+)\/assistant$/.exec(path);
      if (siteAssistant && method === 'PATCH') {
        return json(response, 200, await updateSiteAssistant(db, siteAssistant[1].toLowerCase(), await readJson(request), user,
          assistantGovernance));
      }
      const siteAssistantAuthorization = /^\/api\/sites\/([^/]+)\/assistant\/authorization$/.exec(path);
      if (siteAssistantAuthorization && method === 'GET') {
        return json(response, 200, await getSiteAssistantAuthorization(db, siteAssistantAuthorization[1].toLowerCase(), user,
          assistantGovernance));
      }
      const sitePreset = /^\/api\/sites\/([^/]+)\/module-preset$/.exec(path);
      if (sitePreset && method === 'GET') {
        return json(response, 200, await getModulePreset(db, sitePreset[1].toLowerCase(), user));
      }
      if (sitePreset && method === 'PUT') {
        return json(response, 200, await updateModulePreset(db, sitePreset[1].toLowerCase(), await readJson(request), user));
      }
      const members = /^\/api\/sites\/([^/]+)\/members$/.exec(path);
      const assignable = /^\/api\/sites\/([^/]+)\/assignable$/.exec(path);
      if (assignable && method === 'GET') {
        const purpose = url.searchParams.get('purpose');
        return json(response, 200, await listAssignable(db, assignable[1], user, {
          forDeviation: purpose === 'deviation',
          forConfirmer: purpose === 'confirmer',
        }));
      }
      if (members && method === 'GET') return json(response, 200, await listMembers(db, members[1], user));
      if (members && method === 'POST') return json(response, 200, await setMember(db, members[1], await readJson(request), user));
      if (path === '/api/tasks' && method === 'GET') {
        const siteId = siteFromQuery(url, ['site_id', 'siteId', 'status', 'kind', 'closed_with_waiver', 'limit', 'offset']);
        if (siteId) {
          await requireRole(db, siteId, user);
          await requireModule(db, siteId, user, 'tasks');
        }
        return await paginatedJson(response, url, db, listTasks, countTasks, {
          siteId, status: url.searchParams.get('status'), kind: url.searchParams.get('kind'),
          closedWithWaiver: url.searchParams.get('closed_with_waiver') === 'true',
        }, user);
      }
      if (path === '/api/tasks' && method === 'POST') {
        const { input, requestHash } = await readJson(request, { includeHash: true });
        if (typeof input.siteId !== 'string' || !input.siteId.trim()) throw new RepositoryError(400, 'siteId is required.', 'VALIDATION_ERROR');
        await requireRole(db, input.siteId.trim(), user, hasTaskLocation(input) ? EDIT_ROLES : WRITE_ROLES);
        await requireModule(db, input.siteId.trim(), user, 'tasks');
        const result = await createTaskResponse(db, { ...input, actor: user.name }, {
          key: request.headers['idempotency-key'],
          requestHash: createHash('sha256').update(user.id).update(requestHash).digest('hex'),
          user,
        });
        return json(response, result.status, result.body);
      }
      const taskLocation = /^\/api\/tasks\/([^/]+)\/location$/.exec(path);
      if (taskLocation && method === 'GET') {
        return json(response, 200, await listTaskLocations(db, taskLocation[1], user));
      }
      if (taskLocation && (method === 'PUT' || method === 'DELETE')) {
        const taskId = taskLocation[1].toLowerCase();
        const remove = method === 'DELETE';
        const linkId = url.searchParams.get('linkId');
        const { input, requestHash } = remove ? { requestHash: linkId ?? '' } : await readJson(request, { includeHash: true });
        const result = await idempotentResponse(db, {
          route: `${method} /api/tasks/${taskId}/location`,
          key: request.headers['idempotency-key'],
          requestHash: createHash('sha256').update(user.id).update(requestHash).digest('hex'),
          status: remove ? 204 : 200,
          authorizeReplay: () => taskLocationWriteScope(db, taskId, user),
        }, async tx => {
          const record = await taskLocationWriteScope(tx, taskId, user, { lock: true });
          if (!remove) return setTaskLocation(tx, record, input, user);
          await removeTaskLocation(tx, record, linkId, user);
          return null;
        });
        if (result.status === 204) {
          response.writeHead(204);
          return response.end();
        }
        return json(response, result.status, result.body);
      }
      const task = /^\/api\/tasks\/([^/]+)$/.exec(path);
      if (task && method === 'PATCH') return json(response, 200, await updateTaskWbs(db, task[1], await readJson(request), user));
      if (task && method === 'GET') {
        const record = await getTask(db, task[1]);
        const role = await requireRole(db, record.site_id, user);
        await requireModule(db, record.site_id, user, 'tasks');
        return json(response, 200, taskAssignmentDetail ? await withTaskAssignmentHistory(db, record, user, role) : record);
      }
      const acceptance = /^\/api\/tasks\/([^/]+)\/acceptance$/.exec(path);
      if (acceptance && method === 'PATCH') {
        return json(response, 200, await acceptTask(db, acceptance[1], await readJson(request), user));
      }
      const transition = /^\/api\/tasks\/([^/]+)\/transition$/.exec(path);
      if (transition && method === 'POST') {
        return json(response, 200, await transitionTask(db, transition[1], await readJson(request), user));
      }
      if (path === '/api/diary' && method === 'GET') {
        const siteId = siteFromQuery(url, ['site_id', 'siteId', 'limit', 'offset']);
        if (siteId) {
          await requireRole(db, siteId, user);
          await requireModule(db, siteId, user, 'diary');
        }
        return await paginatedJson(response, url, db, listDiary, countDiary, { siteId }, user);
      }
      if (path === '/api/diary' && method === 'POST') {
        return json(response, 201, await createDiary(db, await readJson(request), user));
      }
      const diaryEntry = /^\/api\/diary\/([^/]+)$/.exec(path);
      if (diaryEntry && method === 'PATCH') {
        return json(response, 200, await updateDiary(db, diaryEntry[1], await readJson(request), user));
      }
      const diaryVersions = /^\/api\/diary\/([^/]+)\/versions$/.exec(path);
      if (diaryVersions && method === 'GET') {
        return json(response, 200, await listDiaryVersions(db, diaryVersions[1], user));
      }
      json(response, 404, errorBody('Route not found.', 'NOT_FOUND'));
    } catch (error) {
      // A failed/aborted download must not append JSON to a binary response.
      if (response.headersSent || response.destroyed) { response.destroy(); return; }
      if (error instanceof ObjectStorageError) {
        return json(response, error.status, { error: error.message, code: error.code });
      }
      if (error instanceof MailNotConfiguredError || error instanceof MailDeliveryError) {
        return json(response, 503, { error: error.message, code: error.code });
      }
      if (error instanceof RepositoryError) {
        if (error.retryAfter) response.setHeader('Retry-After', String(error.retryAfter));
        json(response, error.status, { ...errorBody(error.message, error.code),
          ...(error instanceof UnsupportedJurisdictionError ? { message: error.message } : {}),
          ...(error.limit !== undefined ? { limit: error.limit } : {}),
          ...(error.resource !== undefined ? { resource: error.resource } : {}),
          ...(path === '/api/auth/login' && error.retryAfter ? { retry_after: error.retryAfter } : {}),
        });
      } else {
        console.error('Backend request failed.');
        json(response, 500, errorBody('Internal server error.', 'INTERNAL_ERROR'));
      }
    }
  });
}
