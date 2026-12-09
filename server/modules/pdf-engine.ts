import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { loadCompanyLogoGrayscalePng } from './company-logo.ts';
import type { FileStorage } from './onboarding.ts';

const FONT_REGULAR_PATH = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
const FONT_BOLD_PATH = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';

// Arabic contextual forms mapping: [isolated, final, initial, medial]
const ARABIC_FORMS: Record<string, [number, number, number | null, number | null]> = {
  '\u0621': [0xfe80, 0xfe80, null, null], // ء
  '\u0622': [0xfe81, 0xfe82, null, null], // آ
  '\u0623': [0xfe83, 0xfe84, null, null], // أ
  '\u0624': [0xfe85, 0xfe86, null, null], // ؤ
  '\u0625': [0xfe87, 0xfe88, null, null], // إ
  '\u0626': [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c], // ئ
  '\u0627': [0xfe8d, 0xfe8e, null, null], // ا
  '\u0628': [0xfe8f, 0xfe90, 0xfe91, 0xfe92], // ب
  '\u0629': [0xfe93, 0xfe94, null, null], // ة
  '\u062A': [0xfe95, 0xfe96, 0xfe97, 0xfe98], // ت
  '\u062B': [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c], // ث
  '\u062C': [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0], // ج
  '\u062D': [0xfea1, 0xfea2, 0xfea3, 0xfea4], // ح
  '\u062E': [0xfea5, 0xfea6, 0xfea7, 0xfea8], // خ
  '\u062F': [0xfea9, 0xfeaa, null, null], // د
  '\u0630': [0xfeab, 0xfeac, null, null], // ذ
  '\u0631': [0xfead, 0xfeae, null, null], // ر
  '\u0632': [0xfeaf, 0xfeb0, null, null], // ز
  '\u0633': [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4], // س
  '\u0634': [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8], // ش
  '\u0635': [0xfeb9, 0xfeba, 0xfebb, 0xfebc], // ص
  '\u0636': [0xfebd, 0xfebe, 0xfebf, 0xfec0], // ض
  '\u0637': [0xfec1, 0xfec2, 0xfec3, 0xfec4], // ط
  '\u0638': [0xfec5, 0xfec6, 0xfec7, 0xfec8], // ظ
  '\u0639': [0xfec9, 0xfeca, 0xfecb, 0xfecc], // ع
  '\u063A': [0xfecd, 0xfece, 0xfecf, 0xfed0], // غ
  '\u0641': [0xfed1, 0xfed2, 0xfed3, 0xfed4], // ف
  '\u0642': [0xfed5, 0xfed6, 0xfed7, 0xfed8], // ق
  '\u0643': [0xfed9, 0xfeda, 0xfedb, 0xfedc], // ك
  '\u0644': [0xfedd, 0xfede, 0xfedf, 0xfee0], // ل
  '\u0645': [0xfee1, 0xfee2, 0xfee3, 0xfee4], // م
  '\u0646': [0xfee5, 0xfee6, 0xfee7, 0xfee8], // ن
  '\u0647': [0xfee9, 0xfeea, 0xfeeb, 0xfeec], // ه
  '\u0648': [0xfeed, 0xfeee, null, null], // و
  '\u0649': [0xfeef, 0xfef0, null, null], // ى
  '\u064A': [0xfef1, 0xfef2, 0xfef3, 0xfef4], // ي
  '\u0640': [0x0640, 0x0640, 0x0640, 0x0640], // ـ tatweel
};

const LAM_ALEF_FORMS: Record<string, [number, number]> = {
  '\u0622': [0xfef5, 0xfef6],
  '\u0623': [0xfef7, 0xfef8],
  '\u0625': [0xfef9, 0xfefa],
  '\u0627': [0xfefb, 0xfefc],
};

function isArabicChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (cp >= 0x0600 && cp <= 0x06ff) || (cp >= 0x0750 && cp <= 0x077f) || (cp >= 0xfb50 && cp <= 0xfeff);
}

