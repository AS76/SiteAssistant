// Minimal RFC 4180 reader for the planning import, so a planner can export CSV
// instead of XLSX. It returns the same shape as readWorkbook: a header row and
// the data rows, with cell values as text (the column normalizers already
// convert numbers and dates from text).
//
// Deliberate limits: one delimiter for the whole file (comma, semicolon or
// tab), detection from the first line; a UTF-8 BOM is dropped; quoted fields
// may contain the delimiter, doubled quotes and line breaks. Anything that
// cannot be read unambiguously throws, because guessing would silently attach
// data to the wrong row.

export class CsvError extends Error {}

const DELIMITERS = [',', ';', '\t'];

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
  return best && best.count > 0 ? best.delimiter : null;
}

export function readCsv(buffer, { maxRows = 100000, maxCells = 2000000 } = {}) {
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!text.trim()) throw new CsvError('The file is empty.');

  const firstBreak = text.search(/\r?\n/);
  const firstLine = firstBreak === -1 ? text : text.slice(0, firstBreak);
  const delimiter = detectDelimiter(firstLine);
  if (!delimiter) throw new CsvError('Cannot tell the column separator from the first line.');

  const rows = [];
  let row = [], field = '', quoted = false, fieldStarted = false;
  let cells = 0;
  const pushField = () => { row.push(field); field = ''; fieldStarted = false; if (++cells > maxCells) throw new CsvError('Too many cells.'); };
  const pushRow = () => {
    // A trailing delimiter produces a final empty field: keep it, it is a real column.
    if (fieldStarted || field !== '' || row.length) pushField();
    rows.push(row);
    row = [];
    if (rows.length > maxRows) throw new CsvError('Too many rows.');
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === '') { quoted = true; fieldStarted = true; continue; }
    if (ch === delimiter) { pushField(); fieldStarted = true; continue; }
    if (ch === '\r') { if (text[i + 1] === '\n') i++; pushRow(); continue; }
    if (ch === '\n') { pushRow(); continue; }
    if (ch === '"') throw new CsvError('A quote inside an unquoted field is ambiguous.');
    field += ch; fieldStarted = true;
  }
  if (quoted) throw new CsvError('A quoted field is not closed.');
  if (fieldStarted || field !== '' || row.length) pushRow();

  const header = rows.shift() || [];
  if (!header.length) throw new CsvError('The header row is missing.');
  const width = header.length;
  const data = rows.filter(cellsRow => !(cellsRow.length === 1 && cellsRow[0].trim() === ''));
  for (const cellsRow of data) {
    if (cellsRow.length > width) throw new CsvError('A row has more cells than the header.');
    while (cellsRow.length < width) cellsRow.push('');
  }
  return { header: header.map(value => value.trim()), rows: data };
}
