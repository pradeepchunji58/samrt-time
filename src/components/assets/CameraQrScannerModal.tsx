import { useEffect, useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { TextField } from '../ui/Input';

interface Props {
  open: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
  lang: 'en' | 'ar';
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

export function CameraQrScannerModal({ open, onClose, onDetected, lang }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [detectorSupported, setDetectorSupported] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let raf = 0;

    async function start() {
      setError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(lang === 'ar' ? 'المتصفح لا يدعم الوصول إلى الكاميرا.' : 'Camera access is not supported in this browser.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        const DetectorCtor = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
        if (DetectorCtor) {
          setDetectorSupported(true);
          const detector = new DetectorCtor({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13'] });
          const scanLoop = async () => {
            if (cancelled || !videoRef.current) return;
            try {
              const found = await detector.detect(videoRef.current);
              const val = found.find((f) => f.rawValue)?.rawValue;
              if (val) {
                onDetected(val);
                onClose();
                return;
              }
            } catch {
              // ignore transient frame error
            }
            raf = window.requestAnimationFrame(() => {
              window.setTimeout(() => void scanLoop(), 250);
            });
          };
          void scanLoop();
        } else {
          setDetectorSupported(false);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : lang === 'ar' ? 'تعذر فتح الكاميرا' : 'Could not open camera');
      }
    }

    void start();
    return () => {
      cancelled = true;
      if (raf) window.cancelAnimationFrame(raf);
      if (stream) stream.getTracks().forEach((t) => t.stop());
    };
  }, [open, lang, onDetected, onClose]);

  return (
    <Modal open={open} onClose={onClose} title={lang === 'ar' ? 'ماسح الكاميرا لرمز QR' : 'Phone Camera QR Scanner'}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        {error && (
          <div style={{ color: 'var(--color-danger)', fontSize: 13 }}>{error}</div>
        )}
        <div
          style={{
            width: '100%',
            aspectRatio: '4 / 3',
            backgroundColor: 'var(--color-surface-subtle)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-md)',
            overflow: 'hidden',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <video ref={videoRef} playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        </div>
        <div style={{ fontSize: 12, color: 'var(--color-text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
          <Camera size={14} />
          {detectorSupported
            ? lang === 'ar'
              ? 'وجّه الكاميرا نحو رمز QR أو الباركود ليتم التعرف التلقائي.'
              : 'Point the camera at the asset QR label or barcode for automatic capture.'
            : lang === 'ar'
              ? 'هذا المتصفح لا يدعم BarcodeDetector التلقائي؛ يمكنك إدخال الرمز أدناه.'
              : 'Automatic BarcodeDetector unavailable in this browser; enter scanned tag/token below.'}
        </div>
        <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-end' }}>
          <div style={{ flex: 1 }}>
            <TextField
              id="camera-fallback-code"
              label={lang === 'ar' ? 'إدخال يدوي / قارئ USB' : 'Manual / USB Scan Input'}
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              placeholder="Asset tag, serial, or QR URL"
            />
          </div>
          <Button
            onClick={() => {
              if (!manualCode.trim()) return;
              onDetected(manualCode.trim());
              setManualCode('');
              onClose();
            }}
          >
            {lang === 'ar' ? 'تحقق' : 'Scan'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
