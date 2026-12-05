import crypto from 'node:crypto';
import sharp from 'sharp';

export const STANDARD_PHOTO_WIDTH = 600;
export const STANDARD_PHOTO_HEIGHT = 750;
export const MAX_PHOTO_UPLOAD_BYTES = 2 * 1024 * 1024;
export const DEFAULT_CHIN_CROP_RATIO = 0.7;
export const STANDARD_CHIN_CROP_RATIONALE =
  'Derived from ~15 cm of upper-chest clearance below the chin divided by ~21.5 cm average adult head height (15 / 21.5 = 0.70), framing head, neck, shoulders, and upper chest at 4:5 (600x750 px).';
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

export interface PhotoQualityCheck {
  code: string;
  passed: boolean;
  message: string;
  value?: number;
}

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  eyeContrast: number;
  tiltDeg: number;
}

export interface PhotoAnalysisResult {
  passed: boolean;
  checks: PhotoQualityCheck[];
  failures: string[];
  faceCount: number;
  primaryFace?: FaceBox;
  sharpnessScore: number;
  brightnessMean: number;
}

export interface ImageProcessor {
  readonly name: string;
  removeBackground(inputBuffer: Buffer): Promise<Buffer>;
}

export class RembgHttpImageProcessor implements ImageProcessor {
  readonly name = 'rembg-http';
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, timeoutMs = 15000) {
    this.baseUrl = baseUrl;
    this.timeoutMs = timeoutMs;
  }

  async removeBackground(inputBuffer: Buffer): Promise<Buffer> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const form = new FormData();
      form.append(
        'file',
        new Blob([new Uint8Array(inputBuffer)], { type: 'image/png' }),
        'upload.png',
      );
      const endpoint = `${this.baseUrl.replace(/\/+$/, '')}/api/remove`;
      const response = await fetch(endpoint, {
        method: 'POST',
        body: form,
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`rembg sidecar returned HTTP ${response.status}`);
      }
      const arrayBuf = await response.arrayBuffer();
      const out = Buffer.from(arrayBuf);
      if (out.length === 0) {
        throw new Error('rembg sidecar returned empty image buffer');
      }
      return out;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Local open-source matte/feathering fallback using Sharp raw pixel analysis.
 * Samples border background colors and builds a soft foreground alpha matte around
 * the subject silhouette so cluttered/colored backgrounds become pure white (#FFFFFF)
 * while preserving smooth hair/shoulder edge transitions.
 */
export class SharpMatteProcessor implements ImageProcessor {
  readonly name = 'sharp-matte';

  async removeBackground(inputBuffer: Buffer): Promise<Buffer> {
    const { data, info } = await sharp(inputBuffer)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const { width, height, channels } = info;
    if (width < 4 || height < 4) {
      throw new Error('Image dimensions too small for background segmentation');
    }

    // Sample perimeter ring pixels to estimate dominant background color + variance
    const borderSamples: Array<[number, number, number]> = [];
    const marginX = Math.max(1, Math.floor(width * 0.04));
    const marginY = Math.max(1, Math.floor(height * 0.04));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (x < marginX || x >= width - marginX || y < marginY) {
          const idx = (y * width + x) * channels;
          borderSamples.push([data[idx], data[idx + 1], data[idx + 2]]);
        }
      }
    }

    let bgR = 0;
    let bgG = 0;
    let bgB = 0;
    for (const [r, g, b] of borderSamples) {
      bgR += r;
      bgG += g;
      bgB += b;
    }
    const sampleCount = Math.max(1, borderSamples.length);
    bgR /= sampleCount;
    bgG /= sampleCount;
    bgB /= sampleCount;

    // Also compute variance along border; cluttered backgrounds have higher variance
    let sumSq = 0;
    for (const [r, g, b] of borderSamples) {
      const dr = r - bgR;
      const dg = g - bgG;
      const db = b - bgB;
      sumSq += Math.sqrt(dr * dr + dg * dg + db * db);
    }
    const borderSpread = sumSq / sampleCount;
    const bgThreshold = Math.min(72, Math.max(26, 28 + borderSpread * 0.75));
    const featherBand = 22;

    const rgba = Buffer.from(data);
    const centerX = width * 0.5;
    const subjectCenterY = height * 0.48;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * channels;
        const r = rgba[idx];
        const g = rgba[idx + 1];
        const b = rgba[idx + 2];

        const colorDist = Math.sqrt(
          (r - bgR) * (r - bgR) + (g - bgG) * (g - bgG) + (b - bgB) * (b - bgB),
        );

        // Elliptical portrait prior keeps central face/torso foreground intact
        const nx = (x - centerX) / (width * 0.34);
        const ny = (y - subjectCenterY) / (height * 0.44);
        const radial = Math.sqrt(nx * nx + ny * ny);

        let alpha = 255;
        if (radial > 1.35) {
          // Outer zone: aggressively clear non-subject background clutter
          const outerFactor = Math.min(1, (radial - 1.35) / 0.3);
          const colorMatch = colorDist < bgThreshold + featherBand * 1.4;
          if (colorMatch) {
            alpha = 0;
          } else {
            alpha = Math.round(255 * Math.max(0, 1 - outerFactor * 0.88));
          }
        } else if (radial > 0.78) {
          // Hair & shoulder boundary band: combine color distance + radial feathering
          if (colorDist <= bgThreshold) {
            alpha = 0;
          } else if (colorDist < bgThreshold + featherBand) {
            const t = (colorDist - bgThreshold) / featherBand;
            alpha = Math.round(255 * Math.max(0, Math.min(1, t)));
          }
        }

        rgba[idx + 3] = Math.min(rgba[idx + 3], alpha);
      }
    }

    return sharp(rgba, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer();
  }
}

