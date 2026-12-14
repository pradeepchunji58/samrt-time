import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { api } from '../api/client';
import { resolveServerUrl } from '../config/runtime';
import type { PhotoAdjustments, PhotoPipelineResponse } from '../types/api';
import { Button } from './ui/Button';
import { Modal } from './ui/Modal';
import { StatusText } from './ui/StatusText';
import styles from './PhotoPipelineModal.module.css';

interface PhotoPipelineModalProps {
  open: boolean;
  targetUserId: string | 'me';
  targetName: string;
  currentPhotoUrl?: string | null;
  canHrManage?: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

const DEFAULT_CONSENT_LINE =
  'This photo is used only for employee identity display and attendance reports, and is not used for face recognition.';

export function PhotoPipelineModal({
  open,
  targetUserId,
  targetName,
  currentPhotoUrl,
  canHrManage = false,
  onClose,
  onCompleted,
}: PhotoPipelineModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [sourceDataUrl, setSourceDataUrl] = useState<string | null>(null);
  const [sourceName, setSourceName] = useState('portrait.jpg');
  const [adjustments, setAdjustments] = useState<Required<PhotoAdjustments>>({
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    rotationDeg: 0,
    brightness: 1,
  });

  const [consentAccepted, setConsentAccepted] = useState(true);
  const [consentLine, setConsentLine] = useState(DEFAULT_CONSENT_LINE);
  const [chinCropRatio, setChinCropRatio] = useState(0.7);
  const [chinCropRationale, setChinCropRationale] = useState('');
  const [processorName, setProcessorName] = useState('rembg / local fallback');

  const [previewResult, setPreviewResult] = useState<PhotoPipelineResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function stopCamera() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }

  useEffect(() => {
    if (!open) {
      stopCamera();
      return;
    }
    setError(null);
    setNotice(null);
    setPreviewResult(null);
    api
      .photoConfig()
      .then((cfg) => {
        setChinCropRatio(cfg.chinCropRatio);
        setChinCropRationale(cfg.chinCropRationale);
        setConsentLine(cfg.consentLine || DEFAULT_CONSENT_LINE);
        setProcessorName(cfg.processorName);
      })
      .catch(() => undefined);
    return () => {
      stopCamera();
    };
  }, [open]);

