// H3-3b privacy notice versions, change classification, acknowledgement
// evidence and the re-acknowledgement gate.
//
// The change class and summary are operator/controller policy declared in the
// privacy configuration. They are not legal approval: the validator and the
// notice page still own the approval state, and the class only says whether a
// new version blocks normal use until the authenticated person acknowledges it.
// A missing or unknown class is treated as `substantial` (fail closed); it is
// never silently ignored. `new_consent` is distinct from a notice
// acknowledgement: H3-3c adds a separate, specific, revocable consent flow with
// append-only evidence. A generic acknowledgement is still refused for it.
import { randomUUID } from 'node:crypto';
import { RepositoryError } from './repository.mjs';
import { validatePrivacyNotice } from './privacy.mjs';
import { privacyNoticeUrl } from './privacy-notice.mjs';
import { recordAuthEvent } from './auth-events.mjs';
import { withAuthMutation } from './auth-mutation-lock.mjs';

export const NOTICE_CHANGE_CLASSES = Object.freeze([
  'editorial', 'non_substantial', 'substantial', 'new_consent',
]);
const ACK_METHODS = new Set(['activation', 'invitation', 'reack', 'migration']);
const SUMMARY_MAX = 1000;
const RECORDED_BY = 'privacy-config';
const CONSENT_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CONSENT_STATES = Object.freeze(['pending', 'granted', 'withdrawn']);
export const CONSENT_DECISIONS = Object.freeze(['grant', 'withdraw']);

const activeNotice = config => {
  const validation = validatePrivacyNotice(config);
  const configuredVersion = typeof config?.notice?.version === 'string' ? config.notice.version.trim() : '';
  const active = validation.complete === true && validation.state === 'approved' && configuredVersion.length > 0;
  return { validation, version: configuredVersion, active };
};

// The class declared in configuration, or null when missing/unknown. Callers
// that enforce policy must use `noticeChangeClass`, which fails closed.
export function declaredNoticeChangeClass(config) {
  const value = config?.notice?.changeClass;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return NOTICE_CHANGE_CLASSES.includes(trimmed) ? trimmed : null;
}

// Effective class for policy: unknown or missing is treated as substantial.
export function noticeChangeClass(config) {
  return declaredNoticeChangeClass(config) ?? 'substantial';
}

// Optional bounded operator summary. A plain string is published as-is; a
// {it,en} pair must have both members present and bounded. Anything invalid is
// treated as absent rather than guessed or truncated silently.
export function noticeChangeSummary(config, language = 'en') {
  const raw = config?.notice?.changeSummary;
  const clean = value => (typeof value === 'string' && value.trim().length > 0 && value.trim().length <= SUMMARY_MAX
    ? value.trim() : '');
  if (typeof raw === 'string') return clean(raw);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const it = clean(raw.it), en = clean(raw.en);
    if (!it || !en) return '';
    return language === 'it' ? it : en;
  }
  return '';
}

function boundedLocalized(raw, language = 'en') {
  const clean = value => (typeof value === 'string' && value.trim().length > 0 && value.trim().length <= SUMMARY_MAX
    ? value.trim() : '');
  if (typeof raw === 'string') return clean(raw);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const it = clean(raw.it), en = clean(raw.en);
    if (!it || !en) return '';
    return language === 'it' ? it : en;
  }
  return '';
}

function storedSummary(config) {
  const raw = config?.notice?.changeSummary;
  const value = noticeChangeSummary(config, 'en');
  if (!value) return '';
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return JSON.stringify({ it: raw.it.trim(), en: raw.en.trim() });
  }
  return value;
}

// Controller/operator-declared consent metadata for a `new_consent` notice
// change. The version must be an exact identifier equal to the current notice
// version and the purpose must be a bounded identifier; the optional summary is
// operator text, never invented legal wording. Missing, malformed or mismatched
// metadata fails closed: the consent flow cannot grant anything.
export function noticeConsent(config, language = 'en') {
  const noticeVersion = typeof config?.notice?.version === 'string' ? config.notice.version.trim() : '';
  const raw = config?.notice?.consent;
  const object = raw && typeof raw === 'object' && !Array.isArray(raw);
  const version = object && typeof raw.version === 'string' ? raw.version.trim() : '';
  const purpose = object && typeof raw.purpose === 'string' ? raw.purpose.trim() : '';
  const valid = Boolean(object && CONSENT_IDENTIFIER.test(version) && version === noticeVersion
    && CONSENT_IDENTIFIER.test(purpose));
  return {
    valid,
    version: version || noticeVersion || null,
    purpose: valid ? purpose : null,
    summary: valid ? boundedLocalized(raw.summary, language) : '',
  };
}

