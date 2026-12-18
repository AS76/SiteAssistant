// Tests for the read-only privacy preflight (`scripts/privacy-check.mjs`).
//
// Every fixture is synthetic: the controller, the addresses, the provider names
// and the service rows are fictional. The tests exercise the pure
// `checkPrivacy` function and the CLI exit codes; they never read a real
// environment, never write a file and never mutate `process.env`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { REPOSITORY_ROOT, checkPrivacy } from '../scripts/privacy-check.mjs';

const SCRIPT = new URL('../scripts/privacy-check.mjs', import.meta.url).pathname;
const CHECK_IDS = [
  'public_url', 'environment', 'bind', 'auth_bypass', 'onboarding_flags', 'notice',
  'notice_config_location', 'retention_categories', 'integrations_disclosed',
  'backup_retention', 'browser_proxy_logs', 'data_map',
];

// A conservative installation: production, loopback bind, HTTPS origin, closed
// onboarding, approved notice published over HTTPS, every required retention
// category and both operator attestations. Address search is off by default,
// so with no explicit provider variable no integration is configured; the
// service row is present for installations that enable it later.
function approvedConfig() {
  return {
    notice: {
      state: 'approved', scope: 'instance', version: '1.0-synthetic', changeClass: 'editorial', approvedBy: 'Synthetic reviewer',
      approvedAt: '2026-11-25', reviewRef: 'TEST-H3-2A',
    },
    updatedAt: '2026-11-25',
    operator: { name: 'Synthetic Controller', address: 'Fictional postal address', privacyEmail: 'privacy@controller.test' },
    purposes: [{ purpose: 'Manage synthetic accounts', legalBasis: 'Synthetic contract basis' }],
    legalBases: ['Synthetic contract basis'],
    services: [
      { name: 'Nominatim / OpenStreetMap', purpose: 'Address search', role: 'Recipient', location: 'Global', transfer: 'None declared' },
    ],
    retention: {
      activeSessions: { period: '7 days', basis: 'Synthetic session lifetime' },
      expiredSessions: { period: '30 days', basis: 'Synthetic security window' },
      authEvents: { period: '90 days', basis: 'Synthetic audit window' },
      signupRequests: { period: '30 days', basis: 'Synthetic review window' },
      applicationLogs: { period: '30 days', basis: 'Synthetic diagnostics window' },
      backups: { period: 'Configured by the operator', basis: 'Synthetic recovery window' },
    },
    rights: 'Synthetic rights description',
    complaintAuthority: 'Fictional supervisory authority',
  };
}

function conservativeEnv(config = approvedConfig(), overrides = {}) {
  return {
    NODE_ENV: 'production',
    APP_ENV: 'production',
    HOST: '127.0.0.1',
    PUBLIC_URL: 'https://console.example.invalid',
    PRIVACY_NOTICE_URL: 'https://console.example.invalid/privacy',
    PRIVACY_CONFIG_JSON: JSON.stringify(config),
    PRIVACY_BACKUP_ATTESTED: '1',
    PRIVACY_RETENTION_SCHEDULED: '1',
    PRIVACY_PROXY_LOG_REDACTION: '1',
    ...overrides,
  };
}

const check = (result, id) => result.checks.find(entry => entry.id === id);

function runCli(args, env) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' , ...env },
  });
}

test('a conservative installation has no blocking finding and exits 0', () => {
  const config = approvedConfig();
  const env = conservativeEnv(config);
  const result = checkPrivacy({ env, config });
  assert.deepEqual(result.checks.map(entry => entry.id), CHECK_IDS);
  assert.equal(result.summary.fail, 0);
  // The committed data map is conservative: entries awaiting controller
  // confirmation are a residual, reported as a warning, never a failure.
  assert.equal(check(result, 'data_map').status, 'warn');
  assert.match(check(result, 'data_map').message, /controller confirmation/);
  assert.equal(result.summary.warn, 1);
  assert.equal(result.ok, true);
  assert.equal(result.strict, false);

  const run = runCli([], env);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Result: no blocking finding\./);
});

