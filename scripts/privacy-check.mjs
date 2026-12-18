// Read-only privacy preflight for a self-hosted installation.
//
// It answers one narrow question: is this configuration safe to use with real
// data, and does the approved notice disclose the integrations that are
// actually configured? It never changes state, never writes a file, never
// prints a secret value and never grants a legal approval. The controller owns
// the notice and its approval; the installer may only pick conservative
// defaults.
//
// A check is a small object with a stable id and one of three statuses:
//   pass  the configuration is in the expected, safe state;
//   warn  a residual the operator must decide or confirm (fatal with --strict);
//   fail  an unsafe default (always fatal).
//
// `checkPrivacy` is pure with respect to its inputs: it reads the privacy
// configuration only when the caller does not supply one, and it reads no
// other file beyond the canonical schema fixture the data map is checked
// against (read-only, from the repository root, only when no schema is
// injected). `process.env` appears only as the default parameter and in the
// CLI entry point.
import { execFileSync } from 'node:child_process';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadPrivacyConfig, onboardingNotice } from '../server/privacy.mjs';
import { DATA_MAP, checkDataMapCoverage, loadCanonicalSchema, validateDataMap } from '../server/data-map.mjs';
import { resolveGeocodeProvider } from '../server/geocode.mjs';

// The repository root, used to decide whether a configured notice file lives
// inside the checkout. Derived from this module's location, never from cwd.
export const REPOSITORY_ROOT = fileURLToPath(new URL('..', import.meta.url));

// The default in-repo notice path used by `server/privacy.mjs`. It is ignored
// by git precisely because a real controller configuration must not be
// committed; `notice_config_location` fails when it is tracked anyway.
export const DEFAULT_NOTICE_PATH = 'config/privacy.json';

// Categories the notice must cover before an installation is used with real
// data. Only presence is checked: the periods are the controller's decision.
export const REQUIRED_RETENTION = [
  'activeSessions', 'expiredSessions', 'authEvents', 'signupRequests', 'applicationLogs', 'backups',
];

// Operator attestations. The project does not invent a backup period or a
// retention schedule; the controller or the operator confirms that each exists.
export const BACKUP_ATTESTATIONS = ['PRIVACY_BACKUP_ATTESTED', 'PRIVACY_RETENTION_SCHEDULED'];

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);
const WILDCARD_HOSTS = new Set(['0.0.0.0', '::', '[::]', '*']);

// An integration is disclosed when at least one service row names it, matched
// case-insensitively on the row's name and purpose. The patterns are narrow on
// purpose: a bare "ai" substring would match "mail" or "Railway" and would
// silently satisfy an undisclosed AI provider.
const INTEGRATIONS = [
  {
    id: 'ai', label: 'AI inference provider',
    variables: ['ASSISTANT_API_KEY', 'DEEPSEEK_API_KEY', 'ASSISTANT_BASE_URL'],
    pattern: /\b(?:ai|llm|inference|assistant|language model)\b/i,
    failWhenUndisclosed: true,
  },
  {
    id: 'email', label: 'transactional email', variables: ['SMTP_HOST'], variablePrefix: 'MAIL_',
    pattern: /\b(?:smtp|mail|email|e-mail)\b/i,
  },
  {
    id: 'storage', label: 'object storage', variables: ['S3_ENDPOINT', 'S3_BUCKET'],
    pattern: /\b(?:s3|object storage|bucket|attachment storage)\b/i,
  },
  {
    // `server/geocode.mjs` is off by default: unset or empty
    // GEOCODE_PROVIDER answers every lookup empty with zero outbound requests
    // even when GOOGLE_MAPS_API_KEY is set, and a key alone is not
    // authorization. Address search is configured only when the operator
    // explicitly selects `nominatim`, or `google` together with a key;
    // explicit `google` without a key, `off` and any unknown non-empty value
    // all resolve to `off`. The preflight reuses the server's own resolver so
    // the two cannot disagree: address search counts as configured exactly
    // when the search itself would reach a provider.
    id: 'geocoding', label: 'address search',
    variables: ['GEOCODE_PROVIDER', 'GOOGLE_MAPS_API_KEY', 'NOMINATIM_URL'],
    pattern: /\b(?:nominatim|openstreetmap|geocod\w*|maps?|address search)\b/i,
    configured(env) {
      return resolveGeocodeProvider(value(env, 'GEOCODE_PROVIDER'), value(env, 'GOOGLE_MAPS_API_KEY')) !== 'off';
    },
  },
];

