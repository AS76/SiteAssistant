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
