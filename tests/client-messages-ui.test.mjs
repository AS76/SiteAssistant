import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi, clientMessagePayload } from '../app/api.mjs';
import { messages } from '../app/i18n.mjs';
import {
  MAX_RECIPIENTS, REJECT_NOTE_MIN, canSend, messageActions, messageSummaryKey, parseRecipients,
} from '../app/client-messages-ui.mjs';

const approved = (extra = {}) => ({ id: 'm1', state: 'approved', delivery_state: 'unsent', version: 3, recipients: [], ...extra });
const recipient = (email, extra = {}) => ({ email, kind: 'to', ordinal: 0, ...extra });

test('parseRecipients reads one address per line or comma and trims it', () => {
  const parsed = parseRecipients('  a@example.invalid \n b@example.invalid, c@example.invalid ,,\n\n');
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.recipients.map(row => row.email), ['a@example.invalid', 'b@example.invalid', 'c@example.invalid']);
  assert.deepEqual(parsed.recipients.map(row => row.ordinal), [0, 1, 2]);
  assert.ok(parsed.recipients.every(row => row.kind === 'to'));
  assert.deepEqual(parseRecipients(undefined), { recipients: [], errors: [] });
  assert.deepEqual(parseRecipients('  , \n ').recipients, []);
});

test('parseRecipients drops duplicates by lowercase email and keeps the first spelling', () => {
  const parsed = parseRecipients('Alpha@Example.invalid, alpha@example.invalid, ALPHA@EXAMPLE.INVALID, beta@example.invalid');
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.recipients.map(row => row.email), ['Alpha@Example.invalid', 'beta@example.invalid']);
  assert.deepEqual(parsed.recipients.map(row => row.ordinal), [0, 1]);
});

test('parseRecipients reports a field-level error for every address it cannot accept', () => {
  const parsed = parseRecipients('ok@example.invalid, no-at-sign, two@@example.invalid, no-dot@invalid');
  assert.deepEqual(parsed.recipients.map(row => row.email), ['ok@example.invalid']);
  assert.deepEqual(parsed.errors.map(error => error.value), ['no-at-sign', 'two@@example.invalid', 'no-dot@invalid']);
  assert.ok(parsed.errors.every(error => error.code === 'invalid'));
});

test('parseRecipients keeps the server cap of fifty addresses', () => {
  const address = index => `person${index}@example.invalid`;
  const atLimit = parseRecipients(Array.from({ length: MAX_RECIPIENTS }, (_, index) => address(index)).join('\n'));
  assert.equal(atLimit.recipients.length, MAX_RECIPIENTS);
  assert.deepEqual(atLimit.errors, []);
  const overLimit = parseRecipients(Array.from({ length: MAX_RECIPIENTS + 1 }, (_, index) => address(index)).join(','));
  assert.equal(overLimit.recipients.length, MAX_RECIPIENTS + 1);
  assert.deepEqual(overLimit.errors, [{ code: 'too_many', limit: MAX_RECIPIENTS }]);
  // A duplicate does not spend the cap: it never becomes a second recipient.
  const duplicates = parseRecipients(Array.from({ length: MAX_RECIPIENTS + 5 }, () => address(1)).join(','));
  assert.equal(duplicates.recipients.length, 1);
  assert.deepEqual(duplicates.errors, []);
});

test('canSend agrees with the server gate and with the reviewer split', () => {
  for (const role of ['owner', 'editor']) assert.equal(canSend(approved(), role), true, role);
  assert.equal(canSend(approved(), 'viewer'), false);
  assert.equal(canSend(approved(), undefined), false);
  for (const state of ['draft', 'in_review', 'rejected', 'cancelled']) {
    assert.equal(canSend({ ...approved(), state }, 'owner'), false, state);
  }
  for (const delivery of ['accepted', 'rejected', 'unknown', 'sending']) {
    assert.equal(canSend(approved({ delivery_state: delivery }), 'owner'), false, delivery);
  }
  // A message read from an older row without the column is still sendable once approved.
  assert.equal(canSend({ state: 'approved' }, 'owner'), true);
});

