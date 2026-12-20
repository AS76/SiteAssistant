// Synthetic attachment media shared by the demo datasets.
//
// Every FITT media entry is a deterministic text attachment: a stable filename,
// a text body that names the filename and the synthetic prompt, the byte size,
// the SHA-256 of exactly those bytes and a `synthetic/fitt/<site>/<kind>/<name>`
// locator. The body is never a photograph and never carries personal data.
//
// The same module owns the generic materialisation contract: the rows and the
// declared objects are built from one identity, and `--upload-attachments`
// writes those exact bytes to object storage. Northline and FITT therefore share
// one implementation instead of two that can drift.
import { createHash } from 'node:crypto';

const NS = 'siteassistant:fitt-media:v1';
export const MEDIA_MIME = 'text/plain';
const PLACEHOLDER_LINE = 'This file is a synthetic text placeholder for the demo; it is not a photograph.';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const mediaId = (...parts) => {
  const hash = createHash('sha1').update([NS, ...parts].join(':')).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
};

// The plan is registered by the FITT generator, which owns the entity ids. This
// module never re-derives them: a diary or HSE identity rule lives in one place.
let declaredPlan = [];

export function declareMediaPlan(entries) {
  declaredPlan = [...entries];
}

export const mediaFilename = entry => `${entry.site}-${entry.kind}-${String(entry.index + 1).padStart(3, '0')}.txt`;

export const mediaLocator = entry => `synthetic/fitt/${entry.site}/${entry.kind}/${mediaFilename(entry)}`;

export const mediaBody = entry => [
  `${entry.site} ${entry.kind} media ${String(entry.index + 1).padStart(3, '0')} - synthetic placeholder`,
  `Filename: ${mediaFilename(entry)}`,
  `Prompt: ${entry.prompt}`,
  PLACEHOLDER_LINE,
  '',
].join('\n');

// The row id is derived from the same identity as the filename, so a reapply
// addresses the same row and a second row can never describe one object.
export const fittMediaAttachmentId = entry => mediaId('attachment', entry.site, entry.kind, entry.index);

// The object descriptor is what the materialiser uploads: the declared text
// bytes, their locator and their MIME type.
export const fittMediaObject = entry => ({
  sample: mediaBody(entry),
  storageLocator: mediaLocator(entry),
  mime: MEDIA_MIME,
});

// Pure builder: no side effect, no clock, no storage. `createdAt` and the owner
// are passed by the generator so the row follows the same reference-day shift as
// the diary or HSE row it belongs to.
export function fittMediaAttachment(entry, { siteId, uploadedBy, createdAt }) {
  const object = fittMediaObject(entry);
  const body = Buffer.from(object.sample, 'utf8');
  return {
    row: {
      id: fittMediaAttachmentId(entry),
      site_id: siteId,
      entity_type: entry.entity_type,
      entity_id: entry.entity_id,
      filename: mediaFilename(entry),
      mime: MEDIA_MIME,
      size: body.length,
      content_sha256: sha256(body),
      storage_locator: object.storageLocator,
      uploaded_by: uploadedBy,
      created_at: createdAt,
    },
    object,
  };
}

// Locators the FITT generator declares. A row without an object is an attachment
// the demo cannot open; an object without a row is an orphan upload.
export const declaredAttachmentLocators = () => declaredPlan.map(mediaLocator);

export const declaredAttachmentObjects = () => declaredPlan.map(fittMediaObject);

// The declared-locator contract. It answers one question before an upload: does
// every persisted row name exactly one declared object, and does every declared
// object have exactly one row? Duplicate locators fail here too, because two
// rows or two objects sharing a locator would overwrite each other in storage.
export function assertAttachmentContract({ rows, objects, label = 'attachment' }) {
  const declared = new Map();
  for (const object of objects) {
    if (declared.has(object.storageLocator)) {
      throw new Error(`${label} contract: duplicate declared locator ${object.storageLocator}`);
    }
    declared.set(object.storageLocator, object);
  }
  const persisted = new Map();
  for (const row of rows) {
    if (persisted.has(row.storage_locator)) {
      throw new Error(`${label} contract: duplicate row locator ${row.storage_locator}`);
    }
    persisted.set(row.storage_locator, row);
  }
  const rowsWithoutObject = [...persisted.keys()].filter(locator => !declared.has(locator));
  if (rowsWithoutObject.length) {
    throw new Error(`${label} contract: ${rowsWithoutObject.length} row(s) without a declared object, first: ${rowsWithoutObject[0]}`);
  }
  const objectsWithoutRow = [...declared.keys()].filter(locator => !persisted.has(locator));
  if (objectsWithoutRow.length) {
    throw new Error(`${label} contract: ${objectsWithoutRow.length} declared object(s) without a row, first: ${objectsWithoutRow[0]}`);
  }
  for (const [locator, row] of persisted) {
    if (row.content_sha256 === undefined) continue;
    if (row.content_sha256 !== sha256(Buffer.from(declared.get(locator).sample, 'utf8'))) {
      throw new Error(`${label} contract: row bytes drifted from the declared object at ${locator}`);
    }
  }
}

const readAll = async stream => {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
};

export async function materialiseAttachmentObjects({ storage, objects = [], persistedSha256 = new Map() }) {
  let created = 0;
  let existing = 0;
  let skipped = 0;
  const drifted = [];
  for (const object of objects) {
    const body = Buffer.from(object.sample, 'utf8');
    const digest = createHash('sha256').update(body).digest('hex');
    // Without a row the object would be an orphan: `--reset` removes the rows
    // first, so only what exists is uploaded.
    if (!persistedSha256.has(object.storageLocator)) {
      skipped += 1;
      continue;
    }
    // The row is the contract: if the content hash changed after seeding (apply
    // only updates the target and clock of an existing row) today's bytes no
    // longer match the row, and uploading them would make the download disagree
    // with its sha256.
    if (persistedSha256.get(object.storageLocator) !== digest) {
      drifted.push(object.storageLocator);
      continue;
    }
    try {
      await storage.put(object.storageLocator, body, { mime: object.mime, sha256: digest });
      created += 1;
    } catch (error) {
      // put uses if-none-match: 412 means the object already exists.
      if (error?.code !== 'STORAGE_CONFLICT') throw error;
      // Metadata is not enough: an object may carry none, or another version.
      // Download it and recompute the hash over the real bytes.
      const stored = createHash('sha256').update(await readAll(await storage.get(object.storageLocator))).digest('hex');
      if (stored !== digest) {
        throw new Error(`Object already present with different bytes: ${object.storageLocator}`);
      }
      existing += 1;
    }
  }
  if (drifted.length) {
    throw new Error(`Fixture rows drifted from the seed sample (${drifted.length}): ${drifted.slice(0, 3).join(', ')}`);
  }
  return { created, existing, skipped };
}
