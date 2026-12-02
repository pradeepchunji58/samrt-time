import sharp from 'sharp';
import type { FileStorage, StoredFileMeta } from './onboarding.ts';

export const MAX_COMPANY_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB
export const COMPANY_LOGO_MAX_DIMENSION = 256;

export type AllowedLogoMime = 'image/png' | 'image/jpeg' | 'image/webp';

export class LogoValidationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = 'INVALID_LOGO') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function normalizeDeclaredLogoMime(raw?: string): AllowedLogoMime | null {
  if (!raw) return null;
  const clean = raw.split(';')[0].trim().toLowerCase();
  if (clean === 'image/png') return 'image/png';
  if (clean === 'image/jpeg' || clean === 'image/jpg') return 'image/jpeg';
  if (clean === 'image/webp') return 'image/webp';
  return null;
}

/**
 * Verifies magic bytes directly from binary header so spoofed Content-Type or file extensions are rejected.
 */
export function detectLogoMimeFromBytes(buffer: Buffer): AllowedLogoMime | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export async function processAndStoreCompanyLogo(params: {
  companyId: string;
  originalName: string;
  declaredMimeType?: string;
  buffer: Buffer;
  fileStorage: FileStorage;
}): Promise<{ meta: StoredFileMeta; width: number; height: number }> {
  const { buffer, declaredMimeType } = params;
  if (!buffer || buffer.length === 0) {
    throw new LogoValidationError('Logo file cannot be empty', 400, 'EMPTY_LOGO');
  }
  if (buffer.length > MAX_COMPANY_LOGO_BYTES) {
    throw new LogoValidationError('Logo file size must not exceed 2 MB', 400, 'LOGO_TOO_LARGE');
  }

  const detectedMime = detectLogoMimeFromBytes(buffer);
  if (!detectedMime) {
    throw new LogoValidationError(
      'Invalid image file content. Only PNG, JPG, and WebP images are supported.',
      400,
      'INVALID_IMAGE_CONTENT',
    );
  }

  if (declaredMimeType) {
    const cleanDeclared = declaredMimeType.split(';')[0].trim().toLowerCase();
    if (cleanDeclared && cleanDeclared !== 'application/octet-stream') {
      const normalized = normalizeDeclaredLogoMime(cleanDeclared);
      if (!normalized) {
        throw new LogoValidationError(
          'Unsupported image type. Allowed formats: PNG, JPG, WebP.',
          400,
          'UNSUPPORTED_IMAGE_TYPE',
        );
      }
      if (normalized !== detectedMime) {
        throw new LogoValidationError(
          'Uploaded file content does not match its declared image type.',
          400,
          'MIME_MISMATCH',
        );
      }
    }
  }

  let resizedBuffer: Buffer;
  let width = COMPANY_LOGO_MAX_DIMENSION;
  let height = COMPANY_LOGO_MAX_DIMENSION;
  try {
    const pipeline = sharp(buffer, { limitInputPixels: 16_000_000 })
      .rotate()
      .resize({
        width: COMPANY_LOGO_MAX_DIMENSION,
        height: COMPANY_LOGO_MAX_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      });

    const output =
      detectedMime === 'image/png'
        ? await pipeline.png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true })
        : detectedMime === 'image/webp'
          ? await pipeline.webp({ quality: 88 }).toBuffer({ resolveWithObject: true })
          : await pipeline.jpeg({ quality: 88, mozjpeg: true }).toBuffer({ resolveWithObject: true });

    resizedBuffer = output.data;
    width = output.info.width;
    height = output.info.height;
  } catch {
    throw new LogoValidationError(
      'Image could not be decoded as a valid PNG, JPG, or WebP.',
      400,
      'CORRUPT_IMAGE',
    );
  }

  const meta = await params.fileStorage.put({
    companyId: params.companyId,
    ownerInvitationId: `company-logo:${params.companyId}`,
    purpose: 'company_logo',
    originalName: params.originalName || 'company-logo',
    mimeType: detectedMime,
    buffer: resizedBuffer,
  });

  return { meta, width, height };
}
