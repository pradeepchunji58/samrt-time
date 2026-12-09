import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { SelectField } from '../ui/Input';
import { QrCodeMatrix } from '../QrCodeMatrix';
import { assetQrUrl } from './assetHelpers';
import styles from './assets.module.css';

export interface PrintableQrItem {
  id: string;
  tag: string;
  brand?: string;
  model?: string;
  description?: string;
  qrToken: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  items: PrintableQrItem[];
  companyName?: string;
  lang: 'en' | 'ar';
}

export function QrLabelPrintModal({ open, onClose, items, companyName, lang }: Props) {
  const [labelSize, setLabelSize] = useState<'small' | 'medium' | 'a4_sheet'>('medium');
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

  const qrPx = labelSize === 'small' ? 68 : labelSize === 'medium' ? 104 : 84;
  const gridClass = labelSize === 'medium' ? styles.qrGridMedium : styles.qrGridSmall;

  const sheetContent = (
    <div className={styles.printSheetWrap}>
      {companyName && (
        <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 10 }}>
          {companyName} — {lang === 'ar' ? 'ملصقات رموز QR للأصول' : 'Asset QR Labels'} ({items.length})
        </div>
      )}
      <div className={gridClass}>
        {items.map((item) => {
          const url = assetQrUrl(item.qrToken);
          return (
            <div key={item.id} className={styles.qrLabelCard}>
              <QrCodeMatrix value={url} size={qrPx} label={`QR ${item.tag}`} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 700, wordBreak: 'break-word' }}>{item.tag}</div>
                <div style={{ fontSize: 11 }}>
                  {[item.brand, item.model].filter(Boolean).join(' ') || item.description || ''}
                </div>
                {labelSize !== 'small' && item.description && (
                  <div style={{ fontSize: 10, opacity: 0.8 }}>{item.description}</div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        size="lg"
        title={lang === 'ar' ? 'طباعة ملصقات QR للأصول' : 'Print Asset QR Labels'}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div className={styles.grid2}>
            <SelectField
              id="qr-label-size"
              label={lang === 'ar' ? 'حجم الملصق / التنسيق' : 'Label Layout'}
              value={labelSize}
              onChange={(e) => setLabelSize(e.target.value as 'small' | 'medium' | 'a4_sheet')}
            >
              <option value="small">{lang === 'ar' ? 'ملصق صغير (4 أعمدة)' : 'Small Sticker (4 per row)'}</option>
              <option value="medium">{lang === 'ar' ? 'ملصق متوسط (2 عمود)' : 'Medium Sticker (2 per row)'}</option>
              <option value="a4_sheet">{lang === 'ar' ? 'ورقة A4 متعددة الملصقات' : 'A4 Multi-Label Sheet'}</option>
            </SelectField>
            <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end' }}>
              <Button onClick={() => setPrinting(true)} disabled={items.length === 0}>
                <Printer size={15} /> {lang === 'ar' ? 'طباعة الآن' : 'Print Labels'}
              </Button>
            </div>
          </div>

          <div style={{ maxHeight: '58vh', overflowY: 'auto' }}>{sheetContent}</div>
        </div>
      </Modal>
      {printing && createPortal(<div className={styles.printPortal}>{sheetContent}</div>, document.body)}
    </>
  );
}
