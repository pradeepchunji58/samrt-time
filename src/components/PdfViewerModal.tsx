import { useEffect, useRef, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { api } from '../api/client';
import { Button } from './ui/Button';
import { Modal } from './ui/Modal';

interface PdfViewerModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  pdfPath: string | null;
  filename?: string;
  subtitle?: string;
}

export function PdfViewerModal({ open, onClose, title, pdfPath, filename = 'document.pdf', subtitle }: PdfViewerModalProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    if (!open || !pdfPath) {
      setBlobUrl(null);
      setError(null);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setLoading(true);
    setError(null);
    setBlobUrl(null);

    api
      .fetchPdfBlob(pdfPath)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Unable to generate PDF document');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [open, pdfPath]);

  function handleDownload() {
    if (!blobUrl) return;
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
    a.click();
  }

  function handlePrint() {
    const win = iframeRef.current?.contentWindow;
    if (win) {
      win.focus();
      win.print();
    } else {
      window.print();
    }
  }

  return (
    <Modal open={open} onClose={onClose} size="xl" title={title} subtitle={subtitle}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-2)' }}>
          <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
            Black &amp; White Print-Ready PDF · {filename}
          </span>
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <Button size="sm" variant="secondary" disabled={!blobUrl} onClick={handlePrint}>
              <Printer size={14} /> Print PDF
            </Button>
            <Button size="sm" disabled={!blobUrl} onClick={handleDownload}>
              <Download size={14} /> Download PDF
            </Button>
          </div>
        </div>

        {loading && (
          <div
            style={{
              height: '64vh',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              backgroundColor: 'var(--color-surface-subtle)',
              color: 'var(--color-text-secondary)',
              fontSize: 14,
            }}
          >
            Generating PDF document...
          </div>
        )}

        {error && !loading && (
          <div
            style={{
              padding: 'var(--space-4)',
              border: '1px solid var(--color-danger-border)',
              borderRadius: 'var(--radius-md)',
              backgroundColor: 'var(--color-danger-soft)',
              color: 'var(--color-danger)',
              fontSize: 13,
            }}
          >
            {error}
          </div>
        )}

        {blobUrl && !loading && (
          <iframe
            ref={iframeRef}
            title={title}
            src={blobUrl}
            style={{
              width: '100%',
              height: '66vh',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              backgroundColor: 'var(--color-print-bg)',
            }}
          />
        )}
      </div>
    </Modal>
  );
}