function canConnectAfter(ch: string | undefined): boolean {
  if (!ch) return false;
  const f = ARABIC_FORMS[ch];
  return Boolean(f && f[2] !== null);
}

function canConnectBefore(ch: string | undefined): boolean {
  if (!ch) return false;
  return Boolean(ARABIC_FORMS[ch]);
}

function shapeArabicWord(word: string): string {
  const chars = Array.from(word);
  const out: number[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === '\u0644' && i + 1 < chars.length && LAM_ALEF_FORMS[chars[i + 1]]) {
      const prevConnects = i > 0 && canConnectAfter(chars[i - 1]);
      const pair = LAM_ALEF_FORMS[chars[i + 1]];
      out.push(prevConnects ? pair[1] : pair[0]);
      i += 1;
      continue;
    }
    const forms = ARABIC_FORMS[ch];
    if (!forms) {
      out.push(ch.codePointAt(0) ?? 32);
      continue;
    }
    const prevConnects = i > 0 && canConnectAfter(chars[i - 1]);
    const nextConnects = i + 1 < chars.length && canConnectBefore(chars[i + 1]);
    if (prevConnects && nextConnects && forms[3] !== null) {
      out.push(forms[3]);
    } else if (prevConnects && forms[1] !== null) {
      out.push(forms[1]);
    } else if (nextConnects && forms[2] !== null) {
      out.push(forms[2]);
    } else {
      out.push(forms[0]);
    }
  }
  return String.fromCodePoint(...out);
}

/**
 * Shapes Arabic contextual glyphs and orders RTL runs visually so PDFKit displays
 * both English and Arabic (with numbers) cleanly in strict monochrome documents.
 */
export function formatPdfText(input: string | number | null | undefined): string {
  const str = String(input ?? '').replace(/\r/g, '');
  if (!str) return '';
  if (!/[\u0600-\u06FF]/.test(str)) return str;

  // Split text into segments of Arabic runs vs neutral/LTR runs, shape Arabic runs,
  // reverse each Arabic run visually, and reverse RTL-ordered Arabic token sequences.
  return str
    .split('\n')
    .map((line) => {
      const hasArabic = /[\u0600-\u06FF]/.test(line);
      if (!hasArabic) return line;
      const tokens = line.split(/(\s+)/);
      const shaped = tokens.map((tok) => {
        if (!tok || /^\s+$/.test(tok)) return tok;
        if (/[\u0600-\u06FF]/.test(tok)) {
          const w = shapeArabicWord(tok);
          return Array.from(w).reverse().join('');
        }
        return tok;
      });
      // Reverse visual token order while keeping consecutive LTR words readable
      const reversed = shaped.reverse();
      return reversed.join('');
    })
    .join('\n');
}

export function hasArabicText(input: string): boolean {
  return /[\u0600-\u06FF]/.test(input);
}

export interface PdfReportCompanyContext {
  id: string;
  name: string;
  nameAr?: string;
  logoFileId?: string;
  logoDataUrl?: string;
  logoGrayscalePng?: Buffer | null;
}

export interface PdfTableColumn {
  key: string;
  header: string;
  widthWeight: number;
  align?: 'left' | 'right' | 'center';
}

export interface GenericTableReportPdfParams {
  company: PdfReportCompanyContext;
  fileStorage?: FileStorage;
  title: string;
  subtitle?: string;
  filtersSummary?: string;
  preparedBy?: string;
  documentNumber?: string;
  paperSize?: 'A4' | 'A3';
  orientation?: 'portrait' | 'landscape';
  columns: PdfTableColumn[];
  rows: Array<Record<string, string | number | null | undefined>>;
  totalsRow?: Record<string, string | number | null | undefined>;
  footerNote?: string;
}

function setupFonts(doc: PDFKit.PDFDocument): { regular: string; bold: string } {
  const hasReg = fs.existsSync(FONT_REGULAR_PATH);
  const hasBold = fs.existsSync(FONT_BOLD_PATH);
  if (hasReg) {
    doc.registerFont('AppRegular', FONT_REGULAR_PATH);
  }
  if (hasBold) {
    doc.registerFont('AppBold', FONT_BOLD_PATH);
  }
  return {
    regular: hasReg ? 'AppRegular' : 'Helvetica',
    bold: hasBold ? 'AppBold' : 'Helvetica-Bold',
  };
}

