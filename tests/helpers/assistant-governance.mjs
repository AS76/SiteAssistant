// Shared fixtures for the assistant disclosure/authorization gate (H3-6c).
//
// Everything here is synthetic: a fictional controller, a fictional provider and
// reserved-domain URLs. The disclosure and the approved notice are configured so
// that one services row covers the provider and region the gate requires.
import { governanceFromEnv } from '../../server/assistant-governance.mjs';
import { DEFAULT_MODEL } from '../../server/assistant.mjs';

export const NOTICE_URL = 'https://invite.example.invalid/privacy';
export const DISCLOSURE_ENV = 'ASSISTANT_DISCLOSURE_JSON';
// The base URL `chat()` resolves when the caller passes a key without an
// endpoint: direct-chat tests use this to compute a matching gate.
export const LEGACY_BASE_URL = 'https://api.deepseek.com';

// An approved notice whose single services row names the synthetic inference
// provider and region of the matching disclosure, so the gate can pass.
export function governancePrivacyConfig({ provider = 'OpenRouter', region = 'ams', noticeVersion = '1.0-synthetic' } = {}) {
  return {
    notice: {
      state: 'approved', scope: 'instance', version: noticeVersion, changeClass: 'editorial',
      approvedBy: 'Synthetic reviewer', approvedAt: '2026-11-24', reviewRef: 'TEST-SYNTHETIC-GOVERNANCE',
    },
    updatedAt: '2026-11-25',
    operator: {
      name: 'Synthetic Controller', address: 'Fictional postal address', privacyEmail: 'privacy@controller.test',
    },
    purposes: [{ purpose: 'Manage synthetic accounts', legalBasis: 'Synthetic contract basis' }],
    legalBases: ['Synthetic contract basis'],
    services: [
      {
        name: { it: `${provider} — inferenza assistente`, en: `${provider} — assistant inference` },
        purpose: { it: 'Assistente AI', en: 'AI assistant' },
        role: { it: 'Responsabile sintetico', en: 'Synthetic processor' },
        location: { it: `${region} (Europa)`, en: `${region} (Europe)` },
        transfer: { it: 'Nessuno dichiarato', en: 'None declared' },
      },
    ],
    retention: { signupRequests: { period: '30 days', basis: 'Synthetic review window' } },
    rights: 'Synthetic rights description',
    complaintAuthority: 'Fictional supervisory authority',
  };
}

export function disclosure({
  provider = 'OpenRouter', model = 'deepseek-flash', region = 'ams',
  noticeVersion = '1.0-synthetic',
  dataCategories = ['Task and deviation identifiers', 'Progress and cost aggregates', 'Booked hours'],
} = {}) {
  return {
    provider,
    model,
    region,
    dataCategories,
    retention: 'Synthetic retention statement: prompts are not used for training',
    usage: 'Answering questions about the selected site data only',
    noticeVersion,
    note: 'Synthetic disclosure for tests',
  };
}

// The full gate, evaluated exactly as the server evaluates it, with the runtime
// (endpoint origin, model, provider routing) the caller will use for chat.
export function governanceFor({
  privacyConfig, disclosure: disclosureInput = disclosure(), baseUrl = LEGACY_BASE_URL,
  model = DEFAULT_MODEL, provider = null, env = {},
} = {}) {
  const config = privacyConfig ?? governancePrivacyConfig();
  return governanceFromEnv({
    env: {
      PRIVACY_NOTICE_URL: NOTICE_URL,
      [DISCLOSURE_ENV]: JSON.stringify(disclosureInput),
      ...env,
    },
    privacyConfig: config,
    runtime: { baseUrl, model, provider },
  });
}

// `createServer` resolves the process-wide gate at construction time from the
// environment. Tests set the variables only for that synchronous call and restore
// them immediately, so no suite leaks a disclosure or notice URL into another.
export function withAssistantEnv(fn, { disclosure: disclosureInput = disclosure(), noticeUrl = NOTICE_URL } = {}) {
  const values = {
    PRIVACY_NOTICE_URL: noticeUrl,
    [DISCLOSURE_ENV]: disclosureInput === null ? undefined : JSON.stringify(disclosureInput),
  };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { return fn(); } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// The acknowledgement payload the owner sends when enabling: the server-computed
// fingerprint and notice version, nothing else.
export function authorizationAck(governance) {
  return {
    fingerprint: governance.fingerprint,
    noticeVersion: governance.disclosure.noticeVersion,
    acknowledge: true,
  };
}
