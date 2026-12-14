import { useCallback, useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { api } from '../api/client';
import { MapView, type DraftZoneState } from '../components/MapView';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Modal } from '../components/ui/Modal';
import { SelectField, TextAreaField, TextField } from '../components/ui/Input';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type {
  Company,
  EmployeeDTO,
  GeocodeResultDTO,
  LatLng,
  MapProviderConfig,
  OutsideZonePolicy,
  Principal,
  PunchChannel,
  ShiftDefinitionDTO,
  WorkSite,
  WorkSiteQrDTO,
} from '../types/api';
import pagesStyles from './Pages.module.css';
import styles from './WorkSitesPage.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
  employees: EmployeeDTO[];
  loading: boolean;
  onRefresh: () => void;
}

interface EditableZoneDraft {
  clientKey: string;
  id?: string;
  name: string;
  shape: 'circle' | 'polygon';
  centerLatStr: string;
  centerLngStr: string;
  radiusMetersStr: string;
  vertices: LatLng[];
  outsidePolicy: OutsideZonePolicy;
  maxAccuracyMetersStr: string;
  active: boolean;
}

interface WorkSiteFormState {
  id: string | null;
  name: string;
  nameAr: string;
  code: string;
  address: string;
  department: string;
  siteType: 'office' | 'remote_area';
  timezone: string;
  active: boolean;
  defaultShiftId: string;
  shiftStartLocal: string;
  shiftEndLocal: string;
  weekendDaysOverride: string[];
  managerId: string;
  managerName: string;
  contactPhone: string;
  notes: string;
  webPunchPolicy: 'allow' | 'allow_network_only' | 'require_mobile_app';
  allowedNetworkCidrsText: string;
  overridePunchSources: boolean;
  allowedPunchSources: PunchChannel[];
  zones: EditableZoneDraft[];
}

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const TIMEZONES = [
  'Asia/Riyadh',
  'Asia/Dubai',
  'Asia/Kuwait',
  'Asia/Bahrain',
  'Asia/Qatar',
  'Africa/Cairo',
  'Europe/London',
  'UTC',
];

const ENTRY_RULE_LABELS: Record<OutsideZonePolicy, string> = {
  block: 'Block',
  allow_and_flag: 'Allow-and-flag',
  require_reason_and_approval: 'Require-reason',
};

function makeZoneKey(): string {
  return `z-${Math.random().toString(36).slice(2, 9)}`;
}

function isValidLat(n: number): boolean {
  return Number.isFinite(n) && n >= -90 && n <= 90;
}

function isValidLng(n: number): boolean {
  return Number.isFinite(n) && n >= -180 && n <= 180;
}

