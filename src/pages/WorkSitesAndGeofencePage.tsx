import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { Table, type Column } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type { Company, EmployeeDTO, Principal, ProjectLocationDTO, WorkSite } from '../types/api';
import { GeofencePage } from './GeofencePage';
import { WorkSitesPage } from './WorkSitesPage';
import pagesStyles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
  employees: EmployeeDTO[];
  loading: boolean;
  initialTab?: 'sites' | 'geofences' | 'locations';
  onRefresh: () => void;
}

export function WorkSitesAndGeofencePage({
  lang,
  user,
  company,
  workSites,
  employees,
  loading,
  initialTab,
  onRefresh,
}: Props) {
  const t = translations[lang];
  const isAr = lang === 'ar';
  const [tab, setTab] = useState<'sites' | 'geofences' | 'locations'>(initialTab || 'sites');
  const [locations, setLocations] = useState<ProjectLocationDTO[]>([]);
  const [locLoading, setLocLoading] = useState(false);
  const [locError, setLocError] = useState<string | null>(null);
  const [locModalOpen, setLocModalOpen] = useState(false);
  const [locEditing, setLocEditing] = useState<ProjectLocationDTO | null>(null);
  const [locProjectId, setLocProjectId] = useState(workSites[0]?.id || '');
  const [locType, setLocType] = useState<'camp' | 'site'>('site');
  const [locName, setLocName] = useState('');
  const [locCode, setLocCode] = useState('');
  const [locAddr, setLocAddr] = useState('');
  const [deleteLocTarget, setDeleteLocTarget] = useState<ProjectLocationDTO | null>(null);
  const [deletingLoc, setDeletingLoc] = useState(false);

  const canWrite = user.permissions.includes('*') || user.permissions.includes('worksites:write') || user.permissions.includes('assets:config');

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  const loadLocations = useCallback(async () => {
    setLocLoading(true);
    setLocError(null);
    try {
      const res = await api.listProjectLocations();
      setLocations(res.items);
    } catch (err) {
      setLocError(err instanceof Error ? err.message : 'Failed to load locations');
    } finally {
      setLocLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'locations') {
      void loadLocations();
    }
  }, [tab, loadLocations, company?.id]);

  async function handleSaveLocation(e: FormEvent) {
    e.preventDefault();
    setLocError(null);
    try {
      const payload = {
        projectId: locProjectId || workSites[0]?.id || '',
        type: locType,
        name: locName.trim(),
        code: locCode.trim() || undefined,
        address: locAddr.trim() || undefined,
        active: true,
      };
      if (locEditing) {
        await api.updateProjectLocation(locEditing.id, payload);
      } else {
        await api.createProjectLocation(payload);
      }
      setLocModalOpen(false);
      await loadLocations();
    } catch (err) {
      setLocError(err instanceof Error ? err.message : 'Failed to save location');
    }
  }

  async function confirmDeleteLocation() {
    if (!deleteLocTarget) return;
    setDeletingLoc(true);
    setLocError(null);
    try {
      await api.deleteProjectLocation(deleteLocTarget.id);
      setDeleteLocTarget(null);
      await loadLocations();
    } catch (err) {
      setLocError(err instanceof Error ? err.message : 'Failed to delete location');
    } finally {
      setDeletingLoc(false);
    }
  }

  const locationColumns: Column<ProjectLocationDTO>[] = [
    {
      key: 'project',
      header: isAr ? 'المشروع' : 'Project',
      filterType: 'select',
      render: (l) => workSites.find((w) => w.id === l.projectId)?.name || (l.projectId ? l.projectId : isAr ? 'بدون مشروع' : 'No project'),
    },
    {
      key: 'type',
      header: isAr ? 'النوع' : 'Type',
      filterType: 'select',
      render: (l) => (l.type === 'camp' ? 'Camp' : 'Site'),
    },
    { key: 'name', header: isAr ? 'الاسم' : 'Location Name', filterType: 'text', render: (l) => l.name },
    { key: 'code', header: isAr ? 'الرمز' : 'Code', filterType: 'text', render: (l) => l.code || '—' },
    { key: 'addr', header: isAr ? 'العنوان' : 'Address', filterType: 'text', render: (l) => l.address || '—' },
    ...(canWrite
      ? [
          {
            key: 'act',
            header: t.actions,
            sortable: false,
            filterType: 'none' as const,
            render: (l: ProjectLocationDTO) => (
              <div className={pagesStyles.actionRow}>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setLocEditing(l);
                    setLocProjectId(l.projectId);
                    setLocType(l.type);
                    setLocName(l.name);
                    setLocCode(l.code || '');
                    setLocAddr(l.address || '');
                    setLocModalOpen(true);
                  }}
                >
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => setDeleteLocTarget(l)}
                >
                  Delete
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title={isAr ? 'مواقع العمل والنطاقات الجغرافية' : 'Work Sites and Geofence Zones'}
        action={
          <Tabs
            value={tab}
            onChange={(v) => setTab(v as typeof tab)}
            options={[
              { value: 'sites', label: `${t.workSitesGeofencesTabSites} (${workSites.length})` },
              { value: 'geofences', label: t.workSitesGeofencesTabZones },
              { value: 'locations', label: isAr ? 'المواقع والمخيمات الفرعية' : 'Project Locations (Camps/Sites)' },
            ]}
          />
        }
      >
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-muted)' }}>
          {isAr
            ? 'إدارة مواقع العمل والمشاريع والمخيمات الفرعية وحدود النطاق الجغرافي.'
            : 'Manage work sites, project sub-locations (camps/sites), circle/polygon geofence boundaries, and web punch policies.'}
        </p>
      </Card>

      {tab === 'sites' && (
        <WorkSitesPage
          lang={lang}
          user={user}
          company={company}
          workSites={workSites}
          employees={employees}
          loading={loading}
          onRefresh={onRefresh}
        />
      )}

      {tab === 'geofences' && (
        <GeofencePage lang={lang} user={user} workSites={workSites} employees={employees} />
      )}

      {tab === 'locations' && (
        <Card
          title={isAr ? `مواقع ومخيمات المشاريع (${locations.length})` : `Project Locations (${locations.length})`}
          action={
            canWrite && workSites.length > 0 && (
              <Button
                size="sm"
                onClick={() => {
                  setLocEditing(null);
                  setLocProjectId(workSites[0]?.id || '');
                  setLocType('site');
                  setLocName('');
                  setLocCode('');
                  setLocAddr('');
                  setLocModalOpen(true);
                }}
              >
                + {isAr ? 'إضافة موقع' : 'Add Location'}
              </Button>
            )
          }
        >
          {workSites.length === 0 && (
            <div style={{ marginBottom: 12, fontSize: 13, color: 'var(--color-text-secondary)' }}>
              {isAr ? 'أضف مشروعاً في تبويب مواقع العمل أولاً لإنشاء المواقع والمخيمات الفرعية.' : 'No projects yet. Add your first project in the Work Sites tab before adding sub-locations.'}
            </div>
          )}
          {locError && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{locError}</div>}
          <Table
            tableId="project-locations"
            userId={user.userId}
            columns={locationColumns}
            rows={locations}
            rowKey={(l) => l.id}
            loading={locLoading}
            loadingText={t.loading}
            emptyText={t.emptyState}
          />
        </Card>
      )}

      <Modal
        open={locModalOpen}
        onClose={() => setLocModalOpen(false)}
        title={locEditing ? 'Edit Project Location' : 'Add Project Location'}
      >
        <form onSubmit={handleSaveLocation} className={pagesStyles.modalForm}>
          <SelectField id="ws-loc-proj" label="Project" value={locProjectId} onChange={(e) => setLocProjectId(e.target.value)} required>
            {workSites.map((ws) => (
              <option key={ws.id} value={ws.id}>{ws.name}</option>
            ))}
          </SelectField>
          <SelectField id="ws-loc-type" label="Type" value={locType} onChange={(e) => setLocType(e.target.value as 'camp' | 'site')}>
            <option value="site">Site</option>
            <option value="camp">Camp</option>
          </SelectField>
          <TextField id="ws-loc-name" label="Name" value={locName} onChange={(e) => setLocName(e.target.value)} required />
          <TextField id="ws-loc-code" label="Code" value={locCode} onChange={(e) => setLocCode(e.target.value)} />
          <TextField id="ws-loc-addr" label="Address" value={locAddr} onChange={(e) => setLocAddr(e.target.value)} />
          <div className={pagesStyles.actionRow}>
            <Button type="submit">{t.save}</Button>
            <Button type="button" variant="secondary" onClick={() => setLocModalOpen(false)}>{t.cancel}</Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(deleteLocTarget)}
        onClose={() => {
          if (!deletingLoc) setDeleteLocTarget(null);
        }}
        title={isAr ? 'تأكيد حذف الموقع' : 'Confirm Delete Project Location'}
      >
        <div className={pagesStyles.modalForm}>
          <p style={{ margin: 0, fontSize: 13 }}>
            {isAr
              ? `هل أنت متأكد من حذف الموقع "${deleteLocTarget?.name}"؟`
              : `Delete project location "${deleteLocTarget?.name}"? This action cannot be undone.`}
          </p>
          <div className={pagesStyles.actionRow}>
            <Button
              variant="danger"
              disabled={deletingLoc}
              onClick={() => void confirmDeleteLocation()}
            >
              {deletingLoc ? 'Deleting...' : isAr ? 'حذف' : 'Delete'}
            </Button>
            <Button
              variant="secondary"
              disabled={deletingLoc}
              onClick={() => setDeleteLocTarget(null)}
            >
              {t.cancel}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

