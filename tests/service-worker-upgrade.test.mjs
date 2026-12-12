// The service worker must move forward whenever the shell changes, so that
// returning visitors replace the cached shell instead of running a mix of old
// and new assets. This suite exercises the real worker source in a vm with a
// mocked Cache API: it proves an installation on top of the shipped v15-109
// shell deletes the old caches and serves the v15-110 shell.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const readSw = () => readFile(new URL('../app/sw.js', import.meta.url), 'utf8');

// Replace the two static imports with inert stubs for the sandbox: createApi is
// unused by the shell logic and getMirror is only consulted for API runtime
// behaviour, which these tests do not exercise.
function sandboxSource(source) {
  return source
    .replace("import { createApi } from './api.mjs';", 'const createApi = () => ({});')
    .replace("import { getMirror, replayOps, SYNC_TAG } from './offline.mjs';", "const getMirror = async () => null; const replayOps = async () => {}; const SYNC_TAG = '';");
}

function fakeCaches(prefilled = {}) {
  const store = new Map();
  for (const [name, entries] of Object.entries(prefilled)) store.set(name, new Map(entries));
  return {
    async open(name) {
      if (!store.has(name)) store.set(name, new Map());
      const entries = store.get(name);
      return {
        async addAll(urls) {
          for (const url of urls) entries.set(url, { body: `shell:${new URL(url).pathname}` });
        },
        async keys() {
          return [...entries.keys()].map(url => ({ url }));
        },
        async match(request) {
          const key = typeof request === 'string' ? request : request.url;
          const hit = entries.get(key);
          return hit ? { body: hit.body, ok: true, status: 200, headers: new Map([['content-type', 'text/html']]) } : undefined;
        },
        async put(request, response) {
          const key = typeof request === 'string' ? request : request.url;
          entries.set(key, { body: (await response?.text?.()) ?? '' });
        },
        async delete(request) {
          const key = typeof request === 'string' ? request : request.url;
          return entries.delete(key);
        },
      };
    },
    async keys() {
      return [...store.keys()];
    },
    async delete(name) {
      return store.delete(name);
    },
    store,
  };
}

async function runWorker({ prefilled } = {}) {
  const source = sandboxSource(await readSw());
  const caches = fakeCaches(prefilled);
  const listeners = new Map();
  const self = {
    registration: { scope: 'https://example.invalid/' },
    location: { origin: 'https://example.invalid' },
    addEventListener: (type, listener) => listeners.set(type, listener),
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [] },
  };
  const context = createContext({
    self,
    caches,
    URL,
    fetch: async () => ({ ok: true, status: 200, text: async () => 'network', headers: new Map() }),
    console,
  });
  runInContext(source, context);
  const fire = async type => {
    let pending;
    const event = { waitUntil(promise) { pending = promise; } };
    listeners.get(type)(event);
    return pending;
  };
  return { caches, fire, listeners };
}

test('worker source ships a version newer than v15-109 and never reintroduces v15-102', async () => {
  const source = await readSw();
  const version = /const VERSION = 'siteassistant-v15-(\d+)';/.exec(source)?.[1];
  assert.ok(version, 'VERSION constant found');
  assert.ok(Number(version) > 109, `v15-${version} must be newer than v15-109`);
  assert.ok(!source.includes('v15-102'), 'source must not reintroduce v15-102');
});

test('installing on top of the v15-109 shell precaches the new shell and activate deletes the old caches', async () => {
  const scope = 'https://example.invalid/';
  const prefilled = {
    'siteassistant-v15-109-shell': [[`${scope}index.html`, { body: 'shell:/index.html' }]],
    'siteassistant-v15-109-data-scope': [[`${scope}api/tasks`, { body: '{}' }]],
    'someone-elses-cache': [[`${scope}keep.txt`, { body: 'keep' }]],
  };
  const { caches, fire } = await runWorker({ prefilled });
  await fire('install');
  const afterInstall = await caches.keys();
  const fresh = afterInstall.find(name => /^siteassistant-v15-1[1-9]\d-shell$/.test(name) && !name.includes('109'));
  assert.ok(fresh, `a newer shell cache is precached (got: ${afterInstall.join(', ')})`);
  await fire('activate');
  const afterActivate = await caches.keys();
  assert.ok(!afterActivate.includes('siteassistant-v15-109-shell'), 'v15-109 shell deleted on upgrade');
  assert.ok(!afterActivate.includes('siteassistant-v15-109-data-scope'), 'v15-109 data cache deleted on upgrade');
  assert.ok(afterActivate.includes('someone-elses-cache'), 'unrelated caches are preserved');
  const shell = await caches.open(fresh);
  const index = await shell.match(`${scope}index.html`);
  assert.equal(index.body, 'shell:/index.html', 'index.html is served from the upgraded shell cache');
});

test('a navigate request is answered with the upgraded shell, not the v15-109 one', async () => {
  const { caches, fire, listeners } = await runWorker();
  await fire('install');
  const freshName = (await caches.keys()).find(name => /^siteassistant-v15-1[1-9]\d-shell$/.test(name));
  assert.ok(freshName, 'upgraded shell cache exists');
  let served;
  listeners.get('fetch')({
    request: { method: 'GET', url: 'https://example.invalid/', mode: 'navigate', cache: 'default', headers: new Map() },
    waitUntil() {},
    respondWith(promise) { served = promise; },
  });
  const response = await served;
  assert.equal(response.body, 'shell:/index.html', 'the navigate fallback serves the precached shell');
});