const configured = (env, name) => typeof env?.[name] === 'string' && env[name].trim().length > 0;
const value = (env, name) => (typeof env?.[name] === 'string' ? env[name].trim() : '');
const isSet = (env, name) => value(env, name) === '1';
// `invitationsOpen()` in the server accepts `1` and `true`, case-insensitively
// and after trimming. The legacy `ACCESS_REQUESTS_OPEN` flag is inert: the
// public access-request flow is disabled in code and `accessRequestsOpen()`
// always returns false, so a truthy value is reported as a forbidden legacy flag.
const isOpenFlag = (env, name) => ['1', 'true'].includes(value(env, name).toLowerCase());
const pass = (id, message) => ({ id, status: 'pass', message });
const warn = (id, message) => ({ id, status: 'warn', message });
const fail = (id, message) => ({ id, status: 'fail', message });

function checkPublicUrl(env) {
  const id = 'public_url';
  const raw = value(env, 'PUBLIC_URL');
  if (!raw) return fail(id, 'PUBLIC_URL is not set: invitations, access requests and mail links fail closed.');
  let url;
  try { url = new URL(raw); } catch { return fail(id, 'PUBLIC_URL does not parse as a URL.'); }
  if (url.protocol !== 'https:') return fail(id, 'PUBLIC_URL is not an HTTPS origin.');
  if (url.username || url.password) return fail(id, 'PUBLIC_URL must not carry embedded credentials.');
  if (url.pathname !== '/' || url.search || url.hash) {
    return fail(id, 'PUBLIC_URL must be an origin without path, query or fragment.');
  }
  return pass(id, 'PUBLIC_URL is a plain HTTPS origin.');
}

function checkEnvironment(env) {
  const id = 'environment';
  const appEnv = value(env, 'APP_ENV').toLowerCase();
  // The server enables production behaviour only for the exact string
  // `production` (`process.env.NODE_ENV === 'production'`). Lowercasing or
  // trimming here would report production for a value the server ignores.
  const nodeEnv = typeof env?.NODE_ENV === 'string' ? env.NODE_ENV : '';
  if (appEnv === 'demo' || appEnv === 'staging') {
    return fail(id, 'APP_ENV declares a demo or staging environment; real data does not belong there.');
  }
  if (!nodeEnv.trim()) {
    return warn(id, 'NODE_ENV is not set, so the installation does not declare a production environment.');
  }
  if (nodeEnv !== 'production') {
    return fail(id, 'NODE_ENV is not exactly "production": the server compares it verbatim, so a different case or surrounding whitespace leaves production behaviour off.');
  }
  return pass(id, 'NODE_ENV is production and APP_ENV is not a demo environment.');
}

function checkBind(env) {
  const id = 'bind';
  const host = value(env, 'HOST').toLowerCase();
  const trustedProxy = configured(env, 'TRUSTED_PROXY_IPS');
  // The server binds 127.0.0.1 when HOST is absent, so an absent value is safe.
  if (!host) return pass(id, 'HOST is not set: the server binds the loopback address by default.');
  if (LOOPBACK_HOSTS.has(host)) return pass(id, 'HOST is a loopback address.');
  if (WILDCARD_HOSTS.has(host)) {
    return trustedProxy
      ? pass(id, 'HOST is a wildcard address, but TRUSTED_PROXY_IPS is set.')
      : fail(id, 'HOST is a wildcard address without TRUSTED_PROXY_IPS: the API is reachable directly.');
  }
  return trustedProxy
    ? pass(id, 'HOST is not loopback, but TRUSTED_PROXY_IPS is set.')
    : warn(id, 'HOST is not a loopback address and no trusted proxy is declared.');
}