test('PUBLIC_URL must be a present, plain HTTPS origin', () => {
  for (const value of ['', 'http://console.example.invalid', 'https://console.example.invalid/app',
    'https://console.example.invalid/?next=1', 'not a url']) {
    const result = checkPrivacy({ env: conservativeEnv(approvedConfig(), { PUBLIC_URL: value }), config: approvedConfig() });
    assert.equal(check(result, 'public_url').status, 'fail', `PUBLIC_URL=${value}`);
    assert.equal(result.ok, false);
  }
  const trailing = checkPrivacy({ env: conservativeEnv(approvedConfig(), { PUBLIC_URL: 'https://console.example.invalid/' }), config: approvedConfig() });
  assert.equal(check(trailing, 'public_url').status, 'pass');
});

test('the environment check warns when NODE_ENV is missing and fails otherwise', () => {
  const config = approvedConfig();
  const missing = conservativeEnv(config);
  delete missing.NODE_ENV;
  const warned = checkPrivacy({ env: missing, config });
  assert.equal(check(warned, 'environment').status, 'warn');
  assert.equal(warned.ok, true);

  const development = checkPrivacy({ env: conservativeEnv(config, { NODE_ENV: 'development' }), config });
  assert.equal(check(development, 'environment').status, 'fail');

  // The server compares NODE_ENV verbatim (`=== 'production'`): a different
  // case or surrounding whitespace must not pass as production here either.
  for (const value of ['PRODUCTION', 'Production', 'production ', ' production']) {
    const result = checkPrivacy({ env: conservativeEnv(config, { NODE_ENV: value }), config });
    assert.equal(check(result, 'environment').status, 'fail', `NODE_ENV=${JSON.stringify(value)}`);
    assert.equal(result.ok, false);
    assert.equal(runCli([], conservativeEnv(config, { NODE_ENV: value })).status, 1);
  }

  const demo = checkPrivacy({ env: conservativeEnv(config, { APP_ENV: 'demo' }), config });
  assert.equal(check(demo, 'environment').status, 'fail');
  assert.equal(demo.ok, false);
});

test('a wildcard bind fails without trusted proxies and passes with them', () => {
  const config = approvedConfig();
  for (const host of ['0.0.0.0', '::']) {
    const result = checkPrivacy({ env: conservativeEnv(config, { HOST: host }), config });
    assert.equal(check(result, 'bind').status, 'fail', `HOST=${host}`);
  }
  const trusted = checkPrivacy({
    env: conservativeEnv(config, { HOST: '0.0.0.0', TRUSTED_PROXY_IPS: '127.0.0.1' }), config,
  });
  assert.equal(check(trusted, 'bind').status, 'pass');
  for (const host of ['127.0.0.1', '::1', 'localhost']) {
    assert.equal(check(checkPrivacy({ env: conservativeEnv(config, { HOST: host }), config }), 'bind').status, 'pass');
  }
});

test('a configured authentication bypass fails even with the opt-in', () => {
  const config = approvedConfig();
  for (const env of [{ AUTH_BYPASS_USER: 'synthetic-owner' }, { AUTH_BYPASS_USER: 'synthetic-owner', ALLOW_AUTH_BYPASS: '1' }]) {
    const result = checkPrivacy({ env: conservativeEnv(config, env), config });
    assert.equal(check(result, 'auth_bypass').status, 'fail');
    assert.equal(result.ok, false);
  }
  const optInOnly = checkPrivacy({ env: conservativeEnv(config, { ALLOW_AUTH_BYPASS: '1' }), config });
  assert.equal(check(optInOnly, 'auth_bypass').status, 'warn');
});

