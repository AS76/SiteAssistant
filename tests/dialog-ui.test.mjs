import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');

function fragment(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}

// Execute the production modal lifecycle and cancel listener with synthetic controls.
// Native focus and keyboard behavior are also covered in browser.cjs.
function dialogUi() {
  let controls = [], danger = null, safe = null, focused = null;
  const nodes = new Map();
  const title = { tabIndex: 0, focus() { focused = this; } };
  nodes.set('#modal-title', title);
  const content = { innerHTML: '' };
  const body = {};
  const main = { focus() { focused = this; } };
  const document = { body, activeElement: body };
  const modal = new EventTarget();
  Object.assign(modal, {
    open: false, classList: { remove() {}, toggle() {} },
    showModal() {
      this.open = true;
      // Native showModal marks the element that had focus as the restore target.
      this._restoreTarget = document.activeElement;
    },
    close() {
      if (!this.open) return; // The native close of an already-closed dialog is a no-op.
      this.open = false;
      // Native close restores focus to the restore target, or to the body
      // when that element was removed from the DOM in the meantime.
      document.activeElement = this._restoreTarget && this._restoreTarget.isConnected ? this._restoreTarget : body;
    },
    focus() { focused = this; }, querySelectorAll() { return controls; },
  });
  const context = createContext({
    modalVersion: 0, esc: value => value, t: key => key, document,
    $: selector => {
      if (selector === '#modal') return modal;
      if (selector === '#modal-content') return content;
      if (selector === '#main') return main;
      if (nodes.has(selector)) return nodes.get(selector);
      if (selector === '#modal-content button.danger') return danger;
      if (selector.includes('.form-actions')) return safe;
      if (selector.startsWith('#modal-content input')) return controls.find(control => !control.disabled && control.type !== 'hidden' && control.type !== 'button');
      throw new Error(`Unexpected selector: ${selector}`);
    },
  });
  runInContext(fragment('function showModal(', 'function field('), context);
  runInContext(fragment("$('#modal').addEventListener('cancel'", "document.addEventListener('change'"), context);
  const control = (extra = {}) => ({
    name: 'notes', type: 'textarea', value: '',
    hasAttribute(name) { return name === 'aria-pressed' && this.pressed !== undefined; },
    getAttribute() { return this.pressed; }, focus() { focused = this; }, ...extra,
  });
  return {
    modal, content, context, control, nodes, document, main, title,
    focused: () => focused,
    trigger() { return { isConnected: true, focus() { focused = this; } }; },
    open(fields = [], { destructive = false, form = 'synthetic-form', detail = false } = {}) {
      controls = fields; danger = destructive ? control({ type: 'button' }) : null;
      safe = destructive ? control({ type: 'button' }) : null;
      context.html = fields.length || destructive ? `<form id="${form}">Synthetic form</form>` : '<p role="status">Loading</p>';
      context.modalOptions = detail ? { detail: true } : {};
      runInContext("showModal('Synthetic dialog', html, modalOptions)", context);
      return { safe, danger };
    },
    escape() {
      const event = new Event('cancel', { cancelable: true });
      modal.dispatchEvent(event);
      if (!event.defaultPrevented) modal.close(); // Native Escape default action.
      return event;
    },
    close() { runInContext('closeModal()', context); },
  };
}

test('dialog initially focuses the first enabled field', () => {
  const ui = dialogUi(), first = ui.control();
  ui.open([ui.control({ type: 'hidden' }), ui.control({ disabled: true }), first, ui.control()]);
  assert.equal(ui.focused(), first);
});

test('destructive confirmation initially focuses Cancel', () => {
  const ui = dialogUi(), { safe } = ui.open([], { destructive: true });
  assert.equal(ui.focused(), safe);
  assert.equal(ui.modal.open, true);
});

test('detail dialogs focus the title and reset a bottom scroll position to the top', () => {
  const ui = dialogUi(), first = ui.control();
  ui.modal.scrollTop = 478;
  ui.open([first], { detail: true });
  assert.equal(ui.focused(), ui.title);
  assert.equal(ui.title.tabIndex, -1);
  assert.equal(ui.modal.scrollTop, 0);
  assert.notEqual(ui.focused(), first);
});

test('loading and informational dialogs focus their container', () => {
  const ui = dialogUi();
  ui.open();
  assert.equal(ui.focused(), ui.modal);
  assert.equal(ui.escape().defaultPrevented, false);
  assert.equal(ui.modal.open, false);
});

test('closing returns focus to the trigger that opened the dialog', () => {
  const ui = dialogUi(), trigger = ui.trigger();
  ui.document.activeElement = trigger;
  ui.open([ui.control()]);
  ui.close();
  assert.equal(ui.modal.open, false);
  assert.equal(ui.focused(), trigger);
});

test('closing falls back to #main when the trigger was removed from the DOM', () => {
  const ui = dialogUi(), trigger = ui.trigger();
  ui.document.activeElement = trigger;
  ui.open([ui.control()]);
  trigger.isConnected = false;
  ui.close();
  assert.equal(ui.focused(), ui.main);
});

test('a nested re-open keeps the original trigger for the focus return', () => {
  const ui = dialogUi(), trigger = ui.trigger();
  ui.document.activeElement = trigger;
  const inner = ui.control();
  ui.open([inner]);
  assert.equal(ui.focused(), inner);
  ui.document.activeElement = inner; // The dialog now holds the focus.
  ui.open([ui.control()]); // Nested re-open: same dialog, new content.
  assert.equal(ui.modal.open, true);
  ui.close();
  assert.equal(ui.focused(), trigger);
});

