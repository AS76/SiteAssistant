import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';

export const sha256Hex = value => createHash('sha256').update(value).digest('hex');

// Strict reader for the store-only ZIP profile used by the export writer.
// Checks the central directory, local headers, CRC32, sizes and absence of
// compression, extras, data descriptors and ZIP64 records.
export function readZipStore(input) {
  const buffer = Buffer.from(input);
  if (buffer.length < 22) throw new Error('ZIP is too short.');
  let eocd = -1;
  const lowest = Math.max(0, buffer.length - 22 - 0xffff);
  for (let index = buffer.length - 22; index >= lowest; index--) {
    if (buffer.readUInt32LE(index) !== 0x06054b50) continue;
    const commentLength = buffer.readUInt16LE(index + 20);
    if (index + 22 + commentLength === buffer.length) { eocd = index; break; }
  }
  if (eocd < 0) throw new Error('ZIP end of central directory not found.');
  if (buffer.readUInt16LE(eocd + 4) !== 0 || buffer.readUInt16LE(eocd + 6) !== 0) {
    throw new Error('Multi-disk ZIP is not supported.');
  }
  if (buffer.readUInt16LE(eocd + 8) !== buffer.readUInt16LE(eocd + 10)) {
    throw new Error('ZIP entry counts differ.');
  }
  const count = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const commentLength = buffer.readUInt16LE(eocd + 20);
  const comment = buffer.subarray(eocd + 22, eocd + 22 + commentLength).toString('utf8');
  const entries = [];
  let cursor = centralOffset;
  let previousLocalStart = -1;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('ZIP central directory entry is malformed.');
    }
    const madeBy = buffer.readUInt16LE(cursor + 4);
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const modTime = buffer.readUInt16LE(cursor + 12);
    const modDate = buffer.readUInt16LE(cursor + 14);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const size = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const entryCommentLength = buffer.readUInt16LE(cursor + 32);
    const diskStart = buffer.readUInt16LE(cursor + 34);
    const internalAttributes = buffer.readUInt16LE(cursor + 36);
    const externalAttributes = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString('utf8');
    cursor = nameStart + nameLength + extraLength + entryCommentLength;

    if (localOffset <= previousLocalStart) throw new Error('ZIP local entries are not sequential.');
    previousLocalStart = localOffset;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`ZIP local header is malformed for ${name}.`);
    }
    const localFlags = buffer.readUInt16LE(localOffset + 6);
    const localMethod = buffer.readUInt16LE(localOffset + 8);
    const localTime = buffer.readUInt16LE(localOffset + 10);
    const localDate = buffer.readUInt16LE(localOffset + 12);
    const localCrc = buffer.readUInt32LE(localOffset + 14);
    const localCompressed = buffer.readUInt32LE(localOffset + 18);
    const localSize = buffer.readUInt32LE(localOffset + 22);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const localName = buffer.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString('utf8');
    if (localName !== name) throw new Error(`ZIP local name differs for ${name}.`);
    if (method !== 0 || localMethod !== 0) throw new Error(`ZIP entry ${name} is not store-only.`);
    if (method !== localMethod || flags !== localFlags || modTime !== localTime || modDate !== localDate
        || expectedCrc !== localCrc || compressedSize !== localCompressed || size !== localSize) {
      throw new Error(`ZIP headers disagree for ${name}.`);
    }
    if (flags !== 0x0800) throw new Error(`ZIP entry ${name} does not carry UTF-8 flags.`);
    if (extraLength !== 0 || localExtraLength !== 0 || entryCommentLength !== 0) {
      throw new Error(`ZIP entry ${name} has unexpected extra data.`);
    }
    if (diskStart !== 0 || compressedSize !== size) throw new Error(`ZIP entry ${name} has invalid layout.`);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + size > buffer.length) throw new Error(`ZIP entry ${name} is truncated.`);
    const data = buffer.subarray(dataStart, dataStart + size);
    const actualCrc = crc32(data) >>> 0;
    if (actualCrc !== (expectedCrc >>> 0)) throw new Error(`ZIP entry ${name} CRC mismatch.`);
    entries.push({
      name, data, size, crc32: actualCrc, sha256: sha256Hex(data), method, flags, modTime, modDate,
      madeBy, internalAttributes, externalAttributes, localOffset, compressedSize,
    });
  }
  if (cursor !== centralOffset + centralSize) throw new Error('ZIP central directory size mismatch.');
  if (centralOffset + centralSize !== eocd) throw new Error('ZIP central directory overlaps end record.');
  let commentJson = null;
  if (comment) {
    try { commentJson = JSON.parse(comment); }
    catch { throw new Error('ZIP comment is not JSON.'); }
  }
  return { comment, commentJson, entries, count, centralSize, centralOffset };
}
