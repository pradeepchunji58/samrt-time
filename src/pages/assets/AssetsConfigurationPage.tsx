import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { api } from '../../api/client';
import { HandoverPrintableDocument } from '../../components/assets/HandoverFormPrintModal';
import { assetBadgeStyle } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { Table, type Column } from '../../components/ui/Table';
import { Tabs } from '../../components/ui/Tabs';
import type { Lang } from '../../i18n/translations';
import type {
  AssetCategoryDTO,
  AssetCategorySpecFieldDTO,
  AssetColorToken,
  AssetConfigDTO,
  AssetCustodyDTO,
  Company,
  ContractorDTO,
  Principal,
  ProjectLocationDTO,
  QrFieldKey,
  QrVisibilityTier,
  WorkSite,
} from '../../types/api';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
  onRefresh?: () => void;
}

const COLOR_TOKENS: AssetColorToken[] = ['red', 'orange', 'yellow', 'emerald', 'blue', 'indigo', 'amber', 'slate', 'rose', 'teal'];

const QR_FIELD_LABELS: Array<{ key: QrFieldKey; labelEn: string; labelAr: string }> = [
  { key: 'tag', labelEn: 'Asset Tag', labelAr: 'رمز الأصل' },
  { key: 'description', labelEn: 'Description', labelAr: 'الوصف' },
  { key: 'category', labelEn: 'Category & Class', labelAr: 'الفئة والتصنيف' },
  { key: 'brandModel', labelEn: 'Brand & Model', labelAr: 'الماركة والموديل' },
  { key: 'serialNumber', labelEn: 'Serial Number', labelAr: 'الرقم التسلسلي' },
  { key: 'oemSerialNumber', labelEn: 'OEM Serial Number', labelAr: 'الرقم التسلسلي OEM' },
  { key: 'statusCondition', labelEn: 'Status & Condition', labelAr: 'الحالة والوضع' },
  { key: 'projectLocation', labelEn: 'Project & Location', labelAr: 'المشروع والموقع' },
  { key: 'custodianName', labelEn: 'Custodian Name', labelAr: 'اسم المستلم' },
  { key: 'custodianCode', labelEn: 'Custodian Employee Code', labelAr: 'الرقم الوظيفي للمستلم' },
  { key: 'custodianCompany', labelEn: 'Contractor Company Name', labelAr: 'اسم شركة المقاول' },
  { key: 'warrantyExpiry', labelEn: 'Warranty Expiry', labelAr: 'انتهاء الضمان' },
  { key: 'vendorInvoice', labelEn: 'Vendor & Invoice Ref', labelAr: 'المورد ورقم الفاتورة' },
  { key: 'purchaseValue', labelEn: 'Purchase Value', labelAr: 'قيمة الشراء' },
  { key: 'bookValue', labelEn: 'Current Book Value', labelAr: 'القيمة الدفترية الحالية' },
  { key: 'notes', labelEn: 'Internal Notes', labelAr: 'الملاحظات الداخلية' },
];

const TEMPLATE_VARS = [
  '{{companyName}}',
  '{{handoverNumber}}',
  '{{deployDate}}',
  '{{projectName}}',
  '{{locationName}}',
  '{{primaryCustodian}}',
  '{{primaryCode}}',
  '{{secondaryCustodian}}',
  '{{assetCount}}',
];

const SAMPLE_PREVIEW_CUSTODIES: AssetCustodyDTO[] = [
  {
    id: 'preview-1',
    companyId: 'demo',
    assetId: 'a-1',
    assetTag: 'AST-IT-0001',
    handoverNumber: 'HO-2026-0001',
    status: 'active',
    primaryEmployeeId: 'emp-1',
    primaryEmployeeName: 'Tariq Al-Mansoor',
    primaryEmployeeCode: 'EMP-1001',
    primaryEmployeeType: 'TDC',
    primaryEmployeeDepartment: 'IT Operations',
    primaryEmployeeJobTitle: 'Systems Engineer',
    secondaryEmployeeId: 'emp-2',
    secondaryEmployeeName: 'Faisal Al-Harbi',
    secondaryEmployeeCode: 'EMP-1088',
    secondaryEmployeeType: 'Contractor',
    secondaryContractorName: 'Al-Bina Contracting LLC',
    projectId: 'ws-1',
    projectName: 'Riyadh Main HQ',
    locationName: 'Building A - Floor 2',
    deployDate: '2026-12-07',
    accessories: 'Laptop Bag, 65W USB-C Charger',
    note: 'Standard issue workstation',
    remarks: 'Inspected prior to release',
    assetDescription: 'Dell Latitude 7440 Business Laptop',
    assetBrand: 'Dell',
    assetModel: 'Latitude 7440',
    assetSerialNumber: 'DL-7440-9910',
    totalCostValue: 5400,
    createdBy: 'admin',
    createdByName: 'System Admin',
    createdAtUtc: '2026-12-07T08:00:00Z',
    updatedAtUtc: '2026-12-07T08:00:00Z',
  },
];