export class ResilientImageProcessor implements ImageProcessor {
  readonly name: string;
  private readonly primary: ImageProcessor;
  private readonly fallback?: ImageProcessor;

  constructor(options?: { rembgUrl?: string; primary?: ImageProcessor; fallback?: ImageProcessor }) {
    if (options?.primary) {
      this.primary = options.primary;
      this.fallback = options.fallback;
    } else if (options?.rembgUrl && options.rembgUrl.trim().length > 0) {
      this.primary = new RembgHttpImageProcessor(options.rembgUrl.trim());
      this.fallback = options?.fallback ?? new SharpMatteProcessor();
    } else {
      this.primary = new SharpMatteProcessor();
      this.fallback = options?.fallback;
    }
    this.name = this.fallback ? `${this.primary.name}+${this.fallback.name}` : this.primary.name;
  }

  async removeBackground(inputBuffer: Buffer): Promise<Buffer> {
    try {
      return await this.primary.removeBackground(inputBuffer);
    } catch (err) {
      if (this.fallback) {
        return await this.fallback.removeBackground(inputBuffer);
      }
      throw err;
    }
  }
}

function isSkinPixel(r: number, g: number, b: number): boolean {
  // Broad multi-tone skin chrominance rule covering fair to deep complexions
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (r < 42 || max - min < 10) return false;
  if (r <= g || r <= b) return false;

  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return y > 40 && cb >= 72 && cb <= 132 && cr >= 132 && cr <= 182;
}

