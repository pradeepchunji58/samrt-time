import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Download, Printer } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { SelectField } from '../ui/Input';
import { QrCodeMatrix } from '../QrCodeMatrix';
import type { AssetConfigDTO, AssetCustodyDTO } from '../../types/api';
import { assetQrUrl, formatDateShort, formatMoney, interpolateTemplateVars } from './assetHelpers';
import styles from './assets.module.css';

interface HandoverPreviewProps {
  custodies: AssetCustodyDTO[];
  template: AssetConfigDTO['handoverTemplate'];
  companyName: string;
  companyLogoUrl?: string;
  canViewValue: boolean;
  orientationOverride?: 'portrait' | 'landscape';
  printedByName?: string;
  lang: 'en' | 'ar';
}

export function HandoverPrintableDocument({
  custodies,
  template,
  companyName,
  companyLogoUrl,
  canViewValue,
  orientationOverride,
  printedByName,
  lang,
}: HandoverPreviewProps) {
  const first = custodies[0];
  if (!first) return null;

  const orientation = orientationOverride ?? template.orientation;
  const hasSecondary = Boolean(first.secondaryEmployeeName || first.secondaryContractorName);
  const hasAnyRemarks = custodies.some((c) => Boolean(c.remarks && c.remarks.trim()));
  const showRemarksCol =
    template.showRemarksColumn === 'always' || (template.showRemarksColumn === 'auto' && hasAnyRemarks);
  const showValueCol = canViewValue && template.showValueColumn;
  const totalValue = custodies.reduce((s, c) => s + Number(c.totalCostValue || 0), 0);

  const vars: Record<string, string> = {
    companyName,
    handoverNumber: first.handoverNumber,
    deployDate: formatDateShort(first.deployDate),
    projectName: first.projectName,
    locationName: first.locationName || '—',
    primaryCustodian: first.primaryEmployeeName,
    primaryCode: first.primaryEmployeeCode || '—',
    secondaryCustodian: first.secondaryEmployeeName || first.secondaryContractorName || '—',
    assetCount: String(custodies.length),
  };

  const title = lang === 'ar' ? template.headerTitleAr : template.headerTitleEn;
  const subTitle = hasSecondary
    ? lang === 'ar'
      ? 'سجل عهدة مزدوج (موظف شركة + مستلم فرعي)'
      : 'Dual Custodian Record (Primary TDC + Secondary)'
    : lang === 'ar'
      ? 'نموذج تسليم عهدة تقنية المعلومات وإقرار المستلم'
      : 'IT Asset Handover and Custodian Acknowledgement';

  const termsText = interpolateTemplateVars(lang === 'ar' ? template.termsAr : template.termsEn, vars);
  const footerNote = interpolateTemplateVars(lang === 'ar' ? template.footerNoteAr : template.footerNoteEn, vars);

  // Split into pages of 6 or 8 assets (Task C1 configurable, default 8) with repeated headers and per-page bottom QR codes
  const rowsPerPage = template.assetsPerPage === 6 ? 6 : 8;
  const pages: AssetCustodyDTO[][] = [];
  for (let i = 0; i < custodies.length; i += rowsPerPage) {
    pages.push(custodies.slice(i, i + rowsPerPage));
  }
  const totalPages = Math.max(1, pages.length);
  const latestRevision = custodies.reduce((m, c) => Math.max(m, Number(c.revisionNumber ?? 1)), 1);
  const formNumberDisplay = `${first.baseFormNumber || first.handoverNumber.replace(/-R\d+$/i, '')}-R${latestRevision}`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <style>{`@page { size: A4 ${orientation}; margin: 12mm; }`}</style>
      {pages.map((pageRows, pageIdx) => (
        <div
          key={pageIdx}
          data-print-page={pageIdx + 1}
          className={styles.printSheetWrap}
          style={{
            pageBreakAfter: pageIdx < totalPages - 1 ? 'always' : 'auto',
            minHeight: orientation === 'landscape' ? '180mm' : '255mm',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div>
            {/* Repeated B&W Header */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                borderBottom: '2px solid var(--color-print-ink)',
                paddingBottom: 8,
                marginBottom: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {companyLogoUrl ? (
                  <img src={companyLogoUrl} alt={companyName} className={styles.printLogoGray} />
                ) : (
                  <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--color-print-ink)' }}>{companyName}</div>
                )}
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-print-ink)' }}>{companyName}</div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-print-ink)' }}>{title}</div>
                  <div style={{ fontSize: 11, color: 'var(--color-print-muted-text)' }}>{subTitle}</div>
                </div>
              </div>
              <div style={{ textAlign: 'end', fontSize: 11, color: 'var(--color-print-ink)' }}>
                <div>
                  <strong>{lang === 'ar' ? 'رقم النموذج:' : 'Form #:'}</strong> {formNumberDisplay}
                </div>
                <div>
                  <strong>{lang === 'ar' ? 'التاريخ:' : 'Date:'}</strong> {formatDateShort(first.deployDate)}
                </div>
                <div>
                  <strong>{lang === 'ar' ? 'المشروع / الموقع:' : 'Project / Location:'}</strong> {first.projectName}
                  {first.locationName ? ` — ${first.locationName}` : ''}
                </div>
                <div>
                  {lang === 'ar' ? `صفحة ${pageIdx + 1} من ${totalPages}` : `Page ${pageIdx + 1} of ${totalPages}`}
                </div>
              </div>
            </div>

                {pageIdx === 0 && (
              <div className={styles.grid2} style={{ marginBottom: 10 }}>
                <div style={{ border: '1px solid var(--color-print-border)', padding: 8, fontSize: 11 }}>
                  <div style={{ fontWeight: 700, marginBottom: 4 }}>
                    {lang === 'ar' ? 'القسم أ — المستلم الأساسي (موظف الشركة TDC)' : 'Section A — Primary Custodian (TDC Employee)'}
                  </div>
                  <div>
                    <strong>{lang === 'ar' ? 'الاسم:' : 'Name:'}</strong> {first.primaryEmployeeName}
                  </div>
                  <div>
                    <strong>{lang === 'ar' ? 'الرقم الوظيفي:' : 'Employee Code:'}</strong> {first.primaryEmployeeCode || '—'}
                    {first.primaryEmployeeIqama ? ` · ID/Iqama: ${first.primaryEmployeeIqama}` : ''}
                  </div>
                  <div>
                    <strong>{lang === 'ar' ? 'القسم:' : 'Department:'}</strong> {first.primaryEmployeeDepartment || '—'}
                  </div>
                </div>
                <div style={{ border: '1px solid var(--color-print-border)', padding: 8, fontSize: 11 }}>
                  <div style={{ fontWeight: 700, marginBottom: 4 }}>
                    {lang === 'ar' ? 'القسم ب — المستلم الفرعي (اختياري / مقاول)' : 'Section B — Secondary Custodian (Optional / Contractor)'}
                  </div>
                  {hasSecondary ? (
                    <>
                      <div>
                        <strong>{lang === 'ar' ? 'الاسم:' : 'Name:'}</strong> {first.secondaryEmployeeName || '—'}
                      </div>
                      <div>
                        <strong>{lang === 'ar' ? 'النوع / المقاول:' : 'Type / Contractor:'}</strong>{' '}
                        {first.secondaryEmployeeType || 'TDC'}
                        {first.secondaryContractorName ? ` — ${first.secondaryContractorName}` : ''}
                      </div>
                    </>
                  ) : (
                    <div>{lang === 'ar' ? 'لا يوجد مستلم فرعي' : 'None assigned (Single TDC custodian)'}</div>
                  )}
                </div>
              </div>
            )}

            {/* Section C: Assets Table */}
            <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 4 }}>
              {lang === 'ar' ? 'القسم ج — تفاصيل الأصول والملحقات' : `Section C — Assets & Accessories (${custodies.length} Total)`}
            </div>
            <table className={styles.printDocTable}>
              <thead>
                <tr>
                  <th>#</th>
                  <th>{lang === 'ar' ? 'رمز الأصل' : 'Asset Tag'}</th>
                  <th>{lang === 'ar' ? 'الوصف' : 'Description'}</th>
                  <th>{lang === 'ar' ? 'الطراز / الرقم التسلسلي' : 'Brand / Model / Serial'}</th>
                  <th>{lang === 'ar' ? 'الملحقات' : 'Accessories'}</th>
                  {showRemarksCol && <th>{lang === 'ar' ? 'ملاحظات' : 'Remarks'}</th>}
                  {showValueCol && <th>{lang === 'ar' ? 'القيمة' : 'Value'}</th>}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((c, idx) => (
                  <tr key={c.id}>
                    <td>{pageIdx * rowsPerPage + idx + 1}</td>
                    <td>
                      <strong>{c.assetTag}</strong>
                    </td>
                    <td>{c.assetDescription || c.assetCategoryName || '—'}</td>
                    <td>
                      {[c.assetBrand, c.assetModel].filter(Boolean).join(' ')}
                      {c.assetSerialNumber ? ` (${c.assetSerialNumber})` : ''}
                    </td>
                    <td>{c.accessories || '—'}</td>
                    {showRemarksCol && <td>{c.remarks || c.note || '—'}</td>}
                    {showValueCol && <td>{formatMoney(c.totalCostValue)}</td>}
                  </tr>
                ))}
              </tbody>
              {showValueCol && pageIdx === totalPages - 1 && (
                <tfoot>
                  <tr>
                    <td colSpan={showRemarksCol ? 6 : 5} style={{ textAlign: 'end', fontWeight: 700 }}>
                      {lang === 'ar' ? 'إجمالي قيمة الأصول:' : 'Total Asset Value:'}
                    </td>
                    <td style={{ fontWeight: 700 }}>{formatMoney(totalValue)}</td>
                  </tr>
                </tfoot>
              )}
            </table>

            {/* Section D: Terms & Signatures on final page */}
            {pageIdx === totalPages - 1 && (
              <>
                <div style={{ border: '1px solid var(--color-print-border)', padding: 8, marginTop: 10, fontSize: 10, whiteSpace: 'pre-line' }}>
                  <div style={{ fontWeight: 700, marginBottom: 4 }}>
                    {lang === 'ar' ? 'القسم د — الشروط والإقرار' : 'Section D — Terms & Custodian Acknowledgement'}
                  </div>
                  {termsText}
                </div>

                {template.showSignatureSection && (
                  <div className={styles.grid2} style={{ marginTop: 12, gap: 10 }}>
                    {[
                      lang === 'ar' ? 'توقيع المستلم الأساسي (TDC)' : 'Primary Custodian Signature (TDC)',
                      ...(hasSecondary
                        ? [lang === 'ar' ? 'توقيع المستلم الفرعي' : 'Secondary Custodian Signature']
                        : []),
                      lang === 'ar' ? 'توقيع مسؤول تقنية المعلومات / الأصول' : 'IT / Asset Controller Signature',
                      lang === 'ar' ? 'توقيع مدير المشروع / المشرف' : 'Project Manager / Supervisor Approval',
                    ].map((sigLabel) => (
                      <div key={sigLabel} style={{ border: '1px solid var(--color-print-border)', padding: 8, fontSize: 10, minHeight: 56 }}>
                        <div style={{ fontWeight: 700 }}>{sigLabel}</div>
                        <div style={{ marginTop: 22, borderTop: '1px dotted var(--color-print-border)', paddingTop: 2 }}>
                          {lang === 'ar' ? 'الاسم والتاريخ والتوقيع:' : 'Name, Signature & Date:'}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Per-page asset QR Footer (only assets shown on this page) */}
          <div style={{ borderTop: '1px solid var(--color-print-border)', paddingTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {pageRows.map((c) =>
                c.assetQrToken ? (
                  <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 9 }}>
                    <QrCodeMatrix value={assetQrUrl(c.assetQrToken)} size={36} label={`QR ${c.assetTag}`} />
                    <span>{c.assetTag}</span>
                  </div>
                ) : null,
              )}
            </div>
            <div style={{ fontSize: 9, textAlign: 'end', color: 'var(--color-print-muted-text)' }}>
              <div>{footerNote}</div>
              <div>
                {printedByName ? `${lang === 'ar' ? 'طبع بواسطة:' : 'Printed by:'} ${printedByName} · ` : ''}
                {formNumberDisplay} · {lang === 'ar' ? `صفحة ${pageIdx + 1} من ${totalPages}` : `Page ${pageIdx + 1} of ${totalPages}`} · v{template.version}
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function HandoverFormPreviewWithBar({
  custodies,
  template,
  companyName,
  companyLogoUrl,
  canViewValue,
  printedByName,
  lang,
  onDownloadPdf,
}: {
  custodies: AssetCustodyDTO[];
  template: AssetConfigDTO['handoverTemplate'];
  companyName: string;
  companyLogoUrl?: string;
  canViewValue: boolean;
  printedByName?: string;
  lang: 'en' | 'ar';
  onDownloadPdf?: () => void;
}) {
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>(template.orientation);
  const [printing, setPrinting] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const rowsPerPage = template.assetsPerPage === 6 ? 6 : 8;
  const totalPages = Math.max(1, Math.ceil(custodies.length / rowsPerPage));

  useEffect(() => {
    setOrientation(template.orientation);
  }, [template.orientation]);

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

  function handleNextPage() {
    const next = currentPage >= totalPages ? 1 : currentPage + 1;
    setCurrentPage(next);
    const target = containerRef.current?.querySelector(`[data-print-page="${next}"]`);
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  const doc = (
    <HandoverPrintableDocument
      custodies={custodies}
      template={template}
      companyName={companyName}
      companyLogoUrl={companyLogoUrl}
      canViewValue={canViewValue}
      orientationOverride={orientation}
      printedByName={printedByName}
      lang={lang}
    />
  );

  return (
    <div ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <div className={styles.stickyPrintBar}>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <SelectField
            id="handover-print-orientation"
            label={lang === 'ar' ? 'اتجاه الصفحة' : 'Page Orientation'}
            value={orientation}
            onChange={(e) => setOrientation(e.target.value as 'portrait' | 'landscape')}
          >
            <option value="portrait">{lang === 'ar' ? 'عمودي (Portrait)' : 'A4 Portrait'}</option>
            <option value="landscape">{lang === 'ar' ? 'أفقي (Landscape)' : 'A4 Landscape'}</option>
          </SelectField>
          <span className={styles.mutedText} style={{ paddingBottom: 8 }}>
            {lang === 'ar' ? `صفحة ${currentPage} من ${totalPages}` : `Page ${currentPage} of ${totalPages}`}
          </span>
        </div>
        <div className={styles.actionsRow}>
          {totalPages > 1 && (
            <Button type="button" variant="secondary" size="sm" onClick={handleNextPage}>
              <ChevronDown size={14} /> {lang === 'ar' ? 'الصفحة التالية' : 'Next page'}
            </Button>
          )}
          {onDownloadPdf && (
            <Button type="button" variant="secondary" size="sm" onClick={onDownloadPdf} disabled={custodies.length === 0}>
              <Download size={14} /> {lang === 'ar' ? 'تنزيل PDF' : 'Download PDF'}
            </Button>
          )}
          <Button type="button" size="sm" onClick={() => setPrinting(true)} disabled={custodies.length === 0}>
            <Printer size={14} /> {lang === 'ar' ? 'طباعة' : 'Print'}
          </Button>
        </div>
      </div>

      {/* Natural browser scroll — zero nested scroll wrapper */}
      <div>{doc}</div>

      {printing && createPortal(<div className={styles.printPortal}>{doc}</div>, document.body)}
    </div>
  );
}

export function HandoverFormPrintModal({
  open,
  onClose,
  custodies,
  template,
  companyName,
  companyLogoUrl,
  canViewValue,
  printedByName,
  lang,
  onDownloadPdf,
}: {
  open: boolean;
  onClose: () => void;
  custodies: AssetCustodyDTO[];
  template: AssetConfigDTO['handoverTemplate'];
  companyName: string;
  companyLogoUrl?: string;
  canViewValue: boolean;
  printedByName?: string;
  lang: 'en' | 'ar';
  onDownloadPdf?: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      title={lang === 'ar' ? 'نموذج تسليم العهدة القابل للطباعة (A4)' : 'Printable Handover Form (A4)'}
    >
      <HandoverFormPreviewWithBar
        custodies={custodies}
        template={template}
        companyName={companyName}
        companyLogoUrl={companyLogoUrl}
        canViewValue={canViewValue}
        printedByName={printedByName}
        lang={lang}
        onDownloadPdf={onDownloadPdf}
      />
    </Modal>
  );
}