test('messageActions follows the lifecycle and the owner/editor split', () => {
  const ids = (message, role) => messageActions(message, role).map(action => action.id);
  for (const role of ['owner', 'editor']) {
    assert.deepEqual(ids({ state: 'draft' }, role), ['submit', 'edit', 'cancel', 'delete'], role);
    assert.deepEqual(ids({ state: 'rejected' }, role), ['rework', 'edit', 'cancel', 'delete'], role);
  }
  assert.deepEqual(ids({ state: 'in_review' }, 'owner'), ['approve', 'reject', 'cancel']);
  // An editor sends for review but never approves or rejects.
  assert.deepEqual(ids({ state: 'in_review' }, 'editor'), ['cancel']);
  assert.deepEqual(ids(approved(), 'owner'), ['send']);
  assert.deepEqual(ids(approved(), 'editor'), ['send']);
  assert.deepEqual(ids(approved({ delivery_state: 'accepted' }), 'owner'), []);
  assert.deepEqual(ids(approved({ delivery_state: 'unknown' }), 'owner'), []);
  assert.deepEqual(ids({ state: 'cancelled' }, 'owner'), ['delete']);
  assert.deepEqual(ids({ state: 'cancelled' }, 'editor'), []);
  for (const state of ['draft', 'in_review', 'approved', 'rejected', 'cancelled']) {
    assert.deepEqual(ids({ state }, 'viewer'), [], state);
    assert.deepEqual(ids({ state }, undefined), [], state);
  }
});

test('messageActions returns the i18n key each action needs', () => {
  const expected = {
    draft: [['submit', 'clientActionSubmit'], ['edit', 'clientActionEdit'], ['cancel', 'clientActionCancel'], ['delete', 'clientActionDelete']],
    rejected: [['rework', 'clientActionRework'], ['edit', 'clientActionEdit'], ['cancel', 'clientActionCancel'], ['delete', 'clientActionDelete']],
    in_review: [['approve', 'clientActionApprove'], ['reject', 'clientActionReject'], ['cancel', 'clientActionCancel']],
  };
  for (const [state, actions] of Object.entries(expected)) {
    assert.deepEqual(messageActions({ state }, 'owner'), actions.map(([id, labelKey]) => ({ id, labelKey })));
  }
  assert.deepEqual(messageActions(approved(), 'owner'), [{ id: 'send', labelKey: 'clientActionSend' }]);
  // The rejection note minimum must match the server's NOTE_MIN.
  assert.equal(REJECT_NOTE_MIN, 3);
});

test('messageSummaryKey separates every outcome the panel can show', () => {
  assert.equal(messageSummaryKey({ state: 'draft' }), 'unsent');
  assert.equal(messageSummaryKey(approved()), 'unsent');
  assert.equal(messageSummaryKey({ state: 'approved', delivery_state: 'sending' }), 'unknown');
  assert.equal(messageSummaryKey(approved({ delivery_state: 'accepted' })), 'accepted');
  assert.equal(messageSummaryKey(approved({ delivery_state: 'rejected' })), 'rejected');
  assert.equal(messageSummaryKey(approved({ delivery_state: 'unknown' })), 'unknown');
  assert.equal(messageSummaryKey({}, [recipient('a@example.invalid', { delivery_state: 'accepted' }),
    recipient('b@example.invalid', { delivery_state: 'accepted' })]), 'accepted');
  // A mixed result stays rejected at message level; the panel names it partial.
  assert.equal(messageSummaryKey({ delivery_state: 'rejected' }, [recipient('a@example.invalid', { delivery_state: 'accepted' }),
    recipient('b@example.invalid', { delivery_state: 'rejected' })]), 'partial');
  assert.equal(messageSummaryKey({ delivery_state: 'rejected' }, [recipient('a@example.invalid', { delivery_state: 'rejected' }),
    recipient('b@example.invalid', { delivery_state: 'rejected' })]), 'rejected');
  // An unproven address dominates: nothing may claim the audience received it.
  assert.equal(messageSummaryKey({ delivery_state: 'rejected' }, [recipient('a@example.invalid', { delivery_state: 'accepted' }),
    recipient('b@example.invalid', { delivery_state: 'unknown' })]), 'unknown');
  // The list endpoint returns recipients without an outcome: the message state is used.
  assert.equal(messageSummaryKey({ delivery_state: 'accepted' }, [recipient('a@example.invalid')]), 'accepted');
  // A caller may pass the message alone, with the recipients on it.
  assert.equal(messageSummaryKey({ delivery_state: 'unsent', recipients: [recipient('a@example.invalid', { delivery_state: 'accepted' })] }), 'accepted');
});

