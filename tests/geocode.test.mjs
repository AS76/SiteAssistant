import test from 'node:test';
import assert from 'node:assert/strict';
import { searchPlaces, resetGeocodeState, resolveGeocodeProvider } from '../server/geocode.mjs';

const answer = (rows = [{ display_name: 'Via Roma 1, Reggio Emilia', lat: '44.7', lon: '10.6' }]) => async () => ({
  ok: true,
  status: 200,
  async json() { return rows; },
});

function clock(start = 0) {
  let value = start;
  return { now: () => value, advance: ms => { value += ms; } };
}

test.beforeEach(() => resetGeocodeState());

test('a query shorter than three characters never reaches the network', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error('should not be called'); };
  assert.deepEqual(await searchPlaces('ab', { fetchImpl, provider: 'nominatim' }), []);
  assert.equal(calls, 0);
});

test('the default user agent identifies the application without personal data', async () => {
  let seen;
  const fetchImpl = async (url, options) => { seen = options.headers['User-Agent']; return answer()(); };
  await searchPlaces('Via Roma', { fetchImpl, provider: 'nominatim' });
  assert.match(seen, /^SiteAssistant\//);
  assert.match(seen, /github\.com\/AS76\/SiteAssistant/);
  assert.doesNotMatch(seen, /@/, 'this file is published: no contact address in the fallback');
});

test('a deployment can set the identifying user agent with a contact', async () => {
  const previous = process.env.GEOCODE_USER_AGENT;
  process.env.GEOCODE_USER_AGENT = 'SiteAssistant/0.1 (+https://demo.example.invalid; demo@example.invalid)';
  try {
    const module = await import(`../server/geocode.mjs?ua=${Date.now()}`);
    let seen;
    const fetchImpl = async (url, options) => { seen = options.headers['User-Agent']; return answer()(); };
    await module.searchPlaces('Via Roma', { fetchImpl, provider: 'nominatim' });
    assert.match(seen, /demo@example\.invalid/);
  } finally {
    if (previous === undefined) delete process.env.GEOCODE_USER_AGENT;
    else process.env.GEOCODE_USER_AGENT = previous;
  }
});

test('two searches are spaced by at least one second', async () => {
  const c = clock(10_000);
  const waits = [];
  const sleep = async ms => { waits.push(ms); c.advance(ms); };
  const fetchImpl = answer();
  await searchPlaces('prima via', { fetchImpl, provider: 'nominatim', now: c.now, sleep });
  await searchPlaces('seconda via', { fetchImpl, provider: 'nominatim', now: c.now, sleep });
  assert.equal(waits.length, 1);
  assert.ok(waits[0] > 0 && waits[0] <= 1000, `attesa inattesa: ${waits[0]}`);
});

test('concurrent searches are serialised, not fired together', async () => {
  const c = clock(0);
  const startedAt = [];
  const sleep = async ms => c.advance(ms);
  const fetchImpl = async () => { startedAt.push(c.now()); return answer()(); };
  await Promise.all([
    searchPlaces('uno indirizzo', { fetchImpl, provider: 'nominatim', now: c.now, sleep }),
    searchPlaces('due indirizzo', { fetchImpl, provider: 'nominatim', now: c.now, sleep }),
  ]);
  assert.equal(startedAt.length, 2);
  assert.ok(startedAt[1] - startedAt[0] >= 1000, `chiamate ravvicinate: ${startedAt.join(', ')}`);
});

test('identical searches in flight share one request', async () => {
  const c = clock(0);
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return answer()(); };
  const results = await Promise.all(Array.from({ length: 5 }, () =>
    searchPlaces('Via Garibaldi', { fetchImpl, provider: 'nominatim', now: c.now, sleep: async ms => c.advance(ms) })));
  assert.equal(calls, 1);
  results.forEach(rows => assert.equal(rows.length, 1));
});

test('a repeated query is served from cache', async () => {
  const c = clock(0);
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return answer()(); };
  const first = await searchPlaces('Via Emilia', { fetchImpl, provider: 'nominatim', now: c.now });
  const second = await searchPlaces('via emilia', { fetchImpl, provider: 'nominatim', now: c.now });
  assert.equal(calls, 1);
  assert.deepEqual(first, second);
});