function drawReportHeader(params: {
  doc: PDFKit.PDFDocument;
  fonts: { regular: string; bold: string };
  logoPng: Buffer | null;
  companyName: string;
  reportTitle: string;
  subtitle?: string;
  filtersSummary?: string;
  generatedAt: string;
  preparedBy?: string;
  documentNumber?: string;
  margin: number;
  contentWidth: number;
}): number {
  const { doc, fonts, logoPng, companyName, reportTitle, subtitle, filtersSummary, generatedAt, preparedBy, documentNumber, margin, contentWidth } = params;
  const topY = margin;
  let leftTextX = margin;

  if (logoPng) {
    try {
      doc.image(logoPng, margin, topY, { fit: [108, 42] });
      leftTextX = margin + 118;
    } catch {
      leftTextX = margin;
    }
  }

  const leftColWidth = Math.max(160, contentWidth * 0.62 - (leftTextX - margin));
  const rightColX = margin + contentWidth * 0.64;
  const rightColWidth = contentWidth * 0.36;

  doc.fillColor('#000000').font(fonts.bold).fontSize(logoPng ? 12 : 16);
  doc.text(formatPdfText(companyName), leftTextX, topY, { width: leftColWidth, ellipsis: true });

  doc.font(fonts.bold).fontSize(11);
  doc.text(formatPdfText(reportTitle), leftTextX, topY + (logoPng ? 16 : 20), { width: leftColWidth });

  if (subtitle) {
    doc.font(fonts.regular).fontSize(8.5).fillColor('#222222');
    doc.text(formatPdfText(subtitle), leftTextX, topY + (logoPng ? 31 : 35), { width: leftColWidth });
  }

  doc.font(fonts.regular).fontSize(8).fillColor('#111111');
  let rightY = topY;
  if (documentNumber) {
    doc.font(fonts.bold).text(formatPdfText(`Doc #: ${documentNumber}`), rightColX, rightY, {
      width: rightColWidth,
      align: 'right',
    });
    rightY += 11;
    doc.font(fonts.regular);
  }
  doc.text(formatPdfText(`Date: ${generatedAt}`), rightColX, rightY, { width: rightColWidth, align: 'right' });
  rightY += 11;
  if (preparedBy) {
    doc.text(formatPdfText(`User: ${preparedBy}`), rightColX, rightY, { width: rightColWidth, align: 'right' });
    rightY += 11;
  }

  let headerBottomY = Math.max(topY + 46, rightY + 2);
  if (filtersSummary) {
    doc.font(fonts.regular).fontSize(8).fillColor('#222222');
    doc.text(formatPdfText(`Filters: ${filtersSummary}`), margin, headerBottomY, { width: contentWidth });
    headerBottomY += 12;
  }

  doc
    .moveTo(margin, headerBottomY + 2)
    .lineTo(margin + contentWidth, headerBottomY + 2)
    .lineWidth(1)
    .strokeColor('#000000')
    .stroke();

  return headerBottomY + 10;
}

function stampPageFooters(params: {
  doc: PDFKit.PDFDocument;
  fonts: { regular: string; bold: string };
  documentNumber?: string;
  footerNote?: string;
  margin: number;
}) {
  const { doc, fonts, documentNumber, footerNote, margin } = params;
  const range = doc.bufferedPageRange();
  const total = range.count;
  for (let i = range.start; i < range.start + total; i++) {
    doc.switchToPage(i);
    const pageW = doc.page.width;
    const pageH = doc.page.height;
    const contentW = pageW - margin * 2;
    const y = pageH - margin + 6;
    doc
      .moveTo(margin, y - 4)
      .lineTo(margin + contentW, y - 4)
      .lineWidth(0.5)
      .strokeColor('#777777')
      .stroke();
    doc.font(fonts.regular).fontSize(8).fillColor('#222222');
    const leftText = [documentNumber ? `Doc: ${documentNumber}` : '', footerNote || ''].filter(Boolean).join(' · ');
    if (leftText) {
      doc.text(formatPdfText(leftText), margin, y, { width: contentW * 0.7, align: 'left', lineBreak: false });
    }
    doc.text(`Page ${i - range.start + 1} of ${total}`, margin + contentW * 0.7, y, {
      width: contentW * 0.3,
      align: 'right',
      lineBreak: false,
    });
  }
}

