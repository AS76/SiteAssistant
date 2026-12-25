import { createApi } from './api.mjs';
import { getMirror, replayOps, SYNC_TAG } from './offline.mjs';

const VERSION = 'siteassistant-v15-154';
const SHELL = `${VERSION}-shell`;
const DATA = `${VERSION}-data-`;
const shellUrls = [
  './', './index.html', './styles.css', './fonts.css', './app.mjs', './api.mjs', './webauthn-client.mjs',
  './places-ui.mjs', './place-selector.mjs', './task-locations-ui.mjs', './attachment-evidence-ui.mjs', './assets-ui.mjs', './registry-ui.mjs', './areas-ui.mjs',
  './client-messages-ui.mjs', './client-messages-view.mjs',
  './progress-declarations-ui.mjs', './documents-ui.mjs', './correspondence-ui.mjs', './quality-ui.mjs', './quality-wir-ui.mjs', './quality-itp-ui.mjs', './punch-list-ui.mjs', './weekly-commitments-ui.mjs', './exceptions-ui.mjs', './status-glyphs.mjs',
  './domain.mjs', './navigation.mjs', './hse-permissions.mjs', './dashboard-layout.mjs', './certifications-expiring-ui.mjs', './i18n.mjs', './language.mjs', './offline.mjs', './storage-manifest.mjs', './manifest.webmanifest', './assets/logo.svg',
  './assets/fonts/SourceSans3-normal-300-700-37.woff2', './assets/fonts/SourceSans3-italic-400-30.woff2',
  './assets/fonts/SourceSerif4-normal-400-11.woff2', './assets/fonts/SourceSerif4-italic-400-5.woff2',
  './assets/fonts/plex-sans-400-latin.woff2', './assets/fonts/plex-sans-400-latin-ext.woff2',
  './assets/fonts/plex-sans-500-latin.woff2', './assets/fonts/plex-sans-500-latin-ext.woff2',
  './assets/fonts/plex-sans-600-latin.woff2', './assets/fonts/plex-sans-600-latin-ext.woff2',
  './assets/fonts/plex-sans-700-latin.woff2', './assets/fonts/plex-sans-700-latin-ext.woff2',
  './assets/fonts/plex-mono-400-latin.woff2', './assets/fonts/plex-mono-400-latin-ext.woff2',
  './assets/fonts/plex-mono-500-latin.woff2', './assets/fonts/plex-mono-500-latin-ext.woff2',
  './assets/fonts/plex-mono-600-latin.woff2', './assets/fonts/plex-mono-600-latin-ext.woff2',
].map(path => new URL(path, self.registration.scope).href);
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    await caches.open(SHELL).then(cache => cache.addAll(shellUrls));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('siteassistant-v') && !key.startsWith(VERSION)) await caches.delete(key);
    await self.clients.claim();
  })());
});
const notify = async message => {
  for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage(message);
};
const noticePending = active => {
  const notice = active?.privacyNotice;
  if (!notice) return true;
  if (notice.changeClass === 'new_consent') {
    return !(notice.consent?.valid === true && notice.consent?.state === 'granted');
  }
  return notice.requiresAck === true && notice.acknowledged !== true;
};
async function runtime(request, event) {
  const active = await getMirror('active');
  if (!active || active.session.password_change_required || noticePending(active)) return fetch(request);
  const url = new URL(request.url), base = new URL(active.baseUrl, self.registration.scope);
  const prefix = base.pathname.replace(/\/$/, '');
  if (url.origin !== base.origin || !new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/api/(sites|tasks|diary|wbs|attachments)(/[^/]+)?$`).test(url.pathname)) return fetch(request);
  if (url.searchParams.get('include') === 'assignment_history') return fetch(request);
  // Binary downloads and all auth endpoints are deliberately outside the data cache.
  if (/\/attachments\//.test(url.pathname)) return fetch(request);
  const cache = await caches.open(`${DATA}${encodeURIComponent(active.scope)}`);
  const cached = await cache.match(request);
  const update = fetch(request).then(async response => {
    // A revoked membership now answers 404 SITE_NOT_FOUND (F-22): it is a
    // denial like 401/403 and must evict the cached data just the same.
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      const code = await response.clone().json().then(body => body.code, () => undefined);
      if (response.status !== 404 || code === 'SITE_NOT_FOUND') {
        await cache.delete(request);
        await notify({ type: 'offline-access-denied', scope: active.scope, status: response.status, code });
      }
    } else if (response.ok && response.headers.get('content-type')?.includes('application/json') && (await getMirror('active'))?.scope === active.scope) {
      await cache.put(request, response.clone());
    }
    return response;
  });
  event.waitUntil(update.catch(() => {}));
  // Explicit refresh after replay must not return stale data or hide authorization errors.
  return cached && request.cache !== 'reload' ? cached : update;
}
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Server-rendered pages must reach the network: the activation route and the
  // privacy/Cookie notices and the descriptive Conditions page are answered by
  // the server, not by the cached shell.
  if (['/attiva', '/privacy', '/cookie-policy', '/condizioni']
    .some(path => url.pathname === path || url.pathname === `${path}/`)) return;
  if (shellUrls.includes(url.href) || (request.mode === 'navigate' && url.origin === self.location.origin && url.pathname.startsWith(new URL(self.registration.scope).pathname) && !url.pathname.includes('/api/'))) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL);
      // Precache requests have no Origin header, while module and font requests can include it.
      // The same-origin shell files are public and use the precached URL as their key.
      return await cache.match(request.mode === 'navigate' ? shellUrls[1] : url.href) || fetch(request);
    })());
  } else if (url.pathname.includes('/api/')) {
    event.respondWith(runtime(request, event));
  }
});
self.addEventListener('sync', event => {
  if (event.tag !== SYNC_TAG) return;
  event.waitUntil((async () => {
    const active = await getMirror('active');
    if (!active || active.session.password_change_required || noticePending(active)) return;
    const api = createApi({ baseUrl: active.baseUrl, fresh: true });
    try {
      const result = await replayOps(api, { scope: active.scope, userId: active.session.user.id });
      await notify({ type: 'offline-synced', scope: active.scope });
      if (result.pending) throw new Error('Pending operations need connectivity');
    } catch (error) {
      if (error.status === 401 || (error.status === 404 && error.code === 'SITE_NOT_FOUND')) {
        await notify({ type: 'offline-access-denied', scope: active.scope, status: error.status, code: error.code });
        return;
      }
      throw error;
    }
  })());
});