test('an empty answer is cached only briefly', async () => {
  const c = clock(0);
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return answer([])(); };
  await searchPlaces('indirizzo inesistente', { fetchImpl, provider: 'nominatim', now: c.now });
  c.advance(2 * 60 * 1000);
  await searchPlaces('indirizzo inesistente', { fetchImpl, provider: 'nominatim', now: c.now });
  assert.equal(calls, 2);
});

test('a 429 response pauses the provider instead of retrying', async () => {
  const c = clock(0);
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: false, status: 429, async json() { return {}; } }; };
  assert.deepEqual(await searchPlaces('via bloccata', { fetchImpl, provider: 'nominatim', now: c.now }), []);
  assert.deepEqual(await searchPlaces('altra via', { fetchImpl, provider: 'nominatim', now: c.now, sleep: async () => {} }), []);
  assert.equal(calls, 1);
});

test('an upstream request carries a deadline so a stall cannot hold the gate', async () => {
  let signal;
  const fetchImpl = async (url, options) => { signal = options.signal; return answer()(); };
  await searchPlaces('Via Milano', { fetchImpl, provider: 'nominatim' });
  assert.ok(signal instanceof AbortSignal, 'the request must carry an abort signal');
  assert.equal(signal.aborted, false);
});

test('the provider can be pointed at a self-hosted instance', async () => {
  let seen;
  const fetchImpl = async url => { seen = url; return answer()(); };
  await searchPlaces('Via Verdi', { fetchImpl, provider: 'nominatim', baseUrl: 'https://geo.example.test' });
  assert.match(seen, /^https:\/\/geo\.example\.test\/search\?/);
});

test('over-long input is truncated before it leaves the server', async () => {
  let seen;
  const fetchImpl = async url => { seen = new URL(url).searchParams.get('q'); return answer()(); };
  await searchPlaces('x'.repeat(500), { fetchImpl, provider: 'nominatim' });
  assert.equal(seen.length, 160);
});

test('resolveGeocodeProvider maps the raw inputs without side effects', () => {
  assert.equal(resolveGeocodeProvider(undefined, undefined), 'off');
  assert.equal(resolveGeocodeProvider(undefined, 'synthetic-key'), 'off');
  assert.equal(resolveGeocodeProvider('', 'synthetic-key'), 'off');
  assert.equal(resolveGeocodeProvider('   ', 'synthetic-key'), 'off');
  assert.equal(resolveGeocodeProvider(' off ', 'synthetic-key'), 'off');
  assert.equal(resolveGeocodeProvider('OFF', 'synthetic-key'), 'off');
  assert.equal(resolveGeocodeProvider(' NOMINATIM ', 'synthetic-key'), 'nominatim');
  assert.equal(resolveGeocodeProvider('google', undefined), 'off');
  assert.equal(resolveGeocodeProvider('google', ''), 'off');
  assert.equal(resolveGeocodeProvider('google', 'synthetic-key'), 'google');
  assert.equal(resolveGeocodeProvider('anything', 'synthetic-key'), 'off');
});

test('the default is off even with a Google key: empty results and zero fetch', async () => {
  const provider = process.env.GEOCODE_PROVIDER;
  const key = process.env.GOOGLE_MAPS_API_KEY;
  delete process.env.GEOCODE_PROVIDER;
  delete process.env.GOOGLE_MAPS_API_KEY;
  try {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; throw new Error('default off must not fetch'); };
    assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl }), []);
    assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl, apiKey: 'synthetic-key' }), []);
    process.env.GOOGLE_MAPS_API_KEY = 'synthetic-key';
    assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl }), []);
    assert.equal(calls, 0);
  } finally {
    if (provider === undefined) delete process.env.GEOCODE_PROVIDER;
    else process.env.GEOCODE_PROVIDER = provider;
    if (key === undefined) delete process.env.GOOGLE_MAPS_API_KEY;
    else process.env.GOOGLE_MAPS_API_KEY = key;
  }
});

