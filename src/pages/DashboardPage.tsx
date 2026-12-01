import { useState } from 'react';
import { api } from '../api/client';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextAreaField } from '../components/ui/Input';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type { AttendanceRecord, EmployeeDTO, Principal, WorkSite } from '../types/api';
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

export function DashboardPage({ lang, user, workSites, employees, attendance, loading, onRefresh }: Props) {
  const t = translations[lang];
  const [selectedSiteId, setSelectedSiteId] = useState(workSites[0]?.id || '');
  const activeSite = workSites.find((w) => w.id === selectedSiteId) || workSites[0];

  const [mode, setMode] = useState<'office_geofence' | 'remote_no_biometric'>(
    activeSite?.siteType === 'remote_area' ? 'remote_no_biometric' : 'office_geofence',
  );
  const [remoteNote, setRemoteNote] = useState('');
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openSession = attendance.find((a) => a.employeeId === user.userId && a.checkOutUtc === null);
  const activeCheckIns = attendance.filter((a) => a.checkOutUtc === null).length;
  const pendingReviews = attendance.filter((a) => a.approvalStatus === 'pending_review').length;

  function handleSiteChange(siteId: string) {
    setSelectedSiteId(siteId);
    const site = workSites.find((w) => w.id === siteId);
    if (site) {
      setMode(site.siteType === 'remote_area' ? 'remote_no_biometric' : 'office_geofence');
    }
  }

  function captureBrowserGps() {
    setError(null);
    if (!navigator.geolocation) {
      setError('Geolocation is unavailable in this browser');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => setCoords({ lat: Number(pos.coords.latitude.toFixed(5)), lng: Number(pos.coords.longitude.toFixed(5)) }),
      (err) => setError(err.message),
    );
  }

  function simulateSiteCoords() {
    if (!activeSite) return;
    setCoords({ lat: activeSite.latitude, lng: activeSite.longitude });
  }

  async function handleCheckIn() {
    if (!activeSite) return;
    setError(null);
    setBusy(true);
    try {
      await api.checkIn({
        workSiteId: activeSite.id,
        mode,
        latitude: coords?.lat,
        longitude: coords?.lng,
        remoteNote,
      });
      setRemoteNote('');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check-in failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleCheckOut() {
    setError(null);
    setBusy(true);
    try {
      await api.checkOut();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check-out failed');
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<AttendanceRecord>[] = [
    { key: 'emp', header: t.employee, render: (r) => r.employeeName },
    { key: 'site', header: t.site, render: (r) => `${r.workSiteName} (${r.siteTimezone})` },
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
            tone={openSession ? 'success' : 'neutral'}
            label={openSession ? t.activeSession : t.noActiveSession}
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
            {workSites.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name} ({ws.siteType === 'remote_area' ? t.remoteNoBiometric : t.officeGeofence})
              </option>
            ))}
          </SelectField>

          <SelectField
            id="punch-mode"
            label={t.punchMode}
            value={mode}
            onChange={(e) => setMode(e.target.value as 'office_geofence' | 'remote_no_biometric')}
            disabled={Boolean(openSession)}
          >
            <option value="office_geofence">{t.officeGeofence}</option>
            <option value="remote_no_biometric">{t.remoteNoBiometric}</option>
          </SelectField>

          {mode === 'remote_no_biometric' && !openSession && (
            <div className={styles.fullSpan}>
              <TextAreaField
                id="punch-note"
                label={t.remoteNote}
                value={remoteNote}
                onChange={(e) => setRemoteNote(e.target.value)}
                placeholder={t.remoteNotePlaceholder}
              />
            </div>
          )}
        </div>

        <div className={styles.punchActions}>
          {!openSession ? (
            <>
              <Button onClick={handleCheckIn} disabled={busy || !activeSite}>
                {t.checkIn}
              </Button>
              <Button variant="secondary" onClick={captureBrowserGps} disabled={busy}>
                {t.captureGps}
              </Button>
              <Button variant="secondary" onClick={simulateSiteCoords} disabled={busy || !activeSite}>
                {t.useSiteCoords}
              </Button>
            </>
          ) : (
            <Button variant="danger" onClick={handleCheckOut} disabled={busy}>
              {t.checkOut}
            </Button>
          )}

          {coords && (
            <span className={styles.coordsReadout}>
              {coords.lat}, {coords.lng}
            </span>
          )}
        </div>
        {error && <p className={styles.errorText}>{error}</p>}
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