test('open invitations warn, the legacy access-request flag warns as forbidden and inert, closed flags pass', () => {
  const config = approvedConfig();
  const open = checkPrivacy({
    env: conservativeEnv(config, { INVITATIONS_OPEN: '1' }), config,
  });
  const openEntry = check(open, 'onboarding_flags');
  assert.equal(openEntry.status, 'warn');
  assert.match(openEntry.message, /INVITATIONS_OPEN/);
  assert.equal(open.ok, true);
  const legacy = checkPrivacy({
    env: conservativeEnv(config, { INVITATIONS_OPEN: '0', ACCESS_REQUESTS_OPEN: '1' }), config,
  });
  const legacyEntry = check(legacy, 'onboarding_flags');
  assert.equal(legacyEntry.status, 'warn');
  assert.match(legacyEntry.message, /ACCESS_REQUESTS_OPEN is a forbidden legacy flag/);
  assert.match(legacyEntry.message, /no effect/);
  assert.equal(legacy.ok, true);
  const closed = checkPrivacy({ env: conservativeEnv(config, { INVITATIONS_OPEN: '0', ACCESS_REQUESTS_OPEN: '0' }), config });
  const closedEntry = check(closed, 'onboarding_flags');
  assert.equal(closedEntry.status, 'pass');
  assert.match(closedEntry.message, /disabled in code/);
});

test('onboarding flags accept the same truthy set as the server', () => {
  const config = approvedConfig();
  // `invitationsOpen()` accepts `true` case-insensitively after trimming; the
  // legacy `ACCESS_REQUESTS_OPEN` is inert but a truthy value is still reported
  // as a warning so it cannot be left set unnoticed.
  for (const env of [
    { INVITATIONS_OPEN: 'true' },
    { INVITATIONS_OPEN: 'TRUE' },
    { INVITATIONS_OPEN: ' true ' },
    { ACCESS_REQUESTS_OPEN: '1' },
    { ACCESS_REQUESTS_OPEN: 'TRUE' },
    { ACCESS_REQUESTS_OPEN: 'true' },
  ]) {
    const result = checkPrivacy({ env: conservativeEnv(config, env), config });
    const entry = check(result, 'onboarding_flags');
    assert.equal(entry.status, 'warn', JSON.stringify(env));
    assert.ok(entry.message.includes(Object.keys(env)[0]));
    assert.equal(result.ok, true);
  }
  // Values the server treats as closed stay a pass.
  for (const value of ['0', 'false', '', 'yes', 'on']) {
    const result = checkPrivacy({ env: conservativeEnv(config, { INVITATIONS_OPEN: value, ACCESS_REQUESTS_OPEN: value }), config });
    assert.equal(check(result, 'onboarding_flags').status, 'pass', JSON.stringify(value));
  }
});

test('the notice check fails for example, pending, incomplete and missing-HTTP notices', () => {
  const example = checkPrivacy({ env: conservativeEnv(), config: { ...approvedConfig(), notice: { ...approvedConfig().notice, state: 'example' } } });
  assert.equal(check(example, 'notice').status, 'fail');

  const pending = checkPrivacy({ env: conservativeEnv(), config: { ...approvedConfig(), notice: { ...approvedConfig().notice, state: 'pending-legal-review' } } });
  assert.equal(check(pending, 'notice').status, 'fail');

  const incomplete = approvedConfig();
  delete incomplete.operator;
  const missingFields = checkPrivacy({ env: conservativeEnv(), config: incomplete });
  assert.equal(check(missingFields, 'notice').status, 'fail');

  for (const url of [undefined, 'http://console.example.invalid/privacy', '']) {
    const env = conservativeEnv();
    if (url === undefined) delete env.PRIVACY_NOTICE_URL;
    else env.PRIVACY_NOTICE_URL = url;
    const result = checkPrivacy({ env, config: approvedConfig() });
    assert.equal(check(result, 'notice').status, 'fail', `notice URL ${String(url)}`);
  }

  const noConfig = checkPrivacy({ env: conservativeEnv(), config: null });
  assert.equal(check(noConfig, 'notice').status, 'fail');
});

