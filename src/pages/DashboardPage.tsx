import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { MapView } from '../components/MapView';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextAreaField } from '../components/ui/Input';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type {
  AttendanceRecord,
  DailySummaryDTO,
  EmployeeDTO,
  GeofenceDecisionDTO,
  GeofenceZoneDTO,
  MapProviderConfig,
  Principal,
  WorkSite,
} from '../types/api';
import { formatUtcInTimezone } from '../utils/format';
import styles from './DashboardPage.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  workSites: WorkSite[];
  employees: EmployeeDTO[];
  attendance: AttendanceRecord[];
  loading: boolean;
  onRefresh: () => void;
}

type PunchSource = 'web' | 'mobile' | 'manual' | 'biometric' | 'kiosk' | 'qr';

function getBrowserDeviceId(): string {
  try {
    const key = 'sa_device_id';
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const generated = `web-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(key, generated);
    return generated;
  } catch {
    return 'web-browser-01';
  }
}

export function DashboardPage({ lang, user, workSites, employees, attendance, loading, onRefresh }: Props) {
  const t = translations[lang];
  const openSession = attendance.find((a) => a.employeeId === user.userId && a.checkOutUtc === null);
  const selectableSites = workSites.filter((w) => w.active || openSession?.workSiteId === w.id);
  const [selectedSiteId, setSelectedSiteId] = useState(selectableSites[0]?.id || workSites[0]?.id || '');
  const activeSite =
    selectableSites.find((w) => w.id === selectedSiteId) ||
    selectableSites[0] ||
    workSites.find((w) => w.id === selectedSiteId) ||
    workSites[0];

  const [source, setSource] = useState<PunchSource>('web');
  const [remoteNote, setRemoteNote] = useState('');
  const [coords, setCoords] = useState<{ lat: number; lng: number; accuracyMeters: number } | null>(null);
  const [geoDeniedHelp, setGeoDeniedHelp] = useState(false);

  const [zones, setZones] = useState<GeofenceZoneDTO[]>([]);
  const [mapProvider, setMapProvider] = useState<MapProviderConfig | null>(null);
  const [spoofNotice, setSpoofNotice] = useState<string>('');
  const [geoDecision, setGeoDecision] = useState<GeofenceDecisionDTO | null>(null);
  const [todaySummary, setTodaySummary] = useState<DailySummaryDTO | null>(null);
  const [onBreak, setOnBreak] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mapFitTrigger, setMapFitTrigger] = useState(0);

  const activeCheckIns = attendance.filter((a) => a.checkOutUtc === null).length;
  const pendingReviews = attendance.filter((a) => a.approvalStatus === 'pending_review').length;

  const refreshGeofenceContext = useCallback(async (siteId: string, pos: { lat: number; lng: number; accuracyMeters: number } | null) => {
    if (!siteId) return;
    try {
      const zRes = await api.geofenceZones(siteId);
      setZones(zRes.zones);
      setMapProvider(zRes.mapProvider);
      setSpoofNotice(zRes.spoofNotice);
      if (pos) {
        const evalRes = await api.evaluateGeofence({
          workSiteId: siteId,
          latitude: pos.lat,
          longitude: pos.lng,
          accuracyMeters: pos.accuracyMeters,
        });
        setGeoDecision(evalRes.decision);
      } else {
        setGeoDecision(null);
      }
    } catch {
      // Geofence module may be disabled for this company
      setZones([]);
      setGeoDecision(null);
    }
  }, []);

  useEffect(() => {
    if (activeSite?.id) {
      void refreshGeofenceContext(activeSite.id, coords);
    }
  }, [
    activeSite?.id,
    activeSite?.updatedAtUtc,
    activeSite?.latitude,
    activeSite?.longitude,
    activeSite?.radiusMeters,
    coords,
    refreshGeofenceContext,
  ]);

  useEffect(() => {
    const today = new Date().toISOString().slice(0, 7);
    api
      .attendanceTimeline({ yearMonth: today, employeeId: user.userId })
      .then((res) => {
        if (res.summaries.length > 0) {
          setTodaySummary(res.summaries[res.summaries.length - 1]);
        }
        const punches = res.punches;
        const lastPunch = punches[punches.length - 1];
        setOnBreak(lastPunch?.punchType === 'break_start');
      })
      .catch(() => undefined);
  }, [user.userId, attendance.length]);

  function handleSiteChange(siteId: string) {
    setSelectedSiteId(siteId);
    setGeoDecision(null);
    setMapFitTrigger((n) => n + 1);
  }

  function captureBrowserGps() {
    setError(null);
    setGeoDeniedHelp(false);
    if (!navigator.geolocation) {
      setError('Geolocation is unavailable in this browser');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracyMeters: Math.round(pos.coords.accuracy || 15),
        });
        setMapFitTrigger((n) => n + 1);
      },
      (err) => {
        setError(err.message);
        if (err.code === err.PERMISSION_DENIED) {
          setGeoDeniedHelp(true);
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  }

  function simulateSiteCoords() {
    if (!activeSite) return;
    setError(null);
    setGeoDeniedHelp(false);
    setCoords({
      lat: activeSite.latitude,
      lng: activeSite.longitude,
      accuracyMeters: 10,
    });
    setMapFitTrigger((n) => n + 1);
  }

  async function handlePunch(punchType: 'check_in' | 'check_out' | 'break_start' | 'break_end') {
    if (!activeSite) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const idempotencyKey = `punch-${user.userId}-${punchType}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const res = await api.punch({
        workSiteId: activeSite.id,
        punchType,
        source,
        latitude: coords?.lat,
        longitude: coords?.lng,
        accuracyMeters: coords?.accuracyMeters,
        deviceId: getBrowserDeviceId(),
        deviceTimeUtc: new Date().toISOString(),
        idempotencyKey,
        remoteNote: remoteNote.trim() || undefined,
      });
      setGeoDecision(res.geofence);
      if (res.summary) setTodaySummary(res.summary);
      setOnBreak(punchType === 'break_start');
      if (punchType === 'check_in' || punchType === 'check_out') {
        setRemoteNote('');
      }
      setNotice(
        `${punchType.replace('_', ' ')} recorded (${res.geofence.inside ? 'Inside geofence' : `Outside (${res.geofence.distanceMeters}m)`}).`,
      );
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Punch failed');
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<AttendanceRecord>[] = [
    { key: 'emp', header: t.employee, render: (r) => r.employeeName },
    {
      key: 'site',
      header: t.site,
      render: (r) =>
        r.checkedZoneName
          ? `${r.workSiteName} · ${r.checkedZoneName}`
          : `${r.workSiteName} (${r.siteTimezone})`,
    },
    {
      key: 'mode',
      header: t.mode,
      render: (r) => (r.mode === 'remote_no_biometric' ? t.remoteNoBiometric : t.officeGeofence),
    },
    {
      key: 'in',
      header: t.checkInTime,
      numeric: true,
      render: (r) => formatUtcInTimezone(r.checkInUtc, r.siteTimezone, lang),
    },
    {
      key: 'approval',
      header: t.approval,
      render: (r) => (
        <StatusText
          tone={
            r.approvalStatus === 'approved' || r.approvalStatus === 'auto_verified'
              ? 'success'
              : r.approvalStatus === 'rejected'
                ? 'danger'
                : 'warning'
          }
          label={r.approvalStatus.replace('_', ' ')}
        />
      ),
    },
  ];

  const mapCenter = coords
    ? { lat: coords.lat, lng: coords.lng }
    : activeSite
      ? { lat: activeSite.latitude, lng: activeSite.longitude }
      : { lat: 24.7136, lng: 46.6753 };

  const mapMarkers = [
    ...(activeSite
      ? [
          {
            id: 'site-center',
            label: activeSite.name,
            lat: activeSite.latitude,
            lng: activeSite.longitude,
            tone: 'primary' as const,
          },
        ]
      : []),
    ...(coords
      ? [
          {
            id: 'my-pos',
            label: `You (±${coords.accuracyMeters}m)`,
            lat: coords.lat,
            lng: coords.lng,
            accuracyMeters: coords.accuracyMeters,
            tone: geoDecision ? (geoDecision.inside ? ('success' as const) : ('danger' as const)) : ('warning' as const),
          },
        ]
      : []),
  ];

  return (
    <>
      <div className={styles.kpiGrid}>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>{t.presentCount}</span>
          <span className={styles.kpiValue}>{activeCheckIns}</span>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>{t.pendingApprovals}</span>
          <span className={styles.kpiValue}>{pendingReviews}</span>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>{t.workSitesCount}</span>
          <span className={styles.kpiValue}>{workSites.length}</span>
        </div>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>{t.employeesCount}</span>
          <span className={styles.kpiValue}>{employees.length}</span>
        </div>
      </div>

      <Card
        title={t.quickPunchTitle}
        action={
          <StatusText
            tone={onBreak ? 'warning' : openSession ? 'success' : 'neutral'}
            label={onBreak ? 'On Break' : openSession ? t.activeSession : t.noActiveSession}
          />
        }
      >
        <div className={styles.punchGrid}>
          <SelectField
            id="punch-site"
            label={t.selectWorkSite}
            value={activeSite?.id || ''}
            onChange={(e) => handleSiteChange(e.target.value)}
            disabled={Boolean(openSession)}
          >
            {selectableSites.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name} ({ws.siteType === 'remote_area' ? t.remoteNoBiometric : t.officeGeofence})
                {!ws.active ? ' [Inactive]' : ''}
              </option>
            ))}
          </SelectField>

          <SelectField
            id="punch-source"
            label="Punch Source"
            value={source}
            onChange={(e) => setSource(e.target.value as PunchSource)}
          >
            <option value="web">Web Browser</option>
            <option value="mobile">Mobile Browser</option>
            <option value="kiosk">Site Kiosk</option>
            <option value="qr">QR Station</option>
            <option value="manual">Manual / Field Note</option>
          </SelectField>

          <div className={styles.fullSpan}>
            <TextAreaField
              id="punch-note"
              label={t.remoteNote}
              value={remoteNote}
              onChange={(e) => setRemoteNote(e.target.value)}
              placeholder={t.remoteNotePlaceholder}
            />
          </div>
        </div>

        <div className={styles.punchActions}>
          {!openSession ? (
            <Button onClick={() => void handlePunch('check_in')} disabled={busy || !activeSite || !activeSite.active}>
              {t.checkIn}
            </Button>
          ) : (
            <>
              {!onBreak ? (
                <Button variant="secondary" onClick={() => void handlePunch('break_start')} disabled={busy}>
                  {t.breakStart}
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => void handlePunch('break_end')} disabled={busy}>
                  {t.breakEnd}
                </Button>
              )}
              <Button variant="danger" onClick={() => void handlePunch('check_out')} disabled={busy}>
                {t.checkOut}
              </Button>
            </>
          )}

          <Button variant="secondary" onClick={captureBrowserGps} disabled={busy}>
            {t.captureGps}
          </Button>
          <Button variant="secondary" onClick={simulateSiteCoords} disabled={busy || !activeSite}>
            {t.useSiteCoords}
          </Button>

          {coords && (
            <span className={styles.coordsReadout}>
              {coords.lat}, {coords.lng} (±{coords.accuracyMeters}m)
            </span>
          )}
        </div>

        {geoDecision && (
          <div style={{ marginTop: 12, fontSize: 13, color: 'var(--color-text-secondary)' }}>
            Server Geofence Decision:{' '}
            <StatusText
              tone={geoDecision.inside ? 'success' : geoDecision.policyAction === 'block' ? 'danger' : 'warning'}
              label={`${geoDecision.inside ? 'Inside zone' : 'Outside zone'} · ${geoDecision.distanceMeters}m from ${geoDecision.matchedZoneName || 'site'} · policy: ${geoDecision.outsidePolicy}`}
            />
            {geoDecision.riskFlags.length > 0 && ` · Risk flags: ${geoDecision.riskFlags.join(', ')}`}
          </div>
        )}

        {todaySummary && (
          <div style={{ marginTop: 8, fontSize: 12, color: 'var(--color-text-muted)' }}>
            Today Rules Summary ({todaySummary.workDateLocal}): {todaySummary.status} · Worked {todaySummary.workedMinutes}m · Break {todaySummary.breakMinutes}m · OT {todaySummary.overtimeMinutes}m
          </div>
        )}

        {geoDeniedHelp && (
          <div style={{ marginTop: 10, padding: '8px 12px', border: '1px solid var(--color-warning)', borderRadius: 6, fontSize: 12 }}>
            Location access was blocked by your browser. Click the lock/site-info icon next to the URL bar, set Location to Allow, and ensure you are connecting over HTTPS (or localhost).
          </div>
        )}

        {error && <p className={styles.errorText}>{error}</p>}
        {notice && <p style={{ color: 'var(--color-success)', fontSize: 13, marginTop: 8 }}>{notice}</p>}

        {activeSite && (
          <div style={{ marginTop: 14 }}>
            <MapView
              fallbackCenter={mapCenter}
              defaultZoom={15}
              zones={zones}
              markers={mapMarkers}
              attribution={mapProvider?.attribution}
              tileUrlTemplate={mapProvider?.tileUrlTemplate}
              maxZoom={mapProvider?.maxZoom}
              fitTrigger={mapFitTrigger}
              height={280}
              editable={false}
              onMyLocation={(loc) => {
                setGeoDeniedHelp(false);
                setError(null);
                setCoords(loc);
              }}
            />
            {spoofNotice && (
              <p style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 6 }}>{spoofNotice}</p>
            )}
          </div>
        )}
      </Card>

      <Card title={t.recentPunches}>
        <Table
          columns={columns}
          rows={attendance.slice(0, 8)}
          rowKey={(r) => r.id}
          emptyText={t.emptyState}
          loading={loading}
          loadingText={t.loading}
        />
      </Card>
    </>
  );
}
