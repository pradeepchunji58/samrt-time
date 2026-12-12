import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { TextField, SelectField } from '../../components/ui/Input';
import { Table, type Column } from '../../components/ui/Table';
import { translations, type Lang } from '../../i18n/translations';
import type { Company, Principal } from '../../types/api';
import pagesStyles from '../Pages.module.css';

interface RolesPermissionsPageProps {
  lang: Lang;
  user: Principal;
  company?: Company;
  onRefresh: () => void;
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

export function RolesPermissionsPage({ lang, user, company: _company, onRefresh }: RolesPermissionsPageProps) {
  const t = translations[lang];
  const [roles, setRoles] = useState<CompanyRoleDTO[]>([]);
  const [matrixPages, setMatrixPages] = useState<MatrixPageDTO[]>([]);
  const [matrixCells, setMatrixCells] = useState<Record<string, Record<string, PageActionPermissionsDTO>>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedRoleKey, setSelectedRoleKey] = useState<string>('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [menuSearch, setMenuSearch] = useState('');
  const [batchUpdating, setBatchUpdating] = useState(false);

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [editRoleModal, setEditRoleModal] = useState<CompanyRoleDTO | null>(null);
  const [usersDrawerRole, setUsersDrawerRole] = useState<CompanyRoleDTO | null>(null);
  const [roleUsers, setRoleUsers] = useState<Array<{ userId: string; fullName: string; email: string; employeeCode?: string }>>([]);

  const [formNameEn, setFormNameEn] = useState('');
  const [formNameAr, setFormNameAr] = useState('');
  const [formKey, setFormKey] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formColor, setFormColor] = useState<CompanyRoleDTO['color']>('indigo');
  const [formIcon, setFormIcon] = useState<CompanyRoleDTO['icon']>('shield');
  const [formScope, setFormScope] = useState<'all' | 'assigned'>('assigned');
  const [formCopyRoleKey, setFormCopyRoleKey] = useState('');

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getRolesAndPermissions();
      setRoles(res.roles);
      setMatrixPages(res.pages);
      setMatrixCells(res.cells);
      const activeList = res.roles.filter((r) => r.active);
      setSelectedRoleKey((prev) => {
        if (prev && activeList.some((r) => r.key === prev)) return prev;
        return activeList[0]?.key || res.roles[0]?.key || '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load roles and permissions');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const activeRoles = useMemo(() => roles.filter((r) => r.active), [roles]);
  const selectedRole = useMemo(
    () => activeRoles.find((r) => r.key === selectedRoleKey) || activeRoles[0] || null,
    [activeRoles, selectedRoleKey],
  );
  const effectiveRoleKey = selectedRole?.key || '';

  const menuGroups = useMemo<MenuGroup[]>(() => {
    const query = menuSearch.trim().toLowerCase();
    const groups: MenuGroup[] = [];
    const byGroupId = new Map<string, MenuGroup>();

    for (const page of matrixPages) {
      if (query) {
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
        if (!hay.includes(query)) continue;
      }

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
  }, [matrixPages, menuSearch]);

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

  function toggleGroupCollapsed(groupId: string) {
    setCollapsedGroups((prev) => ({
      ...prev,
      [groupId]: !prev[groupId],
    }));
  }

  function setAllGroupsCollapsed(collapsed: boolean) {
    const next: Record<string, boolean> = {};
    for (const grp of menuGroups) next[grp.groupId] = collapsed;
    setCollapsedGroups(next);
  }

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
      setNotice('Role created successfully.');
      setAddModalOpen(false);
      setFormNameEn('');
      setFormNameAr('');
      setFormKey('');
      setFormDesc('');
      if (created?.key) setSelectedRoleKey(created.key);
      void loadData();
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
      setNotice('Role updated successfully.');
      setEditRoleModal(null);
      void loadData();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update role');
    }
  }

  async function handleToggleActive(role: CompanyRoleDTO) {
    setError(null);
    try {
      await api.toggleCompanyRole(role.id, !role.active);
      setNotice(`Role "${role.nameEn}" ${role.active ? 'retired' : 'restored'}.`);
      void loadData();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle role');
    }
  }

  const [deleteRoleTarget, setDeleteRoleTarget] = useState<CompanyRoleDTO | null>(null);