test('a configured notice file inside the repository fails, an external one passes', () => {
  const config = approvedConfig();
  const insideEnv = conservativeEnv(config, { PRIVACY_CONFIG_FILE: `${REPOSITORY_ROOT}/config/privacy.json` });
  delete insideEnv.PRIVACY_CONFIG_JSON;
  const inside = checkPrivacy({ env: insideEnv, config });
  assert.equal(check(inside, 'notice_config_location').status, 'fail');
  assert.equal(inside.ok, false);

  const outsideEnv = conservativeEnv(config, { PRIVACY_CONFIG_FILE: '/etc/siteassistant/privacy.json' });
  delete outsideEnv.PRIVACY_CONFIG_JSON;
  const outside = checkPrivacy({ env: outsideEnv, config });
  assert.equal(check(outside, 'notice_config_location').status, 'pass');
});

test('a tracked default notice file fails the location check', () => {
  const config = approvedConfig();
  const env = conservativeEnv(config);
  delete env.PRIVACY_CONFIG_JSON;
  const result = checkPrivacy({ env, config, tracked: { 'config/privacy.json': true } });
  assert.equal(check(result, 'notice_config_location').status, 'fail');
  assert.match(check(result, 'notice_config_location').message, /config\/privacy\.json/);
  assert.equal(result.ok, false);

  const untracked = checkPrivacy({ env, config, tracked: {} });
  assert.equal(check(untracked, 'notice_config_location').status, 'pass');
});

test('retention must list every required category; periods are not judged', () => {
  const incomplete = approvedConfig();
  delete incomplete.retention.backups;
  delete incomplete.retention.authEvents;
  const result = checkPrivacy({ env: conservativeEnv(approvedConfig()), config: incomplete });
  const entry = check(result, 'retention_categories');
  assert.equal(entry.status, 'fail');
  assert.match(entry.message, /backups/);
  assert.match(entry.message, /authEvents/);
  assert.equal(result.ok, false);

  const unjudged = approvedConfig();
  unjudged.retention.backups.period = 'not a duration';
  assert.equal(check(checkPrivacy({ env: conservativeEnv(approvedConfig()), config: unjudged }), 'retention_categories').status, 'pass');

  const absent = checkPrivacy({ env: conservativeEnv(approvedConfig()), config: null });
  assert.equal(check(absent, 'retention_categories').status, 'fail');
});

test('an AI key without an AI service row fails, and disclosed integrations pass', () => {
  const config = approvedConfig();
  const ai = checkPrivacy({ env: conservativeEnv(config, { ASSISTANT_API_KEY: 'synthetic-canary-value' }), config });
  assert.equal(check(ai, 'integrations_disclosed').status, 'fail');
  assert.match(check(ai, 'integrations_disclosed').message, /AI inference/);
  assert.equal(ai.ok, false);

  const disclosed = approvedConfig();
  disclosed.services = [
    { name: 'Example Inference Co', purpose: 'AI assistant when enabled', role: 'Processor', location: 'Declared EEA region', transfer: 'None declared' },
    { name: 'Nominatim / OpenStreetMap', purpose: 'Address search', role: 'Recipient', location: 'Global', transfer: 'None declared' },
  ];
  const passing = checkPrivacy({ env: conservativeEnv(disclosed, { ASSISTANT_API_KEY: 'synthetic-canary-value' }), config: disclosed });
  assert.equal(check(passing, 'integrations_disclosed').status, 'pass');
});

test('address search is not configured by default, even with a Google key', () => {
  // `server/geocode.mjs` is off by default: an unset provider performs zero
  // outbound lookups, and API key presence is not authorization. An
  // undisclosed geocoder is therefore not a residual with only the data_map
  // warning left.
  const undisclosed = approvedConfig();
  undisclosed.services = [];
  for (const overrides of [
    {},
    { GOOGLE_MAPS_API_KEY: 'synthetic-key' },
    { NOMINATIM_URL: 'https://geocode.example.invalid' },
    { GOOGLE_MAPS_API_KEY: 'synthetic-key', NOMINATIM_URL: 'https://geocode.example.invalid' },
  ]) {
    const env = conservativeEnv(undisclosed, overrides);
    const result = checkPrivacy({ env, config: undisclosed });
    const entry = check(result, 'integrations_disclosed');
    assert.equal(entry.status, 'pass', JSON.stringify({ overrides, message: entry.message }));
    assert.equal(result.summary.warn, 1, 'only the data_map residual remains');
    assert.equal(result.ok, true);
  }

  const env = conservativeEnv(undisclosed);
  assert.equal(env.GOOGLE_MAPS_API_KEY, undefined);
  assert.equal(env.NOMINATIM_URL, undefined);
  assert.equal(runCli([], env).status, 0);
  const strict = checkPrivacy({ env, config: undisclosed, strict: true });
  assert.equal(strict.ok, false);
  const run = runCli(['--strict'], env);
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stdout, /blocked by warnings under --strict/);
});