async function latestConsentRow(db, userId, version, purpose) {
  const row = await db.get(`SELECT decision, recorded_at FROM privacy_consent_events
    WHERE user_id = ? AND notice_version = ? AND purpose = ?
    ORDER BY recorded_at DESC, id DESC LIMIT 1`, userId, version, purpose);
  return CONSENT_DECISIONS.includes(row?.decision) ? row : null;
}

async function latestConsentDecision(db, userId, version, purpose) {
  return (await latestConsentRow(db, userId, version, purpose))?.decision ?? null;
}

// Ensure the current configured version has its metadata row. The table is
// append-only: an existing row is never rewritten, even if the configuration
// later reuses the version with different metadata. The gate enforces the
// current configuration class, so a stale row cannot loosen it.
export async function ensureNoticeVersion(db, config, { at = new Date().toISOString() } = {}) {
  const { active, version } = activeNotice(config);
  if (!active) return false;
  const changeClass = noticeChangeClass(config);
  const requiresReack = changeClass === 'substantial' ? (db.kind === 'pg' ? true : 1) : (db.kind === 'pg' ? false : 0);
  await db.run(`INSERT INTO privacy_notice_versions
    (version, change_class, summary, requires_reack, recorded_by, recorded_at, content_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (version) DO NOTHING`,
  version, changeClass, storedSummary(config), requiresReack, RECORDED_BY, at, null);
  return true;
}

export async function insertNoticeAcknowledgement(db, {
  userId, version, method, at = new Date().toISOString(),
}) {
  if (typeof version !== 'string' || !version.trim()) throw new Error('A notice version is required.');
  if (!ACK_METHODS.has(method)) throw new Error('Unknown acknowledgement method.');
  if (typeof userId !== 'string' || !userId) throw new Error('A user id is required.');
  const row = await db.get(`INSERT INTO privacy_notice_acknowledgements
    (id, user_id, notice_version, method, acknowledged_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, notice_version) DO NOTHING RETURNING id`,
  randomUUID(), userId, version.trim(), method, at);
  return { inserted: Boolean(row), id: row?.id ?? null };
}

async function hasAcknowledgement(db, userId, version) {
  const row = await db.get(`SELECT id FROM privacy_notice_acknowledgements
    WHERE user_id = ? AND notice_version = ?`, userId, version);
  return Boolean(row);
}

// Safe authenticated status for the current approved notice version. When no
// approved version is enforced the shape is stable and empty. `requiresAck` is
// true for a substantial change even after it has been acknowledged; the UI
// decides whether to block from `requiresAck && !acknowledged` (and from the
// separate `new_consent` class).
export async function noticeStatusForUser(db, config, user, { language } = {}) {
  const { active, version } = activeNotice(config);
  if (!active) return { version: null, changeClass: null, summary: '', requiresAck: false, acknowledged: false };
  const changeClass = noticeChangeClass(config);
  await ensureNoticeVersion(db, config);
  const lang = ['it', 'en'].includes(language) ? language : (['it', 'en'].includes(user?.language) ? user.language : 'en');
  const acknowledged = user?.id ? await hasAcknowledgement(db, user.id, version) : false;
  if (changeClass === 'new_consent') {
    const consent = noticeConsent(config, lang);
    let state = 'pending';
    if (consent.valid && user?.id) {
      const decision = await latestConsentDecision(db, user.id, version, consent.purpose);
      state = decision === 'grant' ? 'granted' : decision === 'withdraw' ? 'withdrawn' : 'pending';
    }
    return {
      version,
      changeClass,
      summary: noticeChangeSummary(config, lang),
      requiresAck: false,
      acknowledged: false,
      consent: {
        version: consent.version,
        purpose: consent.purpose,
        summary: consent.summary,
        state,
        valid: consent.valid,
      },
    };
  }
  return {
    version,
    changeClass,
    summary: noticeChangeSummary(config, lang),
    requiresAck: changeClass === 'substantial',
    acknowledged,
  };
}

