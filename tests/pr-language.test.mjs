import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, score, prose } from '../scripts/pr-language.mjs';

test('an Italian body is recognised', () => {
  const verdict = classify('fix: correggi il reset',
    'Il reset non cancellava le righe create da una persona, quindi la tabella restava piena. Ora il nodo viene percorso fino al punto fisso e le righe sono conservate, come deve essere.');
  assert.equal(verdict.italian, true);
  assert.ok(verdict.italianCount >= 4);
});

test('an English body is accepted', () => {
  const verdict = classify('fix: keep the rows a person created',
    'The reset did not delete the rows a person created but it did remove the fixture row they name, so the transaction failed. The walk now stops at a fixed point and the rows are kept, which is what the specification requires.');
  assert.equal(verdict.italian, false);
});

test('an English body quoting an Italian manual page is accepted', () => {
  const body = [
    'The manual said the wrong thing. It now reads:',
    '',
    '```',
    'Il reset notturno è in due passi: prima il dataset demo, poi i cantieri Northline. Senza il secondo passo i cantieri restano vuoti.',
    '```',
    '',
    'Nothing else changed in that page.',
  ].join('\n');
  assert.equal(classify('docs: correct the reset description', body).italian, false);
});

test('code, commands and URLs are not scored', () => {
  const text = 'Run `npm test` and see https://example.invalid/docs for the details.';
  const counts = score(text);
  assert.equal(counts.italian, 0);
  assert.equal(prose(text).includes('npm'), false);
  assert.equal(prose(text).includes('example.invalid'), false);
});

test('a short English body with one Italian quotation is not flagged', () => {
  const verdict = classify('docs: quote the Italian label',
    'The button still says "Salva e chiudi" in the Italian interface. Fixed the label mapping for that view.');
  assert.equal(verdict.italian, false);
});

test('an empty body is not flagged', () => {
  assert.equal(classify('chore: bump dev dependency', '').italian, false);
});

test('an Italian title alone is flagged even with an English body', () => {
  const verdict = classify('fix: correggi il reset dei cantieri',
    'The reset now keeps the rows a person created and the rows they name.');
  assert.equal(verdict.italian, true);
});