export async function renderGenericTableReportPdf(params: GenericTableReportPdfParams): Promise<Buffer> {
  const logoPng =
    params.company.logoGrayscalePng !== undefined
      ? params.company.logoGrayscalePng
      : await loadCompanyLogoGrayscalePng({ company: params.company, fileStorage: params.fileStorage });

  const paperSize = params.paperSize ?? 'A4';
  const orientation = params.orientation ?? 'portrait';
  const margin = 28;
  const generatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const doc = new PDFDocument({
    pdfVersion: '1.4',
    size: paperSize,
    layout: orientation,
    margins: { top: margin, left: margin, right: margin, bottom: margin + 16 },
    bufferPages: true,
    info: {
      Title: params.title,
      Author: params.preparedBy || params.company.name,
    },
  });

  const fonts = setupFonts(doc);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const donePromise = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const contentWidth = doc.page.width - margin * 2;
  const totalWeight = Math.max(1, params.columns.reduce((s, c) => s + Math.max(0.2, c.widthWeight), 0));
  const colWidths = params.columns.map((c) => (Math.max(0.2, c.widthWeight) / totalWeight) * contentWidth);

  const fontSize = paperSize === 'A3' && params.columns.length > 14 ? 7 : params.columns.length > 9 ? 7.5 : 8.5;
  const rowHeight = paperSize === 'A3' ? 16 : 18;

  const drawHeaderAndTableHead = (): number => {
    let curY = drawReportHeader({
      doc,
      fonts,
      logoPng,
      companyName: params.company.nameAr ? `${params.company.name} | ${params.company.nameAr}` : params.company.name,
      reportTitle: params.title,
      subtitle: params.subtitle,
      filtersSummary: params.filtersSummary,
      generatedAt,
      preparedBy: params.preparedBy,
      documentNumber: params.documentNumber,
      margin,
      contentWidth,
    });

    // Table header row with light grey background (#f1f5f9), black border & black text
    doc.rect(margin, curY, contentWidth, rowHeight + 4).fillAndStroke('#f1f5f9', '#333333');
    doc.fillColor('#000000').font(fonts.bold).fontSize(fontSize);
    let x = margin;
    for (let cIdx = 0; cIdx < params.columns.length; cIdx++) {
      const col = params.columns[cIdx];
      const w = colWidths[cIdx];
      doc.text(formatPdfText(col.header), x + 3, curY + 5, {
        width: w - 6,
        align: col.align || 'left',
        lineBreak: false,
        ellipsis: true,
      });
      if (cIdx > 0) {
        doc.moveTo(x, curY).lineTo(x, curY + rowHeight + 4).lineWidth(0.4).strokeColor('#888888').stroke();
      }
      x += w;
    }
    return curY + rowHeight + 4;
  };

  let y = drawHeaderAndTableHead();
  const maxY = doc.page.height - margin - 24;

  if (params.rows.length === 0) {
    doc.rect(margin, y, contentWidth, 24).strokeColor('#cccccc').stroke();
    doc.fillColor('#333333').font(fonts.regular).fontSize(9);
    doc.text('No records match the selected filters.', margin + 8, y + 7, { width: contentWidth - 16 });
    y += 24;
  } else {
    for (let rIdx = 0; rIdx < params.rows.length; rIdx++) {
      const row = params.rows[rIdx];
      if (y + rowHeight > maxY) {
        doc.addPage();
        y = drawHeaderAndTableHead();
      }
      if (rIdx % 2 === 1) {
        doc.rect(margin, y, contentWidth, rowHeight).fill('#f9fafb');
      }
      doc.rect(margin, y, contentWidth, rowHeight).lineWidth(0.4).strokeColor('#cccccc').stroke();
      doc.fillColor('#000000').font(fonts.regular).fontSize(fontSize);
      let x = margin;
      for (let cIdx = 0; cIdx < params.columns.length; cIdx++) {
        const col = params.columns[cIdx];
        const w = colWidths[cIdx];
        const rawVal = row[col.key];
        const textVal = rawVal === null || rawVal === undefined || rawVal === '' ? '—' : String(rawVal);
        doc.text(formatPdfText(textVal), x + 3, y + 4, {
          width: w - 6,
          align: col.align || 'left',
          lineBreak: false,
          ellipsis: true,
        });
        if (cIdx > 0) {
          doc.moveTo(x, y).lineTo(x, y + rowHeight).lineWidth(0.3).strokeColor('#dddddd').stroke();
        }
        x += w;
      }
      y += rowHeight;
    }
  }

  if (params.totalsRow) {
    if (y + rowHeight + 2 > maxY) {
      doc.addPage();
      y = drawHeaderAndTableHead();
    }
    doc.rect(margin, y, contentWidth, rowHeight + 2).fillAndStroke('#e5e7eb', '#000000');
    doc.fillColor('#000000').font(fonts.bold).fontSize(fontSize);
    let x = margin;
    for (let cIdx = 0; cIdx < params.columns.length; cIdx++) {
      const col = params.columns[cIdx];
      const w = colWidths[cIdx];
      const rawVal = params.totalsRow[col.key];
      doc.text(formatPdfText(rawVal ?? ''), x + 3, y + 4, {
        width: w - 6,
        align: col.align || 'left',
        lineBreak: false,
        ellipsis: true,
      });
      x += w;
    }
  }

  stampPageFooters({
    doc,
    fonts,
    documentNumber: params.documentNumber,
    footerNote: params.footerNote,
    margin,
  });

  doc.end();
  return donePromise;
}