  async function confirmDeleteRole() {
    if (!deleteRoleTarget) return;
    const role = deleteRoleTarget;
    setDeleteRoleTarget(null);
    setError(null);
    try {
      await api.deleteCompanyRole(role.id);
      setNotice(`Role "${role.nameEn}" deleted.`);
      void loadData();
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

    // Optimistic update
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
        setNotice('Company Admin View and Edit access to Roles & Access cannot be removed (lockout protection kept enabled).');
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
    const el = document.getElementById('permission-matrix-section');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const roleColumns: Column<CompanyRoleDTO>[] = [
    {
      key: 'role',
      header: 'Role',
      sortType: 'text',
      filterType: 'text',
      sortValue: (r) => (lang === 'ar' ? r.nameAr : r.nameEn),
      filterValue: (r) => `${r.nameEn} ${r.nameAr} ${r.key}`,
      render: (r) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              padding: '4px 10px',
              borderRadius: 12,
              backgroundColor: `var(--color-${r.color}-soft, var(--color-surface-subtle))`,
              color: `var(--color-${r.color}, var(--color-text))`,
              fontWeight: 600,
              fontSize: 12,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            {r.isCrown && '👑'} {lang === 'ar' ? r.nameAr : r.nameEn}
          </span>
        </div>
      ),
    },
    {
      key: 'description',
      header: 'Description',
      sortType: 'text',
      filterType: 'text',
      sortValue: (r) => r.description || '',
      filterValue: (r) => r.description || '',
      render: (r) => <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{r.description || 'Not set'}</span>,
    },
    {
      key: 'accounts',
      header: 'Accounts',
      numeric: true,
      sortType: 'number',
      filterType: 'text',
      sortValue: (r) => r.accountsCount ?? 0,
      filterValue: (r) => String(r.accountsCount ?? 0),
      render: (r) => (
        <button
          type="button"
          onClick={() => void openUsersDrawer(r)}
          style={{ background: 'none', border: 'none', color: 'var(--color-primary)', cursor: 'pointer', fontWeight: 600, fontSize: 13 }}
        >
          {r.accountsCount ?? 0} users (view)
        </button>
      ),
    },
    {
      key: 'active',
      header: 'Active',
      sortType: 'text',
      filterType: 'select',
      sortValue: (r) => (r.active ? 'Active' : 'Retired'),
      filterValue: (r) => (r.active ? 'Active' : 'Retired'),
      render: (r) => (
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12 }}>
          <input
            type="checkbox"
            checked={r.active}
            onChange={() => void handleToggleActive(r)}
          />
          {r.active ? 'Active' : 'Retired'}
        </label>
      ),
    },
    {
      key: 'lastChanged',
      header: 'Last Changed',
      sortType: 'date',
      filterType: 'date',
      sortValue: (r) => r.lastChangedAtUtc || '',
      render: (r) => <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{r.lastChangedAtUtc ? new Date(r.lastChangedAtUtc).toLocaleDateString() : 'Never'}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      sortable: false,
      filterType: 'none',
      render: (r) => (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {r.active && (
            <Button size="sm" variant="secondary" onClick={() => jumpToRoleMatrix(r.key)}>
              Permissions
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => setEditRoleModal(r)}>
            Edit
          </Button>
          {!r.isBuiltIn && (r.accountsCount ?? 0) === 0 ? (
            <Button size="sm" variant="secondary" onClick={() => setDeleteRoleTarget(r)}>
              Delete
            </Button>
          ) : (
            <Button size="sm" variant="secondary" disabled title="Built-in or has active accounts">
              Delete
            </Button>
          )}
        </div>
      ),
    },
  ];

