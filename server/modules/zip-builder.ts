import crypto from 'node:crypto';
import zlib from 'node:zlib';

export interface ZipEntryInput {
  name: string;
  content: Buffer | string;
  mtime?: Date;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(d: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, d.getUTCFullYear());
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hours = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = Math.floor(d.getUTCSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

export function sha256HexBuffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function buildZipBuffer(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/^\/+/, '').replace(/\\/g, '/');
    const nameBuf = Buffer.from(cleanName, 'utf8');
    const rawData = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8');
    const compressed = zlib.deflateRawSync(rawData, { level: 6 });
    const useDeflate = compressed.length < rawData.length;
    const payload = useDeflate ? compressed : rawData;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(rawData);
    const { dosTime, dosDate } = toDosTimeDate(entry.mtime ?? new Date());
    const utf8Flag = 0x0800;

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(utf8Flag, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(utf8Flag, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

export interface ZipArchiveEntry {
  name: string;
  isDirectory: boolean;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ZipInspectionResult {
  valid: boolean;
  entries: ZipArchiveEntry[];
  error?: string;
}

/**
 * Pure-Node ZIP central directory reader supporting standard PKZIP and ZIP64 headers.
 * Reads metadata only (never inflates payloads) so archives up to 200 MB validate in milliseconds.
 */
export function inspectZipArchive(buf: Buffer): ZipInspectionResult {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    return { valid: false, entries: [], error: 'File is not a valid ZIP archive.' };
  }
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) {
    return { valid: false, entries: [], error: 'Invalid ZIP signature (expected PK header).' };
  }

  // Locate End of Central Directory (0x06054b50) scanning backwards from EOF (max comment 65535 bytes)
  const minOffset = Math.max(0, buf.length - (22 + 65535));
  let eocdOffset = -1;
  for (let pos = buf.length - 22; pos >= minOffset; pos -= 1) {
    if (
      buf[pos] === 0x50 &&
      buf[pos + 1] === 0x4b &&
      buf[pos + 2] === 0x05 &&
      buf[pos + 3] === 0x06
    ) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) {
        eocdOffset = pos;
        break;
      }
    }
  }

  if (eocdOffset < 0) {
    return { valid: false, entries: [], error: 'ZIP End of Central Directory record not found.' };
  }

  let totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let centralDirSize = buf.readUInt32LE(eocdOffset + 12);
  let centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  // Check for ZIP64 End of Central Directory Locator immediately preceding EOCD
  if (
    eocdOffset >= 20 &&
    buf.readUInt32LE(eocdOffset - 20) === 0x07064b50
  ) {
    const zip64EocdOffset = Number(buf.readBigUInt64LE(eocdOffset - 12));
    if (
      Number.isFinite(zip64EocdOffset) &&
      zip64EocdOffset >= 0 &&
      zip64EocdOffset + 56 <= eocdOffset &&
      buf.readUInt32LE(zip64EocdOffset) === 0x06064b50
    ) {
      const total64 = Number(buf.readBigUInt64LE(zip64EocdOffset + 32));
      const size64 = Number(buf.readBigUInt64LE(zip64EocdOffset + 40));
      const offset64 = Number(buf.readBigUInt64LE(zip64EocdOffset + 48));
      if (totalEntries === 0xffff) totalEntries = total64;
      if (centralDirSize === 0xffffffff) centralDirSize = size64;
      if (centralDirOffset === 0xffffffff) centralDirOffset = offset64;
    }
  }

  if (
    centralDirOffset < 0 ||
    centralDirSize < 0 ||
    centralDirOffset + centralDirSize > eocdOffset
  ) {
    return { valid: false, entries: [], error: 'Corrupted ZIP central directory bounds.' };
  }

  const entries: ZipArchiveEntry[] = [];
  let cursor = centralDirOffset;
  const centralDirEnd = centralDirOffset + centralDirSize;

  while (cursor < centralDirEnd) {
    if (cursor + 46 > centralDirEnd || buf.readUInt32LE(cursor) !== 0x02014b50) {
      return { valid: false, entries: [], error: 'Corrupted ZIP central directory entry.' };
    }
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const entryCrc = buf.readUInt32LE(cursor + 16);
    let compressedSize = buf.readUInt32LE(cursor + 20);
    let uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttrs = buf.readUInt32LE(cursor + 38);
    let localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > centralDirEnd) {
      return { valid: false, entries: [], error: 'Truncated ZIP central directory entry.' };
    }

    const nameEncoding: BufferEncoding = flags & 0x0800 ? 'utf8' : 'latin1';
    const rawName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString(nameEncoding);

    // Inspect ZIP64 extra field if needed
    if (
      (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) &&
      extraLen >= 4
    ) {
      let exPos = cursor + 46 + nameLen;
      const exEnd = exPos + extraLen;
      while (exPos + 4 <= exEnd) {
        const headerId = buf.readUInt16LE(exPos);
        const dataSize = buf.readUInt16LE(exPos + 2);
        const dataStart = exPos + 4;
        if (dataStart + dataSize > exEnd) break;
        if (headerId === 0x0001) {
          let ptr = dataStart;
          if (uncompressedSize === 0xffffffff && ptr + 8 <= dataStart + dataSize) {
            uncompressedSize = Number(buf.readBigUInt64LE(ptr));
            ptr += 8;
          }
          if (compressedSize === 0xffffffff && ptr + 8 <= dataStart + dataSize) {
            compressedSize = Number(buf.readBigUInt64LE(ptr));
            ptr += 8;
          }
          if (localHeaderOffset === 0xffffffff && ptr + 8 <= dataStart + dataSize) {
            localHeaderOffset = Number(buf.readBigUInt64LE(ptr));
          }
          break;
        }
        exPos = dataStart + dataSize;
      }
    }

    const isDir = rawName.endsWith('/') || (externalAttrs & 0x10) !== 0;
    entries.push({
      name: rawName,
      isDirectory: isDir,
      method,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor = recordEnd;
  }

  if (entries.length !== totalEntries && totalEntries > 0) {
    return { valid: false, entries: [], error: 'ZIP entry count mismatch.' };
  }

  return { valid: true, entries };
}

export interface SingleApkZipValidation {
  ok: boolean;
  apkEntryName?: string;
  apkUncompressedSize?: number;
  error?: string;
}

export function validateSingleApkZip(buf: Buffer): SingleApkZipValidation {
  const inspection = inspectZipArchive(buf);
  if (!inspection.valid) {
    return { ok: false, error: inspection.error || 'Invalid ZIP archive.' };
  }

  for (const entry of inspection.entries) {
    const normalized = entry.name.replace(/\\/g, '/');
    if (
      !normalized ||
      normalized.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalized) ||
      normalized.split('/').some((seg) => seg === '..')
    ) {
      return { ok: false, error: `Unsafe entry path detected inside ZIP: "${entry.name}".` };
    }
  }

  const fileEntries = inspection.entries.filter((e) => !e.isDirectory);
  if (fileEntries.length === 0) {
    return { ok: false, error: 'The ZIP archive is empty. It must contain exactly one .apk file.' };
  }
  if (fileEntries.length !== 1) {
    return {
      ok: false,
      error: `The ZIP archive must contain only a single .apk file (found ${fileEntries.length} files). Remove any README, checksum, or extra files.`,
    };
  }

  const onlyFile = fileEntries[0];
  const baseName = onlyFile.name.replace(/\\/g, '/').split('/').pop() || '';
  if (!baseName.toLowerCase().endsWith('.apk')) {
    return {
      ok: false,
      error: `Expected a single .apk file inside the ZIP archive, but found "${baseName}".`,
    };
  }
  if (onlyFile.uncompressedSize <= 0) {
    return { ok: false, error: `APK entry "${baseName}" inside the ZIP archive is empty.` };
  }
  if (onlyFile.localHeaderOffset + 30 > buf.length || buf.readUInt32LE(onlyFile.localHeaderOffset) !== 0x04034b50) {
    return { ok: false, error: 'APK local file header inside ZIP is corrupted.' };
  }

  return {
    ok: true,
    apkEntryName: baseName,
    apkUncompressedSize: onlyFile.uncompressedSize,
  };
}