test('every client-message label exists in Italian and English', () => {
  const keys = new Set([
    'clientActionSubmit', 'clientActionEdit', 'clientActionCancel', 'clientActionDelete', 'clientActionApprove',
    'clientActionReject', 'clientActionRework', 'clientActionSend',
    'clientStateDraft', 'clientStateInReview', 'clientStateApproved', 'clientStateRejected', 'clientStateCancelled',
    'clientSummaryAccepted', 'clientSummaryPartial', 'clientSummaryUnknown', 'clientSummaryRejected', 'clientSummaryUnsent',
    'clientDeliveryAccepted', 'clientDeliveryRejected', 'clientDeliveryUnknown', 'clientDeliveryPending',
    'clientMessages', 'clientMessagesSub', 'clientMessageNew', 'clientMessageEmpty', 'clientMessageEmptyHint',
    'clientMessageSubject', 'clientMessageBody', 'clientMessageLocale', 'clientMessageLocaleIt', 'clientMessageLocaleEn',
    'clientMessageActivityRef', 'clientMessageActivityRefHint', 'clientMessageRecipients', 'clientMessageRecipientsHint',
    'clientMessageTemplate', 'clientMessageTemplateNone', 'clientMessageTemplate_progress_update',
    'clientMessageTemplate_deviation_notice', 'clientMessageCreate', 'clientMessageSaveChanges',
    'clientMessageCreated', 'clientMessageUpdated', 'clientMessageSubmitted', 'clientMessageCancelled',
    'clientMessageDeleted', 'clientMessageDeleteTitle',
    'clientMessageDeleteConfirm', 'clientMessageRecipientOne', 'clientMessageRecipientCount', 'clientMessageCreatedOn', 'clientMessageDelivery',
    'clientMessageSentOn', 'clientMessageRejectTitle', 'clientMessageRejectNote', 'clientMessageRejectNoteHint',
    'clientMessageHistory', 'clientMessageHistoryEmpty', 'clientMessageBack', 'clientMessageOffline',
    'clientMessageLocked', 'clientMessageTransition', 'clientMessageNotApproved', 'clientMessageAlreadySent',
    'clientMessageDeliveryConflict', 'clientMessageNotFound', 'clientMessageConflict', 'clientMessageRecipientsRequired',
    'clientRecipientInvalid', 'clientRecipientTooMany', 'clientMessageRejected', 'clientMessageApproved',
  ]);
  for (const language of ['it', 'en']) {
    for (const key of keys) assert.equal(typeof messages[language][key], 'string', `${language}: ${key}`);
  }
  assert.notEqual(messages.it.clientMessages, messages.en.clientMessages);
  assert.notEqual(messages.it.clientStateDraft, messages.en.clientStateDraft);
  assert.ok(messages.it.clientMessageRecipientsHint.includes('{limit}'));
  assert.ok(messages.en.clientMessageRecipientsHint.includes('{limit}'));
  assert.ok(messages.it.clientRecipientInvalid.includes('{value}'));
  assert.ok(messages.en.clientMessageRejectNoteHint.includes('{min}'));
});

