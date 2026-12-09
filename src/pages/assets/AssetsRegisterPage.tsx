import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Download, Printer, QrCode, RefreshCw, Upload } from 'lucide-react';
import { api } from '../../api/client';
import { QrLabelPrintModal } from '../../components/assets/QrLabelPrintModal';
import { ReportPrintModal } from '../../components/assets/ReportPrintModal';
import {
  assetBadgeStyle,
  downloadTextFile,
  formatDateShort,
  formatMoney,
  statusColorToken,
  warrantyLabel,
} from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import type { Lang } from '../../i18n/translations';
import type {
  AssetCategoryDTO,
  AssetConfigDTO,
  AssetDTO,
  Company,
  Principal,
  ProjectLocationDTO,
  WorkSite,
} from '../../types/api';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
  onNavigate: (path: string) => void;
}

const DEFAULT_VISIBLE_COLS = ['tag', 'description', 'category', 'serial', 'status', 'project', 'custodian', 'warranty'];

export function AssetsRegisterPage({ lang, user, company, workSites, onNavigate }: Props) {
  const isAr = lang === 'ar';
  const [config, setConfig] = useState<AssetConfigDTO | null>(null);
  const [categories, setCategories] = useState<AssetCategoryDTO[]>([]);
  const [locations, setLocations] = useState<ProjectLocationDTO[]>([]);

  const [items, setItems] = useState<AssetDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [missingBillCount, setMissingBillCount] = useState(0);
  const [missingOracleCount, setMissingOracleCount] = useState(0);
  const [canViewValue, setCanViewValue] = useState(false);

  // Filters
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [warrantyFilter, setWarrantyFilter] = useState('');
  const [missingBillFilter, setMissingBillFilter] = useState(false);
  const [missingOracleFilter, setMissingOracleFilter] = useState(false);
  const [sortBy, setSortBy] = useState('updatedAtUtc');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Column chooser & selection
  const [visibleCols, setVisibleCols] = useState<string[]>(DEFAULT_VISIBLE_COLS);
  const [showColsPicker, setShowColsPicker] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add / Edit Modal
  const [formOpen, setFormOpen] = useState(false);
  const [editingAsset, setEditingAsset] = useState<AssetDTO | null>(null);
  const [fTag, setFTag] = useState('');
  const [fDesc, setFDesc] = useState('');
  const [fCatKey, setFCatKey] = useState('laptop');
  const [fClass, setFClass] = useState('Movable');
  const [fBrand, setFBrand] = useState('');
  const [fModel, setFModel] = useState('');
  const [fSerial, setFSerial] = useState('');
  const [fOemSerial, setFOemSerial] = useState('');
  const [fProc, setFProc] = useState('');
  const [fRam, setFRam] = useState('');
  const [fStorage, setFStorage] = useState('');
  const [fOs, setFOs] = useState('');
  const [fCustomSpecs, setFCustomSpecs] = useState<Record<string, string>>({});
  const [fCondition, setFCondition] = useState('Good');
  const [fStatus, setFStatus] = useState('In store');
  const [fPurchaseDate, setFPurchaseDate] = useState('');
  const [fPurchaseValue, setFPurchaseValue] = useState('');
  const [fVendor, setFVendor] = useState('');
  const [fInvoice, setFInvoice] = useState('');
  const [fOracleRef, setFOracleRef] = useState('');
  const [fWarrantyStart, setFWarrantyStart] = useState('');
  const [fWarrantyExpiry, setFWarrantyExpiry] = useState('');
  const [fProjectId, setFProjectId] = useState('');
  const [fLocationId, setFLocationId] = useState('');
  const [fNotes, setFNotes] = useState('');

  // Dispose Modal
  const [disposeTarget, setDisposeTarget] = useState<AssetDTO | null>(null);
  const [disposeReason, setDisposeReason] = useState('');

  // Bulk Action Modal
  const [bulkStatusTarget, setBulkStatusTarget] = useState('Under repair');
  const [bulkReason, setBulkReason] = useState('');
  const [bulkModalOpen, setBulkModalOpen] = useState<'status' | 'dispose' | null>(null);

  // CSV Import Modal
  const [importOpen, setImportOpen] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [importPreview, setImportPreview] = useState<{
    previewRows: Array<Record<string, unknown> & { rowNumber: number; errors: string[] }>;
    validCount: number;
    errorCount: number;
    globalError?: string;
  } | null>(null);

  // Print Modals
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [reportPrintOpen, setReportPrintOpen] = useState(false);

  const canWrite = user.permissions.includes('*') || user.permissions.includes('assets:write');
  const canDelete = user.permissions.includes('*') || user.permissions.includes('assets:delete');
  const canExport = user.permissions.includes('*') || user.permissions.includes('assets:export') || user.permissions.includes('assets:read');
  const canImport = user.permissions.includes('*') || user.permissions.includes('assets:import') || canWrite;

  // Read initial filter passed from Dashboard KPIs
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem('sa_assets_list_filter');
      if (raw) {
        window.sessionStorage.removeItem('sa_assets_list_filter');
        const parsed = JSON.parse(raw) as Record<string, string>;
        if (parsed.projectId) setProjectFilter(parsed.projectId);
        if (parsed.locationId) setLocationFilter(parsed.locationId);
        if (parsed.status) setStatusFilter(parsed.status);
        if (parsed.categoryKey) setCategoryFilter(parsed.categoryKey);
        if (parsed.warrantyTier) setWarrantyFilter(parsed.warrantyTier);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    api
      .getAssetsConfig()
      .then((res) => {
        setConfig(res.config);
        setCategories(res.categories);
        setLocations(res.locations);
      })
      .catch(() => undefined);
  }, [company?.id]);

  const loadAssets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listAssets({
        q: q || undefined,
        status: statusFilter || undefined,
        categoryKey: categoryFilter || undefined,
        assetClass: classFilter || undefined,
        projectId: projectFilter || undefined,
        locationId: locationFilter || undefined,
        warrantyTier: warrantyFilter || undefined,
        missingBill: missingBillFilter || undefined,
        missingOracle: missingOracleFilter || undefined,
        sortBy,
        sortDir,
        page,
        pageSize: 25,
      });
      setItems(res.items);
      setTotal(res.total);
      setTotalPages(res.totalPages || 1);
      setMissingBillCount(res.summaryCounters.missingBillCount);
      setMissingOracleCount(res.summaryCounters.missingOracleCount);
      setCanViewValue(res.canViewValue);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load asset register');
    } finally {
      setLoading(false);
    }
  }, [
    q,
    statusFilter,
    categoryFilter,
    classFilter,
    projectFilter,
    locationFilter,
    warrantyFilter,
    missingBillFilter,
    missingOracleFilter,
    sortBy,
    sortDir,
    page,
  ]);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets, company?.id]);

  function openAddModal() {
    const firstCat = categories[0];
    setEditingAsset(null);
    setFTag('');
    setFDesc('');
    setFCatKey(firstCat?.key || 'laptop');
    setFClass(firstCat?.defaultClass || 'Movable');
    setFBrand('');
    setFModel('');
    setFSerial('');
    setFOemSerial('');
    setFProc('');
    setFRam('');
    setFStorage('');
    setFOs('');
    setFCustomSpecs({});
    setFCondition('Good');
    setFStatus('In store');
    setFPurchaseDate(new Date().toISOString().slice(0, 10));
    setFPurchaseValue('');
    setFVendor('');
    setFInvoice('');
    setFOracleRef('');
    setFWarrantyStart('');
    setFWarrantyExpiry('');
    setFProjectId(workSites[0]?.id || '');
    setFLocationId('');
    setFNotes('');
    setFormOpen(true);
  }

  function openEditModal(a: AssetDTO) {
    setEditingAsset(a);
    setFTag(a.tag);
    setFDesc(a.description);
    setFCatKey(a.categoryKey);
    setFClass(a.assetClass);
    setFBrand(a.brand);
    setFModel(a.model);
    setFSerial(a.serialNumber);
    setFOemSerial(a.oemSerialNumber);
    setFProc(a.specifications?.processor || '');
    setFRam(a.specifications?.ram || '');
    setFStorage(a.specifications?.storage || '');
    setFOs(a.specifications?.os || '');
    setFCustomSpecs({ ...(a.specifications?.custom || {}) });
    setFCondition(a.condition);
    setFStatus(a.status);
    setFPurchaseDate(a.purchaseDate);
    setFPurchaseValue(a.purchaseValue !== undefined ? String(a.purchaseValue) : '');
    setFVendor(a.vendor);
    setFInvoice(a.invoiceNumber);
    setFOracleRef(a.oracleRef);
    setFWarrantyStart(a.warrantyStart);
    setFWarrantyExpiry(a.warrantyExpiry);
    setFProjectId(a.projectId);
    setFLocationId(a.locationId);
    setFNotes(a.notes);
    setFormOpen(true);
  }

  async function handleSaveAsset(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const payload = {
        ...(fTag.trim() ? { tag: fTag.trim() } : {}),
        description: fDesc.trim(),
        categoryKey: fCatKey,
        assetClass: fClass,
        brand: fBrand.trim(),
        model: fModel.trim(),
        serialNumber: fSerial.trim(),
        oemSerialNumber: fOemSerial.trim(),
        specifications: {
          processor: fProc.trim() || undefined,
          ram: fRam.trim() || undefined,
          storage: fStorage.trim() || undefined,
          os: fOs.trim() || undefined,
          custom: fCustomSpecs,
        },
        condition: fCondition,
        status: fStatus,
        purchaseDate: fPurchaseDate,
        purchaseValue: fPurchaseValue !== '' ? Number(fPurchaseValue) : undefined,
        vendor: fVendor.trim(),
        invoiceNumber: fInvoice.trim(),
        oracleRef: fOracleRef.trim(),
        warrantyStart: fWarrantyStart,
        warrantyExpiry: fWarrantyExpiry,
        projectId: fProjectId,
        locationId: fLocationId,
        notes: fNotes.trim(),
      };
      if (editingAsset) {
        await api.updateAsset(editingAsset.id, payload);
        setNotice(isAr ? 'تم تحديث بيانات الأصل.' : 'Asset updated.');
      } else {
        await api.createAsset(payload);
        setNotice(isAr ? 'تم تسجيل الأصل بنجاح.' : 'Asset added to register.');
      }
      setFormOpen(false);
      await loadAssets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save asset');
    } finally {
      setBusy(false);
    }
  }

  async function handleDisposeConfirm(e: FormEvent) {
    e.preventDefault();
    if (!disposeTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api.disposeAsset(disposeTarget.id, disposeReason.trim());
      setNotice(isAr ? `تم إتلاف / استبعاد الأصل ${disposeTarget.tag}.` : `Disposed asset ${disposeTarget.tag}.`);
      setDisposeTarget(null);
      setDisposeReason('');
      await loadAssets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dispose asset');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSingle(a: AssetDTO) {
    setBusy(true);
    setError(null);
    try {
      await api.deleteAsset(a.id);
      setNotice(isAr ? `تم حذف ${a.tag}.` : `Deleted ${a.tag}.`);
      await loadAssets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkExecute(action: 'status' | 'dispose' | 'delete') {
    if (selectedIds.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.bulkAssetsAction({
        action,
        assetIds: selectedIds,
        status: action === 'status' ? bulkStatusTarget : undefined,
        reason: bulkReason.trim() || undefined,
      });
      const msg =
        res.blocked.length > 0
          ? `Updated ${res.updatedIds.length}; ${res.blocked.length} blocked (${res.blocked.map((b) => `${b.tag}: ${b.reason}`).join('; ')})`
          : `Updated ${res.updatedIds.length} asset(s).`;
      setNotice(msg);
      setBulkModalOpen(null);
      setBulkReason('');
      setSelectedIds([]);
      await loadAssets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk action failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleExportCsv() {
    try {
      const csv = await api.downloadAssetsCsv({
        q: q || undefined,
        status: statusFilter || undefined,
        categoryKey: categoryFilter || undefined,
        assetClass: classFilter || undefined,
        projectId: projectFilter || undefined,
        locationId: locationFilter || undefined,
        warrantyTier: warrantyFilter || undefined,
        missingBill: missingBillFilter || undefined,
        missingOracle: missingOracleFilter || undefined,
      });
      downloadTextFile(`assets-register-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    }
  }

  async function handlePreviewCsv() {
    if (!csvText.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.previewAssetImport(csvText);
      setImportPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV preview failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleCommitCsv() {
    setBusy(true);
    setError(null);
    try {
      const res = await api.commitAssetImport(csvText);
      setNotice(
        isAr
          ? `تم استيراد ${res.importedCount} أصل وتخطي ${res.skippedCount}.`
          : `Imported ${res.importedCount} asset(s), skipped ${res.skippedCount}.`,
      );
      setImportOpen(false);
      setCsvText('');
      setImportPreview(null);
      await loadAssets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV commit failed');
    } finally {
      setBusy(false);
    }
  }

  function toggleSort(col: string) {
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir('asc');
    }
  }

  const selectedCatObj = categories.find((c) => c.key === fCatKey);
  const filteredLocationsForFilter = locations.filter((l) => !projectFilter || l.projectId === projectFilter);
  const filteredLocationsForForm = locations.filter((l) => !fProjectId || l.projectId === fProjectId);

  const selectedAssetRows = selectedIds.length > 0 ? items.filter((i) => selectedIds.includes(i.id)) : items;
  const colShown = (k: string) => visibleCols.includes(k);

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>{isAr ? 'سجل الأصول' : 'Asset Register'}</div>
          <div className={styles.pageSubtitle}>
            {total} {isAr ? 'أصل مطابق للفلاتر الحالية' : 'asset(s) matching filters'}
          </div>
        </div>
        <div className={styles.actionsRow}>
          <Button size="sm" variant="secondary" onClick={() => void loadAssets()}>
            <RefreshCw size={14} /> {isAr ? 'تحديث' : 'Refresh'}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setShowColsPicker((s) => !s)}>
            {isAr ? 'الأعمدة' : 'Columns'}
          </Button>
          {canExport && (
            <Button size="sm" variant="secondary" onClick={() => void handleExportCsv()}>
              <Download size={14} /> {isAr ? 'تصدير CSV' : 'Export CSV'}
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => setReportPrintOpen(true)}>
            <Printer size={14} /> {isAr ? 'طباعة القائمة' : 'Print List'}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setQrModalOpen(true)}>
            <QrCode size={14} /> {isAr ? 'ملصقات QR' : 'QR Labels'}
          </Button>
          {canImport && (
            <Button size="sm" variant="secondary" onClick={() => setImportOpen(true)}>
              <Upload size={14} /> {isAr ? 'استيراد CSV' : 'Import CSV'}
            </Button>
          )}
          {canWrite && (
            <Button size="sm" onClick={openAddModal}>
              + {isAr ? 'إضافة أصل' : 'Add Asset'}
            </Button>
          )}
        </div>
      </div>

      {/* Clickable Top Flags */}
      <div className={styles.flagStrip}>
        <button
          type="button"
          className={`${styles.flagBtn} ${styles.flagBtnRed} ${missingBillFilter ? styles.flagBtnActive : ''}`}
          onClick={() => {
            setMissingBillFilter((v) => !v);
            setPage(1);
          }}
        >
          <span>{isAr ? 'فواتير مفقودة' : 'Missing Bill / Invoice'}:</span>
          <strong>{missingBillCount}</strong>
        </button>
        <button
          type="button"
          className={`${styles.flagBtn} ${styles.flagBtnAmber} ${missingOracleFilter ? styles.flagBtnActive : ''}`}
          onClick={() => {
            setMissingOracleFilter((v) => !v);
            setPage(1);
          }}
        >
          <span>{isAr ? 'مرجع أوراكل مفقود' : 'Missing Oracle Ref'}:</span>
          <strong>{missingOracleCount}</strong>
        </button>
      </div>

      {showColsPicker && (
        <Card title={isAr ? 'إظهار / إخفاء الأعمدة' : 'Choose Visible Columns'}>
          <div className={styles.actionsRow}>
            {[
              ['tag', 'Tag'],
              ['description', 'Description'],
              ['category', 'Category / Class'],
              ['serial', 'Serial #'],
              ['status', 'Status & Condition'],
              ['project', 'Project & Location'],
              ['custodian', 'Custodian'],
              ['warranty', 'Warranty'],
              ...(canViewValue ? [['value', 'Purchase / Book Value']] : []),
              ['flags', 'Flags'],
            ].map(([k, lbl]) => (
              <label key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={visibleCols.includes(k)}
                  onChange={(e) =>
                    setVisibleCols((prev) => (e.target.checked ? [...prev, k] : prev.filter((x) => x !== k)))
                  }
                />
                {lbl}
              </label>
            ))}
          </div>
        </Card>
      )}

      {/* Search & Multi-filters */}
      <div className={styles.filterBar}>
        <div style={{ flex: '1 1 220px' }}>
          <TextField
            id="reg-search"
            label={isAr ? 'بحث شامل' : 'Search'}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder={isAr ? 'رمز الأصل، الوصف، التسلسلي، المستلم...' : 'Tag, description, brand, serial, invoice, custodian...'}
          />
        </div>
        <SelectField
          id="reg-status"
          label={isAr ? 'الحالة' : 'Status'}
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{isAr ? 'كل الحالات' : 'All Statuses'}</option>
          {(config?.customStatuses || ['In store', 'Deployed', 'Under repair', 'Damaged', 'Lost', 'Disposed']).map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="reg-cat"
          label={isAr ? 'الفئة' : 'Category'}
          value={categoryFilter}
          onChange={(e) => {
            setCategoryFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{isAr ? 'كل الفئات' : 'All Categories'}</option>
          {categories.map((c) => (
            <option key={c.id} value={c.key}>
              {isAr ? c.nameAr : c.nameEn}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="reg-class"
          label={isAr ? 'التصنيف' : 'Class'}
          value={classFilter}
          onChange={(e) => {
            setClassFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{isAr ? 'كل التصنيفات' : 'All Classes'}</option>
          {(config?.customClasses || ['Movable', 'Fixed', 'Non-movable']).map((cl) => (
            <option key={cl} value={cl}>
              {cl}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="reg-proj"
          label={isAr ? 'المشروع' : 'Project'}
          value={projectFilter}
          onChange={(e) => {
            setProjectFilter(e.target.value);
            setLocationFilter('');
            setPage(1);
          }}
        >
          <option value="">{isAr ? 'كل المشاريع' : 'All Projects'}</option>
          {workSites.map((ws) => (
            <option key={ws.id} value={ws.id}>
              {ws.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="reg-loc"
          label={isAr ? 'الموقع' : 'Location'}
          value={locationFilter}
          onChange={(e) => {
            setLocationFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{isAr ? 'كل المواقع' : 'All Locations'}</option>
          {filteredLocationsForFilter.map((loc) => (
            <option key={loc.id} value={loc.id}>
              {loc.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="reg-warranty"
          label={isAr ? 'الضمان' : 'Warranty'}
          value={warrantyFilter}
          onChange={(e) => {
            setWarrantyFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{isAr ? 'الكل' : 'Any'}</option>
          <option value="valid">{isAr ? 'ساري' : 'Under Warranty'}</option>
          <option value="critical">{isAr ? 'حرج' : 'Critical'}</option>
          <option value="warning">{isAr ? 'تحذير' : 'Warning'}</option>
          <option value="notice">{isAr ? 'إشعار' : 'Notice'}</option>
          <option value="expired">{isAr ? 'منتهي / بدون' : 'Expired / None'}</option>
        </SelectField>
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}
      {notice && <div className={styles.successBox}>{notice}</div>}

      {/* Bulk Action Strip */}
      {selectedIds.length > 0 && (canWrite || canDelete) && (
        <div className={styles.filterBar} style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>
            {selectedIds.length} {isAr ? 'أصل محدد' : 'asset(s) selected'}
          </strong>
          <div className={styles.actionsRow}>
            {canWrite && (
              <>
                <Button size="sm" variant="secondary" onClick={() => setBulkModalOpen('status')}>
                  {isAr ? 'تغيير الحالة جماعياً' : 'Bulk Change Status'}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setBulkModalOpen('dispose')}>
                  {isAr ? 'استبعاد جماعي' : 'Bulk Dispose'}
                </Button>
              </>
            )}
            {canDelete && (
              <Button size="sm" variant="danger" disabled={busy} onClick={() => void handleBulkExecute('delete')}>
                {isAr ? 'حذف المحدد' : 'Bulk Delete'}
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => setSelectedIds([])}>
              {isAr ? 'إلغاء التحديد' : 'Clear'}
            </Button>
          </div>
        </div>
      )}

      {/* Asset Table */}
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  checked={items.length > 0 && items.every((i) => selectedIds.includes(i.id))}
                  onChange={(e) =>
                    setSelectedIds(e.target.checked ? items.map((i) => i.id) : [])
                  }
                />
              </th>
              {colShown('tag') && (
                <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('tag')}>
                  {isAr ? 'الرمز' : 'Tag'} {sortBy === 'tag' ? (sortDir === 'asc' ? '▲' : '▼') : ''}
                </th>
              )}
              {colShown('description') && <th>{isAr ? 'الوصف / الموديل' : 'Description / Brand'}</th>}
              {colShown('category') && <th>{isAr ? 'الفئة / التصنيف' : 'Category / Class'}</th>}
              {colShown('serial') && <th>{isAr ? 'الرقم التسلسلي' : 'Serial #'}</th>}
              {colShown('status') && <th>{isAr ? 'الحالة والوضع' : 'Status / Condition'}</th>}
              {colShown('project') && <th>{isAr ? 'المشروع والموقع' : 'Project & Location'}</th>}
              {colShown('custodian') && <th>{isAr ? 'المستلم النشط' : 'Custodian'}</th>}
              {colShown('warranty') && <th>{isAr ? 'الضمان' : 'Warranty'}</th>}
              {canViewValue && colShown('value') && <th>{isAr ? 'القيمة / الدفترية' : 'Cost / Book'}</th>}
              {colShown('flags') && <th>{isAr ? 'التنبيهات' : 'Flags'}</th>}
              <th>{isAr ? 'إجراءات' : 'Actions'}</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={12} style={{ textAlign: 'center', padding: 24 }}>
                  {isAr ? 'جارٍ التحميل...' : 'Loading assets...'}
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={12} style={{ textAlign: 'center', padding: 24, color: 'var(--color-text-muted)' }}>
                  {isAr ? 'لا توجد أصول مطابقة.' : 'No assets found matching these filters.'}
                </td>
              </tr>
            ) : (
              items.map((a) => (
                <tr key={a.id}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(a.id)}
                      onChange={(e) =>
                        setSelectedIds((prev) =>
                          e.target.checked ? [...prev, a.id] : prev.filter((x) => x !== a.id),
                        )
                      }
                    />
                  </td>
                  {colShown('tag') && (
                    <td>
                      <button
                        type="button"
                        className={styles.linkBtn}
                        onClick={() => onNavigate(`/assets/detail/${a.id}`)}
                      >
                        {a.tag}
                      </button>
                    </td>
                  )}
                  {colShown('description') && (
                    <td>
                      <div style={{ fontWeight: 600 }}>{a.description}</div>
                      <div className={styles.mutedText}>{[a.brand, a.model].filter(Boolean).join(' ') || '—'}</div>
                    </td>
                  )}
                  {colShown('category') && (
                    <td>
                      <div>{a.categoryName}</div>
                      <div className={styles.mutedText}>{a.assetClass}</div>
                    </td>
                  )}
                  {colShown('serial') && <td>{a.serialNumber || a.oemSerialNumber || '—'}</td>}
                  {colShown('status') && (
                    <td>
                      <span className={styles.statusBadge} style={assetBadgeStyle(statusColorToken(a.status))}>
                        {a.status}
                      </span>
                      <div className={styles.mutedText} style={{ marginTop: 2 }}>{a.condition}</div>
                    </td>
                  )}
                  {colShown('project') && (
                    <td>
                      <div>{a.projectName || '—'}</div>
                      {a.locationName && <div className={styles.mutedText}>{a.locationName}</div>}
                    </td>
                  )}
                  {colShown('custodian') && (
                    <td>
                      {a.activeCustody ? (
                        <div>
                          <div style={{ fontWeight: 600 }}>{a.activeCustody.primaryEmployeeName}</div>
                          {a.activeCustody.secondaryEmployeeName && (
                            <div className={styles.mutedText}>+ {a.activeCustody.secondaryEmployeeName}</div>
                          )}
                        </div>
                      ) : (
                        <span className={styles.mutedText}>—</span>
                      )}
                    </td>
                  )}
                  {colShown('warranty') && (
                    <td>
                      <span className={styles.statusBadge} style={assetBadgeStyle(a.warrantyColorToken)}>
                        {warrantyLabel(a.warrantyStatus, a.daysToWarrantyExpiry, lang)}
                      </span>
                    </td>
                  )}
                  {canViewValue && colShown('value') && (
                    <td>
                      <div>{formatMoney(a.totalCostValue)}</div>
                      <div className={styles.mutedText}>Book: {formatMoney(a.currentBookValue)}</div>
                    </td>
                  )}
                  {colShown('flags') && (
                    <td>
                      <div className={styles.actionsRow}>
                        {a.missingBill && (
                          <span className={styles.statusBadge} style={assetBadgeStyle('red')}>
                            No Bill
                          </span>
                        )}
                        {a.missingOracle && (
                          <span className={styles.statusBadge} style={assetBadgeStyle('amber')}>
                            No Oracle
                          </span>
                        )}
                        {a.missingMandatoryDetails && (
                          <span className={styles.statusBadge} style={assetBadgeStyle('orange')}>
                            Incomplete
                          </span>
                        )}
                      </div>
                    </td>
                  )}
                  <td>
                    <div className={styles.actionsRow}>
                      <Button size="sm" variant="secondary" onClick={() => onNavigate(`/assets/detail/${a.id}`)}>
                        {isAr ? 'تفاصيل' : 'View'}
                      </Button>
                      {canWrite && (
                        <>
                          <Button size="sm" variant="secondary" onClick={() => openEditModal(a)}>
                            {isAr ? 'تعديل' : 'Edit'}
                          </Button>
                          {a.status !== 'Disposed' && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setDisposeTarget(a);
                                setDisposeReason('');
                              }}
                            >
                              {isAr ? 'إتلاف' : 'Dispose'}
                            </Button>
                          )}
                        </>
                      )}
                      {canDelete && (
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={a.hasCustodyHistory || busy}
                          title={a.hasCustodyHistory ? 'Cannot delete assets with custody history; use Dispose instead.' : undefined}
                          onClick={() => void handleDeleteSingle(a)}
                        >
                          {isAr ? 'حذف' : 'Delete'}
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div className={styles.mutedText}>
          {isAr ? `صفحة ${page} من ${totalPages}` : `Page ${page} of ${totalPages} (${total} total)`}
        </div>
        <div className={styles.actionsRow}>
          <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            {isAr ? 'السابق' : 'Previous'}
          </Button>
          <Button size="sm" variant="secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
            {isAr ? 'التالي' : 'Next'}
          </Button>
        </div>
      </div>

      {/* Add / Edit Asset Modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        size="xl"
        title={editingAsset ? `${isAr ? 'تعديل أصل' : 'Edit Asset'} · ${editingAsset.tag}` : isAr ? 'إضافة أصل جديد' : 'Add New Asset'}
      >
        <form onSubmit={handleSaveAsset} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div className={styles.grid3}>
            <TextField
              id="asset-tag"
              label={isAr ? 'رمز الأصل (يُنشأ تلقائياً إذا ترك فارغاً)' : 'Asset Tag (auto if blank)'}
              value={fTag}
              onChange={(e) => setFTag(e.target.value)}
            />
            <SelectField
              id="asset-cat"
              label={isAr ? 'الفئة' : 'Category'}
              value={fCatKey}
              onChange={(e) => {
                const nextKey = e.target.value;
                setFCatKey(nextKey);
                const found = categories.find((c) => c.key === nextKey);
                if (found && !editingAsset) setFClass(found.defaultClass);
              }}
            >
              {categories.map((c) => (
                <option key={c.id} value={c.key}>
                  {c.nameEn}
                </option>
              ))}
            </SelectField>
            <SelectField
              id="asset-class"
              label={isAr ? 'التصنيف' : 'Class'}
              value={fClass}
              onChange={(e) => setFClass(e.target.value)}
            >
              {(config?.customClasses || ['Movable', 'Fixed', 'Non-movable']).map((cl) => (
                <option key={cl} value={cl}>
                  {cl}
                </option>
              ))}
            </SelectField>
          </div>

          <TextField
            id="asset-desc"
            label={isAr ? 'الوصف' : 'Description'}
            value={fDesc}
            onChange={(e) => setFDesc(e.target.value)}
            required
          />

          <div className={styles.grid4 || styles.grid2}>
            <div className={styles.grid2}>
              <TextField id="asset-brand" label="Brand" value={fBrand} onChange={(e) => setFBrand(e.target.value)} />
              <TextField id="asset-model" label="Model" value={fModel} onChange={(e) => setFModel(e.target.value)} />
            </div>
            <div className={styles.grid2}>
              <TextField id="asset-serial" label="Serial Number" value={fSerial} onChange={(e) => setFSerial(e.target.value)} />
              <TextField id="asset-oem" label="OEM Serial Number" value={fOemSerial} onChange={(e) => setFOemSerial(e.target.value)} />
            </div>
          </div>

          <div className={styles.grid3}>
            <TextField id="asset-proc" label="Processor" value={fProc} onChange={(e) => setFProc(e.target.value)} />
            <TextField id="asset-ram" label="RAM" value={fRam} onChange={(e) => setFRam(e.target.value)} />
            <TextField id="asset-stor" label="Storage" value={fStorage} onChange={(e) => setFStorage(e.target.value)} />
            <TextField id="asset-os" label="Operating System" value={fOs} onChange={(e) => setFOs(e.target.value)} />
            {selectedCatObj?.specFields.map((sf) => (
              <TextField
                key={sf.key}
                id={`spec-custom-${sf.key}`}
                label={isAr ? sf.labelAr : sf.labelEn}
                value={fCustomSpecs[sf.key] || ''}
                onChange={(e) => setFCustomSpecs((prev) => ({ ...prev, [sf.key]: e.target.value }))}
              />
            ))}
          </div>

          <div className={styles.grid3}>
            <SelectField id="asset-cond" label="Condition" value={fCondition} onChange={(e) => setFCondition(e.target.value)}>
              {(config?.customConditions || ['Good', 'Fair', 'Poor']).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </SelectField>
            <SelectField id="asset-status" label="Status" value={fStatus} onChange={(e) => setFStatus(e.target.value)}>
              {(config?.customStatuses || ['In store', 'Deployed', 'Under repair', 'Damaged', 'Lost', 'Disposed']).map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </SelectField>
            <div>
              <TextField
                id="asset-vendor"
                label="Vendor"
                value={fVendor}
                onChange={(e) => setFVendor(e.target.value)}
                list="asset-vendors-datalist"
              />
              <datalist id="asset-vendors-datalist">
                {(config?.vendors || []).map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
            </div>
          </div>

          <div className={styles.grid3}>
            <TextField id="asset-pdate" type="date" label="Purchase Date" value={fPurchaseDate} onChange={(e) => setFPurchaseDate(e.target.value)} />
            <TextField id="asset-pval" type="number" step="0.01" label="Purchase Value" value={fPurchaseValue} onChange={(e) => setFPurchaseValue(e.target.value)} />
            <TextField id="asset-inv" label="Invoice / Bill #" value={fInvoice} onChange={(e) => setFInvoice(e.target.value)} />
            <TextField id="asset-oracle" label="Oracle Reference #" value={fOracleRef} onChange={(e) => setFOracleRef(e.target.value)} />
            <TextField id="asset-wstart" type="date" label="Warranty Start" value={fWarrantyStart} onChange={(e) => setFWarrantyStart(e.target.value)} />
            <TextField id="asset-wexp" type="date" label="Warranty Expiry" value={fWarrantyExpiry} onChange={(e) => setFWarrantyExpiry(e.target.value)} />
          </div>

          <div className={styles.grid2}>
            <SelectField
              id="asset-proj"
              label="Project"
              value={fProjectId}
              onChange={(e) => {
                setFProjectId(e.target.value);
                setFLocationId('');
              }}
            >
              <option value="">—</option>
              {workSites.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </SelectField>
            <SelectField id="asset-loc" label="Location / Camp" value={fLocationId} onChange={(e) => setFLocationId(e.target.value)}>
              <option value="">—</option>
              {filteredLocationsForForm.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name} ({loc.type})
                </option>
              ))}
            </SelectField>
          </div>

          <TextAreaField id="asset-notes" label="Notes" value={fNotes} onChange={(e) => setFNotes(e.target.value)} />

          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setFormOpen(false)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : isAr ? 'حفظ الأصل' : 'Save Asset'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Dispose Modal */}
      <Modal
        open={Boolean(disposeTarget)}
        onClose={() => setDisposeTarget(null)}
        title={disposeTarget ? `${isAr ? 'استبعاد / إتلاف أصل' : 'Dispose Asset'} · ${disposeTarget.tag}` : ''}
      >
        <form onSubmit={handleDisposeConfirm} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <p className={styles.mutedText} style={{ margin: 0 }}>
            {isAr
              ? 'الأصول التي لها سجل عهدة لا يمكن حذفها بل تُستبعد مع توثيق السبب.'
              : 'Disposing marks the asset as Disposed while keeping full historical audit and custody records.'}
          </p>
          <TextAreaField
            id="dispose-reason"
            label={isAr ? 'سبب الاستبعاد (إلزامي)' : 'Disposal Reason (required)'}
            value={disposeReason}
            onChange={(e) => setDisposeReason(e.target.value)}
            required
          />
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setDisposeTarget(null)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button type="submit" variant="danger" disabled={busy}>
              {isAr ? 'تأكيد الاستبعاد' : 'Confirm Dispose'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Bulk Status / Dispose Modal */}
      <Modal
        open={Boolean(bulkModalOpen)}
        onClose={() => setBulkModalOpen(null)}
        title={bulkModalOpen === 'status' ? 'Bulk Change Status' : 'Bulk Dispose Assets'}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {bulkModalOpen === 'status' && (
            <SelectField
              id="bulk-status-sel"
              label="Target Status"
              value={bulkStatusTarget}
              onChange={(e) => setBulkStatusTarget(e.target.value)}
            >
              {(config?.customStatuses || ['In store', 'Deployed', 'Under repair', 'Damaged', 'Lost']).map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </SelectField>
          )}
          <TextAreaField
            id="bulk-reason"
            label={bulkModalOpen === 'dispose' ? 'Disposal Reason (required)' : 'Reason / Note'}
            value={bulkReason}
            onChange={(e) => setBulkReason(e.target.value)}
          />
          <div className={styles.formActions}>
            <Button variant="secondary" onClick={() => setBulkModalOpen(null)}>
              Cancel
            </Button>
            <Button
              variant={bulkModalOpen === 'dispose' ? 'danger' : 'primary'}
              disabled={busy}
              onClick={() => void handleBulkExecute(bulkModalOpen === 'dispose' ? 'dispose' : 'status')}
            >
              Apply to {selectedIds.length} Asset(s)
            </Button>
          </div>
        </div>
      </Modal>

      {/* CSV Import Modal */}
      <Modal open={importOpen} onClose={() => setImportOpen(false)} size="xl" title={isAr ? 'استيراد الأصول من CSV' : 'CSV Bulk Asset Import'}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div className={styles.actionsRow}>
            <a href={api.assetImportTemplateUrl()} download="assets-import-template.csv" className={styles.linkBtn}>
              {isAr ? 'تحميل نموذج CSV' : 'Download CSV Template'}
            </a>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void file.text().then((txt) => {
                  setCsvText(txt);
                  setImportPreview(null);
                });
              }}
            />
          </div>
          <TextAreaField
            id="csv-import-text"
            label={isAr ? 'محتوى CSV' : 'Paste CSV Content or Upload File Above'}
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setImportPreview(null);
            }}
          />
          {importPreview && (
            <div>
              {importPreview.globalError && <div className={styles.errorBox}>{importPreview.globalError}</div>}
              <div className={styles.mutedText} style={{ marginBottom: 6 }}>
                Valid: {importPreview.validCount} · Errors: {importPreview.errorCount}
              </div>
              <div className={styles.tableWrap} style={{ maxHeight: 240, overflowY: 'auto' }}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Row #</th>
                      <th>Tag</th>
                      <th>Description</th>
                      <th>Validation Errors</th>
                    </tr>
                  </thead>
                  <tbody>
                    {importPreview.previewRows.map((r) => (
                      <tr key={r.rowNumber}>
                        <td>{r.rowNumber}</td>
                        <td>{String(r.tag || 'Auto')}</td>
                        <td>{String(r.description || '')}</td>
                        <td style={{ color: r.errors.length > 0 ? 'var(--color-danger)' : 'var(--color-success)' }}>
                          {r.errors.length > 0 ? r.errors.join('; ') : 'OK'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <div className={styles.formActions}>
            <Button variant="secondary" onClick={() => setImportOpen(false)}>
              {isAr ? 'إغاء' : 'Cancel'}
            </Button>
            <Button variant="secondary" disabled={busy || !csvText.trim()} onClick={() => void handlePreviewCsv()}>
              {isAr ? 'معاينة وتحقق' : 'Preview & Validate'}
            </Button>
            {importPreview && importPreview.validCount > 0 && (
              <Button disabled={busy} onClick={() => void handleCommitCsv()}>
                {isAr ? 'استيراد الصفوف الصالحة' : `Commit ${importPreview.validCount} Valid Row(s)`}
              </Button>
            )}
          </div>
        </div>
      </Modal>

      <QrLabelPrintModal
        open={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
        items={selectedAssetRows.map((a) => ({
          id: a.id,
          tag: a.tag,
          brand: a.brand,
          model: a.model,
          description: a.description,
          qrToken: a.qrToken,
        }))}
        companyName={company?.name}
        lang={lang}
      />

      <ReportPrintModal
        open={reportPrintOpen}
        onClose={() => setReportPrintOpen(false)}
        title={isAr ? 'قائمة سجل الأصول' : 'Asset Register Printout'}
        filterSummary={`Showing ${items.length} of ${total} asset(s)`}
        companyName={company?.name || 'Workspace'}
        companyLogoUrl={company?.logoUrl || undefined}
        printedBy={user.fullName}
        lang={lang}
      >
        <table className={styles.printDocTable}>
          <thead>
            <tr>
              <th>Tag</th>
              <th>Description</th>
              <th>Category</th>
              <th>Serial #</th>
              <th>Status</th>
              <th>Project</th>
              <th>Custodian</th>
              <th>Warranty</th>
              {canViewValue && <th>Value</th>}
            </tr>
          </thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.id}>
                <td>{a.tag}</td>
                <td>{a.description}</td>
                <td>{a.categoryName}</td>
                <td>{a.serialNumber || a.oemSerialNumber || '—'}</td>
                <td>{a.status}</td>
                <td>{a.projectName}</td>
                <td>{a.activeCustody?.primaryEmployeeName || '—'}</td>
                <td>{formatDateShort(a.warrantyExpiry)}</td>
                {canViewValue && <td>{formatMoney(a.totalCostValue)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </ReportPrintModal>
    </div>
  );
}
