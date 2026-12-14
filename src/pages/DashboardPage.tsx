import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { api, type ApiError } from '../api/client';
import { apiUrl } from '../config/runtime';
import { EmployeeAvatar } from '../components/EmployeeAvatar';
import { MapView } from '../components/MapView';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextAreaField } from '../components/ui/Input';
import { StatusText } from '../components/ui/StatusText';
import { translations, type Lang } from '../i18n/translations';
import type {
  AttendanceOverviewDTO,
  AttendanceRecord,
  EmployeeDTO,
  FieldActivityCategory,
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
  view?: 'dashboard' | 'my';
  onRefresh: () => void;
}

const FIELD_CATEGORIES: FieldActivityCategory[] = [
  'Field visit',
  'Government office',
  'Client site',
  'Other',
];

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

export function DashboardPage({ lang, user, workSites, employees, attendance, loading, view = 'dashboard', onRefresh }: Props) {
  const t = translations[lang];
  const [selectedSiteId, setSelectedSiteId] = useState<string>(workSites[0]?.id || '');
  const [overview, setOverview] = useState<AttendanceOverviewDTO | null>(null);
  const [mapProvider, setMapProvider] = useState<MapProviderConfig | null>(null);
  const [onBreak, setOnBreak] = useState(false);
  const [myRecentPunches, setMyRecentPunches] = useState<
    Array<{ id: string; workDateLocal: string; punchType: string; serverTimeUtc: string; source: string; geofenceInside?: boolean }>
  >([]);

  const [remoteNote, setRemoteNote] = useState('');
  const [fieldActivityRequired, setFieldActivityRequired] = useState(false);
  const [fieldCategory, setFieldCategory] = useState<FieldActivityCategory>('Field visit');
  const [fieldAttachmentName, setFieldAttachmentName] = useState('');
  const [fieldAttachmentDataUrl, setFieldAttachmentDataUrl] = useState<string | undefined>(undefined);

  const [blockedInfo, setBlockedInfo] = useState<{ message: string; appLink: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mapFitTrigger, setMapFitTrigger] = useState(0);

  const loadOverview = useCallback(
    async (siteIdOverride?: string) => {
      try {
        const targetId = siteIdOverride ?? (selectedSiteId || undefined);
        const res = await api.attendanceOverview(targetId);
        setOverview(res);
        if (!selectedSiteId && res.selectedProjectId) {
          setSelectedSiteId(res.selectedProjectId);
        }
        if (!res.webPunchAllowed) {
          setBlockedInfo({
            message: res.webPunchBlockedMessage || t.openWorkspaceAppMsg,
            appLink: res.webPunchAppLink || '/mobile',
          });
        } else {
          setBlockedInfo(null);
        }
        const zSiteId = res.selectedProjectId || targetId;
        if (zSiteId) {
          api
            .geofenceZones(zSiteId)
            .then((z) => setMapProvider(z.mapProvider))
            .catch(() => undefined);
        }
      } catch {
        // Fallback smoothly if attendance module or network is reloading
      }
    },
    [selectedSiteId, t.openWorkspaceAppMsg],
  );

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, attendance.length, workSites.length]);

  // Live activity card updates via monitoring SSE stream + light periodic sync
  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadOverview();
    }, 15000);
    let es: EventSource | null = null;
    try {
      if (typeof EventSource !== 'undefined') {
        es = new EventSource(apiUrl('/monitoring/stream'), { withCredentials: true });
        es.onmessage = () => {
          void loadOverview();
        };
      }
    } catch {
      es = null;
    }
    return () => {
      window.clearInterval(timer);
      es?.close();
    };
  }, [loadOverview]);

  useEffect(() => {
    const today = new Date().toISOString().slice(0, 7);
    api
      .attendanceTimeline({ yearMonth: today, employeeId: user.userId })
      .then((res) => {
        const lastPunch = res.punches[res.punches.length - 1];
        setOnBreak(lastPunch?.punchType === 'break_start');
        setMyRecentPunches(res.punches.slice(-10).reverse());
      })
      .catch(() => undefined);
  }, [user.userId, attendance.length]);

  const selectableProjects = useMemo(() => {
    if (overview?.projects && overview.projects.length > 0) return overview.projects;
    return workSites.map((w) => ({
      id: w.id,
      code: w.code,
      name: w.name,
      nameAr: w.nameAr,
      siteType: w.siteType,
      timezone: w.timezone,
      latitude: w.latitude,
      longitude: w.longitude,
      radiusMeters: w.radiusMeters,
      active: w.active,
      webPunchPolicy: w.webPunchPolicy ?? 'allow',
      allowedNetworkCidrs: w.allowedNetworkCidrs ?? [],
    }));
  }, [overview?.projects, workSites]);

  const activeProject =
    selectableProjects.find((p) => p.id === (overview?.selectedProjectId || selectedSiteId)) ||
    selectableProjects[0] ||
    null;

  const openSession =
    overview?.openAttendance ?? attendance.find((a) => a.employeeId === user.userId && a.checkOutUtc === null) ?? null;

  function handleProjectChange(projectId: string) {
    setSelectedSiteId(projectId);
    setBlockedInfo(null);
    setFieldActivityRequired(false);
    setMapFitTrigger((n) => n + 1);
    void loadOverview(projectId);
  }

  function handleAttachmentChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      setFieldAttachmentName('');
      setFieldAttachmentDataUrl(undefined);
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Attachment size must not exceed 2 MB.');
      return;
    }
    setFieldAttachmentName(file.name);
    const reader = new FileReader();
    reader.onload = () => setFieldAttachmentDataUrl(String(reader.result || ''));
    reader.readAsDataURL(file);
  }

  async function handlePunch(punchType: 'check_in' | 'check_out' | 'break_start' | 'break_end') {
    if (!activeProject) return;
    if (fieldActivityRequired && !remoteNote.trim()) {
      setError('Please describe the field activity reason before submitting.');
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const idempotencyKey = `web-${user.userId}-${punchType}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await api.punch({
        workSiteId: activeProject.id,
        punchType,
        deviceId: getBrowserDeviceId(),
        deviceTimeUtc: new Date().toISOString(),
        idempotencyKey,
        remoteNote: remoteNote.trim() || undefined,
        ...(fieldActivityRequired
          ? {
              fieldActivityCategory: fieldCategory,
              fieldActivityAttachmentUrl: fieldAttachmentDataUrl,
            }
          : {}),
      });
      setOnBreak(punchType === 'break_start');
      setFieldActivityRequired(false);
      setFieldAttachmentName('');
      setFieldAttachmentDataUrl(undefined);
      if (punchType === 'check_in' || punchType === 'check_out') {
        setRemoteNote('');
      }
      setNotice(`${punchType.replace('_', ' ')} recorded for ${activeProject.name} (Source: Web).`);
      await loadOverview(activeProject.id);
      onRefresh();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.code === 'WEB_PUNCH_BLOCKED' || apiErr.code === 'WEB_NETWORK_BLOCKED') {
        setBlockedInfo({
          message: apiErr.message || t.openWorkspaceAppMsg,
          appLink: apiErr.appLink || '/mobile',
        });
      } else if (apiErr.code === 'REASON_REQUIRED' || apiErr.code === 'FIELD_ACTIVITY_REQUIRED') {
        setFieldActivityRequired(true);
        setError(apiErr.message || 'Outside geofence: please provide a Field Activity category and comment.');
      } else {
        setError(apiErr.message || 'Punch failed');
      }
    } finally {
      setBusy(false);
    }
  }

  const tiles = overview?.tiles ?? {
    todayCheckedIn: attendance.filter((a) => !a.checkOutUtc).length,
    todayCheckedOut: attendance.filter((a) => Boolean(a.checkOutUtc)).length,
    todayTotal: attendance.length,
    pendingRemoteReviews: attendance.filter((a) => a.approvalStatus === 'pending_review').length,
    activeEmployees: employees.filter((e) => e.active).length,
    configuredSites: workSites.length,
  };

  const zones = overview?.zones ?? [];
  const siteMarkers = activeProject
    ? [
        {
          id: activeProject.id,
          label: activeProject.name,
          lat: activeProject.latitude,
          lng: activeProject.longitude,
          tone: 'primary' as const,
        },
      ]
    : [];

  const recentCards = overview?.recentPunches ?? [];
  const canPunchWeb = overview ? overview.webPunchAllowed : activeProject?.webPunchPolicy !== 'require_mobile_app';

  return (
    <>
      {view === 'dashboard' && (
        <div className={styles.kpiGrid}>
          <div className={styles.kpiCard}>
            <span className={styles.kpiLabel}>{t.todayCheckedInOutTile}</span>
            <span className={styles.kpiValue}>
              {tiles.todayCheckedIn} / {tiles.todayCheckedOut}
            </span>
            <span className={styles.kpiSub}>
              {tiles.todayCheckedIn} checked in · {tiles.todayCheckedOut} checked out
            </span>
          </div>
          <div className={styles.kpiCard}>
            <span className={styles.kpiLabel}>{t.pendingApprovals}</span>
            <span className={styles.kpiValue}>{tiles.pendingRemoteReviews}</span>
            <span className={styles.kpiSub}>Remote & field reviews</span>
          </div>
          <div className={styles.kpiCard}>
            <span className={styles.kpiLabel}>{t.employeesCount}</span>
            <span className={styles.kpiValue}>{tiles.activeEmployees}</span>
            <span className={styles.kpiSub}>Scoped active roster</span>
          </div>
          <div className={styles.kpiCard}>
            <span className={styles.kpiLabel}>{t.workSitesCount}</span>
            <span className={styles.kpiValue}>{tiles.configuredSites}</span>
            <span className={styles.kpiSub}>Assigned project sites</span>
          </div>
        </div>
      )}

      <div className={styles.overviewSplit}>
        <Card
          title={t.timeAndAttendancePanel}
          action={
            <StatusText
              tone={onBreak ? 'warning' : openSession ? 'success' : 'neutral'}
              label={onBreak ? 'On Break' : openSession ? t.activeSession : t.noActiveSession}
            />
          }
        >
          <div className={styles.punchFormStack}>
            <SelectField
              id="overview-project"
              label={t.selectWorkSite}
              value={activeProject?.id || ''}
              onChange={(e) => handleProjectChange(e.target.value)}
              disabled={Boolean(openSession) || selectableProjects.length === 0}
            >
              {selectableProjects.length === 0 ? (
                <option value="">{lang === 'ar' ? 'لا توجد مشاريع بعد' : 'No projects yet'}</option>
              ) : (
                selectableProjects.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name} ({ws.siteType === 'remote_area' ? t.remoteNoBiometric : t.officeGeofence})
                  </option>
                ))
              )}
            </SelectField>

            <div className={styles.sourceReadonlyRow}>
              <span>{t.punchSourceLabel}</span>
              <span className={styles.sourceBadge}>{t.punchSourceWebAuto}</span>
            </div>

            {fieldActivityRequired && (
              <div className={styles.fieldActivityBox}>
                <strong>Field Activity Details Required</strong>
                <SelectField
                  id="overview-fa-cat"
                  label="Reason Category"
                  value={fieldCategory}
                  onChange={(e) => setFieldCategory(e.target.value as FieldActivityCategory)}
                >
                  {FIELD_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </SelectField>
                <TextAreaField
                  id="overview-fa-comment"
                  label="Comment"
                  value={remoteNote}
                  onChange={(e) => setRemoteNote(e.target.value)}
                  placeholder="Explain outside-zone activity"
                />
                <label style={{ fontSize: 12 }}>
                  Optional attachment {fieldAttachmentName ? `(${fieldAttachmentName})` : ''}:
                  <input type="file" accept="image/*,.pdf" onChange={handleAttachmentChange} style={{ display: 'block', marginTop: 4 }} />
                </label>
              </div>
            )}

            {!fieldActivityRequired && (
              <TextAreaField
                id="overview-note"
                label={t.remoteNote}
                value={remoteNote}
                onChange={(e) => setRemoteNote(e.target.value)}
                placeholder={t.remoteNotePlaceholder}
              />
            )}

            {!canPunchWeb || blockedInfo ? (
              <div className={styles.policyBlockedBox}>
                <span>{blockedInfo?.message || t.openWorkspaceAppMsg}</span>
                <a className={styles.appLinkBtn} href={blockedInfo?.appLink || '/mobile'}>
                  Workspace App
                </a>
              </div>
            ) : (
              <div className={styles.punchActions}>
                {!openSession ? (
                  <Button
                    onClick={() => void handlePunch('check_in')}
                    disabled={busy || !activeProject || !activeProject.active}
                  >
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
              </div>
            )}

            {error && <p className={styles.errorText}>{error}</p>}
            {notice && <p className={styles.noticeText}>{notice}</p>}
          </div>
        </Card>

        <Card title={activeProject ? `${activeProject.name} · Geofence Zones` : t.workSites}>
          {activeProject ? (
            <MapView
              fallbackCenter={{ lat: activeProject.latitude, lng: activeProject.longitude }}
              defaultZoom={15}
              zones={zones}
              markers={siteMarkers}
              attribution={mapProvider?.attribution}
              tileUrlTemplate={mapProvider?.tileUrlTemplate}
              maxZoom={mapProvider?.maxZoom}
              fitTrigger={mapFitTrigger}
              height={310}
              editable={false}
              disableGeolocation={true}
            />
          ) : (
            <div style={{ padding: 24, fontSize: 13, color: 'var(--color-text-muted)' }}>
              {lang === 'ar'
                ? 'لا توجد مشاريع بعد. أضف مشروعك الأول من الإعدادات > مواقع العمل لعرض النطاقات الجغرافية.'
                : 'No projects yet. Add your first project in Settings > Work sites & geofences to view site zones.'}
            </div>
          )}
        </Card>
      </div>

      {view === 'my' && (
        <Card title={t.myAttendanceHistoryTitle}>
          {myRecentPunches.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>{t.emptyState}</p>
          ) : (
            <div className={styles.recentCardsGrid}>
              {myRecentPunches.map((p) => (
                <div key={p.id} className={styles.punchCard}>
                  <div className={styles.punchCardBody}>
                    <div className={styles.punchCardHeader}>
                      <span className={styles.punchCardName}>{p.workDateLocal}</span>
                      <span className={styles.directionTag}>{p.punchType.replace('_', ' ').toUpperCase()}</span>
                    </div>
                    <div className={styles.punchCardMeta}>
                      <span>{p.source}</span>
                      <span>·</span>
                      <span>{p.geofenceInside === false ? 'Outside zone' : 'In zone'}</span>
                    </div>
                    <div className={styles.punchCardFooter}>
                      <span>{formatUtcInTimezone(p.serverTimeUtc, activeProject?.timezone || 'UTC', lang)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {view === 'dashboard' && (
        <Card title={t.recentAttendanceCardsTitle}>
          {loading && recentCards.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>{t.loading}</p>
          ) : recentCards.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>{t.emptyState}</p>
          ) : (
            <div className={styles.recentCardsGrid}>
              {recentCards.map((card) => (
                <div key={card.id} className={styles.punchCard}>
                  <EmployeeAvatar
                    name={card.employeeName}
                    photoUrl={card.employeePhotoUrl}
                    photoStatus={card.photoStatus}
                    size="md"
                  />
                  <div className={styles.punchCardBody}>
                    <div className={styles.punchCardHeader}>
                      <span className={styles.punchCardName}>{card.employeeName}</span>
                      <span className={styles.directionTag}>
                        {card.direction === 'out' ? 'OUT' : 'IN'}
                      </span>
                    </div>
                    <div className={styles.punchCardMeta}>
                      <span>{card.workSiteName}</span>
                      <span>·</span>
                      <span>{card.source === 'mobile' ? 'Mobile app' : card.source}</span>
                    </div>
                    <div className={styles.punchCardFooter}>
                      <span>{formatUtcInTimezone(card.occurredAtUtc, activeProject?.timezone || 'UTC', lang)}</span>
                      <StatusText
                        tone={card.insideZone && card.status === 'verified' ? 'success' : 'warning'}
                        label={card.status.replace('_', ' ')}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </>
  );
}