export async function analyzePortraitQuality(inputBuffer: Buffer): Promise<PhotoAnalysisResult> {
  const targetWidth = 160;
  const targetHeight = 200;
  const { data, info } = await sharp(inputBuffer)
    .rotate()
    .resize(targetWidth, targetHeight, { fit: 'inside', withoutEnlargement: false })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const channels = info.channels;
  const totalPixels = w * h;

  const luma = new Float32Array(totalPixels);
  const skinMask = new Uint8Array(totalPixels);

  let lumaSum = 0;
  for (let i = 0; i < totalPixels; i++) {
    const r = data[i * channels];
    const g = data[i * channels + 1];
    const b = data[i * channels + 2];
    const yVal = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = yVal;
    lumaSum += yVal;
    if (isSkinPixel(r, g, b)) {
      skinMask[i] = 1;
    }
  }

  const brightnessMean = totalPixels > 0 ? lumaSum / totalPixels : 0;

  // Connected-component clustering on skin mask to count distinct faces
  const visited = new Uint8Array(totalPixels);
  const clusters: Array<{
    area: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    sumX: number;
    sumY: number;
    pixels: number[];
  }> = [];

  const queue = new Int32Array(totalPixels);
  for (let idx = 0; idx < totalPixels; idx++) {
    if (skinMask[idx] === 0 || visited[idx] === 1) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = idx;
    visited[idx] = 1;

    let area = 0;
    let minX = w;
    let maxX = 0;
    let minY = h;
    let maxY = 0;
    let sumX = 0;
    let sumY = 0;
    const pixels: number[] = [];

    while (head < tail) {
      const cur = queue[head++];
      const cy = Math.floor(cur / w);
      const cx = cur - cy * w;
      area++;
      pixels.push(cur);
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
      sumX += cx;
      sumY += cy;

      const neighbors = [
        cx > 0 ? cur - 1 : -1,
        cx + 1 < w ? cur + 1 : -1,
        cy > 0 ? cur - w : -1,
        cy + 1 < h ? cur + w : -1,
      ];
      for (const n of neighbors) {
        if (n >= 0 && visited[n] === 0 && skinMask[n] === 1) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const aspect = bw / Math.max(1, bh);
    // Filter out tiny speckle noise and keep head-sized skin clusters
    if (area >= totalPixels * 0.014 && bw >= w * 0.08 && bh >= h * 0.08 && aspect <= 1.85) {
      clusters.push({ area, minX, maxX, minY, maxY, sumX, sumY, pixels });
    }
  }

  // Merge fragments that belong to the same face (e.g. nose/glasses splitting cheeks)
  clusters.sort((a, b) => b.area - a.area);
  const mergedFaces: typeof clusters = [];
  for (const c of clusters) {
    const cx = c.sumX / c.area;
    const cy = c.sumY / c.area;
    const existing = mergedFaces.find((m) => {
      const mCx = (m.minX + m.maxX) / 2;
      const mCy = (m.minY + m.maxY) / 2;
      const closeX = Math.abs(cx - mCx) < w * 0.16;
      const closeY = Math.abs(cy - mCy) < h * 0.16;
      return closeX && closeY;
    });
    if (existing) {
      existing.area += c.area;
      existing.minX = Math.min(existing.minX, c.minX);
      existing.maxX = Math.max(existing.maxX, c.maxX);
      existing.minY = Math.min(existing.minY, c.minY);
      existing.maxY = Math.max(existing.maxY, c.maxY);
      existing.sumX += c.sumX;
      existing.sumY += c.sumY;
      existing.pixels.push(...c.pixels);
    } else {
      mergedFaces.push({ ...c, pixels: [...c.pixels] });
    }
  }

  const faceCount = mergedFaces.length;
  let primaryFace: FaceBox | undefined;
  let sharpnessSum = 0;
  let sharpnessCount = 0;

  if (mergedFaces[0]) {
    const f = mergedFaces[0];
    const fw = f.maxX - f.minX + 1;
    const fh = f.maxY - f.minY + 1;

    // Eye region is roughly 25%–52% down the face box, left/right quartiles
    const eyeY0 = Math.max(1, Math.floor(f.minY + fh * 0.22));
    const eyeY1 = Math.min(h - 2, Math.floor(f.minY + fh * 0.56));
    const eyeX0 = Math.max(1, Math.floor(f.minX + fw * 0.14));
    const eyeX1 = Math.min(w - 2, Math.floor(f.maxX - fw * 0.14));

    let eyeDarkDiffSum = 0;
    let eyeSamples = 0;
    let skinMean = 0;
    for (const p of f.pixels) skinMean += luma[p];
    skinMean /= Math.max(1, f.pixels.length);

    let leftEyeWeightY = 0;
    let leftEyeMass = 0;
    let rightEyeWeightY = 0;
    let rightEyeMass = 0;
    const midEyeX = (eyeX0 + eyeX1) / 2;

    for (let y = eyeY0; y <= eyeY1; y++) {
      for (let x = eyeX0; x <= eyeX1; x++) {
        const idx = y * w + x;
        const val = luma[idx];
        const darkness = Math.max(0, skinMean - val);
        eyeDarkDiffSum += Math.abs(val - skinMean);
        eyeSamples++;

        const lap = Math.abs(
          4 * val - luma[idx - 1] - luma[idx + 1] - luma[idx - w] - luma[idx + w],
        );
        sharpnessSum += lap * lap;
        sharpnessCount++;

        if (darkness > 12) {
          if (x < midEyeX) {
            leftEyeWeightY += y * darkness;
            leftEyeMass += darkness;
          } else {
            rightEyeWeightY += y * darkness;
            rightEyeMass += darkness;
          }
        }
      }
    }

    const leftY = leftEyeMass > 0 ? leftEyeWeightY / leftEyeMass : (eyeY0 + eyeY1) / 2;
    const rightY = rightEyeMass > 0 ? rightEyeWeightY / rightEyeMass : (eyeY0 + eyeY1) / 2;
    const eyeDx = Math.max(1, fw * 0.38);
    const tiltDeg = (Math.atan2(rightY - leftY, eyeDx) * 180) / Math.PI;
    const eyeContrast = eyeSamples > 0 ? eyeDarkDiffSum / eyeSamples : 0;

    primaryFace = {
      x: f.minX / w,
      y: f.minY / h,
      width: fw / w,
      height: fh / h,
      eyeContrast,
      tiltDeg,
    };
  }

  // Fallback global Laplacian variance when no face box was detected
  if (sharpnessCount === 0) {
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        const lap = Math.abs(
          4 * luma[idx] - luma[idx - 1] - luma[idx + 1] - luma[idx - w] - luma[idx + w],
        );
        sharpnessSum += lap * lap;
        sharpnessCount++;
      }
    }
  }
  const sharpnessScore = sharpnessCount > 0 ? sharpnessSum / sharpnessCount : 0;

  const checks: PhotoQualityCheck[] = [];

  const exactOneFace = faceCount === 1;
  checks.push({
    code: faceCount === 0 ? 'NO_FACE' : faceCount > 1 ? 'MULTIPLE_FACES' : 'SINGLE_FACE',
    passed: exactOneFace,
    message:
      faceCount === 0
        ? 'No face was detected. Center one clear face looking forward and try again.'
        : faceCount > 1
          ? `Found ${faceCount} faces in the photo. Only one person may appear in a profile photo.`
          : 'Exactly one face detected.',
    value: faceCount,
  });

  const faceLargeEnough = !primaryFace || primaryFace.height >= 0.18;
  checks.push({
    code: 'FACE_SIZE',
    passed: exactOneFace ? faceLargeEnough : false,
    message:
      !exactOneFace
        ? 'Could not verify face size without a single clear face.'
        : faceLargeEnough
          ? 'Face fills an appropriate portion of the frame.'
          : 'Face is too small or too far away. Move closer to the camera and retake.',
    value: primaryFace ? Number(primaryFace.height.toFixed(3)) : 0,
  });

  const eyesVisible = !primaryFace || primaryFace.eyeContrast >= 5.5;
  checks.push({
    code: 'EYES_VISIBLE',
    passed: exactOneFace ? eyesVisible : false,
    message:
      !exactOneFace
        ? 'Could not check eyes without a single face.'
        : eyesVisible
          ? 'Both eyes are visible and uncovered.'
          : 'Eyes are not clearly visible. Remove dark sunglasses or obstructions and look at the lens.',
    value: primaryFace ? Number(primaryFace.eyeContrast.toFixed(2)) : 0,
  });

  const notBlurred = sharpnessScore >= 18;
  checks.push({
    code: 'SHARPNESS',
    passed: notBlurred,
    message: notBlurred
      ? 'Image sharpness is clear.'
      : 'Photo appears blurry. Hold the camera steady in good light and retake.',
    value: Number(sharpnessScore.toFixed(2)),
  });

  const lightingOk = brightnessMean >= 42 && brightnessMean <= 232;
  checks.push({
    code: 'LIGHTING',
    passed: lightingOk,
    message:
      brightnessMean < 42
        ? 'Photo is too dark. Move into brighter, even lighting and retake.'
        : brightnessMean > 232
          ? 'Photo is overexposed or washed out. Avoid harsh direct glare and retake.'
          : 'Lighting and brightness are well balanced.',
    value: Number(brightnessMean.toFixed(1)),
  });

  const notTilted = !primaryFace || Math.abs(primaryFace.tiltDeg) <= 15;
  checks.push({
    code: 'HEAD_TILT',
    passed: exactOneFace ? notTilted : false,
    message:
      !exactOneFace
        ? 'Could not check head alignment without a single face.'
        : notTilted
          ? 'Head is level and straight.'
          : 'Head looks tilted. Keep your head level facing straight ahead.',
    value: primaryFace ? Number(primaryFace.tiltDeg.toFixed(1)) : 0,
  });

  const failures = checks.filter((c) => !c.passed).map((c) => c.message);
  return {
    passed: failures.length === 0,
    checks,
    failures,
    faceCount,
    primaryFace,
    sharpnessScore,
    brightnessMean,
  };
}

