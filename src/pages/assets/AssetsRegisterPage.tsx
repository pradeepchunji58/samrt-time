import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArchiveX,
  ArrowRightLeft,
  Download,
  Eye,
  Pencil,
  Printer,
  QrCode,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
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
import {
  getStoredPageSize,
  Table,
  type Column,
  type ColumnFilterValue,
  type SortDirection,
} from '../../components/ui/Table';
import type { Lang } from '../../i18n/translations';
import type {
  AssetCategoryDTO,
  AssetConfigDTO,
  AssetDTO,
  Company,
  EmployeeDTO,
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
  const [employees, setEmployees] = useState<EmployeeDTO[]>([]);

  const [items, setItems] = useState<AssetDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(() => getStoredPageSize('assets-register', user.userId));
  const [missingBillCount, setMissingBillCount] = useState(0);
  const [missingOracleCount, setMissingOracleCount] = useState(0);
  const [canViewValue, setCanViewValue] = useState(false);

  // Filters
  const [q, setQ] = useState('');
  const [columnFilters, setColumnFilters] = useState<Record<string, ColumnFilterValue>>({});
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [warrantyFilter, setWarrantyFilter] = useState('');
  const [missingBillFilter, setMissingBillFilter] = useState(false);
  const [missingOracleFilter, setMissingOracleFilter] = useState(false);
  const [sortBy, setSortBy] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<SortDirection | null>(null);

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

  // Dispose & Delete Modals
  const [disposeTarget, setDisposeTarget] = useState<AssetDTO | null>(null);
  const [disposeReason, setDisposeReason] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<AssetDTO | null>(null);

  // Inline Transfer / Deploy Modal
  const [transferTarget, setTransferTarget] = useState<AssetDTO | null>(null);
  const [transferMode, setTransferMode] = useState<'person' | 'project'>('person');
  const [trEmployeeId, setTrEmployeeId] = useState('');
  const [trProjectId, setTrProjectId] = useState('');
  const [trLocationId, setTrLocationId] = useState('');
  const [trReason, setTrReason] = useState('');

  // Bulk Action Modal
  const [bulkStatusTarget, setBulkStatusTarget] = useState('Under repair');
  const [bulkReason, setBulkReason] = useState('');
  const [bulkModalOpen, setBulkModalOpen] = useState<'status' | 'dispose' | 'delete' | null>(null);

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
  const canTransfer = user.permissions.includes('*') || user.permissions.includes('assets:transfer');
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
    api
      .employees()
      .then((res) => setEmployees(res.items || []))
      .catch(() => undefined);
  }, [company?.id]);

  const loadAssets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const colTag = columnFilters.tag?.kind === 'text' ? columnFilters.tag.value : undefined;
      const colDescription = columnFilters.description?.kind === 'text' ? columnFilters.description.value : undefined;
      const colSerial = columnFilters.serial?.kind === 'text' ? columnFilters.serial.value : undefined;
      const colCategory = columnFilters.category?.kind === 'select' ? columnFilters.category.value : undefined;
      const colStatus = columnFilters.status?.kind === 'select' ? columnFilters.status.value : undefined;
      const colProject = columnFilters.project?.kind === 'select' ? columnFilters.project.value : undefined;
      const colCustodian = columnFilters.custodian?.kind === 'text' ? columnFilters.custodian.value : undefined;
      const colValue = columnFilters.value?.kind === 'text' ? columnFilters.value.value : undefined;
      const colFlags = columnFilters.flags?.kind === 'text' ? columnFilters.flags.value : undefined;
      const warrantyFrom = columnFilters.warranty?.kind === 'date' ? columnFilters.warranty.from : undefined;
      const warrantyTo = columnFilters.warranty?.kind === 'date' ? columnFilters.warranty.to : undefined;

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
        colTag: colTag || undefined,
        colDescription: colDescription || undefined,
        colSerial: colSerial || undefined,
        colCategory: colCategory || undefined,
        colStatus: colStatus || undefined,
        colProject: colProject || undefined,
        colCustodian: colCustodian || undefined,
        colValue: colValue || undefined,
        colFlags: colFlags || undefined,
        warrantyFrom: warrantyFrom || undefined,
        warrantyTo: warrantyTo || undefined,
        sortBy: sortBy || undefined,
        sortDir: sortDir || undefined,
        page,
        pageSize,
      });
      setItems(res.items);
      setTotal(res.total);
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
    columnFilters,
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
    pageSize,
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
      setDeleteTarget(null);
      setNotice(isAr ? `تم حذف ${a.tag}.` : `Deleted ${a.tag}.`);
      await loadAssets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(false);
    }
  }

  function openTransferModal(a: AssetDTO) {
    const tdcList = employees.filter((e) => (e.employeeType || 'TDC') === 'TDC');
    setTransferTarget(a);
    setTransferMode('person');
    if (a.activeCustody) {
      setTrEmployeeId(
        tdcList.find((e) => e.id !== a.activeCustody?.primaryEmployeeId)?.id ||
          tdcList[0]?.id ||
          '',
      );
      setTrProjectId(workSites.find((w) => w.id !== a.projectId)?.id || a.projectId || '');
    } else {
      setTrEmployeeId(tdcList[0]?.id || '');
      setTrProjectId(a.projectId || workSites[0]?.id || '');
    }
    setTrLocationId(a.locationId || '');
    setTrReason('');
  }

  async function handleTransferSubmit(e: FormEvent) {
    e.preventDefault();
    if (!transferTarget) return;
    setBusy(true);
    setError(null);
    try {
      if (transferTarget.activeCustody) {
        if (transferMode === 'person') {
          const res = await api.transferCustodyPerson(transferTarget.activeCustody.id, {
            primaryEmployeeId: trEmployeeId,
            reason: trReason.trim() || undefined,
          });
          setNotice(
            isAr
              ? `تم نقل العهدة (${res.handoverNumber})`
              : `Transferred ${transferTarget.tag} to new custodian (${res.handoverNumber}).`,
          );
        } else {
          const res = await api.transferCustodyProject(transferTarget.activeCustody.id, {
            projectId: trProjectId,
            locationId: trLocationId || undefined,
            primaryEmployeeId: trEmployeeId || undefined,
            reason: trReason.trim() || undefined,
          });
          setNotice(
            isAr
              ? `تم نقل الأصل لمشروع آخر (${res.handoverNumber})`
              : `Transferred ${transferTarget.tag} to new project (${res.handoverNumber}).`,
          );
        }
      } else {
        const res = await api.deployAssetsHandover({
          assetIds: [transferTarget.id],
          primaryEmployeeId: trEmployeeId,
          projectId: trProjectId,
          locationId: trLocationId || undefined,
          deployDate: new Date().toISOString().slice(0, 10),
          note: trReason.trim() || undefined,
        });
        setNotice(
          isAr
            ? `تم صرف الأصل برقم تسليم ${res.handoverNumber}`
            : `Deployed ${transferTarget.tag} (${res.handoverNumber}).`,
        );
      }
      setTransferTarget(null);
      await loadAssets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transfer failed');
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

  const selectedCatObj = categories.find((c) => c.key === fCatKey);
  const filteredLocationsForFilter = locations.filter((l) => !projectFilter || l.projectId === projectFilter);
  const filteredLocationsForForm = locations.filter((l) => !fProjectId || l.projectId === fProjectId);
  const filteredLocationsForTransfer = locations.filter((l) => !trProjectId || l.projectId === trProjectId);
  const tdcEmployees = useMemo(
    () => employees.filter((e) => (e.employeeType || 'TDC') === 'TDC'),
    [employees],
  );

  const selectedAssetRows = selectedIds.length > 0 ? items.filter((i) => selectedIds.includes(i.id)) : items;
  const colShown = (k: string) => visibleCols.includes(k);

  const columns: Column<AssetDTO>[] = useMemo(() => {
    const cols: Column<AssetDTO>[] = [
      {
        key: 'select',
        sortable: false,
        filterType: 'none',
        width: 36,
        header: (
          <input
            type="checkbox"
            aria-label={isAr ? 'تحديد الكل' : 'Select all rows'}
            checked={items.length > 0 && items.every((i) => selectedIds.includes(i.id))}
            onChange={(e) => setSelectedIds(e.target.checked ? items.map((i) => i.id) : [])}
          />
        ),
        render: (a) => (
          <input
            type="checkbox"
            aria-label={`Select ${a.tag}`}
            checked={selectedIds.includes(a.id)}
            onChange={(e) =>
              setSelectedIds((prev) => (e.target.checked ? [...prev, a.id] : prev.filter((x) => x !== a.id)))
            }
          />
        ),
      },
    ];

    if (colShown('tag')) {
      cols.push({
        key: 'tag',
        header: isAr ? 'الرمز' : 'Tag',
        filterType: 'text',
        sortValue: (a) => a.tag,
        render: (a) => (
          <button
            type="button"
            className={styles.linkBtn}
            onClick={() => onNavigate(`/assets/detail/${a.id}`)}
          >
            {a.tag}
          </button>
        ),
      });
    }

    if (colShown('description')) {
      cols.push({
        key: 'description',
        header: isAr ? 'الوصف / الموديل' : 'Description / Brand',
        filterType: 'text',
        sortValue: (a) => `${a.description} ${a.brand} ${a.model}`,
        render: (a) => (
          <div>
            <div style={{ fontWeight: 600 }}>{a.description}</div>
            <div className={styles.mutedText}>{[a.brand, a.model].filter(Boolean).join(' ') || '—'}</div>
          </div>
        ),
      });
    }

    if (colShown('category')) {
      cols.push({
        key: 'category',
        header: isAr ? 'الفئة / التصنيف' : 'Category / Class',
        filterType: 'select',
        filterValue: (a) => a.categoryKey,
        sortValue: (a) => a.categoryName,
        render: (a) => (
          <div>
            <div>{a.categoryName}</div>
            <div className={styles.mutedText}>{a.assetClass}</div>
          </div>
        ),
      });
    }

    if (colShown('serial')) {
      cols.push({
        key: 'serial',
        header: isAr ? 'الرقم التسلسلي' : 'Serial #',
        filterType: 'text',
        sortValue: (a) => a.serialNumber || a.oemSerialNumber || '',
        render: (a) => a.serialNumber || a.oemSerialNumber || '—',
      });
    }

    if (colShown('status')) {
      cols.push({
        key: 'status',
        header: isAr ? 'الحالة والوضع' : 'Status / Condition',
        filterType: 'select',
        filterValue: (a) => a.status,
        sortValue: (a) => a.status,
        render: (a) => (
          <div>
            <span className={styles.statusBadge} style={assetBadgeStyle(statusColorToken(a.status))}>
              {a.status}
            </span>
            <div className={styles.mutedText} style={{ marginTop: 2 }}>{a.condition}</div>
          </div>
        ),
      });
    }

    if (colShown('project')) {
      cols.push({
        key: 'project',
        header: isAr ? 'المشروع والموقع' : 'Project & Location',
        filterType: 'select',
        filterValue: (a) => a.projectId,
        sortValue: (a) => `${a.projectName || ''} ${a.locationName || ''}`,
        render: (a) => (
          <div>
            <div>{a.projectName || (isAr ? 'بدون مشروع' : 'No project')}</div>
            {a.locationName && <div className={styles.mutedText}>{a.locationName}</div>}
          </div>
        ),
      });
    }

    if (colShown('custodian')) {
      cols.push({
        key: 'custodian',
        header: isAr ? 'المستلم النشط' : 'Custodian',
        filterType: 'text',
        sortValue: (a) => a.activeCustody?.primaryEmployeeName || '',
        render: (a) =>
          a.activeCustody ? (
            <div>
              <div style={{ fontWeight: 600 }}>{a.activeCustody.primaryEmployeeName}</div>
              {a.activeCustody.secondaryEmployeeName && (
                <div className={styles.mutedText}>+ {a.activeCustody.secondaryEmployeeName}</div>
              )}
            </div>
          ) : (
            <span className={styles.mutedText}>—</span>
          ),
      });
    }

    if (colShown('warranty')) {
      cols.push({
        key: 'warranty',
        header: isAr ? 'الضمان' : 'Warranty',
        filterType: 'date',
        sortType: 'date',
        sortValue: (a) => a.warrantyExpiry || '',
        render: (a) => (
          <span className={styles.statusBadge} style={assetBadgeStyle(a.warrantyColorToken)}>
            {warrantyLabel(a.warrantyStatus, a.daysToWarrantyExpiry, lang)}
          </span>
        ),
      });
    }

    if (canViewValue && colShown('value')) {
      cols.push({
        key: 'value',
        header: isAr ? 'القيمة / الدفترية' : 'Cost / Book',
        numeric: true,
        sortType: 'number',
        filterType: 'text',
        sortValue: (a) => a.totalCostValue ?? a.currentBookValue ?? 0,
        render: (a) => (
          <div>
            <div>{formatMoney(a.totalCostValue)}</div>
            <div className={styles.mutedText}>Book: {formatMoney(a.currentBookValue)}</div>
          </div>
        ),
      });
    }

    if (colShown('flags')) {
      cols.push({
        key: 'flags',
        header: isAr ? 'التنبيهات' : 'Flags',
        filterType: 'text',
        render: (a) => (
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
        ),
      });
    }

    cols.push({
      key: 'actions',
      header: isAr ? 'إجراءات' : 'Actions',
      sortable: false,
      filterType: 'none',
      render: (a) => (
        <div className={styles.iconActionGroup}>
          <button
            type="button"
            className={styles.iconActionBtn}
            title={isAr ? 'عرض' : 'View'}
            aria-label={isAr ? `عرض ${a.tag}` : `View ${a.tag}`}
            onClick={() => onNavigate(`/assets/detail/${a.id}`)}
          >
            <Eye size={15} aria-hidden="true" />
          </button>
          {canWrite && (
            <button
              type="button"
              className={styles.iconActionBtn}
              title={isAr ? 'تعديل' : 'Edit'}
              aria-label={isAr ? `تعديل ${a.tag}` : `Edit ${a.tag}`}
              onClick={() => openEditModal(a)}
            >
              <Pencil size={15} aria-hidden="true" />
            </button>
          )}
          {canTransfer && (
            <button
              type="button"
              className={styles.iconActionBtn}
              disabled={a.status === 'Disposed' || busy}
              title={
                a.status === 'Disposed'
                  ? isAr ? 'الأصل مستبعد' : 'Disposed assets cannot be transferred'
                  : a.activeCustody
                    ? isAr ? 'نقل العهدة' : 'Transfer'
                    : isAr ? 'صرف / نقل' : 'Transfer / Deploy'
              }
              aria-label={isAr ? `نقل ${a.tag}` : `Transfer ${a.tag}`}
              onClick={() => openTransferModal(a)}
            >
              <ArrowRightLeft size={15} aria-hidden="true" />
            </button>
          )}
          {canWrite && a.status !== 'Disposed' && (
            <button
              type="button"
              className={styles.iconActionBtn}
              title={isAr ? 'استبعاد / إتلاف' : 'Dispose'}
              aria-label={isAr ? `استبعاد ${a.tag}` : `Dispose ${a.tag}`}
              onClick={() => {
                setDisposeTarget(a);
                setDisposeReason('');
              }}
            >
              <ArchiveX size={15} aria-hidden="true" />
            </button>
          )}
          {canDelete && (
            <button
              type="button"
              className={`${styles.iconActionBtn} ${styles.iconActionBtnDanger}`}
              disabled={a.hasCustodyHistory || busy}
              title={
                a.hasCustodyHistory
                  ? isAr
                    ? 'لا يمكن حذف أصل له سجل عهدة؛ استخدم الاستبعاد'
                    : 'Cannot delete assets with custody history; use Dispose instead'
                  : isAr
                    ? 'حذف'
                    : 'Delete'
              }
              aria-label={isAr ? `حذف ${a.tag}` : `Delete ${a.tag}`}
              onClick={() => setDeleteTarget(a)}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      ),
    });

    return cols;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, selectedIds, visibleCols, canViewValue, canWrite, canTransfer, canDelete, busy, isAr, lang]);

  const selectOptionsByCol = useMemo(
    () => ({
      category: categories.map((c) => ({ value: c.key, label: isAr ? c.nameAr : c.nameEn })),
      status: (config?.customStatuses || ['In store', 'Deployed', 'Under repair', 'Damaged', 'Lost', 'Disposed']).map(
        (s) => ({ value: s, label: s }),
      ),
      project: workSites.map((ws) => ({ value: ws.id, label: ws.name })),
    }),
    [categories, config?.customStatuses, workSites, isAr],
  );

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

      {/* Quick Scope Filters (Project, Class, Location, Warranty Tier) */}
      <div className={styles.filterBar}>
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
              <Button size="sm" variant="danger" disabled={busy} onClick={() => setBulkModalOpen('delete')}>
                {isAr ? 'حذف المحدد' : 'Bulk Delete'}
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => setSelectedIds([])}>
              {isAr ? 'إلغاء التحديد' : 'Clear'}
            </Button>
          </div>
        </div>
      )}

      <Table
        tableId="assets-register"
        userId={user.userId}
        columns={columns}
        rows={items}
        rowKey={(a) => a.id}
        loading={loading}
        loadingText={isAr ? 'جارٍ التحميل...' : 'Loading assets...'}
        emptyText={isAr ? 'لا توجد أصول مطابقة.' : 'No assets found matching these filters.'}
        searchPlaceholder={isAr ? 'بحث شامل (الرمز، الوصف، التسلسلي، المستلم، المشروع...)' : 'Search tag, description, brand, serial, invoice, custodian...'}
        serverMode={{
          total,
          page,
          pageSize,
          sortBy,
          sortDir,
          search: q,
          columnFilters,
          selectOptionsByCol,
          onStateChange: (next) => {
            setPage(next.page);
            setPageSize(next.pageSize);
            setSortBy(next.sortBy);
            setSortDir(next.sortDir);
            setQ(next.search);
            setColumnFilters(next.columnFilters);
          },
        }}
      />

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
              <option value="">{isAr ? 'بدون مشروع' : 'No project'}</option>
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

      {/* Delete Single Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={deleteTarget ? `${isAr ? 'تأكيد حذف أصل' : 'Confirm Delete Asset'} · ${deleteTarget.tag}` : ''}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <p style={{ margin: 0, fontSize: 13 }}>
            {deleteTarget
              ? isAr
                ? `هل أنت متأكد من حذف الأصل "${deleteTarget.tag} (${deleteTarget.description})"؟ لا يمكن التراجع عن هذا الإجراء.`
                : `Are you sure you want to permanently delete "${deleteTarget.tag} (${deleteTarget.description})"? This action cannot be undone.`
              : ''}
          </p>
          <div className={styles.formActions}>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button
              variant="danger"
              disabled={busy || !deleteTarget}
              onClick={() => deleteTarget && void handleDeleteSingle(deleteTarget)}
            >
              {busy ? (isAr ? 'جارٍ الحذف...' : 'Deleting...') : isAr ? 'تأكيد الحذف' : 'Confirm Delete'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Transfer / Deploy Modal */}
      <Modal
        open={Boolean(transferTarget)}
        onClose={() => setTransferTarget(null)}
        title={
          transferTarget
            ? transferTarget.activeCustody
              ? `${isAr ? 'نقل العهدة' : 'Transfer Asset'} · ${transferTarget.tag}`
              : `${isAr ? 'صرف ونقل أصل' : 'Deploy / Transfer Asset'} · ${transferTarget.tag}`
            : ''
        }
      >
        <form onSubmit={handleTransferSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {transferTarget?.activeCustody && (
            <SelectField
              id="tr-mode"
              label={isAr ? 'نوع النقل' : 'Transfer Type'}
              value={transferMode}
              onChange={(e) => setTransferMode(e.target.value as 'person' | 'project')}
            >
              <option value="person">{isAr ? 'نقل إلى موظف آخر' : 'Transfer to Another Custodian'}</option>
              <option value="project">{isAr ? 'نقل إلى مشروع آخر' : 'Transfer to Another Project'}</option>
            </SelectField>
          )}
          {(!transferTarget?.activeCustody || transferMode === 'project') && (
            <>
              <SelectField
                id="tr-proj"
                label={isAr ? 'المشروع الوجهة (اختياري)' : 'Project (optional)'}
                value={trProjectId}
                onChange={(e) => {
                  setTrProjectId(e.target.value);
                  setTrLocationId('');
                }}
              >
                <option value="">{isAr ? 'بدون مشروع' : 'No project'}</option>
                {workSites.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name}
                  </option>
                ))}
              </SelectField>
              <SelectField
                id="tr-loc"
                label={isAr ? 'الموقع / المخيم' : 'Location / Camp'}
                value={trLocationId}
                onChange={(e) => setTrLocationId(e.target.value)}
              >
                <option value="">—</option>
                {filteredLocationsForTransfer.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} ({l.type})
                  </option>
                ))}
              </SelectField>
            </>
          )}
          <SelectField
            id="tr-emp"
            label={
              transferTarget?.activeCustody && transferMode === 'project'
                ? isAr ? 'المستلم الجديد (اختياري)' : 'New Custodian (leave unchanged if same)'
                : isAr ? 'الموظف المستلم (TDC)' : 'Primary Custodian (TDC Employee)'
            }
            value={trEmployeeId}
            onChange={(e) => setTrEmployeeId(e.target.value)}
            required={!transferTarget?.activeCustody || transferMode === 'person'}
          >
            {transferTarget?.activeCustody && transferMode === 'project' && (
              <option value="">Keep current custodian ({transferTarget.activeCustody.primaryEmployeeName})</option>
            )}
            {tdcEmployees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.fullName} ({emp.employeeCode || emp.department})
              </option>
            ))}
          </SelectField>
          <TextAreaField
            id="tr-reason"
            label={isAr ? 'السبب / الملاحظة' : 'Reason / Note'}
            value={trReason}
            onChange={(e) => setTrReason(e.target.value)}
          />
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setTransferTarget(null)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? (isAr ? 'جارٍ التنفيذ...' : 'Processing...') : isAr ? 'تأكيد النقل' : 'Confirm Transfer'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Bulk Status / Dispose / Delete Modal */}
      <Modal
        open={Boolean(bulkModalOpen)}
        onClose={() => setBulkModalOpen(null)}
        title={
          bulkModalOpen === 'status'
            ? 'Bulk Change Status'
            : bulkModalOpen === 'delete'
              ? 'Confirm Bulk Delete Assets'
              : 'Bulk Dispose Assets'
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {bulkModalOpen === 'delete' ? (
            <p style={{ margin: 0, fontSize: 13 }}>
              {isAr
                ? `هل أنت متأكد من حذف ${selectedIds.length} أصل محدد؟ لا يمكن التراجع عن هذا الإجراء.`
                : `Are you sure you want to permanently delete ${selectedIds.length} selected asset(s)? Assets with custody history will be blocked.`}
            </p>
          ) : (
            <>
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
            </>
          )}
          <div className={styles.formActions}>
            <Button variant="secondary" onClick={() => setBulkModalOpen(null)}>
              Cancel
            </Button>
            <Button
              variant={bulkModalOpen === 'dispose' || bulkModalOpen === 'delete' ? 'danger' : 'primary'}
              disabled={busy}
              onClick={() => void handleBulkExecute(bulkModalOpen || 'status')}
            >
              {bulkModalOpen === 'delete'
                ? `Delete ${selectedIds.length} Asset(s)`
                : `Apply to ${selectedIds.length} Asset(s)`}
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