function computePolygonCentroid(vertices: LatLng[]): LatLng | null {
  if (vertices.length === 0) return null;
  const lat = vertices.reduce((sum, v) => sum + v.lat, 0) / vertices.length;
  const lng = vertices.reduce((sum, v) => sum + v.lng, 0) / vertices.length;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function computePolygonAreaSqMeters(vertices: LatLng[]): number {
  if (vertices.length < 3) return 0;
  const meanLat = vertices.reduce((s, v) => s + v.lat, 0) / vertices.length;
  const cosLat = Math.max(0.1, Math.cos((meanLat * Math.PI) / 180));
  const kx = 111320 * cosLat;
  const ky = 110540;
  let sum = 0;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const x1 = a.lng * kx;
    const y1 = a.lat * ky;
    const x2 = b.lng * kx;
    const y2 = b.lat * ky;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function formatAreaLabel(sqMeters: number): string {
  if (!Number.isFinite(sqMeters) || sqMeters <= 0) return '—';
  const rounded = Math.round(sqMeters);
  const ha = sqMeters / 10000;
  if (ha >= 1) {
    return `${rounded.toLocaleString()} m² (${ha.toFixed(2)} ha)`;
  }
  return `${rounded.toLocaleString()} m²`;
}

function defaultFormFromCompany(company?: Company): WorkSiteFormState {
  const tz = company?.defaultTimezone || 'Asia/Riyadh';
  return {
    id: null,
    name: '',
    nameAr: '',
    code: '',
    address: '',
    department: '',
    siteType: 'office',
    timezone: tz,
    active: true,
    defaultShiftId: '',
    shiftStartLocal: company?.defaultShift?.startLocal || '08:30',
    shiftEndLocal: company?.defaultShift?.endLocal || '17:00',
    weekendDaysOverride: [],
    managerId: '',
    managerName: '',
    contactPhone: '',
    notes: '',
    webPunchPolicy: 'allow',
    allowedNetworkCidrsText: '',
    overridePunchSources: false,
    allowedPunchSources: company?.allowedPunchSources?.length ? [...company.allowedPunchSources] : ['web', 'mobile', 'qr'],
    zones: [
      {
        clientKey: makeZoneKey(),
        name: 'Primary Zone',
        shape: 'circle',
        centerLatStr: '24.713600',
        centerLngStr: '46.675300',
        radiusMetersStr: '250',
        vertices: [],
        outsidePolicy: 'allow_and_flag',
        maxAccuracyMetersStr: '150',
        active: true,
      },
    ],
  };
}

function formFromWorkSite(site: WorkSite): WorkSiteFormState {
  const sourceZones =
    site.zones && site.zones.length > 0
      ? site.zones.map((z) => ({
          clientKey: makeZoneKey(),
          id: z.id,
          name: z.name,
          shape: z.shape,
          centerLatStr: Number(z.centerLat).toFixed(6),
          centerLngStr: Number(z.centerLng).toFixed(6),
          radiusMetersStr: String(z.radiusMeters || 250),
          vertices: (z.vertices || []).map((v) => ({ ...v })),
          outsidePolicy: z.outsidePolicy,
          maxAccuracyMetersStr: String(z.maxAccuracyMeters || 150),
          active: z.active !== false,
        }))
      : [
          {
            clientKey: makeZoneKey(),
            name: `${site.name} Zone 1`,
            shape: 'circle' as const,
            centerLatStr: Number(site.latitude).toFixed(6),
            centerLngStr: Number(site.longitude).toFixed(6),
            radiusMetersStr: String(site.radiusMeters || 250),
            vertices: [],
            outsidePolicy: (site.verificationMode === 'remote_reason'
              ? 'require_reason_and_approval'
              : 'allow_and_flag') as OutsideZonePolicy,
            maxAccuracyMetersStr: '150',
            active: true,
          },
        ];

  return {
    id: site.id,
    name: site.name || '',
    nameAr: site.nameAr || '',
    code: site.code || '',
    address: site.address || '',
    department: site.department || '',
    siteType: site.siteType || 'office',
    timezone: site.timezone || 'Asia/Riyadh',
    active: site.active !== false,
    defaultShiftId: site.defaultShiftId || '',
    shiftStartLocal: site.shiftStartLocal || '08:30',
    shiftEndLocal: site.shiftEndLocal || '17:00',
    weekendDaysOverride: site.weekendDaysOverride ? [...site.weekendDaysOverride] : [],
    managerId: site.managerId || '',
    managerName: site.managerName || '',
    contactPhone: site.contactPhone || '',
    notes: site.notes || '',
    webPunchPolicy: site.webPunchPolicy || 'allow',
    allowedNetworkCidrsText: (site.allowedNetworkCidrs || []).join(', '),
    overridePunchSources: Boolean(site.allowedPunchSources && site.allowedPunchSources.length > 0),
    allowedPunchSources:
      site.allowedPunchSources && site.allowedPunchSources.length > 0
        ? [...site.allowedPunchSources]
        : ['web', 'mobile', 'qr'],
    zones: sourceZones,
  };
}

function serializeFormSnapshot(state: WorkSiteFormState): string {
  return JSON.stringify({
    ...state,
    zones: state.zones.map((z) => ({
      id: z.id || '',
      name: z.name,
      shape: z.shape,
      centerLatStr: z.centerLatStr,
      centerLngStr: z.centerLngStr,
      radiusMetersStr: z.radiusMetersStr,
      vertices: z.vertices,
      outsidePolicy: z.outsidePolicy,
      maxAccuracyMetersStr: z.maxAccuracyMetersStr,
      active: z.active,
    })),
  });
}

export function WorkSitesPage({ lang, user, company, workSites, employees, loading, onRefresh }: Props) {
  const t = translations[lang];
  const isAr = lang === 'ar';
  const canWrite = user.permissions.includes('*') || user.permissions.includes('worksites:write');

  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [deptFilter, setDeptFilter] = useState<string>('all');

  const [shifts, setShifts] = useState<ShiftDefinitionDTO[]>([]);
  const [mapProvider, setMapProvider] = useState<MapProviderConfig | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [formState, setFormState] = useState<WorkSiteFormState>(() => defaultFormFromCompany(company));
  const [initialSnapshot, setInitialSnapshot] = useState<string>('');
  const [activeZoneIdx, setActiveZoneIdx] = useState(0);
  const [fitTrigger, setFitTrigger] = useState(0);

  const [unsavedPromptOpen, setUnsavedPromptOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pageNotice, setPageNotice] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [pendingDeleteSite, setPendingDeleteSite] = useState<WorkSite | null>(null);
  const [qrModalSite, setQrModalSite] = useState<WorkSite | null>(null);
  const [qrData, setQrData] = useState<WorkSiteQrDTO | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrCopied, setQrCopied] = useState(false);

  useEffect(() => {
    api
      .schedulingShifts()
      .then((res) => setShifts(res.items || []))
      .catch(() => undefined);
    api
      .geofenceZones()
      .then((res) => setMapProvider(res.mapProvider))
      .catch(() => undefined);
  }, [company?.id]);

  const isDirty = useMemo(() => {
    if (!drawerOpen) return false;
    return serializeFormSnapshot(formState) !== initialSnapshot;
  }, [drawerOpen, formState, initialSnapshot]);

  const departmentOptions = useMemo(() => {
    const set = new Set<string>(company?.departments || []);
    for (const s of workSites) {
      if (s.department) set.add(s.department);
      for (const d of s.assignedDepartments || []) {
        if (d) set.add(d);
      }
    }
    for (const e of employees) {
      if (e.department) set.add(e.department);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [company?.departments, workSites, employees]);

  const filteredSites = useMemo(() => {
    return workSites.filter((s) => {
      if (statusFilter === 'active' && !s.active) return false;
      if (statusFilter === 'inactive' && s.active) return false;
      if (deptFilter !== 'all') {
        const siteDepts = new Set<string>([
          ...(s.department ? [s.department] : []),
          ...(s.assignedDepartments || []),
        ]);
        if (!siteDepts.has(deptFilter)) return false;
      }
      return true;
    });
  }, [workSites, statusFilter, deptFilter]);

  const openAddDrawer = useCallback(() => {
    const next = defaultFormFromCompany(company);
    if (shifts.length > 0) {
      next.defaultShiftId = shifts[0].id;
      next.shiftStartLocal = shifts[0].startLocal;
      next.shiftEndLocal = shifts[0].endLocal;
    }
    setFormState(next);
    setInitialSnapshot(serializeFormSnapshot(next));
    setActiveZoneIdx(0);
    setPanelError(null);
    setFieldErrors({});
    setUnsavedPromptOpen(false);
    setDrawerOpen(true);
    setTimeout(() => setFitTrigger((n) => n + 1), 60);
  }, [company, shifts]);

  const openEditDrawer = useCallback((site: WorkSite) => {
    const next = formFromWorkSite(site);
    setFormState(next);
    setInitialSnapshot(serializeFormSnapshot(next));
    setActiveZoneIdx(0);
    setPanelError(null);
    setFieldErrors({});
    setUnsavedPromptOpen(false);
    setDrawerOpen(true);
    setTimeout(() => setFitTrigger((n) => n + 1), 60);
  }, []);

  const requestCloseDrawer = useCallback(() => {
    if (saving) return;
    if (isDirty) {
      setUnsavedPromptOpen(true);
      return;
    }
    setDrawerOpen(false);
    setUnsavedPromptOpen(false);
  }, [isDirty, saving]);

  const forceDiscardAndClose = useCallback(() => {
    setUnsavedPromptOpen(false);
    setDrawerOpen(false);
    setPanelError(null);
    setFieldErrors({});
  }, []);

  const activeZone = formState.zones[activeZoneIdx] || formState.zones[0];

  const updateActiveZone = useCallback(
    (updater: (prev: EditableZoneDraft) => EditableZoneDraft) => {
      setFormState((prev) => {
        const nextZones = prev.zones.map((z, idx) => (idx === activeZoneIdx ? updater(z) : z));
        return { ...prev, zones: nextZones };
      });
    },
    [activeZoneIdx],
  );

  const mapZones = useMemo(
    () =>
      formState.zones
        .filter((z, idx) => idx !== activeZoneIdx)
        .map((z, i) => ({
          id: z.id || `other-${i}`,
          companyId: company?.id || '',
          workSiteId: formState.id || 'draft-site',
          name: z.name || `Zone ${i + 1}`,
          shape: z.shape,
          centerLat: isValidLat(Number(z.centerLatStr)) ? Number(z.centerLatStr) : 24.7136,
          centerLng: isValidLng(Number(z.centerLngStr)) ? Number(z.centerLngStr) : 46.6753,
          radiusMeters: Math.max(20, Number(z.radiusMetersStr) || 250),
          vertices: z.vertices,
          outsidePolicy: z.outsidePolicy,
          maxAccuracyMeters: Math.max(5, Number(z.maxAccuracyMetersStr) || 150),
          temporary: false,
          assignedEmployeeIds: [],
          assignedDepartments: [],
          assignedShiftIds: [],
          active: z.active,
          createdAtUtc: '',
        })),
    [formState.zones, activeZoneIdx, company?.id, formState.id],
  );

  const draftZoneForMap: DraftZoneState | null = useMemo(() => {
    if (!activeZone) return null;
    const latNum = Number(activeZone.centerLatStr);
    const lngNum = Number(activeZone.centerLngStr);
    const radNum = Number(activeZone.radiusMetersStr);
    return {
      id: activeZone.id || null,
      shape: activeZone.shape,
      centerLat: isValidLat(latNum) ? latNum : 24.7136,
      centerLng: isValidLng(lngNum) ? lngNum : 46.6753,
      radiusMeters: Number.isFinite(radNum) && radNum >= 20 ? radNum : 20,
      vertices: activeZone.vertices,
    };
  }, [activeZone]);

  const handleMapDraftChange = useCallback(
    (next: DraftZoneState) => {
      updateActiveZone((prev) => ({
        ...prev,
        shape: next.shape,
        centerLatStr: next.centerLat.toFixed(6),
        centerLngStr: next.centerLng.toFixed(6),
        radiusMetersStr: String(Math.max(20, Math.round(next.radiusMeters))),
        vertices: next.vertices,
      }));
    },
    [updateActiveZone],
  );

  const handleMapSearchSelect = useCallback(
    (item: GeocodeResultDTO) => {
      updateActiveZone((prev) => {
        if (prev.shape === 'circle') {
          return {
            ...prev,
            centerLatStr: item.lat.toFixed(6),
            centerLngStr: item.lng.toFixed(6),
          };
        }
        return {
          ...prev,
          centerLatStr: item.lat.toFixed(6),
          centerLngStr: item.lng.toFixed(6),
        };
      });
    },
    [updateActiveZone],
  );

  const liveAreaInfo = useMemo(() => {
    if (!activeZone) return { valid: false, label: '—' };
    if (activeZone.shape === 'polygon') {
      if (activeZone.vertices.length < 3) {
        return { valid: false, label: `Add ${3 - activeZone.vertices.length} more point(s) to compute polygon area` };
      }
      return { valid: true, label: formatAreaLabel(computePolygonAreaSqMeters(activeZone.vertices)) };
    }
    const r = Number(activeZone.radiusMetersStr);
    if (!Number.isFinite(r) || r < 20) {
      return { valid: false, label: 'Minimum radius is 20 m' };
    }
    return { valid: true, label: formatAreaLabel(Math.PI * r * r) };
  }, [activeZone]);

  function validateForm(): {
    ok: boolean;
    errors: Record<string, string>;
    summary?: string;
    normalizedZones?: Array<{
      id?: string;
      name: string;
      shape: 'circle' | 'polygon';
      centerLat: number;
      centerLng: number;
      radiusMeters: number;
      vertices: LatLng[];
      outsidePolicy: OutsideZonePolicy;
      maxAccuracyMeters: number;
      active: boolean;
    }>;
  } {
    const errors: Record<string, string> = {};
    const name = formState.name.trim();
    if (name.length < 2 || name.length > 120) {
      errors.name = 'Site name (English) must be 2 to 120 characters.';
    }
    if (formState.nameAr.trim().length > 120) {
      errors.nameAr = 'Site name (Arabic) must be 120 characters or fewer.';
    }
    const code = formState.code.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(code)) {
      errors.code = 'Site code must be 2–32 uppercase letters, numbers, hyphens, or underscores.';
    } else if (
      workSites.some((s) => s.id !== formState.id && (s.code || '').trim().toUpperCase() === code)
    ) {
      errors.code = `Site code "${code}" already exists in this company.`;
    }

    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(formState.shiftStartLocal.trim())) {
      errors.shiftStartLocal = 'Shift start must use HH:MM format.';
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(formState.shiftEndLocal.trim())) {
      errors.shiftEndLocal = 'Shift end must use HH:MM format.';
    }

    const phone = formState.contactPhone.trim();
    if (phone) {
      const digits = phone.replace(/\D/g, '').length;
      if (!/^[+\d\s()-]{5,32}$/.test(phone) || digits < 5) {
        errors.contactPhone = 'Contact number must be 5–32 valid phone characters.';
      }
    }

    const normalizedZones: Array<{
      id?: string;
      name: string;
      shape: 'circle' | 'polygon';
      centerLat: number;
      centerLng: number;
      radiusMeters: number;
      vertices: LatLng[];
      outsidePolicy: OutsideZonePolicy;
      maxAccuracyMeters: number;
      active: boolean;
    }> = [];

    if (formState.zones.length === 0) {
      errors.zones = 'At least one geofence zone is required.';
    } else {
      formState.zones.forEach((z, idx) => {
        const zName = z.name.trim();
        if (!zName || zName.length > 100) {
          errors[`zone_${idx}_name`] = `Zone ${idx + 1}: name must be 1–100 characters.`;
        }
        const maxAcc = Number(z.maxAccuracyMetersStr);
        if (!Number.isFinite(maxAcc) || maxAcc < 5 || maxAcc > 10000) {
          errors[`zone_${idx}_acc`] = `Zone ${idx + 1}: GPS accuracy limit must be between 5 and 10,000 m.`;
        }
        if (z.shape === 'circle') {
          const lat = Number(z.centerLatStr);
          const lng = Number(z.centerLngStr);
          const rad = Number(z.radiusMetersStr);
          if (!isValidLat(lat) || !isValidLng(lng)) {
            errors[`zone_${idx}_coords`] = `Zone ${idx + 1}: latitude must be -90..90 and longitude -180..180.`;
          }
          if (!Number.isFinite(rad) || rad < 20 || rad > 50000) {
            errors[`zone_${idx}_radius`] = `Zone ${idx + 1}: circle radius must be between 20 and 50,000 m.`;
          }
          normalizedZones.push({
            ...(z.id ? { id: z.id } : {}),
            name: zName || `Zone ${idx + 1}`,
            shape: 'circle',
            centerLat: Number(lat.toFixed(6)),
            centerLng: Number(lng.toFixed(6)),
            radiusMeters: Math.round(rad),
            vertices: [],
            outsidePolicy: z.outsidePolicy,
            maxAccuracyMeters: Math.round(maxAcc || 150),
            active: z.active,
          });
        } else {
          if (z.vertices.length < 3) {
            errors[`zone_${idx}_poly`] = `Zone ${idx + 1}: polygon requires at least 3 points on the map.`;
          }
          for (const pt of z.vertices) {
            if (!isValidLat(pt.lat) || !isValidLng(pt.lng)) {
              errors[`zone_${idx}_poly`] = `Zone ${idx + 1}: all polygon coordinates must be valid lat/lng.`;
              break;
            }
          }
          const centroid = computePolygonCentroid(z.vertices) || {
            lat: isValidLat(Number(z.centerLatStr)) ? Number(z.centerLatStr) : 24.7136,
            lng: isValidLng(Number(z.centerLngStr)) ? Number(z.centerLngStr) : 46.6753,
          };
          normalizedZones.push({
            ...(z.id ? { id: z.id } : {}),
            name: zName || `Zone ${idx + 1}`,
            shape: 'polygon',
            centerLat: centroid.lat,
            centerLng: centroid.lng,
            radiusMeters: 200,
            vertices: z.vertices,
            outsidePolicy: z.outsidePolicy,
            maxAccuracyMeters: Math.round(maxAcc || 150),
            active: z.active,
          });
        }
      });
    }

    const firstMsg = Object.values(errors)[0];
    return {
      ok: Object.keys(errors).length === 0,
      errors,
      summary: firstMsg,
      normalizedZones,
    };
  }

  async function handleSaveSite() {
    setPanelError(null);
    const check = validateForm();
    setFieldErrors(check.errors);
    if (!check.ok || !check.normalizedZones) {
      setPanelError(check.summary || 'Please correct the highlighted fields before saving.');
      return;
    }

    const payload = {
      code: formState.code.trim().toUpperCase(),
      name: formState.name.trim(),
      nameAr: formState.nameAr.trim() || undefined,
      address: formState.address.trim() || undefined,
      department: formState.department.trim() || undefined,
      siteType: formState.siteType,
      timezone: formState.timezone,
      active: formState.active,
      defaultShiftId: formState.defaultShiftId || undefined,
      shiftStartLocal: formState.shiftStartLocal.trim(),
      shiftEndLocal: formState.shiftEndLocal.trim(),
      weekendDaysOverride: formState.weekendDaysOverride,
      managerId: formState.managerId || undefined,
      managerName: formState.managerName.trim() || undefined,
      contactPhone: formState.contactPhone.trim() || undefined,
      notes: formState.notes.trim() || undefined,
      webPunchPolicy: formState.webPunchPolicy,
      allowedNetworkCidrs: formState.allowedNetworkCidrsText
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      ...(formState.overridePunchSources && formState.allowedPunchSources.length > 0
        ? { allowedPunchSources: formState.allowedPunchSources }
        : { allowedPunchSources: [] as PunchChannel[] }),
      zones: check.normalizedZones,
    };

    setSaving(true);
    try {
      let saved: WorkSite;
      if (formState.id) {
        saved = await api.updateWorkSite(formState.id, payload);
        setPageNotice(`Saved changes to "${saved.name}" (${saved.code}). Area updates apply from the next punch.`);
      } else {
        saved = await api.createWorkSite(payload);
        setPageNotice(`Created work site "${saved.name}" (${saved.code}).`);
      }
      setPageError(null);
      setDrawerOpen(false);
      setUnsavedPromptOpen(false);
      onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save work site';
      setPanelError(msg);
      if (/code/i.test(msg)) {
        setFieldErrors((prev) => ({ ...prev, code: msg }));
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(site: WorkSite) {
    setPageError(null);
    setPageNotice(null);
    setActionBusyId(site.id);
    try {
      if (site.active) {
        await api.deactivateWorkSite(site.id);
        setPageNotice(`Deactivated work site "${site.name}" (${site.code}). Historical attendance records are preserved.`);
      } else {
        await api.activateWorkSite(site.id);
        setPageNotice(`Activated work site "${site.name}" (${site.code}).`);
      }
      onRefresh();
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Failed to update work site status');
    } finally {
      setActionBusyId(null);
    }
  }

  async function openProjectQrModal(site: WorkSite) {
    setQrModalSite(site);
    setQrData(null);
    setQrError(null);
    setQrCopied(false);
    setQrLoading(true);
    try {
      const data = await api.getWorkSiteQr(site.id);
      setQrData(data);
    } catch (err) {
      setQrError(err instanceof Error ? err.message : 'Unable to load project QR code');
    } finally {
      setQrLoading(false);
    }
  }

  async function handleRotateProjectQr() {
    if (!qrModalSite) return;
    setQrLoading(true);
    setQrError(null);
    setQrCopied(false);
    try {
      const data = await api.rotateWorkSiteQr(qrModalSite.id);
      setQrData(data);
      onRefresh();
    } catch (err) {
      setQrError(err instanceof Error ? err.message : 'Failed to rotate project QR secret');
    } finally {
      setQrLoading(false);
    }
  }

  async function confirmDeleteSite() {
    if (!pendingDeleteSite) return;
    setPageError(null);
    setPageNotice(null);
    setActionBusyId(pendingDeleteSite.id);
    try {
      await api.deleteWorkSite(pendingDeleteSite.id);
      setPageNotice(`Deleted unused work site "${pendingDeleteSite.name}" (${pendingDeleteSite.code}).`);
      setPendingDeleteSite(null);
      onRefresh();
    } catch (err) {
      setPageError(err instanceof Error ? err.message : 'Unable to delete work site');
      setPendingDeleteSite(null);
    } finally {
      setActionBusyId(null);
    }
  }

  const columns: Column<WorkSite>[] = [
    {
      key: 'name',
      header: 'Site name',
      sortValue: (w) => w.name,
      filterType: 'text',
      filterValue: (w) => `${w.name} ${w.nameAr || ''} ${w.department || ''}`,
      searchValue: (w) => `${w.name} ${w.nameAr || ''} ${w.department || ''}`,
      render: (w) => (
        <div>
          <div className={styles.siteNameMain}>{w.name}</div>
          {w.nameAr && <div className={styles.siteNameSub}>{w.nameAr}</div>}
          {w.department && <div className={styles.siteNameSub}>Dept: {w.department}</div>}
          {w.isSample && (
            <div className={styles.siteNameSub} style={{ color: 'var(--color-text-muted)' }}>
              {isAr ? 'مشروع تجريبي' : 'Sample project'}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'code',
      header: 'Code',
      filterType: 'text',
      filterValue: (w) => w.code || `SITE-${w.id.slice(0, 6).toUpperCase()}`,
      render: (w) => <span className={pagesStyles.monoCell}>{w.code || `SITE-${w.id.slice(0, 6).toUpperCase()}`}</span>,
    },
    {
      key: 'address',
      header: 'Address',
      sortValue: (w) => w.address || '',
      filterType: 'text',
      filterValue: (w) => `${w.address || ''} ${w.timezone}`,
      searchValue: (w) => `${w.address || ''} ${w.timezone}`,
      render: (w) => (
        <div>
          <div>{w.address || '—'}</div>
          <div className={styles.siteNameSub}>{w.timezone}</div>
        </div>
      ),
    },
    {
      key: 'zones',
      header: 'Zone summary',
      filterType: 'text',
      filterValue: (w) => `${w.zoneSummary || `Circle ${w.radiusMeters} m`} ${w.shiftStartLocal}–${w.shiftEndLocal}`,
      render: (w) => (
        <div>
          <div>{w.zoneSummary || `Circle ${w.radiusMeters} m`}</div>
          <div className={styles.siteNameSub}>
            Shift {w.shiftStartLocal}–{w.shiftEndLocal}
          </div>
        </div>
      ),
    },
    {
      key: 'assigned',
      header: 'Employees assigned',
      numeric: true,
      sortType: 'number',
      sortValue: (w) => w.assignedEmployeeCount ?? 0,
      filterType: 'text',
      render: (w) => <span className={pagesStyles.monoCell}>{w.assignedEmployeeCount ?? 0}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      filterType: 'select',
      filterValue: (w) => (w.active ? 'Active' : 'Inactive'),
      render: (w) => (
        <StatusText tone={w.active ? 'success' : 'neutral'} label={w.active ? 'Active' : 'Inactive'} />
      ),
    },
    {
      key: 'actions',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (w) =>
        canWrite ? (
          <div className={pagesStyles.actionRow}>
            <Button
              size="sm"
              variant="secondary"
              disabled={actionBusyId === w.id}
              onClick={() => openEditDrawer(w)}
            >
              Edit
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={actionBusyId === w.id}
              onClick={() => void openProjectQrModal(w)}
            >
              Project QR
            </Button>
            <Button
              size="sm"
              variant={w.active ? 'danger' : 'secondary'}
              disabled={actionBusyId === w.id}
              onClick={() => void handleToggleActive(w)}
            >
              {w.active ? 'Deactivate' : 'Activate'}
            </Button>
            {w.canDelete && (
              <Button
                size="sm"
                variant="secondary"
                disabled={actionBusyId === w.id}
                onClick={() => setPendingDeleteSite(w)}
                title="Only sites with zero assigned employees and zero attendance records can be deleted"
              >
                Delete
              </Button>
            )}
          </div>
        ) : (
          '—'
        ),
    },
  ];

  const zoneMarkers = useMemo(() => {
    if (!activeZone) return [];
    const lat = Number(activeZone.centerLatStr);
    const lng = Number(activeZone.centerLngStr);
    if (!isValidLat(lat) || !isValidLng(lng)) return [];
    return [
      {
        id: 'site-pin',
        label: formState.name.trim() || activeZone.name || 'Site center',
        lat,
        lng,
        tone: 'primary' as const,
      },
    ];
  }, [activeZone, formState.name]);

  return (
    <>
      <Card
        title={t.workSites}
        action={canWrite ? <Button onClick={openAddDrawer}>{t.addWorkSite}</Button> : undefined}
      >
        {pageError && (
          <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>
            {pageError}
          </div>
        )}
        {pageNotice && (
          <div className={pagesStyles.successBox} style={{ marginBottom: 12 }}>
            {pageNotice}
          </div>
        )}

        {pendingDeleteSite && (
          <div
            className={pagesStyles.errorBox}
            style={{
              marginBottom: 12,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              backgroundColor: 'var(--color-danger-soft)',
            }}
          >
            <span>
              Delete unused work site &ldquo;{pendingDeleteSite.name}&rdquo; ({pendingDeleteSite.code}) permanently?
            </span>
            <div className={pagesStyles.actionRow}>
              <Button size="sm" variant="danger" disabled={Boolean(actionBusyId)} onClick={() => void confirmDeleteSite()}>
                Confirm Delete
              </Button>
              <Button size="sm" variant="secondary" disabled={Boolean(actionBusyId)} onClick={() => setPendingDeleteSite(null)}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        {!loading && workSites.length === 0 ? (
          <div
            style={{
              padding: '32px 20px',
              textAlign: 'center',
              border: '1px dashed var(--color-border-strong)',
              borderRadius: 'var(--radius-md)',
              backgroundColor: 'var(--color-surface-subtle)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--color-text)' }}>
              {isAr ? 'لا توجد مشاريع بعد. أضف مشروعك الأول' : 'No projects yet. Add your first project'}
            </div>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-secondary)', maxWidth: 460 }}>
              {isAr
                ? 'تبدأ شركتك بدون مشاريع افتراضية. أضف مشروعاً أو موقع عمل لتحديد السياج الجغرافي والمناوبات، أو استمر في استخدام النظام بدونه.'
                : 'Your company starts with no pre-created projects. Add a project when you are ready to configure geofences, shifts, or site QR check-in.'}
            </p>
            {canWrite && (
              <Button onClick={openAddDrawer} style={{ marginTop: 4 }}>
                {isAr ? 'إضافة مشروع' : 'Add project'}
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className={styles.filterRow}>
              <select
                className={styles.filterSelect}
                aria-label="Filter by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
              >
                <option value="all">{isAr ? 'جميع الحالات' : 'All statuses'}</option>
                <option value="active">{isAr ? 'نشط' : 'Active'}</option>
                <option value="inactive">{isAr ? 'غير نشط' : 'Inactive'}</option>
              </select>
              <select
                className={styles.filterSelect}
                aria-label="Filter by department"
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
              >
                <option value="all">{isAr ? 'جميع الأقسام' : 'All departments'}</option>
                {departmentOptions.map((dept) => (
                  <option key={dept} value={dept}>
                    {dept}
                  </option>
                ))}
              </select>
            </div>

            <Table
              tableId="work-sites"
              userId={user.userId}
              columns={columns}
              rows={filteredSites}
              rowKey={(w) => w.id}
              emptyText={t.emptyState}
              loading={loading}
              loadingText={t.loading}
            />
          </>
        )}
      </Card>

      {drawerOpen && (
        <div
          className={styles.drawerBackdrop}
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              requestCloseDrawer();
            }
          }}
        >
          <aside
            className={styles.drawerPanel}
            role="dialog"
            aria-modal="true"
            aria-labelledby="ws-drawer-title"
          >
            <div className={styles.drawerHeader}>
              <div>
                <h2 id="ws-drawer-title" className={styles.drawerTitle}>
                  {formState.id ? `Edit work site: ${formState.name || formState.code}` : 'Add work site'}
                </h2>
                <p className={styles.drawerSubtitle}>
                  Configure site metadata, operating shift, and manual geofence area. Area updates apply from the next punch; past punches retain their checked zone snapshot.
                </p>
              </div>
              <button
                type="button"
                className={styles.drawerCloseBtn}
                onClick={requestCloseDrawer}
                aria-label="Close work site panel"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {unsavedPromptOpen && (
              <div className={styles.unsavedBanner} role="alert">
                <span>You have unsaved changes. Discard your edits or continue editing?</span>
                <div className={pagesStyles.actionRow}>
                  <Button size="sm" variant="danger" onClick={forceDiscardAndClose}>
                    Discard Changes
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => setUnsavedPromptOpen(false)}>
                    Keep Editing
                  </Button>
                </div>
              </div>
            )}

            <div className={styles.drawerBody}>
              {panelError && <div className={pagesStyles.errorBox}>{panelError}</div>}

              {/* Section 1: Identity & Status */}
              <section className={styles.drawerSection}>
                <div className={styles.sectionTitleRow}>
                  <h3 className={styles.sectionTitle}>Site identity &amp; status</h3>
                  <span className={styles.sectionHint}>Site code must be unique within the company</span>
                </div>

                <div className={styles.fieldGrid}>
                  <div>
                    <TextField
                      id="ws-name-en"
                      label="Site name (English)"
                      value={formState.name}
                      onChange={(e) => setFormState({ ...formState, name: e.target.value })}
                      placeholder="Riyadh Operations HQ"
                      required
                    />
                    {fieldErrors.name && <div className={pagesStyles.fieldError}>{fieldErrors.name}</div>}
                  </div>
                  <div>
                    <TextField
                      id="ws-name-ar"
                      label="Site name (Arabic)"
                      value={formState.nameAr}
                      onChange={(e) => setFormState({ ...formState, nameAr: e.target.value })}
                      placeholder="المقر الرئيسي بالرياض"
                    />
                    {fieldErrors.nameAr && <div className={pagesStyles.fieldError}>{fieldErrors.nameAr}</div>}
                  </div>

                  <div>
                    <TextField
                      id="ws-code"
                      label="Site code (unique)"
                      value={formState.code}
                      onChange={(e) => setFormState({ ...formState, code: e.target.value.toUpperCase() })}
                      placeholder="RUH-HQ"
                      required
                    />
                    {fieldErrors.code && <div className={pagesStyles.fieldError}>{fieldErrors.code}</div>}
                  </div>
                  <SelectField
                    id="ws-status"
                    label="Status"
                    value={formState.active ? 'active' : 'inactive'}
                    onChange={(e) => setFormState({ ...formState, active: e.target.value === 'active' })}
                  >
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                  </SelectField>

                  <div className={styles.fullSpan}>
                    <TextField
                      id="ws-address"
                      label="Address or description"
                      value={formState.address}
                      onChange={(e) => setFormState({ ...formState, address: e.target.value })}
                      placeholder="Olaya District, King Fahd Road, Building 12"
                    />
                  </div>

                  <SelectField
                    id="ws-dept"
                    label="Department"
                    value={formState.department}
                    onChange={(e) => setFormState({ ...formState, department: e.target.value })}
                  >
                    <option value="">All / No single department</option>
                    {departmentOptions.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                  </SelectField>

                  <SelectField
                    id="ws-tz"
                    label="Time zone (IANA)"
                    value={formState.timezone}
                    onChange={(e) => setFormState({ ...formState, timezone: e.target.value })}
                  >
                    {!TIMEZONES.includes(formState.timezone) && (
                      <option value={formState.timezone}>{formState.timezone}</option>
                    )}
                    {TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </SelectField>
                </div>
              </section>

              {/* Section 2: Shift, Weekend & Contacts */}
              <section className={styles.drawerSection}>
                <div className={styles.sectionTitleRow}>
                  <h3 className={styles.sectionTitle}>Schedule, management &amp; contact</h3>
                  <span className={styles.sectionHint}>Leave weekend days unchecked to use company default</span>
                </div>

                <div className={styles.fieldGrid}>
                  <SelectField
                    id="ws-shift-def"
                    label="Default shift"
                    value={formState.defaultShiftId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      const matched = shifts.find((s) => s.id === nextId);
                      setFormState({
                        ...formState,
                        defaultShiftId: nextId,
                        ...(matched
                          ? { shiftStartLocal: matched.startLocal, shiftEndLocal: matched.endLocal }
                          : {}),
                      });
                    }}
                  >
                    <option value="">Custom site hours</option>
                    {shifts.map((sh) => (
                      <option key={sh.id} value={sh.id}>
                        {sh.name} ({sh.startLocal}–{sh.endLocal})
                      </option>
                    ))}
                  </SelectField>

                  <SelectField
                    id="ws-site-type"
                    label="Site mode"
                    value={formState.siteType}
                    onChange={(e) =>
                      setFormState({
                        ...formState,
                        siteType: e.target.value === 'remote_area' ? 'remote_area' : 'office',
                      })
                    }
                  >
                    <option value="office">{t.officeGeofence}</option>
                    <option value="remote_area">{t.remoteNoBiometric}</option>
                  </SelectField>

                  <div>
                    <TextField
                      id="ws-shift-start"
                      label="Shift start (HH:MM)"
                      value={formState.shiftStartLocal}
                      onChange={(e) => setFormState({ ...formState, shiftStartLocal: e.target.value })}
                      placeholder="08:30"
                    />
                    {fieldErrors.shiftStartLocal && <div className={pagesStyles.fieldError}>{fieldErrors.shiftStartLocal}</div>}
                  </div>
                  <div>
                    <TextField
                      id="ws-shift-end"
                      label="Shift end (HH:MM)"
                      value={formState.shiftEndLocal}
                      onChange={(e) => setFormState({ ...formState, shiftEndLocal: e.target.value })}
                      placeholder="17:00"
                    />
                    {fieldErrors.shiftEndLocal && <div className={pagesStyles.fieldError}>{fieldErrors.shiftEndLocal}</div>}
                  </div>

                  <div className={styles.fullSpan}>
                    <div className={pagesStyles.sectionHeading}>Weekend override</div>
                    <div className={pagesStyles.dayGrid}>
                      {WEEKDAYS.map((day) => {
                        const checked = formState.weekendDaysOverride.includes(day);
                        return (
                          <label key={day} className={pagesStyles.dayChip}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const next = checked
                                  ? formState.weekendDaysOverride.filter((d) => d !== day)
                                  : [...formState.weekendDaysOverride, day];
                                setFormState({ ...formState, weekendDaysOverride: next });
                              }}
                            />
                            <span>{day}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <SelectField
                    id="ws-manager"
                    label="Manager"
                    value={formState.managerId}
                    onChange={(e) => {
                      const mid = e.target.value;
                      const emp = employees.find((item) => item.userId === mid);
                      setFormState({
                        ...formState,
                        managerId: mid,
                        managerName: emp ? emp.fullName : formState.managerName,
                      });
                    }}
                  >
                    <option value="">Unassigned / Specify name</option>
                    {employees.map((emp) => (
                      <option key={emp.userId} value={emp.userId}>
                        {emp.fullName} ({emp.role})
                      </option>
                    ))}
                  </SelectField>

                  <div>
                    <TextField
                      id="ws-contact"
                      label="Contact number"
                      value={formState.contactPhone}
                      onChange={(e) => setFormState({ ...formState, contactPhone: e.target.value })}
                      placeholder="+966 50 123 4567"
                    />
                    {fieldErrors.contactPhone && <div className={pagesStyles.fieldError}>{fieldErrors.contactPhone}</div>}
                  </div>

                  {!formState.managerId && (
                    <div className={styles.fullSpan}>
                      <TextField
                        id="ws-manager-name"
                        label="Manager name (optional)"
                        value={formState.managerName}
                        onChange={(e) => setFormState({ ...formState, managerName: e.target.value })}
                        placeholder="Site supervisor name"
                      />
                    </div>
                  )}

                  <div className={styles.fullSpan}>
                    <TextAreaField
                      id="ws-notes"
                      label="Notes"
                      value={formState.notes}
                      onChange={(e) => setFormState({ ...formState, notes: e.target.value })}
                      placeholder="Gate access instructions, security desk extension, or field notes"
                    />
                  </div>

                  <SelectField
                    id="ws-web-punch-policy"
                    label={t.webPunchPolicyLabel}
                    value={formState.webPunchPolicy}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFormState({
                        ...formState,
                        webPunchPolicy:
                          val === 'allow_network_only' || val === 'require_mobile_app' ? val : 'allow',
                      });
                    }}
                  >
                    <option value="allow">{t.webPolicyAllow}</option>
                    <option value="allow_network_only">{t.webPolicyNetwork}</option>
                    <option value="require_mobile_app">{t.webPolicyMobileOnly}</option>
                  </SelectField>

                  {formState.webPunchPolicy === 'allow_network_only' && (
                    <div className={styles.fullSpan}>
                      <TextAreaField
                        id="ws-allowed-cidrs"
                        label={t.allowedCidrsLabel}
                        value={formState.allowedNetworkCidrsText}
                        onChange={(e) => setFormState({ ...formState, allowedNetworkCidrsText: e.target.value })}
                        placeholder="10.20.0.0/16, 192.168.1.0/24"
                      />
                    </div>
                  )}

                  <div className={styles.fullSpan}>
                    <label className={pagesStyles.checkboxRow} style={{ marginBottom: 8 }}>
                      <input
                        type="checkbox"
                        checked={formState.overridePunchSources}
                        onChange={(e) =>
                          setFormState({ ...formState, overridePunchSources: e.target.checked })
                        }
                      />
                      <span>Override company allowed punch channels for this work site</span>
                    </label>
                    {formState.overridePunchSources && (
                      <div className={pagesStyles.dayGrid}>
                        {(
                          [
                            ['web', 'Web Portal'],
                            ['mobile', 'Mobile App'],
                            ['qr', 'Project QR Scan'],
                          ] as const
                        ).map(([channel, label]) => {
                          const checked = formState.allowedPunchSources.includes(channel);
                          return (
                            <label key={channel} className={pagesStyles.dayChip}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setFormState((prev) => ({
                                    ...prev,
                                    allowedPunchSources: checked
                                      ? prev.allowedPunchSources.filter((item) => item !== channel)
                                      : [...prev.allowedPunchSources, channel],
                                  }))
                                }
                              />
                              <span>{label}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </section>

              {/* Section 3: Site Area & Multiple Zones using Shared MapView */}
              <section className={styles.drawerSection}>
                <div className={styles.sectionTitleRow}>
                  <h3 className={styles.sectionTitle}>Site area &amp; geofence zones ({formState.zones.length})</h3>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const baseLat = activeZone?.centerLatStr || '24.713600';
                      const baseLng = activeZone?.centerLngStr || '46.675300';
                      const newZone: EditableZoneDraft = {
                        clientKey: makeZoneKey(),
                        name: `Zone ${formState.zones.length + 1}`,
                        shape: 'circle',
                        centerLatStr: baseLat,
                        centerLngStr: baseLng,
                        radiusMetersStr: '200',
                        vertices: [],
                        outsidePolicy: 'allow_and_flag',
                        maxAccuracyMetersStr: '150',
                        active: true,
                      };
                      const nextIdx = formState.zones.length;
                      setFormState((prev) => ({ ...prev, zones: [...prev.zones, newZone] }));
                      setActiveZoneIdx(nextIdx);
                    }}
                  >
                    + Add Zone
                  </Button>
                </div>

                {fieldErrors.zones && <div className={pagesStyles.fieldError}>{fieldErrors.zones}</div>}

                <div className={styles.zoneSelectorRow}>
                  {formState.zones.map((z, idx) => (
                    <button
                      key={z.clientKey}
                      type="button"
                      className={`${styles.zoneTabBtn} ${idx === activeZoneIdx ? styles.zoneTabActive : ''}`}
                      onClick={() => {
                        setActiveZoneIdx(idx);
                        setFitTrigger((n) => n + 1);
                      }}
                    >
                      <span>{z.name || `Zone ${idx + 1}`}</span>
                      <span className={pagesStyles.monoCell}>
                        ({z.shape === 'polygon' ? `${z.vertices.length} pts` : `${z.radiusMetersStr || 0}m`} · {ENTRY_RULE_LABELS[z.outsidePolicy]})
                      </span>
                    </button>
                  ))}
                  {formState.zones.length > 1 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      onClick={() => {
                        setFormState((prev) => ({
                          ...prev,
                          zones: prev.zones.filter((_, idx) => idx !== activeZoneIdx),
                        }));
                        setActiveZoneIdx((idx) => Math.max(0, idx - 1));
                      }}
                    >
                      Remove Zone
                    </Button>
                  )}
                </div>

                {activeZone && (
                  <>
                    <div className={styles.fieldGrid}>
                      <div>
                        <TextField
                          id="ws-zone-name"
                          label="Zone name"
                          value={activeZone.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateActiveZone((prev) => ({ ...prev, name: val }));
                          }}
                          placeholder="Main Gate Perimeter"
                        />
                        {fieldErrors[`zone_${activeZoneIdx}_name`] && (
                          <div className={pagesStyles.fieldError}>{fieldErrors[`zone_${activeZoneIdx}_name`]}</div>
                        )}
                      </div>

                      <SelectField
                        id="ws-zone-rule"
                        label="Entry rule (outside zone)"
                        value={activeZone.outsidePolicy}
                        onChange={(e) => {
                          const val = e.target.value as OutsideZonePolicy;
                          updateActiveZone((prev) => ({ ...prev, outsidePolicy: val }));
                        }}
                      >
                        <option value="block">Block</option>
                        <option value="allow_and_flag">Allow-and-flag</option>
                        <option value="require_reason_and_approval">Require-reason</option>
                      </SelectField>

                      <SelectField
                        id="ws-zone-shape"
                        label="Area shape"
                        value={activeZone.shape}
                        onChange={(e) => {
                          const shape = e.target.value === 'polygon' ? 'polygon' : 'circle';
                          updateActiveZone((prev) => ({ ...prev, shape }));
                        }}
                      >
                        <option value="circle">Circle (centre + radius in metres)</option>
                        <option value="polygon">Polygon (draw or edit points)</option>
                      </SelectField>

                      <div>
                        <TextField
                          id="ws-zone-acc"
                          type="number"
                          min="5"
                          max="10000"
                          label="GPS accuracy limit (m)"
                          value={activeZone.maxAccuracyMetersStr}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateActiveZone((prev) => ({ ...prev, maxAccuracyMetersStr: val }));
                          }}
                        />
                        {fieldErrors[`zone_${activeZoneIdx}_acc`] && (
                          <div className={pagesStyles.fieldError}>{fieldErrors[`zone_${activeZoneIdx}_acc`]}</div>
                        )}
                      </div>

                      <div>
                        <TextField
                          id="ws-zone-lat"
                          type="number"
                          step="0.000001"
                          label="Latitude"
                          value={activeZone.centerLatStr}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateActiveZone((prev) => ({ ...prev, centerLatStr: val }));
                          }}
                          disabled={activeZone.shape === 'polygon'}
                        />
                      </div>

                      <div>
                        <TextField
                          id="ws-zone-lng"
                          type="number"
                          step="0.000001"
                          label="Longitude"
                          value={activeZone.centerLngStr}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateActiveZone((prev) => ({ ...prev, centerLngStr: val }));
                          }}
                          disabled={activeZone.shape === 'polygon'}
                        />
                      </div>
                      {fieldErrors[`zone_${activeZoneIdx}_coords`] && (
                        <div className={`${pagesStyles.fieldError} ${styles.fullSpan}`}>
                          {fieldErrors[`zone_${activeZoneIdx}_coords`]}
                        </div>
                      )}

                      {activeZone.shape === 'circle' ? (
                        <div className={styles.fullSpan}>
                          <TextField
                            id="ws-zone-radius"
                            type="number"
                            min="20"
                            max="50000"
                            step="5"
                            label="Radius (metres, minimum 20 m)"
                            value={activeZone.radiusMetersStr}
                            onChange={(e) => {
                              const val = e.target.value;
                              updateActiveZone((prev) => ({ ...prev, radiusMetersStr: val }));
                            }}
                          />
                          {fieldErrors[`zone_${activeZoneIdx}_radius`] && (
                            <div className={pagesStyles.fieldError}>{fieldErrors[`zone_${activeZoneIdx}_radius`]}</div>
                          )}
                        </div>
                      ) : (
                        <div className={styles.fullSpan}>
                          <div className={pagesStyles.sectionHeading}>
                            Polygon points ({activeZone.vertices.length})
                          </div>
                          {activeZone.vertices.length > 0 ? (
                            <div className={styles.vertexList}>
                              {activeZone.vertices.map((pt, vIdx) => (
                                <span key={`${vIdx}-${pt.lat}-${pt.lng}`} className={styles.vertexItem}>
                                  #{vIdx + 1}: {pt.lat.toFixed(5)}, {pt.lng.toFixed(5)}
                                  <button
                                    type="button"
                                    className={styles.vertexRemoveBtn}
                                    aria-label={`Remove point ${vIdx + 1}`}
                                    onClick={() =>
                                      updateActiveZone((prev) => ({
                                        ...prev,
                                        vertices: prev.vertices.filter((_, i) => i !== vIdx),
                                      }))
                                    }
                                  >
                                    ×
                                  </button>
                                </span>
                              ))}
                            </div>
                          ) : (
                            <div className={styles.sectionHint}>
                              Click on the map below to place at least 3 polygon points.
                            </div>
                          )}
                          {fieldErrors[`zone_${activeZoneIdx}_poly`] && (
                            <div className={pagesStyles.fieldError}>{fieldErrors[`zone_${activeZoneIdx}_poly`]}</div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className={styles.liveAreaBar}>
                      <span>Live zone area</span>
                      <span className={styles.liveAreaValue}>{liveAreaInfo.label}</span>
                    </div>

                    <MapView
                      zones={mapZones}
                      markers={zoneMarkers}
                      fallbackCenter={
                        draftZoneForMap
                          ? { lat: draftZoneForMap.centerLat, lng: draftZoneForMap.centerLng }
                          : { lat: 24.7136, lng: 46.6753 }
                      }
                      defaultZoom={15}
                      height={320}
                      attribution={mapProvider?.attribution}
                      tileUrlTemplate={mapProvider?.tileUrlTemplate}
                      maxZoom={mapProvider?.maxZoom}
                      fitTrigger={fitTrigger}
                      editable={true}
                      draftZone={draftZoneForMap}
                      onDraftChange={handleMapDraftChange}
                      onSearchSelect={handleMapSearchSelect}
                    />
                  </>
                )}
              </section>
            </div>

            <div className={styles.drawerFooter}>
              <span className={styles.sectionHint}>
                {isDirty ? 'Unsaved edits present' : 'All changes saved'}
              </span>
              <div className={pagesStyles.actionRow}>
                <Button type="button" variant="secondary" disabled={saving} onClick={requestCloseDrawer}>
                  {t.cancel}
                </Button>
                <Button type="button" disabled={saving} onClick={() => void handleSaveSite()}>
                  {saving ? 'Saving...' : t.save}
                </Button>
              </div>
            </div>
          </aside>
        </div>
      )}

      <Modal
        open={Boolean(qrModalSite)}
        onClose={() => {
          setQrModalSite(null);
          setQrData(null);
        }}
        title={qrModalSite ? `Project Attendance QR — ${qrModalSite.name}` : 'Project Attendance QR'}
        subtitle="Employees scan or paste this project QR token when checking in via QR channel."
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {qrError && <div className={pagesStyles.errorBox}>{qrError}</div>}
          {qrLoading && <div style={{ color: 'var(--color-text-secondary)', fontSize: 13 }}>Loading project QR code...</div>}
          {qrData && !qrLoading && (
            <>
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 10,
                  padding: 16,
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-md)',
                  backgroundColor: 'var(--color-logo-bg)',
                }}
              >
                <img
                  src={qrData.qrPngDataUrl}
                  alt={`QR code for ${qrData.workSiteName}`}
                  style={{ width: 220, height: 220, objectFit: 'contain' }}
                />
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                  Allowed channels: {qrData.allowedPunchSources.join(', ')}
                </div>
              </div>
              <TextField
                id="ws-qr-token-display"
                label="Site QR Token"
                value={qrData.qrToken}
                readOnly
              />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      void navigator.clipboard?.writeText(qrData.qrToken);
                      setQrCopied(true);
                    }}
                  >
                    {qrCopied ? 'Copied' : 'Copy Token'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const a = document.createElement('a');
                      a.href = qrData.qrPngDataUrl;
                      a.download = `site-qr-${qrData.workSiteCode || qrData.workSiteId}.png`;
                      a.click();
                    }}
                  >
                    Download PNG
                  </Button>
                </div>
                {canWrite && (
                  <Button type="button" size="sm" variant="danger" onClick={() => void handleRotateProjectQr()}>
                    Rotate QR Secret
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </Modal>
    </>
  );
}