function checkAuthBypass(env) {
  const id = 'auth_bypass';
  if (configured(env, 'AUTH_BYPASS_USER')) {
    return fail(id, 'AUTH_BYPASS_USER is configured: every request would authenticate as that user.');
  }
  if (isSet(env, 'ALLOW_AUTH_BYPASS')) {
    return warn(id, 'ALLOW_AUTH_BYPASS=1 is set without a bypass user; remove the opt-in.');
  }
  return pass(id, 'No authentication bypass is configured.');
}

function checkOnboardingFlags(env) {
  const id = 'onboarding_flags';
  const findings = [];
  if (isOpenFlag(env, 'INVITATIONS_OPEN')) {
    findings.push('INVITATIONS_OPEN is set to a truthy value (1 or true): invitation creation is open by operator decision.');
  }
  if (isOpenFlag(env, 'ACCESS_REQUESTS_OPEN')) {
    findings.push('ACCESS_REQUESTS_OPEN is a forbidden legacy flag set to a truthy value (1 or true): the public access-request flow is disabled in code, access is invite-only, and this value has no effect.');
  }
  if (findings.length) return warn(id, findings.join(' '));
  return pass(id, 'Invitation creation is closed by default and the legacy public access-request flow is disabled in code.');
}

function checkNotice(config, env) {
  const id = 'notice';
  const notice = onboardingNotice(config, env);
  if (notice.approved) return pass(id, 'The notice is approved and published at an HTTPS address.');
  if (notice.state === 'approved' && !notice.url) {
    return fail(id, 'The notice is approved but PRIVACY_NOTICE_URL is missing, not HTTPS or unparsable.');
  }
  if (notice.state === 'pending-legal-review') {
    return fail(id, 'The notice is pending legal review, which does not open onboarding.');
  }
  if (notice.state === 'approved') return fail(id, 'The notice is approved but not publishable.');
  return fail(id, 'No approved notice is loaded: the state is example, incomplete or missing.');
}

function checkNoticeConfigLocation(env, tracked) {
  const id = 'notice_config_location';
  // A tracked default-path configuration is a committed controller record: it
  // fails regardless of what the environment points at.
  if (tracked?.[DEFAULT_NOTICE_PATH]) {
    return fail(id, `${DEFAULT_NOTICE_PATH} is tracked by git; remove it from the repository history and git index.`);
  }
  if (configured(env, 'PRIVACY_CONFIG_JSON')) {
    return pass(id, 'The notice is supplied inline through PRIVACY_CONFIG_JSON.');
  }
  const file = value(env, 'PRIVACY_CONFIG_FILE');
  if (file) {
    const path = resolve(file);
    const local = relative(REPOSITORY_ROOT, path);
    const inside = local === '' || (!local.startsWith('..') && !isAbsolute(local));
    return inside
      ? fail(id, 'PRIVACY_CONFIG_FILE points inside the repository; use PRIVACY_CONFIG_JSON or a path outside the tree.')
      : pass(id, 'PRIVACY_CONFIG_FILE points outside the repository.');
  }
  return pass(id, `The default in-repo path is used and not tracked; prefer PRIVACY_CONFIG_JSON or a file outside the tree for real data.`);
}

function checkRetentionCategories(config) {
  const id = 'retention_categories';
  const retention = config?.retention;
  const categories = retention && typeof retention === 'object' && !Array.isArray(retention)
    ? Object.keys(retention)
    : [];
  if (!categories.length) {
    return fail(id, `No retention categories are configured; required: ${REQUIRED_RETENTION.join(', ')}.`);
  }
  const missing = REQUIRED_RETENTION.filter(category => !categories.includes(category));
  if (missing.length) return fail(id, `Retention is missing categories: ${missing.join(', ')}.`);
  return pass(id, 'Retention covers the required categories; the periods are not judged here.');
}

