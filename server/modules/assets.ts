import crypto from 'node:crypto';
import { uuidv7 } from '../crypto.ts';

export type AssetColorToken = 'red' | 'orange' | 'yellow' | 'emerald' | 'blue' | 'indigo' | 'amber' | 'slate' | 'rose' | 'teal';

export type AssetClass = 'Movable' | 'Fixed' | 'Non-movable' | string;
export type AssetCondition = 'Good' | 'Fair' | 'Poor' | string;
export type AssetStatus = 'In store' | 'Deployed' | 'Under repair' | 'Damaged' | 'Lost' | 'Disposed' | string;

export const DEFAULT_ASSET_CLASSES: AssetClass[] = ['Movable', 'Fixed', 'Non-movable'];
export const DEFAULT_ASSET_CONDITIONS: AssetCondition[] = ['Good', 'Fair', 'Poor'];
export const DEFAULT_ASSET_STATUSES: AssetStatus[] = [
  'In store',
  'Deployed',
  'Under repair',
  'Damaged',
  'Lost',
  'Disposed',
];

export type QrVisibilityTier = 'anyone' | 'logged_in' | 'managers' | 'admins';

export type QrFieldKey =
  | 'tag'
  | 'description'
  | 'category'
  | 'brandModel'
  | 'serialNumber'
  | 'oemSerialNumber'
  | 'statusCondition'
  | 'projectLocation'
  | 'custodianName'
  | 'custodianCode'
  | 'custodianCompany'
  | 'warrantyExpiry'
  | 'vendorInvoice'
  | 'purchaseValue'
  | 'bookValue'
  | 'notes';

export const QR_FIELD_KEYS: QrFieldKey[] = [
  'tag',
  'description',
  'category',
  'brandModel',
  'serialNumber',
  'oemSerialNumber',
  'statusCondition',
  'projectLocation',
  'custodianName',
  'custodianCode',
  'custodianCompany',
  'warrantyExpiry',
  'vendorInvoice',
  'purchaseValue',
  'bookValue',
  'notes',
];

export const DEFAULT_QR_VISIBILITY: Record<QrFieldKey, QrVisibilityTier> = {
  tag: 'anyone',
  description: 'anyone',
  category: 'anyone',
  brandModel: 'anyone',
  serialNumber: 'logged_in',
  oemSerialNumber: 'managers',
  statusCondition: 'anyone',
  projectLocation: 'anyone',
  custodianName: 'logged_in',
  custodianCode: 'logged_in',
  custodianCompany: 'logged_in',
  warrantyExpiry: 'logged_in',
  vendorInvoice: 'managers',
  purchaseValue: 'admins',
  bookValue: 'admins',
  notes: 'managers',
};

export interface AssetCategorySpecField {
  key: string;
  labelEn: string;
  labelAr: string;
  required?: boolean;
}

