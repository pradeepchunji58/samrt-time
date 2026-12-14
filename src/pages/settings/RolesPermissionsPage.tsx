import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { TextField, SelectField } from '../../components/ui/Input';
import { Table, type Column } from '../../components/ui/Table';
import { appPath, stripAppBasePath } from '../../config/runtime';
import { translations, type Lang } from '../../i18n/translations';
import type { Company, Principal } from '../../types/api';
import pagesStyles from '../Pages.module.css';

function readBrowserPathname(): string {
  if (typeof window === 'undefined') return '/';
  return stripAppBasePath(window.location.pathname || '/');
}

export type RolesAccessTopTab = 'roles' | 'matrix' | 'scope' | 'sensitive';

interface RolesPermissionsPageProps {
  lang: Lang;
  user: Principal;
  company?: Company;
  initialTab?: RolesAccessTopTab;
  onNavigate?: (path: string) => void;
  onRefresh: () => void;
}

export interface RoleDataScopeDTO {
  projectScope: 'all' | 'assigned';
  departmentScope: 'all' | 'assigned' | 'specific';
  allowedDepartments: string[];
}

export interface RoleSensitiveDataDTO {
  salaryPayroll: boolean;
  nationalId: boolean;
  contactInfo: boolean;
  gpsLocation: boolean;
  confidentialDocs: boolean;
}

export interface CompanyRoleDTO {
  id: string;
  companyId: string;
  key: string;
  nameEn: string;
  nameAr: string;
  description: string;
  color: 'amber' | 'emerald' | 'blue' | 'indigo' | 'slate' | 'teal' | 'violet' | 'rose';
  icon: 'crown' | 'shield' | 'users' | 'briefcase' | 'user' | 'wrench' | 'checkSquare' | 'star';
  isSystem: boolean;
  isBuiltIn: boolean;
  isCrown?: boolean;
  projectScope: 'all' | 'assigned';
  dataScope?: RoleDataScopeDTO;
  sensitiveData?: RoleSensitiveDataDTO;
  active: boolean;
  version: number;
  lastChangedAtUtc: string | null;
  lastChangedByName: string | null;
  accountsCount?: number;
}

export interface PageActionPermissionsDTO {
  view: boolean;
  add: boolean;
  edit: boolean;
  delete: boolean;
  extras: Record<string, boolean>;
}

export interface MatrixPageDTO {
  pageId: string;
  moduleId: string;
  groupId: string;
  groupLabelEn: string;
  groupLabelAr: string;
  groupOrder?: number;
  subGroup?: string;
  subGroupAr?: string;
  labelEn: string;
  labelAr: string;
  path: string;
  superAdminOnly: boolean;
  readPermission: string;
  addPermission?: string;
  editPermission?: string;
  deletePermission?: string;
  extraActions: Array<{ key: string; labelEn: string; labelAr: string; permissionCode?: string }>;
}

interface MenuGroup {
  groupId: string;
  groupLabelEn: string;
  groupLabelAr: string;
  pages: MatrixPageDTO[];
}

const DEFAULT_SCOPE: RoleDataScopeDTO = {
  projectScope: 'assigned',
  departmentScope: 'all',
  allowedDepartments: [],
};

const DEFAULT_SENSITIVE: RoleSensitiveDataDTO = {
  salaryPayroll: false,
  nationalId: false,
  contactInfo: false,
  gpsLocation: false,
  confidentialDocs: false,
};

function parseTabFromPathname(pathname: string): RolesAccessTopTab {
  if (pathname.startsWith('/settings/roles-access/matrix')) return 'matrix';
  if (pathname.startsWith('/settings/roles-access/scope')) return 'scope';
  if (pathname.startsWith('/settings/roles-access/sensitive')) return 'sensitive';
  return 'roles';
}

function emptyCellForPage(page: MatrixPageDTO): PageActionPermissionsDTO {
  const extras: Record<string, boolean> = {};
  for (const ex of page.extraActions) extras[ex.key] = false;
  return { view: false, add: false, edit: false, delete: false, extras };
}

function getPageSelectionSummary(page: MatrixPageDTO, cell: PageActionPermissionsDTO) {
  let total = 1; // view
  let selected = cell.view ? 1 : 0;
  if (page.addPermission) {
    total += 1;
    if (cell.add) selected += 1;
  }
  if (page.editPermission) {
    total += 1;
    if (cell.edit) selected += 1;
  }
  if (page.deletePermission) {
    total += 1;
    if (cell.delete) selected += 1;
  }
  for (const ex of page.extraActions) {
    total += 1;
    if (cell.extras?.[ex.key]) selected += 1;
  }
  return {
    total,
    selected,
    allChecked: total > 0 && selected === total,
    indeterminate: selected > 0 && selected < total,
  };
}

function setIndeterminateRef(indeterminate: boolean) {
  return (el: HTMLInputElement | null) => {
    if (el) el.indeterminate = indeterminate;
  };
}

