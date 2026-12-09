import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, type ApiError } from '../api/client';
import { EmployeeAvatar } from '../components/EmployeeAvatar';
import { PdfViewerModal } from '../components/PdfViewerModal';
import { PhotoPipelineModal } from '../components/PhotoPipelineModal';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextAreaField, TextField } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type {
  ContractorDTO,
  EmployeeDTO,
  MobileProfileReviewItemDTO,
  PhotoReviewItemDTO,
  Principal,
  SessionDeviceDTO,
  WorkSite,
} from '../types/api';
import { formatUtcTimestamp } from '../utils/format';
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
  const [workSiteId, setWorkSiteId] = useState(workSites[0]?.id || '');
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
  const [sortBy, setSortBy] = useState<string>('fullName');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [pageSize, setPageSize] = useState<number>(25);
  const [pageIndex, setPageIndex] = useState<number>(1);

  // Columns Chooser & Per-User Persisted Ordering
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<string[]>(DEFAULT_VISIBLE_COLUMNS);
  const [columnOrder, setColumnOrder] = useState<string[]>(ALL_COLUMN_KEYS);
  const [dragColKey, setDragColKey] = useState<string | null>(null);

  // Detail Drawer & B&W PDF Viewer
  const [detailTarget, setDetailTarget] = useState<EmployeeDTO | null>(null);
  const [pdfOpen, setPdfOpen] = useState(false);

  // Active roles & contractors
  const [activeRoleOptions, setActiveRoleOptions] = useState<Array<{ key: string; nameEn: string; nameAr: string; projectScope?: string }>>([]);
  const [contractors, setContractors] = useState<ContractorDTO[]>([]);

  // Edit role / project assignments modal (R7 + A6 Custody Guard)
  const [editTarget, setEditTarget] = useState<EmployeeDTO | null>(null);
  const [editRole, setEditRole] = useState('Employee');
  const [editEmployeeType, setEditEmployeeType] = useState<'TDC' | 'Contractor'>('TDC');
  const [editContractorId, setEditContractorId] = useState('');
  const [editSiteId, setEditSiteId] = useState('');
  const [editAssignedProjects, setEditAssignedProjects] = useState<string[]>([]);
  const [editBusy, setEditBusy] = useState(false);
  const [custodyMovePrompt, setCustodyMovePrompt] = useState<{
    code: 'CUSTODY_BLOCKED' | 'CUSTODY_REASON_REQUIRED';
    message: string;
    assets: NonNullable<ApiError['outstandingAssets']>;
  } | null>(null);
  const [projectMoveReason, setProjectMoveReason] = useState('');

  // Photo pipeline modal (R6)
  const [photoTarget, setPhotoTarget] = useState<{
    userId: string;
    name: string;
    currentPhotoUrl?: string | null;
  } | null>(null);
  const [photoReviews, setPhotoReviews] = useState<PhotoReviewItemDTO[]>([]);
  const [photoReviewsLoading, setPhotoReviewsLoading] = useState(false);

  const [resetResult, setResetResult] = useState<{
    employeeName: string;
    employeeCode?: string;
    temporaryPassword: string;
  } | null>(null);
  const [resetBusyId, setResetBusyId] = useState<string | null>(null);

  // HR/Admin per-employee device sessions modal state
  const [deviceTarget, setDeviceTarget] = useState<EmployeeDTO | null>(null);
  const [deviceRows, setDeviceRows] = useState<SessionDeviceDTO[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  // HR/Admin mobile profile review queue state
  const [reviews, setReviews] = useState<MobileProfileReviewItemDTO[]>([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [activeReview, setActiveReview] = useState<MobileProfileReviewItemDTO | null>(null);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);

  const canWrite = user.permissions.includes('*') || user.permissions.includes('employees:write');
  const canResetPwd = user.permissions.includes('*') || user.permissions.includes('auth:reset_password');
  const isHrOrAdmin = ['SuperAdmin', 'CompanyAdmin', 'HR'].includes(user.role);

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
        workSiteId: workSiteId || workSites[0]?.id || '',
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

  async function submitEmployeeUpdate(withReason?: string) {
    if (!editTarget) return;
    setEditBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.updateEmployee(editTarget.id, {
        role: editRole,
        workSiteId: editSiteId,
        assignedProjectIds:
          editRole === 'ProjectAdmin' || editRole === 'ProjectManager' || activeRoleOptions.find((r) => r.key === editRole)?.projectScope === 'assigned'
            ? editAssignedProjects
            : [editSiteId],
        employeeType: editEmployeeType,
        contractorId: editEmployeeType === 'Contractor' ? editContractorId || null : null,
        ...(withReason ? { projectMoveReason: withReason } : {}),
      });
      setNotice(`Updated role & project assignments for ${editTarget.fullName}.`);
      setEditTarget(null);
      setCustodyMovePrompt(null);
      setProjectMoveReason('');
      onRefresh();
      void loadDirectory();
    } catch (err) {
      const apiErr = err as ApiError;
      if (
        (apiErr.code === 'CUSTODY_BLOCKED' || apiErr.code === 'CUSTODY_REASON_REQUIRED') &&
        apiErr.outstandingAssets
      ) {
        setCustodyMovePrompt({
          code: apiErr.code,
          message: apiErr.message,
          assets: apiErr.outstandingAssets,
        });
      } else {
        setError(apiErr.message || 'Failed to update role/project assignment');
      }
    } finally {
      setEditBusy(false);
    }
  }

  async function handleSaveAssignment(e: FormEvent) {
    e.preventDefault();
    await submitEmployeeUpdate();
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

  async function handleResetPassword(emp: EmployeeDTO) {
    setResetBusyId(emp.id);
    setError(null);
    try {
      const res = await api.resetEmployeePassword(emp.id);
      setResetResult({
        employeeName: emp.fullName,
        employeeCode: res.employeeCode || emp.employeeCode,
        temporaryPassword: res.temporaryPassword,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password reset failed');
    } finally {
      setResetBusyId(null);
    }
  }

  async function openEmployeeDevices(emp: EmployeeDTO) {
    setDeviceTarget(emp);
    setDeviceRows([]);
    setDevicesLoading(true);
    setError(null);
    try {
      const res = await api.employeeSessions(emp.id);
      setDeviceRows(res.devices);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load employee device sessions');
    } finally {
      setDevicesLoading(false);
    }
  }

  async function handleRevokeEmployeeSession(sessionId: string) {
    if (!deviceTarget) return;
    setRevokingId(sessionId);
    setError(null);
    try {
      await api.revokeEmployeeSession(deviceTarget.id, sessionId);
      const res = await api.employeeSessions(deviceTarget.id);
      setDeviceRows(res.devices);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke session');
    } finally {
      setRevokingId(null);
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

  function handleSortHeader(field: string) {
    if (sortBy === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortDir('asc');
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
      header: (
        <button type="button" className={styles.sortableHeaderBtn} onClick={() => handleSortHeader('employeeCode')}>
          {COLUMN_LABELS.employeeCode} {sortBy === 'employeeCode' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
        </button>
      ),
      render: (e) => <span className={styles.monoCell}>{e.employeeCode || e.userId}</span>,
    },
    fullName: {
      key: 'fullName',
      header: (
        <button type="button" className={styles.sortableHeaderBtn} onClick={() => handleSortHeader('fullName')}>
          {COLUMN_LABELS.fullName} {sortBy === 'fullName' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
        </button>
      ),
      render: (e) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <EmployeeAvatar name={e.fullName} photoUrl={e.processedPhotoUrl} photoStatus={e.photoStatus} size="sm" />
          <div>
            <button
              type="button"
              className={styles.sortableHeaderBtn}
              onClick={() => setDetailTarget(e)}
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
      header: (
        <button type="button" className={styles.sortableHeaderBtn} onClick={() => handleSortHeader('projectName')}>
          {COLUMN_LABELS.workSiteName} {sortBy === 'projectName' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
        </button>
      ),
      render: (e) => {
        const name = e.workSiteName || siteNameMap.get(e.workSiteId) || e.workSiteId;
        const count = e.assignedProjectIds?.length || 1;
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
      header: (
        <button type="button" className={styles.sortableHeaderBtn} onClick={() => handleSortHeader('department')}>
          {COLUMN_LABELS.departmentRole} {sortBy === 'department' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
        </button>
      ),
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
      render: (e) => (
        <span className={styles.monoCell}>
          {canViewSensitive && e.nationalId ? e.nationalId : e.nationalIdMasked}
        </span>
      ),
    },
    mobile: {
      key: 'mobile',
      header: COLUMN_LABELS.mobile,
      render: (e) => (
        <span className={styles.monoCell}>
          {canUnmaskPhone && e.mobile ? e.mobile : e.mobileMasked}
        </span>
      ),
    },
    email: {
      key: 'email',
      header: COLUMN_LABELS.email,
      render: (e) => <span>{e.email}</span>,
    },
    designation: {
      key: 'designation',
      header: COLUMN_LABELS.designation,
      render: (e) => <span>{e.designation || e.jobTitle || '—'}</span>,
    },
    employeeType: {
      key: 'employeeType',
      header: COLUMN_LABELS.employeeType,
      render: (e) => <span>{e.employeeType || 'TDC'}</span>,
    },
    photoStatus: {
      key: 'photoStatus',
      header: COLUMN_LABELS.photoStatus,
      render: (e) => <span className={styles.monoCell}>{e.photoStatus || 'none'}</span>,
    },
    consent: {
      key: 'consent',
      header: COLUMN_LABELS.consent,
      render: (e) => <span className={styles.monoCell}>{e.consentVersion} · {e.consentRecordedAtUtc.slice(0, 10)}</span>,
    },
    active: {
      key: 'active',
      header: COLUMN_LABELS.active,
      render: (e) => <StatusText tone={e.active ? 'success' : 'neutral'} label={e.active ? 'Active' : 'Inactive'} />,
    },
  };

  const columns: Column<EmployeeDTO>[] = [
    ...orderedVisibleKeys.map((k) => columnDefs[k]).filter(Boolean),
    {
      key: 'actions',
      header: t.actions,
      render: (e) => (
        <div className={styles.actionRow}>
          {onOpenEmployeeInfo && (
            <Button size="sm" variant="secondary" onClick={() => onOpenEmployeeInfo(e)} title="Employee Information">
              i
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => setDetailTarget(e)}>
            Details
          </Button>
          {canWrite && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setEditTarget(e);
                setEditRole(e.role);
                setEditEmployeeType(e.employeeType || 'TDC');
                setEditContractorId(e.contractorId || '');
                setEditSiteId(e.workSiteId || workSites[0]?.id || '');
                setEditAssignedProjects(
                  e.assignedProjectIds && e.assignedProjectIds.length > 0
                    ? e.assignedProjectIds
                    : e.workSiteId
                      ? [e.workSiteId]
                      : [],
                );
                setCustodyMovePrompt(null);
                setProjectMoveReason('');
              }}
            >
              Projects
            </Button>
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

  const deviceColumns: Column<SessionDeviceDTO>[] = [
    {
      key: 'device',
      header: 'Device',
      render: (d) => (
        <div>
          <div>{d.deviceLabel}</div>
          <div className={styles.moduleMeta}>
            {d.sessionKind === 'mobile' ? `Mobile · ${d.platform || 'device'}` : 'Web'} · {d.ipAddress}
          </div>
        </div>
      ),
    },
    {
      key: 'last',
      header: 'Last Active (UTC)',
      numeric: true,
      render: (d) => <span className={styles.monoCell}>{formatUtcTimestamp(d.lastSeenAtUtc)}</span>,
    },
    {
      key: 'status',
      header: t.status,
      render: (d) => (
        <StatusText tone={d.revoked ? 'danger' : 'success'} label={d.revoked ? 'Revoked' : 'Active'} />
      ),
    },
    {
      key: 'act',
      header: t.actions,
      render: (d) =>
        !d.revoked ? (
          <Button
            size="sm"
            variant="danger"
            disabled={revokingId === d.id}
            onClick={() => void handleRevokeEmployeeSession(d.id)}
          >
            {t.revokeSession}
          </Button>
        ) : (
          '—'
        ),
    },
  ];

  const reviewColumns: Column<MobileProfileReviewItemDTO>[] = [
    {
      key: 'emp',
      header: t.employee,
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
      render: (r) => <span className={styles.monoCell}>{r.documents.length}</span>,
    },
    {
      key: 'status',
      header: t.status,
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

  return (
    <>
      <Card
        title={t.employees}
        action={
          isHrOrAdmin ? (
            <Tabs
              value={tab}
              onChange={setTab}
              options={[
                { value: 'directory', label: t.employees },
                { value: 'photos', label: `Photo Reviews (${photoReviews.length})` },
                { value: 'reviews', label: `${t.mobileProfileReviewsTitle} (${reviews.filter((r) => r.submissionStatus === 'Submitted').length})` },
              ]}
            />
          ) : undefined
        }
      >
        {error && <div className={styles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={styles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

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
                columns={columns}
                rows={pagedEmployees}
                rowKey={(e) => e.id}
                emptyText={t.emptyState}
                loading={loading || directoryLoading}
                loadingText={t.loading}
              />
            ) : (
              <div className={styles.tileGrid}>
                {pagedEmployees.length === 0 ? (
                  <div className={styles.moduleMeta}>{t.emptyState}</div>
                ) : (
                  pagedEmployees.map((e) => (
                    <div
                      key={e.id}
                      className={`${styles.tileCard} ${detailTarget?.id === e.id ? styles.tileCardSelected : ''}`}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <EmployeeAvatar name={e.fullName} photoUrl={e.processedPhotoUrl} photoStatus={e.photoStatus} size="sm" />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontWeight: 700, fontSize: 14 }}>{e.fullName}</div>
                          <div className={styles.moduleMeta}>
                            {e.employeeCode || e.userId} · {e.workSiteName || siteNameMap.get(e.workSiteId) || e.workSiteId}
                          </div>
                        </div>
                      </div>
                      <div className={styles.moduleMeta}>
                        {e.department} / {e.role} · {canViewSensitive && e.nationalId ? e.nationalId : e.nationalIdMasked}
                      </div>
                      <div className={styles.moduleMeta}>
                        {canUnmaskPhone && e.mobile ? e.mobile : e.mobileMasked}
                      </div>
                      <div className={styles.actionRow}>
                        {onOpenEmployeeInfo && (
                          <Button size="sm" variant="secondary" onClick={() => onOpenEmployeeInfo(e)} title="Employee Information">
                            i
                          </Button>
                        )}
                        <Button size="sm" variant="secondary" onClick={() => setDetailTarget(e)}>
                          Details
                        </Button>
                        {canWrite && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setEditTarget(e);
                              setEditRole(e.role);
                              setEditEmployeeType(e.employeeType || 'TDC');
                              setEditContractorId(e.contractorId || '');
                              setEditSiteId(e.workSiteId || workSites[0]?.id || '');
                              setEditAssignedProjects(
                                e.assignedProjectIds && e.assignedProjectIds.length > 0
                                  ? e.assignedProjectIds
                                  : e.workSiteId
                                    ? [e.workSiteId]
                                    : [],
                              );
                              setCustodyMovePrompt(null);
                              setProjectMoveReason('');
                            }}
                          >
                            Projects
                          </Button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            <div className={styles.paginationBar}>
              <div>
                Showing {pagedEmployees.length} of {directoryItems.length} employee(s)
              </div>
              <div className={styles.actionRow}>
                <select
                  className={styles.selectInput}
                  aria-label="Rows per page"
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value) || 25)}
                >
                  <option value={15}>15 / page</option>
                  <option value={25}>25 / page</option>
                  <option value={50}>50 / page</option>
                  <option value={100}>100 / page</option>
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
          </>
        )}

        {tab === 'photos' && (
          <Table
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
            columns={reviewColumns}
            rows={reviews}
            rowKey={(r) => r.userId}
            emptyText={t.mobileProfileReviewsEmpty}
            loading={reviewsLoading}
            loadingText={t.loading}
          />
        )}
      </Card>

      {detailTarget && (
        <div
          className={styles.drawerBackdrop}
          onClick={() => setDetailTarget(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Employee Details"
        >
          <div className={styles.drawerPanel} onClick={(ev) => ev.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <EmployeeAvatar
                  name={detailTarget.fullName}
                  photoUrl={detailTarget.processedPhotoUrl}
                  photoStatus={detailTarget.photoStatus}
                  size="md"
                />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{detailTarget.fullName}</div>
                  {detailTarget.fullNameAr && <div className={styles.moduleMeta}>{detailTarget.fullNameAr}</div>}
                  <div className={styles.moduleMeta}>
                    {detailTarget.employeeCode || detailTarget.userId} · {detailTarget.email}
                  </div>
                </div>
              </div>
              <Button size="sm" variant="secondary" onClick={() => setDetailTarget(null)}>
                Close
              </Button>
            </div>

            <div className={styles.dbStatusRow}>
              <span className={styles.moduleMeta}>Project</span>
              <span>{detailTarget.workSiteName || siteNameMap.get(detailTarget.workSiteId) || detailTarget.workSiteId}</span>
            </div>
            <div className={styles.dbStatusRow}>
              <span className={styles.moduleMeta}>Department / Role</span>
              <span>{detailTarget.department} · {detailTarget.role}</span>
            </div>
            <div className={styles.dbStatusRow}>
              <span className={styles.moduleMeta}>Personnel Type</span>
              <span>{detailTarget.employeeType || 'TDC'}</span>
            </div>
            <div className={styles.dbStatusRow}>
              <span className={styles.moduleMeta}>Iqama / National ID</span>
              <span className={styles.monoCell}>
                {canViewSensitive && detailTarget.nationalId ? detailTarget.nationalId : detailTarget.nationalIdMasked}
              </span>
            </div>
            <div className={styles.dbStatusRow}>
              <span className={styles.moduleMeta}>Mobile</span>
              <span className={styles.monoCell}>
                {canUnmaskPhone && detailTarget.mobile ? detailTarget.mobile : detailTarget.mobileMasked}
              </span>
            </div>
            <div className={styles.dbStatusRow}>
              <span className={styles.moduleMeta}>Designation</span>
              <span>{detailTarget.designation || detailTarget.jobTitle || '—'}</span>
            </div>
            <div className={styles.dbStatusRow}>
              <span className={styles.moduleMeta}>Consent</span>
              <span className={styles.monoCell}>
                {detailTarget.consentVersion} · {detailTarget.consentRecordedAtUtc.slice(0, 10)}
              </span>
            </div>

            <div className={styles.actionRow}>
              {(isHrOrAdmin || detailTarget.userId === user.userId) && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    setPhotoTarget({
                      userId: detailTarget.userId,
                      name: detailTarget.fullName,
                      currentPhotoUrl: detailTarget.processedPhotoUrl,
                    })
                  }
                >
                  Photo
                </Button>
              )}
              {isHrOrAdmin && (
                <Button size="sm" variant="secondary" onClick={() => void openEmployeeDevices(detailTarget)}>
                  {t.employeeDevicesBtn}
                </Button>
              )}
              {canResetPwd && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={resetBusyId === detailTarget.id}
                  onClick={() => void handleResetPassword(detailTarget)}
                >
                  {t.resetPasswordHr}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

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
            <SelectField id="emp-site" label={t.selectWorkSite} value={workSiteId || workSites[0]?.id || ''} onChange={(e) => setWorkSiteId(e.target.value)}>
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
        open={Boolean(editTarget)}
        title={editTarget ? `Role & Project Assignments · ${editTarget.fullName}` : ''}
        onClose={() => setEditTarget(null)}
      >
        {editTarget && (
          <form className={styles.modalForm} onSubmit={handleSaveAssignment}>
            <SelectField id="edit-role" label={t.role} value={editRole} onChange={(e) => setEditRole(e.target.value)}>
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
            <div className={styles.twoCol}>
              <SelectField id="edit-type" label="Personnel Type" value={editEmployeeType} onChange={(e) => setEditEmployeeType(e.target.value as 'TDC' | 'Contractor')}>
                <option value="TDC">TDC Employee</option>
                <option value="Contractor">Contractor Staff</option>
              </SelectField>
              {editEmployeeType === 'Contractor' && (
                <SelectField id="edit-contractor" label="Contractor Company" value={editContractorId} onChange={(e) => setEditContractorId(e.target.value)}>
                  <option value="">Select Contractor...</option>
                  {contractors.map((c) => (
                    <option key={c.id} value={c.id}>{c.companyName}</option>
                  ))}
                </SelectField>
              )}
            </div>
            <SelectField id="edit-site" label="Primary Project / Site" value={editSiteId} onChange={(e) => setEditSiteId(e.target.value)}>
              {workSites.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
            </SelectField>
            {(editRole === 'ProjectAdmin' || editRole === 'ProjectManager' || activeRoleOptions.find((r) => r.key === editRole)?.projectScope === 'assigned') && (
              <div>
                <div className={styles.sectionHeading}>Assigned Projects (Server-Enforced Scope)</div>
                <div className={styles.dayGrid}>
                  {workSites.map((ws) => (
                    <label key={ws.id} className={styles.dayChip}>
                      <input
                        type="checkbox"
                        checked={editAssignedProjects.includes(ws.id)}
                        onChange={(e) =>
                          setEditAssignedProjects((prev) =>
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

            {custodyMovePrompt && (
              <div className={styles.errorBox}>
                <div style={{ fontWeight: 700, marginBottom: 4 }}>{custodyMovePrompt.message}</div>
                <ul style={{ margin: '4px 0 8px 18px', fontSize: 12 }}>
                  {custodyMovePrompt.assets.map((oa) => (
                    <li key={oa.id}>
                      <strong>{oa.assetTag}</strong> — {oa.description} ({oa.custodyNumber})
                    </li>
                  ))}
                </ul>
                {custodyMovePrompt.code === 'CUSTODY_REASON_REQUIRED' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <TextAreaField
                      id="emp-move-reason"
                      label="Project Move Reason (required by company policy)"
                      value={projectMoveReason}
                      onChange={(e) => setProjectMoveReason(e.target.value)}
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={editBusy || !projectMoveReason.trim()}
                      onClick={() => void submitEmployeeUpdate(projectMoveReason.trim())}
                    >
                      Confirm Project Move with Reason
                    </Button>
                  </div>
                ) : (
                  <div style={{ fontSize: 12 }}>
                    Return active asset custody from Deploy &amp; Handover before moving this employee to another project.
                  </div>
                )}
              </div>
            )}

            <div className={styles.actionRow}>
              <Button type="submit" disabled={editBusy}>
                {editBusy ? 'Saving...' : t.save}
              </Button>
              <Button type="button" variant="secondary" onClick={() => setEditTarget(null)}>
                {t.cancel}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={Boolean(resetResult)} title={t.resetPasswordHr} onClose={() => setResetResult(null)}>
        {resetResult && (
          <div className={styles.modalForm}>
            <p className={styles.moduleMeta}>
              One-time temporary password issued for <strong>{resetResult.employeeName}</strong>
              {resetResult.employeeCode ? ` (${resetResult.employeeCode})` : ''}. Existing active sessions have been revoked, and the employee will be forced to change this password on first sign-in.
            </p>
            <div className={styles.dbStatusRow}>
              <span className={styles.moduleMeta}>Temporary Password</span>
              <span className={styles.dbBadge}>{resetResult.temporaryPassword}</span>
            </div>
            <div className={styles.actionRow}>
              <Button onClick={() => setResetResult(null)}>Done</Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(deviceTarget)}
        title={deviceTarget ? `${t.employeeDevicesTitle} · ${deviceTarget.fullName}` : t.employeeDevicesTitle}
        onClose={() => setDeviceTarget(null)}
      >
        <div className={styles.modalForm}>
          <Table
            columns={deviceColumns}
            rows={deviceRows}
            rowKey={(d) => d.id}
            loading={devicesLoading}
            loadingText={t.loading}
            emptyText="No device sessions recorded for this employee."
          />
        </div>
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
    </>
  );
}
