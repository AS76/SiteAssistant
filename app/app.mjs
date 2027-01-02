import { formatDisplayNumber, formatDateInput, parseDateInput, initialView, todayActions, todayBlockedTaskMeta, todayRoleQueues, recentActions, defaultViewState, sanitizeViewState, viewStatePayload, lightTaskRows, transitionNeedsDialog, TASK_COLUMNS, REPORT_PROGRESS_COLUMNS, REPORT_DEVIATION_COLUMNS, reportProgressRows, reportDeviationRows, offlineBannerState, STATUSES, PRIORITIES, today, validDate, allowedTransitions, transitionRequirements, counts, csvCell, taskPayload, diaryPayload, transitionPayload, DEVIATION_STATUSES, groupDeviationRows, DEVIATION_MANAGEMENT_FILTER, isDeviationInManagement, deviationManagementCount, deviationStatusLabelKey, IMPACT_STATUSES, IMPACT_RESULTS, TOOL_STATUSES, TASK_KINDS, taskKindLabelKey, impactTransitions, corePermissions, filterSortRecords, impactTotals, groupBookings, weeklyBookingHours, flattenWbs, navHubs, visibleModules, toolCompanies, filterTools, toolStatusLabelKey, filterCertifications, certificationCounts, CERT_CATEGORIES, CERT_STATUSES, certCategoryLabelKey, certStatusLabelKey, HSE_TYPES, HSE_MANUAL_TYPES, HSE_SEVERITIES, filterHseEvents, hseCounts } from './domain.mjs';
import { createApi, DEFAULT_BASE_URL } from './api.mjs';
import { navLabel, renderHubBar, renderSubStrip, renderMobileNav, renderMoreMenu } from './navigation.mjs';
import { supportsPasskeys, runPasskey } from './webauthn-client.mjs';
import { messages, deviationRegistryErrorKeys, taskReconciliationErrorKeys, toolReconciliationErrorKeys, wbsPlaceErrorKeys } from './i18n.mjs';
import { mountPlaces, mountWbsPlaceLinks } from './places-ui.mjs';
import { placeBreadcrumb } from './place-selector.mjs';
import { mountTaskLocationFields } from './task-locations-ui.mjs';
import { mountRegistry } from './registry-ui.mjs';
import { resolveSessionLanguage } from './language.mjs';
import { hseAttachmentNeedsReview } from './domain.mjs';
import { hasOpenProgressSteps } from './domain.mjs';
import { taskFormalAcceptance, taskVerificationOutcome } from './domain.mjs';
import { INSPECTION_STATUSES, inspectionStatusLabelKey, filterHseAssets, sortHseAssets, hseAssetCounts, inspectionOutcomeLabelKey, inspectionModeLabelKey, inspectionItemResultLabelKey, inspectionTally, sortInspections, inspectionSuggestion, inspectionProgress, inspectionPayload, inspectionPhotoRequired } from './domain.mjs';
import { inspectionWorkflowStatusLabelKey, inspectionStatusActions } from './domain.mjs';
import { FINDING_KINDS, findingKindLabelKey, findingStatusLabelKey, findingSeverityLabelKey, findingStatusActions } from './domain.mjs';
import { deviationLinkLabel, shortReference } from './domain.mjs';
import { DASHBOARD_WIDGETS, defaultDashboardLayout, validDashboardWidgets } from './dashboard-layout.mjs';
import { expiringPanelState } from './certifications-expiring-ui.mjs';
import { declarationSection, progressStatusListMarkup, REJECT_NOTE_MIN } from './progress-declarations-ui.mjs';
import {
  canWrite as documentCanWrite, documentCreateFormMarkup, documentDetailMarkup, documentListMarkup,
} from './documents-ui.mjs';
import {
  canWrite as correspondenceCanWrite, correspondenceCreateFormMarkup, correspondenceDetailMarkup, correspondenceEventName,
  correspondenceFiltersMarkup, correspondenceListMarkup, correspondenceRecipientRowMarkup, CORRESPONDENCE_LIST_LIMIT,
} from './correspondence-ui.mjs';
import {
  qualityCanVerify, qualityCanWrite, qualityNcrCreateFormMarkup, qualityNcrDetailMarkup,
  qualityNcrFiltersMarkup, qualityNcrListMarkup, QUALITY_NCR_LIST_LIMIT,
} from './quality-ui.mjs';
import {
  QUALITY_WIR_LIST_LIMIT, wirCanVerify, wirCanWrite,
  wirCreateFormMarkup, wirDetailMarkup, wirFiltersMarkup, wirListMarkup,
} from './quality-wir-ui.mjs';
import {
  QUALITY_ITP_LIST_LIMIT, itpCanVerify, itpCanWrite, itpCreateFormMarkup, itpDetailMarkup,
  itpErrorMessage, itpFiltersMarkup, itpListMarkup,
} from './quality-itp-ui.mjs';
import {
  PUNCH_LIST_LIMIT, punchCanVerify, punchCanWrite, punchCreateFormMarkup, punchDetailMarkup,
  punchEditPayload, punchErrorMessage, punchFiltersMarkup, punchListMarkup,
} from './punch-list-ui.mjs';
import {
  LOOKAHEAD_WEEKS, WEEKLY_LIST_LIMIT, WEEKLY_NOTE_REQUIRED_REASONS, weekStart, addDays,
  weeklyStatusKey, weeklyReasonKey, weeklyFormKey, weeklyEventKey, weeklyPpcStatusKey,
  weeklyCanPropose, weeklyCanPublish, weeklyCanVerify, weeklyActions, weeklyInstantIso,
  normalizeCommitment, normalizeWeekPpc,
  weeklyPpcMarkup, weeklyWeekNavMarkup, weeklyLookaheadMarkup, weeklyListMarkup,
  weeklyDetailMarkup, weeklyCreateFormMarkup, weeklyTakeFormMarkup, weeklyOutcomeFormMarkup,
  weeklyConstraintFieldState, weeklyConstraintInput, weeklyErrorMessage, weeklyConstraintErrorMessage,
} from './weekly-commitments-ui.mjs';
import {
  exceptionsContentMarkup,
} from './exceptions-ui.mjs';
import { openDb, enqueue, listOps, replayOps, removeOp, getMirror, setMirror, purgeScope, quarantineScope, discardQuarantine, clearQuarantine, getQuarantineStatus, listQuarantineStatuses, runQuarantineMaintenance, overlayPending, scopeFor, registerSync, withSyncLock, confirmedCreation, reviseTaskLocation, taskLocationNeedsReview, reviseAttachmentProvenance, attachmentProvenanceNeedsReview, canReplayOp } from './offline.mjs';
import { migrateStorageManifest, noticeAcknowledgementKey } from './storage-manifest.mjs';

const api = createApi({ baseUrl: new URL(document.querySelector('meta[name=siteassistant-api-base]')?.content || DEFAULT_BASE_URL, location.href).href, onUnauthorized: () => { if (session) sessionExpiredNotice = true; clearSession(true); } });
const freshApi = createApi({ baseUrl: api.baseUrl, fresh: true, onUnauthorized: () => { if (session) sessionExpiredNotice = true; clearSession(true); } });
// Display preferences live in this browser: number separators, and a currency that applies
// only to amounts whose record declares one.
const PREF_KEY = 'siteassistant-prefs';
let prefs = (() => {
  const defaults = { version: 2, currency: 'EUR', separators: 'auto' };
  try {
    const stored = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
    const separator = stored?.version === 2 && ['auto', 'it', 'en'].includes(stored.separators) ? stored.separators : 'auto';
    return { ...defaults, ...stored, version: 2, separators: separator };
  } catch { return defaults; }
})();
const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch { /* private mode */ } };
savePrefs();
// Amounts carry a currency only when the record declares one: the display preference is
// never injected into a field that does not declare a currency, so the number stays neutral.
const money = (value, currency = null) => {
  if (value == null || value === '') return t('coreUnknown');
  try { return esc(formatDisplayNumber(value, { kind: 'money', language: ['it', 'en'].includes(prefs.separators) ? prefs.separators : language, currency })); }
  catch { return esc(value); }
};

let offlineScope, pendingOps = [], offline = !navigator.onLine, storageReady = false, storageError = false, swUnavailable = false, swRegistration, syncRun;
const accountChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('siteassistant-session') : null;
const accountLock = run => navigator.locks ? withSyncLock(run) : run();
const logoutKey = `logout:${api.baseUrl}`;
let logoutPending = false;
// Set when the server rejects a live session with 401: the login screen shows
// the session-expired notice and keeps pending offline operations visible
// without discarding them.
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
// The public cover's access panel is an in-page target, not a route. The router
// ignores its fragment, so a deep link keeps the default destination (Today on
// mobile) and the sign-in form instead of being rewritten to the overview.
const LOGIN_PANEL_HASH = '#login-panel';
const routeHash = hash => (hash === LOGIN_PANEL_HASH ? '' : hash);
// A revoked membership now answers 404 SITE_NOT_FOUND (F-22): treat it like 401/403 denial.
const accessDeniedError = error => Boolean(error) && (error.status === 401 || error.status === 403 || (error.status === 404 && error.code === 'SITE_NOT_FOUND'));
let session = null;
let privacyNotice = null;
const consentSatisfied = status => Boolean(status?.changeClass === 'new_consent'
  && status?.consent?.valid === true && status?.consent?.state === 'granted');
const privacyNoticeBlocked = status => Boolean(status && (status.changeClass === 'new_consent'
  ? !consentSatisfied(status)
  : (status.requiresAck === true && status.acknowledged !== true)));
// Fail closed offline and before the first status read: without a known,
// satisfied notice status no domain operation or cached view is allowed.
function privacyNoticePending() {
  return Boolean(session && !session.password_change_required
    && (!privacyNotice || privacyNoticeBlocked(privacyNotice)));
}
function privacyNoticeError() {
  const code = privacyNotice?.changeClass === 'new_consent' ? 'PRIVACY_CONSENT_REQUIRED' : 'PRIVACY_NOTICE_REACK_REQUIRED';
  return Object.assign(new Error(errorKeys[code] || code), { code });
}
// Set when the server rejects a live session with 401: the login screen shows
// the session-expired notice and keeps pending offline operations visible
// without discarding them.
let sessionExpiredNotice = false;
const LANGUAGE_KEY = 'sa-language';
let deviceLanguage, language = 'it', loginLanguage, pendingLanguage;
function interfaceLanguage({ profile, sharedDemo, chosen, pending } = {}) {
  return resolveSessionLanguage({
    profile, sharedDemo, chosen, pending, device: deviceLanguage, browser: navigator.languages?.length ? navigator.languages : navigator.language,
  });
}
function initLanguage() {
  try { deviceLanguage = localStorage.getItem(LANGUAGE_KEY); } catch { /* storage can be unavailable */ }
  language = interfaceLanguage();
}
let state = { sites: [], tasks: [], diary: [], attachments: [] }, siteId, actor = '', loading = true, loadError = null, toastTimer, modalVersion = 0;
let view = initialView({ width: window.innerWidth, hash: routeHash(location.hash) });
let filters = { search: '', status: '', person: '', priority: '', kind: '' };
let taskView = 'board';
let taskSort = defaultViewState().sort, taskColumns = [...TASK_COLUMNS];
let selectedViewId = '', savedViewsCache = null;
// A task opened from Today is a contextual selection, not a user filter. It is
// in-memory only: a reload, a site switch or the menu always start from the
// general list or the active saved view. Back replaces the selection with an
// in-memory general-list notice, so Forward never loses the context silently.
let originContext = null;
let wbsView = 'tree', wbsLoad = null;
const wbsCache = new Map();
let wbsPlaceFilter = '', linkedPlaceToOpen;
let reportDate = operationalDay(new Date(), null).date;
let reportPrintIntent = null, lastReport = null;
let assistantUsageLoad = 0, assistantUsageState = null;
const evidenceLabels = {
  evidenceExport: ['Esporta registro delle prove', 'Export evidence register'],
  evidenceCsv: ['Scarica CSV', 'Download CSV'],
  evidenceChecksum: ['Scarica SHA-256', 'Download SHA-256'],
  evidenceChecksumHint: ['L’impronta SHA-256 permette di verificare l’integrità del CSV scaricato. L’autenticazione della fonte e la certificazione del contenuto richiedono una prova separata.', 'Use the SHA-256 checksum to verify the downloaded CSV’s integrity. Source authentication and content certification require separate evidence.'],
  evidenceProvenance: ['Provenienza', 'Provenance'],
  evidenceSource: ['Sistema sorgente', 'Source system'],
  evidenceSourceInternal: ['Inserimento manuale', 'Manual entry'],
  evidenceSourceOther: ['Altro', 'Other'],
  evidenceSourceId: ['ID sorgente', 'Source ID'],
  evidenceSourceStatus: ['Stato sorgente', 'Source status'],
  evidenceExportDate: ['Data export', 'Export date'],
  evidenceLastSeen: ['Ultimo export completo', 'Last complete export'],
  evidenceTraceability: ['Tracciabilità', 'Traceability'],
  evidenceFull: ['Completa', 'Full'],
  evidencePartial: ['Parziale', 'Partial'],
  evidenceNone: ['Assente', 'None'],
  evidenceAbsence: ['Presenza nell’export', 'Export presence'],
  evidencePresent: ['Presente nell’export completo del {date} (perimetro: {scope})', 'Present in the complete export dated {date} (scope: {scope})'],
  evidenceAbsent: ['Assente dall’export completo del {date} (perimetro: {scope})', 'Absent from the complete export dated {date} (scope: {scope})'],
  evidenceCompareUnavailable: ['Confronto non disponibile', 'Comparison unavailable'],
  evidenceIncomplete: ['Ultimo export incompleto', 'Latest export is incomplete'],
  evidenceDifferentScope: ['Perimetri diversi', 'Different scopes'],
  evidenceSingleExport: ['Un solo export completo', 'Only one complete export'],
  evidenceSameDate: ['Export della stessa data', 'Exports share the same date'],
  evidenceUntracked: ['ID sorgente assente', 'Source ID unavailable'],
  evidenceNoExport: ['Nessun export registrato', 'No registered export'],
  evidenceOutsideComparison: ['Voce fuori dal confronto', 'Record outside the comparison'],
  evidenceOwner: ['Responsabile interno', 'Internal owner'],
  evidenceOwnerSince: ['Assegnato dal', 'Assigned since'],
  evidenceWithoutOwner: ['Senza responsabile', 'Without an internal owner'],
  evidenceAbsentFilter: ['Assenti da export valido', 'Absent from a comparable export'],
  evidenceAttribution: ['Attribuzione', 'Attribution'],
  evidenceCausing: ['Impresa che ha causato la deviazione', 'Company that caused the deviation'],
  evidenceResolving: ['Impresa incaricata della risoluzione', 'Company responsible for resolution'],
  evidenceUndetermined: ['Da determinare', 'Undetermined'],
  evidenceAgreed: ['Concordata', 'Agreed'],
  evidenceDisputed: ['Contestata', 'Disputed'],
  evidenceImported: ['Importazione', 'Import'],
  evidenceActionApprove: ['Approvazione', 'Approval'],
  evidenceActionStart: ['Avvio lavori', 'Work started'],
  evidenceActionDeclare: ['Dichiarazione di lavoro eseguito', 'Work declaration'],
  evidenceActionVerify: ['Verifica indipendente', 'Independent verification'],
  evidenceActionReject: ['Rifiuto', 'Rejection'],
  evidenceReopened: ['Riapertura', 'Reopening'],
  evidenceReopenCount: ['Riaperture', 'Reopenings'],
  evidenceImport: ['Importa export con provenienza', 'Import export with provenance'],
  evidenceScope: ['Perimetro', 'Scope'],
  evidenceComplete: ['Export completo per il perimetro indicato', 'Complete export for the stated scope'],
  evidenceImportHint: ['Seleziona un file XLSX con la colonna source_id e gli identificativi stabili delle deviazioni.', 'Select an XLSX file with a source_id column and stable deviation IDs.'],
  evidenceIdentityError: ['Gli ID sorgente mancanti, duplicati o ambigui richiedono riconciliazione.', 'Missing, duplicate or ambiguous source IDs require reconciliation.'],
  evidenceImportError: ['Controlla i metadati, l’impronta e le righe dell’export.', 'Check the export metadata, checksum and rows.'],
  evidenceOwnerError: ['Seleziona un membro attivo del cantiere.', 'Select an active site member.'],
  evidenceDeclared: ['Dichiarata il', 'Declared on'],
  evidenceVerified: ['Verificata il', 'Verified on'],
  evidenceAcceptance: ['Accettazione formale', 'Formal acceptance'],
  evidenceVerification: ['Verifica operativa', 'Operational verification'],
  evidenceVerificationPending: ['Verifica da registrare', 'Verification pending'],
  evidenceVerificationRecorded: ['Verifica registrata', 'Verification recorded'],
  evidenceVerificationLegacy: ['Chiusura storica senza verifica documentata', 'Historical closure without documented verification'],
  evidenceAcceptanceNotRecorded: ['Accettazione formale non registrata', 'Formal acceptance not recorded'],
  evidenceAccepted: ['Accettata', 'Accepted'],
  evidenceAcceptanceDocument: ['Documento di accettazione', 'Acceptance document'],
  evidenceAcceptanceDate: ['Data di accettazione', 'Acceptance date'],
  evidenceAcceptanceMissing: ['Per l’accettazione formale servono un allegato dell’attività e una data valida.', 'Formal acceptance requires a task attachment and a valid date.'],
  evidenceWaiver: ['Chiusura in deroga', 'Closure by waiver'],
  evidenceWaiverReason: ['Motivo della deroga (almeno 15 caratteri)', 'Waiver reason (at least 15 characters)'],
  evidenceWaiverView: ['Chiusure in deroga', 'Closures by waiver'],
  taskEvidenceRequired: ['Per chiudere, aggiungi un allegato oppure indica un motivo di deroga di almeno 15 caratteri.', 'To close this task, add an attachment or provide a waiver reason of at least 15 characters.'],
};
const t = key => Object.hasOwn(messages[language], key) ? messages[language][key]
  : Object.hasOwn(evidenceLabels, key) ? evidenceLabels[key][language === 'it' ? 0 : 1] : key;
const personName = name => esc(name || '—');
const currentSite = () => state.sites.find(site => site.id === siteId);
const siteTasks = () => state.tasks.filter(task => task.siteId === siteId);
const dateLabel = value => value && validDate(value) ? new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(`${value}T12:00:00`)) : t('noDue');
const coreDate = value => value == null || value === '' ? t('coreUnknown') : esc(dateLabel(String(value).slice(0, 10)));
const timeLabel = value => new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
function timeZoneForSite(site) {
  return site?.time_zone ?? 'UTC';
}
function operationalDay(instant = new Date(), site = currentSite()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timeZoneForSite(site),
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant);
  const { year, month, day, hour, minute } = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const date = new Date(`${year}-${month}-${day}T12:00:00Z`);
  const clock = `${hour}:${minute}`, cutoff = site?.day_cutoff_time ?? '06:00', nightStart = '18:00';
  if (clock < cutoff) date.setUTCDate(date.getUTCDate() - 1);
  const isDay = cutoff <= nightStart ? clock >= cutoff && clock < nightStart : clock >= cutoff || clock < nightStart;
  return { date: date.toISOString().slice(0, 10), shift: isDay ? 'day' : 'night' };
}
function notebookTime(value, timeZone = timeZoneForSite(currentSite())) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return '';
  const format = zone => new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone,
  }).format(new Date(value));
  let clock;
  try { clock = format(timeZone || 'UTC'); } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    clock = format('UTC');
  }
  return `<time class="num" datetime="${esc(value)}">${esc(clock)}</time>`;
}
const paths = {
  today: '<rect x="3" y="5" width="18" height="16" rx="1.5"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  bookings: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
  workforce_presence: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-13a3 3 0 0 1 0 6m1 3a4 4 0 0 1 4 4"/>',
  places: '<path d="M19 10c0 5-7 11-7 11s-7-6-7-11a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  assets: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5M12 12v9"/>',
  handover: '<path d="M5 3.5h9l5 5v12H5z"/><path d="M14 3.5v5h5M8 12h8M8 15.5h8M8 19h5"/>',
  areas: '<path d="M3.5 10.5 12 3l8.5 7.5"/><path d="M6 9.5V21h12V9.5"/><path d="M10 21v-6h4v6"/>',
  registry: '<circle cx="9" cy="7" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M17 4a3 3 0 0 1 0 6m1 3a5 5 0 0 1 3 5v2"/>',
  wbs: '<path d="M12 8v4M5 16v-4h14v4"/><rect x="9" y="3" width="6" height="5" rx="1"/><rect x="2" y="16" width="6" height="5" rx="1"/><rect x="16" y="16" width="6" height="5" rx="1"/>',
  impacts: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h4"/>',
  certifications: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 12h6m-3-3v6"/>',
  'progress': '<path d="M12 4l8.5 4.5L12 13 3.5 8.5z"/><path d="M4.5 13.5L12 17.5l7.5-4"/>',
  'logistics': '<path d="M3.5 8h17v12h-17z"/><path d="M3.5 8L5.5 4h13L20.5 8"/><path d="M12 8v12"/>',
  'deviations': '<path d="M12 4.5l8 15H4z"/><path d="M12 10v4.5"/><circle cx="12" cy="17.4" r="1" fill="currentColor" stroke="none"/>',
  'document': '<path d="M6 3.5h7.5L18 8v12.5H6z"/><path d="M13.5 3.5V8H18"/><path d="M9 12h6M9 15h4.5"/>',
  'documents': '<path d="M4 4.5h8l4 4v11H4z"/><path d="M12 4.5v4h4"/><path d="M7 12h6M7 15h6M16.5 9.5H20v11h-8"/>',
  'correspondence': '<path d="M3.5 5.5h17v11h-17z"/><path d="M3.5 6l8.5 6 8.5-6"/>',
  'itp': '<rect x="4" y="3.5" width="16" height="17" rx="1.5"/><path d="M8 8h8M8 12h5M8 16h3"/><path d="m14 16 2 2 3-4"/>',
  'punch': '<path d="M4 5.5h3M4 12h3M4 18.5h3"/><path d="M10 5.5h10M10 12h10M10 18.5h10"/><path d="m4 18.5 1 1 2-2"/>',
  'quality': '<path d="M12 3.5 20 7v6c0 4.4-3.3 7.4-8 8.8-4.7-1.4-8-4.4-8-8.8V7z"/><path d="m8.4 11.9 2.6 2.6 4.6-4.6"/>',
  'wirs': '<path d="M12 3.5 20 7v6c0 4.4-3.3 7.4-8 8.8-4.7-1.4-8-4.4-8-8.8V7z"/><path d="M9 11h6M9 14.5h4"/>',
  'client_messages': '<path d="M6 3.5h7.5L18 8v12.5H6z"/><path d="M13.5 3.5V8H18"/><path d="M9 12h6M9 15h4.5"/>',
  'photo': '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.1" fill="currentColor" stroke="none"/><path d="M4.5 17l5-5 3.5 3.5 3-3 4 4"/>',
  'diary-next': '<path d="M5 19l.9-3.7L16.3 4.9a1.5 1.5 0 012.1 0l.7.7a1.5 1.5 0 010 2.1L8.7 18.1z"/><path d="M14.6 6.6l2.8 2.8"/>',
  'hse': '<path d="M7 13.5a5 5 0 013.4-4.7V6.5h3.2v2.3A5 5 0 0117 13.5"/><path d="M3.5 13.5h17"/><path d="M6 17h12"/>',
  reporting: '<path d="M4 3h16v18H4zM8 16v-4m4 4V8m4 8v-6"/>',
  inspectionFailed: '<circle cx="12" cy="12" r="9"/><path d="m8 8 8 8m0-8-8 8"/>',
  inspectionNever: '<circle cx="12" cy="12" r="9"/><path d="M9.5 8a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4m0 4h.01"/>',
  overview:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  sites:'<path d="M3 21h18M5 21V7l7-4 7 4v14M9 9h1m4 0h1M9 13h1m4 0h1M10 21v-4h4v4"/>',
  'tasks': '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 12.3l2.8 2.8L16.5 9"/>',
  'diary': '<path d="M4 5.6A1.6 1.6 0 015.6 4H11v16H5.6A1.6 1.6 0 014 18.4z"/><path d="M20 5.6A1.6 1.6 0 0018.4 4H13v16h5.4A1.6 1.6 0 0020 18.4z"/>',
  tools:'<path d="m14.7 6.3-2.3 2.3-3-3 2.3-2.3a4 4 0 0 0-5.4 5.4L3 12l3 3 6.3-6.3a4 4 0 0 0 5.4 2.3Z"/><path d="m13 15 6 6M15 13l6 6"/>',
  execution:'<path d="m8 5 11 7-11 7V5Z"/>',review:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',closed:'<circle cx="12" cy="12" r="9"/><path d="m7 12 3 3 7-7"/>',overdue:'<path d="m12 3 10 18H2L12 3Zm0 6v5m0 3h.01"/>',
};
const icon = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[key] || paths.tasks}</svg>`;
const badgeGlyphs = {
  todo: '○', open: '○', draft: '○', in_progress: '▶', work_completed: '◆', to_verify: '◆',
  blocked: '▲', rejected: '▲', closed: '✓', approved: '◆', available: '✓', in_use: '▶',
  maintenance: '▲', urgent: '▲', high: '▲', retired: '◇', cancelled: '◇',
};
const badge = (status, label = t(status)) => `<span class="badge ${esc(status)}">${badgeGlyphs[status] ? `<span class="badge-glyph" aria-hidden="true">${badgeGlyphs[status]}</span> ` : ''}${esc(label)}</span>`;
const taskStatusLabel = status => t(status === 'closed' ? 'notebookClosed' : status);
const formalAcceptanceLabel = task => t(taskFormalAcceptance(task) === 'accepted' ? 'evidenceAccepted' : 'evidenceAcceptanceNotRecorded');
const priorityBadge = priority => priority !== 'normal' ? `<span class="badge ${esc(priority)}"><span class="badge-glyph" aria-hidden="true">${priority === 'urgent' ? '▲' : '◆'}</span> ${esc(t(priority))}</span>` : '';
const button = (key, command, extra = '', css = '') => `<button type="button" class="${css}" data-command="${command}" ${extra}>${t(key)}</button>`;
const assignmentKind = kind => t({ person: 'taskAssignmentPerson', team: 'taskAssignmentTeam', company: 'company' }[kind]);
const assignmentName = target => `${esc(target.name)} · ${esc(assignmentKind(target.kind))}`;
const assignmentOptions = records => `<option value="">${t('responsibleChoose')}</option>` + records.map((target, index) =>
  `<option value="${index}">${assignmentName(target)} · ${esc(target.id)}</option>`).join('');
const assignmentAction = (recordId, field) => `data-id="${esc(recordId)}" data-field="${esc(field)}"`;
function toast(message) {
  clearTimeout(toastTimer); $('#toast').textContent = message; $('#toast').hidden = false;
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 5000);
}
const errorKeys = {
  HANDOVER_REVISION_IMMUTABLE: 'handoverFrozen',
  HANDOVER_REVISION_CONFLICT: 'handoverConflict',
  HANDOVER_REVISION_IN_USE: 'handoverAttachmentInUse',
  HANDOVER_REVISION_NOT_CURRENT: 'handoverNotCurrent',
  HANDOVER_SUPERSEDES_INVALID: 'handoverSupersedesInvalid',
  HANDOVER_SUPERSEDES_REQUIRED: 'handoverSupersedesRequired',
  HANDOVER_REVISION_NOT_PUBLISHED: 'handoverExportDraft',
  HANDOVER_EXPORT_TOO_LARGE: 'handoverExportTooLarge',
  HANDOVER_DOSSIER_NOT_FOUND: 'handoverExportDossierGone',
  HANDOVER_REVISION_NOT_FOUND: 'handoverExportRevisionGone',
  STORAGE_UNAVAILABLE: 'handoverExportStorage',
  AUDIT_UNAVAILABLE: 'handoverExportAudit',
  ATTESTATION_REVISION_NOT_PUBLISHED: 'attestationNotPublished',
  ATTESTATION_REVISION_SUPERSEDED: 'attestationSuperseded',
  ATTESTATION_REVISION_CHANGED: 'attestationRevisionChanged',
  ATTESTATION_SET_COMPLETE: 'attestationSetReached',
  ATTESTATION_DUPLICATE: 'attestationDuplicate',
  ATTESTATION_REQUIREMENT_LOCKED: 'attestationRequirementLocked',
  REAUTHENTICATION_REQUIRED: 'attestationReauthRequired',
  REAUTHENTICATION_FAILED: 'attestationReauthFailed',
  REGISTRY_AUTHORITY_REQUIRED: 'attestationAuthorityRequired',
  incomplete_restrictions: 'releaseIncomplete',
  EXECUTION_LINK_EXISTS: 'executionLinkExists',
  EXECUTION_LINK_NOT_ACTIVE: 'executionLinkNotActive',
  EXECUTION_LINK_NOT_FOUND: 'executionLinkGone',
  invalid_scope: 'executionLinkInvalidScope',
  revision_not_current: 'executionLinkRevisionNotCurrent',
  release_prerequisite_not_met: 'executionLinkNotMet',
  invalid_attestations: 'releaseInvalidAttestations',
  invalid_perimeter: 'releaseInvalidPerimeter',
  unauthorized_role: 'releaseUnauthorizedRole',
  RELEASE_ALREADY_REVOKED: 'stateAlreadyRevoked',
  RELEASE_DECISION_NOT_CURRENT: 'stateDecisionNotCurrent',
  RELEASE_NOT_RELEASED: 'stateNotReleasedError',
  RELEASE_DECISION_NOT_FOUND: 'stateDecisionGone',
  MOTIVATION_REQUIRED: 'diaryMotivationHint',
  ATTACHMENT_PROVENANCE_REQUIRED: 'attachmentProvenanceRequired',
  ATTACHMENT_ASSET_INACTIVE: 'taskLocationUnavailable',
  PLACE_ARCHIVED: 'taskLocationUnavailable', REFERENCE_NOT_FOUND: 'taskLocationUnavailable',
  CROSS_SITE_REFERENCE: 'taskLocationUnavailable', TASK_LOCATION_ASSET_INACTIVE: 'taskLocationUnavailable',
  TASK_LOCATION_CHANGED: 'taskLocationChanged', TASK_LOCATION_NOT_FOUND: 'taskLocationChanged',
  TASK_CLOSURE_EVIDENCE_REQUIRED: 'taskEvidenceRequired', TASK_ACCEPTANCE_EVIDENCE_REQUIRED: 'evidenceAcceptanceMissing',
  DEVIATION_OWNER_INVALID: 'evidenceOwnerError', DEVIATION_IDENTITY_UNRESOLVED: 'evidenceIdentityError',
  DEVIATION_EXPORT_META_INVALID: 'evidenceImportError', DEVIATION_EXPORT_INVALID: 'evidenceImportError',
  DEVIATION_EXPORT_CHECKSUM_MISMATCH: 'evidenceImportError', SHIPMENT_NOT_FOUND: 'shpNotFound', SHIPMENT_DUPLICATE_NUMBER: 'shpDuplicateNumber', SHIPMENT_PACKAGE_NOT_FOUND: 'shpPackageUnavailable', SHIPMENT_PACKAGE_SITE_MISMATCH: 'shpPackageUnavailable', SHIPMENT_PACKAGE_TAKEN: 'shpPackageTaken', SHIPMENT_STATUS_CONFLICT: 'shpStatusConflict', SHIPMENT_ITEM_NOT_FOUND: 'shpItemNotFound', PACKAGE_NOT_FOUND: 'pkgNotFound', PACKAGE_ITEM_NOT_FOUND: 'poItemNotFound', PACKAGE_DUPLICATE_NUMBER: 'pkgDuplicateNumber', PACKAGE_QUANTITY_EXCEEDED: 'pkgQuantityExceeded', PACKAGE_STATUS_CONFLICT: 'pkgStatusConflict', PO_STATUS_CONFLICT: 'poStatusConflict', PO_DUPLICATE_NUMBER: 'poDuplicateNumber', PO_DUPLICATE_LINE: 'poDuplicateLine', PO_NOT_FOUND: 'poNotFound', PO_ITEM_NOT_FOUND: 'poItemNotFound', HSE_INVALID: 'hseInvalid', HSE_FORBIDDEN: 'forbidden', HSE_NOT_FOUND: 'hseNotFound', MODULE_FORBIDDEN: 'moduleUnavailable', ACCESS_INVALID: 'accessInvalid', LAYOUT_INVALID: 'layoutInvalid', MAP_INVALID: 'importMappingInvalid', PREVIEW_MISMATCH: 'importPreviewStale', PREVIEW_EXPIRED: 'importPreviewStale', VIEW_NAME_TAKEN: 'viewNameTaken', VIEW_NOT_FOUND: 'viewNotFound', VIEW_FORBIDDEN: 'forbidden', VIEW_INVALID: 'viewInvalid', TOOL_NOT_FOUND: 'toolNotFound', TOOL_FORBIDDEN: 'forbidden', TOOL_INVALID: 'toolInvalid', VALIDATION_ERROR: 'invalidData', TIME_BOOKING_NOT_FOUND: 'coreRecordGone', WORK_DAY_NOT_FOUND: 'coreRecordGone', SITE_PROGRESS_ITEM_NOT_FOUND: 'coreRecordGone', DEVIATION_NOT_FOUND: 'coreRecordGone', COST_IMPACT_NOT_FOUND: 'coreRecordGone', TIME_BOOKING_DUPLICATE: 'coreDuplicateBooking', TIME_BOOKING_SITE_MISMATCH: 'coreSiteMismatch', COST_IMPACT_CONFLICT: 'coreImpactConflict', SHARED_DEMO_PREFERENCE: 'sharedDemoPreference', MAIL_NOT_CONFIGURED: 'mailUnavailable', MAIL_UNAVAILABLE: 'mailUnavailable', ACCESS_REQUESTS_CLOSED: 'accessRequestsClosed', PRIVACY_NOTICE_UNAVAILABLE: 'signupPrivacyUnavailable', PRIVACY_NOTICE_REACK_REQUIRED: 'privacyReackRequired', PRIVACY_NOTICE_CHANGED: 'privacyNoticeChanged', PRIVACY_NOTICE_ACKNOWLEDGEMENT_REQUIRED: 'privacyAckRequired', PRIVACY_CONSENT_REQUIRED: 'privacyConsentRequired', PRIVACY_CONSENT_CHANGED: 'privacyConsentChanged', PRIVACY_CONSENT_INVALID: 'privacyConsentInvalid', PRIVACY_CONSENT_DECISION_REQUIRED: 'privacyConsentDecisionRequired', PRIVACY_CONSENT_UNAVAILABLE: 'privacyConsentUnavailable', PRIVACY_CONSENT_NOT_REQUIRED: 'privacyConsentNotRequired', DUPLICATE_SITE_CODE: 'duplicateCode', DUPLICATE_DIARY: 'duplicateDiary', SEPARATE_PEOPLE_REQUIRED: 'separatePeople', INVALID_TRANSITION: 'actionDenied', VERIFIER_REQUIRED: 'verifierRequired', NOTE_REQUIRED: 'noteRequired', REASON_REQUIRED: 'reasonRequired', PROGRESS_DECLARATION_CONFLICT: 'progressDeclarationConflict', PROGRESS_DECLARATION_OUTSIDE_PERIMETER: 'progressDeclarationOutsidePerimeter', PROGRESS_DECLARATION_SELF_VERIFY: 'progressDeclarationSelfVerify', PROGRESS_DECLARATION_ITEM_RETIRED: 'progressDeclarationItemRetired', PROGRESS_DECLARATION_NOT_FOUND: 'progressDeclarationNotFound', ROLE_FORBIDDEN: 'forbidden', DOCUMENT_REVISION_FILE_REQUIRED: 'documentsErrorFileRequired', DOCUMENT_REVISION_ALREADY_ISSUED: 'documentsErrorAlreadyIssued', DOCUMENT_REVISION_OUT_OF_ORDER: 'documentsErrorOutOfOrder', DOCUMENT_WITHDRAWN: 'documentsErrorWithdrawn', DOCUMENT_REVISION_FROZEN: 'documentsErrorFrozen', DOCUMENT_NUMBER_EXISTS: 'documentsErrorNumberExists', CORRESPONDENCE_CONFLICT: 'correspondenceErrorConflict', CORRESPONDENCE_LOCKED: 'correspondenceErrorLocked', CORRESPONDENCE_ALREADY_TRANSMITTED: 'correspondenceErrorAlreadyTransmitted', CORRESPONDENCE_INVALID_TRANSITION: 'correspondenceErrorInvalidTransition', CORRESPONDENCE_NOT_ANSWERABLE: 'correspondenceErrorNotAnswerable', CORRESPONDENCE_ITEMS_REQUIRED: 'correspondenceErrorItemsRequired', CORRESPONDENCE_RECIPIENT_REQUIRED: 'correspondenceErrorRecipientRequired', CORRESPONDENCE_REVISION_NOT_ISSUED: 'correspondenceErrorRevisionNotIssued', CORRESPONDENCE_NOT_TRANSMITTAL: 'correspondenceErrorNotTransmittal', CORRESPONDENCE_NUMBER_EXISTS: 'correspondenceErrorNumberExists', QUALITY_NCR_CONFLICT: 'qualityErrorConflict', QUALITY_NCR_TRANSITION: 'qualityErrorTransition', QUALITY_NCR_SELF_ACCEPT: 'qualityErrorSelfAccept', QUALITY_NCR_SELF_VERIFY: 'qualityErrorSelfVerify', QUALITY_NCR_EVIDENCE_REQUIRED: 'qualityErrorEvidenceRequired', QUALITY_NCR_EVIDENCE_FROZEN: 'qualityErrorEvidenceFrozen', QUALITY_NCR_NOT_FOUND: 'qualityErrorNotFound', QUALITY_NCR_LOCKED: 'qualityErrorLocked', QUALITY_NCR_INCOMPLETE: 'qualityErrorIncomplete', QUALITY_NCR_PLACE_NOT_FOUND: 'qualityErrorReference', QUALITY_NCR_ASSET_NOT_FOUND: 'qualityErrorReference', QUALITY_NCR_COMPANY_NOT_FOUND: 'qualityErrorReference', QUALITY_NCR_REVISION_NOT_FOUND: 'qualityErrorReference', QUALITY_NCR_REVISION_NOT_ISSUED: 'qualityErrorRevisionNotIssued', QUALITY_NCR_NUMBER_EXISTS: 'qualityErrorNumberExists', QUALITY_NCR_FORBIDDEN: 'qualityErrorForbidden',
  QUALITY_WIR_CONFLICT: 'wirErrorConflict', QUALITY_WIR_TRANSITION: 'wirErrorTransition',
  QUALITY_WIR_SELF_INSPECT: 'wirErrorSelfInspect', QUALITY_WIR_EVIDENCE_FROZEN: 'wirErrorEvidenceFrozen',
  QUALITY_WIR_NOT_FOUND: 'wirErrorNotFound', QUALITY_WIR_NUMBER_EXISTS: 'wirErrorNumberExists',
  QUALITY_WIR_PLACE_NOT_FOUND: 'wirErrorReference', QUALITY_WIR_ASSET_NOT_FOUND: 'wirErrorReference',
  QUALITY_WIR_REVISION_NOT_FOUND: 'wirErrorReference', QUALITY_WIR_REVISION_NOT_ISSUED: 'wirErrorRevisionNotIssued',
  QUALITY_WIR_SUPERSEDES_NOT_FOUND: 'wirErrorReference', QUALITY_WIR_NCR_INVALID: 'wirErrorReference',
  QUALITY_WIR_ITP_POINT_NOT_FOUND: 'wirErrorItpPointNotFound',
  QUALITY_WIR_ITP_POINT_MISMATCH: 'wirErrorItpPointMismatch',
  QUALITY_WIR_FORBIDDEN: 'wirErrorForbidden',
  ITP_HOLD_WIR_REQUIRED: 'itpErrorHoldWirRequired',
  ITP_POINT_CONFLICT: 'itpErrorConflict', ITP_POINT_TRANSITION: 'itpErrorTransition',
  ITP_POINT_LOCKED: 'itpErrorLocked', ITP_POINT_LINK_IMMUTABLE: 'itpErrorLinkImmutable',
  ITP_POINT_LINK_HAS_WIRS: 'itpErrorLinkHasWirs',
  ITP_POINT_CREATOR_EXCLUDED: 'itpErrorCreatorExcluded', ITP_POINT_NOT_FOUND: 'itpErrorNotFound',
  ITP_POINT_PROGRESS_ITEM_NOT_FOUND: 'itpErrorProgressItem',
  ITP_POINT_PLACE_NOT_FOUND: 'itpErrorReference', ITP_POINT_REVISION_NOT_FOUND: 'itpErrorReference',
  PUNCH_ITEM_BLOCKING: 'punchErrorBlocking',
  ASSISTANT_AUTHORIZATION_REQUIRED: 'aiErrorAuthorizationRequired',
  ASSISTANT_AUTHORIZATION_STALE: 'aiErrorAuthorizationStale',
  SESSION_NOT_FOUND: 'sessionsGoneError', SESSION_CURRENT_LOGOUT_REQUIRED: 'sessionCurrentLogoutRequired',
  SHARED_DEMO_SESSIONS: 'sessionsUnavailable' };
// A version/concurrency conflict says the record changed between read and write,
// not what the error meant. Codes that carry a business meaning keep their own
// message via errorKeys; anything else stale-version-shaped gets the shared
// version-conflict copy, instead of falling through to the generic apiError.
const versionConflictPattern = /^(?:STALE_VERSION|VERSION_MISMATCH|VERSION_CONFLICT|CONCURRENT_MODIFICATION|CONFLICT)$/;
function isVersionConflict(error) {
  const code = error?.code;
  if (typeof code !== 'string' || !code) return false;
  if (errorKeys[code]) return false;
  return versionConflictPattern.test(code) || code.endsWith('_CONFLICT');
}
function errorMessage(error) { if (error.code === 'PASSWORD_CHANGE_REQUIRED') return t('passwordChangeNotice'); if (error.code === 'MODULE_FORBIDDEN') return t('moduleUnavailable'); if (error.code === 'SHARED_DEMO_SESSIONS') return t('sessionsUnavailable'); if (error.code === 'PAGINATION_LIMIT') return t('paginationLimit'); const statusKey = ({ 401: error.code === 'INVALID_CREDENTIALS' ? 'invalidCredentials' : 'authRequired', 403: 'forbidden', 429: 'rateLimited' })[error.status]; if (statusKey) return t(statusKey); if (isVersionConflict(error)) return t('versionConflict'); return t(errorKeys[error.code] || (error.message in messages[language] ? error.message : 'apiError')); }
const wbsPlaceErrorMessage = error => wbsPlaceErrorKeys[error.code] ? t(wbsPlaceErrorKeys[error.code]) : errorMessage(error);
function clearSession(invalidate = false) {
  reportPrintIntent = null; lastReport = null;
  originContext = null;
  resetSavedViews();
  overviewCache.clear();
  siteRolesCache.clear();
  wbsCache.clear(); wbsLoad = null; resetCore();
  documentsCache.clear(); documentsLoading.clear();
  correspondenceCache.clear(); correspondenceLoading.clear();
  qualityCache.clear(); qualityLoading.clear();
  if (typeof qualityReferenceCache !== 'undefined') qualityReferenceCache.clear();
  if (typeof qualityReferenceLoading !== 'undefined') qualityReferenceLoading.clear();
  wirCache.clear(); wirLoading.clear(); wirPlacesCache.clear(); wirNcrCache.clear();
  if (typeof wirReferenceCache !== 'undefined') wirReferenceCache.clear();
  if (typeof wirReferenceLoading !== 'undefined') wirReferenceLoading.clear();
  if (typeof itpCache !== 'undefined') { itpCache.clear(); itpLoading.clear(); }
  if (typeof itpReferenceCache !== 'undefined') itpReferenceCache.clear();
  if (typeof itpReferenceLoading !== 'undefined') itpReferenceLoading.clear();
  if (typeof punchCache !== 'undefined') { punchCache.clear(); punchLoading.clear(); punchEpoch++; }
  if (typeof punchReferenceCache !== 'undefined') punchReferenceCache.clear();
  if (typeof punchReferenceLoading !== 'undefined') punchReferenceLoading.clear();
  if (typeof weeklyCache !== 'undefined') { weeklyCache.clear(); weeklyLoading.clear(); }
  if (typeof lookaheadDetailCache !== 'undefined') lookaheadDetailCache.clear();
  if (typeof lookaheadMembersCache !== 'undefined') lookaheadMembersCache.clear();
  if (typeof lookaheadEpoch !== 'undefined') lookaheadEpoch += 1;
  if (typeof lookaheadDetailId !== 'undefined') lookaheadDetailId = null;
  if (typeof lookaheadDetailNotice !== 'undefined') lookaheadDetailNotice = '';
  if (typeof lookaheadOffset !== 'undefined') lookaheadOffset = 0;
  if (typeof lookaheadPublishKey !== 'undefined') lookaheadPublishKey = null;
  if (typeof invalidateExceptions === 'function') { invalidateExceptions(); exceptionsFilters = { scopeAll: false, rule: '', urgency: '' }; }
  session = null; privacyNotice = null; pendingLanguage = undefined; language = interfaceLanguage(); actor = ''; siteId = undefined; loadError = null; offlineScope = undefined; if (!sessionExpiredNotice) pendingOps = [];
  state = { sites: [], tasks: [], diary: [], attachments: [] };
  filters = { search: '', status: '', person: '', priority: '', kind: '' };
  closeModal();
  if (invalidate) {
    sessionInvalidations += 1;
    void accountLock(forgetActive)
      .then(() => (storageReady ? refreshLeaseState() : null))
      .catch(() => { storageError = true; })
      .finally(() => {
        sessionInvalidations = Math.max(0, sessionInvalidations - 1);
        if (!session) render();
      });
  }
  if (!loading) render();
}
// Counts pending 401 invalidations (quarantine cleanup + lease refresh). The
// login cover stays a non-interactive loading state until every cleanup has
// painted its final device-lock entries, so a late render cannot replace the
// form after the user starts typing.
let sessionInvalidations = 0;
async function forgetActive() {
  const active = storageReady ? await getMirror('active') : null;
  if (storageReady) {
    if (active?.scope && (await listOps(active.scope)).length === 0) {
      await purgeScope(active.scope);
    } else {
      if (active?.scope) await quarantineScope(active.scope);
      await setMirror('active', null);
    }
  }
  if ('caches' in window) for (const key of await caches.keys()) if (key.startsWith('siteassistant-v') && key.includes('-data-')) await caches.delete(key);
}
// Boot/lifecycle quarantine lease maintenance: expire out-of-date quarantined
// scopes and remove their scoped API data cache when the browser supports the
// Cache API. Expiry happens only when the application opens the offline store
// on this device; a disconnected device is never wiped by the server.
async function runLeaseMaintenance() {
  if (!storageReady) return { migrated: [], expired: [] };
  const report = await runQuarantineMaintenance();
  if ('caches' in window && report.expired.length) {
    for (const scope of report.expired) {
      const suffix = `-data-${encodeURIComponent(scope)}`;
      try {
        for (const key of await caches.keys()) if (key.startsWith('siteassistant-v') && key.endsWith(suffix)) await caches.delete(key);
      } catch { storageError = true; }
    }
  }
  return report;
}
// Status of the scope locked on this device, shown on the login screen before
// valid access resumes: remaining lease time, or the fact that it expired and
// was discarded when the store was opened. Quarantined scopes are listed
// independently of the device lock: a fresh 401 or an online logout after
// server revocation leaves markers and a queue without a persisted lock.
let deviceLockStatus = null;
let quarantineEntries = [];
async function refreshLeaseState() {
  if (!storageReady) { deviceLockStatus = null; quarantineEntries = []; return; }
  const previous = deviceLockStatus;
  const report = await runLeaseMaintenance();
  const lockedScope = deviceLocked();
  quarantineEntries = await listQuarantineStatuses();
  if (!lockedScope) {
    // Online logout after pending work or a fresh 401 quarantines without a
    // persisted device lock: keep the expiry notice even when later refreshes
    // report nothing new, until a verified session or a new lock replaces it.
    deviceLockStatus = report.expired.length || previous?.expired
      ? { scope: null, expired: true }
      : null;
    return;
  }
  if (report.expired.includes(lockedScope) || (previous?.expired && previous.scope === lockedScope)) {
    deviceLockStatus = { scope: lockedScope, expired: true };
    return;
  }
  const status = await getQuarantineStatus(lockedScope);
  deviceLockStatus = status ? { scope: lockedScope, expiresAt: status.expiresAt, remainingMs: status.remainingMs } : null;
}
function deviceLockHtml() {
  const lockedScope = deviceLocked();
  const status = lockedScope && deviceLockStatus?.scope === lockedScope ? deviceLockStatus : null;
  const unlockedExpired = !lockedScope && deviceLockStatus?.expired === true;
  const entries = quarantineEntries || [];
  const rows = [];
  const lockedRendered = Boolean(lockedScope && (status?.expired || status?.remainingMs != null));
  if ((lockedScope && status?.expired) || unlockedExpired) {
    rows.push(`<div class="device-lock" role="status" data-device-lock="expired"><p data-login-text="deviceLockExpired">${esc(t('deviceLockExpired'))}</p></div>`);
  } else if (lockedScope && status?.remainingMs != null) {
    const days = Math.max(1, Math.ceil(status.remainingMs / (24 * 60 * 60 * 1000)));
    rows.push(`<div class="device-lock" role="status" data-device-lock="remaining">
      <p data-login-text="deviceLockRemaining" data-login-days="${days}">${esc(t('deviceLockRemaining').replace('{days}', days))}</p>
      <button type="button" class="text-button" data-command="discard-lock" data-id="${esc(lockedScope)}" data-login-text="deviceLockDiscard">${esc(t('deviceLockDiscard'))}</button>
    </div>`);
  }
  for (const entry of entries) {
    if (!entry?.scope || (lockedRendered && entry.scope === lockedScope)) continue;
    const days = Math.max(1, Math.ceil((entry.remainingMs ?? 0) / (24 * 60 * 60 * 1000)));
    rows.push(`<div class="device-lock" role="status" data-device-lock="quarantine">
      <p data-login-text="deviceLockRemaining" data-login-days="${days}">${esc(t('deviceLockRemaining').replace('{days}', days))}</p>
      <button type="button" class="text-button" data-command="discard-lock" data-id="${esc(entry.scope)}" data-login-text="deviceLockDiscard">${esc(t('deviceLockDiscard'))}</button>
    </div>`);
  }
  if (lockedScope && !lockedRendered && !entries.some(entry => entry?.scope === lockedScope)) {
    rows.push(`<div class="device-lock" role="status" data-device-lock="unknown"><p data-login-text="deviceLocked">${esc(t('deviceLocked'))}</p></div>`);
  }
  return rows.join('');
}
async function discardDeviceLock(scope) {
  if (!scope) return;
  let discarded = false;
  await accountLock(async () => {
    if (storageReady) discarded = await discardQuarantine(scope) === true;
    if (discarded && 'caches' in window) {
      const suffix = `-data-${encodeURIComponent(scope)}`;
      try {
        for (const key of await caches.keys()) if (key.startsWith('siteassistant-v') && key.endsWith(suffix)) await caches.delete(key);
      } catch { storageError = true; }
    }
  });
  if (!discarded) {
    try { await refreshLeaseState(); } catch { /* keep the current lock screen */ }
    render();
    return;
  }
  if (deviceLocked() === scope) {
    clearDeviceLock();
    deviceLockStatus = null;
  } else if (deviceLockStatus?.scope === scope) deviceLockStatus = null;
  quarantineEntries = (quarantineEntries || []).filter(entry => entry.scope !== scope);
  pendingOps = (pendingOps || []).filter(op => op.scope !== scope);
  render();
  toast(t('deviceLockDiscarded'));
}
async function flushLogout() {
  if (!logoutPending && !(storageReady && await getMirror(logoutKey))) return;
  try { await api.logout(); }
  catch (error) { if (error.status !== 401) throw error; }
  if (storageReady) await setMirror(logoutKey, null);
  logoutPending = false;
}
async function logout() {
  try {
    await accountLock(async () => {
      const active = storageReady ? await getMirror('active') : null;
      const scope = offlineScope ?? active?.scope;
      if (storageReady && scope && (await listOps(scope)).length) {
        await quarantineScope(scope);
        if (storageReady) await setMirror('active', null);
        if ('caches' in window) {
          for (const key of await caches.keys()) if (key.startsWith('siteassistant-v') && key.includes('-data-')) await caches.delete(key);
        }
        const status = storageReady ? await getQuarantineStatus(scope) : null;
        deviceLockStatus = status ? { scope, expiresAt: status.expiresAt, remainingMs: status.remainingMs } : null;
        quarantineEntries = storageReady ? await listQuarantineStatuses() : [];
        setDeviceLock(scope); clearSession(); accountChannel?.postMessage('changed');
        // Keep the queued work, but remember that the server session must still
        // be revoked as soon as the network returns. The intent is persisted so
        // an offline reload cannot leave the cookie alive on the server.
        logoutPending = true;
        if (storageReady) await setMirror(logoutKey, true);
        if (navigator.onLine) {
          try {
            await flushLogout(); clearDeviceLock(); deviceLockStatus = null;
            render();
          } catch { /* keep the local lock and retry when the network returns */ }
        }
        toast(t('deviceLocked'));
        return;
      }
      const current = !active || active.scope === scope;
      if (storageReady) await purgeScope(scope, current ? logoutKey : undefined);
      clearDeviceLock(); deviceLockStatus = null;
      quarantineEntries = storageReady ? await listQuarantineStatuses() : [];
      if ('caches' in window && scope) {
        const suffix = `-data-${encodeURIComponent(scope)}`;
        try {
          for (const key of await caches.keys()) if (key.startsWith('siteassistant-v') && key.endsWith(suffix)) await caches.delete(key);
        } catch { storageError = true; }
      }
      clearSession(); accountChannel?.postMessage('changed');
      if (!current) return;
      logoutPending = !storageReady;
      if (navigator.onLine) await flushLogout();
    });
  } catch (error) { toast(errorMessage(error)); }
}
async function persistState() {
  if (!storageReady || !offlineScope || (await getMirror('active'))?.scope !== offlineScope) return;
  await setMirror(`state:${offlineScope}`, {
    ...state,
    tasks: state.tasks.filter(item => !item.localOnly), diary: state.diary.filter(item => !item.localOnly),
    attachments: (state.attachments || []).filter(item => !item.localOnly),
  });
}
async function refreshPending() {
  // Session expiry: keep the queue we know about instead of replacing it with
  // an empty list (which would drop the badge on the login screen).
  if (sessionExpiredNotice && pendingOps.length) { state = overlayPending(state, pendingOps); return; }
  pendingOps = storageReady && offlineScope ? await listOps(offlineScope) : [];
  state = overlayPending(state, pendingOps);
}
async function loadPages(load) {
  const rows = [], limit = 200;
  for (let offset = 0; ; offset += limit) {
    const page = await load(offset ? { offset } : {});
    rows.push(...page);
    if (page.length < limit) return rows;
  }
}
async function saveLanguagePreference() {
  const choice = pendingLanguage;
  const user = session?.user;
  if (!choice || choice.userId !== user?.id || user.shared_demo !== false) return;
  if (user.language === choice.language) {
    pendingLanguage = undefined;
    return;
  }
  try {
    const { user: updated } = await api.updatePreferences({ language: choice.language });
    if (session?.user.id !== choice.userId) return;
    session.user = updated;
    if (pendingLanguage === choice) pendingLanguage = undefined;
    // The notice summary is localized by the server for the profile language:
    // refresh it after the preference changed so the blocking banner follows.
    if (navigator.onLine && typeof freshApi.privacyNoticeStatus === 'function') {
      try {
        const status = await freshApi.privacyNoticeStatus(language);
        if (session?.user.id === choice.userId) privacyNotice = status;
      } catch { /* keep the previous status; the gate stays fail-closed */ }
    }
    if (session?.user.id !== choice.userId) return;
    if (storageReady && offlineScope && (await getMirror('active'))?.scope === offlineScope) {
      await setMirror('active', { scope: offlineScope, baseUrl: api.baseUrl, session, privacyNotice });
    }
    if (!loading) render();
  } catch (error) {
    if (session?.user.id === choice.userId) toast(errorMessage(error));
  }
}

async function loadData({ signedIn = false } = {}) {
  coreCache.clear(); overviewCache.clear(); siteRolesCache.clear();
  loading = true; loadError = null; render();
  if (deviceLocked()) {
    try { await refreshLeaseState(); }
    catch { deviceLockStatus = null; quarantineEntries = []; }
    if (navigator.onLine) {
      try {
        await api.logout();
        const expiredNotice = deviceLockStatus?.expired === true;
        clearDeviceLock();
        deviceLockStatus = expiredNotice ? { scope: null, expired: true } : null;
      } catch { /* remain locally locked */ }
    }
    if (deviceLocked()) {
      session = null; state = { sites: [], tasks: [], diary: [], attachments: [] };
      loading = false; render(); return;
    }
  }
  try {
    await accountLock(async () => {
      if (logoutPending || (storageReady && await getMirror(logoutKey))) {
        if (navigator.onLine) await flushLogout().catch(() => {});
        return;
      }
      let active = storageReady ? await getMirror('active') : null;
      try {
        session = await freshApi.me(); actor = session.user.name; offline = false; sessionExpiredNotice = false; deviceLockStatus = null;
        if (pendingLanguage?.userId !== session.user.id) pendingLanguage = undefined;
        const chosen = signedIn ? loginLanguage : null;
        loginLanguage = undefined;
        if (chosen) pendingLanguage = { userId: session.user.id, language: chosen };
        language = interfaceLanguage({
          profile: session.user.language, sharedDemo: session.user.shared_demo,
          chosen, pending: pendingLanguage?.language,
        });
        offlineScope = scopeFor(api.baseUrl, session.user.id, session.user.demo_sandbox);
        privacyNotice = typeof freshApi.privacyNoticeStatus === 'function'
          ? await freshApi.privacyNoticeStatus(language) : (active?.privacyNotice ?? null);
        renderChrome();
        await saveLanguagePreference();
        if (!session) return;
        active = { scope: offlineScope, baseUrl: api.baseUrl, session, privacyNotice };
        if (storageReady) {
          await setMirror('active', active);
          // The verified sign-in of the original identity ends the quarantine of
          // this scope: its queue is live again, so the lease no longer applies.
          await clearQuarantine(offlineScope);
        }
      } catch (error) {
        if (error.code !== 'NETWORK_ERROR' || active?.baseUrl !== api.baseUrl) throw error;
        const saved = await getMirror(`state:${active.scope}`);
        if (!saved && !active.session.password_change_required) throw error;
        offline = true; session = active.session; actor = session.user.name; offlineScope = active.scope; state = saved;
        privacyNotice = active.privacyNotice ?? null;
        language = interfaceLanguage({
          profile: session.user.language, sharedDemo: session.user.shared_demo,
          pending: pendingLanguage?.userId === session.user.id ? pendingLanguage.language : undefined,
        });
      }
      if (session.password_change_required) {
        state = { sites: [], tasks: [], diary: [], attachments: [] };
        siteId = undefined; pendingOps = [];
        return;
      }
      if (!privacyNotice || privacyNoticeBlocked(privacyNotice)) {
        // No domain data is loaded or shown while a re-acknowledgement or a
        // separate consent grant is pending. The gate is enforced by the server too.
        state = { sites: [], tasks: [], diary: [], attachments: [] };
        siteId = undefined; pendingOps = [];
        return;
      }
      if (!offline) {
        try {
          const [sites, tasks, diary, jurisdictions] = await Promise.all([
            freshApi.listSites(), freshApi.listTasks(), freshApi.listDiary(), freshApi.listJurisdictions(),
          ]);
          // The member/module matrix is owner-only: a member reads the own
          // effective decisions from the session (`modules`).
          const owned = new Set((session.roles ?? []).filter(entry => entry.role === 'owner').map(entry => entry.site_id));
          const accessRows = await Promise.all(sites.filter(site => owned.has(site.id))
            .map(async site => [site.id, await freshApi.listModuleAccess(site.id)]));
          const memberAccess = Object.fromEntries(accessRows);
          const saved = storageReady ? await getMirror(`state:${offlineScope}`) : null;
          state = { sites, tasks, diary, jurisdictions, memberAccess, attachments: saved?.attachments || [], todayResources: saved?.todayResources || {} };
          if (sites.length) {
            const selected = sites.some(site => site.id === siteId) ? siteId : sites[0].id;
            try {
              const files = await freshApi.listAttachments({ site_id: selected });
              state.attachments = [...state.attachments.filter(file => file.site_id !== selected), ...files];
            } catch (error) { if (accessDeniedError(error)) throw error; }
          }
          try { await persistState(); } catch { storageError = true; }
        } catch (error) {
          const saved = storageReady && offlineScope ? await getMirror(`state:${offlineScope}`) : null;
          if (error.code !== 'NETWORK_ERROR' || !saved) throw error;
          state = saved; offline = true;
        }
      }
      await refreshPending();
      if (!state.sites.some(site => site.id === siteId)) {
        resetSavedViews(); siteId = state.sites[0]?.id; reportDate = operationalDay().date;
      }
    });
  } catch (error) { loadError = error; }
  loading = false; render();
}
async function syncQueue(currentDiaryId) {
  if (syncRun || !navigator.onLine || !session || session.password_change_required || !storageReady) return syncRun;
  syncRun = (async () => {
    try {
      if (privacyNoticePending()) {
        // An offline boot can restore the saved session without its notice
        // status. Re-read the server status on reconnection before deciding
        // whether replay stays blocked, so the banner can offer the
        // acknowledgement form without a reload or sign-out.
        if (typeof freshApi.privacyNoticeStatus === 'function') {
          privacyNotice = await freshApi.privacyNoticeStatus(language);
          if (session && storageReady && offlineScope && (await getMirror('active'))?.scope === offlineScope) {
            await setMirror('active', { scope: offlineScope, baseUrl: api.baseUrl, session, privacyNotice });
          }
        }
        if (privacyNoticePending()) { render(); return; }
        if (!session) return;
      }
      const replayed = await replayOps(freshApi, { scope: offlineScope, userId: session.user.id, currentDiaryId });
      if (replayed?.confirmed && typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
      await loadData();
    } catch (error) {
      if (error.code === 'NETWORK_ERROR') offline = true;
      else toast(errorMessage(error));
      await refreshPending(); render();
    }
    if (pendingOps.some(canReplayOp)) await registerSync(swRegistration);
  })().finally(() => { syncRun = null; });
  return syncRun;
}
async function writeOperation(op_type, payload, entity_id) {
  if (privacyNoticePending()) throw privacyNoticeError();
  if (!offlineScope) throw new Error('authRequired');
  if (!storageReady) {
    if (offline) throw new Error('offlineStorageUnavailable');
    if (op_type === 'create_task') { const task = await api.createTask(payload, { idempotencyKey: crypto.randomUUID() }); state.tasks.push(task); if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache(); return task; }
    if (op_type === 'create_diary') { const entry = await api.createDiary(payload); state.diary.push(entry); return entry; }
    if (op_type === 'transition_task') { rememberTask(await api.transitionTask(payload.task, payload.input)); if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache(); return; }
    if (op_type === 'create_attachment') {
      const options = payload.provenance ? { idempotencyKey: crypto.randomUUID() } : undefined;
      const file = await api.createAttachment(payload, options);
      state.attachments.push(file);
      return file;
    }
    return;
  }
  const op = await enqueue({ op_type, payload, entity_id, scope: offlineScope }, { requireActive: true });
  await refreshPending();
  if (navigator.onLine && !offline) await syncQueue(op_type === 'create_diary' ? op.id : undefined);
  if (pendingOps.some(canReplayOp)) await registerSync(swRegistration);
  const current = pendingOps.find(item => item.id === op.id);
  if (current?.status === 'failed') throw Object.assign(new Error('syncFailed'), current.error);
  if (op_type !== 'create_diary' && typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
  if (op_type === 'create_diary') return confirmedCreation(op.scope, op.entity_id);
  return op;
}
const syncBadge = entity => entity?.syncStatus ? `<span class="badge sync-${entity.syncStatus}">${t(entity.syncStatus === 'failed' ? 'syncFailed' : 'syncPending')}</span>` : '';
function offlineOperationError(op) {
  if (attachmentProvenanceNeedsReview(op)) return `<li>${esc(op.payload.filename)} · ${esc(t('attachmentProvenanceRequired'))}
    <form data-offline-attachment-id="${esc(op.id)}">
      <div class="form-error" role="alert" tabindex="-1" hidden></div>
      <label class="field">${esc(t('attachmentEvidenceSource'))}<select name="source" required>
        <option value="">${esc(t('attachmentSourceChoose'))}</option>
        <option value="file">${esc(t('attachmentSourceFile'))}</option>
        <option value="camera">${esc(t('attachmentSourceCamera'))}</option>
      </select></label>
      <label class="field">${esc(t('attachmentProvenanceReason'))}<textarea name="reason" maxlength="1000" rows="2" required></textarea></label>
      <button type="submit">${esc(t('retry'))}</button>
    </form></li>`;
  const key = op.error?.code === 'SYNC_UNCERTAIN' || op.status === 'uncertain' ? 'syncUncertain'
    : op.error?.code === 'DUPLICATE_DIARY' ? 'duplicateDiary' : 'syncFailed';
  const review = taskLocationNeedsReview(op) && op.payload.siteId === siteId && canEditTask() && !offline;
  const id = `data-id="${esc(op.id)}"`;
  const title = op.payload.title || op.payload.filename || op.payload.task?.title || op.payload.date || '';
  return `<li>${esc(title)}: ${t(taskLocationNeedsReview(op) ? 'taskLocationUnavailable' : key)}
    ${review ? button('taskLocationReview', 'task-location-draft', id) : ''}
    ${op.status === 'failed' ? button('discardOperation', 'discard-op', id) : ''}</li>`;
}
let offlineBannerMarkup;
function renderOffline() {
  const banner = $('#offline-banner');
  // The network pill shares the connectivity state with the offline banner:
  // an offline/online event calls renderOffline() without re-rendering chrome.
  const networkState = typeof $ === 'function' ? $('#network-state') : null;
  if (networkState && networkState.dataset) {
    networkState.dataset.state = offline ? 'offline' : (pendingOps.length ? 'pending' : 'online');
    networkState.innerHTML = networkStateMarkup();
  }
  // Without a live session the queue cannot be replayed or discarded: keep the
  // pending badge visible and hide the actions that would discard operations.
  const signedIn = Boolean(session);
  const review = signedIn ? pendingOps.filter(op => attachmentProvenanceNeedsReview(op) || op.status === 'failed' || op.status === 'uncertain') : [];
  const state = offlineBannerState({ offline, storageError, swUnavailable, pending: pendingOps.length });
  banner.hidden = !state.visible;
  const markup = `${state.offline ? `<strong><span aria-hidden="true">▲</span> ${t('offlineNotice')}</strong> ` : ''}${state.storage ? `<strong><span aria-hidden="true">▲</span> ${t('offlineStorageUnavailable')}</strong> ` : ''}${state.serviceWorker ? `<strong><span aria-hidden="true">▲</span> ${t('offlineSwUnavailable')}</strong> ` : ''}${state.pending ? `<span><span aria-hidden="true">▶</span> ${state.pending} ${t('syncPending')}</span>${signedIn ? ` ${button('syncNow', 'sync-now')}` : ''}` : ''}${review.length ? `<ul>${review.map(offlineOperationError).join('')}</ul>` : ''}`;
  if (markup !== offlineBannerMarkup) banner.innerHTML = offlineBannerMarkup = markup;
}
async function retryOfflineAttachment(form) {
  const submit = form.querySelector('[type=submit]');
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    await reviseAttachmentProvenance(offlineScope, form.dataset.offlineAttachmentId,
      { source: form.elements.source.value, reason: form.elements.reason.value });
    await refreshPending();
    render();
    await registerSync(swRegistration);
    await syncRun;
    await syncQueue();
  } catch (error) { formError(form, error); }
  finally { submit.disabled = false; }
}
function rememberTask(task, { insert = false } = {}) {
  if (insert && !state.tasks.some(item => item.id === task.id)) {
    state.tasks.push(task);
    coreCache.get(task.siteId)?.delete('progress');
    return;
  }
  state.tasks = state.tasks.map(item => {
    if (item.id !== task.id) return item;
    if (item.status !== task.status || item.acceptance_state !== task.acceptance_state || item.wbsId !== task.wbsId) {
      coreCache.get(task.siteId)?.delete('progress');
    }
    return task;
  });
}
function heading(title, subtitle, actions = '') {
  return `<div class="page-heading"><div><div class="eyebrow">${esc(currentSite()?.code || '')}<span class="eyebrow-site-name"> · ${esc(currentSite()?.name || '')}</span></div><h1>${t(title)}</h1><p>${t(subtitle)}</p></div><div class="heading-actions">${actions}</div></div>`;
}
function empty(title, subtitle, action = '') { return `<div class="empty"><strong>${t(title)}</strong>${t(subtitle)}${action ? `<div style="margin-top:16px">${action}</div>` : ''}</div>`; }
const DEVICE_LOCK_KEY = 'sa-device-locked';
function deviceLocked() {
  try { return localStorage.getItem(DEVICE_LOCK_KEY); } catch { return null; }
}
function setDeviceLock(scope) {
  try { localStorage.setItem(DEVICE_LOCK_KEY, scope || 'unknown'); } catch { /* storage unavailable */ }
}
function clearDeviceLock() {
  try { localStorage.removeItem(DEVICE_LOCK_KEY); } catch { /* storage unavailable */ }
}
function showDemoInfo() {
  showModal(t('demoInfoTitle'), `<div class="demo-info">
    <p>${esc(t('demoInfoEnvironment'))}</p>
    <p>${esc(t('demoInfoService'))}</p>
    <h3>${esc(t('demoInfoLimits'))}</h3>
    <ul>
      <li>${esc(t('demoInfoLogistics'))}</li>
      <li>${esc(t('demoInfoCountryModules'))}</li>
      <li>${esc(t('demoInfoLocationHierarchy'))}</li>
    </ul>
    <p>${esc(t('demoInfoAssistant'))}</p>
    <p>${esc(t('demoInfoReset'))}</p>
    <p>${esc(t('demoInfoRetention'))}</p>
    <p>${esc(t('demoLanguageNote'))}</p>
    <p><a href="https://github.com/AS76/SiteAssistant/issues" target="_blank" rel="noopener noreferrer">${esc(t('demoNoticeFeedback'))} <span aria-hidden="true">→</span></a></p>
  </div>`);
}
// The legal pages answer 200 with a pending-legal-review banner, 503 when not
// configured, or 200 clean when published (see server/privacy.mjs). The state
// badge in Impostazioni derives from the same public contract instead of a
// dedicated API: same origin, no credentials needed.
const LEGAL_PAGES = [['privacy', '/privacy'], ['cookie', '/cookie-policy']];
let noticeProbe = null;
async function probeNoticeState(path) {
  try {
    const response = await fetch(`${path}?lang=${language}`, { credentials: 'include', cache: 'no-store' });
    if (response.status === 503) return 'not-configured';
    if (!response.ok) return 'unknown';
    const robots = response.headers.get('x-robots-tag') || '';
    return robots.toLowerCase().includes('noindex') ? 'in-review' : 'published';
  } catch {
    return 'unknown';
  }
}
function renderNoticeStates() {
  if (typeof document === 'undefined') return;
  const slots = document.querySelectorAll('[data-notice-state]');
  if (!slots.length) return;
  for (const slot of slots) {
    const state = noticeProbe?.[slot.dataset.noticeState];
    slot.dataset.state = state || 'unknown';
    slot.textContent = t(state === 'not-configured' ? 'noticeStateNotConfigured'
      : state === 'in-review' ? 'noticeStateInReview'
        : state === 'published' ? 'noticeStatePublished'
          : state === 'loading' ? 'noticeStateLoading' : 'noticeStateUnknown');
    const hint = slot.parentElement?.querySelector(`[data-notice-hint="${slot.dataset.noticeState}"]`);
    if (hint) hint.textContent = t(state === 'not-configured' ? 'noticeStateNotConfiguredHint'
      : state === 'in-review' ? 'noticeStateInReviewHint'
        : state === 'published' ? 'noticeStatePublishedHint' : 'noticeStateUnknown');
  }
}
async function loadNoticeProbe() {
  noticeProbe = Object.fromEntries(LEGAL_PAGES.map(([key, path]) => [key, 'loading']));
  renderNoticeStates();
  const entries = await Promise.all(LEGAL_PAGES.map(async ([key, path]) => [key, await probeNoticeState(path)]));
  noticeProbe = Object.fromEntries(entries);
  renderNoticeStates();
}
// The footer legal links are always visible; they point at real routes and
// must never be auto-hidden. The status endpoint is read only to learn the
// validated controller contact for the mailto link, with a link to /privacy
// as the fallback when the notice is not publishable.
let noticeAvailability = null, noticeStatusLoaded = false;
function contactHref() {
  const contact = noticeAvailability?.contact;
  if (typeof contact === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact)) {
    const [local, domain] = contact.split('@');
    return `mailto:${encodeURIComponent(local)}@${domain}`;
  }
  return `/privacy?lang=${language}`;
}
async function loadNoticeStatus() {
  noticeStatusLoaded = true;
  try {
    const response = await fetch(`${api.baseUrl}/api/notice-status`, { credentials: 'include' });
    noticeAvailability = response.ok ? await response.json() : null;
  } catch {
    noticeAvailability = null;
  }
  const contact = $('#contact-link');
  if (contact) contact.href = contactHref();
  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
    for (const element of document.querySelectorAll('[data-login-href="contact"]')) element.href = contactHref();
  }
}
function legalLinksHtml() {
  const privacy = `/privacy?lang=${language}`, cookie = `/cookie-policy?lang=${language}`;
  const conditions = `/condizioni?lang=${language}`;
  return `<nav class="settings-legal-links" aria-label="${esc(t('legalSection'))}"><a href="${privacy}">${esc(t('privacy'))}</a><a href="${cookie}">${esc(t('cookiePolicy'))}</a><a href="${conditions}">${esc(t('conditions'))}</a><a href="${esc(contactHref())}">${esc(t('controllerContact'))}</a></nav>`;
}
function renderPrivacyBanner() {
  const banner = $('#privacy-reack-banner');
  if (!banner) return;
  const show = Boolean(session && !session.password_change_required && !loading
    && (typeof privacyNoticePending === 'function' ? privacyNoticePending() : false));
  banner.hidden = !show;
  if (!show) { banner.innerHTML = ''; return; }
  const status = privacyNotice;
  const securityActions = `${button('changePassword', 'change-password')}${button('logout', 'logout')}`;
  if (status && status.changeClass === 'new_consent') {
    const consent = status.consent && typeof status.consent === 'object' ? status.consent : {};
    const valid = consent.valid === true
      && typeof consent.version === 'string' && consent.version.trim().length > 0
      && typeof consent.purpose === 'string' && consent.purpose.trim().length > 0;
    if (!valid) {
      banner.innerHTML = `<div class="privacy-reack-card privacy-consent-card" role="alert" aria-labelledby="privacy-consent-title">
        <h1 id="privacy-consent-title">${esc(t('privacyConsentTitle'))}</h1>
        <p>${esc(t('privacyConsentUnavailable'))}</p>
        <p class="note">${esc(t('privacyReackSecurity'))}</p>
        <div class="privacy-reack-actions">
          <a href="/privacy?lang=${language}">${esc(t('privacyReackLink'))}</a>
          ${securityActions}
        </div>
      </div>`;
      return;
    }
    const state = ['pending', 'granted', 'withdrawn'].includes(consent.state) ? consent.state : 'pending';
    const summary = typeof consent.summary === 'string' ? consent.summary.trim() : '';
    banner.innerHTML = `<div class="privacy-reack-card privacy-consent-card" role="region" aria-labelledby="privacy-consent-title">
      <h1 id="privacy-consent-title">${esc(t('privacyConsentTitle'))}</h1>
      <p>${esc(t('privacyConsentBody'))}</p>
      <dl class="privacy-reack-meta">
        <div><dt>${esc(t('privacyConsentVersionLabel'))}</dt><dd>${esc(consent.version)}</dd></div>
        <div><dt>${esc(t('privacyConsentPurposeLabel'))}</dt><dd><code>${esc(consent.purpose)}</code></dd></div>
        ${summary ? `<div><dt>${esc(t('privacyConsentSummaryLabel'))}</dt><dd>${esc(summary)}</dd></div>` : ''}
        <div><dt>${esc(t('privacyConsentStateLabel'))}</dt><dd>${esc(t(`privacyConsentState_${state}`))}</dd></div>
      </dl>
      <form id="privacy-consent-form" data-consent-decision="grant" novalidate>
        <div class="form-error" role="alert" tabindex="-1" hidden></div>
        <label class="view-checkbox"><input type="checkbox" name="consent_grant" aria-required="true"><span>${esc(t('privacyConsentGrantCheckbox'))}</span></label>
        ${offline ? `<p class="note" role="status">${esc(t('privacyConsentOffline'))}</p>` : ''}
        <div class="privacy-reack-actions">
          <button type="submit" class="primary" ${offline ? 'disabled' : ''}>${esc(t('privacyConsentGrantSubmit'))}</button>
          <a href="/privacy?lang=${language}">${esc(t('privacyReackLink'))}</a>
          ${securityActions}
        </div>
      </form>
      <p class="note">${esc(t('privacyReackSecurity'))}</p>
    </div>`;
    return;
  }
  if (!status) {
    // No known status (offline before any online read, or read failed): fail closed.
    banner.innerHTML = `<div class="privacy-reack-card" role="alert" aria-labelledby="privacy-reack-title">
      <h1 id="privacy-reack-title">${esc(t('privacyReackTitle'))}</h1>
      <p>${esc(t(offline ? 'privacyReackOffline' : 'privacyReackIntro'))}</p>
      <p class="note">${esc(t('privacyReackSecurity'))}</p>
      <div class="privacy-reack-actions">
        <a href="/privacy?lang=${language}">${esc(t('privacyReackLink'))}</a>
        ${securityActions}
      </div>
    </div>`;
    return;
  }
  const summary = typeof status.summary === 'string' ? status.summary.trim() : '';
  banner.innerHTML = `<div class="privacy-reack-card" role="region" aria-labelledby="privacy-reack-title">
    <h1 id="privacy-reack-title">${esc(t('privacyReackTitle'))}</h1>
    <p>${esc(t('privacyReackIntro'))}</p>
    <dl class="privacy-reack-meta">
      <div><dt>${esc(t('privacyReackVersionLabel'))}</dt><dd>${esc(status.version || '')}</dd></div>
      <div><dt>${esc(t('privacyNoticeClassLabel'))}</dt><dd>${esc(t(`noticeClass_${status.changeClass}`))}</dd></div>
      ${summary ? `<div><dt>${esc(t('privacyReackSummaryLabel'))}</dt><dd>${esc(summary)}</dd></div>` : ''}
    </dl>
    <form id="privacy-reack-form" novalidate>
      <div class="form-error" role="alert" tabindex="-1" hidden></div>
      <label class="view-checkbox"><input type="checkbox" name="acknowledge" aria-required="true"><span>${esc(t('privacyReackCheckbox'))}</span></label>
      ${offline ? `<p class="note" role="status">${esc(t('privacyReackOffline'))}</p>` : ''}
      <div class="privacy-reack-actions">
        <button type="submit" class="primary" ${offline ? 'disabled' : ''}>${esc(t('privacyReackSubmit'))}</button>
        <a href="/privacy?lang=${language}">${esc(t('privacyReackLink'))}</a>
        ${securityActions}
      </div>
    </form>
    <p class="note">${esc(t('privacyReackSecurity'))}</p>
  </div>`;
}
function renderChrome() {
  // Every view resolves to a manual page; `today` and `report` share the
  // overview page, which is the closest existing chapter.
  const manualPages = {
    today: 'moduli/panoramica/',
    exceptions: 'moduli/panoramica/',
    overview: 'moduli/panoramica/',
    lookahead: 'moduli/attivita/',
    report: 'moduli/panoramica/',
    sites: 'moduli/cantieri/',
    tasks: 'moduli/attivita/',
    diary: 'moduli/diario/',
    progress: 'moduli/avanzamento/',
    deviations: 'moduli/deviazioni/',
    bookings: 'moduli/prenotazioni-ore/',
    wbs: 'moduli/wbs/',
    itp: 'moduli/qualita/',
    wirs: 'moduli/qualita/',
    quality: 'moduli/qualita/',
    punch: 'moduli/qualita/',
    hse: 'moduli/hse/',
    handover: 'moduli/fascicolo-consegna/',
    areas: 'moduli/aree/',
    certifications: 'moduli/idoneita/',
    logistics: 'moduli/logistica/',
    places: 'moduli/luoghi/',
    assets: 'moduli/asset/',
    tools: 'moduli/attrezzature/',
    documents: 'moduli/documenti/',
    correspondence: 'moduli/corrispondenze/',
    client_messages: 'moduli/comunicazione-cliente/',
    impacts: 'moduli/impatti-economici/',
    workforce_presence: 'moduli/presenze/',
    registry: 'moduli/anagrafica/',
    reporting: 'moduli/reporting/',
    settings: 'guida/impostazioni/'
  };
  renderOffline();
  const noticePending = Boolean(session && !session.password_change_required && !loading
    && (typeof privacyNoticePending === 'function' ? privacyNoticePending() : false));
  const accountReady = Boolean(session && !session.password_change_required && !noticePending);
  // While the app loads behind an active session, the top bar chrome is reserved in
  // a visibility-hidden form so the bar keeps its height and the content below it
  // does not shift. The compact bar shows only with no session present.
  const appChromeLoading = Boolean(session) && loading;
  document.querySelector('.topbar').classList.toggle('chrome-loading', appChromeLoading);
  document.documentElement.lang = language;
  if (document.documentElement.dataset) {
    document.documentElement.dataset.lang = language;
    // The public cover uses the dark masthead; the authenticated shell keeps the mineral topbar.
    document.documentElement.dataset.session = accountReady ? 'active' : 'none';
  }
  document.title = `SiteAssistant · ${t(session ? view : 'login')}`;
  renderAssistantChrome();
  // The shell navigation: five hubs in the hub bar (>=640px) with a sub-strip
  // for the active hub's views, six bottom-bar slots below 640px (D2).
  const nav = $('#navigation');
  const subnav = $('#hub-subnav');
  const hubs = navHubs(currentModules(), role());
  const activeHub = hubs.find(hub => hub.items.includes(view)) ?? null;
  const compact = window.matchMedia('(width < 640px)').matches;
  const navLink = key => `<a href="#${key}"${view === key ? ' aria-current="page"' : ''}>${icon(key)}<span>${t(navLabel(key, { compact: true }))}</span></a>`;
  if (compact) {
    nav.innerHTML = renderMobileNav({ modules: currentModules(), view, icon, t, role: role() });
    subnav.innerHTML = '';
  } else {
    nav.innerHTML = renderHubBar({ hubs, activeId: activeHub?.id, t });
    subnav.innerHTML = activeHub && activeHub.items.length >= 2 ? renderSubStrip({ hub: activeHub, view, icon, t }) : '';
  }
  nav.setAttribute('aria-label', t('nav'));
  subnav.setAttribute('aria-label', t('hubViewsLabel'));
  nav.hidden = !accountReady && !appChromeLoading;
  subnav.hidden = !subnav.innerHTML || (!accountReady && !appChromeLoading);
  // Row-2 title (phones) / view label: the current view in the shell language.
  const viewTitle = $('#view-title');
  if (viewTitle) viewTitle.textContent = session ? t(navLabel(view)) : '';
  // Network pill: the real connectivity state, online / offline / pending
  // queue, shared with renderOffline on connectivity events.
  const networkState = $('#network-state');
  if (networkState) {
    networkState.dataset.state = offline ? 'offline' : (pendingOps.length ? 'pending' : 'online');
    networkState.innerHTML = networkStateMarkup();
    networkState.title = offline || !pendingOps.length ? '' : `${pendingOps.length} ${t('syncPending')}`;
    networkState.hidden = !accountReady && !appChromeLoading;
  }
  $('#skip').textContent = t('skip');
  $('.site-control').hidden = !accountReady && !appChromeLoading;
  $('#site-label').textContent = t('site');
  $('#settings-button').title = t('settingsTitle');
  $('#settings-button').hidden = Boolean(session?.password_change_required) || !session || noticePending;
  $('#settings-button').setAttribute('aria-label', t('settingsTitle'));
  $('#manual-link').textContent = t('manual');
  $('#manual-link').href = `https://as76.github.io/SiteAssistant/${language === 'en' ? 'en/' : ''}${session ? manualPages[view] || '' : 'guida/accesso/'}`;
  const loginLink = $('#login-link');
  if (loginLink) {
    loginLink.hidden = Boolean(session);
    loginLink.textContent = t('login');
    loginLink.href = '#login-panel';
  }
  // The legal footer is permanent in every state of the pages: the links are
  // never hidden, regardless of what /api/notice-status says.
  $('#privacy-link').textContent = t('privacy');
  $('#privacy-link').href = `/privacy?lang=${language}`;
  $('#cookie-link').textContent = t('cookiePolicy');
  $('#cookie-link').href = `/cookie-policy?lang=${language}`;
  $('#conditions-link').textContent = t('conditions');
  $('#conditions-link').href = `/condizioni?lang=${language}`;
  $('#contact-link').textContent = t('controllerContact');
  $('#contact-link').href = contactHref();
  if (!noticeStatusLoaded) void loadNoticeStatus();
  $('#controller-name').textContent = t('controllerName');
  $('#legal-docs-nav').setAttribute('aria-label', t('legalDocsLabel'));
  const demoPill = $('#demo-pill');
  if (demoPill) {
    demoPill.hidden = !accountReady;
    demoPill.setAttribute('aria-label', t('demoInfoTitle'));
    demoPill.setAttribute('aria-haspopup', 'dialog');
  }
  $('#site-select').innerHTML = state.sites.map(site => `<option value="${esc(site.id)}" ${site.id === siteId ? 'selected' : ''}>${esc(site.name)}</option>`).join('');
  const site = currentSite();
  $('#site-select').title = site?.name || '';
  $('#topbar-code').textContent = site?.code || '';
  $('#topbar-code').hidden = !site?.code;
  $('#site-location').textContent = site?.location || '';
  $('#site-location').hidden = !site?.location;
  $('#operational-context').hidden = !accountReady && !appChromeLoading;
  if (site) {
    const { date, shift } = operationalDay();
    const dateParts = new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB', {
      day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
    }).formatToParts(new Date(`${date}T12:00:00Z`));
    $('#operational-label').textContent = t('reportDate');
    $('#operational-date').dateTime = date;
    $('#operational-date').innerHTML = dateParts.map(({ type, value }) =>
      type === 'day' ? `<b class="num">${esc(value)}</b>` : esc(value)).join('');
    $('#operational-shift').textContent = t(shift);
  }
  $('#actor-name').textContent = actor;
  const memberRole = role();
  $('#actor-role').textContent = memberRole ? t(`responsibleRole_${memberRole}`) : '';
  let logoutButton = $('#logout');
  if (!logoutButton) {
    $('#language').insertAdjacentHTML('beforebegin', '<button type="button" id="logout" data-command="logout"></button>');
    logoutButton = $('#logout');
  }
  const passwordBanner = $('#password-banner');
  if (passwordBanner) {
    passwordBanner.hidden = !session?.password_change_required;
    passwordBanner.innerHTML = passwordBanner.hidden ? ''
      : `<h1>${t('passwordChangeNotice')}</h1> ${button('changePassword', 'change-password', offline ? 'disabled' : '')}`;
  }
  renderPrivacyBanner();
  logoutButton.hidden = !session; logoutButton.textContent = t('logout');
  $('#site-select').disabled = loading || !state.sites.length;
  $('#language').textContent = language === 'it' ? 'EN' : 'IT';
  $('#language').setAttribute('aria-label', language === 'it' ? 'Switch to English' : 'Passa all’italiano');
  $('#language').lang = language === 'it' ? 'en' : 'it';
}
// The network pill's compact glyph + state, shared by renderChrome and
// renderOffline: the offline flag and the pending-ops queue are the only
// inputs, so no invented state reaches the chrome.
function networkStateMarkup() {
  if (offline) return `<span aria-hidden="true">▲</span> ${t('offline')}`;
  if (pendingOps.length) return `<span aria-hidden="true">▲</span> ${pendingOps.length}`;
  return `<span aria-hidden="true">●</span> ${t('online')}`;
}
let aiScope = null, aiMessages = [], aiBusy = false, aiError = null;
const aiNoticedSites = new Set();
const assistantAvailable = () => Boolean(session
  && !(typeof privacyNoticePending === 'function' ? privacyNoticePending() : false)
  && currentSite()?.assistant_enabled === true);
function renderAssistantChrome() {
  const scope = assistantAvailable() ? `${session.user.id}:${siteId}` : null;
  const panel = $('#ai-panel');
  if (aiScope !== scope) {
    aiScope = scope;
    aiMessages = [];
    aiBusy = false;
    aiError = null;
    $('#ai-form [name=message]').value = '';
    $('#ai-log').innerHTML = '';
    $('#ai-suggestions').innerHTML = '';
    $('#ai-error').textContent = '';
    panel.hidden = true;
  }
  if (!scope) panel.hidden = true;
  for (const selector of ['#ai-fab', '#ai-top']) {
    const trigger = $(selector);
    trigger.hidden = !scope;
    trigger.setAttribute('aria-expanded', String(!panel.hidden));
    trigger.setAttribute('aria-label', t('aiTitle'));
  }
  if (!panel.hidden) renderAssistant();
  if (!scope || loading || aiNoticedSites.has(siteId)) return;
  aiNoticedSites.add(siteId);
  // The acknowledgement key used to carry the demo name. Copy it to the neutral
  // key once and remove the legacy one; the read path below only uses the new key.
  const key = noticeAcknowledgementKey(siteId);
  try {
    if (localStorage.getItem(key) === '1') return;
    localStorage.setItem(key, '1');
  } catch { /* the in-memory record covers unavailable storage */ }
  toast(t('aiDemoNotice'));
}
function dueMarkup(task) { return `<span class="due ${task.status !== 'closed' && task.due && task.due < today() ? 'overdue' : ''}">${dateLabel(task.due)}</span>`; }
function taskRow(task) {
  return `<div class="task-row"><div><h3><button data-command="detail" data-id="${esc(task.id)}">${esc(task.title)}</button></h3><p>${esc(task.area || t('noArea'))} · ${esc(task.company)}</p>${badge(task.status, taskStatusLabel(task.status))} ${priorityBadge(task.priority)} ${syncBadge(task)}</div><div class="subtitle">${dueMarkup(task)}</div></div>`;
}
function todayResource(name) {
  const entry = coreCache.get(siteId)?.get(name);
  if (!offline && accessDeniedError(entry?.error)) return [];
  return entry?.data ?? state.todayResources?.[siteId]?.[name] ?? [];
}
function rememberTodayResource(name, data, selected = siteId) {
  if (!['progress', 'deviations'].includes(name)) return;
  const cached = coreCache.get(selected)?.get(name);
  if (cached?.data) cached.data = data;
  state.todayResources ??= {};
  state.todayResources[selected] ??= {};
  state.todayResources[selected][name] = data;
  const scope = offlineScope;
  void accountLock(async () => {
    if (scope === offlineScope) await persistState();
  }).catch(() => { storageError = true; });
}
function progressPlannedDay(item) {
  const start = item.plannedStart;
  if (validDate(start)) return start;
  return start && Number.isFinite(Date.parse(start)) ? operationalDay(new Date(start)).date : null;
}
function currentTodayActions(day = operationalDay().date) {
  return todayActions({ progress: todayResource('progress'),
    diary: state.diary.filter(entry => entry.siteId === siteId), deviations: todayResource('deviations'),
    userId: session?.user.id, today: day, modules: currentModules(), plannedDay: progressPlannedDay });
}
function canCloseTodayTask(task) {
  return task.status !== 'closed' && canRunLightTransition(task);
}
function todayPhotoTargets() {
  const day = operationalDay().date;
  const entries = canAttachDiary()
    ? state.diary.filter(entry => entry.siteId === siteId && entry.date === day)
    .map(entry => ({ type: 'diary', id: entry.id, title: `${t('journalToday')} · ${t(entry.shift)}` })) : [];
  const tasks = canEditTask() ? filterSortRecords(siteTasks().filter(task => task.status !== 'closed'), {}, [{ key: 'due' }, { key: 'title' }, { key: 'id' }])
    .map(task => ({ type: 'task', id: task.id, title: task.title })) : [];
  return [...entries, ...tasks].slice(0, 5);
}
const notebookStates = {
  todo: ['○', 'todo'], in_progress: ['▶', 'in_progress'], to_verify: ['◆', 'to_verify'],
  blocked: ['▲', 'blocked'], closed: ['✓', 'notebookClosed'], upcoming: ['→', 'todayUpcoming'],
};
function notebookState(status, state = Object.hasOwn(notebookStates, status) ? notebookStates[status] : null) {
  // The data tone travels with the word and the glyph: colour is a third channel,
  // never the only one.
  const tone = esc(status || 'unknown');
  return state ? `<span class="notebook-state notebook-state-${tone}"><span aria-hidden="true">${state[0]}</span> ${esc(t(state[1]))}</span>` : '';
}
const notebookSync = entity => entity.syncStatus ? `<span class="notebook-meta">${t(entity.syncStatus === 'failed' ? 'syncFailed' : 'syncPending')}</span>` : '';
const notebookPriority = priority => priority !== 'normal' ? `<span class="notebook-meta">${esc(t(priority))}</span>` : '';
const notebookCount = (count, singular, plural) => `<strong class="num">${count}</strong> ${t(count === 1 ? singular : plural)}`;
const notebookBoardHead = (state, count) => `${state}<span class="count num">${count}</span>`;
const notebookDue = task => `<span class="num">${dueMarkup(task)}</span>`;
function todayTaskItem(task, day) {
  const status = task.status;
  const event = task.events?.findLast(event => event.to_status === status);
  const time = status === 'to_verify' ? task.declared_at || event?.at : event?.at;
  const hasDue = validDate(task.due), dueTodayOrPast = hasDue && task.due <= day;
  const block = status === 'blocked' ? { ...todayBlockedTaskMeta(task, day), hasDue, dueTodayOrPast } : null;
  const resumeReview = status === 'blocked' && task.blocked_from === 'to_verify';
  const transitions = status === 'to_verify' || resumeReview ? taskTransitions(task) : [];
  const canVerify = transitions.includes('closed');
  const canResume = resumeReview && transitions.includes('to_verify');
  return {
    kind: 'task', id: task.id, title: task.title, status, time, due: task.due, block,
    meta: [task.area, task.company, task.wbsCode, task.assignee,
      status === 'to_verify' && task.submitted_by,
      dueTodayOrPast && `${t('due')} ${dateLabel(task.due)}`,
      task.executor_id === session?.user.id && t('todayMine'),
      task.syncStatus && t(task.syncStatus === 'failed' ? 'syncFailed' : 'syncPending')],
    note: block ? block.blockNote : event?.note,
    canVerify, canResume,
    inVerification: (status === 'to_verify' || resumeReview) && (canVerify || canResume || !hasDue || dueTodayOrPast),
    reviewDenied: status === 'to_verify' && !canReviewTask(task),
  };
}
function todayReviewActions(item, primary = false) {
  const options = { todayReview: true };
  const actions = item.canVerify
    ? taskActionButton(item.id, 'closed', t('taskVerify'), { ...options, primary }) + taskActionButton(item.id, 'in_progress', t('taskReject'), options)
    : item.canResume ? taskActionButton(item.id, 'to_verify', t('taskResume'), { ...options, resume: true }) : '';
  return actions ? `<div class="notebook-actions today-review-actions">${actions}</div>` : '';
}
function shouldShowCalmToday({ blockedTasks, verifyRows, workRows, diaryNext, incomplete, offlineFailedOps, queues = null }) {
  // This is the single calm-day gate. Required real inputs fail closed when a
  // caller omits them or conflates an unavailable resource with an empty one.
  // The role queues close the same way: a missing queues object is not an
  // empty day, and a personal, site or quality signal is never a calm day.
  const queueRows = queues == null ? null : [queues.verify, queues.mine, queues.site, queues.quality];
  return [blockedTasks, verifyRows, workRows].every(rows => Array.isArray(rows))
    && blockedTasks.length === 0 && verifyRows.length === 0 && workRows.length === 0
    && diaryNext === null && incomplete === false && offlineFailedOps === false
    && queueRows !== null && queueRows.every(rows => Array.isArray(rows))
    && queueRows.every(rows => rows.length === 0);
}
// The blocked card and rows never print the whole identifier: the record
// reference is the short readable form, while the open buttons keep the exact
// id in their data-id attribute for the technical read (F-16).
function todayBlockCard(task, day) {
  const { blockNote, overdueDays } = todayBlockedTaskMeta(task, day);
  const hasDue = validDate(task.due);
  const delay = hasDue && overdueDays > 0 ? t(overdueDays === 1 ? 'todayLateDay' : 'todayLateDays').replace('{days}', overdueDays) : '';
  const reason = blockNote || t('todayBlockReasonUnknown');
  const consequence = [delay, t('todayBlockReason').replace('{text}', () => reason)].filter(Boolean).join(' · ');
  const context = [
    ['area', task.area || t('noArea')],
    ['wbsCode', task.wbsCode || (task.wbsId ? task.wbsId : t('wbsUnassigned'))],
    ['company', task.company || t('coreUnknown')],
  ];
  return `<section class="today-block" aria-label="${esc(t('todayBlockSection'))}">
    <div class="today-block-head">${notebookState('blocked')}<span class="today-record-id num">${esc(shortReference(task.id))}</span></div>
    <h2 class="today-block-title">${esc(task.title)}</h2>
    <p class="today-block-consequence today-block-reason">${esc(consequence)}</p>
    <div class="notebook-actions">${button('todayBlockOpen', 'today-open', `data-kind="task" data-id="${esc(task.id)}"`, 'notebook-primary')}</div>
    <details class="today-block-details"><summary>${esc(t('todayBlockDetails'))}</summary>
      <dl class="meta-grid">${context.map(([key, value]) => `<div><dt>${esc(t(key))}</dt><dd>${esc(value)}</dd></div>`).join('')}
        <div><dt>${esc(t('due'))}</dt><dd>${hasDue
          ? `<time class="num${task.due < day ? ' overdue' : ''}" datetime="${esc(task.due)}">${esc(dateLabel(task.due))}</time>`
          : esc(t('noDue'))}</dd></div>
        <div><dt>${esc(t('todayBlockReasonLabel'))}</dt><dd>${esc(reason)}</dd></div>
        ${task.assignee ? `<div><dt>${esc(t('assignee'))}</dt><dd>${esc(task.assignee)}</dd></div>` : ''}
        ${task.syncStatus ? `<div><dt>${esc(t('status'))}</dt><dd>${esc(t(task.syncStatus === 'failed' ? 'syncFailed' : 'syncPending'))}</dd></div>` : ''}
      </dl>
    </details>
  </section>`;
}
function todayBlockedRow(item) {
  const { blockNote, overdueDays, hasDue, dueTodayOrPast } = item.block;
  const delay = dueTodayOrPast ? t(overdueDays === 1 ? 'todayLateDay' : 'todayLateDays').replace('{days}', overdueDays) : '';
  const consequence = [delay, t('todayBlockReason').replace('{text}', () => blockNote || t('todayBlockReasonUnknown'))].filter(Boolean).join(' · ');
  const context = item.meta.filter(Boolean).filter((value, index, values) => values.indexOf(value) === index);
  return `<li class="op-row today-blocked-row"><button type="button" class="today-row today-row-blocked" data-command="today-open" data-kind="task" data-id="${esc(item.id)}">
    <span class="today-row-problem">${notebookState(item.status)}<strong>${esc(item.title)}</strong><span class="today-record-id num">${esc(shortReference(item.id))}</span></span>
    ${hasDue ? `<time class="num today-row-time due${overdueDays > 0 ? ' overdue' : ''}" datetime="${esc(item.due)}">${esc(dateLabel(item.due))}</time>` : `<span class="today-row-time">${t('noDue')}</span>`}
    <span class="today-row-sub">${esc(consequence)}</span>
    <span class="today-row-context">${esc(context.join(' · '))}</span>
  </button></li>`;
}
function notebookRow(item, upcoming = false, actions = '') {
  if (item.status === 'blocked') return todayBlockedRow(item, actions);
  if (item.kind === 'diary-next') return `<li><button type="button" class="today-row today-row-diary-next" data-command="today-open" data-kind="diary-next" data-id="${esc(item.id)}">
    <span class="today-row-mark" aria-hidden="true">${icon('diary-next')}</span><span class="today-row-main"><strong class="today-row-clamp">${esc(item.title)}</strong>
    <span class="notebook-meta">${esc(item.meta.filter(Boolean).join(' · '))}</span></span>
  </button></li>`;
  const type = ({ task: 'tasks', recent: 'tasks', progress: 'progress', deviation: 'deviations', diary: 'diary' })[item.kind];
  const column = upcoming ? `<time class="num" datetime="${esc(item.due)}">${esc(dateLabel(item.due))}</time>`
    : notebookTime(item.time) || '<span aria-hidden="true">—</span>';
  return `<li><button type="button" class="today-row" data-command="today-open" data-kind="${item.kind}" data-id="${esc(item.id)}">
    <span class="today-row-time">${column}</span><span class="today-row-main"><strong>${esc(item.title)}</strong>
      <span class="notebook-meta">${esc([...new Set(item.meta.filter(Boolean))].join(' · '))}</span>
      ${item.note ? `<span class="notebook-meta prewrap">${esc(item.note)}</span>` : ''}</span>
    ${notebookState(item.status)}<span class="today-row-mark" aria-hidden="true">${icon(type)}<span>›</span></span>
  </button>${actions}</li>`;
}
const todaySkeleton = (lines = 1) => `<span class="skeleton-list" aria-hidden="true">${'<span></span>'.repeat(lines)}</span>`;
const TODAY_QUEUE_TYPES = Object.freeze(['create_task', 'transition_task', 'create_diary', 'create_attachment']);
function todayQueueModel(ops = pendingOps) {
  const supported = ops.filter(op => TODAY_QUEUE_TYPES.includes(op?.op_type));
  return {
    ops: supported,
    counts: Object.fromEntries(TODAY_QUEUE_TYPES.map(type => [type, supported.filter(op => op.op_type === type).length])),
    failed: supported.filter(op => op.status === 'failed').length,
    needsProvenance: supported.filter(op => op.status === 'needs_provenance' || taskLocationNeedsReview(op)).length,
  };
}
function todayQueueMarkup(queue) {
  const issue = (count, key) => count ? `<p class="today-queue-issue" role="alert"><strong class="num">${count}</strong> ${esc(t(key))}</p>` : '';
  return `<section class="today-queue" aria-labelledby="today-queue-title">
    <div class="queue-head"><h2 id="today-queue-title">${esc(t('todayQueueTitle'))}</h2><span class="queue-count num">${queue.ops.length}</span></div>
    <p class="notebook-meta" role="status"><strong class="num">${queue.ops.length}</strong> ${esc(t('todayQueued'))}</p>
    <ul class="today-queue-types">${TODAY_QUEUE_TYPES.map(type => `<li data-queue-type="${type}"><span>${esc(t(`todayQueue_${type}`))}</span><strong class="num">${queue.counts[type]}</strong></li>`).join('')}</ul>
    ${issue(queue.failed, 'todayQueueFailed')}${issue(queue.needsProvenance, 'todayQueueNeedsProvenance')}
  </section>`;
}
function renderToday() {
  const day = operationalDay().date;
  // The quality lists join progress and deviations with the same resource
  // pattern, but only inside the strict quality module and online: they are
  // never cached for offline Today and hidden modules are never requested.
  const qualityVisible = moduleVisible('quality');
  const resourceNames = qualityVisible ? ['progress', 'deviations', 'wirs', 'itp', 'quality'] : ['progress', 'deviations'];
  // A quality list capped at the bounded list limit is incomplete news: the
  // newest records may hide older signals, so Today must not claim full data.
  const qualityListCaps = { wirs: QUALITY_WIR_LIST_LIMIT, itp: QUALITY_ITP_LIST_LIMIT, quality: QUALITY_NCR_LIST_LIMIT };
  const resources = resourceNames.filter(name => moduleVisible(name)).map(name => {
    const entry = offline ? null : coreResource(name);
    const cached = state.todayResources?.[siteId]?.[name];
    const denied = accessDeniedError(entry?.error);
    const capped = !denied && qualityListCaps[name] && Array.isArray(entry?.data) && entry.data.length >= qualityListCaps[name];
    const status = denied ? null : offline ? (cached ? 'todayCached' : 'todayUnavailableOffline')
      : entry.pending ? 'loading' : entry.error ? 'todayResourceError' : !entry.data.length ? 'todayResourceEmpty' : capped ? 'todayResourceCapped' : null;
    return { name, entry, status, denied };
  });
  const incomplete = resources.some(({ entry, status, denied }) => !denied && (entry?.pending || entry?.error
    || status === 'todayUnavailableOffline' || status === 'todayResourceCapped'));
  const resourceStates = resources.filter(row => row.status).map(({ name, entry, status }) => {
    const label = `${t(name)} · ${t(status)}`;
    return `<p class="notebook-meta" role="${entry?.error ? 'alert' : 'status'}">${esc(label)}${entry?.pending ? todaySkeleton() : ''}${entry?.error ? ` ${button('retry', 'today-retry', `data-resource="${name}"`)}` : ''}</p>`;
  }).join('');
  const tasksVisible = moduleVisible('tasks');
  const diaryVisible = moduleVisible('diary');
  const tasks = tasksVisible ? filterSortRecords(siteTasks().filter(task => task.status !== 'closed'), {},
    [{ key: 'due' }, { key: 'title' }, { key: 'id' }]).map(task => todayTaskItem(task, day)) : [];
  const deviationRows = offline ? state.todayResources?.[siteId]?.deviations
    : resources.find(({ name }) => name === 'deviations')?.entry?.data;
  // Role queues (F-07a): every queue is keyed by real assignments and
  // permissions, and quality signals only exist from loaded lists.
  const qualityLists = {};
  for (const { name, entry, denied } of resources) {
    if (!['wirs', 'itp', 'quality'].includes(name) || denied) continue;
    if (entry?.pending || entry?.error || !Array.isArray(entry?.data)) continue;
    qualityLists[name === 'wirs' ? 'wirs' : name === 'itp' ? 'itps' : 'ncrs'] = entry.data;
  }
  const queues = todayRoleQueues({
    tasks: tasksVisible ? siteTasks() : [],
    deviations: moduleVisible('deviations') && Array.isArray(deviationRows) ? deviationRows : [],
    quality: qualityLists, userId: session?.user.id, userRole: role(),
    modules: currentModules(), canReview: canReviewTask, day,
    operationalDayOf: instant => operationalDay(new Date(instant)).date,
  });
  const review = tasks.filter(item => item.inVerification);
  const verify = review.filter(item => item.status === 'to_verify');
  const blockedTasks = tasksVisible ? filterSortRecords(siteTasks().filter(task => task.status === 'blocked'), {},
    [{ key: 'due' }, { key: 'title' }, { key: 'id' }]) : [];
  const blockedIds = new Set(blockedTasks.map(item => item.id));
  const blockedTask = blockedTasks[0] ?? null;
  const remainingBlocked = blockedTasks.slice(1).map(raw => tasks.find(item => item.id === raw.id));
  const work = tasks.filter(item => item.status !== 'to_verify' && !item.inVerification && !blockedIds.has(item.id)
    && validDate(item.due) && item.due <= day);
  const upcomingProgress = moduleVisible('progress') ? todayResource('progress').filter(hasOpenProgressSteps).map(item => ({
    kind: 'progress', id: item.id, title: item.description, due: progressPlannedDay(item), meta: [t('todayOpenSteps')],
  })).filter(item => item.due > day) : [];
  const upcoming = filterSortRecords([
    ...tasks.filter(item => !item.inVerification && !blockedIds.has(item.id) && validDate(item.due) && item.due > day), ...upcomingProgress,
  ], {}, [{ key: 'due' }, { key: 'title' }]).map(item => ({ ...item, status: 'upcoming' }));
  const todayRows = currentTodayActions(day);
  const diaryNext = todayRows.find(item => item.kind === 'diary-next') || null;
  const other = todayRows.filter(item => !['diary-next', 'deviation'].includes(item.kind)).map(item => ({
    kind: item.kind, id: item.id, title: item.kind === 'diary' ? t('todayDiaryToday') : (item.title || t('journalToday')),
    status: item.meta.status,
    meta: [t(item.meta.label), item.meta.status && !Object.hasOwn(notebookStates, item.meta.status) && t(item.meta.status),
      item.meta.date && dateLabel(item.meta.date), item.meta.shift && t(item.meta.shift)],
  }));
  const deviationWork = moduleVisible('deviations') ? todayResource('deviations')
    .filter(item => ['open', 'approved', 'in_progress', 'work_completed'].includes(item.status)).map(item => ({
      kind: 'deviation', id: item.id, title: item.title || item.description || item.id, status: item.status,
      meta: [t('todayReadOnly'), !Object.hasOwn(notebookStates, item.status) && t(item.status)],
    })) : [];
  const workRows = [...work, ...other, ...deviationWork].filter((item, index, rows) =>
    rows.findIndex(row => row.kind === item.kind && row.id === item.id) === index);
  const kpis = [];
  if (tasksVisible) {
    const taskCounts = counts(siteTasks(), day);
    kpis.push(['todayKpiBlocked', taskCounts.blocked], ['todayKpiVerify', taskCounts.review], ['todayKpiOverdue', taskCounts.overdue]);
  }
  if (moduleVisible('deviations') && Array.isArray(deviationRows)) kpis.push(['todayKpiDeviations', deviationManagementCount(deviationRows)]);
  const ribbonKeys = { todayKpiBlocked: 'todayRibbonBlocked', todayKpiVerify: 'todayRibbonVerify', todayKpiOverdue: 'todayRibbonOverdue', todayKpiDeviations: 'todayRibbonDeviations' };
  const kpiStrip = kpis.length ? `<ul class="kpi-ribbon" aria-label="${esc(t('today'))}">${kpis.map(([key, value]) =>
    `<li><span class="kpi-ribbon-label">${esc(t(ribbonKeys[key] || key))}</span><strong class="num">${value}</strong></li>`).join('')}</ul>` : '';
  const handover = diaryNext ? `<section class="handover-card" aria-labelledby="today-handover-title">
    <div class="handover-head"><span class="handover-label" id="today-handover-title"><svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 16l-4-4 4-4M17 8l4 4-4 4M3 12h18"/></svg>${esc(t('todayHandover'))}</span>
      <span class="handover-source">${esc([t('todayHandoverFrom'), diaryNext.meta.date && dateLabel(diaryNext.meta.date), diaryNext.meta.shift && t(diaryNext.meta.shift)].filter(Boolean).join(' · '))}</span></div>
    <p class="handover-text"><button type="button" class="today-row-diary-next handover-open" data-command="today-open" data-kind="diary-next" data-id="${esc(diaryNext.id)}">${esc(diaryNext.title)}</button></p></section>` : '';
  const verifyRows = review;
  const verifyNote = verifyRows.length && verifyRows.every(item => item.reviewDenied)
    ? `<p class="note today-verify-note">${t('verifyNoPermission')}</p>` : '';
  const verifyAreaIds = new Set(review.map(item => item.id));
  const itemById = new Map(tasks.map(item => [item.id, item]));
  const lateDays = due => validDate(due) && validDate(day) && due < day
    ? Math.round((Date.parse(day) - Date.parse(due)) / 86_400_000) : 0;
  const personalTaskItem = (row, meta = []) => {
    const item = itemById.get(row.id);
    return item ? { ...item, meta: [...meta, ...item.meta] } : null;
  };
  // A verification row never repeats in the personal queue: the verification
  // queue above already shows it (F-07a dedup).
  const mineItems = queues.mine.filter(row => !verifyAreaIds.has(row.id))
    .map(row => personalTaskItem(row)).filter(Boolean);
  const siteItems = queues.site.map(row => row.kind === 'task'
    ? personalTaskItem(row, row.signal === 'overdue'
      ? [t(lateDays(row.due) === 1 ? 'todayLateDay' : 'todayLateDays').replace('{days}', lateDays(row.due))] : [])
    : {
      kind: 'deviation', id: row.id, title: row.title, status: row.status,
      meta: [t('todayReadOnly'), !Object.hasOwn(notebookStates, row.status) && t(row.status)],
    }).filter(Boolean);
  // Quality rows carry the canonical code beside the title (F-08) and read-only
  // labels from the existing status vocabulary.
  const qualityStatusKeys = { wir: 'wirStatusRequested', itp: 'itpStatusReady',
    issued: 'qualityStatusIssued', response_recorded: 'qualityStatusResponseRecorded' };
  const todayQualityRow = row => {
    const meta = [t({ wir: 'wirs', itp: 'itp', ncr: 'quality' }[row.kind]),
      t(qualityStatusKeys[row.kind === 'ncr' ? row.status : row.kind] || 'coreUnknown'),
      row.days != null && row.days >= 0 ? t(row.days === 1 ? 'todayQualityWaitDay' : 'todayQualityWaitDays').replace('{days}', row.days) : ''].filter(Boolean);
    return `<li class="op-row today-quality-row"><button type="button" class="today-row" data-command="today-open" data-kind="${esc(row.kind)}" data-id="${esc(row.id)}">
      <span class="today-row-main"><strong>${esc(row.title)}</strong><span class="today-record-id num">${esc(row.code || row.id)}</span>
        <span class="notebook-meta">${esc(meta.join(' · '))}</span></span>
      <span class="today-row-mark" aria-hidden="true">${icon(row.kind === 'ncr' ? 'quality' : row.kind)}<span>›</span></span>
    </button></li>`;
  };
  const recent = tasksVisible ? recentActions({ tasks: siteTasks() }).map(item => ({
    ...item, kind: 'recent', status: 'closed', time: item.date,
    meta: [item.date ? timeLabel(item.date) : t('todayClosureUnknown')],
  })) : [];
  const section = (id, title, rows, head = '', render = item => notebookRow(item, false, '')) => rows.length ? `<section aria-labelledby="${id}">
    <div class="notebook-section-head"><h2 id="${id}">${t(title)}</h2><span class="num">${rows.length}</span></div>
    ${head}<ul class="op-list today-list">${rows.map(render).join('')}</ul></section>` : '';
  const verifyCard = item => `<article class="verify-card">
    <div class="verify-card-top">${notebookState(item.status)}${item.time ? notebookTime(item.time) : (item.due ? `<time class="verify-time num" datetime="${esc(item.due)}">${esc(dateLabel(item.due))}</time>` : '')}</div>
    <h3>${esc(item.title)}</h3>
    <p class="verify-meta">${esc(item.meta.filter(Boolean).join(' · '))}</p>
    <div class="verify-actions">${todayReviewActions(item, true)}${button('todayVerifyOpen', 'today-open', `data-kind="task" data-id="${esc(item.id)}"`, 'small verify-detail')}</div>
  </article>`;
  const workRow = item => `<li class="op-row work-row"><button type="button" class="work-row-main" data-command="today-open" data-kind="${esc(item.kind)}" data-id="${esc(item.id)}"><strong>${esc(item.title)}</strong><span>${esc(item.meta.filter(Boolean).join(' · '))}</span></button>${item.status ? notebookState(item.status) : ''}</li>`;
  const queue = todayQueueModel();
  const offlineFailedOps = queue.failed > 0 || queue.needsProvenance > 0;
  // The role queues count as content: with any personal, site or quality row
  // the day is not "nothing at all", and the calm gate below fails open only
  // when every queue is an empty array.
  const nothingAtAll = !blockedTask && !verifyRows.length && !workRows.length && !diaryNext
    && !mineItems.length && !siteItems.length && !queues.quality.length;
  const calmDay = shouldShowCalmToday({ blockedTasks, verifyRows, workRows, diaryNext, incomplete, offlineFailedOps, queues });
  const calmAction = diaryVisible ? button('todayOpenShiftDiary', 'today-diary', '', 'notebook-primary')
    : (tasksVisible || upcoming.length) ? `<button type="button" data-command="today-see-upcoming">${esc(t('todaySeeUpcoming'))}</button>` : '';
  const calm = calmDay ? `<section class="calm-banner" role="status" aria-labelledby="today-calm-title">
    <h2 id="today-calm-title">${esc(t('todayCalmTitle'))}</h2>
    <p>${esc(upcoming.length ? t('todayCalmUpcoming').replace('{count}', upcoming.length) : t('todayCalmDiary'))}</p>
    ${calmAction ? `<div class="notebook-actions">${calmAction}</div>` : ''}
  </section>` : '';
  const partial = incomplete ? `<section class="today-partial" role="status" aria-labelledby="today-partial-title">
    <h2 id="today-partial-title">${esc(t('todayPartialTitle'))}</h2><p>${esc(t('todayIncomplete'))}</p>
  </section>` : '';
  const empty = nothingAtAll && !calmDay && !incomplete ? `<div class="today-empty">${icon('today')}<h3>${t('todayEmptyTitle')}</h3>
    <p class="notebook-meta">${t('todayEmpty')}</p></div>` : '';
  const openDiary = diaryVisible ? button('openDiary', 'today-diary') : '';
  const quick = (label, action, enabled) => button(label, 'today-quick', `data-action="${action}"${enabled ? '' : ' disabled'}`);
  const quickActions = [
    tasksVisible && verify.length && canTransitionTask() ? quick('todayVerificationList', 'verify', true) : '',
    diaryVisible ? quick('todayWriteDiary', 'diary', canWriteTask()) : '',
    (tasksVisible || diaryVisible) ? quick('todayTakePhoto', 'photo', ['owner', 'editor', 'demo_user'].includes(role())) : '',
    moduleVisible('progress') ? quick('todayOpenProgress', 'progress', true) : '',
  ].join('');
  $('#main').innerHTML = `<div class="notebook today-content">
    <header class="notebook-page-head today-head"><div><h1>${t('today')}</h1><time class="num" datetime="${day}">${esc(dateLabel(day))} · ${esc(t(operationalDay().shift))}${role() ? ` · ${esc(t(`responsibleRole_${role()}`))}` : ''}</time></div>
      ${openDiary ? `<div class="notebook-actions today-head-actions">${openDiary}</div>` : ''}</header>
    <div class="today-grid">
      <div class="today-blocker-area">
        ${blockedTask ? `${todayBlockCard(blockedTask, day)}${remainingBlocked.length ? `<ul class="op-list today-blocked-list" aria-label="${esc(t('todayBlockSection'))}">${remainingBlocked.map(todayBlockedRow).join('')}</ul>` : ''}` : ''}
        ${calm}${empty}${partial}
      </div>
      ${nothingAtAll ? '' : `<section class="today-verify-area" aria-labelledby="today-verify-heading">
        <div class="queue-head"><h2 id="today-verify-heading">${t('todayVerifyQueue')}</h2><span class="queue-count num">${verifyRows.length}</span></div>
        ${verifyNote}
        ${verifyRows.length ? `<div class="verify-rail op-list" role="region" aria-label="${esc(t('todayVerifyQueue'))}">${verifyRows.map(verifyCard).join('')}</div>` : `<p class="notebook-meta">${esc(t('todayVerifyEmpty'))}</p>`}
      </section>
      <section class="today-work-area" aria-labelledby="today-work-heading">
        ${handover}
        <div class="queue-head"><h2 id="today-work-heading">${t('todayWork')}</h2><span class="queue-count num">${workRows.length}</span></div>
        ${workRows.length ? `<ul class="op-list work-list">${workRows.map(workRow).join('')}</ul>` : `<p class="notebook-meta">${esc(t('todayWorkEmpty'))}</p>`}
        ${section('today-mine-heading', 'todayMineQueue', mineItems)}
        ${section('today-site-heading', 'todaySiteQueue', siteItems)}
        ${section('today-quality-heading', 'todayQualityQueue', queues.quality, '', todayQualityRow)}
      </section>`}
      <div class="today-aside-area">${kpiStrip}</div>
      <div class="today-quick-area">
        ${quickActions ? `<section class="quick-actions-card" aria-labelledby="today-quick-title"><h2 id="today-quick-title">${t('todayQuick')}</h2><div class="quick-actions-grid">${quickActions}</div></section>` : ''}
        ${offline || pendingOps.length ? todayQueueMarkup(queue) : ''}
        ${tasksVisible || upcoming.length ? `<section id="today-upcoming" class="today-upcoming" aria-labelledby="today-upcoming-title">
          <div class="notebook-section-head"><h2 id="today-upcoming-title" tabindex="-1">${t('todayUpcoming')}</h2><span>${t('todayOutsideDay')}</span></div>
          ${upcoming.length ? `<ul class="op-list today-list">${upcoming.map(item => notebookRow(item, true)).join('')}</ul>`
            : `<p class="notebook-meta">${t('todayUpcomingEmpty')}</p>`}</section>` : ''}
        ${section('today-recent', 'todayRecent', recent)}
        ${resourceStates ? `<div class="today-resource-states">${resourceStates}</div>` : ''}
      </div>
    </div>
  </div>`;
}
function openTodayAction(control) {
  const { id, kind } = control.dataset;
  let target;
  if (kind === 'task' || kind === 'recent') {
    if (siteTasks().some(task => task.id === id)) target = { view: 'tasks', filters: { id } };
  } else if (kind === 'progress') {
    if (todayResource('progress').some(item => item.id === id)) target = { view: 'progress', filters: { id } };
  } else if (kind === 'deviation') {
    if (todayResource('deviations').some(item => item.id === id)) target = { view: 'deviations', filters: { id } };
  } else if (kind === 'wir' || kind === 'itp' || kind === 'ncr') {
    // Quality signals reuse the exceptions navigation: the target view loads
    // its list and the same record already rendered in Today opens in detail.
    const targetView = { wir: 'wirs', itp: 'itp', ncr: 'quality' }[kind];
    if (!coreData(targetView).some(row => row?.id === id) || !moduleVisible(targetView)) return;
    originContext = null;
    pendingExceptionDetail = { view: targetView, id };
    go(targetView);
    return;
  } else {
    target = currentTodayActions().find(row => row.id === id && row.kind === kind)?.target;
  }
  if (!target || !moduleVisible(target.view)) return;
  if (target.view === 'deviations') { originContext = null; void showCoreDetail('deviations', id); return; }
  if (target.view === 'tasks') {
    // Keep user filters and the active saved view untouched: the origin context
    // carries the point selection for the tasks list.
    originContext = { source: 'today', taskId: id, returnTo: 'today' };
    taskView = 'list';
  } else {
    originContext = null;
    if (target.view === 'diary') reportDate = target.date;
    else coreFilters[target.view] = { ...Object.fromEntries(Object.keys(coreFilters[target.view]).map(key => [key, ''])), ...target.filters };
  }
  go(target.view);
}
function runTodayQuick(action) {
  originContext = null;
  if (action === 'verify' && canTransitionTask()) {
    resetSavedViews(); filters = { ...filters, status: 'to_verify', kind: 'ordinary', closable: true }; taskView = 'light'; go('tasks');
  } else if (action === 'diary' && moduleVisible('diary') && canWriteTask()) {
    reportDate = operationalDay().date; showEntryForm();
  } else if (action === 'progress' && moduleVisible('progress')) {
    coreFilters.progress = { wbsId: '' }; go('progress');
  } else if (action === 'photo' && ['owner', 'editor', 'demo_user'].includes(role()) && (moduleVisible('tasks') || moduleVisible('diary'))) {
    const targets = todayPhotoTargets();
    showModal(t('todayTakePhoto'), `<p class="note">${t('todayPhotoTarget')}</p>${targets.length
      ? `<div class="today-photo-targets">${targets.map(item => `<button type="button" data-command="today-photo-target" data-entity-type="${item.type}" data-id="${esc(item.id)}">${esc(item.title)}</button>`).join('')}</div>`
      : `<p>${t('todayPhotoEmpty')}</p>`}`);
  }
}
function openTodayPhoto(type, id) {
  if (!canWriteTask() || !todayPhotoTargets().some(item => item.type === type && item.id === id)) return;
  showAttachmentForm(type, id, { camera: true });
  $('#attachment-form [name=file]')?.click();
}
function renderOverview() {
  // D4: sites and reporting live outside the five hubs; the overview is their
  // entry point in the authenticated shell.
  const shortcuts = `<nav class="overview-shortcuts" aria-label="${t('hubNavLabel')}">`
    + `<a href="#sites">${t('manageSites')}</a>`
    + (moduleVisible('reporting') ? `<a href="#reporting">${t('reporting')}</a>` : '')
    + `</nav>`;
  $('#main').innerHTML = heading('overviewTitle', 'overviewSub',
    button('layoutCustomize', 'layout-open') + button('reportPrint', 'open-report')
    + (canImport() ? button('importOpen', 'import-open') : '')
    + (canWriteTask() ? button('newTask', 'new-task', '', 'primary') : ''))
    + shortcuts
    + `<div class="date-caption">${t('today')} · ${new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date())}</div>`
    + `<div id="overview-widgets" aria-live="polite" aria-busy="true"><p role="status">${t('loading')}</p></div>`;
  void loadOverviewDashboard();
}

// The overview renders twice (layout first, figures later). The usage result is kept
// outside the DOM so the second render can paint it instead of resetting to "Loading".
function assistantUsageBodyHtml() {
  const state = assistantUsageState;
  if (!state || state.siteId !== siteId) return `<p role="status">${t('loading')}</p>`;
  if (state.error || !state.usage) return esc(t('aiUsageUnavailable'));
  const usage = state.usage;
  const stateLabel = {
    normal: ['aiUsageNormal', ''], warning: ['aiUsageWarning', 'high'],
    critical: ['aiUsageCritical', 'urgent'], blocked: ['aiUsageBlocked', 'urgent'],
  }[usage.status] || ['aiUsageNormal', ''];
  const usd = (value, maximumFractionDigits = 2) => formatDisplayNumber(value, {
    kind: 'money', language, currency: 'USD', currencyDisplay: 'code', maximumFractionDigits, roundingMode: 'trunc',
  });
  const month = new Intl.DateTimeFormat(language, { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${usage.month}-01T00:00:00Z`));
  const amount = usage.estimated_cost_usd;
  const total = amount == null ? t('aiUsageAmountUnknown') : usd(amount, amount < 0.01 ? 9 : 2);
  const thresholds = t('aiUsageThresholds').replace(/\{(warning|critical|blocked)\}/g,
    (_, key) => usd(usage.thresholds_usd[key]));
  return `<div class="assistant-usage-summary"><span>${esc(month)}</span>
    <strong>${esc(total)}</strong> <span class="badge ${stateLabel[1]}">${t(stateLabel[0])}</span></div>
    <p class="note">${esc(thresholds)}</p>${usage.unpriced_requests
    ? `<p class="note">${esc(t('aiUsageIncomplete').replace('{count}', usage.unpriced_requests))}</p>` : ''}`;
}
function applyAssistantUsage() {
  const body = $('#assistant-usage-body');
  if (!body) return;
  if (assistantUsageState?.error === 403 || currentSite()?.assistant_enabled !== true) {
    const section = body.closest?.('aside, section');
    if (section) section.hidden = true;
    return;
  }
  body.innerHTML = assistantUsageBodyHtml();
}
async function loadAssistantUsage() {
  const selected = siteId, user = session?.user.id;
  if (!selected || role() !== 'owner' || currentSite()?.assistant_enabled !== true) return;
  const load = ++assistantUsageLoad;
  const current = () => load === assistantUsageLoad && view === 'overview' && siteId === selected
    && session?.user.id === user && role() === 'owner'
    && currentSite()?.assistant_enabled === true && Boolean($('#assistant-usage-body'));
  if (offline) {
    assistantUsageState = { siteId: selected, error: 'offline' };
    applyAssistantUsage();
    return;
  }
  try {
    const usage = await freshApi.assistantUsage(selected);
    if (!current()) return;
    assistantUsageState = { siteId: selected, usage };
  } catch (error) {
    if (!current()) return;
    assistantUsageState = { siteId: selected, error: error.status ?? 'unavailable' };
  }
  applyAssistantUsage();
}

function localOverviewWidgets() {
  const tasks = siteTasks(), count = counts(tasks), total = tasks.length;
  const attention = tasks.filter(task => task.status !== 'closed').sort((a, b) => {
    const score = task => (task.status === 'blocked' ? 10 : task.status === 'to_verify' ? 6 : 0) + (task.due && task.due < today() ? 12 : 0) + PRIORITIES.indexOf(task.priority);
    return score(b) - score(a) || (a.due || '9999').localeCompare(b.due || '9999');
  }).slice(0, 5);
  const diaryDate = operationalDay().date;
  const lastEntry = state.diary.filter(item => item.siteId === siteId && item.date === diaryDate).at(-1);
  return {
    priority_work: `<section class="panel"><div class="panel-header"><h2>${t('priorityWork')}</h2><a class="panel-link" href="#tasks">${t('seeAll')} →</a></div>${attention.length ? attention.map(taskRow).join('') : empty('noTasks', 'noTasksHint')}</section>`,
    daily_pulse: `<section class="panel"><div class="panel-header"><h2>${t('dailyPulse')}</h2><a class="panel-link" href="#today">${t('today')} →</a></div><div class="panel-body"><div class="metrics">${['execution', 'review', 'closed', 'overdue'].map(key => `<div class="metric ${key === 'overdue' ? 'alert' : key === 'closed' ? 'complete' : key}"><div class="metric-top">${t(key)}${icon(key)}</div><strong data-metric="${key}">${count[key]}</strong><small>${t(`${key}Hint`)}</small></div>`).join('')}</div><div class="progress-label"><span>${t('verifiedProgress')}</span><strong>${count.closed} / ${total}</strong></div><div class="progress-track"><span style="width:${total ? count.closed / total * 100 : 0}%"></span></div><p class="note">${total - count.closed} ${t('nonClosed')}</p><div class="summary-stack">${!count.blocked && !count.review ? `<p class="note">${t('pulseClear')}</p>` : `<div class="summary-line"><strong>${count.blocked} ${t('blockedPlural')}</strong><p>${count.review} ${t('reviewPlural')}</p></div>`}${count.review ? `<div class="summary-line"><strong>${t('workingRule')}</strong><p>${t('workingRuleNote')}</p></div>` : ''}</div></div></section>`,
    journal_today: `<section class="panel"><div class="panel-header"><h2>${t('journalToday')}</h2>${lastEntry && moduleVisible('diary') ? `<a class="panel-link" href="#diary" data-command="go-diary">${t('openDiary')} →</a>` : ''}</div><div class="panel-body"><p class="notebook-meta">${t('reportDate')} <time datetime="${esc(diaryDate)}">${esc(dateLabel(diaryDate))}</time></p><p class="notebook-meta prewrap diary-today-text">${lastEntry ? esc(lastEntry.actual) : t('noDiary')}</p>${syncBadge(lastEntry)}${!lastEntry && moduleVisible('diary') ? button('draft', 'go-diary') : ''}</div></section>`,
  };
}

// Reporting is online-only; a replaced view never receives a late aggregate response.
function renderReporting() {
  $('#main').innerHTML = heading('reporting', 'reportingSub', button('reportingRefresh', 'reporting-refresh'))
    + `<p class="note" role="note">${t('reportingScopeNote')}</p>`
    + `<div id="reporting-overview" class="reporting-overview" aria-busy="true"><p role="status">${t('reportingLoading')}</p></div>`;
  void loadReporting($('#reporting-overview'));
}
async function loadReporting(target) {
  const selected = siteId, user = session?.user.id;
  const current = () => view === 'reporting' && siteId === selected && session?.user.id === user
    && moduleVisible('reporting') && document.body.contains(target);
  try {
    const data = await freshApi.reportingOverview();
    if (!current()) return;
    target.innerHTML = renderReportingOverview(data);
  } catch {
    if (current()) target.innerHTML = `<p role="alert">${t('reportingError')}</p>`;
  } finally {
    if (current()) target.setAttribute('aria-busy', 'false');
  }
}
function renderReportingOverview(data) {
  if (!data.configured) return empty('reportingNotConfigured', 'reportingNotConfiguredHint');
  if (!data.scopes.length) return empty('reportingEmpty', 'reportingEmptyHint');
  const families = ['employees', 'work_days', 'time_schedule', 'site_progress_items', 'daily_logs', 'deviations'];
  const timestamp = value => value == null ? esc(t('reportingUnknown'))
    : `<time datetime="${esc(value)}">${esc(timeLabel(value))}</time>`;
  return data.scopes.map(scope => `<article class="panel panel-body reporting-scope">
    <h2>${t('reportingProject')}: <span class="reporting-ref">${esc(scope.projectReference ?? t('reportingUnknown'))}</span></h2>
    <dl class="reporting-dates"><div><dt>${t('reportingScopeId')}</dt><dd>${esc(scope.scopeId ?? t('reportingUnknown'))}</dd></div><div><dt>${t('reportingExportDate')}</dt><dd>${scope.exportDate == null ? esc(t('reportingUnknown'))
      : `<time datetime="${esc(scope.exportDate)}">${esc(dateLabel(scope.exportDate))}</time>`}</dd></div>
      <div><dt>${t('reportingLoadedAt')}</dt><dd>${timestamp(scope.loadedAt)}</dd></div></dl>
    <div class="table-scroll"><table><caption>${t('reportingCounts')}</caption>
      <thead><tr><th scope="col">${t('reportingFamily')}</th><th scope="col">${t('reportingRows')}</th></tr></thead>
      <tbody>${families.map(family => `<tr><th scope="row">${t(`reportingFamily_${family}`)}</th><td>${esc(scope.counts[family])}</td></tr>`).join('')}</tbody>
      <tfoot><tr><th scope="row">${t('reportingTotalRows')}</th><td>${esc(scope.totalRows)}</td></tr></tfoot></table></div>
    <p class="reporting-quality">${t('reportingQualityIssues')}: <strong>${esc(scope.qualityIssues)}</strong></p>
  </article>`).join('');
}
// Every report opening fetches current data; a late response cannot print another site or view.
function renderReport() {
  $('#main').innerHTML = heading('report', 'reportSub', button('reportCsvProgress', 'report-csv-progress', 'disabled')
    + button('reportCsvDeviations', 'report-csv-deviations', 'disabled') + button('reportPrint', 'open-report', 'disabled'))
    + `<div id="site-report" class="site-report" aria-busy="true"><p role="status">${t('loading')}</p></div>`;
  void loadReport($('#site-report'));
}
async function loadReport(target) {
  const selected = siteId, user = session?.user.id;
  const current = () => view === 'report' && siteId === selected && session?.user.id === user && document.body.contains(target);
  try {
    const data = await freshApi.report(selected);
    if (!current()) return;
    const percent = value => value == null ? esc(t('coreUnknown')) : `<span>${coreNumber(value, 'percent')}%</span>
      <span class="report-bar" aria-hidden="true"><span style="width:${Math.min(100, Math.max(0, Number(value)))}%"></span></span>`;
    const table = (caption, columns, rows) => `<div class="report-table-wrap"><table class="report-table"><caption>${t(caption)}</caption>
      <thead><tr>${columns.map(key => `<th scope="col">${t(key)}</th>`).join('')}</tr></thead>
      <tbody>${rows.length ? rows.map(cells => `<tr>${cells.map((cell, index) => index === 0 ? `<th scope="row">${cell}</th>` : `<td>${cell}</td>`).join('')}</tr>`).join('')
        : `<tr><td colspan="${columns.length}">${t('noResults')}</td></tr>`}</tbody></table></div>`;
    // Keep an explicit UTC label on the timestamp, including on the printed copy.
    const generated = new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB', {
      dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC',
    }).format(new Date(data.generated_at));
    target.innerHTML = `<header class="report-header"><h2>${esc(data.site.code)} · ${esc(data.site.name)}</h2>
      <p>${t('reportGenerated')}: <time datetime="${esc(data.generated_at)}">${esc(generated)} UTC</time></p></header>`
      + '<section>' + table('reportCockpit', ['reportArea', 'reportItems', 'reportActual', 'reportPlanned', 'reportSource'],
        data.progress.map(row => [esc(row.area), coreNumber(row.items, 'count'), percent(row.actual), percent(row.planned), esc(t(`reportSource_${row.source}`))]))
      + `<h3>${t('earnedValueTitle')}</h3>` + earnedValueSummary(data.earnedValue) + '</section>'
      + table('deviations', ['reportArea', 'reportTotal', 'reportOpen', 'reportClosed', 'reportByStatus'],
        data.deviations.map(row => [esc(row.area), coreNumber(row.total, 'count'), coreNumber(row.open, 'count'), coreNumber(row.closed, 'count'),
          row.by_status.map(entry => `<span class="report-status">${esc(entry.status == null ? t('coreUnknown') : t(entry.status))}: ${coreNumber(entry.count, 'count')}</span>`).join(' ')]))
      + reconciliationReport(data.reconciliation);
    target.setAttribute('aria-busy', 'false');
    lastReport = data;
    for (const command of ['open-report', 'report-csv-progress', 'report-csv-deviations']) {
      const control = $('#main [data-command="' + command + '"]');
      if (control) control.disabled = false;
    }
    if (reportPrintIntent?.site === selected && reportPrintIntent?.user === user) {
      const intent = reportPrintIntent;
      await document.fonts?.ready;
      requestAnimationFrame(() => {
        if (!current() || reportPrintIntent !== intent) return;
        reportPrintIntent = null;
        window.print();
      });
    }
  } catch (error) {
    if (!current()) return;
    target.setAttribute('aria-busy', 'false');
    target.innerHTML = `<div role="alert"><p>${esc(errorMessage(error))}</p>${button('retry', 'report-retry')}</div>`;
  }
}

// Overview dashboard: counters plus three small charts, computed server-side per site and cached.
const overviewCache = new Map();
function earnedValueSummary(value) {
  if (!value?.available) return `<p class="note">${t('earnedValueNoHours')}</p>`;
  const plainHours = number => number == null ? t('coreUnknown') : formatDisplayNumber(number, { kind: 'hours', language });
  const amount = number => number == null ? t('coreUnknown') : `${coreNumber(number, 'hours')} h`;
  const maximum = Math.max(1, value.ev_hours ?? 0, value.pv_hours ?? 0, value.ac_hours ?? 0);
  const bar = (label, number, className) => {
    const width = Math.max(0, Math.min(100, ((number ?? 0) / maximum) * 100)).toFixed(1);
    return `<div class="earned-row"><span class="earned-label">${t(label)}</span><strong class="earned-value">${amount(number)}</strong><span class="earned-track" role="img" aria-label="${esc(t(label))}: ${esc(plainHours(number))} h"><span class="earned-fill ${className}" style="width:${width}%"></span></span></div>`;
  };
  const index = (label, number, hint, partial = false) => `<div class="earned-index${partial ? ' earned-index-partial' : ''}"><span>${t(label)}${partial ? ` <em class="earned-badge">${t('earnedValuePartialBadge')}</em>` : ''}</span><strong>${coreNumber(number)}</strong><small>${t(hint)}</small></div>`;
  const partial = value.ac_hours != null && value.ev_hours != null && Number(value.ac_hours) < Number(value.ev_hours);
  return `<p class="note earned-intro">${t('earnedValueIntro')}</p>`
    + `<div class="earned-bars">${bar('earnedValuePlanned', value.pv_hours, 'planned')}${bar('earnedValueProduced', value.ev_hours, 'produced')}${bar('earnedValueBooked', value.ac_hours, 'booked')}</div>`
    + (partial ? `<p class="note earned-caveat" role="note">${t('earnedValuePartial')}</p>` : '')
    + `<div class="earned-indices">${index('earnedValueEfficiency', value.cpi, 'earnedValueEfficiencyHint', partial)}${index('earnedValueSchedule', value.spi, 'earnedValueScheduleHint')}</div>`
    + (value.items_without_hours ? `<p class="note">${t('earnedValueMissingHours')}: ${coreNumber(value.items_without_hours, 'count')}</p>` : '')
    + `<details class="earned-help"><summary>${t('earnedValueHowTo')}</summary><p>${t('earnedValueFormula')}</p></details>`;
}
const STATUS_COLORS = { open: 'var(--amber-border)', approved: 'var(--review)', in_progress: 'var(--action)',
  work_completed: 'var(--ink-3)', closed: 'var(--ink)', rejected: 'var(--critical)' };
function donut(data, total) {
  const radius = 54, circumference = 2 * Math.PI * radius;
  let offset = 0;
  const arcs = data.filter(row => row.count > 0).map(row => {
    const fraction = total ? row.count / total : 0;
    const segment = `<circle r="${radius}" cx="70" cy="70" fill="transparent" stroke="${STATUS_COLORS[row.status] || 'var(--ink-3)'}" stroke-width="18" stroke-dasharray="${(fraction * circumference).toFixed(2)} ${circumference.toFixed(2)}" stroke-dashoffset="${(-offset * circumference).toFixed(2)}" transform="rotate(-90 70 70)"></circle>`;
    offset += fraction;
    return segment;
  }).join('');
  return `<svg class="donut" viewBox="0 0 140 140" role="img" aria-label="${t('dashDeviations')}"><circle r="${radius}" cx="70" cy="70" fill="transparent" stroke="var(--surface-3)" stroke-width="18"></circle>${arcs}<text x="70" y="68" text-anchor="middle" class="donut-value">${total}</text></svg>`;
}
function sectionBars(rows) {
  const max = Math.max(1, ...rows.map(row => Math.max(row.actual ?? 0, row.planned ?? 0)));
  return `<ul class="mini-bars">${rows.map(row => `<li><span class="bar-label">${esc(row.section)}</span><span class="bar-track"><span class="bar-actual" style="width:${((row.actual ?? 0) / max * 100).toFixed(1)}%"></span>${row.planned == null ? '' : `<span class="bar-planned" style="left:${(row.planned / max * 100).toFixed(1)}%"></span>`}</span><span class="bar-value">${row.actual == null ? '—' : `${formatDisplayNumber(row.actual, { kind: 'percent', language })}%`}</span></li>`).join('')}</ul>`;
}
function renderOverviewWidgets(target, widgets, data, failed = false) {
  const content = localOverviewWidgets();
  const panel = (label, body, link = '') => `<section class="panel"><div class="panel-header"><h2>${t(label)}</h2>${link}</div><div class="panel-body">${body}</div></section>`;
  const unavailable = `<p class="note" role="status">${t(failed ? 'apiError' : 'loading')}</p>`;
  const kpis = {};
  let hoursDetail = '';
  if (data) {
    const total = (Array.isArray(data.deviations) ? data.deviations : []).reduce((sum, row) => sum + row.count, 0);
    // The KPI and the list filter share this count: a grouped payload missing a
    // management bucket stays "not available" instead of reading as zero.
    kpis.kpi_open_deviations = deviationManagementCount(data.deviations, { requireAllStatuses: true });
    const number = value => formatDisplayNumber(value, { kind: 'hours', language });
    const coverage = data.hoursCoverage;
    const weeks = weeklyBookingHours(data.hours, data.workDays || []);
    const sixWeekHours = weeks.reduce((sum, row) => sum + Number(row.hoursExact ?? row.appBookedHours), 0);
    kpis.kpi_booked_hours = number(sixWeekHours) + ' h';
    const outsideWindow = coverage ? Math.max(0, coverage.appBookedHours - sixWeekHours) : null;
    const period = coverage?.bookedFrom && coverage?.bookedTo
      ? `${esc(dateLabel(coverage.bookedFrom))} – ${esc(dateLabel(coverage.bookedTo))}` : t('coreUnknown');
    const source = !coverage || !coverage.sourceWorkDays ? t('dashSourceAbsent')
      : `${t('dashSourceCoverage')}: ${coverage.sourceWorkDays} / ${coverage.workDays}. `
        + (coverage.sourceWorkTime == null ? `${t('dashSourcePartial')}: ${number(coverage.knownSourceWorkTime)} h`
          : `${t('coreSourceWorkTime')}: ${number(coverage.sourceWorkTime)} h`);
    hoursDetail = `<div class="dashboard-hours-detail"><p>${t('dashSixWeekWindow')}: ${weeks.length ? `${esc(dateLabel(weeks[0].week))} – ${esc(dateLabel(weeks.at(-1).week))}` : t('coreUnknown')}</p>
      <p>${t('dashAllBooked')}: <strong>${coverage ? number(coverage.appBookedHours) + ' h' : t('coreUnknown')}</strong> · ${period}</p>
      <p>${t('dashOutsideWindow')}: <strong>${coverage ? number(outsideWindow) + ' h' : t('coreUnknown')}</strong></p>
      <p>${source}</p></div>`;
    // The claims KPIs are present only when the dashboard payload carries
    // claims (the impacts module); otherwise the client hides them.
    if (data.claims) {
      kpis.kpi_open_claims = money(data.claims.open);
      kpis.kpi_settled_claims = money(data.claims.settled);
    }
    const maxHours = Math.max(1, ...weeks.map(row => Math.max(row.appBookedHours, row.sourceWorkTime ?? 0)));
    const panelLink = (href, label) => `<a class="panel-link" href="#${href}">${esc(t(label))}</a>`;
    content.deviations_by_status = panel('dashDeviations', `<div class="dash-donut">${donut(data.deviations, total)}
      <ul class="donut-legend">${data.deviations.map(row => `<li><i style="background:${STATUS_COLORS[row.status] || 'var(--ink-3)'}"></i>${esc(t(deviationStatusLabelKey(row.status)))}<strong>${row.count}</strong></li>`).join('')}</ul></div>`, panelLink('deviations', 'board'));
    content.progress_by_section = panel('dashProgress', data.progress.length ? sectionBars(data.progress) : `<p class="note">${t('noResults')}</p>`, panelLink('progress', 'details'));
    const coverageLine = coverage?.workDays
      ? `<p class="weekly-foot">${esc(t('coverageLine').replace('{known}', coverage.sourceWorkDays ?? 0).replace('{total}', coverage.workDays))}</p>` : '';
    const weeklyChart = weeks.length ? `<div class="weekly-legend"><span><i class="swatch" style="background:var(--action)"></i>${esc(t('coreAppBookedHours'))}</span><span><i class="swatch" style="background:var(--review)"></i>${esc(t('coreSourceWorkTime'))}</span></div>
      <ul class="weekly-list">${weeks.map(row => `<li class="weekly-item"><div class="weekly-top"><span class="num">${esc(row.week)}</span><span class="weekly-values"><span>${esc(t('coreAppBookedHours'))}: ${number(row.appBookedHours)} h</span>${row.sourceWorkTime == null ? '' : `<span>${esc(t('coreSourceWorkTime'))}: ${number(row.sourceWorkTime)} h</span>`}</span></div><div class="weekly-bars"><span class="bar-track bar-track-sm"><span class="bar-fill" style="width:${(row.appBookedHours / maxHours * 100).toFixed(1)}%"></span></span><span class="bar-track bar-track-sm"><span class="bar-fill bar-fill-worked" style="width:${((row.sourceWorkTime ?? 0) / maxHours * 100).toFixed(1)}%"></span></span></div></li>`).join('')}</ul>${coverageLine}` : `<p class="note">${t('noResults')}</p>`;
    content.hours_by_week = panel('dashHours', weeklyChart + hoursDetail, panelLink('bookings', 'bookings'));
    content.earned_value = panel('earnedValueTitle', earnedValueSummary(data.earnedValue)
      + `<p class="note">${t('dashEfficiencyCoverage')}</p><p class="note">${source}</p>`);
  }
  // The claims KPIs belong to the optional impacts module: when the payload
  // has no claims (impacts not enabled) they are hidden instead of rendered.
  const CLAIM_KPI_IDS = ['kpi_open_claims', 'kpi_settled_claims'];
  const hasClaims = Boolean(data && data.claims);
  const chosen = widgets.map(id => DASHBOARD_WIDGETS.find(widget => widget.id === id))
    .filter(widget => widget && (hasClaims || !data || !CLAIM_KPI_IDS.includes(widget.id)));
  const cards = chosen.filter(widget => widget.kind === 'kpi').map(widget => {
    const claim = { kpi_open_claims: 'open', kpi_settled_claims: 'settled' }[widget.id];
    const coverage = data?.claims?.coverage?.[claim];
    const detail = coverage ? `<p class="kpi-foot">${esc(t('dashClaimCoverage').replace('{known}', coverage.known).replace('{total}', coverage.total))}</p>` : '';
    const value = data ? (kpis[widget.id] == null ? t('coreUnknown') : String(kpis[widget.id])) : t(failed ? 'apiError' : 'loading');
    if (widget.id === 'kpi_open_deviations') {
      // REN-03: the deviation KPI opens the list with the same rule, and states
      // the definition next to the figure instead of leaving it implicit.
      return `<button type="button" class="kpi-card kpi-card-link" data-widget="${widget.id}" data-command="deviation-management">
        <span class="kpi-label">${esc(t(widget.label))}</span>
        <strong class="kpi-val">${esc(value)}</strong>
        <span class="kpi-formula">${esc(t('deviationsInManagementDefinition'))}</span>
        <span class="kpi-foot"><strong>${esc(t('kpiOpenDeviationsLink'))}</strong></span>
      </button>`;
    }
    const hoursSource = widget.id === 'kpi_booked_hours'
      ? `<details class="kpi-definition"><summary>${esc(t('kpiHoursDetail'))}</summary>${hoursDetail}</details>` : detail;
    const muted = value === t('coreUnknown') || value === t('apiError') || value === t('loading');
    return `<div class="kpi-card" data-widget="${widget.id}"><span class="kpi-label">${esc(t(widget.label))}</span><strong class="kpi-val${muted ? ' kpi-val-muted' : ''}">${esc(value)}</strong>${hoursSource}</div>`;
  }).join('');
  const panelEntries = chosen.filter(widget => widget.kind === 'panel')
    .map(widget => [widget.id, `<div data-widget="${widget.id}">${content[widget.id] || panel(widget.label, `<p class="note" role="status">${t(failed ? 'apiError' : 'loading')}</p>`)}</div>`]);
  // The saved layout order decides the sequence inside each column: partition the
  // ordered entries by column membership instead of re-sorting them by a fixed list.
  const PRIMARY = ['progress_by_section', 'deviations_by_status', 'earned_value', 'hours_by_week'];
  const ASIDE = ['priority_work', 'daily_pulse', 'journal_today'];
  const primaryHtml = panelEntries.filter(([id]) => PRIMARY.includes(id)).map(([, html]) => html).join('');
  const asideHtml = panelEntries.filter(([id]) => ASIDE.includes(id)).map(([, html]) => html).join('');
  // The cost panel describes the assistant only: when the site assistant is off the
  // Overview omits it, matching the hidden chat entry points, instead of advertising a
  // feature that is not available. Enablement stays in the site settings modal.
  const owner = role() === 'owner';
  const assistantEnabled = owner && currentSite()?.assistant_enabled === true;
  const usageState = assistantEnabled && assistantUsageState?.siteId === siteId ? assistantUsageState : null;
  const assistantHidden = usageState?.error === 403;
  const assistant = assistantEnabled && !assistantHidden ? `<aside class="assistant-cost-compact assistant-usage" id="assistant-usage" aria-labelledby="assistant-usage-title">
      <div class="assistant-cost-top"><h2 id="assistant-usage-title">${esc(t('aiUsageTitle'))}</h2></div>
      <div class="panel-body assistant-cost-body" id="assistant-usage-body" aria-live="polite">${assistantUsageBodyHtml()}</div>
    </aside>` : '';
  target.innerHTML = (cards ? `<div class="kpi-strip-4">${cards}</div>` : '')
    + `<div class="overview-workspace"><div class="overview-primary">${primaryHtml}</div><aside class="overview-aside" aria-label="${esc(t('overviewAside'))}">${asideHtml}${assistant}</aside></div>`;
  if (assistantEnabled && !target.dataset.assistantRequested) { target.dataset.assistantRequested = '1'; void loadAssistantUsage(); }
}

async function readOverviewLayout(selected) {
  try {
    const layout = await freshApi.dashboardLayout(selected);
    if (validDashboardWidgets(layout.widgets)) return layout;
  } catch { /* A layout failure must not prevent use of the overview. */ }
  return { ...defaultDashboardLayout(), fallback: true };
}

async function loadOverviewDashboard() {
  const target = $('#overview-widgets'), selected = siteId, user = session?.user.id;
  if (!target || !selected) return;
  const current = () => view === 'overview' && siteId === selected && session?.user.id === user && document.body.contains(target);
  // Fetch independently: local widgets and layout still work if the figures fail.
  const figures = (overviewCache.has(selected) ? Promise.resolve(overviewCache.get(selected))
    : freshApi.dashboard(selected)).catch(() => null);
  const layout = await readOverviewLayout(selected);
  if (!current()) return;
  renderOverviewWidgets(target, layout.widgets, null);
  const data = await figures;
  if (!current()) return;
  if (data) overviewCache.set(selected, data);
  renderOverviewWidgets(target, layout.widgets, data, !data);
  target.setAttribute('aria-busy', 'false');
}

async function showDashboardLayoutForm() {
  const selected = siteId, user = session?.user.id;
  showModal(t('layoutCustomize'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  const layout = await readOverviewLayout(selected);
  if (version !== modalVersion || siteId !== selected || session?.user.id !== user || !$('#modal').open) return;
  // Hidden widgets remain in the editor and can be re-enabled without losing edits.
  const order = [...layout.widgets, ...DASHBOARD_WIDGETS.map(widget => widget.id).filter(id => !layout.widgets.includes(id))];
  showModal(t('layoutCustomize'), `<form id="dashboard-layout-form" data-site="${esc(selected)}" data-user="${esc(user)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div><p class="note">${t('layoutHint')}</p>
    ${layout.fallback ? `<p class="note" role="status">${t('layoutFallback')}</p>` : ''}
    <ol class="layout-widgets">${order.map(id => {
      const widget = DASHBOARD_WIDGETS.find(widget => widget.id === id);
      return `<li data-layout-widget="${id}"><label><input type="checkbox" value="${id}" ${layout.widgets.includes(id) ? 'checked' : ''}> ${t(widget.label)}</label>
        <div class="layout-arrows">${['up', 'down'].map(direction => `<button type="button" data-command="layout-move" data-direction="${direction}" aria-label="${t(direction === 'up' ? 'layoutMoveUp' : 'layoutMoveDown')}: ${esc(t(widget.label))}">${direction === 'up' ? '↑' : '↓'}</button>`).join('')}</div></li>`;
    }).join('')}</ol>
    <div class="form-actions layout-actions">${button('layoutReset', 'layout-reset')}${button('cancel', 'close-modal')}<button type="submit" class="primary">${t('save')}</button></div></form>`);
  updateLayoutArrows($('#dashboard-layout-form'));
}

function updateLayoutArrows(form) {
  const rows = [...form.querySelectorAll('[data-layout-widget]')];
  rows.forEach((row, index) => {
    row.querySelector('[data-direction=up]').disabled = index === 0;
    row.querySelector('[data-direction=down]').disabled = index === rows.length - 1;
  });
}
function moveLayoutWidget(control) {
  const form = control.closest('form'), row = control.closest('[data-layout-widget]');
  if (!form || form.dataset.saving) return;
  const sibling = control.dataset.direction === 'up' ? row.previousElementSibling : row.nextElementSibling;
  if (!sibling) return;
  if (control.dataset.direction === 'up') row.parentNode.insertBefore(row, sibling);
  else row.parentNode.insertBefore(sibling, row);
  updateLayoutArrows(form);
  row.querySelector('input').focus();
}
async function submitDashboardLayout(form, reset = false) {
  if (!form || form.dataset.saving || form.dataset.site !== siteId || form.dataset.user !== session?.user.id) return;
  const selected = siteId, user = session.user.id, version = modalVersion;
  const widgets = [...form.querySelectorAll('input:checked')].map(input => input.value);
  form.dataset.saving = 'true';
  const controls = form.querySelectorAll('input, button:not([data-command=close-modal])');
  controls.forEach(control => { control.disabled = true; });
  try {
    if (!reset && !validDashboardWidgets(widgets)) throw new Error('layoutInvalid');
    if (reset) await freshApi.deleteDashboardLayout(selected);
    else await freshApi.saveDashboardLayout(selected, widgets);
    if (session?.user.id !== user || siteId !== selected) return;
    overviewCache.delete(selected);
    if (version === modalVersion) closeModal();
    if (view === 'overview') renderOverview();
    toast(t(reset ? 'layoutResetDone' : 'layoutSaved'));
  } catch (error) {
    if (version === modalVersion && form.isConnected) formError(form, error);
  } finally {
    delete form.dataset.saving;
    controls.forEach(control => { control.disabled = false; });
    updateLayoutArrows(form);
  }
}
function renderSites() {
  $('#main').innerHTML = heading('sitesTitle', 'sitesSub', canCreateSite() ? button('newSite', 'new-site', '', 'primary') : '') + `<div class="site-grid">${state.sites.map(site => {
    const tasks = state.tasks.filter(task => task.siteId === site.id), count = counts(tasks);
    return `<article class="site-card ${site.id === siteId ? 'selected' : ''}"><span class="site-code">${esc(site.code)}</span><h2>${esc(site.name)}</h2><p>${esc(site.location || '—')}</p>${site.content_language ? `<p class="note">${esc(t(site.content_language === 'en' ? 'siteDataEn' : 'siteDataIt'))}</p>` : ''}${site.jurisdiction ? `<p class="note">${esc(t('siteJurisdiction'))} · ${esc(siteJurisdictionLabel(site))}</p>` : ''}<div class="site-counts"><span><strong>${tasks.length}</strong>${t('tasks')}</span><span><strong>${tasks.length - count.closed}</strong>${t('nonClosed')}</span></div>
      <div class="progress-track" aria-hidden="true"><span style="width:${tasks.length ? count.closed / tasks.length * 100 : 0}%"></span></div><p>${site.start ? dateLabel(site.start) : '—'} → ${site.end ? dateLabel(site.end) : '—'}</p>${button(site.id === siteId ? 'selected' : 'openSite', 'select-site', `data-id="${esc(site.id)}"`, site.id === siteId ? 'small' : 'primary small')}</article>`;
  }).join('')}</div>`;
  if (siteId && !offline && moduleVisible('tasks') && moduleVisible('deviations')) {
    $('#main').insertAdjacentHTML('beforeend', `<section class="panel"><div class="panel-body"><h2>${t('evidenceExport')}</h2>
      <p>${t('evidenceChecksumHint')}</p>${button('evidenceExport', 'evidence-export')}</div></section>`);
  }
  if (role() === 'owner' && siteId) {
    const modules = ownerAccessModules();
    const members = state.memberAccess?.[siteId]?.members || [];
    $('#main').insertAdjacentHTML('beforeend', `<section class="panel module-access"><div class="panel-body"><h2>${t('moduleAccess')}</h2><p>${t('moduleAccessHint')}</p><div class="table-scroll"><table><thead><tr><th scope="col">${t('accessMember')}</th>${modules.map(module => `<th scope="col">${t(module)}</th>`).join('')}</tr></thead><tbody>${members.map(member => `<tr><th scope="row">${esc(member.name)}<br><small>${esc(member.email)} · ${esc(member.role === 'owner' ? t('accessOwner') : t(`responsibleRole_${member.role}`))}</small></th>${modules.map(module => {
      const assetWriteExcluded = module === 'assets_write' && ['viewer', 'verifier'].includes(member.role);
      const locked = ['owner', 'demo_user'].includes(member.role) || ['sites', 'overview'].includes(module);
      const excluded = assetWriteExcluded || (module === 'registry' && member.role === 'demo_user');
      // The documents checkbox shows the strict grant itself (S4-I2): the view
      // is always visible for Core consultation, so visibleModules no longer
      // answers the grant question for this module.
      const granted = module === 'documents'
        ? member.modules?.documents === true || member.modules?.documents === 1
        : visibleModules([module], member.modules).length > 0;
      return `<td><input type="checkbox" data-member-access data-site="${esc(siteId)}" data-member="${esc(member.user_id)}" data-module="${module}" aria-label="${esc(member.name)} · ${t(module)}" ${!excluded && (locked || granted) ? 'checked' : ''} ${locked || assetWriteExcluded || offline ? 'disabled' : ''}></td>`;
    }).join('')}</tr>`).join('')}</tbody></table></div></div></section>`);
    $('#main').insertAdjacentHTML('beforeend', `<section class="panel site-roles" id="site-roles-panel" aria-busy="${Boolean(siteRolesCache.get(siteId)?.pending)}"><div class="panel-body">${siteRolesContent(siteId)}</div></section>`);
    void loadSiteRoles(siteId);
  }
}
const SITE_ROLE_KEYS = Object.freeze(['owner', 'site_manager', 'supervisor', 'hse', 'quality', 'pm', 'contractor_admin', 'worker', 'viewer']);
const LEGACY_SITE_ROLE_KEYS = Object.freeze(['owner', 'editor', 'verifier', 'viewer', 'demo_user']);
const SPECIALIST_SITE_ROLE_KEYS = Object.freeze(SITE_ROLE_KEYS.filter(key => !LEGACY_SITE_ROLE_KEYS.includes(key)));
const isSpecialistSiteRole = key => SPECIALIST_SITE_ROLE_KEYS.includes(key);
const siteRolesCache = new Map();
const siteRoleMembers = selected => state.memberAccess?.[selected]?.members || [];
const siteRoleMemberLabel = (selected, userId) => {
  const member = siteRoleMembers(selected).find(item => item.user_id === userId);
  return member ? `${member.name} · ${member.email}` : userId;
};
// The owner matrix and the role presets cover every grantable module: the hub
// views (the always-visible anchors and the field-only views stay out), the two
// destinations kept out of the hubs (D4) and the server-side-only modules.
function ownerAccessModules() {
  return [...navHubs(ownerModules).flatMap(hub => hub.items), 'sites', 'reporting', 'workforce_names', 'assets_write']
    .filter(module => !['today', 'places', 'assets', 'handover', 'areas', 'client_messages', 'wirs', 'itp'].includes(module) && module !== 'punch' && module !== 'lookahead' && module !== 'exceptions');
}
function siteRoleModules() {
  return ownerAccessModules();
}
function siteRoleOptions(selected = '') {
  return LEGACY_SITE_ROLE_KEYS.map(key => `<option value="${key}"${key === selected ? ' selected' : ''}>${esc(t(`responsibleRole_${key}`))} (${key})</option>`).join('');
}
function siteRoleUserOptions(selected = '') {
  const members = siteRoleMembers(siteId);
  const selectedOption = selected && !members.some(member => member.user_id === selected)
    ? `<option value="${esc(selected)}" selected>${esc(siteRoleMemberLabel(siteId, selected))}</option>` : '';
  return `<option value="">${t('responsibleChoose')}</option>${selectedOption}${members.map(member => `<option value="${esc(member.user_id)}"${member.user_id === selected ? ' selected' : ''}>${esc(siteRoleMemberLabel(siteId, member.user_id))}</option>`).join('')}`;
}
function siteRolesContent(selected) {
  const title = `<h2>${t('siteRolesTitle')}</h2><p>${t('siteRolesHint')}</p><p class="note" role="note">${t('siteRolesShadowNotice')}</p>`;
  if (offline) return `${title}<p class="note">${t('coreOnlineOnly')}</p>`;
  const entry = siteRolesCache.get(selected);
  if (!entry || entry.pending) return `${title}<p role="status">${t('loading')}</p>`;
  if (entry.error) return `${title}<div role="alert"><p>${esc(errorMessage(entry.error))}</p>${button('retry', 'site-roles-retry')}</div>`;
  const assignments = entry.data?.assignments || [];
  const rows = assignments.map(assignment => {
    const specialist = isSpecialistSiteRole(assignment.role_key);
    return `<tr><th scope="row">${esc(siteRoleMemberLabel(selected, assignment.user_id))}<br><small>${esc(assignment.user_id)}</small></th><td><code>${esc(assignment.role_key)}</code></td><td>${esc(dateLabel(String(assignment.valid_from).slice(0, 10)))} → ${assignment.valid_to ? esc(dateLabel(String(assignment.valid_to).slice(0, 10))) : t('siteRoleNoExpiry')}</td><td><span class="badge">${t(specialist ? 'siteRoleNotActive' : 'siteRoleActive')}</span></td></tr>`;
  }).join('');
  return `${title}${assignments.length ? `<div class="table-scroll"><table><thead><tr><th scope="col">${t('accessMember')}</th><th scope="col">${t('siteRoleKey')}</th><th scope="col">${t('siteRoleValidity')}</th><th scope="col">${t('status')}</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="note">${t('siteRoleEmpty')}</p>`}`;
}
function renderSiteRolesPanel() {
  const target = $('#site-roles-panel'), body = target?.querySelector?.('.panel-body');
  if (!body) return;
  target.setAttribute('aria-busy', String(Boolean(siteRolesCache.get(siteId)?.pending)));
  body.innerHTML = siteRolesContent(siteId);
}
async function loadSiteRoles(selected = siteId, { reload = false } = {}) {
  const activeView = typeof view === 'undefined' ? null : view;
  const user = session?.user.id;
  if (!selected || !user || role() !== 'owner' || offline) return;
  if (reload) siteRolesCache.delete(selected);
  if (siteRolesCache.has(selected)) return;
  const entry = { pending: true, data: null, error: null };
  siteRolesCache.set(selected, entry);
  if (activeView === 'sites' && siteId === selected) renderSiteRolesPanel();
  try { entry.data = await freshApi.listSiteRoles(selected); }
  catch (error) { entry.error = error; }
  finally {
    entry.pending = false;
    if (activeView === 'sites' && siteId === selected && session?.user.id === user) renderSiteRolesPanel();
  }
}
function showSiteRoleForm() {
  if (role() !== 'owner' || offline) return toast(t('forbidden'));
  showModal(t('siteRoleAssign'), `<form id="site-role-form" data-site="${esc(siteId)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><div class="form-grid">${field('siteRoleUser', 'user_id', '', { options: siteRoleUserOptions(), required: true })}${field('siteRoleKey', 'role_key', '', { options: `<option value="">${t('responsibleChoose')}</option>${siteRoleOptions()}`, required: true })}${field('siteRoleValidFrom', 'valid_from', today(), { type: 'date', required: true })}${field('siteRoleValidTo', 'valid_to', '', { type: 'date' })}${field('reason', 'reason', '', { type: 'textarea', required: true, full: true, max: 2000 })}</div>${formActions('siteRoleAssign')}</form>`);
}
function siteRoleAssignment(id) {
  return siteRolesCache.get(siteId)?.data?.assignments?.find(assignment => assignment.id === id);
}
function showSiteRoleCorrection(id) {
  const assignment = siteRoleAssignment(id);
  if (role() !== 'owner' || offline || !assignment || isSpecialistSiteRole(assignment.role_key)) return toast(t('forbidden'));
  showModal(t('siteRoleCorrect'), `<form id="site-role-correct-form" data-site="${esc(siteId)}" data-id="${esc(id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><p>${esc(siteRoleMemberLabel(siteId, assignment.user_id))}</p><div class="form-grid">${field('siteRoleKey', 'role_key', assignment.role_key, { options: siteRoleOptions(assignment.role_key), required: true })}${field('siteRoleValidFrom', 'valid_from', String(assignment.valid_from), { required: true })}${field('siteRoleValidTo', 'valid_to', assignment.valid_to ? String(assignment.valid_to) : '')}${field('reason', 'reason', '', { type: 'textarea', required: true, full: true, max: 2000 })}</div>${formActions('siteRoleCorrect')}</form>`);
}
function showSiteRoleRevoke(id) {
  const assignment = siteRoleAssignment(id);
  if (role() !== 'owner' || offline || !assignment || isSpecialistSiteRole(assignment.role_key)) return toast(t('forbidden'));
  showModal(t('siteRoleRevoke'), `<form id="site-role-revoke-form" data-site="${esc(siteId)}" data-id="${esc(id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><p>${t('siteRoleRevokeConfirm')}</p><p><strong>${esc(siteRoleMemberLabel(siteId, assignment.user_id))}</strong> · <code>${esc(assignment.role_key)}</code></p>${field('reason', 'reason', '', { type: 'textarea', required: true, full: true, max: 2000 })}<div class="form-actions">${button('cancel', 'close-modal')}<button type="submit" class="danger">${t('siteRoleRevoke')}</button></div></form>`);
}
function showSiteRoleOverride(userId) {
  if (role() !== 'owner' || offline || !userId) return toast(t('forbidden'));
  const modules = siteRoleModules();
  showModal(t('siteRoleOverride'), `<form id="site-role-override-form" data-site="${esc(siteId)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><input type="hidden" name="user_id" value="${esc(userId)}"><p><strong>${esc(siteRoleMemberLabel(siteId, userId))}</strong></p><div class="form-grid">${field('siteRoleModule', 'module', modules[0], { options: modules.map(module => `<option value="${esc(module)}">${t(module)}</option>`).join(''), required: true })}${field('siteRoleValidFrom', 'valid_from', today(), { type: 'date', required: true })}${field('siteRoleExpiry', 'valid_to', '', { type: 'date' })}</div><label class="view-checkbox" for="site-role-override-allowed"><input id="site-role-override-allowed" name="allowed" type="checkbox" role="switch" aria-describedby="site-role-override-allowed-hint" checked> ${t('siteRoleOverrideAllowed')}</label><small id="site-role-override-allowed-hint">${t('siteRoleOverrideAllowedHint')}</small>${field('reason', 'reason', '', { type: 'textarea', required: true, full: true, max: 2000 })}${formActions('siteRoleOverride')}</form>`);
}
async function submitSiteRole(form) {
  if (form.dataset.saving) return;
  const selected = siteId, user = session?.user.id, version = modalVersion;
  if (role() !== 'owner' || offline || form.dataset.site !== selected) throw new Error('forbidden');
  const data = dateFormData(form);
  if (!data) return;
  data.reason = String(data.reason || '').trim();
  if (!data.reason) throw new Error('reasonRequired');
  const validRoleKey = LEGACY_SITE_ROLE_KEYS.includes(data.role_key);
  if (['site-role-form', 'site-role-correct-form'].includes(form.id) && !validRoleKey) throw new Error('invalidData');
  if (form.id === 'site-role-override-form' && !siteRoleModules().includes(data.module)) throw new Error('invalidData');
  form.dataset.saving = 'true';
  const submit = form.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    let message;
    if (form.id === 'site-role-form') {
      await api.assignSiteRole(selected, { user_id: data.user_id, role_key: data.role_key, valid_from: data.valid_from, valid_to: data.valid_to, reason: data.reason });
      message = 'siteRoleAssigned';
    } else if (form.id === 'site-role-correct-form') {
      await api.correctSiteRole(selected, form.dataset.id, { role_key: data.role_key, valid_from: data.valid_from, valid_to: data.valid_to, reason: data.reason });
      message = 'siteRoleCorrected';
    } else if (form.id === 'site-role-revoke-form') {
      await api.revokeSiteRole(selected, form.dataset.id, { reason: data.reason });
      message = 'siteRoleRevoked';
    } else if (form.id === 'site-role-override-form') {
      await api.saveSiteOverride(selected, { user_id: data.user_id, module: data.module, action: 'read', allowed: form.elements.allowed.checked, valid_from: data.valid_from, valid_to: data.valid_to, reason: data.reason });
      message = 'siteRoleOverrideSaved';
    } else return;
    if (session?.user.id !== user || siteId !== selected) return;
    if (version === modalVersion) closeModal();
    await loadSiteRoles(selected, { reload: true });
    toast(t(message));
  } catch (error) {
    if (version === modalVersion && form.isConnected) formError(form, error);
    else toast(errorMessage(error));
  } finally {
    delete form.dataset.saving;
    submit.disabled = false;
  }
}
function filteredTasks() {
  // A point selection coming from Today wins over user filters without
  // overwriting them: the banner explains the context and offers the way out.
  const origin = typeof originContext === 'object' && originContext ? originContext : null;
  if (origin?.source === 'today' && origin.taskId) return siteTasks().filter(task => task.id === origin.taskId);
  if (origin?.source === 'exceptions' && origin.targetView === 'tasks' && origin.targetId) return siteTasks().filter(task => task.id === origin.targetId);
  const needle = filters.search.trim().toLocaleLowerCase();
  return siteTasks().filter(task => (!filters.id || task.id === filters.id)
    && (!filters.closable || canCloseTodayTask(task))
    && (!filters.wbsId || task.wbsId === filters.wbsId)
    && (!filters.openVerification || task.status === 'to_verify')
    && (!filters.waiver || task.closed_with_waiver)
    && (!filters.status || task.status === filters.status) && (!filters.person || task.assignee === filters.person)
    && (!filters.priority || task.priority === filters.priority)
    && (!filters.kind || (task.kind ?? 'ordinary') === filters.kind)
    && (!needle || `${task.title} ${task.area} ${task.company}`.toLocaleLowerCase().includes(needle)));
}
const originSelection = () => {
  const origin = typeof originContext === 'object' && originContext ? originContext : null;
  if (origin?.source === 'today' && origin.taskId) return origin;
  if (origin?.source === 'exceptions' && origin.targetView === 'tasks' && origin.targetId) return origin;
  return null;
};
function originBannerMarkup() {
  const origin = originSelection();
  const context = typeof originContext === 'object' && originContext ? originContext : null;
  const generalAfterForward = !origin && context?.source === 'today' && context.generalList === true;
  if (generalAfterForward) {
    return `<section class="origin-banner" role="status" aria-label="${esc(t('originGeneralList'))}">
      <p><strong>${t('originGeneralList')}</strong> · ${t('originForwardGeneral')}</p>
      <div class="notebook-actions">
        <button type="button" data-command="origin-back">${t('originBackToday')}</button>
      </div></section>`;
  }
  if (!origin) return '';
  if (context?.source === 'exceptions') {
    return `<section class="origin-banner" role="status" aria-label="${esc(t('exceptionsOriginTitle'))}">
      <p><strong>${esc(t('exceptionsOriginTitle'))}</strong> · ${esc(t('exceptionsOriginNote'))}</p>
      <div class="notebook-actions"><button type="button" data-command="origin-back-exceptions">← ${esc(t('exceptionsBack'))}</button></div>
    </section>`;
  }
  const count = filteredTasks().length;
  const label = count === 1 ? t('originTaskOne') : t('originTaskMany').replace('{count}', count);
  return `<section class="origin-banner" aria-label="${esc(t('originFromToday'))}">
    <p><strong>${t('originFromToday')}</strong> · <span class="num">${esc(label)}</span></p>
    <div class="notebook-actions">
      <button type="button" data-command="origin-back">${t('originBackToday')}</button>
      <button type="button" data-command="origin-clear">${t('originShowAll')}</button>
    </div></section>`;
}
const currentViewState = () => viewStatePayload({ filters, sort: taskSort, columns: taskColumns, layout: taskView });
const selectedSavedView = () => savedViewsCache?.data?.find(item => item.id === selectedViewId);
const canCreateView = () => ['owner', 'editor', 'verifier', 'demo_user'].includes(role());
const canWriteTask = () => ['owner', 'editor', 'verifier', 'demo_user'].includes(role());
const canEditTask = () => canWriteTask() && ['owner', 'editor', 'demo_user'].includes(role()) && moduleVisible('tasks');
const canAttachDiary = () => ['owner', 'editor', 'demo_user'].includes(role()) && moduleVisible('diary');
const canTransitionTask = () => canWriteTask() && moduleVisible('tasks');
const savingTaskTransitions = new Set();
function canReviewTask(task) {
  if (!canTransitionTask() || (role() !== 'owner' && task.verifier_id !== session?.user.id)) return false;
  const submitter = task.submitted_by_id ?? task.submitted_by;
  return Boolean(submitter) && submitter !== (task.submitted_by_id ? session?.user.id : actor);
}
function taskTransitions(task) {
  if (!task || !canTransitionTask() || pendingOps.some(op => op.entity_id === task.id
    && (op.op_type === 'transition_task' || op.status === 'failed'))) return [];
  return allowedTransitions(task).filter(to => {
    if (task.status === 'to_verify' && (to === 'closed' || to === 'in_progress')) return canReviewTask(task);
    return task.status !== 'closed' || role() === 'owner' || task.verifier_id === session?.user.id;
  });
}
function taskTransitionLabel(task, to) {
  if (task.status === 'blocked') return t('taskResume');
  if (task.status === 'to_verify' && to === 'in_progress') return t('taskReject');
  if (to === 'closed') return t('taskVerify');
  return `${t('transitionTo')} ${t(to)}`;
}
function taskActionButton(id, to, label, { primary = false, resume = false, todayReview = false } = {}) {
  const origin = todayReview ? ' data-today-review="true"' : resume ? ' data-task-detail="true"' : '';
  const busy = savingTaskTransitions.has(id) ? ' disabled aria-busy="true"' : '';
  return `<button type="button" class="${primary ? 'notebook-primary' : 'notebook-outline'}" data-command="${resume ? 'status-transition' : 'transition'}" data-id="${esc(id)}" data-to="${to}"${origin}${busy}>${esc(label)}</button>`;
}
const canCreateSite = () => role() === 'owner' || (!offline && session?.user.demo_sandbox === true);
const canEditView = item => Boolean(item && session && (item.owner_id === session.user.id || role() === 'owner'));
function applyViewState(payload) {
  const next = sanitizeViewState(payload);
  filters = next.filters; taskSort = next.sort; taskColumns = next.columns; taskView = next.layout;
}
function resetSavedViews() {
  savedViewsCache = null; selectedViewId = ''; applyViewState(defaultViewState());
}
function loadSavedViews() {
  if (savedViewsCache || !siteId || !session) return;
  const selected = siteId, user = session.user.id;
  const cache = savedViewsCache = { data: [], pending: true, error: null, saving: false };
  freshApi.listViews(selected, 'tasks').then(data => { cache.data = data; }, error => { cache.error = error; }).finally(() => {
    cache.pending = false;
    if (savedViewsCache === cache && siteId === selected && session?.user.id === user && view === 'tasks') renderSavedViews();
  });
}
function renderViewDirty() {
  const target = $('#saved-view-dirty'), selected = selectedSavedView();
  if (target) target.textContent = selected && JSON.stringify(currentViewState()) !== JSON.stringify(viewStatePayload(selected.payload)) ? t('viewModified') : '';
}
function renderSavedViews() {
  const target = $('#saved-views');
  if (!target) return;
  const cache = savedViewsCache, selected = selectedSavedView();
  const disabled = cache?.pending || cache?.saving ? 'disabled' : '';
  const views = [...(cache?.data || [])].sort((a, b) => a.name.localeCompare(b.name, language) || a.id.localeCompare(b.id));
  target.innerHTML = `<label class="field saved-view-select"><span>${t('viewSelector')}</span><select id="saved-view-select" ${disabled}><option value="">${t('viewNone')}</option>${views.map(item => `<option value="${esc(item.id)}" ${item.id === selectedViewId ? 'selected' : ''}>${esc(item.name)}${item.shared ? ` · ${t('viewShared')}` : ''}</option>`).join('')}</select></label>
    <div class="saved-view-actions">${canCreateView() ? button('viewSaveAs', 'view-create', disabled) : ''}${canEditView(selected) ? button('viewUpdate', 'view-update', disabled) + button('viewRename', 'view-rename', disabled) + button('viewDelete', 'view-delete', disabled) : ''}</div>
    <span id="saved-view-dirty" class="note" role="status"></span>${selected && !canEditView(selected) ? `<span class="note">${t('viewReadOnly')}</span>` : ''}
    ${cache?.pending ? `<span class="note" role="status">${t('loading')}</span>` : ''}${cache?.error ? `<div class="saved-view-error" role="alert">${esc(errorMessage(cache.error))} ${button('retry', 'views-retry')}</div>` : ''}`;
  renderViewDirty();
}
function taskListControls() {
  return `<div class="toolbar task-list-controls"><label class="field"><span>${t('viewSortKey')}</span><select id="task-sort-key">${TASK_COLUMNS.map(key => `<option value="${key}" ${taskSort.key === key ? 'selected' : ''}>${t(key)}</option>`).join('')}</select></label>
    <label class="field"><span>${t('viewSortDirection')}</span><select id="task-sort-direction">${['asc', 'desc'].map(direction => `<option value="${direction}" ${taskSort.direction === direction ? 'selected' : ''}>${t(direction === 'asc' ? 'viewAscending' : 'viewDescending')}</option>`).join('')}</select></label>
    <fieldset class="task-column-options"><legend>${t('viewColumns')}</legend>${TASK_COLUMNS.map(key => `<label class="view-checkbox"><input type="checkbox" data-task-column="${key}" ${taskColumns.includes(key) ? 'checked' : ''} ${taskColumns.length === 1 && taskColumns.includes(key) ? 'disabled' : ''}>${t(key)}</label>`).join('')}</fieldset></div>`;
}
function showSavedViewForm(action) {
  const item = selectedSavedView();
  if (savedViewsCache?.saving || (action === 'create' ? !canCreateView() : !canEditView(item))) return;
  const title = { create: 'viewSaveAs', rename: 'viewRename', delete: 'viewDelete' }[action];
  showModal(t(title), `<form id="saved-view-form" data-action="${action}" data-id="${esc(item?.id || '')}"><div class="form-error" role="alert" tabindex="-1" hidden></div>
    ${action === 'delete' ? `<p>${t('viewDeleteConfirm')}</p><p class="prewrap">${esc(item.name)}</p>` : field('viewName', 'name', action === 'rename' ? item.name : '', { required: true, max: 80 })}
    ${action === 'create' ? `<label class="view-checkbox saved-view-sharing"><input type="checkbox" name="shared">${t('viewShareWithSite')}</label>` : ''}
    <div class="form-actions">${button('cancel', 'close-modal')}<button type="submit" class="${action === 'delete' ? 'danger' : 'primary'}">${t(action === 'delete' ? 'viewDelete' : 'save')}</button></div></form>`);
}
async function saveViewChange(action, { id = selectedViewId, name, shared = false } = {}) {
  const cache = savedViewsCache, selected = siteId, user = session?.user.id;
  if (!cache || cache.saving) return;
  const item = cache.data.find(row => row.id === id);
  if (action === 'create' ? !canCreateView() : !canEditView(item)) throw new Error('forbidden');
  if (['create', 'rename'].includes(action) && !name?.trim()) throw new Error('viewInvalid');
  cache.saving = true; renderSavedViews();
  try {
    const result = action === 'create' ? await api.createView({ site_id: selected, module: 'tasks', name: name.trim(), shared, payload: currentViewState() })
      : action === 'delete' ? await api.deleteView(id)
        : await api.updateView(id, action === 'rename' ? { name: name.trim() } : { payload: currentViewState() });
    // Ignore responses from a previous site/session, including a switch away and back.
    if (savedViewsCache !== cache || siteId !== selected || session?.user.id !== user) return;
    if (action === 'delete') {
      cache.data = cache.data.filter(row => row.id !== id);
      if (selectedViewId === id) selectedViewId = '';
    } else {
      cache.data = [...cache.data.filter(row => row.id !== result.id), result];
      if (action === 'create') selectedViewId = result.id;
    }
    toast(t(action === 'delete' ? 'viewDeleted' : 'viewSaved'));
  } finally {
    cache.saving = false;
    if (savedViewsCache === cache && view === 'tasks') renderSavedViews();
  }
}
async function updateSelectedView() {
  try { await saveViewChange('update'); } catch (error) { toast(errorMessage(error)); }
}
function renderTasks() {
  loadSavedViews();
  $('#main').innerHTML = `<div class="notebook notebook-records">
    <header class="notebook-page-head">
      <div><h1>${t('tasksTitle')}</h1><p id="task-summary" class="notebook-meta num" role="status"></p></div>
      ${canWriteTask() ? `<div class="notebook-actions">${button('newTask', 'new-task', '', 'notebook-primary')}</div>` : ''}
    </header>
    ${originBannerMarkup()}
    <div class="notebook-tools">
      <div class="toolbar">
        <input class="search" id="filter-search" maxlength="512" aria-label="${t('search')}" placeholder="${t('search')}" value="${esc(filters.search)}">
        <select id="filter-status" aria-label="${t('status')}"><option value="">${t('allStatuses')}</option>${STATUSES.map(status => `<option value="${status}" ${filters.status === status ? 'selected' : ''}>${t(status)}</option>`).join('')}</select>
        <select id="filter-person" aria-label="${t('assignee')}"><option value="">${t('allPeople')}</option>${[...new Set([...siteTasks().map(task => task.assignee), ...(filters.person ? [filters.person] : [])])].map(person => `<option value="${esc(person)}" ${filters.person === person ? 'selected' : ''}>${personName(person)}</option>`).join('')}</select>
        <select id="filter-priority" aria-label="${t('priority')}"><option value="">${t('allPriorities')}</option>${PRIORITIES.map(priority => `<option value="${priority}" ${filters.priority === priority ? 'selected' : ''}>${t(priority)}</option>`).join('')}</select>
        <select id="filter-kind" aria-label="${t('kind')}"><option value="">${t('allKinds')}</option>${TASK_KINDS.map(kind => `<option value="${kind}" ${filters.kind === kind ? 'selected' : ''}>${t(taskKindLabelKey(kind))}</option>`).join('')}</select>
        <div class="view-toggle">${['board', 'list', 'light'].map(value => button(value, 'task-view', `data-value="${value}" aria-pressed="${taskView === value}"`)).join('')}</div>
      </div>
      <div id="saved-views" class="toolbar saved-views"></div>
      ${taskView === 'list' ? taskListControls() : ''}
      <div class="notebook-actions">
        ${button('exportCsv', 'csv')}
        ${button(`${t('evidenceWaiverView')} (${siteTasks().filter(task => task.closed_with_waiver).length})`, 'task-waiver-view', `aria-pressed="${Boolean(filters.waiver)}"`, 'num')}
      </div>
    </div>
    <div id="task-results"></div>
  </div>`;
  renderSavedViews(); renderTaskResults();
}
function taskCard(task, progressWarnings = '') {
  const transitions = taskTransitions(task);
  // The card is a wrapper because a status menu cannot be nested inside the detail button.
  const menu = transitions.length
    ? `<button type="button" class="task-card-menu" data-command="task-status-menu" data-id="${esc(task.id)}" aria-label="${t('changeStatus')}" title="${t('changeStatus')}">⋯</button>`
    : '';
  const context = [task.company, taskWbsText(task), task.assignee || '—'].filter(Boolean);
  return `<div class="task-card">${menu}
    <button type="button" class="task-card-main" data-command="detail" data-id="${esc(task.id)}">
      <span class="notebook-meta">${esc(task.area || t('noArea'))}</span>
      <span class="notebook-card-title">${esc(task.title)}</span>
      <span class="notebook-meta">${esc(context.join(' · '))}</span>
      <span class="notebook-card-meta">${task.kind === 'corrective' ? `<span class="notebook-meta">${t('kindCorrective')}</span>` : ''}${notebookPriority(task.priority)}${notebookSync(task)}</span>
      <span class="card-footer">${notebookState(task.status)}${notebookDue(task)}<span aria-hidden="true">→</span></span>
    </button>${progressWarnings}</div>`;
}
const lightTransitions = new Set();
function canRunLightTransition(task) {
  const to = task?.status === 'closed' ? 'todo' : 'closed';
  return Boolean(task?.kind === 'ordinary' && taskTransitions(task).includes(to) && !lightTransitions.has(task.id));
}
function lightTaskButton(task) {
  if (!canTransitionTask()) return '—';
  const key = task.status === 'closed' ? 'lightReopen' : 'lightClose';
  return button(key, 'light-transition', `data-id="${esc(task.id)}" ${canRunLightTransition(task) ? '' : `disabled title="${esc(t('noTransitions'))}"`}`, 'mobile-card-action');
}
async function runLightTransition(taskId) {
  const task = state.tasks.find(item => item.id === taskId);
  if (!canRunLightTransition(task)) return;
  const to = task.status === 'closed' ? 'todo' : 'closed';
  if (transitionNeedsDialog(transitionRequirements(task, to))) {
    showTransition(taskId, to); return;
  }
  lightTransitions.add(taskId); renderTaskResults();
  try {
    const input = transitionPayload(task, { to, actor });
    await writeOperation('transition_task', { task, input }, task.id);
    toast(t('actionSaved'));
  } catch (error) { toast(errorMessage(error)); }
  finally {
    lightTransitions.delete(taskId);
    if (view === 'tasks') renderTaskResults();
  }
}
function renderTaskResults() {
  const filtered = filteredTasks();
  const tasks = taskView === 'light' ? lightTaskRows(filtered) : filtered;
  const verificationWbs = new Set(tasks.filter(task => task.status === 'to_verify' && task.wbsId).map(task => task.wbsId));
  const warnings = new Map();
  if (verificationWbs.size && moduleVisible('progress')) {
    const progress = offline ? todayResource('progress') : coreResource('progress').data ?? [];
    for (const item of progress) {
      if (item.siteId !== siteId || !verificationWbs.has(item.wbsId) || item.verificationConflict !== true) continue;
      const label = offline ? esc(progressLabel(item)) : coreDetailButton('progress', item);
      warnings.set(item.wbsId, (warnings.get(item.wbsId) ?? '') + `<div class="task-progress-conflict">${label}${progressVerificationWarning(item, false)}</div>`);
    }
  }
  const taskWarning = task => task.status === 'to_verify' ? warnings.get(task.wbsId) ?? '' : '';
  const origin = originSelection();
  const active = origin ? [] : [
    filters.search?.trim(),
    filters.person,
    filters.priority && t(filters.priority),
    filters.kind && t(taskKindLabelKey(filters.kind)),
    filters.waiver && t('evidenceWaiverView'),
  ].filter(Boolean).map(esc);
  const scope = origin ? '' : filters.openVerification ? 'progressVerificationFilter' : filters.id || filters.closable ? 'todayFiltered' : '';
  if (scope) active.push(t(scope));
  $('#task-summary').innerHTML = [
    origin ? '' : notebookState(filters.status),
    ...active,
    notebookCount(tasks.length, 'resultCountOne', 'resultCount'),
    `<strong class="num">${siteTasks().length - counts(siteTasks()).closed}</strong> ${t('nonClosed')}`,
  ].filter(Boolean).join(' · ');
  let html = '';
  if (!tasks.length) html += `<section class="panel">${empty(taskView === 'light' ? 'lightEmpty' : 'noResults', 'noResultsHint', button('clearFilters', 'clear-filters'))}</section>`;
  else if (taskView === 'board') {
    const columns = STATUSES.map(status => ({ status, column: tasks.filter(task => task.status === status) }));
    const card = task => taskCard(task, taskWarning(task));
    // On a phone the columns would need horizontal panning: one status open at a time, by thumb.
    html += compactNavigation()
      ? `<div class="board-accordion">${columns.map(({ status, column }, index) => `<details class="board-status" ${index === 0 ? 'open' : ''}>
          <summary class="notebook-section-head">${notebookBoardHead(notebookState(status), column.length)}</summary>
          ${column.length ? column.map(card).join('') : `<div class="mini-empty">${t('emptyColumn')}</div>`}</details>`).join('')}</div>`
      : `<div class="board">${columns.map(({ status, column }) => `<section class="board-column" aria-labelledby="task-column-${status}"><h2 class="notebook-section-head" id="task-column-${status}">${notebookBoardHead(notebookState(status), column.length)}</h2>${column.length ? column.map(card).join('') : `<div class="mini-empty">${t('emptyColumn')}</div>`}</section>`).join('')}</div>`;
  }
  else if (taskView === 'light') {
    html += `<div class="table-scroll mobile-card-wrap"><table class="mobile-card-table"><thead><tr>${['title', 'area', 'assignee', 'due', 'status', 'lightAction'].map(key => `<th scope="col">${t(key)}</th>`).join('')}</tr></thead>
      <tbody>${tasks.map(task => `<tr>
        <td data-label="${t('title')}"><div><button type="button" data-command="detail" data-id="${esc(task.id)}">${esc(task.title)}</button>${taskWarning(task)}</div></td>
        <td data-label="${t('area')}">${esc(task.area || '—')}</td><td data-label="${t('assignee')}">${personName(task.assignee)}</td>
        <td data-label="${t('due')}">${notebookDue(task)}</td><td data-label="${t('status')}"><span>${notebookState(task.status)} ${notebookSync(task)}</span></td>
        <td data-label="${t('lightAction')}" class="mobile-card-actions">${lightTaskButton(task)}</td>
      </tr>`).join('')}</tbody></table></div>`;
  }
  else {
    const sorted = filterSortRecords(tasks, {}, [{ key: taskSort.key, descending: taskSort.direction === 'desc' }]);
    const cell = (task, key) => key === 'status' ? `${notebookState(task.status)} ${notebookSync(task)}` : key === 'due' ? notebookDue(task)
      : ['assignee', 'reviewer'].includes(key) ? personName(task[key]) : esc(task[key] || '—') + (key === 'title' ? `<br><small class="notebook-meta">${esc(taskWbsText(task))}</small>` : '');
    // The card layout on a phone reads the column label from the cell, and the
    // header keeps its columnheader role with a native button inside it: the
    // whole header is the target and the sort state stays on the `th`.
    const sortableHeader = key => {
      const active = key === taskSort.key;
      const direction = taskSort.direction === 'desc' ? 'desc' : 'asc';
      const state = active ? ` data-sort="${direction}" aria-sort="${direction === 'asc' ? 'ascending' : 'descending'}"` : '';
      return `<th scope="col" class="sortable"${state}><button type="button" class="th-sort" data-task-sort="${esc(key)}"><span>${t(key)}</span></button></th>`;
    };
    html += `<div class="table-scroll mobile-card-wrap"><table class="task-list-table mobile-card-table"><thead><tr>${taskColumns.map(sortableHeader).join('')}</tr></thead><tbody>${sorted.map(task => `<tr>${taskColumns.map((key, index) => `<td data-label="${esc(t(key))}">${index === 0 ? `<button data-command="detail" data-id="${esc(task.id)}" aria-label="${esc(task.title)}">${cell(task, key)}</button>${taskWarning(task)}` : cell(task, key)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  if (scope) html = `<div class="notebook-actions">${button('clearFilters', 'clear-filters')}</div>` + html;
  renderViewDirty();
  $('#task-results').innerHTML = html;
}
// The list header keeps its columnheader role and carries a native button: one
// click sorts by that column, a second click reverses it. The selects stay in
// sync so the two controls never disagree about the current order.
function sortTasksBy(key) {
  if (!TASK_COLUMNS.includes(key)) return;
  const direction = taskSort.key === key && taskSort.direction === 'asc' ? 'desc' : 'asc';
  taskSort = { key, direction };
  const keySelect = $('#task-sort-key');
  if (keySelect) keySelect.value = taskSort.key;
  const directionSelect = $('#task-sort-direction');
  if (directionSelect) directionSelect.value = taskSort.direction;
  if (view === 'tasks' && taskView === 'list') renderTaskResults();
  // Replacing the table replaces the button too: return focus to the same column.
  $('#task-results')?.querySelector?.(`th.sortable .th-sort[data-task-sort="${key}"]`)?.focus?.({ preventScroll: true });
}
function handleTaskSortClick(event) {
  const header = event.target?.closest?.('.task-list-table th.sortable .th-sort[data-task-sort]');
  if (!header) return false;
  sortTasksBy(header.dataset.taskSort);
  return true;
}
const diaryContentFields = { plan: 'plan', actual: 'actual', blockers: 'impediments', next: 'next_step' };
function diaryDayAge(day) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timeZoneForSite(currentSite()), year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const { year, month, day: localDay } = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return (Date.parse(`${year}-${month}-${localDay}`) - Date.parse(day)) / 86_400_000;
}
const canCorrectDiary = entry => !offline && !entry.syncStatus && moduleVisible('diary') &&
  (['owner', 'demo_user'].includes(role()) || (role() === 'editor' && entry.date === operationalDay().date));
const diaryTimestamp = (instant, entry) => new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: entry.time_zone || timeZoneForSite(currentSite()),
}).format(new Date(instant));

function renderDiary() {
  const recordedAt = entry => {
    const timestamp = Date.parse(entry.createdAt);
    return Number.isFinite(timestamp) ? timestamp : Infinity;
  };
  const entries = state.diary.filter(item => item.siteId === siteId && item.date === reportDate)
    .sort((a, b) => recordedAt(a) - recordedAt(b) || String(a.id).localeCompare(String(b.id)));
  const shifts = [...new Set(entries.map(entry => entry.shift).filter(shift => ['day', 'night'].includes(shift)))];
  const filesByEntry = new Map(entries.map(entry => [entry.id, []]));
  for (const file of state.attachments || []) {
    if (file.entity_type === 'diary') filesByEntry.get(file.entity_id)?.push(file);
  }
  const fileCount = [...filesByEntry.values()].reduce((total, files) => total + files.length, 0);
  const current = operationalDay();
  const availableShifts = ['day', 'night'].filter(shift => !shifts.includes(shift));
  const shownShifts = shifts.length || current.date !== reportDate ? shifts : [current.shift];
  const age = diaryDayAge(reportDate);
  const canWrite = canWriteTask() && availableShifts.length > 0 && age >= 0 && (age <= 7 || ['owner', 'demo_user'].includes(role()));
  const canAttach = canAttachDiary();
  const count = (number, single, multiple) => `<span class="num">${number} ${t(number === 1 ? single : multiple)}</span>`;
  $('#main').innerHTML = `<div class="notebook diary-notebook">
    <header class="notebook-page-head">
      <div><h1>${t('diaryTitle')}</h1><div class="notebook-meta diary-summary">
        <time datetime="${esc(reportDate)}" class="num">${esc(dateLabel(reportDate))}</time>
        ${shownShifts.map(shift => `<span>${t(shift)}</span>`).join('')}
        ${count(entries.length, 'entriesOne', 'entries')}
        ${count(fileCount, 'diaryAttachmentOne', 'attachments')}
      </div></div>
      <div class="notebook-actions">
        ${button('print', 'print')}
        ${canWrite ? `<button type="button" class="notebook-primary" data-command="new-entry" data-shift="${availableShifts.length === 1 ? availableShifts[0] : ''}">${t('diaryCloseShift')}<span aria-hidden="true">→</span></button>` : ''}
      </div>
    </header>
    <div class="diary-toolbar"><label for="report-date">${t('reportDate')}</label>
      <div class="field">${dateInput('report-date', reportDate, 'required')}</div>
    </div>
    <section aria-labelledby="diary-register">
      <div class="notebook-section-head"><h2 id="diary-register">${t('diaryRegister')}</h2></div>
      ${entries.length ? `<ol>${entries.map(entry => {
        const files = filesByEntry.get(entry.id);
        const clock = notebookTime(entry.createdAt, entry.time_zone);
        return `<li class="diary-entry">
          <span class="diary-entry-time">${clock || '<span aria-hidden="true">—</span>'}</span>
          <div class="diary-entry-context">${t(entry.shift)}${entry.syncStatus ? `<span class="notebook-meta sync-${esc(entry.syncStatus)}">${t(entry.syncStatus === 'failed' ? 'syncFailed' : 'syncPending')}</span>` : ''}</div>
          <div class="diary-entry-text">
            ${entry.recorded_late ? `<p class="notebook-meta">${esc(t('diaryRecordedLate').replace('{date}', diaryTimestamp(entry.createdAt, entry)))}</p>` : ''}
            ${entry.updated_at ? `<p class="notebook-meta">${esc(t('diaryCorrected').replace('{date}', diaryTimestamp(entry.updated_at, entry))
              .replace('{author}', () => entry.updated_by_name || entry.updated_by))}</p>` : ''}
            ${['plan', 'actual', 'blockers', 'next'].filter(key => entry[key]).map(key =>
              `<section><h3>${t(key)}</h3><p class="prewrap">${esc(entry[key])}</p></section>`).join('')}
            ${canCorrectDiary(entry) ? button('diaryCorrect', 'diary-correct', `data-id="${esc(entry.id)}"`) : ''}
            ${entry.updated_at && !offline ? button('diaryVersions', 'diary-versions', `data-id="${esc(entry.id)}"`) : ''}
            ${files.length || canAttach ? `<div class="diary-attachments">${files.map(diaryAttachment).join('')}
              ${canAttach ? button('addAttachment', 'new-attachment', `data-entity-type="diary" data-id="${esc(entry.id)}"`) : ''}</div>` : ''}
          </div>
        </li>`;
      }).join('')}</ol>` : `<div class="diary-empty"><strong>${t('diaryEmpty')}</strong>${canWrite ? `<p class="notebook-meta">${t('diaryEmptyHint')}</p>` : ''}</div>`}
    </section>
    <details class="diary-rule"><summary>${t('dayRule')}</summary>
      <p class="notebook-meta">${t('dayRuleNote')}</p><p class="notebook-meta">${t('diaryLimit')}</p>
    </details>
  </div>`;
}
function diaryAttachment(file) {
  const image = file.mime?.startsWith('image/') || file.blob?.type?.startsWith('image/');
  const preview = image && !offline && !file.blob
    ? `<img src="${esc(attachmentUrl(file))}" alt="" width="30" height="30" loading="lazy">` : '';
  const bytes = file.size ?? file.blob?.size;
  const unit = bytes >= 1048576 ? 'MiB' : bytes >= 1024 ? 'KiB' : 'B';
  const divisor = { B: 1, KiB: 1024, MiB: 1048576 }[unit];
  const size = bytes == null ? '' : `${formatDisplayNumber(bytes / divisor, { language })} ${unit}`;
  const sync = file.syncStatus && t(file.syncStatus === 'failed' ? 'syncFailed' : 'syncPending');
  return `<button type="button" class="diary-file" data-command="open-attachment" data-id="${esc(file.id)}">
    <span class="diary-file-preview" aria-hidden="true">${icon(image ? 'photo' : 'document')}${preview}</span>
    <span><strong>${esc(file.filename)}</strong>
      ${size || sync ? `<small class="num">${esc([size, sync].filter(Boolean).join(' · '))}</small>` : ''}</span>
  </button>`;
}
async function loadWbs() {
  const selected = siteId, scope = offlineScope, token = {};
  wbsLoad = token;
  token.promise = (async () => {
  try {
    let nodes;
    try {
      nodes = await api.listWbs(selected);
      if (storageReady) await setMirror(`wbs:${scope}:${selected}`, nodes);
    } catch (error) {
      nodes = storageReady && error.code === 'NETWORK_ERROR' ? await getMirror(`wbs:${scope}:${selected}`) : undefined;
      if (!nodes) throw error;
    }
    if (wbsLoad === token) wbsCache.set(selected, { nodes });
  } catch (error) {
    if (wbsLoad === token) wbsCache.set(selected, { error });
  } finally {
    if (wbsLoad === token) {
      wbsLoad = null;
      if (view === 'wbs' && siteId === selected) render();
    }
  }
  })();
  return token.promise;
}
const canWriteWbs = () => ['owner', 'editor', 'demo_user'].includes(role()) && moduleVisible('wbs') && !offline;
const canWriteWbsPlaces = () => ['owner', 'demo_user'].includes(role()) && moduleVisible('wbs') && !offline && navigator.onLine;
function wbsState(node) {
  return `${node.archived_at ? ` <span class="badge">${t('wbsArchived')}</span>` : ''}${node.missing_from_source ? ` <span class="badge">${t('wbsMissing')}</span>` : ''}${Object.keys(node.conflicts || {}).length ? ` <span class="badge">${t('wbsConflict')}</span>` : ''}`;
}
function wbsNodeControl(node) {
  return button(canWriteWbs() ? 'edit' : 'details', 'wbs-edit', `data-id="${esc(node.id)}"`, 'small');
}
function openLinkedPlace(id) {
  linkedPlaceToOpen = { id, siteId };
  closeModal();
  go('places');
}
function invalidateWbsPlaceResults() {
  coreCache.get(siteId)?.delete('wbsPlaceResults');
  if (view === 'wbs' && wbsPlaceFilter) render();
}
function setWbsPlaceFilter(id) {
  wbsPlaceFilter = id;
  invalidateWbsPlaceResults();
  if (!id) render();
  $('#wbs-place-filter')?.focus();
}
async function showWbsForm(id = '', onMappingChange = () => {}) {
  const selected = siteId, user = session?.user.id;
  const title = id ? (canWriteWbs() ? 'wbsEdit' : 'wbs') : 'wbsCreate';
  showModal(t(title), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const nodes = await freshApi.listWbs(selected, true), node = nodes.find(row => row.id === id);
    if (version !== modalVersion || selected !== siteId || user !== session?.user.id) return;
    if (id && !node) throw new Error('wbsPlaceWbsNotFound');
    const editable = canWriteWbs(), value = node || {};
    const origin = node?.is_synthetic ? 'synthetic' : node?.provenance?.origin;
    const originLabel = { source: 'wbsImported', native: 'wbsNative', synthetic: 'wbsSyntheticOrigin' }[origin] || 'coreUnknown';
    const source = origin === 'source' ? node.source_values : null;
    const descendants = new Set(id ? [id] : []);
    for (let n = 0; n < nodes.length; n++) for (const row of nodes) if (descendants.has(row.parent_id)) descendants.add(row.id);
    const parentOptions = `<option value="">${t('wbsNoParent')}</option>` + nodes.filter(row => !descendants.has(row.id)).map(row => `<option value="${esc(row.id)}" ${row.id === value.parent_id ? 'selected' : ''}>${esc(row.wbs_code)} · ${esc(row.description ?? '')}</option>`).join('');
    const sourceRows = source ? ['wbs_code', 'description', 'parent_id', 'sort_order', 'planned_start', 'planned_finish'].map(key => {
      const label = ({ wbs_code: 'wbsCode', description: 'wbsDescription', parent_id: 'wbsParent', sort_order: 'wbsOrder', planned_start: 'wbsPlannedStart', planned_finish: 'wbsPlannedFinish' })[key];
      const text = key === 'parent_id' ? nodes.find(row => row.id === source[key])?.wbs_code : source[key];
      return `<div><dt>${t(label)}</dt><dd>${esc(text ?? '—')}</dd></div>`;
    }).join('') : '';
    const resolutions = ['description', 'parent_id', 'sort_order'].filter(key => Object.hasOwn(node?.local_overrides || {}, key)).map(key =>
      field(({ description: 'wbsDescription', parent_id: 'wbsParent', sort_order: 'wbsOrder' })[key], `resolve_${key}`, '', { options: `<option value="">${t('wbsLeaveLocal')}</option><option value="source">${t(source ? 'wbsUseSource' : 'wbsUseInitial')}</option><option value="keep">${t('wbsKeepLocal')}</option>` })).join('');
    showModal(t(title), `<form id="wbs-form" data-id="${esc(id)}" data-site="${esc(selected)}" data-user="${esc(user)}"><div class="form-error" role="alert" tabindex="-1" hidden></div>
      ${Object.keys(node?.conflicts || {}).length ? `<p role="alert" class="note">${t('wbsConflictHint')}</p>` : ''}
      ${node ? `<p>${t('wbsOrigin')}: ${t(originLabel)}${wbsState(node)}</p><p>${t('wbsUpdated')}: ${esc(node.provenance?.updated_at ?? node.created_at)} UTC</p>` : ''}
      ${source ? `<details><summary>${t('wbsSource')}</summary><dl class="detail-grid" data-wbs-source>${sourceRows}</dl></details>` : ''}
      <fieldset ${editable ? '' : 'disabled'}><legend>${t('wbsLocal')}</legend><div class="form-grid">
      ${!id ? field('wbsCode', 'wbs_code', '', { required: true, max: 100 }) : ''}${field('wbsDescription', 'description', value.description ?? '')}${field('wbsParent', 'parent_id', '', { options: parentOptions })}${field('wbsOrder', 'sort_order', value.sort_order ?? '', { type: 'number' })}${resolutions}</div>
      ${id ? `<label class="view-checkbox"><input type="checkbox" name="archived" ${value.archived_at ? 'checked' : ''}>${t('wbsArchive')}</label>` : ''}</fieldset>
      ${editable ? formActions() : button('cancel', 'close-modal')}</form>
      ${node ? '<section class="wbs-place-links" data-wbs-place-links></section>' : ''}`);
    $('#wbs-form').wbsOriginal = node;
    if (node) {
      const linksRoot = $('[data-wbs-place-links]');
      if (offline) linksRoot.innerHTML = `<h3>${esc(t('wbsPlacesTitle'))}</h3><p>${esc(t('wbsPlaceOnlineOnly'))}</p>`;
      else mountWbsPlaceLinks(linksRoot, {
        api: freshApi, site: currentSite(), wbs: node, language, t, errorMessage: wbsPlaceErrorMessage,
        canWrite: () => canWriteWbsPlaces() && $('#modal').open && siteId === selected && session?.user.id === user,
        openRelated: openLinkedPlace,
        onChange: () => { invalidateWbsPlaceResults(); onMappingChange(); },
      });
    }
  } catch (error) { if (version === modalVersion) showModal(t('wbs'), `<p role="alert">${esc(errorMessage(error))}</p>`); }
}
async function submitWbs(form, data) {
  if (form.dataset.site !== siteId || form.dataset.user !== session?.user.id || !canWriteWbs()) throw new Error('forbidden');
  const node = form.wbsOriginal, values = { description: data.description || null, parent_id: data.parent_id || null, sort_order: data.sort_order === '' ? null : Number(data.sort_order) };
  const input = {};
  for (const [key, value] of Object.entries(values)) if (!node || value !== node[key]) input[key] = value;
  if (node) {
    input.archived = data.archived === 'on';
    input.reset_fields = Object.keys(values).filter(key => data[`resolve_${key}`] === 'source');
    input.keep_fields = Object.keys(values).filter(key => data[`resolve_${key}`] === 'keep');
    await api.updateWbs(node.id, input);
  } else await api.createWbs({ ...input, site_id: siteId, wbs_code: data.wbs_code });
  wbsCache.delete(siteId); coreCache.delete(siteId);
  await loadData();
  closeModal(); render();
}
const taskWbsText = task => task.wbsId ? [task.wbsCode, task.wbsDescription].filter(Boolean).join(' · ') || t('poWbsUnavailable') : t('wbsUnassigned');
async function taskWbsOptions(selected, selectedId = '') {
  const nodes = await freshApi.listWbs(selected, true);
  return `<option value="">${t('wbsUnassigned')}</option>` + nodes.filter(node => !node.archived_at || node.id === selectedId).map(node => `<option value="${esc(node.id)}" ${node.id === selectedId ? 'selected' : ''}>${esc(node.wbs_code)} · ${esc(node.description ?? '')}</option>`).join('');
}
async function showTaskWbsForm(id) {
  const task = state.tasks.find(row => row.id === id), selected = siteId, user = session?.user.id;
  if (!task || !canEditTask() || !moduleVisible('wbs') || offline) return;
  showModal(t('wbsAssociate'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const options = await taskWbsOptions(selected, task.wbsId);
    if (version !== modalVersion || selected !== siteId || user !== session?.user.id) return;
    showModal(t('wbsAssociate'), `<form id="task-wbs-form" data-id="${esc(id)}" data-site="${esc(selected)}" data-user="${esc(user)}"><div class="form-error" role="alert" tabindex="-1" hidden></div>${field('wbs', 'wbsId', '', { options })}${formActions()}</form>`);
  } catch (error) { if (version === modalVersion) toast(errorMessage(error)); }
}
function renderWbs() {
  const cached = wbsCache.get(siteId);
  const selected = siteId;
  const restoreFilterFocus = document.activeElement?.id === 'wbs-place-filter';
  const placeFilter = offline ? '' : wbsPlaceFilter;
  const matching = placeFilter ? coreResource('wbsPlaceResults', () => freshApi.listWbs(selected, true, { placeId: placeFilter })) : null;
  $('#main').innerHTML = heading('wbs', 'wbsSub',
    (placeFilter ? '' : button('wbsTree', 'wbs-view', `data-value="tree" aria-pressed="${wbsView === 'tree'}"`) +
      button('wbsFlat', 'wbs-view', `data-value="flat" aria-pressed="${wbsView === 'flat'}"`)) + button('retry', 'wbs-reload') + (canWriteWbs() ? button('wbsCreate', 'wbs-create', '', 'primary') : ''));
  if (!offline) {
    const choices = coreResource('wbsPlaceChoices', () => freshApi.listPlaces(selected, { includeArchived: true }));
    const places = choices.data || [], byId = new Map(places.map(place => [place.id, place]));
    const options = places.map(place => `<option value="${esc(place.id)}"${place.id === placeFilter ? ' selected' : ''}>${esc(
      placeBreadcrumb(byId, place.id, currentSite()).map(node => node.name).join(' › '))}</option>`).join('');
    $('#main').insertAdjacentHTML('beforeend', `<div class="toolbar wbs-place-filter">
      <label class="field"><span>${esc(t('wbsPlaceFilter'))}</span><select id="wbs-place-filter" ${places.length ? '' : 'disabled'}>
        <option value="">${esc(t('wbsPlaceAllPlaces'))}</option>${options}</select></label>
      ${placeFilter ? button('wbsPlaceClearFilter', 'wbs-place-clear') : ''}
      ${choices.error ? `<p role="alert">${esc(wbsPlaceErrorMessage(choices.error))}</p>` : ''}
    </div>`);
    if (restoreFilterFocus) $('#wbs-place-filter').focus();
  }
  if (matching?.pending || (!placeFilter && !cached)) {
    $('#main').insertAdjacentHTML('beforeend', `<div class="skeleton-list" role="status" aria-label="${t('loading')}">${Array.from({ length: 6 }, () => '<span></span>').join('')}</div>`);
    $('#main').setAttribute('aria-busy', 'true');
    if (!placeFilter && !wbsLoad) void loadWbs();
    return;
  }
  const error = matching ? matching.error : cached.error;
  const nodes = matching ? matching.data : cached.nodes;
  if (error) {
    $('#main').insertAdjacentHTML('beforeend', `<p role="alert">${esc(wbsPlaceErrorMessage(error))}</p>`); return;
  }
  if (!nodes.length) {
    $('#main').insertAdjacentHTML('beforeend', placeFilter ? `<p role="status">${esc(t('wbsPlaceNoResults'))}</p>` : empty('wbsEmpty', 'wbsEmptyHint'));
    return;
  }
  const label = node => `<strong>${esc(node.wbs_code)}</strong> ${esc(node.description ?? '—')}${wbsState(node)} ${wbsNodeControl(node)}${node.is_synthetic ? ` <span class="badge">${t('wbsSynthetic')}</span>` : ''}${node.progress_pct == null ? '' : ` <span class="badge wbs-progress">${esc(node.progress_pct)}%</span>`}`;
  const branches = nodes => `<ul class="wbs-tree">${nodes.map(node => `<li>${node.children.length
    ? `<details open><summary>${label(node)}</summary>${branches(node.children)}</details>`
    : `<div class="wbs-leaf">${label(node)}</div>`}</li>`).join('')}</ul>`;
  if (!placeFilter && wbsView === 'tree') {
    $('#main').insertAdjacentHTML('beforeend', `<section class="panel panel-body">${button('wbsExpand', 'wbs-expand')}${button('wbsCollapse', 'wbs-collapse')}${branches(nodes)}</section>`);
  } else {
    const rows = placeFilter ? [...nodes] : flattenWbs(nodes);
    rows.sort((a, b) => a.level - b.level || (a.sort_order ?? Infinity) - (b.sort_order ?? Infinity) || a.wbs_code.localeCompare(b.wbs_code) || a.id.localeCompare(b.id));
    const byId = new Map((placeFilter && cached?.nodes ? flattenWbs(cached.nodes) : rows).map(node => [node.id, node]));
    $('#main').insertAdjacentHTML('beforeend', `<div class="table-scroll"><table><thead><tr>${['wbsCode', 'wbsDescription', 'wbsParent', 'wbsLevel', 'wbsOrder', 'wbsProgress', 'wbsPlannedStart', 'wbsPlannedFinish'].map(key => `<th scope="col">${t(key)}</th>`).join('')}</tr></thead><tbody>${rows.map(node => `<tr><td>${esc(node.wbs_code)}${node.is_synthetic ? ` <span class="badge">${t('wbsSynthetic')}</span>` : ''}</td><td>${esc(node.description ?? '—')}${wbsState(node)} ${wbsNodeControl(node)}</td><td>${esc(byId.get(node.parent_id)?.wbs_code ?? '—')}</td><td>${node.level}</td><td>${esc(node.sort_order ?? '—')}</td><td>${node.progress_pct === null ? '—' : `${esc(node.progress_pct)}%`}</td><td>${esc(node.planned_start ?? '—')}</td><td>${esc(node.planned_finish ?? '—')}</td></tr>`).join('')}</tbody></table></div>`);
  }
}
// Core modules are online-only and never write to the offline operation queue.
const role = () => session?.roles?.find(member => member.site_id === siteId)?.role;
const ownerModules = { logistics: true, workforce_names: true, workforce_presence: true, registry: true, documents: true, quality: true, hse: false };
const siteModules = (targetSiteId = siteId) => {
  const siteRole = session?.roles?.find(member => member.site_id === targetSiteId)?.role;
  // Owner and demo bypass module checks on the server, so the shell reads the
  // hardcoded ownerModules. S5 pins hse:false there; only the decisions the
  // base map already denies (the excluded capabilities) follow the session
  // module map (own effective decisions, served with auth/me): in production
  // the server never grants an excluded module, while the in-process
  // re-activation lift of the browser regressions grants it again. Per-member
  // denials retained from before a promotion do not hide anything the server
  // still bypasses, and the demo registry suppression is re-applied after the
  // overlay. A missing session map keeps the ownerModules fallback, exclusion
  // included.
  const ownerSessionModules = () => {
    const grants = session?.modules?.[targetSiteId];
    const overlay = grants
      ? Object.fromEntries(Object.entries(grants).filter(([module]) => ownerModules[module] === false))
      : {};
    return { ...ownerModules, ...overlay };
  };
  if (siteRole === 'owner') return ownerSessionModules();
  if (siteRole === 'demo_user') return { ...ownerSessionModules(), registry: false };
  // The owner-only matrix is not fetched for other members: their own effective
  // decisions arrive with the session.
  const grants = session?.modules?.[targetSiteId]
    ?? state.memberAccess?.[targetSiteId]?.members?.find(member => member.user_id === session?.user?.id)?.modules;
  return { ...grants, registry: ['editor', 'verifier', 'viewer'].includes(siteRole) && grants?.registry !== false };
};
const currentModules = () => siteModules(siteId);
const moduleVisible = (module, targetSiteId = siteId) =>
  visibleModules([module], siteModules(targetSiteId)).length > 0;
// S4-I2: the documents view is Core consultation (visibleModules admits it
// unconditionally), but Document Control needs the actual strict grant. This
// raw check is the control gate everywhere the moduleVisible('documents')
// answer used to mean "may control documents" — correspondence included.
const documentsControl = (targetSiteId = siteId) => {
  const grants = siteModules(targetSiteId);
  return grants?.documents === true || grants?.documents === 1;
};

const permissions = () => corePermissions(role());
const moduleResources = { wbs: ['wbsPlaceChoices', 'wbsPlaceResults'], deviations: ['deviations', 'reconciliation'], progress: ['progress', 'wbs', 'progressTypes', 'progressStatus'], bookings: ['bookings', 'workDays', 'employees', 'progress', 'workforceSummary'], workforce_presence: ['workforcePresence'], impacts: ['impacts'], tools: ['tools'], certifications: ['certifications', 'employees', 'certificationsExpiring'], hse: ['hse', 'hseAssets'], logistics: ['purchaseOrders', 'packages', 'shipments'] };
const compactNavigation = () => window.matchMedia('(width < 800px)').matches;
const coreCache = new Map();
// The document register reads online only and keeps its own cache: no document
// write or upload is queued offline, so there is nothing to replay later.
const documentsCache = new Map();
const documentsLoading = new Map();
// Correspondence reads online only and keeps its own cache, keyed by site and
// filter, because the list route is bounded and filtered on the server.
const correspondenceCache = new Map();
const correspondenceLoading = new Map();
let correspondenceFilters = { kind: '', status: '' };
// Quality reads online only and keeps its own cache, keyed by site and filter,
// because the list route is bounded and filtered on the server.
const qualityCache = new Map();
const qualityLoading = new Map();
const qualityReferenceCache = new Map();
const qualityReferenceLoading = new Map();
let qualityFilters = { status: '', severity: '' };
// Work inspection requests read online only, inside the strict quality module,
// and keep their own cache keyed by site and filter.
const wirCache = new Map();
const wirLoading = new Map();
const wirPlacesCache = new Map();
const wirNcrCache = new Map();
const wirReferenceCache = new Map();
const wirReferenceLoading = new Map();
let wirFilters = { status: '', placeId: '' };
// ITP points share the strict quality grant and are online-only too. The cache
// is keyed by user, site, status and type so a filtered page never leaks into
// another query.
const itpCache = new Map();
const itpLoading = new Map();
const itpReferenceCache = new Map();
const itpReferenceLoading = new Map();
let itpFilters = { status: '', type: '' };
// Punch list: the same strict quality grant, online-only, with its own cache
// keyed by user, site and the three server-side filters.
const punchCache = new Map();
const punchLoading = new Map();
const punchReferenceCache = new Map();
const punchReferenceLoading = new Map();
let punchEpoch = 0;
let punchFilters = { status: '', severity: '', area: '' };
// Weekly commitments lookahead: read-only cache keyed by user, site and
// week; the detail cache keyed by user, site, id.
const weeklyCache = new Map();
const weeklyLoading = new Map();
const lookaheadDetailCache = new Map();
const lookaheadMembersCache = new Map();
const LOOKAHEAD_PAST_WEEKS = 12;
let lookaheadCount = LOOKAHEAD_WEEKS;
let lookaheadOffset = 0;
let lookaheadDetailId = null;
let lookaheadDetailNotice = '';
let lookaheadEpoch = 0;
let lookaheadPublishKey = null;
let lookaheadPublishing = false;
let workforceSummaryFilters;
let coreFilters = { deviations: { status: '', priority: '' }, progress: { wbsId: '' }, bookings: { date: '' }, impacts: { status: '', result: '' }, tools: { company: '', status: '' }, certifications: { employee: '', category: '', status: '' }, hse: { type: '', severity: '', from: '', to: '' }, logistics: { status: '', supplier: '' } };
let purchaseOrderDetailId = '';
let packageDetailId = '', packageFilters = { status: '', purchaseOrderId: '' };
let shipmentDetailId = '', shipmentFilters = { status: '' };
let logisticsView = (() => {
  try { const value = sessionStorage.getItem('sa-logistics-view'); return ['orders', 'packages', 'shipments'].includes(value) ? value : 'orders'; }
  catch { return 'orders'; }
})();
function selectLogisticsView(value) {
  logisticsView = ['orders', 'packages', 'shipments'].includes(value) ? value : 'orders';
  try { sessionStorage.setItem('sa-logistics-view', logisticsView); } catch { /* private mode */ }
  render();
}
function renderLogisticsViewToggle() {
  return `<div class="logistics-tabs"><div class="view-toggle">${[['orders', 'logisticsOrders'], ['packages', 'logisticsPackages'], ['shipments', 'logisticsShipments']].map(([value, key]) => button(key, 'logistics-view', `data-value="${value}" aria-pressed="${logisticsView === value}"`, logisticsView === value ? 'selected' : '')).join('')}</div></div>`;
}
let reconciliationFilter = '', reconciliationOpen = true;
let deviationView = 'board', toolEditingId = '', certEditingId = '', hseEditingId = '';
let hseView = (() => {
  try { return sessionStorage.getItem('siteassistant-hse-view') === 'inspections' ? 'inspections' : 'register'; }
  catch { return 'register'; }
})();
let hseAssetFilters = { category: '', status: '' }, hseAssetOrder = 'due';
function selectHseView(value, assetId = '', inspectionId = '') {
  hseView = value === 'inspections' ? 'inspections' : 'register';
  hseAssetDetail.id = hseView === 'inspections' ? assetId : '';
  hseAssetDetail.expanded.clear();
  if (hseAssetDetail.id && inspectionId) hseAssetDetail.expanded.add(inspectionId);
  try { sessionStorage.setItem('siteassistant-hse-view', hseView); } catch { /* private mode */ }
  render();
}
function resetCore() {
  coreCache.clear();
  wbsPlaceFilter = ''; linkedPlaceToOpen = undefined;
  workforceSummaryFilters = undefined;
  coreFilters = { deviations: { status: '', priority: '' }, progress: { wbsId: '' }, bookings: { date: '' }, impacts: { status: '', result: '' }, tools: { company: '', status: '' }, certifications: { employee: '', category: '', status: '' }, hse: { type: '', severity: '', from: '', to: '' }, logistics: { status: '', supplier: '' } };
  shipmentDetailId = ''; shipmentFilters = { status: '' };
  purchaseOrderDetailId = ''; packageDetailId = ''; packageFilters = { status: '', purchaseOrderId: '' };
  reconciliationFilter = ''; reconciliationOpen = true;
  toolEditingId = ''; certEditingId = ''; hseEditingId = '';
  hseAssetFilters = { category: '', status: '' }; hseAssetOrder = 'due';
  hseAssetDetail.id = ''; hseAssetDetail.expanded.clear();
}
async function loadBookingRows(selected) {
  const rows = [], limit = 200;
  for (let offset = 0; ; offset += limit) {
    const page = await freshApi.listBookings({ siteId: selected, limit, offset });
    rows.push(...page);
    if (page.length < limit) return rows;
  }
}
function coreResource(name, loader) {
  const selected = siteId;
  if (!coreCache.has(selected)) coreCache.set(selected, new Map());
  const cache = coreCache.get(selected);
  if (cache.has(name)) return cache.get(name);
  const entry = { pending: true, name };
  cache.set(name, entry);
  const loaders = {
    deviations: () => loadPages(page => freshApi.listDeviations({ siteId: selected, ...page })),
    progress: () => loadPages(page => freshApi.listProgress({ siteId: selected, ...page })),
    progressStatus: () => freshApi.listProgressStatus(selected),
    reconciliation: () => freshApi.deviationReconciliation(selected),
    progressTypes: () => freshApi.listProgressTypes(selected),
    bookings: () => loadBookingRows(selected), impacts: () => freshApi.listImpacts({ siteId: selected }),
    tools: () => freshApi.listTools({ siteId: selected }),
    shipments: () => freshApi.listShipments({ siteId: selected }),
    packages: () => freshApi.listPackages({ siteId: selected }),
    purchaseOrders: () => freshApi.listPurchaseOrders({ siteId: selected }),
    certifications: () => freshApi.listCertifications({ siteId: selected }),
    certificationsExpiring: () => freshApi.expiringCertifications({ siteId: selected }),
    hse: () => freshApi.listHseEvents({ siteId: selected }),
    hseAssets: () => freshApi.listHseAssets({ siteId: selected }),
    workDays: () => freshApi.listWorkDays({ siteId: selected }), employees: () => freshApi.listEmployees({ siteId: selected }),
    workforceSummary: () => freshApi.workforceSummary({ siteId: selected, ...summaryFilters() }),
    workforcePresence: () => freshApi.workforcePresence({ siteId: selected, date: operationalDay().date }),
    // Today reads the strict quality module online only, straight from the same
    // bounded list routes the quality views use: no new endpoint, and errors
    // (denials included) stay visible instead of collapsing to an empty list.
    wirs: () => freshApi.listQualityWirs(selected, { limit: QUALITY_WIR_LIST_LIMIT }),
    itp: () => freshApi.listQualityItpPoints(selected, { limit: QUALITY_ITP_LIST_LIMIT }),
    quality: () => freshApi.listQualityNcrs(selected, { limit: QUALITY_NCR_LIST_LIMIT }),
    wbs: async () => {
      if (wbsLoad?.promise) await wbsLoad.promise;
      if (siteId !== selected || coreCache.get(selected) !== cache) return [];
      if (!wbsCache.has(selected)) await loadWbs();
      const result = wbsCache.get(selected);
      if (result?.error) throw result.error;
      return flattenWbs(result?.nodes || []);
    },
  };
  const resourceUser = session?.user.id;
  const dependencyModule = ({ progressTypes: 'progress', progressStatus: 'progress', wbs: 'wbs', progress: 'progress',
    wirs: 'quality', itp: 'quality', quality: 'quality' })[name];
  entry.promise = (dependencyModule && !moduleVisible(dependencyModule) ? Promise.resolve([]) : (loader || loaders[name])()).then(data => {
    entry.data = data;
    if (!loader && coreCache.get(selected) === cache && cache.get(name) === entry && session?.user.id === resourceUser) rememberTodayResource(name, data, selected);
  }, error => { entry.error = error; }).finally(() => {
    entry.pending = false;
    if (coreCache.get(selected) !== cache || cache.get(name) !== entry || siteId !== selected) return;
    if (name === 'progress' && view === 'tasks' && $('#task-results')) renderTaskResults();
    else if (moduleResources[view]?.includes(name) || view === 'today' || (loader && ((view === 'hse' && hseAssetDetail.id) || view === 'logistics')) || (name === 'wbs' && view === 'logistics')) render();
  });
  return entry;
}
const coreData = name => coreCache.get(siteId)?.get(name)?.data || [];
// Same lookup, but a failed read stays null instead of becoming an empty list:
// callers that decorate a screen need to tell "no data" from "nothing found".
const coreDataOrNull = name => {
  const entry = coreCache.get(siteId)?.get(name);
  return entry?.error ? null : entry?.data ?? null;
};
const coreValue = value => esc(value ?? t('coreUnknown'));
const coreStatus = (value, label = t(value || 'coreUnknown')) => `<span class="badge core-status core-status-${esc(value || 'unknown')}">${esc(label)}</span>`;
// Impact statuses have their own vocabulary: the tasks labels would say «Chiuse» for a claim.
const impactLabel = status => t({ open: 'impactOpen', notification_sent: 'impactNotification', submitted: 'impactSubmitted', closed: 'impactClosed' }[status] || status || 'coreUnknown');
const coreNumber = (value, kind = 'number') => value == null ? t('coreUnknown') : `<span class="mono">${esc(formatDisplayNumber(value, { kind, language }))}</span>`;
const employeeLabel = employee => employee ? [employee.employeeNo, employee.firstName, employee.lastName].filter(Boolean).join(' · ') || employee.id : t('coreUnknown');
const progressLabel = item => item?.description || item?.id || t('coreUnknown');
function coreSelect(key, label, options, value, allLabel) {
  return `<label class="field core-filter"><span>${t(label)}</span><select data-core-filter="${key}">${allLabel ? `<option value="">${t(allLabel)}</option>` : ''}${options.map(([id, text]) => `<option value="${esc(id)}" ${id === value ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;
}
function coreTable(columns, rows, rowAttributes = []) {
  return `<div class="core-table-wrap"><table class="core-table"><thead><tr>${columns.map(key => `<th scope="col">${t(key)}</th>`).join('')}</tr></thead><tbody>${rows.map((cells, rowIndex) => `<tr${rowAttributes[rowIndex] ? ` ${rowAttributes[rowIndex]}` : ''}>${cells.map((cell, index) => `<td data-label="${t(columns[index])}">${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const coreDetailButton = (module, row, label = row.title || row.description || row.id) => `<button type="button" data-command="core-detail" data-module="${module}" data-id="${esc(row.id)}">${esc(label)}</button>`;
function progressBar(value) {
  if (value == null) return t('coreUnknown');
  return `<div class="core-progress"><span>${coreNumber(value, 'percent')}%</span><progress max="100" value="${Math.min(100, Math.max(0, Number(value)))}" aria-label="${t('coreProgressPct')}"></progress></div>`;
}
function renderCore() {
  const deviations = view === 'deviations';
  const inspections = view === 'hse' && hseView === 'inspections';
  // S5: the session module map carries hse:false for every member, so a deep
  // link to the excluded view lands on the explicit notice instead of data;
  // the loader is never invoked because the resources are not visible.
  const hseExcluded = view === 'hse' && !moduleVisible('hse');
  const summary = view === 'bookings' && !moduleVisible('workforce_names');
  const subjectDetail = inspections && hseAssetDetail.id;
  const tools = (inspections ? '' : button(columnFiltersOn ? 'columnFiltersHide' : 'columnFiltersShow', 'column-filters', `aria-pressed="${columnFiltersOn}"`)) + button('coreRefresh', 'core-reload');
  $('#main').innerHTML = deviations ? `<div class="notebook notebook-records">
    <header class="notebook-page-head"><div><h1>${t('deviations')}</h1><p id="deviation-summary" class="notebook-meta num" role="status">${t('deviationsSub')}</p></div></header>
    <div class="notebook-actions">${tools}</div>
    <div id="deviation-content"></div>
  </div>` : heading(view, inspections ? 'hseInspectionsSub' : summary ? 'workforceSummarySub' : `${view}Sub`,
    (view === 'progress' ? button('reportPrint', 'open-report') : '')
    + (view === 'logistics' && purchaseOrderCanWrite() ? button(logisticsView === 'shipments' ? 'shpNew' : logisticsView === 'packages' ? 'pkgNew' : 'poNew', logisticsView === 'shipments' ? 'shp-new' : logisticsView === 'packages' ? 'pkg-new' : 'po-new', '', 'primary') : '')
    + (view === 'tools' && permissions().tools ? button('toolAdd', 'tool-new', '', 'primary') : '')
    + (view === 'certifications' && permissions().certificationWrite && moduleVisible('workforce_names') ? button('certAdd', 'cert-new', '', 'primary') : '')
    + (view === 'hse' && !hseExcluded && !inspections && permissions().hseWrite ? button('hseAdd', 'hse-new', '', 'primary') : '')
    + (subjectDetail ? button('hseAssetBack', 'hse-asset-back') : !hseExcluded && inspections && permissions().hseWrite ? button('hseAssetAdd', 'hse-asset-new', '', 'primary') : '')
    + tools);
  const target = $(deviations ? '#deviation-content' : '#main');
  // F-20: a read the role does not have is denied online and offline alike:
  // the deep link shows the permission page and no data request is made.
  // S5: an excluded capability shows its own explicit notice, before the role
  // check, because no role can activate it.
  if (hseExcluded) { target.insertAdjacentHTML('beforeend', empty('hseOutOfScope', 'hseOutOfScopeHint')); return; }
  if (view === 'hse' && !permissions().hse) { target.insertAdjacentHTML('beforeend', empty('forbidden', 'hseRestricted')); return; }
  if (view === 'certifications' && !permissions().certifications) { target.insertAdjacentHTML('beforeend', empty('forbidden', 'moduleUnavailableHint')); return; }
  if (view === 'logistics') target.insertAdjacentHTML('beforeend', renderLogisticsViewToggle());
  if (view === 'hse') target.insertAdjacentHTML('beforeend', renderHseViewToggle());
  if (offline || !navigator.onLine) {
    target.insertAdjacentHTML('beforeend', empty('coreOnlineOnly', 'coreOnlineHint')); return;
  }
  if (!inspections && coreFilters[view]?.id) target.insertAdjacentHTML('beforeend', deviations
    ? `<div class="notebook-actions">${button('clearFilters', 'today-clear-filter')}</div>`
    : `<p class="note">${t('todayFiltered')} ${button('clearFilters', 'today-clear-filter')}</p>`);
  let resourceNames = view === 'logistics' ? (logisticsView === 'shipments' ? (shipmentDetailId ? [] : ['shipments']) : logisticsView === 'packages' ? (packageDetailId ? [] : ['packages', 'purchaseOrders']) : (purchaseOrderDetailId ? [] : ['purchaseOrders'])) : view === 'hse' ? [inspections ? 'hseAssets' : 'hse'] : moduleResources[view];
  if (view === 'bookings') {
    resourceNames = summary ? ['workforceSummary'] : resourceNames.filter(name => name !== 'workforceSummary');
    if (summary) target.insertAdjacentHTML('beforeend', renderWorkforceSummaryFilters());
  }
  if (view === 'certifications') {
    if (!moduleVisible('workforce_names')) resourceNames = resourceNames.filter(name => name !== 'employees');
    // The panel is an alert, not a source of truth: offline it must not add a network read.
    if (offline || !navigator.onLine) resourceNames = resourceNames.filter(name => name !== 'certificationsExpiring');
  }
  const presenceDate = view === 'workforce_presence' ? operationalDay().date : null;
  if (presenceDate && coreCache.get(siteId)?.get('workforcePresence')?.date !== presenceDate) {
    coreCache.get(siteId)?.delete('workforcePresence');
  }
  // Not `.map(coreResource)`: map would pass the index as the custom loader.
  const resources = resourceNames.map(name => coreResource(name));
  if (presenceDate) resources[0].date = presenceDate;
  if (resources.some(entry => entry.pending)) {
    $('#main').setAttribute('aria-busy', 'true');
    target.insertAdjacentHTML('beforeend', `<p role="status">${t('loading')}</p>`); return;
  }
  // The expiring panel and the progress status badges are decorations: a failed
  // side read must never replace the list it annotates.
  const error = resources.find(entry => entry.error && !['certificationsExpiring', 'progressStatus'].includes(entry.name))?.error;
  if (error) { target.insertAdjacentHTML('beforeend', `<p role="alert">${esc(errorMessage(error))}</p>`); return; }
  const content = { logistics: () => logisticsView === 'shipments' ? renderShipments() : logisticsView === 'packages' ? renderPackages() : renderPurchaseOrders(), deviations: renderDeviations, progress: renderProgress, bookings: () => summary ? renderWorkforceSummary() : renderBookings(), workforce_presence: () => renderWorkforcePresence(presenceDate), impacts: renderImpacts, tools: renderTools, certifications: renderCertifications, hse: subjectDetail ? renderHseAssetDetail : inspections ? renderHseAssets : renderHse }[view]();
  target.insertAdjacentHTML('beforeend', `<div class="core-view">${content}${inspections ? '' : renderAuditPanel()}</div>`);
  const reconciliationPanel = $('#deviation-reconciliation');
  if (reconciliationPanel) reconciliationPanel.addEventListener('toggle', () => { reconciliationOpen = reconciliationPanel.open; });
  if (!inspections) enhanceCoreTables();
  if (deviations) {
    updateDeviationBoardScroll();
    $('#deviation-board')?.addEventListener('scroll', updateDeviationBoardScroll, { passive: true });
  }
  bindAuditPanel();
}

// Document register. S4-I2: the view is Core consultation, navigable and
// readable without the strict module (the server answers only emitted
// documents); Document Control actions need the grant (documentsControl).
// The view is online only: a document write or a revision upload is never queued.
function documentViewContext() {
  return { t, esc, language, role: role(), offline: offline || !navigator.onLine, control: documentsControl() };
}
async function loadDocuments(selected) {
  // Key by session user as well: a read that answers after logout must not
  // repopulate the cache for the next person who signs in.
  const user = session?.user?.id;
  const key = `${user ?? ''}:${selected}`;
  if (documentsLoading.has(key)) return documentsLoading.get(key);
  const loading = freshApi.listDocuments(selected)
    .then(rows => {
      if (session?.user?.id === user && siteId === selected) documentsCache.set(selected, rows);
      return rows;
    })
    .finally(() => documentsLoading.delete(key));
  documentsLoading.set(key, loading);
  return loading;
}
function renderDocuments() {
  if (view !== 'documents') return;
  const writable = documentCanWrite(role(), offline || !navigator.onLine, documentsControl());
  const actions = (writable ? button('documentsNew', 'document-new', '', 'primary') : '')
    + button('coreRefresh', 'document-reload');
  $('#main').innerHTML = heading('documents', 'documentsSub', actions);
  if (offline || !navigator.onLine) {
    $('#main').insertAdjacentHTML('beforeend', empty('coreOnlineOnly', 'coreOnlineHint'));
    return;
  }
  const selected = siteId;
  const cached = documentsCache.get(selected);
  if (!cached) {
    $('#main').setAttribute('aria-busy', 'true');
    $('#main').insertAdjacentHTML('beforeend', `<p role="status">${t('loading')}</p>`);
    void loadDocuments(selected).then(() => {
      if (selected === siteId && view === 'documents') render();
    }).catch(error => {
      if (selected !== siteId || view !== 'documents') return;
      const main = $('#main');
      main.removeAttribute('aria-busy');
      main.insertAdjacentHTML('beforeend', `<p role="alert">${esc(errorMessage(error))}</p>`);
    });
    return;
  }
  $('#main').removeAttribute('aria-busy');
  $('#main').insertAdjacentHTML('beforeend',
    `<div class="core-view">${documentListMarkup(cached, documentViewContext())}</div>`);
}
function showDocumentCreate() {
  if (!documentCanWrite(role(), offline || !navigator.onLine, documentsControl())) return toast(t('forbidden'));
  showModal(t('documentsNew'), documentCreateFormMarkup({ t, esc }));
}
async function showDocumentDetail(id) {
  showModal(t('documents'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const document = await freshApi.getDocument(id);
    if (version !== modalVersion) return;
    showModal(document.title || document.displayNumber || t('documents'),
      documentDetailMarkup(document, documentViewContext()));
  } catch (error) {
    if (version === modalVersion) showModal(t('documents'), `<p role="alert">${esc(errorMessage(error))}</p>`);
  }
}
// The bytes travel with the session cookie, exactly like the other attachment
// downloads: the URL helper names the route, it does not grant access by itself.
async function downloadDocumentRevision(id, filename) {
  if (!id) return;
  try {
    const response = await fetch(api.documentRevisionFileUrl(id), { credentials: 'include' });
    if (!response.ok) throw await attachmentDownloadFailure(response);
    const blob = await response.blob();
    download(blob, blob.type || 'application/octet-stream', filename || 'document');
  } catch (error) { toast(t(error.code === 'STORAGE_NOT_FOUND' ? 'attachmentMissing' : 'apiUnavailable')); }
}
async function submitDocumentForm(form) {
  if (!documentCanWrite(role(), offline || !navigator.onLine, documentsControl())) throw new Error('forbidden');
  const kind = form.dataset.documentForm;
  const selected = siteId;
  // The write can outlive the dialog: remember which detail asked for it, so a
  // late answer cannot reopen a closed dialog or replace another one.
  const modalStamp = modalVersion;
  const data = Object.fromEntries(new FormData(form));
  const documentId = form.dataset.document || '';
  if (kind === 'create') {
    await api.createDocument({
      siteId: selected, number: data.number, title: data.title, category: data.category, issuer: data.issuer,
    });
    documentsCache.delete(selected);
    invalidateReferenceCaches(selected);
    if (siteId !== selected) return;
    // Only the dialog that started the create may be closed: a slower answer
    // must not close a form the user opened in the meantime.
    if (modalStamp === modalVersion) closeModal();
    if (view === 'documents') render();
    toast(t('documentsCreated'));
    return;
  }
  if (kind === 'revision') {
    // A blank optional field means "inherit the document title": sending an
    // empty string would be rejected instead of triggering that inheritance.
    await api.addDocumentRevision(documentId, {
      ...(String(data.label ?? '').trim() ? { label: String(data.label).trim() } : {}),
      ...(String(data.title ?? '').trim() ? { title: String(data.title).trim() } : {}),
      ...(String(data.note ?? '').trim() ? { note: String(data.note).trim() } : {}),
    });
  } else if (kind === 'revision-upload') {
    const file = data.file;
    if (!file?.size || file.size > 10 * 1024 * 1024) throw new Error('documentsFileInvalid');
    await api.uploadDocumentRevisionFile(form.dataset.revision, file);
  } else if (kind === 'issue') {
    await api.issueDocumentRevision(form.dataset.revision, { note: data.note });
  } else if (kind === 'withdraw') {
    const reason = String(data.reason || '').trim();
    if (reason.length < 3) throw new Error('documentsReasonRequired');
    await api.withdrawDocument(documentId, { reason });
  }
  documentsCache.delete(selected);
  invalidateReferenceCaches(selected);
  if (siteId !== selected) return;
  if (view === 'documents') render();
  // Only the dialog that started the write may be replaced by its result.
  if (documentId && modalStamp === modalVersion) await showDocumentDetail(documentId);
  toast(t('actionSaved'));
}

// Correspondence register. It lives inside the strict documents module: the
// entry is visible only when that module is granted, and nothing is fetched when
// it is off. The view is online only; no transmission or attachment is queued.
function correspondenceViewContext() {
  return { t, esc, language, role: role(), offline: offline || !navigator.onLine };
}
function correspondenceCacheKey(user, selected, filters) {
  return `${user ?? ''}:${selected}:${filters.kind}:${filters.status}`;
}
function invalidateCorrespondence(selected) {
  const prefix = `${session?.user?.id ?? ''}:${selected}:`;
  for (const key of [...correspondenceCache.keys()]) if (key.startsWith(prefix)) correspondenceCache.delete(key);
}
async function loadCorrespondence(selected, filters) {
  const user = session?.user?.id;
  const key = correspondenceCacheKey(user, selected, filters);
  if (correspondenceLoading.has(key)) return correspondenceLoading.get(key);
  const loading = freshApi.listCorrespondence(selected, {
    kind: filters.kind || undefined, status: filters.status || undefined, limit: CORRESPONDENCE_LIST_LIMIT,
  })
    .then(rows => {
      if (session?.user?.id === user && siteId === selected) correspondenceCache.set(key, rows);
      return rows;
    })
    .finally(() => correspondenceLoading.delete(key));
  correspondenceLoading.set(key, loading);
  return loading;
}
function renderCorrespondence() {
  // Correspondence is Document Control (S4-I2): the raw grant gates it, not
  // the always-visible documents consultation view.
  if (view !== 'correspondence' || !documentsControl()) return;
  const writable = correspondenceCanWrite(role(), offline || !navigator.onLine);
  const actions = (writable ? button('correspondenceNew', 'correspondence-new', '', 'primary') : '')
    + button('correspondenceRefresh', 'correspondence-reload');
  $('#main').innerHTML = heading('correspondence', 'correspondenceSub', actions);
  if (offline || !navigator.onLine) {
    $('#main').insertAdjacentHTML('beforeend', empty('coreOnlineOnly', 'coreOnlineHint'));
    return;
  }
  const selected = siteId;
  const context = correspondenceViewContext();
  $('#main').insertAdjacentHTML('beforeend', `<div class="core-view">${correspondenceFiltersMarkup(correspondenceFilters, context)}
    <div id="correspondence-list"></div></div>`);
  const filters = { ...correspondenceFilters };
  const key = correspondenceCacheKey(session?.user?.id, selected, filters);
  const cached = correspondenceCache.get(key);
  const list = $('#correspondence-list');
  if (!cached) {
    $('#main').setAttribute('aria-busy', 'true');
    list.innerHTML = `<p role="status">${t('loading')}</p>`;
    void loadCorrespondence(selected, filters).then(() => {
      if (selected === siteId && view === 'correspondence') render();
    }).catch(error => {
      if (selected !== siteId || view !== 'correspondence') return;
      $('#main').removeAttribute('aria-busy');
      list.innerHTML = `<p role="alert">${esc(errorMessage(error))}</p>`;
    });
    return;
  }
  $('#main').removeAttribute('aria-busy');
  list.innerHTML = correspondenceListMarkup(cached, context);
}
function showCorrespondenceCreate() {
  if (!correspondenceCanWrite(role(), offline || !navigator.onLine)) return toast(t('forbidden'));
  showModal(t('correspondenceNew'), correspondenceCreateFormMarkup({ t, esc, language }));
}
function openCorrespondenceDetail(row, notice = '') {
  const title = row?.subject || row?.displayNumber || row?.number || t('correspondence');
  showModal(title, `${notice ? `<p class="note" role="status">${esc(notice)}</p>` : ''}`
    + correspondenceDetailMarkup(row, correspondenceViewContext()), { detail: true });
}
async function showCorrespondenceDetail(id) {
  showModal(t('correspondence'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const row = await freshApi.getCorrespondence(id);
    if (version !== modalVersion) return;
    openCorrespondenceDetail(row);
  } catch (error) {
    if (version === modalVersion) showModal(t('correspondence'), `<p role="alert">${esc(errorMessage(error))}</p>`);
  }
}
// The bytes travel with the session cookie, exactly like the document download:
// the URL helper names the route, it does not grant access by itself.
async function downloadCorrespondenceAttachment(id, attachmentId, filename) {
  if (!id || !attachmentId) return;
  try {
    const response = await fetch(api.correspondenceAttachmentUrl(id, attachmentId), { credentials: 'include' });
    if (!response.ok) throw await attachmentDownloadFailure(response);
    const blob = await response.blob();
    download(blob, blob.type || 'application/octet-stream', filename || 'attachment');
  } catch (error) { toast(t(error.code === 'STORAGE_NOT_FOUND' ? 'attachmentMissing' : 'apiUnavailable')); }
}
async function deleteCorrespondenceAttachment(id, attachmentId) {
  if (!correspondenceCanWrite(role(), offline || !navigator.onLine)) return toast(t('forbidden'));
  const selected = siteId, modalStamp = modalVersion;
  try {
    await api.deleteCorrespondenceAttachment(id, attachmentId);
    const row = await freshApi.getCorrespondence(id);
    invalidateCorrespondence(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId === selected && view === 'correspondence') render();
    if (selected === siteId && modalStamp === modalVersion) openCorrespondenceDetail(row);
    toast(t('correspondenceSaved'));
  } catch (error) { toast(errorMessage(error)); }
}
function correspondenceRevisionIds(value) {
  return String(value ?? '').split(/[\s,]+/).map(entry => entry.trim()).filter(Boolean);
}
async function submitCorrespondenceForm(form) {
  if (!correspondenceCanWrite(role(), offline || !navigator.onLine)) throw new Error('forbidden');
  const kind = form.dataset.correspondenceForm;
  const id = form.dataset.correspondence || '';
  const version = Number(form.dataset.version || 0);
  const selected = siteId;
  // The write can outlive the dialog: remember which detail asked for it, so a
  // late answer cannot reopen a closed dialog or replace another one.
  const modalStamp = modalVersion;
  const data = dateFormData(form);
  if (!data) return;
  const refresh = async row => {
    invalidateCorrespondence(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId !== selected) return;
    if (view === 'correspondence') render();
    if (modalStamp === modalVersion) openCorrespondenceDetail(row);
    toast(t('correspondenceSaved'));
  };
  try {
    if (kind === 'create') {
      const recipients = [...form.querySelectorAll('[data-correspondence-recipient]')].map(row => {
        const name = row.querySelector('[data-recipient-name]')?.value.trim() ?? '';
        const email = row.querySelector('[data-recipient-email]')?.value.trim() ?? '';
        const recipientKind = row.querySelector('[data-recipient-kind]')?.value || 'to';
        return { kind: recipientKind, name, ...(email ? { email } : {}) };
      }).filter(recipient => recipient.name);
      const revisionIds = correspondenceRevisionIds(data.documentRevisionIds);
      const created = await api.createCorrespondence({
        siteId: selected, kind: data.kind, number: data.number, subject: data.subject,
        body: String(data.body ?? '').trim() || null, direction: data.direction, counterparty: data.counterparty,
        responseRequired: Boolean(data.responseRequired), dueDate: data.dueDate || null,
        documentRevisionId: String(data.documentRevisionId ?? '').trim() || null, recipients,
      });
      // The create route ignores transmittal items, so the optional list is
      // applied with the dedicated route and the version just returned.
      let itemError = null;
      if (created?.kind === 'transmittal' && revisionIds.length) {
        try { await api.setCorrespondenceItems(created.id, { version: created.version, documentRevisionIds: revisionIds }); }
        catch (error) { itemError = error; }
      }
      invalidateCorrespondence(selected);
      if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
      if (siteId !== selected) return;
      if (modalStamp === modalVersion) closeModal();
      if (view === 'correspondence') render();
      toast(itemError ? errorMessage(itemError) : t('correspondenceCreated'));
      return;
    }
    if (kind === 'edit') {
      const row = await api.updateCorrespondence(id, {
        subject: data.subject, body: String(data.body ?? '').trim() || null,
        counterparty: data.counterparty, dueDate: data.dueDate || null,
        responseRequired: Boolean(data.responseRequired), version,
      });
      await refresh(row);
      return;
    }
    if (kind === 'transmit') {
      const row = await api.recordCorrespondenceEvent(id, {
        event: 'transmitted', version, channel: data.channel,
        effectiveAt: String(data.effectiveAt ?? '').trim() || null,
        note: String(data.note ?? '').trim() || null,
      });
      await refresh(row);
      return;
    }
    if (kind === 'answer' || kind === 'close' || kind === 'cancel') {
      const note = String(data.note ?? '').trim();
      if (kind === 'cancel' && note.length < 3) throw new Error('correspondenceCancelReasonRequired');
      const row = await api.recordCorrespondenceEvent(id, {
        event: correspondenceEventName(kind), version, note: note || null,
      });
      await refresh(row);
      return;
    }
    if (kind === 'items') {
      const revisionIds = correspondenceRevisionIds(data.documentRevisionIds);
      if (!revisionIds.length) throw new Error('correspondenceErrorItemsRequired');
      const row = await api.setCorrespondenceItems(id, { version, documentRevisionIds: revisionIds });
      await refresh(row);
      return;
    }
    if (kind === 'attachment') {
      const file = data.file;
      if (!file?.size || file.size > 10 * 1024 * 1024) throw new Error('correspondenceAttachmentInvalid');
      await api.uploadCorrespondenceAttachment(id, file);
      const row = await freshApi.getCorrespondence(id);
      await refresh(row);
    }
  } catch (error) {
    // A stale version is not retried blindly: reload the detail and say so.
    if (error.code === 'CORRESPONDENCE_CONFLICT' && id) {
      const row = await freshApi.getCorrespondence(id).catch(() => null);
      if (row) {
        invalidateCorrespondence(selected);
        if (siteId === selected && view === 'correspondence') render();
        if (selected === siteId && modalStamp === modalVersion) {
          openCorrespondenceDetail(row, t('correspondenceConflictReloaded'));
        }
        return;
      }
    }
    throw error;
  }
}

// Quality register (NCR). It lives inside the strict quality module: the entry is
// visible only when that module is granted, and nothing is fetched when it is off.
// The view is online only; no response, verification or attachment is queued.
function qualityViewContext(extra = {}) {
  const ctx = {
    t, esc, language, role: role(), userId: session?.user?.id,
    offline: offline || !navigator.onLine, ...extra,
  };
  return {
    ...ctx,
    places: Array.isArray(ctx.places) ? ctx.places : [],
    assets: Array.isArray(ctx.assets) ? ctx.assets : [],
    documents: Array.isArray(ctx.documents) ? ctx.documents : [],
    members: Array.isArray(ctx.members) ? ctx.members : [],
  };
}
function qualityCacheKey(user, selected, filters) {
  return `${user ?? ''}:${selected}:${filters.status}:${filters.severity}`;
}
// Reference lists are read through the same client APIs as the menus: the
// editor/admin member list comes from the owner matrix or the assignable route,
// and every read fails closed to an empty list so detail markup shows its
// neutral unavailable label instead of an identifier.
async function loadReferenceMembers(selected) {
  const owned = state.memberAccess?.[selected]?.members;
  if (Array.isArray(owned)) return owned;
  if (!['owner', 'editor', 'verifier', 'demo_user'].includes(role())) return [];
  return freshApi.listAssignable(selected).catch(() => []);
}
async function loadQualityReferences(selected, { force = false } = {}) {
  const user = session?.user?.id;
  const key = `${user ?? ''}:${selected}`;
  const cache = typeof qualityReferenceCache !== 'undefined' ? qualityReferenceCache : null;
  const loadingCache = typeof qualityReferenceLoading !== 'undefined' ? qualityReferenceLoading : null;
  if (cache && !force && cache.has(key)) return cache.get(key);
  if (loadingCache?.has(key)) return loadingCache.get(key);
  const documentsVisible = documentsControl(selected);
  const loading = Promise.all([
    freshApi.listPlaces(selected, { includeArchived: true }).catch(() => []),
    freshApi.listAssets(selected, { includeArchived: true }).catch(() => []),
    documentsVisible ? freshApi.listDocuments(selected).catch(() => []) : Promise.resolve([]),
    loadReferenceMembers(selected),
  ]).then(([places, assets, documents, members]) => {
    const references = { places, assets, documents, members };
    if (cache && session?.user?.id === user && siteId === selected) cache.set(key, references);
    return references;
  }).finally(() => loadingCache?.delete(key));
  loadingCache?.set(key, loading);
  return loading;
}
function invalidateReferenceCache(cache, selected) {
  if (!cache) return;
  for (const key of [...cache.keys()]) if (key.endsWith(`:${selected}`)) cache.delete(key);
}
function invalidateReferenceCaches(selected) {
  if (typeof qualityReferenceCache !== 'undefined') invalidateReferenceCache(qualityReferenceCache, selected);
  if (typeof wirReferenceCache !== 'undefined') invalidateReferenceCache(wirReferenceCache, selected);
  if (typeof itpReferenceCache !== 'undefined') invalidateReferenceCache(itpReferenceCache, selected);
  if (typeof punchReferenceCache !== 'undefined') invalidateReferenceCache(punchReferenceCache, selected);
}
function invalidateTodayQualityCache(selected) {
  const cache = coreCache.get(selected);
  if (!cache) return;
  for (const name of ['wirs', 'itp', 'quality']) cache.delete(name);
}
function invalidateQuality(selected) {
  const prefix = `${session?.user?.id ?? ''}:${selected}:`;
  for (const key of [...qualityCache.keys()]) if (key.startsWith(prefix)) qualityCache.delete(key);
  invalidateTodayQualityCache(selected);
  invalidateReferenceCaches(selected);
  // The WIR inspection links one of these NCRs: a new or changed record must not
  // be offered from a stale reference list.
  wirNcrCache.delete(selected);
}
async function loadQuality(selected, filters) {
  const user = session?.user?.id;
  const key = qualityCacheKey(user, selected, filters);
  if (qualityLoading.has(key)) return qualityLoading.get(key);
  const loading = freshApi.listQualityNcrs(selected, {
    status: filters.status || undefined, severity: filters.severity || undefined,
    limit: QUALITY_NCR_LIST_LIMIT,
  })
    .then(rows => {
      if (session?.user?.id === user && siteId === selected) qualityCache.set(key, rows);
      return rows;
    })
    .finally(() => qualityLoading.delete(key));
  qualityLoading.set(key, loading);
  return loading;
}
function renderQuality() {
  if (view !== 'quality' || !moduleVisible('quality')) return;
  const writable = qualityCanWrite(role(), offline || !navigator.onLine);
  const actions = (writable ? button('qualityNew', 'quality-new', '', 'primary') : '')
    + button('qualityRefresh', 'quality-reload');
  $('#main').innerHTML = heading('quality', 'qualitySub', actions);
  if (offline || !navigator.onLine) {
    $('#main').insertAdjacentHTML('beforeend', empty('coreOnlineOnly', 'coreOnlineHint'));
    return;
  }
  const selected = siteId;
  const context = qualityViewContext();
  $('#main').insertAdjacentHTML('beforeend', `<div class="core-view">${qualityNcrFiltersMarkup(qualityFilters, context)}
    <div id="quality-list"></div></div>`);
  const filters = { ...qualityFilters };
  const key = qualityCacheKey(session?.user?.id, selected, filters);
  const cached = qualityCache.get(key);
  const list = $('#quality-list');
  if (!cached) {
    $('#main').setAttribute('aria-busy', 'true');
    list.innerHTML = `<p role="status">${t('loading')}</p>`;
    void loadQuality(selected, filters).then(() => {
      if (selected === siteId && view === 'quality') render();
    }).catch(error => {
      if (selected !== siteId || view !== 'quality') return;
      $('#main').removeAttribute('aria-busy');
      list.innerHTML = `<p role="alert">${esc(errorMessage(error))}</p>`;
    });
    return;
  }
  $('#main').removeAttribute('aria-busy');
  list.innerHTML = qualityNcrListMarkup(cached, context);
}
// The responsible company comes from the registry list when that module is
// granted; otherwise the create form asks for the name as free text.
async function qualityCompanies(selected) {
  if (!moduleVisible('registry')) return [];
  return freshApi.listRegistry(selected, 'companies', { limit: 50 }).catch(() => []);
}
async function showQualityCreate() {
  if (!qualityCanWrite(role(), offline || !navigator.onLine)) return toast(t('forbidden'));
  const selected = siteId;
  showModal(t('qualityNew'), `<p role="status">${t('loading')}</p>`);
  const stamp = modalVersion;
  const companies = await qualityCompanies(selected);
  if (stamp !== modalVersion || selected !== siteId) return;
  showModal(t('qualityNew'), qualityNcrCreateFormMarkup({ ...qualityViewContext(), companies }));
}
async function openQualityDetail(row, notice = '') {
  const title = row?.displayNumber || row?.title || t('quality');
  const selected = row?.siteId ?? siteId;
  const stamp = modalVersion;
  const references = await loadQualityReferences(selected).catch(() => ({}));
  if (stamp !== modalVersion) return;
  showModal(title, `${notice ? `<p class="note" role="status">${esc(notice)}</p>` : ''}`
    + qualityNcrDetailMarkup(row, qualityViewContext(references)), { detail: true });
}
async function showQualityNcrDetail(id) {
  showModal(t('quality'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const row = await freshApi.getQualityNcr(id);
    if (version !== modalVersion) return;
    openQualityDetail(row);
  } catch (error) {
    if (version === modalVersion) showModal(t('quality'), `<p role="alert">${esc(errorMessage(error))}</p>`);
  }
}
// The bytes travel with the session cookie, exactly like the other evidence
// downloads: the URL helper names the route, it does not grant access by itself.
async function downloadQualityAttachment(id, attachmentId, filename) {
  if (!id || !attachmentId) return;
  try {
    const response = await fetch(api.qualityNcrAttachmentUrl(id, attachmentId), { credentials: 'include' });
    if (!response.ok) throw await attachmentDownloadFailure(response);
    const blob = await response.blob();
    download(blob, blob.type || 'application/octet-stream', filename || 'attachment');
  } catch (error) { toast(t(error.code === 'STORAGE_NOT_FOUND' ? 'attachmentMissing' : 'apiUnavailable')); }
}
async function deleteQualityAttachment(id, attachmentId) {
  if (!qualityCanWrite(role(), offline || !navigator.onLine)) return toast(t('forbidden'));
  const selected = siteId, modalStamp = modalVersion;
  try {
    await api.deleteQualityNcrAttachment(id, attachmentId);
    const row = await freshApi.getQualityNcr(id);
    invalidateQuality(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId === selected && view === 'quality') render();
    if (selected === siteId && modalStamp === modalVersion) openQualityDetail(row);
    toast(t('qualitySaved'));
  } catch (error) { toast(errorMessage(error)); }
}
async function submitQualityForm(form) {
  const kind = form.dataset.qualityForm;
  // Accepting, rejecting and verifying are verification acts: the server decides
  // whether the role holds the capability, and a denial is translated.
  const verificationAct = ['accept', 'reject', 'verify'].includes(kind);
  if (verificationAct
    ? !qualityCanVerify(role(), offline || !navigator.onLine)
    : !qualityCanWrite(role(), offline || !navigator.onLine)) throw new Error('forbidden');
  const id = form.dataset.ncr || '';
  const version = Number(form.dataset.version || 0);
  const selected = siteId;
  // The write can outlive the dialog: remember which detail asked for it, so a
  // late answer cannot reopen a closed dialog or replace another one.
  const modalStamp = modalVersion;
  const data = Object.fromEntries(new FormData(form));
  const refresh = async row => {
    invalidateQuality(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId !== selected) return;
    if (view === 'quality') render();
    if (modalStamp === modalVersion) openQualityDetail(row);
    toast(t('qualitySaved'));
  };
  try {
    if (kind === 'create') {
      const companyId = String(data.responsibleCompanyId ?? '').trim();
      const companyName = String(data.responsibleCompanyName ?? '').trim();
      // A registry selection and a free-text name are alternatives, not a pair.
      if (!companyId && !companyName) throw new Error('qualityCompanyRequired');
      await api.createQualityNcr({
        siteId: selected, title: data.title, description: data.description,
        severity: data.severity, source: data.source,
        responsibleCompanyId: companyId || null, responsibleCompanyName: companyName || null,
        placeId: String(data.placeId ?? '').trim() || null,
        assetId: String(data.assetId ?? '').trim() || null,
        documentRevisionId: String(data.documentRevisionId ?? '').trim() || null,
        externalReference: String(data.externalReference ?? '').trim() || null,
      });
      invalidateQuality(selected);
      if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
      if (siteId !== selected) return;
      if (modalStamp === modalVersion) closeModal();
      if (view === 'quality') render();
      toast(t('qualityCreated'));
      return;
    }
    if (kind === 'edit') {
      // The registry reference survives an edit that does not touch the company:
      // it is cleared only when the user replaces the name with free text.
      const typedCompany = String(data.responsibleCompanyName ?? '').trim();
      const unchangedCompany = typedCompany === String(form.dataset.companyName ?? '').trim();
      const row = await api.updateQualityNcr(id, {
        title: data.title, description: data.description, severity: data.severity, source: data.source,
        // An unchanged company is omitted entirely: resending the id would
        // overwrite the historical name snapshot after a rename or fail after
        // the company is archived.
        ...(unchangedCompany ? {} : {
          responsibleCompanyId: null, responsibleCompanyName: data.responsibleCompanyName,
        }),
        externalReference: String(data.externalReference ?? '').trim() || null, version,
      });
      await refresh(row);
      return;
    }
    if (kind === 'issue') {
      await refresh(await api.recordQualityNcrEvent(id, { event: 'issued', version }));
      return;
    }
    if (kind === 'respond') {
      const disposition = String(data.disposition ?? '');
      const note = String(data.note ?? '').trim();
      const technicalAuthorizationRef = String(data.technicalAuthorizationRef ?? '').trim();
      if (!note) throw new Error('qualityResponseNoteRequired');
      if (disposition === 'use_as_is' && !technicalAuthorizationRef) throw new Error('qualityTechnicalRequired');
      await refresh(await api.recordQualityNcrEvent(id, {
        event: 'response_recorded', version, disposition, note,
        technicalAuthorizationRef: technicalAuthorizationRef || null,
      }));
      return;
    }
    if (kind === 'accept') {
      await refresh(await api.recordQualityNcrEvent(id, {
        event: 'response_accepted', version, note: String(data.note ?? '').trim() || null,
      }));
      return;
    }
    if (kind === 'reject') {
      const note = String(data.note ?? '').trim();
      if (note.length < 3) throw new Error('qualityResponseNoteRequired');
      await refresh(await api.recordQualityNcrEvent(id, { event: 'response_rejected', version, note }));
      return;
    }
    if (kind === 'verify') {
      const resolutionEvidenceNote = String(data.resolutionEvidenceNote ?? '').trim();
      if (resolutionEvidenceNote.length < 3) throw new Error('qualityEvidenceNoteRequired');
      await refresh(await api.recordQualityNcrEvent(id, {
        event: 'resolution_verified', version, resolutionEvidenceNote,
      }));
      return;
    }
    if (kind === 'close') {
      await refresh(await api.recordQualityNcrEvent(id, {
        event: 'closed', version, note: String(data.note ?? '').trim() || null,
      }));
      return;
    }
    if (kind === 'cancel') {
      const note = String(data.note ?? '').trim();
      if (note.length < 3) throw new Error('qualityCancelReasonRequired');
      await refresh(await api.recordQualityNcrEvent(id, { event: 'cancelled', version, note }));
      return;
    }
    if (kind === 'attachment') {
      const file = data.file;
      if (!file?.size || file.size > 10 * 1024 * 1024) throw new Error('qualityAttachmentInvalid');
      await api.uploadQualityNcrAttachment(id, file);
      await refresh(await freshApi.getQualityNcr(id));
    }
  } catch (error) {
    // A version that is no longer current reloads the detail and says so: the
    // write is never retried blindly against the same version.
    if (error.status === 409 && id) {
      const row = await freshApi.getQualityNcr(id).catch(() => null);
      if (row) {
        invalidateQuality(selected);
        if (siteId === selected && view === 'quality') render();
        if (selected === siteId && modalStamp === modalVersion) {
          openQualityDetail(row, error.code === 'QUALITY_NCR_CONFLICT'
            ? t('qualityConflictReloaded') : errorMessage(error));
        }
        return;
      }
    }
    throw error;
  }
}

// Work inspection requests (WIR). Same strict quality module as the NCR
// register and the same online-only rule: the request, the inspection and the
// closure are server acts, nothing is queued locally and no write is guessed.
function wirViewContext(extra = {}) {
  const ctx = {
    t, esc, language, role: role(), userId: session?.user?.id,
    offline: offline || !navigator.onLine, ...extra,
  };
  return {
    ...ctx,
    places: Array.isArray(ctx.places) ? ctx.places : [],
    assets: Array.isArray(ctx.assets) ? ctx.assets : [],
    documents: Array.isArray(ctx.documents) ? ctx.documents : [],
    members: Array.isArray(ctx.members) ? ctx.members : [],
    ncrs: Array.isArray(ctx.ncrs) ? ctx.ncrs : [],
    wirs: Array.isArray(ctx.wirs) ? ctx.wirs : [],
    itpPoints: Array.isArray(ctx.itpPoints) ? ctx.itpPoints : [],
    // The detail names the site progress item held by the linked ITP point: the
    // loader reads that single item and leaves the list empty when the member
    // cannot see the progress module.
    progressItems: Array.isArray(ctx.progressItems) ? ctx.progressItems : [],
  };
}
function wirCacheKey(user, selected, filters) {
  return `${user ?? ''}:${selected}:${filters.status}:${filters.placeId}`;
}
function invalidateWirs(selected) {
  const prefix = `${session?.user?.id ?? ''}:${selected}:`;
  for (const key of [...wirCache.keys()]) if (key.startsWith(prefix)) wirCache.delete(key);
  invalidateTodayQualityCache(selected);
  // Places and NCR references can change outside this view (Places screen,
  // NCR register), so a WIR refresh must not reuse a stale reference list.
  wirPlacesCache.delete(selected);
  wirNcrCache.delete(selected);
  invalidateReferenceCaches(selected);
}
async function loadWirPlaces(selected, { force = false } = {}) {
  if (!force && wirPlacesCache.has(selected)) return wirPlacesCache.get(selected);
  const rows = await freshApi.listPlaces(selected, { includeArchived: false }).catch(() => []);
  wirPlacesCache.set(selected, rows);
  return rows;
}
// The linked nonconformance is chosen among this site's NCR: the list route is
// the same bounded register the NCR view reads.
async function loadWirNcrs(selected, { force = false } = {}) {
  if (!force && wirNcrCache.has(selected)) return wirNcrCache.get(selected);
  const rows = await freshApi.listQualityNcrs(selected, { limit: QUALITY_NCR_LIST_LIMIT }).catch(() => []);
  wirNcrCache.set(selected, rows);
  return rows;
}
async function loadWirReferences(selected, row = null, { force = false } = {}) {
  const user = session?.user?.id;
  const key = `${user ?? ''}:${selected}`;
  const cache = typeof wirReferenceCache !== 'undefined' ? wirReferenceCache : null;
  const loadingCache = typeof wirReferenceLoading !== 'undefined' ? wirReferenceLoading : null;
  let references;
  if (cache && !force && cache.has(key)) references = cache.get(key);
  else if (loadingCache?.has(key)) references = await loadingCache.get(key);
  else {
    const documentsVisible = documentsControl(selected);
    const loading = Promise.all([
      freshApi.listPlaces(selected, { includeArchived: true }).catch(() => []),
      freshApi.listAssets(selected, { includeArchived: true }).catch(() => []),
      documentsVisible ? freshApi.listDocuments(selected).catch(() => []) : Promise.resolve([]),
      loadReferenceMembers(selected),
      loadWirNcrs(selected, { force }),
      freshApi.listQualityWirs(selected, { limit: QUALITY_WIR_LIST_LIMIT }).catch(() => []),
      freshApi.listQualityItpPoints(selected, { limit: QUALITY_ITP_LIST_LIMIT }).catch(() => []),
    ]).then(([places, assets, documents, members, ncrs, wirs, itpPoints]) => {
      const refs = { places, assets, documents, members, ncrs, wirs, itpPoints };
      if (cache && session?.user?.id === user && siteId === selected) cache.set(key, refs);
      return refs;
    }).finally(() => loadingCache?.delete(key));
    loadingCache?.set(key, loading);
    references = await loading;
  }
  if (row) {
    const wirs = [...references.wirs];
    const ncrs = [...references.ncrs];
    const itpPoints = [...references.itpPoints];
    const progressItems = [...(references.progressItems ?? [])];
    let changed = false;
    const supersedes = row.supersedesWirId ?? row.supersedes_wir_id;
    if (supersedes && !wirs.some(item => item?.id === supersedes)) {
      const previous = await freshApi.getQualityWir(supersedes).catch(() => null);
      if (previous) { wirs.push(previous); changed = true; }
    }
    const linkedNcr = row.qualityNcrId ?? row.quality_ncr_id;
    if (linkedNcr && !ncrs.some(item => item?.id === linkedNcr)) {
      const linked = await freshApi.getQualityNcr(linkedNcr).catch(() => null);
      if (linked) { ncrs.push(linked); changed = true; }
    }
    const linkedItp = row.itpPointId ?? row.itp_point_id;
    if (linkedItp && !itpPoints.some(item => item?.id === linkedItp)) {
      const point = await freshApi.getQualityItpPoint(linkedItp).catch(() => null);
      if (point) { itpPoints.push(point); changed = true; }
    }
    // The site progress item hangs off the linked point: the context carries no
    // item list, so the single item is read the way the ITP detail reads it, and
    // only for a member who can see the progress module. A missing item or a
    // denied module leaves the detail on the ITP point alone, without an error.
    const linkedPoint = linkedItp ? itpPoints.find(item => item?.id === linkedItp) : null;
    const linkedItem = linkedPoint?.siteProgressItemId ?? linkedPoint?.site_progress_item_id;
    if (linkedItem && moduleVisible('progress', selected)
      && !progressItems.some(item => item?.id === linkedItem)) {
      const item = await freshApi.getProgress(linkedItem).catch(() => null);
      if (item) { progressItems.push(item); changed = true; }
    }
    if (changed) {
      references = { ...references, wirs, ncrs, itpPoints, progressItems };
      if (cache && session?.user?.id === user && siteId === selected) cache.set(key, references);
    }
  }
  return references;
}
async function loadWirs(selected, filters) {
  const user = session?.user?.id;
  const key = wirCacheKey(user, selected, filters);
  if (wirLoading.has(key)) return wirLoading.get(key);
  const loading = Promise.all([
    freshApi.listQualityWirs(selected, {
      status: filters.status || undefined, placeId: filters.placeId || undefined,
      limit: QUALITY_WIR_LIST_LIMIT,
    }),
    loadWirPlaces(selected),
  ]).then(([rows]) => {
    if (session?.user?.id === user && siteId === selected) wirCache.set(key, rows);
    return rows;
  }).finally(() => wirLoading.delete(key));
  wirLoading.set(key, loading);
  return loading;
}
function renderWirs() {
  if (view !== 'wirs' || !moduleVisible('wirs')) return;
  const writable = wirCanWrite(role(), offline || !navigator.onLine);
  const actions = (writable ? button('wirsNew', 'wir-new', '', 'primary') : '')
    + button('wirsRefresh', 'wir-reload');
  $('#main').innerHTML = heading('wirs', 'wirsSub', actions);
  if (offline || !navigator.onLine) {
    $('#main').insertAdjacentHTML('beforeend', empty('coreOnlineOnly', 'coreOnlineHint'));
    return;
  }
  const selected = siteId;
  const context = wirViewContext();
  const places = wirPlacesCache.get(selected) || [];
  $('#main').insertAdjacentHTML('beforeend', `<div class="core-view">${wirFiltersMarkup(wirFilters, { ...context, places })}
    <div id="wir-list"></div></div>`);
  const filters = { ...wirFilters };
  const key = wirCacheKey(session?.user?.id, selected, filters);
  const cached = wirCache.get(key);
  const list = $('#wir-list');
  if (!cached) {
    $('#main').setAttribute('aria-busy', 'true');
    list.innerHTML = `<p role="status">${t('loading')}</p>`;
    void loadWirs(selected, filters).then(() => {
      if (selected === siteId && view === 'wirs') render();
    }).catch(error => {
      if (selected !== siteId || view !== 'wirs') return;
      $('#main').removeAttribute('aria-busy');
      list.innerHTML = `<p role="alert">${esc(errorMessage(error))}</p>`;
    });
    return;
  }
  $('#main').removeAttribute('aria-busy');
  list.innerHTML = wirListMarkup(cached, { ...context, places: wirPlacesCache.get(selected) || [] });
}
async function showWirCreate(prefill = null) {
  if (!wirCanWrite(role(), offline || !navigator.onLine)) return toast(t('forbidden'));
  const selected = siteId;
  const pointId = String(prefill?.itpPointId ?? '').trim() || null;
  showModal(t('wirsNew'), `<p role="status">${t('loading')}</p>`);
  const stamp = modalVersion;
  try {
    const [places, listedPoints, linkedPoint] = await Promise.all([
      loadWirPlaces(selected, { force: true }),
      freshApi.listQualityItpPoints(selected, { limit: QUALITY_ITP_LIST_LIMIT }).catch(() => []),
      pointId ? freshApi.getQualityItpPoint(pointId) : Promise.resolve(null),
    ]);
    if (stamp !== modalVersion || selected !== siteId) return;
    const itpPoints = linkedPoint && !listedPoints.some(item => item?.id === linkedPoint.id)
      ? [linkedPoint, ...listedPoints] : listedPoints;
    const formPrefill = pointId ? {
      itpPointId: pointId,
      title: prefill?.title ?? linkedPoint?.title ?? '',
      description: prefill?.description ?? linkedPoint?.acceptanceCriteria ?? '',
      placeId: prefill?.placeId ?? linkedPoint?.placeId ?? '',
      documentRevisionId: prefill?.documentRevisionId ?? linkedPoint?.documentRevisionId ?? '',
      assetId: prefill?.assetId ?? '',
    } : {};
    showModal(t('wirsNew'), wirCreateFormMarkup({
      ...wirViewContext(), places, itpPoints, prefill: formPrefill,
    }));
  } catch (error) {
    if (stamp === modalVersion && selected === siteId) {
      showModal(t('wirsNew'), `<p role="alert">${esc(errorMessage(error))}</p>`);
    }
  }
}
async function openWirDetail(row, notice = '') {
  const title = row?.displayNumber || row?.title || t('wirs');
  const selected = row?.siteId ?? siteId;
  const stamp = modalVersion;
  // A refresh drops the reference caches; the inspection form still needs the
  // site's NCR list, so reload it before rebuilding the dialog.
  if (row?.status === 'requested' && !wirNcrCache.has(selected)) await loadWirNcrs(selected);
  const references = await loadWirReferences(selected, row);
  if (stamp !== modalVersion) return;
  showModal(title, `${notice ? `<p class="note" role="status">${esc(notice)}</p>` : ''}`
    + wirDetailMarkup(row, wirViewContext(references)), { detail: true });
}
async function showWirDetail(id) {
  showModal(t('wirs'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const row = await freshApi.getQualityWir(id);
    const selected = row?.siteId ?? siteId;
    const references = await loadWirReferences(selected, row);
    if (version !== modalVersion) return;
    showModal(row?.displayNumber || row?.title || t('wirs'), wirDetailMarkup(row, wirViewContext(references)), { detail: true });
  } catch (error) {
    if (version === modalVersion) showModal(t('wirs'), `<p role="alert">${esc(errorMessage(error))}</p>`);
  }
}
// The bytes travel with the session cookie, exactly like the other evidence
// downloads: the URL helper names the route, it does not grant access by itself.
async function downloadWirAttachment(id, attachmentId, filename) {
  if (!id || !attachmentId) return;
  try {
    const response = await fetch(api.qualityWirAttachmentUrl(id, attachmentId), { credentials: 'include' });
    if (!response.ok) throw await attachmentDownloadFailure(response);
    const blob = await response.blob();
    download(blob, blob.type || 'application/octet-stream', filename || 'attachment');
  } catch (error) { toast(t(error.code === 'STORAGE_NOT_FOUND' ? 'attachmentMissing' : 'apiUnavailable')); }
}
async function deleteWirAttachment(id, attachmentId) {
  if (!wirCanWrite(role(), offline || !navigator.onLine)) return toast(t('forbidden'));
  const selected = siteId, modalStamp = modalVersion;
  try {
    await api.deleteQualityWirAttachment(id, attachmentId);
    const row = await freshApi.getQualityWir(id);
    invalidateWirs(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId === selected && view === 'wirs') render();
    if (selected === siteId && modalStamp === modalVersion) openWirDetail(row);
    toast(t('wirsSaved'));
  } catch (error) { toast(errorMessage(error)); }
}
async function submitWirForm(form) {
  const kind = form.dataset.wirForm;
  // The inspection is a verification act decided by the server's S1 verify
  // capability; requesting, cancelling and closing stay owner/editor acts.
  if (kind === 'inspect'
    ? !wirCanVerify(role(), offline || !navigator.onLine)
    : !wirCanWrite(role(), offline || !navigator.onLine)) throw new Error('forbidden');
  const id = form.dataset.wir || '';
  const version = Number(form.dataset.version || 0);
  const selected = siteId;
  // The write can outlive the dialog: remember which detail asked for it.
  const modalStamp = modalVersion;
  const data = Object.fromEntries(new FormData(form));
  const itpSource = kind === 'create' ? String(form.dataset.itpPoint ?? '').trim() : '';
  const refresh = async row => {
    invalidateWirs(selected);
    invalidateItps(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId !== selected) return;
    if (view === 'wirs') render();
    if (modalStamp === modalVersion) openWirDetail(row);
    toast(t('wirsSaved'));
  };
  try {
    if (kind === 'create') {
      const placeId = String(data.placeId ?? '').trim();
      if (!placeId) throw new Error('wirPlaceRequired');
      await api.createQualityWir({
        siteId: selected, title: data.title, description: data.description, placeId,
        assetId: String(data.assetId ?? '').trim() || null,
        documentRevisionId: String(data.documentRevisionId ?? '').trim() || null,
        itpPointId: String(data.itpPointId ?? '').trim() || null,
        itpPointCode: String(data.itpPointCode ?? '').trim() || null,
        externalReference: String(data.externalReference ?? '').trim() || null,
        supersedesWirId: String(data.supersedesWirId ?? '').trim() || null,
      });
      invalidateWirs(selected);
      invalidateItps(selected);
      if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
      if (siteId !== selected) return;
      const sameModal = modalStamp === modalVersion;
      if (sameModal) closeModal();
      if (view === 'wirs') render();
      toast(t('wirsCreated'));
      if (itpSource && sameModal && siteId === selected) await showItpDetail(itpSource);
      return;
    }
    if (kind === 'inspect') {
      const outcome = String(data.outcome ?? '');
      const note = String(data.note ?? '').trim();
      if (outcome !== 'passed' && outcome !== 'failed') throw new Error('wirOutcomeRequired');
      if (!note) throw new Error('wirInspectionNoteRequired');
      // A failure is a reason, not a label: the server asks for three characters.
      if (outcome === 'failed' && note.length < 3) throw new Error('wirFailureNoteRequired');
      const qualityNcrId = outcome === 'failed' ? String(data.qualityNcrId ?? '').trim() : '';
      await refresh(await api.recordQualityWirEvent(id, {
        event: 'inspected', version, outcome, note,
        ...(qualityNcrId ? { qualityNcrId } : {}),
      }));
      return;
    }
    if (kind === 'close') {
      await refresh(await api.recordQualityWirEvent(id, { event: 'closed', version }));
      return;
    }
    if (kind === 'cancel') {
      const note = String(data.note ?? '').trim();
      if (note.length < 3) throw new Error('wirCancelReasonRequired');
      await refresh(await api.recordQualityWirEvent(id, { event: 'cancelled', version, note }));
      return;
    }
    if (kind === 'attachment') {
      const files = [...form.querySelectorAll('input[type=file]')].flatMap(input => [...(input.files ?? [])]);
      if (!files.length) throw new Error('wirAttachmentInvalid');
      // Validate the whole selection before sending anything: a local rejection
      // must not leave earlier files already persisted but invisible.
      for (const file of files) {
        if (!file.size || file.size > 10 * 1024 * 1024) throw new Error('wirAttachmentInvalid');
      }
      let uploaded = 0;
      try {
        for (const file of files) {
          await api.uploadQualityWirAttachment(id, file);
          uploaded += 1;
        }
      } catch (error) {
        if (uploaded > 0) {
          // The earlier files are already stored. Make them visible and clear
          // the input so the operator does not send the same files again.
          form.querySelectorAll('input[type=file]').forEach(input => { input.value = ''; });
          const row = await freshApi.getQualityWir(id).catch(() => null);
          if (row) {
            invalidateWirs(selected);
            if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
            if (siteId === selected && view === 'wirs') render();
            if (selected === siteId && modalStamp === modalVersion) {
              openWirDetail(row, t('wirAttachmentPartial'));
              return;
            }
          }
        }
        throw error;
      }
      await refresh(await freshApi.getQualityWir(id));
    }
  } catch (error) {
    // A version that is no longer current reloads the detail and says so: the
    // write is never retried blindly against the same version. A self-inspection
    // arrives here as a 409 and is translated, not hidden.
    if (error.status === 409 && id) {
      const row = await freshApi.getQualityWir(id).catch(() => null);
      if (row) {
        invalidateWirs(selected);
        if (siteId === selected && view === 'wirs') render();
        if (selected === siteId && modalStamp === modalVersion) {
          openWirDetail(row, error.code === 'QUALITY_WIR_CONFLICT'
            ? t('wirsConflictReloaded') : errorMessage(error));
        }
        return;
      }
    }
    throw error;
  }
}

// Punch list register. Like ITP it is online-only and reuses the strict
// quality grant; no create, transition, note or edit is queued offline.
function punchViewContext(extra = {}) {
  const ctx = {
    t, esc, language, role: role(), userId: session?.user?.id,
    offline: offline || !navigator.onLine, ...extra,
  };
  return {
    ...ctx,
    members: Array.isArray(ctx.members) ? ctx.members : [],
    places: Array.isArray(ctx.places) ? ctx.places : [],
    assets: Array.isArray(ctx.assets) ? ctx.assets : [],
    teams: Array.isArray(ctx.teams) ? ctx.teams : [],
    companies: Array.isArray(ctx.companies) ? ctx.companies : [],
    filters: ctx.filters || punchFilters,
    registryVisible: ctx.registryVisible === undefined ? moduleVisible('registry') : Boolean(ctx.registryVisible),
  };
}
function punchCacheKey(user, selected, filters) {
  return `${user ?? ''}:${selected}:${filters.status}:${filters.severity}:${filters.area}`;
}
function invalidatePunch(selected) {
  punchEpoch++;
  const prefix = `${session?.user?.id ?? ''}:${selected}:`;
  for (const key of [...punchCache.keys()]) if (key.startsWith(prefix)) punchCache.delete(key);
  punchReferenceCache.delete(`${session?.user?.id ?? ''}:${selected}`);
  invalidateReferenceCaches(selected);
}
async function ensurePunchResponsible(references, selected, row) {
  if (!references || !row) return references;
  const teamId = row.responsibleTeamId ?? row.responsible_team_id;
  const companyId = row.responsibleCompanyId ?? row.responsible_company_id;
  let teams = references.teams;
  let companies = references.companies;
  let changed = false;
  if (teamId && !teams.some(team => team?.id === teamId)) {
    const fetched = references.registryVisible
      ? await freshApi.getRegistry(selected, 'teams', teamId).catch(() => null) : null;
    teams = [...teams, fetched ?? { id: teamId, name: '' }];
    changed = true;
  }
  if (companyId && !companies.some(company => company?.id === companyId)) {
    const fetched = references.registryVisible
      ? await freshApi.getRegistry(selected, 'companies', companyId).catch(() => null) : null;
    companies = [...companies, fetched ?? { id: companyId, name: '' }];
    changed = true;
  }
  return changed ? { ...references, teams, companies } : references;
}
async function loadPunchReferences(selected, row = null, { force = false } = {}) {
  const user = session?.user?.id;
  const key = `${user ?? ''}:${selected}`;
  let references;
  if (!force && punchReferenceCache.has(key)) references = punchReferenceCache.get(key);
  else if (!force && punchReferenceLoading.has(key)) references = await punchReferenceLoading.get(key);
  else {
    const epoch = punchEpoch;
    const registryVisible = moduleVisible('registry');
    const listAllRegistry = collection => loadPages(page =>
      freshApi.listRegistry(selected, collection, { limit: 200, ...page }));
    const loading = Promise.all([
      freshApi.listPlaces(selected, { includeArchived: true }).catch(() => []),
      freshApi.listAssets(selected, { includeArchived: true }).catch(() => []),
      loadReferenceMembers(selected),
      registryVisible ? listAllRegistry('teams').catch(() => []) : Promise.resolve([]),
      registryVisible ? listAllRegistry('companies').catch(() => []) : Promise.resolve([]),
    ]).then(([places, assets, members, teams, companies]) => {
      const result = { places, assets, members, teams, companies, registryVisible };
      if (epoch === punchEpoch && session?.user?.id === user && siteId === selected) {
        punchReferenceCache.set(key, result);
      }
      return result;
    }).finally(() => punchReferenceLoading.delete(key));
    punchReferenceLoading.set(key, loading);
    references = await loading;
  }
  return await ensurePunchResponsible(references, selected, row);
}
async function loadPunchList(selected, filters) {
  const user = session?.user?.id;
  const key = punchCacheKey(user, selected, filters);
  const epoch = punchEpoch;
  const loadingKey = `${epoch}:${key}`;
  if (punchLoading.has(loadingKey)) return punchLoading.get(loadingKey);
  const area = String(filters.area ?? '');
  const placeId = area.startsWith('place:') ? area.slice(6) : undefined;
  const assetId = area.startsWith('asset:') ? area.slice(6) : undefined;
  const loading = freshApi.listPunchItems(selected, {
    status: filters.status || undefined, severity: filters.severity || undefined,
    placeId: placeId || undefined, assetId: assetId || undefined, limit: PUNCH_LIST_LIMIT,
  }).then(rows => {
    if (epoch === punchEpoch && session?.user?.id === user && siteId === selected) punchCache.set(key, rows);
    return rows;
  }).finally(() => {
    if (punchLoading.get(loadingKey) === loading) punchLoading.delete(loadingKey);
  });
  punchLoading.set(loadingKey, loading);
  return loading;
}
function renderPunch() {
  if (view !== 'punch' || !moduleVisible('punch')) return;
  const writable = punchCanWrite(role(), offline || !navigator.onLine);
  const actions = (writable ? button('punchNew', 'punch-new', '', 'primary') : '')
    + button('punchRefresh', 'punch-reload');
  $('#main').innerHTML = heading('punch', 'punchSub', actions);
  if (offline || !navigator.onLine) {
    $('#main').insertAdjacentHTML('beforeend', empty('coreOnlineOnly', 'coreOnlineHint'));
    return;
  }
  const selected = siteId;
  const referenceKey = `${session?.user?.id ?? ''}:${selected}`;
  const references = punchReferenceCache.get(referenceKey);
  const context = punchViewContext(references || {});
  $('#main').insertAdjacentHTML('beforeend', `<div class="core-view">${punchFiltersMarkup(punchFilters, context)}
    <div id="punch-list"></div></div>`);
  const filters = { ...punchFilters };
  const key = punchCacheKey(session?.user?.id, selected, filters);
  const cached = punchCache.get(key);
  const list = $('#punch-list');
  if (!references) {
    void loadPunchReferences(selected).then(() => {
      if (selected === siteId && view === 'punch') render();
    }).catch(() => {});
  }
  if (!cached) {
    $('#main').setAttribute('aria-busy', 'true');
    list.innerHTML = `<p role="status">${t('loading')}</p>`;
    const requestEpoch = punchEpoch;
    void loadPunchList(selected, filters).then(() => {
      if (requestEpoch === punchEpoch && selected === siteId && view === 'punch') render();
    }).catch(error => {
      if (requestEpoch !== punchEpoch || selected !== siteId || view !== 'punch') return;
      $('#main').removeAttribute('aria-busy');
      list.innerHTML = `<p role="alert">${esc(punchErrorMessage(error, t))}</p>`;
    });
    return;
  }
  $('#main').removeAttribute('aria-busy');
  const refs = punchReferenceCache.get(referenceKey) || {};
  list.innerHTML = punchListMarkup(cached, { ...context, filters, ...refs });
}
async function showPunchCreate(prefill = null) {
  if (!punchCanWrite(role(), offline || !navigator.onLine)) return toast(t('forbidden'));
  const selected = siteId;
  showModal(t('punchNew'), `<p role="status">${t('loading')}</p>`);
  const stamp = modalVersion;
  const references = await loadPunchReferences(selected, null, { force: true });
  if (stamp !== modalVersion || selected !== siteId) return;
  const active = {
    ...references,
    places: references.places.filter(place => !(place.archived_at || place.archivedAt)),
    assets: references.assets.filter(asset => !(asset.archived_at || asset.archivedAt)),
  };
  const prefillContext = prefill && typeof prefill === 'object'
    ? { prefill, kind: prefill.kind, ref: prefill.ref } : {};
  showModal(t('punchNew'), punchCreateFormMarkup({ ...punchViewContext(active), ...active, ...prefillContext }));
}
async function openPunchDetail(row, notice = '', { error = false } = {}) {
  if (!row) return;
  const rawTitle = String(row.title || t('punch'));
  const title = rawTitle.length > 80 ? `${rawTitle.slice(0, 77)}…` : rawTitle;
  const selected = row.siteId ?? siteId;
  const stamp = modalVersion;
  const references = await loadPunchReferences(selected, row);
  if (stamp !== modalVersion) return;
  const noticeMarkup = notice
    ? `<div class="${error ? 'form-error' : 'note'}" role="${error ? 'alert' : 'status'}"${error ? ' tabindex="-1"' : ''}>${esc(notice)}</div>`
    : '';
  showModal(title, `${noticeMarkup}${punchDetailMarkup(row, { ...punchViewContext(references), ...references })}`, { detail: true });
}
async function showPunchDetail(id) {
  showModal(t('punch'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const row = await freshApi.getPunchItem(id);
    const selected = row?.siteId ?? siteId;
    const references = await loadPunchReferences(selected, row);
    if (version !== modalVersion) return;
    const rawTitle = String(row?.title || t('punch'));
    showModal(rawTitle.length > 80 ? `${rawTitle.slice(0, 77)}…` : rawTitle,
      punchDetailMarkup(row, { ...punchViewContext(references), ...references }), { detail: true });
  } catch (error) {
    if (version === modalVersion) {
      showModal(t('punch'), `<p role="alert">${esc(punchErrorMessage(error, t))}</p>`);
    }
  }
}
async function submitPunchForm(form) {
  const kind = form.dataset.punchForm;
  const selected = siteId;
  const modalStamp = modalVersion;
  const offlineNow = offline || !navigator.onLine;
  const data = Object.fromEntries(new FormData(form));
  const refresh = async row => {
    invalidatePunch(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId !== selected) return;
    if (view === 'punch') render();
    if (modalStamp === modalVersion) await openPunchDetail(row);
    toast(t('punchSaved'));
  };
  if (kind === 'create') {
    if (!punchCanWrite(role(), offlineNow)) throw new Error('forbidden');
    const title = String(data.title ?? '').trim();
    const description = String(data.description ?? '').trim();
    const severity = String(data.severity ?? '').trim();
    if (!title || !description || !['blocking', 'major', 'minor'].includes(severity)) throw new Error('invalidData');
    const areaKind = String(data.areaKind ?? '').trim();
    const placeId = areaKind === 'place' ? String(data.placeId ?? '').trim() : '';
    const assetId = areaKind === 'asset' ? String(data.assetId ?? '').trim() : '';
    if ((placeId && assetId) || (!placeId && !assetId)) throw new Error('invalidData');
    const responsibleKind = String(data.responsibleKind ?? '').trim();
    const fallbackResponsible = String(data.responsibleId ?? '').trim();
    const teamId = responsibleKind === 'team'
      ? (String(data.responsibleTeamId ?? '').trim() || fallbackResponsible) : '';
    const companyId = responsibleKind === 'company'
      ? (String(data.responsibleCompanyId ?? '').trim() || fallbackResponsible) : '';
    if (!['team', 'company'].includes(responsibleKind)
      || (teamId && companyId) || (!teamId && !companyId)) throw new Error('invalidData');
    const row = await freshApi.createPunchItem({
      siteId: selected, title, description, severity,
      ...(placeId ? { placeId } : { assetId }),
      ...(teamId ? { responsibleTeamId: teamId } : { responsibleCompanyId: companyId }),
    });
    const wasPunchView = view === 'punch';
    const wasAreasView = view === 'areas';
    const reopen = wasPunchView && modalStamp === modalVersion;
    invalidatePunch(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId !== selected) return row;
    if (modalStamp === modalVersion) closeModal();
    if (wasPunchView || wasAreasView) render();
    if (reopen) await openPunchDetail(row);
    toast(t('punchCreated'));
    return row;
  }
  if (kind === 'edit') {
    if (!punchCanWrite(role(), offlineNow)) throw new Error('forbidden');
    const id = form.dataset.punch || '';
    const version = Number(data.version ?? form.dataset.version ?? 0);
    const title = String(data.title ?? '').trim();
    const description = String(data.description ?? '').trim();
    const severity = String(data.severity ?? '').trim();
    if (!title || !description || !['blocking', 'major', 'minor'].includes(severity)) throw new Error('invalidData');
    const responsibleKind = String(data.responsibleKind ?? '').trim();
    const fallbackResponsible = String(data.responsibleId ?? '').trim();
    const teamId = responsibleKind === 'team'
      ? (String(data.responsibleTeamId ?? '').trim() || fallbackResponsible) : null;
    const companyId = responsibleKind === 'company'
      ? (String(data.responsibleCompanyId ?? '').trim() || fallbackResponsible) : null;
    if (!['team', 'company'].includes(responsibleKind)
      || (!teamId && !companyId) || (teamId && companyId)) throw new Error('invalidData');
    try {
      // Omit unchanged responsible fields: the server preserves an assignment
      // whose registry record was archived after creation instead of revalidating it.
      const payload = punchEditPayload(
        { responsibleTeamId: form.dataset.punchTeam || null,
          responsibleCompanyId: form.dataset.punchCompany || null },
        { version, title, description, severity,
          responsibleTeamId: teamId || null, responsibleCompanyId: companyId || null });
      const row = await freshApi.updatePunchItem(id, payload);
      await refresh(row);
      return row;
    } catch (error) {
      if (error.status === 409 && id
        && ['PUNCH_ITEM_CONFLICT', 'PUNCH_ITEM_TRANSITION', 'PUNCH_ITEM_LOCKED'].includes(error.code)) {
        const row = await freshApi.getPunchItem(id).catch(() => null);
        if (row) {
          invalidatePunch(selected);
          if (siteId === selected && view === 'punch') render();
          if (selected === siteId && modalStamp === modalVersion) {
            if (error.code === 'PUNCH_ITEM_CONFLICT') await openPunchDetail(row, t('punchConflictReloaded'));
            else await openPunchDetail(row, punchErrorMessage(error, t), { error: true });
          }
          return null;
        }
      }
      if (error.status === 404 && error.code === 'PUNCH_ITEM_NOT_FOUND') {
        invalidatePunch(selected);
        if (siteId === selected && view === 'punch') render();
        if (modalStamp === modalVersion) closeModal();
      }
      throw error;
    }
  }
  if (kind !== 'event') return;
  const event = String(data.event ?? '');
  const id = form.dataset.punch || '';
  const version = Number(form.dataset.version || 0);
  const writerEvent = event === 'started' || event === 'resolved';
  if (writerEvent ? !punchCanWrite(role(), offlineNow) : !punchCanVerify(role(), offlineNow)) {
    throw new Error('forbidden');
  }
  const noteRequired = ['resolved', 'rejected', 'verification_failed'].includes(event);
  const note = String(data.note ?? '').trim();
  if (noteRequired && note.length < 3) throw new Error('punchReasonRequired');
  if (!['started', 'resolved', 'verified', 'verification_failed', 'closed', 'rejected'].includes(event)) {
    throw new Error('invalidData');
  }
  try {
    const row = await freshApi.recordPunchItemEvent(id, {
      event, version, ...(note ? { note } : {}),
    });
    await refresh(row);
    return row;
  } catch (error) {
    // A stale read is reloaded with an explicit notice and never retried against
    // the old version. Other 409 reasons stay visible in the form.
    if (error.status === 409 && id
      && ['PUNCH_ITEM_CONFLICT', 'PUNCH_ITEM_TRANSITION'].includes(error.code)) {
      const row = await freshApi.getPunchItem(id).catch(() => null);
      if (row) {
        invalidatePunch(selected);
        if (siteId === selected && view === 'punch') render();
        if (selected === siteId && modalStamp === modalVersion) {
          if (error.code === 'PUNCH_ITEM_CONFLICT') {
            await openPunchDetail(row, t('punchConflictReloaded'));
          } else {
            await openPunchDetail(row, punchErrorMessage(error, t, { verifyFamily: true }), { error: true });
          }
        }
        return null;
      }
    }
    if (error.status === 404 && error.code === 'PUNCH_ITEM_NOT_FOUND') {
      invalidatePunch(selected);
      if (siteId === selected && view === 'punch') render();
      if (modalStamp === modalVersion) closeModal();
    }
    throw error;
  }
}

// Inspection and test plan (ITP) register. Like WIR/NCR it is online-only and
// reuses the strict quality grant; no create, transition or note is queued.
function itpViewContext(extra = {}) {
  const ctx = {
    t, esc, language, role: role(), userId: session?.user?.id,
    offline: offline || !navigator.onLine, ...extra,
  };
  return {
    ...ctx,
    members: Array.isArray(ctx.members) ? ctx.members : [],
    places: Array.isArray(ctx.places) ? ctx.places : [],
    documents: Array.isArray(ctx.documents) ? ctx.documents : [],
    progressItems: Array.isArray(ctx.progressItems) ? ctx.progressItems : [],
    filters: ctx.filters || itpFilters,
    wirCreate: ctx.wirCreate === undefined ? moduleVisible('wirs') : Boolean(ctx.wirCreate),
  };
}
function itpCacheKey(user, selected, filters) {
  return `${user ?? ''}:${selected}:${filters.status}:${filters.type}`;
}
function invalidateItps(selected) {
  const prefix = `${session?.user?.id ?? ''}:${selected}:`;
  for (const key of [...itpCache.keys()]) if (key.startsWith(prefix)) itpCache.delete(key);
  invalidateTodayQualityCache(selected);
  itpReferenceCache.delete(`${session?.user?.id ?? ''}:${selected}`);
  invalidateReferenceCaches(selected);
}
async function loadItpReferences(selected, row = null, { force = false } = {}) {
  const user = session?.user?.id;
  const key = `${user ?? ''}:${selected}`;
  if (!force && itpReferenceCache.has(key)) return itpReferenceCache.get(key);
  if (!force && itpReferenceLoading.has(key)) return itpReferenceLoading.get(key);
  const progressSelectable = moduleVisible('progress');
  const documentsVisible = documentsControl(selected);
  const loading = Promise.all([
    freshApi.listPlaces(selected, { includeArchived: true }).catch(() => []),
    documentsVisible ? freshApi.listDocuments(selected).catch(() => []) : Promise.resolve([]),
    loadReferenceMembers(selected),
    progressSelectable ? loadPages(page => freshApi.listProgress({ siteId: selected, ...page })).catch(() => []) : Promise.resolve([]),
  ]).then(async ([places, documents, members, progressItems]) => {
    const items = [...progressItems];
    const linked = row?.siteProgressItemId ?? row?.site_progress_item_id;
    if (progressSelectable && linked && !items.some(item => item?.id === linked)) {
      const item = await freshApi.getProgress(linked).catch(() => null);
      if (item) items.push(item);
    }
    const references = { places, documents, members, progressItems: items, progressSelectable };
    if (session?.user?.id === user && siteId === selected) itpReferenceCache.set(key, references);
    return references;
  }).finally(() => itpReferenceLoading.delete(key));
  itpReferenceLoading.set(key, loading);
  return loading;
}
async function loadItpPoints(selected, filters) {
  const user = session?.user?.id;
  const key = itpCacheKey(user, selected, filters);
  if (itpLoading.has(key)) return itpLoading.get(key);
  const loading = freshApi.listQualityItpPoints(selected, {
    status: filters.status || undefined, type: filters.type || undefined, limit: QUALITY_ITP_LIST_LIMIT,
  }).then(rows => {
    if (session?.user?.id === user && siteId === selected) itpCache.set(key, rows);
    return rows;
  }).finally(() => itpLoading.delete(key));
  itpLoading.set(key, loading);
  return loading;
}
// ---------------------------------------------------------------------------
// Lookahead: the view lists the commitments of the selected week and of the
// lookahead window (3-6 weeks, default 4), plus the PPC of each week. Slice B
// adds the proposal/take/outcome/publish actions; F-12b adds the constraints of
// the commitment in its detail. Every mutation stays online and carries a
// per-form Idempotency-Key.
// ---------------------------------------------------------------------------

function lookaheadViewContext(extra = {}) {
  const ctx = {
    t, esc, language, role: role(), userId: session?.user?.id,
    // Instants are rendered in the calendar of the site, never in the zone of
    // the browser: the view formats them with this zone.
    offline: offline || !navigator.onLine, timeZone: timeZoneForSite(currentSite()), ...extra,
  };
  return {
    ...ctx,
    members: Array.isArray(ctx.members) ? ctx.members : [],
    tasks: Array.isArray(ctx.tasks) ? ctx.tasks : [],
  };
}

function lookaheadCurrentWeek() {
  // The current week is the Monday of the operational day of the site
  // calendar, never the browser time zone.
  return weekStart(operationalDay().date);
}

function lookaheadOffsetBounds() {
  // The selection walks back through past weeks (to review consolidated PPC)
  // and forward through the lookahead window.
  return { min: -LOOKAHEAD_PAST_WEEKS, max: lookaheadCount };
}

function lookaheadSelectedWeek() {
  const { min, max } = lookaheadOffsetBounds();
  const offset = Math.min(max, Math.max(min, lookaheadOffset));
  return addDays(lookaheadCurrentWeek(), 7 * offset);
}

function lookaheadFutureWeeks() {
  // The lookahead strip always lists the future weeks after the current one,
  // whatever past or future week is selected in the list below it.
  const current = lookaheadCurrentWeek();
  const weeks = [];
  for (let index = 1; index <= lookaheadCount; index += 1) weeks.push(addDays(current, 7 * index));
  return weeks;
}

function lookaheadCacheKey(user, selected, week) {
  return `${user ?? ''}:${selected}:${week}`;
}

function invalidateLookahead(selected) {
  lookaheadEpoch += 1;
  const prefix = `${session?.user?.id ?? ''}:${selected}:`;
  for (const key of [...weeklyCache.keys()]) if (key.startsWith(prefix)) weeklyCache.delete(key);
  for (const key of [...lookaheadDetailCache.keys()]) if (key.startsWith(prefix)) lookaheadDetailCache.delete(key);
  const memberPrefix = `${session?.user?.id ?? ''}:${selected}`;
  for (const key of [...lookaheadMembersCache.keys()]) if (key === memberPrefix) lookaheadMembersCache.delete(key);
}

async function loadLookaheadWeekData(selected, week) {
  // A failed list read must propagate to the renderer: never turn it into an
  // empty list and never cache a partial or failed read.
  const rows = await freshApi.listCommitments(selected, { week_start: week, limit: WEEKLY_LIST_LIMIT });
  let ppc = null;
  let outcomesOpen = false;
  try {
    ppc = await freshApi.getWeekPpc(selected, week);
  } catch (error) {
    if (error?.code !== 'WEEK_OUTCOMES_OPEN') throw error;
    // The week is over with open outcomes: keep the fresh list, mark the
    // condition and never re-issue the PPC read automatically.
    ppc = null;
    outcomesOpen = true;
  }
  return { week, rows, ppc, outcomesOpen };
}

function lookaheadWeekEntry(week, data) {
  return {
    week,
    count: Array.isArray(data?.rows) ? data.rows.length : 0,
    ppc: data?.ppc ? normalizeWeekPpc(data.ppc) : normalizeWeekPpc(null),
  };
}

function showLookaheadDetail(id) {
  lookaheadDetailId = id;
  lookaheadDetailNotice = '';
  invalidateLookahead(siteId);
  render();
}

async function loadLookaheadDetail(id) {
  const key = lookaheadCacheKey(session?.user?.id, siteId, id);
  const cached = lookaheadDetailCache.get(key);
  if (cached) return cached;
  // A response started before an invalidation must never overwrite the new state.
  const epoch = lookaheadEpoch;
  const commitment = await freshApi.getCommitment(siteId, id);
  const normalized = normalizeCommitment(commitment);
  if (epoch === lookaheadEpoch) lookaheadDetailCache.set(key, normalized);
  return normalized;
}

async function loadLookaheadMembers(selected) {
  const user = session?.user?.id;
  const key = `${user ?? ''}:${selected}`;
  if (lookaheadMembersCache.has(key)) return lookaheadMembersCache.get(key);
  // Confirmations may be attributed to any site member, viewers included;
  // the take form keeps its own non-viewer filter on this reference list.
  const loading = typeof freshApi.listAssignable === 'function'
    ? freshApi.listAssignable(selected, 'confirmer').catch(() => [])
    : Promise.resolve([]);
  const rows = await loading;
  if (session?.user?.id === user && siteId === selected) lookaheadMembersCache.set(key, rows);
  return rows;
}

function weeklyIdempotencyKey(form) {
  // A key is generated once per form instance and kept across retries, so a
  // double submit replays the same mutation instead of duplicating it.
  if (!form.dataset.idempotencyKey) {
    form.dataset.idempotencyKey = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID() : `weekly-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }
  return form.dataset.idempotencyKey;
}

function weeklyNoteRequired(code) {
  return WEEKLY_NOTE_REQUIRED_REASONS.includes(String(code || ''));
}

function weeklyActionLabelKey(action) {
  return action === 'take' ? 'weeklyActionTake'
    : action === 'mantenuto' ? 'weeklyActionMantenuto'
      : action === 'mancato' ? 'weeklyActionMancato' : 'weeklyActionAnnullato';
}

// The reference fields of the constraint form follow the chosen kind: only the
// records that kind may name stay selectable, the identifier is required when
// the constraint names a record, the label when the kind has no record at all.
// The server applies the same rules to the request.
function syncWeeklyConstraintFields(form) {
  const refKindSelect = form.elements?.ref_kind;
  const state = weeklyConstraintFieldState(String(form.elements?.kind?.value ?? ''), String(refKindSelect?.value ?? ''));
  if (refKindSelect) {
    for (const option of refKindSelect.options ?? []) {
      option.disabled = option.value !== '' && !state.refKinds.includes(option.value);
    }
    if (refKindSelect.value !== state.refKind) refKindSelect.value = state.refKind;
  }
  for (const field of form.querySelectorAll?.('[data-constraint-ref]') ?? []) field.hidden = !state.showsRef;
  if (form.elements?.ref_id) form.elements.ref_id.required = state.refIdRequired;
  if (form.elements?.label) form.elements.label.required = state.labelRequired;
}

// Removing a constraint is an explicit act on the commitment in the detail:
// the button only exists on a constraint that the week did not freeze, and a
// refusal means the detail in the page is stale (the week froze it meanwhile,
// or it is already gone), so it is read again before saying why.
async function removeLookaheadConstraint(commitmentId, constraintId) {
  if (offline || !navigator.onLine) return toast(t('coreOnlineOnly'));
  if (!weeklyCanPropose(role(), false) || !moduleVisible('lookahead')) return toast(t('forbidden'));
  const selected = siteId;
  try {
    await freshApi.removeCommitmentConstraint(selected, commitmentId, constraintId);
    lookaheadDetailNotice = '';
    invalidateLookahead(selected);
    if (siteId !== selected) return;
    if (view === 'lookahead') render();
    toast(t('weeklyConstraintRemoved'));
  } catch (error) {
    if (error?.status === 404 || error?.status === 409) {
      invalidateLookahead(selected);
      if (siteId === selected && view === 'lookahead') render();
    }
    toast(weeklyConstraintErrorMessage(error, t));
  }
}

async function showLookaheadCreate() {
  if (offline || !navigator.onLine) return toast(t('coreOnlineOnly'));
  if (!weeklyCanPropose(role(), false) || !moduleVisible('lookahead')) return toast(t('forbidden'));
  const selected = siteId;
  showModal(t('weeklyNew'), `<p role="status">${t('loading')}</p>`);
  const stamp = modalVersion;
  try {
    const tasks = await freshApi.listTasks({ siteId: selected });
    if (stamp !== modalVersion || selected !== siteId) return;
    showModal(t('weeklyNew'), weeklyCreateFormMarkup(lookaheadViewContext({
      tasks: Array.isArray(tasks) ? tasks : [],
    })), { detail: true });
  } catch (error) {
    if (stamp === modalVersion) {
      showModal(t('weeklyNew'), `<p role="alert">${esc(weeklyErrorMessage(error, t))}</p>`);
    }
  }
}

async function openLookaheadAction(id, action) {
  if (offline || !navigator.onLine) return toast(t('coreOnlineOnly'));
  if (!moduleVisible('lookahead')) return toast(t('forbidden'));
  const selected = siteId;
  showModal(t(weeklyActionLabelKey(action)), `<p role="status">${t('loading')}</p>`);
  const stamp = modalVersion;
  try {
    const [detail, members] = await Promise.all([
      loadLookaheadDetail(id),
      loadLookaheadMembers(selected),
    ]);
    if (stamp !== modalVersion || selected !== siteId) return;
    const row = normalizeCommitment(detail);
    const allowed = weeklyActions(row, {
      role: role(), userId: session?.user?.id, offline: offline || !navigator.onLine,
    });
    if (!allowed.includes(action)) return toast(t('forbidden'));
    const ctx = lookaheadViewContext({ members });
    if (action === 'take') {
      showModal(t('weeklyActionTake'), weeklyTakeFormMarkup(row, ctx), { detail: true });
    } else {
      showModal(t(weeklyActionLabelKey(action)), weeklyOutcomeFormMarkup(row, action, ctx), { detail: true });
    }
  } catch (error) {
    if (stamp === modalVersion) {
      showModal(t('lookahead'), `<p role="alert">${esc(weeklyErrorMessage(error, t))}</p>`);
    }
  }
}

async function publishLookaheadWeek() {
  if (offline || !navigator.onLine) return toast(t('coreOnlineOnly'));
  if (!moduleVisible('lookahead') || !weeklyCanPublish(role(), false)) return toast(t('forbidden'));
  if (lookaheadPublishing) return;
  const selected = siteId;
  const week = lookaheadSelectedWeek();
  const user = session?.user?.id;
  const keyId = `${user ?? ''}:${selected}:${week}`;
  if (!lookaheadPublishKey || lookaheadPublishKey.id !== keyId) {
    lookaheadPublishKey = {
      id: keyId,
      key: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID() : `weekly-publish-${Date.now()}`,
    };
  }
  lookaheadPublishing = true;
  try {
    await freshApi.publishWeek(selected, week, lookaheadPublishKey.key);
    lookaheadPublishKey = null;
    lookaheadDetailNotice = '';
    invalidateLookahead(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId !== selected) return;
    if (view === 'lookahead') render();
    toast(t('weeklyPublished'));
  } catch (error) {
    if (error?.code === 'WEEK_ALREADY_PUBLISHED') {
      lookaheadPublishKey = null;
      invalidateLookahead(selected);
      if (siteId === selected && view === 'lookahead') render();
      toast(weeklyErrorMessage(error, t));
    } else {
      toast(weeklyErrorMessage(error, t));
    }
  } finally {
    lookaheadPublishing = false;
  }
}

async function reloadLookaheadDetailAfterConflict(id, selected) {
  // A conflict is never retried automatically: clear the caches, reload the
  // fresh detail from the server and show the explicit notice.
  lookaheadDetailId = id;
  lookaheadDetailNotice = t('weeklyConflictReloaded');
  invalidateLookahead(selected);
  if (siteId !== selected) return null;
  lookaheadDetailCache.delete(lookaheadCacheKey(session?.user?.id, selected, id));
  if (view === 'lookahead') render();
  return null;
}

async function submitWeeklyForm(form) {
  const kind = form.dataset.weeklyForm;
  const selected = siteId;
  const modalStamp = modalVersion;
  const offlineNow = offline || !navigator.onLine;
  const data = Object.fromEntries(new FormData(form));
  const id = form.dataset.commitment || '';
  if (offlineNow) throw new Error('coreOnlineOnly');
  const key = weeklyIdempotencyKey(form);
  const finish = async row => {
    lookaheadDetailNotice = '';
    invalidateLookahead(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId !== selected) return row;
    // The constraint form lives in the detail, not in a dialog: nothing to close.
    if (kind !== 'constraint' && modalStamp === modalVersion) closeModal();
    if (view === 'lookahead') render();
    toast(t(kind === 'create' ? 'weeklyCreated' : kind === 'constraint' ? 'weeklyConstraintAdded' : 'weeklySaved'));
    return row;
  };
  const reloadOnConflict = async error => {
    if (error?.status === 409 && error?.code === 'COMMITMENT_CONFLICT' && id) {
      if (modalStamp === modalVersion) closeModal();
      await reloadLookaheadDetailAfterConflict(id, selected);
      return true;
    }
    return false;
  };
  if (kind === 'create') {
    if (!weeklyCanPropose(role(), offlineNow) || !moduleVisible('lookahead')) throw new Error('forbidden');
    const input = {
      taskId: String(data.task_id ?? '').trim(),
      result: String(data.result ?? '').trim(),
      criterion: String(data.criterion ?? '').trim(),
    };
    const promisedDay = String(data.promised_day ?? '').trim();
    if (promisedDay) input.promisedDay = promisedDay;
    // The selected lookahead week is the planning horizon of the request: the
    // server checks the promised day against that week, not the current one.
    input.weekStart = lookaheadSelectedWeek();
    const responsibleKind = String(data.responsible_kind ?? '').trim();
    const responsibleName = String(data.responsible_name ?? '').trim();
    if (responsibleKind || responsibleName) {
      if (!responsibleKind || !responsibleName) throw new Error('invalidData');
      input.responsibleKind = responsibleKind;
      input.responsibleName = responsibleName;
    }
    if (!input.taskId || !input.result || !input.criterion) throw new Error('invalidData');
    const row = await freshApi.createCommitment(selected, input, key);
    await finish(row);
    return row;
  }
  if (kind === 'constraint') {
    if (!weeklyCanPropose(role(), offlineNow) || !moduleVisible('lookahead')) throw new Error('forbidden');
    // Only what the chosen kind asks for travels: a reference as a pair, the
    // label and the note when they are written. The server validates the rest.
    const input = weeklyConstraintInput(data);
    if (!input || !id) throw new Error('invalidData');
    const row = await freshApi.addCommitmentConstraint(selected, id, input, key);
    await finish(row);
    return row;
  }
  if (kind === 'take') {
    const input = {
      promisedDay: String(data.promised_day ?? '').trim(),
      confirmationForm: String(data.confirmation_form ?? '').trim(),
    };
    // The selected lookahead week is the planning horizon of the taking too:
    // the server checks the promised day against that week, exactly as it does
    // for the proposal.
    input.weekStart = lookaheadSelectedWeek();
    const takenById = String(data.taken_by_id ?? '').trim();
    if (takenById) input.takenById = takenById;
    const result = String(data.result ?? '').trim();
    const criterion = String(data.criterion ?? '').trim();
    if (result) input.result = result;
    if (criterion) input.criterion = criterion;
    const responsibleKind = String(data.responsible_kind ?? '').trim();
    const responsibleName = String(data.responsible_name ?? '').trim();
    if (responsibleKind || responsibleName) {
      if (!responsibleKind || !responsibleName) throw new Error('invalidData');
      input.responsibleKind = responsibleKind;
      input.responsibleName = responsibleName;
    }
    if (!input.promisedDay || !input.confirmationForm) throw new Error('invalidData');
    try {
      const row = await freshApi.takeCommitment(selected, id, input, key);
      await finish(row);
      return row;
    } catch (error) {
      if (await reloadOnConflict(error)) return null;
      throw error;
    }
  }
  if (kind !== 'outcome') return;
  const outcome = String(data.outcome ?? form.dataset.outcome ?? '').trim();
  const input = { outcome };
  if (outcome === 'mantenuto') {
    if (!weeklyCanVerify(role(), offlineNow)) throw new Error('forbidden');
    input.confirmedById = String(data.confirmed_by_id ?? '').trim();
    input.confirmedAt = weeklyInstantIso(data.confirmed_at);
    input.confirmationSource = String(data.confirmation_source ?? '').trim();
    const fixedForm = String(data.confirmation_form ?? form.dataset.confirmationForm ?? '').trim();
    if (fixedForm) input.confirmationForm = fixedForm;
    if (!input.confirmedById || !input.confirmedAt || !input.confirmationSource) throw new Error('invalidData');
  } else if (outcome === 'mancato' || outcome === 'annullato') {
    if (outcome === 'mancato' && !weeklyCanVerify(role(), offlineNow)) throw new Error('forbidden');
    input.reasonCode = String(data.reason_code ?? '').trim();
    const note = String(data.reason_note ?? '').trim();
    if (note) input.reasonNote = note;
    if (!input.reasonCode) throw new Error('invalidData');
    if (weeklyNoteRequired(input.reasonCode) && !note) throw new Error('weeklyReasonNoteRequired');
  } else {
    throw new Error('invalidData');
  }
  try {
    const row = await freshApi.closeCommitment(selected, id, input, key);
    await finish(row);
    return row;
  } catch (error) {
    if (await reloadOnConflict(error)) return null;
    throw error;
  }
}

function renderLookahead() {
  if (view !== 'lookahead' || !moduleVisible('lookahead')) return;
  // The detail is a sub-view: the explicit back action returns to the list and
  // always clears the selection, so a later site or session reset never asks
  // for the old commitment id.
  const back = lookaheadDetailId ? button('lookaheadBack', 'lookahead-back') : '';
  const onlineNow = !(offline || !navigator.onLine);
  const selected = siteId;
  const currentWeek = lookaheadSelectedWeek();
  const cachedWeek = weeklyCache.get(lookaheadCacheKey(session?.user?.id, selected, currentWeek));
  const weekPublished = Boolean(cachedWeek?.ppc
    && (normalizeWeekPpc(cachedWeek.ppc).published || normalizeWeekPpc(cachedWeek.ppc).snapshot_id));
  const createAction = !lookaheadDetailId && weeklyCanPropose(role(), !onlineNow)
    ? button('weeklyNew', 'lookahead-new', '', 'primary') : '';
  const publishAction = !lookaheadDetailId && weeklyCanPublish(role(), !onlineNow) && !weekPublished
    ? button('weeklyPublish', 'lookahead-publish') : '';
  const actions = back + button('lookaheadReload', 'lookahead-reload') + createAction + publishAction;
  $('#main').innerHTML = heading('lookahead', 'lookaheadSub', actions);
  if (offline || !navigator.onLine) {
    $('#main').insertAdjacentHTML('beforeend', empty('coreOnlineOnly', 'coreOnlineHint'));
    return;
  }
  const context = lookaheadViewContext();
  const epoch = lookaheadEpoch;
  const bounds = lookaheadOffsetBounds();
  const futureWeeks = lookaheadFutureWeeks();
  const navArgs = {
    current: { week: currentWeek },
    previous: lookaheadOffset > bounds.min,
    next: lookaheadOffset < bounds.max,
    ctx: context,
  };
  $('#main').insertAdjacentHTML('beforeend', `<div class="core-view">
    ${weeklyWeekNavMarkup(navArgs)}
    <div id="lookahead-strip"></div>
    <div id="lookahead-current"></div>
  </div>`);
  if (lookaheadDetailId) {
    void (async () => {
      try {
        const canAct = Boolean(role()) && role() !== 'viewer';
        const [detail, members] = await Promise.all([
          loadLookaheadDetail(lookaheadDetailId),
          canAct ? loadLookaheadMembers(selected) : Promise.resolve([]),
        ]);
        if (epoch !== lookaheadEpoch) return;
        if (selected === siteId && view === 'lookahead') {
          $('#main').innerHTML = heading('lookahead', 'lookaheadSub', actions);
          if (lookaheadDetailNotice) {
            $('#main').insertAdjacentHTML('beforeend',
              `<p class="form-error weekly-detail-notice" role="alert" tabindex="-1">${esc(lookaheadDetailNotice)}</p>`);
          }
          $('#main').insertAdjacentHTML('beforeend', weeklyDetailMarkup(detail, { ...context, members }));
        }
      } catch (error) {
        if (epoch !== lookaheadEpoch) return;
        if (selected === siteId && view === 'lookahead') {
          $('#main').insertAdjacentHTML('beforeend', `<p role="alert">${esc(weeklyErrorMessage(error, t))}</p>`);
        }
      }
    })();
    return;
  }
  const strip = $('#lookahead-strip');
  const currentList = $('#lookahead-current');
  // The lookahead strip: future weeks only, one card each with count and PPC.
  void (async () => {
    const entries = [];
    let failure = null;
    for (const week of futureWeeks) {
      let data = weeklyCache.get(lookaheadCacheKey(session?.user?.id, selected, week));
      if (!data) {
        try {
          data = await loadLookaheadWeekData(selected, week);
          if (epoch !== lookaheadEpoch) return;
          if (session?.user?.id && siteId === selected) {
            weeklyCache.set(lookaheadCacheKey(session?.user?.id, selected, week), data);
          }
        } catch (error) { failure = error; break; }
      }
      entries.push(lookaheadWeekEntry(week, data));
    }
    if (epoch !== lookaheadEpoch || selected !== siteId || view !== 'lookahead') return;
    if (failure) {
      strip.innerHTML = `<p role="alert">${esc(weeklyErrorMessage(failure, t))}</p>`;
      return;
    }
    strip.innerHTML = weeklyLookaheadMarkup(entries, context);
  })();
  // The selected week list (past, current or future).
  void (async () => {
    let data = weeklyCache.get(lookaheadCacheKey(session?.user?.id, selected, currentWeek));
    if (!data) {
      try {
        data = await loadLookaheadWeekData(selected, currentWeek);
        if (epoch !== lookaheadEpoch) return;
        if (session?.user?.id && siteId === selected) {
          weeklyCache.set(lookaheadCacheKey(session?.user?.id, selected, currentWeek), data);
        }
      } catch (error) {
        if (epoch !== lookaheadEpoch || selected !== siteId || view !== 'lookahead') return;
        currentList.innerHTML = `<p role="alert">${esc(weeklyErrorMessage(error, t))}</p>`;
        return;
      }
    }
    if (epoch !== lookaheadEpoch || selected !== siteId || view !== 'lookahead') return;
    if (data?.ppc && !weekPublished
      && (normalizeWeekPpc(data.ppc).published || normalizeWeekPpc(data.ppc).snapshot_id)) {
      render();
      return;
    }
    const rows = data?.rows || [];
    if (data?.outcomesOpen) {
      currentList.innerHTML = `<p class="form-error weekly-outcomes-open" role="alert">${esc(t('weeklyErrorWeekOutcomesOpen'))}</p>`;
      const taken = rows.filter(row => normalizeCommitment(row)?.status === 'preso');
      if (taken.length) {
        currentList.insertAdjacentHTML('beforeend',
          `<h3>${esc(t('weeklyOpenTaken'))}</h3>${weeklyListMarkup(taken, context)}`);
      }
      currentList.insertAdjacentHTML('beforeend', weeklyListMarkup(rows, context));
    } else {
      currentList.innerHTML = weeklyListMarkup(rows, context);
    }
    if (data?.ppc) {
      currentList.insertAdjacentHTML('beforeend', weeklyPpcMarkup(normalizeWeekPpc(data.ppc), context));
    }
  })();
}

function renderItp() {
  if (view !== 'itp' || !moduleVisible('itp')) return;
  const writable = itpCanWrite(role(), offline || !navigator.onLine);
  const actions = (writable ? button('itpNew', 'itp-new', '', 'primary') : '')
    + button('itpRefresh', 'itp-reload');
  $('#main').innerHTML = heading('itp', 'itpSub', actions);
  if (offline || !navigator.onLine) {
    $('#main').insertAdjacentHTML('beforeend', empty('coreOnlineOnly', 'coreOnlineHint'));
    return;
  }
  const selected = siteId;
  const context = itpViewContext();
  $('#main').insertAdjacentHTML('beforeend', `<div class="core-view">${itpFiltersMarkup(itpFilters, context)}
    <div id="itp-list"></div></div>`);
  const filters = { ...itpFilters };
  const key = itpCacheKey(session?.user?.id, selected, filters);
  const cached = itpCache.get(key);
  const referenceKey = `${session?.user?.id ?? ''}:${selected}`;
  const references = itpReferenceCache.get(referenceKey);
  const list = $('#itp-list');
  if (!cached || !references) {
    $('#main').setAttribute('aria-busy', 'true');
    list.innerHTML = `<p role="status">${t('loading')}</p>`;
    void Promise.all([
      cached ? Promise.resolve(cached) : loadItpPoints(selected, filters),
      references ?? loadItpReferences(selected),
    ]).then(() => {
      if (selected === siteId && view === 'itp') render();
    }).catch(error => {
      if (selected !== siteId || view !== 'itp') return;
      $('#main').removeAttribute('aria-busy');
      list.innerHTML = `<p role="alert">${esc(itpErrorMessage(error, t))}</p>`;
    });
    return;
  }
  $('#main').removeAttribute('aria-busy');
  list.innerHTML = itpListMarkup(cached, { ...context, filters, ...references });
}
async function showItpCreate() {
  if (!itpCanWrite(role(), offline || !navigator.onLine)) return toast(t('forbidden'));
  const selected = siteId;
  showModal(t('itpNew'), `<p role="status">${t('loading')}</p>`);
  const stamp = modalVersion;
  const references = await loadItpReferences(selected, null, { force: true });
  if (stamp !== modalVersion || selected !== siteId) return;
  showModal(t('itpNew'), itpCreateFormMarkup({ ...itpViewContext(references), ...references }));
}
async function openItpDetail(row, notice = '', { error = false } = {}) {
  if (!row) return;
  const title = row.code || t('itp');
  const selected = row.siteId ?? siteId;
  const stamp = modalVersion;
  const references = await loadItpReferences(selected, row);
  if (stamp !== modalVersion) return;
  const noticeMarkup = notice
    ? `<div class="${error ? 'form-error' : 'note'}" role="${error ? 'alert' : 'status'}"${error ? ' tabindex="-1"' : ''}>${esc(notice)}</div>`
    : '';
  showModal(title, `${noticeMarkup}${itpDetailMarkup(row, { ...itpViewContext(references), ...references })}`, { detail: true });
}
async function showItpDetail(id) {
  showModal(t('itp'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const row = await freshApi.getQualityItpPoint(id);
    const selected = row?.siteId ?? siteId;
    const references = await loadItpReferences(selected, row);
    if (version !== modalVersion) return;
    showModal(row?.code || t('itp'),
      itpDetailMarkup(row, { ...itpViewContext(references), ...references }), { detail: true });
  } catch (error) {
    if (version === modalVersion) {
      showModal(t('itp'), `<p role="alert">${esc(itpErrorMessage(error, t))}</p>`);
    }
  }
}
async function submitItpForm(form) {
  const kind = form.dataset.itpForm;
  const selected = siteId;
  const modalStamp = modalVersion;
  const offlineNow = offline || !navigator.onLine;
  const data = Object.fromEntries(new FormData(form));
  const refresh = async row => {
    invalidateItps(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId !== selected) return;
    if (view === 'itp') render();
    if (modalStamp === modalVersion) await openItpDetail(row);
    toast(t('itpSaved'));
  };
  if (kind === 'create') {
    if (!itpCanWrite(role(), offlineNow)) throw new Error('forbidden');
    const type = String(data.type ?? '');
    if (!['hold', 'witness'].includes(type)) throw new Error('invalidData');
    const linked = String(data.siteProgressItemId ?? '').trim();
    if (type === 'hold' && !linked) throw new Error('itpProgressItemRequired');
    const row = await freshApi.createQualityItpPoint({
      siteId: selected, code: data.code, type, title: data.title,
      acceptanceCriteria: data.acceptance_criteria, siteProgressItemId: linked || null,
    });
    invalidateItps(selected);
    if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
    if (siteId !== selected) return;
    if (modalStamp === modalVersion) closeModal();
    if (view === 'itp') render();
    toast(t('itpCreated'));
    return row;
  }
  if (kind !== 'event') return;
  const event = String(data.event ?? '');
  const id = form.dataset.itp || '';
  const version = Number(form.dataset.version || 0);
  const writerEvent = event === 'ready' || event === 'notified';
  if (writerEvent ? !itpCanWrite(role(), offlineNow) : !itpCanVerify(role(), offlineNow)) {
    throw new Error('forbidden');
  }
  const reason = event === 'rejected' || event === 'waived';
  const note = String(data.note ?? '').trim();
  if (reason && note.length < 3) throw new Error('itpReasonRequired');
  try {
    const row = await freshApi.recordQualityItpEvent(id, {
      event, version, ...(note ? { note } : {}),
    });
    await refresh(row);
    return row;
  } catch (error) {
    // A stale read is reloaded with an explicit notice and never retried against
    // the old version. Other 409 reasons stay visible in the form.
    if (error.status === 409 && id
      && ['ITP_POINT_CONFLICT', 'ITP_POINT_TRANSITION'].includes(error.code)) {
      const row = await freshApi.getQualityItpPoint(id).catch(() => null);
      if (row) {
        invalidateItps(selected);
        if (siteId === selected && view === 'itp') render();
        if (selected === siteId && modalStamp === modalVersion) {
          if (error.code === 'ITP_POINT_CONFLICT') {
            await openItpDetail(row, t('itpConflictReloaded'));
          } else {
            await openItpDetail(row, itpErrorMessage(error, t, { verifyFamily: true }), { error: true });
          }
        }
        return null;
      }
    }
    if (error.status === 404 && error.code === 'ITP_POINT_NOT_FOUND') {
      invalidateItps(selected);
      if (siteId === selected && view === 'itp') render();
      if (modalStamp === modalVersion) closeModal();
    }
    throw error;
  }
}

function auditEntityType() {
  return ({ hse: 'hse_event', certifications: 'certification', tools: 'tool' })[view];
}
function canReadAudit() { return ['owner', 'verifier', 'demo_user'].includes(role()); }
function renderAuditPanel() {
  if (!auditEntityType() || !canReadAudit()) return '';
  return `<details id="audit-panel" class="panel audit-panel"><summary>${t('auditTitle')}</summary><div class="panel-body" aria-live="polite"></div></details>`;
}
function auditFieldLabel(entityType, field) {
  const labels = {
    tool: { name: 'toolName', code: 'toolCode', company: 'toolCompany', status: 'toolStatus', location: 'toolLocation', notes: 'toolNotes' },
    certification: { employee_id: 'coreEmployee', name: 'certName', category: 'certCategory', issuer: 'certIssuer', issued_on: 'certIssuedOn', expires_on: 'certExpiresOn', outcome: 'certOutcome', notes: 'certNotes' },
    hse_event: { event_no: 'hseEventNo', type: 'hseType', severity: 'hseSeverity', occurred_on: 'hseOccurredOn', location: 'hseLocation', persons_involved: 'hsePersons', measures: 'hseMeasures', notes: 'hseNotes', deviation_id: 'deviations' },
  };
  return t(labels[entityType]?.[field] || field);
}
function auditValue(value) {
  if (value === null) return 'null';
  if (value === '') return '""';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
function renderAuditEvents(events) {
  if (!events.length) return `<p role="status">${t('auditEmpty')}</p>`;
  const rows = events.map(event => {
    const changes = typeof event.changes === 'string' ? JSON.parse(event.changes) : event.changes;
    const name = event.action === 'read' ? changes.attachment?.filename : ['name', 'event_no', 'title', 'deviation_no'].map(field => {
      const value = changes[field];
      return event.action === 'update' && value && typeof value === 'object' ? value.to || value.from : value;
    }).find(value => value != null && value !== '');
    const fields = event.action === 'update' ? Object.entries(changes) : [];
    const summary = fields.length ? `<ul class="audit-changes">${fields.slice(0, 4).map(([field, change]) =>
      `<li>${esc(auditFieldLabel(event.entity_type, field))}: ${esc(auditValue(change.from))} → ${esc(auditValue(change.to))}</li>`).join('')}</ul>` : '';
    const more = fields.length > 4 ? `<p class="note">${esc(t('auditMore').replace('{count}', String(fields.length - 4)))}</p>` : '';
    return `<li><div class="audit-event-heading"><strong>${esc(t({ create: 'auditCreated', update: 'auditUpdated', delete: 'auditDeleted', read: 'auditRead', revoke: 'auditRevoked' }[event.action]))}</strong><span>${esc(event.actor_name || t('auditUnknownUser'))}</span><time datetime="${esc(event.at)}">${esc(timeLabel(event.at))}</time></div><p class="audit-record">${esc(name ?? event.entity_id.slice(0, 8))}</p>${summary}${more}</li>`;
  }).join('');
  return `<ol class="audit-events">${rows}</ol>${events.length === 20 ? `<p class="note">${t('auditRecentOnly')}</p>` : ''}`;
}
function bindAuditPanel() {
  const panel = $('#audit-panel');
  if (!panel || !canReadAudit() || !auditEntityType()) return;
  const selected = siteId, entityType = auditEntityType(), userId = session?.user.id;
  const body = panel.querySelector('.panel-body');
  let opened = false, version = 0;
  panel.addEventListener('toggle', async () => {
    if (panel.open === opened) return;
    opened = panel.open;
    const requestVersion = ++version;
    const current = () => panel.isConnected && panel.open && version === requestVersion
      && siteId === selected && auditEntityType() === entityType && session?.user.id === userId && canReadAudit();
    if (!opened || !current()) return;
    body.innerHTML = `<p role="status">${t('auditLoading')}</p>`;
    try {
      const events = await freshApi.listAuditEvents({ siteId: selected, entityType, limit: 20 });
      if (current()) body.innerHTML = renderAuditEvents(events);
    } catch (error) {
      if (current()) body.innerHTML = `<p role="alert">${esc(t('auditError'))}: ${esc(errorMessage(error))}</p>`;
    }
  });
}

// Sorting and per-column filters work on the rendered table: every core view gets them the same way,
// without teaching each view a new data shape. Filters stay off by default: six inputs above a board
// would be noise, so they appear only when the user asks for them and never on phones.
let columnFiltersOn = false;
const cellNumber = value => {
  const cleaned = String(value).replace(/ /g, ' ').replace(/[^\d,.-]/g, '');
  if (!cleaned) return null;
  const normalized = cleaned.replace(/\.(?=\d{3})/g, '').replace(',', '.');
  return Number.isFinite(Number(normalized)) ? Number(normalized) : null;
};
const coreCellText = cell => cell?.firstElementChild?.getAttribute('data-column-text') ?? cell?.innerText ?? '';
function enhanceCoreTables() {
  document.querySelectorAll('.core-table').forEach(table => {
    if (table.dataset.enhanced) return;
    table.dataset.enhanced = '1';
    const headers = [...table.querySelectorAll('thead th')];
    headers.forEach((th, index) => {
      th.classList.add('sortable');
      // A column header stays a columnheader: sorting lives on a button inside
      // the cell, so screen readers keep the table semantics and Enter/Space
      // keep working through the native control.
      const label = th.textContent.trim();
      const sortButton = document.createElement('button');
      sortButton.type = 'button';
      sortButton.className = 'th-sort';
      sortButton.innerHTML = `<span>${esc(label)}</span>`;
      th.replaceChildren(sortButton);
      const toggle = () => {
        const current = table.dataset.sortColumn === String(index) ? table.dataset.sortDirection : null;
        const direction = current === 'asc' ? 'desc' : 'asc';
        table.dataset.sortColumn = String(index); table.dataset.sortDirection = direction;
        headers.forEach(header => { header.dataset.sort = ''; header.removeAttribute('aria-sort'); });
        th.dataset.sort = direction; th.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending');
        const body = table.tBodies[0];
        [...body.rows].sort((left, right) => {
          const a = coreCellText(left.cells[index]).trim(), b = coreCellText(right.cells[index]).trim();
          const na = cellNumber(a), nb = cellNumber(b);
          const compared = na != null && nb != null ? na - nb : a.localeCompare(b, language === 'it' ? 'it' : 'en');
          return direction === 'asc' ? compared : -compared;
        }).forEach(row => body.append(row));
        applyColumnFilters(table);
      };
      sortButton.addEventListener('click', toggle);
    });
    if (columnFiltersOn && window.matchMedia('(min-width: 801px)').matches) {
      const row = document.createElement('tr');
      row.className = 'column-filters';
      headers.forEach((th, index) => {
        const cell = document.createElement('th');
        cell.innerHTML = `<input type="search" aria-label="${esc(th.innerText)}" data-column="${index}" placeholder="…">`;
        row.append(cell);
      });
      table.tHead.append(row);
      row.querySelectorAll('input').forEach(input => input.addEventListener('input', () => applyColumnFilters(table)));
    }
    applyColumnFilters(table);
  });
}
function applyColumnFilters(table) {
  const inputs = [...table.querySelectorAll('.column-filters input')];
  const rows = [...table.tBodies[0].rows];
  for (const row of rows) {
    row.hidden = inputs.some(input => {
      const needle = input.value.trim().toLowerCase();
      if (!needle) return false;
      return !coreCellText(row.cells[Number(input.dataset.column)]).toLowerCase().includes(needle);
    });
  }
  if (view === 'deviations' && table.closest('#deviation-list')) {
    const active = inputs.filter(input => input.value.trim()).map(input => `${input.getAttribute('aria-label')} · ${input.value.trim()}`);
    renderDeviationSummary(rows.filter(row => !row.hidden).length, active);
  }
}
const deviationGlyphs = {
  open: '○', approved: '○', in_progress: '▶', work_completed: '◆', rejected: '▲', closed: '✓',
  deviationsGroupOpen: '○', deviationsGroupInProgress: '▶', deviationsGroupToClose: '◆', deviationsGroupClosed: '✓',
};
function deviationState(status) {
  const glyph = Object.hasOwn(deviationGlyphs, status) ? deviationGlyphs[status] : '○';
  return notebookState(status, [glyph, status === 'closed' ? 'notebookClosed' : deviationStatusLabelKey(status) || 'coreUnknown']);
}
// Column controls still match the original status label, including for imported records.
const deviationStatusCell = status => `<span data-column-text="${esc(t(deviationStatusLabelKey(status) || 'coreUnknown'))}">${deviationState(status)}</span>`;
const deviationCode = value => `<span class="notebook-meta num">${coreValue(value)}</span>`;
const RECONCILIATION_KINDS = ['closed_without_date', 'close_before_approval'];
const reconciliationColumns = ['coreReference', 'title', 'reconciliationOfficial', 'reconciliationDays', 'reconciliationReason'];
function reconciliationCells(row, interactive = false) {
  return [interactive ? deviationCode(row.deviation_no) : coreValue(row.deviation_no), interactive
    ? coreDetailButton('deviations', row, row.title || row.deviation_no || row.id) : coreValue(row.title),
  interactive ? deviationStatusCell(row.official_status) : coreStatus(row.official_status), coreNumber(row.disagreement_days, 'count'),
  esc(t(`reconciliation_${row.kind}`))];
}
function reconciliationNotes() {
  return `<p class="note">${t('reconciliationReadOnly')}</p><p class="note">${t('reconciliationImported')}</p>`;
}
function renderReconciliation() {
  const data = coreData('reconciliation');
  const items = data.items.filter(row => !reconciliationFilter || row.kind === reconciliationFilter);
  const body = !data.items.length ? `<p role="status">${t('reconciliationAligned')}</p>`
    : items.length ? coreTable(reconciliationColumns, items.map(row => reconciliationCells(row, true)),
      items.map(row => `data-command="core-detail" data-module="deviations" data-id="${esc(row.id)}"`))
      : `<p role="status">${t('noResults')}</p>`;
  return `<details id="deviation-reconciliation" class="panel reconciliation-panel" ${reconciliationOpen ? 'open' : ''}>
    <summary>${t('reconciliationTitle')}</summary><div class="panel-body">${reconciliationNotes()}
    <div class="toolbar reconciliation-counts">${RECONCILIATION_KINDS.map(kind => `<button type="button" data-command="reconciliation-filter"
      data-kind="${kind}" aria-controls="reconciliation-results" aria-pressed="${reconciliationFilter === kind}">
      ${t(`reconciliation_${kind}`)}: <strong>${coreNumber(data.counts[kind], 'count')}</strong></button>`).join('')}</div>
    <div id="reconciliation-results" aria-live="polite">${body}</div></div></details>`;
}
function reconciliationReport(data) {
  const first = data.items.slice(0, 10);
  return `<section class="reconciliation-report"><h3>${t('reconciliationReportTitle')}</h3>${reconciliationNotes()}
    ${data.items.length ? `<p>${RECONCILIATION_KINDS.map(kind => `${t(`reconciliation_${kind}`)}: ${coreNumber(data.counts[kind], 'count')}`).join(' · ')}</p>
      <div class="report-table-wrap"><table class="report-table"><thead><tr>${reconciliationColumns.map(key => `<th scope="col">${t(key)}</th>`).join('')}</tr></thead>
      <tbody>${first.map(row => `<tr>${reconciliationCells(row).map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="note">${t('reconciliationFirstRows')}: ${first.length} / ${data.items.length}</p>`
      : `<p>${t('reconciliationAligned')}</p>`}</section>`;
}
function updateDeviationBoardScroll() {
  const board = $('#deviation-board');
  if (!board) return;
  const overflow = board.scrollWidth > board.clientWidth + 1;
  $('#deviation-board-scroll-hint').hidden = !overflow;
  board.parentElement.classList.toggle('scroll-left', overflow && board.scrollLeft > 1);
  board.parentElement.classList.toggle('scroll-right', overflow && board.scrollLeft + board.clientWidth < board.scrollWidth - 1);
}
function renderDeviationSummary(count, columnFilters = []) {
  const { status, priority, withoutOwner, absent, id } = coreFilters.deviations;
  const active = [
    priority && t(priority),
    deviationView === 'list' && withoutOwner && t('evidenceWithoutOwner'),
    deviationView === 'list' && absent && t('evidenceAbsentFilter'),
    id && t('todayFiltered'),
    ...columnFilters,
  ].filter(Boolean).map(esc);
  $('#deviation-summary').innerHTML = [
    status === DEVIATION_MANAGEMENT_FILTER
      ? `<span class="notebook-state">${esc(t('deviationFilterInManagement'))}</span>`
      : status && deviationState(status === '__unknown' ? null : status),
    ...active,
    notebookCount(count, 'deviationCountOne', 'deviationCount'),
  ].filter(Boolean).join(' · ');
}
function renderDeviations() {
  const all = coreData('deviations'), { status, priority, withoutOwner, absent } = coreFilters.deviations;
  const management = status === DEVIATION_MANAGEMENT_FILTER;
  const priorities = [...new Set(all.map(row => row.priority).filter(value => value != null))].sort();
  const statusOptions = [...DEVIATION_STATUSES.map(value => [value, t(deviationStatusLabelKey(value))]),
    [DEVIATION_MANAGEMENT_FILTER, t('deviationFilterInManagement')], ['__unknown', t('coreUnknown')]];
  let html = `<div class="notebook-tools"><div class="toolbar core-toolbar">${coreSelect('status', 'status', statusOptions, status, 'allStatuses')}${coreSelect('priority', 'priority', priorities.map(value => [value, t(value)]), priority, 'allPriorities')}<div class="view-toggle">${['board', 'list'].map(value => button(value, 'deviation-view', `data-value="${value}" aria-pressed="${deviationView === value}"`)).join('')}</div></div>`;
  const scoped = deviationView === 'list'
    ? all.filter(row => (!withoutOwner || !row.internalOwnerId) && (!absent || row.absence === true)) : all;
  // REN-03: the management scope is a client filter over the same records the
  // KPI counted, so the two screens cannot drift apart.
  const source = management ? scoped.filter(isDeviationInManagement) : scoped;
  const visible = filterSortRecords(source, { status: management ? '' : status === '__unknown' ? null : status, priority },
    [{ key: 'creationDate', descending: true }, { key: 'deviationNo' }]);
  renderDeviationSummary(visible.length);
  if (management) html += `<p class="note" id="deviation-management-definition">${t('deviationsInManagementDefinition')}</p>`;
  if (deviationView === 'list') {
    html += `<div class="toolbar core-toolbar">
      ${button('evidenceWithoutOwner', 'deviation-filter', `data-key="withoutOwner" aria-pressed="${Boolean(withoutOwner)}"`, withoutOwner ? 'selected' : '')}
      ${button('evidenceAbsentFilter', 'deviation-filter', `data-key="absent" aria-pressed="${Boolean(absent)}"`, absent ? 'selected' : '')}
      ${['owner', 'demo_user'].includes(role()) && !offline ? button('evidenceImport', 'deviation-import') : ''}</div>`;
  }
  html += '</div>';
  const priorityText = priority => coreValue(priority == null ? null : t(priority));
  const card = row => `<button type="button" class="task-card" data-command="core-detail" data-module="deviations" data-id="${esc(row.id)}">
    ${deviationCode(row.deviationNo)}<span class="notebook-card-title">${esc(row.title || row.id)}</span>
    <span class="notebook-meta">${t('priority')}: ${priorityText(row.priority)}</span>
    <span class="notebook-meta">${coreValue(row.assignedTo)}</span>
    <span class="card-footer">${deviationState(row.status)}</span>
  </button>`;
  if (deviationView === 'board') {
    const columns = groupDeviationRows(visible);
    html += compactNavigation()
      ? `<div class="board-accordion core-board-accordion">${columns.map(({ label, rows: column }, index) => `<details class="board-status" ${index === 0 ? 'open' : ''}>
          <summary class="notebook-section-head">${notebookBoardHead(deviationState(label), column.length)}</summary>
          ${column.length ? column.map(card).join('') : `<p class="mini-empty">${t('coreEmptyColumn')}</p>`}</details>`).join('')}</div>`
      : `<div class="deviation-board-frame"><div id="deviation-board" class="core-board" tabindex="0" role="region" aria-label="${t('coreDeviationBoard')}" aria-describedby="deviation-board-scroll-hint">${columns.map(({ label, rows: column }) => `<section class="core-column"><h2 class="notebook-section-head">${notebookBoardHead(deviationState(label), column.length)}</h2>${column.length ? column.map(card).join('') : `<p class="mini-empty">${t('coreEmptyColumn')}</p>`}</section>`).join('')}</div></div><p id="deviation-board-scroll-hint" class="board-scroll-hint" hidden>${t('deviationsScroll')} ↔</p>`;
  } else html += visible.length ? `<div id="deviation-list">${coreTable(
    ['coreReference', 'title', 'status', 'priority', 'coreAssignedTo', 'coreCreated', 'coreClosed', 'evidenceLastSeen'],
    visible.map(row => [deviationCode(row.deviationNo), coreDetailButton('deviations', row), deviationStatusCell(row.status),
      priorityText(row.priority), coreValue(row.assignedTo), coreDate(row.creationDate), coreDate(row.closedDate), coreDate(row.lastSeenInExportDate)]),
  )}</div>` : empty('noResults', 'noResultsHint');
  return window.matchMedia('(max-width: 520px)').matches ? html + renderReconciliation() : renderReconciliation() + html;
}
function renderProgress() {
  const { wbsId, includeDescendants, id } = coreFilters.progress;
  const nodes = coreData('wbs');
  const selected = nodes.find(node => node.id === wbsId);
  const scope = new Set(includeDescendants && selected ? flattenWbs([selected]).map(node => node.id) : [wbsId]);
  const all = coreData('progress');
  const rows = filterSortRecords(all.filter(row => !wbsId || scope.has(row.wbsId)), { id },
    [{ key: 'section' }, { key: 'plcArea' }, { key: 'description' }]);
  // The status read is a side channel: a failure must render no badges and no
  // summary, and must not read as a perimeter restriction.
  const statusMarkup = progressStatusListMarkup(rows, coreDataOrNull('progressStatus'), { t });
  const scopeLabel = t(!wbsId ? 'coreAllWbs' : includeDescendants ? 'wbsScopeSubtree' : 'wbsScopeExact');
  return `<div class="toolbar core-toolbar">${coreSelect('wbsId', 'wbsFilterNode', nodes.map(node => [node.id, `${node.wbs_code} · ${node.description ?? ''}`]), wbsId, 'coreAllWbs')}
      <label><input type="checkbox" data-core-filter="includeDescendants" ${includeDescendants ? 'checked' : ''} ${wbsId ? '' : 'disabled'}> ${t('wbsIncludeDescendants')}</label></div>
    <p class="note" role="status">${scopeLabel} · ${t(rows.length === 1 ? 'wbsVisibleItem' : 'wbsVisibleItems').replace('{count}', coreNumber(rows.length, 'count'))}</p>` +
    statusMarkup.summary +
    (rows.length ? coreTable(['wbsDescription', 'coreSection', 'area', 'coreProgressPct', 'coreBookedHours'], rows.map((row, index) => [`${coreDetailButton('progress', row)}${statusMarkup.badges[index] || ''}`, coreValue(row.section), coreValue(row.plcArea),
      `<div>${progressValue(row)}${progressVerificationWarning(row)}</div>`, coreNumber(row.bookedHours, 'hours')]))
      : all.length ? empty('noResults', 'noResultsHint') : empty('progressEmpty', 'progressEmptyHint'));
}
function progressValue(row) {
  const source = { imported: 'coreImported', computed: 'coreComputed' }[row.progressPctSource];
  return progressBar(row.progressPct) + (row.progressPct != null && source ? ` <span class="badge">${t(source)}</span>` : '');
}
function progressVerificationWarning(row, linkToTasks = true) {
  if (row.verificationConflict !== true) return '';
  const count = row.verificationOpenTasks;
  const countLabel = t(count === 1 ? 'progressVerificationTask' : 'progressVerificationTasks').replace('{count}', count);
  const message = esc(t('progressVerificationWarning').replace('{count}', countLabel));
  const link = linkToTasks && moduleVisible('tasks') && row.wbsId
    ? `<a href="#tasks" data-command="progress-verifications" data-id="${esc(row.wbsId)}">${message}</a>` : message;
  return `<p class="note progress-verification-warning">${link}</p>`;
}
function openProgressVerifications(wbsId) {
  if (!wbsId || !moduleVisible('tasks')) return;
  closeModal();
  // The verification scope is an explicit list, never the point selection from Today.
  originContext = null;
  resetSavedViews();
  filters = { ...filters, wbsId, openVerification: true };
  taskView = 'list';
  go('tasks');
}
function summaryFilters() {
  if (workforceSummaryFilters) return workforceSummaryFilters;
  const to = operationalDay().date, start = new Date(`${to}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 29);
  return { groupBy: 'day', from: start.toISOString().slice(0, 10), to };
}
const workforceGroups = { company: 'workforceCompany', day: 'workforceDay', period: 'workforcePeriod' };
function renderWorkforceSummaryFilters() {
  const { groupBy, from, to } = summaryFilters();
  const options = Object.entries(workforceGroups).map(([key, label]) =>
    `<option value="${key}"${key === groupBy ? ' selected' : ''}>${t(label)}</option>`).join('');
  return `<form id="workforce-summary-form" class="toolbar core-toolbar">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    ${field('workforceGroup', 'groupBy', groupBy, { options, required: true })}
    ${field('hseFrom', 'from', from, { type: 'date', required: true })}
    ${field('hseTo', 'to', to, { type: 'date', required: true })}
    <button type="submit">${t('workforceApply')}</button></form>`;
}
function renderWorkforceSummary() {
  const { groupBy, from, to } = summaryFilters(), rows = coreData('workforceSummary');
  if (!rows.length) return empty('noResults', 'noResultsHint');
  const groupLabel = key => {
    if (groupBy === 'day') return coreDate(key);
    if (groupBy === 'period') return `${coreDate(from)} – ${coreDate(to)}`;
    return coreValue(key);
  };
  return coreTable([workforceGroups[groupBy], 'coreSourceWorkTime', 'coreSourceOpenHours', 'coreSourceBookedHours'],
    rows.map(row => [groupLabel(row.groupKey), coreNumber(row.workTime, 'hours'), coreNumber(row.openHours, 'hours'), coreNumber(row.bookedHours, 'hours')]));
}
function renderWorkforcePresence(date) {
  const rows = coreData('workforcePresence');
  return `<h2>${coreDate(date)}</h2>` + (rows.length
    ? coreTable(['coreEmployee', 'workforceCompany', 'shift', 'workforceStart', 'workforceFinish'],
      rows.map(row => [coreValue([row.firstName, row.lastName].filter(Boolean).join(' ') || null), coreValue(row.company),
        t(row.shift || 'coreUnknown'), coreValue(row.startTime), coreValue(row.finishTime)]))
    : empty('presenceEmpty', 'presenceEmptyHint'));
}
function renderBookings() {
  const days = coreData('workDays'), employees = coreData('employees'), items = coreData('progress');
  const { date, from, to, company } = coreFilters.bookings;
  const allGroups = groupBookings(coreData('bookings'), days, employees, items);
  const companyName = group => group.employee?.company || null;
  const companyKey = group => JSON.stringify(companyName(group));
  const companies = [...new Map(allGroups.map(group => [companyKey(group), companyName(group) ?? t('coreUnknown')]))]
    .sort((a, b) => a[1].localeCompare(b[1], language));
  const groups = allGroups.filter(group => (!company || companyKey(group) === company) && (!date || group.date === date)
    && (!from || (group.date && group.date >= from)) && (!to || (group.date && group.date <= to)));
  const dates = [...new Set(days.map(day => day.operationalDate).filter(Boolean))].sort().reverse();
  const choices = dates.map(day => [day, dateLabel(day)]);
  let html = `<div class="toolbar core-toolbar">${coreSelect('company', 'workforceCompany', companies, company, 'bookingAllCompanies')}
    ${coreSelect('date', 'reportDate', choices, date, 'coreAllDays')}
    ${coreSelect('from', 'hseFrom', choices, from, 'coreAllDays')}${coreSelect('to', 'hseTo', choices, to, 'coreAllDays')}</div>`;
  if (from && to && from > to) return html + `<p role="alert">${t('hsePeriodInvalid')}</p>`;
  const total = groups.reduce((sum, group) => sum + group.appBookedHours, 0);
  html += `<p class="note" role="status">${t('bookingFilteredTotal')} <strong>${coreNumber(total, 'hours')} h</strong></p><p class="note">${t('bookingCompanySource')}</p>`;
  if (permissions().book) {
    if (!days.length || !items.length) html += `<p class="blank-message">${t('coreBookingPrerequisites')}</p>`;
    else html += `<form id="booking-form" class="panel panel-body core-booking-form"><h2>${t('coreBookHours')}</h2><div class="form-error" role="alert" tabindex="-1" hidden></div><div class="core-entry-grid"><label class="field">${t('coreWorkDay')}<select name="workDayId" required><option value="">${t('coreChoose')}</option>${filterSortRecords(days, {}, [{ key: 'operationalDate', descending: true }, { key: 'employeeId' }]).map(day => `<option value="${esc(day.id)}">${esc(`${day.operationalDate} · ${employeeLabel(employees.find(employee => employee.id === day.employeeId))} · ${t(day.shift || 'coreUnknown')} · ${day.startTime ?? t('coreUnknown')}`)}</option>`).join('')}</select></label><label class="field">${t('coreProgressItem')}<select name="siteProgressItemId" required><option value="">${t('coreChoose')}</option>${items.map(item => `<option value="${esc(item.id)}">${esc(progressLabel(item))}</option>`).join('')}</select></label><label class="field">${t('coreAppBookedHours')}<input name="hours" type="number" min="0" step="0.5" value="1" required></label><div class="core-stepper">${button('coreMinusHalf', 'booking-step', 'data-step="-0.5"')}${button('corePlusHalf', 'booking-step', 'data-step="0.5"')}${button('corePlusOne', 'booking-step', 'data-step="1"')}</div></div><div class="form-actions"><button type="submit" class="primary">${t('coreBookHours')}</button></div></form>`;
  }
  html += `<p class="note booking-legend">${t('coreHoursLegendSource')}<br>${t('coreHoursLegendApp')}</p>`;
  html += groups.length ? groups.map(group => `<section class="core-day"><h2>${group.date ? dateLabel(group.date) : t('coreUnknown')} · ${esc(employeeLabel(group.employee))} · ${coreValue(companyName(group))}</h2>`
    + '<div class="booking-summary">' + coreTable(['coreSourceWorkTime', 'coreSourceBookedHours', 'coreAppBookedHours', 'coreSourceOpenHours', 'coreVariance'], [[
      coreNumber(group.sourceWorkTime, 'hours'), coreNumber(group.sourceBookedHours, 'hours'), coreNumber(group.appBookedHours, 'hours'), coreNumber(group.sourceOpenHours, 'hours'), bookingVariance(group.variance),
    ]]) + '</div>'
    + (group.rows.length ? coreTable(['coreEmployee', 'coreProgressItem', 'coreAppBookedHours', ...(permissions().book ? ['coreActions'] : [])], group.rows.map(row => [esc(employeeLabel(row.employee)), esc(row.item ? progressLabel(row.item) : row.siteProgressItemId), coreNumber(row.hours, 'hours'), ...(permissions().book ? [button('coreDelete', 'booking-delete', `data-id="${esc(row.id)}"`, 'danger small')] : [])])) : '')
    + '</section>').join('') : empty('noResults', 'noResultsHint');
  return html;
}
function bookingVariance(value) {
  if (value == null) return `<strong class="booking-variance">${t('coreNotCalculable')}</strong>`;
  const direction = value > 0 ? 'positive' : value < 0 ? 'negative' : 'zero';
  const label = value > 0 ? 'coreVariancePositive' : value < 0 ? 'coreVarianceNegative' : 'coreVarianceBalanced';
  const formatted = formatDisplayNumber(value, { kind: 'hours', language, signed: true });
  return `<strong class="booking-variance booking-variance-${direction}"><span class="mono">${esc(formatted)}</span><small>${t(label)}</small></strong>`;
}
const PURCHASE_ORDER_STATUSES = ['open', 'template_generated', 'in_execution', 'completed', 'not_relevant'];
const purchaseOrderCanWrite = () => moduleVisible('logistics') && ['owner', 'editor', 'demo_user'].includes(role());
const purchaseOrderStatus = status => coreStatus(status, t(`poStatus_${status}`));
const purchaseOrderQuantity = value => esc(formatDisplayNumber(value, { kind: 'number', language }));
function purchaseOrderTransitions(order) {
  if (order.closedAt != null || !['open', 'template_generated', 'in_execution'].includes(order.status) || !Array.isArray(order.items)) return [];
  return [
    ...(order.status === 'open' ? ['template_generated'] : []),
    ...(order.items.every(item => ['completed', 'not_relevant'].includes(item.status)) ? ['completed'] : []),
    ...(order.items.every(item => item.status === 'not_relevant') ? ['not_relevant'] : []),
  ];
}
function purchaseOrderItemTransitions(item) {
  return item.status === 'open' ? ['in_execution', 'not_relevant']
    : item.status === 'in_execution' ? ['completed', 'not_relevant'] : [];
}
function purchaseOrderResource(id) {
  return coreResource(`purchaseOrder:${id}`, () => freshApi.getPurchaseOrder(id));
}
function renderPurchaseOrders() {
  if (!moduleVisible('logistics')) return empty('moduleUnavailable', 'moduleUnavailableHint');
  if (purchaseOrderDetailId) {
    const entry = purchaseOrderResource(purchaseOrderDetailId);
    const back = button('poBack', 'po-back');
    if (entry.pending) return `${back}<p role="status">${t('loading')}</p>`;
    if (entry.error) return `${back}<p role="alert">${esc(errorMessage(entry.error))}</p>${button('retry', 'po-detail-reload', `data-id="${esc(purchaseOrderDetailId)}"`)}`;
    if (entry.data.siteId !== siteId) return empty('forbidden', 'moduleUnavailableHint');
    return back + renderPurchaseOrderDetail(entry.data);
  }
  const filter = coreFilters.logistics, canWrite = purchaseOrderCanWrite();
  const rows = coreData('purchaseOrders').filter(row => (!filter.status || row.status === filter.status)
    && String(row.supplierName ?? '').toLowerCase().includes(filter.supplier.trim().toLowerCase()))
    .sort((a, b) => String(b.orderedOn).localeCompare(String(a.orderedOn)) || a.poNo.localeCompare(b.poNo));
  let html = `<div class="toolbar core-toolbar">${coreSelect('status', 'status', PURCHASE_ORDER_STATUSES.map(status => [status, t(`poStatus_${status}`)]), filter.status, 'allStatuses')}<label class="field core-filter"><span>${t('poSupplier')}</span><input type="search" data-core-filter="supplier" value="${esc(filter.supplier)}" placeholder="${t('poSupplierFilter')}"></label></div><p class="note">${t('poQuantityHint')}</p>`;
  html += rows.length ? coreTable(['poNumber', 'poSupplier', 'poOrderedOn', 'status', 'poLines', 'poTotalQuantity', ...(canWrite ? ['coreActions'] : [])], rows.map(row => {
    // The list endpoint has no aggregates: cache details and never present missing totals as zero.
    const entry = purchaseOrderResource(row.id), items = entry.data?.siteId === siteId ? entry.data.items : null;
    const pending = entry.error ? `${t('poTotalsUnavailable')} ${button('retry', 'po-detail-reload', `data-id="${esc(row.id)}"`, 'small')}` : t('loading');
    return [
      `<button type="button" data-command="po-open" data-id="${esc(row.id)}">${esc(row.poNo)}</button>`, coreValue(row.supplierName), coreDate(row.orderedOn), purchaseOrderStatus(row.status),
      items ? coreNumber(items.length, 'count') : pending,
      items ? purchaseOrderQuantity(items.reduce((sum, item) => sum + Math.round(Number(item.quantity) * 1000), 0) / 1000) : t(entry.error ? 'poTotalsUnavailable' : 'loading'),
      ...(canWrite ? [button('edit', 'po-edit', `data-id="${esc(row.id)}"`, 'small')] : []),
    ];
  }), rows.map(row => `data-command="po-open" data-id="${esc(row.id)}"`)) : empty('poEmpty', 'poEmptyHint');
  return html;
}
function renderPurchaseOrderDetail(order) {
  const canWrite = purchaseOrderCanWrite(), items = [...order.items].sort((a, b) => a.lineNo - b.lineNo);
  const wbs = items.some(item => item.wbsId) ? coreResource('wbs') : null;
  const nodes = new Map((wbs?.data || []).filter(node => node.site_id === siteId).map(node => [node.id, node.wbs_code]));
  let html = `<section class="panel panel-body po-detail"><h2>${esc(order.poNo)}</h2><dl class="detail-grid core-details">${[
    ['poSupplier', coreValue(order.supplierName)], ['poOrderedOn', coreDate(order.orderedOn)], ['status', purchaseOrderStatus(order.status)],
    ['poNotes', coreValue(order.notes)], ...(order.closedAt ? [['poClosedAt', coreDate(order.closedAt)]] : []),
  ].map(([label, value]) => `<div><dt>${t(label)}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
  if (canWrite) html += `<div class="heading-actions">${button('pkgCreate', 'pkg-new', `data-id="${esc(order.id)}"`)}${button('edit', 'po-edit', `data-id="${esc(order.id)}"`)}${purchaseOrderTransitions(order).length ? button('poChangeStatus', 'po-transition', `data-id="${esc(order.id)}"`) : ''}${button('poAddItem', 'po-item-new', `data-id="${esc(order.id)}"`, 'primary')}</div>`;
  html += `<h3>${t('poItems')}</h3>`;
  if (wbs?.error) html += `<p role="alert">${t('poWbsUnavailable')}</p>`;
  html += items.length ? coreTable(['poLineNo', 'poMaterialNo', 'poDescription', 'poUnit', 'poQuantity', 'wbsCode', 'status', 'poExecutionStartedOn', 'poCompletedOn', ...(canWrite ? ['coreActions'] : [])], items.map(item => [
    coreNumber(item.lineNo, 'count'), coreValue(item.materialNo), coreValue(item.description), coreValue(item.unit), purchaseOrderQuantity(item.quantity),
    item.wbsId ? coreValue(nodes.get(item.wbsId) ?? (wbs?.pending ? t('loading') : t('poWbsUnavailable'))) : coreValue(null),
    purchaseOrderStatus(item.status), coreDate(item.executionStartedOn), coreDate(item.completedOn),
    ...(canWrite ? [`<div class="tool-actions po-item-actions">${button('edit', 'po-item-edit', `data-id="${esc(order.id)}" data-item-id="${esc(item.id)}"`, 'small')}${purchaseOrderItemTransitions(item).length ? button('poChangeStatus', 'po-transition', `data-id="${esc(order.id)}" data-item-id="${esc(item.id)}"`, 'small') : ''}</div>`] : []),
  ])) : empty('poItemsEmpty', 'poItemsEmptyHint');
  return html + '</section>';
}
function purchaseOrderFormMarkup(kind, selected, user, poId, itemId, content) {
  return `<form id="${kind}" data-site="${esc(selected)}" data-user="${esc(user)}" data-id="${esc(poId)}" data-item-id="${esc(itemId)}"><div class="form-error" role="alert" tabindex="-1" hidden></div>${content}${formActions()}</form>`;
}
async function purchaseOrderDialog(title, build) {
  if (!purchaseOrderCanWrite()) return toast(t('forbidden'));
  if (offline || !navigator.onLine) return toast(t('coreOnlineOnly'));
  const selected = siteId, user = session?.user.id;
  showModal(t(title), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  const current = () => selected === siteId && session?.user.id === user && version === modalVersion && purchaseOrderCanWrite();
  try {
    const html = await build(selected, user);
    if (!current()) return;
    showModal(t(title), html);
    $('#modal').classList.add('core-modal');
  } catch (error) {
    if (current()) showModal(t(title), `<p role="alert">${esc(errorMessage(error))}</p>`);
  }
}
function showPurchaseOrderForm(id = '') {
  return purchaseOrderDialog(id ? 'poEdit' : 'poNew', async (selected, user) => {
    const order = id ? await freshApi.getPurchaseOrder(id) : null;
    if (order && order.siteId !== selected) throw new Error('forbidden');
    return purchaseOrderFormMarkup('po-form', selected, user, id, '', `<div class="form-grid">${order ? `<p>${t('poNumber')}: ${esc(order.poNo)}</p>` : field('poNumber', 'poNo', '', { required: true, max: 80 })}${field('poSupplier', 'supplierName', order?.supplierName ?? '', { required: true, max: 200 })}${field('poOrderedOn', 'orderedOn', order?.orderedOn ?? '', { type: 'date', required: true })}${field('poNotes', 'notes', order?.notes ?? '', { type: 'textarea', full: true, max: 10000 })}</div>`);
  });
}
function showPurchaseOrderItemForm(poId, itemId = '') {
  return purchaseOrderDialog(itemId ? 'poEditItem' : 'poAddItem', async (selected, user) => {
    const order = await freshApi.getPurchaseOrder(poId);
    if (order.siteId !== selected) throw new Error('forbidden');
    const item = itemId ? order.items.find(row => row.id === itemId) : null;
    if (itemId && !item) throw new Error('poItemNotFound');
    const resource = coreResource('wbs');
    if (resource.pending) await resource.promise;
    // project_structure is returned by the current site's WBS resource, with raw keys.
    const nodes = (resource.data || []).filter(node => node.site_id === selected);
    const unavailable = resource.error || !moduleVisible('wbs');
    const options = `<option value="">${t('poNoWbs')}</option>` + nodes.map(node => `<option value="${esc(node.id)}" ${node.id === item?.wbsId ? 'selected' : ''}>${esc(`${node.wbs_code} · ${node.description ?? ''}`)}</option>`).join('');
    const wbsField = unavailable || (item?.wbsId && !nodes.some(node => node.id === item.wbsId))
      ? `<p class="note">${t('poWbsUnavailable')}</p>`
      : field('wbsCode', 'wbsId', item?.wbsId ?? '', { options });
    return purchaseOrderFormMarkup('po-item-form', selected, user, poId, itemId, `<div class="form-grid"><label class="field"><span>${t('poLineNo')} *</span><input type="number" name="lineNo" required min="1" max="2147483647" step="1" value="${esc(item?.lineNo ?? order.items.reduce((max, row) => Math.max(max, row.lineNo), 0) + 1)}"></label>${field('poMaterialNo', 'materialNo', item?.materialNo ?? '', { max: 10000 })}${field('poDescription', 'description', item?.description ?? '', { required: true, max: 500 })}${field('poUnit', 'unit', item?.unit ?? '', { max: 20 })}<label class="field"><span>${t('poQuantity')} *</span><input type="number" name="quantity" required min="0.001" max="999999999.999" step="0.001" value="${esc(item?.quantity ?? '')}"><small>${t('poQuantityValidation')}</small></label>${wbsField}</div>`);
  });
}
function showPurchaseOrderTransition(poId, itemId = '') {
  return purchaseOrderDialog('poChangeStatus', async (selected, user) => {
    const order = await freshApi.getPurchaseOrder(poId);
    if (order.siteId !== selected) throw new Error('forbidden');
    const item = itemId ? order.items.find(row => row.id === itemId) : null;
    if (itemId && !item) throw new Error('poItemNotFound');
    const transitions = item ? purchaseOrderItemTransitions(item) : purchaseOrderTransitions(order);
    if (!transitions.length) return `<p>${t('noTransitions')}</p>`;
    return purchaseOrderFormMarkup('po-status-form', selected, user, poId, itemId, `<p>${esc(order.poNo)}${item ? ` · ${t('poLineNo')} ${esc(item.lineNo)}` : ''} ${purchaseOrderStatus((item || order).status)}</p><p class="note">${t('poTransitionConfirm')}</p>${field('poNextStatus', 'status', '', { required: true, options: transitions.map(status => `<option value="${status}">${t(`poStatus_${status}`)}</option>`).join('') })}`);
  });
}
async function submitPurchaseOrder(form, data) {
  const selected = form.dataset.site, user = session?.user.id, version = modalVersion;
  if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
  if (!purchaseOrderCanWrite() || selected !== siteId || form.dataset.user !== user) throw new Error('forbidden');
  let id = form.dataset.id;
  try {
    if (form.id === 'po-form') {
      if (!data.supplierName.trim() || !validDate(data.orderedOn) || (!id && !data.poNo.trim())) throw new Error('poHeaderInvalid');
      const input = { supplierName: data.supplierName, orderedOn: data.orderedOn, notes: data.notes || null };
      const saved = id ? await api.updatePurchaseOrder(id, input) : await api.createPurchaseOrder({ siteId: selected, poNo: data.poNo, ...input });
      id = saved.id;
    } else if (form.id === 'po-item-form') {
      if (!Number.isInteger(Number(data.lineNo)) || Number(data.lineNo) < 1 || Number(data.lineNo) > 2147483647 || !data.description.trim()) throw new Error('poItemInvalid');
      if (!/^\d+(?:\.\d{1,3})?$/.test(data.quantity) || Number(data.quantity) <= 0 || Number(data.quantity) > 999999999.999) throw new Error('poQuantityValidation');
      const input = { lineNo: Number(data.lineNo), materialNo: data.materialNo || null, description: data.description, unit: data.unit || null, quantity: data.quantity };
      if (Object.hasOwn(data, 'wbsId')) {
        if (data.wbsId && !coreData('wbs').some(node => node.id === data.wbsId && node.site_id === selected)) throw new Error('poWbsUnavailable');
        input.wbsId = data.wbsId || null;
      }
      if (form.dataset.itemId) await api.updatePurchaseOrderItem(id, form.dataset.itemId, input);
      else await api.addPurchaseOrderItem(id, input);
    } else if (form.id === 'po-status-form') {
      if (form.dataset.itemId) await api.transitionPurchaseOrderItem(id, form.dataset.itemId, data.status);
      else await api.transitionPurchaseOrder(id, data.status);
    }
  } catch (error) {
    if (error.code !== 'PO_STATUS_CONFLICT') throw error;
    if (session?.user.id !== user) return;
    coreCache.get(selected)?.delete('purchaseOrders');
    coreCache.get(selected)?.delete(`purchaseOrder:${id}`);
    if (selected === siteId && version === modalVersion && moduleVisible('logistics')) {
      closeModal(); purchaseOrderDetailId = id; render(); toast(t('poStatusConflict'));
    }
    return;
  }
  if (session?.user.id !== user) return;
  coreCache.get(selected)?.delete('purchaseOrders');
  coreCache.get(selected)?.delete(`purchaseOrder:${id}`);
  if (selected !== siteId || version !== modalVersion || !moduleVisible('logistics')) return;
  closeModal(); purchaseOrderDetailId = id; render(); toast(t('poSaved'));
}

const packageStatus = status => coreStatus(status, t(`pkgStatus_${status}`));
const packageThousandths = value => BigInt(Math.round(Number(value) * 1000));
function packageResource(id) {
  return coreResource(`package:${id}`, () => freshApi.getPackage(id));
}
function renderPackages() {
  if (!moduleVisible('logistics')) return empty('moduleUnavailable', 'moduleUnavailableHint');
  if (packageDetailId) {
    const entry = packageResource(packageDetailId), back = button('pkgBack', 'pkg-back');
    if (entry.pending) return `${back}<p role="status">${t('loading')}</p>`;
    if (entry.error) return `${back}<p role="alert">${esc(errorMessage(entry.error))}</p>${button('retry', 'pkg-detail-reload', `data-id="${esc(packageDetailId)}"`)}`;
    if (entry.data.siteId !== siteId) return empty('forbidden', 'moduleUnavailableHint');
    return back + renderPackageDetail(entry.data);
  }
  const orders = coreData('purchaseOrders'), filter = packageFilters;
  const rows = coreData('packages').filter(row => (!filter.status || row.status === filter.status)
    && (!filter.purchaseOrderId || row.purchaseOrderId === filter.purchaseOrderId));
  const html = `<div class="toolbar core-toolbar">${coreSelect('status', 'status', ['open', 'closed'].map(status => [status, t(`pkgStatus_${status}`)]), filter.status, 'allStatuses')}${coreSelect('purchaseOrderId', 'pkgOrder', orders.map(order => [order.id, order.poNo]), filter.purchaseOrderId, 'pkgAllOrders')}</div><p class="note">${t('poQuantityHint')}</p>`;
  return html + (rows.length ? coreTable(['pkgNumber', 'pkgOrder', 'status', 'poLines', 'pkgQuantityPacked', 'pkgCreatedAt'], rows.map(row => {
    const entry = packageResource(row.id), items = entry.data?.siteId === siteId ? entry.data.items : null;
    const unavailable = entry.error ? `${t('poTotalsUnavailable')} ${button('retry', 'pkg-detail-reload', `data-id="${esc(row.id)}"`, 'small')}` : t('loading');
    return [
      `<button type="button" data-command="pkg-open" data-id="${esc(row.id)}">${esc(row.packageNo)}</button>`,
      coreValue(orders.find(order => order.id === row.purchaseOrderId)?.poNo ?? row.purchaseOrderId), packageStatus(row.status),
      items ? coreNumber(items.length, 'count') : unavailable,
      items ? purchaseOrderQuantity(Number(items.reduce((sum, item) => sum + packageThousandths(item.quantityPacked), 0n)) / 1000) : t(entry.error ? 'poTotalsUnavailable' : 'loading'),
      coreValue(row.createdAt ? dateLabel(String(row.createdAt).slice(0, 10)) : null),
    ];
  }), rows.map(row => `data-command="pkg-open" data-id="${esc(row.id)}"`)) : empty('pkgEmpty', 'pkgEmptyHint'));
}
function renderPackageDetail(pkg) {
  const resource = purchaseOrderResource(pkg.purchaseOrderId);
  const order = resource.data?.siteId === siteId ? resource.data : null;
  const lines = new Map((order?.items || []).map(item => [item.id, item.lineNo]));
  return `<section class="panel panel-body po-detail"><h2>${esc(pkg.packageNo)}</h2><dl class="detail-grid core-details">${[
    ['pkgOrder', coreValue(order?.poNo ?? pkg.purchaseOrderId)], ['status', packageStatus(pkg.status)],
    ['poNotes', coreValue(pkg.notes)], ['poClosedAt', coreDate(pkg.closedAt)],
  ].map(([label, value]) => `<div><dt>${t(label)}</dt><dd>${value}</dd></div>`).join('')}</dl>
    ${purchaseOrderCanWrite() && pkg.status === 'open' ? button('pkgClose', 'pkg-close', `data-id="${esc(pkg.id)}"`) : ''}
    ${resource.error ? `<p role="alert">${t('pkgOrderUnavailable')} ${button('retry', 'po-detail-reload', `data-id="${esc(pkg.purchaseOrderId)}"`)}</p>` : ''}
    <h3>${t('pkgItems')}</h3>${coreTable(['poLineNo', 'poDescription', 'pkgQuantityPacked', 'poUnit'], pkg.items.map(item => [
      coreValue(lines.get(item.purchaseOrderItemId) ?? (resource.pending ? t('loading') : null)),
      coreValue(item.description), purchaseOrderQuantity(item.quantityPacked), coreValue(item.unit),
    ]))}</section>`;
}
async function packagePackingRows(orderId, selected) {
  const [order, headers] = await Promise.all([
    freshApi.getPurchaseOrder(orderId), freshApi.listPackages({ siteId: selected, purchaseOrderId: orderId }),
  ]);
  if (order.siteId !== selected || headers.some(pkg => pkg.siteId !== selected || pkg.purchaseOrderId !== orderId)) throw new Error('forbidden');
  const packages = await Promise.all(headers.map(pkg => freshApi.getPackage(pkg.id)));
  const packed = new Map();
  for (const pkg of packages) {
    if (pkg.siteId !== selected || pkg.purchaseOrderId !== orderId) throw new Error('forbidden');
    for (const item of pkg.items) packed.set(item.purchaseOrderItemId, (packed.get(item.purchaseOrderItemId) || 0n) + packageThousandths(item.quantityPacked));
  }
  return `<p class="note">${t('pkgPackingHint')}</p>` + (order.items.length ? coreTable(['poLineNo', 'poDescription', 'poUnit', 'pkgOrderedQuantity', 'pkgAlreadyPacked', 'pkgQuantityPacked'], [...order.items].sort((a, b) => a.lineNo - b.lineNo).map(item => {
    const already = Number(packed.get(item.id) || 0n) / 1000;
    return [coreNumber(item.lineNo, 'count'), coreValue(item.description), coreValue(item.unit), purchaseOrderQuantity(item.quantity), purchaseOrderQuantity(already),
      `<label class="field"><span>${t('pkgQuantityPacked')} · ${t('poLineNo')} ${esc(item.lineNo)}</span><input type="number" name="packed-${esc(item.id)}" data-package-item="${esc(item.id)}" data-ordered="${esc(item.quantity)}" data-packed="${esc(already)}" min="0" max="999999999.999" step="0.001"></label>`];
  })) : `<p>${t('poItemsEmpty')}</p>`);
}
function showPackageForm(orderId = '') {
  return purchaseOrderDialog('pkgNew', async (selected, user) => {
    const orders = await freshApi.listPurchaseOrders({ siteId: selected });
    if (orderId && !orders.some(order => order.id === orderId && order.siteId === selected)) throw new Error('poNotFound');
    const rows = orderId ? await packagePackingRows(orderId, selected) : `<p>${t('pkgChooseOrder')}</p>`;
    return purchaseOrderFormMarkup('pkg-form', selected, user, orderId, '', `<div class="form-grid">${field('pkgOrder', 'purchaseOrderId', orderId, { required: true, options: `<option value="">${t('pkgChooseOrder')}</option>` + orders.map(order => `<option value="${esc(order.id)}" ${order.id === orderId ? 'selected' : ''}>${esc(order.poNo)}</option>`).join('') })}${field('pkgNumber', 'packageNo', '', { max: 80 })}${field('poNotes', 'notes', '', { type: 'textarea', full: true, max: 10000 })}</div><div data-package-rows aria-live="polite">${rows}</div>`);
  });
}
async function loadPackageOrder(form) {
  if (!form || !purchaseOrderCanWrite() || form.dataset.site !== siteId || form.dataset.user !== session?.user.id) return;
  const orderId = form.elements.purchaseOrderId.value, selected = siteId, user = session?.user.id, version = modalVersion;
  const request = form.packageLoadVersion = (form.packageLoadVersion || 0) + 1;
  const rows = form.querySelector('[data-package-rows]'), submit = form.querySelector('[type=submit]');
  form.dataset.id = ''; submit.disabled = true;
  rows.innerHTML = `<p role="status">${t(orderId ? 'loading' : 'pkgChooseOrder')}</p>`;
  const current = () => form.isConnected && request === form.packageLoadVersion && version === modalVersion && selected === siteId && user === session?.user.id && purchaseOrderCanWrite();
  if (!orderId) return;
  try {
    const html = await packagePackingRows(orderId, selected);
    if (!current()) return;
    rows.innerHTML = html; form.dataset.id = orderId; submit.disabled = false;
  } catch (error) {
    if (current()) rows.innerHTML = `<p role="alert">${esc(errorMessage(error))}</p>${button('retry', 'pkg-order-reload')}`;
  }
}
function showPackageClose(id) {
  return purchaseOrderDialog('pkgClose', async (selected, user) => {
    const pkg = await freshApi.getPackage(id);
    if (pkg.siteId !== selected) throw new Error('forbidden');
    if (pkg.status !== 'open') throw new Error('pkgStatusConflict');
    return purchaseOrderFormMarkup('pkg-close-form', selected, user, id, '', `<p>${esc(pkg.packageNo)}</p><p class="note">${t('pkgCloseConfirm')}</p>`);
  });
}
async function submitPackage(form, data) {
  const selected = form.dataset.site, user = session?.user.id, version = modalVersion;
  if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
  if (!purchaseOrderCanWrite() || selected !== siteId || form.dataset.user !== user) throw new Error('forbidden');
  let saved;
  try {
    if (form.id === 'pkg-form') {
      if (!data.purchaseOrderId || data.purchaseOrderId !== form.dataset.id) throw new Error('pkgChooseOrder');
      const items = [...form.querySelectorAll('[data-package-item]')].flatMap(input => {
        const value = input.value.trim();
        if (!value) return [];
        if (!/^\d+(?:\.\d{1,3})?$/.test(value) || Number(value) > 999999999.999) throw new Error('poQuantityValidation');
        if (Number(value) === 0) return [];
        if (packageThousandths(value) + packageThousandths(input.dataset.packed) > packageThousandths(input.dataset.ordered)) throw new Error('pkgQuantityExceeded');
        return [{ purchaseOrderItemId: input.dataset.packageItem, quantityPacked: value }];
      });
      if (!items.length) throw new Error('pkgItemsRequired');
      saved = await api.createPackage({ siteId: selected, purchaseOrderId: data.purchaseOrderId,
        ...(data.packageNo.trim() ? { packageNo: data.packageNo.trim() } : {}), notes: data.notes || null, items });
    } else if (form.id === 'pkg-close-form') saved = await api.closePackage(form.dataset.id);
    else return;
  } catch (error) {
    // Concurrent packing/closing can still be refused by the server; keep the form and its error visible.
    if (session?.user.id === user && ['PACKAGE_QUANTITY_EXCEEDED', 'PACKAGE_STATUS_CONFLICT'].includes(error.code)) {
      const cache = coreCache.get(selected);
      cache?.delete('packages');
      if (form.id === 'pkg-close-form') cache?.delete(`package:${form.dataset.id}`);
      else cache?.delete(`purchaseOrder:${data.purchaseOrderId}`);
    }
    throw error;
  }
  if (session?.user.id !== user) return;
  const cache = coreCache.get(selected);
  cache?.delete('packages'); cache?.delete(`package:${saved.id}`);
  cache?.delete('purchaseOrders'); cache?.delete(`purchaseOrder:${saved.purchaseOrderId}`);
  if (selected !== siteId || version !== modalVersion || !moduleVisible('logistics')) return;
  closeModal(); coreResource('packages'); render(); toast(t('pkgSaved'));
}

const SHIPMENT_STATUSES = ['planned', 'in_transit', 'arrived', 'received'];
const shipmentStatus = status => coreStatus(status, t(`shpStatus_${status}`));
function shipmentNextStatus(shipment) {
  const index = SHIPMENT_STATUSES.indexOf(shipment.status);
  const next = index < 0 ? null : SHIPMENT_STATUSES[index + 1];
  return next === 'received' && !shipment.receipts.length ? null : next;
}
function shipmentResource(id) {
  return coreResource(`shipment:${id}`, () => freshApi.getShipment(id));
}
function shipmentDependency(entry, command, id) {
  return entry.error ? `${t('poTotalsUnavailable')} ${button('retry', command, `data-id="${esc(id)}"`, 'small')}` : t('loading');
}
function renderShipments() {
  if (!moduleVisible('logistics')) return empty('moduleUnavailable', 'moduleUnavailableHint');
  if (shipmentDetailId) {
    const entry = shipmentResource(shipmentDetailId), back = button('shpBack', 'shp-back');
    if (entry.pending) return `${back}<p role="status">${t('loading')}</p>`;
    if (entry.error) return `${back}<p role="alert">${esc(errorMessage(entry.error))}</p>${button('retry', 'shp-detail-reload', `data-id="${esc(shipmentDetailId)}"`)}`;
    if (entry.data.siteId !== siteId) return empty('forbidden', 'moduleUnavailableHint');
    return back + renderShipmentDetail(entry.data);
  }
  const rows = coreData('shipments').filter(row => !shipmentFilters.status || row.status === shipmentFilters.status);
  return `<div class="toolbar core-toolbar">${coreSelect('status', 'status', SHIPMENT_STATUSES.map(status => [status, t(`shpStatus_${status}`)]), shipmentFilters.status, 'allStatuses')}</div>`
    + (rows.length ? coreTable(['shpNumber', 'shpCarrier', 'shpShippedOn', 'shpExpectedOn', 'shpArrivedOn', 'status', 'logisticsPackages'], rows.map(row => {
      const entry = shipmentResource(row.id);
      return [`<button type="button" data-command="shp-open" data-id="${esc(row.id)}">${esc(row.shipmentNo)}</button>`,
        coreValue(row.carrier), coreDate(row.shippedOn), coreDate(row.expectedOn), coreDate(row.arrivedOn), shipmentStatus(row.status),
        entry.data?.siteId === siteId ? coreNumber(entry.data.packages.length, 'count') : shipmentDependency(entry, 'shp-detail-reload', row.id)];
    }), rows.map(row => `data-command="shp-open" data-id="${esc(row.id)}"`)) : empty('shpEmpty', 'shpEmptyHint'));
}
function renderShipmentDetail(shipment) {
  const orders = new Map([...new Set(shipment.packages.map(pkg => pkg.purchaseOrderId))].map(id => [id, purchaseOrderResource(id)]));
  const orderData = id => orders.get(id)?.data?.siteId === siteId ? orders.get(id).data : null;
  const orderLabel = id => orderData(id)?.poNo ?? id;
  const canWrite = purchaseOrderCanWrite(), next = shipmentNextStatus(shipment);
  let html = `<section class="panel panel-body po-detail"><h2>${esc(shipment.shipmentNo)}</h2><dl class="detail-grid core-details">${[
    ['shpCarrier', coreValue(shipment.carrier)], ['shpShippedOn', coreDate(shipment.shippedOn)],
    ['shpExpectedOn', coreDate(shipment.expectedOn)], ['shpArrivedOn', coreDate(shipment.arrivedOn)],
    ['status', shipmentStatus(shipment.status)], ['poNotes', coreValue(shipment.notes)],
  ].map(([label, value]) => `<div><dt>${t(label)}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
  if (canWrite && shipment.status !== 'received') html += `<div class="heading-actions">${next ? button('shpAdvance', 'shp-transition', `data-id="${esc(shipment.id)}"`) : ''}${button('shpReceipt', 'shp-receipt', `data-id="${esc(shipment.id)}"`)}</div>${shipment.status === 'arrived' && !next ? `<p class="note">${t('shpReceiptRequired')}</p>` : ''}`;
  for (const [id, entry] of orders) if (entry.error) html += `<p role="alert">${t('pkgOrderUnavailable')} ${button('retry', 'po-detail-reload', `data-id="${esc(id)}"`)}</p>`;
  html += `<h3>${t('logisticsPackages')}</h3><p class="note">${t('poQuantityHint')}</p>${coreTable(['pkgNumber', 'pkgOrder', 'status', 'pkgQuantityPacked'], shipment.packages.map(pkg => {
    const entry = packageResource(pkg.id), items = entry.data?.siteId === siteId ? entry.data.items : null;
    return [coreValue(pkg.packageNo), coreValue(orderLabel(pkg.purchaseOrderId)), packageStatus(pkg.status),
      items ? purchaseOrderQuantity(Number(items.reduce((sum, item) => sum + packageThousandths(item.quantityPacked), 0n)) / 1000) : shipmentDependency(entry, 'pkg-detail-reload', pkg.id)];
  }))}<h3>${t('shpReceipts')}</h3>`;
  html += shipment.receipts.length ? coreTable(['shpOrderLine', 'shpQuantityReceived', 'shpReceiptNote', 'pkgCreatedAt'], shipment.receipts.map(receipt => {
    let label;
    for (const [id] of orders) {
      const item = orderData(id)?.items.find(row => row.id === receipt.purchaseOrderItemId);
      if (item) { label = `${orderLabel(id)} · ${t('poLineNo')} ${item.lineNo} · ${item.description}`; break; }
    }
    return [coreValue(label ?? receipt.purchaseOrderItemId), purchaseOrderQuantity(receipt.quantityReceived), coreValue(receipt.note), coreValue(receipt.createdAt ? dateLabel(String(receipt.createdAt).slice(0, 10)) : null)];
  })) : `<p>${t('shpReceiptsEmpty')}</p>`;
  return html + '</section>';
}
function showShipmentForm() {
  return purchaseOrderDialog('shpNew', async (selected, user) => {
    // The list contract has no package membership; read every shipment detail, without a status filter.
    const [packages, headers] = await Promise.all([freshApi.listPackages({ siteId: selected }), freshApi.listShipments({ siteId: selected })]);
    const shipments = await Promise.all(headers.map(row => freshApi.getShipment(row.id)));
    if (packages.some(row => row.siteId !== selected) || shipments.some(row => row.siteId !== selected)) throw new Error('forbidden');
    const taken = new Set(shipments.flatMap(row => row.packages.map(pkg => pkg.id)));
    const available = packages.filter(pkg => !taken.has(pkg.id));
    if (!available.length) return `<p>${t('shpNoPackages')}</p>`;
    return purchaseOrderFormMarkup('shp-form', selected, user, '', '', `<div class="form-grid">${field('shpNumber', 'shipmentNo', '', { required: true, max: 80 })}${field('shpCarrier', 'carrier', '', { max: 200 })}${field('shpShippedOn', 'shippedOn', '', { type: 'date' })}${field('shpExpectedOn', 'expectedOn', '', { type: 'date' })}${field('poNotes', 'notes', '', { type: 'textarea', full: true, max: 10000 })}</div><fieldset class="shipment-packages"><legend>${t('shpChoosePackages')}</legend>${available.map(pkg => `<label><input type="checkbox" name="packageIds" value="${esc(pkg.id)}" data-shipment-package> ${esc(pkg.packageNo)}</label>`).join('')}</fieldset><p class="note">${t('shpPackagesRequired')}</p>`);
  });
}
function showShipmentTransition(id) {
  return purchaseOrderDialog('shpAdvance', async (selected, user) => {
    const shipment = await freshApi.getShipment(id);
    if (shipment.siteId !== selected) throw new Error('forbidden');
    const next = shipmentNextStatus(shipment);
    if (!next) return `<p>${t(shipment.status === 'arrived' ? 'shpReceiptRequired' : 'noTransitions')}</p>`;
    return purchaseOrderFormMarkup('shp-status-form', selected, user, id, '', `<p>${esc(shipment.shipmentNo)} ${shipmentStatus(shipment.status)}</p><p>${t('shpTransitionConfirm')}</p>${field('poNextStatus', 'status', next, { required: true, options: `<option value="${next}">${t(`shpStatus_${next}`)}</option>` })}${field('shpReceiptNote', 'note', '', { type: 'textarea', max: 10000 })}`);
  });
}
function showShipmentReceipt(id) {
  return purchaseOrderDialog('shpReceipt', async (selected, user) => {
    const shipment = await freshApi.getShipment(id);
    if (shipment.siteId !== selected) throw new Error('forbidden');
    if (shipment.status === 'received') return `<p>${t('shpStatusConflict')}</p>`;
    const packages = await Promise.all(shipment.packages.map(pkg => freshApi.getPackage(pkg.id)));
    if (packages.some(row => row.siteId !== selected)) throw new Error('forbidden');
    const orders = await Promise.all([...new Set(packages.map(pkg => pkg.purchaseOrderId))].map(orderId => freshApi.getPurchaseOrder(orderId)));
    if (orders.some(row => row.siteId !== selected)) throw new Error('forbidden');
    const packed = new Set(packages.flatMap(pkg => pkg.items.map(item => item.purchaseOrderItemId)));
    const options = orders.flatMap(order => order.items.filter(item => packed.has(item.id)).sort((a, b) => a.lineNo - b.lineNo).map(item => `<option value="${esc(item.id)}">${esc(`${order.poNo} · ${t('poLineNo')} ${item.lineNo} · ${item.description}`)}</option>`));
    if (!options.length) return `<p>${t('poItemsEmpty')}</p>`;
    return purchaseOrderFormMarkup('shp-receipt-form', selected, user, id, '', `<p>${esc(shipment.shipmentNo)}</p><div class="form-grid">${field('shpOrderLine', 'purchaseOrderItemId', '', { required: true, options: `<option value="">${t('shpChooseItem')}</option>` + options.join('') })}<label class="field"><span>${t('shpQuantityReceived')} *</span><input type="number" name="quantityReceived" required min="0" max="999999999.999" step="0.001"><small>${t('shpQuantityValidation')}</small></label>${field('shpReceiptNote', 'note', '', { type: 'textarea', full: true, max: 10000 })}</div>`);
  });
}
async function submitShipment(form, data) {
  const selected = form.dataset.site, user = session?.user.id, version = modalVersion;
  if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
  if (!purchaseOrderCanWrite() || selected !== siteId || form.dataset.user !== user) throw new Error('forbidden');
  let id = form.dataset.id;
  if (form.id === 'shp-form') {
    const packageIds = [...form.querySelectorAll('[data-shipment-package]:checked')].map(input => input.value);
    if (!packageIds.length) throw new Error('shpPackagesRequired');
    if (!data.shipmentNo.trim()) throw new Error('shpNumberRequired');
    if ((data.shippedOn && !validDate(data.shippedOn)) || (data.expectedOn && !validDate(data.expectedOn))) throw new Error('invalidDate');
    const saved = await api.createShipment({ siteId: selected, shipmentNo: data.shipmentNo.trim(), carrier: data.carrier.trim() || null,
      shippedOn: data.shippedOn || null, expectedOn: data.expectedOn || null, notes: data.notes || null, packageIds });
    id = saved.id;
  } else if (form.id === 'shp-status-form') {
    if (!SHIPMENT_STATUSES.includes(data.status)) throw new Error('shpStatusConflict');
    await api.transitionShipment(id, data.status, data.note || null);
  } else if (form.id === 'shp-receipt-form') {
    if (!data.purchaseOrderItemId) throw new Error('shpChooseItem');
    if (!/^\d+(?:\.\d{1,3})?$/.test(data.quantityReceived) || Number(data.quantityReceived) > 999999999.999) throw new Error('shpQuantityValidation');
    await api.addShipmentReceipt(id, { purchaseOrderItemId: data.purchaseOrderItemId, quantityReceived: data.quantityReceived, note: data.note || null });
  } else return;
  if (session?.user.id !== user) return;
  const cache = coreCache.get(selected);
  cache?.delete('shipments'); cache?.delete(`shipment:${id}`);
  cache?.delete('packages');
  if (selected !== siteId || version !== modalVersion || !moduleVisible('logistics')) return;
  closeModal(); coreResource('shipments'); coreResource('packages'); render(); toast(t('shpSaved'));
}

function renderTools() {
  const all = coreData('tools'), filter = coreFilters.tools, canWrite = permissions().tools;
  const canReconcile = canReconcileTools();
  const rows = filterTools(all, filter), companies = toolCompanies(all);
  let html = `<div class="toolbar core-toolbar">${coreSelect('company', 'toolCompany', companies.map(company => [company, company]), filter.company, 'toolAllCompanies')}${coreSelect('status', 'status', TOOL_STATUSES.map(status => [status, t(toolStatusLabelKey(status))]), filter.status, 'allStatuses')}</div>`;
  html += rows.length ? coreTable(['toolName', 'toolCode', 'toolCompany', 'toolStatus', 'toolLocation', ...(canWrite ? ['coreActions'] : [])], rows.map(row => [
    `<strong>${esc(row.name)}</strong>`, coreValue(row.code), coreValue(row.company) + (row.companyId ?
      `<br><small>${esc(row.companyLabel)} · ${esc(toolCompanyRelationship(row.companyRelationship))}${row.companyArchivedAt ? ' · ' + esc(t('toolCompanyArchived')) : ''}</small>` : ''),
    coreStatus(row.status, t(toolStatusLabelKey(row.status))), coreValue(row.location),
    ...(canWrite ? [`<div class="tool-actions">${button('edit', 'tool-edit', `data-id="${esc(row.id)}"`, 'small')}${
      canReconcile ? button('toolCompanyLink', 'tool-company', `data-id="${esc(row.id)}"`, 'small') : ''
    }${button('coreDelete', 'tool-delete', `data-id="${esc(row.id)}"`, 'danger small')}</div>`] : []),
  ])) : empty('toolEmpty', 'toolEmptyHint');
  return html;
}
function certificationStatusBadge(status) {
  return `<span class="badge cert-status cert-status-${esc(status)}">${esc(t(certStatusLabelKey(status)))}</span>`;
}
// Read-only alert fed by /api/certifications/expiring: no write path, no empty state of its own.
function renderCertificationsExpiring(names) {
  const state = expiringPanelState(coreData('certificationsExpiring'));
  if (!state.visible || !state.rows.length) return '';
  const employees = new Map((names ? coreData('employees') : []).map(employee => [employee.id, employee]));
  const items = state.rows.map(row => `<li><strong>${esc(row.name)}</strong>${
    names && employees.has(row.employeeId) ? ` · ${esc(employeeLabel(employees.get(row.employeeId)))}` : ''
  } · ${coreDate(row.expiresOn)} · ${certDaysLeft(row)} ${certificationStatusBadge(row.status)}</li>`).join('');
  const more = state.hiddenCount > 0 ? `<p class="note">${esc(t('certExpiringMore').replace('{count}', String(state.hiddenCount)))}</p>` : '';
  return `<section class="panel panel-body"><h3>${t('certExpiringTitle')}</h3><ul>${items}</ul>${more}</section>`;
}
function certDaysLeft(row) {
  if (row.daysLeft == null) return t('coreUnknown');
  if (row.daysLeft < 0) return `<span class="cert-overdue">${esc(t('certDaysOverdue').replace('{days}', String(Math.abs(row.daysLeft))))}</span>`;
  return esc(t('certDaysLeft').replace('{days}', String(row.daysLeft)));
}
function renderCertifications() {
  const names = moduleVisible('workforce_names');
  const all = coreData('certifications'), employees = names ? coreData('employees') : [];
  const filter = { ...coreFilters.certifications, ...(!names && { employee: '' }) }, canWrite = permissions().certificationWrite;
  // An exception target selects its row the way a Today point selects a task: the
  // selection wins over the list filters without overwriting them, and the origin
  // banner offers the way back. A target the loaded list does not carry falls back
  // to the ordinary filtered list rather than to an empty table.
  const origin = typeof originContext === 'object' && originContext?.source === 'exceptions'
    && originContext.targetView === 'certifications' && originContext.targetId ? originContext : null;
  const selected = origin ? all.filter(cert => cert.id === origin.targetId) : [];
  const rows = selected.length ? selected : filterCertifications(all, filter), counts = certificationCounts(all);
  const byEmployee = new Map(employees.map(employee => [employee.id, employee]));
  const kpis = [['certExpired', counts.expired, 'cert-count-expired'], ['certExpiring', counts.expiring, 'cert-count-expiring'],
    ['certValid', counts.valid, 'cert-count-valid'], ['certNoExpiry', counts.no_expiry, 'cert-count-no_expiry']]
    .map(([label, value, css]) => `<div class="panel panel-body"><span>${t(label)}</span><strong class="cert-count ${css}">${value}</strong></div>`).join('');
  let html = `<div class="core-kpis" role="status">${kpis}</div>`;
  html += renderCertificationsExpiring(names);
  html += `<p class="note">${t('certHint')}</p>`;
  html += `<div class="toolbar core-toolbar">${names ? coreSelect('employee', 'coreEmployee', employees.map(employee => [employee.id, employeeLabel(employee)]), filter.employee, 'coreAllEmployees') : ''}${coreSelect('category', 'certCategory', CERT_CATEGORIES.map(category => [category, t(certCategoryLabelKey(category))]), filter.category, 'certAllCategories')}${coreSelect('status', 'status', CERT_STATUSES.map(status => [status, t(certStatusLabelKey(status))]), filter.status, 'allStatuses')}</div>`;
  html += rows.length ? coreTable([...(names ? ['coreEmployee'] : []), 'certCategory', 'certName', 'certIssuer', 'certIssuedOn', 'certExpiresOn', 'certDays', 'status', ...(canWrite ? ['coreActions'] : [])],
    rows.map(row => [...(names ? [esc(employeeLabel(byEmployee.get(row.employeeId)))] : []), t(certCategoryLabelKey(row.category)), `<strong>${esc(row.name)}</strong>`,
      coreValue(row.issuer), coreDate(row.issuedOn), coreDate(row.expiresOn), certDaysLeft(row), certificationStatusBadge(row.status),
      ...(canWrite ? [`<div class="tool-actions">${button('edit', 'cert-edit', `data-id="${esc(row.id)}"`, 'small')}${button('coreDelete', 'cert-delete', `data-id="${esc(row.id)}"`, 'danger small')}</div>`] : [])])) : empty('certEmpty', 'certEmptyHint');
  return html;
}
function showCertificationForm() {
  if (!permissions().certificationWrite) return toast(t('forbidden'));
  const editing = certEditingId ? coreData('certifications').find(cert => cert.id === certEditingId) : null;
  const names = moduleVisible('workforce_names');
  if (!editing && !names) return toast(t('forbidden'));
  const employees = names ? coreData('employees') : [];
  const employeeOptions = employees.map(employee => `<option value="${esc(employee.id)}" ${(editing?.employeeId || '') === employee.id ? 'selected' : ''}>${esc(employeeLabel(employee))}</option>`).join('');
  const categoryOptions = CERT_CATEGORIES.map(category => `<option value="${category}" ${(editing?.category || 'qualification') === category ? 'selected' : ''}>${t(certCategoryLabelKey(category))}</option>`).join('');
  showModal(t(editing ? 'certEdit' : 'certAdd'), `<form id="cert-form" data-id="${esc(editing?.id || '')}"><div class="form-error" role="alert" tabindex="-1" hidden></div><div class="form-grid">${names ? field('coreEmployee', 'employeeId', editing?.employeeId || '', { required: true, options: employeeOptions }) : ''}${field('certCategory', 'category', editing?.category || 'qualification', { required: true, options: categoryOptions })}${field('certName', 'name', editing?.name || '', { required: true, max: 120 })}${field('certIssuer', 'issuer', editing?.issuer || '', { max: 200 })}${field('certIssuedOn', 'issuedOn', editing?.issuedOn || '', { type: 'date' })}${field('certExpiresOn', 'expiresOn', editing?.expiresOn || '', { type: 'date' })}${field('certOutcome', 'outcome', editing?.outcome || '', { max: 500, full: true })}${field('certNotes', 'notes', editing?.notes || '', { type: 'textarea', full: true, max: 2000 })}</div><div class="form-actions">${button('cancel', 'close-modal')}<button type="submit" class="primary">${t(editing ? 'certSaveChanges' : 'certSave')}</button></div></form>`);
}
function showCertificationDelete(id) {
  if (!permissions().certificationWrite) return toast(t('forbidden'));
  const row = coreData('certifications').find(cert => cert.id === id);
  if (!row) return toast(t('certNotFound'));
  const employee = moduleVisible('workforce_names') && coreData('employees').find(candidate => candidate.id === row.employeeId);
  showModal(t('certDelete'), `<form id="cert-delete-form" data-id="${esc(id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><p>${t('certDeleteConfirm')}</p><p><strong>${esc(row.name)}</strong>${employee ? ` · ${esc(employeeLabel(employee))}` : ''}${row.expiresOn ? ` · ${coreDate(row.expiresOn)}` : ''}</p><div class="form-actions">${button('cancel', 'close-modal')}<button type="submit" class="danger">${t('coreDelete')}</button></div></form>`);
}
async function submitCertification(form, data) {
  const selected = siteId, user = session?.user.id, version = modalVersion;
  if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
  if (!permissions().certificationWrite) throw new Error('forbidden');
  if (form.id === 'cert-delete-form') {
    await api.deleteCertification(form.dataset.id);
  } else {
    const input = { siteId: selected, employeeId: data.employeeId, category: data.category, name: data.name,
      issuer: data.issuer, issuedOn: data.issuedOn, expiresOn: data.expiresOn, outcome: data.outcome, notes: data.notes };
    if (form.dataset.id) await api.updateCertification(form.dataset.id, input);
    else await api.createCertification(input);
  }
  if (session?.user.id !== user) return;
  coreCache.get(selected)?.delete('certifications');
  coreCache.get(selected)?.delete('certificationsExpiring');
  if (selected !== siteId) return;
  if (version === modalVersion) closeModal();
  certEditingId = '';
  render();
  toast(t(form.id === 'cert-delete-form' ? 'certDeleted' : 'certSaved'));
}
function renderHseViewToggle() {
  return `<div class="toolbar"><div class="view-toggle">${[['register', 'hseRegister'], ['inspections', 'hseInspections']].map(([value, key]) => button(key, 'hse-view', `data-value="${value}" aria-pressed="${hseView === value}"`, hseView === value ? 'selected' : '')).join('')}</div></div>`;
}
const hseAssetDetail = { id: '', expanded: new Set() };
function openHseAssetDetail(id) {
  hseAssetDetail.id = id; hseAssetDetail.expanded.clear();
  render();
}
function backToHseInspections() {
  hseAssetDetail.id = ''; hseAssetDetail.expanded.clear();
  render();
}
function toggleHseInspection(id) {
  if (hseAssetDetail.expanded.has(id)) hseAssetDetail.expanded.delete(id);
  else hseAssetDetail.expanded.add(id);
  render();
}
function hseInspectionStatus(status) {
  const styles = { ok: ['closed', 'closed'], due_soon: ['high', 'review'], overdue: ['cert-status-expired', 'overdue'], failed: ['urgent', 'inspectionFailed'], never: ['inspection-never', 'inspectionNever'] };
  const [css, symbol] = styles[status] || styles.never;
  return `<span class="badge core-status inspection-status ${css}">${icon(symbol)}<span>${esc(t(inspectionStatusLabelKey(status)))}</span></span>`;
}
function hseReadBlock(entry, loadingKey = 'loading', errorKey) {
  if (entry.error) return `<p role="alert">${esc(errorKey ? t(errorKey) : errorMessage(entry.error))}</p>`;
  if (entry.pending) return `<p role="status">${t(loadingKey)}</p>`;
  return '';
}
function hseDueDate(value, frequencyVerified) {
  if (!value) return '—';
  return esc(dateLabel(value)) + (frequencyVerified === false ? ` <small class="note">${esc(t('hseFrequencyUnverified'))}</small>` : '');
}
function hseInspectionStatusActions(inspection, access) {
  if (inspection.supersededById || (inspection.status === 'submitted'
    && inspection.submittedById && inspection.submittedById === session?.user.id)) return [];
  return inspectionStatusActions(inspection.status, access);
}
function renderHseAssetDetail() {
  const asset = coreData('hseAssets').find(row => row.id === hseAssetDetail.id);
  if (!asset) return `<p role="alert">${t('hseAssetNotFound')}</p>`;
  const selected = siteId;
  const access = permissions();
  const templates = coreResource('hseInspectionTemplates', () => freshApi.listInspectionTemplates(selected));
  const family = templates.data?.templates.find(row => row.code === asset.templateCode);
  const history = coreResource(`hseInspectionHistory:${asset.id}`, () => freshApi.listInspections({ siteId: selected, assetId: asset.id }));
  const date = value => value ? esc(dateLabel(value)) : '—';
  let html = `<section class="panel hse-subject"><div class="panel-body"><h2>${esc(asset.name)}</h2>${asset.code ? `<small class="note hse-asset-code">${esc(asset.code)}</small>` : ''}
    <p class="note">${esc(family?.title ?? asset.templateTitle ?? '—')}${family?.reference ? `<br>${esc(family.reference)}` : ''}</p>
    ${family?.status === 'draft' || family?.draft ? `<p class="note">${t('hseAssetChecklistReview')}</p>` : ''}${hseReadBlock(templates)}
    <dl class="detail-grid"><div><dt>${t('status')}</dt><dd>${hseInspectionStatus(asset.status)}</dd></div><div><dt>${t('hseAssetLastInspection')}</dt><dd>${date(asset.lastInspectionOn)}</dd></div><div><dt>${t('hseAssetNextDue')}</dt><dd>${hseDueDate(asset.nextDueOn, asset.frequencyVerified ?? family?.frequency_verified)}</dd></div></dl>
    ${family ? `<p class="note">${family.items.length} ${t(family.items.length === 1 ? 'hseAssetCheck' : 'hseAssetChecks')}</p>` : ''}
    ${access.hseWrite && family ? button('hseInspectionNew', 'hse-inspection-new', '', 'primary') : ''}
    ${templates.data && !family ? `<p class="note">${t('hseInspectionTemplateMissing')}</p>` : ''}</div></section>
    <section class="panel section-gap hse-history" aria-labelledby="hse-history-title"><div class="panel-header"><h2 id="hse-history-title">${t('hseInspectionHistory')}</h2></div><div class="panel-body">`;
  html += hseReadBlock(history);
  if (history.data && !history.data.length) html += `<p>${t('hseInspectionEmpty')}</p>`;
  if (history.data?.length) html += sortInspections(history.data).map(row => {
    // Fetch the detail for the checklist tally, evidence and workflow controls.
    const detail = coreResource(`hseInspection:${row.id}`, () => freshApi.getInspection(row.id));
    const expanded = hseAssetDetail.expanded.has(row.id);
    const items = detail.data?.items;
    const tally = items ? inspectionTally(items) : null;
    const counts = tally ? [['ok', tally.ok], ['not_ok', tally.notOk], ['na', tally.na],
      ['not_verified', items.filter(item => item.result === 'not_verified').length]] : [];
    const resume = expanded && access.hseWrite && items?.some(inspectionPhotoRequired);
    const detailHtml = expanded && items ? `<ol class="hse-inspection-items">${items.map(item => `<li>
      <span>${esc(item.label)}</span> <span class="badge ${item.result === 'not_ok' ? 'urgent' : item.result === 'ok' ? 'closed' : ''}">${esc(t(inspectionItemResultLabelKey(item.result)))}</span>
      ${item.note ? `<p class="prewrap">${esc(item.note)}</p>` : ''}${hseInspectionEvidenceStatus(item)}</li>`).join('')}</ol>
      ${resume ? button('hseInspectionResumeEvidence', 'hse-inspection-resume-evidence', `data-id="${esc(row.id)}"`) : ''}
      ${attachmentSection('hse_inspection', row.id)}` : '';
    const outcome = row.computedOutcome ?? row.outcome;
    const outcomeStyle = { pass: 'closed', pass_with_notes: 'high', fail: 'urgent' }[outcome] || '';
    const outcomeLabel = row.outcomeSource === 'computed' ? 'hseInspectionComputedOutcome' : 'hseInspectionRecordedOutcome';
    const declaration = row.declaredOutcome ? esc(t(inspectionOutcomeLabelKey(row.declaredOutcome))) : '—';
    const { status, revision, supersedesId } = detail.data ?? row;
    const tone = { submitted: 'high', reviewed: 'closed', closed: 'closed' }[status];
    const workflow = status == null ? '' : `<span class="badge hse-inspection-workflow ${typeof tone === 'string' ? tone : ''}">${esc(t(inspectionWorkflowStatusLabelKey(status)))}</span>`;
    const revisionLabel = revision == null ? '' : t('hseInspectionRevision').replace('{revision}', String(revision));
    const supersedes = supersedesId ? t('hseInspectionSupersedes').replace('{revision}', String(revision - 1)) : '';
    const actions = detail.data && !detail.pending && !detail.error && !row.supersededById
      ? hseInspectionStatusActions(detail.data, access) : [];
    const data = `data-id="${esc(row.id)}"`;
    return `<article class="hse-history-row"><h3><button type="button" data-command="hse-inspection-toggle" data-id="${esc(row.id)}" aria-expanded="${expanded}" aria-controls="hse-inspection-${esc(row.id)}">${date(row.performedOn)}</button></h3>
      <dl class="detail-grid"><div><dt>${t('hseInspectionPerformer')}</dt><dd>${coreValue(row.performedBy)}</dd></div><div><dt>${t('hseInspectionRole')}</dt><dd>${coreValue(row.performerRole)}</dd></div><div><dt>${t('hseInspectionMode')}</dt><dd>${esc(t(inspectionModeLabelKey(row.mode)))}</dd></div><div><dt>${t(outcomeLabel)}</dt><dd class="hse-inspection-outcome"><span class="badge ${outcomeStyle}">${esc(t(inspectionOutcomeLabelKey(outcome)))}</span>${workflow}</dd></div><div><dt>${t('hseInspectionDeclaredOutcome')}</dt><dd>${declaration}</dd></div><div><dt>${t('hseAssetNextDue')}</dt><dd>${hseDueDate(row.nextDueOn, row.frequencyVerified)}</dd></div></dl>
      ${revisionLabel ? `<p class="note">${esc(revisionLabel)}${supersedes ? ` · ${esc(supersedes)}` : ''}</p>` : ''}
      ${row.notes ? `<p class="prewrap">${esc(row.notes)}</p>` : ''}
      ${tally ? `<p class="note hse-inspection-tally">${counts.map(([result, count]) => `${esc(t(inspectionItemResultLabelKey(result)))}: ${count}`).join(' · ')}</p>` : hseReadBlock(detail)}
      <div class="hse-inspection-actions">${actions.map(({ to }) => button(`hseInspectionAction_${to}`, 'hse-inspection-status', `${data} data-to="${to}"`)).join('')}
        ${button('history', 'hse-inspection-history', data)}</div>
      <div id="hse-inspection-${esc(row.id)}"${expanded ? '' : ' hidden'}>${detailHtml}${expanded ? renderHseFindings(selected, row.id, Boolean(items)) : ''}</div></article>`;
  }).join('');
  return html + '</div></section>';
}
function renderHseFindings(selected, inspectionId, detailLoaded) {
  const entry = coreResource(`hseFindings:${inspectionId}`, () => freshApi.listFindings({ siteId: selected, inspectionId }));
  const access = permissions();
  const findings = entry.data ?? [];
  return `<section class="hse-findings" aria-labelledby="hse-findings-${esc(inspectionId)}">
    <div class="hse-finding-actions"><h4 id="hse-findings-${esc(inspectionId)}">${t('hseFindings')}</h4>
      ${access.hseWrite && detailLoaded ? button('hseFindingNew', 'hse-finding-new', `data-id="${esc(inspectionId)}"`, 'primary') : ''}</div>
    ${hseReadBlock(entry, 'hseFindingsLoading', 'hseFindingsError')}
    ${entry.data && !findings.length ? `<p>${t('hseFindingsEmpty')}</p>` : ''}
    ${findings.map(finding => renderHseFinding(finding, inspectionId, access)).join('')}
  </section>`;
}
function renderHseFinding(finding, inspectionId, access) {
  const { item, task, deviation, hseEvent, kind, severity, status, revision, description, supersedesId } = finding;
  const data = `data-id="${esc(finding.id)}" data-inspection-id="${esc(inspectionId)}"`;
  const revisionLabel = t('hseFindingRevision').replace('{revision}', String(revision));
  const supersedes = supersedesId ? t('hseFindingSupersedes').replace('{revision}', String(revision - 1)) : '';
  const linked = [
    task && ['hseFindingLinkedTask', [task.title, t(taskKindLabelKey(task.kind)), t(STATUSES.includes(task.status) ? task.status : 'coreUnknown'), task.dueDate && dateLabel(task.dueDate)]],
    deviation && ['hseFindingLinkedDeviation', [deviation.deviationNo, deviation.title, t(DEVIATION_STATUSES.includes(deviation.status) ? deviationStatusLabelKey(deviation.status) : 'coreUnknown')]],
    hseEvent && ['hseFindingLinkedEvent', [hseEvent.eventNo, t(HSE_TYPES.includes(hseEvent.type) ? `hseType_${hseEvent.type}` : 'coreUnknown'),
      t(findingSeverityLabelKey(hseEvent.severity)), hseEvent.occurredOn && dateLabel(hseEvent.occurredOn)]],
  ].filter(Boolean);
  const tone = ({ open: 'urgent', actioned: 'high', verified: 'closed', closed: 'closed' })[status];
  return `<article class="hse-finding-card">
    <h5>${esc(item.label)}</h5>
    <div class="hse-finding-meta">
      <span>${t(findingKindLabelKey(kind))}</span>
      <span>${t('hseSeverity')} · ${t(findingSeverityLabelKey(severity))}</span>
      <span class="badge hse-finding-status ${typeof tone === 'string' ? tone : ''}">${t(findingStatusLabelKey(status))}</span>
    </div>
    <p class="prewrap">${esc(description)}</p>
    <p class="note">${esc(revisionLabel)}${supersedes ? ` · ${esc(supersedes)}` : ''}</p>
    ${kind === 'immediate_danger' && finding.stopWorkDeclared ? `<p><strong>${t('hseFindingStopWorkDeclared')}</strong></p>` : ''}
    ${linked.length ? `<dl class="hse-finding-links">${linked.map(([label, parts]) => `<div><dt>${t(label)}</dt><dd>${esc(parts.filter(Boolean).join(' · '))}</dd></div>`).join('')}</dl>` : ''}
    <div class="hse-finding-actions">${findingStatusActions(status, access).map(({ to }) =>
      button(`hseFindingAction_${to}`, 'hse-finding-status', `${data} data-to="${to}"`)).join('')}
      ${button('history', 'hse-finding-history', data)}</div>
  </article>`;
}
function hseAssetCategoryLabel(category) {
  const key = `inspectionCategory_${category}`;
  return Object.hasOwn(messages[language], key) ? t(key) : category || '—';
}
function renderHseAssets() {
  const all = coreData('hseAssets'), canWrite = permissions().hseWrite;
  const rows = sortHseAssets(filterHseAssets(all, hseAssetFilters), hseAssetOrder);
  const counts = hseAssetCounts(rows);
  const categories = [...new Set(all.map(row => row.category).filter(Boolean))]
    .map(category => [category, hseAssetCategoryLabel(category)])
    .sort((a, b) => a[1].localeCompare(b[1], language));
  const summary = ['overdue', 'due_soon', 'failed', 'never', 'ok'].filter(status => counts[status])
    .map(status => `${counts[status]} ${t(`inspectionCount_${status}${counts[status] === 1 ? 'One' : 'Many'}`)}`).join(', ');
  let html = `<div class="toolbar core-toolbar">${coreSelect('category', 'hseAssetCategory', categories, hseAssetFilters.category, 'hseAssetAllCategories')}${coreSelect('status', 'status', INSPECTION_STATUSES.map(status => [status, t(inspectionStatusLabelKey(status))]), hseAssetFilters.status, 'hseAssetAllStatuses')}${coreSelect('order', 'hseAssetOrder', [['due', t('hseAssetOrderDue')], ['name', t('hseAssetOrderName')], ['last', t('hseAssetOrderLast')]], hseAssetOrder)}</div>`;
  html += `<p class="note" role="status">${counts.total} ${t(counts.total === 1 ? 'hseAssetSubject' : 'hseAssetSubjects')}${summary ? ` — ${summary}` : ''}</p>`;
  if (!all.length) return html + `<p class="empty">${t('hseAssetEmpty')} ${canWrite ? button('hseAssetAdd', 'hse-asset-new', '', 'primary') : ''}</p>`;
  if (!rows.length) return html + `<p class="empty">${t('hseAssetFilteredEmpty')} ${button('clearFilters', 'hse-assets-clear')}</p>`;
  // The category repeats the family name in almost every case: it stays in the filter, not in a column.
  return html + coreTable(['hseAssetName', 'hseAssetFamily', 'hseAssetLastInspection', 'hseAssetNextDue', 'status', ...(canWrite ? ['coreActions'] : [])], rows.map(row => {
    return [
      `<div>${coreDetailButton('hseAssets', row, row.name)}${row.code ? `<small class="note hse-asset-code">${esc(row.code)}</small>` : ''}${row.active === false || row.active === 0 ? `<span class="badge">${t('hseAssetInactive')}</span>` : ''}</div>`,
      `<small class="note">${esc(row.templateTitle ?? '—')}</small>`,
      row.lastInspectionOn ? esc(dateLabel(row.lastInspectionOn)) : '—', hseDueDate(row.nextDueOn, row.frequencyVerified),
      hseInspectionStatus(row.status),
      ...(canWrite ? [button('edit', 'hse-asset-edit', `data-id="${esc(row.id)}"`, 'small')] : []),
    ];
  }));
}
function hseInspectionMessage(error) {
  const key = { INSPECTION_ITEMS_INCOMPLETE: 'hseInspectionIncomplete', INSPECTION_NA_NOTE_REQUIRED: 'hseInspectionNaNoteRequired',
    OUTCOME_CONTRADICTS_ITEMS: 'hseInspectionOutcomeMismatch', TEMPLATE_JURISDICTION_MISMATCH: 'hseInspectionTemplateMissing',
    TEMPLATE_VERSION_UNAVAILABLE: 'hseInspectionTemplateChanged', TEMPLATE_CODE_MISMATCH: 'hseInspectionTemplateChanged',
  }[error.code];
  return t(key ?? error.message);
}
function hseInspectionReviewMessage(error) {
  const key = {
    SELF_REVIEW_FORBIDDEN: 'hseInspectionSelfReviewForbidden',
    FINDINGS_OPEN: 'hseInspectionFindingsOpen',
    INVALID_TRANSITION: 'hseInspectionInvalidTransition',
    INSPECTION_NOT_FOUND: 'hseFindingInspectionNotFound',
  }[error.code];
  return key ? t(key) : errorMessage(error);
}
function hseInspectionStatusAction(id, to) {
  const entry = coreCache.get(siteId)?.get(`hseInspection:${id}`);
  if (!entry?.data || entry.pending || entry.error) return;
  const action = hseInspectionStatusActions(entry.data, permissions()).find(action => action.to === to);
  if (action) return { ...action, assetId: entry.data.assetId };
}
function showHseInspectionStatusForm(id, to) {
  const action = hseInspectionStatusAction(id, to);
  if (!action) return;
  if (offline || !navigator.onLine) return toast(t('hseInspectionOffline'));
  showModal(t(`hseInspectionAction_${to}`), `<form id="hse-inspection-status-form" data-site="${esc(siteId)}" data-id="${esc(id)}" data-to="${to}" novalidate>
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    ${field('note', 'note', '', { type: 'textarea', required: action.requiresNote, max: 2000 })}
    ${formActions()}
  </form>`);
  $('#hse-inspection-status-form').inspectionUser = session.user.id;
}
async function submitHseInspectionStatus(form) {
  const { site: selected, id, to } = form.dataset;
  const user = form.inspectionUser, version = modalVersion;
  if (form.dataset.saving || selected !== siteId || user !== session?.user.id) return;
  const fail = key => formError(form, new Error(key), hseInspectionReviewMessage);
  if (offline || !navigator.onLine) return fail('hseInspectionOffline');
  const action = hseInspectionStatusAction(id, to);
  if (!action) return fail('forbidden');
  const note = form.elements.note.value.trim();
  if (action.requiresNote && !note) return fail('hseInspectionStatusNoteRequired');
  if (!form.reportValidity()) return;

  const current = () => version === modalVersion && selected === siteId && user === session?.user.id;
  const submit = form.querySelector('[type=submit]');
  form.dataset.saving = 'true';
  submit.disabled = true;
  form.querySelector('.form-error').hidden = true;
  try {
    await api.transitionInspection(id, { to, note });
    if (user !== session?.user.id) return;
    const cache = coreCache.get(selected);
    cache?.delete(`hseInspection:${id}`);
    cache?.delete(`hseInspectionHistory:${action.assetId}`);
    const active = current();
    if (active) closeModal();
    if (selected === siteId) render();
    if (active) toast(t('hseInspectionStatusSaved'));
  } catch (error) {
    if (current()) formError(form, error, hseInspectionReviewMessage);
  } finally {
    delete form.dataset.saving;
    submit.disabled = false;
  }
}
async function showHseInspectionHistory(id) {
  if (!permissions().hse) return;
  const title = t('hseInspectionAudit');
  const selected = siteId, user = session.user.id;
  const body = content => `<div class="hse-inspection-audit">${content}<div class="hse-inspection-actions">${button('close', 'close-modal')}</div></div>`;
  showModal(title, body(`<p role="status">${t('hseInspectionAuditLoading')}</p>`));
  const version = modalVersion;
  const current = () => version === modalVersion && selected === siteId && user === session?.user.id;
  try {
    const { history } = await freshApi.inspectionHistory(id);
    if (!current()) return;
    const status = value => t(inspectionWorkflowStatusLabelKey(value));
    const rows = history.map(({ action, at, actor, changes }) => {
      const change = changes.status;
      const summary = change && action !== 'create' ? `${status(change.from)} → ${status(change.to)}`
        : [t(action === 'create' ? 'auditCreated' : 'auditUpdated'), change && status(change)].filter(Boolean).join(' · ');
      const timestamp = Number.isFinite(Date.parse(at)) ? timeLabel(at) : at;
      return `<li class="event"><strong>${esc(summary)}</strong>
        <div class="event-meta"><time datetime="${esc(at)}">${esc(timestamp)}</time> · ${esc(actor || t('auditUnknownUser'))}</div>
        ${changes.note ? `<p>${esc(changes.note)}</p>` : ''}</li>`;
    }).join('');
    showModal(title, body(rows ? `<ol>${rows}</ol>` : `<p>${t('hseInspectionAuditEmpty')}</p>`));
  } catch {
    if (current()) showModal(title, body(`<p role="alert">${t('hseInspectionAuditError')}</p>`));
  }
}
function hseFindingMessage(error) {
  if (error.code === 'INVALID_TRANSITION') {
    return t(error.message === 'The person who raised or corrected the finding cannot verify it.'
      ? 'hseFindingIndependentVerification' : 'hseFindingInvalidTransition');
  }
  const key = {
    FINDING_NOT_FOUND: 'hseFindingNotFound',
    INSPECTION_NOT_FOUND: 'hseFindingInspectionNotFound',
    INSPECTION_ITEMS_UNKNOWN: 'hseFindingUnknownItem',
    FINDING_ITEM_RESULT_INVALID: 'hseFindingItemResultInvalid',
    FINDING_IMMEDIATE_DANGER_EVENT_REQUIRED: 'hseFindingEventRequired',
    FINDING_STOP_WORK_REQUIRED: 'hseFindingStopWorkRequired',
    IDEMPOTENCY_KEY_REUSED: 'hseFindingKeyReused',
  }[error.code];
  if (key) return t(key);
  if (error.status === 401 || error.status === 403 || error.status === 429 || error.code === 'NETWORK_ERROR') return errorMessage(error);
  if (Object.hasOwn(messages[language], error.message)) return hseInspectionMessage(error);
  return error.message || t('apiError');
}
function hseFindingOptions(values, labelKey) {
  return values.map(value => `<option value="${value}">${esc(t(labelKey(value)))}</option>`).join('');
}
function showHseFindingForm(inspectionId) {
  if (!permissions().hseWrite) return;
  if (offline || !navigator.onLine) return toast(t('hseInspectionOffline'));
  const inspection = coreCache.get(siteId)?.get(`hseInspection:${inspectionId}`)?.data;
  if (!inspection?.items.length) return;
  const preferred = inspection.items.find(item => ['not_ok', 'not_verified'].includes(item.result)) ?? inspection.items[0];
  const items = inspection.items.map(item => `<option value="${esc(item.itemCode)}"${item === preferred ? ' selected' : ''}>${esc(item.label)} · ${t(inspectionItemResultLabelKey(item.result))}</option>`).join('');
  const eventChoice = `<option value="">${t('hseFindingSelect')}</option>`;
  showModal(t('hseFindingNew'), `<form id="hse-finding-form" class="hse-finding-form" data-site="${esc(siteId)}" data-inspection-id="${esc(inspectionId)}" novalidate>
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <div class="form-grid">
      ${field('hseFindingItem', 'itemCode', '', { options: items, required: true, full: true })}
      ${field('kind', 'kind', '', { options: hseFindingOptions(FINDING_KINDS, findingKindLabelKey), required: true })}
      ${field('hseSeverity', 'severity', '', { options: hseFindingOptions(HSE_SEVERITIES, findingSeverityLabelKey), required: true })}
      ${field('hseFindingDescription', 'description', '', { type: 'textarea', required: true, full: true, max: 2000 })}
    </div>
    <label class="hse-finding-check"><input type="checkbox" name="addTask"> ${t('hseFindingAddTask')}</label>
    <fieldset data-finding-task hidden disabled><legend>${t('hseFindingCorrectiveTask')}</legend><div class="form-grid">
      ${field('title', 'taskTitle', '', { full: true, hint: 'hseFindingTaskTitleHint' })}
      ${field('assignee', 'executor', '', { required: true })}
      ${field('reviewer', 'verifier', '', { required: true })}
      ${field('due', 'dueDate', '', { type: 'date', required: true, full: true })}
    </div></fieldset>
    <fieldset data-finding-event hidden disabled><legend>${t('hseFindingLinkedEvent')}</legend>
      <label class="hse-finding-check"><input type="checkbox" name="stopWorkDeclared" required> ${t('hseFindingDeclareStopWork')} *</label>
      <div class="form-grid">
        ${field('hseType', 'eventType', '', { options: eventChoice + hseFindingOptions(HSE_MANUAL_TYPES, type => `hseType_${type}`), required: true })}
        ${field('hseSeverity', 'eventSeverity', '', { options: eventChoice + hseFindingOptions(HSE_SEVERITIES, findingSeverityLabelKey), required: true })}
        ${field('hseOccurredOn', 'occurredOn', '', { type: 'date', required: true, full: true })}
        ${field('hseLocation', 'location', '', { full: true, max: 200 })}
        ${field('hseMeasures', 'measures', '', { type: 'textarea', full: true, max: 2000 })}
      </div>
    </fieldset>
    ${formActions()}
  </form>`);
  const form = $('#hse-finding-form');
  form.findingUser = session.user.id;
  form.findingKey = crypto.randomUUID();
  const update = () => {
    const task = form.querySelector('[data-finding-task]');
    const event = form.querySelector('[data-finding-event]');
    task.hidden = task.disabled = !form.elements.addTask.checked;
    event.hidden = event.disabled = form.elements.kind.value !== 'immediate_danger';
  };
  form.addEventListener('change', update);
  update();
}
function hseFindingStatusAction(inspectionId, id, to) {
  const finding = coreCache.get(siteId)?.get(`hseFindings:${inspectionId}`)?.data?.find(row => row.id === id);
  return finding && findingStatusActions(finding.status, permissions()).find(action => action.to === to);
}
function showHseFindingStatusForm(inspectionId, id, to) {
  const action = hseFindingStatusAction(inspectionId, id, to);
  if (!action) return;
  if (offline || !navigator.onLine) return toast(t('hseInspectionOffline'));
  showModal(t(`hseFindingAction_${to}`), `<form id="hse-finding-status-form" class="hse-finding-form" data-site="${esc(siteId)}" data-inspection-id="${esc(inspectionId)}" data-id="${esc(id)}" data-to="${to}" novalidate>
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    ${field('note', 'note', '', { type: 'textarea', required: action.requiresNote, max: 2000 })}
    ${formActions()}
  </form>`);
  $('#hse-finding-status-form').findingUser = session.user.id;
}
async function submitHseFinding(form) {
  const { site: selected, inspectionId, id, to } = form.dataset;
  if (form.dataset.saving || selected !== siteId || form.findingUser !== session?.user.id) return;
  const fail = key => formError(form, new Error(key), hseFindingMessage);
  if (offline || !navigator.onLine) return fail('hseInspectionOffline');
  const creating = form.id === 'hse-finding-form';
  const action = creating ? null : hseFindingStatusAction(inspectionId, id, to);
  if (creating ? !permissions().hseWrite : !action) return fail('forbidden');
  let input;
  if (creating) {
    const controls = form.elements;
    const withTask = controls.addTask.checked;
    const immediateDanger = controls.kind.value === 'immediate_danger';
    if (!controls.description.value.trim()) return fail('hseFindingDescriptionRequired');
    if (withTask && (!controls.executor.value.trim() || !controls.verifier.value.trim())) return fail('hseFindingTaskPeopleRequired');
    if (immediateDanger && !controls.stopWorkDeclared.checked) return fail('hseFindingStopWorkRequired');
    if (immediateDanger && (!controls.eventType.value || !controls.eventSeverity.value)) return fail('hseFindingEventRequired');
    const data = dateFormData(form);
    if (!data || !form.reportValidity()) return;
    const { itemCode, kind, severity, description } = data;
    input = { siteId: selected, inspectionId, itemCode, kind, severity, description: description.trim() };
    if (withTask) input.task = {
      title: data.taskTitle.trim() || input.description,
      executor: data.executor.trim(), verifier: data.verifier.trim(), dueDate: data.dueDate,
    };
    if (immediateDanger) {
      input.stopWorkDeclared = true;
      input.hseEvent = { type: data.eventType, severity: data.eventSeverity, occurredOn: data.occurredOn };
      if (data.location.trim()) input.hseEvent.location = data.location.trim();
      if (data.measures.trim()) input.hseEvent.measures = data.measures.trim();
    }
  } else {
    const note = form.elements.note.value.trim();
    if (action.requiresNote && !note) return fail('hseFindingNoteRequired');
    if (!form.reportValidity()) return;
    input = { to, note };
  }

  const version = modalVersion, user = form.findingUser;
  const current = () => version === modalVersion && selected === siteId && user === session?.user.id;
  const submit = form.querySelector('[type=submit]');
  form.dataset.saving = 'true';
  submit.disabled = true;
  form.querySelector('.form-error').hidden = true;
  try {
    let result;
    if (creating) result = await api.createFinding(input, { idempotencyKey: form.findingKey });
    else await api.transitionFinding(id, input);
    if (user !== session?.user.id) return;
    coreCache.get(selected)?.delete(`hseFindings:${inspectionId}`);
    if (result?.hseEvent) coreCache.get(selected)?.delete('hse');
    if (current()) {
      closeModal();
      toast(t(creating ? 'hseFindingSaved' : 'hseFindingStatusSaved'));
    }
    if (selected === siteId) render();

    if (result?.task) {
      const taskId = result.task.id;
      const task = await freshApi.getTask(taskId).catch(async () => {
        if (user !== session?.user.id) return;
        const tasks = await freshApi.listTasks({ siteId: selected }).catch(() => []);
        return tasks.find(item => item.id === taskId);
      });
      if (task && user === session?.user.id) {
        rememberTask(task, { insert: true });
        if (selected === siteId) render();
      }
    }
  } catch (error) {
    if (current()) formError(form, error, hseFindingMessage);
  } finally {
    delete form.dataset.saving;
    submit.disabled = false;
  }
}
async function showHseFindingHistory(id) {
  if (!permissions().hse) return;
  const title = t('hseFindingHistory');
  const selected = siteId, user = session.user.id;
  const body = content => `<div class="hse-finding-history">${content}<div class="hse-finding-actions">${button('close', 'close-modal')}</div></div>`;
  showModal(title, body(`<p role="status">${t('hseFindingHistoryLoading')}</p>`));
  const version = modalVersion;
  const current = () => version === modalVersion && selected === siteId && user === session?.user.id;
  try {
    const { history } = await freshApi.findingHistory(id);
    if (!current()) return;
    const status = value => t(findingStatusLabelKey(value));
    const rows = history.map(({ action, at, actor, changes }) => {
      const change = changes.status;
      const summary = action === 'create' ? `${t('auditCreated')} · ${status(change)}`
        : `${status(change?.from)} → ${status(change?.to)}`;
      const timestamp = Number.isFinite(Date.parse(at)) ? timeLabel(at) : at;
      return `<li class="event"><strong>${esc(summary)}</strong>
        <div class="event-meta"><time datetime="${esc(at)}">${esc(timestamp)}</time> · ${esc(actor || t('auditUnknownUser'))}</div>
        ${changes.note ? `<p>${esc(changes.note)}</p>` : ''}</li>`;
    }).join('');
    showModal(title, body(rows ? `<ol class="hse-finding-audit">${rows}</ol>` : `<p>${t('hseFindingHistoryEmpty')}</p>`));
  } catch {
    if (current()) showModal(title, body(`<p role="alert">${t('hseFindingHistoryError')}</p>`));
  }
}
function hseInspectionEvidenceStatus(item) {
  if (item.evidenceMissing) return `<p class="note" data-evidence-missing="true">${t('hseInspectionEvidenceMissing')}</p>`;
  if (!item.evidenceAttachmentId) return '';
  const hash = state.attachments?.find(file => file.id === item.evidenceAttachmentId)?.content_sha256;
  return `<p class="note" data-evidence-missing="false">${t('hseInspectionEvidenceLinked')}${hash ? ` · SHA-256 <code>${esc(hash)}</code>` : ''}</p>`;
}
function hsePhotoControl(index, { guidance = false } = {}) {
  return `<div class="hse-check-photo" hidden>
    <p class="note">${t('hseInspectionEvidenceRequired')}</p>
    ${guidance ? `<p class="note">${t('hseAttachmentRule')}</p>` : ''}
    <label class="field" for="hse-photo-${index}"><span data-photo-picker-label>${t('addPhoto')}</span>
      <input id="hse-photo-${index}" type="file" accept="image/*" capture="environment" data-inspection-photo>
    </label>
    <p class="note" data-photo-error role="alert" hidden></p>
    <div class="hse-photo-preview" hidden>
      <img class="attachment-thumbnail" width="72" height="72" alt="">
      <span data-photo-filename></span>
      ${button('hseInspectionRemovePhoto', 'hse-inspection-remove-photo')}
    </div>
    <p class="note" data-photo-upload role="status" hidden></p>
  </div>`;
}
function setHsePhoto(row, file) {
  const preview = row.querySelector('.hse-photo-preview');
  const image = preview.querySelector('img');
  if (image.hasAttribute('src')) URL.revokeObjectURL(image.src);
  if (file) image.src = URL.createObjectURL(file);
  else {
    image.removeAttribute('src');
    row.querySelector('[data-inspection-photo]').value = '';
  }
  row.querySelector('[data-photo-picker-label]').textContent = t(file ? 'hseInspectionReplacePhoto' : 'addPhoto');
  preview.querySelector('[data-photo-filename]').textContent = file?.name ?? '';
  preview.hidden = !file;
  row.photo = file ? { file } : null;
}
function bindHsePhotoControls(form) {
  form.addEventListener('change', ({ target }) => {
    if (!target.matches('[data-inspection-photo]') || !target.files.length) return;
    const row = target.closest('[data-inspection-row]');
    const error = row.querySelector('[data-photo-error]');
    const file = target.files[0];
    if (!file.type.startsWith('image/') || !file.size || file.size > 15 * 1024 * 1024) {
      error.textContent = t('hseInspectionInvalidImage');
      error.hidden = false;
      target.value = '';
      return;
    }
    error.hidden = true;
    setHsePhoto(row, file);
    if (form.id === 'hse-inspection-evidence-form') updateHseEvidenceForm(form);
  });
}
function removeHsePhoto(target) {
  const row = target.closest('[data-inspection-row]');
  setHsePhoto(row, null);
  row.querySelector('[data-photo-error]').hidden = true;
  const form = target.closest('form');
  if (form.id === 'hse-inspection-evidence-form') updateHseEvidenceForm(form);
  row.querySelector('[data-inspection-photo]').focus();
}
async function showHseInspectionForm({ reload = false } = {}) {
  if (!permissions().hseWrite) return toast(t('forbidden'));
  if (offline || !navigator.onLine) return toast(t('hseInspectionOffline'));
  const selected = siteId, user = session?.user.id;
  const assetId = hseAssetDetail.id;
  showModal(t('hseInspectionNew'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const [{ templates }, assets] = await Promise.all([
      freshApi.listInspectionTemplates(selected),
      reload ? freshApi.listHseAssets({ siteId: selected }) : coreData('hseAssets'),
    ]);
    if (selected !== siteId || session?.user.id !== user || version !== modalVersion) return;
    const asset = assets.find(row => row.id === assetId);
    if (!asset) throw new Error('hseAssetNotFound');
    const family = templates.find(row => row.code === asset.templateCode);
    if (!family?.items.length) throw new Error('hseInspectionTemplateMissing');
    const options = (values, labelKey) => values.map(value => `<option value="${value}">${esc(t(labelKey(value)))}</option>`).join('');
    showModal(t('hseInspectionNew'), `<form id="hse-inspection-form" class="hse-stepper" data-site="${esc(selected)}" novalidate>
      <p id="hse-inspection-progress" role="status" aria-live="polite"></p>
      <div class="hse-form-scroll">
        <section data-inspection-step>
          ${family.status === 'draft' || family.draft ? `<p class="note">${t('hseAssetChecklistReview')}</p>` : ''}
          ${family.frequency_verified === false ? `<p class="note">${t('hseFrequencyUnverified')}</p>` : ''}
          <div class="form-grid">
            ${field('hseInspectionDate', 'performedOn', today(), { type: 'date', required: true })}
            ${field('hseInspectionPerformer', 'performedBy', session.user.name, { required: true, max: 200 })}
            <label class="field" for="field-performerRole"><span>${t('hseInspectionRole')} <small>(${t('optional')})</small></span><input id="field-performerRole" name="performerRole" maxlength="120" list="hse-inspection-roles"></label>
            <datalist id="hse-inspection-roles"><option value="${esc(t('hseInspectionRoleManager'))}"></option><option value="${esc(t('hseInspectionRoleTechnician'))}"></option></datalist>
            ${field('hseInspectionMode', 'mode', 'internal', { required: true, options: options(['internal', 'external'], inspectionModeLabelKey) })}
            <p class="note full" id="hse-inspection-external" hidden>${t('hseInspectionExternalHint')}</p>
            ${field('hseInspectionNotes', 'notes', '', { type: 'textarea', full: true, max: 2000 })}
          </div>
        </section>
        ${family.items.map((item, index) => `<section class="hse-inspection-check" data-inspection-step data-inspection-row="${index}" hidden>
          <h3 id="hse-check-label-${index}" tabindex="-1">${esc(item.label)}${item.critical === true ? ` <small class="note">(${esc(t('hseInspectionCriticalItem'))})</small>` : ''}</h3>
          <div class="hse-check-choices" role="group" aria-labelledby="hse-check-label-${index}">${['ok', 'not_ok', 'na', 'not_verified']
            .map(result => button(inspectionItemResultLabelKey(result), 'hse-inspection-result',
              `data-index="${index}" data-result="${result}" aria-pressed="false"${result === 'na' && item.na_allowed === false ? ' disabled' : ''}`)).join('')}</div>
          <p class="note" data-critical-unverified role="status" hidden>${esc(t('hseInspectionCriticalNotVerified').replace('{items}', () => item.label))}</p>
          <label class="field hse-check-note" hidden for="hse-check-note-${index}">
            <span>${t('hseInspectionItemNote')}</span><textarea id="hse-check-note-${index}" data-inspection-note="${index}" maxlength="2000"></textarea>
          </label>
          ${hsePhotoControl(index, { guidance: true })}
        </section>`).join('')}
        <section data-inspection-step hidden>
          <h3 tabindex="-1">${t('hseInspectionReview')}</h3>
          <p><strong>${t('hseInspectionComputedOutcome')}</strong> <output id="hse-inspection-computed" aria-live="polite">—</output></p>
          ${field('hseInspectionDeclaredOutcome', 'outcome', '', { required: true, options: `<option value="">${t('coreChoose')}</option>` + options(['pass', 'pass_with_notes', 'fail'], inspectionOutcomeLabelKey) })}
          <div id="hse-inspection-missing" role="status" aria-live="polite"></div>
          <div class="form-error" role="alert" tabindex="-1" hidden></div>
          ${button('hseInspectionReloadTemplate', 'hse-inspection-reload', 'data-inspection-reload hidden')}
        </section>
      </div>
      <div class="hse-form-footer">
        ${button('hseInspectionPrevious', 'hse-inspection-step', 'data-step="-1" hidden')}
        ${button('hseInspectionNext', 'hse-inspection-step', 'data-step="1"', 'primary')}
        <button type="submit" class="primary" aria-describedby="hse-inspection-missing" disabled>${t('save')}</button>
      </div></form>`, { inspection: true });
    const form = $('#hse-inspection-form');
    form.inspectionAsset = asset;
    form.inspectionUser = user;
    form.inspectionTemplate = { templateId: family.id, templateVersion: family.version };
    form.inspectionKey = crypto.randomUUID();
    form.inspectionStep = 0;
    form.inspectionItems = family.items.map(item => ({ ...item, result: '', note: '' }));
    bindHsePhotoControls(form);
    form.addEventListener('change', () => updateHseInspectionForm(form));
    form.addEventListener('input', event => {
      const index = event.target.dataset.inspectionNote;
      if (index === undefined) return;
      form.inspectionItems[Number(index)].note = event.target.value;
      updateHseInspectionForm(form);
    });
    updateHseInspectionForm(form);
  } catch (error) {
    if (selected === siteId && session?.user.id === user && version === modalVersion) showModal(t('hseInspectionNew'), `<p role="alert">${esc(hseInspectionMessage(error))}</p>${button('retry', reload ? 'hse-inspection-reload' : 'hse-inspection-new')}`);
  }
}
function updateHseInspectionForm(form) {
  const items = form.inspectionItems;
  const { answered, total, missing } = inspectionProgress(items);
  const { outcome, reasons } = inspectionSuggestion(items);
  const declaration = form.elements.outcome.value;
  const statusMessages = [];
  if (missing.length) statusMessages.push(t('hseInspectionMissing').replace('{count}', missing.length));
  for (const [code, key] of [['INSPECTION_NA_NOTE_REQUIRED', 'hseInspectionNaNoteItems'], ['INSPECTION_CRITICAL_NOT_OK', 'hseInspectionCriticalFailed'],
    ['INSPECTION_CRITICAL_NOT_VERIFIED', 'hseInspectionCriticalNotVerified']]) {
    const labels = reasons.filter(reason => reason.code === code).map(reason => items.find(item => item.code === reason.itemCode).label);
    if (labels.length) statusMessages.push(t(key).replace('{items}', () => labels.join(', ')));
  }
  const photosMissing = [...form.querySelectorAll('[data-inspection-row]')].filter((row, index) => inspectionPhotoRequired(items[index]) && !row.photo);
  if (photosMissing.length) statusMessages.push(t('hseInspectionEvidencePending').replace('{count}', photosMissing.length));
  if (outcome && !declaration) statusMessages.push(t('hseInspectionDeclareOutcome'));
  if (outcome && declaration && declaration !== outcome) statusMessages.push(t('hseInspectionOutcomeMismatch'));
  const ready = outcome !== null && declaration === outcome;
  const reviewing = form.inspectionStep === total + 1;
  const saving = Boolean(form.dataset.saving);
  const progress = form.querySelector('#hse-inspection-progress');
  const count = t('hseInspectionProgress').replace('{answered}', answered).replace('{total}', total);
  if (progress.textContent !== count) progress.textContent = count;
  const review = form.querySelector('#hse-inspection-missing');
  const status = statusMessages.map(message => `<p>${esc(message)}</p>`).join('');
  if (form.inspectionStatus !== status) {
    review.innerHTML = status;
    form.inspectionStatus = status;
  }
  const computed = form.querySelector('#hse-inspection-computed');
  const outcomeLabel = outcome ? t(inspectionOutcomeLabelKey(outcome)) : '—';
  if (computed.textContent !== outcomeLabel) computed.textContent = outcomeLabel;
  form.querySelector('#hse-inspection-external').hidden = form.elements.mode.value !== 'external';
  const previous = form.querySelector('[data-step="-1"]'), next = form.querySelector('[data-step="1"]');
  previous.hidden = form.inspectionStep === 0;
  previous.disabled = saving || Boolean(form.inspectionRequest);
  next.hidden = reviewing;
  const submit = form.querySelector('[type=submit]');
  submit.disabled = !reviewing || saving || !ready || Boolean(form.inspectionTemplateChanged);
  submit.textContent = t(form.inspectionRequest && !saving ? 'retry' : 'save');
  form.elements.outcome.disabled = saving || Boolean(form.inspectionRequest);
  return ready;
}
function stepHseInspection(form, direction) {
  if (form.dataset.saving || form.inspectionRequest) return;
  const step = form.inspectionStep + direction;
  const panels = form.querySelectorAll('[data-inspection-step]');
  if (step < 0 || step >= panels.length) return;
  if (form.inspectionStep === 0) {
    const { performedOn, performedBy } = form.elements;
    if (validateDateInput(performedOn) === null) { performedOn.focus(); return; }
    if (!performedBy.reportValidity()) return;
  }
  panels[form.inspectionStep].hidden = true;
  panels[step].hidden = false;
  form.inspectionStep = step;
  updateHseInspectionForm(form);
  (step === 0 ? form.elements.performedOn : panels[step].querySelector('h3')).focus();
  form.querySelector('.hse-form-scroll').scrollTop = 0;
}
function setHseInspectionResult(target) {
  const form = target.closest('#hse-inspection-form');
  if (!form || form.dataset.saving || form.inspectionRequest || target.disabled) return;
  const item = form.inspectionItems[Number(target.dataset.index)];
  item.result = target.dataset.result;
  const row = target.closest('[data-inspection-row]');
  row.querySelectorAll('[data-result]').forEach(control => control.setAttribute('aria-pressed', String(control === target)));
  row.querySelector('[data-critical-unverified]').hidden = !(item.critical === true && item.result === 'not_verified');
  const note = row.querySelector('.hse-check-note');
  const reasonRequired = item.result === 'na' && item.na_requires_reason !== false;
  note.hidden = item.result !== 'na' && item.result !== 'not_ok';
  note.querySelector('span').textContent = t(reasonRequired ? 'hseInspectionNaReason' : 'hseInspectionItemNote');
  note.querySelector('textarea').required = reasonRequired;
  const photoControl = row.querySelector('.hse-check-photo');
  photoControl.hidden = !inspectionPhotoRequired(item);
  if (photoControl.hidden && row.photo) setHsePhoto(row, null);
  row.querySelector('[data-photo-error]').hidden = true;
  updateHseInspectionForm(form);
}
function refreshHseInspection(saved, selected) {
  const cache = coreCache.get(selected);
  for (const key of ['hseAssets', `hseInspectionHistory:${saved.assetId}`, `hseInspection:${saved.id}`]) cache?.delete(key);
  if (selected !== siteId) return;
  if (hseAssetDetail.id === saved.assetId) hseAssetDetail.expanded.add(saved.id);
  render();
}
async function submitHseInspection(form) {
  if (form.dataset.saving || form.inspectionTemplateChanged) return;
  if (form.inspectionStep !== form.inspectionItems.length + 1) return stepHseInspection(form, 1);
  const selected = form.dataset.site, user = form.inspectionUser, version = modalVersion;
  if (offline || !navigator.onLine) {
    formError(form, new Error('hseInspectionOffline'), hseInspectionMessage);
    return;
  }
  if (selected !== siteId || user !== session?.user.id || !permissions().hseWrite) {
    formError(form, new Error('forbidden'), hseInspectionMessage);
    return;
  }
  try {
    if (!updateHseInspectionForm(form)) return;
    if (!form.inspectionRequest) {
      const fields = dateFormData(form);
      if (!fields) return;
      // An unconfirmed create must replay exactly the same body with its original key.
      form.inspectionRequest = { ...inspectionPayload({ asset: form.inspectionAsset, siteId: selected, fields, items: form.inspectionItems }),
        ...form.inspectionTemplate };
    }
    form.dataset.saving = 'true';
    form.querySelector('.form-error').hidden = true;
    updateHseInspectionForm(form);
    const saved = await api.createInspection(form.inspectionRequest, { idempotencyKey: form.inspectionKey });
    if (user !== session?.user.id) return;
    refreshHseInspection(saved, selected);
    if (selected !== siteId || version !== modalVersion) return;
    const files = new Map([...form.querySelectorAll('[data-inspection-row]')].flatMap((row, index) => {
      const item = form.inspectionItems[index];
      return row.photo && inspectionPhotoRequired(item) ? [[item.code, row.photo.file]] : [];
    }));
    if (saved.items.some(item => inspectionPhotoRequired(item) && files.has(item.itemCode))) {
      const evidenceForm = showHseEvidenceForm(saved, files);
      await submitHseEvidence(evidenceForm);
    } else {
      closeModal();
      const message = t('hseInspectionSaved').replace('{date}', saved.nextDueOn ? dateLabel(saved.nextDueOn) : t('noDue'));
      toast(saved.nextDueOn && saved.frequencyVerified === false ? `${message} ${t('hseFrequencyUnverified')}` : message);
    }
  } catch (error) {
    if (version === modalVersion && form.isConnected) {
      const uncertain = error.code === 'NETWORK_ERROR' || (error.code === 'INVALID_RESPONSE' && error.status < 300)
        || error.status === 408 || error.status >= 500;
      if (!uncertain) delete form.inspectionRequest;
      form.inspectionTemplateChanged = ['TEMPLATE_VERSION_UNAVAILABLE', 'TEMPLATE_CODE_MISMATCH'].includes(error.code);
      form.querySelector('[data-inspection-reload]').hidden = !form.inspectionTemplateChanged;
      formError(form, error, failure => uncertain ? t('hseInspectionRetryCreate') : hseInspectionMessage(failure));
    }
  } finally {
    delete form.dataset.saving;
    if (version === modalVersion && form.isConnected) updateHseInspectionForm(form);
  }
}
function resumeHseEvidence(id) {
  if (!permissions().hseWrite) return toast(t('forbidden'));
  if (offline || !navigator.onLine) return toast(t('hseInspectionOffline'));
  const saved = coreCache.get(siteId)?.get(`hseInspection:${id}`)?.data;
  if (saved?.items.some(inspectionPhotoRequired)) showHseEvidenceForm(saved);
}
function showHseEvidenceForm(saved, files = new Map()) {
  const items = saved.items.filter(inspectionPhotoRequired);
  showModal(t('hseInspectionResumeEvidence'), `<form id="hse-inspection-evidence-form" class="hse-stepper" data-site="${esc(siteId)}" novalidate>
    <p class="hse-evidence-heading" role="status">${t('hseInspectionSavedEvidence')}</p>
    <div class="hse-form-scroll">
      <div class="form-error" role="alert" tabindex="-1" hidden></div>
      <p class="note">${t('hseAttachmentRule')} ${t('hseAttachmentAlternative')}</p>
      ${items.map((item, index) => `<section class="hse-inspection-check" data-inspection-row="${index}">
        <h3>${esc(item.label)}</h3><div data-evidence-status></div>${hsePhotoControl(index)}
      </section>`).join('')}
    </div>
    <div class="hse-form-footer">${button('hseInspectionViewSaved', 'close-modal')}<button type="submit" class="primary">${t('save')}</button></div>
  </form>`, { inspection: true });
  const form = $('#hse-inspection-evidence-form');
  form.savedInspection = saved;
  form.inspectionUser = session.user.id;
  form.evidenceRows = [...form.querySelectorAll('[data-inspection-row]')];
  form.evidenceRows.forEach((row, index) => {
    row.evidenceCode = items[index].itemCode;
    const file = files.get(row.evidenceCode);
    if (file) setHsePhoto(row, file);
  });
  bindHsePhotoControls(form);
  updateHseEvidenceForm(form);
  return form;
}
function updateHseEvidenceForm(form) {
  const saving = Boolean(form.dataset.saving);
  let pending = false;
  for (const row of form.evidenceRows) {
    const item = form.savedInspection.items.find(item => item.itemCode === row.evidenceCode);
    row.querySelector('[data-evidence-status]').innerHTML = hseInspectionEvidenceStatus(item);
    row.querySelector('.hse-check-photo').hidden = !item.evidenceMissing;
    pending ||= item.evidenceMissing && Boolean(row.photo);
    row.querySelector('[data-inspection-photo]').disabled = saving || Boolean(row.photo?.attachment);
    row.querySelector('[data-command="hse-inspection-remove-photo"]').disabled = saving || Boolean(row.photo?.attachment);
  }
  const submit = form.querySelector('[type=submit]');
  submit.disabled = saving || !pending;
  submit.textContent = t(form.evidenceAttempted ? 'hseInspectionRetryEvidence' : 'save');
  form.querySelector('[data-command="close-modal"]').disabled = saving;
}
async function submitHseEvidence(form) {
  if (form.dataset.saving) return;
  const { site: selected } = form.dataset, user = form.inspectionUser, version = modalVersion;
  const current = () => user === session?.user.id && selected === siteId && version === modalVersion;
  const errorBox = form.querySelector('.form-error');
  const id = form.savedInspection.id;
  if (!current()) return;
  if (!permissions().hseWrite) { formError(form, new Error('forbidden'), hseInspectionMessage); return; }
  if (offline || !navigator.onLine) { formError(form, new Error('hseInspectionOffline'), hseInspectionMessage); return; }
  form.dataset.saving = 'true';
  errorBox.hidden = true;
  updateHseEvidenceForm(form);
  const links = [], errors = new Set();
  try {
    for (const row of form.evidenceRows) {
      if (!current()) return;
      const photo = row.photo;
      if (!photo || !form.savedInspection.items.some(item => item.itemCode === row.evidenceCode && item.evidenceMissing)) continue;
      const status = row.querySelector('[data-photo-upload]');
      status.hidden = false;
      try {
        if (!photo.attachment) {
          status.textContent = t('hseInspectionUploading');
          const { file } = photo;
          photo.attachment = await api.createAttachment({ site_id: selected, entity_type: 'hse_inspection', entity_id: id, filename: file.name, blob: file });
          if (!current()) return;
          if (!state.attachments.some(entry => entry.id === photo.attachment.id)) state.attachments.push(photo.attachment);
        }
        const hash = photo.attachment.content_sha256;
        status.textContent = hash ? `${t('hseInspectionChecksum')} ${hash}` : t('hseInspectionChecksumMissing');
        links.push({ code: row.evidenceCode, attachmentId: photo.attachment.id });
      } catch (error) {
        const message = `${t('hseInspectionUploadFailed')} ${hseInspectionMessage(error)}`;
        status.textContent = message;
        errors.add(message);
      }
    }
    if (links.length && current()) {
      try {
        form.savedInspection = await api.linkInspectionEvidence(id, { items: links });
      } catch (error) {
        errors.add(`${t('hseInspectionLinkFailed')} ${hseInspectionMessage(error)}`);
      }
    }
    if (!current()) return;
    refreshHseInspection(form.savedInspection, selected);
    if (errors.size) {
      formError(form, new Error([...errors].join(' ')), hseInspectionMessage);
    } else {
      closeModal();
      toast(t('hseInspectionSavedEvidence'));
    }
  } finally {
    delete form.dataset.saving;
    form.evidenceAttempted = true;
    if (current()) updateHseEvidenceForm(form);
  }
}
async function showHseAssetForm(id = '') {
  if (!permissions().hseWrite) return toast(t('forbidden'));
  if (offline || !navigator.onLine) return toast(t('coreOnlineOnly'));
  const selected = siteId, user = session?.user.id;
  const editing = id ? coreData('hseAssets').find(row => row.id === id) : null;
  if (id && !editing) return toast(t('hseAssetNotFound'));
  showModal(t(editing ? 'hseAssetEdit' : 'hseAssetAdd'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const { templates } = await freshApi.listInspectionTemplates(selected);
    if (selected !== siteId || session?.user.id !== user || version !== modalVersion) return;
    if (!templates.length && !editing) {
      showModal(t('hseAssetAdd'), `<p role="status">${t('hseNoJurisdictionTemplates')}</p>`);
      return;
    }
    const historical = editing && !templates.some(template => template.code === editing.templateCode);
    const retained = historical
      ? `<option value="${esc(editing.templateCode)}" selected>${esc(editing.templateTitle ?? editing.templateCode)}</option>` : '';
    const families = `<option value="">${t('coreChoose')}</option>` + retained
      + templates.map(template => `<option value="${esc(template.code)}" ${editing?.templateCode === template.code ? 'selected' : ''}>${esc(template.title)}</option>`).join('');
    showModal(t(editing ? 'hseAssetEdit' : 'hseAssetAdd'), `<form id="hse-asset-form" data-id="${esc(id)}" data-site="${esc(selected)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><div class="form-grid"><div>${field('name', 'name', editing?.name || '', { required: true, max: 200 })}<p id="hse-asset-name-error" class="form-error" role="alert" hidden></p></div>${field('hseAssetCode', 'code', editing?.code || '', { max: 60 })}${field('hseAssetFamily', 'templateCode', editing?.templateCode || '', { required: true, options: families })}${field('hseAssetNotes', 'notes', editing?.notes || '', { type: 'textarea', full: true, max: 2000 })}${editing ? `<label><input type="checkbox" name="active" ${editing.active ? 'checked' : ''}> ${t('hseAssetActive')}</label>` : ''}</div>${formActions()}</form>`);
    const form = $('#hse-asset-form');
    form.elements.name.setAttribute('aria-describedby', 'hse-asset-name-error');
    form.hseAssetOriginal = editing ? { name: editing.name, code: editing.code ?? '', templateCode: editing.templateCode, notes: editing.notes ?? '', active: Boolean(editing.active) } : null;
  } catch (error) {
    if (selected === siteId && session?.user.id === user && version === modalVersion) showModal(t(editing ? 'hseAssetEdit' : 'hseAssetAdd'), `<p role="alert">${esc(errorMessage(error))}</p>${button('retry', id ? 'hse-asset-edit' : 'hse-asset-new', `data-id="${esc(id)}"`)}`);
  }
}
function hseAssetFormError(form, error) {
  if (['VALIDATION_ERROR', 'TEMPLATE_JURISDICTION_MISMATCH'].includes(error.code)) {
    const target = form.querySelector('.form-error');
    target.textContent = error.message; target.hidden = false; target.focus();
    return;
  }
  if (error.code !== 'DUPLICATE_ASSET_NAME') return formError(form, error);
  const name = form.elements.name, target = form.querySelector('#hse-asset-name-error');
  target.textContent = t('hseAssetDuplicateName'); target.hidden = false;
  name.setAttribute('aria-invalid', 'true'); name.focus();
}
async function submitHseAsset(form, data) {
  const selected = form.dataset.site, user = session?.user.id, version = modalVersion;
  if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
  if (!permissions().hseWrite || selected !== siteId) throw new Error('forbidden');
  form.querySelector('.form-error').hidden = true;
  form.querySelector('#hse-asset-name-error').hidden = true;
  form.elements.name.removeAttribute('aria-invalid');
  const input = { name: data.name, code: data.code, templateCode: data.templateCode, notes: data.notes };
  if (form.dataset.id) {
    input.active = data.active === 'on';
    const changes = Object.fromEntries(Object.entries(input).filter(([key, value]) => value !== form.hseAssetOriginal[key]));
    await api.updateHseAsset(form.dataset.id, changes);
  } else await api.createHseAsset({ siteId: selected, ...input });
  form.reset(); delete form.hseAssetOriginal;
  if (session?.user.id !== user) return;
  coreCache.get(selected)?.delete('hseAssets');
  if (selected !== siteId) return;
  if (version === modalVersion) closeModal();
  render();
  toast(t('hseAssetSaved'));
}
function renderHse() {
  // Severity reads as glyph + word too: the HSE register shares the core chip
  // shape but its own vocabulary, so it does not reuse the status glyph map.
  const hseSeverityGlyphs = { low: '▽', medium: '◆', high: '▲', critical: '▲' };
  const hseSeverityBadge = severity => `<span class="badge core-status core-status-${esc(severity || 'unknown')}">${hseSeverityGlyphs[severity] ? `<span class="badge-glyph" aria-hidden="true">${hseSeverityGlyphs[severity]}</span> ` : ''}${esc(t(`hseSeverity_${severity}`))}</span>`;
  const all = coreData('hse'), filter = coreFilters.hse, canWrite = permissions().hseWrite;
  const rows = filterHseEvents(all, filter), counts = hseCounts(all);
  const kpis = [...HSE_TYPES, 'total'].map(type => `<div class="panel panel-body"><span>${t(type === 'total' ? 'hseTotal' : `hseType_${type}`)}</span><strong class="cert-count">${counts[type]}</strong></div>`).join('');
  const period = [['from', 'hseFrom'], ['to', 'hseTo']].map(([key, label]) => `<label class="field core-filter"><span>${t(label)}</span>${dateInput(`hse-date-${key}`, filter[key], `data-core-filter="${key}"`)}</label>`).join('');
  let html = `<p class="note">${t('hsePrivacy')}</p><div class="core-kpis" role="status">${kpis}</div><p class="note">${t('hseSummaryHint')}</p>`;
  html += `<div class="toolbar core-toolbar">${coreSelect('type', 'hseType', HSE_TYPES.map(type => [type, t(`hseType_${type}`)]), filter.type, 'hseAllTypes')}${coreSelect('severity', 'hseSeverity', HSE_SEVERITIES.map(severity => [severity, t(`hseSeverity_${severity}`)]), filter.severity, 'hseAllSeverities')}<div class="hse-period-filters">${period}</div></div>`;
  if (filter.from && filter.to && filter.from > filter.to) return html + `<p role="alert">${t('hsePeriodInvalid')}</p>`;
  html += rows.length ? coreTable(['hseOccurredOn', 'hseEventNo', 'hseType', 'hseSeverity', 'hseLocation', 'hsePersons', 'hseMeasures', 'coreActions'], rows.map(row => [
    coreDate(row.occurredOn), coreValue(row.eventNo), t(`hseType_${row.type}`)
      + (['inspection', 'external_visit'].includes(row.type) && row.inspectionId && row.assetId
        ? ` ${button('hseInspectionOpen', 'hse-inspection-open', `data-inspection-id="${esc(row.inspectionId)}" data-asset-id="${esc(row.assetId)}"`, 'small')}` : ''),
    hseSeverityBadge(row.severity),
    coreValue(row.location), row.personsInvolved == null ? '—' : coreNumber(row.personsInvolved, 'count'), coreValue(row.measures),
    canWrite ? `<div class="tool-actions hse-actions">${button('edit', 'hse-edit', `data-id="${esc(row.id)}"`, 'small')}<span aria-hidden="true">·</span>${button('coreDelete', 'hse-delete', `data-id="${esc(row.id)}"`, 'danger small')}</div>`
      : button('attachments', 'hse-attachments', `data-id="${esc(row.id)}"`, 'small'),
  ])) : empty('hseEmpty', 'hseEmptyHint');
  return html;
}
function showHseAttachments(id) {
  if (!permissions().hse || !moduleVisible('hse') || !coreData('hse').some(row => row.id === id)) return;
  showModal(t('attachments'), attachmentSection('hse_event', id));
}
function showHseForm() {
  if (!permissions().hseWrite) return toast(t('forbidden'));
  const editing = hseEditingId ? coreData('hse').find(row => row.id === hseEditingId) : null;
  if (hseEditingId && !editing) return toast(t('hseNotFound'));
  const options = (values, prefix, selected) => values.map(value => `<option value="${value}" ${selected === value ? 'selected' : ''}>${t(`${prefix}_${value}`)}</option>`).join('');
  showModal(t(editing ? 'hseEdit' : 'hseAdd'), `<form id="hse-form" data-id="${esc(editing?.id || '')}"><div class="form-error" role="alert" tabindex="-1" hidden></div><p class="note">${t('hsePrivacy')}</p><div class="form-grid">${field('hseOccurredOn', 'occurredOn', editing?.occurredOn || '', { type: 'date', required: true })}${field('hseEventNo', 'eventNo', editing?.eventNo || '', { max: 120 })}${field('hseType', 'type', editing?.type || 'near_miss', { required: true, options: options(HSE_MANUAL_TYPES, 'hseType', editing?.type || 'near_miss') })}${field('hseSeverity', 'severity', editing?.severity || 'low', { required: true, options: options(HSE_SEVERITIES, 'hseSeverity', editing?.severity || 'low') })}${field('hseLocation', 'location', editing?.location || '', { max: 200 })}<label class="field"><span>${t('hsePersons')} <small>(${t('optional')})</small></span><input type="number" name="personsInvolved" min="0" max="2147483647" step="1" value="${esc(editing?.personsInvolved ?? '')}"><small>${t('hsePersonsHint')}</small></label>${field('hseMeasures', 'measures', editing?.measures || '', { type: 'textarea', full: true, max: 2000 })}${field('hseNotes', 'notes', editing?.notes || '', { type: 'textarea', full: true, max: 2000 })}</div>${formActions()}</form>${editing ? attachmentSection('hse_event', editing.id) : ''}`);
}
function showHseDelete(id) {
  if (!permissions().hseWrite) return toast(t('forbidden'));
  const row = coreData('hse').find(candidate => candidate.id === id);
  if (!row) return toast(t('hseNotFound'));
  showModal(t('hseDelete'), `<form id="hse-delete-form" data-id="${esc(id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><p>${t('hseDeleteConfirm')}</p><p><strong>${coreDate(row.occurredOn)}</strong> · ${esc(t(`hseType_${row.type}`))}${row.eventNo ? ` · ${esc(row.eventNo)}` : ''}</p><div class="form-actions">${button('cancel', 'close-modal')}<button type="submit" class="danger">${t('coreDelete')}</button></div></form>`);
}
async function submitHse(form, data) {
  const selected = siteId, user = session?.user.id, version = modalVersion;
  if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
  if (!permissions().hseWrite) throw new Error('forbidden');
  if (form.id === 'hse-delete-form') await api.deleteHseEvent(form.dataset.id);
  else {
    const input = { siteId: selected, eventNo: data.eventNo, type: data.type, severity: data.severity,
      occurredOn: data.occurredOn, location: data.location, personsInvolved: data.personsInvolved === '' ? null : Number(data.personsInvolved),
      measures: data.measures, notes: data.notes };
    if (form.dataset.id) await api.updateHseEvent(form.dataset.id, input);
    else await api.createHseEvent(input);
  }
  if (session?.user.id !== user) return;
  coreCache.get(selected)?.delete('hse');
  if (selected !== siteId) return;
  if (version === modalVersion) closeModal();
  hseEditingId = '';
  render(); toast(t(form.id === 'hse-delete-form' ? 'hseDeleted' : 'hseSaved'));
}
function renderImpacts() {
  const rows = filterSortRecords(coreData('impacts'), coreFilters.impacts, [{ key: 'createdAt', descending: true }]), totals = impactTotals(rows);
  return `<div class="core-kpis" role="status">${[['coreTotalClaim', totals.claimAmount, totals.missingClaim], ['coreTotalSettlement', totals.settlementAmount, totals.missingSettlement]].map(([label, amount, missing]) => `<div class="panel panel-body"><span>${t(label)}</span><strong class="money">${money(amount)}</strong>${missing ? `<small>${missing} ${t(missing === 1 ? 'coreMissingAmountOne' : 'coreMissingAmounts')}</small>` : ''}</div>`).join('')}</div><p class="note">${t('coreAmountsHint')}</p><div class="toolbar core-toolbar">${coreSelect('status', 'status', IMPACT_STATUSES.map(value => [value, t(value)]), coreFilters.impacts.status, 'allStatuses')}${coreSelect('result', 'coreResult', IMPACT_RESULTS.map(value => [value, t(value)]), coreFilters.impacts.result, 'coreAllResults')}</div>` +
    (rows.length ? coreTable(['title', 'status', 'coreClaimAmount', 'coreSettlementAmount', 'coreResult'], rows.map(row => [coreDetailButton('impacts', row), coreStatus(row.status, impactLabel(row.status)), money(row.claimAmount), money(row.settlementAmount), coreValue(row.result == null ? null : t(row.result))])) : empty('noResults', 'noResultsHint'));
}
function coreFields(row, fields) {
  return `<dl class="detail-grid core-details">${fields.map(([key, label = key, format]) => {
    const value = row[key];
    const content = format ? format(value) : ['status', 'result', 'priority'].includes(key) && value != null
      ? esc(t(value)) : typeof value === 'boolean' ? t(value ? 'coreYes' : 'coreNo') : coreValue(value);
    return `<div><dt>${t(label)}</dt><dd>${content}</dd></div>`;
  }).join('')}</dl>`;
}
function progressStepsSection(row) {
  const types = coreData('progressTypes') || [];
  const type = types.find(candidate => candidate.id === row.progressTypeId);
  const steps = row.steps || [], rights = permissions();
  let html = rights.steps ? `<form id="progress-hours-form" data-id="${esc(row.id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><label class="field">${t('corePlannedHours')}<input name="planned_hours" type="number" min="0" max="1000000" step="any" value="${row.plannedHours == null ? '' : esc(row.plannedHours)}"></label><p class="note">${t('corePlannedHoursHint')}</p><div class="form-actions"><button type="submit" class="primary">${t('save')}</button></div></form>`
    : `<p>${t('corePlannedHours')}: ${coreNumber(row.plannedHours, 'hours')}</p>`;
  html += `<h3>${t('coreProgressType')}</h3>`;
  html += type ? `<p><strong>${esc(type.name)}</strong> <span class="badge">${esc(type.code)}</span></p>` : `<p>${t('coreNoProgressType')}</p>`;
  if (steps.length) html += coreTable(['coreStep', 'coreDescription', 'coreWeight', 'coreStepPercent'],
    steps.map(step => [esc(step.code), coreValue(step.description), coreNumber(step.weight),
      step.percent == null ? t('coreUnknown') : `${coreNumber(step.percent, 'percent')}%`]));
  if (rights.steps && steps.length) html += `<form id="progress-steps-form" data-id="${esc(row.id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><h3>${t('coreRecordSteps')}</h3><div class="core-entry-grid">${steps.map(step => `<label class="field">${esc(step.code)}<input name="percent-${esc(step.id)}" type="number" min="0" max="100" step="1" value="${step.percent == null ? '' : esc(step.percent)}" placeholder="0"></label>`).join('')}</div><div class="form-actions"><button type="submit" class="primary">${t('coreSaveSteps')}</button></div></form>`;
  if (rights.assign) html += `<form id="progress-type-form" data-id="${esc(row.id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><label class="field">${t('coreAssignType')}<select name="progress_type_id"><option value="">${t('coreNoProgressType')}</option>${types.map(candidate => `<option value="${esc(candidate.id)}" ${candidate.id === row.progressTypeId ? 'selected' : ''}>${esc(`${candidate.code} · ${candidate.name}`)}</option>`).join('')}</select></label><div class="form-actions"><button type="submit" class="primary">${t('coreSaveType')}</button></div></form>`;
  return html;
}
// Assistant: one conversation at a time, kept in memory for the session.
const AI_SUGGESTIONS = {
  overview: ['aiSuggestOverview', 'aiSuggestOverviewHours', 'aiSuggestOverviewClaims'],
  tasks: ['aiSuggestTasks', 'aiSuggestTasksDue', 'aiSuggestTasksBlocked'],
  deviations: ['aiSuggestDeviations', 'aiSuggestDeviationsByArea', 'aiSuggestDeviationsOld'],
  progress: ['aiSuggestProgress', 'aiSuggestProgressBooked', 'aiSuggestProgressSections'],
  bookings: ['aiSuggestBookings', 'aiSuggestBookingsWeek', 'aiSuggestBookingsMissing'],
  impacts: ['aiSuggestImpacts', 'aiSuggestImpactsOpen', 'aiSuggestImpactsSettled'],
  diary: ['aiSuggestDiary', 'aiSuggestDiaryBlockers', 'aiSuggestDiaryWeek'],
};
const AI_MODULES = { deviations: 'deviations', site_progress_items: 'progress', cost_impacts: 'impacts' };
// P1.6: short in-context notice next to the input — what leaves the browser, to whom, and what
// must not be typed. It mirrors the server-side field filtering and promises no anonymisation.
const AI_NOTICE_KEYS = ['aiNoticeSent', 'aiNoticeRecipient', 'aiNoticeAvoid'];
function renderAssistantNotice() {
  const form = $('#ai-form');
  if (!form) return;
  let notice = $('#ai-notice');
  if (!notice) {
    notice = document.createElement('section');
    notice.id = 'ai-notice';
    notice.className = 'ai-notice';
    form.before(notice);
  }
  notice.setAttribute('aria-label', t('aiNoticeLabel'));
  notice.innerHTML = AI_NOTICE_KEYS.map(key => `<p>${esc(t(key))}</p>`).join('');
}
const assistantErrorKeys = {
  ASSISTANT_DISABLED: 'aiErrorDisabled', ASSISTANT_TIMEOUT: 'aiErrorTimeout',
  ASSISTANT_AUTH: 'aiErrorAuth', ASSISTANT_RATE_LIMITED: 'aiErrorRate',
  ASSISTANT_BUDGET_EXCEEDED: 'aiErrorBudget',
  ASSISTANT_UNAVAILABLE: 'aiErrorUnavailable', ASSISTANT_NOT_CONFIGURED: 'aiErrorUnavailable', NETWORK_ERROR: 'aiErrorUnavailable',
  ASSISTANT_CREDENTIAL_MISMATCH: 'assistantErrorCredentialMismatch',
  ASSISTANT_AUTHORIZATION_REQUIRED: 'aiErrorAuthorizationRequired',
  ASSISTANT_AUTHORIZATION_STALE: 'aiErrorAuthorizationStale',
};
function renderAssistant() {
  const panel = $('#ai-panel');
  panel.setAttribute('aria-label', t('aiTitle'));
  $('#ai-title').textContent = t('aiTitle');
  renderAssistantNotice();
  $('[data-command="ai-close"]').setAttribute('aria-label', t('close'));
  $('#ai-form [name=message]').placeholder = t('aiPlaceholder');
  const send = $('#ai-form button');
  send.textContent = t('aiSend');
  send.disabled = aiBusy;
  const error = $('#ai-error');
  error.hidden = !aiError;
  error.textContent = aiError ? (assistantErrorKeys[aiError.code] ? t(assistantErrorKeys[aiError.code]) : errorMessage(aiError)) : '';
  $('#ai-log').innerHTML = aiMessages.map(message => message.role === 'user'
    ? `<p class="ai-msg ai-user">${esc(message.content)}</p>`
    : `<div class="ai-msg ai-bot"><p>${esc(message.content).replace(/\n/g, '<br>')}</p>${
      (message.citations || []).length ? `<p class="ai-cites">${message.citations.map(cite => AI_MODULES[cite.family]
        ? `<button type="button" class="badge" data-command="core-detail" data-module="${AI_MODULES[cite.family]}" data-id="${esc(cite.id)}">${esc(cite.label)}</button>`
        : `<span class="badge">${esc(cite.label)}</span>`).join(' ')}</p>` : ''}</div>`).join('');
  $('#ai-log').scrollTop = $('#ai-log').scrollHeight;
  const suggestions = (AI_SUGGESTIONS[view] || []).map(key => t(key));
  $('#ai-suggestions').innerHTML = aiBusy ? `<p class="note">${t('aiThinking')}</p>`
    : (aiMessages.length ? '' : suggestions.map(text => `<button type="button" class="ai-chip" data-command="ai-suggest" data-text="${esc(text)}">${esc(text)}</button>`).join(''));
}
async function askAssistant(text) {
  if (!text || aiBusy || !assistantAvailable()) return;
  const transcript = aiMessages, selected = siteId, user = session.user.id;
  const isCurrent = () => transcript === aiMessages && selected === siteId && user === session?.user.id && assistantAvailable();
  transcript.push({ role: 'user', content: text });
  aiError = null;
  aiBusy = true; renderAssistant();
  try {
    const result = await api.assistantChat({ site_id: selected, view, language, messages: transcript.slice(-6) });
    if (isCurrent()) transcript.push({ role: 'assistant', content: result.reply, citations: result.citations });
  } catch (error) {
    if (!isCurrent()) return;
    if (error.code === 'ASSISTANT_DISABLED') {
      currentSite().assistant_enabled = false;
      renderAssistantChrome();
      applyAssistantUsage();
      toast(t('aiErrorDisabled'));
      return;
    }
    aiError = error;
  } finally {
    if (isCurrent()) { aiBusy = false; renderAssistant(); void loadAssistantUsage(); }
  }
}

// Import runs in two steps: a preview that writes nothing, then a confirmation bound to that preview.
let importPreview = null;
const canImport = () => ['owner', 'editor', 'demo_user'].includes(role());
const IMPORT_FAMILIES = ['employees', 'work_days', 'time_schedule', 'site_progress_items', 'deviations', 'daily_log'];
const formatImportAliases = aliases => aliases.map(alias => alias.replaceAll('\\', '\\\\').replaceAll(',', '\\,')).join(', ');
function parseImportAliases(input) {
  const aliases = [''];
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char === '\\' && [',', '\\'].includes(input[i + 1])) aliases[aliases.length - 1] += input[++i];
    else if (char === ',') aliases.push('');
    else aliases[aliases.length - 1] += char;
  }
  return aliases.map(alias => alias.trim());
}
const fileToBase64 = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.onerror = () => reject(new Error('invalidData'));
  reader.readAsDataURL(file);
});
function passkeyError(error) {
  const key = { WEBAUTHN_NOT_CONFIGURED: 'passkeyNotConfigured', LAST_CREDENTIAL: 'passkeyLastCredential', INVALID_CREDENTIALS: 'passkeyInvalid', NOT_FOUND: 'passkeyNotFound', REAUTHENTICATION_REQUIRED: 'passkeyReauthRequired', REAUTHENTICATION_FAILED: 'passkeyReauthFailed' }[error.code];
  if (key) return t(key);
  if (error.message?.startsWith('passkey')) return t(error.message);
  // Preserve unknown server failures, including their diagnostic code.
  return error.code && !['NETWORK_ERROR', 'INVALID_RESPONSE'].includes(error.code)
    ? `${errorMessage(error)} (${error.code}): ${error.message}` : errorMessage(error);
}
function passkeyFormError(form, error) {
  formError(form, error, passkeyError);
}

function localizeLogin(form) {
  const main = $('#main');
  main.querySelectorAll('[data-login-text]').forEach(element => {
    let value = t(element.dataset.loginText);
    if (element.dataset.loginDays !== undefined) value = value.replace('{days}', element.dataset.loginDays);
    element.textContent = value;
  });
  // The cover labels that assistive technology reads follow the same switch.
  main.querySelectorAll('[data-login-aria]').forEach(element => {
    element.setAttribute('aria-label', t(element.dataset.loginAria));
  });
  main.querySelectorAll('[data-login-href]').forEach(element => {
    element.href = { privacy: `/privacy?lang=${language}`, cookie: `/cookie-policy?lang=${language}`, conditions: `/condizioni?lang=${language}`, contact: contactHref() }[element.dataset.loginHref] || element.href;
  });
  // The monitor subtitle is composed from the operational day and the shift
  // label rather than from a message key: recompute it so the localized
  // date and shift label follow the language switch.
  main.querySelectorAll('.monitor-shift-sub').forEach(element => {
    const { date, shift } = operationalDay();
    element.textContent = `${dateLabel(date)} · ${t(shift)}`;
  });
  if (!form) return;
  form.querySelector('.password-toggle').setAttribute('aria-label',
    t(form.elements.password.type === 'password' ? 'showPassword' : 'hidePassword'));
  const error = form.querySelector('.form-error');
  if (!error.hidden) error.textContent = error.localizedMessage();
  updateLoginRetry(form);
}

// The cover CTA and the topbar link target the access panel in place: the panel
// is not a route, so the fragment never reaches the router, which would re-render
// the public cover and discard the credentials already typed.
function scrollToLoginPanel() {
  const panel = $('#login-panel');
  if (!panel) return false;
  panel.scrollIntoView({ block: 'start' });
  const email = panel.querySelector('#login-form [name=email]');
  // An empty field takes focus so keyboard users land in the form; a value the
  // user already typed keeps the focus where it is and is never touched.
  if (email && !email.value) email.focus({ preventScroll: true });
  return true;
}

function handleCoverLinkClick(event) {
  const link = event.target?.closest?.(`a[href="${LOGIN_PANEL_HASH}"]`);
  if (!link) return;
  event.preventDefault();
  scrollToLoginPanel();
}

function handleRouteChange() {
  // Arriving on the access panel keeps the current view and the form as typed.
  if (location.hash === LOGIN_PANEL_HASH) { scrollToLoginPanel(); return; }
  const next = location.hash.slice(1);
  // Back leaves the task selection behind. Keep only a navigation notice, not
  // the task ID, so Forward shows the general list and says why explicitly.
  const closedOrigin = view === 'tasks' && next === 'today' ? originSelection() : null;
  view = initialView({ width: window.innerWidth, hash: next ? `#${next}` : '#today' });
  const keepExceptionsOrigin = typeof originContext === 'object' && originContext?.source === 'exceptions' && originContext.targetView === view;
  if (view !== 'tasks') {
    if (closedOrigin) originContext = { source: 'today', returnTo: 'today', generalList: true };
    else if (!keepExceptionsOrigin && (view !== 'today' || originContext?.generalList !== true)) originContext = null;
  }
  if (view !== 'report') reportPrintIntent = null;
  // B1: return the content to the top on every view change and focus the main
  // region without letting the focus jump scroll the sticky top bar onto the
  // heading. The login-panel path above early-returns and keeps its scroll.
  closeModal(); render();
  if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
  $('#main').focus({ preventScroll: true });
  if (typeof openPendingExceptionDetail === 'function') openPendingExceptionDetail();
}

let loginRetryUntil = 0, loginRetryTimer;
function updateLoginRetry(form = $('#login-form')) {
  clearTimeout(loginRetryTimer);
  if (!form) return;
  const submit = form.querySelector('[type=submit]');
  const notice = form.querySelector('#login-rate-limit');
  const remainingMs = loginRetryUntil - Date.now();
  const remaining = Math.max(0, Math.ceil(remainingMs / 1000));
  submit.disabled = Boolean(form.dataset.saving) || remaining > 0;
  notice.hidden = remaining === 0;
  if (!remaining) {
    submit.textContent = t('login');
    return;
  }
  const minutes = Math.ceil(remaining / 60);
  const message = t(minutes === 1 ? 'loginRetryMinute' : 'loginRetryMinutes').replace('{minutes}', minutes);
  if (notice.textContent !== message) notice.textContent = message;
  const time = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
  submit.textContent = `${t('login')} (${time})`;
  loginRetryTimer = setTimeout(updateLoginRetry, remainingMs % 1000 || 1000);
}

async function passkeyLogin(discoverable) {
  const form = $('#login-form');
  if (!form || form.dataset.saving) return;
  const email = form.elements.email;
  if (!discoverable && !email.reportValidity()) return;
  form.dataset.saving = 'true';
  const controls = [...form.querySelectorAll('button')];
  controls.forEach(control => { control.disabled = true; });
  try {
    await accountLock(async () => {
      await flushLogout();
      await runPasskey(api, 'login', discoverable ? { discoverable: true } : { email: email.value.trim() });
      sessionExpiredNotice = false; await forgetActive(); clearSession(); accountChannel?.postMessage('changed'); deviceLockStatus = null;
    });
    await loadData({ signedIn: true }); await syncQueue();
  } catch (error) { if (form.isConnected) passkeyFormError(form, error); }
  finally {
    delete form.dataset.saving;
    controls.forEach(control => { control.disabled = false; });
    if (form.isConnected) updateLoginRetry(form);
  }
}
async function showPasskeySecurity() {
  if (!session) return;
  showModal(t('passkeySecurity'), `<div id="passkey-panel"><div class="form-error" role="alert" tabindex="-1" hidden></div><p role="status">${t('loading')}</p></div>`);
  const panel = $('#passkey-panel'), version = modalVersion, user = session.user.id;
  try {
    const rows = await api.listCredentials();
    if (!panel.isConnected || version !== modalVersion || session?.user.id !== user) return;
    panel.innerHTML = `<form data-passkey-action="register"><div class="form-error" role="alert" tabindex="-1" hidden></div><button type="submit" ${supportsPasskeys() ? '' : 'disabled'}>${t('passkeyAdd')}</button></form>${!supportsPasskeys() ? `<p>${t('passkeyUnsupported')}</p>` : ''}${rows.length ? rows.map(row => `<section class="passkey-card"><form data-passkey-action="rename" data-id="${esc(row.id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><label class="field">${t('passkeyName')}<input name="name" value="${esc(row.name)}" required maxlength="100"></label><p>${t('passkeyCreated')}: ${esc(timeLabel(row.created_at))}</p><p>${t('passkeyLastUsed')}: ${row.last_used_at ? esc(timeLabel(row.last_used_at)) : t('passkeyNever')}</p><button type="submit">${t('passkeyRename')}</button></form><form data-passkey-action="delete" data-id="${esc(row.id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><button type="submit" class="danger" aria-label="${esc(t('passkeyDelete') + ': ' + row.name)}">${t('passkeyDelete')}</button></form></section>`).join('') : `<p>${t('passkeyEmpty')}</p>`}<div class="heading-actions">${button('retry', 'passkey-refresh')}${button('close', 'close-modal')}</div>`;
    $('#modal').initialFormState = modalFormState();
    panel.querySelector('button:not(:disabled)')?.focus();
  } catch (error) {
    if (panel.isConnected && version === modalVersion) {
      panel.innerHTML = `<div class="form-error" role="alert" tabindex="-1">${esc(passkeyError(error))}</div>${button('retry', 'passkey-refresh')}`;
      panel.querySelector('[role=alert]').focus();
    }
  }
}
async function submitPasskeyForm(event) {
  const form = event.target;
  if (!form.dataset.passkeyAction) return;
  event.preventDefault();
  const panel = form.closest('#passkey-panel');
  if (panel.dataset.saving) return;
  const action = form.dataset.passkeyAction;
  if (action === 'delete' && !confirm(t('passkeyDeleteConfirm'))) return;
  panel.dataset.saving = 'true';
  const version = modalVersion, user = session?.user.id;
  const controls = [...panel.querySelectorAll('button, input')].filter(control => !control.disabled);
  const name = form.elements.name?.value.trim();
  controls.forEach(control => { control.disabled = true; });
  try {
    if (action === 'reauth') {
      // The password is sent only to the step-up route, then the rejected
      // action is retried once with the freshly confirmed session.
      await api.reauthenticate({ password: form.elements.password?.value || '' });
      if (form.dataset.retry === 'register') await runPasskey(api, 'register');
      else await api.deleteCredential(form.dataset.id);
    } else if (action === 'register') await runPasskey(api, 'register');
    else if (action === 'rename') await api.renameCredential(form.dataset.id, name);
    else await api.deleteCredential(form.dataset.id);
    if (version === modalVersion && session?.user.id === user && panel.isConnected) await showPasskeySecurity();
  } catch (error) {
    if (version !== modalVersion || !panel.isConnected) return;
    // Enrollment and removal need a recent confirmation: ask for it in place
    // instead of leaving the control failing with a raw server error.
    if (error?.code === 'REAUTHENTICATION_REQUIRED' && ['register', 'delete'].includes(action)) {
      panel.innerHTML = passkeyReauthContent(action, form.dataset.id);
      // The replaced content is the new baseline: Escape must still close the panel.
      $('#modal').initialFormState = modalFormState();
      panel.querySelector('input[name=password]')?.focus();
    } else passkeyFormError(form, error);
  }
  finally { delete panel.dataset.saving; controls.forEach(control => { control.disabled = false; }); }
}
// Fresh proof is required to enroll or remove an authenticator; the password
// form keeps the rejected action and retries it after the step-up.
function passkeyReauthContent(action, id) {
  return `<form data-passkey-action="reauth" data-retry="${esc(action)}"${id ? ` data-id="${esc(id)}"` : ''}><div class="form-error" role="alert" tabindex="-1" hidden></div><p>${esc(t('passkeyReauthRequired'))}</p><label class="field">${esc(t('passkeyReauthPassword'))}<input name="password" type="password" autocomplete="current-password" required maxlength="1024"></label><div class="heading-actions"><button type="submit" class="primary">${esc(t('passkeyReauthSubmit'))}</button>${button('close', 'close-modal')}</div></form>`;
}


function siteJurisdictionLabel(site) {
  const entry = state.jurisdictions?.find(row => row.code === site.jurisdiction);
  const label = entry?.[`label_${language}`] ?? site.jurisdiction;
  return site.jurisdiction_declared === false
    ? t('siteJurisdictionHistorical').replace('{jurisdiction}', () => label) : label;
}
function siteConfigurationFields(site) {
  const disabled = offline ? 'disabled' : '';
  const jurisdictionOptions = (state.jurisdictions ?? []).map(row =>
    `<option value="${esc(row.code)}" ${site?.jurisdiction_declared && site.jurisdiction === row.code ? 'selected' : ''}>${esc(row[`label_${language}`])}</option>`).join('');
  const keep = site?.jurisdiction && !site.jurisdiction_declared ? siteJurisdictionLabel(site) : t('coreChoose');
  // The reminder window is a per-site setting: creating a site keeps the column default.
  const reminder = site ? `<label class="field">${t('siteReminderDays')}<input type="number" name="certification_reminder_days" min="0" max="365" step="1" required value="${esc(String(site.certification_reminder_days ?? 5))}" ${disabled}><small>${t('siteReminderDaysHint')}</small></label>` : '';
  return `
    <label class="field">${t('siteJurisdiction')}<select name="jurisdiction" ${site ? '' : 'required'} ${disabled}><option value="">${esc(keep)}</option>${jurisdictionOptions}</select></label>
    <label class="field">${t('siteContentLanguage')}<select name="content_language" ${disabled}>
      <option value="">${t('siteLanguageUndeclared')}</option>
      <option value="it" ${site?.content_language === 'it' ? 'selected' : ''}>Italiano</option>
      <option value="en" ${site?.content_language === 'en' ? 'selected' : ''}>English</option>
    </select></label>
    <label class="field">${t('siteTimeZone')}<input name="time_zone" list="site-time-zones" value="${esc(site?.time_zone ?? '')}" required ${disabled}></label>
    <datalist id="site-time-zones"><option value="Europe/Rome">${t('siteZoneRome')}</option><option value="Europe/London">${t('siteZoneLondon')}</option><option value="UTC"></option></datalist>${reminder}`;
}
// The owner edits the window as a whole number of days; 0 switches the alerts off.
function siteReminderDays(value) {
  const text = value == null ? '' : String(value).trim();
  const days = Number(text);
  if (!text || !Number.isInteger(days) || days < 0 || days > 365) throw new Error('siteReminderDaysInvalid');
  return days;
}
function siteSettingsPayload(data) {
  return {
    ...(data.jurisdiction ? { jurisdiction: data.jurisdiction } : {}),
    content_language: data.content_language || null,
    time_zone: data.time_zone, day_cutoff_time: data.day_cutoff_time,
    certification_reminder_days: siteReminderDays(data.certification_reminder_days),
  };
}
function showSettingsForm() {
  let account = '';
  if (session) {
    const siteRole = role();
    account = `<section class="account-summary" aria-labelledby="account-heading">
      <h3 id="account-heading">${t('accountSection')}</h3>
      <p><strong>${esc(session.user.name)}</strong><br>${esc(session.user.email)}</p>
      <dl>
        <dt>${t('accountUserType')}</dt>
        <dd>${t(siteRole ? `responsibleRole_${siteRole}` : 'accountNoRole')} <small>${t('accountCurrentSite')}</small></dd>
      </dl>
      <div class="account-actions">${button('changePassword', 'change-password')}${button('passkeySecurity', 'passkey-security')}</div>
      ${accountSessionsMarkup()}
    </section>`;
  }
  const site = currentSite();
  const siteSettings = site && role() === 'owner' ? `<form id="site-settings-form" data-site="${esc(site.id)}">
    <h3>${t('siteSettings')} · ${esc(site.name)}</h3>
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <div class="form-grid">
      ${siteConfigurationFields(site)}
      <label class="field">${t('siteDayCutoff')}<input type="time" name="day_cutoff_time" value="${esc(site.day_cutoff_time ?? '06:00')}" required ${offline ? 'disabled' : ''}></label>
    </div><div class="form-actions"><button type="submit" class="primary" ${offline ? 'disabled' : ''}>${t('siteSettingsSave')}</button></div></form>` : '';
  const accessPreset = site && role() === 'owner' ? `<form id="site-preset-form" data-site="${esc(site.id)}">
    <h3>${t('modulePreset')} · ${esc(site.name)}</h3>
    <p class="note">${t('modulePresetHint')}</p>
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <div class="form-grid"><label class="field">${t('modulePresetLabel')}<select name="preset" ${offline ? 'disabled' : ''}>${['minimal', 'standard', 'full'].map(preset => `<option value="${preset}" ${(site.module_preset ?? 'minimal') === preset ? 'selected' : ''}>${t(`modulePreset_${preset}`)}</option>`).join('')}</select></label></div>
    <div class="form-actions"><button type="submit" class="primary" ${offline ? 'disabled' : ''}>${t('modulePresetSave')}</button></div></form>` : '';
  const consentNotice = typeof privacyNotice !== 'undefined' && privacyNotice?.changeClass === 'new_consent'
    && privacyNotice?.consent?.valid === true ? privacyNotice.consent : null;
  const noticeMeta = session && role() === 'owner' && typeof privacyNotice !== 'undefined' && privacyNotice?.version
    ? `<dl class="privacy-notice-current">
        <dt>${t('privacyNoticeCurrentLabel')}</dt><dd>${esc(privacyNotice.version)}</dd>
        <dt>${t('privacyNoticeClassLabel')}</dt><dd>${esc(t(`noticeClass_${privacyNotice.changeClass}`))}</dd>
        ${consentNotice ? `<dt>${t('privacyConsentPurposeLabel')}</dt><dd><code>${esc(consentNotice.purpose)}</code></dd>
        <dt>${t('privacyConsentStateLabel')}</dt><dd>${esc(t(`privacyConsentState_${['pending', 'granted', 'withdrawn'].includes(consentNotice.state) ? consentNotice.state : 'pending'}`))}</dd>` : ''}
      </dl>` : '';
  const consentWithdraw = consentNotice?.state === 'granted'
    ? `<form id="privacy-consent-withdraw-form" class="privacy-consent-withdraw" novalidate>
        <div class="form-error" role="alert" tabindex="-1" hidden></div>
        <button type="submit" ${offline ? 'disabled' : ''}>${esc(t('privacyConsentWithdraw'))}</button>
      </form>` : '';
  const privacyData = `<section class="privacy-data" aria-labelledby="privacy-data-heading">
    <h3 id="privacy-data-heading">${t('privacyData')}</h3>
    <p class="note">${t('privacyDataIntro')}</p>
    <p class="note">${esc(t('privacyControllerNote'))}</p>
    ${noticeMeta}
    <div class="privacy-data-links">
      <a href="/privacy?lang=${language}">${t('privacyNoticeAcknowledge')}</a>
      <a href="/cookie-policy?lang=${language}">${t('cookiePolicy')}</a>
      <a href="/condizioni?lang=${language}">${t('conditions')}</a>
      <a href="${esc(contactHref())}">${t('controllerContact')}</a>
      <a href="/privacy?lang=${language}#rights">${t('privacyRightsCta')}</a>
    </div>
    <ul class="privacy-state-list" aria-label="${esc(t('legalPagesStatusLabel'))}">
      ${[['privacy', t('privacyNoticeAcknowledge'), '/privacy'], ['cookie', t('cookiePolicy'), '/cookie-policy']].map(([key, label, path]) => `<li class="privacy-state-row">
        <span>${esc(label)} <small class="num">${esc(path)}?lang=${language}</small></span>
        <span class="badge notice-state" data-notice-state="${key}" data-state="loading">${esc(t('noticeStateLoading'))}</span>
        <small class="notice-state-hint" data-notice-hint="${key}"></small>
      </li>`).join('')}
    </ul>
    ${consentWithdraw}
    <p class="note privacy-semantics">${t('privacySemanticsNote')}</p>
  </section>`;
  const assistantSettings = site && role() ? `<section aria-labelledby="ai-settings-heading">
    <h3 id="ai-settings-heading">${t('aiSettings')} · ${esc(site.name)}</h3>
    ${role() === 'owner' ? `<form id="site-assistant-form" data-site="${esc(site.id)}" data-assistant-enabled="${site.assistant_enabled === true ? 'true' : 'false'}">
      <div class="form-error" role="alert" tabindex="-1" hidden></div>
      <div id="site-assistant-authorization" aria-live="polite"><p class="note">${t('aiDisclosureLoading')}</p></div>
      <div class="form-grid">
        <label class="view-checkbox"><input type="checkbox" name="enabled" role="switch" ${site.assistant_enabled === true ? 'checked' : ''} ${offline ? 'disabled' : ''}>${t('aiEnable')}</label>
        <label class="field">${t('aiTimeoutSetting')}<input type="number" name="timeout_ms" min="5000" max="60000" step="1" value="${esc(site.assistant_timeout_ms ?? 20000)}" required ${offline ? 'disabled' : ''}></label>
      </div><div class="form-actions"><button type="submit" class="primary" ${offline ? 'disabled' : ''}>${t('aiSettingsSave')}</button></div></form>`
    : `<p>${t(site.assistant_enabled === true ? 'aiEnabled' : 'aiDisabled')}</p>`}
    </section>` : '';
  // D4: reporting is not one of the five hubs; the settings is its second
  // entry point after the overview.
  const reportingEntry = session && moduleVisible('reporting')
    ? `<section class="settings-reporting"><h3>${t('reporting')}</h3><p class="note">${t('reportingEntryHint')}</p><a href="#reporting">${t('reporting')}</a></section>`
    : '';
  showModal(t('settingsTitle'), `${account}${siteSettings}${accessPreset}${assistantSettings}${privacyData}${reportingEntry}<form id="settings-form"><p class="note">${t('settingsHint')}</p><div class="form-grid">
    <label class="field">${t('settingsCurrency')}<select name="currency">${['EUR', 'USD', 'GBP', 'CHF'].map(code => `<option value="${code}" ${prefs.currency === code ? 'selected' : ''}>${code}</option>`).join('')}</select></label>
    <label class="field">${t('settingsSeparators')}<select name="separators"><option value="auto" ${prefs.separators === 'auto' ? 'selected' : ''}>${t('settingsSeparatorsAuto')}</option><option value="it" ${prefs.separators === 'it' ? 'selected' : ''}>1.234,56 (IT)</option><option value="en" ${prefs.separators === 'en' ? 'selected' : ''}>1,234.56 (EN)</option></select></label>
    </div>${formActions()}</form>`
    + `<section class="settings-legal" aria-labelledby="settings-legal-heading"><h3 id="settings-legal-heading">${t('legalSection')}</h3>${legalLinksHtml()}</section>`);
  if (site && role() === 'owner' && typeof $ === 'function' && $('#site-assistant-authorization')) {
    void loadAssistantAuthorization(site.id);
  }
  renderNoticeStates();
  void loadNoticeProbe();
  if (session && typeof $ === 'function' && typeof api !== 'undefined' && typeof api.listSessions === 'function') {
    void loadAccountSessions();
  }
}

const accountSessionsState = {
  requestGeneration: 0,
  entries: new Map(),
  confirmation: null,
  pendingRevoke: null,
  reconcileAfterRevoke: false,
};

function accountSessionsOnline() {
  return typeof offline !== 'undefined' && offline !== true
    && typeof navigator !== 'undefined' && navigator.onLine === true;
}

function accountSessionsMethodKey(method) {
  if (method === 'passkey') return 'sessionMethodPasskey';
  if (method === 'password') return 'sessionMethodPassword';
  return 'sessionMethodGeneric';
}

function accountSessionsTimeMarkup(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return esc(String(value ?? ''));
  return `<time class="num" datetime="${esc(value)}">${esc(timeLabel(value))}</time>`;
}

function accountSessionsDateText(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? timeLabel(value) : String(value ?? '');
}

function accountSessionsMarkup() {
  const online = accountSessionsOnline();
  return `<section class="account-sessions" id="account-sessions-section" aria-labelledby="sessions-heading">
    <div class="account-sessions-head">
      <h4 id="sessions-heading" tabindex="-1">${esc(t('sessionsHeading'))}</h4>
      <button type="button" data-command="sessions-refresh" ${online ? '' : 'disabled'}>${esc(t('sessionsRefresh'))}</button>
    </div>
    <p class="account-sessions-hint">${esc(t('sessionsHint'))}</p>
    <div class="account-sessions-status" role="status" aria-live="polite"></div>
    <div class="form-error account-sessions-error" role="alert" tabindex="-1" hidden></div>
    <div class="account-sessions-body" id="account-sessions-body">${online
      ? `<p class="note account-sessions-loading">${esc(t('sessionsLoading'))}</p>`
      : `<p class="note account-sessions-offline">${esc(t('sessionsOffline'))}</p>`}</div>
  </section>`;
}

function accountSessionSummaryMarkup(session) {
  const method = t(accountSessionsMethodKey(session?.method));
  const meta = [
    `<span class="session-time"><span class="session-meta-label">${esc(t('sessionSignedIn'))}:</span> ${accountSessionsTimeMarkup(session?.created_at)}</span>`,
    `<span class="session-time"><span class="session-meta-label">${esc(t('sessionExpires'))}:</span> ${accountSessionsTimeMarkup(session?.expires_at)}</span>`,
  ];
  if (typeof session?.user_agent_short === 'string' && session.user_agent_short) {
    meta.push(`<span class="session-agent"><span class="session-meta-label">${esc(t('sessionBrowserHint'))}:</span> ${esc(session.user_agent_short)}</span>`);
  }
  if (typeof session?.ip_prefix === 'string' && session.ip_prefix) {
    meta.push(`<span class="session-network"><span class="session-meta-label">${esc(t('sessionNetworkHint'))}:</span> ${esc(session.ip_prefix)}</span>`);
  }
  return `<div class="session-row-head"><span class="session-method">${esc(method)}</span>${session?.current === true ? ` <span class="badge session-current">${esc(t('sessionsCurrent'))}</span>` : ''}</div>
    <div class="session-row-meta">${meta.join(' ')}</div>`;
}

function accountSessionRevokeLabel(session) {
  return t('sessionsRevokeAria')
    .replace('{method}', () => t(accountSessionsMethodKey(session?.method)))
    .replace('{date}', () => accountSessionsDateText(session?.created_at));
}

function accountSessionRowMarkup(session) {
  const id = String(session?.id ?? '');
  const current = session?.current === true;
  const action = current ? '' : `<div class="session-row-actions"><button type="button" class="danger" data-command="session-revoke" data-id="${esc(id)}" aria-label="${esc(accountSessionRevokeLabel(session))}">${esc(t('sessionsRevoke'))}</button></div>`;
  return `<li class="session-row" data-session-id="${esc(id)}" data-session-current="${current ? 'true' : 'false'}">${accountSessionSummaryMarkup(session)}${action}</li>`;
}

function accountSessionConfirmMarkup(session) {
  const id = String(session?.id ?? '');
  return `<div class="session-confirm" role="group" aria-label="${esc(t('sessionsConfirmTitle'))}">
    ${accountSessionSummaryMarkup(session)}
    <p class="session-confirm-title"><strong>${esc(t('sessionsConfirmTitle'))}</strong></p>
    <p class="note">${esc(t('sessionsConfirmExplain'))}</p>
    <div class="session-confirm-actions">
      <button type="button" data-command="session-keep" data-id="${esc(id)}">${esc(t('sessionsKeep'))}</button>
      <button type="button" class="danger" data-command="session-confirm-revoke" data-id="${esc(id)}">${esc(t('sessionsConfirmRevoke'))}</button>
    </div>
  </div>`;
}

function accountSessionsSection() {
  return typeof document !== 'undefined' ? document.querySelector('#account-sessions-section') : null;
}

function accountSessionsSetStatus(section, message) {
  const box = section.querySelector('.account-sessions-status');
  if (box) box.textContent = message || '';
}

function accountSessionsSetError(section, message) {
  const box = section.querySelector('.account-sessions-error');
  if (!box) return;
  box.textContent = message || '';
  box.hidden = !message;
}

function accountSessionsRender(section, data) {
  const body = section.querySelector('#account-sessions-body');
  const rows = Array.isArray(data?.sessions) ? data.sessions : [];
  const total = Number.isFinite(Number(data?.total)) ? Number(data.total) : rows.length;
  const hasMore = data?.has_more === true || total > rows.length;
  accountSessionsState.entries = new Map(rows.map(row => [String(row?.id ?? ''), row]));
  accountSessionsState.confirmation = null;
  accountSessionsSetError(section, '');
  if (!body) return;
  const list = rows.length ? `<ul class="account-sessions-list">${rows.map(accountSessionRowMarkup).join('')}</ul>` : '';
  const cap = hasMore ? `<p class="note account-sessions-cap">${esc(t('sessionsCapped'))}</p>` : '';
  const others = rows.filter(row => row?.current !== true).length;
  const empty = rows.length === 0 ? `<p class="account-sessions-empty">${esc(t('sessionsEmpty'))}</p>`
    : others === 0 ? `<p class="account-sessions-empty">${esc(t('sessionsNoOthers'))}</p>` : '';
  body.innerHTML = `${list}${cap}${empty}`;
  const refresh = section.querySelector('.account-sessions-head [data-command="sessions-refresh"]');
  if (refresh) { refresh.disabled = false; refresh.textContent = t('sessionsRefresh'); }
  accountSessionsSetStatus(section, '');
}

function accountSessionsSetRefresh(section, disabled, refreshing = false) {
  const button = section.querySelector('.account-sessions-head [data-command="sessions-refresh"]');
  if (!button) return;
  button.disabled = disabled;
  button.textContent = refreshing ? t('sessionsRefreshing') : t('sessionsRefresh');
}

function accountSessionsDrainReconcile(userId) {
  if (!accountSessionsState.reconcileAfterRevoke || accountSessionsState.pendingRevoke
    || session?.user.id !== userId) return false;
  const section = accountSessionsSection();
  if (!section?.isConnected || !accountSessionsOnline()) return false;
  accountSessionsState.reconcileAfterRevoke = false;
  void loadAccountSessions();
  return true;
}

async function loadAccountSessions({ refresh = false, status = '' } = {}) {
  const section = accountSessionsSection();
  if (!section || !session) return false;
  if (accountSessionsState.pendingRevoke?.userId === session.user.id) {
    accountSessionsSetRefresh(section, true);
    return false;
  }
  if (!accountSessionsOnline()) { showAccountSessionsOffline(section); return false; }
  const version = modalVersion, userId = session.user.id;
  const request = ++accountSessionsState.requestGeneration;
  accountSessionsState.reconcileAfterRevoke = false;
  accountSessionsSetRefresh(section, true, refresh);
  const body = section.querySelector('#account-sessions-body');
  accountSessionsSetError(section, '');
  if (refresh) accountSessionsSetStatus(section, t('sessionsRefreshing'));
  else accountSessionsSetStatus(section, '');
  if (body && !body.querySelector('.account-sessions-list') && !body.querySelector('.session-confirm')) {
    body.innerHTML = `<p class="note account-sessions-loading">${esc(t('sessionsLoading'))}</p>`;
  }
  try {
    const data = await api.listSessions();
    if (request !== accountSessionsState.requestGeneration || version !== modalVersion || session?.user.id !== userId || !section.isConnected) return false;
    accountSessionsRender(section, data);
    accountSessionsSetStatus(section, status);
    return true;
  } catch (error) {
    if (request !== accountSessionsState.requestGeneration || version !== modalVersion || session?.user.id !== userId || !section.isConnected) return false;
    accountSessionsSetRefresh(section, false);
    accountSessionsState.entries = new Map();
    accountSessionsState.confirmation = null;
    accountSessionsSetStatus(section, '');
    if (error?.code === 'SHARED_DEMO_SESSIONS') {
      accountSessionsSetError(section, t('sessionsUnavailable'));
      if (body) body.innerHTML = '';
    } else {
      const message = error?.status === 401 || error?.code === 'AUTH_REQUIRED' ? t('authRequired') : t('sessionsLoadError');
      accountSessionsSetError(section, message);
      if (body) body.innerHTML = `<div class="heading-actions"><button type="button" data-command="sessions-refresh">${esc(t('sessionsRetry'))}</button></div>`;
    }
    return false;
  }
}

function showAccountSessionsOffline(section) {
  accountSessionsState.requestGeneration++;
  accountSessionsState.entries = new Map();
  accountSessionsState.confirmation = null;
  accountSessionsSetError(section, '');
  accountSessionsSetStatus(section, '');
  accountSessionsSetRefresh(section, true);
  const body = section.querySelector('#account-sessions-body');
  if (body) body.innerHTML = `<p class="note account-sessions-offline">${esc(t('sessionsOffline'))}</p>`;
}

function accountSessionsReconnected(section) {
  if (!section?.isConnected || typeof session === 'undefined' || !session) return;
  if (!accountSessionsOnline()) return;
  if (accountSessionsState.pendingRevoke?.userId === session.user.id) {
    accountSessionsSetRefresh(section, true);
    return;
  }
  if (accountSessionsState.reconcileAfterRevoke) {
    accountSessionsDrainReconcile(session.user.id);
    return;
  }
  accountSessionsSetRefresh(section, false);
  const body = section.querySelector('#account-sessions-body');
  if (body && body.querySelector('.account-sessions-offline')) {
    body.innerHTML = `<p class="note account-sessions-online-ready">${esc(t('sessionsOnlineReady'))}</p>`;
  }
}

function openAccountSessionConfirmation(target) {
  const section = accountSessionsSection();
  if (!section || !session) return;
  if (!accountSessionsOnline()) { showAccountSessionsOffline(section); return; }
  if (accountSessionsState.pendingRevoke) return;
  const id = target?.dataset?.id;
  const li = target?.closest?.('li[data-session-id]');
  if (!id || !li || !li.isConnected || li.dataset.sessionCurrent === 'true') return;
  const entry = accountSessionsState.entries.get(id);
  if (!entry || entry.current === true) return;
  if (accountSessionsState.confirmation) {
    const previous = accountSessionsState.confirmation;
    accountSessionsState.confirmation = null;
    if (previous.li.isConnected) {
      previous.li.removeAttribute('aria-busy');
      previous.li.innerHTML = previous.originalHtml;
    }
  }
  const originalHtml = li.innerHTML;
  accountSessionsState.confirmation = { id, li, originalHtml, version: modalVersion, userId: session.user.id };
  accountSessionsSetError(section, '');
  accountSessionsSetStatus(section, '');
  li.innerHTML = accountSessionConfirmMarkup(entry);
  const keep = li.querySelector('[data-command="session-keep"]');
  keep?.focus?.();
}

function cancelAccountSessionConfirmation(target) {
  const confirmation = accountSessionsState.confirmation;
  if (!confirmation || accountSessionsState.pendingRevoke) return;
  const id = target?.dataset?.id;
  if (id !== confirmation.id) return;
  accountSessionsState.confirmation = null;
  const { li, originalHtml } = confirmation;
  if (!li.isConnected) return;
  li.removeAttribute('aria-busy');
  li.innerHTML = originalHtml;
  const restored = [...li.querySelectorAll('[data-command="session-revoke"]')].find(button => button.dataset.id === id);
  restored?.focus?.();
}

function accountSessionsSettleRevoke(job) {
  if (accountSessionsState.pendingRevoke !== job) return false;
  accountSessionsState.pendingRevoke = null;
  if (session?.user.id !== job.userId) {
    accountSessionsState.reconcileAfterRevoke = false;
    return false;
  }
  const direct = accountSessionsOnline()
    && job.version === modalVersion
    && job.section.isConnected
    && job.section === accountSessionsSection()
    && job.li.isConnected
    && accountSessionsState.confirmation === job.confirmation;
  if (!direct) accountSessionsState.reconcileAfterRevoke = true;
  return direct;
}

async function confirmAccountSessionRevoke(target) {
  const section = accountSessionsSection();
  const confirmation = accountSessionsState.confirmation;
  const id = target?.dataset?.id;
  if (!section || !session || !confirmation || id !== confirmation.id || accountSessionsState.pendingRevoke) return;
  if (!accountSessionsOnline()) { showAccountSessionsOffline(section); return; }
  if (confirmation.version !== modalVersion || confirmation.userId !== session.user.id || !confirmation.li.isConnected) return;
  const { li } = confirmation;
  const version = confirmation.version, userId = confirmation.userId;
  const job = { id, version, userId, section, li, confirmation };
  // Starting this mutation invalidates older reads and serializes every later
  // list request behind one coalesced authoritative reconciliation.
  accountSessionsState.requestGeneration++;
  accountSessionsState.pendingRevoke = job;
  accountSessionsState.reconcileAfterRevoke = false;
  accountSessionsSetRefresh(section, true);
  accountSessionsSetError(section, '');
  accountSessionsSetStatus(section, '');
  li.setAttribute('aria-busy', 'true');
  const controls = [...li.querySelectorAll('button')];
  controls.forEach(control => { control.disabled = true; });
  const confirmButton = controls.find(control => control.dataset.command === 'session-confirm-revoke');
  if (confirmButton) confirmButton.textContent = t('sessionsRevoking');
  try {
    await api.revokeSession(id);
    if (!accountSessionsSettleRevoke(job)) {
      accountSessionsDrainReconcile(userId);
      return;
    }
    accountSessionsState.confirmation = null;
    accountSessionsState.entries.delete(id);
    li.remove();
    const hasRemote = Boolean(section.querySelector('[data-command="session-revoke"]'));
    const hasCap = Boolean(section.querySelector('.account-sessions-cap'));
    const hasEmpty = Boolean(section.querySelector('.account-sessions-empty'));
    if (!hasRemote && !hasCap && !hasEmpty) {
      const body = section.querySelector('#account-sessions-body');
      if (body) body.insertAdjacentHTML('beforeend', `<p class="account-sessions-empty">${esc(t('sessionsNoOthers'))}</p>`);
    }
    accountSessionsSetStatus(section, t('sessionsRevoked'));
    accountSessionsSetRefresh(section, false);
    const next = section.querySelector('[data-command="session-revoke"]');
    const heading = section.querySelector('#sessions-heading');
    (next || heading)?.focus?.();
    accountSessionsDrainReconcile(userId);
  } catch (error) {
    if (!accountSessionsSettleRevoke(job)) {
      accountSessionsDrainReconcile(userId);
      return;
    }
    if (error?.code === 'SESSION_NOT_FOUND') {
      accountSessionsState.confirmation = null;
      const loaded = await loadAccountSessions({ refresh: true });
      if (version !== modalVersion || session?.user.id !== userId || !section.isConnected) return;
      if (loaded) {
        accountSessionsSetStatus(section, t('sessionsGone'));
        const next = section.querySelector('[data-command="session-revoke"]');
        const heading = section.querySelector('#sessions-heading');
        (next || heading)?.focus?.();
      }
      return;
    }
    accountSessionsState.confirmation = null;
    li.removeAttribute('aria-busy');
    li.innerHTML = confirmation.originalHtml;
    const message = error?.code === 'SHARED_DEMO_SESSIONS' ? t('sessionsUnavailable')
      : error?.code === 'SESSION_CURRENT_LOGOUT_REQUIRED' ? t('sessionCurrentLogoutRequired')
      : t('sessionsRevokeFailed');
    accountSessionsSetError(section, message);
    accountSessionsSetRefresh(section, false);
    section.querySelector('.account-sessions-error')?.focus?.();
    accountSessionsDrainReconcile(userId);
  }
}

// The activation gate shown to the site owner inside the assistant settings: the disclosure
// fields the instance declares, the acknowledgement checkbox, and the authorization status.
// The server decides eligibility and the fingerprint; the UI only displays and sends back
// what the server computed.
const aiDisclosureReasonKeys = {
  'missing-disclosure': 'aiDisclosureReasonMissing',
  'invalid-disclosure': 'aiDisclosureReasonMissing',
  'invalid-json': 'aiDisclosureReasonMissing',
  'unknown-field': 'aiDisclosureReasonMissing',
  'missing-field': 'aiDisclosureReasonMissing',
  'invalid-type': 'aiDisclosureReasonMissing',
  'oversized': 'aiDisclosureReasonMissing',
  'control-characters': 'aiDisclosureReasonMissing',
  'secret-pattern': 'aiDisclosureReasonMissing',
  'notice-not-approved': 'aiDisclosureReasonNotice',
  'notice-version-mismatch': 'aiDisclosureReasonNotice',
  'notice-missing-services': 'aiDisclosureReasonNotice',
  'notice-service-provider-missing': 'aiDisclosureReasonNotice',
  'notice-service-region-missing': 'aiDisclosureReasonNotice',
  'notice-service-row-missing': 'aiDisclosureReasonNotice',
  'model-mismatch': 'aiDisclosureReasonModel',
};
function assistantDisclosureList(disclosure) {
  const rows = [
    ['aiDisclosureProvider', disclosure.provider],
    ['aiDisclosureModel', disclosure.model],
    ['aiDisclosureRegion', disclosure.region],
    ['aiDisclosureDataCategories', disclosure.dataCategories.join(', ')],
    ['aiDisclosureRetention', disclosure.retention],
    ['aiDisclosureUsage', disclosure.usage],
    ['aiDisclosureNoticeVersion', disclosure.noticeVersion],
  ].map(([label, value]) => `<li><strong>${t(label)}:</strong> ${esc(value)}</li>`).join('');
  return `<ul class="assistant-disclosure">${rows}</ul>`;
}
async function loadAssistantAuthorization(id) {
  const container = $('#site-assistant-authorization');
  if (!container) return;
  const version = modalVersion;
  let authorization;
  try {
    authorization = await freshApi.siteAssistantAuthorization(id);
  } catch (error) {
    if (!container.isConnected || version !== modalVersion) return;
    container.innerHTML = `<p class="note">${esc(errorMessage(error))}</p>`;
    return;
  }
  if (!container.isConnected || version !== modalVersion) return;
  const form = $('#site-assistant-form');
  if (!form || form.dataset.site !== id) return;
  form.dataset.ackFingerprint = authorization.fingerprint ?? '';
  form.dataset.ackNoticeVersion = authorization.noticeVersion ?? '';
  form.dataset.authorizationEligible = authorization.eligible ? 'true' : 'false';
  form.dataset.authorizationCurrent = authorization.authorization?.current === true ? 'true' : 'false';
  const enabledInput = form.elements.enabled;
  if (!authorization.eligible) {
    // Fail closed in the interface as well: a site that is off cannot be switched on.
    // A site already on keeps the switch usable so the owner can still turn it off.
    if (form.dataset.assistantEnabled !== 'true' && enabledInput) {
      enabledInput.checked = false;
      enabledInput.disabled = true;
    }
    const key = aiDisclosureReasonKeys[authorization.reason] ?? 'aiDisclosureReasonNotice';
    container.innerHTML = `<p class="note" role="note">${t('aiDisclosureUnavailable')} ${t(key)}</p>`;
    return;
  }
  const status = authorization.authorization
    ? (authorization.authorization.stale
      ? `<p class="note">${t('aiAuthorizationOutdated')}</p>`
      : `<p>${t('aiAuthorizationCurrent')}</p>`)
    : `<p>${t('aiAuthorizationMissing')}</p>`;
  container.innerHTML = `<p class="note">${t('aiDisclosureIntro')}</p>${assistantDisclosureList(authorization.disclosure)}
    <label class="view-checkbox"><input type="checkbox" name="authorization">${t('aiDisclosureAcknowledge')}</label>${status}`;
}

async function showImportForm() {
  if (!canImport()) return;
  importPreview = null;
  showModal(t('importTitle'), `<form id="import-form"><div class="form-error" role="alert" tabindex="-1" hidden></div>` +
    `<p class="note">${t('importHint')}</p>` +
    `<div class="form-grid"><label class="field">${t('importFamily')}<select name="family" required>${IMPORT_FAMILIES.map(family => `<option value="${family}">${t(`importFamily_${family}`)}</option>`).join('')}</select></label>` +
    `<div class="field">${button('importTemplateDownload', 'import-template-download')}</div>` +
    `<label class="field">${t('importFile')}<input name="file" type="file" accept=".xlsx,.csv" required></label></div>` +
    `<p class="note">${t('importTemplateHint')}</p>` +
    `<details id="import-mapping"><summary>${t('importMappingTitle')}</summary><p class="note">${t('importMappingHint')}</p><fieldset disabled><div id="import-mapping-fields"></div>` +
    `<p id="import-identity-order" class="note" aria-live="polite"></p><div class="form-actions">${button('importMappingSave', 'import-mapping-save')}${button('importMappingReset', 'import-mapping-reset')}</div></fieldset></details>` +
    `<p id="import-preview-hint" class="note" role="status">${t('importPreviewRequired')}</p><div id="import-result" class="import-result"></div><div class="form-actions">${button('importClose', 'close-modal')}<button type="submit" class="primary" disabled>${t('importPreview')}</button></div></form>`);
  const form = $('#import-form'), selected = siteId, version = modalVersion;
  form.dataset.siteId = selected;
  try {
    const mappings = await freshApi.listImportMappings(selected);
    if (!form.isConnected || version !== modalVersion || siteId !== selected) return;
    const pristine = modalFormState() === $('#modal').initialFormState;
    form.importMappings = mappings;
    renderImportMapping(form);
    if (pristine) $('#modal').initialFormState = modalFormState();
  } catch (error) { if (form.isConnected && version === modalVersion) formError(form, error); }
}
async function downloadImportTemplate(target) {
  const form = target.closest('form');
  if (!canImport() || !form || target.disabled) return;
  target.disabled = true;
  try {
    const file = await api.importTemplate(form.elements.family.value);
    download(file.blob, file.blob.type, file.filename);
  } catch (error) { if (form.isConnected) formError(form, error); }
  finally { target.disabled = false; }
}
function renderImportMapping(form) {
  const mapping = form.importMappings.find(item => item.family === form.elements.family.value);
  form.importIdentity = [...mapping.identity];
  form.mappingDirty = false;
  form.querySelector('#import-mapping-fields').innerHTML = mapping.fields.map(field =>
    `<div class="form-grid"><label class="field">${esc(field)} — ${t('importMappingAliases')}<input type="text" data-import-alias="${esc(field)}" value="${esc(formatImportAliases(mapping.aliases[field] || []))}"></label>` +
    `<label><input type="checkbox" data-import-identity="${esc(field)}" ${mapping.identity.includes(field) ? 'checked' : ''}> ${t('importMappingIdentity')} (${esc(field)})</label></div>`).join('');
  form.querySelector('#import-mapping fieldset').disabled = false;
  updateImportIdentityOrder(form);
  invalidateImportPreview(form);
}
function updateImportIdentityOrder(form) {
  form.querySelector('#import-identity-order').textContent = `${t('importMappingOrder')}: ${form.importIdentity.join(' → ')}`;
}
function invalidateImportPreview(form) {
  importPreview = null;
  form.importRevision = (form.importRevision || 0) + 1;
  form.querySelector('#import-result').innerHTML = '';
  form.querySelector('#import-preview-hint').textContent = t(form.mappingDirty ? 'importMappingUnsaved' : 'importPreviewRequired');
  const submit = form.querySelector('[type=submit]');
  submit.textContent = t('importPreview'); delete submit.dataset.step;
  submit.disabled = !!form.dataset.saving || !form.importMappings || form.mappingDirty;
}
async function changeImportMapping(reset = false) {
  const form = $('#import-form');
  if (!form || form.dataset.saving || !form.importMappings) return;
  form.dataset.saving = 'true';
  const family = form.elements.family.value, selected = form.dataset.siteId, version = modalVersion;
  const aliases = Object.fromEntries([...form.querySelectorAll('[data-import-alias]')]
    .filter(input => input.value.trim()).map(input => [input.dataset.importAlias, parseImportAliases(input.value)]));
  const identity = [...form.importIdentity];
  invalidateImportPreview(form);
  form.querySelector('#import-mapping fieldset').disabled = true;
  form.elements.family.disabled = true; form.elements.file.disabled = true;
  try {
    const mapping = reset ? await api.deleteImportMapping(selected, family) : await api.saveImportMapping({ site_id: selected, family, aliases, identity });
    if (!form.isConnected || version !== modalVersion || siteId !== selected) return;
    form.importMappings = form.importMappings.map(item => item.family === family ? mapping : item);
    form.querySelector('.form-error').hidden = true;
    renderImportMapping(form);
  } catch (error) { if (form.isConnected && version === modalVersion) formError(form, error); }
  finally {
    delete form.dataset.saving;
    form.querySelector('#import-mapping fieldset').disabled = false;
    form.elements.family.disabled = false; form.elements.file.disabled = false;
    form.querySelector('[type=submit]').disabled = !form.importMappings || form.mappingDirty;
  }
}
function renderImportPreview(preview) {
  const counts = preview.counts || {};
  const rows = [['added', 'importAdded'], ['updated', 'importUpdated'], ['unchanged', 'importUnchanged'], ['removed', 'importRemoved'], ['rejected', 'importRejected']]
    .map(([key, label]) => `<li><strong>${counts[key] ?? 0}</strong> ${t(label)}</li>`).join('');
  const rejected = (preview.samples?.rejected || []).slice(0, 8)
    .map(row => {
      const reason = row.rejected === 'AMBIGUOUS_NUMBER' ? t('importAmbiguousNumber') : row.reason;
      return `<li>${esc(row.source_row ?? '')} — ${esc(row.rejected || '')}${reason ? `: ${esc(reason)}` : ''}</li>`;
    }).join('');
  return `<h3>${t('importPreviewTitle')}</h3><ul class="import-counts">${rows}</ul>` +
    (rejected ? `<h4>${t('importRejectedRows')}</h4><ul class="import-rejected">${rejected}</ul>` : '');
}
async function handleImport(form) {
  if (!form.importMappings || form.mappingDirty) throw new Error('importMappingUnsaved');
  const revision = form.importRevision, version = modalVersion, selected = form.dataset.siteId;
  const current = () => form.isConnected && modalVersion === version && siteId === selected && form.importRevision === revision;
  const data = Object.fromEntries(new FormData(form));
  const file = form.elements.file.files[0];
  if (!(file instanceof File) || !file.size) throw new Error('invalidData');
  if (file.size > 20 * 1024 * 1024) throw new Error('importTooBig');
  form.querySelector('.form-error').hidden = true;
  const previous = importPreview;
  const base64 = await fileToBase64(file);
  if (!current()) return;
  const input = { site_id: selected, family: data.family, filename: file.name, data_base64: base64 };
  if (!previous) {
    const preview = await api.previewImport(input);
    if (!current()) return;
    importPreview = { token: preview.preview_token, family: data.family, file, revision };
    form.querySelector('#import-result').innerHTML = renderImportPreview(preview);
    form.querySelector('#import-preview-hint').textContent = t('importPreviewCurrent');
    const submit = form.querySelector('button[type=submit]');
    submit.textContent = t('importApply'); submit.dataset.step = 'apply';
    return;
  }
  if (previous.family !== data.family || previous.file !== file || previous.revision !== revision) {
    invalidateImportPreview(form); throw new Error('importPreviewStale');
  }
  let applied;
  form.elements.family.disabled = true; form.elements.file.disabled = true;
  form.querySelector('#import-mapping fieldset').disabled = true;
  try { applied = await api.applyImport({ ...input, preview_token: previous.token }); }
  catch (error) {
    if (current() && ['PREVIEW_MISMATCH', 'PREVIEW_EXPIRED'].includes(error.code)) {
      invalidateImportPreview(form);
      try {
        const mappings = await freshApi.listImportMappings(selected);
        if (form.isConnected && version === modalVersion && siteId === selected) { form.importMappings = mappings; renderImportMapping(form); }
      } catch { form.importMappings = null; }
    }
    throw error;
  } finally {
    form.elements.family.disabled = false; form.elements.file.disabled = false;
    form.querySelector('#import-mapping fieldset').disabled = !form.importMappings;
  }
  if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
  if (!current()) return;
  importPreview = null;
  closeModal();
  coreCache.clear(); overviewCache.clear();
  await loadData();
  toast(t('importApplied'));
  return applied;
}

const deviationWrite = () => ['owner', 'editor', 'demo_user'].includes(role()) && moduleVisible('deviations') && !offline;
const deviationSourceLabels = new Map([
  ['internal', 'evidenceSourceInternal'], ['other', 'evidenceSourceOther'],
]);
const attributionLabels = { not_determined: 'evidenceUndetermined', agreed: 'evidenceAgreed', disputed: 'evidenceDisputed' };
const deviationActions = { owner: 'evidenceOwner', attribution: 'evidenceAttribution', import: 'evidenceImported',
  approve: 'evidenceActionApprove', start: 'evidenceActionStart', declare: 'evidenceActionDeclare',
  verify: 'evidenceActionVerify', reject: 'evidenceActionReject', reopen: 'evidenceReopened',
  registry_link: 'deviationRegistryLinked', registry_rollback: 'deviationRegistryRolledBack' };
function absenceText(row) {
  if (typeof row.absence === 'boolean') {
    return t(row.absence ? 'evidenceAbsent' : 'evidencePresent')
      .replace('{date}', dateLabel(row.absenceExportDate)).replace('{scope}', () => row.absenceScope);
  }
  const reason = { incomplete_export: 'evidenceIncomplete', different_scope: 'evidenceDifferentScope',
    single_export: 'evidenceSingleExport', same_export_date: 'evidenceSameDate', untracked: 'evidenceUntracked',
    no_export: 'evidenceNoExport', outside_comparison: 'evidenceOutsideComparison' }[row.absenceReason];
  return [t('evidenceCompareUnavailable'), reason && t(reason)].filter(Boolean).join(' · ');
}
function deviationHistory(events) {
  return `<section class="timeline"><h3>${t('history')}</h3>${events.length ? [...events].reverse().map(event => {
    let context;
    try { context = JSON.parse(event.note || 'null'); } catch { context = null; }
    const transition = Boolean(context && Object.hasOwn(context, 'reason'));
    const comment = !transition ? null : [
      context.note ? `<p>${t('note')}: ${esc(context.note)}</p>` : '',
      context.reason ? `<p>${t('reason')}: ${esc(context.reason)}</p>` : '',
    ].join('');
    const values = !context || transition ? [] : event.action === 'attribution' ? [context.causingCompany, context.resolvingCompany, t(attributionLabels[context.attributionState] || 'evidenceUndetermined')]
      : [context.fromName ?? context.from, context.toName ?? context.to];
    return `<div class="event"><strong>${t(deviationActions[event.action] || 'history')}${event.from_status !== event.to_status
      ? ` · ${deviationState(event.from_status)} → ${deviationState(event.to_status)}` : ''}</strong>
      <div class="event-meta">${esc(event.source === 'import' ? t('evidenceImported') : event.actor)} · ${timeLabel(event.at)}</div>
      ${values.length ? `<p>${values.map(value => coreValue(value)).join(event.action === 'attribution' ? ' · ' : ' → ')}</p>` : ''}
      ${comment || ''}</div>`;
  }).join('') : `<p>${t('coreNoReferences')}</p>`}</section>`;
}
function deviationGovernance(row, events, members) {
  const write = deviationWrite(), id = esc(row.id);
  const sourceLabel = deviationSourceLabels.get(row.sourceSystem);
  const sourceSystemLabel = sourceLabel ? t(sourceLabel) : row.sourceSystem || null;
  const attribution = t(attributionLabels[row.attributionState] || 'evidenceUndetermined');
  const formError = '<div class="form-error" role="alert" tabindex="-1" hidden></div>';
  const save = `<div class="form-actions"><button type="submit" class="primary">${t('save')}</button></div>`;
  const owners = `<option value="">—</option>${row.internalOwnerId && !members.some(member => member.user_id === row.internalOwnerId)
    ? `<option selected disabled value="${esc(row.internalOwnerId)}">${esc(row.internalOwnerName)}</option>` : ''}
    ${members.map(member => `<option value="${esc(member.user_id)}" ${member.user_id === row.internalOwnerId ? 'selected' : ''}>${esc(member.name)}</option>`).join('')}`;
  return `<section><h3>${t('evidenceProvenance')}</h3>${coreFields({ ...row, sourceSystemLabel,
    traceabilityLabel: t({ full: 'evidenceFull', partial: 'evidencePartial', none: 'evidenceNone' }[row.traceability] || 'evidenceNone'), absenceLabel: absenceText(row) },
    [['sourceSystemLabel', 'evidenceSource'], ['sourceId', 'evidenceSourceId'], ['sourceStatus', 'evidenceSourceStatus'],
      ['sourceExportDate', 'evidenceExportDate', coreDate], ['lastSeenInExportDate', 'evidenceLastSeen', coreDate], ['traceabilityLabel', 'evidenceTraceability'],
      ['absenceLabel', 'evidenceAbsence'], ['reopenCount', 'evidenceReopenCount']])}</section>
    <section><h3>${t('evidenceOwner')}</h3>${coreFields({ ...row, ownerSince: row.internalOwnerSince ? timeLabel(row.internalOwnerSince) : null },
      [['internalOwnerName', 'evidenceOwner'], ['ownerSince', 'evidenceOwnerSince']])}
      ${write ? `<form id="deviation-owner-form" data-id="${id}">${formError}${field('evidenceOwner', 'userId', '', { options: owners })}${save}</form>` : ''}</section>
    <section><h3>${t('evidenceAttribution')}</h3>${write ? `<form id="deviation-attribution-form" data-id="${id}">${formError}<div class="form-grid">
      ${field('evidenceCausing', 'causingCompany', row.causingCompany, { max: 200 })}
      ${field('evidenceResolving', 'resolvingCompany', row.resolvingCompany, { max: 200 })}
      ${field('status', 'attributionState', '', { required: true, options: Object.entries(attributionLabels).map(([value, label]) =>
        `<option value="${value}" ${value === row.attributionState ? 'selected' : ''}>${t(label)}</option>`).join('') })}</div>${save}</form>`
    : coreFields({ ...row, attribution }, [['causingCompany', 'evidenceCausing'], ['resolvingCompany', 'evidenceResolving'], ['attribution', 'status']])}</section>
    ${deviationHistory(events)}${attachmentSection('deviation', row.id)}`;
}
const deviationRegistryFields = {
  author: 'coreAuthor', assigned_to: 'coreAssignedTo', causing_company: 'evidenceCausing', resolving_company: 'evidenceResolving',
};
const canReadDeviationRegistry = () => ['owner', 'editor', 'verifier', 'viewer'].includes(role())
  && moduleVisible('deviations') && moduleVisible('registry');
const canEditDeviationRegistry = () => canReadDeviationRegistry() && ['owner', 'editor'].includes(role());
const deviationRegistryError = error => t(deviationRegistryErrorKeys[error.code] ?? '') || errorMessage(error);

function deviationRegistrySection(row) {
  if (!canReadDeviationRegistry()) return '';
  return `<section><h3>${t('deviationRegistryTitle')}</h3>
    <div class="detail-actions">${Object.entries(deviationRegistryFields).map(([name, label]) =>
      button(label, 'deviation-registry', assignmentAction(row.id, name))).join('')}</div>
    ${row.registryHistory?.length ? `<ul>${row.registryHistory.map(link => `<li><strong>${t(deviationRegistryFields[link.field])}</strong>
      · ${assignmentName(link.snapshot)} · ${esc(timeLabel(link.valid_from))}
      ${link.valid_to ? ' → ' + esc(timeLabel(link.valid_to)) : ''} ·
      ${t(link.archived_at ? 'taskAssignmentArchived' : link.current ? 'taskAssignmentCurrent' : 'history')}
      <br>${t('taskAssignmentOriginal')} · <span class="prewrap">${coreValue(link.original_label)}</span></li>`).join('')}</ul>` : ''}</section>`;
}

async function showDeviationRegistry(id, fieldName) {
  if (!canReadDeviationRegistry()) return toast(t('forbidden'));
  if (offline || !navigator.onLine) return toast(t('coreOnlineOnly'));
  const selected = siteId, title = t(deviationRegistryFields[fieldName]);
  showModal(title, `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  const api = freshApi.deviationRegistry;
  try {
    const occurrence = { recordId: id, field: fieldName };
    const [preview, batches] = await Promise.all([api.preview(selected, [occurrence]), api.list(selected, id)]);
    if (version !== modalVersion || selected !== siteId || !$('#modal').open) return;
    const { source, candidates, revision } = preview.items[0];
    const provenance = source.provenance;
    const sourceLabel = provenance.kind === 'attribution'
      ? t(attributionLabels[provenance.attributionState])
      : [t(deviationSourceLabels.get(provenance.sourceSystem) ?? 'evidenceUntracked'),
        provenance.exportDate && dateLabel(provenance.exportDate)].filter(Boolean).join(' · ');
    const mayLink = source.linkable;
    const attrs = assignmentAction(id, fieldName);
    const actions = !canEditDeviationRegistry() ? '' : preview.adoption.enabled ? `
      ${mayLink ? `<form id="deviation-registry-search" ${attrs}>${toolCompanyFormError}
        ${field('taskAssignmentSearch', 'q', source.original.slice(0, 200), { max: 200 })}
        <button type="submit">${t('taskAssignmentSearch')}</button>
        <p role="status">${esc(t('taskAssignmentSuggestions').replace('{count}', String(candidates.total)))}</p>
      </form>` : `<p>${t('deviationRegistryMustResolve')}</p>`}
      <form id="deviation-registry-decide" ${attrs}>${toolCompanyFormError}<div class="form-grid">
        ${field('toolCompanyDecision', 'decision', '', { required: true, options:
          `<option value="">${t('responsibleChoose')}</option>${mayLink ? `<option value="link">${t('taskAssignmentChoose')}</option>` : ''}
          <option value="unresolved">${t('toolCompanyUnresolved')}</option>` })}
        ${mayLink ? `<div hidden data-registry-target>${field('taskAssignmentChoose', 'target', '', {
          options: assignmentOptions(candidates.records),
        })}</div>` : ''}
        ${field('deviationRegistryReason', 'reason', '', { type: 'textarea', required: true, full: true, max: 2000 })}
      </div>${formActions('toolBatchDecide')}</form>` : `<p>${t('taskAssignmentDisabled')}</p>
      ${role() === 'owner' ? `<form id="deviation-registry-activate" ${attrs}>${toolCompanyFormError}
        <button type="submit">${t('deviationRegistryActivate')}</button></form>` : ''}`;
    showModal(title, `<h3>${esc(source.title)}</h3>
      <p>${t('taskAssignmentOriginal')} · <span class="prewrap">${coreValue(source.original)}</span><br>${esc(sourceLabel)}</p>
      ${actions}${batches.length ? `<h3>${t('toolBatchHistory')}</h3><ul>${batches.map(batch =>
        `<li>${esc(toolBatchStatus(batch.status))} · ${esc(timeLabel(batch.decidedAt))}
        ${button('coreDetails', 'deviation-registry-batch', `${attrs} data-batch-id="${esc(batch.id)}"`, 'small')}</li>`).join('')}</ul>` : ''}
      ${button('back', 'core-detail', `data-module="deviations" data-id="${esc(id)}"`)}`);
    const form = $('#deviation-registry-decide');
    if (!form) return;
    form.records = candidates.records;
    form.occurrence = { ...occurrence, revision };
    form.batchId = crypto.randomUUID();
    if (mayLink) form.elements.decision.addEventListener('change', () => {
      const linking = form.elements.decision.value === 'link';
      form.querySelector('[data-registry-target]').hidden = !linking;
      form.elements.target.required = linking;
    });
  } catch (error) {
    if (version === modalVersion && $('#modal').open) showModal(title, `<p role="alert">${esc(deviationRegistryError(error))}</p>`);
  }
}

async function showDeviationRegistryBatch(id, fieldName, batchId) {
  if (!canReadDeviationRegistry() || offline) return;
  const selected = siteId;
  showModal(t('toolBatchHistory'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const batch = await freshApi.deviationRegistry.read(selected, batchId);
    if (version !== modalVersion || selected !== siteId || !$('#modal').open) return;
    const attrs = `${assignmentAction(id, fieldName)} data-batch-id="${esc(batchId)}"`;
    const statuses = { applied: 'toolBatchApplied', matched: 'deviationRegistryAlreadyLinked', unresolved: 'toolCompanyUnresolved',
      stale: 'deviationRegistryStale', conflicting: 'toolCompanyConflict', compensated: 'toolBatchRolledBack' };
    showModal(t('toolBatchHistory'), `<p>${esc(toolBatchStatus(batch.status))} · ${esc(timeLabel(batch.decidedAt))}</p>
      ${batch.rollback ? `<p>${t('reason')} · ${esc(batch.rollback.reason)}</p>` : ''}<ul>${batch.items.map(item => {
        const match = result => result.recordId === item.recordId && result.field === item.field;
        const result = batch.rollback?.items.find(match) ?? batch.apply?.items.find(match);
        const label = result && (deviationRegistryErrorKeys[result.code] ?? statuses[result.status]);
        return `<li><strong>${esc(item.source.title)} · ${t(deviationRegistryFields[item.field])}</strong>
          <br>${t('taskAssignmentOriginal')} · <span class="prewrap">${coreValue(item.source.original)}</span>
          <br>${item.target ? assignmentName(item.target) : t('toolCompanyUnresolved')}
          <br>${esc(item.decision.reason)}${label ? '<br>' + esc(t(label)) : ''}</li>`;
      }).join('')}</ul>
      ${batch.status === 'decided' && canEditDeviationRegistry() ?
        `<form id="deviation-registry-apply" ${attrs}>${toolCompanyFormError}${formActions('toolBatchApply')}</form>` : ''}
      ${batch.status === 'applied' && role() === 'owner' ? `<form id="deviation-registry-rollback" ${attrs}>${toolCompanyFormError}
        <p>${t('taskAssignmentRollbackHint')}</p>${field('reason', 'reason', '', { required: true, max: 2000 })}
        ${formActions('toolBatchRollback')}</form>` : ''}
      ${button('back', 'deviation-registry', assignmentAction(id, fieldName))}`);
  } catch (error) {
    if (version === modalVersion && $('#modal').open) showModal(t('toolBatchHistory'), `<p role="alert">${esc(deviationRegistryError(error))}</p>`);
  }
}

async function submitDeviationRegistry(form) {
  const submit = form.querySelector('[type=submit]');
  if (submit.disabled) return;
  const selected = siteId, { id, field: fieldName, batchId } = form.dataset;
  const current = () => siteId === selected && form.isConnected && $('#modal').open;
  const data = Object.fromEntries(new FormData(form));
  const api = freshApi.deviationRegistry;
  submit.disabled = true;
  form.querySelector('.form-error').hidden = true;
  try {
    if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
    if (!canEditDeviationRegistry()) throw new Error('forbidden');
    if (form.id === 'deviation-registry-search') {
      const { total, records } = await api.candidates(selected, fieldName, data.q);
      if (current()) {
        const decision = $('#deviation-registry-decide');
        decision.records = records;
        decision.elements.target.innerHTML = assignmentOptions(records);
        form.querySelector('[role=status]').textContent = t('taskAssignmentSearchResult')
          .replace('{shown}', String(records.length)).replace('{count}', String(total));
      }
      return;
    }
    if (form.id === 'deviation-registry-activate') {
      await api.activate(selected);
      if (current()) await showDeviationRegistry(id, fieldName);
      return;
    }
    if (form.id === 'deviation-registry-decide') {
      const decision = { action: data.decision, reason: data.reason };
      if (decision.action === 'link') {
        const target = form.records[data.target];
        if (!target) throw new Error('taskAssignmentChoose');
        Object.assign(decision, { kind: target.kind, targetId: target.id, targetRevision: target.revision });
      }
      const batch = await api.decide(selected, { batchId: form.batchId, decisions: [{ ...form.occurrence, decision }] });
      if (current()) await showDeviationRegistryBatch(id, fieldName, batch.id);
      return;
    }
    if (form.id === 'deviation-registry-apply') await api.apply(selected, batchId);
    if (form.id === 'deviation-registry-rollback') await api.rollback(selected, batchId, data.reason);
    if (current()) await showDeviationRegistryBatch(id, fieldName, batchId);
  } catch (error) {
    if (current()) formError(form, error, deviationRegistryError);
  } finally {
    submit.disabled = false;
  }
}

function showDeviationImport() {
  if (!['owner', 'demo_user'].includes(role()) || offline) return;
  const options = [...deviationSourceLabels].map(([value, label]) => `<option value="${value}">${esc(t(label))}</option>`).join('');
  showModal(t('evidenceImport'), `<form id="deviation-import-form"><div class="form-error" role="alert" tabindex="-1" hidden></div>
    <p>${t('evidenceImportHint')}</p><div class="form-grid">
    ${field('evidenceSource', 'sourceSystem', '', { required: true, options })}
    ${field('evidenceExportDate', 'exportDate', '', { type: 'date', required: true })}
    ${field('evidenceScope', 'scope', '', { max: 240, required: true })}
    <label class="field"><span><input type="checkbox" name="complete"> ${t('evidenceComplete')}</span></label>
    <label class="field full">${t('attachmentFile')}<input name="file" type="file" accept=".xlsx" required></label></div>${formActions()}</form>`, { notebook: true });
}

async function showCoreDetail(module, id) {
  const selected = siteId;
  const modalStyle = { notebook: module === 'deviations' };
  showModal(t('coreDetails'), `<p role="status">${t('loading')}</p>`, modalStyle);
  $('#modal').classList.add('core-modal');
  const version = modalVersion;
  try {
    if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
    const wantsDeclarations = module === 'progress' && moduleVisible('progress');
    const [row, events, files, members, declarations] = await Promise.all([
      module === 'deviations' ? freshApi.getDeviation(id, { registryHistory: canReadDeviationRegistry() })
        : ({ progress: freshApi.getProgress, impacts: freshApi.getImpact }[module])(id),
      module === 'deviations' ? freshApi.listDeviationEvents(id) : [],
      module === 'deviations' ? freshApi.listAttachments({ site_id: selected, entity_type: 'deviation', entity_id: id }) : [],
      module === 'deviations' && deviationWrite() ? freshApi.listAssignable(selected, 'deviation') : [],
      // A failed declaration read must not blank the item: the panel says it is
      // unavailable instead of claiming there is no declaration.
      wantsDeclarations ? freshApi.listProgressDeclarations(id).catch(() => null) : null,
    ]);
    if (version !== modalVersion || siteId !== selected || !$('#modal').open) return;
    if (row.siteId !== selected) throw new Error('forbidden');
    // A rejection keeps its author and reason only in the append-only history.
    // The await can outlive this modal: the context guard must run again after
    // it, or a closed (or replaced) detail would be repainted by a stale read.
    const declarationEvents = wantsDeclarations && Array.isArray(declarations) && declarations.length
      ? await freshApi.listProgressDeclarationEvents(declarations[0].id).catch(() => null) : null;
    if (version !== modalVersion || siteId !== selected || !$('#modal').open) return;
    if (['progress', 'deviations'].includes(module)) {
      const previous = todayResource(module);
      const { impacts, registryHistory, ...record } = row;
      const updated = { ...previous.find(item => item.id === row.id), ...record };
      rememberTodayResource(module, [...previous.filter(item => item.id !== row.id), updated]);
    }
    let content;
    if (module === 'deviations') {
      state.attachments = [...state.attachments.filter(file => file.entity_type !== 'deviation' || file.entity_id !== id || file.localOnly), ...files];
      const details = coreFields(row, [['deviationNo', 'coreReference', deviationCode], ['status', 'status', deviationState], ['priority', 'priority'], ['problemDescription', 'coreDescription'], ['author', 'coreAuthor'], ['assignedTo', 'coreAssignedTo'], ['plcArea', 'area'], ['creationDate', 'coreCreated', coreDate], ['dueDate', 'due', coreDate], ['approvedDate', 'coreApprovedDate', coreDate], ['closedDate', 'coreClosed', coreDate], ['actualCost', 'coreActualCost'], ['claimQuantity', 'coreClaimQuantity'], ['laborHours', 'coreLaborHours'], ['completedTasksPct', 'coreCompletedPct']]);
      // A reference names the linked record with the data already loaded: the
      // full identifier stays in the data-* attributes of the row. The data is
      // resolved only when the record has references.
      const references = row.links?.length ? `<ul class="core-links">${row.links.map(link => {
        const { typeLabel, label, entityType, entityId } = deviationLinkLabel(link, {
          t,
          tasks: (state.tasks || []).filter(task => task.siteId === selected),
          progressItems: [...todayResource('progress'), ...coreData('progress')],
          diary: (state.diary || []).filter(entry => entry.siteId === selected),
        });
        const value = entityType === 'task' && entityId
          ? `<button type="button" data-command="detail" data-id="${esc(entityId)}">${esc(label)}</button>`
          : esc(label);
        return `<li data-entity-type="${esc(entityType || '')}" data-entity-id="${esc(entityId || '')}">${esc(typeLabel)}: ${value}</li>`;
      }).join('')}</ul>` : `<p>${t('coreNoReferences')}</p>`;
      const linkedImpacts = moduleVisible('impacts') && row.impacts?.length
        ? `<h3>${t('coreLinkedImpacts')}</h3><ul class="core-links">${row.impacts.map(impact =>
          `<li>${coreDetailButton('impacts', impact)} ${coreStatus(impact.status, impactLabel(impact.status))}</li>`).join('')}</ul>` : '';
      // Two tabs keep the sheet readable: everything about the record, then what it points to.
      content = `<div class="detail-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="true" class="selected" data-command="detail-tab" data-panel="data">${t('coreDetails')}</button>
        <button type="button" role="tab" aria-selected="false" data-command="detail-tab" data-panel="refs">${t('coreReferences')}</button>
      </div><div class="detail-panel" data-detail-panel="data">${details}${deviationRegistrySection(row)}${deviationGovernance(row, events, members)}</div><div class="detail-panel" data-detail-panel="refs" hidden>${references}${linkedImpacts}</div>`;
    } else if (module === 'progress') {
      const day = value => value ? dateLabel(String(value).slice(0, 10)) : null;
      content = progressValue(row) + progressVerificationWarning(row) + coreFields({ ...row, wbsId: [row.wbsCode, row.wbsDescription].filter(Boolean).join(' · ') || '—',
        plannedStart: day(row.plannedStart), plannedFinish: day(row.plannedFinish), actualStart: day(row.actualStart) },
      [['description', 'coreDescription'], ['section', 'coreSection'], ['plcArea', 'area'], ['wbsId', 'wbs'], ['assignedTo', 'coreAssignedTo'], ['progressPct', 'coreProgressPct'], ['plannedProgressPct', 'corePlannedPct'], ['deltaProgressSource', 'coreDeltaPct'], ['bookedHours', 'coreBookedHours'], ['plannedStart', 'wbsPlannedStart'], ['plannedFinish', 'wbsPlannedFinish'], ['actualStart', 'coreActualStart'], ['expectedDelay', 'coreExpectedDelay'], ['hasFiles', 'coreHasFiles'], ['hasNotes', 'coreHasNotes'], ['hasDeviations', 'coreHasDeviations']]);
      content += progressStepsSection(row);
      if (wantsDeclarations) content += declarationSection(row, declarations, {
        role: role(), userId: session?.user?.id, offline: offline || !navigator.onLine,
        t, esc, language, events: declarationEvents, dateLabel: value => dateLabel(String(value).slice(0, 10)),
      });
    } else {
      content = coreFields({ ...row, status: impactLabel(row.status), claimAmount: row.claimAmount == null ? null : money(row.claimAmount),
        settlementAmount: row.settlementAmount == null ? null : money(row.settlementAmount) },
      [['status', 'status'], ['claimAmount', 'coreClaimAmount'], ['settlementAmount', 'coreSettlementAmount'], ['result', 'coreResult'], ['createdAt', 'coreCreated'], ['closedAt', 'coreClosed']]);
      content += `<h3>${t('coreLinkedDeviations')}</h3>${row.deviations?.length ? `<ul class="core-links">${row.deviations.map(deviation => `<li>${coreDetailButton('deviations', deviation, [deviation.deviationNo, deviation.title || deviation.id].filter(Boolean).join(' · '))} ${coreStatus(deviation.status)}</li>`).join('')}</ul>` : `<p>${t('coreNoReferences')}</p>`}`;
      const transitions = impactTransitions(row.status);
      if (permissions().transition && transitions.length) content += `<form id="impact-transition-form" data-id="${esc(id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><div class="form-grid"><label class="field">${t('transitionTo')}<select name="to" required>${transitions.map(status => `<option value="${status}">${t(status)}</option>`).join('')}</select></label><label class="field core-result" id="impact-result-field" ${transitions[0] !== 'closed' ? 'hidden' : ''}>${t('coreResult')}<select name="result" ${transitions[0] === 'closed' ? 'required' : 'disabled'}><option value="">${t('coreChoose')}</option>${IMPACT_RESULTS.map(result => `<option value="${result}">${t(result)}</option>`).join('')}</select></label></div>${formActions()}</form>`;
    }
    showModal(row.title || row.description || t('coreDetails'), content, modalStyle);
    $('#modal').classList.add('core-modal');
  } catch (error) {
    if (version === modalVersion && $('#modal').open) showModal(t('coreDetails'), `<p role="alert">${esc(errorMessage(error))}</p>${button('retry', 'core-detail', `data-module="${module}" data-id="${esc(id)}"`)}`, modalStyle);
  }
}
function showBookingDelete(id) {
  if (!permissions().book || !moduleVisible('workforce_names')) return toast(t('forbidden'));
  const row = coreData('bookings').find(booking => booking.id === id);
  if (!row) return;
  showModal(t('coreDeleteBooking'), `<form id="booking-delete-form" data-id="${esc(id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><p>${t('coreDeleteConfirm')}</p><p>${coreNumber(row.hours, 'hours')} ${t('coreAppBookedHours')} · ${esc(progressLabel(coreData('progress').find(item => item.id === row.siteProgressItemId)))}</p><div class="form-actions">${button('cancel', 'close-modal')}<button type="submit" class="danger">${t('coreDelete')}</button></div></form>`);
}
const canReconcileTools = () => ['owner', 'editor'].includes(role()) && moduleVisible('tools') && moduleVisible('registry');
const toolCompanyRelationship = value => t({ owner: 'toolCompanyOwner', custodian: 'toolCompanyCustodian', supplier: 'toolCompanySupplier' }[value]);
const toolBatchStatus = value => t({ decided: 'toolBatchDecided', applied: 'toolBatchApplied', rolled_back: 'toolBatchRolledBack' }[value]);
const toolCompanyOptions = companies => `<option value="">${t('toolCompanyChoose')}</option>` + companies.map(company =>
  `<option value="${esc(company.id)}" data-revision="${esc(company.revision)}">${esc(company.name)} · ${esc(company.id)}</option>`).join('');
const toolCompanyFormError = '<div class="form-error" role="alert" tabindex="-1" hidden></div>';

async function showToolCompany(id) {
  if (!canReconcileTools()) return toast(t('forbidden'));
  if (offline || !navigator.onLine) return toast(t('coreOnlineOnly'));
  const selected = siteId;
  showModal(t('toolCompanyLink'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const [preview, batches] = await Promise.all([
      freshApi.previewToolCompanies(selected, [{ recordId: id, field: 'company' }]),
      freshApi.listToolCompanyBatches(selected, id),
    ]);
    if (version !== modalVersion || selected !== siteId || !$('#modal').open) return;
    const [item] = preview.items;
    const { source, candidates } = item;
    const attrs = `data-record-id="${esc(id)}"`;
    const decision = `<form id="tool-company-decide" ${attrs}>${toolCompanyFormError}
      <div class="form-grid">
        ${field('toolCompanyDecision', 'decision', '', { required: true, options: `<option value="">${t('toolCompanyChoose')}</option>
          <option value="link">${t('toolCompanyExisting')}</option><option value="create">${t('toolCompanyCreate')}</option>
          <option value="unresolved">${t('toolCompanyUnresolved')}</option>` })}
        <div data-company-decision="link" hidden>${field('toolCompanyExisting', 'companyId', '', { options: toolCompanyOptions(candidates.records) })}</div>
        <div data-company-decision="create" hidden>${field('toolCompanyNewName', 'name', '', { max: 200 })}</div>
        <div data-company-decision="link create" hidden>${field('toolCompanyRelationship', 'relationship', '', { options:
          `<option value="">${t('toolCompanyChoose')}</option>` + ['owner', 'custodian', 'supplier'].map(value =>
            `<option value="${value}">${esc(toolCompanyRelationship(value))}</option>`).join('') })}</div>
        ${field('toolCompanyReason', 'reason', '', { type: 'textarea', full: true, required: true, max: 2000 })}
      </div>${formActions('toolBatchDecide')}</form>`;
    const disabled = `<p>${t('toolCompanyDisabled')}</p>${role() === 'owner' ?
      `<form id="tool-company-activate" ${attrs}>${toolCompanyFormError}<button type="submit">${t('toolCompanyActivate')}</button></form>` : ''}`;
    showModal(t('toolCompanyLink'), `<h3>${esc(source.name)}</h3>
      <p>${t('toolCompanyOriginal')} · ${coreValue(source.company)}<br>${t('status')} · ${esc(t(toolStatusLabelKey(source.status)))}</p>
      ${source.notes ? `<p class="prewrap">${esc(source.notes)}</p>` : ''}
      ${source.link ? `<p>${t('toolCompanyLink')} · ${esc(source.link.company_label)} · ${esc(toolCompanyRelationship(source.link.relationship))}</p>` : ''}
      ${preview.adoption.enabled ? `<p>${esc(t('toolCompanySuggestions').replace('{count}', String(candidates.total)))}</p>
        <form id="tool-company-search" ${attrs}>${toolCompanyFormError}
          ${field('toolCompanySearch', 'companySearch', source.company?.slice(0, 200) ?? '', { required: true, max: 200 })}
          <button type="submit">${t('toolCompanySearch')}</button><p role="status"></p>
        </form>${decision}` : disabled}
      ${batches.length ? `<h3>${t('toolBatchHistory')}</h3><ul>${batches.map(batch =>
        `<li>${esc(toolBatchStatus(batch.status))} · ${esc(batch.decidedAt)} ${button('coreDetails', 'tool-company-batch',
          `${attrs} data-id="${esc(batch.id)}"`, 'small')}</li>`).join('')}</ul>` : ''}`);
    const form = $('#tool-company-decide');
    if (form) {
      form.occurrence = { recordId: id, field: item.field, revision: item.revision };
      form.batchId = crypto.randomUUID();
    }
  } catch (error) {
    if (version === modalVersion && $('#modal').open) showModal(t('toolCompanyLink'), `<p role="alert">${esc(errorMessage(error))}</p>`);
  }
}

async function showToolCompanyBatch(id, recordId) {
  if (!canReconcileTools()) return toast(t('forbidden'));
  const selected = siteId;
  showModal(t('toolBatchHistory'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const batch = await freshApi.getToolCompanyBatch(selected, id);
    if (version !== modalVersion || selected !== siteId || !$('#modal').open) return;
    const attrs = `data-batch-id="${esc(id)}" data-record-id="${esc(recordId)}"`;
    const outcomes = new Map(batch.apply?.items.map(item => [item.recordId, item]) ?? []);
    const compensations = new Map(batch.rollback?.items.map(item => [item.recordId, item]) ?? []);
    showModal(t('toolBatchHistory'), `<p>${esc(toolBatchStatus(batch.status))} · ${esc(batch.decidedAt)}</p>
      ${batch.rollback ? `<p>${t('toolCompanyReason')} · ${esc(batch.rollback.reason)}</p>` : ''}
      <ul>${batch.items.map(item => {
        const outcome = outcomes.get(item.recordId), compensation = compensations.get(item.recordId);
        const status = compensation?.status ?? outcome?.status;
        const detail = { applied: 'toolBatchApplied', matched: 'toolCompanyAlreadyLinked', unresolved: 'toolCompanyUnresolved',
          stale: 'toolCompanyStale', conflicting: 'toolCompanyConflict', compensated: 'toolBatchRolledBack' }[status];
        const code = compensation?.code ?? outcome?.code;
        return `<li><strong>${esc(item.source.name)}</strong> · ${coreValue(item.source.company)}
          <br>${item.target ? esc(item.target.name) + ' · ' + esc(toolCompanyRelationship(item.target.relationship)) : t('toolCompanyUnresolved')}
          <br>${esc(item.decision.reason)}${detail ? '<br>' + esc(t(errorKeys[code] || detail)) : ''}</li>`;
      }).join('')}</ul>
      ${batch.status === 'decided' ? `<form id="tool-company-apply" ${attrs}>${toolCompanyFormError}${formActions('toolBatchApply')}</form>` : ''}
      ${batch.status === 'applied' && role() === 'owner' ? `<form id="tool-company-rollback" ${attrs}>${toolCompanyFormError}
        <p>${t('toolCompanyRollbackHint')}</p>${field('toolCompanyReason', 'reason', '', { required: true, max: 2000 })}
        ${formActions('toolBatchRollback')}</form>` : ''}
      ${button('back', 'tool-company', `data-id="${esc(recordId)}"`)}`);
  } catch (error) {
    if (version === modalVersion && $('#modal').open) showModal(t('toolBatchHistory'), `<p role="alert">${esc(errorMessage(error))}</p>`);
  }
}

async function submitToolCompany(form) {
  if (form.dataset.saving) return;
  const version = modalVersion, selected = siteId, user = session?.user.id;
  const current = () => version === modalVersion && selected === siteId && form.isConnected && $('#modal').open;
  const { recordId, batchId } = form.dataset;
  const data = Object.fromEntries(new FormData(form));
  const submit = form.querySelector('[type=submit]');
  submit.disabled = true;
  form.dataset.saving = 'true';
  form.querySelector('.form-error').hidden = true;
  try {
    if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
    if (!canReconcileTools()) throw new Error('forbidden');
    if (form.id === 'tool-company-search') {
      const companies = await freshApi.listRegistry(selected, 'companies', { q: data.companySearch, limit: 50 });
      if (current()) {
        const select = $('#tool-company-decide [name=companyId]');
        const previous = select.value;
        select.innerHTML = toolCompanyOptions(companies);
        if (companies.some(company => company.id === previous)) select.value = previous;
        form.querySelector('[role=status]').textContent = t(companies.length === 50 ? 'toolCompanySearchLimit' : 'toolCompanyFound')
          .replace('{count}', String(companies.length));
      }
      return;
    }
    if (form.id === 'tool-company-activate') {
      await api.activateToolCompanies(selected);
      if (session?.user.id === user) coreCache.get(selected)?.delete('tools');
      if (current()) { render(); await showToolCompany(recordId); }
      return;
    }
    if (form.id === 'tool-company-decide') {
      const decision = { action: data.decision, reason: data.reason };
      if (decision.action !== 'unresolved') {
        if (!data.relationship) throw new Error('toolCompanyDecisionRequired');
        decision.relationship = data.relationship;
      }
      if (decision.action === 'link') {
        if (!data.companyId) throw new Error('toolCompanyDecisionRequired');
        decision.companyId = data.companyId;
        decision.companyRevision = Number(form.elements.companyId.selectedOptions[0].dataset.revision);
      } else if (decision.action === 'create') {
        if (!data.name.trim()) throw new Error('toolCompanyDecisionRequired');
        decision.name = data.name;
      }
      const batch = await api.decideToolCompanies(selected, { batchId: form.batchId, decisions: [{ ...form.occurrence, decision }] });
      if (current()) await showToolCompanyBatch(batch.id, recordId);
      return;
    }
    if (form.id === 'tool-company-apply') await api.applyToolCompanyBatch(selected, batchId);
    if (form.id === 'tool-company-rollback') await api.rollbackToolCompanyBatch(selected, batchId, data.reason);
    if (session?.user.id === user) coreCache.get(selected)?.delete('tools');
    if (current()) { render(); await showToolCompanyBatch(batchId, recordId); }
  } catch (error) {
    if (current()) formError(form, error);
  } finally {
    delete form.dataset.saving;
    submit.disabled = false;
  }
}

function showToolForm() {
  if (!permissions().tools) return toast(t('forbidden'));
  const editing = toolEditingId ? coreData('tools').find(tool => tool.id === toolEditingId) : null;
  const statusOptions = TOOL_STATUSES.map(status => `<option value="${status}" ${(editing?.status || 'available') === status ? 'selected' : ''}>${t(toolStatusLabelKey(status))}</option>`).join('');
  showModal(t(editing ? 'toolEdit' : 'toolAdd'), `<form id="tool-form" data-id="${esc(editing?.id || '')}"><div class="form-error" role="alert" tabindex="-1" hidden></div><div class="form-grid">${field('toolName', 'name', editing?.name || '', { required: true, max: 120 })}${field('toolCode', 'code', editing?.code || '', { max: 200 })}${field('toolCompany', 'company', editing?.company || '', { max: 200 })}${field('toolStatus', 'status', editing?.status || 'available', { required: true, options: statusOptions })}${field('toolLocation', 'location', editing?.location || '', { max: 200 })}${field('toolNotes', 'notes', editing?.notes || '', { type: 'textarea', full: true, max: 10000 })}</div><div class="form-actions">${button('cancel', 'close-modal')}<button type="submit" class="primary">${t(editing ? 'toolSaveChanges' : 'toolSave')}</button></div></form>`);
}
function showToolDelete(id) {
  if (!permissions().tools) return toast(t('forbidden'));
  const row = coreData('tools').find(tool => tool.id === id);
  if (!row) return toast(t('toolNotFound'));
  showModal(t('toolDelete'), `<form id="tool-delete-form" data-id="${esc(id)}"><div class="form-error" role="alert" tabindex="-1" hidden></div><p>${t('toolDeleteConfirm')}</p><p><strong>${esc(row.name)}</strong>${row.code ? ` · ${esc(row.code)}` : ''}${row.company ? ` · ${esc(row.company)}` : ''}</p><div class="form-actions">${button('cancel', 'close-modal')}<button type="submit" class="danger">${t('coreDelete')}</button></div></form>`);
}
async function submitTool(form, data) {
  const selected = siteId, user = session?.user.id, version = modalVersion;
  if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
  if (!permissions().tools) throw new Error('forbidden');
  if (form.id === 'tool-delete-form') {
    await api.deleteTool(form.dataset.id);
  } else {
    const input = { siteId: selected, name: data.name, code: data.code, company: data.company,
      status: data.status, location: data.location, notes: data.notes };
    if (form.dataset.id) await api.updateTool(form.dataset.id, input);
    else await api.createTool(input);
  }
  if (session?.user.id !== user) return;
  coreCache.get(selected)?.delete('tools');
  if (selected !== siteId) return;
  if ((form.id === 'tool-delete-form' || form.id === 'tool-form') && version === modalVersion) closeModal();
  toolEditingId = '';
  render();
  toast(t(form.id === 'tool-delete-form' ? 'toolDeleted' : 'toolSaved'));
}
// Progress declarations are strictly online and are not part of the offline
// queue: the form only exists while a connection does. On success the item
// detail is reopened so declared, verified and version all come from the server.
async function submitProgressDeclaration(form, data) {
  if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
  if (!moduleVisible('progress')) throw new Error('forbidden');
  const selected = siteId;
  // The write can outlive its modal: capture the context now and never reopen a
  // detail the user closed, or overwrite a modal opened in the meantime.
  const modalStamp = modalVersion;
  const stillCurrent = () => modalVersion === modalStamp && siteId === selected && Boolean($('#modal').open);
  const itemId = form.id === 'progress-declaration-form' ? form.dataset.id : form.dataset.item;
  const note = String(data.note ?? '').trim();
  const rawVersion = data.version;
  const version = rawVersion === undefined || rawVersion === '' ? null : Number(rawVersion);
  if (version !== null && (!Number.isInteger(version) || version < 1)) throw new Error('invalidData');
  try {
    if (form.id === 'progress-declaration-form') {
      const percent = Number(data.percent);
      if (data.percent === '' || !Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error('invalidData');
      await api.declareProgress(itemId, { percent, ...(note ? { note } : {}), ...(version === null ? {} : { version }) });
    } else {
      const decision = data.decision;
      if (!['verified', 'rejected'].includes(decision)) throw new Error('invalidData');
      if (decision === 'rejected' && note.length < REJECT_NOTE_MIN) throw new Error('progressDeclarationNoteTooShort');
      const verifiedPercent = Number(data.verified_percent);
      if (decision === 'verified' && (data.verified_percent === '' || !Number.isFinite(verifiedPercent)
          || verifiedPercent < 0 || verifiedPercent > 100)) throw new Error('invalidData');
      await api.reconcileProgressDeclaration(form.dataset.id, {
        decision, ...(decision === 'verified' ? { verifiedPercent } : {}), ...(note ? { note } : {}), version,
      });
    }
  } catch (error) {
    if (error?.code === 'PROGRESS_DECLARATION_CONFLICT' && itemId) {
      // The version we read is stale: reload the panel, then say what happened —
      // but only if this detail is still the open one.
      if (!stillCurrent()) return;
      coreCache.get(selected)?.delete('progressStatus');
      await showCoreDetail('progress', itemId);
      showDeclarationMessage('progressDeclarationConflict');
      return;
    }
    throw error;
  }
  // The declaration or its decision changed the derived status: the list badge
  // and summary must be read again on the next render.
  coreCache.get(selected)?.delete('progressStatus');
  if (!stillCurrent()) return;
  await showCoreDetail('progress', itemId);
  // Repaint the list behind the open detail so the badge follows the write now,
  // not at the next navigation. The detail stays open.
  render();
  toast(t('actionSaved'));
}

// A conflict can leave the caller without a form (the author may have changed),
// so the message goes at the top of the panel rather than into a field error.
function showDeclarationMessage(key) {
  const panel = $('#modal .progress-declaration');
  if (!panel) { toast(t(key)); return; }
  const notice = panel.querySelector('.progress-declaration-notice') || document.createElement('p');
  notice.className = 'form-error progress-declaration-notice';
  notice.setAttribute('role', 'alert');
  notice.tabIndex = -1;
  notice.textContent = t(key);
  if (!notice.isConnected) panel.prepend(notice);
  notice.focus();
}

async function submitCore(form, data) {
  if (form.id === 'progress-declaration-form' || form.id === 'progress-declaration-reconcile-form') {
    await submitProgressDeclaration(form, data);
    return;
  }
  const selected = siteId, user = session?.user.id, version = modalVersion;
  if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
  const isImpact = form.id === 'impact-transition-form';
  const isSteps = form.id === 'progress-steps-form', isType = form.id === 'progress-type-form';
  const isHours = form.id === 'progress-hours-form';
  if (isSteps || isHours) { if (!permissions().steps) throw new Error('forbidden'); }
  else if (isType) { if (!permissions().assign) throw new Error('forbidden'); }
  else if (!(isImpact ? permissions().transition : permissions().book && moduleVisible('workforce_names'))) throw new Error('forbidden');
  if (isHours) {
    const hours = data.planned_hours === '' ? null : Number(data.planned_hours);
    if (hours !== null && (!Number.isFinite(hours) || hours < 0 || hours > 1e6)) throw new Error('invalidData');
    await api.updateProgress(form.dataset.id, { planned_hours: hours });
  } else if (form.id === 'booking-form') {
    const hours = Number(data.hours);
    if (!data.hours || !Number.isFinite(hours) || hours < 0) throw new Error('invalidData');
    await api.createBooking({ workDayId: data.workDayId, siteProgressItemId: data.siteProgressItemId, hours });
  } else if (form.id === 'booking-delete-form') await api.deleteBooking(form.dataset.id);
  else if (isSteps) {
    const steps = Object.entries(data).filter(([key]) => key.startsWith('percent-'))
      .map(([key, value]) => ({ step_id: key.slice('percent-'.length), percent: value === '' ? 0 : Number(value) }))
      .filter(step => Number.isFinite(step.percent) && step.percent >= 0 && step.percent <= 100);
    if (!steps.length) throw new Error('invalidData');
    await api.setStepProgress(form.dataset.id, steps);
  } else if (isType) {
    await api.assignProgressType(form.dataset.id, data.progress_type_id || null);
  } else {
    if (data.to === 'closed' && !IMPACT_RESULTS.includes(data.result)) throw new Error('coreResultRequired');
    await api.transitionImpact(form.dataset.id, data);
  }
  if (session?.user.id !== user) return;
  const cache = coreCache.get(selected);
  if (!isImpact && state.todayResources?.[selected]) { delete state.todayResources[selected].progress; void accountLock(persistState).catch(() => { storageError = true; }); }
  overviewCache.delete(selected);
  for (const key of isImpact ? ['impacts'] : ['bookings', 'progress']) cache?.delete(key);
  if (selected !== siteId) return;
  if (form.id !== 'booking-form' && version === modalVersion) closeModal();
  render(); toast(t('actionSaved'));
  if (isImpact || isSteps || isType || isHours) void showCoreDetail(isImpact ? 'impacts' : 'progress', form.dataset.id);
}

// Cross-module exceptions dashboard (phase 1 UI, online-only read aggregate).
// The cache is keyed by user, scope and filters; invalidation bumps the epoch
// so a response that belongs to a previous site or session is never rendered.
const exceptionsCache = new Map();
const exceptionsLoading = new Map();
const exceptionsErrors = new Map();
let exceptionsEpoch = 0;
let exceptionsFilters = { scopeAll: false, rule: '', urgency: '' };
let exceptionsLastData = null;
let pendingExceptionDetail = null;

function exceptionsCacheKey(user, selected, filters) {
  return `${user ?? ''}:${filters.scopeAll ? 'all' : (selected ?? '')}:${filters.rule || ''}:${filters.urgency || ''}`;
}
function exceptionsQueryParams(selected, filters) {
  const params = {};
  if (!filters.scopeAll && selected) params.siteId = selected;
  if (filters.rule) params.rule = filters.rule;
  if (filters.urgency) params.urgency = filters.urgency;
  return params;
}
// Source-module writes and returns from a detail only need the aggregate data
// cleared; the active filters and origin context stay untouched.
function invalidateExceptionsCache() {
  exceptionsEpoch += 1;
  exceptionsCache.clear();
  exceptionsLoading.clear();
  exceptionsErrors.clear();
  exceptionsLastData = null;
}
function invalidateExceptions() {
  exceptionsEpoch += 1;
  exceptionsCache.clear();
  exceptionsLoading.clear();
  exceptionsErrors.clear();
  exceptionsLastData = null;
  pendingExceptionDetail = null;
}
function exceptionsViewContext() {
  const site = currentSite();
  return {
    t, esc, language,
    timeZone: timeZoneForSite(site),
    siteLabel: site ? [site.code, site.name].filter(Boolean).join(' · ') : '',
  };
}
async function loadExceptions(selected, filters, key) {
  if (exceptionsLoading.has(key)) return exceptionsLoading.get(key);
  const epoch = exceptionsEpoch, user = session?.user?.id;
  const loading = (async () => {
    try {
      const data = await freshApi.getExceptions(exceptionsQueryParams(selected, filters));
      if (epoch !== exceptionsEpoch || session?.user?.id !== user) return null;
      exceptionsCache.set(key, data);
      exceptionsErrors.delete(key);
      return data;
    } catch (error) {
      if (epoch === exceptionsEpoch && session?.user?.id === user) exceptionsErrors.set(key, error);
      throw error;
    }
  })().finally(() => { if (exceptionsLoading.get(key) === loading) exceptionsLoading.delete(key); });
  exceptionsLoading.set(key, loading);
  return loading;
}
function renderExceptions() {
  if (view !== 'exceptions' || !moduleVisible('exceptions')) return;
  const actions = button('exceptionsRefresh', 'exceptions-reload');
  $('#main').innerHTML = heading('exceptions', 'exceptionsSub', actions);
  if (offline || !navigator.onLine) {
    $('#main').removeAttribute('aria-busy');
    $('#main').insertAdjacentHTML('beforeend', empty('coreOnlineOnly', 'coreOnlineHint'));
    return;
  }
  const selected = siteId, filters = { ...exceptionsFilters };
  const key = exceptionsCacheKey(session?.user?.id, selected, filters);
  $('#main').insertAdjacentHTML('beforeend', '<div id="exceptions-view"></div>');
  const root = $('#exceptions-view');
  const cached = exceptionsCache.get(key);
  const failure = exceptionsErrors.get(key);
  if (cached) {
    exceptionsLastData = cached;
    $('#main').removeAttribute('aria-busy');
    root.innerHTML = exceptionsContentMarkup(cached, filters, exceptionsViewContext());
    return;
  }
  if (failure) {
    exceptionsLastData = null;
    $('#main').removeAttribute('aria-busy');
    root.innerHTML = `<div class="exceptions-error" role="alert"><p>${esc(errorMessage(failure))}</p><button type="button" data-command="exceptions-reload">${esc(t('retry'))}</button></div>`;
    return;
  }
  $('#main').setAttribute('aria-busy', 'true');
  root.innerHTML = `<p role="status">${esc(t('loading'))}</p>`;
  const epoch = exceptionsEpoch;
  void loadExceptions(selected, filters, key).then(() => {
    if (epoch === exceptionsEpoch && selected === siteId && view === 'exceptions') render();
  }).catch(error => {
    if (epoch !== exceptionsEpoch || selected !== siteId || view !== 'exceptions') return;
    exceptionsErrors.set(key, error);
    render();
  });
}
function exceptionItemById(id, ruleId, siteIdValue, targetView) {
  const candidates = [];
  if (exceptionsLastData) candidates.push(exceptionsLastData);
  for (const data of exceptionsCache.values()) if (data !== exceptionsLastData) candidates.push(data);
  for (const data of candidates) {
    for (const rule of data?.rules || []) {
      if (ruleId && rule.id !== ruleId) continue;
      for (const item of rule.items || []) {
        if (item.id === id && (!targetView || item.target?.view === targetView)
          && (!siteIdValue || item.siteId === siteIdValue)) return item;
      }
    }
  }
  return null;
}
function exceptionsOriginBannerMarkup() {
  const origin = typeof originContext === 'object' && originContext?.source === 'exceptions' ? originContext : null;
  if (!origin) return '';
  return `<section class="origin-banner" role="status" aria-label="${esc(t('exceptionsOriginTitle'))}">
    <p><strong>${esc(t('exceptionsOriginTitle'))}</strong> · ${esc(t('exceptionsOriginNote'))}</p>
    <div class="notebook-actions"><button type="button" data-command="origin-back-exceptions">← ${esc(t('exceptionsBack'))}</button></div>
  </section>`;
}
function exceptionsOriginModalMarkup() {
  if (typeof originContext !== 'object' || originContext?.source !== 'exceptions') return '';
  return `<p class="exceptions-origin-return"><button type="button" data-command="origin-back-exceptions">← ${esc(t('exceptionsBack'))}</button></p>`;
}
function exceptionsReturnToOrigin() {
  const origin = typeof originContext === 'object' && originContext?.source === 'exceptions' ? originContext : null;
  closeModal();
  originContext = null;
  if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache();
  if (origin) {
    if (origin.siteId && origin.siteId !== siteId && state.sites.some(site => site.id === origin.siteId)) selectSite(origin.siteId);
    if (origin.filters) exceptionsFilters = { ...origin.filters };
  }
  if (view === 'exceptions') render(); else go('exceptions');
}
function openPendingExceptionDetail() {
  const pending = pendingExceptionDetail;
  pendingExceptionDetail = null;
  if (!pending || view !== pending.view) return;
  if (pending.view === 'quality') void showQualityNcrDetail(pending.id);
  else if (pending.view === 'wirs') void showWirDetail(pending.id);
  else if (pending.view === 'itp') void showItpDetail(pending.id);
  else if (pending.view === 'punch') void showPunchDetail(pending.id);
  else if (pending.view === 'correspondence') void showCorrespondenceDetail(pending.id);
}
function openExceptionItem(item) {
  if (!item || !item.target?.view) return;
  const targetView = item.target.view;
  const targetSiteId = item.siteId || siteId;
  if (!moduleVisible(targetView, targetSiteId)) { toast(t('moduleUnavailable')); return; }
  const originalSiteId = siteId;
  const origin = {
    source: 'exceptions', targetView, targetId: item.target.id,
    returnTo: 'exceptions', siteId: originalSiteId, filters: { ...exceptionsFilters },
  };
  const switching = item.siteId && item.siteId !== siteId && state.sites.some(site => site.id === item.siteId);
  if (switching) selectSite(item.siteId);
  originContext = origin;
  if (targetView === 'tasks') {
    taskView = 'list';
    go('tasks');
    return;
  }
  if (targetView === 'workforce_presence') { go('workforce_presence'); return; }
  if (['quality', 'wirs', 'itp', 'punch', 'correspondence'].includes(targetView)) {
    pendingExceptionDetail = { view: targetView, id: item.target.id };
    go(targetView);
    return;
  }
  go(targetView);
}
function render() {
  document.body.classList.toggle('report-view', view === 'report');
  renderChrome();
  // A background reload (visibility change, queue sync) repaints the whole screen.
  // While the message composer holds unsaved text, that repaint would replace the
  // form and lose it, so it is deferred; the next render after the user saves or
  // cancels paints normally. The deferral requires a session: a logout must clear
  // the screen even with unsaved text in it, or the form would outlive the session
  // it belongs to. Navigating elsewhere also drops the marker, so the screen it
  // described is gone.
  const main = $('#main');
  // The marker survives only for the same view, session, user and site: anything
  // else means the screen it described is gone.
  const scope = session ? `${session.user.id}:${siteId}` : '';
  if (main && (view !== 'client_messages' || !session || main.clientMessagesScope !== scope)) {
    main.clientMessagesDirty = false;
    main.clientMessagesScope = '';
  }
  if (view === 'client_messages' && session && main?.clientMessagesDirty) return;
  const busy = loading || (!session && typeof sessionInvalidations !== 'undefined' && sessionInvalidations > 0);
  $('#main').setAttribute('aria-busy', String(busy));
  if (busy) {
    $('#main').innerHTML = view === 'today' ? `<div role="status" aria-label="${t('loading')}">${todaySkeleton(3)}</div>` : `<p role="status">${t('loading')}</p>`;
    return;
  }
  if (session?.password_change_required) { $('#main').innerHTML = ''; return; }
  if (session && privacyNoticePending()) {
    // The blocking banner carries the notice acknowledgement; no domain view is painted.
    $('#main').innerHTML = '<div class="privacy-blocked-page"></div>';
    return;
  }
  if (!session && (!loadError || loadError.status === 401)) {
    const passkeys = supportsPasskeys();
    const { date, shift } = operationalDay();
    $('#main').innerHTML = `<div class="cover">
      <div class="hero-frame">
      <section class="hero" aria-labelledby="cover-title">
        <div class="hero-copy">
          <p class="invite-pill"><span class="invite-dot" aria-hidden="true"></span><span data-login-text="invitePill">${esc(t('invitePill'))}</span></p>
          <h1 id="cover-title"><span data-login-text="heroTitleA">${esc(t('heroTitleA'))}</span> <span data-login-text="heroTitleB">${esc(t('heroTitleB'))}</span></h1>
          <p class="hero-lede" data-login-text="heroLede">${esc(t('heroLede'))}</p>
          <div class="hero-actions">
            <a class="hero-cta" href="#login-panel" data-login-text="heroCta">${esc(t('heroCta'))}</a>
            <a class="hero-secondary" href="#login-panel"><span data-login-text="heroExplore">${esc(t('heroExplore'))}</span> <span aria-hidden="true">→</span></a>
          </div>
          <p class="hero-access-note" data-login-text="heroAccessNote">${esc(t('heroAccessNote'))}</p>
        </div>
        <aside class="monitor" aria-label="${esc(t('heroPreview'))}" data-login-aria="heroPreview">
          <div class="monitor-head">
            <div>
              <h2 data-login-text="heroDemoSite">${esc(t('heroDemoSite'))}</h2>
              <span class="monitor-shift-sub num">${esc(dateLabel(date))} · ${esc(t(shift))}</span>
            </div>
            <span class="monitor-code" data-login-text="heroDemoCode">${esc(t('heroDemoCode'))}</span>
          </div>
          <div class="monitor-task">
            <span class="monitor-state"><span aria-hidden="true">▲</span> <span data-login-text="heroDemoBlocked">${esc(t('heroDemoBlocked'))}</span></span>
            <h3 data-login-text="heroDemoTask">${esc(t('heroDemoTask'))}</h3>
            <p data-login-text="heroDemoMeta">${esc(t('heroDemoMeta'))}</p>
          </div>
          <ul class="monitor-metrics">
            <li><strong>01</strong><span data-login-text="heroMetricBlocked">${esc(t('heroMetricBlocked'))}</span></li>
            <li><strong>03</strong><span data-login-text="heroMetricVerify">${esc(t('heroMetricVerify'))}</span></li>
            <li><strong>12</strong><span data-login-text="heroMetricManaged">${esc(t('heroMetricManaged'))}</span></li>
          </ul>
          <div class="monitor-shift"><strong data-login-text="heroHandover">${esc(t('heroHandover'))}</strong><span data-login-text="heroHandoverText">${esc(t('heroHandoverText'))}</span></div>
        </aside>
      </section>
      <div class="hero-strip">
        <span data-login-text="heroStripNote">${esc(t('heroStripNote'))}</span>
        <span class="hero-strip-access"><a href="https://github.com/AS76/SiteAssistant/issues" target="_blank" rel="noopener noreferrer" data-login-text="demoNoticeFeedback">${esc(t('demoNoticeFeedback'))}</a> · <span data-login-text="heroStripAccess">${esc(t('heroStripAccess'))}</span></span>
      </div>
      </div>
      <section class="login-block" id="login-panel" aria-label="${esc(t('login'))}" data-login-aria="login">
        <div class="login-aside">
          <span class="brand"><span class="brand-mark" aria-hidden="true">S</span>SiteAssistant</span>
          <p class="login-aside-line" data-login-text="loginAsideLine">${esc(t('loginAsideLine'))}</p>
          <p data-login-text="loginAsideNote">${esc(t('loginAsideNote'))}</p>
        </div>
        <div class="panel login-card"><div class="panel-body">
          <h2 data-login-text="login"></h2>
          ${sessionExpiredNotice ? `<p class="session-expired-notice" role="status" data-login-text="authRequired"></p>` : ''}
          ${deviceLockHtml()}
          <p class="note demo-login-notice" role="note">
            <strong data-login-text="demoNoticeTitle"></strong>
            <span data-login-text="demoNoticeText"></span>
            <span data-login-text="demoNoticeWipe"></span>
          </p>
          <form id="login-form">
            <div class="form-error" role="alert" tabindex="-1" hidden></div>
            <div id="login-rate-limit" class="form-error" role="alert" tabindex="-1" hidden></div>
            <div class="form-grid">
              <label class="field"><span data-login-text="email"></span><input name="email" type="email" autocomplete="username" required></label>
              <label class="field"><span data-login-text="password"></span><span class="password-row">
                <input name="password" type="password" autocomplete="current-password" required maxlength="1024">
                <button type="button" class="text-button password-toggle" data-command="toggle-password">◉</button>
              </span></label>
            </div>
            <div class="form-actions">
              <button type="submit" class="primary"></button>${button('passkeyLogin', 'passkey-login', `data-login-text="passkeyLogin" ${passkeys ? '' : 'disabled'}`)}
            </div>
            ${button('passkeyDiscoverable', 'passkey-discoverable', `data-login-text="passkeyDiscoverable" ${passkeys ? '' : 'disabled'}`)}
            ${passkeys ? '' : '<p class="note" data-login-text="passkeyUnsupported"></p>'}
          </form>
          <p class="hero-access-note login-access-note" data-login-text="loginAccessNote">${esc(t('loginAccessNote'))}</p>
          <div class="heading-actions">${button('forgotPassword', 'forgot-password', 'data-login-text="forgotPassword"')}</div>
          <nav class="login-legal-links" aria-label="${esc(t('legalDocsLabel'))}">
            <a href="/privacy?lang=${language}" data-login-href="privacy" data-login-text="privacy">${esc(t('privacy'))}</a>
            <a href="/cookie-policy?lang=${language}" data-login-href="cookie" data-login-text="cookiePolicy">${esc(t('cookiePolicy'))}</a>
            <a href="/condizioni?lang=${language}" data-login-href="conditions" data-login-text="conditions">${esc(t('conditions'))}</a>
            <a href="${esc(contactHref())}" data-login-href="contact" data-login-text="controllerContact">${esc(t('controllerContact'))}</a>
          </nav>
        </div></div>
      </section>
    </div>`;
    if (typeof localizeLogin === 'function') localizeLogin($('#login-form'));
    else if (typeof updateLoginRetry === 'function') updateLoginRetry($('#login-form'));
    return;
  }
  if (loadError) { $('#main').innerHTML = `<div role="alert"><p>${esc(errorMessage(loadError))}</p>${button('retry', 'reload')}</div>`; return; }
  if (!state.sites.length) {
    if (canCreateSite()) renderSites();
    else $('#main').innerHTML = empty('noSites', 'noSitesHint');
    return;
  }
  if (!moduleVisible(view)) { $('#main').innerHTML = empty('moduleUnavailable', 'moduleUnavailableHint'); return; }
  if (view === 'registry') {
    mountRegistry($('#main'), { api: freshApi, siteId, role: role(), language, offline, t, errorMessage,
      canReviewWorkforce: ['owner', 'editor'].includes(role()) && moduleVisible('workforce_names') });
    return;
  }
  if (view === 'places') {
    const initialPlaceId = linkedPlaceToOpen?.siteId === siteId ? linkedPlaceToOpen.id : undefined;
    linkedPlaceToOpen = undefined;
    mountPlaces($('#main'), { api: freshApi, site: currentSite(), role: role(), userId: session.user.id, language, offline, t,
      wbsVisible: moduleVisible('wbs'), initialPlaceId, openWbs: showWbsForm, onMappingChange: invalidateWbsPlaceResults,
      onRegisterChange: invalidateReferenceCaches, errorMessage: wbsPlaceErrorMessage,
    });
    return;
  }
  if (view === 'assets') {
    const root = $('#main');
    const mount = root.assetMount = Symbol();
    const userId = session.user.id;
    const canMount = () => view === 'assets' && root.assetMount === mount && session?.user.id === userId;
    if (!root.firstElementChild?.matches('.assets-view')) root.innerHTML = `<p role="status">${esc(t('loading'))}</p>`;
    import('./assets-ui.mjs').then(({ mountAssets }) => {
      if (canMount()) {
        mountAssets(root, { api, site: currentSite(), role: role(), canWrite: moduleVisible('assets_write'), userId, language, offline,
          onRegisterChange: invalidateReferenceCaches, t });
      }
    }).catch(error => {
      if (canMount()) root.innerHTML = `<p role="alert">${esc(errorMessage(error))}</p>`;
    });
    return;
  }
  if (view === 'handover') {
    const root = $('#main');
    const mount = root.handoverMount = Symbol();
    const userId = session.user.id;
    const canMount = () => view === 'handover' && root.handoverMount === mount && session?.user.id === userId;
    root.innerHTML = `<p role="status">${esc(t('loading'))}</p>`;
    import('./handover-ui.mjs').then(({ mountHandoverDossiers }) => {
      if (canMount()) mountHandoverDossiers(root, { api: freshApi, site: siteId, role: role(), language, offline, t, errorMessage });
    }).catch(error => {
      if (canMount()) root.innerHTML = `<p role="alert">${esc(errorMessage(error))}</p>`;
    });
    return;
  }
  if (view === 'areas') {
    const root = $('#main');
    const mount = root.areasMount = Symbol();
    const userId = session.user.id;
    const canMount = () => view === 'areas' && root.areasMount === mount && session?.user.id === userId;
    root.innerHTML = `<p role="status">${esc(t('loading'))}</p>`;
    import('./areas-ui.mjs').then(({ mountHandoverAreas }) => {
      if (canMount()) mountHandoverAreas(root, { api: freshApi, site: siteId, offline, t, errorMessage, connectivity: window,
        punchCreate: moduleVisible('quality') && punchCanWrite(role(), offline || !navigator.onLine) });
    }).catch(error => {
      if (canMount()) root.innerHTML = `<p role="alert">${esc(errorMessage(error))}</p>`;
    });
    return;
  }
  if (view === 'client_messages') {
    const root = $('#main');
    const mount = root.clientMessagesMount = Symbol();
    const userId = session.user.id;
    const canMount = () => view === 'client_messages' && root.clientMessagesMount === mount && session?.user.id === userId;
    root.innerHTML = `<p role="status">${esc(t('loading'))}</p>`;
    import('./client-messages-view.mjs').then(({ mountClientMessages }) => {
      if (canMount()) mountClientMessages(root, { api: freshApi, siteId, userId, siteCode: currentSite()?.code ?? '', siteName: currentSite()?.name ?? '',
        role: role(), language, offline, t, errorMessage, toast, showModal, closeModal });
    }).catch(error => {
      if (canMount()) root.innerHTML = `<p role="alert">${esc(errorMessage(error))}</p>`;
    });
    return;
  }
  if (view === 'exceptions') { renderExceptions(); return; }
  ({ today: renderToday, report: renderReport, reporting: renderReporting, overview: renderOverview, sites: renderSites, tasks: renderTasks, diary: renderDiary, wbs: renderWbs, documents: renderDocuments, correspondence: renderCorrespondence, quality: renderQuality, wirs: renderWirs, itp: renderItp, punch: renderPunch, lookahead: renderLookahead, deviations: renderCore, progress: renderCore, bookings: renderCore, workforce_presence: renderCore, impacts: renderCore, tools: renderCore, certifications: renderCore, hse: renderCore, logistics: renderCore })[view]();
  if (typeof exceptionsOriginBannerMarkup === 'function' && view !== 'tasks'
    && typeof originContext === 'object' && originContext?.source === 'exceptions') {
    $('#main').insertAdjacentHTML('afterbegin', exceptionsOriginBannerMarkup());
  }
}
function go(next) { if (location.hash !== `#${next}`) location.hash = next; else { view = next; render(); if (typeof openPendingExceptionDetail === 'function') openPendingExceptionDetail(); } }
// Menu navigation is always a fresh entry into a destination: it never inherits
// a contextual selection opened from Today, and a click on the current hash must
// still take effect.
function navigateFromMenu(next) {
  originContext = null;
  if (next !== 'tasks') return;
  const saved = selectedSavedView();
  if (saved) applyViewState(saved.payload);
  go('tasks');
}
function selectSite(id) {
  reportPrintIntent = null;
  if (!state.sites.some(site => site.id === id)) return;
  wbsLoad = null; wbsCache.clear(); resetCore(); documentsCache.clear(); documentsLoading.clear();
  correspondenceCache.clear(); correspondenceLoading.clear();
  if (typeof qualityReferenceCache !== 'undefined') qualityReferenceCache.clear();
  if (typeof qualityReferenceLoading !== 'undefined') qualityReferenceLoading.clear();
  wirCache.clear(); wirLoading.clear(); wirPlacesCache.clear(); wirNcrCache.clear();
  if (typeof wirReferenceCache !== 'undefined') wirReferenceCache.clear();
  if (typeof wirReferenceLoading !== 'undefined') wirReferenceLoading.clear();
  if (typeof itpCache !== 'undefined') { itpCache.clear(); itpLoading.clear(); }
  if (typeof itpReferenceCache !== 'undefined') itpReferenceCache.clear();
  if (typeof itpReferenceLoading !== 'undefined') itpReferenceLoading.clear();
  if (typeof punchCache !== 'undefined') { punchCache.clear(); punchLoading.clear(); punchEpoch++; }
  if (typeof punchReferenceCache !== 'undefined') punchReferenceCache.clear();
  if (typeof punchReferenceLoading !== 'undefined') punchReferenceLoading.clear();
  if (typeof weeklyCache !== 'undefined') { weeklyCache.clear(); weeklyLoading.clear(); }
  if (typeof lookaheadDetailCache !== 'undefined') lookaheadDetailCache.clear();
  if (typeof lookaheadMembersCache !== 'undefined') lookaheadMembersCache.clear();
  if (typeof lookaheadEpoch !== 'undefined') lookaheadEpoch += 1;
  if (typeof lookaheadDetailId !== 'undefined') lookaheadDetailId = null;
  if (typeof lookaheadDetailNotice !== 'undefined') lookaheadDetailNotice = '';
  if (typeof lookaheadOffset !== 'undefined') lookaheadOffset = 0;
  if (typeof lookaheadPublishKey !== 'undefined') lookaheadPublishKey = null;
  if (typeof invalidateExceptions === 'function') { invalidateExceptions(); exceptionsFilters = { scopeAll: false, rule: '', urgency: '' }; }
  // The place filter is site-specific: keep it across a site switch and the
  // register asks the new site for a place it does not have.
  wirFilters = { ...wirFilters, placeId: '' };
  if (typeof punchFilters !== 'undefined') punchFilters = { ...punchFilters, area: '' };
  resetSavedViews(); originContext = null; closeModal();
  siteId = id; reportDate = operationalDay().date;
  filters = { search: '', status: '', person: '', priority: '', kind: '' }; render();
  if (!offline) void loadData();
}
function showModal(title, content, { notebook = false, inspection = false, detail = false } = {}) {
  const modal = $('#modal');
  modal.inspectionCleanup?.();
  modal.classList.remove('core-modal');
  modal.classList.toggle('notebook-detail', notebook);
  modal.classList.toggle('hse-inspection-modal', inspection);
  delete modal.evidenceDownload;
  modalVersion++;
  const originReturn = typeof originContext === 'object' && originContext?.source === 'exceptions'
    && typeof exceptionsOriginModalMarkup === 'function' ? exceptionsOriginModalMarkup() : '';
  $('#modal-content').innerHTML = `<div class="modal-header"><h2 id="modal-title">${esc(title)}</h2><button class="close" type="button" data-command="close-modal" aria-label="${t('close')}">×</button></div><div class="modal-body">${originReturn}${content}</div>`;
  modal.initialFormState = modalFormState();
  if (!modal.open) {
    // Capture the trigger only on the closed->open transition: a nested
    // re-open (same dialog, new content) must keep the original target,
    // not the control that now holds focus inside the dialog.
    modal.returnFocusTo = document.activeElement;
    modal.showModal();
  }
  modal.scrollTop = 0;
  if (inspection) {
    const viewport = window.visualViewport;
    const fit = () => {
      modal.style.setProperty('--inspection-viewport-height', `${viewport.height}px`);
      modal.style.setProperty('--inspection-viewport-top', `${viewport.offsetTop}px`);
    };
    if (viewport) {
      viewport.addEventListener('resize', fit);
      viewport.addEventListener('scroll', fit);
      fit();
    }
    modal.inspectionCleanup = () => {
      viewport?.removeEventListener('resize', fit);
      viewport?.removeEventListener('scroll', fit);
      for (const image of modal.querySelectorAll('.hse-photo-preview img[src]')) URL.revokeObjectURL(image.src);
      modal.style.removeProperty('--inspection-viewport-height');
      modal.style.removeProperty('--inspection-viewport-top');
      delete modal.inspectionCleanup;
    };
    const title = $('#modal-title');
    title.tabIndex = -1;
    title.focus();
  } else if (detail || modal.querySelector?.('.itp-detail')) {
    // Detail modals carry facts, history and inline forms: focusing the first
    // field would scroll past the header and any status banner to the bottom.
    const title = $('#modal-title');
    title.tabIndex = -1;
    title.focus();
    modal.scrollTop = 0;
  } else {
    const first = $('#modal-content input:not([type=hidden]):not(:disabled), #modal-content textarea:not(:disabled), #modal-content select:not(:disabled)');
    const safe = $('#modal-content button.danger') && $('#modal-content .form-actions [data-command="close-modal"]');
    (safe || first || modal).focus();
  }
}
function closeModal({ userInitiated = false } = {}) {
  const modal = $('#modal');
  if (userInitiated && modal.inspectionCleanup && modal.querySelector('.hse-stepper[data-saving]')) return;
  const wasOpen = modal.open;
  modalVersion++;
  delete modal.evidenceDownload;
  if (modal.inspectionCleanup) {
    modal.inspectionCleanup();
    $('#modal-content').replaceChildren();
  }
  const returnFocusTo = modal.returnFocusTo;
  delete modal.returnFocusTo;
  modal.close();
  // Restore focus only on an actual open -> closed transition. Escape closes
  // natively (the cancel handler has already dropped the target), and a
  // programmatic close on an already-closed dialog must not steal focus.
  if (!wasOpen) return;
  // Return focus to the trigger that opened the dialog. When it is gone,
  // fall back to #main only if the focus was lost, so programmatic closes
  // (site switch, post-save) do not steal the focus the user moved on.
  if (returnFocusTo && returnFocusTo.isConnected) returnFocusTo.focus();
  else if (document.activeElement === document.body) $('#main').focus();
}
function modalFormState() {
  // Read live controls as some values (file drops, step buttons) change without input events.
  return JSON.stringify(Array.from($('#modal').querySelectorAll('form input, form textarea, form select, form button[aria-pressed]'), control => {
    if (control.type === 'file') return [control.name, Array.from(control.files, file => [file.name, file.size, file.type, file.lastModified])];
    if (control.hasAttribute('aria-pressed')) return [control.name, control.getAttribute('aria-pressed')];
    return [control.name, control.type, control.type === 'select-multiple'
      ? Array.from(control.selectedOptions, option => option.value) : control.value, control.checked];
  }));
}
function field(label, name, value = '', { type = 'text', required = false, full = false, max = 4000, hint = '', options = null } = {}) {
  const attrs = `name="${name}" id="field-${name}" ${required ? 'required' : ''}${hint ? ` aria-describedby="field-hint-${name}"` : ''}`;
  const control = type === 'date' && options === null
    ? (typeof dateInput === 'function'
      ? dateInput(`field-${name}`, value, `name="${name}" ${required ? 'required' : ''}`, hint ? `field-hint-${name}` : '')
      : `<input ${attrs} type="date" lang="${language}" value="${esc(value)}" min="0001-01-01" max="9999-12-31">`)
    : options !== null ? `<select ${attrs}>${options}</select>` : type === 'textarea' ? `<textarea ${attrs} maxlength="${max}">${esc(value)}</textarea>` : `<input ${attrs} type="${type}" value="${esc(value)}" maxlength="${max}">`;
  return `<label class="field ${full ? 'full' : ''}" for="field-${name}"><span>${t(label)} ${required ? '*' : `<small>(${t('optional')})</small>`}</span>${control}${hint ? `<small id="field-hint-${name}">${t(hint)}</small>` : ''}</label>`;
}
function dateInput(id, value, attrs, hintId = '') {
  const descriptions = [`${id}-format`, `${id}-error`, hintId].filter(Boolean).join(' ');
  return `<input id="${id}" type="text" data-date-input ${attrs} inputmode="numeric" autocomplete="off" value="${esc(formatDateInput(value, language))}" placeholder="${t('dateFormat')}" aria-describedby="${descriptions}"><small id="${id}-format">${t('dateFormatHint')}</small><small id="${id}-error" class="date-error" role="alert"></small>`;
}
function validateDateInput(input) {
  const iso = parseDateInput(input.value, language);
  const message = iso === null ? t('dateFormatInvalid') : iso === '' && input.required ? t('dateRequired') : '';
  input.setCustomValidity(message);
  if (message) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
  const error = $(`#${input.id}-error`);
  if (error.textContent !== message) error.textContent = message;
  return message ? null : iso;
}
function dateFormData(form) {
  const data = Object.fromEntries(new FormData(form));
  for (const input of form.querySelectorAll('[data-date-input]:enabled')) {
    const iso = validateDateInput(input);
    if (iso === null) {
      input.focus();
      return null;
    }
    data[input.name] = iso;
  }
  return data;
}
const formActions = (label = 'save') => `<div class="form-actions">${button('cancel', 'close-modal')}<button type="submit" class="primary">${t(label)}</button></div>`;
function formError(form, error, format = errorMessage) {
  const target = form.querySelector('.form-error');
  if (form.id === 'login-form') target.localizedMessage = () => format(error);
  target.textContent = format(error); target.hidden = false; target.focus();
}
function showPasswordForm() {
  showModal(t('changePassword'), `<form id="password-form"><div class="form-error" role="alert" tabindex="-1" hidden></div><p>${t('passwordPolicy')}</p><div class="form-grid">${['current_password', 'new_password', 'confirm_password'].map((name, index) => `<label class="field">${t(['currentPassword', 'newPassword', 'confirmPassword'][index])}<input name="${name}" type="password" autocomplete="${index ? 'new-password' : 'current-password'}" required maxlength="1024" ${index ? 'minlength="12"' : ''}></label>`).join('')}</div>${formActions()}</form>`);
}
function emailFormContent() {
  return `<form id="forgot-form"><div class="form-error" role="alert" tabindex="-1" hidden></div><label class="field">${t('email')}<input name="email" type="email" autocomplete="email" required maxlength="254"></label>${formActions()}</form>`;
}
function showEmailForm() {
  showModal(t('forgotPassword'), emailFormContent());
}
async function fillLocationSuggestions(input) {
  const query = input.value.trim();
  const list = document.querySelector('#location-options');
  const hint = document.querySelector('#location-hint');
  if (!list) return;
  if (query.length < 3) { list.innerHTML = ''; if (hint) hint.textContent = ''; return; }
  try {
    const response = await api.searchLocations(query);
    list.innerHTML = response.results.map(row => `<option value="${esc(row.label)}"></option>`).join('');
    if (hint) hint.textContent = response.results.length ? '' : t('locationNoResult');
  } catch { if (hint) hint.textContent = t('locationUnavailable'); }
}
function wireLocationLookup() {
  const input = document.querySelector('#field-location');
  const button = document.querySelector('#location-search');
  if (!input || !button) return;
  // One request per explicit search: the OpenStreetMap policy forbids autocomplete.
  const run = () => { void fillLocationSuggestions(input); };
  button.addEventListener('click', run);
  input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); run(); } });
}
function showSiteForm() {
  if (offline) return toast(t('coreOnlineOnly'));
  showModal(t('newSite'), `<form id="site-form"><div class="form-error" role="alert" tabindex="-1" hidden></div><div class="form-grid">${field('code', 'code', '', { required: true, max: 30, hint: 'codeHint' })}${field('name', 'name', '', { required: true, max: 120 })}<label class="field full" for="field-location"><span>${t('location')} <small>(${t('optional')})</small></span><div class="location-search-row"><input name="location" id="field-location" list="location-options" autocomplete="off" maxlength="160" placeholder="${t('locationHint')}"><button type="button" class="secondary" id="location-search">${esc(t('locationSearch'))}</button></div><datalist id="location-options"></datalist><small id="location-hint" class="note"></small><small class="note">© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></small></label>${siteConfigurationFields()}${field('startDate', 'start', today(), { type: 'date' })}${field('endDate', 'end', '', { type: 'date' })}</div>${formActions()}</form>`);
  wireLocationLookup();
}
function taskResponsibleFields() {
  return [['executor', 'assignee'], ['verifier', 'reviewer']].map(([key, label]) => `
    <div class="field"><label for="${key}-account">${esc(t(label))} *</label>
      <select id="${key}-account" data-responsible="${key}" required aria-describedby="responsible-separate">
        <option value="">${esc(t('responsibleChoose'))}</option><option value="other">${esc(t('responsibleOther'))}</option>
      </select><input type="hidden" name="${key}_id" value="">
      <label data-free-name="${key}" hidden>${esc(t('responsibleName'))}
        <input type="hidden" name="${label}" maxlength="4000" required>
      </label>
    </div>`).join('') + `<p id="responsible-separate" class="note full">${esc(t('responsibleSeparate'))}</p>
    <p data-assignable-status class="note full" role="status">${esc(t('loading'))}</p>`;
}
function wireTaskResponsibles(form) {
  let members = [];
  const controls = [['executor', 'assignee'], ['verifier', 'reviewer']].map(([key, name]) => ({
    key, select: form.querySelector(`[data-responsible="${key}"]`),
    id: form.elements[`${key}_id`], name: form.elements[name], free: form.querySelector(`[data-free-name="${key}"]`),
  }));
  const update = () => {
    const [executor, verifier] = controls;
    for (const option of verifier.select.options) {
      option.disabled = option.value !== '' && option.value !== 'other' && option.value === executor.select.value;
      option.title = option.disabled ? t('responsibleSeparate') : '';
    }
    if (verifier.select.value !== 'other' && verifier.select.value && verifier.select.value === executor.select.value) verifier.select.value = '';
    for (const control of controls) {
      const member = members.find(item => item.user_id === control.select.value);
      const free = control.select.value === 'other';
      control.id.value = member?.user_id || '';
      control.free.hidden = !free;
      control.name.type = free ? 'text' : 'hidden';
      if (!free) control.name.value = member?.name || '';
    }
  };
  for (const control of controls) control.select.addEventListener('change', update);
  return rows => {
    members = rows;
    for (const control of controls) {
      // Keep placeholder and free-name choice, including a name typed while loading.
      while (control.select.options.length > 2) control.select.remove(1);
      for (const member of members) {
        if (control.key === 'verifier' && !['owner', 'verifier', 'demo_user'].includes(member.role)) continue;
        const option = document.createElement('option');
        option.value = member.user_id;
        option.textContent = `${member.name} (${t(`responsibleRole_${member.role}`)})`;
        control.select.add(option, control.select.options.length - 1);
      }
    }
    update();
  };
}
async function showTaskForm() {
  showModal(t('newTask'), `<form id="task-form"><div class="form-error" role="alert" tabindex="-1" hidden></div><div class="form-grid">${field('title', 'title', '', { full: true, required: true, max: 180 })}${field('area', 'area', '', { max: 100 })}${field('company', 'company', '', { max: 100 })}<div data-task-wbs>${field('wbs', 'wbsId', '', { options: `<option value="">${t('wbsUnassigned')}</option>` })}</div>${taskResponsibleFields()}${field('priority', 'priority', 'normal', { options: PRIORITIES.map(priority => `<option value="${esc(priority)}"${priority === 'normal' ? ' selected' : ''}>${esc(t(priority))}</option>`).join(''), required: true })}${field('kind', 'kind', 'ordinary', { options: TASK_KINDS.map(kind => `<option value="${esc(kind)}">${esc(t(taskKindLabelKey(kind)))}</option>`).join('') })}${field('due', 'due', today(), { type: 'date' })}</div>${canEditTask() && !offline ? '<div data-task-location-fields></div>' : ''}${canReconcileTasks() ? `<p class="note">${t('taskAssignmentAfterSave')}</p>` : ''}${formActions()}</form>`);
  const version = modalVersion, selectedSite = siteId;
  const form = $('#task-form');
  const locationFields = form.querySelector('[data-task-location-fields]');
  if (locationFields) {
    mountTaskLocationFields(locationFields, { api: freshApi, site: currentSite(), areaInput: form.elements.area, t });
    $('#modal').initialFormState = modalFormState();
  }
  if (moduleVisible('wbs') && !offline) void taskWbsOptions(selectedSite).then(options => {
    if (version === modalVersion && selectedSite === siteId && form.isConnected) form.querySelector('[data-task-wbs]').innerHTML = field('wbs', 'wbsId', '', { options });
  }).catch(() => {});
  const setMembers = wireTaskResponsibles(form);
  const status = form.querySelector('[data-assignable-status]');
  try {
    const members = await freshApi.listAssignable(selectedSite);
    if (version !== modalVersion || selectedSite !== siteId || !$('#modal').open) return;
    setMembers(members);
    status.textContent = '';
  } catch {
    if (version !== modalVersion || selectedSite !== siteId || !$('#modal').open) return;
    status.textContent = t('assignableUnavailable');
  }
}

const taskAssignmentFields = { executor: 'assignee', verifier: 'reviewer', company: 'company' };
const canReconcileTasks = () => ['owner', 'editor'].includes(role()) && moduleVisible('tasks') && moduleVisible('registry');
const taskAssignmentError = error => t(taskReconciliationErrorKeys[error.code] ?? '') || errorMessage(error);

function taskAssignmentsSection(task) {
  if (offline || !moduleVisible('registry') || task.localOnly) return '';
  const history = task.assignment_history ?? [];
  const canEdit = canReconcileTasks();
  if (!canEdit && !history.length) return '';
  return `<section><h3>${t('taskAssignmentTitle')}</h3>
    ${canEdit ? `<div class="detail-actions">${Object.entries(taskAssignmentFields).map(([fieldName, label]) =>
      button(label, 'task-assignment', assignmentAction(task.id, fieldName))).join('')}</div>` : ''}
    ${history.length ? `<ul>${history.map(link => `<li><strong>${t(taskAssignmentFields[link.field])}</strong> ·
      ${assignmentName(link.snapshot)} · ${esc(timeLabel(link.valid_from))}${link.valid_to ? ' → ' + esc(timeLabel(link.valid_to)) : ''} ·
      ${t(link.archived_at ? 'taskAssignmentArchived' : link.current ? 'taskAssignmentCurrent' : 'history')}
      <br>${t('taskAssignmentOriginal')} · <span class="prewrap">${coreValue(link.original_label)}</span></li>`).join('')}</ul>` : ''}</section>`;
}

async function showTaskAssignment(taskId, fieldName) {
  if (!canReconcileTasks()) return toast(t('forbidden'));
  if (offline || !navigator.onLine) return toast(t('coreOnlineOnly'));
  const selected = siteId;
  const title = `${t('taskAssignmentTitle')} · ${t(taskAssignmentFields[fieldName])}`;
  showModal(title, `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const occurrence = { recordId: taskId, field: fieldName };
    const [preview, batches] = await Promise.all([
      freshApi.taskAssignments.preview(selected, [occurrence]), freshApi.taskAssignments.list(selected, taskId),
    ]);
    if (version !== modalVersion || selected !== siteId || !$('#modal').open) return;
    const { source, candidates, revision } = preview.items[0];
    const account = source.accounts[fieldName];
    const attrs = assignmentAction(taskId, fieldName);
    const error = '<div class="form-error" role="alert" tabindex="-1" hidden></div>';
    const status = count => esc(t('taskAssignmentSuggestions').replace('{count}', String(count)));
    showModal(title, `<h3>${esc(source.title)}</h3>
      <p>${t('taskAssignmentOriginal')} · <span class="prewrap">${coreValue(source.original)}</span><br>
      ${t('status')} · ${t(source.status)} · ${esc(timeLabel(source.factAt))}
      ${source.evidence.closure ? `<br>${t('taskAssignmentClosureEvidence')}` : ''}
      ${source.evidence.acceptance ? `<br>${t('taskAssignmentAcceptanceEvidence')}` : ''}</p>
      ${account ? `<p>${t('taskAssignmentAccount')} · ${esc(account.label)}
        ${account.atCreation ? `<br>${t('taskAssignmentConfirmed')} · ${esc(account.atCreation.personId)} · ${esc(timeLabel(account.atCreation.validFrom))}` : ''}
        ${account.current && account.current.validFrom !== account.atCreation?.validFrom ? `<br>${t('taskAssignmentCurrentAccountLink')} · ${esc(account.current.personId)} · ${esc(timeLabel(account.current.validFrom))}` : ''}</p>` : ''}
      ${source.link ? `<p>${t('taskAssignmentLastLinked')} · ${assignmentName(source.link.snapshot)} · ${esc(timeLabel(source.link.validFrom))}</p>` : ''}
      ${preview.adoption.enabled ? `<form id="task-assignment-search" ${attrs}>${error}
        ${field('taskAssignmentSearch', 'q', source.original?.slice(0, 200) ?? '', { max: 200 })}
        <button type="submit">${t('taskAssignmentSearch')}</button> <span role="status">${status(candidates.total)}</span></form>
        <form id="task-assignment-decide" ${attrs}>${error}<div class="form-grid">
        ${field('toolCompanyDecision', 'decision', '', { required: true, options: `<option value="">${t('responsibleChoose')}</option>
          <option value="link">${t('taskAssignmentChoose')}</option><option value="unresolved">${t('toolCompanyUnresolved')}</option>` })}
        <div hidden data-assignment-target>${field('taskAssignmentChoose', 'target', '', { options: assignmentOptions(candidates.records) })}</div>
        ${field('reason', 'reason', '', { type: 'textarea', required: true, full: true, max: 2000 })}
        </div>${formActions('toolBatchDecide')}</form>` : `<p>${t('taskAssignmentDisabled')}</p>${role() === 'owner' ?
        `<form id="task-assignment-activate" ${attrs}>${error}<button type="submit">${t('toolCompanyActivate')}</button></form>` : ''}`}
      ${batches.length ? `<h3>${t('toolBatchHistory')}</h3><ul>${batches.map(batch => `<li>${toolBatchStatus(batch.status)} · ${esc(timeLabel(batch.decidedAt))}
        ${button('coreDetails', 'task-assignment-batch', `${attrs} data-batch-id="${esc(batch.id)}"`, 'small')}</li>`).join('')}</ul>` : ''}
      ${button('back', 'detail', `data-id="${esc(taskId)}"`)}`);
    const form = $('#task-assignment-decide');
    if (form) {
      form.records = candidates.records;
      form.batchId = crypto.randomUUID();
      form.occurrence = { ...occurrence, revision };
      form.elements.decision.addEventListener('change', () => {
        const linking = form.elements.decision.value === 'link';
        form.querySelector('[data-assignment-target]').hidden = !linking;
        form.elements.target.required = linking;
      });
    }
  } catch (error) {
    if (version === modalVersion && $('#modal').open) showModal(title, `<p role="alert">${esc(taskAssignmentError(error))}</p>`);
  }
}

async function showTaskAssignmentBatch(taskId, fieldName, batchId) {
  if (!canReconcileTasks() || offline) return;
  const selected = siteId;
  showModal(t('toolBatchHistory'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const batch = await freshApi.taskAssignments.read(selected, batchId);
    if (version !== modalVersion || selected !== siteId || !$('#modal').open) return;
    const attrs = `${assignmentAction(taskId, fieldName)} data-batch-id="${esc(batchId)}"`;
    const error = '<div class="form-error" role="alert" tabindex="-1" hidden></div>';
    const statuses = { applied: 'toolBatchApplied', matched: 'toolCompanyAlreadyLinked', unresolved: 'toolCompanyUnresolved',
      stale: 'taskAssignmentStale', conflicting: 'toolCompanyConflict', compensated: 'toolBatchRolledBack' };
    showModal(t('toolBatchHistory'), `<p>${toolBatchStatus(batch.status)} · ${esc(timeLabel(batch.decidedAt))}</p>
      ${batch.rollback ? `<p>${t('reason')} · ${esc(batch.rollback.reason)}</p>` : ''}<ul>${batch.items.map(item => {
        const matches = outcome => outcome.recordId === item.recordId && outcome.field === item.field;
        const outcome = batch.rollback?.items.find(matches) ?? batch.apply?.items.find(matches);
        const result = outcome ? taskReconciliationErrorKeys[outcome.code] ?? errorKeys[outcome.code] ?? statuses[outcome.status] : null;
        return `<li><strong>${esc(item.source.title)} · ${t(taskAssignmentFields[item.field])}</strong>
          <br>${t('taskAssignmentOriginal')} · <span class="prewrap">${coreValue(item.source.original)}</span>
          <br>${item.target ? assignmentName(item.target) : t('toolCompanyUnresolved')}
          ${item.target?.authority ? `<br>${t('taskAssignmentRoleWindow')} · ${esc(timeLabel(item.target.authority.validFrom))} → ${esc(timeLabel(item.target.authority.validTo))}` : ''}
          <br>${esc(item.decision.reason)}${result ? `<br>${esc(t(result))}` : ''}</li>`;
      }).join('')}</ul>
      ${batch.status === 'decided' ? `<form id="task-assignment-apply" ${attrs}>${error}${formActions('toolBatchApply')}</form>` : ''}
      ${batch.status === 'applied' && role() === 'owner' ? `<form id="task-assignment-rollback" ${attrs}>${error}
        <p>${t('taskAssignmentRollbackHint')}</p>${field('reason', 'reason', '', { required: true, max: 2000 })}
        ${formActions('toolBatchRollback')}</form>` : ''}
      ${button('back', 'task-assignment', assignmentAction(taskId, fieldName))}`);
  } catch (error) {
    if (version === modalVersion && $('#modal').open) showModal(t('toolBatchHistory'), `<p role="alert">${esc(taskAssignmentError(error))}</p>`);
  }
}

async function submitTaskAssignment(form) {
  const submit = form.querySelector('[type=submit]');
  if (submit.disabled) return;
  const selected = siteId;
  const current = () => siteId === selected && form.isConnected && $('#modal').open;
  const { id, field: fieldName, batchId } = form.dataset;
  const data = Object.fromEntries(new FormData(form));
  const batches = freshApi.taskAssignments;
  submit.disabled = true;
  form.querySelector('.form-error').hidden = true;
  try {
    if (offline || !navigator.onLine) throw new Error('coreOnlineOnly');
    if (!canReconcileTasks()) throw new Error('forbidden');
    if (form.id === 'task-assignment-search') {
      const { total, records } = await batches.candidates(selected, fieldName, data.q);
      if (current()) {
        const decide = $('#task-assignment-decide');
        const selectedTarget = decide.records[decide.elements.target.value];
        decide.records = records;
        decide.elements.target.innerHTML = assignmentOptions(records);
        const index = records.findIndex(target => target.id === selectedTarget?.id && target.kind === selectedTarget.kind
          && target.revision === selectedTarget.revision && target.authority?.revision === selectedTarget.authority?.revision
          && target.authority?.id === selectedTarget.authority?.id);
        decide.elements.target.value = index < 0 ? '' : String(index);
        form.querySelector('[role=status]').textContent = t('taskAssignmentSearchResult')
          .replace('{shown}', String(records.length)).replace('{count}', String(total));
      }
      return;
    }
    if (form.id === 'task-assignment-activate') {
      await batches.activate(selected);
      if (current()) await showTaskAssignment(id, fieldName);
      return;
    }
    if (form.id === 'task-assignment-decide') {
      const decision = { action: data.decision, reason: data.reason };
      if (decision.action === 'link') {
        const target = form.records[data.target];
        if (!target) throw new Error('taskAssignmentChoose');
        Object.assign(decision, { kind: target.kind, targetId: target.id, targetRevision: target.revision });
        if (target.authority) Object.assign(decision, { authorityId: target.authority.id, authorityRevision: target.authority.revision });
      }
      const batch = await batches.decide(selected, { batchId: form.batchId, decisions: [{ ...form.occurrence, decision }] });
      if (current()) await showTaskAssignmentBatch(id, fieldName, batch.id);
      return;
    }
    if (form.id === 'task-assignment-apply') await batches.apply(selected, batchId);
    if (form.id === 'task-assignment-rollback') await batches.rollback(selected, batchId, data.reason);
    if (current()) await showTaskAssignmentBatch(id, fieldName, batchId);
  } catch (error) {
    if (current()) formError(form, error, taskAssignmentError);
  } finally {
    submit.disabled = false;
  }
}

function taskEvidence(task) {
  const files = state.attachments.filter(file => file.entity_type === 'task' && file.entity_id === task.id && !file.localOnly);
  const document = files.find(file => file.id === task.acceptance_document_id);
  const canAccept = canTransitionTask() && !offline && !task.localOnly && (role() === 'owner' || (['verifier', 'demo_user'].includes(role()) && task.verifier_id === session?.user.id));
  const outcome = { pending: 'evidenceVerificationPending', waived: 'evidenceWaiver', verified: 'evidenceVerificationRecorded', legacy: 'evidenceVerificationLegacy' };
  const form = canAccept && files.length ? `<form id="task-acceptance-form" data-id="${esc(task.id)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div><div class="form-grid">
    ${field('evidenceAcceptanceDocument', 'documentId', '', { required: true, options: `<option value="">${t('coreChoose')}</option>` +
      files.map(file => `<option value="${esc(file.id)}" ${file.id === document?.id ? 'selected' : ''}>${esc(file.filename)}</option>`).join('') })}
    ${field('evidenceAcceptanceDate', 'date', task.acceptance_date || '', { required: true, type: 'date' })}</div>
    <div class="form-actions"><button type="submit" class="primary">${t('evidenceAcceptance')}</button></div></form>` : '';
  return `<section><h3>${t('evidenceVerification')}</h3><p>${t(outcome[taskVerificationOutcome(task)])}</p>${coreFields({ declared: task.declared_at && timeLabel(task.declared_at),
    verified: task.verified_at && timeLabel(task.verified_at), reopenCount: task.reopen_count ?? 0 },
    [['declared', 'evidenceDeclared'], ['verified', 'evidenceVerified'], ['reopenCount', 'evidenceReopenCount']])}</section>
    <section><h3>${t('evidenceAcceptance')}</h3><p>${formalAcceptanceLabel(task)}</p>
    ${task.acceptance_date ? `<p>${dateLabel(task.acceptance_date)}${document ? ` · ${esc(document.filename)}` : ''}</p>` : ''}
    ${(task.acceptance_events || []).map(event => `<p class="event-meta">${esc(t('evidenceAcceptance'))} · ${personName(event.actor)} · ${timeLabel(event.at)}</p>`).join('')}${form}</section>`;
}
function taskLocationEntry(link) {
  const names = link.recorded_path.map(node => node.name);
  const label = link.place.name !== names.at(-1) || link.place.status === 'archived'
    ? ` · ${esc(link.place.name)}${link.place.status === 'archived' ? ` · ${t('placeArchived')}` : ''}` : '';
  const asset = link.asset;
  return `<p>${esc(names.join(' › '))}${label}</p>
    ${asset ? `<p>${esc(asset.tag)} · ${esc(asset.name)} · ${t(`assetStatus_${asset.status}`)}${asset.archived_at ? ` · ${t('placeArchived')}` : ''}</p>` : ''}
    <p class="note">${esc(timeLabel(link.linked_at))}${link.ended_at ? ` – ${esc(timeLabel(link.ended_at))} · ${t(`taskLocation_${link.end_action}`)}` : ''}</p>`;
}

async function loadTaskLocations(root, task) {
  const status = root.querySelector('[data-task-location-content]');
  try {
    const { area, current, history } = await freshApi.listTaskLocations(task.id);
    if (!root.isConnected || !$('#modal').open || task.siteId !== siteId) return;
    status.innerHTML = `${current ? taskLocationEntry(current) : `<p>${t('placeNoSelection')}</p>`}
      ${canEditTask() && !offline ? `<button type="button" data-location-edit>${t('taskLocationEdit')}</button>` : ''}
      ${history.length ? `<details><summary>${t('taskLocationHistory')}</summary><ol>${history.map(link =>
        `<li>${taskLocationEntry(link)}</li>`).join('')}</ol></details>` : ''}`;
    status.querySelector('[data-location-edit]')?.addEventListener('click', () => showTaskLocationForm({ task, current, area }));
  } catch (error) {
    if (!root.isConnected || !$('#modal').open || task.siteId !== siteId) return;
    status.innerHTML = `<p role="alert">${esc(errorMessage(error))}</p><button type="button">${t('retry')}</button>`;
    status.querySelector('button').addEventListener('click', () => {
      status.innerHTML = `<p role="status">${t('loading')}</p>`;
      void loadTaskLocations(root, task);
    });
  }
}

function showTaskLocationForm({ task, current, area, draft }) {
  const selectedSite = siteId, user = session?.user.id, scope = offlineScope;
  if (!canEditTask() || offline || (draft?.payload.siteId ?? task?.siteId) !== selectedSite) return;
  showModal(t(draft ? 'taskLocationReview' : 'taskLocationEdit'), `<form id="task-location-form">
    <div class="form-error" role="alert" tabindex="-1" hidden></div><div data-task-location-fields></div>
    ${current ? `<button type="button" data-location-remove>${t('taskLocationRemove')}</button>` : ''}
    ${formActions()}</form>`);
  const version = modalVersion, form = $('#task-location-form');
  mountTaskLocationFields(form.querySelector('[data-task-location-fields]'), {
    api: freshApi, site: currentSite(), current, area, allowEmpty: Boolean(draft), t,
  });
  $('#modal').initialFormState = modalFormState();
  const actions = form.querySelectorAll('button[type=submit], [data-location-remove]');
  let pending = false, lastBody, key;
  async function save(remove) {
    if (pending) return;
    pending = true;
    for (const button of actions) button.disabled = true;
    try {
      if (siteId !== selectedSite || session?.user.id !== user || !canEditTask() || offline) throw new Error('forbidden');
      const placeId = form.elements.placeId.value, assetId = form.elements.assetId.value || null;
      if (!remove && !placeId && (!draft || assetId)) throw new Error('taskLocationPlaceRequired');
      if (draft) {
        await reviseTaskLocation(scope, draft.id, { placeId, assetId });
        await refreshPending();
        if (navigator.onLine) await syncQueue();
        if (pendingOps.some(canReplayOp)) await registerSync(swRegistration);
      } else if (remove) {
        await api.removeTaskLocation(task.id, current.id);
      } else {
        const input = { placeId, assetId, expectedLinkId: current?.id ?? null };
        const body = JSON.stringify(input);
        if (body !== lastBody) { lastBody = body; key = crypto.randomUUID(); }
        await api.setTaskLocation(task.id, input, key);
      }
      if (version !== modalVersion || selectedSite !== siteId || user !== session?.user.id) return;
      if (draft) { closeModal(); render(); }
      else await showDetail(task.id);
    } catch (error) {
      if (version === modalVersion && $('#modal').open) formError(form, error);
    } finally {
      pending = false;
      for (const button of actions) button.disabled = false;
    }
  }
  form.addEventListener('submit', event => { event.preventDefault(); void save(false); });
  form.querySelector('[data-location-remove]')?.addEventListener('click', () => { void save(true); });
}

async function showDetail(taskId, { history = false } = {}) {
  const modalStyle = { notebook: true };
  showModal(t('details'), `<p role="status">${t('loading')}</p>`, modalStyle);
  const version = modalVersion;
  try {
    const local = state.tasks.find(item => item.id === taskId);
    let task = local;
    if (!offline && !local?.localOnly) {
      try { task = await freshApi.getTask(taskId, { assignmentHistory: moduleVisible('registry') && role() !== 'demo_user' }); }
      catch (error) { if (error.code !== 'NETWORK_ERROR' || !local) throw error; offline = true; }
    }
    if (!task) throw new Error('apiUnavailable');
    task = { ...task, syncStatus: local?.syncStatus };
    if (version !== modalVersion || !$('#modal').open || task.siteId !== siteId) return;
    const { assignment_history: _, ...cacheableTask } = task;
    rememberTask(cacheableTask);
    if (storageReady && !task.localOnly) await accountLock(async () => {
      const saved = await getMirror(`state:${offlineScope}`);
      if (saved) { saved.tasks = saved.tasks.map(item => item.id === task.id ? cacheableTask : item); await setMirror(`state:${offlineScope}`, saved); }
    });
    render();
    const reviewDenied = task.status === 'to_verify' && !canReviewTask(task);
    const actions = reviewDenied ? [] : taskTransitions(task);
    showModal(task.title, `<p class="notebook-card-meta">${notebookState(task.status)}${notebookPriority(task.priority)}${notebookSync(task)}</p>
      <dl class="detail-grid"><div><dt>${t('wbs')}</dt><dd>${esc(taskWbsText(task))}${canEditTask() && moduleVisible('wbs') && !offline && !task.localOnly ? button('wbsAssociate', 'task-wbs', `data-id="${esc(task.id)}"`, 'small') : ''}</dd></div>${['area', 'company', 'assignee', 'reviewer', 'due', 'priority'].map(key => `<div><dt>${t(key)}</dt><dd>${['assignee', 'reviewer'].includes(key) ? personName(task[key]) : key === 'due' ? dateLabel(task[key]) : key === 'priority' ? esc(t(task[key])) : esc(task[key] || '—')}</dd></div>`).join('')}</dl>
      ${!offline && !task.localOnly ? `<section class="timeline" data-task-locations><h3>${t('taskLocationTitle')}</h3><div data-task-location-content><p role="status">${t('loading')}</p></div></section>` : ''}
      ${taskAssignmentsSection(task)}
      ${actions.length ? `<div class="detail-actions">${actions.map(to => taskActionButton(task.id, to, taskTransitionLabel(task, to), {
        primary: to === 'closed', resume: task.status === 'blocked',
      })).join('')}</div>` : ''}
      ${task.status === 'blocked' && actions.length ? '<div id="task-transition-error" class="form-error" role="alert" tabindex="-1" hidden></div>' : ''}
      ${reviewDenied ? `<p class="note">${t('verifyNoPermission')}</p>` : canTransitionTask() && !actions.length ? `<p class="note">${t('noTransitions')}</p>` : ''}${taskEvidence(task)}
      <section class="timeline"><h3 id="task-history" tabindex="-1">${t('history')}</h3>${[...(task.events || [])].reverse().map(event => `<div class="event"><strong>${event.from_status ? `${notebookState(event.from_status)} → ` : ''}${notebookState(event.to_status)}${event.waiver ? ` · ${t('evidenceWaiver')}` : ''}</strong><div class="event-meta num">${personName(event.actor)} · ${timeLabel(event.at)}</div>${event.note ? `<p>${t('note')}: ${esc(event.note)}</p>` : ''}${event.reason ? `<p>${t('reason')}: ${esc(event.reason)}</p>` : ''}${event.evidence_attachment_id &&
      state.attachments.some(file => file.id === event.evidence_attachment_id)
      ? button('openAttachment', 'open-attachment', `data-id="${esc(event.evidence_attachment_id)}"`) : ''}</div>`).join('')}</section>${attachmentSection('task', task.id)}`, modalStyle);
    const locations = $('[data-task-locations]');
    if (locations) void loadTaskLocations(locations, task);
    if (history) $('#task-history').focus();
  } catch (error) {
    if (version === modalVersion && $('#modal').open) showModal(t('details'), `<p role="alert">${esc(errorMessage(error))}</p>${button('retry', 'detail', `data-id="${esc(taskId)}"`)}`, modalStyle);
  }
}
function showTransition(taskId, to, { todayReview = false } = {}) {
  const task = state.tasks.find(item => item.id === taskId);
  if (savingTaskTransitions.has(taskId) || !taskTransitions(task).includes(to) || task.status === 'blocked') return;
  const required = transitionRequirements(task, to);
  const hasAttachment = state.attachments.some(file => file.entity_type === 'task' && file.entity_id === taskId
    && file.syncStatus !== 'failed');
  const closing = to === 'closed';
  const rejecting = task.status === 'to_verify' && to === 'in_progress';
  const label = taskTransitionLabel(task, to);
  showModal(rejecting ? `${label} · ${task.title}` : label, `<form id="transition-form" data-task-id="${esc(taskId)}" data-to="${to}"${todayReview ? ' data-today-review="true"' : ''}>
    <div class="form-error" role="alert" tabindex="-1" hidden></div><p>${t('actor')}: ${esc(actor)}</p>
    <input type="hidden" name="actor" value="${esc(actor)}">
    ${rejecting ? `<p class="note">${t('taskRejectHint')}</p>` : ''}
    ${closing ? `<p class="note">${t('taskEvidenceRequired')}</p><label class="field"><span>
      <input type="checkbox" name="waiver" ${hasAttachment ? '' : 'checked'}> ${t('evidenceWaiver')}</span></label>` : ''}
    ${field('note', 'note', '', { type: 'textarea', required: closing ? hasAttachment : required.note })}
    ${rejecting ? '' : field(closing ? 'evidenceWaiverReason' : 'reason', 'reason', '',
      { type: 'textarea', required: closing ? !hasAttachment : required.reason })}${formActions(rejecting ? 'taskReject' : 'save')}</form>`, { notebook: true });
  if (closing) updateClosureForm($('#transition-form'));
}
function updateClosureForm(form) {
  const waiver = form.elements.waiver.checked;
  form.elements.note.required = !waiver;
  form.elements.reason.required = waiver;
  form.elements.reason.minLength = waiver ? 15 : 0;
}
function showTaskStatusMenu(taskId) {
  const task = state.tasks.find(item => item.id === taskId);
  if (!task || !canTransitionTask()) return;
  const targets = taskTransitions(task);
  showModal(`${t('changeStatus')} · ${t(task.status)}`, `<p class="notebook-card-meta">${notebookState(task.status)}${notebookPriority(task.priority)}</p>${targets.length
    ? `<div class="detail-actions">${targets.map(to => button(taskTransitionLabel(task, to), 'status-transition', `data-id="${esc(task.id)}" data-to="${to}"`)).join('')}</div>`
    : `<p class="note">${t('noTransitions')}</p>`}`, { notebook: true });
}
async function runStatusTransition(taskId, to, control) {
  const task = state.tasks.find(item => item.id === taskId);
  if (savingTaskTransitions.has(taskId) || !taskTransitions(task).includes(to)) return;
  if (transitionNeedsDialog(transitionRequirements(task, to))) { showTransition(taskId, to); return; }
  const fromDetail = control?.dataset.taskDetail === 'true';
  const fromToday = control?.dataset.todayReview === 'true';
  const version = fromDetail || fromToday ? modalVersion : null;
  const alert = fromDetail ? $('#task-transition-error') : null;
  if (alert) alert.hidden = true;
  savingTaskTransitions.add(taskId);
  if (control) { control.disabled = true; control.setAttribute('aria-busy', 'true'); }
  try {
    await writeOperation('transition_task', { task, input: transitionPayload(task, { to, actor }) }, task.id);
    toast(t('actionSaved'));
  } catch (error) {
    if (alert && version === modalVersion) {
      alert.textContent = errorMessage(error); alert.hidden = false; alert.focus();
    } else if (fromToday && version === modalVersion && siteId === task.siteId) {
      showModal(t('taskResume'), `<p id="task-transition-error" class="form-error" role="alert" tabindex="-1">${esc(errorMessage(error))}</p>`, { notebook: true });
      $('#task-transition-error').focus();
    } else toast(errorMessage(error));
    return;
  } finally {
    savingTaskTransitions.delete(taskId);
    if (control) { control.disabled = false; control.removeAttribute('aria-busy'); }
  }
  if (fromDetail || fromToday) render();
  if (fromDetail && version === modalVersion && siteId === task.siteId) await showDetail(taskId);
}
function diaryMotivationField() {
  return field('diaryMotivation', 'motivation', '', { type: 'textarea', required: true, full: true, hint: 'diaryMotivationHint' });
}
function showDiaryCorrection(id) {
  const entry = state.diary.find(item => item.id === id && item.siteId === siteId);
  if (!entry || !canCorrectDiary(entry)) return;
  showModal(t('diaryCorrect'), `<form id="diary-correction-form">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <p class="note">${esc(t('diaryCorrectionGuide'))}</p>
    <div class="form-grid">${Object.keys(diaryContentFields).map(key =>
      field(key, key, entry[key], { type: 'textarea', full: true, max: 10000 })).join('')}
      ${diaryMotivationField()}</div>${formActions()}</form>`, { notebook: true });
  $('#diary-correction-form').originalEntry = entry;
}
async function showDiaryVersions(id) {
  const entry = state.diary.find(item => item.id === id && item.siteId === siteId);
  if (!entry || offline) return;
  const selected = siteId, user = session?.user.id;
  showModal(t('diaryVersions'), `<p role="status">${t('loading')}</p>`, { notebook: true });
  const version = modalVersion;
  const current = () => version === modalVersion && selected === siteId && user === session?.user.id;
  try {
    const versions = await api.listDiaryVersions(id);
    if (!current()) return;
    showModal(t('diaryVersions'), `<p class="note">${t('diaryVersionsGuide')}</p><ol>${versions.map(item => `<li>
      <h3>${esc(t('diaryVersion').replace('{version}', item.version))}</h3>
      <p>${esc(t('diaryCorrected').replace('{date}', diaryTimestamp(item.created_at, entry))
        .replace('{author}', () => item.author_name))}</p>
      ${item.motivation ? `<p class="prewrap"><strong>${t('diaryMotivation')}</strong><br>${esc(item.motivation)}</p>` : ''}
      ${Object.entries(diaryContentFields).map(([label, key]) => `<p class="prewrap"><strong>${t(label)}</strong><br>${esc(item.snapshot[key] || '—')}</p>`).join('')}
    </li>`).join('')}</ol>`, { notebook: true });
  } catch (error) {
    if (current()) showModal(t('diaryVersions'), `<p role="alert">${esc(errorMessage(error))}</p>`, { notebook: true });
  }
}
function showEntryForm(preferredShift = '') {
  if (!canWriteTask() || !moduleVisible('diary')) return;
  const age = diaryDayAge(reportDate);
  if (age < 0 || (age > 7 && !['owner', 'demo_user'].includes(role()))) return;
  const current = operationalDay();
  const shift = preferredShift || (reportDate === current.date ? current.shift : 'day');
  const isCurrent = !offline && reportDate === current.date && shift === current.shift;
  const shiftField = isCurrent ? `<input type="hidden" name="shift" value="${shift}">` : field('shift', 'shift', '', {
    required: true, options: ['day', 'night'].map(value => `<option value="${value}"${value === shift ? ' selected' : ''}>${t(value)}</option>`).join(''),
  });
  showModal(t(view === 'diary' ? 'diaryCloseShift' : 'newEntry'), `<form id="entry-form" data-date="${esc(reportDate)}" data-current="${isCurrent}"><div class="form-error" role="alert" tabindex="-1" hidden></div><p class="note">${t('forDate')} ${dateLabel(reportDate)}${isCurrent ? ` · ${t(shift)}` : ''}</p><p class="note">${t('dayRuleNote')}</p><div class="form-grid">${shiftField}${field('plan', 'plan', '', { type: 'textarea', full: true })}${field('actual', 'actual', '', { type: 'textarea', full: true })}${field('blockers', 'blockers', '', { type: 'textarea', full: true })}${field('next', 'next', '', { type: 'textarea', full: true })}${age > 7 ? diaryMotivationField() : ''}</div>
      ${canAttachDiary() ? `<label class="dropzone" id="entry-drop" for="entry-photos"><strong>${t('diaryPhotos')}</strong><span>${t('diaryPhotosHint')}</span>
        <input id="entry-photos" name="photos" type="file" accept="image/*,application/pdf" multiple hidden></label>
      <p class="note" id="entry-photos-count" hidden></p>
      <label class="field" data-photo-reason hidden>${t('attachmentProvenanceReason')}<textarea name="photoReason" maxlength="1000"></textarea></label>` : ''}${formActions()}</form>`);
  wireDropzone();
}
// Photos: pick from the dialog or drop files straight from the desktop (Windows/macOS).
function wireDropzone() {
  const zone = document.querySelector('#entry-drop');
  if (!zone) return;
  const input = zone.querySelector('input[type=file]');
  const count = () => {
    const label = document.querySelector('#entry-photos-count');
    if (!label) return;
    const files = input.files || [];
    label.hidden = !files.length;
    label.textContent = `${files.length} ${t('diaryPhotosSelected')}`;
    const reason = input.form.querySelector('[data-photo-reason]');
    reason.hidden = !files.length;
    reason.querySelector('textarea').required = Boolean(files.length);
  };
  input.addEventListener('change', count);
  const stop = event => { event.preventDefault(); event.stopPropagation(); };
  zone.addEventListener('dragover', event => { stop(event); zone.classList.add('dragging'); });
  zone.addEventListener('dragleave', event => { stop(event); zone.classList.remove('dragging'); });
  zone.addEventListener('drop', event => {
    stop(event); zone.classList.remove('dragging');
    const dropped = event.dataTransfer?.files;
    if (!dropped?.length) return;
    try {
      const transfer = new DataTransfer();
      for (const file of dropped) if (/^(image\/|application\/pdf$)/i.test(file.type)) transfer.items.add(file);
      input.files = transfer.files;
      count();
    } catch { /* older browsers cannot assign a file list */ }
  });
  // A file dropped anywhere else must not navigate away from the app.
  for (const type of ['dragover', 'drop']) document.addEventListener(type, event => {
    if (event.target.closest?.('#entry-drop')) return;
    if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
  });
}

function attachmentUrl(file) {
  return `${api.baseUrl}/api/attachments/${encodeURIComponent(file.id)}`;
}
async function attachmentDownloadFailure(response) {
  let code = 'API_ERROR';
  try { code = (await response.json())?.code || code; }
  catch { /* The failure body is optional; keep the generic message. */ }
  return Object.assign(new Error('apiError'), { status: response.status, code });
}
function attachmentSection(entityType, entityId) {
  const inspection = entityType === 'hse_inspection';
  const hse = inspection || entityType === 'hse_event';
  const write = entityType === 'task' ? canEditTask()
    : entityType === 'deviation' ? deviationWrite()
    : entityType === 'diary' ? canAttachDiary() : !hse || permissions().hseWrite;
  const sync = entityType === 'task' || entityType === 'deviation' ? notebookSync : syncBadge;
  const files = (state.attachments || []).filter(file => file.entity_type === entityType && file.entity_id === entityId);
  return `<section class="attachment-section"><h3>${t('attachments')}</h3>${hse ? `<p class="note">${t('hseAttachmentRule')}</p><p class="note">${t('hseAttachmentAlternative')}</p>` : ''}${files.map(file => inspection && file.mime?.startsWith('image/') && !file.blob
    ? `<p><button type="button" class="attachment-photo" data-command="open-attachment" data-id="${esc(file.id)}"><img class="attachment-thumbnail" src="${esc(attachmentUrl(file))}" alt="${esc(file.filename)}" loading="lazy" width="72" height="72"><span>${esc(file.filename)}</span></button>${syncBadge(file)}</p>`
    : `<p>${button('openAttachment', 'open-attachment', `data-id="${esc(file.id)}"`)} ${esc(file.filename)} ${sync(file)}</p>`).join('')}${write ? button(inspection ? 'addPhoto' : 'addAttachment', 'new-attachment', `data-entity-type="${entityType}" data-id="${esc(entityId)}"`) : ''}</section>`;
}
function showAttachmentForm(entityType, entityId, { camera = false } = {}) {
  const hse = ['hse_event', 'hse_inspection'].includes(entityType);
  if ((entityType === 'task' && !canEditTask()) || (hse && !permissions().hseWrite) ||
      (entityType === 'diary' && !canAttachDiary()) || (entityType === 'deviation' && !deviationWrite())) return toast(t('forbidden'));
  const canLinkPlace = !hse && ['owner', 'demo_user'].includes(role());
  const canLinkAsset = !hse && (canLinkPlace || (role() === 'editor' && moduleVisible('assets_write')));
  const evidenceFields = hse ? '' : `
    <input name="attachmentSource" type="hidden" value="${camera ? 'camera' : 'file'}">
    <label class="field">${t('attachmentProvenanceReason')}<textarea name="attachmentReason" maxlength="1000" required></textarea></label>
    ${!offline && (canLinkPlace || canLinkAsset) ? `<details><summary>${t('attachmentLocationOptional')}</summary>
      ${canLinkPlace ? '' : `<p class="note">${t('attachmentPlaceWithAsset')}</p>`}<div data-attachment-location></div></details>` : ''}`;
  showModal(t('addAttachment'), `<form id="attachment-form" data-entity-type="${entityType}" data-entity-id="${esc(entityId)}"><div class="form-error" role="alert" tabindex="-1" hidden></div>${hse ? `<p class="note">${t('hseAttachmentRule')}</p><p class="note">${t('hseAttachmentAlternative')}</p>` : ''}<label class="field">${t('attachmentFile')}<input type="file" name="file" accept="${camera ? 'image/*' : 'image/*,application/pdf'}" ${camera ? 'capture="environment"' : ''} required></label><p class="note">${t('attachmentHint')}</p>${hse ? `<label class="field">${t('hseAttachmentDescription')}<textarea name="description" maxlength="200"></textarea></label><p class="note" data-hse-attachment-warning role="status" aria-live="polite" hidden>${t('hseAttachmentWarning')} ${t('hseAttachmentRule')}</p>` : evidenceFields}${formActions()}</form>`);
  const form = $('#attachment-form');
  if (hse) {
    const update = () => {
      form.querySelector('[data-hse-attachment-warning]').hidden = !hseAttachmentNeedsReview(
        form.elements.file.files?.[0]?.name, form.elements.description.value);
    };
    form.elements.file.addEventListener('change', update);
    form.elements.description.addEventListener('input', update);
  } else {
    const locationFields = form?.querySelector('[data-attachment-location]');
    if (locationFields) mountTaskLocationFields(locationFields, { api: freshApi, site: currentSite(), t, allowAssetOnly: true, showAsset: canLinkAsset });
  }
}
async function openAttachment(id) {
  const file = state.attachments.find(item => item.id === id);
  if (!file) return;
  if (file.entity_type === 'hse_inspection' && file.mime?.startsWith('image/') && !file.blob) {
    showModal(file.filename, `<img class="attachment-full-image" src="${esc(attachmentUrl(file))}" alt="${esc(file.filename)}">`);
    return;
  }
  if (file.blob) download(file.blob, file.blob.type, file.filename);
  else {
    try {
      const response = await fetch(`${api.baseUrl}/api/attachments/${encodeURIComponent(id)}`, { credentials: 'include' });
      if (!response.ok) throw await attachmentDownloadFailure(response);
      download(await response.blob(), file.mime, file.filename);
    } catch (error) { toast(t(error.code === 'STORAGE_NOT_FOUND' ? 'attachmentMissing' : 'apiUnavailable')); }
  }
}
async function showEvidenceExport() {
  const selected = siteId;
  showModal(t('evidenceExport'), `<p role="status">${t('loading')}</p>`);
  const version = modalVersion;
  try {
    const { blob, sha256 } = await freshApi.evidenceExport(selected);
    if (version !== modalVersion || selected !== siteId) return;
    if (!/^[0-9a-f]{64}$/.test(sha256 || '')) throw new Error('apiError');
    showModal(t('evidenceExport'), `<p>${t('evidenceChecksumHint')}</p><div class="detail-actions">
      ${button('evidenceCsv', 'evidence-download', 'data-format="csv"', 'primary')}
      ${button('evidenceChecksum', 'evidence-download', 'data-format="sha256"')}</div>`);
    $('#modal').evidenceDownload = { blob, sha256 };
  } catch (error) {
    if (version === modalVersion) showModal(t('evidenceExport'), `<p role="alert">${esc(errorMessage(error))}</p>`);
  }
}
function downloadEvidence(format) {
  const file = $('#modal').evidenceDownload;
  if (!file) return;
  if (format === 'csv') download(file.blob, file.blob.type, 'site-evidence.csv');
  if (format === 'sha256') download(file.sha256, 'text/plain', 'site-evidence.sha256');
}

function download(content, type, name) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportReportCsv(kind) {
  if (!lastReport) return toast(t('emptyExport'));
  const progress = kind === 'progress';
  const columns = progress ? REPORT_PROGRESS_COLUMNS : REPORT_DEVIATION_COLUMNS;
  const rows = progress ? reportProgressRows(lastReport.progress)
    : reportDeviationRows(lastReport.deviations, status => t(status ?? 'coreUnknown'));
  if (!rows.length) return toast(t('emptyExport'));
  const body = [columns.map(t), ...rows.map(row => row.map((value, index) => progress && index === 4
    ? t(`reportSource_${value}`) : value))];
  download('\ufeff' + body.map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8',
    `siteassistant-report-${kind}-${today()}.csv`);
  toast(t('csvDone'));
}
function exportCsv() {
  const tasks = filteredTasks();
  if (!tasks.length) return toast(t('emptyExport'));
  const header = ['title', 'area', 'company', 'assignee', 'reviewer', 'priority', 'kind', 'due', 'status'];
  const rows = [[...header.map(t), t('evidenceAcceptance')], ...tasks.map(task => [
    ...header.map(key => key === 'kind' ? t(taskKindLabelKey(task.kind ?? 'ordinary'))
      : key === 'status' ? taskStatusLabel(task.status) : key === 'priority' ? t(task.priority) : task[key]), formalAcceptanceLabel(task),
  ])];
  download('\ufeff' + rows.map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8', `siteassistant-tasks-${today()}.csv`); toast(t('csvDone'));
}
// Sorting a task list header is not a command button: it carries no data-command
// and lives inside a columnheader, so it gets its own delegated listener.
document.addEventListener('click', handleTaskSortClick);
document.addEventListener('click', event => {
  const navAnchor = event.target.closest?.('#navigation a, #hub-subnav a, .more-nav a');
  const navHref = navAnchor?.getAttribute?.('href') || '';
  if (navHref.startsWith('#')) {
    const next = navHref.slice(1);
    if (next === 'tasks') {
      event.preventDefault?.();
      navigateFromMenu('tasks');
    } else originContext = null;
    return;
  }
  const target = event.target.closest('[data-command]'); if (!target) return;
  const command = target.dataset.command, id = target.dataset.id;
  const commands = {
    'go-diary': () => { if (moduleVisible('diary')) { reportDate = operationalDay().date; go('diary'); } },
    'today-open': () => openTodayAction(target),
    'today-diary': () => { if (moduleVisible('diary')) { reportDate = operationalDay().date; go('diary'); } },
    'task-history': () => showDetail(id, { history: true }),
    'progress-verifications': () => openProgressVerifications(id),
    'today-quick': () => runTodayQuick(target.dataset.action),
    'today-see-upcoming': () => {
      $('#today-upcoming')?.scrollIntoView({ block: 'start' });
      $('#today-upcoming-title')?.focus({ preventScroll: true });
    },
    'today-retry': () => {
      const name = target.dataset.resource;
      if (view !== 'today' || offline || !['progress', 'deviations', 'wirs', 'itp', 'quality'].includes(name) || !moduleVisible(name)) return;
      coreCache.get(siteId)?.delete(name); render();
    },
    'today-photo-target': () => openTodayPhoto(target.dataset.entityType, id),
    'origin-back': () => { originContext = null; go('today'); },
    'origin-clear': () => { originContext = null; render(); },
    'exceptions-reload': () => { invalidateExceptions(); render(); },
    'exceptions-clear-filters': () => { exceptionsFilters = { scopeAll: false, rule: '', urgency: '' }; invalidateExceptions(); render(); },
    'exceptions-open': () => {
      const item = exceptionItemById(id, target.dataset.rule, target.dataset.siteId, target.dataset.targetView);
      openExceptionItem(item);
    },
    'origin-back-exceptions': () => exceptionsReturnToOrigin(),
    'today-clear-filter': () => { if (view === 'tasks') filters = { search: '', status: '', person: '', priority: '', kind: '' }; else if (coreFilters[view]) delete coreFilters[view].id; render(); },
    'sync-now': () => { offline = !navigator.onLine; void syncQueue(); },
    'discard-op': async () => { await accountLock(async () => { await removeOp(id); }); await refreshPending(); render(); },
    'discard-lock': () => { void discardDeviceLock(id); },
    'task-location-draft': () => {
      const draft = pendingOps.find(op => op.id === id && taskLocationNeedsReview(op));
      if (draft) showTaskLocationForm({ draft, area: draft.payload.area });
    },
    'new-attachment': () => showAttachmentForm(target.dataset.entityType, id),
    'open-attachment': () => openAttachment(id),
    'core-reload': () => { coreCache.delete(siteId); wbsCache.delete(siteId); render(); },
    'document-new': showDocumentCreate,
    'document-open': () => { void showDocumentDetail(id); },
    'document-reload': () => { documentsCache.delete(siteId); invalidateReferenceCaches(siteId); render(); },
    'document-revision-download': () => { void downloadDocumentRevision(id || target.dataset.revision, target.dataset.filename); },
    'correspondence-new': showCorrespondenceCreate,
    'correspondence-open': () => { void showCorrespondenceDetail(id); },
    'correspondence-reload': () => { invalidateCorrespondence(siteId); render(); },
    'correspondence-attachment-download': () => {
      void downloadCorrespondenceAttachment(target.dataset.correspondence, target.dataset.attachment, target.dataset.filename);
    },
    'correspondence-attachment-delete': () => {
      void deleteCorrespondenceAttachment(target.dataset.correspondence, target.dataset.attachment);
    },
    'correspondence-recipient-add': () => {
      const container = target.closest('form')?.querySelector('[data-correspondence-recipients]');
      if (container) container.insertAdjacentHTML('beforeend', correspondenceRecipientRowMarkup('to', correspondenceViewContext()));
    },
    'correspondence-recipient-remove': () => { target.closest('[data-correspondence-recipient]')?.remove(); },
    'quality-new': showQualityCreate,
    'quality-open': () => { void showQualityNcrDetail(id); },
    'quality-reload': () => { invalidateQuality(siteId); render(); },
    'quality-attachment-download': () => {
      void downloadQualityAttachment(target.dataset.ncr, target.dataset.attachment, target.dataset.filename);
    },
    'quality-attachment-delete': () => {
      void deleteQualityAttachment(target.dataset.ncr, target.dataset.attachment);
    },
    'wir-new': showWirCreate,
    'wir-open': () => { void showWirDetail(id); },
    'wir-reload': () => { invalidateWirs(siteId); render(); },
    'wir-attachment-download': () => {
      void downloadWirAttachment(target.dataset.wir, target.dataset.attachment, target.dataset.filename);
    },
    'wir-attachment-delete': () => {
      void deleteWirAttachment(target.dataset.wir, target.dataset.attachment);
    },
    'itp-new': showItpCreate,
    'itp-open': () => { void showItpDetail(id); },
    'itp-wir-open': () => { void showWirDetail(id); },
    'itp-wir-new': () => { void showWirCreate({ itpPointId: id }); },
    'itp-reload': () => { invalidateItps(siteId); render(); },
    'lookahead-reload': () => { lookaheadDetailId = null; invalidateLookahead(siteId); render(); },
    'lookahead-back': () => { lookaheadDetailId = null; lookaheadEpoch += 1; render(); },
    'lookahead-week-prev': () => { lookaheadDetailId = null; lookaheadOffset = Math.max(lookaheadOffsetBounds().min, lookaheadOffset - 1); lookaheadEpoch += 1; render(); },
    'lookahead-week-next': () => { lookaheadDetailId = null; lookaheadOffset = Math.min(lookaheadOffsetBounds().max, lookaheadOffset + 1); lookaheadEpoch += 1; render(); },
    'lookahead-open': () => { void showLookaheadDetail(id); },
    'lookahead-new': () => { void showLookaheadCreate(); },
    'lookahead-publish': () => { void publishLookaheadWeek(); },
    'lookahead-action-take': () => { void openLookaheadAction(id, 'take'); },
    'lookahead-action-mantenuto': () => { void openLookaheadAction(id, 'mantenuto'); },
    'lookahead-action-mancato': () => { void openLookaheadAction(id, 'mancato'); },
    'lookahead-action-annullato': () => { void openLookaheadAction(id, 'annullato'); },
    'lookahead-constraint-remove': () => { void removeLookaheadConstraint(target.dataset.commitment, id); },
    'itp-clear-filters': () => { itpFilters = { status: '', type: '' }; render(); },
    'punch-new': () => {
      const kind = target.dataset.punchKind;
      const ref = target.dataset.punchRef;
      void showPunchCreate(kind && ref ? { kind, ref } : null);
    },
    'punch-open': () => { void showPunchDetail(id); },
    'punch-reload': () => { invalidatePunch(siteId); render(); },
    'punch-clear-filters': () => { punchFilters = { status: '', severity: '', area: '' }; render(); },
    'reconciliation-filter': () => { reconciliationFilter = reconciliationFilter === target.dataset.kind ? '' : target.dataset.kind; render(); },
    'evidence-export': showEvidenceExport,
    'evidence-download': () => downloadEvidence(target.dataset.format),
    'deviation-management': () => {
      if (!moduleVisible('deviations')) return;
      // A fresh entry: no leftover status, priority or Today selection, so the
      // list shows exactly the rows the KPI counted.
      coreFilters.deviations = { status: DEVIATION_MANAGEMENT_FILTER, priority: '' };
      deviationView = 'list';
      go('deviations');
    },
    'deviation-filter': () => {
      const key = target.dataset.key;
      coreFilters.deviations[key] = !coreFilters.deviations[key]; render();
    },
    'deviation-import': showDeviationImport,
    'task-waiver-view': () => { filters.waiver = !filters.waiver; renderTasks(); },
    'deviation-view': () => { deviationView = target.dataset.value; render(); },
    'hse-view': () => selectHseView(target.dataset.value),
    'hse-inspection-open': () => selectHseView('inspections', target.dataset.assetId, target.dataset.inspectionId),
    'hse-assets-clear': () => { hseAssetFilters = { category: '', status: '' }; render(); },
    'hse-asset-new': () => showHseAssetForm(),
    'hse-asset-edit': () => showHseAssetForm(id),
    'hse-asset-back': backToHseInspections,
    'hse-inspection-toggle': () => toggleHseInspection(id),
    'hse-inspection-new': showHseInspectionForm,
    'hse-inspection-reload': () => showHseInspectionForm({ reload: true }),
    'hse-inspection-step': () => stepHseInspection(target.closest('form'), Number(target.dataset.step)),
    'hse-inspection-result': () => setHseInspectionResult(target),
    'hse-inspection-remove-photo': () => removeHsePhoto(target),
    'hse-inspection-resume-evidence': () => resumeHseEvidence(id),
    'hse-inspection-status': () => showHseInspectionStatusForm(id, target.dataset.to),
    'hse-inspection-history': () => showHseInspectionHistory(id),
    'hse-finding-new': () => showHseFindingForm(id),
    'hse-finding-status': () => showHseFindingStatusForm(target.dataset.inspectionId, id, target.dataset.to),
    'hse-finding-history': () => showHseFindingHistory(id),
    'core-detail': () => target.dataset.module === 'hseAssets' ? openHseAssetDetail(id) : showCoreDetail(target.dataset.module, id),
    'booking-delete': () => showBookingDelete(id),
    'booking-step': () => { const input = $('#booking-form [name=hours]'); if (input) input.value = Math.max(0, (Number(input.value) || 0) + Number(target.dataset.step)); },
    'logistics-view': () => selectLogisticsView(target.dataset.value),
    'shp-new': () => showShipmentForm(),
    'shp-open': () => { if (moduleVisible('logistics')) { shipmentDetailId = id; render(); } },
    'shp-back': () => { shipmentDetailId = ''; render(); },
    'shp-transition': () => showShipmentTransition(id),
    'shp-receipt': () => showShipmentReceipt(id),
    'shp-detail-reload': () => { coreCache.get(siteId)?.delete(`shipment:${id}`); render(); },
    'pkg-new': () => showPackageForm(id),
    'pkg-open': () => { if (moduleVisible('logistics')) { packageDetailId = id; render(); } },
    'pkg-back': () => { packageDetailId = ''; render(); },
    'pkg-close': () => showPackageClose(id),
    'pkg-order-reload': () => loadPackageOrder(target.closest('form')),
    'pkg-detail-reload': () => { coreCache.get(siteId)?.delete(`package:${id}`); render(); },
    'po-new': () => showPurchaseOrderForm(),
    'po-open': () => { if (moduleVisible('logistics')) { purchaseOrderDetailId = id; render(); } },
    'po-back': () => { purchaseOrderDetailId = ''; render(); },
    'po-edit': () => showPurchaseOrderForm(id),
    'po-item-new': () => showPurchaseOrderItemForm(id),
    'po-item-edit': () => showPurchaseOrderItemForm(id, target.dataset.itemId),
    'po-transition': () => showPurchaseOrderTransition(id, target.dataset.itemId),
    'po-detail-reload': () => { coreCache.get(siteId)?.delete(`purchaseOrder:${id}`); render(); },
    'tool-new': () => { toolEditingId = ''; showToolForm(); },
    'tool-edit': () => { toolEditingId = id; showToolForm(); },
    'tool-company': () => showToolCompany(id),
    'tool-company-batch': () => showToolCompanyBatch(id, target.dataset.recordId),
    'task-assignment': () => showTaskAssignment(id, target.dataset.field),
    'task-assignment-batch': () => showTaskAssignmentBatch(id, target.dataset.field, target.dataset.batchId),
    'deviation-registry': () => showDeviationRegistry(id, target.dataset.field),
    'deviation-registry-batch': () => showDeviationRegistryBatch(id, target.dataset.field, target.dataset.batchId),
    'tool-delete': () => showToolDelete(id),
    'hse-new': () => { hseEditingId = ''; showHseForm(); },
    'hse-edit': () => { hseEditingId = id; showHseForm(); },
    'hse-attachments': () => showHseAttachments(id),
    'hse-delete': () => showHseDelete(id),
    'cert-new': () => { certEditingId = ''; showCertificationForm(); },
    'cert-edit': () => { certEditingId = id; showCertificationForm(); },
    'cert-delete': () => showCertificationDelete(id),
    'wbs-create': () => { void showWbsForm(); },
    'wbs-edit': () => { void showWbsForm(target.dataset.id); },
    'task-wbs': () => { void showTaskWbsForm(target.dataset.id); },
    'wbs-view': () => { wbsView = target.dataset.value; render(); },
    'wbs-place-clear': () => setWbsPlaceFilter(''),
    'wbs-reload': () => {
      wbsCache.delete(siteId); wbsLoad = null;
      coreCache.get(siteId)?.delete('wbsPlaceChoices'); coreCache.get(siteId)?.delete('wbsPlaceResults');
      render();
    },
    'wbs-expand': () => { document.querySelectorAll('.wbs-tree details').forEach(node => { node.open = true; }); },
    'wbs-collapse': () => { document.querySelectorAll('.wbs-tree details').forEach(node => { node.open = false; }); },
    'change-password': showPasswordForm, 'forgot-password': () => showEmailForm(),
    logout, 'new-site': showSiteForm, 'new-task': showTaskForm, reload: loadData,
    'site-roles-retry': () => loadSiteRoles(siteId, { reload: true }),
    'site-role-assign': showSiteRoleForm,
    'site-role-correct': () => showSiteRoleCorrection(id),
    'site-role-revoke': () => showSiteRoleRevoke(id),
    'site-role-override': () => showSiteRoleOverride(target.dataset.user),
    'select-site': () => { selectSite(id); go('overview'); }, detail: () => showDetail(id),
    transition: () => showTransition(id, target.dataset.to, { todayReview: target.dataset.todayReview === 'true' }),
    'status-transition': () => runStatusTransition(id, target.dataset.to, target),
    'diary-correct': () => showDiaryCorrection(id), 'diary-versions': () => showDiaryVersions(id),
    'task-status-menu': () => showTaskStatusMenu(id), 'light-transition': () => runLightTransition(id), 'new-entry': () => showEntryForm(target.dataset.shift),
    'view-create': () => showSavedViewForm('create'), 'view-rename': () => showSavedViewForm('rename'),
    'view-delete': () => showSavedViewForm('delete'), 'view-update': updateSelectedView,
    'views-retry': () => { savedViewsCache = null; selectedViewId = ''; renderTasks(); },
    'report-csv-progress': () => exportReportCsv('progress'), 'report-csv-deviations': () => exportReportCsv('deviations'),
    'close-modal': () => closeModal({ userInitiated: true }), 'task-view': () => { taskView = target.dataset.value; renderTasks(); },
    'clear-filters': () => { filters = { search: '', status: '', person: '', priority: '', kind: '' }; renderTasks(); },
    csv: exportCsv, print: () => window.print(),
    'open-report': () => { reportPrintIntent = { site: siteId, user: session?.user.id }; go('report'); },
    'report-retry': () => render(),
    'layout-open': showDashboardLayoutForm,
    'layout-move': () => moveLayoutWidget(target),
    'layout-reset': () => submitDashboardLayout(target.closest('form'), true),
    'import-open': showImportForm,
    'import-template-download': () => downloadImportTemplate(target),
    'import-mapping-save': () => changeImportMapping(),
    'import-mapping-reset': () => changeImportMapping(true),
    'column-filters': () => { columnFiltersOn = !columnFiltersOn; render(); },
    'detail-tab': () => {
      const panel = target.dataset.panel;
      const modal = target.closest('#modal');
      if (!modal) return;
      modal.querySelectorAll('[data-command=detail-tab]').forEach(tab => {
        const active = tab.dataset.panel === panel;
        tab.classList.toggle('selected', active);
        tab.setAttribute('aria-selected', String(active));
      });
      modal.querySelectorAll('[data-detail-panel]').forEach(section => { section.hidden = section.dataset.detailPanel !== panel; });
    },
    'open-demo-info': showDemoInfo,
    'toggle-password': () => {
      const input = document.querySelector('#login-form [name=password]') || document.querySelector('form [name=password]');
      if (!input) return;
      input.type = input.type === 'password' ? 'text' : 'password';
      input.focus();
    },
    'open-settings': showSettingsForm,
    'sessions-refresh': () => { void loadAccountSessions({ refresh: true }); },
    'session-revoke': () => openAccountSessionConfirmation(target),
    'session-keep': () => cancelAccountSessionConfirmation(target),
    'session-confirm-revoke': () => { void confirmAccountSessionRevoke(target); },
    'passkey-login': () => passkeyLogin(false),
    'passkey-discoverable': () => passkeyLogin(true),
    'passkey-security': showPasskeySecurity,
    'passkey-refresh': showPasskeySecurity,
    'ai-open': () => { if (!assistantAvailable()) return; const panel = $('#ai-panel'); panel.hidden = false; for (const selector of ['#ai-fab', '#ai-top']) $(selector).setAttribute('aria-expanded', 'true'); renderAssistant(); $('#ai-form [name=message]').focus(); },
    'ai-close': () => { $('#ai-panel').hidden = true; for (const selector of ['#ai-fab', '#ai-top']) $(selector).setAttribute('aria-expanded', 'false'); $(window.matchMedia('(width < 1180px)').matches ? '#ai-top' : '#ai-fab').focus(); },
    'ai-suggest': () => { askAssistant(target.dataset.text); },
    'more-nav': () => {
      showModal(t('more'), `<nav class="more-nav" aria-label="${t('more')}">${renderMoreMenu({ modules: currentModules(), icon, t, role: role() })}</nav>`);
    },
    'reporting-refresh': () => { if (view === 'reporting' && session && moduleVisible('reporting')) renderReporting(); },
  };
  commands[command]?.();
});
async function submitPrivacyReack(form) {
  if (offline || !navigator.onLine) { formError(form, new Error('privacyReackOffline')); return; }
  const checked = form.querySelector('input[name="acknowledge"]')?.checked === true;
  if (!checked) { formError(form, new Error('privacyReackCheckboxRequired')); return; }
  const version = privacyNotice?.version;
  if (!version) { formError(form, new Error('privacyReackRequired')); return; }
  if (form.dataset.saving) return;
  form.dataset.saving = 'true';
  const submit = form.querySelector('[type=submit]');
  if (submit) submit.disabled = true;
  try {
    const updated = await api.acknowledgePrivacyNotice({ version, acknowledge: true });
    privacyNotice = updated;
    if (storageReady && offlineScope && (await getMirror('active'))?.scope === offlineScope) {
      await setMirror('active', { scope: offlineScope, baseUrl: api.baseUrl, session, privacyNotice });
    }
    await loadData();
    toast(t('privacyReackDone'));
  } catch (error) {
    if (form.isConnected) formError(form, error); else toast(errorMessage(error));
    if (error.code === 'PRIVACY_NOTICE_CHANGED' && typeof api.privacyNoticeStatus === 'function') {
      try {
        privacyNotice = await api.privacyNoticeStatus(language);
        if (session) render();
      } catch { /* keep the blocking banner until the next successful read */ }
    }
  } finally {
    delete form.dataset.saving;
    if (submit?.isConnected) submit.disabled = false;
  }
}
async function submitPrivacyConsent(form, decision) {
  if (offline || !navigator.onLine) { formError(form, new Error('privacyConsentOffline')); return; }
  const consent = privacyNotice?.consent;
  const version = typeof consent?.version === 'string' ? consent.version.trim() : '';
  const purpose = typeof consent?.purpose === 'string' ? consent.purpose.trim() : '';
  if (consent?.valid !== true || !version || !purpose) {
    formError(form, new Error('privacyConsentUnavailable'));
    return;
  }
  if (decision === 'grant') {
    const checked = form.querySelector('input[name="consent_grant"]')?.checked === true;
    if (!checked) { formError(form, new Error('privacyConsentGrantCheckboxRequired')); return; }
  } else if (decision !== 'withdraw') {
    formError(form, new Error('privacyConsentDecisionRequired'));
    return;
  }
  if (form.dataset.saving) return;
  form.dataset.saving = 'true';
  const submit = form.querySelector('[type=submit]');
  if (submit) submit.disabled = true;
  try {
    const input = { version, purpose, ...(decision === 'grant' ? { grant: true } : { withdraw: true }) };
    const updated = await api.decidePrivacyConsent(input);
    privacyNotice = updated;
    if (storageReady && offlineScope && (await getMirror('active'))?.scope === offlineScope) {
      await setMirror('active', { scope: offlineScope, baseUrl: api.baseUrl, session, privacyNotice });
    }
    await loadData();
    if (decision === 'withdraw') closeModal();
    toast(t(decision === 'grant' ? 'privacyConsentDone' : 'privacyConsentWithdrawn'));
  } catch (error) {
    if (form.isConnected) formError(form, error); else toast(errorMessage(error));
    if (['PRIVACY_CONSENT_CHANGED', 'PRIVACY_CONSENT_UNAVAILABLE', 'PRIVACY_NOTICE_CHANGED'].includes(error.code)
      && typeof api.privacyNoticeStatus === 'function') {
      try {
        privacyNotice = await api.privacyNoticeStatus(language);
        if (session) render();
      } catch { /* keep the blocking banner until the next successful read */ }
    }
  } finally {
    delete form.dataset.saving;
    if (submit?.isConnected) submit.disabled = false;
  }
}
document.addEventListener('submit', async event => {
  if (event.target?.dataset?.passkeyAction) return submitPasskeyForm(event);
  const form = event.target;
  if (form.id === 'privacy-reack-form') { event.preventDefault(); await submitPrivacyReack(form); return; }
  if (form.id === 'privacy-consent-form') { event.preventDefault(); await submitPrivacyConsent(form, 'grant'); return; }
  if (form.id === 'privacy-consent-withdraw-form') { event.preventDefault(); await submitPrivacyConsent(form, 'withdraw'); return; }
  if (form.dataset?.offlineAttachmentId) { event.preventDefault(); await retryOfflineAttachment(form); return; }
  if (['site-role-form', 'site-role-correct-form', 'site-role-revoke-form', 'site-role-override-form'].includes(form.id)) {
    event.preventDefault();
    try { await submitSiteRole(form); }
    catch (error) { if (form.isConnected) formError(form, error); else toast(errorMessage(error)); }
    return;
  }
  if (form.id === 'workforce-summary-form') {
    event.preventDefault();
    const data = dateFormData(form);
    if (!data) return;
    const span = (Date.parse(data.to) - Date.parse(data.from)) / 86_400_000 + 1;
    if (!(span >= 1 && span <= 366)) { formError(form, new Error('workforceRange')); return; }
    workforceSummaryFilters = { groupBy: data.groupBy, from: data.from, to: data.to };
    coreCache.get(siteId)?.delete('workforceSummary');
    render();
    return;
  }
  if (form.id.startsWith('tool-company-')) { event.preventDefault(); await submitToolCompany(form); return; }
  if (form.id.startsWith('task-assignment-')) { event.preventDefault(); await submitTaskAssignment(form); return; }
  if (form.id.startsWith('deviation-registry-')) { event.preventDefault(); await submitDeviationRegistry(form); return; }
  if (form.id === 'hse-inspection-form') { event.preventDefault(); await submitHseInspection(form); return; }
  if (form.id === 'hse-inspection-evidence-form') { event.preventDefault(); await submitHseEvidence(form); return; }
  if (form.id === 'hse-inspection-status-form') { event.preventDefault(); await submitHseInspectionStatus(form); return; }
  if (form.id === 'hse-finding-form' || form.id === 'hse-finding-status-form') {
    event.preventDefault(); await submitHseFinding(form); return;
  }
  if (form.dataset?.qualityForm) {
    event.preventDefault();
    if (form.dataset.saving) return;
    form.dataset.saving = 'true';
    const submit = form.querySelector('[type=submit]');
    if (submit) submit.disabled = true;
    try { await submitQualityForm(form); }
    catch (error) { if (form.isConnected) formError(form, error); else toast(errorMessage(error)); }
    finally {
      delete form.dataset.saving;
      if (submit?.isConnected) submit.disabled = false;
    }
    return;
  }
  if (form.dataset?.wirForm) {
    event.preventDefault();
    if (form.dataset.saving) return;
    form.dataset.saving = 'true';
    const submit = form.querySelector('[type=submit]');
    if (submit) submit.disabled = true;
    try { await submitWirForm(form); }
    catch (error) { if (form.isConnected) formError(form, error); else toast(errorMessage(error)); }
    finally {
      delete form.dataset.saving;
      if (submit?.isConnected) submit.disabled = false;
    }
    return;
  }
  if (form.dataset?.itpForm) {
    event.preventDefault();
    if (form.dataset.saving) return;
    form.dataset.saving = 'true';
    const submit = form.querySelector('[type=submit]');
    if (submit) submit.disabled = true;
    const eventName = form.elements?.event?.value;
    const format = error => itpErrorMessage(error, t, {
      verifyFamily: Boolean(eventName && !['ready', 'notified'].includes(eventName)),
    });
    try { await submitItpForm(form); }
    catch (error) {
      if (form.isConnected) formError(form, error, format);
      else toast(format(error));
    }
    finally {
      delete form.dataset.saving;
      if (submit?.isConnected) submit.disabled = false;
    }
    return;
  }
  if (form.dataset?.punchForm) {
    event.preventDefault();
    if (form.dataset.saving) return;
    form.dataset.saving = 'true';
    const submit = form.querySelector('[type=submit]');
    if (submit) submit.disabled = true;
    const punchFormKind = form.dataset.punchForm;
    const eventName = form.elements?.event?.value;
    const verifyEvent = punchFormKind === 'event' && Boolean(eventName)
      && !['started', 'resolved'].includes(eventName);
    const downgrade = punchFormKind === 'edit' && form.dataset.punchBlocking === '1'
      && Boolean(form.elements?.severity?.value) && form.elements.severity.value !== 'blocking';
    const format = error => punchErrorMessage(error, t, { verifyFamily: verifyEvent || downgrade });
    try { await submitPunchForm(form); }
    catch (error) {
      if (form.isConnected) formError(form, error, format);
      else toast(format(error));
    }
    finally {
      delete form.dataset.saving;
      if (submit?.isConnected) submit.disabled = false;
    }
    return;
  }
  if (form.dataset?.weeklyForm) {
    event.preventDefault();
    if (form.dataset.saving) return;
    form.dataset.saving = 'true';
    const submit = form.querySelector('[type=submit]');
    if (submit) submit.disabled = true;
    const format = error => form.dataset.weeklyForm === 'constraint'
      ? weeklyConstraintErrorMessage(error, t) : weeklyErrorMessage(error, t);
    try { await submitWeeklyForm(form); }
    catch (error) {
      if (form.isConnected) formError(form, error, format);
      else toast(format(error));
    }
    finally {
      delete form.dataset.saving;
      if (submit?.isConnected) submit.disabled = false;
    }
    return;
  }
  if (form.dataset?.correspondenceForm) {
    event.preventDefault();
    if (form.dataset.saving) return;
    form.dataset.saving = 'true';
    const submit = form.querySelector('[type=submit]');
    if (submit) submit.disabled = true;
    try { await submitCorrespondenceForm(form); }
    catch (error) { if (form.isConnected) formError(form, error); else toast(errorMessage(error)); }
    finally {
      delete form.dataset.saving;
      if (submit?.isConnected) submit.disabled = false;
    }
    return;
  }
  if (form.dataset?.documentForm) {
    event.preventDefault();
    if (form.dataset.saving) return;
    form.dataset.saving = 'true';
    const submit = form.querySelector('[type=submit]');
    if (submit) submit.disabled = true;
    try { await submitDocumentForm(form); }
    catch (error) { if (form.isConnected) formError(form, error); else toast(errorMessage(error)); }
    finally {
      delete form.dataset.saving;
      if (submit?.isConnected) submit.disabled = false;
    }
    return;
  }
  if (form.id === 'dashboard-layout-form') { event.preventDefault(); await submitDashboardLayout(form); return; }
  if (form.id === 'ai-form') {
    event.preventDefault();
    const text = String(new FormData(form).get('message') || '').trim();
    form.reset();
    void askAssistant(text);
    return;
  }
  if (!['deviation-owner-form', 'deviation-attribution-form', 'deviation-import-form', 'task-acceptance-form', 'wbs-form', 'task-wbs-form', 'saved-view-form', 'site-form', 'task-form', 'entry-form', 'diary-correction-form', 'transition-form', 'login-form', 'password-form', 'forgot-form', 'attachment-form', 'booking-form', 'booking-delete-form', 'impact-transition-form', 'progress-steps-form', 'progress-type-form', 'progress-hours-form', 'progress-declaration-form', 'progress-declaration-reconcile-form', 'tool-form', 'tool-delete-form', 'cert-form', 'cert-delete-form', 'hse-asset-form', 'hse-form', 'hse-delete-form', 'import-form', 'settings-form', 'site-settings-form', 'site-preset-form', 'site-assistant-form', 'shp-form', 'shp-status-form', 'shp-receipt-form', 'pkg-form', 'pkg-close-form', 'po-form', 'po-item-form', 'po-status-form'].includes(form.id)) return;
  event.preventDefault();
  if (form.dataset.saving) return;
  if (form.id === 'login-form' && loginRetryUntil > Date.now()) return;
  const data = typeof dateFormData === 'function' ? dateFormData(form) : Object.fromEntries(new FormData(form));
  if (!data) return;
  form.dataset.saving = 'true';
  const submit = form.querySelector('[type=submit]'); submit.disabled = true;
  const version = modalVersion;
  // Capture the selected context before waiting for the server.
  const selectedSite = siteId;
  try {
    if ((form.id === 'diary-correction-form' || (form.id === 'entry-form' && data.motivation !== undefined)) &&
        (data.motivation ?? '').trim().length < 10) {
      throw new Error('diaryMotivationHint');
    }
    if (form.id === 'deviation-owner-form' || form.id === 'deviation-attribution-form') {
      if (!deviationWrite()) throw new Error('forbidden');
      const id = form.dataset.id;
      if (form.id === 'deviation-owner-form') await api.updateDeviationOwner(id, data.userId || null);
      else await api.updateDeviationAttribution(id, data);
      coreCache.get(selectedSite)?.delete('deviations');
      if (siteId === selectedSite && view === 'deviations') render();
      if (version === modalVersion) await showCoreDetail('deviations', id);
      toast(t('actionSaved'));
      return;
    }
    if (form.id === 'deviation-import-form') {
      if (!['owner', 'demo_user'].includes(role()) || offline) throw new Error('forbidden');
      const { file, sourceSystem, exportDate, scope } = data;
      if (!file?.size || file.size > 20 * 1024 * 1024) throw new Error('evidenceImportError');
      const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const fileSha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      await api.importDeviationWorkbook(selectedSite, file, { sourceSystem, exportDate, fileSha256, scope, complete: data.complete === 'on' });
      for (const resource of ['deviations', 'reconciliation']) coreCache.get(selectedSite)?.delete(resource);
      if (version === modalVersion) closeModal();
      if (siteId === selectedSite && view === 'deviations') render();
      toast(t('importApplied'));
      return;
    }
    if (form.id === 'task-acceptance-form') {
      if (!canTransitionTask()) throw new Error('forbidden');
      const task = await api.acceptTask(form.dataset.id, { ...data, acceptanceState: 'accepted' });
      rememberTask(task);
      if (siteId === selectedSite && version === modalVersion) await showDetail(task.id);
      toast(t('actionSaved'));
      return;
    }
    if (form.id === 'wbs-form') { await submitWbs(form, data); return; }
    if (form.id === 'task-wbs-form') {
      if (!canEditTask() || form.dataset.site !== siteId || form.dataset.user !== session?.user.id) throw new Error('forbidden');
      rememberTask(await api.updateTaskWbs(form.dataset.id, data.wbsId || null)); closeModal(); render(); return;
    }
    if (form.id === 'saved-view-form') {
      await saveViewChange(form.dataset.action, { id: form.dataset.id, name: data.name, shared: data.shared === 'on' });
      if (version === modalVersion) closeModal();
      return;
    }
    if (form.id === 'settings-form') {
      const data2 = Object.fromEntries(new FormData(form));
      prefs = { version: 2, currency: String(data2.currency || 'EUR'), separators: ['it', 'en'].includes(data2.separators) ? data2.separators : 'auto' };
      savePrefs(); closeModal(); render(); toast(t('settingsSaved')); return;
    }
    if (form.id === 'site-assistant-form') {
      if (role() !== 'owner' || offline || form.dataset.site !== selectedSite) throw new Error('forbidden');
      const user = session.user.id;
      const enabled = form.elements.enabled.checked;
      const payload = { enabled, timeout_ms: Number(data.timeout_ms) };
      const wasEnabled = form.dataset.assistantEnabled === 'true';
      const authorizationCurrent = form.dataset.authorizationCurrent === 'true';
      // Enabling a site or repairing a missing/stale authorization needs the explicit
      // acknowledgement. A timeout-only save on an already enabled, currently authorized
      // site does not: the server treats it the same way.
      if (enabled && (!wasEnabled || !authorizationCurrent)) {
        if (form.dataset.authorizationEligible !== 'true') throw new Error('aiDisclosureUnavailable');
        // The server computes the fingerprint and the notice version: the client only
        // echoes them back with the explicit acknowledgement, never its own values.
        const acknowledged = form.elements.authorization;
        if (!acknowledged || !acknowledged.checked) throw new Error('aiDisclosureAckRequired');
        payload.fingerprint = form.dataset.ackFingerprint;
        payload.noticeVersion = form.dataset.ackNoticeVersion;
        payload.acknowledge = true;
        if (!payload.fingerprint || !payload.noticeVersion) throw new Error('aiDisclosureUnavailable');
      }
      const site = await api.updateSiteAssistant(selectedSite, payload);
      if (session?.user.id !== user) return;
      state.sites = state.sites.map(item => item.id === site.id ? {
        ...item, assistant_enabled: site.assistant_enabled, assistant_timeout_ms: site.assistant_timeout_ms,
      } : item);
      try { await accountLock(persistState); } catch { storageError = true; }
      if (version === modalVersion) closeModal();
      toast(t('settingsSaved')); render(); return;
    }
    if (form.id === 'site-preset-form') {
      if (role() !== 'owner' || offline || form.dataset.site !== selectedSite) throw new Error('forbidden');
      const user = session.user.id;
      const saved = await api.updateModulePreset(selectedSite, { preset: data.preset });
      if (session?.user.id !== user) return;
      // Only members without an explicit decision change: refresh the matrix.
      const memberAccess = await api.listModuleAccess(saved.site_id);
      if (session?.user.id !== user) return;
      state.sites = state.sites.map(item => item.id === saved.site_id ? { ...item, module_preset: saved.preset } : item);
      state.memberAccess = { ...state.memberAccess, [saved.site_id]: memberAccess };
      if (version === modalVersion) closeModal();
      toast(t('settingsSaved')); render(); return;
    }
    if (form.id === 'site-settings-form') {
      if (role() !== 'owner' || offline || form.dataset.site !== selectedSite) throw new Error('forbidden');
      const user = session.user.id;
      const site = await api.updateSite(selectedSite, siteSettingsPayload(data));
      if (session?.user.id !== user) return;
      const wasCurrentDay = siteId === selectedSite && reportDate === operationalDay().date;
      state.sites = state.sites.map(item => item.id === site.id ? site : item);
      if (wasCurrentDay) reportDate = operationalDay().date;
      // The reminder window feeds counters, Status column and the alert panel:
      // dropping the site cache reloads the current Certifications & training view with the new window.
      coreCache.delete(site.id); overviewCache.delete(site.id);
      try { await accountLock(persistState); } catch { storageError = true; }
      if (version === modalVersion) closeModal();
      render(); toast(t('settingsSaved')); return;
    }
    if (form.id === 'import-form') { await handleImport(form); return; }
    if (['booking-form', 'booking-delete-form', 'impact-transition-form', 'progress-steps-form', 'progress-type-form', 'progress-hours-form', 'progress-declaration-form', 'progress-declaration-reconcile-form'].includes(form.id)) { await submitCore(form, data); return; }
    if (['tool-form', 'tool-delete-form'].includes(form.id)) { await submitTool(form, data); return; }
    if (['shp-form', 'shp-status-form', 'shp-receipt-form'].includes(form.id)) { await submitShipment(form, data); return; }
    if (['pkg-form', 'pkg-close-form'].includes(form.id)) { await submitPackage(form, data); return; }
    if (['po-form', 'po-item-form', 'po-status-form'].includes(form.id)) { await submitPurchaseOrder(form, data); return; }
    if (form.id === 'hse-asset-form') { await submitHseAsset(form, data); return; }
    if (['hse-form', 'hse-delete-form'].includes(form.id)) { await submitHse(form, data); return; }
    if (['cert-form', 'cert-delete-form'].includes(form.id)) { await submitCertification(form, data); return; }
    if (form.id === 'login-form') {
      await accountLock(async () => { await flushLogout(); await api.login(data); clearDeviceLock(); sessionExpiredNotice = false; await forgetActive(); clearSession(); accountChannel?.postMessage('changed'); deviceLockStatus = null; });
      await loadData({ signedIn: true }); await syncQueue(); return;
    }
    if (form.id === 'password-form') {
      if (data.new_password !== data.confirm_password) throw new Error('passwordMismatch');
      if ([...data.new_password].length < 12 || data.new_password === data.current_password) throw new Error('passwordPolicy');
      await api.changePassword({ current_password: data.current_password, new_password: data.new_password });
      if (version === modalVersion) closeModal();
      await loadData(); await syncQueue(); toast(t('passwordChanged')); return;
    }
    if (form.id === 'forgot-form') {
      await api.forgotPassword({ ...data, language });
      if (version === modalVersion) closeModal();
      toast(t('emailAccepted')); return;
    }
    let message, detail;
    if (form.id === 'site-form') {
      if (!canCreateSite()) throw new Error('forbidden');
      const userId = session.user.id;
      const site = await api.createSite(data);
      if (session?.user.id !== userId) return;
      resetSavedViews();
      siteId = site.id;
      state.sites.push(site);
      reportDate = operationalDay().date;
      filters = { search: '', status: '', person: '', priority: '', kind: '' };
      await loadData();
      message = 'siteCreated';
    }
    if (form.id === 'task-form') { const payload = { ...data, siteId: selectedSite }; taskPayload(payload); await writeOperation('create_task', payload); message = 'taskCreated'; }
    if (form.id === 'diary-correction-form') {
      const original = form.originalEntry;
      if (original.siteId !== selectedSite || !canCorrectDiary(original)) throw new Error('forbidden');
      const changes = Object.fromEntries(Object.entries(diaryContentFields)
        .filter(([label]) => data[label].trim() !== (original[label] ?? ''))
        .map(([label, key]) => [key, data[label]]));
      if (!Object.keys(changes).length) {
        closeModal();
        return;
      }
      changes.motivation = data.motivation;
      const user = session?.user.id;
      const entry = await api.updateDiary(original.id, changes);
      if (user !== session?.user.id) return;
      await accountLock(async () => {
        if (user !== session?.user.id) return;
        state.diary = state.diary.map(item => item.id === entry.id ? entry : item);
        try { await persistState(); } catch { storageError = true; }
      });
      if (user !== session?.user.id) return;
      message = 'entrySaved';
    }
    if (form.id === 'entry-form') {
      const photos = [...(form.querySelector('[name=photos]')?.files || [])];
      if (photos.length && !canAttachDiary()) throw new Error('forbidden');
      const photoReason = photos.length ? data.photoReason?.trim() : '';
      if (photos.length && !photoReason) throw new Error('attachmentProvenanceRequired');
      for (const file of photos) {
        if (!file.size || file.size > 15 * 1024 * 1024 || !/^(image\/[a-z0-9.+-]+|application\/pdf)$/i.test(file.type)) throw new Error('attachmentInvalid');
      }
      const payload = { ...data, siteId: selectedSite, date: form.dataset.date,
        useServerDay: form.dataset.current === 'true' && !offline };
      delete payload.photos;
      delete payload.photoReason;
      diaryPayload(payload);
      const entry = await writeOperation('create_diary', payload);
      if (entry?.date && siteId === selectedSite && version === modalVersion) reportDate = entry.date;
      if (photos.length && entry?.id) {
        for (const file of photos) {
          await writeOperation('create_attachment', { site_id: selectedSite, entity_type: 'diary', entity_id: entry.id,
            filename: file.name, blob: file, provenance: { source: 'file', reason: photoReason } });
        }
      } else if (photos.length) {
        // Queued offline: the entry has no id yet, so the photos wait for the next online save.
        toast(t('attachmentsOnlineOnly'));
      }
      message = 'entrySaved';
    }
    if (form.id === 'transition-form') {
      const task = state.tasks.find(item => item.id === form.dataset.taskId);
      const input = { ...data, to: form.dataset.to, waiver: data.waiver === 'on' };
      if (savingTaskTransitions.has(form.dataset.taskId)) return;
      if (!taskTransitions(task).includes(input.to)) throw new Error('forbidden');
      transitionPayload(task, input);
      savingTaskTransitions.add(task.id);
      if (input.to !== 'blocked') submit.setAttribute('aria-busy', 'true');
      form.querySelector('.form-error').hidden = true;
      try {
        await writeOperation('transition_task', { task, input }, task.id);
      } finally {
        savingTaskTransitions.delete(task.id);
        if (input.to !== 'blocked') submit.removeAttribute('aria-busy');
      }
      if (form.dataset.todayReview !== 'true') detail = state.tasks.find(item => item.id === task.id);
      message = 'actionSaved';
    }
    if (form.id === 'attachment-form') {
      const { entityType } = form.dataset;
      if ((entityType === 'task' && !canEditTask()) || (['hse_event', 'hse_inspection'].includes(entityType) && !permissions().hseWrite) ||
          (entityType === 'diary' && !canAttachDiary()) || (entityType === 'deviation' && !deviationWrite())) throw new Error('forbidden');
      const blob = data.file;
      if (!blob?.size || blob.size > 15 * 1024 * 1024 || !/^(image\/[a-z0-9.+-]+|application\/pdf)$/i.test(blob.type)) throw new Error('attachmentInvalid');
      const payload = { site_id: selectedSite, entity_type: entityType, entity_id: form.dataset.entityId, filename: blob.name, blob };
      if (!['hse_event', 'hse_inspection'].includes(entityType)) {
        const reason = data.attachmentReason?.trim();
        if (!reason) throw new Error('attachmentProvenanceRequired');
        payload.provenance = { source: data.attachmentSource, reason };
        if (data.placeId || data.assetId) {
          if (!data.assetId && !['owner', 'demo_user'].includes(role())) throw new Error('attachmentPlaceWithAsset');
          payload.location = { placeId: data.placeId || null, assetId: data.assetId || null };
        }
      }
      const result = await writeOperation('create_attachment', payload);
      // Only a server-confirmed operation reports success. A locally registered or
      // still-pending operation keeps the sync badge and shows no positive toast;
      // an outcome the server did not confirm reports the unconfirmed copy.
      const current = pendingOps.find(item => item.id === result?.id);
      if (current) {
        if (current.status === 'uncertain') message = 'syncUncertain';
      } else {
        message = 'attachmentSaved';
      }
    }
    const sameModal = version === modalVersion;
    if (sameModal) closeModal();
    render();
    if (sameModal && detail && siteId === detail.siteId) showDetail(detail.id);
    if (sameModal && form.id === 'attachment-form' && selectedSite === siteId) {
      if (form.dataset.entityType === 'deviation') await showCoreDetail('deviations', form.dataset.entityId);
      if (form.dataset.entityType === 'task') await showDetail(form.dataset.entityId);
    }
    if (message) toast(t(message));
  } catch (error) {
    if (form.id === 'login-form' && error.status === 429 && error.retryAfter) {
      loginRetryUntil = Math.max(loginRetryUntil, Date.now() + error.retryAfter * 1000);
      const loginForm = $('#login-form');
      if (loginForm) {
        loginForm.querySelector('.form-error').hidden = true;
        updateLoginRetry(loginForm);
        loginForm.querySelector('#login-rate-limit').focus();
      }
    } else if (version === modalVersion && form.isConnected) {
      if (form.id === 'hse-asset-form') hseAssetFormError(form, error);
      else formError(form, error);
    }
    else toast(errorMessage(error));
  } finally {
    delete form.dataset.saving;
    if (form.id === 'login-form') {
      if (form.isConnected) updateLoginRetry(form);
    } else submit.disabled = form.id === 'import-form' && (!form.importMappings || form.mappingDirty);
  }
});
$('#modal').addEventListener('cancel', event => {
  const modal = $('#modal');
  if (modalFormState() !== modal.initialFormState) { event.preventDefault(); return; }
  if (modal.inspectionCleanup) {
    event.preventDefault();
    closeModal({ userInitiated: true });
    return;
  }
  // Native Escape close: drop the stored trigger so a later programmatic
  // close cannot reuse a stale target.
  delete modal.returnFocusTo;
  modalVersion++;
});
document.addEventListener('change', async event => {
  // The fields of the constraint form depend on its kind: they follow the
  // selection inside the form, wherever the form is rendered.
  const constraintForm = event.target.closest?.('form[data-weekly-form="constraint"]');
  if (constraintForm) syncWeeklyConstraintFields(constraintForm);
  if (event.target.matches('#tool-company-decide [name=decision]')) {
    for (const panel of event.target.form.querySelectorAll('[data-company-decision]')) {
      panel.hidden = !panel.dataset.companyDecision.split(' ').includes(event.target.value);
    }
    if (!$('#tool-company-decide [data-company-decision="link"]').hidden) $('#tool-company-decide [name=companyId]').focus();
  }
  const input = event.target.closest('[data-member-access]');
  if (!input) return;
  const selected = input.dataset.site, memberId = input.dataset.member, module = input.dataset.module;
  const previous = !input.checked, allowed = input.checked;
  input.disabled = true;
  try {
    await api.saveModuleAccess({ site_id: selected, member_id: memberId, module, allowed });
    const member = state.memberAccess?.[selected]?.members.find(member => member.user_id === memberId);
    if (member) member.modules[module] = allowed;
    try { await persistState(); } catch { storageError = true; }
    toast(t('accessSaved'));
  } catch (error) { input.checked = previous; toast(errorMessage(error)); }
  finally { input.disabled = false; }
});
$('#site-select').addEventListener('change', event => selectSite(event.target.value));
document.addEventListener('change', event => {
  if (event.target.matches('[data-exceptions-scope]')) {
    exceptionsFilters = { ...exceptionsFilters, scopeAll: event.target.checked };
    render();
    return;
  }
  if (event.target.dataset.exceptionsFilter) {
    exceptionsFilters = { ...exceptionsFilters, [event.target.dataset.exceptionsFilter]: event.target.value };
    render();
    return;
  }
  if (event.target.dataset.correspondenceFilter) {
    correspondenceFilters[event.target.dataset.correspondenceFilter] = event.target.value;
    render();
    return;
  }
  if (event.target.dataset.qualityFilter) {
    qualityFilters[event.target.dataset.qualityFilter] = event.target.value;
    render();
    return;
  }
  if (event.target.dataset.wirFilter) {
    wirFilters[event.target.dataset.wirFilter] = event.target.value;
    render();
    return;
  }
  if (event.target.dataset.itpFilter) {
    itpFilters[event.target.dataset.itpFilter] = event.target.value;
    render();
    return;
  }
  if (event.target.dataset.punchFilter) {
    punchFilters[event.target.dataset.punchFilter] = event.target.value;
    render();
    return;
  }
  if (event.target.hasAttribute('data-punch-area-kind')) {
    const form = event.target.closest('form[data-punch-form]');
    if (form) {
      const kind = event.target.value;
      form.querySelectorAll('[data-punch-area-field]').forEach(field => {
        const active = field.dataset.punchAreaField === kind;
        field.hidden = !active;
        const select = field.querySelector('select');
        if (select) { select.disabled = !active; select.required = active; }
      });
      return;
    }
  }
  if (event.target.hasAttribute('data-punch-resp-kind')) {
    const form = event.target.closest('form[data-punch-form]');
    if (form) {
      const kind = event.target.value;
      const selects = form.querySelectorAll('[data-punch-resp-select]');
      if (selects.length) {
        form.querySelectorAll('[data-punch-resp-field]').forEach(field => {
          const active = field.dataset.punchRespField === kind;
          field.hidden = !active;
          const select = field.querySelector('select');
          if (select) { select.disabled = !active; select.required = active; }
        });
      } else {
        const input = form.querySelector('[data-punch-resp-id]');
        if (input) input.required = true;
      }
      return;
    }
  }
  if (event.target.hasAttribute('data-itp-type')) {
    const form = event.target.closest('form[data-itp-form="create"]');
    if (form) {
      const hold = form.elements.type.value === 'hold';
      const control = form.elements.siteProgressItemId;
      if (control) {
        control.required = hold;
        if (control.tagName === 'SELECT') {
          const placeholder = control.querySelector('[data-itp-progress-placeholder]');
          if (placeholder) placeholder.textContent = t(hold ? 'itpProgressItemChoose' : 'itpProgressItemNone');
        }
      }
      form.querySelectorAll('[data-itp-hold-only]').forEach(marker => { marker.hidden = !hold; });
      const hint = form.querySelector('[data-itp-progress-hint]');
      if (hint) hint.textContent = t(hold ? 'itpProgressItemRequired' : 'itpProgressItemHint');
      return;
    }
  }
  // The linked NCR belongs only to a failed inspection: the select is rendered
  // once and enabled by the chosen outcome, so a passed act cannot carry one.
  if (event.target.hasAttribute('data-wir-outcome')) {
    const form = event.target.closest('form[data-wir-form="inspect"]');
    if (form) {
      const failed = Boolean(form.querySelector('input[name="outcome"][value="failed"]')?.checked);
      const field = form.querySelector('[data-wir-ncr-field]');
      const select = form.querySelector('select[name="qualityNcrId"]');
      if (field) field.hidden = !failed;
      if (select) select.disabled = !failed;
      return;
    }
  }
  if (event.target.id === 'wbs-place-filter') { setWbsPlaceFilter(event.target.value); return; }
  if (event.target.hasAttribute('data-date-input')) {
    const iso = validateDateInput(event.target);
    if (iso === null) return;
    if (event.target.id === 'report-date') {
      event.target.blur();
      reportDate = iso;
      renderDiary();
    } else if (event.target.dataset.coreFilter && view === 'hse') {
      event.target.blur();
      coreFilters.hse[event.target.dataset.coreFilter] = iso;
      render();
    }
    return;
  }
  const importForm = event.target.closest('#import-form');
  if (importForm) {
    if (event.target.name === 'family' && importForm.importMappings) renderImportMapping(importForm);
    else if (event.target.dataset.importIdentity) {
      const field = event.target.dataset.importIdentity;
      importForm.importIdentity = importForm.importIdentity.filter(value => value !== field);
      if (event.target.checked) importForm.importIdentity.push(field);
      importForm.mappingDirty = true; updateImportIdentityOrder(importForm); invalidateImportPreview(importForm);
    } else if (event.target.name === 'file') invalidateImportPreview(importForm);
  }
  if (event.target.id === 'saved-view-select') {
    selectedViewId = event.target.value;
    applyViewState(selectedSavedView()?.payload); renderTasks();
  }
  if (event.target.matches('#transition-form [name=waiver]')) updateClosureForm(event.target.form);
  if (event.target.id === 'filter-kind') { filters.kind = event.target.value; renderTasks(); }
  if (event.target.id === 'task-sort-key') { taskSort.key = event.target.value; renderTaskResults(); }
  if (event.target.id === 'task-sort-direction') { taskSort.direction = event.target.value; renderTaskResults(); }
  if (event.target.dataset.taskColumn) {
    const checked = [...document.querySelectorAll('[data-task-column]:checked')].map(input => input.dataset.taskColumn);
    if (checked.length) taskColumns = checked;
    document.querySelectorAll('[data-task-column]').forEach(input => { input.disabled = taskColumns.length === 1 && taskColumns.includes(input.dataset.taskColumn); });
    renderTaskResults();
  }
  if (event.target.matches('#pkg-form [name=purchaseOrderId]')) { void loadPackageOrder(event.target.closest('form')); return; }
  if (event.target.dataset.coreFilter && view === 'logistics' && logisticsView === 'shipments') {
    shipmentFilters[event.target.dataset.coreFilter] = event.target.value; render();
  } else if (event.target.dataset.coreFilter && view === 'logistics' && logisticsView === 'packages') {
    packageFilters[event.target.dataset.coreFilter] = event.target.value; render();
  } else if (event.target.dataset.coreFilter && view === 'hse' && hseView === 'inspections') {
    if (event.target.dataset.coreFilter === 'order') hseAssetOrder = event.target.value;
    else hseAssetFilters[event.target.dataset.coreFilter] = event.target.value;
    render();
  } else if (event.target.dataset.coreFilter && coreFilters[view]) {
    const key = event.target.dataset.coreFilter;
    coreFilters[view][key] = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
    // Changing a filter by hand takes the list back from an exception selection.
    if (view === 'certifications') originContext = null;
    if (view === 'progress' && key === 'wbsId') coreFilters.progress.includeDescendants = false;
    render();
    if (view === 'progress') $(`[data-core-filter="${key}"]`)?.focus();
  }
  if (event.target.matches('#impact-transition-form [name=to]')) {
    const closing = event.target.value === 'closed', result = $('#impact-transition-form [name=result]');
    $('#impact-result-field').hidden = !closing; result.required = closing; result.disabled = !closing; if (!closing) result.value = '';
  }
  for (const [id, key] of [['filter-status', 'status'], ['filter-person', 'person'], ['filter-priority', 'priority']]) if (event.target.id === id) { filters[key] = event.target.value; renderTaskResults(); }
});
document.addEventListener('invalid', event => {
  if (event.target.hasAttribute('data-date-input')) validateDateInput(event.target);
}, true);
document.addEventListener('focusout', event => {
  if (event.target.hasAttribute('data-date-input') && event.target.isConnected) validateDateInput(event.target);
});
document.addEventListener('input', event => {
  if (event.target.hasAttribute('data-date-input')) {
    const input = event.target;
    // Some numeric keyboards only offer digits.
    if (/^\d{8}$/.test(input.value)) input.value = input.value.replace(/^(\d{2})(\d{2})(\d{4})$/, '$1/$2/$3');
    input.setCustomValidity('');
    input.removeAttribute('aria-invalid');
    $(`#${input.id}-error`).textContent = '';
  }
  const form = event.target.closest('#import-form');
  if (form) {
    if (event.target.dataset.importAlias) form.mappingDirty = true;
    invalidateImportPreview(form);
  }
  if (event.target.id === 'filter-search') { filters.search = event.target.value; renderTaskResults(); } });
$('#language').addEventListener('click', () => {
  if ($('#modal').open) return toast(t('saveDraftFirst'));
  language = deviceLanguage = language === 'it' ? 'en' : 'it';
  try { localStorage.setItem(LANGUAGE_KEY, deviceLanguage); } catch { /* keep the in-memory choice */ }
  const form = $('#login-form');
  if (form) {
    loginLanguage = language;
    renderChrome();
    localizeLogin(form);
  } else {
    render();
  }
  if (session) {
    pendingLanguage = { userId: session.user.id, language };
    if (session.user.shared_demo === false) void accountLock(saveLanguagePreference);
  }
});
window.addEventListener('resize', updateDeviationBoardScroll);
window.matchMedia('(max-width: 520px)').addEventListener('change', () => { if (view === 'deviations') render(); });
document.addEventListener('click', handleCoverLinkClick);
window.addEventListener('hashchange', handleRouteChange);
window.addEventListener('offline', () => {
  offline = true; renderOffline();
  if (moduleResources[view] || ['today', 'lookahead', 'exceptions', 'places', 'assets', 'registry', 'documents', 'correspondence', 'quality', 'wirs', 'itp'].includes(view)) { closeModal(); render(); }
  const sessionsSection = accountSessionsSection();
  if (sessionsSection) showAccountSessionsOffline(sessionsSection);
  void loadAssistantUsage();
});
for (const breakpoint of ['(width < 640px)', '(min-width: 1180px)']) {
  window.matchMedia(breakpoint).addEventListener('change', renderChrome);
}
window.addEventListener('online', () => {
  offline = false; coreCache.clear(); renderOffline();
  if (moduleResources[view] || ['today', 'tasks', 'lookahead', 'exceptions', 'places', 'assets', 'registry', 'documents', 'correspondence', 'quality', 'wirs', 'itp'].includes(view)) render();
  const sessionsSection = accountSessionsSection();
  if (sessionsSection) accountSessionsReconnected(sessionsSection);
  void loadAssistantUsage();
  if (session) void syncQueue();
  else void accountLock(flushLogout).catch(error => toast(errorMessage(error)));
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) void syncQueue(); });

accountChannel?.addEventListener('message', () => { clearSession(); void loadData(); });
navigator.serviceWorker?.addEventListener('message', event => {
  if (event.data?.scope !== offlineScope) return;
  if (event.data.type === 'offline-synced') { if (typeof invalidateExceptionsCache === 'function') invalidateExceptionsCache(); void loadData(); }
  if (event.data.type === 'offline-access-denied') {
    if (event.data.status === 401) { if (session) sessionExpiredNotice = true; clearSession(true); }
    else if (event.data.code === 'MODULE_FORBIDDEN') { wbsCache.clear(); void loadData(); }
    else { void accountLock(forgetActive).catch(() => { storageError = true; }); state = { sites: [], tasks: [], diary: [], attachments: [] }; loadError = { status: 403 }; render(); }
  }
});
setInterval(() => { if (pendingOps.some(canReplayOp) && navigator.onLine) void syncQueue(); }, 30000);
async function start() {
  initLanguage();
  // One-time, idempotent rename of the demo-named notice acknowledgement key.
  // Storage may be disabled: the application works without the flag.
  try { migrateStorageManifest(); } catch { /* storage can be unavailable */ }
  // Do not paint the login cover before the offline store, lease maintenance
  // and initial loadData boot have settled: loadData() renders the loading
  // state and then the cover (or the unlocked app) from its completion path.
  try { await openDb(); storageReady = true; } catch { storageError = true; }
  // Quarantined scopes whose lease has run out are evicted here, on this device,
  // when the offline store is opened; the lock screen then shows the remaining
  // time or the expiry instead of resuming silently.
  try { await refreshLeaseState(); } catch { /* the lock screen falls back to the neutral message */ }
  if ('serviceWorker' in navigator) {
    try {
      swRegistration = await navigator.serviceWorker.register('./sw.js', { type: 'module' });
      void navigator.serviceWorker.ready.then(registration => { swRegistration = registration; if (pendingOps.length) void registerSync(registration); });
    } catch (error) {
      // Without a worker the app stays usable online; offline features are simply absent.
      // The message is logged once, with the driver text only, and never shown as a banner.
      swUnavailable = true;
      console.warn('offline unavailable: service worker registration failed', error?.message || error);
    }
  }
  await loadData();
  try {
    if (session && sessionStorage.getItem('sa-activated')) {
      sessionStorage.removeItem('sa-activated');
      toast(t('invitationActivated'));
    }
  } catch { /* The session works without browser storage. */ }
  // A deep link straight to the access panel lands on the cover with the panel in view.
  if (location.hash === LOGIN_PANEL_HASH) scrollToLoginPanel();
  if (pendingOps.length) { await registerSync(swRegistration); await syncQueue(); }
}
Object.assign(errorKeys, toolReconciliationErrorKeys);
void start();