test('explicit nominatim and google with a key are each active when configured', async () => {
  const provider = process.env.GEOCODE_PROVIDER;
  const key = process.env.GOOGLE_MAPS_API_KEY;
  try {
    delete process.env.GEOCODE_PROVIDER;
    delete process.env.GOOGLE_MAPS_API_KEY;
    let seen;
    const fetchImpl = async url => { seen = url; return answer()(); };
    await searchPlaces('Via Roma', { fetchImpl, provider: 'nominatim' });
    assert.match(seen, /nominatim\.openstreetmap\.org/);
    process.env.GEOCODE_PROVIDER = 'nominatim';
    await searchPlaces('Via Milano', { fetchImpl });
    assert.match(seen, /nominatim\.openstreetmap\.org/);

    delete process.env.GEOCODE_PROVIDER;
    await searchPlaces('Via Torino', { fetchImpl, provider: 'google', apiKey: 'synthetic-key' });
    assert.match(seen, /^https:\/\/maps\.googleapis\.com\//);
    process.env.GEOCODE_PROVIDER = 'google';
    process.env.GOOGLE_MAPS_API_KEY = 'synthetic-key';
    await searchPlaces('Via Napoli', { fetchImpl });
    assert.match(seen, /^https:\/\/maps\.googleapis\.com\//);
  } finally {
    if (provider === undefined) delete process.env.GEOCODE_PROVIDER;
    else process.env.GEOCODE_PROVIDER = provider;
    if (key === undefined) delete process.env.GOOGLE_MAPS_API_KEY;
    else process.env.GOOGLE_MAPS_API_KEY = key;
  }
});

test('explicit google without a key fails closed as off, never falling back to Nominatim', async () => {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  const provider = process.env.GEOCODE_PROVIDER;
  delete process.env.GOOGLE_MAPS_API_KEY;
  delete process.env.GEOCODE_PROVIDER;
  try {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; throw new Error('google without key must not fetch'); };
    assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl, provider: 'google' }), []);
    process.env.GEOCODE_PROVIDER = 'google';
    assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl }), []);
    assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl, provider: 'google', apiKey: '   ' }), []);
    assert.equal(calls, 0);
  } finally {
    if (key === undefined) delete process.env.GOOGLE_MAPS_API_KEY;
    else process.env.GOOGLE_MAPS_API_KEY = key;
    if (provider === undefined) delete process.env.GEOCODE_PROVIDER;
    else process.env.GEOCODE_PROVIDER = provider;
  }
});

test('GEOCODE_PROVIDER=off answers empty with zero outbound requests and no cache write', async () => {
  const provider = process.env.GEOCODE_PROVIDER;
  process.env.GEOCODE_PROVIDER = 'off';
  try {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; throw new Error('off must not fetch'); };
    assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl }), []);
    assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl }), []);
    assert.equal(calls, 0);
  } finally {
    if (provider === undefined) delete process.env.GEOCODE_PROVIDER;
    else process.env.GEOCODE_PROVIDER = provider;
  }
});

test('off answers immediately: no gate, no sleep, no inflight entry', async () => {
  const provider = process.env.GEOCODE_PROVIDER;
  process.env.GEOCODE_PROVIDER = 'off';
  try {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; throw new Error('off must not fetch'); };
    const sleep = async () => { throw new Error('off must not wait on the gate'); };
    const results = await Promise.all([
      searchPlaces('Via Roma', { fetchImpl, sleep }),
      searchPlaces('Via Roma', { fetchImpl, sleep }),
    ]);
    assert.deepEqual(results, [[], []]);
    assert.equal(calls, 0);
  } finally {
    if (provider === undefined) delete process.env.GEOCODE_PROVIDER;
    else process.env.GEOCODE_PROVIDER = provider;
  }
});

test('the provider option off disables only that call', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return answer()(); };
  assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl, provider: 'off' }), []);
  assert.equal(calls, 0);
  await searchPlaces('Via Roma', { fetchImpl, provider: 'nominatim' });
  assert.equal(calls, 1);
});

test('provider values are trimmed and case-insensitive', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return answer()(); };
  await searchPlaces('Via Roma', { fetchImpl, provider: ' NOMINATIM ' });
  assert.equal(calls, 1);
  assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl, provider: ' OFF ' }), []);
  assert.equal(calls, 1);
});

test('an unknown non-empty provider fails closed as off, never a fall-through', async () => {
  const provider = process.env.GEOCODE_PROVIDER;
  try {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return answer()(); };
    process.env.GEOCODE_PROVIDER = 'opencage';
    assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl }), []);
    assert.deepEqual(await searchPlaces('Via Roma', { fetchImpl, provider: 'bing' }), []);
    assert.equal(calls, 0);
  } finally {
    if (provider === undefined) delete process.env.GEOCODE_PROVIDER;
    else process.env.GEOCODE_PROVIDER = provider;
  }
});