export interface CustodyFormAssetLine {
  assetId: string;
  assetTag: string;
  description: string;
  categoryName: string;
  brandModel: string;
  serialNumber: string;
  billNumber?: string;
  oracleRef?: string;
  value?: number;
  remarks?: string;
  status: string;
  qrUrl: string;
}

export interface EmployeeCustodyFormPdfParams {
  company: PdfReportCompanyContext;
  fileStorage?: FileStorage;
  formNumber: string;
  revisionNumber: number;
  issueDate: string;
  titleEn?: string;
  titleAr?: string;
  projectName: string;
  locationName?: string;
  custodian: {
    fullName: string;
    fullNameAr?: string;
    employeeCode?: string;
    department?: string;
    jobTitle?: string;
    iqamaNumber?: string;
    projectName?: string;
  };
  secondaryCustodian?: {
    fullName: string;
    employeeCode?: string;
    employeeType?: string;
    contractorName?: string;
  } | null;
  assets: CustodyFormAssetLine[];
  assetsPerPage?: 6 | 8;
  showValueColumn?: boolean;
  showRemarksColumn?: 'auto' | 'always' | 'never';
  showSignatureSection?: boolean;
  orientation?: 'portrait' | 'landscape';
  termsEn?: string;
  termsAr?: string;
  footerNote?: string;
  preparedBy?: string;
}

