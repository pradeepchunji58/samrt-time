import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { apiUrl } from '../config/runtime';
import { MapView } from '../components/MapView';
import { ReportHeader } from '../components/ReportHeader';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Modal } from '../components/ui/Modal';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type {
  Company,
  GeofenceZoneDTO,
  LiveDashboardSnapshotDTO,
  LiveEmployeeSnapshotDTO,
  MapProviderConfig,
  Principal,
  WorkSite,
} from '../types/api';
import { formatUtcTimestamp } from '../utils/format';
import dashStyles from './DashboardPage.module.css';
import pagesStyles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
}

export function MonitoringPage({ lang, user, company, workSites }: Props) {
  const t = translations[lang];
  const [view, setView] = useState<'list' | 'map' | 'rollcall'>('list');
  const [siteFilter, setSiteFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [snapshot, setSnapshot] = useState<LiveDashboardSnapshotDTO | null>(null);
  const [mapProvider, setMapProvider] = useState<MapProviderConfig | null>(null);
  const [zones, setZones] = useState<GeofenceZoneDTO[]>([]);
  const [locationTrackingEnabled, setLocationTrackingEnabled] = useState(true);
  const [locationRetentionDays, setLocationRetentionDays] = useState(30);
  const [selectedEmp, setSelectedEmp] = useState<LiveEmployeeSnapshotDTO | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    try {
      const res = await api.monitoringDashboard({
        workSiteId: siteFilter || undefined,
        department: deptFilter || undefined,
      });
      setSnapshot(res.snapshot);
      setMapProvider(res.mapProvider);
      setZones(res.zones ?? []);
      setLocationTrackingEnabled(res.locationTrackingEnabled !== false);
      setLocationRetentionDays(res.locationRetentionDays ?? 30);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load monitoring snapshot');
    }
  }, [siteFilter, deptFilter]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    const es = new EventSource(apiUrl('/monitoring/stream'), { withCredentials: true });
    es.addEventListener('snapshot', () => {
      setSseConnected(true);
      void loadSnapshot();
    });
    es.addEventListener('punch', () => {
      void loadSnapshot();
    });
    es.addEventListener('heartbeat', () => {
      void loadSnapshot();
    });
    es.addEventListener('alert', () => {
      void loadSnapshot();
    });
    es.onerror = () => {
      setSseConnected(false);
    };
    return () => {
      es.close();
    };
  }, [loadSnapshot]);

  async function handleExportRollCallCsv() {
    window.location.href = apiUrl(`/monitoring/roll-call?format=csv${siteFilter ? `&workSiteId=${encodeURIComponent(siteFilter)}` : ''}`);
  }

  async function handlePurgeExpired() {
    setError(null);
    setNotice(null);
    try {
      const res = await api.purgeLocations();
      setNotice(`Purged ${res.purgedCount} expired location coordinate record(s) (retention ${res.retentionDays}d).`);
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Purge failed');
    }
  }

  async function handleSendShiftHeartbeat() {
    setError(null);
    setNotice(null);
    const site = workSites[0];
    try {
      const res = await api.sendMonitoringHeartbeat([
        {
          latitude: site?.latitude || 24.7136,
          longitude: site?.longitude || 46.6753,
          accuracyMeters: 18,
          capturedAtUtc: new Date().toISOString(),
        },
      ]);
      setNotice(`Batched shift heartbeat accepted (${res.acceptedCount} ping).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Heartbeat rejected');
    }
  }

  const counts = snapshot?.counts ?? {
    expected: 0,
    checkedIn: 0,
    onBreak: 0,
    late: 0,
    absent: 0,
    onLeave: 0,
    checkedOut: 0,
    outsideZone: 0,
    stale: 0,
  };

  const departments = Array.from(new Set((snapshot?.employees ?? []).map((e) => e.department))).sort();

  const columns: Column<LiveEmployeeSnapshotDTO>[] = [
    {
      key: 'emp',
      header: t.employee,
      sortValue: (r) => r.employeeName,
      filterType: 'text',
      filterValue: (r) => r.employeeName,
      render: (r) => (
        <button
          type="button"
          onClick={() => setSelectedEmp(r)}
          style={{ background: 'none', border: 'none', padding: 0, textAlign: 'start', fontWeight: 600, color: 'var(--color-primary)', cursor: 'pointer' }}
        >
          {r.employeeName}
        </button>
      ),
    },
    {
      key: 'dept',
      header: t.department,
      filterType: 'select',
      render: (r) => `${r.department} · ${r.workSiteName}`,
    },
    {
      key: 'state',
      header: 'Live State',
      sortValue: (r) => r.state,
      filterType: 'select',
      filterValue: (r) => r.state.replace('_', ' '),
      searchValue: (r) => `${r.state.replace('_', ' ')}${r.isLate ? ' late' : ''}${r.stale ? ' stale' : ''}`,
      render: (r) => (
        <StatusText
          tone={
            r.state === 'checked_in'
              ? 'success'
              : r.state === 'outside_zone' || r.state === 'absent' || r.stale
                ? 'danger'
                : r.state === 'on_break' || r.isLate
                  ? 'warning'
                  : 'neutral'
          }
          label={`${r.state.replace('_', ' ')}${r.isLate ? ' · late' : ''}${r.stale ? ' · stale' : ''}`}
        />
      ),
    },
    {
      key: 'signalStatus',
      header: 'Signal',
      sortValue: (r) => r.signalStatus || (r.lastSignalUtc ? (r.stale ? 'stale' : 'live') : 'no_signal'),
      filterType: 'select',
      filterValue: (r) => {
        const status = r.signalStatus || (r.lastSignalUtc ? (r.stale ? 'stale' : 'live') : 'no_signal');
        return status === 'live' ? 'Live' : status === 'stale' ? 'Stale' : 'No signal';
      },
      render: (r) => {
        const status = r.signalStatus || (r.lastSignalUtc ? (r.stale ? 'stale' : 'live') : 'no_signal');
        return (
          <StatusText
            tone={status === 'live' ? 'success' : status === 'stale' ? 'warning' : 'neutral'}
            label={status === 'live' ? 'Live' : status === 'stale' ? 'Stale' : 'No signal'}
          />
        );
      },
    },
    {
      key: 'sig',
      header: 'Last Signal (UTC)',
      numeric: true,
      sortType: 'date',
      sortValue: (r) => r.lastSignalUtc || '',
      filterType: 'date',
      filterValue: (r) => r.lastSignalUtc || '',
      searchValue: (r) => (r.lastSignalUtc ? formatUtcTimestamp(r.lastSignalUtc) : '—'),
      render: (r) => <span className={pagesStyles.monoCell}>{r.lastSignalUtc ? formatUtcTimestamp(r.lastSignalUtc) : '—'}</span>,
    },
    {
      key: 'flags',
      header: 'Flags',
      filterType: 'text',
      filterValue: (r) => r.riskFlags.join(', ') || '',
      render: (r) => <span className={pagesStyles.monoCell}>{r.riskFlags.join(', ') || '—'}</span>,
    },
  ];

  const centerSite = workSites.find((s) => s.id === siteFilter) || workSites[0];
  const mapMarkers = (snapshot?.employees ?? [])
    .filter((e) => typeof e.latitude === 'number' && typeof e.longitude === 'number')
    .map((e) => ({
      id: e.employeeId,
      label: `${e.employeeName.split(' ')[0]}${e.stale ? ' (stale)' : ''}`,
      lat: e.latitude!,
      lng: e.longitude!,
      accuracyMeters: e.accuracyMeters,
      tone: e.outsideZone
        ? ('danger' as const)
        : e.stale || e.state === 'on_break'
          ? ('warning' as const)
          : ('success' as const),
    }));

  const mapPolylines = (snapshot?.employees ?? [])
    .filter((e) => Array.isArray(e.trail) && e.trail.length >= 2)
    .map((e) => ({
      id: `trail-${e.employeeId}`,
      label: `${e.employeeName} · Last ${e.trail!.length} GPS points`,
      points: e.trail!.map((pt) => ({ lat: pt.latitude, lng: pt.longitude })),
      tone: e.outsideZone ? ('danger' as const) : e.stale ? ('warning' as const) : ('primary' as const),
    }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ReportHeader
        company={company}
        lang={lang}
        reportTitle={t.monitoringTitle}
        subtitle={view === 'rollcall' ? 'Emergency Roll-Call Report' : 'Live Workforce Status'}
      />
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
          gap: 10,
        }}
      >
        {[
          ['Expected', counts.expected],
          ['Checked In', counts.checkedIn],
          ['On Break', counts.onBreak],
          ['Late', counts.late],
          ['Absent', counts.absent],
          ['On Leave', counts.onLeave],
          ['Checked Out', counts.checkedOut],
          ['Outside Zone', counts.outsideZone],
          ['Stale Signal', counts.stale],
        ].map(([label, val]) => (
          <div key={String(label)} className={dashStyles.kpiCard}>
            <span className={dashStyles.kpiLabel}>{label}</span>
            <span className={dashStyles.kpiValue}>{val}</span>
          </div>
        ))}
      </div>

      <Card
        title={t.monitoringTitle}
        action={
          <div className={pagesStyles.actionRow}>
            <StatusText tone={sseConnected ? 'success' : 'neutral'} label={sseConnected ? 'SSE Live' : 'Polling'} />
            <Tabs
              value={view}
              onChange={(v) => setView(v)}
              options={[
                { value: 'list', label: 'List View' },
                { value: 'map', label: 'Map View' },
                { value: 'rollcall', label: 'Emergency Roll-Call' },
              ]}
            />
          </div>
        }
      >
        {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={pagesStyles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}
        {!locationTrackingEnabled && (
          <div className={pagesStyles.warningBannerBox} style={{ marginBottom: 12 }}>
            Shift GPS location ping tracking is disabled in Company Settings (PDPL policy). Clock-in/out punches remain active, and stored GPS coordinates expire after {locationRetentionDays} day(s).
          </div>
        )}

        <div className={pagesStyles.toolbar}>
          <div className={pagesStyles.toolbarGroup}>
            <select
              value={siteFilter}
              onChange={(e) => setSiteFilter(e.target.value)}
              className={pagesStyles.searchInput}
              style={{ maxWidth: 220 }}
            >
              <option value="">All Work Sites</option>
              {workSites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <select
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              className={pagesStyles.searchInput}
              style={{ maxWidth: 200 }}
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
          <div className={pagesStyles.actionRow}>
            <Button size="sm" variant="secondary" onClick={() => void handleSendShiftHeartbeat()}>
              Send Shift Heartbeat
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void handleExportRollCallCsv()}>
              Export Roll-Call CSV
            </Button>
            {(user.permissions.includes('*') || user.permissions.includes('companies:settings')) && (
              <Button size="sm" variant="danger" onClick={() => void handlePurgeExpired()}>
                Purge Expired Locations
              </Button>
            )}
          </div>
        </div>

        {view === 'list' && (
          <Table
            tableId="monitoring-list"
            userId={user.userId}
            columns={columns}
            rows={snapshot?.employees ?? []}
            rowKey={(e) => e.employeeId}
            emptyText="No expected employees match current filters."
          />
        )}

        {view === 'map' && (
          <MapView
            fallbackCenter={{ lat: centerSite?.latitude || 24.7136, lng: centerSite?.longitude || 46.6753 }}
            defaultZoom={12}
            zones={zones}
            markers={mapMarkers}
            polylines={mapPolylines}
            attribution={mapProvider?.attribution}
            tileUrlTemplate={mapProvider?.tileUrlTemplate}
            maxZoom={mapProvider?.maxZoom}
            height={420}
            editable={false}
          />
        )}

        {view === 'rollcall' && (
          <div className={pagesStyles.twoCol}>
            <div>
              <div className={pagesStyles.sectionHeading}>
                Confirmed On-Site / Checked-In ({(snapshot?.employees ?? []).filter((e) => ['checked_in', 'on_break', 'outside_zone'].includes(e.state)).length})
              </div>
              <Table
                tableId="monitoring-rollcall-present"
                userId={user.userId}
                columns={columns.slice(0, 3)}
                rows={(snapshot?.employees ?? []).filter((e) => ['checked_in', 'on_break', 'outside_zone'].includes(e.state))}
                rowKey={(e) => e.employeeId}
                emptyText="None currently checked in."
              />
            </div>
            <div>
              <div className={pagesStyles.sectionHeading}>
                Unaccounted / Absent ({(snapshot?.employees ?? []).filter((e) => e.state === 'absent').length})
              </div>
              <Table
                tableId="monitoring-rollcall-absent"
                userId={user.userId}
                columns={columns.slice(0, 3)}
                rows={(snapshot?.employees ?? []).filter((e) => e.state === 'absent')}
                rowKey={(e) => e.employeeId}
                emptyText="All personnel accounted for."
              />
            </div>
          </div>
        )}
      </Card>

      <Modal open={Boolean(selectedEmp)} title="Employee Live Signal Drill-Down" onClose={() => setSelectedEmp(null)}>
        {selectedEmp && (
          <div className={pagesStyles.modalForm}>
            <div><strong>{selectedEmp.employeeName}</strong> · {selectedEmp.department}</div>
            <div>Work Site: {selectedEmp.workSiteName}</div>
            <div>
              Live State: {selectedEmp.state} · Signal: {selectedEmp.signalStatus || (selectedEmp.stale ? 'stale' : selectedEmp.lastSignalUtc ? 'live' : 'no_signal')}
              {' '}(Late: {String(selectedEmp.isLate)}, Outside Zone: {String(selectedEmp.outsideZone)})
            </div>
            <div className={pagesStyles.monoCell}>Check-In UTC: {selectedEmp.checkInUtc || '—'}</div>
            <div className={pagesStyles.monoCell}>Last Signal UTC: {selectedEmp.lastSignalUtc || '—'}</div>
            <div className={pagesStyles.monoCell}>
              Coords: {selectedEmp.latitude ?? '—'}, {selectedEmp.longitude ?? '—'} (acc: {selectedEmp.accuracyMeters ?? '—'}m)
            </div>
            <div className={pagesStyles.monoCell}>Risk Flags: {selectedEmp.riskFlags.join(', ') || 'None'}</div>
            {Array.isArray(selectedEmp.trail) && selectedEmp.trail.length > 0 && (
              <div>
                <div className={pagesStyles.sectionHeading}>Recent Shift Location Trail ({selectedEmp.trail.length} pts)</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {selectedEmp.trail.map((pt, idx) => (
                    <div key={`${pt.recordedAtUtc}-${idx}`} className={pagesStyles.monoCell}>
                      {idx + 1}. {pt.latitude.toFixed(5)}, {pt.longitude.toFixed(5)} · acc {pt.accuracyMeters ?? '—'}m · {formatUtcTimestamp(pt.recordedAtUtc)}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
