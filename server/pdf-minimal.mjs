// Minimal deterministic PDF writer: A4 pages, Helvetica/Helvetica-Bold,
// WinAnsiEncoding, text only, no external resources and no variable metadata.
const WINANSI_EXTRA = new Map([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85],
  [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88], [0x2030, 0x89], [0x0160, 0x8a],
  [0x2039, 0x8b], [0x0152, 0x8c], [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92],
  [0x201c, 0x93], [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b], [0x0153, 0x9c],
  [0x017e, 0x9e], [0x0178, 0x9f],
]);

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN = 40;
const TOP = 800;
const BOTTOM = 50;

// Characters outside WinAnsi are replaced with '?' and reported to the caller.
export function winAnsiText(value) {
  const input = String(value ?? '').replace(/\r\n?/g, '\n');
  let text = '';
  let replaced = false;
  for (const character of input) {
    if (character === '\n' || character === '\t') { text += ' '; continue; }
    const code = character.codePointAt(0);
    if (code >= 0x20 && code <= 0x7e) text += character;
    else if (code >= 0xa0 && code <= 0xff) text += String.fromCharCode(code);
    else if (WINANSI_EXTRA.has(code)) text += String.fromCharCode(WINANSI_EXTRA.get(code));
    else { text += '?'; replaced = true; }
  }
  return { text, replaced };
}

const pdfLiteral = text => text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

function wrapText(text, maxChars) {
  const paragraphs = text.split('\n');
  const lines = [];
  for (const paragraph of paragraphs) {
    if (!paragraph) { lines.push(''); continue; }
    const words = paragraph.split(/ +/).filter(Boolean);
    let line = '';
    for (const word of words) {
      if (word.length > maxChars) {
        if (line) { lines.push(line); line = ''; }
        for (let index = 0; index < word.length; index += maxChars) {
          const part = word.slice(index, index + maxChars);
          if (index + maxChars < word.length) lines.push(part);
          else line = part;
        }
        continue;
      }
      if (!line) line = word;
      else if (line.length + 1 + word.length <= maxChars) line += ' ' + word;
      else { lines.push(line); line = word; }
    }
    lines.push(line);
  }
  return lines;
}

const BLOCK_STYLES = {
  title: { font: 'F2', size: 16, leading: 22, gapBefore: 0 },
  heading: { font: 'F2', size: 11, leading: 16, gapBefore: 8 },
  body: { font: 'F1', size: 9, leading: 12, gapBefore: 0 },
  mono: { font: 'F1', size: 8, leading: 11, gapBefore: 0 },
};

// blocks: [{ text, style = 'body' }]. Returns a Buffer; the caller decides
// whether any character needed replacement (see winAnsiText).
export function buildTextPdf(blocks) {
  const pages = [];
  let page = { lines: [] };
  let y = TOP;

  const newPage = () => {
    if (page.lines.length) pages.push(page);
    page = { lines: [] };
    y = TOP;
  };

  for (const block of blocks) {
    if (block == null) continue;
    const style = BLOCK_STYLES[block.style ?? 'body'] ?? BLOCK_STYLES.body;
    const { text } = winAnsiText(block.text ?? '');
    if (!text && block.text == null) continue;
    const maxChars = Math.max(20, Math.floor((PAGE_WIDTH - MARGIN * 2) / (style.size * 0.5)));
    const wrapped = wrapText(text, maxChars);
    if (wrapped.length && !page.lines.length && style.gapBefore) y -= style.gapBefore;
    for (const line of wrapped) {
      if (y - style.leading < BOTTOM && page.lines.length) newPage();
      page.lines.push({ y, font: style.font, size: style.size, text: line });
      y -= style.leading;
    }
    if (wrapped.length) y -= 2;
  }
  if (page.lines.length || !pages.length) pages.push(page);

  const pageIds = pages.map((_, index) => 5 + index * 2);
  const contentIds = pages.map((_, index) => 6 + index * 2);
  const contentBuffers = pages.map(pageData => {
    let stream = 'BT\n';
    for (const line of pageData.lines) {
      stream += `/${line.font} ${line.size} Tf 1 0 0 1 ${MARGIN} ${line.y} Tm (${pdfLiteral(line.text)}) Tj\n`;
    }
    stream += 'ET\n';
    return Buffer.from(stream, 'latin1');
  });

  const bodies = [];
  bodies[1] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
  bodies[2] = Buffer.from(`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`, 'latin1');
  bodies[3] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 'latin1');
  bodies[4] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', 'latin1');
  for (let index = 0; index < pages.length; index++) {
    bodies[pageIds[index]] = Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] `
      + `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentIds[index]} 0 R >>`, 'latin1');
    const content = contentBuffers[index];
    bodies[contentIds[index]] = Buffer.concat([
      Buffer.from(`<< /Length ${content.length} >>\nstream\n`, 'latin1'), content, Buffer.from('endstream', 'latin1'),
    ]);
  }

  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let length = chunks[0].length;
  const offsets = [0];
  for (let id = 1; id < bodies.length; id++) {
    offsets[id] = length;
    const body = bodies[id];
    const chunk = Buffer.concat([
      Buffer.from(`${id} 0 obj\n`, 'latin1'), body, Buffer.from('\nendobj\n', 'latin1'),
    ]);
    chunks.push(chunk);
    length += chunk.length;
  }
  const xrefOffset = length;
  let xref = `xref\n0 ${bodies.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < bodies.length; id++) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${bodies.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}