export function AssetsConfigurationPage({ lang, user, company, workSites, onRefresh }: Props) {
  const isAr = lang === 'ar';
  const [tab, setTab] = useState<'masters' | 'locations' | 'handover' | 'qr'>('masters');
  const [config, setConfig] = useState<AssetConfigDTO | null>(null);
  const [categories, setCategories] = useState<AssetCategoryDTO[]>([]);
  const [locations, setLocations] = useState<ProjectLocationDTO[]>([]);
  const [contractors, setContractors] = useState<ContractorDTO[]>([]);
  const [canManageQrVisibility, setCanManageQrVisibility] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Category modal state
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<AssetCategoryDTO | null>(null);
  const [catKey, setCatKey] = useState('');
  const [catNameEn, setCatNameEn] = useState('');
  const [catNameAr, setCatNameAr] = useState('');
  const [catDefaultClass, setCatDefaultClass] = useState('Movable');
  const [catUsefulLife, setCatUsefulLife] = useState('36');
  const [catSpecFields, setCatSpecFields] = useState<AssetCategorySpecFieldDTO[]>([]);

  // Location modal state
  const [locFilterProject, setLocFilterProject] = useState('');
  const [locModalOpen, setLocModalOpen] = useState(false);
  const [editingLoc, setEditingLoc] = useState<ProjectLocationDTO | null>(null);
  const [locProjectId, setLocProjectId] = useState('');
  const [locType, setLocType] = useState<'camp' | 'site'>('site');
  const [locName, setLocName] = useState('');
  const [locNameAr, setLocNameAr] = useState('');
  const [locCode, setLocCode] = useState('');
  const [locAddress, setLocAddress] = useState('');
  const [locNotes, setLocNotes] = useState('');

  // Contractor modal state
  const [conModalOpen, setConModalOpen] = useState(false);
  const [editingCon, setEditingCon] = useState<ContractorDTO | null>(null);
  const [conCompanyName, setConCompanyName] = useState('');
  const [conContact, setConContact] = useState('');
  const [conPhone, setConPhone] = useState('');
  const [conEmail, setConEmail] = useState('');
  const [conNumber, setConNumber] = useState('');
  const [conStart, setConStart] = useState('');
  const [conExpiry, setConExpiry] = useState('');
  const [conNotes, setConNotes] = useState('');

  // QR live preview tier toggle
  const [qrPreviewSignedIn, setQrPreviewSignedIn] = useState(false);

  const canWriteConfig = user.permissions.includes('*') || user.permissions.includes('assets:config');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getAssetsConfig();
      setConfig(res.config);
      setCategories(res.categories);
      setLocations(res.locations);
      setContractors(res.contractors);
      setCanManageQrVisibility(res.canManageQrVisibility);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load asset configuration');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll, company?.id]);

  async function handleSaveConfig(patch?: Partial<AssetConfigDTO>) {
    if (!config) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload = patch ? { ...config, ...patch } : config;
      const res = await api.updateAssetsConfig(payload);
      setConfig(res.config);
      setNotice(isAr ? 'تم حفظ إعدادات الأصول بنجاح.' : 'Asset configuration saved.');
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save configuration');
    } finally {
      setSaving(false);
    }
  }

  function openCategoryModal(cat?: AssetCategoryDTO) {
    if (cat) {
      setEditingCat(cat);
      setCatKey(cat.key);
      setCatNameEn(cat.nameEn);
      setCatNameAr(cat.nameAr);
      setCatDefaultClass(cat.defaultClass);
      setCatUsefulLife(String(cat.usefulLifeMonths));
      setCatSpecFields(cat.specFields.map((s) => ({ ...s })));
    } else {
      setEditingCat(null);
      setCatKey('');
      setCatNameEn('');
      setCatNameAr('');
      setCatDefaultClass(config?.customClasses[0] || 'Movable');
      setCatUsefulLife('36');
      setCatSpecFields([]);
    }
    setCatModalOpen(true);
  }

  async function handleSaveCategory(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const body = {
        key: catKey.trim() || catNameEn.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'),
        nameEn: catNameEn.trim(),
        nameAr: catNameAr.trim() || catNameEn.trim(),
        defaultClass: catDefaultClass,
        usefulLifeMonths: Math.max(1, Number(catUsefulLife) || 36),
        specFields: catSpecFields.filter((f) => f.key.trim() && f.labelEn.trim()),
        active: true,
      };
      if (editingCat) {
        await api.updateAssetCategory(editingCat.id, body);
      } else {
        await api.createAssetCategory(body);
      }
      setCatModalOpen(false);
      setNotice(isAr ? 'تم حفظ الفئة بنجاح.' : 'Category saved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save category');
    } finally {
      setSaving(false);
    }
  }

  const [deleteConfigTarget, setDeleteConfigTarget] = useState<{
    kind: 'category' | 'location' | 'contractor';
    id: string;
    label: string;
  } | null>(null);

  async function confirmDeleteConfigTarget() {
    if (!deleteConfigTarget) return;
    setSaving(true);
    setError(null);
    try {
      if (deleteConfigTarget.kind === 'category') {
        await api.deleteAssetCategory(deleteConfigTarget.id);
        setNotice(isAr ? 'تم حذف الفئة.' : 'Category deleted.');
      } else if (deleteConfigTarget.kind === 'location') {
        await api.deleteProjectLocation(deleteConfigTarget.id);
        setNotice(isAr ? 'تم حذف الموقع.' : 'Location deleted.');
      } else {
        await api.deleteContractor(deleteConfigTarget.id);
        setNotice(isAr ? 'تم حذف المقاول.' : 'Contractor deleted.');
      }
      setDeleteConfigTarget(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cannot delete record');
    } finally {
      setSaving(false);
    }
  }

  function openLocationModal(loc?: ProjectLocationDTO) {
    if (loc) {
      setEditingLoc(loc);
      setLocProjectId(loc.projectId);
      setLocType(loc.type);
      setLocName(loc.name);
      setLocNameAr(loc.nameAr || '');
      setLocCode(loc.code || '');
      setLocAddress(loc.address || '');
      setLocNotes(loc.notes || '');
    } else {
      setEditingLoc(null);
      setLocProjectId(locFilterProject || workSites[0]?.id || '');
      setLocType('site');
      setLocName('');
      setLocNameAr('');
      setLocCode('');
      setLocAddress('');
      setLocNotes('');
    }
    setLocModalOpen(true);
  }

  async function handleSaveLocation(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const body = {
        projectId: locProjectId,
        type: locType,
        name: locName.trim(),
        nameAr: locNameAr.trim() || undefined,
        code: locCode.trim() || undefined,
        address: locAddress.trim() || undefined,
        notes: locNotes.trim() || undefined,
        active: true,
      };
      if (editingLoc) {
        await api.updateProjectLocation(editingLoc.id, body);
      } else {
        await api.createProjectLocation(body);
      }
      setLocModalOpen(false);
      setNotice(isAr ? 'تم حفظ الموقع.' : 'Project location saved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save location');
    } finally {
      setSaving(false);
    }
  }

  function openContractorModal(con?: ContractorDTO) {
    if (con) {
      setEditingCon(con);
      setConCompanyName(con.companyName);
      setConContact(con.contactPerson || '');
      setConPhone(con.phone || '');
      setConEmail(con.email || '');
      setConNumber(con.contractNumber || '');
      setConStart(con.contractStart || '');
      setConExpiry(con.contractExpiry || '');
      setConNotes(con.notes || '');
    } else {
      setEditingCon(null);
      setConCompanyName('');
      setConContact('');
      setConPhone('');
      setConEmail('');
      setConNumber('');
      setConStart('');
      setConExpiry('');
      setConNotes('');
    }
    setConModalOpen(true);
  }

  async function handleSaveContractor(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const body = {
        companyName: conCompanyName.trim(),
        contactPerson: conContact.trim() || undefined,
        phone: conPhone.trim() || undefined,
        email: conEmail.trim() || undefined,
        contractNumber: conNumber.trim() || undefined,
        contractStart: conStart || undefined,
        contractExpiry: conExpiry || undefined,
        notes: conNotes.trim() || undefined,
        active: true,
      };
      if (editingCon) {
        await api.updateContractor(editingCon.id, body);
      } else {
        await api.createContractor(body);
      }
      setConModalOpen(false);
      setNotice(isAr ? 'تم حفظ المقاول.' : 'Contractor saved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save contractor');
    } finally {
      setSaving(false);
    }
  }

  function editCommaList(label: string, values: string[], onChange: (next: string[]) => void) {
    return (
      <TextField
        id={`list-${label}`}
        label={label}
        value={values.join(', ')}
        onChange={(e) =>
          onChange(
            e.target.value
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          )
        }
        disabled={!canWriteConfig}
      />
    );
  }

  const visibleLocations = locFilterProject ? locations.filter((l) => l.projectId === locFilterProject) : locations;

  if (loading && !config) {
    return <Card title={isAr ? 'إعدادات الأصول' : 'Assets Configuration'}>{isAr ? 'جارٍ التحميل...' : 'Loading...'}</Card>;
  }

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>{isAr ? 'إعدادات وحدة الأصول والعهدة' : 'Assets & Custody Configuration'}</div>
          <div className={styles.pageSubtitle}>
            {company ? `${company.name} (${company.code || company.id})` : ''}
          </div>
        </div>
        <Tabs
          value={tab}
          onChange={(v) => setTab(v as typeof tab)}
          options={[
            { value: 'masters', label: isAr ? 'البيانات الرئيسية والفئات' : 'Masters & Categories' },
            { value: 'locations', label: isAr ? 'المواقع والمقاولون' : 'Locations & Contractors' },
            { value: 'handover', label: isAr ? 'قالب محضر التسليم' : 'Handover Template' },
            ...(canManageQrVisibility ? [{ value: 'qr', label: isAr ? 'خصوصية رمز QR' : 'QR Visibility' }] : []),
          ]}
        />
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}
      {notice && <div className={styles.successBox}>{notice}</div>}

      {tab === 'masters' && config && (
        <>
          <Card
            title={isAr ? 'أنماط الترقيم والسياسات والاستهلاك' : 'Numbering, Depreciation, Warranty & Custody Policies'}
            action={
              canWriteConfig && (
                <Button size="sm" disabled={saving} onClick={() => void handleSaveConfig()}>
                  {saving ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : isAr ? 'حفظ الإعدادات' : 'Save Settings'}
                </Button>
              )
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <div className={styles.grid3}>
                <TextField
                  id="cfg-tag-pattern"
                  label={isAr ? 'نمط رمز الأصل (Tag Pattern)' : 'Asset Tag Pattern'}
                  value={config.tagPattern}
                  onChange={(e) => setConfig({ ...config, tagPattern: e.target.value })}
                  disabled={!canWriteConfig}
                  placeholder="AST-{{CAT}}-{{SEQ4}}"
                />
                <TextField
                  id="cfg-ho-pattern"
                  label={isAr ? 'نمط رقم التسليم' : 'Handover Number Pattern'}
                  value={config.handoverPattern}
                  onChange={(e) => setConfig({ ...config, handoverPattern: e.target.value })}
                  disabled={!canWriteConfig}
                  placeholder="HO-{{YYYY}}-{{SEQ4}}"
                />
                <TextField
                  id="cfg-salvage"
                  type="number"
                  label={isAr ? 'نسبة القيمة المتبقية % (الاستهلاك الخطي)' : 'Salvage Value % (Straight-Line)'}
                  value={String(config.salvageValuePct)}
                  onChange={(e) => setConfig({ ...config, salvageValuePct: Number(e.target.value) || 0 })}
                  disabled={!canWriteConfig}
                />
              </div>

              <div className={styles.grid2}>
                <SelectField
                  id="cfg-move-policy"
                  label={isAr ? 'سياسة نقل الموظف لمشروع آخر مع عهدة نشطة' : 'Employee Project-Move Custody Policy'}
                  value={config.projectMovePolicy}
                  onChange={(e) => setConfig({ ...config, projectMovePolicy: e.target.value as 'block' | 'ask_reason' })}
                  disabled={!canWriteConfig}
                >
                  <option value="block">{isAr ? 'منع النقل حتى يتم إرجاع الأصول' : 'Block project change until assets returned'}</option>
                  <option value="ask_reason">{isAr ? 'السماح مع طلب سبب النقل الإلزامي' : 'Allow transfer with mandatory reason'}</option>
                </SelectField>
                <div className={styles.mutedText} style={{ alignSelf: 'center' }}>
                  {isAr
                    ? 'يتم تطبيق هذا الفحص تلقائياً عند تغيير المشروع الأساسي لأي موظف من صفحة الموظفين.'
                    : 'Enforced automatically by the server whenever an employee changes primary project while holding active custody.'}
                </div>
              </div>

              <div>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
                  {isAr ? 'مستويات تنبيه انتهاء الضمان والألوان' : 'Warranty Alert Thresholds & Colors'}
                </div>
                <div className={styles.grid3}>
                  <TextField
                    id="wt-crit-days"
                    type="number"
                    label={isAr ? 'أيام التنبيه الحرج (≤)' : 'Critical Days (≤)'}
                    value={String(config.warrantyTiers.criticalDays)}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        warrantyTiers: { ...config.warrantyTiers, criticalDays: Number(e.target.value) || 15 },
                      })
                    }
                    disabled={!canWriteConfig}
                  />
                  <TextField
                    id="wt-warn-days"
                    type="number"
                    label={isAr ? 'أيام التحذير (≤)' : 'Warning Days (≤)'}
                    value={String(config.warrantyTiers.warningDays)}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        warrantyTiers: { ...config.warrantyTiers, warningDays: Number(e.target.value) || 30 },
                      })
                    }
                    disabled={!canWriteConfig}
                  />
                  <TextField
                    id="wt-notice-days"
                    type="number"
                    label={isAr ? 'أيام الإشعار المسبق (≤)' : 'Notice Days (≤)'}
                    value={String(config.warrantyTiers.noticeDays)}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        warrantyTiers: { ...config.warrantyTiers, noticeDays: Number(e.target.value) || 60 },
                      })
                    }
                    disabled={!canWriteConfig}
                  />
                </div>
                <div className={styles.grid3} style={{ marginTop: 10 }}>
                  {(
                    [
                      ['criticalColor', isAr ? 'لون الحرج' : 'Critical Color'],
                      ['warningColor', isAr ? 'لون التحذير' : 'Warning Color'],
                      ['noticeColor', isAr ? 'لون الإشعار' : 'Notice Color'],
                      ['expiredColor', isAr ? 'لون المنتهي' : 'Expired Color'],
                      ['validColor', isAr ? 'لون الساري' : 'Valid Color'],
                    ] as Array<[keyof AssetConfigDTO['warrantyTiers'], string]>
                  ).map(([field, lbl]) => (
                    <div key={String(field)} style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
                      <div style={{ flex: 1 }}>
                        <SelectField
                          id={`color-${String(field)}`}
                          label={lbl}
                          value={String(config.warrantyTiers[field])}
                          onChange={(e) =>
                            setConfig({
                              ...config,
                              warrantyTiers: { ...config.warrantyTiers, [field]: e.target.value as AssetColorToken },
                            })
                          }
                          disabled={!canWriteConfig}
                        >
                          {COLOR_TOKENS.map((tok) => (
                            <option key={tok} value={tok}>
                              {tok}
                            </option>
                          ))}
                        </SelectField>
                      </div>
                      <span className={styles.statusBadge} style={assetBadgeStyle(String(config.warrantyTiers[field]))}>
                        {String(config.warrantyTiers[field])}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className={styles.grid2}>
                {editCommaList(
                  isAr ? 'تصنيفات الأصول (مفصولة بفاصلة)' : 'Asset Classes (comma-separated)',
                  config.customClasses,
                  (v) => setConfig({ ...config, customClasses: v }),
                )}
                {editCommaList(
                  isAr ? 'حالات جودة الأصل' : 'Asset Conditions (comma-separated)',
                  config.customConditions,
                  (v) => setConfig({ ...config, customConditions: v }),
                )}
                {editCommaList(
                  isAr ? 'الحالات التشغيلية للأصل' : 'Asset Statuses (comma-separated)',
                  config.customStatuses,
                  (v) => setConfig({ ...config, customStatuses: v }),
                )}
                {editCommaList(
                  isAr ? 'قائمة الموردين المعتمدين' : 'Approved Vendors List (comma-separated)',
                  config.vendors,
                  (v) => setConfig({ ...config, vendors: v }),
                )}
              </div>
            </div>
          </Card>

          <Card
            title={isAr ? `فئات الأصول وحقول المواصفات (${categories.length})` : `Asset Categories & Spec Schemas (${categories.length})`}
            action={
              canWriteConfig && (
                <Button size="sm" onClick={() => openCategoryModal()}>
                  + {isAr ? 'إضافة فئة' : 'Add Category'}
                </Button>
              )
            }
          >
            <Table
              tableId="assets-config-categories"
              userId={user.userId}
              columns={(() => {
                const cols: Column<AssetCategoryDTO>[] = [
                  {
                    key: 'key',
                    header: isAr ? 'المفتاح' : 'Key',
                    filterType: 'text',
                    sortValue: (cat) => cat.key,
                    render: (cat) => <code>{cat.key}</code>,
                  },
                  {
                    key: 'nameEn',
                    header: isAr ? 'الاسم (EN / AR)' : 'Name (EN / AR)',
                    filterType: 'text',
                    sortValue: (cat) => `${cat.nameEn} ${cat.nameAr}`,
                    render: (cat) => (
                      <div>
                        <div style={{ fontWeight: 600 }}>{cat.nameEn}</div>
                        <div className={styles.mutedText}>{cat.nameAr}</div>
                      </div>
                    ),
                  },
                  {
                    key: 'defaultClass',
                    header: isAr ? 'التصنيف الافتراضي' : 'Default Class',
                    filterType: 'select',
                    filterValue: (cat) => cat.defaultClass,
                    sortValue: (cat) => cat.defaultClass,
                    render: (cat) => cat.defaultClass,
                  },
                  {
                    key: 'usefulLifeMonths',
                    header: isAr ? 'العمر الإنتاجي (شهر)' : 'Useful Life (Months)',
                    numeric: true,
                    sortType: 'number',
                    sortValue: (cat) => cat.usefulLifeMonths,
                    render: (cat) => `${cat.usefulLifeMonths} mo`,
                  },
                  {
                    key: 'specFields',
                    header: isAr ? 'حقول المواصفات' : 'Custom Spec Fields',
                    filterType: 'text',
                    sortValue: (cat) => cat.specFields.map((sf) => sf.labelEn).join(', '),
                    render: (cat) =>
                      cat.specFields.length === 0 ? (
                        <span className={styles.mutedText}>—</span>
                      ) : (
                        cat.specFields.map((sf) => sf.labelEn).join(', ')
                      ),
                  },
                ];
                if (canWriteConfig) {
                  cols.push({
                    key: 'actions',
                    header: isAr ? 'إجراءات' : 'Actions',
                    sortable: false,
                    filterType: 'none',
                    render: (cat) => (
                      <div className={styles.iconActionGroup}>
                        <button
                          type="button"
                          className={styles.iconActionBtn}
                          title={isAr ? 'تعديل' : 'Edit'}
                          aria-label={isAr ? `تعديل ${cat.nameEn}` : `Edit ${cat.nameEn}`}
                          onClick={() => openCategoryModal(cat)}
                        >
                          <Pencil size={15} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className={`${styles.iconActionBtn} ${styles.iconActionBtnDanger}`}
                          title={isAr ? 'حذف' : 'Delete'}
                          aria-label={isAr ? `حذف ${cat.nameEn}` : `Delete ${cat.nameEn}`}
                          onClick={() =>
                            setDeleteConfigTarget({ kind: 'category', id: cat.id, label: cat.nameEn })
                          }
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                    ),
                  });
                }
                return cols;
              })()}
              rows={categories}
              rowKey={(cat) => cat.id}
              emptyText={isAr ? 'لا توجد فئات.' : 'No asset categories configured.'}
            />
          </Card>
        </>
      )}

      {tab === 'locations' && (
        <>
          <Card
            title={isAr ? `مواقع المشاريع / المخيمات (${visibleLocations.length})` : `Project Locations / Camps & Sites (${visibleLocations.length})`}
            action={
              <div className={styles.actionsRow}>
                <SelectField
                  id="loc-filter-ws"
                  label=""
                  value={locFilterProject}
                  onChange={(e) => setLocFilterProject(e.target.value)}
                >
                  <option value="">{isAr ? 'كل المشاريع' : 'All Projects'}</option>
                  {workSites.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))}
                </SelectField>
                {canWriteConfig && (
                  <Button size="sm" onClick={() => openLocationModal()}>
                    + {isAr ? 'إضافة موقع' : 'Add Location'}
                  </Button>
                )}
              </div>
            }
          >
            <Table
              tableId="assets-config-locations"
              userId={user.userId}
              columns={(() => {
                const cols: Column<ProjectLocationDTO>[] = [
                  {
                    key: 'projectId',
                    header: isAr ? 'المشروع' : 'Project',
                    filterType: 'select',
                    filterValue: (loc) => workSites.find((w) => w.id === loc.projectId)?.name || loc.projectId,
                    sortValue: (loc) => workSites.find((w) => w.id === loc.projectId)?.name || loc.projectId,
                    render: (loc) => workSites.find((w) => w.id === loc.projectId)?.name || loc.projectId,
                  },
                  {
                    key: 'type',
                    header: isAr ? 'النوع' : 'Type',
                    filterType: 'select',
                    filterValue: (loc) => loc.type,
                    sortValue: (loc) => loc.type,
                    render: (loc) => (
                      <span className={styles.statusBadge} style={assetBadgeStyle(loc.type === 'camp' ? 'indigo' : 'blue')}>
                        {loc.type === 'camp' ? (isAr ? 'مخيم' : 'Camp') : isAr ? 'موقع' : 'Site'}
                      </span>
                    ),
                  },
                  {
                    key: 'name',
                    header: isAr ? 'اسم الموقع' : 'Location Name',
                    filterType: 'text',
                    sortValue: (loc) => `${loc.name} ${loc.nameAr || ''}`,
                    render: (loc) => (
                      <div>
                        <div style={{ fontWeight: 600 }}>{loc.name}</div>
                        {loc.nameAr && <div className={styles.mutedText}>{loc.nameAr}</div>}
                      </div>
                    ),
                  },
                  {
                    key: 'code',
                    header: isAr ? 'الرمز' : 'Code',
                    filterType: 'text',
                    sortValue: (loc) => loc.code || '',
                    render: (loc) => loc.code || '—',
                  },
                  {
                    key: 'address',
                    header: isAr ? 'العنوان' : 'Address',
                    filterType: 'text',
                    sortValue: (loc) => loc.address || '',
                    render: (loc) => loc.address || '—',
                  },
                ];
                if (canWriteConfig) {
                  cols.push({
                    key: 'actions',
                    header: isAr ? 'إجراءات' : 'Actions',
                    sortable: false,
                    filterType: 'none',
                    render: (loc) => (
                      <div className={styles.iconActionGroup}>
                        <button
                          type="button"
                          className={styles.iconActionBtn}
                          title={isAr ? 'تعديل' : 'Edit'}
                          aria-label={isAr ? `تعديل ${loc.name}` : `Edit ${loc.name}`}
                          onClick={() => openLocationModal(loc)}
                        >
                          <Pencil size={15} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className={`${styles.iconActionBtn} ${styles.iconActionBtnDanger}`}
                          title={isAr ? 'حذف' : 'Delete'}
                          aria-label={isAr ? `حذف ${loc.name}` : `Delete ${loc.name}`}
                          onClick={() =>
                            setDeleteConfigTarget({ kind: 'location', id: loc.id, label: loc.name })
                          }
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                    ),
                  });
                }
                return cols;
              })()}
              rows={visibleLocations}
              rowKey={(loc) => loc.id}
              emptyText={isAr ? 'لا توجد مواقع مسجلة.' : 'No project locations found.'}
            />
          </Card>

          <Card
            title={isAr ? `المقاولون المعتمدون (${contractors.length})` : `Contractors (${contractors.length})`}
            action={
              canWriteConfig && (
                <Button size="sm" onClick={() => openContractorModal()}>
                  + {isAr ? 'إضافة مقاول' : 'Add Contractor'}
                </Button>
              )
            }
          >
            <Table
              tableId="assets-config-contractors"
              userId={user.userId}
              columns={(() => {
                const cols: Column<ContractorDTO>[] = [
                  {
                    key: 'companyName',
                    header: isAr ? 'اسم شركة المقاول' : 'Company Name',
                    filterType: 'text',
                    sortValue: (c) => c.companyName,
                    render: (c) => (
                      <div>
                        <div style={{ fontWeight: 600 }}>{c.companyName}</div>
                        {c.email && <div className={styles.mutedText}>{c.email}</div>}
                      </div>
                    ),
                  },
                  {
                    key: 'contactPerson',
                    header: isAr ? 'مسؤول التواصل' : 'Contact Person',
                    filterType: 'text',
                    sortValue: (c) => c.contactPerson || '',
                    render: (c) => (
                      <div>
                        <div>{c.contactPerson || '—'}</div>
                        {c.phone && <div className={styles.mutedText}>{c.phone}</div>}
                      </div>
                    ),
                  },
                  {
                    key: 'contractNumber',
                    header: isAr ? 'رقم العقد' : 'Contract #',
                    filterType: 'text',
                    sortValue: (c) => c.contractNumber || '',
                    render: (c) => c.contractNumber || '—',
                  },
                  {
                    key: 'contractStart',
                    header: isAr ? 'فترة العقد' : 'Contract Term',
                    filterType: 'date',
                    sortType: 'date',
                    sortValue: (c) => c.contractStart || c.contractExpiry || '',
                    render: (c) => `${c.contractStart || '—'} → ${c.contractExpiry || '—'}`,
                  },
                ];
                if (canWriteConfig) {
                  cols.push({
                    key: 'actions',
                    header: isAr ? 'إجراءات' : 'Actions',
                    sortable: false,
                    filterType: 'none',
                    render: (c) => (
                      <div className={styles.iconActionGroup}>
                        <button
                          type="button"
                          className={styles.iconActionBtn}
                          title={isAr ? 'تعديل' : 'Edit'}
                          aria-label={isAr ? `تعديل ${c.companyName}` : `Edit ${c.companyName}`}
                          onClick={() => openContractorModal(c)}
                        >
                          <Pencil size={15} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className={`${styles.iconActionBtn} ${styles.iconActionBtnDanger}`}
                          title={isAr ? 'حذف' : 'Delete'}
                          aria-label={isAr ? `حذف ${c.companyName}` : `Delete ${c.companyName}`}
                          onClick={() =>
                            setDeleteConfigTarget({ kind: 'contractor', id: c.id, label: c.companyName })
                          }
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                    ),
                  });
                }
                return cols;
              })()}
              rows={contractors}
              rowKey={(c) => c.id}
              emptyText={isAr ? 'لا يوجد مقاولون مسجلون.' : 'No contractors configured.'}
            />
          </Card>
        </>
      )}

      {tab === 'handover' && config && (
        <div className={styles.grid2}>
          <Card
            title={isAr ? `محرر قالب نموذج التسليم (v${config.handoverTemplate.version})` : `Handover Form Template Editor (v${config.handoverTemplate.version})`}
            action={
              canWriteConfig && (
                <Button size="sm" disabled={saving} onClick={() => void handleSaveConfig()}>
                  {saving ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : isAr ? 'حفظ إصدار جديد' : 'Save New Version'}
                </Button>
              )
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              <div className={styles.grid3}>
                <SelectField
                  id="ht-orient"
                  label={isAr ? 'اتجاه الصفحة الافتراضي' : 'Default Page Orientation'}
                  value={config.handoverTemplate.orientation}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      handoverTemplate: { ...config.handoverTemplate, orientation: e.target.value as 'portrait' | 'landscape' },
                    })
                  }
                  disabled={!canWriteConfig}
                >
                  <option value="portrait">{isAr ? 'عمودي (Portrait)' : 'A4 Portrait'}</option>
                  <option value="landscape">{isAr ? 'أفقي (Landscape)' : 'A4 Landscape'}</option>
                </SelectField>
                <SelectField
                  id="ht-per-page"
                  label={isAr ? 'عدد الأصول في كل صفحة' : 'Assets Per Page'}
                  value={String(config.handoverTemplate.assetsPerPage === 6 ? 6 : 8)}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      handoverTemplate: {
                        ...config.handoverTemplate,
                        assetsPerPage: Number(e.target.value) === 6 ? 6 : 8,
                      },
                    })
                  }
                  disabled={!canWriteConfig}
                >
                  <option value="8">{isAr ? '8 أصول في الصفحة (افتراضي)' : '8 assets per page (default)'}</option>
                  <option value="6">{isAr ? '6 أصول في الصفحة' : '6 assets per page'}</option>
                </SelectField>
                <SelectField
                  id="ht-remarks"
                  label={isAr ? 'عمود الملاحظات (Remarks)' : 'Remarks Column Behavior'}
                  value={config.handoverTemplate.showRemarksColumn}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      handoverTemplate: {
                        ...config.handoverTemplate,
                        showRemarksColumn: e.target.value as 'auto' | 'always' | 'never',
                      },
                    })
                  }
                  disabled={!canWriteConfig}
                >
                  <option value="auto">{isAr ? 'تلقائي (إذا وجدت ملاحظات)' : 'Auto (hide when empty)'}</option>
                  <option value="always">{isAr ? 'إظهار دائماً' : 'Always show'}</option>
                  <option value="never">{isAr ? 'إخفاء دائماً' : 'Never show'}</option>
                </SelectField>
              </div>

              <div className={styles.actionsRow}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={config.handoverTemplate.showValueColumn}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        handoverTemplate: { ...config.handoverTemplate, showValueColumn: e.target.checked },
                      })
                    }
                    disabled={!canWriteConfig}
                  />
                  {isAr ? 'إظهار عمود القيمة (عند وجود صلاحية)' : 'Show Value column (for authorized roles)'}
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={config.handoverTemplate.showSignatureSection}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        handoverTemplate: { ...config.handoverTemplate, showSignatureSection: e.target.checked },
                      })
                    }
                    disabled={!canWriteConfig}
                  />
                  {isAr ? 'إظهار مربعات التوقيع' : 'Show signature section'}
                </label>
              </div>

              <TextField
                id="ht-title-en"
                label="Header Title (English)"
                value={config.handoverTemplate.headerTitleEn}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    handoverTemplate: { ...config.handoverTemplate, headerTitleEn: e.target.value },
                  })
                }
                disabled={!canWriteConfig}
              />
              <TextField
                id="ht-title-ar"
                label="Header Title (Arabic)"
                value={config.handoverTemplate.headerTitleAr}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    handoverTemplate: { ...config.handoverTemplate, headerTitleAr: e.target.value },
                  })
                }
                disabled={!canWriteConfig}
              />

              <div>
                <div className={styles.mutedText} style={{ marginBottom: 4 }}>
                  {isAr ? 'متغيرات القالب السريعة:' : 'Click to insert variable into English terms:'}
                </div>
                <div className={styles.actionsRow}>
                  {TEMPLATE_VARS.map((v) => (
                    <Button
                      key={v}
                      size="sm"
                      variant="secondary"
                      disabled={!canWriteConfig}
                      onClick={() =>
                        setConfig({
                          ...config,
                          handoverTemplate: {
                            ...config.handoverTemplate,
                            termsEn: `${config.handoverTemplate.termsEn} ${v}`,
                          },
                        })
                      }
                    >
                      {v}
                    </Button>
                  ))}
                </div>
              </div>

              <TextAreaField
                id="ht-terms-en"
                label="Declaration & Terms (English)"
                value={config.handoverTemplate.termsEn}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    handoverTemplate: { ...config.handoverTemplate, termsEn: e.target.value },
                  })
                }
                disabled={!canWriteConfig}
              />
              <TextAreaField
                id="ht-terms-ar"
                label="Declaration & Terms (Arabic)"
                value={config.handoverTemplate.termsAr}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    handoverTemplate: { ...config.handoverTemplate, termsAr: e.target.value },
                  })
                }
                disabled={!canWriteConfig}
              />
              <TextField
                id="ht-footer-en"
                label="Footer Note (English)"
                value={config.handoverTemplate.footerNoteEn}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    handoverTemplate: { ...config.handoverTemplate, footerNoteEn: e.target.value },
                  })
                }
                disabled={!canWriteConfig}
              />
              <TextField
                id="ht-footer-ar"
                label="Footer Note (Arabic)"
                value={config.handoverTemplate.footerNoteAr}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    handoverTemplate: { ...config.handoverTemplate, footerNoteAr: e.target.value },
                  })
                }
                disabled={!canWriteConfig}
              />

              {config.handoverTemplate.history && config.handoverTemplate.history.length > 0 && (
                <div>
                  <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 6 }}>
                    {isAr ? 'سجل الإصدارات السابقة' : 'Template Version History'}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {config.handoverTemplate.history.slice(0, 5).map((h) => (
                      <div key={h.version} className={styles.mutedText}>
                        v{h.version} · {h.savedAtUtc.slice(0, 10)} · {h.savedByName} ({h.orientation})
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </Card>

          <Card title={isAr ? 'معاينة مباشرة لقالب المحضر' : 'Live Handover Template Preview'}>
            <div style={{ maxHeight: 740, overflowY: 'auto' }}>
              <HandoverPrintableDocument
                custodies={SAMPLE_PREVIEW_CUSTODIES}
                template={config.handoverTemplate}
                companyName={company?.name || 'Demo Company'}
                companyLogoUrl={company?.logoUrl || undefined}
                canViewValue={true}
                printedByName={user.fullName}
                lang={lang}
              />
            </div>
          </Card>
        </div>
      )}

      {tab === 'qr' && config && canManageQrVisibility && (
        <div className={styles.grid2}>
          <Card
            title={isAr ? 'مصفوفة خصوصية مسح رمز QR' : 'QR Scan Field Visibility Matrix'}
            action={
              <Button size="sm" disabled={saving} onClick={() => void handleSaveConfig()}>
                {saving ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : isAr ? 'حفظ الخصوصية' : 'Save QR Visibility'}
              </Button>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              <div className={styles.warningBox}>
                {isAr
                  ? 'تحذير أمني: أي حقل مضبوط على "أي شخص" يظهر بدون تسجيل دخول عند مسح رمز QR. لا تعرض البيانات الحساسة إلا للأدوار المصرح لها.'
                  : 'Security notice: Fields set to "Anyone (Public)" are visible without signing in. Avoid exposing employee PII, invoice refs, or financial values publicly.'}
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={config.qrShowPublicCompanyBrand}
                  onChange={(e) => setConfig({ ...config, qrShowPublicCompanyBrand: e.target.checked })}
                />
                {isAr ? 'إظهار اسم الشركة للزوار غير المسجلين' : 'Show company brand name to unauthenticated QR scanners'}
              </label>

              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>{isAr ? 'الحقل' : 'Field'}</th>
                      <th>{isAr ? 'مستوى الظهور' : 'Minimum Viewer Tier'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {QR_FIELD_LABELS.map((f) => (
                      <tr key={f.key}>
                        <td style={{ fontWeight: 600 }}>{isAr ? f.labelAr : f.labelEn}</td>
                        <td>
                          <SelectField
                            id={`qr-vis-${f.key}`}
                            label=""
                            value={config.qrVisibility[f.key] || 'admins'}
                            onChange={(e) =>
                              setConfig({
                                ...config,
                                qrVisibility: {
                                  ...config.qrVisibility,
                                  [f.key]: e.target.value as QrVisibilityTier,
                                },
                              })
                            }
                          >
                            <option value="anyone">{isAr ? 'أي شخص (عام)' : 'Anyone (Public)'}</option>
                            <option value="logged_in">{isAr ? 'الموظفون المسجلون' : 'Signed-in Users'}</option>
                            <option value="managers">{isAr ? 'المدراء ومشرفو المشاريع' : 'Managers & Asset Team'}</option>
                            <option value="admins">{isAr ? 'المدير العام ومدير الأصول فقط' : 'Admins & Asset Managers Only'}</option>
                          </SelectField>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </Card>

          <Card
            title={isAr ? 'معاينة شاشة المسح' : 'Live QR Scan Preview'}
            action={
              <Button size="sm" variant="secondary" onClick={() => setQrPreviewSignedIn((s) => !s)}>
                {qrPreviewSignedIn
                  ? isAr
                    ? 'التبديل إلى معاينة عامة'
                    : 'Preview as Public Visitor'
                  : isAr
                    ? 'التبديل إلى معاينة مسجل الدخول'
                    : 'Preview as Signed-in Employee'}
              </Button>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              {config.qrShowPublicCompanyBrand && (
                <div style={{ fontWeight: 700, fontSize: 15 }}>{company?.name || 'Workspace Company'}</div>
              )}
              <div className={styles.mutedText}>
                {qrPreviewSignedIn
                  ? isAr
                    ? 'الحقول الظاهرة للموظف المسجل:'
                    : 'Fields visible when signed in (logged_in or anyone):'
                  : isAr
                    ? 'الحقول الظاهرة للزائر بدون تسجيل دخول (anyone فقط):'
                    : 'Fields visible without sign-in (anyone only):'}
              </div>
              {QR_FIELD_LABELS.filter((f) => {
                const tier = config.qrVisibility[f.key];
                return tier === 'anyone' || (qrPreviewSignedIn && tier === 'logged_in');
              }).map((f) => (
                <div
                  key={f.key}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    padding: '8px 10px',
                    borderBottom: '1px solid var(--color-border)',
                    fontSize: 13,
                  }}
                >
                  <span style={{ color: 'var(--color-text-secondary)' }}>{isAr ? f.labelAr : f.labelEn}</span>
                  <strong>{isAr ? 'قيمة تجريبية' : 'Sample Value'}</strong>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* Category Add / Edit Modal */}
      <Modal
        open={catModalOpen}
        onClose={() => setCatModalOpen(false)}
        size="lg"
        title={editingCat ? (isAr ? 'تعديل فئة أصل' : 'Edit Asset Category') : isAr ? 'إضافة فئة أصل' : 'Add Asset Category'}
      >
        <form onSubmit={handleSaveCategory} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div className={styles.grid2}>
            <TextField
              id="cat-key"
              label="Category Key"
              value={catKey}
              onChange={(e) => setCatKey(e.target.value)}
              disabled={Boolean(editingCat)}
              placeholder="e.g. drone"
            />
            <TextField
              id="cat-life"
              type="number"
              label="Useful Life (Months)"
              value={catUsefulLife}
              onChange={(e) => setCatUsefulLife(e.target.value)}
              required
            />
            <TextField
              id="cat-name-en"
              label="Name (English)"
              value={catNameEn}
              onChange={(e) => setCatNameEn(e.target.value)}
              required
            />
            <TextField
              id="cat-name-ar"
              label="Name (Arabic)"
              value={catNameAr}
              onChange={(e) => setCatNameAr(e.target.value)}
            />
            <SelectField
              id="cat-class"
              label="Default Class"
              value={catDefaultClass}
              onChange={(e) => setCatDefaultClass(e.target.value)}
            >
              {(config?.customClasses || ['Movable', 'Fixed', 'Non-movable']).map((cls) => (
                <option key={cls} value={cls}>
                  {cls}
                </option>
              ))}
            </SelectField>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 13 }}>{isAr ? 'حقول المواصفات المخصصة للفئة' : 'Category Specification Fields'}</strong>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setCatSpecFields((prev) => [...prev, { key: '', labelEn: '', labelAr: '' }])}
            >
              + {isAr ? 'إضافة حقل مواصفات' : 'Add Spec Field'}
            </Button>
          </div>

          {catSpecFields.map((sf, idx) => (
            <div key={idx} className={styles.grid3}>
              <TextField
                id={`sf-k-${idx}`}
                label="Field Key"
                value={sf.key}
                onChange={(e) =>
                  setCatSpecFields((prev) => prev.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x)))
                }
                placeholder="screenSize"
              />
              <TextField
                id={`sf-en-${idx}`}
                label="Label EN"
                value={sf.labelEn}
                onChange={(e) =>
                  setCatSpecFields((prev) => prev.map((x, i) => (i === idx ? { ...x, labelEn: e.target.value } : x)))
                }
                placeholder="Screen Size"
              />
              <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
                <div style={{ flex: 1 }}>
                  <TextField
                    id={`sf-ar-${idx}`}
                    label="Label AR"
                    value={sf.labelAr}
                    onChange={(e) =>
                      setCatSpecFields((prev) => prev.map((x, i) => (i === idx ? { ...x, labelAr: e.target.value } : x)))
                    }
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  onClick={() => setCatSpecFields((prev) => prev.filter((_, i) => i !== idx))}
                >
                  ×
                </Button>
              </div>
            </div>
          ))}

          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setCatModalOpen(false)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button type="submit" disabled={saving}>
              {isAr ? 'حفظ' : 'Save Category'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Location Modal */}
      <Modal
        open={locModalOpen}
        onClose={() => setLocModalOpen(false)}
        title={editingLoc ? (isAr ? 'تعديل موقع مشروع' : 'Edit Project Location') : isAr ? 'إضافة موقع مشروع' : 'Add Project Location'}
      >
        <form onSubmit={handleSaveLocation} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <SelectField
            id="loc-proj"
            label={isAr ? 'المشروع / الموقع الرئيسي' : 'Project'}
            value={locProjectId}
            onChange={(e) => setLocProjectId(e.target.value)}
            required
          >
            {workSites.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            id="loc-type"
            label={isAr ? 'النوع' : 'Location Type'}
            value={locType}
            onChange={(e) => setLocType(e.target.value as 'camp' | 'site')}
          >
            <option value="site">{isAr ? 'موقع عمل (Site)' : 'Site'}</option>
            <option value="camp">{isAr ? 'مخيم / سكن (Camp)' : 'Camp'}</option>
          </SelectField>
          <TextField id="loc-name" label="Location Name (EN)" value={locName} onChange={(e) => setLocName(e.target.value)} required />
          <TextField id="loc-name-ar" label="Location Name (AR)" value={locNameAr} onChange={(e) => setLocNameAr(e.target.value)} />
          <TextField id="loc-code" label="Location Code" value={locCode} onChange={(e) => setLocCode(e.target.value)} />
          <TextField id="loc-addr" label="Address" value={locAddress} onChange={(e) => setLocAddress(e.target.value)} />
          <TextAreaField id="loc-notes" label="Notes" value={locNotes} onChange={(e) => setLocNotes(e.target.value)} />
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setLocModalOpen(false)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button type="submit" disabled={saving}>
              {isAr ? 'حفظ' : 'Save Location'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Contractor Modal */}
      <Modal
        open={conModalOpen}
        onClose={() => setConModalOpen(false)}
        title={editingCon ? (isAr ? 'تعديل شركة مقاول' : 'Edit Contractor') : isAr ? 'إضافة شركة مقاول' : 'Add Contractor'}
      >
        <form onSubmit={handleSaveContractor} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <TextField
            id="con-name"
            label={isAr ? 'اسم شركة المقاول' : 'Contractor Company Name'}
            value={conCompanyName}
            onChange={(e) => setConCompanyName(e.target.value)}
            required
          />
          <div className={styles.grid2}>
            <TextField id="con-person" label="Contact Person" value={conContact} onChange={(e) => setConContact(e.target.value)} />
            <TextField id="con-phone" label="Phone" value={conPhone} onChange={(e) => setConPhone(e.target.value)} />
            <TextField id="con-email" label="Email" value={conEmail} onChange={(e) => setConEmail(e.target.value)} />
            <TextField id="con-num" label="Contract Number" value={conNumber} onChange={(e) => setConNumber(e.target.value)} />
            <TextField id="con-start" type="date" label="Contract Start" value={conStart} onChange={(e) => setConStart(e.target.value)} />
            <TextField id="con-exp" type="date" label="Contract Expiry" value={conExpiry} onChange={(e) => setConExpiry(e.target.value)} />
          </div>
          <TextAreaField id="con-notes" label="Notes" value={conNotes} onChange={(e) => setConNotes(e.target.value)} />
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setConModalOpen(false)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button type="submit" disabled={saving}>
              {isAr ? 'حفظ' : 'Save Contractor'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Confirm Delete Configuration Record Modal */}
      <Modal
        open={Boolean(deleteConfigTarget)}
        onClose={() => setDeleteConfigTarget(null)}
        title={isAr ? 'تأكيد الحذف' : 'Confirm Delete'}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <p style={{ margin: 0, fontSize: 13 }}>
            {deleteConfigTarget
              ? isAr
                ? `هل أنت متأكد من حذف "${deleteConfigTarget.label}"؟`
                : `Are you sure you want to delete "${deleteConfigTarget.label}"?`
              : ''}
          </p>
          <div className={styles.formActions}>
            <Button variant="secondary" onClick={() => setDeleteConfigTarget(null)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button variant="danger" disabled={saving} onClick={() => void confirmDeleteConfigTarget()}>
              {saving ? (isAr ? 'جارٍ الحذف...' : 'Deleting...') : isAr ? 'حذف' : 'Delete'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
