import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { Button } from './ui/Button';
import { StatusText } from './ui/StatusText';
import styles from '../pages/Pages.module.css';

export interface PreviewableDocumentItem {
  id: string;
  employeeId?: string;
  title: string;
  subtitle?: string;
  docType: string;
  mimeType: string;
  sizeBytes?: number;
  uploadedAtUtc?: string;
  reviewStatus?: 'pending' | 'approved' | 'rejected';
  reviewComment?: string;
  url: string;
}

interface Props {
  document: PreviewableDocumentItem | null;
  canReview?: boolean;
  onReviewDecision?: (doc: PreviewableDocumentItem, decision: 'approve' | 'reject', comment?: string) => Promise<void>;
}

export function DocumentSplitPreviewPane({ document: docItem, canReview = false, onReviewDecision }: Props) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [blobMime, setBlobMime] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoomPct, setZoomPct] = useState(100);
  const [rotateDeg, setRotateDeg] = useState(0);
  const [pdfPage, setPdfPage] = useState(1);
  const [rejectMode, setRejectMode] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);

  useEffect(() => {
    setZoomPct(100);
    setRotateDeg(0);
    setPdfPage(1);
    setRejectMode(false);
    setRejectReason('');
    if (!docItem?.url) {
      setBlobUrl(null);
      setBlobMime(null);
      setError(null);
      return;
    }
    let revoked = false;
    let createdUrl: string | null = null;
    setLoading(true);
    setError(null);
    api
      .fetchProtectedBlob(docItem.url)
      .then((blob) => {
        if (revoked) return;
        createdUrl = URL.createObjectURL(blob);
        setBlobUrl(createdUrl);
        setBlobMime(blob.type || null);
      })
      .catch((err) => {
        if (revoked) return;
        setError(err instanceof Error ? err.message : 'Unable to load document');
        setBlobUrl(null);
        setBlobMime(null);
      })
      .finally(() => {
        if (!revoked) setLoading(false);
      });
    return () => {
      revoked = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [docItem?.id, docItem?.url]);

  if (!docItem) {
    return (
      <div className={styles.previewPane}>
        <div className={styles.sectionHeading}>Document Preview</div>
        <div className={styles.previewViewport}>
          <span className={styles.moduleMeta}>Select a document to preview, download, print, or review.</span>
        </div>
      </div>
    );
  }

  const effectiveMime = (blobMime || docItem.mimeType).toLowerCase();
  const isPdf = effectiveMime.includes('pdf') || (!blobMime && docItem.title.toLowerCase().endsWith('.pdf'));
  const isImage = effectiveMime.startsWith('image/');

  function handleDownload() {
    if (!blobUrl || !docItem) return;
    const a = window.document.createElement('a');
    a.href = blobUrl;
    a.download = docItem.title || 'document';
    a.click();
  }

  function handlePrint() {
    if (!blobUrl) return;
    const frame = window.document.createElement('iframe');
    frame.style.position = 'fixed';
    frame.style.right = '0';
    frame.style.bottom = '0';
    frame.style.width = '0';
    frame.style.height = '0';
    frame.style.border = '0';
    frame.src = blobUrl;
    frame.onload = () => {
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } catch {
        // Fallback to page print when iframe printing is blocked
        window.print();
      }
      setTimeout(() => {
        frame.remove();
      }, 2000);
    };
    window.document.body.appendChild(frame);
  }

  async function submitDecision(decision: 'approve' | 'reject') {
    if (!docItem || !onReviewDecision) return;
    if (decision === 'reject' && !rejectReason.trim()) {
      setError('Please enter a rejection reason.');
      return;
    }
    setReviewBusy(true);
    setError(null);
    try {
      await onReviewDecision(docItem, decision, rejectReason.trim() || undefined);
      setRejectMode(false);
      setRejectReason('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Review action failed');
    } finally {
      setReviewBusy(false);
    }
  }

  return (
    <div className={styles.previewPane}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 14 }}>{docItem.title}</div>
          <div className={styles.moduleMeta}>
            {docItem.subtitle ? `${docItem.subtitle} · ` : ''}
            {docItem.docType}
            {typeof docItem.sizeBytes === 'number' ? ` · ${Math.max(1, Math.round(docItem.sizeBytes / 1024))} KB` : ''}
          </div>
        </div>
        {docItem.reviewStatus && (
          <StatusText
            tone={
              docItem.reviewStatus === 'approved'
                ? 'success'
                : docItem.reviewStatus === 'rejected'
                  ? 'danger'
                  : 'warning'
            }
            label={docItem.reviewStatus}
          />
        )}
      </div>

      {docItem.reviewComment && (
        <div className={styles.moduleMeta}>Review Note: {docItem.reviewComment}</div>
      )}

      <div className={styles.actionRow}>
        <Button size="sm" variant="secondary" onClick={() => setZoomPct((z) => Math.max(50, z - 25))}>
          − Zoom
        </Button>
        <span className={styles.monoCell} style={{ fontSize: 12 }}>{zoomPct}%</span>
        <Button size="sm" variant="secondary" onClick={() => setZoomPct((z) => Math.min(250, z + 25))}>
          + Zoom
        </Button>
        {isImage && (
          <Button size="sm" variant="secondary" onClick={() => setRotateDeg((d) => (d + 90) % 360)}>
            Rotate 90°
          </Button>
        )}
        {isPdf && (
          <>
            <Button size="sm" variant="secondary" onClick={() => setPdfPage((p) => Math.max(1, p - 1))}>
              Page −
            </Button>
            <span className={styles.monoCell} style={{ fontSize: 12 }}>P.{pdfPage}</span>
            <Button size="sm" variant="secondary" onClick={() => setPdfPage((p) => p + 1)}>
              Page +
            </Button>
          </>
        )}
        <Button size="sm" variant="secondary" disabled={!blobUrl} onClick={handleDownload}>
          Download
        </Button>
        <Button size="sm" variant="secondary" disabled={!blobUrl} onClick={handlePrint}>
          Print
        </Button>
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}

      <div className={styles.previewViewport}>
        {loading && <span className={styles.moduleMeta}>Loading preview...</span>}
        {!loading && blobUrl && isImage && (
          <img
            src={blobUrl}
            alt={docItem.title}
            style={{
              maxWidth: '100%',
              maxHeight: '100%',
              transform: `scale(${zoomPct / 100}) rotate(${rotateDeg}deg)`,
              transformOrigin: 'center center',
              transition: 'transform 0.15s ease',
            }}
          />
        )}
        {!loading && blobUrl && isPdf && (
          <iframe
            key={`${docItem.id}-${pdfPage}-${zoomPct}`}
            src={`${blobUrl}#page=${pdfPage}&zoom=${zoomPct}`}
            title={docItem.title}
            style={{ width: '100%', height: '100%', border: 0 }}
          />
        )}
        {!loading && blobUrl && !isImage && !isPdf && (
          <div style={{ padding: 20, textAlign: 'center' }}>
            <div className={styles.moduleMeta} style={{ marginBottom: 8 }}>
              Preview not directly renderable for MIME type {docItem.mimeType}.
            </div>
            <Button size="sm" variant="secondary" onClick={handleDownload}>
              Download File
            </Button>
          </div>
        )}
      </div>

      {canReview && onReviewDecision && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rejectMode && (
            <textarea
              className={styles.reviewTextarea}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Enter required rejection reason..."
            />
          )}
          <div className={styles.actionRow}>
            <Button size="sm" disabled={reviewBusy} onClick={() => void submitDecision('approve')}>
              Approve
            </Button>
            {rejectMode ? (
              <>
                <Button size="sm" variant="danger" disabled={reviewBusy} onClick={() => void submitDecision('reject')}>
                  Confirm Reject
                </Button>
                <Button size="sm" variant="secondary" disabled={reviewBusy} onClick={() => setRejectMode(false)}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button size="sm" variant="danger" disabled={reviewBusy} onClick={() => setRejectMode(true)}>
                Reject
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
