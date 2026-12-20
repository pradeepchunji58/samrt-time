import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowRightLeft, Eye, FileWarning, Pencil, UserCheck, Users } from 'lucide-react';
import { api } from '../api/client';
import { EmployeeAvatar } from '../components/EmployeeAvatar';
import { PdfViewerModal } from '../components/PdfViewerModal';
import { PhotoPipelineModal } from '../components/PhotoPipelineModal';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { MetricCard, PageHeader, StaggerItem, StatusChip } from '../components/ui';
import { Modal } from '../components/ui/Modal';
import { StatusText } from '../components/ui/StatusText';
import {
  getStoredPageSize,
  PAGE_SIZE_OPTIONS,
  saveStoredPageSize,
  Table,
  type Column,
} from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type {
  ContractorDTO,
  EmployeeDTO,
  MobileProfileReviewItemDTO,
  PhotoReviewItemDTO,
  Principal,
  WorkSite,
} from '../types/api';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  employees: EmployeeDTO[];
  workSites: WorkSite[];
  loading: boolean;
  initialTab?: 'directory' | 'photos' | 'reviews';
  initialOpenAdd?: boolean;
  onSearch: (q: string) => void;
  onRefresh: () => void;
  onNavigate?: (path: string) => void;
  onOpenEmployeeInfo?: (employee: EmployeeDTO) => void;
}

const TABLE_PREF_KEY = 'employees_directory';
const DEFAULT_VISIBLE_COLUMNS = ['employeeCode', 'fullName', 'workSiteName', 'departmentRole', 'nationalId', 'mobile'];
const ALL_COLUMN_KEYS = [
  'employeeCode',
  'fullName',
  'workSiteName',
  'departmentRole',
  'nationalId',
  'mobile',
  'email',
  'designation',
  'employeeType',
  'photoStatus',
  'consent',
  'active',
];