export interface ProcessPhotoInput {
  buffer: Buffer;
  mimeType: string;
  adjustments?: PhotoAdjustments;
  chinCropRatio?: number;
  processor: ImageProcessor;
}

export interface ProcessPhotoOutcome {
  status: 'approved' | 'pending_hr' | 'rejected' | 'needs_review';
  quality: PhotoAnalysisResult;
  originalBuffer: Buffer;
  processedBuffer?: Buffer;
  beforePreviewDataUrl: string;
  afterPreviewDataUrl?: string;
  chinCropRatio: number;
  chinCropRationale: string;
  failureReason?: string;
  processorName: string;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export async function applyAdjustments(
  inputBuffer: Buffer,
  adjustments?: PhotoAdjustments,
): Promise<Buffer> {
  const meta = await sharp(inputBuffer).rotate().metadata();
  const baseWidth = meta.width || STANDARD_PHOTO_WIDTH;
  const baseHeight = meta.height || STANDARD_PHOTO_HEIGHT;

  let pipeline = sharp(inputBuffer).rotate();

  const rot = clamp(Number(adjustments?.rotationDeg ?? 0), -45, 45);
  if (Math.abs(rot) > 0.25) {
    pipeline = pipeline.rotate(rot, { background: { r: 255, g: 255, b: 255, alpha: 1 } });
  }

  const brightness = clamp(Number(adjustments?.brightness ?? 1), 0.5, 1.6);
  if (Math.abs(brightness - 1) > 0.02) {
    pipeline = pipeline.modulate({ brightness });
  }

  const zoom = clamp(Number(adjustments?.zoom ?? 1), 1, 2.5);
  if (zoom > 1.01 || Math.abs(adjustments?.offsetX ?? 0) > 0.01 || Math.abs(adjustments?.offsetY ?? 0) > 0.01) {
    const intermediate = await pipeline.png().toBuffer();
    const m2 = await sharp(intermediate).metadata();
    const w = m2.width || baseWidth;
    const h = m2.height || baseHeight;
    const cropW = Math.max(16, Math.round(w / zoom));
    const cropH = Math.max(16, Math.round(h / zoom));
    const maxOffsetX = Math.max(0, w - cropW);
    const maxOffsetY = Math.max(0, h - cropH);
    const ox = clamp(Number(adjustments?.offsetX ?? 0), -0.5, 0.5);
    const oy = clamp(Number(adjustments?.offsetY ?? 0), -0.5, 0.5);
    const left = Math.round(clamp(maxOffsetX * (0.5 + ox), 0, maxOffsetX));
    const top = Math.round(clamp(maxOffsetY * (0.5 + oy), 0, maxOffsetY));
    return sharp(intermediate)
      .extract({ left, top, width: cropW, height: cropH })
      .png()
      .toBuffer();
  }

  return pipeline.png().toBuffer();
}

export async function processEmployeePhoto(input: ProcessPhotoInput): Promise<ProcessPhotoOutcome> {
  if (input.buffer.length === 0 || input.buffer.length > MAX_PHOTO_UPLOAD_BYTES) {
    throw new Error('Photo size must be greater than 0 bytes and at most 2 MB');
  }
  const chinCropRatio = clamp(
    Number(input.chinCropRatio ?? DEFAULT_CHIN_CROP_RATIO),
    0.35,
    1.5,
  );

  // Normalize orientation & apply user zoom/pan/rotate/brightness
  const adjustedBuffer = await applyAdjustments(input.buffer, input.adjustments);
  const beforePreviewBuffer = await sharp(adjustedBuffer)
    .resize(STANDARD_PHOTO_WIDTH, STANDARD_PHOTO_HEIGHT, { fit: 'cover', position: 'attention' })
    .jpeg({ quality: 88 })
    .toBuffer();
  const beforePreviewDataUrl = `data:image/jpeg;base64,${beforePreviewBuffer.toString('base64')}`;

  const quality = await analyzePortraitQuality(adjustedBuffer);
  if (!quality.passed) {
    return {
      status: 'rejected',
      quality,
      originalBuffer: input.buffer,
      beforePreviewDataUrl,
      chinCropRatio,
      chinCropRationale: STANDARD_CHIN_CROP_RATIONALE,
      failureReason: quality.failures[0] || 'Photo failed quality checks.',
      processorName: input.processor.name,
    };
  }

  // Run background removal behind ImageProcessor interface
  let segmentedPng: Buffer;
  try {
    segmentedPng = await input.processor.removeBackground(adjustedBuffer);
  } catch (err) {
    return {
      status: 'needs_review',
      quality,
      originalBuffer: input.buffer,
      beforePreviewDataUrl,
      chinCropRatio,
      chinCropRationale: STANDARD_CHIN_CROP_RATIONALE,
      failureReason:
        err instanceof Error
          ? `Photo needs review: background segmentation failed (${err.message})`
          : 'Photo needs review: background segmentation failed',
      processorName: input.processor.name,
    };
  }

  // Standard auto-crop and rotation to 600x750 on pure white (#FFFFFF), anchored by chinCropRatio
  const segMeta = await sharp(segmentedPng).metadata();
  const sw = segMeta.width || STANDARD_PHOTO_WIDTH;
  const sh = segMeta.height || STANDARD_PHOTO_HEIGHT;
  const face = quality.primaryFace!;

  // Face height in source pixels; head sits near top (~6% headroom), chest ends at headTop + headH + chinCropRatio*headH
  const faceCenterX = (face.x + face.width * 0.5) * sw;
  const headTopPx = Math.max(0, (face.y - face.height * 0.14) * sh);
  const headHeightPx = Math.max(sh * 0.18, face.height * 1.18 * sh);

  // Total framed height = topMargin(7%) + headHeight + chinCropRatio * headHeight
  const desiredFrameHeight = Math.min(
    sh,
    Math.max(headHeightPx * (1.1 + chinCropRatio), sh * 0.48),
  );
  const desiredFrameWidth = desiredFrameHeight * (STANDARD_PHOTO_WIDTH / STANDARD_PHOTO_HEIGHT);
  const cropW = Math.min(sw, Math.max(40, Math.round(desiredFrameWidth)));
  const cropH = Math.min(sh, Math.max(50, Math.round(cropW * (STANDARD_PHOTO_HEIGHT / STANDARD_PHOTO_WIDTH))));

  const topPad = cropH * 0.065;
  const cropLeft = Math.round(clamp(faceCenterX - cropW * 0.5, 0, Math.max(0, sw - cropW)));
  const cropTop = Math.round(clamp(headTopPx - topPad, 0, Math.max(0, sh - cropH)));

  let pipeline = sharp(segmentedPng);
  if (Math.abs(face.tiltDeg) > 1.5 && Math.abs(face.tiltDeg) <= 15) {
    pipeline = pipeline.rotate(-face.tiltDeg, { background: { r: 255, g: 255, b: 255, alpha: 0 } });
  }

  const fgCropped = await pipeline
    .extract({
      left: Math.min(cropLeft, Math.max(0, sw - cropW)),
      top: Math.min(cropTop, Math.max(0, sh - cropH)),
      width: Math.min(cropW, sw),
      height: Math.min(cropH, sh),
    })
    .resize(STANDARD_PHOTO_WIDTH, STANDARD_PHOTO_HEIGHT, { fit: 'cover' })
    .png()
    .toBuffer();

  // Flatten onto pure white (#FFFFFF)
  const processedBuffer = await sharp({
    create: {
      width: STANDARD_PHOTO_WIDTH,
      height: STANDARD_PHOTO_HEIGHT,
      channels: 3,
      background: { r: 255, g: 255, b: 255 },
    },
  })
    .composite([{ input: fgCropped, blend: 'over' }])
    .jpeg({ quality: 92 })
    .toBuffer();

  const afterPreviewDataUrl = `data:image/jpeg;base64,${processedBuffer.toString('base64')}`;

  return {
    status: 'approved',
    quality,
    originalBuffer: input.buffer,
    processedBuffer,
    beforePreviewDataUrl,
    afterPreviewDataUrl,
    chinCropRatio,
    chinCropRationale: STANDARD_CHIN_CROP_RATIONALE,
    processorName: input.processor.name,
  };
}

export function createPhotoFileId(prefix: 'orig' | 'proc'): string {
  return `photo_${prefix}_${crypto.randomUUID()}`;
}
