// Server-side AI disclosure/authorization governance (H3-6c).
//
// Before a site owner can switch the assistant on, the instance must declare the
// processing in `ASSISTANT_DISCLOSURE_JSON` (provider, model, verified region,
// data categories, retention and usage terms, applicable notice version) and the
// approved privacy notice must cover it: the notice version must match and one
// services row must name the configured provider and region. The declaration and
// the resolved runtime configuration — endpoint origin, model and provider
// routing policy, never the API key — fold into one SHA-256 fingerprint. Site
// activation stores it; chat compares it before any budget or provider call.
// A material change in provider, model, region, terms or notice version, or in
// the resolved endpoint origin/model/routing, changes the fingerprint and the
// stored authorization stops matching: chat fails closed until the owner
// re-evaluates and acknowledges the new disclosure.
//
// There is deliberately no default provider, model, region, retention or usage
// text: an absent, invalid or secret-carrying disclosure makes the assistant
// ineligible everywhere. The operator's declaration is an attestation read by
// the software, not an independent verification of the provider contract.
import { createHash } from 'node:crypto';
import { loadPrivacyConfig, onboardingNotice } from './privacy.mjs';

// The disclosure surface is closed: these keys and nothing else. An unknown key
// (an `apiKey`, a URL, a token) is a validation failure, not a tolerated extra.
export const DISCLOSURE_KEYS = ['provider', 'model', 'region', 'dataCategories', 'retention', 'usage', 'noticeVersion', 'note'];
const REQUIRED_KEYS = ['provider', 'model', 'region', 'dataCategories', 'retention', 'usage', 'noticeVersion'];
const MAX_DISCLOSURE_CHARS = 16 * 1024;
const LIMITS = { provider: 120, model: 120, region: 80, retention: 400, usage: 400, noticeVersion: 60, note: 400 };
const MAX_CATEGORIES = 30, MAX_CATEGORY_CHARS = 120;
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
// Values that look like a credential or a signed URL never enter a disclosure.
const SECRET_PATTERNS = [
  /-----BEGIN\s/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i,
  /\b(?:sk|pk|rk|lp)-[A-Za-z0-9]{10,}\b/i,
  /\bAKIA[0-9A-Z]{16}\b/i,
];
const FINGERPRINT = /^[0-9a-f]{64}$/;

const trimmed = value => typeof value === 'string' ? value.trim() : '';