export async function acknowledgePrivacyNotice(db, config, user, input, { ip, userAgent } = {}) {
  const { active, version } = activeNotice(config);
  if (!active) {
    throw new RepositoryError(503, 'The privacy notice is not available for acknowledgement.', 'PRIVACY_NOTICE_UNAVAILABLE');
  }
  const changeClass = noticeChangeClass(config);
  if (changeClass === 'new_consent') {
    throw new RepositoryError(409, 'This change requires a separate consent, not a notice acknowledgement.', 'PRIVACY_CONSENT_REQUIRED');
  }
  const submitted = input?.version ?? input?.noticeVersion ?? input?.notice_version;
  if (typeof submitted !== 'string' || submitted.trim() !== version) {
    throw new RepositoryError(409, 'The privacy notice changed after this page was opened. Reload and read the current version.', 'PRIVACY_NOTICE_CHANGED');
  }
  if (!(input?.acknowledge === true || input?.acknowledged === true)) {
    throw new RepositoryError(400, 'Explicit acknowledgement of the privacy notice is required.', 'PRIVACY_NOTICE_ACKNOWLEDGEMENT_REQUIRED');
  }
  await withAuthMutation(db, async tx => {
    const at = new Date().toISOString();
    await ensureNoticeVersion(tx, config, { at });
    const { inserted } = await insertNoticeAcknowledgement(tx, {
      userId: user.id, version, method: 'reack', at,
    });
    if (inserted) {
      await recordAuthEvent(tx, 'privacy_notice_acknowledged', {
        userId: user.id, at, ip, userAgent,
        detail: { notice_url: privacyNoticeUrl(), notice_version: version, source: 'reack' },
      });
    }
  });
  return noticeStatusForUser(db, config, user);
}

