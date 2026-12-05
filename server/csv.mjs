// Minimal RFC 4180 reader for the planning import, so a planner can export CSV
// instead of XLSX. It returns the same shape as readWorkbook: a header row and
// the data rows, with cell values as text (the column normalizers already
// convert numbers and dates from text).
//
// Deliberate limits: one delimiter for the whole file (comma, semicolon or
// tab), detection from the first line, and a single-column file is allowed when
// no separator appears. A UTF-8 BOM is dropped; quoted fields may contain the
// delimiter, doubled quotes and line breaks. Anything that cannot be read
// unambiguously throws, because guessing would silently attach data to the
// wrong row.
//
// Fields are built from slices of the decoded text, never by appending one
// character at a time: a 5 MiB text field repeated character-by-character
// multiplies heap use far beyond the file size, and the upload limit alone does
// not protect a small server from that.

export class CsvError extends Error {}

const DELIMITERS = [',', ';', '\t'];

function decodeUtf8(buffer) {
  try {
    // A fatal decoder refuses invalid bytes instead of replacing them with
    // U+FFFD: two different identifiers must never collapse to the same key
    // because their bytes were unreadable.
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new CsvError('The file is not valid UTF-8 text. Export it as UTF-8 and retry.');
  }
}

function detectDelimiter(line) {
  let best = null;
  for (const delimiter of DELIMITERS) {
    let count = 0, quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') i++;
        else quoted = !quoted;
      } else if (ch === delimiter && !quoted) count++;
    }
    if (!best || count > best.count) best = { delimiter, count };
  }
  // No separator at all means one column per row: that is a valid export when a
  // family has a single required key (for example a daily log with only a date).
  return best && best.count > 0 ? best.delimiter : null;
}

export function readCsv(buffer, { maxRows = 100000, maxCells = 2000000 } = {}) {
  const text = decodeUtf8(buffer);
  if (!text.trim()) throw new CsvError('The file is empty.');

  const firstBreak = text.search(/\r?\n/);
  const firstLine = firstBreak === -1 ? text : text.slice(0, firstBreak);
  const delimiter = detectDelimiter(firstLine);

  const rows = [];
  let cells = 0;
  const spendCell = () => { if (++cells > maxCells) throw new CsvError('Too many cells.'); };

  let i = 0;
  const length = text.length;
  while (i < length) {
    const row = [];
    let lineEnd = false;
    while (!lineEnd) {
      let value = '';
      let afterQuote = false;
      if (text[i] === '"') {
        i++;
        const parts = [];
        for (;;) {
          const close = text.indexOf('"', i);
          if (close === -1) throw new CsvError('A quoted field is not closed.');
          if (close > i) parts.push(text.slice(i, close));
          if (text[close + 1] === '"') { parts.push('"'); i = close + 2; continue; }
          i = close + 1;
          break;
        }
        value = parts.length > 1 ? parts.join('') : (parts[0] ?? '');
        afterQuote = true;
      } else {
        const start = i;
        while (i < length) {
          const ch = text[i];
          if (ch === delimiter || ch === '\n' || ch === '\r') break;
          if (ch === '"') throw new CsvError('A quote inside an unquoted field is ambiguous.');
          i++;
        }
        value = text.slice(start, i);
      }
      if (afterQuote) {
        const ch = text[i];
        const endOfField = delimiter ? ch === delimiter : ch === undefined;
        const endOfLine = ch === '\r' || ch === '\n' || ch === undefined;
        if (!endOfField && !endOfLine) throw new CsvError('Unexpected text after a closing quote.');
      }
      row.push(value);
      spendCell();
      if (i >= length) { lineEnd = true; break; }
      const ch = text[i];
      if (delimiter && ch === delimiter) { i++; continue; }
      if (ch === '\r') { if (text[i + 1] === '\n') i++; i++; lineEnd = true; break; }
      if (ch === '\n') { i++; lineEnd = true; break; }
      if (afterQuote) throw new CsvError('Unexpected text after a closing quote.');
      // An unquoted field that ended here ended on a delimiter, newline or EOF.
      lineEnd = true;
    }
    rows.push(row);
    if (rows.length > maxRows) throw new CsvError('Too many rows.');
  }

  // A file that ends with a newline produces no extra empty row; the loop above
  // already stops at the last character, so nothing to trim here.

  const rawHeader = (rows.shift() || []).map(value => value.trim());
  // A trailing separator on the header line names no column. If that unnamed
  // column carries data the file is ambiguous and is refused; if it is empty it
  // is dropped instead of turning every row into one padded, unnamed field.
  let width = rawHeader.length;
  while (width && rawHeader[width - 1] === '') width--;
  if (!width) throw new CsvError('The header row is missing.');
  if (rawHeader.slice(0, width).includes('')) throw new CsvError('The header has an empty column name.');
  const header = rawHeader.slice(0, width);
  // Blank records stay in the output on purpose: parseFamily numbers each row
  // from its position here, so filtering them would shift every later
  // source_row and point a rejection at the wrong line.
  const data = rows;
  for (const cellsRow of data) {
    if (cellsRow.length > rawHeader.length) throw new CsvError('A row has more cells than the header.');
    // Padding short rows allocates cells too, so it is charged to the same
    // budget: otherwise a wide header and many short rows could allocate far
    // beyond maxCells while every individual row stayed inside it.
    while (cellsRow.length < rawHeader.length) { cellsRow.push(''); spendCell(); }
    for (let j = width; j < cellsRow.length; j++) {
      if (cellsRow[j].trim() !== '') throw new CsvError('A column has data but no header name.');
    }
    cellsRow.length = width;
  }
  return { header, rows: data };
}