export function EmployeesPage({
  lang,
  user,
  employees,
  workSites,
  loading,
  initialTab,
  initialOpenAdd,
  onSearch,
  onRefresh,
  onNavigate,
  onOpenEmployeeInfo,
}: Props) {
  const t = translations[lang];
  const [tab, setTab] = useState<'directory' | 'photos' | 'reviews'>(initialTab || 'directory');
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'table' | 'tiles'>('table');
  const [modalOpen, setModalOpen] = useState(Boolean(initialOpenAdd));
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [employeeCode, setEmployeeCode] = useState('');
  const [role, setRole] = useState('Employee');
  const [employeeType, setEmployeeType] = useState<'TDC' | 'Contractor'>('TDC');
  const [contractorId, setContractorId] = useState('');
  const [department, setDepartment] = useState('Field Operations');
  const [workSiteId, setWorkSiteId] = useState('');
  const [assignedProjectsDraft, setAssignedProjectsDraft] = useState<string[]>([]);
  const [nationalId, setNationalId] = useState('');
  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Task C3: Server-fetched directory list with multi-filter, sort, sensitive unmask flags
  const [directoryItems, setDirectoryItems] = useState<EmployeeDTO[]>(employees);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [canViewSensitive, setCanViewSensitive] = useState(
    user.permissions.includes('*') || user.permissions.includes('employees:view_sensitive'),
  );
  const [canUnmaskPhone, setCanUnmaskPhone] = useState(
    user.permissions.includes('*') ||
      user.permissions.includes('employees:view_sensitive') ||
      user.permissions.includes('employees:unmask_phone'),
  );

  // Filters, Sorting, Pagination
  const [selectedSiteIds, setSelectedSiteIds] = useState<string[]>([]);
  const [selectedDepartments, setSelectedDepartments] = useState<string[]>([]);
  const [siteFilterOpen, setSiteFilterOpen] = useState(false);
  const [deptFilterOpen, setDeptFilterOpen] = useState(false);
  const [sortBy] = useState<string>('fullName');
  const [sortDir] = useState<'asc' | 'desc'>('asc');
  const [pageSize, setPageSize] = useState<number>(() =>
    getStoredPageSize('employees-directory', user.userId),
  );
  const [pageIndex, setPageIndex] = useState<number>(1);

  // Columns Chooser & Per-User Persisted Ordering
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<string[]>(DEFAULT_VISIBLE_COLUMNS);
  const [columnOrder, setColumnOrder] = useState<string[]>(ALL_COLUMN_KEYS);
  const [dragColKey, setDragColKey] = useState<string | null>(null);

  // B&W PDF Viewer
  const [pdfOpen, setPdfOpen] = useState(false);

  // Active roles & contractors
  const [activeRoleOptions, setActiveRoleOptions] = useState<Array<{ key: string; nameEn: string; nameAr: string; projectScope?: string }>>([]);
  const [contractors, setContractors] = useState<ContractorDTO[]>([]);

  // Photo pipeline modal (R6)
  const [photoTarget, setPhotoTarget] = useState<{
    userId: string;
    name: string;
    currentPhotoUrl?: string | null;
  } | null>(null);
  const [photoReviews, setPhotoReviews] = useState<PhotoReviewItemDTO[]>([]);
  const [photoReviewsLoading, setPhotoReviewsLoading] = useState(false);

  // HR/Admin mobile profile review queue state
  const [reviews, setReviews] = useState<MobileProfileReviewItemDTO[]>([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [activeReview, setActiveReview] = useState<MobileProfileReviewItemDTO | null>(null);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);

  const canWrite = user.permissions.includes('*') || user.permissions.includes('employees:write');
  const isHrOrAdmin = ['SuperAdmin', 'CompanyAdmin', 'HR'].includes(user.role);

  function goToEmployee(e: EmployeeDTO, transfer = false) {
    const base = `/teams/employees/${encodeURIComponent(e.id)}`;
    if (onNavigate) {
      onNavigate(transfer ? `${base}/transfer` : base);
      return;
    }
    onOpenEmployeeInfo?.(e);
  }

  const siteNameMap = useMemo(() => new Map(workSites.map((s) => [s.id, s.name])), [workSites]);
  const distinctDepartments = useMemo(() => {
    const s = new Set<string>();
    for (const e of employees) {
      if (e.department) s.add(e.department);
    }
    for (const e of directoryItems) {
      if (e.department) s.add(e.department);
    }
    return Array.from(s).sort();
  }, [employees, directoryItems]);

  const loadDirectory = useCallback(async () => {
    setDirectoryLoading(true);
    try {
      const res = await api.employees({
        q: query.trim() || undefined,
        workSiteIds: selectedSiteIds.length > 0 ? selectedSiteIds : undefined,
        departments: selectedDepartments.length > 0 ? selectedDepartments : undefined,
        sortBy,
        sortDir,
      });
      setDirectoryItems(res.items || []);
      if (typeof res.canViewSensitive === 'boolean') setCanViewSensitive(res.canViewSensitive);
      if (typeof res.canUnmaskPhone === 'boolean') setCanUnmaskPhone(res.canUnmaskPhone);
    } catch {
      setDirectoryItems(employees);
    } finally {
      setDirectoryLoading(false);
    }
  }, [query, selectedSiteIds, selectedDepartments, sortBy, sortDir, employees]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  useEffect(() => {
    setPageIndex(1);
  }, [query, selectedSiteIds, selectedDepartments, sortBy, sortDir, pageSize]);

  useEffect(() => {
    api
      .getTableColumnPreference(TABLE_PREF_KEY)
      .then((pref) => {
        if (Array.isArray(pref.visibleColumns) && pref.visibleColumns.length > 0) {
          setVisibleColumns(pref.visibleColumns.filter((k) => ALL_COLUMN_KEYS.includes(k)));
        }
        if (Array.isArray(pref.columnOrder) && pref.columnOrder.length > 0) {
          const valid = pref.columnOrder.filter((k) => ALL_COLUMN_KEYS.includes(k));
          const missing = ALL_COLUMN_KEYS.filter((k) => !valid.includes(k));
          setColumnOrder([...valid, ...missing]);
        }
      })
      .catch(() => undefined);
  }, []);

  const persistColumnPrefs = useCallback((nextVisible: string[], nextOrder: string[]) => {
    void api.saveTableColumnPreference(TABLE_PREF_KEY, nextVisible, nextOrder).catch(() => undefined);
  }, []);

  function toggleColumnVisible(key: string) {
    setVisibleColumns((prev) => {
      const exists = prev.includes(key);
      if (exists && prev.length <= 1) return prev;
      const next = exists ? prev.filter((k) => k !== key) : [...prev, key];
      persistColumnPrefs(next, columnOrder);
      return next;
    });
  }

  function reorderColumns(sourceKey: string, targetKey: string) {
    if (sourceKey === targetKey) return;
    setColumnOrder((prev) => {
      const next = prev.filter((k) => k !== sourceKey);
      const idx = next.indexOf(targetKey);
      if (idx < 0) next.push(sourceKey);
      else next.splice(idx, 0, sourceKey);
      persistColumnPrefs(visibleColumns, next);
      return next;
    });
  }

  function nudgeColumn(key: string, delta: -1 | 1) {
    setColumnOrder((prev) => {
      const idx = prev.indexOf(key);
      const nextIdx = idx + delta;
      if (idx < 0 || nextIdx < 0 || nextIdx >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(nextIdx, 0, item);
      persistColumnPrefs(visibleColumns, next);
      return next;
    });
  }

  async function handleResetColumns() {
    setVisibleColumns(DEFAULT_VISIBLE_COLUMNS);
    setColumnOrder(ALL_COLUMN_KEYS);
    try {
      await api.resetTableColumnPreference(TABLE_PREF_KEY);
    } catch {
      // ignore
    }
  }

  const orderedVisibleKeys = useMemo(
    () => columnOrder.filter((k) => visibleColumns.includes(k)),
    [columnOrder, visibleColumns],
  );

  const loadPhotoReviews = useCallback(async () => {
    if (!isHrOrAdmin) return;
    setPhotoReviewsLoading(true);
    try {
      const res = await api.photoReviews();
      setPhotoReviews(res.items);
    } catch {
      setPhotoReviews([]);
    } finally {
      setPhotoReviewsLoading(false);
    }
  }, [isHrOrAdmin]);

  const loadReviews = useCallback(async () => {
    if (!isHrOrAdmin) return;
    setReviewsLoading(true);
    try {
      const res = await api.mobileProfileReviews();
      setReviews(res.items);
    } catch {
      setReviews([]);
    } finally {
      setReviewsLoading(false);
    }
  }, [isHrOrAdmin]);

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (initialOpenAdd) {
      setTab('directory');
      setModalOpen(true);
    }
  }, [initialOpenAdd]);

  useEffect(() => {
    if (tab === 'reviews' && isHrOrAdmin) void loadReviews();
    if (tab === 'photos' && isHrOrAdmin) {
      void loadPhotoReviews();
      void loadReviews();
    }
  }, [tab, isHrOrAdmin, loadReviews, loadPhotoReviews]);

  useEffect(() => {
    api
      .getRolesAndPermissions()
      .then((res) => {
        const list = (res.roles || []).filter((r: { active?: boolean }) => r.active !== false);
        setActiveRoleOptions(list);
      })
      .catch(() => undefined);
    api
      .listContractors()
      .then((res) => setContractors(res.items || []))
      .catch(() => undefined);
  }, []);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.createEmployee({
        fullName,
        email,
        employeeCode: employeeCode.trim() || undefined,
        role,
        department,
        workSiteId: workSiteId || '',
        assignedProjectIds:
          role === 'ProjectAdmin' || role === 'ProjectManager' || activeRoleOptions.find((r) => r.key === role)?.projectScope === 'assigned'
            ? assignedProjectsDraft
            : undefined,
        employeeType,
        contractorId: employeeType === 'Contractor' && contractorId ? contractorId : undefined,
        nationalId,
        mobile,
        consentAccepted,
        consentVersion: 'v1.0',
        password: password || undefined,
      });
      setModalOpen(false);
      setFullName('');
      setEmail('');
      setEmployeeCode('');
      setEmployeeType('TDC');
      setContractorId('');
      setAssignedProjectsDraft([]);
      setNationalId('');
      setMobile('');
      setPassword('');
      setConsentAccepted(false);
      onRefresh();
      void loadDirectory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create employee');
    }
  }

  async function handleExportEmployees() {
    setError(null);
    try {
      const csv = await api.exportEmployeesCsv({
        q: query.trim() || undefined,
        workSiteIds: selectedSiteIds.length > 0 ? selectedSiteIds : undefined,
        departments: selectedDepartments.length > 0 ? selectedDepartments : undefined,
        sortBy,
        sortDir,
        columns: orderedVisibleKeys,
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `employees-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    }
  }

  async function handleReviewDecision(decision: 'approve' | 'request_changes' | 'reject') {
    if (!activeReview) return;
    setReviewBusy(true);
    setError(null);
    try {
      await api.decideMobileProfileReview(activeReview.userId, decision, reviewComment);
      setActiveReview(null);
      setReviewComment('');
      await loadReviews();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit profile review');
    } finally {
      setReviewBusy(false);
    }
  }

  async function handlePhotoDecision(userId: string, decision: 'approve' | 'reject') {
    setError(null);
    setNotice(null);
    try {
      await api.approveEmployeePhoto(userId, decision);
      setNotice(`Photo ${decision}d.`);
      await loadPhotoReviews();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Photo approval failed');
    }
  }

  const COLUMN_LABELS: Record<string, string> = {
    employeeCode: t.employeeCode || 'Employee ID',
    fullName: t.fullName || 'Employee Name',
    workSiteName: 'Project',
    departmentRole: `${t.department} / ${t.role}`,
    nationalId: 'Iqama ID',
    mobile: 'Mobile Number',
    email: t.email || 'Email',
    designation: 'Designation',
    employeeType: 'Personnel Type',
    photoStatus: 'Photo Status',
    consent: t.consentRecorded || 'Consent',
    active: t.status || 'Status',
  };

  const columnDefs: Record<string, Column<EmployeeDTO>> = {
    employeeCode: {
      key: 'employeeCode',
      header: COLUMN_LABELS.employeeCode,
      sortType: 'text',
      filterType: 'text',
      sortValue: (e) => e.employeeCode || e.userId,
      filterValue: (e) => e.employeeCode || e.userId,
      render: (e) => <span className={styles.monoCell}>{e.employeeCode || e.userId}</span>,
    },
    fullName: {
      key: 'fullName',
      header: COLUMN_LABELS.fullName,
      sortType: 'text',
      filterType: 'text',
      sortValue: (e) => e.fullName,
      filterValue: (e) => `${e.fullName} ${e.fullNameAr || ''} ${e.designation || e.jobTitle || e.email}`,
      render: (e) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <EmployeeAvatar name={e.fullName} photoUrl={e.processedPhotoUrl} photoStatus={e.photoStatus} size="sm" />
          <div>
            <button
              type="button"
              className={styles.sortableHeaderBtn}
              onClick={() => goToEmployee(e)}
            >
              {e.fullName}
            </button>
            <div className={styles.moduleMeta}>
              {e.fullNameAr ? `${e.fullNameAr} · ` : ''}
              {e.designation || e.jobTitle || e.email}
            </div>
          </div>
        </div>
      ),
    },
    workSiteName: {
      key: 'workSiteName',
      header: COLUMN_LABELS.workSiteName,
      sortType: 'text',
      filterType: 'select',
      sortValue: (e) => e.workSiteName || siteNameMap.get(e.workSiteId) || e.workSiteId || 'No project',
      filterValue: (e) => e.workSiteName || siteNameMap.get(e.workSiteId) || e.workSiteId || 'No project',
      render: (e) => {
        const name =
          e.workSiteName ||
          siteNameMap.get(e.workSiteId) ||
          (e.workSiteId ? e.workSiteId : lang === 'ar' ? 'بدون مشروع' : 'No project');
        const count = e.assignedProjectIds?.length || (e.workSiteId ? 1 : 0);
        return (
          <div>
            <div>{name}</div>
            {count > 1 && <div className={styles.moduleMeta}>+{count - 1} assigned</div>}
          </div>
        );
      },
    },
    departmentRole: {
      key: 'departmentRole',
      header: COLUMN_LABELS.departmentRole,
      sortType: 'text',
      filterType: 'select',
      sortValue: (e) => e.department,
      filterValue: (e) => e.department,
      searchValue: (e) => `${e.department} ${e.role} ${e.employeeType || ''}`,
      render: (e) => (
        <div>
          <div>{e.department}</div>
          <div className={styles.moduleMeta}>
            {e.role}
            {e.employeeType === 'Contractor' ? ' · Contractor' : ''}
          </div>
        </div>
      ),
    },
    nationalId: {
      key: 'nationalId',
      header: COLUMN_LABELS.nationalId,
      sortType: 'text',
      filterType: 'text',
      sortValue: (e) => (canViewSensitive && e.nationalId ? e.nationalId : e.nationalIdMasked),
      filterValue: (e) => (canViewSensitive && e.nationalId ? e.nationalId : e.nationalIdMasked),
      render: (e) => (
        <span className={styles.monoCell}>
          {canViewSensitive && e.nationalId ? e.nationalId : e.nationalIdMasked}
        </span>
      ),
    },
    mobile: {
      key: 'mobile',
      header: COLUMN_LABELS.mobile,
      sortType: 'text',
      filterType: 'text',
      sortValue: (e) => (canUnmaskPhone && e.mobile ? e.mobile : e.mobileMasked),
      filterValue: (e) => (canUnmaskPhone && e.mobile ? e.mobile : e.mobileMasked),
      render: (e) => (
        <span className={styles.monoCell}>
          {canUnmaskPhone && e.mobile ? e.mobile : e.mobileMasked}
        </span>
      ),
    },
    email: {
      key: 'email',
      header: COLUMN_LABELS.email,
      sortType: 'text',
      filterType: 'text',
      sortValue: (e) => e.email,
      filterValue: (e) => e.email,
      render: (e) => <span>{e.email}</span>,
    },
    designation: {
      key: 'designation',
      header: COLUMN_LABELS.designation,
      sortType: 'text',
      filterType: 'text',
      sortValue: (e) => e.designation || e.jobTitle || '',
      filterValue: (e) => e.designation || e.jobTitle || '',
      render: (e) => <span>{e.designation || e.jobTitle || '—'}</span>,
    },
    employeeType: {
      key: 'employeeType',
      header: COLUMN_LABELS.employeeType,
      sortType: 'text',
      filterType: 'select',
      sortValue: (e) => e.employeeType || 'TDC',
      filterValue: (e) => e.employeeType || 'TDC',
      render: (e) => <span>{e.employeeType || 'TDC'}</span>,
    },
    photoStatus: {
      key: 'photoStatus',
      header: COLUMN_LABELS.photoStatus,
      sortType: 'text',
      filterType: 'select',
      sortValue: (e) => e.photoStatus || 'none',
      filterValue: (e) => e.photoStatus || 'none',
      render: (e) => <span className={styles.monoCell}>{e.photoStatus || 'none'}</span>,
    },
    consent: {
      key: 'consent',
      header: COLUMN_LABELS.consent,
      sortType: 'date',
      filterType: 'date',
      sortValue: (e) => e.consentRecordedAtUtc,
      filterValue: (e) => e.consentRecordedAtUtc?.slice(0, 10) || '',
      searchValue: (e) => `${e.consentVersion} ${e.consentRecordedAtUtc?.slice(0, 10) || ''}`,
      render: (e) => <span className={styles.monoCell}>{e.consentVersion} · {e.consentRecordedAtUtc.slice(0, 10)}</span>,
    },
    active: {
      key: 'active',
      header: COLUMN_LABELS.active,
      sortType: 'text',
      filterType: 'select',
      sortValue: (e) => (e.active ? 'Active' : 'Inactive'),
      filterValue: (e) => (e.active ? 'Active' : 'Inactive'),
      render: (e) => (
        <StatusChip
          tone={e.active ? 'green' : 'neutral'}
          label={e.active ? (lang === 'ar' ? 'نشط' : 'Active') : lang === 'ar' ? 'غير نشط' : 'Inactive'}
        />
      ),
    },
  };

  const columns: Column<EmployeeDTO>[] = [
    ...orderedVisibleKeys.map((k) => columnDefs[k]).filter(Boolean),
    {
      key: 'actions',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (e) => (
        <div className={styles.iconActionGroup}>
          <button
            type="button"
            className={styles.iconActionBtn}
            title={lang === 'ar' ? 'عرض تفاصيل الموظف' : 'View employee details'}
            aria-label={lang === 'ar' ? 'عرض تفاصيل الموظف' : 'View employee details'}
            onClick={() => goToEmployee(e)}
          >
            <Eye size={15} aria-hidden="true" />
          </button>
          {canWrite && (
            <>
              <button
                type="button"
                className={styles.iconActionBtn}
                title={lang === 'ar' ? 'نقل لمشروع آخر' : 'Transfer to another project'}
                aria-label={lang === 'ar' ? 'نقل لمشروع آخر' : 'Transfer to another project'}
                onClick={() => goToEmployee(e, true)}
              >
                <ArrowRightLeft size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={styles.iconActionBtn}
                title={lang === 'ar' ? 'تعديل ملف الموظف' : 'Edit employee profile'}
                aria-label={lang === 'ar' ? 'تعديل ملف الموظف' : 'Edit employee profile'}
                onClick={() => goToEmployee(e)}
              >
                <Pencil size={15} aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      ),
    },
  ];

  const totalPages = Math.max(1, Math.ceil(directoryItems.length / pageSize));
  const safePageIndex = Math.min(pageIndex, totalPages);
  const pagedEmployees = directoryItems.slice((safePageIndex - 1) * pageSize, safePageIndex * pageSize);

  const photoReviewColumns: Column<PhotoReviewItemDTO>[] = [
    {
      key: 'emp',
      header: t.employee,
      sortType: 'text',
      filterType: 'text',
      sortValue: (p) => p.fullName,
      filterValue: (p) => `${p.fullName} ${p.employeeCode || p.userId} ${p.department}`,
      render: (p) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <EmployeeAvatar name={p.fullName} photoUrl={p.pendingPhotoUrl || p.processedPhotoUrl} photoStatus={p.photoStatus} size="sm" />
          <div>
            <div>{p.fullName}</div>
            <div className={styles.moduleMeta}>{p.employeeCode || p.userId} · {p.department}</div>
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      header: t.status,
      sortType: 'text',
      filterType: 'select',
      sortValue: (p) => p.photoStatus,
      filterValue: (p) => p.photoStatus,
      render: (p) => (
        <div>
          <StatusText
            tone={p.photoStatus === 'pending_hr' ? 'warning' : 'danger'}
            label={p.photoStatus.replace('_', ' ')}
          />
          {p.photoReviewComment && <div className={styles.moduleMeta}>{p.photoReviewComment}</div>}
        </div>
      ),
    },
    {
      key: 'act',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (p) => (
        <div className={styles.actionRow}>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              setPhotoTarget({
                userId: p.userId,
                name: p.fullName,
                currentPhotoUrl: p.pendingPhotoUrl || p.processedPhotoUrl,
              })
            }
          >
            Reprocess / Replace
          </Button>
          {p.pendingPhotoUrl && (
            <>
              <Button size="sm" onClick={() => void handlePhotoDecision(p.userId, 'approve')}>
                {t.approve}
              </Button>
              <Button size="sm" variant="danger" onClick={() => void handlePhotoDecision(p.userId, 'reject')}>
                {t.reject}
              </Button>
            </>
          )}
        </div>
      ),
    },
  ];



  const reviewColumns: Column<MobileProfileReviewItemDTO>[] = [
    {
      key: 'emp',
      header: t.employee,
      sortType: 'text',
      filterType: 'text',
      sortValue: (r) => r.fullNameEn || r.employeeId,
      filterValue: (r) => `${r.fullNameEn || ''} ${r.fullNameAr || ''} ${r.employeeId} ${r.department}`,
      render: (r) => (
        <div>
          <div>{r.fullNameEn || r.employeeId}</div>
          <div className={styles.moduleMeta}>
            {r.fullNameAr ? `${r.fullNameAr} · ` : ''}
            {r.employeeId} · {r.department}
          </div>
        </div>
      ),
    },
    {
      key: 'docs',
      header: t.uploadedDocumentsLabel,
      numeric: true,
      sortType: 'number',
      filterType: 'text',
      sortValue: (r) => r.documents.length,
      filterValue: (r) => String(r.documents.length),
      render: (r) => <span className={styles.monoCell}>{r.documents.length}</span>,
    },
    {
      key: 'status',
      header: t.status,
      sortType: 'text',
      filterType: 'select',
      sortValue: (r) => r.submissionStatus,
      filterValue: (r) => r.submissionStatus,
      render: (r) => (
        <StatusText
          tone={
            r.submissionStatus === 'Approved'
              ? 'success'
              : r.submissionStatus === 'Rejected'
                ? 'danger'
                : r.submissionStatus === 'Submitted' || r.submissionStatus === 'ChangesRequested'
                  ? 'warning'
                  : 'neutral'
          }
          label={r.submissionStatus}
        />
      ),
    },
    {
      key: 'action',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (r) => (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setActiveReview(r);
            setReviewComment(r.latestHrComment || '');
          }}
        >
          {t.reviewProfileAction}
        </Button>
      ),
    },
  ];

  const activeCount = directoryItems.filter((e) => e.active).length;
  const submittedReviewsCount = reviews.filter((r) => r.submissionStatus === 'Submitted').length;

  return (
    <div className={styles.pageStack}>
      <PageHeader
        title={t.employees}
        subtitle={
          lang === 'ar'
            ? `${directoryItems.length} موظف · ${activeCount} نشط`
            : `${directoryItems.length} employees · ${activeCount} active`
        }
        actions={
          canWrite ? (
            <Button onClick={() => setModalOpen(true)}>{t.addEmployee}</Button>
          ) : undefined
        }
      />

      <div className={styles.kpiRow4}>
        <StaggerItem index={0}>
          <MetricCard
            label={lang === 'ar' ? 'إجمالي الموظفين' : 'Total employees'}
            value={directoryItems.length}
            icon={<Users size={16} />}
          />
        </StaggerItem>
        <StaggerItem index={1}>
          <MetricCard
            label={lang === 'ar' ? 'الموظفون النشطون' : 'Active'}
            value={activeCount}
            icon={<UserCheck size={16} />}
          />
        </StaggerItem>
        <StaggerItem index={2}>
          <MetricCard
            label={lang === 'ar' ? 'مراجعات الصور' : 'Photo reviews'}
            value={isHrOrAdmin ? photoReviews.length : '—'}
            icon={<Eye size={16} />}
          />
        </StaggerItem>
        <StaggerItem index={3}>
          <MetricCard
            label={lang === 'ar' ? 'تحديثات الملف' : 'Profile reviews'}
            value={isHrOrAdmin ? submittedReviewsCount : '—'}
            icon={<FileWarning size={16} />}
          />
        </StaggerItem>
      </div>

      <Card
        title={tab === 'directory' ? t.employees : tab === 'photos' ? (lang === 'ar' ? 'مراجعة الصور' : 'Photo Reviews') : t.mobileProfileReviewsTitle}
        action={
          isHrOrAdmin ? (
            <Tabs
              value={tab}
              onChange={setTab}
              options={[
                { value: 'directory', label: t.employees, count: directoryItems.length },
                { value: 'photos', label: lang === 'ar' ? 'مراجعة الصور' : 'Photo Reviews', count: photoReviews.length },
                { value: 'reviews', label: t.mobileProfileReviewsTitle, count: submittedReviewsCount },
              ]}
            />
          ) : undefined
        }
      >
        {error && <div className={`${styles.errorBox} ${styles.spacedNotice}`}>{error}</div>}
        {notice && <div className={`${styles.successBox} ${styles.spacedNotice}`}>{notice}</div>}

        {tab === 'directory' && (
          <>
            <div className={styles.toolbar}>
              <div className={styles.toolbarGroup}>
                <div className={styles.popoverAnchor}>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setColumnsOpen((v) => !v);
                      setSiteFilterOpen(false);
                      setDeptFilterOpen(false);
                    }}
                  >
                    Columns ({orderedVisibleKeys.length})
                  </Button>
                  {columnsOpen && (
                    <div className={styles.popoverPanel}>
                      <div className={styles.popoverHeaderRow}>
                        <span>Show &amp; Reorder Columns</span>
                        <Button size="sm" variant="secondary" onClick={() => void handleResetColumns()}>
                          Reset
                        </Button>
                      </div>
                      {columnOrder.map((key) => {
                        const checked = visibleColumns.includes(key);
                        return (
                          <div
                            key={key}
                            className={styles.draggableColRow}
                            draggable
                            onDragStart={() => setDragColKey(key)}
                            onDragOver={(ev) => ev.preventDefault()}
                            onDrop={() => {
                              if (dragColKey) reorderColumns(dragColKey, key);
                              setDragColKey(null);
                            }}
                          >
                            <label className={styles.checkboxRow} style={{ flex: 1 }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleColumnVisible(key)}
                              />
                              <span>{COLUMN_LABELS[key] || key}</span>
                            </label>
                            <div style={{ display: 'inline-flex', gap: 2 }}>
                              <Button size="sm" variant="secondary" onClick={() => nudgeColumn(key, -1)}>
                                ↑
                              </Button>
                              <Button size="sm" variant="secondary" onClick={() => nudgeColumn(key, 1)}>
                                ↓
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {viewMode === 'tiles' && (
                  <input
                    type="search"
                    className={styles.searchInput}
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      onSearch(e.target.value);
                    }}
                    placeholder={t.searchEmployeesPlaceholder}
                  />
                )}

                <div className={styles.popoverAnchor}>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setSiteFilterOpen((v) => !v);
                      setDeptFilterOpen(false);
                      setColumnsOpen(false);
                    }}
                  >
                    {selectedSiteIds.length > 0 ? `Projects (${selectedSiteIds.length})` : 'Projects: All'}
                  </Button>
                  {siteFilterOpen && (
                    <div className={styles.popoverPanel}>
                      <div className={styles.popoverHeaderRow}>
                        <span>Projects</span>
                        <Button size="sm" variant="secondary" onClick={() => setSelectedSiteIds([])}>
                          Clear
                        </Button>
                      </div>
                      {workSites.map((ws) => (
                        <label key={ws.id} className={styles.checkboxRow}>
                          <input
                            type="checkbox"
                            checked={selectedSiteIds.includes(ws.id)}
                            onChange={(e) =>
                              setSelectedSiteIds((prev) =>
                                e.target.checked ? [...prev, ws.id] : prev.filter((id) => id !== ws.id),
                              )
                            }
                          />
                          <span>{ws.name}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>

                <div className={styles.popoverAnchor}>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setDeptFilterOpen((v) => !v);
                      setSiteFilterOpen(false);
                      setColumnsOpen(false);
                    }}
                  >
                    {selectedDepartments.length > 0 ? `Depts (${selectedDepartments.length})` : 'Departments: All'}
                  </Button>
                  {deptFilterOpen && (
                    <div className={styles.popoverPanel}>
                      <div className={styles.popoverHeaderRow}>
                        <span>Departments</span>
                        <Button size="sm" variant="secondary" onClick={() => setSelectedDepartments([])}>
                          Clear
                        </Button>
                      </div>
                      {distinctDepartments.map((dept) => (
                        <label key={dept} className={styles.checkboxRow}>
                          <input
                            type="checkbox"
                            checked={selectedDepartments.includes(dept)}
                            onChange={(e) =>
                              setSelectedDepartments((prev) =>
                                e.target.checked ? [...prev, dept] : prev.filter((d) => d !== dept),
                              )
                            }
                          />
                          <span>{dept}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className={styles.actionRow}>
                <Tabs
                  value={viewMode}
                  onChange={setViewMode}
                  options={[
                    { value: 'table', label: 'Table' },
                    { value: 'tiles', label: 'Tiles' },
                  ]}
                />
                <Button variant="secondary" size="sm" onClick={() => void handleExportEmployees()}>
                  {t.exportCsv}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setPdfOpen(true)}>
                  PDF (B&amp;W)
                </Button>
                {canWrite && (
                  <Button onClick={() => setModalOpen(true)}>{t.addEmployee}</Button>
                )}
              </div>
            </div>

            {viewMode === 'table' ? (
              <Table
                tableId="employees-directory"
                userId={user.userId}
                columns={columns}
                rows={directoryItems}
                rowKey={(e) => e.id}
                emptyText={t.emptyState}
                loading={loading || directoryLoading}
                loadingText={t.loading}
                searchPlaceholder={t.searchEmployeesPlaceholder}
              />
            ) : (
              <div className={styles.tileGrid}>
                {pagedEmployees.length === 0 ? (
                  <div className={styles.moduleMeta}>{t.emptyState}</div>
                ) : (
                  pagedEmployees.map((e) => (
                    <div key={e.id} className={styles.tileCard}>
                      <div className={styles.tileHeaderRow}>
                        <EmployeeAvatar name={e.fullName} photoUrl={e.processedPhotoUrl} photoStatus={e.photoStatus} size="sm" />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className={styles.tileName}>{e.fullName}</div>
                          <div className={styles.moduleMeta}>
                            {e.employeeCode || e.userId} · {e.workSiteName || siteNameMap.get(e.workSiteId) || e.workSiteId || (lang === 'ar' ? 'بدون مشروع' : 'No project')}
                          </div>
                        </div>
                        <StatusChip
                          tone={e.active ? 'green' : 'neutral'}
                          label={e.active ? (lang === 'ar' ? 'نشط' : 'Active') : lang === 'ar' ? 'غير نشط' : 'Inactive'}
                          icon="none"
                        />
                      </div>
                      <div className={styles.moduleMeta}>
                        {e.department} / {e.role} · {canViewSensitive && e.nationalId ? e.nationalId : e.nationalIdMasked}
                      </div>
                      <div className={styles.moduleMeta}>
                        {canUnmaskPhone && e.mobile ? e.mobile : e.mobileMasked}
                      </div>
                      <div className={styles.iconActionGroup}>
                        <button
                          type="button"
                          className={styles.iconActionBtn}
                          title={lang === 'ar' ? 'عرض تفاصيل الموظف' : 'View employee details'}
                          aria-label={lang === 'ar' ? 'عرض تفاصيل الموظف' : 'View employee details'}
                          onClick={() => goToEmployee(e)}
                        >
                          <Eye size={15} aria-hidden="true" />
                        </button>
                        {canWrite && (
                          <>
                            <button
                              type="button"
                              className={styles.iconActionBtn}
                              title={lang === 'ar' ? 'نقل لمشروع آخر' : 'Transfer to another project'}
                              aria-label={lang === 'ar' ? 'نقل لمشروع آخر' : 'Transfer to another project'}
                              onClick={() => goToEmployee(e, true)}
                            >
                              <ArrowRightLeft size={15} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className={styles.iconActionBtn}
                              title={lang === 'ar' ? 'تعديل ملف الموظف' : 'Edit employee profile'}
                              aria-label={lang === 'ar' ? 'تعديل ملف الموظف' : 'Edit employee profile'}
                              onClick={() => goToEmployee(e)}
                            >
                              <Pencil size={15} aria-hidden="true" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {viewMode === 'tiles' && (
              <div className={styles.paginationBar}>
                <div>
                  Showing {pagedEmployees.length} of {directoryItems.length} employee(s)
                </div>
                <div className={styles.actionRow}>
                  <select
                    className={styles.selectInput}
                    aria-label="Records per page"
                    value={pageSize}
                    onChange={(e) => {
                      const saved = saveStoredPageSize('employees-directory', Number(e.target.value), user.userId);
                      setPageSize(saved);
                    }}
                  >
                    {PAGE_SIZE_OPTIONS.map((sz) => (
                      <option key={sz} value={sz}>
                        {sz} / page
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={safePageIndex <= 1}
                    onClick={() => setPageIndex((p) => Math.max(1, p - 1))}
                  >
                    Prev
                  </Button>
                  <span className={styles.monoCell}>
                    Page {safePageIndex} / {totalPages}
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={safePageIndex >= totalPages}
                    onClick={() => setPageIndex((p) => Math.min(totalPages, p + 1))}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'photos' && (
          <Table
            tableId="employees-photo-reviews"
            userId={user.userId}
            columns={photoReviewColumns}
            rows={photoReviews}
            rowKey={(p) => p.employeeId}
            emptyText="No photos pending HR review or marked needs review."
            loading={photoReviewsLoading}
            loadingText={t.loading}
          />
        )}

        {tab === 'reviews' && (
          <Table
            tableId="employees-profile-reviews"
            userId={user.userId}
            columns={reviewColumns}
            rows={reviews}
            rowKey={(r) => r.userId}
            emptyText={t.mobileProfileReviewsEmpty}
            loading={reviewsLoading}
            loadingText={t.loading}
          />
        )}
      </Card>



      <PdfViewerModal
        open={pdfOpen}
        onClose={() => setPdfOpen(false)}
        title="Employee Directory (Black & White PDF)"
        pdfPath={
          pdfOpen
            ? api.employeesPdfPath({
                q: query.trim() || undefined,
                workSiteIds: selectedSiteIds.length > 0 ? selectedSiteIds : undefined,
                departments: selectedDepartments.length > 0 ? selectedDepartments : undefined,
                sortBy,
                sortDir,
                columns: orderedVisibleKeys,
              })
            : null
        }
        filename={`employees-${new Date().toISOString().slice(0, 10)}.pdf`}
      />

      <Modal open={modalOpen} title={t.addEmployee} onClose={() => setModalOpen(false)}>
        <form className={styles.modalForm} onSubmit={handleCreate}>
          {error && <div className={styles.errorBox}>{error}</div>}
          <TextField id="emp-name" label={t.fullName} value={fullName} onChange={(e) => setFullName(e.target.value)} required />
          <div className={styles.twoCol}>
            <TextField id="emp-email" type="email" label={t.email} value={email} onChange={(e) => setEmail(e.target.value)} required />
            <SelectField id="emp-role" label={t.role} value={role} onChange={(e) => setRole(e.target.value)}>
              {activeRoleOptions.length > 0 ? (
                activeRoleOptions.map((r) => (
                  <option key={r.key} value={r.key}>
                    {lang === 'ar' ? r.nameAr : r.nameEn}
                  </option>
                ))
              ) : (
                <>
                  <option value="Employee">Employee</option>
                  <option value="ProjectAdmin">ProjectAdmin</option>
                  <option value="ProjectManager">ProjectManager</option>
                  <option value="Manager">Manager</option>
                  <option value="HR">HR</option>
                  <option value="CompanyAdmin">CompanyAdmin</option>
                </>
              )}
            </SelectField>
          </div>
          <div className={styles.twoCol}>
            <SelectField id="emp-type" label="Personnel Type" value={employeeType} onChange={(e) => setEmployeeType(e.target.value as 'TDC' | 'Contractor')}>
              <option value="TDC">TDC Employee (Eligible for Primary Asset Custody)</option>
              <option value="Contractor">Contractor Staff (Secondary Custody Only)</option>
            </SelectField>
            {employeeType === 'Contractor' && (
              <SelectField id="emp-contractor" label="Contractor Company" value={contractorId} onChange={(e) => setContractorId(e.target.value)}>
                <option value="">Select Contractor...</option>
                {contractors.map((c) => (
                  <option key={c.id} value={c.id}>{c.companyName}</option>
                ))}
              </SelectField>
            )}
          </div>
          <div className={styles.twoCol}>
            <TextField id="emp-dept" label={t.department} value={department} onChange={(e) => setDepartment(e.target.value)} required />
            <SelectField id="emp-site" label={t.selectWorkSite} value={workSiteId} onChange={(e) => setWorkSiteId(e.target.value)}>
              <option value="">{lang === 'ar' ? 'بدون مشروع (اختياري)' : 'No project (optional)'}</option>
              {workSites.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </SelectField>
          </div>
          {(role === 'ProjectAdmin' || role === 'ProjectManager' || activeRoleOptions.find((r) => r.key === role)?.projectScope === 'assigned') && (
            <div>
              <div className={styles.sectionHeading}>Assigned Projects ({role})</div>
              <div className={styles.dayGrid}>
                {workSites.map((ws) => (
                  <label key={ws.id} className={styles.dayChip}>
                    <input
                      type="checkbox"
                      checked={assignedProjectsDraft.includes(ws.id)}
                      onChange={(e) =>
                        setAssignedProjectsDraft((prev) =>
                          e.target.checked ? [...prev, ws.id] : prev.filter((id) => id !== ws.id),
                        )
                      }
                    />
                    <span>{ws.name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className={styles.twoCol}>
            <TextField id="emp-nid" label={t.nationalId} value={nationalId} onChange={(e) => setNationalId(e.target.value)} required />
            <TextField id="emp-mob" label={t.mobile} value={mobile} onChange={(e) => setMobile(e.target.value)} required />
          </div>
          <div className={styles.twoCol}>
            <TextField
              id="emp-code"
              label={t.employeeCode}
              value={employeeCode}
              onChange={(e) => setEmployeeCode(e.target.value)}
              placeholder="EMP-1042"
            />
            <TextField
              id="emp-pass"
              type="password"
              label={`${t.password} (optional login)`}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <label className={styles.checkboxRow}>
            <input type="checkbox" checked={consentAccepted} onChange={(e) => setConsentAccepted(e.target.checked)} required />
            <span>{t.consentLabel}</span>
          </label>
          <div className={styles.actionRow}>
            <Button type="submit">{t.save}</Button>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              {t.cancel}
            </Button>
          </div>
        </form>
      </Modal>



      <Modal
        open={Boolean(activeReview)}
        title={activeReview ? `${t.reviewProfileAction} · ${activeReview.fullNameEn}` : t.reviewProfileAction}
        onClose={() => setActiveReview(null)}
      >
        {activeReview && (
          <div className={styles.modalForm}>
            <div className={styles.dbStatusRow}>
              <div>
                <div>{activeReview.fullNameEn}</div>
                {activeReview.fullNameAr && <div className={styles.moduleMeta}>{activeReview.fullNameAr}</div>}
              </div>
              <StatusText
                tone={
                  activeReview.submissionStatus === 'Approved'
                    ? 'success'
                    : activeReview.submissionStatus === 'Rejected'
                      ? 'danger'
                      : 'warning'
                }
                label={activeReview.submissionStatus}
              />
            </div>

            {activeReview.documents.length > 0 && (
              <div>
                <div className={styles.sectionHeading}>{t.uploadedDocumentsLabel}</div>
                <div className={styles.moduleList}>
                  {activeReview.documents.map((doc) => (
                    <div key={doc.id} className={styles.moduleRow}>
                      <div>
                        <div className={styles.moduleName}>{doc.fileName}</div>
                        <div className={styles.moduleMeta}>
                          {doc.kind} · {doc.mimeType} · {Math.round(doc.sizeBytes / 1024)} KB
                        </div>
                      </div>
                      <span className={styles.monoCell}>{doc.kind}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label htmlFor="hr-profile-comment" className={styles.sectionHeading} style={{ display: 'block' }}>
                {t.hrCommentLabel}
              </label>
              <textarea
                id="hr-profile-comment"
                className={styles.reviewTextarea}
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                placeholder={t.hrCommentPlaceholder}
              />
            </div>

            <div className={styles.actionRow}>
              <Button disabled={reviewBusy} onClick={() => void handleReviewDecision('approve')}>
                {t.approve}
              </Button>
              <Button
                variant="secondary"
                disabled={reviewBusy}
                onClick={() => void handleReviewDecision('request_changes')}
              >
                {t.requestChangesAction}
              </Button>
              <Button variant="danger" disabled={reviewBusy} onClick={() => void handleReviewDecision('reject')}>
                {t.reject}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <PhotoPipelineModal
        open={Boolean(photoTarget)}
        targetUserId={photoTarget?.userId || 'me'}
        targetName={photoTarget?.name || ''}
        currentPhotoUrl={photoTarget?.currentPhotoUrl}
        canHrManage={isHrOrAdmin}
        onClose={() => setPhotoTarget(null)}
        onCompleted={() => {
          void loadPhotoReviews();
          onRefresh();
          void loadDirectory();
        }}
      />
    </div>
  );
}
