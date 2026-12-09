import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Printer } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { SelectField } from '../ui/Input';
import styles from './assets.module.css';

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  filterSummary?: string;
  companyName: string;
  companyLogoUrl?: string;
  printedBy?: string;
  lang: 'en' | 'ar';
  children: ReactNode;
}

export function ReportPrintModal({
  open,
  onClose,
  title,
  filterSummary,
  companyName,
  companyLogoUrl,
  printedBy,
  lang,
  children,
}: Props) {
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('landscape');
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    if (!printing) return;
    document.body.setAttribute('data-asset-printing', '1');
    const after = () => {
      document.body.removeAttribute('data-asset-printing');
      setPrinting(false);
    };
    window.addEventListener('afterprint', after);
    const t = window.setTimeout(() => window.print(), 80);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('afterprint', after);
      document.body.removeAttribute('data-asset-printing');
    };
  }, [printing]);

  const printableBody = (
    <div className={styles.printSheetWrap}>
      <style>{`@page { size: A4 ${orientation}; margin: 12mm; }`}</style>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          borderBottom: '2px solid var(--color-print-ink)',
          paddingBottom: 8,
          marginBottom: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {companyLogoUrl ? (
            <img src={companyLogoUrl} alt={companyName} className={styles.printLogoGray} />
          ) : (
            <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--color-print-ink)' }}>{companyName}</div>
          )}
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-print-ink)' }}>{companyName}</div>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-print-ink)' }}>{title}</div>
            {filterSummary && <div style={{ fontSize: 11, color: 'var(--color-print-muted-text)' }}>{filterSummary}</div>}
          </div>
        </div>
        <div style={{ textAlign: 'end', fontSize: 11, color: 'var(--color-print-ink)' }}>
          <div>{new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC</div>
          {printedBy && <div>{lang === 'ar' ? `المستخدم: ${printedBy}` : `Prepared by: ${printedBy}`}</div>}
        </div>
      </div>
      {children}
      <div
        style={{
          marginTop: 12,
          paddingTop: 6,
          borderTop: '1px solid var(--color-print-border)',
          fontSize: 10,
          display: 'flex',
          justifyContent: 'space-between',
          color: 'var(--color-print-muted-text)',
        }}
      >
        <span>{companyName}</span>
        <span>{lang === 'ar' ? 'صفحة 1 من 1' : 'Page 1 of 1'}</span>
      </div>
    </div>
  );

  return (
    <>
      <Modal open={open} onClose={onClose} size="xl" title={title}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 'var(--space-3)' }}>
            <SelectField
              id="report-print-orient"
              label={lang === 'ar' ? 'اتجاه الطباعة (A4)' : 'Print Orientation (A4)'}
              value={orientation}
              onChange={(e) => setOrientation(e.target.value as 'portrait' | 'landscape')}
            >
              <option value="portrait">{lang === 'ar' ? 'عمودي (Portrait)' : 'A4 Portrait'}</option>
              <option value="landscape">{lang === 'ar' ? 'أفقي (Landscape)' : 'A4 Landscape'}</option>
            </SelectField>
            <Button onClick={() => setPrinting(true)}>
              <Printer size={15} /> {lang === 'ar' ? 'طباعة' : 'Print Report'}
            </Button>
          </div>
          <div style={{ maxHeight: '64vh', overflowY: 'auto' }}>{printableBody}</div>
        </div>
      </Modal>
      {printing && createPortal(<div className={styles.printPortal}>{printableBody}</div>, document.body)}
    </>
  );
}