  async function startCamera() {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Camera access is not available in this browser. Upload an image file instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 1200 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => undefined);
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start camera');
    }
  }

  function captureFromCamera() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 750;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const srcAspect = video.videoWidth / video.videoHeight;
    const targetAspect = 600 / 750;
    let sx = 0;
    let sy = 0;
    let sw = video.videoWidth;
    let sh = video.videoHeight;
    if (srcAspect > targetAspect) {
      sw = video.videoHeight * targetAspect;
      sx = (video.videoWidth - sw) / 2;
    } else {
      sh = video.videoWidth / targetAspect;
      sy = (video.videoHeight - sh) / 2;
    }
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, 600, 750);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    setSourceDataUrl(dataUrl);
    setSourceName(`camera-retake-${Date.now()}.jpg`);
    stopCamera();
    void runPipeline({ dataUrl, previewOnly: true });
  }

  async function handleFileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    if (file.size > 2 * 1024 * 1024) {
      setError('Photo file size must not exceed 2 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      setSourceDataUrl(result);
      setSourceName(file.name);
      void runPipeline({ dataUrl: result, previewOnly: true, fileName: file.name });
    };
    reader.readAsDataURL(file);
  }

  async function runPipeline(opts: { dataUrl?: string | null; previewOnly: boolean; fileName?: string }) {
    const activeData = opts.dataUrl ?? sourceDataUrl;
    if (!activeData) {
      setError('Select or capture a photo first.');
      return;
    }
    if (!consentAccepted) {
      setError('Please confirm the non-facial-recognition consent notice before processing.');
      return;
    }
    setBusy(true);
    setError(null);
    if (!opts.previewOnly) setNotice(null);
    try {
      const payload = {
        photoDataUrl: activeData,
        originalName: opts.fileName || sourceName,
        adjustments,
        consentAccepted,
        previewOnly: opts.previewOnly,
      };
      const res =
        targetUserId === 'me'
          ? await api.uploadMyPhoto(payload)
          : await api.uploadEmployeePhoto(targetUserId, payload);
      setPreviewResult(res);
      if (!opts.previewOnly) {
        if (res.status === 'needs_review') {
          setNotice(res.message || 'Original photo saved privately and marked "photo needs review".');
        } else {
          setNotice(
            res.photoStatus === 'pending_hr'
              ? 'Processed 600x750 portrait submitted for HR approval.'
              : 'Standard 600x750 white-background portrait saved.',
          );
        }
        onCompleted();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Photo processing failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleHrReprocess() {
    if (targetUserId === 'me') return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.reprocessEmployeePhoto(targetUserId, {
        adjustments,
        consentAccepted: true,
        previewOnly: false,
      });
      setPreviewResult(res);
      setNotice('Reprocessed original private photo into 600x750 standard portrait.');
      onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reprocess failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleHrDecision(decision: 'approve' | 'reject') {
    if (targetUserId === 'me') return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.approveEmployeePhoto(targetUserId, decision);
      setNotice(decision === 'approve' ? 'Photo approved and published across tiles and reports.' : 'Photo rejected; employee asked to retake.');
      onCompleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval update failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title={`Profile Photo Pipeline · ${targetName}`} onClose={onClose}>
      <div className={styles.stack}>
        <div className={styles.mutedNote}>
          Standard output: 600 × 750 px (4:5) on pure white background · Chin crop ratio: {chinCropRatio} ({chinCropRationale || '15 cm / 21.5 cm avg head'}) · Engine: {processorName}
        </div>

        {error && <div className={styles.errorBox}>{error}</div>}
        {notice && <div className={styles.successBox}>{notice}</div>}

        <div className={styles.actionsRow}>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            style={{ display: 'none' }}
            onChange={handleFileSelected}
          />
          <Button type="button" variant="secondary" size="sm" onClick={() => fileInputRef.current?.click()}>
            Upload Photo (max 2 MB)
          </Button>
          {!cameraActive ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => void startCamera()}>
              Retake with Camera Guide
            </Button>
          ) : (
            <>
              <Button type="button" size="sm" onClick={captureFromCamera}>
                Capture Portrait
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={stopCamera}>
                Stop Camera
              </Button>
            </>
          )}
        </div>

        {cameraActive && (
          <div className={styles.cameraStage}>
            <video ref={videoRef} className={styles.cameraVideo} playsInline muted />
            <svg viewBox="0 0 300 375" className={styles.guideOverlay} aria-hidden="true">
              <ellipse cx="150" cy="128" rx="68" ry="88" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="6 4" />
              <path d="M52 355 C62 270 105 245 150 245 C195 245 238 270 248 355" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="6 4" />
              <line x1="80" y1="115" x2="220" y2="115" stroke="currentColor" strokeWidth="1" opacity="0.55" />
              <line x1="70" y1="305" x2="230" y2="305" stroke="currentColor" strokeWidth="1" opacity="0.55" />
            </svg>
          </div>
        )}

        {(sourceDataUrl || previewResult || currentPhotoUrl) && (
          <div className={styles.previewCompare}>
            <div className={styles.previewPane}>
              <span className={styles.previewTitle}>Before (Original)</span>
              <div className={styles.portraitBox}>
                {previewResult?.beforePreviewDataUrl || sourceDataUrl ? (
                  <img
                    src={previewResult?.beforePreviewDataUrl || sourceDataUrl || ''}
                    alt="Before preview"
                    className={styles.portraitImg}
                    style={{
                      transform: `scale(${adjustments.zoom}) translate(${adjustments.offsetX * 100}%, ${adjustments.offsetY * 100}%) rotate(${adjustments.rotationDeg}deg)`,
                      filter: `brightness(${adjustments.brightness})`,
                    }}
                  />
                ) : (
                  <span className={styles.mutedNote}>Upload or capture</span>
                )}
              </div>
            </div>

            <div className={styles.previewPane}>
              <span className={styles.previewTitle}>After (600 × 750 White)</span>
              <div className={styles.portraitBox}>
                {previewResult?.afterPreviewDataUrl ? (
                  <img src={previewResult.afterPreviewDataUrl} alt="Standardized portrait" className={styles.portraitImg} />
                ) : currentPhotoUrl ? (
                  <img src={resolveServerUrl(currentPhotoUrl)} alt="Current portrait" className={styles.portraitImg} />
                ) : (
                  <span className={styles.mutedNote}>Run preview</span>
                )}
              </div>
            </div>
          </div>
        )}

        <div className={styles.controlsGrid}>
          <label className={styles.sliderLabel}>
            Zoom ({adjustments.zoom.toFixed(2)}x)
            <input
              type="range"
              min="0.7"
              max="2.2"
              step="0.05"
              value={adjustments.zoom}
              onChange={(e) => setAdjustments((prev) => ({ ...prev, zoom: Number(e.target.value) }))}
            />
          </label>
          <label className={styles.sliderLabel}>
            Rotate ({adjustments.rotationDeg}°)
            <input
              type="range"
              min="-25"
              max="25"
              step="1"
              value={adjustments.rotationDeg}
              onChange={(e) => setAdjustments((prev) => ({ ...prev, rotationDeg: Number(e.target.value) }))}
            />
          </label>
          <label className={styles.sliderLabel}>
            Move Horizontal ({Math.round(adjustments.offsetX * 100)}%)
            <input
              type="range"
              min="-0.3"
              max="0.3"
              step="0.02"
              value={adjustments.offsetX}
              onChange={(e) => setAdjustments((prev) => ({ ...prev, offsetX: Number(e.target.value) }))}
            />
          </label>
          <label className={styles.sliderLabel}>
            Move Vertical ({Math.round(adjustments.offsetY * 100)}%)
            <input
              type="range"
              min="-0.3"
              max="0.3"
              step="0.02"
              value={adjustments.offsetY}
              onChange={(e) => setAdjustments((prev) => ({ ...prev, offsetY: Number(e.target.value) }))}
            />
          </label>
          <label className={styles.sliderLabel}>
            Brightness ({Math.round(adjustments.brightness * 100)}%)
            <input
              type="range"
              min="0.6"
              max="1.5"
              step="0.05"
              value={adjustments.brightness}
              onChange={(e) => setAdjustments((prev) => ({ ...prev, brightness: Number(e.target.value) }))}
            />
          </label>
        </div>

        {previewResult?.checks && previewResult.checks.length > 0 && (
          <div className={styles.checksList}>
            {previewResult.checks.map((c) => (
              <div key={c.key} className={styles.checkRow}>
                <span>{c.label}</span>
                <StatusText tone={c.passed ? 'success' : 'danger'} label={c.message} />
              </div>
            ))}
          </div>
        )}

        <label className={styles.consentBox}>
          <input
            type="checkbox"
            checked={consentAccepted}
            onChange={(e) => setConsentAccepted(e.target.checked)}
          />
          <span>{consentLine}</span>
        </label>

        <div className={styles.actionsRow}>
          {sourceDataUrl && (
            <>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => void runPipeline({ previewOnly: true })}
              >
                {busy ? 'Processing...' : 'Preview Before & After'}
              </Button>
              <Button
                type="button"
                disabled={busy || !consentAccepted}
                onClick={() => void runPipeline({ previewOnly: false })}
              >
                Submit & Process Portrait
              </Button>
            </>
          )}
          {canHrManage && targetUserId !== 'me' && (
            <>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void handleHrReprocess()}>
                HR Reprocess Original
              </Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void handleHrDecision('approve')}>
                HR Approve Photo
              </Button>
              <Button type="button" variant="danger" disabled={busy} onClick={() => void handleHrDecision('reject')}>
                HR Reject
              </Button>
            </>
          )}
          <Button type="button" variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
}
