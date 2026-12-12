import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { MapView, type DraftZoneState } from '../components/MapView';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type {
  EmployeeDTO,
  GeofenceZoneDTO,
  LatLng,
  MapProviderConfig,
  OutsideZonePolicy,
  Principal,
  WorkSite,
} from '../types/api';
import pagesStyles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  workSites: WorkSite[];
  employees: EmployeeDTO[];
}

export function GeofencePage({ lang, user, workSites, employees }: Props) {
  const t = translations[lang];
  const [zones, setZones] = useState<GeofenceZoneDTO[]>([]);
  const [mapProvider, setMapProvider] = useState<MapProviderConfig | null>(null);
  const [spoofNotice, setSpoofNotice] = useState('');
  const [siteId, setSiteId] = useState(workSites[0]?.id || '');
  const activeSite = useMemo(
    () => workSites.find((s) => s.id === siteId) || workSites[0],
    [workSites, siteId],
  );

  const [editingZoneId, setEditingZoneId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [shape, setShape] = useState<'circle' | 'polygon'>('circle');
  const [centerLat, setCenterLat] = useState(activeSite?.latitude || 24.7136);
  const [centerLng, setCenterLng] = useState(activeSite?.longitude || 46.6753);
  const [radiusMeters, setRadiusMeters] = useState('250');
  const [vertices, setVertices] = useState<LatLng[]>([]);
  const [outsidePolicy, setOutsidePolicy] = useState<OutsideZonePolicy>('allow_and_flag');
  const [maxAccuracyMeters, setMaxAccuracyMeters] = useState('150');
  const [temporary, setTemporary] = useState(false);
  const [expiresAtUtc, setExpiresAtUtc] = useState('');
  const [assignedDepartment, setAssignedDepartment] = useState('');
  const [assignedEmployeeId, setAssignedEmployeeId] = useState('');
  const [fitTrigger, setFitTrigger] = useState(0);
  const [saving, setSaving] = useState(false);
  const [deleteZoneTarget, setDeleteZoneTarget] = useState<GeofenceZoneDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canWrite = user.permissions.includes('*') || user.permissions.includes('geofence:write');

  const loadZones = useCallback(async () => {
    try {
      const res = await api.geofenceZones();
      setZones(res.zones);
      setMapProvider(res.mapProvider);
      setSpoofNotice(res.spoofNotice);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load geofence zones');
    }
  }, []);

  useEffect(() => {
    void loadZones();
  }, [loadZones]);

  useEffect(() => {
    if (activeSite && !editingZoneId) {
      setCenterLat(activeSite.latitude);
      setCenterLng(activeSite.longitude);
      setFitTrigger((n) => n + 1);
    }
  }, [activeSite, editingZoneId]);

  const resetFormToNew = useCallback(
    (siteOverride?: WorkSite) => {
      const targetSite = siteOverride || activeSite;
      setEditingZoneId(null);
      setName('');
      setShape('circle');
      setCenterLat(targetSite?.latitude ?? 24.7136);
      setCenterLng(targetSite?.longitude ?? 46.6753);
      setRadiusMeters(String(targetSite?.radiusMeters ?? 250));
      setVertices([]);
      setOutsidePolicy('allow_and_flag');
      setMaxAccuracyMeters('150');
      setTemporary(false);
      setExpiresAtUtc('');
      setAssignedDepartment('');
      setAssignedEmployeeId('');
    },
    [activeSite],
  );

  const startEditingZone = useCallback((z: GeofenceZoneDTO) => {
    setError(null);
    setNotice(null);
    setEditingZoneId(z.id);
    setSiteId(z.workSiteId);
    setName(z.name);
    setShape(z.shape);
    setCenterLat(z.centerLat);
    setCenterLng(z.centerLng);
    setRadiusMeters(String(z.radiusMeters || 250));
    setVertices(z.vertices ? z.vertices.map((v) => ({ ...v })) : []);
    setOutsidePolicy(z.outsidePolicy);
    setMaxAccuracyMeters(String(z.maxAccuracyMeters || 150));
    setTemporary(Boolean(z.temporary));
    setExpiresAtUtc(z.expiresAtUtc ? z.expiresAtUtc.slice(0, 16) : '');
    setAssignedDepartment(z.assignedDepartments?.[0] || '');
    setAssignedEmployeeId(z.assignedEmployeeIds?.[0] || '');
  }, []);

  const persistZone = useCallback(async () => {
    if (!activeSite) {
      setError('Configure at least one work site before saving a geofence zone.');
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Enter a Zone Name before saving.');
      document.getElementById('gf-name')?.focus();
      return;
    }
    if (shape === 'polygon' && vertices.length < 3) {
      setError('Click the map to place at least 3 vertices for a polygon zone.');
      return;
    }

    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      const payload = {
        workSiteId: activeSite.id,
        name: trimmedName,
        shape,
        centerLat: Number(centerLat) || vertices[0]?.lat || activeSite.latitude,
        centerLng: Number(centerLng) || vertices[0]?.lng || activeSite.longitude,
        radiusMeters: Math.max(20, Number(radiusMeters) || 250),
        vertices: shape === 'polygon' ? vertices : [],
        outsidePolicy,
        maxAccuracyMeters: Math.max(10, Number(maxAccuracyMeters) || 150),
        temporary,
        expiresAtUtc: temporary && expiresAtUtc ? new Date(expiresAtUtc).toISOString() : undefined,
        assignedEmployeeIds: assignedEmployeeId ? [assignedEmployeeId] : [],
        assignedDepartments: assignedDepartment ? [assignedDepartment] : [],
      };

      if (editingZoneId) {
        await api.updateGeofenceZone(editingZoneId, payload);
        setNotice(`Updated zone "${trimmedName}".`);
      } else {
        await api.createGeofenceZone(payload);
        setNotice(`Saved new zone "${trimmedName}".`);
      }

      resetFormToNew(activeSite);
      await loadZones();
      setFitTrigger((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save geofence zone');
    } finally {
      setSaving(false);
    }
  }, [
    activeSite,
    assignedDepartment,
    assignedEmployeeId,
    centerLat,
    centerLng,
    editingZoneId,
    expiresAtUtc,
    loadZones,
    maxAccuracyMeters,
    name,
    outsidePolicy,
    radiusMeters,
    resetFormToNew,
    shape,
    temporary,
    vertices,
  ]);

  async function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    await persistZone();
  }

  const handleDeleteZone = useCallback(
    async (zoneId: string) => {
      setError(null);
      setNotice(null);
      setSaving(true);
      try {
        await api.deleteGeofenceZone(zoneId);
        if (editingZoneId === zoneId) {
          resetFormToNew(activeSite);
        }
        setNotice('Geofence zone deleted.');
        await loadZones();
        setFitTrigger((n) => n + 1);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to delete geofence zone');
      } finally {
        setSaving(false);
      }
    },
    [activeSite, editingZoneId, loadZones, resetFormToNew],
  );

  const draftZone: DraftZoneState = useMemo(
    () => ({
      id: editingZoneId,
      shape,
      centerLat,
      centerLng,
      radiusMeters: Math.max(20, Number(radiusMeters) || 250),
      vertices,
    }),
    [editingZoneId, shape, centerLat, centerLng, radiusMeters, vertices],
  );

  const visibleZones = useMemo(
    () => zones.filter((z) => !activeSite || z.workSiteId === activeSite.id),
    [zones, activeSite],
  );

  const siteMarkers = useMemo(
    () =>
      activeSite
        ? [
            {
              id: `site-${activeSite.id}`,
              label: activeSite.name,
              lat: activeSite.latitude,
              lng: activeSite.longitude,
              tone: 'primary' as const,
            },
          ]
        : [],
    [activeSite],
  );

  const columns: Column<GeofenceZoneDTO>[] = [
    {
      key: 'name',
      header: 'Zone',
      sortValue: (z) => z.name,
      filterType: 'text',
      filterValue: (z) => `${z.name} ${workSites.find((w) => w.id === z.workSiteId)?.name || z.workSiteId}`,
      searchValue: (z) => `${z.name} ${workSites.find((w) => w.id === z.workSiteId)?.name || z.workSiteId}`,
      render: (z) => (
        <div>
          <div style={{ fontWeight: 600 }}>{z.name}</div>
          <div className={pagesStyles.moduleMeta}>
            {workSites.find((w) => w.id === z.workSiteId)?.name || z.workSiteId}
            {z.temporary && z.expiresAtUtc ? ` · Temp until ${z.expiresAtUtc.slice(0, 16).replace('T', ' ')}` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'geom',
      header: 'Shape & Threshold',
      sortType: 'number',
      sortValue: (z) => (z.shape === 'polygon' ? z.vertices.length : z.radiusMeters),
      filterType: 'text',
      filterValue: (z) =>
        `${z.shape === 'polygon' ? `Polygon (${z.vertices.length} pts)` : `Circle ${z.radiusMeters}m`} maxAcc ${z.maxAccuracyMeters}m`,
      render: (z) => (
        <span className={pagesStyles.monoCell}>
          {z.shape === 'polygon' ? `Polygon (${z.vertices.length} pts)` : `Circle ${z.radiusMeters}m`} · maxAcc {z.maxAccuracyMeters}m
        </span>
      ),
    },
    {
      key: 'policy',
      header: 'Outside Policy',
      filterType: 'select',
      filterValue: (z) => z.outsidePolicy.replace(/_/g, ' '),
      render: (z) => (
        <StatusText
          tone={z.outsidePolicy === 'block' ? 'danger' : z.outsidePolicy === 'require_reason_and_approval' ? 'warning' : 'neutral'}
          label={z.outsidePolicy.replace(/_/g, ' ')}
        />
      ),
    },
    {
      key: 'act',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (z) =>
        canWrite ? (
          <div className={pagesStyles.actionRow}>
            <Button
              size="sm"
              variant={editingZoneId === z.id ? 'primary' : 'secondary'}
              onClick={() => startEditingZone(z)}
            >
              {editingZoneId === z.id ? 'Editing' : 'Edit'}
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={saving}
              onClick={() => setDeleteZoneTarget(z)}
            >
              Delete
            </Button>
          </div>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card title={t.geofenceTitle}>
        {spoofNotice && (
          <div className={pagesStyles.dbStatusRow} style={{ marginBottom: 12 }}>
            <span className={pagesStyles.moduleMeta}>{spoofNotice}</span>
          </div>
        )}
        {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={pagesStyles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

        <div className={pagesStyles.twoCol}>
          <div style={{ minWidth: 0 }}>
            <MapView
              zones={visibleZones}
              markers={siteMarkers}
              fallbackCenter={
                activeSite
                  ? { lat: activeSite.latitude, lng: activeSite.longitude }
                  : { lat: 24.7136, lng: 46.6753 }
              }
              defaultZoom={15}
              height={380}
              attribution={mapProvider?.attribution}
              tileUrlTemplate={mapProvider?.tileUrlTemplate}
              maxZoom={mapProvider?.maxZoom}
              fitTrigger={fitTrigger}
              editable={canWrite}
              selectedZoneId={editingZoneId}
              draftZone={canWrite ? draftZone : null}
              saving={saving}
              onDraftChange={(next) => {
                setShape(next.shape);
                setCenterLat(next.centerLat);
                setCenterLng(next.centerLng);
                setRadiusMeters(String(next.radiusMeters));
                setVertices(next.vertices);
              }}
              onSelectZone={(zone) => {
                if (canWrite) startEditingZone(zone);
              }}
              onSaveDraft={() => void persistZone()}
              onCancelDraft={() => {
                setError(null);
                resetFormToNew(activeSite);
                setFitTrigger((n) => n + 1);
              }}
              onDeleteZone={(id) => {
                const match = zones.find((z) => z.id === id);
                if (match) setDeleteZoneTarget(match);
              }}
            />
          </div>

          <form className={pagesStyles.modalForm} onSubmit={handleFormSubmit}>
            <div className={pagesStyles.twoCol}>
              <SelectField
                id="gf-site"
                label="Work Site"
                value={siteId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSiteId(nextId);
                  if (!editingZoneId) {
                    const nextSite = workSites.find((s) => s.id === nextId);
                    if (nextSite) {
                      setCenterLat(nextSite.latitude);
                      setCenterLng(nextSite.longitude);
                    }
                  }
                }}
              >
                {workSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </SelectField>
              <SelectField
                id="gf-shape"
                label="Zone Shape"
                value={shape}
                onChange={(e) => setShape(e.target.value === 'polygon' ? 'polygon' : 'circle')}
              >
                <option value="circle">Circle (Haversine Radius)</option>
                <option value="polygon">Polygon (Ray-Casting)</option>
              </SelectField>
            </div>

            <TextField
              id="gf-name"
              label={editingZoneId ? 'Editing Zone Name' : 'Zone Name'}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Main Gate Perimeter"
              required
            />

            <div className={pagesStyles.twoCol}>
              <TextField
                id="gf-lat"
                type="number"
                step="0.000001"
                label="Center Latitude"
                value={String(centerLat)}
                onChange={(e) => setCenterLat(Number(e.target.value))}
              />
              <TextField
                id="gf-lng"
                type="number"
                step="0.000001"
                label="Center Longitude"
                value={String(centerLng)}
                onChange={(e) => setCenterLng(Number(e.target.value))}
              />
            </div>

            <div className={pagesStyles.twoCol}>
              <TextField
                id="gf-rad"
                type="number"
                min="20"
                step="10"
                label="Radius (meters)"
                value={radiusMeters}
                onChange={(e) => setRadiusMeters(e.target.value)}
                disabled={shape === 'polygon'}
              />
              <TextField
                id="gf-acc"
                type="number"
                min="10"
                label="Accuracy Threshold (m)"
                value={maxAccuracyMeters}
                onChange={(e) => setMaxAccuracyMeters(e.target.value)}
              />
            </div>

            <SelectField
              id="gf-pol"
              label="Outside-Zone Policy"
              value={outsidePolicy}
              onChange={(e) => setOutsidePolicy(e.target.value as OutsideZonePolicy)}
            >
              <option value="block">Block check-in/out outside zone</option>
              <option value="allow_and_flag">Allow and flag for review</option>
              <option value="require_reason_and_approval">Require field reason & supervisor approval</option>
            </SelectField>

            <div className={pagesStyles.twoCol}>
              <SelectField
                id="gf-dept"
                label="Restrict to Department (optional)"
                value={assignedDepartment}
                onChange={(e) => setAssignedDepartment(e.target.value)}
              >
                <option value="">All Departments</option>
                {Array.from(new Set(employees.map((e) => e.department))).map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </SelectField>
              <SelectField
                id="gf-emp"
                label="Restrict to Employee (optional)"
                value={assignedEmployeeId}
                onChange={(e) => setAssignedEmployeeId(e.target.value)}
              >
                <option value="">All Employees</option>
                {employees.map((e) => (
                  <option key={e.userId} value={e.userId}>
                    {e.fullName}
                  </option>
                ))}
              </SelectField>
            </div>

            <label className={pagesStyles.checkboxRow}>
              <input type="checkbox" checked={temporary} onChange={(e) => setTemporary(e.target.checked)} />
              <span>Temporary field zone with expiry timestamp</span>
            </label>
            {temporary && (
              <TextField
                id="gf-exp"
                type="datetime-local"
                label="Expires At"
                value={expiresAtUtc}
                onChange={(e) => setExpiresAtUtc(e.target.value)}
              />
            )}

            <div className={pagesStyles.actionRow}>
              <Button type="submit" disabled={!canWrite || saving}>
                {saving ? 'Saving...' : editingZoneId ? 'Save Zone Changes' : 'Save Geofence Zone'}
              </Button>
              {editingZoneId && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={saving}
                  onClick={() => {
                    setError(null);
                    resetFormToNew(activeSite);
                  }}
                >
                  Cancel Edit
                </Button>
              )}
            </div>
          </form>
        </div>

        <div style={{ marginTop: 18 }}>
          <Table
            tableId="geofence-zones"
            userId={user.userId}
            columns={columns}
            rows={zones}
            rowKey={(z) => z.id}
            emptyText="No geofence zones configured."
          />
        </div>
      </Card>

      <Modal
        open={Boolean(deleteZoneTarget)}
        onClose={() => {
          if (!saving) setDeleteZoneTarget(null);
        }}
        title={lang === 'ar' ? 'تأكيد حذف النطاق الجغرافي' : 'Confirm Delete Geofence Zone'}
      >
        <div className={pagesStyles.modalForm}>
          <p style={{ margin: 0, fontSize: 13 }}>
            {lang === 'ar'
              ? `هل أنت متأكد من حذف النطاق "${deleteZoneTarget?.name}"؟`
              : `Delete geofence zone "${deleteZoneTarget?.name}"? This action cannot be undone.`}
          </p>
          <div className={pagesStyles.actionRow}>
            <Button
              variant="danger"
              disabled={saving}
              onClick={async () => {
                if (!deleteZoneTarget) return;
                await handleDeleteZone(deleteZoneTarget.id);
                setDeleteZoneTarget(null);
              }}
            >
              {saving ? 'Deleting...' : lang === 'ar' ? 'حذف' : 'Delete'}
            </Button>
            <Button
              variant="secondary"
              disabled={saving}
              onClick={() => setDeleteZoneTarget(null)}
            >
              {t.cancel}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
