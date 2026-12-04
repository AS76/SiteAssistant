// Pure helpers for the read-only "expiring certifications" panel: no DOM and no i18n here.
export const EXPIRING_PANEL_LIMIT = 8;

const numericDaysLeft = row => typeof row?.daysLeft === 'number' && Number.isFinite(row.daysLeft) ? row.daysLeft : null;

// Nearest expiry first; rows without a numeric countdown go last so a bad payload never hides the real ones.
export function sortExpiringRows(rows) {
  return [...(Array.isArray(rows) ? rows : [])].sort((left, right) => {
    const a = numericDaysLeft(left), b = numericDaysLeft(right);
    if (a !== b) {
      if (a == null) return 1;
      if (b == null) return -1;
      return a - b;
    }
    return String(left?.name ?? '').localeCompare(String(right?.name ?? ''))
      || String(left?.id ?? '').localeCompare(String(right?.id ?? ''));
  });
}

export function expiringPanelState(rows, { limit = EXPIRING_PANEL_LIMIT } = {}) {
  const valid = sortExpiringRows(rows).filter(row => numericDaysLeft(row) != null);
  const cap = Number.isInteger(limit) && limit > 0 ? limit : 0;
  const shown = valid.slice(0, cap);
  return {
    visible: Array.isArray(rows) && rows.length > 0,
    rows: shown,
    hiddenCount: Math.max(0, valid.length - shown.length),
    nearestDaysLeft: shown.length ? shown[0].daysLeft : null,
  };
}
