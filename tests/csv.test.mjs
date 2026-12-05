import test from 'node:test';
import assert from 'node:assert/strict';
import { readCsv, CsvError } from '../server/csv.mjs';
import { parseFamily } from '../server/planning-import.mjs';

const csv = value => Buffer.from(value, 'utf8');

test('reads comma-separated values with a header', () => {
  const { header, rows } = readCsv(csv('a,b\n1,2\n3,4'));
  assert.deepEqual(header, ['a', 'b']);
  assert.deepEqual(rows, [['1', '2'], ['3', '4']]);
});

test('keeps delimiters, quotes and line breaks inside quoted fields', () => {
  const { rows } = readCsv(csv('a,b\n"x,y","he said ""hi""\nand left"'));
  assert.deepEqual(rows, [['x,y', 'he said "hi"\nand left']]);
});

test('reads semicolon and tab separated files', () => {
  assert.deepEqual(readCsv(csv('a;b\n1;2')).rows, [['1', '2']]);
  assert.deepEqual(readCsv(csv('a\tb\n1\t2')).rows, [['1', '2']]);
});

test('drops a UTF-8 BOM and handles CRLF', () => {
  const { header, rows } = readCsv(csv('\ufeffa,b\r\n1,2\r\n'));
  assert.deepEqual(header, ['a', 'b']);
  assert.deepEqual(rows, [['1', '2']]);
});

test('keeps a trailing empty field and pads short rows', () => {
  const { header, rows } = readCsv(csv('a,b\n1,\n2'));
  assert.deepEqual(header, ['a', 'b']);
  assert.deepEqual(rows, [['1', ''], ['2', '']]);
});

test('refuses what it cannot read unambiguously', () => {
  assert.throws(() => readCsv(csv('a,b\n"open,2')), CsvError);
  assert.throws(() => readCsv(csv('a,b\nx"y,2')), CsvError);
  assert.throws(() => readCsv(csv('a,b\n1,2,3')), CsvError);
  assert.throws(() => readCsv(csv('   ')), CsvError);
});

test('an import accepts CSV as well as XLSX and reports a bad CSV clearly', () => {
  const parsed = parseFamily(csv('employee_id,given_name,family_name\nE-1,Synthetic,Worker\n'), 'employees');
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].values.employee_no, 'E-1');
  assert.equal(parsed.rows[0].values.first_name, 'Synthetic');
  assert.equal(parsed.rows[0].values.last_name, 'Worker');
  assert.throws(() => parseFamily(csv('employee_id,given_name\n"E-1,Synthetic\n'), 'employees'),
    error => error.code === 'INVALID_CSV');
});

test('a repeated CSV import keeps the same identity', () => {
  const first = parseFamily(csv('employee_id,given_name,family_name\nE-1,Synthetic,Worker\n'), 'employees');
  const second = parseFamily(csv('employee_id,given_name,family_name\nE-1,Synthetic,Worker\n'), 'employees');
  assert.equal(first.rows[0].key, second.rows[0].key);
});

test('a single-column file is a valid export, not a separator failure', () => {
  const { header, rows } = readCsv(csv('log_date\n2026-01-15\n2026-01-16\n'));
  assert.deepEqual(header, ['log_date']);
  assert.deepEqual(rows, [['2026-01-15'], ['2026-01-16']]);
  // Through the importer too: a daily log needs only its date column.
  const parsed = parseFamily(csv('log_date\n2026-01-15\n'), 'daily_log', { format: 'csv' });
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].values.operational_date, '2026-01-15');
});

test('text after a closing quote is refused instead of silently glued in', () => {
  assert.throws(() => readCsv(csv('a,b\n"x"y,2')), CsvError);
  assert.throws(() => readCsv(csv('a,b\n"x" y,2')), CsvError);
});

test('unnamed header columns are dropped when empty and refused when they carry data', () => {
  assert.deepEqual(readCsv(csv('a,b,\n1,2,\n')).header, ['a', 'b']);
  const { rows } = readCsv(csv('a,b,\n1,2,\n'));
  assert.deepEqual(rows, [['1', '2']]);
  assert.throws(() => readCsv(csv('a,,c\n1,2,3')), CsvError);
  assert.throws(() => readCsv(csv('a,b,\n1,2,3')), CsvError);
});

test('padding short rows is charged to the cell budget', () => {
  // Header of five cells; three short rows pad four cells each: 5 + 3 * 5 = 20
  // cells, above a budget of 12. Without charging the padding this passes.
  const body = 'a,b,c,d,e\n1\n2\n3\n';
  assert.throws(() => readCsv(csv(body), { maxCells: 12 }), /Too many cells/);
  assert.equal(readCsv(csv(body), { maxCells: 20 }).rows.length, 3);
});

test('non-UTF-8 bytes are refused instead of collapsing identities', () => {
  // Two Latin-1 exports whose ids differ only by byte would both decode to
  // "E-\uFFFD" under a lenient decoder, merging two employees into one key.
  assert.throws(() => readCsv(Buffer.from([0x69, 0x64, 0x0a, 0x45, 0x2d, 0xe8])), CsvError);
  assert.throws(() => parseFamily(Buffer.from([0x65, 0x6d, 0x70, 0x6c, 0x6f, 0x79, 0x65, 0x65, 0x5f, 0x69, 0x64, 0x0a, 0x45, 0xe9]), 'employees', { format: 'csv' }),
    error => error.code === 'INVALID_CSV');
});

test('a large quoted field is read without character-by-character growth', () => {
  const big = 'x'.repeat(256 * 1024) + ',' + 'y'.repeat(64 * 1024);
  const started = process.hrtime.bigint();
  const { rows } = readCsv(csv(`a,b\n"${big}",tail\n`));
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(rows[0][0], big);
  assert.equal(rows[0][1], 'tail');
  assert.ok(elapsedMs < 2000, `parsing took ${elapsedMs.toFixed(0)} ms`);
});

test('blank records keep the source row numbers of later rows', () => {
  const parsed = parseFamily(csv('employee_id,given_name\nE-1,One\n\n,Missing\n'), 'employees', { format: 'csv' });
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].source_row, 2);
  assert.equal(parsed.rejected.length, 1);
  // The blank line is the third physical line, so the broken record is the
  // fourth: dropping the blank row here would report row 3 instead.
  assert.equal(parsed.rejected[0].source_row, 4);
  assert.equal(parsed.rejected[0].rejected, 'MISSING_VALUE');
});
