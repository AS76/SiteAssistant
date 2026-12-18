// T2-D1 cutover: links issued from this change onward carry their bearer in
// the fragment. Existing query links remain usable only for their original TTL.
export const FRAGMENT_LINK_CUTOVER = '2026-12-18T23:59:59.000Z';
export const INVITATION_AND_DECISION_TTL = 72 * 60 * 60 * 1000;
export const LEGACY_QUERY_LINK_SUNSET = new Date(
  Date.parse(FRAGMENT_LINK_CUTOVER) + INVITATION_AND_DECISION_TTL,
).toISOString();

export function fragmentLink(path, publicUrl, values) {
  const url = new URL(path, publicUrl);
  const fragment = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined && value !== null) fragment.set(name, value);
  }
  url.hash = fragment.toString();
  return url;
}
