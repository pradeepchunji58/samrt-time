import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Printer,
  RefreshCw,
  RotateCcw,
  Upload,
} from 'lucide-react';
import { api, fileToBase64, type ApiError } from '../../api/client';
import {
  HandoverFormPreviewWithBar,
  HandoverPrintableDocument,
} from '../../components/assets/HandoverFormPrintModal';
import { formatDateShort, formatMoney } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { Table, type Column } from '../../components/ui/Table';
import { Tabs } from '../../components/ui/Tabs';
import { appPath, stripAppBasePath } from '../../config/runtime';
import type { Lang } from '../../i18n/translations';

function readBrowserPathname(): string {
  if (typeof window === 'undefined') return '/';
  return stripAppBasePath(window.location.pathname || '/');
}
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
  initialLayer?: string | null;
  onNavigate?: (path: string) => void;
}

type HandoverViewMode = 'center' | 'deploy' | 'custody';
type DeployStepId = 1 | 2 | 3 | 4 | 5;
type CustodyTabId = 'details' | 'assets' | 'preview';

export function AssetsHandoverPage({
  lang,
  user,
  company,
  workSites,
  employees,
  initialLayer,
}: Props) {
  const isAr = lang === 'ar';
  const BackArrow = isAr ? ArrowRight : ArrowLeft;
  const CrumbChevron = isAr ? ChevronLeft : ChevronRight;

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
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Layered view state ('center' | 'deploy' | 'custody')
  const [viewMode, setViewMode] = useState<HandoverViewMode>(() => {
    if (initialLayer === 'deploy') return 'deploy';
    if (initialLayer === 'custody') return 'custody';
    return 'center';
  });
  const [selectedCustodyEmployeeId, setSelectedCustodyEmployeeId] = useState<string>('');
  const [custodyTab, setCustodyTab] = useState<CustodyTabId>('details');

  // 5-Step Deploy Wizard state
  const [deployStep, setDeployStep] = useState<DeployStepId>(1);
  const [dProjectId, setDProjectId] = useState('');
  const [dLocationId, setDLocationId] = useState('');
  const [dAssetIds, setDAssetIds] = useState<string[]>([]);
  const [dAssetSearch, setDAssetSearch] = useState('');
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
  const [deployedResult, setDeployedResult] = useState<{
    handoverNumber: string;
    primaryEmployeeId: string;
    primaryEmployeeName: string;
    projectName: string;
    custodies: AssetCustodyDTO[];
  } | null>(null);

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

  const canTransfer = user.permissions.includes('*') || user.permissions.includes('assets:transfer');
  const canApproveIncomplete = user.permissions.includes('*') || user.permissions.includes('assets:approve_transfer');

  const tdcEmployees = useMemo(
    () => employees.filter((e) => (e.employeeType || 'TDC') === 'TDC'),
    [employees],
  );

  const switchLayer = useCallback((nextMode: HandoverViewMode, pushUrl = true) => {
    setViewMode(nextMode);
    setError(null);
    if (pushUrl && typeof window !== 'undefined') {
      const targetRoute =
        nextMode === 'center' ? '/assets/handover' : `/assets/handover/${nextMode}`;
      const browserUrl = appPath(targetRoute);
      if (window.location.pathname !== browserUrl) {
        window.history.pushState(null, '', browserUrl);
      }
    }
  }, []);

  useEffect(() => {
    if (initialLayer === 'deploy') setViewMode('deploy');
    else if (initialLayer === 'custody') setViewMode('custody');
    else if (initialLayer === null) setViewMode('center');
  }, [initialLayer]);

  useEffect(() => {
    const onPop = () => {
      const cur = readBrowserPathname();
      if (cur.startsWith('/assets/handover/deploy')) setViewMode('deploy');
      else if (cur.startsWith('/assets/handover/custody')) setViewMode('custody');
      else setViewMode('center');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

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

  function openDeployWizard() {
    setDProjectId(projectFilter || workSites[0]?.id || '');
    setDLocationId('');
    setDAssetIds([]);
    setDAssetSearch('');
    setDPrimaryEmpId(tdcEmployees[0]?.id || '');
    setDSecondaryEmpId('');
    setDSecondaryContractorId('');
    setDDeployDate(new Date().toISOString().slice(0, 10));
    setDAccessories('');
    setDNote('');
    setDRemarks('');
    setIncompletePrompt(null);
    setOverrideReason('');
    setDeployedResult(null);
    setDeployStep(1);
    switchLayer('deploy', true);
  }

  function openCustodyFormLayer(employeeId: string, startTab: CustodyTabId = 'details') {
    setSelectedCustodyEmployeeId(employeeId);
    setCustodyTab(startTab);
    switchLayer('custody', true);
  }

  async function downloadEmployeePdfDirect(employeeId: string, filename: string) {
    setDownloadingPdf(true);
    setError(null);
    try {
      const pdfPath = api.employeeHandoverPdfPath({ employeeId, save: true });
      const blob = await api.fetchPdfBlob(pdfPath);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download PDF');
    } finally {
      setDownloadingPdf(false);
    }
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
        projectId: dProjectId || '',
        locationId: dLocationId || undefined,
        deployDate: dDeployDate,
        accessories: dAccessories.trim() || undefined,
        note: dNote.trim() || undefined,
        remarks: dRemarks.trim() || undefined,
        overrideIncomplete: withOverride || undefined,
        overrideReason: withOverride ? overrideReason.trim() : undefined,
      });
      const primaryEmp = tdcEmployees.find((e) => e.id === dPrimaryEmpId);
      const projObj = workSites.find((w) => w.id === dProjectId);
      setIncompletePrompt(null);
      setDeployedResult({
        handoverNumber: res.handoverNumber,
        primaryEmployeeId: dPrimaryEmpId,
        primaryEmployeeName: primaryEmp?.fullName || res.custodies[0]?.primaryEmployeeName || dPrimaryEmpId,
        projectName: projObj?.name || (isAr ? 'بدون مشروع' : 'No project'),
        custodies: res.custodies,
      });
      setNotice(
        isAr
          ? `تم صرف ${res.custodies.length} أصل برقم تسليم ${res.handoverNumber}`
          : `Deployed ${res.custodies.length} asset(s) under ${res.handoverNumber}`,
      );
      setDeployStep(5);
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
      setNotice(
        isAr
          ? `تم نقل العهدة إلى موظف جديد (${res.handoverNumber})`
          : `Transferred to new custodian (${res.handoverNumber}).`,
      );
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
      setNotice(
        isAr
          ? `تم نقل العهدة لمشروع جديد (${res.handoverNumber})`
          : `Transferred to new project (${res.handoverNumber}).`,
      );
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
      setNotice(
        isAr
          ? `تم رفع النسخة الموقعة لـ ${custody.handoverNumber}`
          : `Uploaded signed copy for ${custody.handoverNumber}.`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
    }
  }

  const filterLocs = locations.filter((l) => !projectFilter || l.projectId === projectFilter);
  const deployLocs = locations.filter((l) => !dProjectId || l.projectId === dProjectId);
  const projTransferLocs = locations.filter((l) => !pjProjectId || l.projectId === pjProjectId);

  const selectedAssets = useMemo(
    () => storeAssets.filter((a) => dAssetIds.includes(a.id)),
    [storeAssets, dAssetIds],
  );

  const filteredStoreAssets = useMemo(() => {
    const q = dAssetSearch.trim().toLowerCase();
    if (!q) return storeAssets;
    return storeAssets.filter(
      (a) =>
        a.tag.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        (a.serialNumber || '').toLowerCase().includes(q),
    );
  }, [storeAssets, dAssetSearch]);

  // Draft preview rows for Deploy Step 4 (Preview and sign)
  const deployDraftCustodies: AssetCustodyDTO[] = useMemo(() => {
    const priEmp = tdcEmployees.find((e) => e.id === dPrimaryEmpId);
    const secEmp = employees.find((e) => e.id === dSecondaryEmpId);
    const secCon = contractors.find((c) => c.id === dSecondaryContractorId);
    const projObj = workSites.find((w) => w.id === dProjectId);
    const locObj = locations.find((l) => l.id === dLocationId);
    return selectedAssets.map((asset, idx) => ({
      id: `draft-${asset.id}-${idx}`,
      companyId: company?.id || user.companyId,
      handoverNumber: 'DRAFT-PREVIEW',
      baseFormNumber: 'DRAFT',
      revisionNumber: 1,
      assetId: asset.id,
      assetTag: asset.tag,
      assetDescription: asset.description,
      assetCategoryName: asset.categoryName,
      assetBrand: asset.brand,
      assetModel: asset.model,
      assetSerialNumber: asset.serialNumber,
      assetCondition: asset.condition,
      assetQrToken: asset.qrToken,
      totalCostValue: asset.totalCostValue,
      primaryEmployeeId: dPrimaryEmpId,
      primaryEmployeeName: priEmp?.fullName || '—',
      primaryEmployeeCode: priEmp?.employeeCode,
      primaryEmployeeType: 'TDC',
      primaryEmployeeDepartment: priEmp?.department,
      secondaryEmployeeId: dSecondaryEmpId || undefined,
      secondaryEmployeeName: secEmp?.fullName,
      secondaryEmployeeType: secEmp?.employeeType,
      secondaryContractorName: secCon?.companyName,
      projectId: dProjectId || '',
      projectName: projObj?.name || (isAr ? 'بدون مشروع' : 'No project'),
      locationId: dLocationId || undefined,
      locationName: locObj?.name,
      deployDate: dDeployDate,
      accessories: dAccessories.trim() || undefined,
      note: dNote.trim() || undefined,
      remarks: dRemarks.trim() || undefined,
      status: 'active',
      createdAtUtc: new Date().toISOString(),
      updatedAtUtc: new Date().toISOString(),
      createdBy: user.userId,
      createdByName: user.fullName,
    }));
  }, [
    selectedAssets,
    tdcEmployees,
    dPrimaryEmpId,
    employees,
    dSecondaryEmpId,
    contractors,
    dSecondaryContractorId,
    workSites,
    dProjectId,
    locations,
    dLocationId,
    company?.id,
    user.companyId,
    user.userId,
    dDeployDate,
    dAccessories,
    dNote,
    dRemarks,
    isAr,
  ]);

  const activeCustodyForm = useMemo(() => {
    if (!selectedCustodyEmployeeId && employeeForms.length === 0) return null;
    return (
      employeeForms.find((ef) => ef.primaryEmployeeId === selectedCustodyEmployeeId) ||
      employeeForms[0] ||
      null
    );
  }, [employeeForms, selectedCustodyEmployeeId]);

  const activeCustodyRows = useMemo(() => {
    if (activeCustodyForm) return activeCustodyForm.custodies;
    if (selectedCustodyEmployeeId) {
      return items.filter((i) => i.primaryEmployeeId === selectedCustodyEmployeeId);
    }
    return [];
  }, [activeCustodyForm, items, selectedCustodyEmployeeId]);

  // ───────────────────────────────────────────────────────────────
  // LAYER 1: 5-STEP DEPLOY & HANDOVER WIZARD
  // ───────────────────────────────────────────────────────────────
  if (viewMode === 'deploy') {
    const steps: Array<{ id: DeployStepId; title: string }> = [
      { id: 1, title: isAr ? '1. الموظف' : '1. Employee' },
      { id: 2, title: isAr ? '2. الأصول' : '2. Assets' },
      { id: 3, title: isAr ? '3. الشروط والملاحظات' : '3. Terms and notes' },
      { id: 4, title: isAr ? '4. المعاينة والتوقيع' : '4. Preview and sign' },
      { id: 5, title: isAr ? '5. تم الصرف' : '5. Done' },
    ];

    const hasIncompleteSelected = selectedAssets.some((a) => a.missingMandatoryDetails);

    return (
      <div className={styles.page}>
        <div className={styles.layerTopBar}>
          <nav className={styles.breadcrumbTrail} aria-label="Breadcrumb">
            <button type="button" className={styles.breadcrumbLink} onClick={() => switchLayer('center', true)}>
              {isAr ? 'الصرف والتسليم' : 'Deploy & Handover'}
            </button>
            <span className={styles.breadcrumbSep} aria-hidden="true">
              <CrumbChevron size={13} />
            </span>
            <span className={styles.breadcrumbCurrent}>
              {isAr ? 'معالج الصرف والتسليم الجديد' : 'New Handover Wizard'}
            </span>
          </nav>
          <Button variant="secondary" size="sm" onClick={() => switchLayer('center', true)}>
            <BackArrow size={14} /> {isAr ? 'رجوع' : 'Back'}
          </Button>
        </div>

        <div className={styles.pageHeader}>
          <div>
            <div className={styles.pageTitle}>{isAr ? 'صرف أصول وإصدار نموذج تسليم' : 'Deploy Assets & Issue Handover Form'}</div>
            <div className={styles.pageSubtitle}>
              {isAr ? 'اتبع الخطوات الخمس خطوة بخطوة لصرف الأصول وإصدار العهدة.' : 'Complete the five steps one at a time to assign assets and issue a custody form.'}
            </div>
          </div>
        </div>

        <div className={styles.wizardStepsRow} role="tablist" aria-label="Deploy steps">
          {steps.map((s) => {
            const active = deployStep === s.id;
            const done = deployStep > s.id || (deployStep === 5 && s.id === 5);
            const canClick =
              s.id === 1 ||
              (s.id === 2 && Boolean(dPrimaryEmpId) && deployStep < 5) ||
              (s.id === 3 && Boolean(dPrimaryEmpId) && dAssetIds.length > 0 && deployStep < 5) ||
              (s.id === 4 && Boolean(dPrimaryEmpId) && dAssetIds.length > 0 && deployStep < 5) ||
              (s.id === 5 && Boolean(deployedResult));
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={!canClick}
                className={`${styles.wizardStepBtn} ${active ? styles.wizardStepBtnActive : done ? styles.wizardStepBtnDone : ''}`}
                onClick={() => setDeployStep(s.id)}
              >
                <span className={styles.wizardStepNum}>{s.id}</span>
                <span>{s.title.replace(/^\d+\.\s*/, '')}</span>
              </button>
            );
          })}
        </div>

        {error && <div className={styles.errorBox}>{error}</div>}

        {/* STEP 1: EMPLOYEE */}
        {deployStep === 1 && (
          <Card title={isAr ? 'الخطوة 1: اختيار الموظف المستلم والمشروع' : 'Step 1 · Select Employee & Destination'}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <div className={styles.grid3}>
                <SelectField
                  id="dep-primary"
                  label={isAr ? 'المستلم الأساسي (موظف TDC فقط)' : 'Primary Custodian (TDC Employee Only)'}
                  value={dPrimaryEmpId}
                  onChange={(e) => setDPrimaryEmpId(e.target.value)}
                >
                  <option value="">{isAr ? 'اختر موظفاً...' : 'Select TDC employee...'}</option>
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

              <div className={styles.grid2}>
                <SelectField
                  id="dep-proj"
                  label={isAr ? 'المشروع المستلم (اختياري)' : 'Project (optional)'}
                  value={dProjectId}
                  onChange={(e) => {
                    setDProjectId(e.target.value);
                    setDLocationId('');
                  }}
                >
                  <option value="">{isAr ? 'بدون مشروع (إدارة / مكتب رئيسي)' : 'No project'}</option>
                  {workSites.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name}
                    </option>
                  ))}
                </SelectField>
                <SelectField
                  id="dep-loc"
                  label={isAr ? 'الموقع / المخيم' : 'Location / Camp'}
                  value={dLocationId}
                  onChange={(e) => setDLocationId(e.target.value)}
                >
                  <option value="">—</option>
                  {deployLocs.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.type})
                    </option>
                  ))}
                </SelectField>
              </div>

              <div className={styles.formActions}>
                <Button variant="secondary" onClick={() => switchLayer('center', true)}>
                  {isAr ? 'إلغاء' : 'Cancel'}
                </Button>
                <Button disabled={!dPrimaryEmpId} onClick={() => setDeployStep(2)}>
                  {isAr ? 'التالي: اختيار الأصول' : 'Next: Select Assets'}
                </Button>
              </div>
            </div>
          </Card>
        )}

        {/* STEP 2: ASSETS */}
        {deployStep === 2 && (
          <Card title={isAr ? `الخطوة 2: اختيار الأصول (${dAssetIds.length} محدد)` : `Step 2 · Select In-Store Assets (${dAssetIds.length} selected)`}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              <TextField
                id="dep-asset-search"
                label={isAr ? 'بحث في الأصول المتاحة بالمخزن' : 'Search In-Store Assets'}
                value={dAssetSearch}
                onChange={(e) => setDAssetSearch(e.target.value)}
                placeholder={isAr ? 'ابحث بالرمز أو الوصف أو الرقم التسلسلي...' : 'Filter by tag, description, or serial...'}
              />

              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th style={{ width: 40 }} />
                      <th>{isAr ? 'رمز الأصل' : 'Asset Tag'}</th>
                      <th>{isAr ? 'الوصف' : 'Description'}</th>
                      <th>{isAr ? 'الرقم التسلسلي' : 'Serial #'}</th>
                      <th>{isAr ? 'الحالة' : 'Readiness'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStoreAssets.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 24, color: 'var(--color-text-muted)' }}>
                          {isAr ? 'لا توجد أصول متاحة بالمخزن مطابقة للبحث.' : 'No matching in-store assets found.'}
                        </td>
                      </tr>
                    ) : (
                      filteredStoreAssets.map((a) => (
                        <tr key={a.id}>
                          <td>
                            <input
                              type="checkbox"
                              checked={dAssetIds.includes(a.id)}
                              onChange={(e) =>
                                setDAssetIds((prev) =>
                                  e.target.checked ? [...prev, a.id] : prev.filter((x) => x !== a.id),
                                )
                              }
                            />
                          </td>
                          <td>
                            <strong>{a.tag}</strong>
                          </td>
                          <td>{a.description}</td>
                          <td>{a.serialNumber || '—'}</td>
                          <td>
                            {a.missingMandatoryDetails ? (
                              <span className={`${styles.plainStatusText} ${styles.plainStatusWarning}`}>
                                {isAr ? `بيانات ناقصة: ${a.missingFields.join('، ')}` : `Incomplete (${a.missingFields.join(', ')})`}
                              </span>
                            ) : (
                              <span className={`${styles.plainStatusText} ${styles.plainStatusSuccess}`}>
                                {isAr ? 'جاهز للصرف' : 'Ready'}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className={styles.formActions}>
                <Button variant="secondary" onClick={() => setDeployStep(1)}>
                  {isAr ? 'السابق' : 'Back'}
                </Button>
                <Button disabled={dAssetIds.length === 0} onClick={() => setDeployStep(3)}>
                  {isAr ? 'التالي: الشروط والملاحظات' : 'Next: Terms & Notes'}
                </Button>
              </div>
            </div>
          </Card>
        )}

        {/* STEP 3: TERMS AND NOTES */}
        {deployStep === 3 && (
          <Card title={isAr ? 'الخطوة 3: الشروط والملاحظات' : 'Step 3 · Terms and Notes'}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <div className={styles.grid2}>
                <TextField
                  id="dep-date"
                  type="date"
                  label={isAr ? 'تاريخ الصرف' : 'Deploy Date'}
                  value={dDeployDate}
                  onChange={(e) => setDDeployDate(e.target.value)}
                />
                <TextField
                  id="dep-acc"
                  label={isAr ? 'الملحقات (حقيبة، شاحن، فأرة...)' : 'Accessories (bag, charger, mouse...)'}
                  value={dAccessories}
                  onChange={(e) => setDAccessories(e.target.value)}
                />
                <TextField
                  id="dep-note"
                  label={isAr ? 'ملاحظة نموذج التسليم' : 'Handover Note'}
                  value={dNote}
                  onChange={(e) => setDNote(e.target.value)}
                />
                <TextField
                  id="dep-rem"
                  label={isAr ? 'ملاحظات عمود الجدول' : 'Remarks Column Note'}
                  value={dRemarks}
                  onChange={(e) => setDRemarks(e.target.value)}
                />
              </div>

              {template && (
                <div
                  style={{
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    padding: 12,
                    backgroundColor: 'var(--color-surface-subtle)',
                    fontSize: 12,
                    whiteSpace: 'pre-line',
                  }}
                >
                  <div style={{ fontWeight: 700, marginBottom: 6 }}>
                    {isAr ? 'شروط وإقرار العهدة المطبوعة' : 'Standard Handover Terms & Acknowledgement'}
                  </div>
                  {isAr ? template.termsAr : template.termsEn}
                </div>
              )}

              {hasIncompleteSelected && (
                <div className={styles.warningBox}>
                  <div style={{ fontWeight: 700, marginBottom: 6 }}>
                    {isAr
                      ? 'بعض الأصول المختارة تنقصها حقول إلزامية (مثل الرقم التسلسلي أو المورد).'
                      : 'Some selected assets have missing mandatory details.'}
                  </div>
                  {canApproveIncomplete ? (
                    <TextField
                      id="override-reason"
                      label={isAr ? 'سبب الاستثناء المعتمد (مطلوب للصرف رغم النقص)' : 'Authorized Manager Override Reason (optional if completing fields first)'}
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                    />
                  ) : (
                    <div>
                      {isAr
                        ? 'يرجى استكمال بيانات الأصول أولاً أو طلب موافقة مدير الأصول.'
                        : 'Ask an Asset Manager or Admin to complete asset details or approve the override.'}
                    </div>
                  )}
                </div>
              )}

              <div className={styles.formActions}>
                <Button variant="secondary" onClick={() => setDeployStep(2)}>
                  {isAr ? 'السابق' : 'Back'}
                </Button>
                <Button onClick={() => setDeployStep(4)}>
                  {isAr ? 'التالي: المعاينة والتوقيع' : 'Next: Preview & Sign'}
                </Button>
              </div>
            </div>
          </Card>
        )}

        {/* STEP 4: PREVIEW AND SIGN */}
        {deployStep === 4 && (
          <Card title={isAr ? 'الخطوة 4: معاينة نموذج التسليم والتأكيد' : 'Step 4 · Preview and Confirm Handover'}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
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
                  {canApproveIncomplete && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <TextField
                        id="override-reason-s4"
                        label={isAr ? 'سبب الموافقة الاستثنائية (مطلوب)' : 'Authorized Manager Override Reason (required)'}
                        value={overrideReason}
                        onChange={(e) => setOverrideReason(e.target.value)}
                      />
                      <Button
                        size="sm"
                        disabled={busy || !overrideReason.trim()}
                        onClick={() => void submitDeploy(true)}
                      >
                        {isAr ? 'اعتماد الصرف الاستثنائي' : 'Approve Incomplete Override & Deploy'}
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {template && (
                <HandoverPrintableDocument
                  custodies={deployDraftCustodies}
                  template={template}
                  companyName={company?.name || 'Workspace'}
                  companyLogoUrl={company?.logoUrl || undefined}
                  canViewValue={canViewValue}
                  printedByName={user.fullName}
                  lang={lang}
                />
              )}

              <div className={styles.formActions}>
                <Button variant="secondary" onClick={() => setDeployStep(3)}>
                  {isAr ? 'السابق' : 'Back'}
                </Button>
                <Button
                  disabled={busy || dAssetIds.length === 0 || !dPrimaryEmpId}
                  onClick={() => void submitDeploy(Boolean(hasIncompleteSelected && overrideReason.trim()))}
                >
                  {busy
                    ? isAr
                      ? 'جارٍ الصرف...'
                      : 'Deploying...'
                    : isAr
                      ? 'تأكيد الصرف وإصدار النموذج'
                      : 'Confirm Deploy & Issue Handover Form'}
                </Button>
              </div>
            </div>
          </Card>
        )}

        {/* STEP 5: DONE */}
        {deployStep === 5 && deployedResult && (
          <Card>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', padding: 'var(--space-2)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--color-success)' }}>
                <CheckCircle2 size={24} />
                <div style={{ fontSize: 18, fontWeight: 700 }}>
                  {isAr
                    ? `تم صرف ${deployedResult.custodies.length} أصل وإصدار العهدة بنجاح`
                    : `Deployed ${deployedResult.custodies.length} asset(s) successfully`}
                </div>
              </div>
              <div className={styles.grid3}>
                <div>
                  <div className={styles.mutedText}>{isAr ? 'رقم التسليم' : 'Handover #'}</div>
                  <strong>{deployedResult.handoverNumber}</strong>
                </div>
                <div>
                  <div className={styles.mutedText}>{isAr ? 'الموظف المستلم' : 'Primary Custodian'}</div>
                  <strong>{deployedResult.primaryEmployeeName}</strong>
                </div>
                <div>
                  <div className={styles.mutedText}>{isAr ? 'المشروع' : 'Project'}</div>
                  <strong>{deployedResult.projectName}</strong>
                </div>
              </div>
              <div className={styles.actionsRow}>
                <Button
                  onClick={() => openCustodyFormLayer(deployedResult.primaryEmployeeId, 'preview')}
                >
                  <Printer size={14} /> {isAr ? 'فتح نموذج عهدة الموظف للطباعة' : 'Open Employee Custody Form'}
                </Button>
                <Button
                  variant="secondary"
                  disabled={downloadingPdf}
                  onClick={() =>
                    void downloadEmployeePdfDirect(
                      deployedResult.primaryEmployeeId,
                      `${deployedResult.handoverNumber}.pdf`,
                    )
                  }
                >
                  <Download size={14} /> {isAr ? 'تنزيل PDF' : 'Download PDF'}
                </Button>
                <Button variant="secondary" onClick={openDeployWizard}>
                  {isAr ? 'صرف عهدة جديدة' : 'Deploy Another'}
                </Button>
                <Button variant="secondary" onClick={() => switchLayer('center', true)}>
                  {isAr ? 'العودة لمركز التسليم' : 'Back to Handover Center'}
                </Button>
              </div>
            </div>
          </Card>
        )}
      </div>
    );
  }

  // ───────────────────────────────────────────────────────────────
  // LAYER 2: 3-TAB EMPLOYEE CUSTODY FORM
  // ───────────────────────────────────────────────────────────────
  if (viewMode === 'custody') {
    const formTitle = activeCustodyForm
      ? `${activeCustodyForm.formNumber} · ${activeCustodyForm.primaryEmployeeName}`
      : isAr
        ? 'نموذج عهدة الموظف'
        : 'Employee Custody Form';

    return (
      <div className={styles.page}>
        <div className={styles.layerTopBar}>
          <nav className={styles.breadcrumbTrail} aria-label="Breadcrumb">
            <button type="button" className={styles.breadcrumbLink} onClick={() => switchLayer('center', true)}>
              {isAr ? 'الصرف والتسليم' : 'Deploy & Handover'}
            </button>
            <span className={styles.breadcrumbSep} aria-hidden="true">
              <CrumbChevron size={13} />
            </span>
            <span className={styles.breadcrumbCurrent}>{formTitle}</span>
          </nav>
          <Button variant="secondary" size="sm" onClick={() => switchLayer('center', true)}>
            <BackArrow size={14} /> {isAr ? 'رجوع' : 'Back'}
          </Button>
        </div>

        <div className={styles.pageHeader}>
          <div>
            <div className={styles.pageTitle}>{formTitle}</div>
            <div className={styles.pageSubtitle}>
              {activeCustodyForm
                ? `Rev ${activeCustodyForm.revisionNumber} · ${activeCustodyForm.assetCount} ${isAr ? 'أصول في العهدة' : 'assets held'} · ${activeCustodyForm.projectName || (isAr ? 'بدون مشروع' : 'No project')}`
                : isAr
                  ? 'تفاصيل نموذج العهدة والأصول والمعاينة والطباعة'
                  : 'Custodian details, assigned assets, and printable A4 custody form'}
            </div>
          </div>
        </div>

        {error && <div className={styles.errorBox}>{error}</div>}
        {notice && <div className={styles.successBox}>{notice}</div>}

        {/* 3 Horizontal Tabs: Details | Assets | Preview and print */}
        <div className={styles.horizontalTabsBar} role="tablist" aria-label="Employee custody form sections">
          {(
            [
              ['details', isAr ? 'التفاصيل' : 'Details'],
              ['assets', isAr ? `الأصول (${activeCustodyRows.length})` : `Assets (${activeCustodyRows.length})`],
              ['preview', isAr ? 'المعاينة والطباعة' : 'Preview and print'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={custodyTab === id}
              className={`${styles.horizontalTabBtn} ${custodyTab === id ? styles.horizontalTabBtnActive : ''}`}
              onClick={() => setCustodyTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {/* TAB 1: DETAILS */}
        {custodyTab === 'details' && (
          <Card title={isAr ? 'بيانات نموذج العهدة والمستلم' : 'Custody Form Details'}>
            {activeCustodyRows.length === 0 ? (
              <div className={styles.mutedText}>
                {isAr ? 'لا توجد سجلات عهدة نشطة لهذا الموظف.' : 'No active custody records for this employee.'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                <div className={styles.grid3}>
                  <div>
                    <div className={styles.mutedText}>{isAr ? 'رقم النموذج والمراجعة' : 'Form # / Revision'}</div>
                    <strong>
                      {activeCustodyForm?.formNumber || activeCustodyRows[0].handoverNumber} (Rev{' '}
                      {activeCustodyForm?.revisionNumber || 1})
                    </strong>
                  </div>
                  <div>
                    <div className={styles.mutedText}>{isAr ? 'المستلم الأساسي (TDC)' : 'Primary Custodian'}</div>
                    <strong>{activeCustodyRows[0].primaryEmployeeName}</strong>
                    <div className={styles.mutedText}>
                      {activeCustodyRows[0].primaryEmployeeCode || '—'}
                      {activeCustodyRows[0].primaryEmployeeDepartment
                        ? ` · ${activeCustodyRows[0].primaryEmployeeDepartment}`
                        : ''}
                    </div>
                  </div>
                  <div>
                    <div className={styles.mutedText}>{isAr ? 'المشروع / الموقع' : 'Project / Location'}</div>
                    <strong>{activeCustodyRows[0].projectName || (isAr ? 'بدون مشروع' : 'No project')}</strong>
                    {activeCustodyRows[0].locationName && (
                      <div className={styles.mutedText}>{activeCustodyRows[0].locationName}</div>
                    )}
                  </div>
                </div>

                <div className={styles.grid3}>
                  <div>
                    <div className={styles.mutedText}>{isAr ? 'المستلم الفرعي' : 'Secondary Custodian'}</div>
                    <strong>{activeCustodyRows[0].secondaryEmployeeName || '—'}</strong>
                    {activeCustodyRows[0].secondaryContractorName && (
                      <div className={styles.mutedText}>{activeCustodyRows[0].secondaryContractorName}</div>
                    )}
                  </div>
                  <div>
                    <div className={styles.mutedText}>{isAr ? 'تاريخ آخر تحديث' : 'Issue Date'}</div>
                    <strong>{formatDateShort(activeCustodyForm?.issueDate || activeCustodyRows[0].deployDate)}</strong>
                  </div>
                  {canViewValue && (
                    <div>
                      <div className={styles.mutedText}>{isAr ? 'إجمالي قيمة العهدة' : 'Total Custody Value'}</div>
                      <strong>
                        {formatMoney(
                          activeCustodyRows.reduce((sum, r) => sum + Number(r.totalCostValue || 0), 0),
                        )}
                      </strong>
                    </div>
                  )}
                </div>

                <div className={styles.actionsRow}>
                  <Button size="sm" onClick={() => setCustodyTab('preview')}>
                    <Printer size={14} /> {isAr ? 'الانتقال إلى المعاينة والطباعة' : 'Go to Preview and print'}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={downloadingPdf}
                    onClick={() =>
                      void downloadEmployeePdfDirect(
                        activeCustodyRows[0].primaryEmployeeId,
                        `${activeCustodyForm?.formNumber || activeCustodyRows[0].handoverNumber}.pdf`,
                      )
                    }
                  >
                    <Download size={14} /> {isAr ? 'تنزيل PDF' : 'Download PDF'}
                  </Button>
                </div>
              </div>
            )}
          </Card>
        )}

        {/* TAB 2: ASSETS */}
        {custodyTab === 'assets' && (
          <Card title={isAr ? 'الأصول المسلمة في هذا النموذج' : 'Assets Included in Custody Form'}>
            <Table
              tableId="custody-form-assets"
              userId={user.userId}
              columns={[
                {
                  key: 'assetTag',
                  header: isAr ? 'الأصل' : 'Asset',
                  render: (c) => (
                    <div>
                      <strong>{c.assetTag}</strong>
                      <div className={styles.mutedText}>{c.assetDescription || '—'}</div>
                    </div>
                  ),
                },
                {
                  key: 'serial',
                  header: isAr ? 'الطراز / الرقم التسلسلي' : 'Brand / Model / Serial',
                  render: (c) =>
                    `${[c.assetBrand, c.assetModel].filter(Boolean).join(' ') || '—'}${c.assetSerialNumber ? ` (${c.assetSerialNumber})` : ''}`,
                },
                {
                  key: 'accessories',
                  header: isAr ? 'الملحقات' : 'Accessories',
                  render: (c) => c.accessories || '—',
                },
                {
                  key: 'signedCopy',
                  header: isAr ? 'النسخة الموقعة' : 'Signed Copy',
                  render: (c) =>
                    c.signedCopyDocId ? (
                      <span className={`${styles.plainStatusText} ${styles.plainStatusSuccess}`}>
                        {c.signedCopyName || (isAr ? 'موقعة' : 'Signed')}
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
                  render: (c) =>
                    canTransfer && c.status === 'active' ? (
                      <div className={styles.iconActionGroup}>
                        <button
                          type="button"
                          className={styles.iconActionBtn}
                          title={isAr ? 'نقل لموظف' : 'Transfer to Person'}
                          onClick={() => {
                            setTpTarget(c);
                            setTpPrimaryEmpId(tdcEmployees.find((e) => e.id !== c.primaryEmployeeId)?.id || c.primaryEmployeeId);
                            setTpSecondaryEmpId('');
                            setTpReason('');
                          }}
                        >
                          <ArrowRightLeft size={15} />
                        </button>
                        <button
                          type="button"
                          className={styles.iconActionBtn}
                          title={isAr ? 'نقل لمشروع' : 'Transfer to Project'}
                          onClick={() => {
                            setPjTarget(c);
                            setPjProjectId(workSites.find((w) => w.id !== c.projectId)?.id || c.projectId);
                            setPjLocationId('');
                            setPjPrimaryEmpId('');
                            setPjReason('');
                          }}
                        >
                          <Building2 size={15} />
                        </button>
                        <button
                          type="button"
                          className={`${styles.iconActionBtn} ${styles.iconActionBtnDanger}`}
                          title={isAr ? 'إرجاع إلى المخزن' : 'Return to Store'}
                          onClick={() => {
                            setRetTarget(c);
                            setRetStatus('In store');
                            setRetCondition(c.assetCondition || 'Good');
                            setRetNote('');
                          }}
                        >
                          <RotateCcw size={15} />
                        </button>
                      </div>
                    ) : null,
                },
              ]}
              rows={activeCustodyRows}
              rowKey={(c) => c.id}
              emptyText={isAr ? 'لا توجد أصول.' : 'No assets found.'}
            />
          </Card>
        )}

        {/* TAB 3: PREVIEW AND PRINT (Natural browser page scroll + sticky bar) */}
        {custodyTab === 'preview' && template && activeCustodyRows.length > 0 && (
          <HandoverFormPreviewWithBar
            custodies={activeCustodyRows}
            template={template}
            companyName={company?.name || 'Workspace'}
            companyLogoUrl={company?.logoUrl || undefined}
            canViewValue={canViewValue}
            printedByName={user.fullName}
            lang={lang}
            onDownloadPdf={() =>
              void downloadEmployeePdfDirect(
                activeCustodyRows[0].primaryEmployeeId,
                `${activeCustodyForm?.formNumber || activeCustodyRows[0].handoverNumber}.pdf`,
              )
            }
          />
        )}
      </div>
    );
  }

  // ───────────────────────────────────────────────────────────────
  // LAYER 0: HANDOVER CENTER LANDING LIST
  // ───────────────────────────────────────────────────────────────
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
            <Button size="sm" onClick={openDeployWizard}>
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
                    <button
                      type="button"
                      className={styles.linkBtn}
                      onClick={() => openCustodyFormLayer(ef.primaryEmployeeId, 'details')}
                    >
                      <strong>{ef.formNumber}</strong> · Rev {ef.revisionNumber}
                    </button>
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
                  filterValue: (ef) => ef.projectName || 'No project',
                  sortValue: (ef) => ef.projectName || '',
                  render: (ef) => (
                    <div>
                      <div>{ef.projectName || (isAr ? 'بدون مشروع' : 'No project')}</div>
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
                        title={isAr ? 'فتح نموذج العهدة' : 'Open Custody Form'}
                        aria-label={isAr ? `فتح ${ef.formNumber}` : `Open ${ef.formNumber}`}
                        onClick={() => openCustodyFormLayer(ef.primaryEmployeeId, 'details')}
                      >
                        <FileText size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={styles.iconActionBtn}
                        title={isAr ? 'معاينة الطباعة A4' : 'Preview & Print A4'}
                        aria-label={isAr ? `طباعة ${ef.formNumber}` : `Print ${ef.formNumber}`}
                        onClick={() => openCustodyFormLayer(ef.primaryEmployeeId, 'preview')}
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
            filterValue: (c) => c.projectName || 'No project',
            sortValue: (c) => `${c.projectName || ''} ${c.locationName || ''}`,
            render: (c) => (
              <div>
                <div>{c.projectName || (isAr ? 'بدون مشروع' : 'No project')}</div>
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
                <span className={`${styles.plainStatusText} ${styles.plainStatusSuccess}`}>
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
                  title={isAr ? 'معاينة وطباعة العهدة' : 'Preview & Print'}
                  aria-label={isAr ? `طباعة ${c.handoverNumber}` : `Print ${c.handoverNumber}`}
                  onClick={() => openCustodyFormLayer(c.primaryEmployeeId, 'preview')}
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
            {workSites.length === 0 ? (
              <option value="">No project</option>
            ) : (
              workSites.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))
            )}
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
    </div>
  );
}