// Separate, specific and revocable consent decision for a `new_consent` notice
// change. Fields are validated before any write; a stale version or purpose is
// a stable conflict, a missing/invalid field is a stable bad request and an
// invalid or absent consent configuration fails closed without granting. The
// evidence row and one bounded authentication event are appended atomically
// under `withAuthMutation`; repeating the current decision is a no-op.
export async function decidePrivacyConsent(db, config, user, input, { ip, userAgent } = {}) {
  const { active, version } = activeNotice(config);
  if (!active) {
    throw new RepositoryError(503, 'The privacy notice is not available for consent.', 'PRIVACY_NOTICE_UNAVAILABLE');
  }
  if (noticeChangeClass(config) !== 'new_consent') {
    throw new RepositoryError(409, 'This privacy change does not require separate consent.', 'PRIVACY_CONSENT_NOT_REQUIRED');
  }
  const consent = noticeConsent(config);
  if (!consent.valid) {
    throw new RepositoryError(503, 'Separate consent is not configured for this privacy change.', 'PRIVACY_CONSENT_UNAVAILABLE');
  }
  const submittedVersion = input?.version ?? input?.noticeVersion ?? input?.notice_version;
  if (typeof submittedVersion !== 'string' || submittedVersion.trim().length === 0) {
    throw new RepositoryError(400, 'The current notice version is required for consent.', 'PRIVACY_CONSENT_INVALID');
  }
  if (submittedVersion.trim() !== version || consent.version !== version) {
    throw new RepositoryError(409, 'The privacy notice changed after this page was opened. Reload and review the current version.', 'PRIVACY_CONSENT_CHANGED');
  }
  const submittedPurpose = input?.purpose;
  if (typeof submittedPurpose !== 'string' || submittedPurpose.trim().length === 0) {
    throw new RepositoryError(400, 'The consent purpose is required.', 'PRIVACY_CONSENT_INVALID');
  }
  if (submittedPurpose.trim() !== consent.purpose) {
    throw new RepositoryError(409, 'The consent purpose changed after this page was opened. Reload and review the current purpose.', 'PRIVACY_CONSENT_CHANGED');
  }
  for (const field of ['grant', 'withdraw']) {
    if (input?.[field] !== undefined && typeof input[field] !== 'boolean') {
      throw new RepositoryError(400, 'Consent grant and withdraw must be explicit booleans.', 'PRIVACY_CONSENT_DECISION_REQUIRED');
    }
  }
  const grant = input?.grant === true, withdraw = input?.withdraw === true;
  if (grant === withdraw) {
    throw new RepositoryError(400, 'Provide exactly one explicit consent decision: grant or withdraw.', 'PRIVACY_CONSENT_DECISION_REQUIRED');
  }
  const decision = grant ? 'grant' : 'withdraw';
  await withAuthMutation(db, async tx => {
    const latest = await latestConsentRow(tx, user.id, version, consent.purpose);
    if (latest?.decision === decision) return;
    // Two decisions in the same millisecond must still order deterministically:
    // the tuple's latest timestamp is strictly advanced before appending.
    let at = new Date().toISOString();
    const latestMs = latest ? new Date(latest.recorded_at).getTime() : NaN;
    if (Number.isFinite(latestMs) && Date.parse(at) <= latestMs) at = new Date(latestMs + 1).toISOString();
    await ensureNoticeVersion(tx, config, { at });
    await tx.run(`INSERT INTO privacy_consent_events
      (id, user_id, notice_version, purpose, decision, method, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    randomUUID(), user.id, version, consent.purpose, decision, 'explicit', at);
    await recordAuthEvent(tx, decision === 'grant' ? 'privacy_consent_granted' : 'privacy_consent_withdrawn', {
      userId: user.id, at, ip, userAgent,
      detail: {
        notice_url: privacyNoticeUrl(), notice_version: version,
        purpose: consent.purpose, decision, source: 'explicit',
      },
    });
  });
  return noticeStatusForUser(db, config, user);
}

// Post-authentication gate. Returns null when the request may proceed, or the
// stable error to raise before any domain data is read or written.
export async function privacyReackGate(db, config, user) {
  if (!user?.id) return null;
  const { active, version } = activeNotice(config);
  if (!active) return null;
  const changeClass = noticeChangeClass(config);
  if (changeClass === 'editorial' || changeClass === 'non_substantial') return null;
  await ensureNoticeVersion(db, config);
  if (changeClass === 'new_consent') {
    const consent = noticeConsent(config);
    if (consent.valid && user?.id) {
      const decision = await latestConsentDecision(db, user.id, version, consent.purpose);
      if (decision === 'grant') return null;
    }
    return {
      status: 409,
      code: 'PRIVACY_CONSENT_REQUIRED',
      message: 'This privacy change requires separate consent. Acknowledgement of the notice is not sufficient.',
    };
  }
  if (await hasAcknowledgement(db, user.id, version)) return null;
  return {
    status: 409,
    code: 'PRIVACY_NOTICE_REACK_REQUIRED',
    message: 'Acknowledge the updated privacy notice to continue.',
  };
}

// Backfill acknowledgement evidence from existing authentication events. Only
// events with a real user row, a non-empty notice version and a valid timestamp
// are eligible; versions are never invented and the earliest evidence per
// user/version wins deterministically. Dry-run by default.
export async function backfillPrivacyNoticeAcknowledgements(db, { apply = false } = {}) {
  const events = await db.all(`SELECT e.id, e.user_id, e.created_at, e.detail_json
    FROM auth_events e JOIN users u ON u.id = e.user_id
    WHERE e.event = 'privacy_notice_acknowledged' AND e.outcome = 'success'
      AND e.user_id IS NOT NULL`);
  const existingRows = await db.all('SELECT user_id, notice_version FROM privacy_notice_acknowledgements');
  const existing = new Set(existingRows.map(row => `${row.user_id}\u0000${row.notice_version}`));
  const candidates = new Map();
  let scanned = events.length, skipped = 0, eligible = 0;
  for (const event of events) {
    const at = Date.parse(event.created_at);
    if (!Number.isFinite(at)) { skipped++; continue; }
    let detail;
    try { detail = JSON.parse(event.detail_json); } catch { skipped++; continue; }
    const version = typeof detail?.notice_version === 'string' ? detail.notice_version.trim() : '';
    if (!version) { skipped++; continue; }
    eligible++;
    const key = `${event.user_id}\u0000${version}`;
    const current = candidates.get(key);
    if (!current || at < current.at || (at === current.at && event.id < current.id)) {
      candidates.set(key, { userId: event.user_id, version, at, id: event.id });
    }
  }
  const pending = [];
  let alreadyExisting = 0;
  for (const [key, candidate] of candidates) {
    if (existing.has(key)) { alreadyExisting++; continue; }
    pending.push(candidate);
  }
  let inserted = 0;
  if (apply && pending.length) {
    await withAuthMutation(db, async tx => {
      for (const candidate of pending) {
        const result = await insertNoticeAcknowledgement(tx, {
          userId: candidate.userId, version: candidate.version, method: 'migration', at: new Date(candidate.at).toISOString(),
        });
        if (result.inserted) inserted++;
      }
    });
  }
  return {
    scanned,
    eligible,
    existing: alreadyExisting,
    inserted,
    wouldInsert: pending.length,
    skipped,
    applied: Boolean(apply),
  };
}