// Service rows may carry a plain string or a localised { it, en } pair. Only
// these two descriptive fields are read, and no value is ever printed.
function serviceText(service) {
  const flatten = field => (field && typeof field === 'object' && !Array.isArray(field)
    ? [field.it, field.en].filter(part => typeof part === 'string').join(' ')
    : typeof field === 'string' ? field : '');
  return [flatten(service?.name), flatten(service?.purpose)].filter(Boolean).join(' ');
}

function integrationConfigured(env, integration) {
  // A per-integration resolver (geocoding) mirrors the server's own provider
  // logic; the generic variable checks cover the others.
  if (typeof integration.configured === 'function') return integration.configured(env);
  if (integration.configuredByDefault) return true;
  if (integration.variables.some(name => configured(env, name))) return true;
  if (!integration.variablePrefix) return false;
  return Object.keys(env).some(name => name.startsWith(integration.variablePrefix) && configured(env, name));
}

function checkIntegrationsDisclosed(config, env) {
  const id = 'integrations_disclosed';
  const services = Array.isArray(config?.services) ? config.services : [];
  const disclosed = services.map(serviceText).join(' ');
  const missing = INTEGRATIONS
    .filter(integration => integrationConfigured(env, integration))
    .filter(integration => !integration.pattern.test(disclosed));
  if (!missing.length) {
    return pass(id, 'Every configured integration has a matching service row in the notice.');
  }
  const labels = missing.map(integration => integration.label).join(', ');
  return missing.some(integration => integration.failWhenUndisclosed)
    ? fail(id, `AI inference is configured but the notice does not disclose it: missing service row for ${labels}.`)
    : warn(id, `Configured integrations have no matching service row in the notice: ${labels}.`);
}

function checkBackupRetention(env) {
  const id = 'backup_retention';
  const missing = BACKUP_ATTESTATIONS.filter(name => !isSet(env, name));
  if (!missing.length) {
    return pass(id, 'The operator attested backups and scheduled retention (presence only; periods are not verified).');
  }
  return warn(id, `Operator attestations missing: ${missing.join(', ')}; backups and scheduled retention are unconfirmed.`);
}

// The repository cannot inspect a reverse proxy or its access log. The check
// reports the residual instead of claiming verification: without redaction the
// log keeps activation and reset tokens in the query string.
function checkBrowserProxyLogs(env) {
  const id = 'browser_proxy_logs';
  if (isSet(env, 'PRIVACY_PROXY_LOG_REDACTION')) {
    return pass(id, 'The operator attested that proxy access logs redact token query strings.');
  }
  return warn(id, 'Proxy access logs can capture token query strings from activation and reset links; this preflight cannot verify redaction.');
}

// The data map (`server/data-map.mjs`) is validated structurally and checked
// for bijective coverage against the canonical schema fixture. The map is
// conservative, so entries awaiting controller confirmation are a residual, not
// a failure: a notice full of `controller_to_confirm` bases must not silently
// pass, but it must not fail either. Coverage drift or a malformed map fails.
function checkDataMap(dataMap, schema) {
  const id = 'data_map';
  const structure = validateDataMap(dataMap);
  if (!structure.ok) {
    return fail(id, `The data map is malformed: ${structure.errors.slice(0, 3).join('; ')}.`);
  }
  let canonical = schema;
  if (canonical === undefined) {
    try {
      canonical = loadCanonicalSchema();
    } catch {
      return fail(id, 'The canonical schema fixture is not readable, so data map coverage cannot be verified.');
    }
  }
  const coverage = checkDataMapCoverage(dataMap, canonical);
  if (!coverage.ok) {
    const missing = coverage.missingTables.length
      ? `${coverage.missingTables.length} table(s) missing from the map`
      : '';
    const stale = coverage.staleTables.length
      ? `${coverage.staleTables.length} stale table(s) in the map`
      : '';
    const columns = Object.keys(coverage.missingColumns).length + Object.keys(coverage.staleColumns).length;
    const parts = [missing, stale, columns ? `${columns} table(s) with column drift` : ''].filter(Boolean);
    return fail(id, `The data map does not cover the canonical schema: ${parts.join(', ')}.`);
  }
  const review = dataMap.filter(entry => entry.reviewRequired).length;
  const base = `The data map covers all ${dataMap.length} canonical tables and their columns`;
  return review > 0
    ? warn(id, `${base}; ${review} entries are marked for controller confirmation (candidate bases stay controller_to_confirm).`)
    : pass(id, `${base}; no entry awaits controller confirmation.`);
}

