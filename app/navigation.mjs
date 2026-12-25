import { NAV_HUBS, navHubs, roleVisibleViews, visibleModules } from './domain.mjs';

// Every view the shell can route to, plus `sites`, which stays out of the
// hubs (D4) and is reachable from the "more" sheet and the overview.
// `report` and `reporting` are deliberately absent: they are reached from
// the overview and the settings, never from the shell navigation.
export const NAV_ITEMS = [
  'today', 'exceptions', 'overview', 'lookahead',
  'tasks', 'diary', 'progress', 'deviations', 'bookings', 'wbs',
  'itp', 'wirs', 'quality', 'punch', 'hse', 'handover', 'areas', 'certifications',
  'logistics', 'places', 'assets', 'tools',
  'documents', 'correspondence', 'client_messages', 'impacts', 'workforce_presence', 'registry',
  'sites',
];

// The five destinations reachable with the thumb (D2: six slots with «Altro»).
export const MOBILE_BAR = Object.freeze(['today', 'tasks', 'diary', 'deviations', 'progress']);

// Compact label aliases for the bottom bar and the hub sub-strip; the hub
// bar and the "more" sheet keep the full labels.
const LABEL_ALIASES = Object.freeze({
  bookings: 'bookingsShort', diary: 'diaryNav', deviations: 'deviationsShort',
  progress: 'progressShort',
});
// The register has no plain i18n key of its own: it is always labeled through
// `clientMessages`, in every mode.
const ALWAYS_ALIASES = Object.freeze({ client_messages: 'clientMessages' });
export function navLabel(key, { compact = false } = {}) {
  return ALWAYS_ALIASES[key] || (compact ? LABEL_ALIASES[key] || key : key);
}

// The "more" sheet puts sites first (D4) and keeps two high-frequency views
// at the top of the sheet; the remaining views are grouped by hub.
const MORE_TOP = Object.freeze(['sites', 'wirs', 'documents']);

// Pure renderers for the shell navigation: they take the visible data as
// arguments and return HTML. They never touch the DOM, storage or the
// viewport; `icon` and `t` are supplied by the caller.
export function renderHubBar({ hubs, activeId, t }) {
  return hubs.map(hub =>
    `<a href="#${hub.items[0]}" data-hub="${hub.id}"${activeId === hub.id ? ' aria-current="true"' : ''}><span>${t(hub.label)}</span></a>`).join('');
}

export function renderSubStrip({ hub, view, icon, t }) {
  return hub.items.map(key =>
    `<a href="#${key}"${view === key ? ' aria-current="page"' : ''}>${icon(key)}<span>${t(navLabel(key, { compact: true }))}</span></a>`).join('');
}

export function renderMobileNav({ modules, view, icon, t, role = null }) {
  const items = roleVisibleViews(visibleModules(MOBILE_BAR, modules), role);
  const moreActive = !items.includes(view);
  return items.map(key =>
    `<a href="#${key}"${view === key ? ' aria-current="page"' : ''}>${icon(key)}<span>${t(navLabel(key, { compact: true }))}</span></a>`).join('')
    + `<button type="button" class="nav-more${moreActive ? ' active' : ''}" data-command="more-nav" aria-haspopup="dialog">${icon('more')}<span>${t('more')}</span></button>`;
}

export function renderMoreMenu({ modules, icon, t, role = null }) {
  const bar = roleVisibleViews(visibleModules(MOBILE_BAR, modules), role);
  const top = roleVisibleViews(visibleModules(MORE_TOP, modules), role);
  const sections = navHubs(modules, role)
    .map(hub => ({ ...hub, items: hub.items.filter(key => !bar.includes(key) && !MORE_TOP.includes(key)) }))
    .filter(hub => hub.items.length);
  return top.map(key =>
    `<a href="#${key}">${icon(key)}<span>${t(key === 'sites' ? 'manageSites' : navLabel(key))}</span></a>`).join('')
    + sections.map(hub =>
      `<div class="more-section" data-hub="${hub.id}"><h3>${t(hub.label)}</h3>${hub.items.map(key =>
        `<a href="#${key}">${icon(key)}<span>${t(navLabel(key))}</span></a>`).join('')}</div>`).join('');
}

export function navHubIds() {
  return NAV_HUBS.map(hub => hub.id);
}
