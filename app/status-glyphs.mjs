// A status chip carries a glyph and a word: colour is never the only channel.
// These registers keep their own vocabulary outside the core tables, so the map
// lives next to them instead of inside a single module. Unknown values keep the
// word alone rather than inventing a symbol.
const statusGlyphs = Object.freeze({
  draft: '○', open: '○', requested: '○', active: '✓', issued: '◆',
  response_recorded: '◆', answered: '◆', medium: '◆',
  response_accepted: '✓', resolution_verified: '✓', passed: '✓', closed: '✓',
  response_rejected: '▲', failed: '▲', high: '▲', critical: '▲',
  low: '▽', cancelled: '◇', superseded: '◇', withdrawn: '◇', dueSoon: '◆', overdue: '▲',
  planned: '○', ready: '◆', verified: '✓', released: '✓', rejected: '▲',
});

export function statusGlyph(status) {
  return Object.hasOwn(statusGlyphs, status) ? statusGlyphs[status] : '';
}

export function statusGlyphMarkup(status) {
  const glyph = statusGlyph(status);
  return glyph ? `<span class="badge-glyph" aria-hidden="true">${glyph}</span> ` : '';
}