  const isMenuSearchActive = menuSearch.trim().length > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24, width: '100%' }}>
      <Card
        title="Roles & Permissions"
        action={
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="sm" variant="secondary" onClick={() => void loadData()}>
              Refresh
            </Button>
            {['SuperAdmin', 'CompanyAdmin'].includes(user.role) && (
              <Button size="sm" onClick={() => setAddModalOpen(true)}>
                + Add Role
              </Button>
            )}
          </div>
        }
      >
        {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={pagesStyles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

        <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginTop: 0, marginBottom: 16 }}>
          A one-line description keeps the matrix readable; switching a role off retires it so it disappears from sign-up and assign-role pickers, while everyone who already holds it keeps working as before.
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

      <div id="permission-matrix-section">
        <Card
          title={selectedRole ? `Permission Matrix — ${lang === 'ar' ? selectedRole.nameAr : selectedRole.nameEn}` : 'Permission Matrix'}
          action={
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button size="sm" variant="secondary" onClick={() => setAllGroupsCollapsed(false)}>
                Expand all
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setAllGroupsCollapsed(true)}>
                Collapse all
              </Button>
            </div>
          }
        >
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginTop: 0, marginBottom: 12 }}>
            Select a role below, then expand each Main Menu group to configure Sub Menu permissions. Column headings remain visible while scrolling.
          </p>

          {/* Role selector tabs */}
          <div className={pagesStyles.permRoleBar} role="tablist" aria-label="Select role for permission matrix">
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
                    {lang === 'ar' ? r.nameAr : r.nameEn}
                  </span>
                  {stats && (
                    <span className={pagesStyles.permRoleCount}>
                      {stats.enabled}/{stats.total}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Search & quick summary toolbar */}
          <div className={pagesStyles.permToolbar}>
            <div style={{ minWidth: 260, flex: '1 1 260px', maxWidth: 420 }}>
              <TextField
                id="perm-menu-search"
                label="Filter menus or permissions"
                value={menuSearch}
                onChange={(e) => setMenuSearch(e.target.value)}
                placeholder="Search by main menu, sub menu, path, or action..."
              />
            </div>
            {selectedRole && (
              <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                Role scope: <strong>{selectedRole.projectScope === 'all' ? 'All projects' : 'Assigned projects only'}</strong>
                {selectedRole.key === 'CompanyAdmin' ? ' · Lockout protection active on Roles & Access' : ''}
              </div>
            )}
          </div>

          {!effectiveRoleKey ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--color-text-muted)' }}>
              No active roles available.
            </div>
          ) : menuGroups.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--color-text-muted)' }}>
              No menus match "{menuSearch}".
            </div>
          ) : (
            <div className={pagesStyles.permMatrixScroll}>
              <table className={pagesStyles.permMatrixTable}>
                <thead className={pagesStyles.permMatrixThead}>
                  <tr>
                    <th className={pagesStyles.permColMenu}>Main Menu / Sub Menu</th>
                    <th className={pagesStyles.permColSelectAll}>Select All</th>
                    <th className={pagesStyles.permColAction}>View</th>
                    <th className={pagesStyles.permColAction}>Add</th>
                    <th className={pagesStyles.permColAction}>Edit</th>
                    <th className={pagesStyles.permColAction}>Delete</th>
                    <th className={pagesStyles.permColExtras}>Additional Permissions</th>
                  </tr>
                </thead>
                <tbody>
                  {menuGroups.map((group) => {
                    const isCollapsed = !isMenuSearchActive && Boolean(collapsedGroups[group.groupId]);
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
                    const groupTitle = lang === 'ar' ? group.groupLabelAr : group.groupLabelEn;

                    return (
                      <GroupRows
                        key={group.groupId}
                        group={group}
                        groupTitle={groupTitle}
                        isCollapsed={isCollapsed}
                        onToggleCollapse={() => toggleGroupCollapsed(group.groupId)}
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
      </div>

      {/* Add Role Modal */}
      <Modal open={addModalOpen} title="Add Custom Role" onClose={() => setAddModalOpen(false)}>
        <form onSubmit={handleCreateRole} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <TextField
            id="role-name-en"
            label="Role Name (English)"
            value={formNameEn}
            onChange={(e) => setFormNameEn(e.target.value)}
            required
          />
          <TextField
            id="role-name-ar"
            label="Role Name (Arabic)"
            value={formNameAr}
            onChange={(e) => setFormNameAr(e.target.value)}
          />
          <TextField
            id="role-key"
            label="Role Key (unique identifier)"
            value={formKey}
            onChange={(e) => setFormKey(e.target.value)}
            placeholder="e.g. FieldSupervisor"
          />
          <TextField
            id="role-desc"
            label="Description"
            value={formDesc}
            onChange={(e) => setFormDesc(e.target.value)}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <SelectField
              id="role-color"
              label="Chip Color"
              value={formColor}
              onChange={(e) => setFormColor(e.target.value as CompanyRoleDTO['color'])}
            >
              {['amber', 'emerald', 'blue', 'indigo', 'slate', 'teal', 'violet', 'rose'].map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </SelectField>
            <SelectField
              id="role-icon"
              label="Icon"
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
            label="Project Scope"
            value={formScope}
            onChange={(e) => setFormScope(e.target.value as 'all' | 'assigned')}
          >
            <option value="assigned">Assigned projects only</option>
            <option value="all">All projects</option>
          </SelectField>
          <SelectField
            id="role-copy"
            label="Copy permissions from existing role"
            value={formCopyRoleKey}
            onChange={(e) => setFormCopyRoleKey(e.target.value)}
          >
            <option value="">Start empty</option>
            {roles.map((r) => (
              <option key={r.key} value={r.key}>
                {r.nameEn}
              </option>
            ))}
          </SelectField>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
            <Button type="button" variant="secondary" onClick={() => setAddModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Create Role</Button>
          </div>
        </form>
      </Modal>

      {/* Edit Role Modal */}
      <Modal open={Boolean(editRoleModal)} title={editRoleModal ? `Edit Role · ${editRoleModal.nameEn}` : ''} onClose={() => setEditRoleModal(null)}>
        {editRoleModal && (
          <form onSubmit={handleUpdateRole} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <TextField
              id="edit-role-en"
              label="Role Name (English)"
              value={editRoleModal.nameEn}
              onChange={(e) => setEditRoleModal({ ...editRoleModal, nameEn: e.target.value })}
              required
            />
            <TextField
              id="edit-role-ar"
              label="Role Name (Arabic)"
              value={editRoleModal.nameAr}
              onChange={(e) => setEditRoleModal({ ...editRoleModal, nameAr: e.target.value })}
            />
            <TextField
              id="edit-role-desc"
              label="Description"
              value={editRoleModal.description}
              onChange={(e) => setEditRoleModal({ ...editRoleModal, description: e.target.value })}
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <SelectField
                id="edit-role-color"
                label="Chip Color"
                value={editRoleModal.color}
                onChange={(e) => setEditRoleModal({ ...editRoleModal, color: e.target.value as CompanyRoleDTO['color'] })}
              >
                {['amber', 'emerald', 'blue', 'indigo', 'slate', 'teal', 'violet', 'rose'].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </SelectField>
              <SelectField
                id="edit-role-scope"
                label="Project Scope"
                value={editRoleModal.projectScope}
                onChange={(e) => setEditRoleModal({ ...editRoleModal, projectScope: e.target.value as 'all' | 'assigned' })}
              >
                <option value="assigned">Assigned projects only</option>
                <option value="all">All projects</option>
              </SelectField>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
              <Button type="button" variant="secondary" onClick={() => setEditRoleModal(null)}>Cancel</Button>
              <Button type="submit">Save Changes</Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Users Holding Role Drawer */}
      <Modal open={Boolean(usersDrawerRole)} title={`Accounts holding "${usersDrawerRole?.nameEn}"`} onClose={() => setUsersDrawerRole(null)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', margin: 0 }}>
            List of users assigned to this role in the tenant.
          </p>
          {roleUsers.length === 0 ? (
            <div style={{ padding: 16, textAlign: 'center', color: 'var(--color-text-muted)' }}>No accounts hold this role currently.</div>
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
              Close
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(deleteRoleTarget)}
        title={deleteRoleTarget ? `Delete Role · ${deleteRoleTarget.nameEn}` : 'Delete Role'}
        onClose={() => setDeleteRoleTarget(null)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ margin: 0, fontSize: 13 }}>
            {deleteRoleTarget ? `Delete role "${deleteRoleTarget.nameEn}"?` : ''}
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button type="button" variant="secondary" onClick={() => setDeleteRoleTarget(null)}>
              Cancel
            </Button>
            <Button type="button" variant="danger" onClick={() => void confirmDeleteRole()}>
              Delete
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
  isCollapsed: boolean;
  onToggleCollapse: () => void;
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
  isCollapsed,
  onToggleCollapse,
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
  const isSystemAdmin = effectiveRoleKey === 'CompanyAdmin';

  return (
    <>
      <tr className={pagesStyles.permMainRow}>
        <td>
          <button
            type="button"
            className={pagesStyles.permGroupToggle}
            onClick={onToggleCollapse}
            aria-expanded={!isCollapsed}
          >
            {isCollapsed ? <ChevronRight size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
            <span>{groupTitle}</span>
            <span className={pagesStyles.permGroupMeta}>
              ({enabledCount}/{editableCount > 0 ? editableCount : group.pages.length} menus)
            </span>
          </button>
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
              <span>Select All</span>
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

      {!isCollapsed &&
        group.pages.map((page) => {
          const cell = matrixCells[effectiveRoleKey]?.[page.pageId] || emptyCellForPage(page);
          const subGroupTitle = lang === 'ar' ? page.subGroupAr || page.subGroup : page.subGroup;
          const pageTitle = lang === 'ar' ? page.labelAr : page.labelEn;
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
                      <span>Select All</span>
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
                      <span>View</span>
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
                        <span>Add</span>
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
                        <span>Edit</span>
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
                        <span>Delete</span>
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
                            title={lang === 'ar' ? ex.labelAr : ex.labelEn}
                            className={pagesStyles.permCheckLabel}
                            style={{ justifyContent: 'flex-start', textAlign: 'left', whiteSpace: 'normal' }}
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(cell.extras?.[ex.key])}
                              onChange={(e) => onCellChange(page.pageId, { extraKey: ex.key, value: e.target.checked })}
                            />
                            <span>{lang === 'ar' ? ex.labelAr : ex.labelEn}</span>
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