// Pure evaluation of the configuration. `config` is loaded with the same rules
// the server uses when the caller does not pass one; `tracked` maps
// repository-relative paths to their tracked state. `dataMap` and `schema` are
// injectable for tests; with no `schema` the check reads the canonical schema
// fixture from the repository root (derived from this module, never from cwd).
export function checkPrivacy({ env = process.env, config, tracked = {}, strict = false, dataMap = DATA_MAP, schema } = {}) {
  const resolved = config === undefined ? loadPrivacyConfig({ env }) : config;
  const checks = [
    checkPublicUrl(env),
    checkEnvironment(env),
    checkBind(env),
    checkAuthBypass(env),
    checkOnboardingFlags(env),
    checkNotice(resolved, env),
    checkNoticeConfigLocation(env, tracked),
    checkRetentionCategories(resolved),
    checkIntegrationsDisclosed(resolved, env),
    checkBackupRetention(env),
    checkBrowserProxyLogs(env),
    checkDataMap(dataMap, schema),
  ];
  const summary = { pass: 0, warn: 0, fail: 0 };
  for (const check of checks) summary[check.status] += 1;
  // `ok` mirrors the exit code: any failure blocks, and --strict also blocks a
  // residual warning.
  const ok = summary.fail === 0 && (!strict || summary.warn === 0);
  return { ok, strict, checks, summary };
}

// Human-readable report. It names checks and residuals only: no configured
// value, no secret and no notice content appears here.
export function formatReport(result) {
  const lines = [`Privacy preflight (read-only): ${result.checks.length} checks.`];
  for (const check of result.checks) lines.push(`[${check.status.toUpperCase()}] ${check.id}: ${check.message}`);
  const { pass: passed, warn: warned, fail: failed } = result.summary;
  lines.push('');
  lines.push(`Summary: ${passed} pass, ${warned} warn, ${failed} fail.`);
  lines.push(result.ok
    ? 'Result: no blocking finding.'
    : result.strict && failed === 0
      ? 'Result: blocked by warnings under --strict.'
      : 'Result: blocked by failing checks.');
  lines.push('This preflight verifies configuration only: it is not a legal approval.');
  return `${lines.join('\n')}\n`;
}

// Only the CLI asks git whether the default notice path is tracked. A checkout
// without git, or without the file, reports nothing tracked and the other
// checks still run.
export function trackedNoticePaths(root = REPOSITORY_ROOT) {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', DEFAULT_NOTICE_PATH], { cwd: root, stdio: 'ignore' });
    return { [DEFAULT_NOTICE_PATH]: true };
  } catch {
    return {};
  }
}

function parseArguments(argv) {
  const options = { json: false, strict: false, help: false };
  for (const argument of argv) {
    if (argument === '--json') options.json = true;
    else if (argument === '--strict') options.strict = true;
    else if (argument === '--help' || argument === '-h') options.help = true;
    else return { error: `Unknown argument: ${argument}` };
  }
  return options;
}

const USAGE = `Usage: node scripts/privacy-check.mjs [--json] [--strict]

  --json    print only the machine-readable result
  --strict  treat any warning as blocking (exit 1)

Exit codes: 0 no blocking finding, 1 blocking finding, 2 usage error.
Read-only: it never writes a file and never prints a secret value.`;

function main(argv = process.argv.slice(2)) {
  const options = parseArguments(argv);
  if (options.error) {
    process.stderr.write(`${options.error}\n\n${USAGE}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const result = checkPrivacy({ env: process.env, tracked: trackedNoticePaths(), strict: options.strict });
  process.stdout.write(options.json ? `${JSON.stringify(result, null, 2)}\n` : formatReport(result));
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