test('a programmatic close on an already closed dialog does not steal the focus', () => {
  const ui = dialogUi(), trigger = ui.trigger();
  ui.document.activeElement = trigger;
  ui.open([ui.control()]);
  ui.close();
  assert.equal(ui.focused(), trigger);
  ui.close(); // For example a site switch closing an already closed dialog.
  assert.equal(ui.focused(), trigger, 'focus stays where the browser left it');
});

test('an Escape close clears the stored target so a later programmatic close cannot steal focus', () => {
  const ui = dialogUi(), trigger = ui.trigger();
  ui.document.activeElement = trigger;
  ui.open([ui.control()]);
  assert.equal(ui.escape().defaultPrevented, false);
  assert.equal(ui.modal.open, false);
  trigger.focus = () => { throw new Error('stale focus target reused'); };
  const focusedBefore = ui.focused();
  ui.document.activeElement = ui.document.body;
  ui.close(); // For example selectSite() closing an already closed dialog.
  assert.equal(ui.focused(), focusedBefore, 'no focus move after an Escape close');
});

for (const form of ['hse-form', 'cert-form']) {
  test(`${form}: editing a value then cancel keeps the dialog and content`, () => {
    const ui = dialogUi(), input = ui.control({ name: form === 'hse-form' ? 'measures' : 'name' });
    ui.open([input], { form });
    const version = ui.context.modalVersion, html = ui.content.innerHTML;
    input.value = 'Synthetic unsaved value';
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal(ui.escape().defaultPrevented, true);
      assert.equal(ui.modal.open, true);
      assert.equal(input.value, 'Synthetic unsaved value');
      assert.equal(ui.content.innerHTML, html);
      assert.equal(ui.context.modalVersion, version, 'pending modal operations stay current');
    }
  });

  test(`${form}: cancel closes an unchanged prefilled form`, () => {
    const ui = dialogUi();
    ui.open([ui.control({ value: 'Synthetic existing value' }), ui.control({ type: 'select-one', value: 'low' })], { form });
    const version = ui.context.modalVersion;
    assert.equal(ui.escape().defaultPrevented, false);
    assert.equal(ui.modal.open, false);
    assert.equal(ui.context.modalVersion, version + 1);
  });
}

test('restoring initial values makes the form clean again', () => {
  const ui = dialogUi(), input = ui.control({ value: 'Synthetic initial value' });
  ui.open([input]);
  input.value = 'Changed';
  assert.equal(ui.escape().defaultPrevented, true);
  input.value = 'Synthetic initial value';
  assert.equal(ui.escape().defaultPrevented, false);
  assert.equal(ui.modal.open, false);
});

for (const [type, initial, changed] of [
  ['checkbox', { value: 'on', checked: true }, { checked: false }],
  ['radio', { value: 'choice', checked: false }, { checked: true }],
  ['select-one', { value: 'low' }, { value: 'high' }],
  ['select-multiple', { selectedOptions: [{ value: 'a' }] }, { selectedOptions: [{ value: 'a' }, { value: 'b' }] }],
  ['file', { files: [] }, { files: [{ name: 'synthetic.txt', size: 4, type: 'text/plain', lastModified: 1 }] }],
  ['number', { value: '1' }, { value: '2' }],
  ['button', { pressed: 'false' }, { pressed: 'true' }],
]) {
  test(`cancel protects changed ${type} state, including updates without input events`, () => {
    const ui = dialogUi(), input = ui.control({ type, ...initial });
    ui.open([input]);
    Object.assign(input, changed);
    assert.equal(ui.escape().defaultPrevented, true);
    assert.equal(ui.modal.open, true);
  });
}

test('explicit cancellation still works and opening another form resets its baseline', () => {
  const ui = dialogUi(), input = ui.control();
  ui.open([input]);
  input.value = 'Synthetic draft';
  ui.close();
  assert.equal(ui.modal.open, false);
  ui.open([ui.control({ value: 'New form default' })]);
  assert.equal(ui.escape().defaultPrevented, false);
  assert.equal(ui.modal.open, false);
});

for (const editedWhileLoading of [false, true]) {
  test(`asynchronous import fields preserve ${editedWhileLoading ? 'an existing draft' : 'the pristine form state'}`, async () => {
    const ui = dialogUi(), family = ui.control({ type: 'select-one', name: 'family', value: 'employees' });
    const fields = [family, ui.control({ type: 'file', name: 'file', files: [] })];
    ui.open(fields);
    ui.nodes.set('#import-form', { dataset: {}, isConnected: true });
    let resolve;
    Object.assign(ui.context, {
      siteId: 'synthetic-site', canImport: () => true, IMPORT_FAMILIES: ['employees'], button: () => '',
      freshApi: { listImportMappings: () => new Promise(done => { resolve = done; }) },
      renderImportMapping: () => fields.push(ui.control({ name: '', value: 'Synthetic default alias' })),
      formError: (_form, error) => { throw error; },
    });
    runInContext(fragment('async function showImportForm()', 'async function downloadImportTemplate('), ui.context);
    const loading = runInContext('showImportForm()', ui.context);
    if (editedWhileLoading) family.value = 'daily_log';
    resolve([]);
    await loading;
    assert.equal(ui.escape().defaultPrevented, editedWhileLoading);
    assert.equal(ui.modal.open, editedWhileLoading);
    assert.equal(family.value, editedWhileLoading ? 'daily_log' : 'employees');
  });
}
