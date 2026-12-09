import { useEffect, useState } from 'react';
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

export function RolesPermissionsPage({ lang, user, company: _company, onRefresh }: RolesPermissionsPageProps) {
  const t = translations[lang];
  const [roles, setRoles] = useState<CompanyRoleDTO[]>([]);
  const [matrixPages, setMatrixPages] = useState<MatrixPageDTO[]>([]);
  const [matrixCells, setMatrixCells] = useState<Record<string, Record<string, PageActionPermissionsDTO>>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load roles and permissions');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  async function handleCreateRole(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.createCompanyRole({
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

  async function handleDeleteRole(role: CompanyRoleDTO) {
    if (!window.confirm(`Delete role "${role.nameEn}"?`)) return;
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

  async function handleCellChange(roleKey: string, pageId: string, patch: { action?: 'view' | 'add' | 'edit' | 'delete'; extraKey?: string; value: boolean }) {
    const prevCells = JSON.parse(JSON.stringify(matrixCells)) as Record<string, Record<string, PageActionPermissionsDTO>>;
    const cell = matrixCells[roleKey]?.[pageId] || { view: false, add: false, edit: false, delete: false, extras: {} };
    const nextCell = { ...cell, extras: { ...(cell.extras || {}) } };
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

    setMatrixCells({
      ...matrixCells,
      [roleKey]: {
        ...(matrixCells[roleKey] || {}),
        [pageId]: nextCell,
      },
    });

    try {
      await api.updatePermissionCell({ roleKey, pageId, patch });
    } catch (err) {
      setMatrixCells(prevCells);
      setError(err instanceof Error ? err.message : 'Failed to update permission matrix');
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

  const roleColumns: Column<CompanyRoleDTO>[] = [
    {
      key: 'role',
      header: 'Role',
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
      render: (r) => <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{r.description || 'Not set'}</span>,
    },
    {
      key: 'accounts',
      header: 'Accounts',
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
      render: (r) => <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{r.lastChangedAtUtc ? new Date(r.lastChangedAtUtc).toLocaleDateString() : 'Never'}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (r) => (
        <div style={{ display: 'flex', gap: 6 }}>
          <Button size="sm" variant="secondary" onClick={() => setEditRoleModal(r)}>
            Edit
          </Button>
          {!r.isBuiltIn && (r.accountsCount ?? 0) === 0 ? (
            <Button size="sm" variant="secondary" onClick={() => void handleDeleteRole(r)}>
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
          columns={roleColumns}
          rows={roles}
          rowKey={(r) => r.id}
          loading={loading}
          loadingText={t.loading}
          emptyText={t.emptyState}
        />
      </Card>

      <Card title="Permission Matrix">
        <div style={{ overflowX: 'auto', width: '100%' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--color-border)', textAlign: 'left' }}>
                <th style={{ padding: '10px 8px' }}>Page / Feature</th>
                {roles.filter((r) => r.active).map((r) => (
                  <th key={r.key} style={{ padding: '10px 8px', textAlign: 'center' }}>
                    {lang === 'ar' ? r.nameAr : r.nameEn}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {matrixPages.map((page) => (
                <tr key={page.pageId} style={{ borderBottom: '1px solid var(--color-border)' }}>
                  <td style={{ padding: '10px 8px', fontWeight: 500 }}>
                    <div>{lang === 'ar' ? page.labelAr : page.labelEn}</div>
                    <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>{page.groupId} · {page.path}</div>
                  </td>
                  {roles.filter((r) => r.active).map((r) => {
                    const cell = matrixCells[r.key]?.[page.pageId] || { view: false, add: false, edit: false, delete: false, extras: {} };
                    const isSystemAdmin = r.key === 'CompanyAdmin';
                    return (
                      <td key={r.key} style={{ padding: '10px 8px', textAlign: 'center', verticalAlign: 'middle' }}>
                        {page.superAdminOnly ? (
                          <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>SuperAdmin</span>
                        ) : (
                          <div style={{ display: 'flex', justifyContent: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <label title="View" style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 2, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={cell.view}
                                disabled={isSystemAdmin && page.pageId === 'settings-roles'}
                                onChange={(e) => void handleCellChange(r.key, page.pageId, { action: 'view', value: e.target.checked })}
                              />
                              V
                            </label>
                            {page.addPermission && (
                              <label title="Add" style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 2, cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={cell.add}
                                  onChange={(e) => void handleCellChange(r.key, page.pageId, { action: 'add', value: e.target.checked })}
                                />
                                A
                              </label>
                            )}
                            {page.editPermission && (
                              <label title="Edit" style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 2, cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={cell.edit}
                                  disabled={isSystemAdmin && page.pageId === 'settings-roles'}
                                  onChange={(e) => void handleCellChange(r.key, page.pageId, { action: 'edit', value: e.target.checked })}
                                />
                                E
                              </label>
                            )}
                            {page.deletePermission && (
                              <label title="Delete" style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 2, cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={cell.delete}
                                  onChange={(e) => void handleCellChange(r.key, page.pageId, { action: 'delete', value: e.target.checked })}
                                />
                                D
                              </label>
                            )}
                            {page.extraActions.map((ex) => (
                              <label key={ex.key} title={lang === 'ar' ? ex.labelAr : ex.labelEn} style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 2, cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  checked={Boolean(cell.extras?.[ex.key])}
                                  onChange={(e) => void handleCellChange(r.key, page.pageId, { extraKey: ex.key, value: e.target.checked })}
                                />
                                {lang === 'ar' ? ex.labelAr : ex.labelEn}
                              </label>
                            ))}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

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
    </div>
  );
}
