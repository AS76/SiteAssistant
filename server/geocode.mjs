// Address lookup for the site form.
//
// Nominatim's usage policy (https://operations.osmfoundation.org/policies/nominatim/)
// forbids autocomplete, allows at most one request per second per application and
// requires the application to identify itself. This module therefore:
//   - never runs per keystroke: the client sends one query per explicit search;
//   - serialises outbound calls so two users cannot exceed one request per second;
//   - sends an identifying User-Agent with a contact;
//   - caches answers, including empty ones, for a short window;
//   - backs off for a minute when the service answers 429/403 instead of retrying;
//   - never sends the browser's IP: the request always leaves from the server.
// A Google Geocoding key can replace the provider; NOMINATIM_URL allows a
// self-hosted instance, which is what the policy recommends for heavy use.
// Address search is off by default: every lookup answers empty with zero
// outbound requests and no cache or inflight side effects unless the operator
// explicitly selects a provider. A key alone is not authorization and never
// activates Google; explicit `google` without a key fails closed as `off`.
// There is no automatic fallback between providers, and an unknown non-empty
// provider value fails closed as `off` instead of falling through.
// When explicitly enabled, Nominatim receives the address query text and the
// server User-Agent; Google receives the address query and the API key.
// Neither receives the browser's IP, because requests leave from the server.
const DEFAULT_NOMINATIM = 'https://nominatim.openstreetmap.org';
// The fallback carries no personal contact: this file is published. Deployments set
// GEOCODE_USER_AGENT with a contact address, which the policy asks for.
const UA = process.env.GEOCODE_USER_AGENT || 'SiteAssistant/0.1 (+https://github.com/AS76/SiteAssistant)';
const MIN_QUERY = 3;
const MAX_QUERY = 160;
const CACHE_TTL = 10 * 60 * 1000;
const EMPTY_TTL = 60 * 1000;
const MIN_INTERVAL_MS = 1000;
const COOLDOWN_MS = 60 * 1000;
// A stalled response must not hold the one-second gate for everyone: the request
// is abandoned after this deadline and the caller gets an empty answer.
const REQUEST_TIMEOUT_MS = 8000;
const MAX_CACHE = 500;

const cache = new Map();
// One promise per key: callers asking for the same text while the first answer is
// still on its way wait for that answer instead of queueing a duplicate request
// behind the one-second gate.
const inflight = new Map();
let gate = Promise.resolve();
let lastCallAt = 0;
let cooldownUntil = 0;

const defaultSleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });

// Pure provider resolution. `requested` is the trimmed, case-insensitive
// provider name (`GEOCODE_PROVIDER` or the `provider` option); empty means
// unset. Returns:
//   'off'       the default when nothing is requested (even with a key), the
//               explicit opt-out, and the fail-closed answer for explicit
//               google without a key or any unknown non-empty value;
//   'nominatim' only when explicitly requested;
//   'google'    only when explicitly requested with a key present.
export function resolveGeocodeProvider(requested, apiKey) {
  const provider = typeof requested === 'string' ? requested.trim().toLowerCase() : '';
  if (!provider || provider === 'off') return 'off';
  if (provider === 'nominatim') return 'nominatim';
  if (provider === 'google') {
    const key = typeof apiKey === 'string' ? apiKey.trim() : apiKey;
    return key ? 'google' : 'off';
  }
  return 'off';
}

function providerFor(apiKey, explicit) {
  return resolveGeocodeProvider(explicit || process.env.GEOCODE_PROVIDER, apiKey);
}

function remember(key, value, ttl, at) {
  cache.set(key, { at, ttl, value });
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
}

export function resetGeocodeState() {
  cache.clear();
  inflight.clear();
  gate = Promise.resolve();
  lastCallAt = 0;
  cooldownUntil = 0;
}

// One call per second at most, shared by every caller in this process. The gate is
// advanced synchronously, so two requests arriving in the same tick queue behind
// each other instead of both attaching to the same resolved promise.
async function serialise(task, { now, sleep, minInterval }) {
  const previous = gate;
  let release;
  gate = new Promise(resolve => { release = resolve; });
  try {
    await previous;
    const wait = Math.max(0, lastCallAt + minInterval - now());
    if (wait > 0) await sleep(wait);
    lastCallAt = now();
    return await task();
  } finally {
    release();
  }
}

async function googleSearch(text, { fetchImpl, apiKey }) {
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(text)}&language=it&key=${apiKey}`;
  const response = await fetchImpl(url);
  const payload = await response.json();
  return payload.status === 'OK'
    ? payload.results.slice(0, 6).map(row => ({ label: row.formatted_address, lat: row.geometry.location.lat, lon: row.geometry.location.lng }))
    : [];
}

async function nominatimSearch(text, { fetchImpl, now, sleep, minInterval, baseUrl }) {
  if (cooldownUntil > now()) return [];
  return serialise(async () => {
    const url = `${baseUrl}/search?format=jsonv2&limit=6&addressdetails=0&accept-language=it&q=${encodeURIComponent(text)}`;
    try {
      const response = await fetchImpl(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status === 429 || response.status === 403) {
        cooldownUntil = now() + COOLDOWN_MS;
        return [];
      }
      if (!response.ok) return [];
      const payload = await response.json();
      return (Array.isArray(payload) ? payload : [])
        .map(row => ({ label: row.display_name, lat: Number(row.lat), lon: Number(row.lon) }))
        .filter(row => row.label && Number.isFinite(row.lat) && Number.isFinite(row.lon));
    } catch {
      return [];
    }
  }, { now, sleep, minInterval });
}

export async function searchPlaces(query, {
  fetchImpl = fetch,
  apiKey = process.env.GOOGLE_MAPS_API_KEY,
  provider,
  now = Date.now,
  sleep = defaultSleep,
  minInterval = MIN_INTERVAL_MS,
  baseUrl = process.env.NOMINATIM_URL || DEFAULT_NOMINATIM,
} = {}) {
  const text = String(query || '').trim().slice(0, MAX_QUERY);
  if (text.length < MIN_QUERY) return [];

  const active = providerFor(apiKey, provider);
  // `off` answers empty before the cache, the inflight map or any outbound
  // call: no side effects, no gate, no request.
  if (active === 'off') return [];
  const key = `${active}:${text.toLowerCase()}`;
  const cached = () => {
    const hit = cache.get(key);
    return hit && now() - hit.at < hit.ttl ? hit.value : undefined;
  };
  const hit = cached();
  if (hit !== undefined) return hit;
  const pending = inflight.get(key);
  if (pending) return pending;

  const task = (async () => {
    // Waiting for the gate can take a second: the answer may have arrived meanwhile.
    const later = cached();
    if (later !== undefined) return later;
    let value = [];
    try {
      value = active === 'google'
        ? await googleSearch(text, { fetchImpl, apiKey })
        : await nominatimSearch(text, { fetchImpl, now, sleep, minInterval, baseUrl });
    } catch {
      value = [];
    }
    // An empty answer is cached only briefly: a misspelling may be retried, but a
    // burst of identical failing queries must not reach the service again.
    remember(key, value, value.length ? CACHE_TTL : EMPTY_TTL, now());
    return value;
  })();
  inflight.set(key, task);
  try {
    return await task;
  } finally {
    if (inflight.get(key) === task) inflight.delete(key);
  }
}
