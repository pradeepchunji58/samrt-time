import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileText,
  Maximize2,
  Minimize2,
  StickyNote,
} from 'lucide-react';
import { api } from '../api/client';
import { PdfViewerModal } from '../components/PdfViewerModal';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import {
  PRESENTATION_SLIDES,
  SLIDE_HEIGHT_PX,
  SLIDE_WIDTH_PX,
} from '../presentation/deckData';
import { SlideRenderer } from '../presentation/SlideRenderer';
import { exportManagementPresentationPptx } from '../utils/exportPresentationPptx';
import type { Lang } from '../i18n/translations';

interface Props {
  lang: Lang;
}

export function ManagementPresentationPage({ lang }: Props) {
  const [slideIndex, setSlideIndex] = useState(0);
  const [fitMode, setFitMode] = useState<'fit' | 'actual'>('fit');
  const [showNotes, setShowNotes] = useState(true);
  const [downloadingPptx, setDownloadingPptx] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [previewPdfOpen, setPreviewPdfOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [stageWidth, setStageWidth] = useState<number>(960);

  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const activeSlide = PRESENTATION_SLIDES[slideIndex] || PRESENTATION_SLIDES[0];

  useEffect(() => {
    const el = stageWrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const next = el.clientWidth;
      if (next > 0) setStageWidth(next);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        setSlideIndex((i) => Math.min(PRESENTATION_SLIDES.length - 1, i + 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        setSlideIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const scale =
    fitMode === 'actual' ? 1 : Math.max(0.28, Math.min(1, stageWidth / SLIDE_WIDTH_PX));
  const scaledWidth = Math.round(SLIDE_WIDTH_PX * scale);
  const scaledHeight = Math.round(SLIDE_HEIGHT_PX * scale);

  async function handleDownloadPptx() {
    setErrorMsg(null);
    setDownloadingPptx(true);
    try {
      await exportManagementPresentationPptx('HRMS-Management-Proposal-2026-12-11.pptx');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate PowerPoint file');
    } finally {
      setDownloadingPptx(false);
    }
  }

  async function handleDownloadPdf() {
    setErrorMsg(null);
    setDownloadingPdf(true);
    try {
      const blob = await api.downloadPresentationPdf();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.style.display = 'none';
      a.href = url;
      a.download = 'HRMS-Management-Proposal-2026-12-11.pdf';
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
        a.remove();
      }, 10_000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to generate PDF file');
    } finally {
      setDownloadingPdf(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 pb-6" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={slideIndex === 0}
              onClick={() => setSlideIndex((i) => Math.max(0, i - 1))}
              aria-label="Previous slide"
            >
              <ChevronLeft size={16} />
              Prev
            </Button>
            <span className="px-2 text-xs font-semibold tabular-nums text-[var(--color-text)]">
              Slide {activeSlide.number} of {PRESENTATION_SLIDES.length}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={slideIndex >= PRESENTATION_SLIDES.length - 1}
              onClick={() => setSlideIndex((i) => Math.min(PRESENTATION_SLIDES.length - 1, i + 1))}
              aria-label="Next slide"
            >
              Next
              <ChevronRight size={16} />
            </Button>

            <select
              aria-label="Jump to slide"
              value={slideIndex}
              onChange={(e) => setSlideIndex(Number(e.target.value))}
              className="h-8 max-w-[320px] rounded border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-2.5 text-xs font-medium text-[var(--color-text)]"
            >
              {PRESENTATION_SLIDES.map((s, idx) => (
                <option key={s.id} value={idx}>
                  {String(s.number).padStart(2, '0')}. {s.title}
                </option>
              ))}
            </select>

            <Button
              variant="secondary"
              size="sm"
              onClick={() => setFitMode((m) => (m === 'fit' ? 'actual' : 'fit'))}
              title={fitMode === 'fit' ? 'View 1280x720 actual pixels' : 'Fit to container width'}
            >
              {fitMode === 'fit' ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
              {fitMode === 'fit' ? 'Fit Width' : '1280×720 (100%)'}
            </Button>

            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowNotes((v) => !v)}
            >
              <StickyNote size={14} />
              {showNotes ? 'Hide Notes' : 'Show Notes'}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              disabled={downloadingPptx}
              onClick={handleDownloadPptx}
            >
              <Download size={15} />
              {downloadingPptx ? 'Building PPTX...' : 'Download PowerPoint (.pptx)'}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={downloadingPdf}
              onClick={handleDownloadPdf}
            >
              <FileText size={15} />
              {downloadingPdf ? 'Building PDF...' : 'Download PDF'}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPreviewPdfOpen(true)}
            >
              <Eye size={15} />
              Preview PDF
            </Button>
          </div>
        </div>

        {errorMsg && (
          <div className="mt-3 rounded border border-[var(--color-danger)] px-3 py-2 text-xs text-[var(--color-danger)]">
            {errorMsg}
          </div>
        )}
      </Card>

      {/* Scaled 16:9 Live Preview Canvas (1280x720 logical pixels) */}
      <div ref={stageWrapRef} className="w-full overflow-x-auto">
        <div
          className="mx-auto border border-[var(--border-subtle)] bg-[var(--surface)]"
          style={{
            width: scaledWidth,
            height: scaledHeight,
            overflow: 'hidden',
            position: 'relative',
          }}
        >
          <div
            style={{
              width: SLIDE_WIDTH_PX,
              height: SLIDE_HEIGHT_PX,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
          >
            <SlideRenderer slide={activeSlide} />
          </div>
        </div>
      </div>

      {/* Quick Slide Index Strip */}
      <Card>
        <div className="mb-2 flex items-center justify-between text-xs text-[var(--color-text-muted)]">
          <span className="font-semibold text-[var(--color-text)]">
            Slide Index ({PRESENTATION_SLIDES.length} Slides — 16:9 · 1280×720)
          </span>
          <span>Code-verified baseline · Use Left / Right arrow keys to navigate</span>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {PRESENTATION_SLIDES.map((s, idx) => {
            const isSelected = idx === slideIndex;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setSlideIndex(idx)}
                className={`flex min-w-[156px] max-w-[156px] shrink-0 flex-col items-start rounded-xl border px-2.5 py-2 text-start transition-colors ${
                  isSelected
                    ? 'border-[var(--olive)] bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--ink)] hover:border-[var(--olive)]'
                }`}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--olive-ink)]">
                  Slide {String(s.number).padStart(2, '0')}
                </span>
                <span className="mt-0.5 line-clamp-2 text-[11px] font-medium leading-tight">
                  {s.title}
                </span>
              </button>
            );
          })}
        </div>
      </Card>

      {/* Speaker Notes */}
      {showNotes && (
        <Card>
          <div className="flex flex-col gap-1">
            <div className="text-xs font-bold uppercase tracking-wider text-[var(--olive)]">
              Presenter Notes — Slide {activeSlide.number}
            </div>
            <p className="text-sm leading-relaxed text-[var(--color-text-secondary)]">
              {activeSlide.speakerNotes}
            </p>
          </div>
        </Card>
      )}

      <PdfViewerModal
        open={previewPdfOpen}
        onClose={() => setPreviewPdfOpen(false)}
        title="Management Presentation PDF Preview"
        subtitle="25-Slide 16:9 Vector PDF with Embedded Figtree & Newsreader Fonts"
        pdfPath="/presentation/pdf"
        filename="HRMS-Management-Proposal-2026-12-11.pdf"
      />
    </div>
  );
}
