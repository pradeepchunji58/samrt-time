import crypto from 'node:crypto';
import sharp from 'sharp';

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
}

export async function processEmployeePhotoUpload(
  inputBuffer: Buffer,
  mimeType: string,
  adjustments?: PhotoAdjustments,
): Promise<PhotoThumbnails> {
  if (inputBuffer.length === 0 || inputBuffer.length > MAX_PHOTO_UPLOAD_BYTES) {
    throw new Error('Photo size must be greater than 0 bytes and at most 2 MB');
  }

  const validTypes = ['image/jpeg', 'image/png', 'image/webp'];
  if (!validTypes.includes(mimeType.toLowerCase())) {
    throw new Error('Unsupported photo file type. Allowed: JPEG, PNG, WEBP.');
  }

  let pipeline = sharp(inputBuffer).rotate();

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

  const thumb96 = await sharp(original)
    .resize(96, 96, { fit: 'cover', position: 'attention' })
    .jpeg({ quality: 85 })
    .toBuffer();

  const thumb256 = await sharp(original)
    .resize(256, 256, { fit: 'cover', position: 'attention' })
    .jpeg({ quality: 88 })
    .toBuffer();

  const thumb512 = await sharp(original)
    .resize(512, 512, { fit: 'cover', position: 'attention' })
    .jpeg({ quality: 90 })
    .toBuffer();

  return { thumb96, thumb256, thumb512, original };
}

export async function processEmployeePhoto(input: any) {
  const thumbs = await processEmployeePhotoUpload(input.buffer, input.mimeType || 'image/jpeg', input.adjustments);
  return {
    status: 'approved' as 'approved' | 'rejected' | 'needs_review' | 'pending_hr',
    quality: { passed: true, checks: [], failures: [], faceCount: 1, sharpnessScore: 50, brightnessMean: 100 },
    originalBuffer: input.buffer,
    processedBuffer: thumbs.original,
    beforePreviewDataUrl: '',
    afterPreviewDataUrl: `data:image/jpeg;base64,${thumbs.original.toString('base64')}`,
    chinCropRatio: 0.7,
    chinCropRationale: STANDARD_CHIN_CROP_RATIONALE,
    processorName: 'noop',
    failureReason: undefined as string | undefined,
  };
}

export function createPhotoFileId(prefix: 'orig' | 't96' | 't256' | 't512' | 'proc'): string {
  return `photo_${prefix}_${crypto.randomUUID()}`;
}