export async function renderEmployeeCustodyFormPdf(params: EmployeeCustodyFormPdfParams): Promise<Buffer> {
  const logoPng =
    params.company.logoGrayscalePng !== undefined
      ? params.company.logoGrayscalePng
      : await loadCompanyLogoGrayscalePng({ company: params.company, fileStorage: params.fileStorage });

  const perPage = params.assetsPerPage === 6 ? 6 : 8;
  const orientation = params.orientation ?? 'portrait';
  const margin = 26;
  const generatedAt = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const hasAnyRemarks = params.assets.some((a) => Boolean(a.remarks && a.remarks.trim()));
  const includeRemarks =
    params.showRemarksColumn === 'always' || (params.showRemarksColumn !== 'never' && hasAnyRemarks);
  const includeValue = Boolean(params.showValueColumn);
  const totalValue = params.assets.reduce((s, a) => s + Number(a.value || 0), 0);

  // Split assets into pages of 6 or 8 items
  const pages: CustodyFormAssetLine[][] = [];
  if (params.assets.length === 0) {
    pages.push([]);
  } else {
    for (let i = 0; i < params.assets.length; i += perPage) {
      pages.push(params.assets.slice(i, i + perPage));
    }
  }

  // Generate QR buffers in monochrome black/white for every asset
  const qrBuffers = new Map<string, Buffer>();
  await Promise.all(
    params.assets.map(async (item) => {
      if (!item.qrUrl) return;
      try {
        const buf = await QRCode.toBuffer(item.qrUrl, {
          type: 'png',
          width: 96,
          margin: 1,
          color: { dark: '#000000', light: '#ffffff' },
        });
        qrBuffers.set(item.assetId, buf);
      } catch {
        // skip QR if generation fails
      }
    }),
  );

  const doc = new PDFDocument({
    pdfVersion: '1.4',
    size: 'A4',
    layout: orientation,
    margins: { top: margin, left: margin, right: margin, bottom: margin + 16 },
    bufferPages: true,
    info: {
      Title: `${params.formNumber} - ${params.custodian.fullName}`,
      Author: params.preparedBy || params.company.name,
    },
  });

  const fonts = setupFonts(doc);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const donePromise = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const contentWidth = doc.page.width - margin * 2;
  const cols: Array<{ key: string; header: string; weight: number; align?: 'left' | 'right' | 'center' }> = [
    { key: 'sl', header: 'Sl#', weight: 0.45, align: 'center' },
    { key: 'tag', header: 'Asset Tag', weight: 1.35 },
    { key: 'desc', header: 'Description', weight: 1.9 },
    { key: 'cat', header: 'Category', weight: 1.0 },
    { key: 'model', header: 'Brand / Model', weight: 1.3 },
    { key: 'serial', header: 'Serial No', weight: 1.15 },
    { key: 'bill', header: 'Bill No', weight: 0.9 },
    { key: 'oracle', header: 'Oracle Ref', weight: 0.95 },
    ...(includeValue ? [{ key: 'value', header: 'Value', weight: 0.85, align: 'right' as const }] : []),
    ...(includeRemarks ? [{ key: 'remarks', header: 'Remarks', weight: 1.2 }] : []),
    { key: 'status', header: 'Status', weight: 0.85 },
  ];
  const totalWeight = cols.reduce((s, c) => s + c.weight, 0);
  const colWidths = cols.map((c) => (c.weight / totalWeight) * contentWidth);

  const docNumLabel = `${params.formNumber} (Rev ${params.revisionNumber})`;

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    if (pIdx > 0) doc.addPage();
    const pageAssets = pages[pIdx];

    let y = drawReportHeader({
      doc,
      fonts,
      logoPng,
      companyName: params.company.nameAr ? `${params.company.name} | ${params.company.nameAr}` : params.company.name,
      reportTitle: params.titleEn || 'IT Asset Handover and Custodian Acknowledgement',
      subtitle: params.titleAr || `Issue Date: ${params.issueDate}`,
      filtersSummary: `Project: ${params.projectName}${params.locationName ? ` · Location: ${params.locationName}` : ''}`,
      generatedAt,
      preparedBy: params.preparedBy,
      documentNumber: docNumLabel,
      margin,
      contentWidth,
    });

    // Custodian Summary Box (repeated cleanly on each page)
    const boxHeight = params.secondaryCustodian ? 58 : 44;
    doc.rect(margin, y, contentWidth, boxHeight).fillAndStroke('#fafafa', '#333333');
    doc.fillColor('#000000').font(fonts.bold).fontSize(8.5);
    doc.text('Custodian Details (Primary TDC Employee)', margin + 8, y + 6, { width: contentWidth / 2 - 12 });
    doc.font(fonts.regular).fontSize(8.5);
    const cName = params.custodian.fullNameAr
      ? `${params.custodian.fullName} (${params.custodian.fullNameAr})`
      : params.custodian.fullName;
    doc.text(formatPdfText(`Name: ${cName}`), margin + 8, y + 18, { width: contentWidth * 0.52 });
    doc.text(
      formatPdfText(
        `Emp ID: ${params.custodian.employeeCode || '—'} · Iqama / ID: ${params.custodian.iqamaNumber || '—'}`,
      ),
      margin + 8,
      y + 30,
      { width: contentWidth * 0.52 },
    );
    doc.text(
      formatPdfText(`Dept: ${params.custodian.department || '—'}${params.custodian.jobTitle ? ` · ${params.custodian.jobTitle}` : ''}`),
      margin + contentWidth * 0.54,
      y + 18,
      { width: contentWidth * 0.44 },
    );
    doc.text(
      formatPdfText(`Issue Date: ${params.issueDate} · Assets Held: ${params.assets.length}`),
      margin + contentWidth * 0.54,
      y + 30,
      { width: contentWidth * 0.44 },
    );
    if (params.secondaryCustodian) {
      doc.text(
        formatPdfText(
          `Secondary Custodian: ${params.secondaryCustodian.fullName} (${params.secondaryCustodian.employeeType || 'TDC'}${params.secondaryCustodian.contractorName ? ` · ${params.secondaryCustodian.contractorName}` : ''})`,
        ),
        margin + 8,
        y + 43,
        { width: contentWidth - 16 },
      );
    }
    y += boxHeight + 10;

    // Assets Table Header
    const headH = 20;
    doc.rect(margin, y, contentWidth, headH).fillAndStroke('#f1f5f9', '#000000');
    doc.fillColor('#000000').font(fonts.bold).fontSize(7.5);
    let x = margin;
    for (let i = 0; i < cols.length; i++) {
      doc.text(cols[i].header, x + 3, y + 6, {
        width: colWidths[i] - 6,
        align: cols[i].align || 'left',
        lineBreak: false,
      });
      if (i > 0) doc.moveTo(x, y).lineTo(x, y + headH).lineWidth(0.4).strokeColor('#666666').stroke();
      x += colWidths[i];
    }
    y += headH;

    // Asset Rows (up to 6 or 8 per page)
    const rowH = 21;
    if (pageAssets.length === 0) {
      doc.rect(margin, y, contentWidth, rowH).strokeColor('#888888').stroke();
      doc.font(fonts.regular).fontSize(8).fillColor('#333333');
      doc.text('No active assets held.', margin + 8, y + 6, { width: contentWidth - 16 });
      y += rowH;
    } else {
      for (let idx = 0; idx < pageAssets.length; idx++) {
        const item = pageAssets[idx];
        if (idx % 2 === 1) {
          doc.rect(margin, y, contentWidth, rowH).fill('#f9fafb');
        }
        doc.rect(margin, y, contentWidth, rowH).lineWidth(0.4).strokeColor('#999999').stroke();
        doc.fillColor('#000000').font(fonts.regular).fontSize(7.2);
        const vals: Record<string, string> = {
          sl: String(pIdx * perPage + idx + 1),
          tag: item.assetTag,
          desc: item.description || '—',
          cat: item.categoryName || '—',
          model: item.brandModel || '—',
          serial: item.serialNumber || '—',
          bill: item.billNumber || 'Missing',
          oracle: item.oracleRef || 'Missing',
          value: item.value !== undefined ? Number(item.value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—',
          remarks: item.remarks || '—',
          status: item.status || 'Deployed',
        };
        let rx = margin;
        for (let i = 0; i < cols.length; i++) {
          doc.text(formatPdfText(vals[cols[i].key]), rx + 3, y + 6, {
            width: colWidths[i] - 6,
            align: cols[i].align || 'left',
            lineBreak: false,
            ellipsis: true,
          });
          if (i > 0) doc.moveTo(rx, y).lineTo(rx, y + rowH).lineWidth(0.3).strokeColor('#cccccc').stroke();
          rx += colWidths[i];
        }
        y += rowH;
      }
    }

    // Total Value row on final page when authorized
    if (pIdx === pages.length - 1 && includeValue) {
      doc.rect(margin, y, contentWidth, 20).fillAndStroke('#e5e7eb', '#000000');
      doc.fillColor('#000000').font(fonts.bold).fontSize(8);
      doc.text(
        `Total Asset Value (${params.assets.length} asset(s)): ${totalValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        margin + 6,
        y + 5,
        { width: contentWidth - 12, align: 'right' },
      );
      y += 24;
    } else {
      y += 8;
    }

    // Final Page Terms & Signatures
    if (pIdx === pages.length - 1) {
      const termsBlock = [params.termsEn || '', params.termsAr ? formatPdfText(params.termsAr) : '']
        .filter(Boolean)
        .join('\n');
      if (termsBlock) {
        const termsH = Math.min(82, 22 + termsBlock.split('\n').length * 10);
        doc.rect(margin, y, contentWidth, termsH).lineWidth(0.5).strokeColor('#444444').stroke();
        doc.font(fonts.bold).fontSize(8).fillColor('#000000').text('Terms & Custodian Acknowledgement', margin + 6, y + 5);
        doc.font(fonts.regular).fontSize(7.3).fillColor('#111111').text(termsBlock, margin + 6, y + 17, {
          width: contentWidth - 12,
          height: termsH - 20,
        });
        y += termsH + 8;
      }

      if (params.showSignatureSection !== false) {
        const sigBoxes = [
          'Primary Custodian Signature (TDC)',
          ...(params.secondaryCustodian ? ['Secondary Custodian Signature'] : []),
          'IT / Asset Controller Signature',
          'Project Manager / Admin Approval',
        ];
        const boxW = (contentWidth - (sigBoxes.length - 1) * 8) / sigBoxes.length;
        const sigH = 48;
        let sx = margin;
        for (const label of sigBoxes) {
          doc.rect(sx, y, boxW, sigH).lineWidth(0.5).strokeColor('#444444').stroke();
          doc.font(fonts.bold).fontSize(7.3).fillColor('#000000').text(label, sx + 5, y + 5, { width: boxW - 10 });
          doc
            .moveTo(sx + 5, y + sigH - 14)
            .lineTo(sx + boxW - 5, y + sigH - 14)
            .lineWidth(0.4)
            .dash(2, { space: 2 })
            .strokeColor('#666666')
            .stroke()
            .undash();
          doc.font(fonts.regular).fontSize(6.8).fillColor('#333333').text('Name / Sign / Date', sx + 5, y + sigH - 11, {
            width: boxW - 10,
          });
          sx += boxW + 8;
        }
        y += sigH + 10;
      }
    }

    // Bottom QR strip for ONLY THIS PAGE'S assets
    const pageQrs = pageAssets.filter((a) => qrBuffers.has(a.assetId));
    if (pageQrs.length > 0) {
      const qrY = Math.max(y, doc.page.height - margin - 72);
      doc
        .moveTo(margin, qrY - 4)
        .lineTo(margin + contentWidth, qrY - 4)
        .lineWidth(0.5)
        .strokeColor('#888888')
        .stroke();
      doc.font(fonts.bold).fontSize(7).fillColor('#000000').text('Page Asset QR Verification Codes:', margin, qrY);
      const qrSize = 36;
      const cellW = Math.min(92, contentWidth / Math.max(1, pageQrs.length));
      let qx = margin;
      for (const item of pageQrs) {
        const buf = qrBuffers.get(item.assetId)!;
        doc.image(buf, qx, qrY + 10, { width: qrSize, height: qrSize });
        doc.font(fonts.regular).fontSize(6.5).fillColor('#000000').text(item.assetTag, qx, qrY + 10 + qrSize + 1, {
          width: cellW - 4,
          lineBreak: false,
          ellipsis: true,
        });
        qx += cellW;
      }
    }
  }

  stampPageFooters({
    doc,
    fonts,
    documentNumber: docNumLabel,
    footerNote: params.footerNote || 'Black & White Official Print Copy',
    margin,
  });

  doc.end();
  return donePromise;
}