test('GEOCODE_PROVIDER=off removes address search from the configured integrations', () => {
  // With the explicit opt-out the server performs zero outbound lookups, so an
  // undisclosed geocoder is not a residual: the check passes with only the
  // data_map warning left.
  const undisclosed = approvedConfig();
  undisclosed.services = [];
  for (const provider of ['off', ' OFF ', 'Off']) {
    const env = conservativeEnv(undisclosed, { GEOCODE_PROVIDER: provider });
    const result = checkPrivacy({ env, config: undisclosed });
    const entry = check(result, 'integrations_disclosed');
    assert.equal(entry.status, 'pass', JSON.stringify({ provider, message: entry.message }));
    assert.equal(result.summary.warn, 1, 'only the data_map residual remains');
    assert.equal(result.ok, true);
  }
  // `off` wins even when a Google key is present.
  const withKey = conservativeEnv(undisclosed, { GEOCODE_PROVIDER: 'off', GOOGLE_MAPS_API_KEY: 'synthetic-key' });
  assert.equal(check(checkPrivacy({ env: withKey, config: undisclosed }), 'integrations_disclosed').status, 'pass');
});

test('an unknown GEOCODE_PROVIDER fails closed: address search is not configured', () => {
  const undisclosed = approvedConfig();
  undisclosed.services = [];
  const env = conservativeEnv(undisclosed, { GEOCODE_PROVIDER: 'opencage' });
  const result = checkPrivacy({ env, config: undisclosed });
  assert.equal(check(result, 'integrations_disclosed').status, 'pass');
  assert.equal(result.summary.warn, 1);
});

test('address search is configured only when an explicit provider resolves active', () => {
  const undisclosed = approvedConfig();
  undisclosed.services = [];
  for (const overrides of [
    { GEOCODE_PROVIDER: 'nominatim' },
    { GEOCODE_PROVIDER: ' NOMINATIM ' },
    { GEOCODE_PROVIDER: 'nominatim', GOOGLE_MAPS_API_KEY: 'synthetic-key' },
    { GEOCODE_PROVIDER: 'google', GOOGLE_MAPS_API_KEY: 'synthetic-key' },
    { GEOCODE_PROVIDER: ' GOOGLE ', GOOGLE_MAPS_API_KEY: 'synthetic-key' },
  ]) {
    const env = conservativeEnv(undisclosed, overrides);
    const result = checkPrivacy({ env, config: undisclosed });
    const entry = check(result, 'integrations_disclosed');
    assert.equal(entry.status, 'warn', JSON.stringify(overrides));
    assert.match(entry.message, /address search/);
  }
  // Explicit google without a key fails closed as `off`, never falling back.
  const withoutKey = conservativeEnv(undisclosed, { GEOCODE_PROVIDER: 'google' });
  assert.equal(check(checkPrivacy({ env: withoutKey, config: undisclosed }), 'integrations_disclosed').status, 'pass');
  const disclosed = checkPrivacy({ env: conservativeEnv(approvedConfig()), config: approvedConfig() });
  assert.equal(check(disclosed, 'integrations_disclosed').status, 'pass');
});

