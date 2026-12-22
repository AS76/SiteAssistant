// Minimal streaming ZIP writer, store-only (method 0), no ZIP64, no data
// descriptors, fixed 1980-01-01 timestamp and UTF-8 names. The archive is never
// concatenated in memory: callers consume the yielded chunks.
import { crc32 as zlibCrc32 } from 'node:zlib';

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const VERSION = 20;
const FLAGS_UTF8 = 0x0800;
const DOS_TIME = 0;
const DOS_DATE = ((1980 - 1980) << 9) | (1 << 5) | 1;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

const fail = message => { throw new RangeError(message); };

function localHeader({ nameLength, crc, size }) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL_SIGNATURE, 0);
  header.writeUInt16LE(VERSION, 4);
  header.writeUInt16LE(FLAGS_UTF8, 6);
  header.writeUInt16LE(0, 8);
  header.writeUInt16LE(DOS_TIME, 10);
  header.writeUInt16LE(DOS_DATE, 12);
  header.writeUInt32LE(crc >>> 0, 14);
  header.writeUInt32LE(size >>> 0, 18);
  header.writeUInt32LE(size >>> 0, 22);
  header.writeUInt16LE(nameLength, 26);
  header.writeUInt16LE(0, 28);
  return header;
}

function centralHeader({ nameLength, crc, size, localOffset }) {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL_SIGNATURE, 0);
  header.writeUInt16LE(VERSION, 4);
  header.writeUInt16LE(VERSION, 6);
  header.writeUInt16LE(FLAGS_UTF8, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(DOS_TIME, 12);
  header.writeUInt16LE(DOS_DATE, 14);
  header.writeUInt32LE(crc >>> 0, 16);
  header.writeUInt32LE(size >>> 0, 20);
  header.writeUInt32LE(size >>> 0, 24);
  header.writeUInt16LE(nameLength, 28);
  header.writeUInt16LE(0, 30);
  header.writeUInt16LE(0, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(0, 36);
  header.writeUInt32LE(0, 38);
  header.writeUInt32LE(localOffset >>> 0, 42);
  return header;
}

export function zipComment({ exportId, generatedAt }) {
  return JSON.stringify({ export_id: exportId, generated_at: generatedAt });
}

// entries: [{ name, data }] for in-memory parts or
// [{ name, size, crc32, open: async () => AsyncIterable<Buffer> }] for streamed parts.
export async function* zipStoreChunks(entries, { comment = '' } = {}) {
  const commentBytes = Buffer.from(String(comment ?? ''), 'utf8');
  if (commentBytes.length > MAX_UINT16) fail('ZIP comment is too long.');
  if (!Array.isArray(entries) || entries.length > MAX_UINT16) fail('ZIP contains too many entries.');
  let offset = 0;
  const central = [];
  let centralSize = 0;
  const seen = new Set();

  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string' || !entry.name) fail('ZIP entry name is required.');
    if (seen.has(entry.name)) fail(`Duplicate ZIP entry: ${entry.name}`);
    seen.add(entry.name);
    const nameBytes = Buffer.from(entry.name, 'utf8');
    if (nameBytes.length > MAX_UINT16) fail('ZIP entry name is too long.');
    let size, crc, source = null;
    if (entry.data !== undefined) {
      const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
      size = data.length;
      crc = zlibCrc32(data) >>> 0;
      source = [data];
    } else {
      size = Number(entry.size);
      crc = Number(entry.crc32) >>> 0;
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_UINT32) fail('ZIP entry size is out of range.');
    }
    if (offset + 30 + nameBytes.length + size > MAX_UINT32) fail('ZIP archive exceeds 4 GiB.');
    const localOffset = offset;
    const header = localHeader({ nameLength: nameBytes.length, crc, size });
    yield header;
    yield nameBytes;
    offset += header.length + nameBytes.length;

    let actualSize = 0;
    let actualCrc = 0;
    if (source) {
      for (const chunk of source) {
        if (!chunk.length) continue;
        actualCrc = zlibCrc32(chunk, actualCrc) >>> 0;
        actualSize += chunk.length;
        yield chunk;
        offset += chunk.length;
      }
    } else {
      if (typeof entry.open !== 'function') fail('Streamed ZIP entry requires open().');
      let stream = null;
      try {
        stream = await entry.open();
        if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') fail('ZIP entry stream is not readable.');
        for await (const raw of stream) {
          const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
          if (!chunk.length) continue;
          actualCrc = zlibCrc32(chunk, actualCrc) >>> 0;
          actualSize += chunk.length;
          if (actualSize > size) fail('ZIP entry stream exceeds its declared size.');
          yield chunk;
          offset += chunk.length;
        }
      } finally {
        if (stream && typeof stream.destroy === 'function') stream.destroy();
      }
    }
    if (actualSize !== size || actualCrc !== (crc >>> 0)) {
      fail('ZIP entry content changed while streaming.');
    }
    const directoryEntry = Buffer.concat([
      centralHeader({ nameLength: nameBytes.length, crc, size, localOffset }), nameBytes,
    ]);
    central.push(directoryEntry);
    centralSize += directoryEntry.length;
  }

  if (offset + centralSize + 22 + commentBytes.length > MAX_UINT32) fail('ZIP archive exceeds 4 GiB.');
  const centralOffset = offset;
  for (const directoryEntry of central) yield directoryEntry;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOffset, 16);
  end.writeUInt16LE(commentBytes.length, 20);
  yield end;
  if (commentBytes.length) yield commentBytes;
}
