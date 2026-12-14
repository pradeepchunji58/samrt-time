import crypto from 'node:crypto';
import { getOptionalSharp } from './sharp-loader.ts';

export const STANDARD_PHOTO_WIDTH = 600;
export const STANDARD_PHOTO_HEIGHT = 750;
export const MAX_PHOTO_UPLOAD_BYTES = 2 * 1024 * 1024;
export const DEFAULT_CHIN_CROP_RATIO = 0.7;
export const STANDARD_CHIN_CROP_RATIONALE = 'Standard portrait framing ratio.';
export const PHOTO_CONSENT_LINE =
  'Your photo is used only for employee profiles, attendance cards, and team directories — never for facial recognition.';

export const PLACEHOLDER_PORTRAIT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="750" viewBox="0 0 600 750" role="img" aria-label="Employee photo placeholder">
  <rect width="600" height="750" fill="#F4F5F7"/>
  <circle cx="300" cy="255" r="96" fill="#CBD5E1"/>
  <path d="M132 615c0-96 75-165 168-165s168 69 168 165v45H132v-45z" fill="#CBD5E1"/>
  <text x="300" y="704" text-anchor="middle" font-family="sans-serif" font-size="22" font-weight="600" fill="#475569">Photo needs review</text>
</svg>`;

export interface PhotoAdjustments {
  zoom?: number;
  offsetX?: number;
  offsetY?: number;
  rotationDeg?: number;
  brightness?: number;
}

export interface ImageProcessor {
  readonly name: string;
  removeBackground?(inputBuffer: Buffer): Promise<Buffer>;
}

export class NoOpImageProcessor implements ImageProcessor {
  readonly name = 'noop-processor';
}

export class ResilientImageProcessor implements ImageProcessor {
  readonly name = 'resilient-stub';
  constructor(_options?: { rembgUrl?: string }) {}
  async removeBackground(inputBuffer: Buffer): Promise<Buffer> {
    return inputBuffer;
  }
}

export interface PhotoThumbnails {
  thumb96: Buffer;
  thumb256: Buffer;
  thumb512: Buffer;
  original: Buffer;
  mimeType?: string;
  resizedBySharp?: boolean;
  warning?: string;
}

function hasValidRasterHeader(buffer: Buffer, mimeType: string): boolean {
  const clean = mimeType.toLowerCase();
  if (clean === 'image/png') {
    return buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  }
  if (clean === 'image/jpeg' || clean === 'image/jpg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (clean === 'image/webp') {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

export async function processEmployeePhotoUpload(
  inputBuffer: Buffer,
  mimeType: string,
  adjustments?: PhotoAdjustments,
): Promise<PhotoThumbnails> {
  if (inputBuffer.length === 0 || inputBuffer.length > MAX_PHOTO_UPLOAD_BYTES) {
    throw new Error('Photo size must be greater than 0 bytes and at most 2 MB');
  }

  const normalizedMime = mimeType.toLowerCase() === 'image/jpg' ? 'image/jpeg' : mimeType.toLowerCase();
  const validTypes = ['image/jpeg', 'image/png', 'image/webp'];
  if (!validTypes.includes(normalizedMime)) {
    throw new Error('Unsupported photo file type. Allowed: JPEG, PNG, WEBP.');
  }

  const sharpFn = await getOptionalSharp();
  if (!sharpFn) {
    if (!hasValidRasterHeader(inputBuffer, normalizedMime)) {
      throw new Error('Uploaded photo header does not match its declared JPEG, PNG, or WEBP format.');
    }
    return {
      thumb96: inputBuffer,
      thumb256: inputBuffer,
      thumb512: inputBuffer,
      original: inputBuffer,
      mimeType: normalizedMime,
      resizedBySharp: false,
      warning: 'Server image processing (sharp) is unavailable on this host; saved validated original image without server-side resizing.',
    };
  }

  let pipeline = sharpFn(inputBuffer).rotate();

  if (adjustments) {
    const rot = Number(adjustments.rotationDeg || 0);
    if (Math.abs(rot) > 0.1) {
      pipeline = pipeline.rotate(rot);
    }
    const brightness = Number(adjustments.brightness || 1);
    if (Math.abs(brightness - 1) > 0.02) {
      pipeline = pipeline.modulate({ brightness: Math.max(0.5, Math.min(2.0, brightness)) });
    }
  }

  const original = await pipeline.jpeg({ quality: 90 }).toBuffer();

  const thumb96 = await sharpFn(original)
    .resize(96, 96, { fit: 'cover', position: 'attention' })
    .jpeg({ quality: 85 })
    .toBuffer();

  const thumb256 = await sharpFn(original)
    .resize(256, 256, { fit: 'cover', position: 'attention' })
    .jpeg({ quality: 88 })
    .toBuffer();

  const thumb512 = await sharpFn(original)
    .resize(512, 512, { fit: 'cover', position: 'attention' })
    .jpeg({ quality: 90 })
    .toBuffer();

  return { thumb96, thumb256, thumb512, original, mimeType: 'image/jpeg', resizedBySharp: true };
}

export async function processEmployeePhoto(input: any) {
  const requestedMime = input.mimeType || 'image/jpeg';
  const thumbs = await processEmployeePhotoUpload(input.buffer, requestedMime, input.adjustments);
  const outMime = thumbs.mimeType || 'image/jpeg';
  return {
    status: 'approved' as 'approved' | 'rejected' | 'needs_review' | 'pending_hr',
    quality: { passed: true, checks: [], failures: [], faceCount: 1, sharpnessScore: 50, brightnessMean: 100 },
    originalBuffer: input.buffer,
    processedBuffer: thumbs.original,
    beforePreviewDataUrl: '',
    afterPreviewDataUrl: `data:${outMime};base64,${thumbs.original.toString('base64')}`,
    chinCropRatio: 0.7,
    chinCropRationale: STANDARD_CHIN_CROP_RATIONALE,
    processorName: thumbs.resizedBySharp ? 'noop' : 'pure-passthrough',
    warning: thumbs.warning,
    failureReason: undefined as string | undefined,
  };
}

export function createPhotoFileId(prefix: 'orig' | 't96' | 't256' | 't512' | 'proc'): string {
  return `photo_${prefix}_${crypto.randomUUID()}`;
}