test('undisclosed mail, storage and geocoder integrations warn but do not fail', () => {
  const undisclosed = approvedConfig();
  undisclosed.services = [];
  const env = conservativeEnv(undisclosed, {
    SMTP_HOST: 'smtp.example.invalid',
    S3_ENDPOINT: 'https://storage.example.invalid',
    S3_BUCKET: 'synthetic-bucket',
    GEOCODE_PROVIDER: 'google',
    GOOGLE_MAPS_API_KEY: 'synthetic-canary-value',
    NOMINATIM_URL: 'https://geocode.example.invalid',
  });
  const result = checkPrivacy({ env, config: undisclosed });
  const entry = check(result, 'integrations_disclosed');
  assert.equal(entry.status, 'warn');
  assert.match(entry.message, /transactional email/);
  assert.match(entry.message, /object storage/);
  assert.match(entry.message, /address search/);
  assert.equal(result.ok, true);

  const disclosed = approvedConfig();
  disclosed.services = [
    { name: 'Example SMTP relay', purpose: 'Transactional email', role: 'Processor', location: 'EEA', transfer: 'None declared' },
    { name: 'Example object storage', purpose: 'Attachment bucket', role: 'Processor', location: 'EEA', transfer: 'None declared' },
    { name: 'Nominatim / OpenStreetMap', purpose: 'Address search', role: 'Recipient', location: 'Global', transfer: 'None declared' },
  ];
  assert.equal(check(checkPrivacy({ env, config: disclosed }), 'integrations_disclosed').status, 'pass');
});

test('operator attestations warn by default and block under --strict', () => {
  const config = approvedConfig();
  const env = conservativeEnv(config);
  delete env.PRIVACY_BACKUP_ATTESTED;
  delete env.PRIVACY_RETENTION_SCHEDULED;

  const lenient = checkPrivacy({ env, config });
  assert.equal(check(lenient, 'backup_retention').status, 'warn');
  assert.equal(lenient.summary.fail, 0);
  assert.equal(lenient.ok, true);
  assert.equal(runCli([], env).status, 0);

  const strict = checkPrivacy({ env, config, strict: true });
  assert.equal(strict.ok, false);
  const run = runCli(['--strict'], env);
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stdout, /blocked by warnings under --strict/);
});

test('the preflight never echoes a configured secret', () => {
  const canary = `canary-${'synthetic-secret-value'}`;
  const config = approvedConfig();
  const env = conservativeEnv(config, {
    ASSISTANT_API_KEY: canary,
    SMTP_HOST: 'smtp.example.invalid',
    MAIL_API_TOKEN: canary,
    S3_SECRET_KEY: canary,
  });
  const result = checkPrivacy({ env, config });
  assert.ok(!JSON.stringify(result).includes(canary), 'the pure result must not contain the value');

  const json = runCli(['--json'], env);
  assert.equal(json.status, 1);
  assert.ok(!json.stdout.includes(canary), 'the JSON output must not contain the value');
  assert.ok(!json.stderr.includes(canary), 'stderr must not contain the value');

  const markdown = runCli([], env);
  assert.ok(!markdown.stdout.includes(canary), 'the report must not contain the value');
});

test('--json prints one stable, parseable document', () => {
  const env = conservativeEnv();
  const first = runCli(['--json'], env);
  const second = runCli(['--json'], env);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, second.stdout);
  assert.ok(!/\n\[PASS\]/.test(first.stdout), 'no human report in JSON mode');
  const parsed = JSON.parse(first.stdout);
  assert.deepEqual(Object.keys(parsed), ['ok', 'strict', 'checks', 'summary']);
  assert.deepEqual(parsed.checks.map(entry => entry.id), CHECK_IDS);
  for (const entry of parsed.checks) {
    assert.deepEqual(Object.keys(entry), ['id', 'status', 'message']);
    assert.ok(['pass', 'warn', 'fail'].includes(entry.status));
    assert.equal(typeof entry.message, 'string');
    assert.ok(entry.message.length > 0);
  }
  assert.deepEqual(parsed.summary, { pass: CHECK_IDS.length - 1, warn: 1, fail: 0 });
});

test('unknown arguments are a usage error, not a finding', () => {
  const run = runCli(['--unknown'], conservativeEnv());
  assert.equal(run.status, 2);
  assert.match(run.stderr, /Unknown argument/);
  assert.equal(run.stdout, '');
});