// Parse and validate the environment disclosure. Returns a normalized object or
// a bounded reason: values that fail never reach a fingerprint or a database.
export function parseDisclosure(value) {
  if (typeof value !== 'string' || !value.trim()) return { ok: false, reason: 'missing-disclosure' };
  if (value.length > MAX_DISCLOSURE_CHARS) return { ok: false, reason: 'oversized' };
  let parsed;
  try { parsed = JSON.parse(value); } catch { return { ok: false, reason: 'invalid-json' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, reason: 'invalid-disclosure' };
  for (const key of Object.keys(parsed)) {
    if (!DISCLOSURE_KEYS.includes(key)) return { ok: false, reason: 'unknown-field' };
  }
  for (const key of REQUIRED_KEYS) {
    if (!Object.hasOwn(parsed, key)) return { ok: false, reason: 'missing-field' };
  }
  for (const key of ['provider', 'model', 'region', 'retention', 'usage', 'noticeVersion']) {
    if (typeof parsed[key] !== 'string') return { ok: false, reason: 'invalid-type' };
  }
  if (!Array.isArray(parsed.dataCategories) || parsed.dataCategories.length === 0
    || parsed.dataCategories.length > MAX_CATEGORIES
    || parsed.dataCategories.some(category => typeof category !== 'string')) {
    return { ok: false, reason: 'invalid-type' };
  }
  if (parsed.note !== undefined && typeof parsed.note !== 'string') return { ok: false, reason: 'invalid-type' };
  const disclosure = {};
  for (const key of DISCLOSURE_KEYS) {
    const value = key === 'dataCategories' ? parsed.dataCategories.map(trimmed) : trimmed(parsed[key]);
    if (key === 'dataCategories') {
      if (value.some(item => !item)) return { ok: false, reason: 'invalid-type' };
      if (value.some(item => item.length > MAX_CATEGORY_CHARS)) return { ok: false, reason: 'oversized' };
    } else if (value.length > LIMITS[key]) {
      return { ok: false, reason: 'oversized' };
    } else if (key !== 'note' && !value) {
      return { ok: false, reason: 'missing-field' };
    }
    disclosure[key] = value;
  }
  for (const key of DISCLOSURE_KEYS) {
    const value = key === 'dataCategories' ? disclosure[key].join(' ') : disclosure[key];
    if (CONTROL_CHARS.test(value)) return { ok: false, reason: 'control-characters' };
    if (SECRET_PATTERNS.some(pattern => pattern.test(value))) return { ok: false, reason: 'secret-pattern' };
  }
  return { ok: true, disclosure };
}

// Canonical serialization: fixed key order, no whitespace, categories as given.
// The same declaration always hashes the same; an edited field never does.
export function canonicalDisclosure(disclosure) {
  if (!disclosure) return null;
  return JSON.stringify(DISCLOSURE_KEYS.map(key => [
    key, key === 'dataCategories' ? [...disclosure.dataCategories] : disclosure[key] ?? '',
  ]));
}

// Runtime fingerprint input. Only the endpoint origin is folded in: a path or
// an SDK parameter change does not invalidate an authorization, a host, scheme
// or port change does. The provider routing policy is canonicalized by sorted
// key order so an equivalent object stays a stable fingerprint.
export function canonicalRuntime({ baseUrl = null, model = null, provider = null } = {}) {
  let baseUrlOrigin = null;
  if (typeof baseUrl === 'string' && baseUrl.trim()) {
    try { baseUrlOrigin = new URL(baseUrl.trim()).origin; } catch { baseUrlOrigin = null; }
  }
  return {
    baseUrlOrigin,
    model: trimmed(model),
    provider: provider == null ? null
      : JSON.stringify(Object.entries(provider).sort(([left], [right]) => left.localeCompare(right))),
  };
}

export function assistantGovernanceFingerprint({ disclosure, runtime = {} }) {
  return createHash('sha256').update(JSON.stringify({
    version: 1,
    disclosure: canonicalDisclosure(disclosure),
    runtime: canonicalRuntime(runtime),
  })).digest('hex');
}

export function validAuthorizationFingerprint(value) {
  return typeof value === 'string' && FINGERPRINT.test(value);
}

// Service matching convention (documented here, not inferred per call):
// a service field is normalized to lowercase tokens — diacritics stripped,
// everything that is not a letter or digit becomes a separator, whitespace
// collapsed — and the configured value matches when its normalized tokens
// appear consecutively in the field's normalized tokens, or when the two
// normalized texts are equal. The configured value must be at least three
// characters, so a two-letter region code cannot match by accident. A
// localized pair matches when either language variant matches.
export function normalizeServiceText(value) {
  return String(value ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036F]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function serviceFieldVariants(field) {
  if (field && typeof field === 'object' && !Array.isArray(field)) return [field.it, field.en];
  return [field];
}

export function serviceTextMatches(field, configured) {
  const needle = normalizeServiceText(configured);
  if (!needle || needle.length < 3) return false;
  return serviceFieldVariants(field).some(variant => {
    const tokens = normalizeServiceText(variant).split(' ').filter(Boolean);
    const needleTokens = needle.split(' ').filter(Boolean);
    if (!tokens.length || !needleTokens.length) return false;
    if (tokens.join(' ') === needle) return true;
    return tokens.some((_, index) =>
      needleTokens.every((token, offset) => tokens[index + offset] === token));
  });
}

function gate({ eligible, reason, disclosure = null, status, runtime, fingerprint = null }) {
  return {
    eligible,
    reason,
    disclosure,
    noticeApproved: status.approved === true,
    noticeVersion: typeof status.version === 'string' ? status.version : '',
    fingerprint,
    runtime: canonicalRuntime(runtime),
  };
}

// The whole gate: a valid disclosure plus an approved notice that covers it.
// `privacyConfig` comes from the caller (the server loads it once per process);
// `notice` is optional for tests and defaults to the same onboarding check the
// server uses everywhere else.
export function evaluateAssistantGovernance({ privacyConfig = null, disclosure, runtime = {}, notice = null, env = process.env }) {
  const status = notice ?? onboardingNotice(privacyConfig ?? loadPrivacyConfig({ env }), env);
  if (!disclosure) return gate({ eligible: false, reason: 'missing-disclosure', status, runtime });
  if (!status.approved) return gate({ eligible: false, reason: 'notice-not-approved', disclosure, status, runtime });
  if (status.version !== disclosure.noticeVersion) {
    return gate({ eligible: false, reason: 'notice-version-mismatch', disclosure, status, runtime });
  }
  const services = Array.isArray(privacyConfig?.services) ? privacyConfig.services : [];
  if (!services.length) return gate({ eligible: false, reason: 'notice-missing-services', disclosure, status, runtime });
  const { provider, region } = disclosure;
  const providerMatched = services.some(service => serviceTextMatches(service?.name, provider));
  const regionMatched = services.some(service => serviceTextMatches(service?.location, region));
  if (!providerMatched) return gate({ eligible: false, reason: 'notice-service-provider-missing', disclosure, status, runtime });
  if (!regionMatched) return gate({ eligible: false, reason: 'notice-service-region-missing', disclosure, status, runtime });
  // The approved notice must have one row that covers the configured processing,
  // provider and region together: two unrelated rows do not cover the pair.
  const rowMatched = services.some(service =>
    serviceTextMatches(service?.name, provider) && serviceTextMatches(service?.location, region));
  if (!rowMatched) return gate({ eligible: false, reason: 'notice-service-row-missing', disclosure, status, runtime });
  // The disclosure declares the model that will process the data: it must be
  // exactly the resolved runtime model (trimmed, case-sensitive) or the
  // declaration describes a different processing than the one that would run.
  if (trimmed(disclosure.model) !== trimmed(runtime?.model)) {
    return gate({ eligible: false, reason: 'model-mismatch', disclosure, status, runtime });
  }
  return gate({
    eligible: true, reason: null, disclosure, status, runtime,
    fingerprint: assistantGovernanceFingerprint({ disclosure, runtime }),
  });
}

// Environment entry point used by the server and by tests. The disclosure is
// read from `ASSISTANT_DISCLOSURE_JSON`; the privacy configuration reuses the
// server's own loader unless the caller supplies it.
export function governanceFromEnv({ env = process.env, privacyConfig = loadPrivacyConfig({ env }), runtime = {} } = {}) {
  const parsed = parseDisclosure(env.ASSISTANT_DISCLOSURE_JSON);
  if (!parsed.ok) {
    return gate({ eligible: false, reason: parsed.reason, status: {}, runtime });
  }
  return evaluateAssistantGovernance({ privacyConfig, disclosure: parsed.disclosure, runtime, env });
}