export interface AssetCategory {
  id: string;
  companyId: string;
  key: string;
  nameEn: string;
  nameAr: string;
  defaultClass: AssetClass;
  usefulLifeMonths: number;
  specFields: AssetCategorySpecField[];
  active: boolean;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface ProjectLocation {
  id: string;
  companyId: string;
  projectId: string;
  type: 'camp' | 'site';
  name: string;
  nameAr?: string;
  code?: string;
  address?: string;
  notes?: string;
  active: boolean;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface Contractor {
  id: string;
  companyId: string;
  companyName: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  contractNumber?: string;
  contractStart?: string;
  contractExpiry?: string;
  notes?: string;
  active: boolean;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface HandoverTemplateSnapshot {
  version: number;
  assetsPerPage?: 6 | 8;
  orientation: 'portrait' | 'landscape';
  showRemarksColumn: 'auto' | 'always' | 'never';
  showValueColumn: boolean;
  showSignatureSection: boolean;
  headerTitleEn: string;
  headerTitleAr: string;
  termsEn: string;
  termsAr: string;
  footerNoteEn: string;
  footerNoteAr: string;
  savedAtUtc: string;
  savedBy: string;
  savedByName: string;
}

export interface AssetWarrantyTiers {
  criticalDays: number;
  warningDays: number;
  noticeDays: number;
  criticalColor: AssetColorToken;
  warningColor: AssetColorToken;
  noticeColor: AssetColorToken;
  expiredColor: AssetColorToken;
  validColor: AssetColorToken;
}

export interface AssetConfig {
  id: string;
  companyId: string;
  tagPattern: string;
  handoverPattern: string;
  depreciationMethod: 'straight_line';
  salvageValuePct: number;
  warrantyTiers: AssetWarrantyTiers;
  customClasses: string[];
  customConditions: string[];
  customStatuses: string[];
  vendors: string[];
  projectMovePolicy: 'block' | 'ask_reason';
  nextTagSeq: number;
  nextHandoverSeq: number;
  qrVisibility: Record<QrFieldKey, QrVisibilityTier>;
  qrShowPublicCompanyBrand: boolean;
  handoverTemplate: {
    version: number;
    assetsPerPage?: 6 | 8;
    orientation: 'portrait' | 'landscape';
    showRemarksColumn: 'auto' | 'always' | 'never';
    showValueColumn: boolean;
    showSignatureSection: boolean;
    headerTitleEn: string;
    headerTitleAr: string;
    termsEn: string;
    termsAr: string;
    footerNoteEn: string;
    footerNoteAr: string;
    history: HandoverTemplateSnapshot[];
  };
  updatedBy?: string;
  updatedByName?: string;
  updatedAtUtc: string;
}

export interface AssetSpecifications {
  processor?: string;
  ram?: string;
  storage?: string;
  os?: string;
  custom: Record<string, string>;
}

export interface AssetRecord {
  id: string;
  companyId: string;
  tag: string;
  description: string;
  categoryId: string;
  categoryKey: string;
  categoryName: string;
  assetClass: AssetClass;
  brand: string;
  model: string;
  serialNumber: string;
  oemSerialNumber: string;
  specifications: AssetSpecifications;
  condition: AssetCondition;
  status: AssetStatus;
  purchaseDate: string;
  purchaseValue: number;
  additionalCost: number;
  currentBookValue: number;
  vendor: string;
  invoiceNumber: string;
  oracleRef: string;
  warrantyStart: string;
  warrantyExpiry: string;
  projectId: string;
  locationId: string;
  notes: string;
  qrToken: string;
  qrDisabled: boolean;
  qrScanCount: number;
  hasCustodyHistory: boolean;
  activeCustodyId?: string;
  disposedAtUtc?: string;
  disposedBy?: string;
  disposedReason?: string;
  createdBy: string;
  createdByName: string;
  createdAtUtc: string;
  updatedBy: string;
  updatedByName: string;
  updatedAtUtc: string;
}

export type WarrantyStatusKind = 'none' | 'valid' | 'notice' | 'warning' | 'critical' | 'expired';

export interface AssetComputedFlags {
  missingBill: boolean;
  missingOracle: boolean;
  warrantyStatus: WarrantyStatusKind;
  warrantyColorToken: AssetColorToken;
  daysToWarrantyExpiry: number | null;
  missingMandatoryDetails: boolean;
  missingFields: string[];
  totalCostValue: number;
  currentBookValue: number;
}

export interface AssetCustodyRecord {
  id: string;
  companyId: string;
  assetId: string;
  assetTag: string;
  handoverNumber: string;
  baseFormNumber?: string;
  revisionNumber?: number;
  generatedPdfDocId?: string;
  status: 'active' | 'transferred' | 'returned';
  primaryEmployeeId: string;
  primaryEmployeeName: string;
  primaryEmployeeCode?: string;
  primaryEmployeeType: 'TDC';
  secondaryEmployeeId?: string;
  secondaryEmployeeName?: string;
  secondaryEmployeeCode?: string;
  secondaryEmployeeType?: 'TDC' | 'Contractor';
  secondaryContractorId?: string;
  secondaryContractorName?: string;
  projectId: string;
  projectName: string;
  locationId?: string;
  locationName?: string;
  deployDate: string;
  accessories?: string;
  note?: string;
  remarks?: string;
  incompleteOverrideBy?: string;
  incompleteOverrideReason?: string;
  signedCopyDocId?: string;
  signedCopyName?: string;
  returnedAtUtc?: string;
  returnedBy?: string;
  returnedByName?: string;
  returnCondition?: AssetCondition;
  returnNote?: string;
  transferReason?: string;
  transferredToCustodyId?: string;
  createdBy: string;
  createdByName: string;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export interface AssetStatusHistoryRecord {
  id: string;
  companyId: string;
  assetId: string;
  fromStatus: string;
  toStatus: string;
  fromCondition?: string;
  toCondition?: string;
  reason?: string;
  changedBy: string;
  changedByName: string;
  changedAtUtc: string;
}

export interface AssetSparePart {
  name: string;
  partNumber?: string;
  qty: number;
  unitCost: number;
  totalCost: number;
}

export interface AssetServiceRecord {
  id: string;
  companyId: string;
  assetId: string;
  assetTag: string;
  serviceDate: string;
  serviceType: 'repair' | 'maintenance' | 'upgrade' | 'inspection';
  vendor?: string;
  invoiceNumber?: string;
  summary: string;
  notes?: string;
  laborCost: number;
  spareParts: AssetSparePart[];
  totalCost: number;
  attachmentDocId?: string;
  attachmentName?: string;
  createdBy: string;
  createdByName: string;
  createdAtUtc: string;
}

export type AssetDocumentType =
  | 'invoice'
  | 'warranty'
  | 'handover_signed'
  | 'handover_generated'
  | 'repair_receipt'
  | 'photo'
  | 'other';

export interface AssetDocumentRecord {
  id: string;
  companyId: string;
  assetId: string;
  assetTag: string;
  docType: AssetDocumentType;
  title: string;
  storedDocumentId: string;
  legacyFileId: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  provider: string;
  uploadedBy: string;
  uploadedByName: string;
  uploadedAtUtc: string;
}

export interface AssetAuditCycle {
  id: string;
  companyId: string;
  name: string;
  cadence: '1_month' | '3_months' | 'custom';
  startDate: string;
  endDate: string;
  status: 'active' | 'archived';
  archivedAtUtc?: string;
  archivedBy?: string;
  archivedByName?: string;
  totalCountSnapshot?: number;
  verifiedCountSnapshot?: number;
  notFoundCountSnapshot?: number;
  missingBillSnapshot?: number;
  createdBy: string;
  createdByName: string;
  createdAtUtc: string;
}

export interface AssetAuditEntry {
  id: string;
  companyId: string;
  cycleId: string;
  assetId: string;
  assetTag: string;
  projectId: string;
  locationId?: string;
  status: 'pending' | 'verified' | 'not_found';
  scanMethod?: 'usb_scanner' | 'camera_qr' | 'manual';
  verifiedCondition?: AssetCondition;
  note?: string;
  checkedBy?: string;
  checkedByName?: string;
  checkedAtUtc?: string;
  updatedAtUtc: string;
}

export interface AssetActivityRecord {
  id: string;
  companyId: string;
  assetId: string;
  assetTag: string;
  action: string;
  summary: string;
  actorUserId: string;
  actorName: string;
  actorRole: string;
  hasMonetaryMeta?: boolean;
  meta?: Record<string, unknown>;
  createdAtUtc: string;
}

export interface AssetRequestRecord {
  id: string;
  companyId: string;
  requesterUserId: string;
  requesterName: string;
  requesterCode?: string;
  projectId: string;
  categoryKey: string;
  description: string;
  justification: string;
  status: 'pending' | 'approved' | 'rejected' | 'fulfilled';
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAtUtc?: string;
  reviewNote?: string;
  assignedAssetId?: string;
  assignedAssetTag?: string;
  createdAtUtc: string;
  updatedAtUtc: string;
}

export const DEFAULT_HANDOVER_TERMS_EN = [
  '1. The assigned TDC primary custodian is accountable for safeguarding the asset(s) listed in {{handoverNumber}}.',
  '2. Any secondary Contractor custodian must return equipment to the TDC supervisor before demobilization.',
  '3. Loss, theft, or damage must be reported to Project IT / Asset Control within 24 hours.',
].join('\n');

export const DEFAULT_HANDOVER_TERMS_AR = [
  '١. يتحمل الموظف الأساسي (TDC) مسؤولية الحفاظ على الأصول المذكورة في النموذج {{handoverNumber}}.',
  '٢. في حال وجود مستلم فرعي من المقاول، يجب تسليم العهدة لمشرف الشركة قبل انتهاء المهمة أو المغادرة.',
  '٣. يجب الإبلاغ عن أي فقدان أو تلف لإدارة تقنية المعلومات والأصول خلال ٢٤ ساعة.',
].join('\n');

export function defaultAssetCategoriesSeed(companyId: string): AssetCategory[] {
  const now = new Date().toISOString();
  const base: Array<{
    key: string;
    nameEn: string;
    nameAr: string;
    defaultClass: AssetClass;
    usefulLifeMonths: number;
    specFields: AssetCategorySpecField[];
  }> = [
    {
      key: 'LAP',
      nameEn: 'Laptop',
      nameAr: 'حاسوب محمول',
      defaultClass: 'Movable',
      usefulLifeMonths: 36,
      specFields: [
        { key: 'processor', labelEn: 'Processor', labelAr: 'المعالج', required: true },
        { key: 'ram', labelEn: 'RAM', labelAr: 'الذاكرة', required: true },
        { key: 'storage', labelEn: 'Storage', labelAr: 'التخزين', required: true },
        { key: 'os', labelEn: 'Operating System', labelAr: 'نظام التشغيل' },
      ],
    },
    {
      key: 'DSK',
      nameEn: 'Desktop',
      nameAr: 'حاسوب مكتبي',
      defaultClass: 'Fixed',
      usefulLifeMonths: 48,
      specFields: [
        { key: 'processor', labelEn: 'Processor', labelAr: 'المعالج', required: true },
        { key: 'ram', labelEn: 'RAM', labelAr: 'الذاكرة', required: true },
        { key: 'storage', labelEn: 'Storage', labelAr: 'التخزين', required: true },
        { key: 'os', labelEn: 'Operating System', labelAr: 'نظام التشغيل' },
      ],
    },
    {
      key: 'MON',
      nameEn: 'Monitor',
      nameAr: 'شاشة عرض',
      defaultClass: 'Fixed',
      usefulLifeMonths: 60,
      specFields: [{ key: 'size', labelEn: 'Screen Size', labelAr: 'حجم الشاشة' }],
    },
    {
      key: 'CPU',
      nameEn: 'CPU / Workstation',
      nameAr: 'وحدة معالجة / محطة عمل',
      defaultClass: 'Fixed',
      usefulLifeMonths: 48,
      specFields: [
        { key: 'processor', labelEn: 'Processor', labelAr: 'المعالج' },
        { key: 'ram', labelEn: 'RAM', labelAr: 'الذاكرة' },
        { key: 'storage', labelEn: 'Storage', labelAr: 'التخزين' },
      ],
    },
    {
      key: 'PRT',
      nameEn: 'Printer / MFP',
      nameAr: 'طابعة / ماسح ضوئي',
      defaultClass: 'Fixed',
      usefulLifeMonths: 48,
      specFields: [{ key: 'connectivity', labelEn: 'Connectivity', labelAr: 'الاتصال' }],
    },
    {
      key: 'PHN',
      nameEn: 'Mobile / Desk Phone',
      nameAr: 'هاتف عمل',
      defaultClass: 'Movable',
      usefulLifeMonths: 24,
      specFields: [
        { key: 'storage', labelEn: 'Storage', labelAr: 'السعة' },
        { key: 'imei', labelEn: 'IMEI', labelAr: 'رقم IMEI' },
      ],
    },
    {
      key: 'RTR',
      nameEn: 'Router / Network Gear',
      nameAr: 'جهاز شبكة / راوتر',
      defaultClass: 'Non-movable',
      usefulLifeMonths: 60,
      specFields: [{ key: 'macAddress', labelEn: 'MAC Address', labelAr: 'عنوان MAC' }],
    },
    {
      key: 'FRN',
      nameEn: 'Furniture & Cabin Gear',
      nameAr: 'أثاث ومستلزمات مكتبية',
      defaultClass: 'Non-movable',
      usefulLifeMonths: 84,
      specFields: [],
    },
  ];
  return base.map((c) => ({
    id: `cat-${companyId}-${c.key}`,
    companyId,
    key: c.key,
    nameEn: c.nameEn,
    nameAr: c.nameAr,
    defaultClass: c.defaultClass,
    usefulLifeMonths: c.usefulLifeMonths,
    specFields: c.specFields,
    active: true,
    createdAtUtc: now,
    updatedAtUtc: now,
  }));
}

export function defaultAssetConfig(companyId: string): AssetConfig {
  const now = new Date().toISOString();
  return {
    id: `asset-cfg-${companyId}`,
    companyId,
    tagPattern: '{COMP}-{CAT}-{YYYY}-{SEQ4}',
    handoverPattern: 'HO-{YYYY}-{MM}-{SEQ4}',
    depreciationMethod: 'straight_line',
    salvageValuePct: 0,
    warrantyTiers: {
      criticalDays: 30,
      warningDays: 60,
      noticeDays: 90,
      criticalColor: 'red',
      warningColor: 'orange',
      noticeColor: 'yellow',
      expiredColor: 'rose',
      validColor: 'emerald',
    },
    customClasses: [...DEFAULT_ASSET_CLASSES],
    customConditions: [...DEFAULT_ASSET_CONDITIONS],
    customStatuses: [...DEFAULT_ASSET_STATUSES],
    vendors: ['Dell Technologies', 'HP Enterprise', 'Lenovo', 'Cisco', 'Apple', 'Canon'],
    projectMovePolicy: 'ask_reason',
    nextTagSeq: 1,
    nextHandoverSeq: 1,
    qrVisibility: { ...DEFAULT_QR_VISIBILITY },
    qrShowPublicCompanyBrand: true,
    handoverTemplate: {
      version: 1,
      assetsPerPage: 8,
      orientation: 'portrait',
      showRemarksColumn: 'auto',
      showValueColumn: true,
      showSignatureSection: true,
      headerTitleEn: 'IT Asset Handover and Custodian Acknowledgement',
      headerTitleAr: 'نموذج تسليم عهدة تقنية المعلومات وإقرار المستلم',
      termsEn: DEFAULT_HANDOVER_TERMS_EN,
      termsAr: DEFAULT_HANDOVER_TERMS_AR,
      footerNoteEn: 'Issued electronically via Enterprise Asset Control',
      footerNoteAr: 'صادر إلكترونياً عبر نظام إدارة الأصول',
      history: [],
    },
    updatedAtUtc: now,
  };
}

export function generateQrToken(): string {
  return crypto.randomBytes(18).toString('base64url');
}

export function renderAssetPattern(
  pattern: string,
  params: {
    seq: number;
    categoryKey?: string;
    projectCode?: string;
    companyCode?: string;
    date?: Date;
  },
): string {
  const dt = params.date ?? new Date();
  const yyyy = String(dt.getUTCFullYear());
  const yy = yyyy.slice(-2);
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const cat = (params.categoryKey || 'AST').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || 'AST';
  const proj = (params.projectCode || 'GEN').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || 'GEN';
  const comp = (params.companyCode || 'COMP').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || 'COMP';
  const seq3 = String(Math.max(1, params.seq)).padStart(3, '0');
  const seq4 = String(Math.max(1, params.seq)).padStart(4, '0');
  const seq5 = String(Math.max(1, params.seq)).padStart(5, '0');

  const cleanPattern = (pattern || '{COMP}-{CAT}-{YYYY}-{SEQ4}').trim();
  let rendered = cleanPattern
    .replaceAll('{YYYY}', yyyy)
    .replaceAll('{YY}', yy)
    .replaceAll('{MM}', mm)
    .replaceAll('{CAT}', cat)
    .replaceAll('{PROJ}', proj)
    .replaceAll('{COMP}', comp)
    .replaceAll('{SEQ5}', seq5)
    .replaceAll('{SEQ4}', seq4)
    .replaceAll('{SEQ3}', seq3);

  if (!cleanPattern.includes('{SEQ')) {
    rendered = `${rendered}-${seq4}`;
  }
  return rendered.replace(/\/+/g, '-').replace(/^-+|-+$/g, '').toUpperCase();
}

export function computeBookValue(params: {
  purchaseDate: string;
  purchaseValue: number;
  additionalCost?: number;
  usefulLifeMonths: number;
  salvageValuePct?: number;
  asOfDate?: Date;
}): number {
  const baseTotal = Math.max(0, Number(params.purchaseValue || 0) + Number(params.additionalCost || 0));
  if (baseTotal <= 0) return 0;
  const life = Math.max(1, Math.floor(Number(params.usefulLifeMonths || 36)));
  const salvagePct = Math.max(0, Math.min(90, Number(params.salvageValuePct || 0))) / 100;
  const salvageValue = baseTotal * salvagePct;

  const purchaseMs = Date.parse(`${(params.purchaseDate || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(purchaseMs)) {
    return Number(baseTotal.toFixed(2));
  }
  const now = params.asOfDate ?? new Date();
  const pDate = new Date(purchaseMs);
  let elapsedMonths =
    (now.getUTCFullYear() - pDate.getUTCFullYear()) * 12 +
    (now.getUTCMonth() - pDate.getUTCMonth());
  if (now.getUTCDate() < pDate.getUTCDate()) {
    elapsedMonths -= 1;
  }
  elapsedMonths = Math.max(0, Math.min(life, elapsedMonths));
  const depreciable = Math.max(0, baseTotal - salvageValue);
  const depreciated = (depreciable / life) * elapsedMonths;
  return Number(Math.max(salvageValue, baseTotal - depreciated).toFixed(2));
}

export function computeWarrantyInfo(
  warrantyExpiry: string,
  tiers: AssetWarrantyTiers,
  asOfDate?: Date,
): {
  warrantyStatus: WarrantyStatusKind;
  warrantyColorToken: AssetColorToken;
  daysToWarrantyExpiry: number | null;
} {
  const clean = (warrantyExpiry || '').trim().slice(0, 10);
  if (!clean || !/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return {
      warrantyStatus: 'none',
      warrantyColorToken: 'slate',
      daysToWarrantyExpiry: null,
    };
  }
  const expMs = Date.parse(`${clean}T23:59:59Z`);
  if (!Number.isFinite(expMs)) {
    return {
      warrantyStatus: 'none',
      warrantyColorToken: 'slate',
      daysToWarrantyExpiry: null,
    };
  }
  const now = asOfDate ?? new Date();
  const todayUtcMid = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const expUtcMid = Date.parse(`${clean}T00:00:00Z`);
  const diffDays = Math.round((expUtcMid - todayUtcMid) / 86400_000);

  if (diffDays < 0) {
    return {
      warrantyStatus: 'expired',
      warrantyColorToken: tiers.expiredColor || 'rose',
      daysToWarrantyExpiry: diffDays,
    };
  }
  if (diffDays <= tiers.criticalDays) {
    return {
      warrantyStatus: 'critical',
      warrantyColorToken: tiers.criticalColor || 'red',
      daysToWarrantyExpiry: diffDays,
    };
  }
  if (diffDays <= tiers.warningDays) {
    return {
      warrantyStatus: 'warning',
      warrantyColorToken: tiers.warningColor || 'orange',
      daysToWarrantyExpiry: diffDays,
    };
  }
  if (diffDays <= tiers.noticeDays) {
    return {
      warrantyStatus: 'notice',
      warrantyColorToken: tiers.noticeColor || 'yellow',
      daysToWarrantyExpiry: diffDays,
    };
  }
  return {
    warrantyStatus: 'valid',
    warrantyColorToken: tiers.validColor || 'emerald',
    daysToWarrantyExpiry: diffDays,
  };
}

export function computeAssetFlags(
  asset: AssetRecord,
  config: AssetConfig,
  category?: AssetCategory,
  asOfDate?: Date,
): AssetComputedFlags {
  const missingBill = !String(asset.invoiceNumber || '').trim();
  const missingOracle = !String(asset.oracleRef || '').trim();
  const missingFields: string[] = [];

  if (!String(asset.description || '').trim()) missingFields.push('description');
  if (!String(asset.categoryKey || '').trim()) missingFields.push('category');
  if (!String(asset.brand || '').trim()) missingFields.push('brand');
  if (!String(asset.model || '').trim()) missingFields.push('model');
  if (!String(asset.serialNumber || '').trim()) missingFields.push('serialNumber');
  if (!String(asset.purchaseDate || '').trim()) missingFields.push('purchaseDate');
  if (!(Number(asset.purchaseValue) > 0)) missingFields.push('purchaseValue');
  if (!String(asset.projectId || '').trim()) missingFields.push('projectId');
  if (missingBill) missingFields.push('invoiceNumber');
  if (missingOracle) missingFields.push('oracleRef');

  if (category?.specFields) {
    for (const sf of category.specFields) {
      if (!sf.required) continue;
      const specObj = asset.specifications;
      const stdVal =
        sf.key === 'processor'
          ? specObj?.processor
          : sf.key === 'ram'
            ? specObj?.ram
            : sf.key === 'storage'
              ? specObj?.storage
              : sf.key === 'os'
                ? specObj?.os
                : specObj?.custom?.[sf.key];
      if (!String(stdVal || '').trim()) {
        missingFields.push(`spec:${sf.key}`);
      }
    }
  }

  const warranty = computeWarrantyInfo(asset.warrantyExpiry, config.warrantyTiers, asOfDate);
  const totalCostValue = Number((Number(asset.purchaseValue || 0) + Number(asset.additionalCost || 0)).toFixed(2));
  const currentBookValue = computeBookValue({
    purchaseDate: asset.purchaseDate,
    purchaseValue: asset.purchaseValue,
    additionalCost: asset.additionalCost,
    usefulLifeMonths: category?.usefulLifeMonths ?? 36,
    salvageValuePct: config.salvageValuePct,
    asOfDate,
  });

  return {
    missingBill,
    missingOracle,
    warrantyStatus: warranty.warrantyStatus,
    warrantyColorToken: warranty.warrantyColorToken,
    daysToWarrantyExpiry: warranty.daysToWarrantyExpiry,
    missingMandatoryDetails: missingFields.length > 0,
    missingFields,
    totalCostValue,
    currentBookValue,
  };
}

export function resolveViewerQrTierRank(params: {
  isAuthenticated: boolean;
  role?: string;
  permissions?: string[];
}): number {
  if (!params.isAuthenticated) return 0; // anyone
  const role = params.role || '';
  const perms = new Set(params.permissions || []);
  if (
    perms.has('*') ||
    role === 'SuperAdmin' ||
    role === 'CompanyAdmin' ||
    role === 'AssetManager' ||
    perms.has('assets:manage_qr_visibility')
  ) {
    return 3; // admins
  }
  if (
    role === 'HR' ||
    role === 'ProjectAdmin' ||
    role === 'ProjectManager' ||
    role === 'ProjectITAdmin' ||
    role === 'StoreKeeper' ||
    role === 'DepartmentHead' ||
    role === 'Auditor' ||
    role === 'Manager' ||
    perms.has('assets:manage') ||
    perms.has('assets:view_custodian')
  ) {
    return 2; // managers
  }
  return 1; // logged_in
}

export function tierRequiredRank(tier: QrVisibilityTier): number {
  switch (tier) {
    case 'anyone':
      return 0;
    case 'logged_in':
      return 1;
    case 'managers':
      return 2;
    case 'admins':
      return 3;
    default:
      return 3;
  }
}

export function sanitizePublicAssetView(params: {
  asset: AssetRecord;
  flags: AssetComputedFlags;
  config: AssetConfig;
  companyName: string;
  projectName: string;
  locationName?: string;
  activeCustody?: AssetCustodyRecord | null;
  viewer: {
    isAuthenticated: boolean;
    role?: string;
    permissions?: string[];
    canViewValue: boolean;
    canViewCustodian: boolean;
    sameCompany: boolean;
  };
}): Record<string, unknown> {
  const { asset, flags, config, activeCustody, viewer } = params;
  const effViewer =
    viewer.isAuthenticated && viewer.sameCompany
      ? viewer
      : { isAuthenticated: false, canViewValue: false, canViewCustodian: false, sameCompany: false };
  const rank = resolveViewerQrTierRank(effViewer);
  const vis = config.qrVisibility || DEFAULT_QR_VISIBILITY;

  const canSee = (key: QrFieldKey): boolean => {
    const reqRank = tierRequiredRank(vis[key] ?? 'admins');
    if (rank < reqRank) return false;
    if ((key === 'purchaseValue' || key === 'bookValue') && !effViewer.canViewValue) {
      return false;
    }
    if (
      (key === 'custodianName' || key === 'custodianCode' || key === 'custodianCompany') &&
      effViewer.isAuthenticated &&
      !effViewer.canViewCustodian &&
      vis[key] !== 'anyone'
    ) {
      return false;
    }
    return true;
  };

  // Strict PII safety: NEVER expose phone, email, nationalId, or Iqama on public QR payloads
  const out: Record<string, unknown> = {
    available: true,
    retired: asset.status === 'Disposed' || asset.status === 'Lost',
    status: asset.status,
    companyName: config.qrShowPublicCompanyBrand ? params.companyName : undefined,
    viewerAuthenticated: effViewer.isAuthenticated,
  };

  if (canSee('tag')) out.tag = asset.tag;
  if (canSee('description')) out.description = asset.description;
  if (canSee('category')) out.categoryName = asset.categoryName;
  if (canSee('brandModel')) {
    out.brand = asset.brand;
    out.model = asset.model;
  }
  if (canSee('serialNumber')) out.serialNumber = asset.serialNumber;
  if (canSee('oemSerialNumber')) out.oemSerialNumber = asset.oemSerialNumber;
  if (canSee('statusCondition')) {
    out.status = asset.status;
    out.condition = asset.condition;
  }
  if (canSee('projectLocation')) {
    out.projectName = params.projectName;
    out.locationName = params.locationName || '';
  }
  if (activeCustody && activeCustody.status === 'active') {
    if (canSee('custodianName')) {
      out.custodianName = activeCustody.primaryEmployeeName;
      if (activeCustody.secondaryEmployeeName) {
        out.secondaryCustodianName = activeCustody.secondaryEmployeeName;
      }
    }
    if (canSee('custodianCode')) {
      out.custodianCode = activeCustody.primaryEmployeeCode || '';
    }
    if (canSee('custodianCompany')) {
      out.custodianType = activeCustody.secondaryContractorName ? 'TDC + Contractor' : 'TDC';
      if (activeCustody.secondaryContractorName) {
        out.contractorName = activeCustody.secondaryContractorName;
      }
    }
  }
  if (canSee('warrantyExpiry')) {
    out.warrantyExpiry = asset.warrantyExpiry || '';
    out.warrantyStatus = flags.warrantyStatus;
  }
  if (canSee('vendorInvoice')) {
    out.vendor = asset.vendor || '';
    out.invoiceNumber = asset.invoiceNumber || '';
    out.oracleRef = asset.oracleRef || '';
  }
  if (canSee('purchaseValue')) {
    out.purchaseValue = asset.purchaseValue;
    out.additionalCost = asset.additionalCost;
    out.totalCostValue = flags.totalCostValue;
  }
  if (canSee('bookValue')) {
    out.currentBookValue = flags.currentBookValue;
  }
  if (canSee('notes')) {
    out.notes = asset.notes || '';
  }

  return out;
}

export function stripMonetaryFromAssetDto<T extends Record<string, unknown>>(dto: T, canViewValue: boolean): T {
  if (canViewValue) return dto;
  const copy: Record<string, unknown> = { ...dto };
  delete copy.purchaseValue;
  delete copy.additionalCost;
  delete copy.totalCostValue;
  delete copy.currentBookValue;
  return copy as T;
}

export function stripMonetaryFromActivity(act: AssetActivityRecord, canViewValue: boolean): AssetActivityRecord {
  if (canViewValue) return act;
  if (!act.hasMonetaryMeta && !act.meta) return act;
  const safeMeta = act.meta ? { ...act.meta } : undefined;
  if (safeMeta) {
    for (const k of ['purchaseValue', 'additionalCost', 'totalCost', 'laborCost', 'partsCost', 'bookValue', 'unitCost']) {
      delete safeMeta[k];
    }
  }
  return {
    ...act,
    summary: act.hasMonetaryMeta ? act.summary.replace(/\$[\d,.]+|\b\d+(?:\.\d{1,2})?\s*SAR\b/gi, '[restricted]') : act.summary,
    meta: safeMeta,
  };
}

export interface CsvAssetImportRow {
  rowNumber: number;
  tag?: string;
  description: string;
  categoryKey: string;
  assetClass?: AssetClass;
  brand?: string;
  model?: string;
  serialNumber?: string;
  oemSerialNumber?: string;
  condition?: AssetCondition;
  status?: AssetStatus;
  purchaseDate?: string;
  purchaseValue?: number;
  vendor?: string;
  invoiceNumber?: string;
  oracleRef?: string;
  warrantyStart?: string;
  warrantyExpiry?: string;
  projectCodeOrName?: string;
  locationCodeOrName?: string;
  processor?: string;
  ram?: string;
  storage?: string;
  os?: string;
  notes?: string;
  errors: string[];
  warnings: string[];
}

export function parseCsvMatrix(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const clean = csvText.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] || '';
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const sep = tabCount > commaCount ? '\t' : ',';

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(field.trim());
      field = '';
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

export function newAssetId(prefix = 'ast'): string {
  return `${prefix}-${uuidv7()}`;
}
