import { getOptionalSharp, inspectImageDimensionsFromBytes } from './sharp-loader.ts';
import type { FileStorage, StoredFileMeta } from './onboarding.ts';

export const MAX_COMPANY_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB
export const COMPANY_LOGO_MAX_DIMENSION = 256;

export type AllowedLogoMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml';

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
  if (clean === 'image/svg+xml' || clean === 'image/svg') return 'image/svg+xml';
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
  const head = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('utf8').trimStart();
  if (/^(<\?xml[\s\S]*?\?>\s*)?(<!DOCTYPE\s+svg[\s\S]*?>\s*)?<svg[\s>]/i.test(head)) {
    return 'image/svg+xml';
  }
  return null;
}

export function sanitizeSvgLogoBuffer(buffer: Buffer): Buffer {
  const raw = buffer.toString('utf8');
  if (
    /<script[\s>]/i.test(raw) ||
    /<foreignObject[\s>]/i.test(raw) ||
    /<iframe[\s>]/i.test(raw) ||
    /<!ENTITY/i.test(raw) ||
    /on[a-z]+\s*=/i.test(raw) ||
    /javascript:/i.test(raw) ||
    /(?:xlink:)?href\s*=\s*["']\s*(?:https?:|data:text\/html)/i.test(raw)
  ) {
    throw new LogoValidationError(
      'SVG logo contains disallowed active scripts or external references.',
      400,
      'UNSAFE_SVG_CONTENT',
    );
  }
  const stripped = raw
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .trim();
  if (!/<svg[\s>][\s\S]*<\/svg>\s*$/i.test(stripped)) {
    throw new LogoValidationError('Invalid SVG markup.', 400, 'INVALID_IMAGE_CONTENT');
  }
  return Buffer.from(stripped, 'utf8');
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
      'Invalid image file content. Only PNG, JPG, WebP, and SVG images are supported.',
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
          'Unsupported image type. Allowed formats: PNG, JPG, WebP, SVG.',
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

  let storedBuffer: Buffer;
  let width = COMPANY_LOGO_MAX_DIMENSION;
  let height = COMPANY_LOGO_MAX_DIMENSION;
  let warning: string | undefined;
  const sharpFn = await getOptionalSharp();

  if (detectedMime === 'image/svg+xml') {
    const cleanSvg = sanitizeSvgLogoBuffer(buffer);
    if (sharpFn) {
      try {
        const meta = await sharpFn(cleanSvg, { density: 180 }).metadata();
        width = Math.min(COMPANY_LOGO_MAX_DIMENSION, meta.width || COMPANY_LOGO_MAX_DIMENSION);
        height = Math.min(COMPANY_LOGO_MAX_DIMENSION, meta.height || COMPANY_LOGO_MAX_DIMENSION);
      } catch {
        throw new LogoValidationError('SVG logo could not be rendered safely.', 400, 'CORRUPT_IMAGE');
      }
    } else {
      const dims = inspectImageDimensionsFromBytes(cleanSvg, 'image/svg+xml');
      if (dims) {
        width = Math.min(COMPANY_LOGO_MAX_DIMENSION, dims.width);
        height = Math.min(COMPANY_LOGO_MAX_DIMENSION, dims.height);
      }
    }
    storedBuffer = cleanSvg;
  } else if (sharpFn) {
    try {
      const pipeline = sharpFn(buffer, { limitInputPixels: 16_000_000 })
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

      storedBuffer = output.data;
      width = output.info.width;
      height = output.info.height;
    } catch {
      throw new LogoValidationError(
        'Image could not be decoded as a valid PNG, JPG, or WebP.',
        400,
        'CORRUPT_IMAGE',
      );
    }
  } else {
    const dims = inspectImageDimensionsFromBytes(buffer, detectedMime);
    if (!dims) {
      throw new LogoValidationError(
        'Image could not be decoded as a valid PNG, JPG, or WebP.',
        400,
        'CORRUPT_IMAGE',
      );
    }
    storedBuffer = buffer;
    width = dims.width;
    height = dims.height;
    warning = 'Optional native image resizer (sharp) is unavailable on this host; stored original logo without server-side resizing.';
  }

  const meta = await params.fileStorage.put({
    companyId: params.companyId,
    ownerInvitationId: `company-logo:${params.companyId}`,
    purpose: 'company_logo',
    originalName: params.originalName || 'company-logo',
    mimeType: detectedMime,
    buffer: storedBuffer,
  });

  return { meta, width, height, ...(warning ? { warning } : {}) } as {
    meta: StoredFileMeta;
    width: number;
    height: number;
    warning?: string;
  };
}

/**
 * Reads company logo directly from FileStorage (or data URL) on the server,
 * renders SVG/WebP/PNG/JPEG to monochrome grayscale PNG bytes safe for direct PDF embedding.
 */
export async function loadCompanyLogoGrayscalePng(params: {
  company?: {
    id: string;
    logoFileId?: string;
    logoDataUrl?: string;
  } | null;
  fileStorage?: FileStorage;
  maxWidth?: number;
  maxHeight?: number;
}): Promise<Buffer | null> {
  const { company, fileStorage } = params;
  if (!company) return null;

  let rawBytes: Buffer | null = null;
  if (company.logoFileId && fileStorage) {
    const meta = fileStorage.getMeta(company.logoFileId);
    if (meta && meta.companyId === company.id) {
      rawBytes = await fileStorage.get(meta).catch(() => null);
    }
  }

  if (!rawBytes && company.logoDataUrl) {
    const match = company.logoDataUrl.match(/^data:([^;]+);base64,(.+)$/i);
    if (match) {
      rawBytes = Buffer.from(match[2], 'base64');
    } else if (/^data:image\/svg\+xml[^,]*,/i.test(company.logoDataUrl)) {
      const commaIdx = company.logoDataUrl.indexOf(',');
      if (commaIdx >= 0) {
        rawBytes = Buffer.from(decodeURIComponent(company.logoDataUrl.slice(commaIdx + 1)), 'utf8');
      }
    }
  }

  if (!rawBytes || rawBytes.length === 0) return null;

  const sharpFn = await getOptionalSharp();
  if (!sharpFn) {
    const mime = detectLogoMimeFromBytes(rawBytes);
    // PDFKit natively embeds PNG and JPEG without requiring sharp
    if (mime === 'image/png' || mime === 'image/jpeg') {
      return rawBytes;
    }
    return null;
  }

  try {
    const maxW = params.maxWidth ?? 180;
    const maxH = params.maxHeight ?? 72;
    return await sharpFn(rawBytes, { density: 180, limitInputPixels: 16_000_000 })
      .resize({ width: maxW, height: maxH, fit: 'inside', withoutEnlargement: true })
      .grayscale()
      .flatten({ background: '#ffffff' })
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}
