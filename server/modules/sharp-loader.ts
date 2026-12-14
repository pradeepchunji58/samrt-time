import type { AllowedLogoMime } from './company-logo.ts';

type SharpFactory = (typeof import('sharp'))['default'];

let sharpResolved = false;
let cachedSharp: SharpFactory | null = null;
let warnedMissingSharp = false;

export async function getOptionalSharp(): Promise<SharpFactory | null> {
  if (sharpResolved) return cachedSharp;
  try {
    const mod = await import('sharp');
    cachedSharp = (mod?.default ?? (mod as unknown as SharpFactory)) || null;
  } catch {
    cachedSharp = null;
  }
  sharpResolved = true;
  if (!cachedSharp && !warnedMissingSharp) {
    warnedMissingSharp = true;
    console.warn(
      '[media] Optional native module "sharp" is not installed; image uploads will use pure-JS validation without server-side resizing.',
    );
  }
  return cachedSharp;
}

export interface InspectedImageDimensions {
  width: number;
  height: number;
}

export function inspectImageDimensionsFromBytes(
  buffer: Buffer,
  mimeType: AllowedLogoMime | 'image/jpeg' | 'image/png' | 'image/webp' | 'image/svg+xml',
): InspectedImageDimensions | null {
  if (!buffer || buffer.length < 12) return null;

  if (mimeType === 'image/png') {
    if (
      buffer.length >= 24 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer.subarray(12, 16).toString('ascii') === 'IHDR'
    ) {
      const width = buffer.readUInt32BE(16);
      const height = buffer.readUInt32BE(20);
      if (width > 0 && height > 0) return { width, height };
    }
    return null;
  }

  if (mimeType === 'image/jpeg') {
    if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
    let offset = 2;
    while (offset + 4 <= buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < buffer.length && buffer[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= buffer.length) break;
      const marker = buffer[offset];
      offset += 1;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        continue;
      }
      if (offset + 2 > buffer.length) break;
      const segmentLen = buffer.readUInt16BE(offset);
      if (segmentLen < 2 || offset + segmentLen > buffer.length) break;
      if (
        marker === 0xc0 ||
        marker === 0xc1 ||
        marker === 0xc2 ||
        marker === 0xc3 ||
        marker === 0xc5 ||
        marker === 0xc6 ||
        marker === 0xc7 ||
        marker === 0xc9 ||
        marker === 0xca ||
        marker === 0xcb ||
        marker === 0xcd ||
        marker === 0xce ||
        marker === 0xcf
      ) {
        if (offset + 7 <= buffer.length) {
          const height = buffer.readUInt16BE(offset + 3);
          const width = buffer.readUInt16BE(offset + 5);
          if (width > 0 && height > 0) return { width, height };
        }
        return null;
      }
      offset += segmentLen;
    }
    return null;
  }

  if (mimeType === 'image/webp') {
    if (
      buffer.length < 30 ||
      buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
      buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
    ) {
      return null;
    }
    const chunkHeader = buffer.subarray(12, 16).toString('ascii');
    if (chunkHeader === 'VP8X' && buffer.length >= 30) {
      const width = 1 + buffer.readUIntLE(24, 3);
      const height = 1 + buffer.readUIntLE(27, 3);
      return { width, height };
    }
    if (chunkHeader === 'VP8 ' && buffer.length >= 30) {
      const width = buffer.readUInt16LE(26) & 0x3fff;
      const height = buffer.readUInt16LE(28) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    }
    if (chunkHeader === 'VP8L' && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { width, height };
    }
    return null;
  }

  if (mimeType === 'image/svg+xml') {
    const text = buffer.toString('utf8', 0, Math.min(buffer.length, 4096));
    const viewBoxMatch = /viewBox\s*=\s*["'][\d.\-]+\s+[\d.\-]+\s+([\d.]+)\s+([\d.]+)["']/i.exec(text);
    if (viewBoxMatch) {
      const width = Math.round(Number(viewBoxMatch[1]));
      const height = Math.round(Number(viewBoxMatch[2]));
      if (width > 0 && height > 0) return { width, height };
    }
    const wMatch = /\bwidth\s*=\s*["']([\d.]+)/i.exec(text);
    const hMatch = /\bheight\s*=\s*["']([\d.]+)/i.exec(text);
    if (wMatch && hMatch) {
      const width = Math.round(Number(wMatch[1]));
      const height = Math.round(Number(hMatch[1]));
      if (width > 0 && height > 0) return { width, height };
    }
    return { width: 256, height: 256 };
  }

  return null;
}
