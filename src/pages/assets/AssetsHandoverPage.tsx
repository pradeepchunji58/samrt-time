import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowRightLeft, Building2, FileText, Printer, RefreshCw, RotateCcw, Upload } from 'lucide-react';
import { api, fileToBase64, type ApiError } from '../../api/client';
import { PdfViewerModal } from '../../components/PdfViewerModal';
import { HandoverFormPrintModal } from '../../components/assets/HandoverFormPrintModal';
import { assetBadgeStyle, formatDateShort, formatMoney } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { Table, type Column } from '../../components/ui/Table';
import { Tabs } from '../../components/ui/Tabs';
import type { Lang } from '../../i18n/translations';
import type {
  AssetConfigDTO,
  AssetCustodyDTO,
  AssetDTO,
  Company,
  ContractorDTO,
  EmployeeDTO,
  EmployeeHandoverFormDTO,
  Principal,
  ProjectLocationDTO,
  WorkSite,
} from '../../types/api';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
  employees: EmployeeDTO[];
}

export function AssetsHandoverPage({ lang, user, company, workSites, employees }: Props) {
  const isAr = lang === 'ar';
  const [tab, setTab] = useState<'active' | 'history'>('active');
  const [projectFilter, setProjectFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [items, setItems] = useState<AssetCustodyDTO[]>([]);
  const [employeeForms, setEmployeeForms] = useState<EmployeeHandoverFormDTO[]>([]);
  const [storeAssets, setStoreAssets] = useState<AssetDTO[]>([]);
  const [template, setTemplate] = useState<AssetConfigDTO['handoverTemplate'] | null>(null);
  const [locations, setLocations] = useState<ProjectLocationDTO[]>([]);
  const [contractors, setContractors] = useState<ContractorDTO[]>([]);
  const [canViewValue, setCanViewValue] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Deploy Modal
  const [deployOpen, setDeployOpen] = useState(false);
  const [dProjectId, setDProjectId] = useState('');
  const [dLocationId, setDLocationId] = useState('');
  const [dAssetIds, setDAssetIds] = useState<string[]>([]);
  const [dPrimaryEmpId, setDPrimaryEmpId] = useState('');
  const [dSecondaryEmpId, setDSecondaryEmpId] = useState('');
  const [dSecondaryContractorId, setDSecondaryContractorId] = useState('');
  const [dDeployDate, setDDeployDate] = useState(new Date().toISOString().slice(0, 10));
  const [dAccessories, setDAccessories] = useState('');
  const [dNote, setDNote] = useState('');
  const [dRemarks, setDRemarks] = useState('');
  const [incompletePrompt, setIncompletePrompt] = useState<{
    message: string;
    assets: Array<{ id: string; tag: string; missingFields: string[] }>;
  } | null>(null);
  const [overrideReason, setOverrideReason] = useState('');

  // Person Transfer Modal
  const [tpTarget, setTpTarget] = useState<AssetCustodyDTO | null>(null);
  const [tpPrimaryEmpId, setTpPrimaryEmpId] = useState('');
  const [tpSecondaryEmpId, setTpSecondaryEmpId] = useState('');
  const [tpReason, setTpReason] = useState('');

  // Project Transfer Modal
  const [pjTarget, setPjTarget] = useState<AssetCustodyDTO | null>(null);
  const [pjProjectId, setPjProjectId] = useState('');
  const [pjLocationId, setPjLocationId] = useState('');
  const [pjPrimaryEmpId, setPjPrimaryEmpId] = useState('');
  const [pjReason, setPjReason] = useState('');

  // Return Modal
  const [retTarget, setRetTarget] = useState<AssetCustodyDTO | null>(null);
  const [retStatus, setRetStatus] = useState('In store');
  const [retCondition, setRetCondition] = useState('Good');
  const [retNote, setRetNote] = useState('');

  // Print Form & PDF Viewer Modal
  const [printCustodies, setPrintCustodies] = useState<AssetCustodyDTO[]>([]);
  const [pdfModal, setPdfModal] = useState<{ title: string; path: string; filename: string } | null>(null);

  const canTransfer = user.permissions.includes('*') || user.permissions.includes('assets:transfer');
  const canApproveIncomplete = user.permissions.includes('*') || user.permissions.includes('assets:approve_transfer');

  const tdcEmployees = useMemo(
    () => employees.filter((e) => (e.employeeType || 'TDC') === 'TDC'),
    [employees],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [hoRes, cfgRes] = await Promise.all([
        api.listHandoverCustodies({
          tab,
          projectId: projectFilter || undefined,
          locationId: locationFilter || undefined,
        }),
        api.getAssetsConfig().catch(() => null),
      ]);
      setItems(hoRes.items);
      setEmployeeForms(hoRes.employeeForms || []);
      setStoreAssets(hoRes.storeAssets);
      setTemplate(hoRes.handoverTemplate);
      setCanViewValue(hoRes.canViewValue);
      if (cfgRes) {
        setLocations(cfgRes.locations);
        setContractors(cfgRes.contractors);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load handover data');
    } finally {
      setLoading(false);
    }
  }, [tab, projectFilter, locationFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData, company?.id]);

  function openDeployModal() {
    setDProjectId(projectFilter || workSites[0]?.id || '');
    setDLocationId('');
    setDAssetIds([]);
    setDPrimaryEmpId(tdcEmployees[0]?.id || '');
    setDSecondaryEmpId('');
    setDSecondaryContractorId('');
    setDDeployDate(new Date().toISOString().slice(0, 10));
    setDAccessories('');
    setDNote('');
    setDRemarks('');
    setIncompletePrompt(null);
    setOverrideReason('');
    setDeployOpen(true);
  }

  async function submitDeploy(withOverride: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await api.deployAssetsHandover({
        assetIds: dAssetIds,
        primaryEmployeeId: dPrimaryEmpId,
        secondaryEmployeeId: dSecondaryEmpId || undefined,
        secondaryContractorId: dSecondaryContractorId || undefined,
        projectId: dProjectId,
        locationId: dLocationId || undefined,
        deployDate: dDeployDate,
        accessories: dAccessories.trim() || undefined,
        note: dNote.trim() || undefined,
        remarks: dRemarks.trim() || undefined,
        overrideIncomplete: withOverride || undefined,
        overrideReason: withOverride ? overrideReason.trim() : undefined,
      });
      setDeployOpen(false);
      setIncompletePrompt(null);
      setNotice(
        isAr
          ? `تم صرف ${res.custodies.length} أصل برقم تسليم ${res.handoverNumber}`
          : `Deployed ${res.custodies.length} asset(s) under ${res.handoverNumber}`,
      );
      setPdfModal({
        title: `${isAr ? 'نموذج تسليم العهدة' : 'Employee Custody Form'} · ${res.handoverNumber}`,
        path: api.employeeHandoverPdfPath({ employeeId: dPrimaryEmpId, save: true }),
        filename: `${res.handoverNumber}.pdf`,
      });
      await loadData();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.code === 'INCOMPLETE_ASSET_DETAILS' && apiErr.incompleteAssets) {
        setIncompletePrompt({
          message: apiErr.message,
          assets: apiErr.incompleteAssets,
        });
      } else {
        setError(apiErr.message || 'Deployment failed');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handlePersonTransfer(e: FormEvent) {
    e.preventDefault();
    if (!tpTarget) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.transferCustodyPerson(tpTarget.id, {
        primaryEmployeeId: tpPrimaryEmpId,
        secondaryEmployeeId: tpSecondaryEmpId || undefined,
        reason: tpReason.trim() || undefined,
      });
      setTpTarget(null);
      setNotice(isAr ? `تم نقل العهدة إلى موظف جديد (${res.handoverNumber})` : `Transferred to new custodian (${res.handoverNumber}).`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Person transfer failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleProjectTransfer(e: FormEvent) {
    e.preventDefault();
    if (!pjTarget) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.transferCustodyProject(pjTarget.id, {
        projectId: pjProjectId,
        locationId: pjLocationId || undefined,
        primaryEmployeeId: pjPrimaryEmpId || undefined,
        reason: pjReason.trim() || undefined,
      });
      setPjTarget(null);
      setNotice(isAr ? `تم نقل العهدة لمشروع جديد (${res.handoverNumber})` : `Transferred to new project (${res.handoverNumber}).`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Project transfer failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleReturnAsset(e: FormEvent) {
    e.preventDefault();
    if (!retTarget) return;
    setBusy(true);
    setError(null);
    try {
      await api.returnCustodyAsset(retTarget.id, {
        targetStatus: retStatus,
        returnCondition: retCondition,
        returnNote: retNote.trim() || undefined,
      });
      setRetTarget(null);
      setNotice(isAr ? 'تم إرجاع الأصل إلى المخزن.' : `Asset ${retTarget.assetTag} returned (${retStatus}).`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Return failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleSignedCopyUpload(custody: AssetCustodyDTO, file: File) {
    if (file.size > 2 * 1024 * 1024) {
      setError('Signed copy file exceeds 2 MB limit.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const dataBase64 = await fileToBase64(file);
      await api.uploadHandoverSignedCopy(custody.id, {
        originalName: file.name,
        mimeType: file.type || 'application/pdf',
        dataBase64,
      });
      setNotice(isAr ? `تم رفع النسخة الموقعة لـ ${custody.handoverNumber}` : `Uploaded signed copy for ${custody.handoverNumber}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
    }
  }

  function openPrintGroup(row: AssetCustodyDTO) {
    const grouped = items.filter((i) => i.primaryEmployeeId === row.primaryEmployeeId && i.status === 'active');
    setPrintCustodies(grouped.length > 0 ? grouped : [row]);
  }

  function openEmployeePdf(form: EmployeeHandoverFormDTO, save = false) {
    setPdfModal({
      title: `${isAr ? 'محضر عهدة الموظف' : 'Custody Form'} · ${form.formNumber} (${form.primaryEmployeeName})`,
      path: api.employeeHandoverPdfPath({ employeeId: form.primaryEmployeeId, save }),
      filename: `${form.formNumber}.pdf`,
    });
  }

  const filterLocs = locations.filter((l) => !projectFilter || l.projectId === projectFilter);
  const deployLocs = locations.filter((l) => !dProjectId || l.projectId === dProjectId);
  const projTransferLocs = locations.filter((l) => !pjProjectId || l.projectId === pjProjectId);

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>{isAr ? 'الصرف والتسليم ونقل العهدة' : 'Deploy & Handover'}</div>
          <div className={styles.pageSubtitle}>
            {isAr
              ? 'صرف الأصول للموظفين النظاميين (TDC) مع خيار المستلم الفرعي ونماذج التسليم المطبوعة'
              : 'Multi-asset deployment, dual custodian tracking (Primary TDC + optional Secondary), transfers, and printable handover forms'}
          </div>
        </div>
        <div className={styles.actionsRow}>
          <Tabs
            value={tab}
            onChange={(v) => setTab(v as typeof tab)}
            options={[
              { value: 'active', label: isAr ? 'العهدة النشطة' : 'Active Custodies' },
              { value: 'history', label: isAr ? 'سجل الإرجاع والنقل' : 'Historical Returns' },
            ]}
          />
          <Button size="sm" variant="secondary" onClick={() => void loadData()}>
            <RefreshCw size={14} /> {isAr ? 'تحديث' : 'Refresh'}
          </Button>
          {canTransfer && (
            <Button size="sm" onClick={openDeployModal}>
              + {isAr ? 'صرف وتسليم جديد' : 'New Handover (Deploy)'}
            </Button>
          )}
        </div>
      </div>

      <div className={styles.filterBar}>
        <div style={{ minWidth: 220 }}>
          <SelectField
            id="ho-proj"
            label={isAr ? 'تصفية حسب المشروع' : 'Project Filter'}
            value={projectFilter}
            onChange={(e) => {
              setProjectFilter(e.target.value);
              setLocationFilter('');
            }}
          >
            <option value="">{isAr ? 'كل المشاريع' : 'All Projects'}</option>
            {workSites.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
          </SelectField>
        </div>
        <div style={{ minWidth: 220 }}>
          <SelectField
            id="ho-loc"
            label={isAr ? 'الموقع / المخيم' : 'Location Filter'}
            value={locationFilter}
            onChange={(e) => setLocationFilter(e.target.value)}
          >
            <option value="">{isAr ? 'كل المواقع' : 'All Locations'}</option>
            {filterLocs.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </SelectField>
        </div>
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}
      {notice && <div className={styles.successBox}>{notice}</div>}

      {tab === 'active' && employeeForms.length > 0 && (
        <Card
          title={
            isAr
              ? `نماذج العهدة حسب الموظف (${employeeForms.length})`
              : `Employee Custody Forms — One Form Per Employee (${employeeForms.length})`
          }
        >
          <Table
            tableId="assets-handover-forms"
            userId={user.userId}
            columns={(() => {
              const cols: Column<EmployeeHandoverFormDTO>[] = [
                {
                  key: 'formNumber',
                  header: isAr ? 'رقم النموذج والمراجعة' : 'Form # / Rev',
                  filterType: 'text',
                  sortValue: (ef) => `${ef.formNumber} ${ef.revisionNumber}`,
                  render: (ef) => (
                    <div>
                      <strong>{ef.formNumber}</strong>
                      <div className={styles.mutedText}>Rev {ef.revisionNumber}</div>
                    </div>
                  ),
                },
                {
                  key: 'primaryEmployeeName',
                  header: isAr ? 'الموظف المستلم' : 'Primary Custodian (TDC)',
                  filterType: 'text',
                  sortValue: (ef) => ef.primaryEmployeeName,
                  render: (ef) => (
                    <div>
                      <div style={{ fontWeight: 600 }}>{ef.primaryEmployeeName}</div>
                      <div className={styles.mutedText}>
                        {ef.primaryEmployeeCode || '—'}
                        {ef.primaryEmployeeDepartment ? ` · ${ef.primaryEmployeeDepartment}` : ''}
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'projectName',
                  header: isAr ? 'المشروع' : 'Project',
                  filterType: 'select',
                  filterValue: (ef) => ef.projectName,
                  sortValue: (ef) => ef.projectName,
                  render: (ef) => (
                    <div>
                      <div>{ef.projectName}</div>
                      {ef.locationName && <div className={styles.mutedText}>{ef.locationName}</div>}
                    </div>
                  ),
                },
                {
                  key: 'assetCount',
                  header: isAr ? 'عدد الأصول' : 'Assets Held',
                  numeric: true,
                  sortType: 'number',
                  sortValue: (ef) => ef.assetCount,
                  render: (ef) => <strong>{ef.assetCount}</strong>,
                },
              ];
              if (canViewValue) {
                cols.push({
                  key: 'totalValue',
                  header: isAr ? 'القيمة الإجمالية' : 'Total Value',
                  numeric: true,
                  sortType: 'number',
                  sortValue: (ef) => ef.totalValue ?? 0,
                  render: (ef) => formatMoney(ef.totalValue),
                });
              }
              cols.push(
                {
                  key: 'issueDate',
                  header: isAr ? 'تاريخ الإصدار' : 'Last Updated',
                  filterType: 'date',
                  sortType: 'date',
                  sortValue: (ef) => ef.issueDate,
                  render: (ef) => formatDateShort(ef.issueDate),
                },
                {
                  key: 'actions',
                  header: isAr ? 'إجراءات' : 'Actions',
                  sortable: false,
                  filterType: 'none',
                  render: (ef) => (
                    <div className={styles.iconActionGroup}>
                      <button
                        type="button"
                        className={styles.iconActionBtn}
                        title={isAr ? 'عرض / إصدار PDF' : 'View / Issue PDF'}
                        aria-label={isAr ? `عرض PDF ${ef.formNumber}` : `View PDF ${ef.formNumber}`}
                        onClick={() => openEmployeePdf(ef, true)}
                      >
                        <FileText size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={styles.iconActionBtn}
                        title={isAr ? 'معاينة الطباعة A4' : 'Print A4'}
                        aria-label={isAr ? `طباعة ${ef.formNumber}` : `Print ${ef.formNumber}`}
                        onClick={() => setPrintCustodies(ef.custodies)}
                      >
                        <Printer size={15} aria-hidden="true" />
                      </button>
                    </div>
                  ),
                },
              );
              return cols;
            })()}
            rows={employeeForms}
            rowKey={(ef) => ef.primaryEmployeeId}
            emptyText={isAr ? 'لا توجد نماذج عهدة.' : 'No employee custody forms.'}
          />
        </Card>
      )}

      <Table
        tableId="assets-handover-items"
        userId={user.userId}
        columns={[
          {
            key: 'handoverNumber',
            header: isAr ? 'رقم التسليم' : 'Handover #',
            filterType: 'select',
            filterValue: (c) => c.status,
            sortValue: (c) => c.handoverNumber,
            render: (c) => (
              <div>
                <strong>{c.handoverNumber}</strong>
                <div className={styles.mutedText}>{c.status}</div>
              </div>
            ),
          },
          {
            key: 'assetTag',
            header: isAr ? 'الأصل' : 'Asset',
            filterType: 'text',
            sortValue: (c) => `${c.assetTag} ${c.assetDescription || ''}`,
            render: (c) => (
              <div>
                <div style={{ fontWeight: 600 }}>{c.assetTag}</div>
                <div className={styles.mutedText}>{c.assetDescription || '—'}</div>
              </div>
            ),
          },
          {
            key: 'primaryEmployeeName',
            header: isAr ? 'المستلم الأساسي (TDC)' : 'Primary Custodian',
            filterType: 'text',
            sortValue: (c) => c.primaryEmployeeName,
            render: (c) => (
              <div>
                <div style={{ fontWeight: 600 }}>{c.primaryEmployeeName}</div>
                <div className={styles.mutedText}>{c.primaryEmployeeCode || '—'}</div>
              </div>
            ),
          },
          {
            key: 'secondaryEmployeeName',
            header: isAr ? 'المستلم الفرعي' : 'Secondary',
            filterType: 'text',
            sortValue: (c) => c.secondaryEmployeeName || '',
            render: (c) =>
              c.secondaryEmployeeName ? (
                <div>
                  <div>{c.secondaryEmployeeName}</div>
                  <div className={styles.mutedText}>
                    {c.secondaryEmployeeType} {c.secondaryContractorName ? `· ${c.secondaryContractorName}` : ''}
                  </div>
                </div>
              ) : (
                '—'
              ),
          },
          {
            key: 'projectName',
            header: isAr ? 'المشروع والموقع' : 'Project / Location',
            filterType: 'select',
            filterValue: (c) => c.projectName,
            sortValue: (c) => `${c.projectName} ${c.locationName || ''}`,
            render: (c) => (
              <div>
                <div>{c.projectName}</div>
                {c.locationName && <div className={styles.mutedText}>{c.locationName}</div>}
              </div>
            ),
          },
          {
            key: 'deployDate',
            header: isAr ? 'تاريخ الصرف' : 'Deploy Date',
            filterType: 'date',
            sortType: 'date',
            sortValue: (c) => c.deployDate,
            render: (c) => (
              <div>
                <div>{formatDateShort(c.deployDate)}</div>
                {c.returnedAtUtc && <div className={styles.mutedText}>Ret: {formatDateShort(c.returnedAtUtc)}</div>}
              </div>
            ),
          },
          {
            key: 'signedCopy',
            header: isAr ? 'النسخة الموقعة' : 'Signed Copy',
            filterType: 'select',
            filterValue: (c) => (c.signedCopyDocId ? 'Signed' : 'Pending Upload'),
            sortValue: (c) => (c.signedCopyDocId ? c.signedCopyName || 'Signed' : ''),
            render: (c) =>
              c.signedCopyDocId ? (
                <span className={styles.statusBadge} style={assetBadgeStyle('emerald')}>
                  {c.signedCopyName || 'Signed'}
                </span>
              ) : (
                <label style={{ cursor: 'pointer', fontSize: 12, color: 'var(--color-primary)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Upload size={13} /> {isAr ? 'رفع نسخة' : 'Upload'}
                  <input
                    type="file"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleSignedCopyUpload(c, f);
                    }}
                  />
                </label>
              ),
          },
          {
            key: 'actions',
            header: isAr ? 'إجراءات' : 'Actions',
            sortable: false,
            filterType: 'none',
            render: (c) => (
              <div className={styles.iconActionGroup}>
                <button
                  type="button"
                  className={styles.iconActionBtn}
                  title={isAr ? 'طباعة' : 'Print'}
                  aria-label={isAr ? `طباعة ${c.handoverNumber}` : `Print ${c.handoverNumber}`}
                  onClick={() => openPrintGroup(c)}
                >
                  <Printer size={15} aria-hidden="true" />
                </button>
                {canTransfer && c.status === 'active' && (
                  <>
                    <button
                      type="button"
                      className={styles.iconActionBtn}
                      title={isAr ? 'نقل لموظف' : 'Transfer to Person'}
                      aria-label={isAr ? `نقل ${c.assetTag} لموظف` : `Transfer ${c.assetTag} to person`}
                      onClick={() => {
                        setTpTarget(c);
                        setTpPrimaryEmpId(tdcEmployees.find((e) => e.id !== c.primaryEmployeeId)?.id || c.primaryEmployeeId);
                        setTpSecondaryEmpId('');
                        setTpReason('');
                      }}
                    >
                      <ArrowRightLeft size={15} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={styles.iconActionBtn}
                      title={isAr ? 'نقل لمشروع' : 'Transfer to Project'}
                      aria-label={isAr ? `نقل ${c.assetTag} لمشروع` : `Transfer ${c.assetTag} to project`}
                      onClick={() => {
                        setPjTarget(c);
                        setPjProjectId(workSites.find((w) => w.id !== c.projectId)?.id || c.projectId);
                        setPjLocationId('');
                        setPjPrimaryEmpId('');
                        setPjReason('');
                      }}
                    >
                      <Building2 size={15} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={`${styles.iconActionBtn} ${styles.iconActionBtnDanger}`}
                      title={isAr ? 'إرجاع إلى المخزن' : 'Return to Store'}
                      aria-label={isAr ? `إرجاع ${c.assetTag}` : `Return ${c.assetTag}`}
                      onClick={() => {
                        setRetTarget(c);
                        setRetStatus('In store');
                        setRetCondition(c.assetCondition || 'Good');
                        setRetNote('');
                      }}
                    >
                      <RotateCcw size={15} aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            ),
          },
        ]}
        rows={items}
        rowKey={(c) => c.id}
        loading={loading}
        loadingText={isAr ? 'جارٍ التحميل...' : 'Loading handovers...'}
        emptyText={isAr ? 'لا توجد سجلات عهدة.' : 'No custody records found.'}
        searchPlaceholder={isAr ? 'بحث برقم التسليم أو الأصل أو المستلم...' : 'Search handover #, asset, custodian, project...'}
      />

      {/* Deploy Handover Modal */}
      <Modal
        open={deployOpen}
        onClose={() => setDeployOpen(false)}
        size="xl"
        title={isAr ? 'صرف أصول وإصدار نموذج تسليم' : 'Deploy Assets & Issue Handover Form'}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div className={styles.grid2}>
            <SelectField
              id="dep-proj"
              label={isAr ? 'المشروع المستلم' : 'Project'}
              value={dProjectId}
              onChange={(e) => {
                setDProjectId(e.target.value);
                setDLocationId('');
              }}
            >
              {workSites.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </SelectField>
            <SelectField id="dep-loc" label={isAr ? 'الموقع / المخيم' : 'Location / Camp'} value={dLocationId} onChange={(e) => setDLocationId(e.target.value)}>
              <option value="">—</option>
              {deployLocs.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.type})
                </option>
              ))}
            </SelectField>
          </div>

          <div className={styles.grid3}>
            <SelectField
              id="dep-primary"
              label={isAr ? 'المستلم الأساسي (موظف TDC فقط)' : 'Primary Custodian (TDC Employee Only)'}
              value={dPrimaryEmpId}
              onChange={(e) => setDPrimaryEmpId(e.target.value)}
            >
              {tdcEmployees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.fullName} ({emp.employeeCode || emp.department})
                </option>
              ))}
            </SelectField>
            <SelectField
              id="dep-secondary"
              label={isAr ? 'مستلم فرعي اختياري (موظف أو مقاول)' : 'Optional Secondary Custodian'}
              value={dSecondaryEmpId}
              onChange={(e) => {
                const sid = e.target.value;
                setDSecondaryEmpId(sid);
                const emp = employees.find((x) => x.id === sid);
                setDSecondaryContractorId(emp?.contractorId || '');
              }}
            >
              <option value="">{isAr ? 'لا يوجد' : 'None'}</option>
              {employees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.fullName} ({emp.employeeType || 'TDC'})
                </option>
              ))}
            </SelectField>
            <SelectField
              id="dep-contractor"
              label={isAr ? 'شركة المقاول (إن وجد)' : 'Contractor Company (if Contractor)'}
              value={dSecondaryContractorId}
              onChange={(e) => setDSecondaryContractorId(e.target.value)}
            >
              <option value="">—</option>
              {contractors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.companyName}
                </option>
              ))}
            </SelectField>
          </div>

          <div>
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
              {isAr ? `الأصول المتاحة بالمخزن (${storeAssets.length})` : `Select In-Store Assets to Deploy (${dAssetIds.length} selected)`}
            </div>
            <div className={styles.tableWrap} style={{ maxHeight: 200, overflowY: 'auto' }}>
              <table className={styles.table}>
                <tbody>
                  {storeAssets.map((a) => (
                    <tr key={a.id}>
                      <td style={{ width: 32 }}>
                        <input
                          type="checkbox"
                          checked={dAssetIds.includes(a.id)}
                          onChange={(e) =>
                            setDAssetIds((prev) => (e.target.checked ? [...prev, a.id] : prev.filter((x) => x !== a.id)))
                          }
                        />
                      </td>
                      <td><strong>{a.tag}</strong></td>
                      <td>{a.description}</td>
                      <td>{a.serialNumber || '—'}</td>
                      <td>
                        {a.missingMandatoryDetails && (
                          <span className={styles.statusBadge} style={assetBadgeStyle('orange')}>
                            Incomplete ({a.missingFields.join(', ')})
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className={styles.grid2}>
            <TextField id="dep-date" type="date" label="Deploy Date" value={dDeployDate} onChange={(e) => setDDeployDate(e.target.value)} />
            <TextField id="dep-acc" label="Accessories (bag, charger, mouse...)" value={dAccessories} onChange={(e) => setDAccessories(e.target.value)} />
            <TextField id="dep-note" label="Handover Note" value={dNote} onChange={(e) => setDNote(e.target.value)} />
            <TextField id="dep-rem" label="Remarks Column Note" value={dRemarks} onChange={(e) => setDRemarks(e.target.value)} />
          </div>

          {incompletePrompt && (
            <div className={styles.warningBox}>
              <div style={{ fontWeight: 700, marginBottom: 4 }}>{incompletePrompt.message}</div>
              <ul style={{ margin: '4px 0 8px 18px' }}>
                {incompletePrompt.assets.map((ia) => (
                  <li key={ia.id}>
                    {ia.tag}: missing {ia.missingFields.join(', ')}
                  </li>
                ))}
              </ul>
              {canApproveIncomplete ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <TextField
                    id="override-reason"
                    label="Authorized Manager Override Reason (required)"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                  />
                  <Button
                    size="sm"
                    disabled={busy || !overrideReason.trim()}
                    onClick={() => void submitDeploy(true)}
                  >
                    Approve Incomplete Override & Deploy
                  </Button>
                </div>
              ) : (
                <div>Ask an Asset Manager or Admin to complete asset details or approve the override.</div>
              )}
            </div>
          )}

          <div className={styles.formActions}>
            <Button variant="secondary" onClick={() => setDeployOpen(false)}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button disabled={busy || dAssetIds.length === 0 || !dPrimaryEmpId || !dProjectId} onClick={() => void submitDeploy(false)}>
              {busy ? (isAr ? 'جارٍ الصرف...' : 'Deploying...') : isAr ? 'تأكيد الصرف' : 'Deploy & Generate Form'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Person Transfer Modal */}
      <Modal
        open={Boolean(tpTarget)}
        onClose={() => setTpTarget(null)}
        title={tpTarget ? `Person Transfer · ${tpTarget.assetTag}` : ''}
      >
        <form onSubmit={handlePersonTransfer} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <SelectField id="tp-pri" label="New Primary Custodian (TDC)" value={tpPrimaryEmpId} onChange={(e) => setTpPrimaryEmpId(e.target.value)}>
            {tdcEmployees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.fullName} ({emp.employeeCode || emp.department})
              </option>
            ))}
          </SelectField>
          <SelectField id="tp-sec" label="Optional Secondary Custodian" value={tpSecondaryEmpId} onChange={(e) => setTpSecondaryEmpId(e.target.value)}>
            <option value="">None</option>
            {employees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.fullName} ({emp.employeeType || 'TDC'})
              </option>
            ))}
          </SelectField>
          <TextAreaField id="tp-reason" label="Transfer Reason" value={tpReason} onChange={(e) => setTpReason(e.target.value)} />
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setTpTarget(null)}>Cancel</Button>
            <Button type="submit" disabled={busy}>Confirm Person Transfer</Button>
          </div>
        </form>
      </Modal>

      {/* Project Transfer Modal */}
      <Modal
        open={Boolean(pjTarget)}
        onClose={() => setPjTarget(null)}
        title={pjTarget ? `Project Transfer · ${pjTarget.assetTag}` : ''}
      >
        <form onSubmit={handleProjectTransfer} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <SelectField
            id="pj-proj"
            label="Destination Project"
            value={pjProjectId}
            onChange={(e) => {
              setPjProjectId(e.target.value);
              setPjLocationId('');
            }}
          >
            {workSites.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
          </SelectField>
          <SelectField id="pj-loc" label="Destination Location / Camp" value={pjLocationId} onChange={(e) => setPjLocationId(e.target.value)}>
            <option value="">—</option>
            {projTransferLocs.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} ({l.type})
              </option>
            ))}
          </SelectField>
          <SelectField id="pj-emp" label="Custodian (leave empty to keep same)" value={pjPrimaryEmpId} onChange={(e) => setPjPrimaryEmpId(e.target.value)}>
            <option value="">Keep current custodian ({pjTarget?.primaryEmployeeName})</option>
            {tdcEmployees.map((emp) => (
              <option key={emp.id} value={emp.id}>
                {emp.fullName}
              </option>
            ))}
          </SelectField>
          <TextAreaField id="pj-reason" label="Transfer Reason" value={pjReason} onChange={(e) => setPjReason(e.target.value)} />
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setPjTarget(null)}>Cancel</Button>
            <Button type="submit" disabled={busy}>Confirm Project Transfer</Button>
          </div>
        </form>
      </Modal>

      {/* Return to Store Modal */}
      <Modal
        open={Boolean(retTarget)}
        onClose={() => setRetTarget(null)}
        title={retTarget ? `Return Asset · ${retTarget.assetTag}` : ''}
      >
        <form onSubmit={handleReturnAsset} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <SelectField id="ret-status" label="Return Status" value={retStatus} onChange={(e) => setRetStatus(e.target.value)}>
            <option value="In store">In store</option>
            <option value="Under repair">Under repair</option>
            <option value="Damaged">Damaged</option>
            <option value="Lost">Lost</option>
          </SelectField>
          <SelectField id="ret-cond" label="Returned Condition" value={retCondition} onChange={(e) => setRetCondition(e.target.value)}>
            <option value="Good">Good</option>
            <option value="Fair">Fair</option>
            <option value="Poor">Poor</option>
          </SelectField>
          <TextAreaField id="ret-note" label="Return Inspection Note" value={retNote} onChange={(e) => setRetNote(e.target.value)} />
          <div className={styles.formActions}>
            <Button type="button" variant="secondary" onClick={() => setRetTarget(null)}>Cancel</Button>
            <Button type="submit" variant="danger" disabled={busy}>Confirm Return</Button>
          </div>
        </form>
      </Modal>

      {template && (
        <HandoverFormPrintModal
          open={printCustodies.length > 0}
          onClose={() => setPrintCustodies([])}
          custodies={printCustodies}
          template={template}
          companyName={company?.name || 'Workspace'}
          companyLogoUrl={company?.logoUrl || undefined}
          canViewValue={canViewValue}
          printedByName={user.fullName}
          lang={lang}
        />
      )}

      <PdfViewerModal
        open={Boolean(pdfModal)}
        onClose={() => setPdfModal(null)}
        title={pdfModal?.title || 'Custody Form PDF'}
        pdfPath={pdfModal?.path || null}
        filename={pdfModal?.filename || 'custody-form.pdf'}
      />
    </div>
  );
}