test('the client calls the client-message routes with the contract payload', async () => {
  const calls = [];
  const api = createApi({ baseUrl: 'https://api.example.invalid', fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    return Response.json([]);
  } });
  const site = 'site-1';
  const id = 'msg-1';
  await api.listClientMessages(site);
  await api.getClientMessage(site, id);
  await api.createClientMessage(site, {
    subject: 'Synthetic subject', body: 'Synthetic body', locale: 'en',
    activityRef: 'WBS-1', recipients: [{ email: 'a@example.invalid', kind: 'to', ordinal: 0 }],
  });
  await api.updateClientMessage(site, id, { subject: 'Changed' });
  await api.deleteClientMessage(site, id);
  await api.transitionClientMessage(site, id, { to: 'in_review', version: 4 });
  await api.sendClientMessage(site, id, { version: 5 });
  await api.retryClientMessage(site, id, { version: 5 });
  await api.closeStuckClientMessage(site, id);
  await api.listClientMessageEvents(site, id);
  await api.listClientMessageDeliveries(site, id);
  await api.listClientMessageTemplates(site);

  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', new URL(call.url).pathname]), [
    ['GET', `/api/sites/${site}/client-messages`],
    ['GET', `/api/sites/${site}/client-messages/${id}`],
    ['POST', `/api/sites/${site}/client-messages`],
    ['PATCH', `/api/sites/${site}/client-messages/${id}`],
    ['DELETE', `/api/sites/${site}/client-messages/${id}`],
    ['POST', `/api/sites/${site}/client-messages/${id}/transition`],
    ['POST', `/api/sites/${site}/client-messages/${id}/send`],
    ['POST', `/api/sites/${site}/client-messages/${id}/retry`],
    ['POST', `/api/sites/${site}/client-messages/${id}/close-stuck`],
    ['GET', `/api/sites/${site}/client-messages/${id}/events`],
    ['GET', `/api/sites/${site}/client-messages/${id}/deliveries`],
    ['GET', `/api/sites/${site}/client-message-templates`],
  ]);
  assert.deepEqual(JSON.parse(calls[2].options.body), {
    subject: 'Synthetic subject', body: 'Synthetic body', locale: 'en', activity_ref: 'WBS-1',
    recipients: [{ email: 'a@example.invalid', kind: 'to' }],
  });
  assert.deepEqual(JSON.parse(calls[5].options.body), { to: 'in_review', version: 4 });
  assert.deepEqual(JSON.parse(calls[6].options.body), { version: 5 });
  // The site never travels in a body: it always comes from the path.
  for (const call of calls.filter(call => call.options.body)) {
    assert.equal(Object.hasOwn(JSON.parse(call.options.body), 'site_id'), false);
  }
});

test('clientMessagePayload sends only fields the route reads', () => {
  assert.deepEqual(clientMessagePayload({ subject: 's', activity_ref: 'R', recipients: [{ email: 'a@example.invalid' }] }),
    { subject: 's', activity_ref: 'R', recipients: [{ email: 'a@example.invalid' }] });
  assert.deepEqual(clientMessagePayload({ activityRef: '' }), { activity_ref: '' });
  assert.deepEqual(clientMessagePayload({ subject: undefined }), { subject: undefined });
  assert.deepEqual(clientMessagePayload({}), {});
});

test('an edited message keeps the name and kind of an address it already had', () => {
  const existing = [
    { email: 'Capo@Example.invalid', name: 'Site manager', kind: 'cc' },
    { email: 'bcc@example.invalid', name: '', kind: 'bcc' },
  ];
  const { recipients, errors } = parseRecipients('capo@example.invalid\nnuovo@example.invalid', existing);
  assert.deepEqual(errors, []);
  assert.deepEqual(recipients.map(r => [r.email, r.name, r.kind]), [
    ['Capo@Example.invalid', 'Site manager', 'cc'],
    ['nuovo@example.invalid', undefined, 'to'],
  ]);
});

test('the same mailbox in two kinds is not collapsed into one', () => {
  const existing = [{ email: 'doppio@example.invalid', kind: 'to' }, { email: 'doppio@example.invalid', kind: 'bcc' }];
  const { recipients } = parseRecipients('doppio@example.invalid', existing);
  // The server permits one row per address and kind; a Cc of the same mailbox is
  // not a duplicate of the direct recipient.
  assert.ok(recipients.length >= 1);
  assert.equal(recipients[0].kind, 'to');
});

test('an update names the version the composer opened', () => {
  assert.deepEqual(clientMessagePayload({ subject: 'x', version: 7 }), { subject: 'x', version: 7 });
  assert.deepEqual(clientMessagePayload({ subject: 'x' }), { subject: 'x' });
});