export function RolesPermissionsPage({
  lang,
  user,
  company: _company,
  initialTab,
  onRefresh,
}: RolesPermissionsPageProps) {
  const t = translations[lang];
  const isAr = lang === 'ar';

  const [activeTopTab, setActiveTopTab] = useState<RolesAccessTopTab>(() => {
    if (initialTab) return initialTab;
    if (typeof window !== 'undefined') return parseTabFromPathname(readBrowserPathname());
    return 'roles';
  });

  const [roles, setRoles] = useState<CompanyRoleDTO[]>([]);
  const [matrixPages, setMatrixPages] = useState<MatrixPageDTO[]>([]);
  const [matrixCells, setMatrixCells] = useState<Record<string, Record<string, PageActionPermissionsDTO>>>({});
  const [departments, setDepartments] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingScope, setSavingScope] = useState(false);
  const [savingSensitive, setSavingSensitive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedRoleKey, setSelectedRoleKey] = useState<string>('');
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [menuSearch, setMenuSearch] = useState('');
  const [batchUpdating, setBatchUpdating] = useState(false);

  const [scopeDraft, setScopeDraft] = useState<RoleDataScopeDTO>(DEFAULT_SCOPE);
  const [customDeptInput, setCustomDeptInput] = useState('');
  const [sensitiveDraft, setSensitiveDraft] = useState<RoleSensitiveDataDTO>(DEFAULT_SENSITIVE);

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [editRoleModal, setEditRoleModal] = useState<CompanyRoleDTO | null>(null);
  const [usersDrawerRole, setUsersDrawerRole] = useState<CompanyRoleDTO | null>(null);
  const [roleUsers, setRoleUsers] = useState<Array<{ userId: string; fullName: string; email: string; employeeCode?: string }>>([]);
  const [deleteRoleTarget, setDeleteRoleTarget] = useState<CompanyRoleDTO | null>(null);

  const [formNameEn, setFormNameEn] = useState('');
  const [formNameAr, setFormNameAr] = useState('');
  const [formKey, setFormKey] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formColor, setFormColor] = useState<CompanyRoleDTO['color']>('indigo');
  const [formIcon, setFormIcon] = useState<CompanyRoleDTO['icon']>('shield');
  const [formScope, setFormScope] = useState<'all' | 'assigned'>('assigned');
  const [formCopyRoleKey, setFormCopyRoleKey] = useState('');

  const canManageRoles =
    user.permissions.includes('*') ||
    user.permissions.includes('companies:roles') ||
    ['SuperAdmin', 'CompanyAdmin'].includes(user.role);

  const switchTopTab = useCallback((nextTab: RolesAccessTopTab, pushUrl = true) => {
    setActiveTopTab(nextTab);
    setError(null);
    setNotice(null);
    if (pushUrl && typeof window !== 'undefined') {
      const targetRoute = nextTab === 'roles' ? '/settings/roles-access' : `/settings/roles-access/${nextTab}`;
      const browserUrl = appPath(targetRoute);
      if (window.location.pathname !== browserUrl) {
        window.history.pushState(null, '', browserUrl);
      }
    }
  }, []);

  useEffect(() => {
    if (initialTab) setActiveTopTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const onPop = () => {
      setActiveTopTab(parseTabFromPathname(readBrowserPathname()));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getRolesAndPermissions();
      setRoles(res.roles);
      setMatrixPages(res.pages);
      setMatrixCells(res.cells);
      setDepartments(Array.isArray(res.departments) ? res.departments : []);
      const activeList = (res.roles as CompanyRoleDTO[]).filter((r) => r.active);
      setSelectedRoleKey((prev) => {
        if (prev && activeList.some((r) => r.key === prev)) return prev;
        return activeList[0]?.key || res.roles[0]?.key || '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load roles and permissions');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeRoles = useMemo(() => roles.filter((r) => r.active), [roles]);
  const selectedRole = useMemo(
    () => activeRoles.find((r) => r.key === selectedRoleKey) || activeRoles[0] || null,
    [activeRoles, selectedRoleKey],
  );
  const effectiveRoleKey = selectedRole?.key || '';

  // Sync Data Scope & Sensitive Data drafts whenever selected role refreshes
  useEffect(() => {
    if (!selectedRole) {
      setScopeDraft(DEFAULT_SCOPE);
      setSensitiveDraft(DEFAULT_SENSITIVE);
      return;
    }
    const ds = selectedRole.dataScope;
    setScopeDraft({
      projectScope: ds?.projectScope || selectedRole.projectScope || 'assigned',
      departmentScope: ds?.departmentScope || 'all',
      allowedDepartments: Array.isArray(ds?.allowedDepartments) ? [...ds.allowedDepartments] : [],
    });
    const sd = selectedRole.sensitiveData;
    const isAdmin = selectedRole.key === 'CompanyAdmin' || selectedRole.key === 'SuperAdmin';
    setSensitiveDraft({
      salaryPayroll: sd ? Boolean(sd.salaryPayroll) : isAdmin,
      nationalId: sd ? Boolean(sd.nationalId) : isAdmin,
      contactInfo: sd ? Boolean(sd.contactInfo) : isAdmin,
      gpsLocation: sd ? Boolean(sd.gpsLocation) : isAdmin,
      confidentialDocs: sd ? Boolean(sd.confidentialDocs) : isAdmin,
    });
  }, [selectedRole]);

  const allGroups = useMemo<MenuGroup[]>(() => {
    const groups: MenuGroup[] = [];
    const byGroupId = new Map<string, MenuGroup>();
    for (const page of matrixPages) {
      let grp = byGroupId.get(page.groupId);
      if (!grp) {
        grp = {
          groupId: page.groupId,
          groupLabelEn: page.groupLabelEn || page.groupId,
          groupLabelAr: page.groupLabelAr || page.groupLabelEn || page.groupId,
          pages: [],
        };
        byGroupId.set(page.groupId, grp);
        groups.push(grp);
      }
      grp.pages.push(page);
    }
    return groups;
  }, [matrixPages]);

  useEffect(() => {
    if (allGroups.length === 0) return;
    setSelectedGroupId((prev) => (prev && allGroups.some((g) => g.groupId === prev) ? prev : allGroups[0].groupId));
  }, [allGroups]);

  const isMenuSearchActive = menuSearch.trim().length > 0;

  const filteredMenuGroups = useMemo<MenuGroup[]>(() => {
    const query = menuSearch.trim().toLowerCase();
    if (!query) {
      const current = allGroups.find((g) => g.groupId === selectedGroupId) || allGroups[0];
      return current ? [current] : [];
    }

    const groups: MenuGroup[] = [];
    for (const grp of allGroups) {
      const matchingPages = grp.pages.filter((page) => {
        const hay = [
          page.groupLabelEn,
          page.groupLabelAr,
          page.subGroup,
          page.subGroupAr,
          page.labelEn,
          page.labelAr,
          page.path,
          ...page.extraActions.map((ex) => `${ex.labelEn} ${ex.labelAr}`),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return hay.includes(query);
      });
      if (matchingPages.length > 0) {
        groups.push({ ...grp, pages: matchingPages });
      }
    }
    return groups;
  }, [allGroups, menuSearch, selectedGroupId]);

  const roleEnabledCounts = useMemo(() => {
    const counts: Record<string, { enabled: number; total: number }> = {};
    const editablePages = matrixPages.filter((p) => !p.superAdminOnly);
    for (const role of activeRoles) {
      let enabled = 0;
      for (const pg of editablePages) {
        if (matrixCells[role.key]?.[pg.pageId]?.view) enabled += 1;
      }
      counts[role.key] = { enabled, total: editablePages.length };
    }
    return counts;
  }, [activeRoles, matrixPages, matrixCells]);

  const groupEnabledCounts = useMemo(() => {
    const counts: Record<string, { enabled: number; total: number }> = {};
    for (const grp of allGroups) {
      const editable = grp.pages.filter((p) => !p.superAdminOnly);
      let enabled = 0;
      for (const pg of editable) {
        if (matrixCells[effectiveRoleKey]?.[pg.pageId]?.view) enabled += 1;
      }
      counts[grp.groupId] = { enabled, total: editable.length > 0 ? editable.length : grp.pages.length };
    }
    return counts;
  }, [allGroups, effectiveRoleKey, matrixCells]);

  const knownDepartments = useMemo(() => {
    const set = new Set<string>(departments);
    for (const d of scopeDraft.allowedDepartments) {
      if (d.trim()) set.add(d.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [departments, scopeDraft.allowedDepartments]);

  async function handleCreateRole(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const created = await api.createCompanyRole({
        nameEn: formNameEn,
        nameAr: formNameAr,
        key: formKey || formNameEn.replace(/\s+/g, ''),
        description: formDesc,
        color: formColor,
        icon: formIcon,
        projectScope: formScope,
        copyFromRoleKey: formCopyRoleKey || undefined,
      });
      setNotice(isAr ? 'تم إنشاء الدور بنجاح.' : 'Role created successfully.');
      setAddModalOpen(false);
      setFormNameEn('');
      setFormNameAr('');
      setFormKey('');
      setFormDesc('');
      if (created?.key) setSelectedRoleKey(created.key);
      await loadData();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create role');
    }
  }

  async function handleUpdateRole(e: React.FormEvent) {
    e.preventDefault();
    if (!editRoleModal) return;
    setError(null);
    try {
      await api.updateCompanyRole(editRoleModal.id, {
        nameEn: editRoleModal.nameEn,
        nameAr: editRoleModal.nameAr,
        description: editRoleModal.description,
        color: editRoleModal.color,
        icon: editRoleModal.icon,
        projectScope: editRoleModal.projectScope,
      });
      setNotice(isAr ? 'تم تحديث الدور بنجاح.' : 'Role updated successfully.');
      setEditRoleModal(null);
      await loadData();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update role');
    }
  }

  async function handleSaveDataScope() {
    if (!selectedRole) return;
    setSavingScope(true);
    setError(null);
    setNotice(null);
    try {
      await api.updateCompanyRole(selectedRole.id, {
        projectScope: scopeDraft.projectScope,
        dataScope: {
          projectScope: scopeDraft.projectScope,
          departmentScope: scopeDraft.departmentScope,
          allowedDepartments: scopeDraft.departmentScope === 'specific' ? scopeDraft.allowedDepartments : [],
        },
      });
      setNotice(
        isAr
          ? `تم حفظ نطاق البيانات للدور "${selectedRole.nameAr || selectedRole.nameEn}".`
          : `Saved data scope for "${selectedRole.nameEn}".`,
      );
      await loadData();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save data scope');
    } finally {
      setSavingScope(false);
    }
  }

  async function handleSaveSensitiveData() {
    if (!selectedRole) return;
    setSavingSensitive(true);
    setError(null);
    setNotice(null);
    try {
      await api.updateCompanyRole(selectedRole.id, {
        sensitiveData: { ...sensitiveDraft },
      });
      setNotice(
        isAr
          ? `تم حفظ إعدادات البيانات الحساسة للدور "${selectedRole.nameAr || selectedRole.nameEn}".`
          : `Saved sensitive data access for "${selectedRole.nameEn}".`,
      );
      await loadData();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save sensitive data settings');
    } finally {
      setSavingSensitive(false);
    }
  }

  async function handleToggleActive(role: CompanyRoleDTO) {
    setError(null);
    try {
      await api.toggleCompanyRole(role.id, !role.active);
      setNotice(
        isAr
          ? `تم تحديث حالة الدور "${role.nameAr || role.nameEn}".`
          : `Role "${role.nameEn}" ${role.active ? 'retired' : 'restored'}.`,
      );
      await loadData();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle role');
    }
  }

  async function confirmDeleteRole() {
    if (!deleteRoleTarget) return;
    const role = deleteRoleTarget;
    setDeleteRoleTarget(null);
    setError(null);
    try {
      await api.deleteCompanyRole(role.id);
      setNotice(`Role "${role.nameEn}" deleted.`);
      await loadData();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete role');
    }
  }

  async function handleCellChange(
    roleKey: string,
    pageId: string,
    patch: { action?: 'view' | 'add' | 'edit' | 'delete'; extraKey?: string; value: boolean },
  ) {
    setError(null);
    setNotice(null);
    const prevCells = JSON.parse(JSON.stringify(matrixCells)) as Record<string, Record<string, PageActionPermissionsDTO>>;
    const pageDef = matrixPages.find((p) => p.pageId === pageId);
    const cell = matrixCells[roleKey]?.[pageId] || (pageDef ? emptyCellForPage(pageDef) : { view: false, add: false, edit: false, delete: false, extras: {} });
    const nextCell: PageActionPermissionsDTO = { ...cell, extras: { ...(cell.extras || {}) } };
    if (patch.action) {
      nextCell[patch.action] = patch.value;
      if (patch.action === 'view' && !patch.value) {
        nextCell.add = false;
        nextCell.edit = false;
        nextCell.delete = false;
        for (const k of Object.keys(nextCell.extras)) nextCell.extras[k] = false;
      } else if (patch.value) {
        nextCell.view = true;
      }
    } else if (patch.extraKey) {
      nextCell.extras[patch.extraKey] = patch.value;
      if (patch.value) nextCell.view = true;
    }

    setMatrixCells((curr) => ({
      ...curr,
      [roleKey]: {
        ...(curr[roleKey] || {}),
        [pageId]: nextCell,
      },
    }));

    try {
      await api.updatePermissionCell({ roleKey, pageId, patch });
    } catch (err) {
      setMatrixCells(prevCells);
      setError(err instanceof Error ? err.message : 'Failed to update permission matrix');
    }
  }

  async function handleBatchSelectAll(roleKey: string, targetPages: MatrixPageDTO[], selectAll: boolean) {
    const editablePages = targetPages.filter((p) => !p.superAdminOnly);
    if (!roleKey || editablePages.length === 0 || batchUpdating) return;

    setError(null);
    setNotice(null);
    setBatchUpdating(true);
    const prevCells = JSON.parse(JSON.stringify(matrixCells)) as Record<string, Record<string, PageActionPermissionsDTO>>;

    const nextRoleCells = { ...(matrixCells[roleKey] || {}) };
    for (const pg of editablePages) {
      const extras: Record<string, boolean> = {};
      for (const ex of pg.extraActions) extras[ex.key] = selectAll;
      let nextCell: PageActionPermissionsDTO = {
        view: selectAll,
        add: selectAll && Boolean(pg.addPermission),
        edit: selectAll && Boolean(pg.editPermission),
        delete: selectAll && Boolean(pg.deletePermission),
        extras,
      };
      if (roleKey === 'CompanyAdmin' && pg.pageId === 'settings-roles') {
        nextCell = { ...nextCell, view: true, edit: true };
      }
      nextRoleCells[pg.pageId] = nextCell;
    }

    setMatrixCells((curr) => ({
      ...curr,
      [roleKey]: nextRoleCells,
    }));

    try {
      const res = await api.updatePermissionBatch({
        roleKey,
        pageIds: editablePages.map((p) => p.pageId),
        selectAll,
      });
      if (res?.updatedCells) {
        setMatrixCells((curr) => ({
          ...curr,
          [roleKey]: {
            ...(curr[roleKey] || {}),
            ...res.updatedCells,
          },
        }));
      }
      if (res?.lockoutPreserved && res.lockoutPreserved.length > 0) {
        setNotice(
          isAr
            ? 'حماية القفل مفعلة: لا يمكن إزالة صلاحية العرض أو التعديل لمدير الشركة على صفحة الأدوار.'
            : 'Company Admin View and Edit access to Roles & Access cannot be removed (lockout protection kept enabled).',
        );
      }
    } catch (err) {
      setMatrixCells(prevCells);
      setError(err instanceof Error ? err.message : 'Failed to update permissions');
    } finally {
      setBatchUpdating(false);
    }
  }

  async function openUsersDrawer(role: CompanyRoleDTO) {
    setUsersDrawerRole(role);
    try {
      const res = await api.getRoleUsers(role.id);
      setRoleUsers(res.users);
    } catch {
      setRoleUsers([]);
    }
  }

  function jumpToRoleMatrix(roleKey: string) {
    setSelectedRoleKey(roleKey);
    switchTopTab('matrix');
  }

  function toggleDepartmentItem(deptName: string) {
    setScopeDraft((prev) => {
      const exists = prev.allowedDepartments.includes(deptName);
      return {
        ...prev,
        allowedDepartments: exists
          ? prev.allowedDepartments.filter((d) => d !== deptName)
          : [...prev.allowedDepartments, deptName],
      };
    });
  }

  function addCustomDepartment() {
    const clean = customDeptInput.trim();
    if (!clean) return;
    setScopeDraft((prev) => ({
      ...prev,
      departmentScope: 'specific',
      allowedDepartments: prev.allowedDepartments.includes(clean)
        ? prev.allowedDepartments
        : [...prev.allowedDepartments, clean],
    }));
    setCustomDeptInput('');
  }

  const roleColumns: Column<CompanyRoleDTO>[] = [
    {
      key: 'role',
      header: isAr ? 'الدور' : 'Role',
      sortType: 'text',
      filterType: 'text',
      sortValue: (r) => (isAr ? r.nameAr || r.nameEn : r.nameEn),
      filterValue: (r) => `${r.nameEn} ${r.nameAr} ${r.key}`,
      render: (r) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span
            style={{
              color: 'var(--color-text)',
              fontWeight: 600,
              fontSize: 13,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            {r.isCrown && <span aria-hidden="true">👑</span>}
            <span>{isAr ? r.nameAr || r.nameEn : r.nameEn}</span>
          </span>
          <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
            {r.key}
            {r.projectScope === 'all'
              ? isAr
                ? ' · جميع المشاريع'
                : ' · All projects'
              : isAr
                ? ' · المشاريع المعينة'
                : ' · Assigned projects'}
          </span>
        </div>
      ),
    },
    {
      key: 'description',
      header: isAr ? 'الوصف' : 'Description',
      sortType: 'text',
      filterType: 'text',
      sortValue: (r) => r.description || '',
      filterValue: (r) => r.description || '',
      render: (r) => (
        <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>
          {r.description || (isAr ? 'غير محدد' : 'Not set')}
        </span>
      ),
    },
    {
      key: 'accounts',
      header: isAr ? 'الحسابات' : 'Accounts',
      numeric: true,
      sortType: 'number',
      filterType: 'text',
      sortValue: (r) => r.accountsCount ?? 0,
      filterValue: (r) => String(r.accountsCount ?? 0),
      render: (r) => (
        <button
          type="button"
          onClick={() => void openUsersDrawer(r)}
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--color-primary)',
            cursor: 'pointer',
            fontWeight: 600,
            fontSize: 13,
            padding: 0,
          }}
        >
          {r.accountsCount ?? 0} {isAr ? 'مستخدم' : 'users'}
        </button>
      ),
    },
    {
      key: 'active',
      header: isAr ? 'الحالة' : 'Status',
      sortType: 'text',
      filterType: 'select',
      sortValue: (r) => (r.active ? 'Active' : 'Retired'),
      filterValue: (r) => (r.active ? 'Active' : 'Retired'),
      render: (r) => (
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12 }}>
          <input
            type="checkbox"
            checked={r.active}
            disabled={!canManageRoles}
            onChange={() => void handleToggleActive(r)}
          />
          {r.active ? (isAr ? 'نشط' : 'Active') : isAr ? 'متوقف' : 'Retired'}
        </label>
      ),
    },
    {
      key: 'lastChanged',
      header: isAr ? 'آخر تعديل' : 'Last Changed',
      sortType: 'date',
      filterType: 'date',
      sortValue: (r) => r.lastChangedAtUtc || '',
      render: (r) => (
        <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
          {r.lastChangedAtUtc ? new Date(r.lastChangedAtUtc).toLocaleDateString() : isAr ? 'أبداً' : 'Never'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (r) => (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {r.active && (
            <Button size="sm" variant="secondary" onClick={() => jumpToRoleMatrix(r.key)}>
              {isAr ? 'الصلاحيات' : 'Permissions'}
            </Button>
          )}
          <Button size="sm" variant="secondary" disabled={!canManageRoles} onClick={() => setEditRoleModal(r)}>
            {isAr ? 'تعديل' : 'Edit'}
          </Button>
          {!r.isBuiltIn && (r.accountsCount ?? 0) === 0 ? (
            <Button size="sm" variant="secondary" disabled={!canManageRoles} onClick={() => setDeleteRoleTarget(r)}>
              {isAr ? 'حذف' : 'Delete'}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled
              title={isAr ? 'دور أساسي أو يحتوي على مستخدمين' : 'Built-in or has active accounts'}
            >
              {isAr ? 'حذف' : 'Delete'}
            </Button>
          )}
        </div>
      ),
    },
  ];

  const topTabs: Array<{ id: RolesAccessTopTab; label: string }> = [
    { id: 'roles', label: isAr ? 'الأدوار' : 'Roles' },
    { id: 'matrix', label: isAr ? 'مصفوفة الصلاحيات' : 'Permission matrix' },
    { id: 'scope', label: isAr ? 'نطاق البيانات' : 'Data scope' },
    { id: 'sensitive', label: isAr ? 'البيانات الحساسة' : 'Sensitive data' },
  ];

  const renderRoleSelectorBar = () => (
    <div
      className={pagesStyles.permRoleBar}
      role="tablist"
      aria-label={isAr ? 'اختيار الدور' : 'Select role'}
    >
      {activeRoles.map((r) => {
        const isSelected = r.key === effectiveRoleKey;
        const stats = roleEnabledCounts[r.key];
        return (
          <button
            key={r.key}
            type="button"
            role="tab"
            aria-selected={isSelected}
            className={`${pagesStyles.permRoleTab} ${isSelected ? pagesStyles.permRoleTabActive : ''}`}
            onClick={() => setSelectedRoleKey(r.key)}
          >
            <span>
              {r.isCrown ? '👑 ' : ''}
              {isAr ? r.nameAr || r.nameEn : r.nameEn}
            </span>
            {stats && activeTopTab === 'matrix' && (
              <span className={pagesStyles.permRoleCount}>
                {stats.enabled}/{stats.total}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  const sensitiveItems: Array<{
    key: keyof RoleSensitiveDataDTO;
    title: string;
    description: string;
  }> = [
    {
      key: 'salaryPayroll',
      title: isAr ? 'الرواتب ومبالغ مسيرات الرواتب' : 'Salary & payroll figures',
      description: isAr
        ? 'عرض إجمالي الرواتب، البدلات، وتفاصيل تقارير الرواتب بدلاً من إخفائها.'
        : 'View base salary, allowances, and payroll payout figures rather than masked totals.',
    },
    {
      key: 'nationalId',
      title: isAr ? 'أرقام الهوية الوطنية / الإقامة / الجواز' : 'National ID / Iqama numbers',
      description: isAr
        ? 'عرض الرقم الكامل للهوية الوطنية أو الإقامة للموظفين بدلاً من الأرقام المخفية.'
        : 'Reveal unmasked National ID, Iqama, and passport numbers across employee directories.',
    },
    {
      key: 'contactInfo',
      title: isAr ? 'أرقام الهاتف وبيانات الاتصال الكاملة' : 'Full phone & contact details',
      description: isAr
        ? 'عرض أرقام الجوال وبيانات التواصل للطوارئ دون إخفاء.'
        : 'Access unmasked mobile numbers and emergency contact details.',
    },
    {
      key: 'gpsLocation',
      title: isAr ? 'إحداثيات GPS المباشرة ومسارات الحضور' : 'Live GPS coordinates & check-in routes',
      description: isAr
        ? 'الاطلاع على الإحداثيات الجغرافية وخرائط التحركات المباشرة للموظفين.'
        : 'View live latitude/longitude coordinates and tracking trails on attendance & monitoring screens.',
    },
    {
      key: 'confidentialDocs',
      title: isAr ? 'وثائق الموظفين والأصول السرية' : 'Confidential employee & asset documents',
      description: isAr
        ? 'تنزيل ومعاينة وثائق الهوية والفواتير والعقود المرفوعة.'
        : 'Download and preview uploaded employee IDs, invoices, and confidential vault attachments.',
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, width: '100%' }}>
      <Card
        title={isAr ? 'الأدوار والصلاحيات' : 'Roles & Access'}
        action={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button size="sm" variant="secondary" onClick={() => void loadData()}>
              {isAr ? 'تحديث' : 'Refresh'}
            </Button>
            {canManageRoles && (
              <Button size="sm" onClick={() => setAddModalOpen(true)}>
                {isAr ? '+ إضافة دور' : '+ Add Role'}
              </Button>
            )}
          </div>
        }
      >
        <div className={pagesStyles.permTopTabBar} role="tablist" aria-label={isAr ? 'أقسام الصلاحيات' : 'Roles & access sections'}>
          {topTabs.map((tab) => {
            const active = activeTopTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`${pagesStyles.permTopTabBtn} ${active ? pagesStyles.permTopTabBtnActive : ''}`}
                onClick={() => switchTopTab(tab.id)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {error && <div className={pagesStyles.errorBox} style={{ marginTop: 12 }}>{error}</div>}
        {notice && <div className={pagesStyles.successBox} style={{ marginTop: 12 }}>{notice}</div>}
      </Card>

      {activeTopTab === 'roles' && (
        <Card title={isAr ? `دليل الأدوار (${roles.length})` : `Role Catalog (${roles.length})`}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginTop: 0, marginBottom: 14 }}>
            {isAr
              ? 'إدارة الأدوار المخصصة وأوصافها، أو تعطيل أي دور لإخفائه من الدعوات دون التأثير على المستخدمين الحاليين.'
              : 'Configure built-in and custom roles. Switching a role off retires it from new assignments while keeping existing holders working.'}
          </p>
          <Table
            tableId="roles-catalog"
            userId={user.userId}
            columns={roleColumns}
            rows={roles}
            rowKey={(r) => r.id}
            loading={loading}
            loadingText={t.loading}
            emptyText={t.emptyState}
          />
        </Card>
      )}

      {activeTopTab === 'matrix' && (
        <Card
          title={
            selectedRole
              ? `${isAr ? 'مصفوفة الصلاحيات' : 'Permission Matrix'} — ${isAr ? selectedRole.nameAr || selectedRole.nameEn : selectedRole.nameEn}`
              : isAr
                ? 'مصفوفة الصلاحيات'
                : 'Permission Matrix'
          }
        >
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginTop: 0, marginBottom: 12 }}>
            {isAr
              ? 'اختر دوراً ثم اختر مجموعة القائمة لعرض وتعديل صلاحيات الصفحات مجموعة واحدة في كل مرة.'
              : 'Select a role, then choose one module group at a time to configure View, Add, Edit, Delete, and extra action permissions.'}
          </p>

          {renderRoleSelectorBar()}

          <div className={pagesStyles.permToolbar}>
            <div style={{ minWidth: 260, flex: '1 1 260px', maxWidth: 420 }}>
              <TextField
                id="perm-menu-search"
                label={isAr ? 'تصفية القوائم أو الصلاحيات' : 'Filter menus or permissions'}
                value={menuSearch}
                onChange={(e) => setMenuSearch(e.target.value)}
                placeholder={isAr ? 'ابحث باسم الصفحة أو المسار أو الإجراء...' : 'Search by menu, path, or action...'}
              />
            </div>
            {selectedRole && (
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                {isAr ? 'نطاق المشاريع:' : 'Project scope:'}{' '}
                <strong>
                  {selectedRole.projectScope === 'all'
                    ? isAr
                      ? 'جميع المشاريع'
                      : 'All projects'
                    : isAr
                      ? 'المشاريع المعينة فقط'
                      : 'Assigned projects only'}
                </strong>
                {selectedRole.key === 'CompanyAdmin'
                  ? isAr
                    ? ' · حماية القفل نشطة على الأدوار والصلاحيات'
                    : ' · Lockout protection active on Roles & Access'
                  : ''}
              </div>
            )}
          </div>

          {/* Horizontal group selector tabs — shows one group at a time */}
          {!isMenuSearchActive && allGroups.length > 0 && (
            <div className={pagesStyles.permGroupTabBar} role="tablist" aria-label={isAr ? 'مجموعات الوحدات' : 'Module groups'}>
              {allGroups.map((grp) => {
                const active = grp.groupId === (filteredMenuGroups[0]?.groupId || selectedGroupId);
                const cnt = groupEnabledCounts[grp.groupId];
                const label = isAr ? grp.groupLabelAr || grp.groupLabelEn : grp.groupLabelEn;
                return (
                  <button
                    key={grp.groupId}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`${pagesStyles.permGroupTabBtn} ${active ? pagesStyles.permGroupTabBtnActive : ''}`}
                    onClick={() => setSelectedGroupId(grp.groupId)}
                  >
                    <span>{label}</span>
                    {cnt && (
                      <span style={{ fontSize: 11, opacity: 0.8 }}>
                        {cnt.enabled}/{cnt.total}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {!effectiveRoleKey ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--color-text-muted)' }}>
              {isAr ? 'لا توجد أدوار نشطة.' : 'No active roles available.'}
            </div>
          ) : filteredMenuGroups.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--color-text-muted)' }}>
              {isAr ? `لا توجد قوائم مطابقة لـ "${menuSearch}".` : `No menus match "${menuSearch}".`}
            </div>
          ) : (
            <div className={pagesStyles.permMatrixScroll}>
              <table className={pagesStyles.permMatrixTable}>
                <thead className={pagesStyles.permMatrixThead}>
                  <tr>
                    <th className={pagesStyles.permColMenu}>{isAr ? 'القائمة الرئيسية / الفرعية' : 'Main Menu / Sub Menu'}</th>
                    <th className={pagesStyles.permColSelectAll}>{isAr ? 'تحديد الكل' : 'Select All'}</th>
                    <th className={pagesStyles.permColAction}>{isAr ? 'عرض' : 'View'}</th>
                    <th className={pagesStyles.permColAction}>{isAr ? 'إضافة' : 'Add'}</th>
                    <th className={pagesStyles.permColAction}>{isAr ? 'تعديل' : 'Edit'}</th>
                    <th className={pagesStyles.permColAction}>{isAr ? 'حذف' : 'Delete'}</th>
                    <th className={pagesStyles.permColExtras}>{isAr ? 'صلاحيات إضافية' : 'Additional Permissions'}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMenuGroups.map((group) => {
                    const editableGroupPages = group.pages.filter((p) => !p.superAdminOnly);
                    let groupAllChecked = editableGroupPages.length > 0;
                    let groupAnySelected = false;
                    let enabledPagesInGroup = 0;

                    for (const pg of editableGroupPages) {
                      const cell = matrixCells[effectiveRoleKey]?.[pg.pageId] || emptyCellForPage(pg);
                      if (cell.view) enabledPagesInGroup += 1;
                      const summary = getPageSelectionSummary(pg, cell);
                      if (!summary.allChecked) groupAllChecked = false;
                      if (summary.selected > 0) groupAnySelected = true;
                    }
                    const groupIndeterminate = !groupAllChecked && groupAnySelected;
                    const groupTitle = isAr ? group.groupLabelAr || group.groupLabelEn : group.groupLabelEn;

                    return (
                      <GroupRows
                        key={group.groupId}
                        group={group}
                        groupTitle={groupTitle}
                        editableCount={editableGroupPages.length}
                        enabledCount={enabledPagesInGroup}
                        groupAllChecked={groupAllChecked}
                        groupIndeterminate={groupIndeterminate}
                        onGroupSelectAll={(nextVal) => void handleBatchSelectAll(effectiveRoleKey, editableGroupPages, nextVal)}
                        batchUpdating={batchUpdating}
                        effectiveRoleKey={effectiveRoleKey}
                        lang={lang}
                        matrixCells={matrixCells}
                        onRowSelectAll={(page, nextVal) => void handleBatchSelectAll(effectiveRoleKey, [page], nextVal)}
                        onCellChange={(pageId, patch) => void handleCellChange(effectiveRoleKey, pageId, patch)}
                      />
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {activeTopTab === 'scope' && (
        <Card
          title={
            selectedRole
              ? `${isAr ? 'نطاق البيانات' : 'Data Scope'} — ${isAr ? selectedRole.nameAr || selectedRole.nameEn : selectedRole.nameEn}`
              : isAr
                ? 'نطاق البيانات'
                : 'Data Scope'
          }
          action={
            selectedRole && canManageRoles && (
              <Button size="sm" disabled={savingScope} onClick={() => void handleSaveDataScope()}>
                {savingScope ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : isAr ? 'حفظ نطاق البيانات' : 'Save data scope'}
              </Button>
            )
          }
        >
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginTop: 0, marginBottom: 12 }}>
            {isAr
              ? 'حدد المشاريع والأقسام التي يمكن لحاملي هذا الدور الاطلاع على سجلاتها وإدارتها.'
              : 'Control which projects and departments users with this role can view across employees, attendance, and asset lists.'}
          </p>

          {renderRoleSelectorBar()}

          {!selectedRole ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--color-text-muted)' }}>
              {isAr ? 'لا توجد أدوار نشطة.' : 'No active roles available.'}
            </div>
          ) : (
            <div className={pagesStyles.permScopeGrid}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontWeight: 700, fontSize: 14 }}>
                  {isAr ? 'نطاق المشاريع' : 'Project visibility'}
                </div>
                <label
                  className={`${pagesStyles.permScopeOption} ${scopeDraft.projectScope === 'all' ? pagesStyles.permScopeOptionSelected : ''}`}
                >
                  <input
                    type="radio"
                    name="role-project-scope"
                    checked={scopeDraft.projectScope === 'all'}
                    disabled={!canManageRoles}
                    onChange={() => setScopeDraft((prev) => ({ ...prev, projectScope: 'all' }))}
                  />
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {isAr ? 'جميع المشاريع' : 'All projects'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                      {isAr
                        ? 'الوصول إلى بيانات كل المشاريع والمواقع في الشركة.'
                        : 'Access records across all projects and unassigned employees in the company.'}
                    </div>
                  </div>
                </label>

                <label
                  className={`${pagesStyles.permScopeOption} ${scopeDraft.projectScope === 'assigned' ? pagesStyles.permScopeOptionSelected : ''}`}
                >
                  <input
                    type="radio"
                    name="role-project-scope"
                    checked={scopeDraft.projectScope === 'assigned'}
                    disabled={!canManageRoles}
                    onChange={() => setScopeDraft((prev) => ({ ...prev, projectScope: 'assigned' }))}
                  />
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {isAr ? 'المشاريع المعينة فقط' : 'Assigned projects only'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                      {isAr
                        ? 'عرض السجلات المرتبطة بالمشاريع المعينة للمستخدم فقط.'
                        : 'Restrict visibility to projects explicitly assigned to the user account.'}
                    </div>
                  </div>
                </label>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontWeight: 700, fontSize: 14 }}>
                  {isAr ? 'نطاق الأقسام' : 'Department visibility'}
                </div>
                <label
                  className={`${pagesStyles.permScopeOption} ${scopeDraft.departmentScope === 'all' ? pagesStyles.permScopeOptionSelected : ''}`}
                >
                  <input
                    type="radio"
                    name="role-dept-scope"
                    checked={scopeDraft.departmentScope === 'all'}
                    disabled={!canManageRoles}
                    onChange={() => setScopeDraft((prev) => ({ ...prev, departmentScope: 'all' }))}
                  />
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {isAr ? 'جميع الأقسام' : 'All departments'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                      {isAr
                        ? 'عرض الموظفين والسجلات عبر كافة الأقسام.'
                        : 'No department restriction within allowed projects.'}
                    </div>
                  </div>
                </label>

                <label
                  className={`${pagesStyles.permScopeOption} ${scopeDraft.departmentScope === 'assigned' ? pagesStyles.permScopeOptionSelected : ''}`}
                >
                  <input
                    type="radio"
                    name="role-dept-scope"
                    checked={scopeDraft.departmentScope === 'assigned'}
                    disabled={!canManageRoles}
                    onChange={() => setScopeDraft((prev) => ({ ...prev, departmentScope: 'assigned' }))}
                  />
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {isAr ? 'قسم المستخدم فقط' : 'Own assigned department'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                      {isAr
                        ? 'تقييد العرض بالموظفين ضمن نفس قسم المستخدم.'
                        : 'Limit visibility to employees in the user’s own department.'}
                    </div>
                  </div>
                </label>

                <label
                  className={`${pagesStyles.permScopeOption} ${scopeDraft.departmentScope === 'specific' ? pagesStyles.permScopeOptionSelected : ''}`}
                >
                  <input
                    type="radio"
                    name="role-dept-scope"
                    checked={scopeDraft.departmentScope === 'specific'}
                    disabled={!canManageRoles}
                    onChange={() => setScopeDraft((prev) => ({ ...prev, departmentScope: 'specific' }))}
                  />
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {isAr ? 'أقسام محددة' : 'Specific departments'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                      {isAr
                        ? 'اختر قائمة الأقسام المسموح بالوصول إليها أدناه.'
                        : 'Select one or more departments from the list below.'}
                    </div>
                  </div>
                </label>

                {scopeDraft.departmentScope === 'specific' && (
                  <div
                    style={{
                      padding: 12,
                      border: '1px solid var(--color-border)',
                      borderRadius: 'var(--radius-md)',
                      backgroundColor: 'var(--color-surface-subtle)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    {knownDepartments.length === 0 ? (
                      <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                        {isAr ? 'لا توجد أقسام مسجلة بعد. أضف اسم القسم أدناه.' : 'No departments discovered yet. Add a department name below.'}
                      </div>
                    ) : (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 8 }}>
                        {knownDepartments.map((dept) => {
                          const checked = scopeDraft.allowedDepartments.includes(dept);
                          return (
                            <label key={dept} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={!canManageRoles}
                                onChange={() => toggleDepartmentItem(dept)}
                              />
                              <span>{dept}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                      <div style={{ flex: '1 1 180px' }}>
                        <TextField
                          id="scope-custom-dept"
                          label={isAr ? 'إضافة قسم' : 'Add department name'}
                          value={customDeptInput}
                          onChange={(e) => setCustomDeptInput(e.target.value)}
                          placeholder={isAr ? 'مثال: Operations' : 'e.g. Operations'}
                        />
                      </div>
                      <Button type="button" size="sm" variant="secondary" disabled={!canManageRoles} onClick={addCustomDepartment}>
                        {isAr ? 'إضافة' : 'Add'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </Card>
      )}

      {activeTopTab === 'sensitive' && (
        <Card
          title={
            selectedRole
              ? `${isAr ? 'البيانات الحساسة' : 'Sensitive Data Access'} — ${isAr ? selectedRole.nameAr || selectedRole.nameEn : selectedRole.nameEn}`
              : isAr
                ? 'البيانات الحساسة'
                : 'Sensitive Data Access'
          }
          action={
            selectedRole && canManageRoles && (
              <Button size="sm" disabled={savingSensitive} onClick={() => void handleSaveSensitiveData()}>
                {savingSensitive ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : isAr ? 'حفظ إعدادات الحساسية' : 'Save sensitive settings'}
              </Button>
            )
          }
        >
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginTop: 0, marginBottom: 12 }}>
            {isAr
              ? 'تحكم في الحقول الحساسة التي تظهر غير مخفية لأعضاء هذا الدور.'
              : 'Control which sensitive fields are revealed to this role instead of being masked.'}
          </p>

          {renderRoleSelectorBar()}

          {!selectedRole ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--color-text-muted)' }}>
              {isAr ? 'لا توجد أدوار نشطة.' : 'No active roles available.'}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {sensitiveItems.map((item) => {
                const checked = sensitiveDraft[item.key];
                return (
                  <label
                    key={item.key}
                    className={`${pagesStyles.permScopeOption} ${checked ? pagesStyles.permScopeOptionSelected : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!canManageRoles}
                      onChange={(e) =>
                        setSensitiveDraft((prev) => ({
                          ...prev,
                          [item.key]: e.target.checked,
                        }))
                      }
                    />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{item.title}</div>
                      <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>{item.description}</div>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* Add Role Modal */}
      <Modal open={addModalOpen} title={isAr ? 'إضافة دور مخصص' : 'Add Custom Role'} onClose={() => setAddModalOpen(false)}>
        <form onSubmit={handleCreateRole} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <TextField
            id="role-name-en"
            label={isAr ? 'اسم الدور (بالإنجليزية)' : 'Role Name (English)'}
            value={formNameEn}
            onChange={(e) => setFormNameEn(e.target.value)}
            required
          />
          <TextField
            id="role-name-ar"
            label={isAr ? 'اسم الدور (بالعربية)' : 'Role Name (Arabic)'}
            value={formNameAr}
            onChange={(e) => setFormNameAr(e.target.value)}
          />
          <TextField
            id="role-key"
            label={isAr ? 'معرف الدور الفريد' : 'Role Key (unique identifier)'}
            value={formKey}
            onChange={(e) => setFormKey(e.target.value)}
            placeholder="e.g. FieldSupervisor"
          />
          <TextField
            id="role-desc"
            label={isAr ? 'الوصف' : 'Description'}
            value={formDesc}
            onChange={(e) => setFormDesc(e.target.value)}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <SelectField
              id="role-color"
              label={isAr ? 'اللون' : 'Color'}
              value={formColor}
              onChange={(e) => setFormColor(e.target.value as CompanyRoleDTO['color'])}
            >
              {['amber', 'emerald', 'blue', 'indigo', 'slate', 'teal', 'violet', 'rose'].map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </SelectField>
            <SelectField
              id="role-icon"
              label={isAr ? 'الأيقونة' : 'Icon'}
              value={formIcon}
              onChange={(e) => setFormIcon(e.target.value as CompanyRoleDTO['icon'])}
            >
              {['shield', 'crown', 'users', 'briefcase', 'user', 'wrench', 'checkSquare', 'star'].map((ic) => (
                <option key={ic} value={ic}>{ic}</option>
              ))}
            </SelectField>
          </div>
          <SelectField
            id="role-scope"
            label={isAr ? 'نطاق المشاريع' : 'Project Scope'}
            value={formScope}
            onChange={(e) => setFormScope(e.target.value as 'all' | 'assigned')}
          >
            <option value="assigned">{isAr ? 'المشاريع المعينة فقط' : 'Assigned projects only'}</option>
            <option value="all">{isAr ? 'جميع المشاريع' : 'All projects'}</option>
          </SelectField>
          <SelectField
            id="role-copy"
            label={isAr ? 'نسخ الصلاحيات من دور حالي' : 'Copy permissions from existing role'}
            value={formCopyRoleKey}
            onChange={(e) => setFormCopyRoleKey(e.target.value)}
          >
            <option value="">{isAr ? 'ابدأ فارغاً' : 'Start empty'}</option>
            {roles.map((r) => (
              <option key={r.key} value={r.key}>
                {isAr ? r.nameAr || r.nameEn : r.nameEn}
              </option>
            ))}
          </SelectField>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
            <Button type="button" variant="secondary" onClick={() => setAddModalOpen(false)}>
              {t.cancel}
            </Button>
            <Button type="submit">{isAr ? 'إنشاء الدور' : 'Create Role'}</Button>
          </div>
        </form>
      </Modal>

      {/* Edit Role Modal */}
      <Modal
        open={Boolean(editRoleModal)}
        title={editRoleModal ? `${isAr ? 'تعديل الدور' : 'Edit Role'} · ${editRoleModal.nameEn}` : ''}
        onClose={() => setEditRoleModal(null)}
      >
        {editRoleModal && (
          <form onSubmit={handleUpdateRole} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <TextField
              id="edit-role-en"
              label={isAr ? 'اسم الدور (بالإنجليزية)' : 'Role Name (English)'}
              value={editRoleModal.nameEn}
              onChange={(e) => setEditRoleModal({ ...editRoleModal, nameEn: e.target.value })}
              required
            />
            <TextField
              id="edit-role-ar"
              label={isAr ? 'اسم الدور (بالعربية)' : 'Role Name (Arabic)'}
              value={editRoleModal.nameAr}
              onChange={(e) => setEditRoleModal({ ...editRoleModal, nameAr: e.target.value })}
            />
            <TextField
              id="edit-role-desc"
              label={isAr ? 'الوصف' : 'Description'}
              value={editRoleModal.description}
              onChange={(e) => setEditRoleModal({ ...editRoleModal, description: e.target.value })}
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <SelectField
                id="edit-role-color"
                label={isAr ? 'اللون' : 'Color'}
                value={editRoleModal.color}
                onChange={(e) => setEditRoleModal({ ...editRoleModal, color: e.target.value as CompanyRoleDTO['color'] })}
              >
                {['amber', 'emerald', 'blue', 'indigo', 'slate', 'teal', 'violet', 'rose'].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </SelectField>
              <SelectField
                id="edit-role-scope"
                label={isAr ? 'نطاق المشاريع' : 'Project Scope'}
                value={editRoleModal.projectScope}
                onChange={(e) => setEditRoleModal({ ...editRoleModal, projectScope: e.target.value as 'all' | 'assigned' })}
              >
                <option value="assigned">{isAr ? 'المشاريع المعينة فقط' : 'Assigned projects only'}</option>
                <option value="all">{isAr ? 'جميع المشاريع' : 'All projects'}</option>
              </SelectField>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
              <Button type="button" variant="secondary" onClick={() => setEditRoleModal(null)}>{t.cancel}</Button>
              <Button type="submit">{isAr ? 'حفظ التغييرات' : 'Save Changes'}</Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Users Holding Role Drawer */}
      <Modal
        open={Boolean(usersDrawerRole)}
        title={isAr ? `الحسابات الحاملة للدور "${usersDrawerRole?.nameAr || usersDrawerRole?.nameEn}"` : `Accounts holding "${usersDrawerRole?.nameEn}"`}
        onClose={() => setUsersDrawerRole(null)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: 0 }}>
            {isAr ? 'قائمة المستخدمين المعينين لهذا الدور.' : 'List of users assigned to this role in the tenant.'}
          </p>
          {roleUsers.length === 0 ? (
            <div style={{ padding: 16, textAlign: 'center', color: 'var(--color-text-muted)' }}>
              {isAr ? 'لا توجد حسابات تحمل هذا الدور حالياً.' : 'No accounts hold this role currently.'}
            </div>
          ) : (
            roleUsers.map((u) => (
              <div key={u.userId} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 12px', background: 'var(--color-surface-subtle)', borderRadius: 8 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{u.fullName}</div>
                  <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>{u.email} {u.employeeCode ? `· ${u.employeeCode}` : ''}</div>
                </div>
              </div>
            ))
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
            <Button variant="secondary" onClick={() => setUsersDrawerRole(null)}>
              {isAr ? 'إغلاق' : 'Close'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Delete Role Confirmation */}
      <Modal
        open={Boolean(deleteRoleTarget)}
        title={deleteRoleTarget ? `${isAr ? 'حذف الدور' : 'Delete Role'} · ${deleteRoleTarget.nameEn}` : 'Delete Role'}
        onClose={() => setDeleteRoleTarget(null)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ margin: 0, fontSize: 13 }}>
            {deleteRoleTarget
              ? isAr
                ? `هل أنت متأكد من حذف الدور "${deleteRoleTarget.nameAr || deleteRoleTarget.nameEn}"؟`
                : `Delete role "${deleteRoleTarget.nameEn}"?`
              : ''}
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button type="button" variant="secondary" onClick={() => setDeleteRoleTarget(null)}>
              {t.cancel}
            </Button>
            <Button type="button" variant="danger" onClick={() => void confirmDeleteRole()}>
              {isAr ? 'حذف' : 'Delete'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

interface GroupRowsProps {
  group: MenuGroup;
  groupTitle: string;
  editableCount: number;
  enabledCount: number;
  groupAllChecked: boolean;
  groupIndeterminate: boolean;
  onGroupSelectAll: (nextVal: boolean) => void;
  batchUpdating: boolean;
  effectiveRoleKey: string;
  lang: Lang;
  matrixCells: Record<string, Record<string, PageActionPermissionsDTO>>;
  onRowSelectAll: (page: MatrixPageDTO, nextVal: boolean) => void;
  onCellChange: (
    pageId: string,
    patch: { action?: 'view' | 'add' | 'edit' | 'delete'; extraKey?: string; value: boolean },
  ) => void;
}

function GroupRows({
  group,
  groupTitle,
  editableCount,
  enabledCount,
  groupAllChecked,
  groupIndeterminate,
  onGroupSelectAll,
  batchUpdating,
  effectiveRoleKey,
  lang,
  matrixCells,
  onRowSelectAll,
  onCellChange,
}: GroupRowsProps) {
  const isAr = lang === 'ar';
  const isSystemAdmin = effectiveRoleKey === 'CompanyAdmin';

  return (
    <>
      <tr className={pagesStyles.permMainRow}>
        <td>
          <div className={pagesStyles.permGroupToggle}>
            <span>{groupTitle}</span>
            <span className={pagesStyles.permGroupMeta}>
              ({enabledCount}/{editableCount > 0 ? editableCount : group.pages.length} {isAr ? 'قوائم' : 'menus'})
            </span>
          </div>
        </td>
        <td>
          {editableCount > 0 ? (
            <label className={`${pagesStyles.permCheckLabel} ${batchUpdating ? pagesStyles.permCheckLabelDisabled : ''}`}>
              <input
                ref={setIndeterminateRef(groupIndeterminate)}
                type="checkbox"
                checked={groupAllChecked}
                disabled={batchUpdating}
                onChange={() => onGroupSelectAll(!groupAllChecked)}
              />
              <span>{isAr ? 'الكل' : 'Select All'}</span>
            </label>
          ) : (
            <span className={pagesStyles.permNotApplicable}>SuperAdmin only</span>
          )}
        </td>
        <td className={pagesStyles.permHideMobile} />
        <td className={pagesStyles.permHideMobile} />
        <td className={pagesStyles.permHideMobile} />
        <td className={pagesStyles.permHideMobile} />
        <td className={pagesStyles.permHideMobile} />
      </tr>

      {group.pages.map((page) => {
        const cell = matrixCells[effectiveRoleKey]?.[page.pageId] || emptyCellForPage(page);
        const subGroupTitle = isAr ? page.subGroupAr || page.subGroup : page.subGroup;
        const pageTitle = isAr ? page.labelAr : page.labelEn;
        const rowSummary = getPageSelectionSummary(page, cell);
        const lockRolesPage = isSystemAdmin && page.pageId === 'settings-roles';

        return (
          <tr key={page.pageId} className={pagesStyles.permSubRow}>
            <td>
              <div className={pagesStyles.permSubLabel}>
                {subGroupTitle ? `${subGroupTitle} › ${pageTitle}` : pageTitle}
              </div>
              <div className={pagesStyles.permSubPath}>{page.path}</div>
            </td>

            {page.superAdminOnly ? (
              <>
                <td>
                  <span className={pagesStyles.permNotApplicable}>SuperAdmin only</span>
                </td>
                <td className={pagesStyles.permNotApplicableCell}>
                  <span className={pagesStyles.permNotApplicable}>—</span>
                </td>
                <td className={pagesStyles.permNotApplicableCell}>
                  <span className={pagesStyles.permNotApplicable}>—</span>
                </td>
                <td className={pagesStyles.permNotApplicableCell}>
                  <span className={pagesStyles.permNotApplicable}>—</span>
                </td>
                <td className={pagesStyles.permNotApplicableCell}>
                  <span className={pagesStyles.permNotApplicable}>—</span>
                </td>
                <td className={pagesStyles.permNotApplicableCell}>
                  <span className={pagesStyles.permNotApplicable}>—</span>
                </td>
              </>
            ) : (
              <>
                <td>
                  <label className={`${pagesStyles.permCheckLabel} ${batchUpdating ? pagesStyles.permCheckLabelDisabled : ''}`}>
                    <input
                      ref={setIndeterminateRef(rowSummary.indeterminate)}
                      type="checkbox"
                      checked={rowSummary.allChecked}
                      disabled={batchUpdating}
                      onChange={() => onRowSelectAll(page, !rowSummary.allChecked)}
                    />
                    <span>{isAr ? 'الكل' : 'Select All'}</span>
                  </label>
                </td>

                <td>
                  <label
                    className={`${pagesStyles.permCheckLabel} ${lockRolesPage ? pagesStyles.permCheckLabelDisabled : ''}`}
                    title={lockRolesPage ? 'Lockout protection: View stays enabled for Company Admin' : 'View'}
                  >
                    <input
                      type="checkbox"
                      checked={cell.view}
                      disabled={lockRolesPage}
                      onChange={(e) => onCellChange(page.pageId, { action: 'view', value: e.target.checked })}
                    />
                    <span>{isAr ? 'عرض' : 'View'}</span>
                  </label>
                </td>

                <td className={!page.addPermission ? pagesStyles.permNotApplicableCell : undefined}>
                  {page.addPermission ? (
                    <label className={pagesStyles.permCheckLabel} title="Add">
                      <input
                        type="checkbox"
                        checked={cell.add}
                        onChange={(e) => onCellChange(page.pageId, { action: 'add', value: e.target.checked })}
                      />
                      <span>{isAr ? 'إضافة' : 'Add'}</span>
                    </label>
                  ) : (
                    <span className={pagesStyles.permNotApplicable}>—</span>
                  )}
                </td>

                <td className={!page.editPermission ? pagesStyles.permNotApplicableCell : undefined}>
                  {page.editPermission ? (
                    <label
                      className={`${pagesStyles.permCheckLabel} ${lockRolesPage ? pagesStyles.permCheckLabelDisabled : ''}`}
                      title={lockRolesPage ? 'Lockout protection: Edit stays enabled for Company Admin' : 'Edit'}
                    >
                      <input
                        type="checkbox"
                        checked={cell.edit}
                        disabled={lockRolesPage}
                        onChange={(e) => onCellChange(page.pageId, { action: 'edit', value: e.target.checked })}
                      />
                      <span>{isAr ? 'تعديل' : 'Edit'}</span>
                    </label>
                  ) : (
                    <span className={pagesStyles.permNotApplicable}>—</span>
                  )}
                </td>

                <td className={!page.deletePermission ? pagesStyles.permNotApplicableCell : undefined}>
                  {page.deletePermission ? (
                    <label className={pagesStyles.permCheckLabel} title="Delete">
                      <input
                        type="checkbox"
                        checked={cell.delete}
                        onChange={(e) => onCellChange(page.pageId, { action: 'delete', value: e.target.checked })}
                      />
                      <span>{isAr ? 'حذف' : 'Delete'}</span>
                    </label>
                  ) : (
                    <span className={pagesStyles.permNotApplicable}>—</span>
                  )}
                </td>

                <td className={page.extraActions.length === 0 ? pagesStyles.permNotApplicableCell : pagesStyles.permExtrasCellMobile}>
                  {page.extraActions.length > 0 ? (
                    <div className={pagesStyles.permExtrasWrap}>
                      {page.extraActions.map((ex) => (
                        <label
                          key={ex.key}
                          title={isAr ? ex.labelAr : ex.labelEn}
                          className={pagesStyles.permCheckLabel}
                          style={{ justifyContent: 'flex-start', textAlign: 'start', whiteSpace: 'normal' }}
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(cell.extras?.[ex.key])}
                            onChange={(e) => onCellChange(page.pageId, { extraKey: ex.key, value: e.target.checked })}
                          />
                          <span>{isAr ? ex.labelAr : ex.labelEn}</span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <span className={pagesStyles.permNotApplicable}>—</span>
                  )}
                </td>
              </>
            )}
          </tr>
        );
      })}
    </>
  );
}
