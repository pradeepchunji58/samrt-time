import { useState, useRef, type ReactNode } from 'react';
import {
  Download,
  ExternalLink,
  Maximize2,
  Minimize2,
  Printer,
  RotateCw,
  Search,
  ZoomIn,
  ZoomOut,
  X,
  ChevronLeft,
  ChevronRight,
  FileText,
} from 'lucide-react';
import { Button } from './ui/Button';

interface SharedDocumentViewerProps {
  url?: string | null;
  fileName?: string;
  mimeType?: string;
  isOpen: boolean;
  onClose: () => void;
  onDownload?: () => void;
  lang?: 'en' | 'ar';
}

export function SharedDocumentViewer({
  url,
  fileName = 'Document',
  mimeType = '',
  isOpen,
  onClose,
  onDownload,
  lang = 'en',
}: SharedDocumentViewerProps) {
  const [zoom, setZoom] = useState(100);
  const [rotation, setRotation] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const containerRef = useRef<HTMLDivElement>(null);

  if (!isOpen) return null;

  const isPdf = mimeType.includes('pdf') || (url && url.toLowerCase().includes('.pdf')) || fileName.toLowerCase().endsWith('.pdf');
  const isImage = mimeType.includes('image') || /\.(png|jpg|jpeg|webp|gif)$/i.test(fileName);

  function handleZoomIn() {
    setZoom((prev) => Math.min(300, prev + 25));
  }

  function handleZoomOut() {
    setZoom((prev) => Math.max(50, prev - 25));
  }

  function handleRotate() {
    setRotation((prev) => (prev + 90) % 360);
  }

  function toggleFullscreen() {
    if (!containerRef.current) return;
    if (!isFullscreen) {
      if (containerRef.current.requestFullscreen) {
        containerRef.current.requestFullscreen().catch(() => {});
      }
      setIsFullscreen(true);
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
      setIsFullscreen(false);
    }
  }

  function handlePrint() {
    if (!url) return;
    const win = window.open(url, '_blank');
    if (win) {
      win.focus();
      setTimeout(() => win.print(), 1000);
    }
  }

  const isAr = lang === 'ar';

  return (
    <div
      ref={containerRef}
      style={{
        position: isFullscreen ? 'fixed' : 'absolute',
        inset: 0,
        zIndex: 9999,
        backgroundColor: 'var(--color-surface)',
        display: 'flex',
        flexDirection: 'column',
        border: '1px solid var(--color-border)',
        borderRadius: isFullscreen ? 0 : 'var(--radius-lg)',
        boxShadow: 'var(--color-shadow-panel)',
        overflow: 'hidden',
      }}
    >
      {/* Top toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 16px',
          backgroundColor: 'var(--color-surface-subtle)',
          borderBottom: '1px solid var(--color-border)',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <FileText size={18} style={{ color: 'var(--color-primary)' }} />
          <span style={{ fontWeight: 600, fontSize: 14, color: 'var(--color-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 280 }}>
            {fileName}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {isPdf && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginRight: 8, fontSize: 13 }}>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 4, padding: '2px 6px', cursor: 'pointer' }}
                title="Previous page"
              >
                {isAr ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
              </button>
              <span>Page {currentPage}</span>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => p + 1)}
                style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 4, padding: '2px 6px', cursor: 'pointer' }}
                title="Next page"
              >
                {isAr ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
              </button>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'var(--color-surface)', padding: '2px 6px', borderRadius: 4, border: '1px solid var(--color-border)' }}>
            <Search size={14} style={{ color: 'var(--color-text-muted)' }} />
            <input
              type="text"
              placeholder={isAr ? 'بحث في المستند...' : 'Search text...'}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              style={{ border: 'none', background: 'transparent', fontSize: 12, outline: 'none', width: 110, color: 'var(--color-text)' }}
            />
          </div>

          <button
            type="button"
            onClick={handleZoomOut}
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 4, padding: 6, cursor: 'pointer', color: 'var(--color-text)' }}
            title="Zoom out"
          >
            <ZoomOut size={15} />
          </button>
          <span style={{ fontSize: 12, fontWeight: 500, minWidth: 38, textAlign: 'center' }}>{zoom}%</span>
          <button
            type="button"
            onClick={handleZoomIn}
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 4, padding: 6, cursor: 'pointer', color: 'var(--color-text)' }}
            title="Zoom in"
          >
            <ZoomIn size={15} />
          </button>

          <button
            type="button"
            onClick={handleRotate}
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 4, padding: 6, cursor: 'pointer', color: 'var(--color-text)' }}
            title="Rotate 90deg"
          >
            <RotateCw size={15} />
          </button>

          <button
            type="button"
            onClick={handlePrint}
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 4, padding: 6, cursor: 'pointer', color: 'var(--color-text)' }}
            title="Print"
          >
            <Printer size={15} />
          </button>

          {onDownload && (
            <Button variant="secondary" size="sm" onClick={onDownload} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Download size={14} />
              <span>{isAr ? 'تحميل' : 'Download'}</span>
            </Button>
          )}

          <button
            type="button"
            onClick={toggleFullscreen}
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 4, padding: 6, cursor: 'pointer', color: 'var(--color-text)' }}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          >
            {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>

          <button
            type="button"
            onClick={onClose}
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 4, padding: 6, cursor: 'pointer', color: 'var(--color-text)' }}
            title="Close viewer"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Main preview body */}
      <div
        style={{
          flex: 1,
          overflow: 'auto',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'var(--color-canvas)',
          padding: 20,
          position: 'relative',
        }}
      >
        {url ? (
          isPdf ? (
            <iframe
              src={`${url}#page=${currentPage}&zoom=${zoom}`}
              title={fileName}
              style={{
                width: `${zoom}%`,
                height: '100%',
                minHeight: 600,
                border: 'none',
                transform: `rotate(${rotation}deg)`,
                transformOrigin: 'center center',
                backgroundColor: 'var(--color-print-bg)',
                boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
                borderRadius: 4,
              }}
            />
          ) : isImage ? (
            <img
              src={url}
              alt={fileName}
              style={{
                maxWidth: '100%',
                maxHeight: '100%',
                objectFit: 'contain',
                transform: `scale(${zoom / 100}) rotate(${rotation}deg)`,
                transition: 'transform 0.15s ease',
              }}
            />
          ) : (
            <iframe
              src={url}
              title={fileName}
              style={{ width: '100%', height: '100%', minHeight: 600, border: 'none' }}
            />
          )
        ) : (
          <div style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>
            {isAr ? 'لم يتم تحديد مستند للعرض' : 'No document selected for preview'}
          </div>
        )}
      </div>
    </div>
  );
}
