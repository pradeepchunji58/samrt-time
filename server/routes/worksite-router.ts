import express from 'express';
import { uuidv7 } from '../crypto.ts';
import type { AppContext } from '../app-context.ts';
import type { GeofenceZone, LatLng, OutsideZonePolicy, ZoneShape } from '../modules/geofence.ts';
import { getAllowedProjectIds } from '../modules/identity.ts';
import { isValidCidrOrIp } from '../modules/attendance_engine.ts';
import {
  generateQrSecretToken,
  parseAllowedPunchSources,
  renderWorkSiteQrAssets,
} from '../modules/attendance-policies.ts';
import type { DataStore, EmployeeRecord, PunchChannel, WorkSite } from '../store.ts';
import type { ProjectLocation } from '../modules/assets.ts';
import type { RequestWithAuth } from './modules-router.ts';

export interface WorkSiteRouterDeps {
  ctx: AppContext;
  authMiddleware: express.RequestHandler;
  requireModule: (moduleId: string) => express.RequestHandler;
  requirePermission: (permission: string) => express.RequestHandler;
  asyncHandler: (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ) => express.RequestHandler;
  getStore?: () => DataStore;
}

export const MIN_RADIUS_METERS = 20;
export const MAX_RADIUS_METERS = 50000;
const VALID_WEEKDAYS = new Set(['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']);
const SITE_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const PHONE_RE = /^[+\d\s()-]{5,32}$/;

export class WorkSiteValidationError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(message: string, statusCode = 400, code = 'INVALID_WORKSITE') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function isValidLat(lat: unknown): lat is number {
  return typeof lat === 'number' && Number.isFinite(lat) && lat >= -90 && lat <= 90;
}

function isValidLng(lng: unknown): lng is number {
  return typeof lng === 'number' && Number.isFinite(lng) && lng >= -180 && lng <= 180;
}

function summarizeZones(zones: GeofenceZone[]): string {
  if (zones.length === 0) return 'No geofence zones';
  const details = zones.slice(0, 2).map((z) => {
    const geom = z.shape === 'polygon' ? `Polygon (${z.vertices.length} pts)` : `Circle ${z.radiusMeters} m`;
    return `${z.name} (${geom})`;
  });
  const suffix = zones.length > 2 ? ` +${zones.length - 2} more` : '';
  return `${zones.length} zone${zones.length === 1 ? '' : 's'} · ${details.join(', ')}${suffix}`;
}

function sanitizeWorkSiteAudit(site: WorkSite, zones: GeofenceZone[]) {
  return {
    code: site.code ?? null,
    name: site.name,
    nameAr: site.nameAr ?? null,
    address: site.address ?? null,
    department: site.department ?? null,
    siteType: site.siteType,
    timezone: site.timezone,
    radiusMeters: site.radiusMeters,
    defaultShiftId: site.defaultShiftId ?? null,
    shiftStartLocal: site.shiftStartLocal,
    shiftEndLocal: site.shiftEndLocal,
    weekendDaysOverride: site.weekendDaysOverride ?? [],
    managerName: site.managerName ?? null,
    contactPhone: site.contactPhone ?? null,
    webPunchPolicy: site.webPunchPolicy ?? 'allow',
    allowedNetworkCidrs: site.allowedNetworkCidrs ?? [],
    active: site.active,
    zones: zones.map((z) => ({
      name: z.name,
      shape: z.shape,
      radiusMeters: z.radiusMeters,
      verticesCount: z.vertices.length,
      outsidePolicy: z.outsidePolicy,
      maxAccuracyMeters: z.maxAccuracyMeters,
    })),
  };
}

function parseWebPunchConfig(
  b: Record<string, unknown>,
  existing?: WorkSite,
): { webPunchPolicy: 'allow' | 'allow_network_only' | 'require_mobile_app'; allowedNetworkCidrs: string[] } {
  let webPunchPolicy: 'allow' | 'allow_network_only' | 'require_mobile_app' = existing?.webPunchPolicy ?? 'allow';
  if (b.webPunchPolicy !== undefined) {
    const raw = String(b.webPunchPolicy);
    if (raw !== 'allow' && raw !== 'allow_network_only' && raw !== 'require_mobile_app') {
      throw new WorkSiteValidationError(
        'webPunchPolicy must be allow, allow_network_only, or require_mobile_app',
        400,
        'INVALID_WEB_PUNCH_POLICY',
      );
    }
    webPunchPolicy = raw;
  }

  let allowedNetworkCidrs: string[] = existing?.allowedNetworkCidrs ? [...existing.allowedNetworkCidrs] : [];
  if (b.allowedNetworkCidrs !== undefined) {
    const rawList = Array.isArray(b.allowedNetworkCidrs)
      ? b.allowedNetworkCidrs.map((v) => String(v).trim()).filter(Boolean)
      : typeof b.allowedNetworkCidrs === 'string'
        ? b.allowedNetworkCidrs
            .split(/[\n,;]+/)
            .map((v) => v.trim())
            .filter(Boolean)
        : null;
    if (!rawList) {
      throw new WorkSiteValidationError(
        'allowedNetworkCidrs must be an array or comma-separated list of IP/CIDR entries',
        400,
        'INVALID_NETWORK_CIDR',
      );
    }
    for (const cidr of rawList) {
      if (!isValidCidrOrIp(cidr)) {
        throw new WorkSiteValidationError(
          `Invalid IP or CIDR range: "${cidr}"`,
          400,
          'INVALID_NETWORK_CIDR',
        );
      }
    }
    allowedNetworkCidrs = Array.from(new Set(rawList));
  }

  if (webPunchPolicy === 'allow_network_only' && allowedNetworkCidrs.length === 0) {
    throw new WorkSiteValidationError(
      'At least one allowed IP or CIDR range is required when web punch policy is allow_network_only',
      400,
      'NETWORK_CIDR_REQUIRED',
    );
  }

  return { webPunchPolicy, allowedNetworkCidrs };
}

interface ParsedZoneInput {
  id?: string;
  name: string;
  shape: ZoneShape;
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  vertices: LatLng[];
  outsidePolicy: OutsideZonePolicy;
  maxAccuracyMeters: number;
  active: boolean;
}

function validateZoneInput(raw: unknown, fallbackLat?: number, fallbackLng?: number, fallbackName?: string): ParsedZoneInput {
  if (!raw || typeof raw !== 'object') {
    throw new WorkSiteValidationError('Each zone must be an object', 400, 'INVALID_ZONE');
  }
  const z = raw as Record<string, unknown>;
  const name = typeof z.name === 'string' && z.name.trim() ? z.name.trim() : fallbackName || '';
  if (!name || name.length > 100) {
    throw new WorkSiteValidationError('Zone name must be 1 to 100 characters', 400, 'INVALID_ZONE_NAME');
  }

  const shape: ZoneShape = z.shape === 'polygon' ? 'polygon' : z.shape === 'circle' || z.shape === undefined ? 'circle' : (() => {
    throw new WorkSiteValidationError('Zone shape must be circle or polygon', 400, 'INVALID_ZONE_SHAPE');
  })();

  const outsidePolicyRaw = z.outsidePolicy ?? 'allow_and_flag';
  if (
    outsidePolicyRaw !== 'block' &&
    outsidePolicyRaw !== 'allow_and_flag' &&
    outsidePolicyRaw !== 'require_reason_and_approval'
  ) {
    throw new WorkSiteValidationError(
      'Entry rule must be block, allow_and_flag, or require_reason_and_approval',
      400,
      'INVALID_ENTRY_RULE',
    );
  }
  const outsidePolicy: OutsideZonePolicy = outsidePolicyRaw;

  const maxAccNum = z.maxAccuracyMeters === undefined ? 150 : Number(z.maxAccuracyMeters);
  if (!Number.isFinite(maxAccNum) || maxAccNum < 5 || maxAccNum > 10000) {
    throw new WorkSiteValidationError('GPS accuracy limit must be between 5 and 10,000 metres', 400, 'INVALID_ACCURACY');
  }

  if (shape === 'polygon') {
    if (!Array.isArray(z.vertices) || z.vertices.length < 3) {
      throw new WorkSiteValidationError('Polygon zone requires at least 3 valid coordinate points', 400, 'INVALID_POLYGON');
    }
    const vertices: LatLng[] = [];
    for (const pt of z.vertices) {
      if (!pt || typeof pt !== 'object') {
        throw new WorkSiteValidationError('Polygon vertex must contain lat and lng', 400, 'INVALID_COORDINATES');
      }
      const lat = Number((pt as { lat?: unknown }).lat);
      const lng = Number((pt as { lng?: unknown }).lng);
      if (!isValidLat(lat) || !isValidLng(lng)) {
        throw new WorkSiteValidationError('Polygon coordinates must have latitude in [-90, 90] and longitude in [-180, 180]', 400, 'INVALID_COORDINATES');
      }
      vertices.push({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
    }
    const centroidLat = vertices.reduce((sum, v) => sum + v.lat, 0) / vertices.length;
    const centroidLng = vertices.reduce((sum, v) => sum + v.lng, 0) / vertices.length;
    const rawCenterLat = z.centerLat !== undefined ? Number(z.centerLat) : centroidLat;
    const rawCenterLng = z.centerLng !== undefined ? Number(z.centerLng) : centroidLng;
    const radiusNum = z.radiusMeters !== undefined ? Number(z.radiusMeters) : 200;
    return {
      id: typeof z.id === 'string' && z.id.trim() ? z.id.trim() : undefined,
      name,
      shape: 'polygon',
      centerLat: isValidLat(rawCenterLat) ? Number(rawCenterLat.toFixed(6)) : Number(centroidLat.toFixed(6)),
      centerLng: isValidLng(rawCenterLng) ? Number(rawCenterLng.toFixed(6)) : Number(centroidLng.toFixed(6)),
      radiusMeters: Number.isFinite(radiusNum) && radiusNum >= MIN_RADIUS_METERS ? Math.round(radiusNum) : 200,
      vertices,
      outsidePolicy,
      maxAccuracyMeters: Math.round(maxAccNum),
      active: z.active !== false,
    };
  }

  const lat = z.centerLat !== undefined ? Number(z.centerLat) : fallbackLat;
  const lng = z.centerLng !== undefined ? Number(z.centerLng) : fallbackLng;
  if (!isValidLat(lat) || !isValidLng(lng)) {
    throw new WorkSiteValidationError('Latitude must be between -90 and 90 and longitude between -180 and 180', 400, 'INVALID_COORDINATES');
  }
  const radiusNum = Number(z.radiusMeters);
  if (!Number.isFinite(radiusNum) || radiusNum < MIN_RADIUS_METERS || radiusNum > MAX_RADIUS_METERS) {
    throw new WorkSiteValidationError(
      `Geofence radius must be between ${MIN_RADIUS_METERS} and ${MAX_RADIUS_METERS} metres`,
      400,
      'INVALID_RADIUS',
    );
  }

  return {
    id: typeof z.id === 'string' && z.id.trim() ? z.id.trim() : undefined,
    name,
    shape: 'circle',
    centerLat: Number(lat.toFixed(6)),
    centerLng: Number(lng.toFixed(6)),
    radiusMeters: Math.round(radiusNum),
    vertices: [],
    outsidePolicy,
    maxAccuracyMeters: Math.round(maxAccNum),
    active: z.active !== false,
  };
}

export function createWorkSiteRouter(deps: WorkSiteRouterDeps): express.Router {
  const router = express.Router();
  const { ctx, authMiddleware, requireModule, requirePermission, asyncHandler } = deps;
  const resolveStore = deps.getStore ?? ctx.getStore;

  async function enrichWorkSite(
    store: DataStore,
    cid: string,
    site: WorkSite,
    employeesCache?: EmployeeRecord[],
    attendanceCache?: Awaited<ReturnType<DataStore['listAttendance']>>,
    locationsCache?: ProjectLocation[],
  ) {
    const employees = employeesCache ?? (await store.listEmployees(cid, '', ''));
    const attendance = attendanceCache ?? (await store.listAttendance(cid));
    const allLocations = locationsCache ?? (await store.listProjectLocations(cid));
    const zones = ctx.geofence.listZones(cid, site.id);
    const assignedEmployees = employees.filter((e) => e.workSiteId === site.id);
    const attCount =
      attendance.filter((a) => a.workSiteId === site.id).length +
      ctx.attendanceEngine.rawPunches.filter((p) => p.companyId === cid && p.workSiteId === site.id).length;
    const assignedDepartments = Array.from(
      new Set([
        ...(site.department ? [site.department] : []),
        ...assignedEmployees.map((e) => e.department).filter(Boolean),
        ...zones.flatMap((z) => z.assignedDepartments || []).filter(Boolean),
      ]),
    );
    const locations = allLocations.filter((l) => l.projectId === site.id);
    const { qrSecret, ...safeSite } = site;
    return {
      ...safeSite,
      code: site.code || `SITE-${site.id.slice(0, 6).toUpperCase()}`,
      hasQrSecret: Boolean(qrSecret),
      qrUpdatedAtUtc: site.qrUpdatedAtUtc,
      zones,
      locations,
      zoneSummary: summarizeZones(zones),
      assignedEmployeeCount: assignedEmployees.length,
      attendanceRecordCount: attCount,
      assignedDepartments,
      canDelete: assignedEmployees.length === 0 && attCount === 0,
    };
  }

  router.get(
    '/worksites',
    authMiddleware,
    requireModule('worksites'),
    requirePermission('worksites:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const [sites, employees, attendance, locations] = await Promise.all([
        store.listWorkSites(cid),
        store.listEmployees(cid, '', ''),
        store.listAttendance(cid),
        store.listProjectLocations(cid),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const visibleSites = allowedProjects ? sites.filter((s) => allowedProjects.has(s.id)) : sites;
      const visibleEmployees = allowedProjects
        ? employees.filter((e) => allowedProjects.has(e.workSiteId))
        : employees;
      const visibleAttendance = allowedProjects
        ? attendance.filter((a) => allowedProjects.has(a.workSiteId))
        : attendance;
      const items = await Promise.all(
        visibleSites.map((site) => enrichWorkSite(store, cid, site, visibleEmployees, visibleAttendance, locations)),
      );
      res.json({ items });
    }),
  );

  router.get(
    '/worksites/:id',
    authMiddleware,
    requireModule('worksites'),
    requirePermission('worksites:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [site, employees, locations] = await Promise.all([
        store.getWorkSiteById(cid, id),
        store.listEmployees(cid, '', ''),
        store.listProjectLocations(cid),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(id)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      if (!site) {
        res.status(404).json({ error: 'Work site not found', code: 'NOT_FOUND' });
        return;
      }
      res.json(await enrichWorkSite(store, cid, site, employees, undefined, locations));
    }),
  );

  router.post(
    '/worksites',
    authMiddleware,
    requireModule('worksites'),
    requirePermission('worksites:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const b = (req.body ?? {}) as Record<string, unknown>;

      const name = typeof b.name === 'string' ? b.name.trim() : '';
      if (name.length < 2 || name.length > 120) {
        res.status(400).json({ error: 'Site name (English) must be 2 to 120 characters', code: 'INVALID_WORKSITE' });
        return;
      }

      const nameAr = typeof b.nameAr === 'string' ? b.nameAr.trim() : '';
      if (nameAr.length > 120) {
        res.status(400).json({ error: 'Site name (Arabic) must be 120 characters or fewer', code: 'INVALID_WORKSITE' });
        return;
      }

      const codeRaw = typeof b.code === 'string' ? b.code.trim().toUpperCase() : '';
      if (!SITE_CODE_RE.test(codeRaw)) {
        res.status(400).json({
          error: 'Site code must be 2 to 32 characters (letters, numbers, hyphens, or underscores)',
          code: 'INVALID_SITE_CODE',
        });
        return;
      }

      const existingSites = await store.listWorkSites(cid);
      if (existingSites.some((s) => (s.code || '').trim().toUpperCase() === codeRaw)) {
        res.status(409).json({
          error: `Site code "${codeRaw}" already exists in this company`,
          code: 'DUPLICATE_SITE_CODE',
        });
        return;
      }

      const address = typeof b.address === 'string' ? b.address.trim() : '';
      if (address.length > 300) {
        res.status(400).json({ error: 'Address / description must be 300 characters or fewer', code: 'INVALID_ADDRESS' });
        return;
      }

      const department = typeof b.department === 'string' ? b.department.trim() : '';
      if (department.length > 120) {
        res.status(400).json({ error: 'Department must be 120 characters or fewer', code: 'INVALID_DEPARTMENT' });
        return;
      }

      const company = await store.getCompanyById(cid);
      const tz = typeof b.timezone === 'string' && b.timezone.trim() ? b.timezone.trim() : company?.defaultTimezone || 'Asia/Riyadh';
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
      } catch {
        res.status(400).json({ error: 'Invalid IANA timezone', code: 'INVALID_TIMEZONE' });
        return;
      }

      let weekendDaysOverride: string[] | undefined;
      if (Array.isArray(b.weekendDaysOverride) && b.weekendDaysOverride.length > 0) {
        const cleaned = Array.from(new Set(b.weekendDaysOverride.map((d) => String(d).trim().toUpperCase())));
        if (cleaned.some((d) => !VALID_WEEKDAYS.has(d))) {
          res.status(400).json({ error: 'Weekend override must contain valid weekday codes (SUN–SAT)', code: 'INVALID_WEEKEND_DAYS' });
          return;
        }
        weekendDaysOverride = cleaned;
      }

      const contactPhone = typeof b.contactPhone === 'string' ? b.contactPhone.trim() : '';
      if (contactPhone) {
        const digits = contactPhone.replace(/\D/g, '').length;
        if (!PHONE_RE.test(contactPhone) || digits < 5) {
          res.status(400).json({ error: 'Contact number must be 5 to 32 valid phone characters', code: 'INVALID_PHONE' });
          return;
        }
      }

      const notes = typeof b.notes === 'string' ? b.notes.trim() : '';
      if (notes.length > 1000) {
        res.status(400).json({ error: 'Notes must be 1,000 characters or fewer', code: 'INVALID_NOTES' });
        return;
      }

      const shiftStartLocal = typeof b.shiftStartLocal === 'string' && b.shiftStartLocal.trim()
        ? b.shiftStartLocal.trim()
        : company?.defaultShift.startLocal || '08:30';
      const shiftEndLocal = typeof b.shiftEndLocal === 'string' && b.shiftEndLocal.trim()
        ? b.shiftEndLocal.trim()
        : company?.defaultShift.endLocal || '17:00';
      if (!TIME_HHMM_RE.test(shiftStartLocal) || !TIME_HHMM_RE.test(shiftEndLocal)) {
        res.status(400).json({ error: 'Shift start and end times must use HH:MM format', code: 'INVALID_SHIFT_TIME' });
        return;
      }

      const employees = await store.listEmployees(cid, '', '');
      const managerId = typeof b.managerId === 'string' && b.managerId.trim() ? b.managerId.trim() : undefined;
      const matchedManager = managerId ? employees.find((e) => e.userId === managerId || e.id === managerId) : undefined;
      const managerName =
        typeof b.managerName === 'string' && b.managerName.trim()
          ? b.managerName.trim()
          : matchedManager?.fullName;

      let parsedZones: ParsedZoneInput[] = [];
      try {
        if (Array.isArray(b.zones)) {
          if (b.zones.length === 0) {
            throw new WorkSiteValidationError('At least one geofence zone is required for a work site', 400, 'ZONE_REQUIRED');
          }
          parsedZones = b.zones.map((rawZ, idx) => validateZoneInput(rawZ, undefined, undefined, `${name} Zone ${idx + 1}`));
        } else {
          const lat = Number(b.latitude);
          const lng = Number(b.longitude);
          const rad = Number(b.radiusMeters ?? 250);
          const single = validateZoneInput({
            name: `${name} Primary Zone`,
            shape: 'circle',
            centerLat: lat,
            centerLng: lng,
            radiusMeters: rad,
            outsidePolicy: b.outsidePolicy ?? (b.siteType === 'remote_area' ? 'require_reason_and_approval' : 'allow_and_flag'),
            maxAccuracyMeters: b.maxAccuracyMeters ?? 150,
            active: true,
          });
          parsedZones = [single];
        }
      } catch (err) {
        if (err instanceof WorkSiteValidationError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }

      let webConfig: { webPunchPolicy: 'allow' | 'allow_network_only' | 'require_mobile_app'; allowedNetworkCidrs: string[] };
      try {
        webConfig = parseWebPunchConfig(b);
      } catch (err) {
        if (err instanceof WorkSiteValidationError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }

      let allowedPunchSources: PunchChannel[] | undefined;
      if (b.allowedPunchSources !== undefined && b.allowedPunchSources !== null) {
        try {
          allowedPunchSources = parseAllowedPunchSources(b.allowedPunchSources);
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Invalid allowedPunchSources',
            code: 'INVALID_PUNCH_SOURCES',
          });
          return;
        }
      }

      const primaryZone = parsedZones[0];
      const nowIso = new Date().toISOString();
      const ws: WorkSite = {
        id: uuidv7(),
        companyId: cid,
        code: codeRaw,
        name,
        ...(nameAr ? { nameAr } : {}),
        ...(address ? { address } : {}),
        ...(department ? { department } : {}),
        siteType: b.siteType === 'remote_area' ? 'remote_area' : 'office',
        timezone: tz,
        latitude: primaryZone.centerLat,
        longitude: primaryZone.centerLng,
        radiusMeters: primaryZone.radiusMeters,
        verificationMode: (['geofence', 'remote_reason', 'supervisor_approval'].includes(String(b.verificationMode))
          ? String(b.verificationMode)
          : primaryZone.outsidePolicy === 'require_reason_and_approval'
            ? 'remote_reason'
            : 'geofence') as WorkSite['verificationMode'],
        webPunchPolicy: webConfig.webPunchPolicy,
        allowedNetworkCidrs: webConfig.allowedNetworkCidrs,
        ...(allowedPunchSources ? { allowedPunchSources } : {}),
        qrSecret: generateQrSecretToken(),
        qrUpdatedAtUtc: nowIso,
        ...(typeof b.defaultShiftId === 'string' && b.defaultShiftId.trim() ? { defaultShiftId: b.defaultShiftId.trim() } : {}),
        shiftStartLocal,
        shiftEndLocal,
        ...(weekendDaysOverride ? { weekendDaysOverride } : {}),
        ...(managerId ? { managerId } : {}),
        ...(managerName ? { managerName } : {}),
        ...(contactPhone ? { contactPhone } : {}),
        ...(notes ? { notes } : {}),
        active: b.active !== false,
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };

      await store.createWorkSite(ws);
      const savedZones = ctx.geofence.syncZonesForWorkSite(cid, ws.id, parsedZones);

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'worksites.created',
        targetType: 'worksite',
        targetId: ws.id,
        summary: `Created work site "${ws.name}" (${ws.code}) with ${savedZones.length} zone(s)`,
        after: sanitizeWorkSiteAudit(ws, savedZones),
      });

      res.status(201).json(await enrichWorkSite(store, cid, ws, employees));
    }),
  );

  const handleUpdateWorkSite: express.RequestHandler = asyncHandler(async (req, res) => {
    const p = req.principal!;
    const cid = p.activeCompanyId;
    const id = String(req.params.id || '');
    const store = resolveStore();
    const [existing, preEmployees] = await Promise.all([
      store.getWorkSiteById(cid, id),
      store.listEmployees(cid, '', ''),
    ]);
    const allowedProjects = getAllowedProjectIds(p, preEmployees);
    if (allowedProjects && !allowedProjects.has(id)) {
      res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
      return;
    }
    if (!existing) {
      res.status(404).json({ error: 'Work site not found', code: 'NOT_FOUND' });
      return;
    }

    const prevZones = ctx.geofence.listZones(cid, existing.id);
    const beforeAudit = sanitizeWorkSiteAudit(existing, prevZones);
    const b = (req.body ?? {}) as Record<string, unknown>;

    let nextName = existing.name;
    if (b.name !== undefined) {
      const n = typeof b.name === 'string' ? b.name.trim() : '';
      if (n.length < 2 || n.length > 120) {
        res.status(400).json({ error: 'Site name (English) must be 2 to 120 characters', code: 'INVALID_WORKSITE' });
        return;
      }
      nextName = n;
    }

    let nextNameAr = existing.nameAr;
    if (b.nameAr !== undefined) {
      const na = typeof b.nameAr === 'string' ? b.nameAr.trim() : '';
      if (na.length > 120) {
        res.status(400).json({ error: 'Site name (Arabic) must be 120 characters or fewer', code: 'INVALID_WORKSITE' });
        return;
      }
      nextNameAr = na || undefined;
    }

    let nextCode = existing.code;
    if (b.code !== undefined) {
      const c = typeof b.code === 'string' ? b.code.trim().toUpperCase() : '';
      if (!SITE_CODE_RE.test(c)) {
        res.status(400).json({
          error: 'Site code must be 2 to 32 characters (letters, numbers, hyphens, or underscores)',
          code: 'INVALID_SITE_CODE',
        });
        return;
      }
      const allSites = await store.listWorkSites(cid);
      if (allSites.some((s) => s.id !== existing.id && (s.code || '').trim().toUpperCase() === c)) {
        res.status(409).json({
          error: `Site code "${c}" already exists in this company`,
          code: 'DUPLICATE_SITE_CODE',
        });
        return;
      }
      nextCode = c;
    }

    let nextAddress = existing.address;
    if (b.address !== undefined) {
      const a = typeof b.address === 'string' ? b.address.trim() : '';
      if (a.length > 300) {
        res.status(400).json({ error: 'Address / description must be 300 characters or fewer', code: 'INVALID_ADDRESS' });
        return;
      }
      nextAddress = a || undefined;
    }

    let nextDepartment = existing.department;
    if (b.department !== undefined) {
      const d = typeof b.department === 'string' ? b.department.trim() : '';
      if (d.length > 120) {
        res.status(400).json({ error: 'Department must be 120 characters or fewer', code: 'INVALID_DEPARTMENT' });
        return;
      }
      nextDepartment = d || undefined;
    }

    let nextTz = existing.timezone;
    if (b.timezone !== undefined) {
      const tz = typeof b.timezone === 'string' ? b.timezone.trim() : '';
      try {
        if (!tz) throw new Error('empty');
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        nextTz = tz;
      } catch {
        res.status(400).json({ error: 'Invalid IANA timezone', code: 'INVALID_TIMEZONE' });
        return;
      }
    }

    let nextWeekendOverride = existing.weekendDaysOverride;
    if (b.weekendDaysOverride !== undefined) {
      if (!Array.isArray(b.weekendDaysOverride) || b.weekendDaysOverride.length === 0) {
        nextWeekendOverride = undefined;
      } else {
        const cleaned = Array.from(new Set(b.weekendDaysOverride.map((d) => String(d).trim().toUpperCase())));
        if (cleaned.some((d) => !VALID_WEEKDAYS.has(d))) {
          res.status(400).json({ error: 'Weekend override must contain valid weekday codes (SUN–SAT)', code: 'INVALID_WEEKEND_DAYS' });
          return;
        }
        nextWeekendOverride = cleaned;
      }
    }

    let nextContactPhone = existing.contactPhone;
    if (b.contactPhone !== undefined) {
      const cp = typeof b.contactPhone === 'string' ? b.contactPhone.trim() : '';
      if (cp) {
        const digits = cp.replace(/\D/g, '').length;
        if (!PHONE_RE.test(cp) || digits < 5) {
          res.status(400).json({ error: 'Contact number must be 5 to 32 valid phone characters', code: 'INVALID_PHONE' });
          return;
        }
      }
      nextContactPhone = cp || undefined;
    }

    let nextNotes = existing.notes;
    if (b.notes !== undefined) {
      const nt = typeof b.notes === 'string' ? b.notes.trim() : '';
      if (nt.length > 1000) {
        res.status(400).json({ error: 'Notes must be 1,000 characters or fewer', code: 'INVALID_NOTES' });
        return;
      }
      nextNotes = nt || undefined;
    }

    let nextShiftStart = existing.shiftStartLocal;
    let nextShiftEnd = existing.shiftEndLocal;
    if (b.shiftStartLocal !== undefined) {
      const st = typeof b.shiftStartLocal === 'string' ? b.shiftStartLocal.trim() : '';
      if (!TIME_HHMM_RE.test(st)) {
        res.status(400).json({ error: 'Shift start time must use HH:MM format', code: 'INVALID_SHIFT_TIME' });
        return;
      }
      nextShiftStart = st;
    }
    if (b.shiftEndLocal !== undefined) {
      const et = typeof b.shiftEndLocal === 'string' ? b.shiftEndLocal.trim() : '';
      if (!TIME_HHMM_RE.test(et)) {
        res.status(400).json({ error: 'Shift end time must use HH:MM format', code: 'INVALID_SHIFT_TIME' });
        return;
      }
      nextShiftEnd = et;
    }

    const employees = await store.listEmployees(cid, '', '');
    let nextManagerId = existing.managerId;
    let nextManagerName = existing.managerName;
    if (b.managerId !== undefined) {
      const mid = typeof b.managerId === 'string' ? b.managerId.trim() : '';
      nextManagerId = mid || undefined;
      if (mid && b.managerName === undefined) {
        nextManagerName = employees.find((e) => e.userId === mid || e.id === mid)?.fullName || undefined;
      }
    }
    if (b.managerName !== undefined) {
      const mn = typeof b.managerName === 'string' ? b.managerName.trim() : '';
      nextManagerName = mn || undefined;
    }

    let nextLat = existing.latitude;
    let nextLng = existing.longitude;
    let nextRadius = existing.radiusMeters;
    let savedZones = prevZones;

    if (b.zones !== undefined) {
      let parsedZones: ParsedZoneInput[] = [];
      try {
        if (!Array.isArray(b.zones) || b.zones.length === 0) {
          throw new WorkSiteValidationError('At least one geofence zone is required for a work site', 400, 'ZONE_REQUIRED');
        }
        parsedZones = b.zones.map((rawZ, idx) => validateZoneInput(rawZ, undefined, undefined, `${nextName} Zone ${idx + 1}`));
      } catch (err) {
        if (err instanceof WorkSiteValidationError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }
      savedZones = ctx.geofence.syncZonesForWorkSite(cid, existing.id, parsedZones);
      nextLat = parsedZones[0].centerLat;
      nextLng = parsedZones[0].centerLng;
      nextRadius = parsedZones[0].radiusMeters;
    } else if (b.latitude !== undefined || b.longitude !== undefined || b.radiusMeters !== undefined) {
      const lat = b.latitude !== undefined ? Number(b.latitude) : existing.latitude;
      const lng = b.longitude !== undefined ? Number(b.longitude) : existing.longitude;
      const rad = b.radiusMeters !== undefined ? Number(b.radiusMeters) : existing.radiusMeters;
      if (!isValidLat(lat) || !isValidLng(lng)) {
        res.status(400).json({ error: 'Latitude must be between -90 and 90 and longitude between -180 and 180', code: 'INVALID_COORDINATES' });
        return;
      }
      if (!Number.isFinite(rad) || rad < MIN_RADIUS_METERS || rad > MAX_RADIUS_METERS) {
        res.status(400).json({ error: `Geofence radius must be between ${MIN_RADIUS_METERS} and ${MAX_RADIUS_METERS} metres`, code: 'INVALID_RADIUS' });
        return;
      }
      nextLat = Number(lat.toFixed(6));
      nextLng = Number(lng.toFixed(6));
      nextRadius = Math.round(rad);
    }

    let webConfig: { webPunchPolicy: 'allow' | 'allow_network_only' | 'require_mobile_app'; allowedNetworkCidrs: string[] };
    try {
      webConfig = parseWebPunchConfig(b, existing);
    } catch (err) {
      if (err instanceof WorkSiteValidationError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      throw err;
    }

    let nextAllowedPunchSources: PunchChannel[] | undefined = existing.allowedPunchSources;
    if (b.allowedPunchSources !== undefined) {
      if (b.allowedPunchSources === null) {
        nextAllowedPunchSources = undefined;
      } else {
        try {
          nextAllowedPunchSources = parseAllowedPunchSources(b.allowedPunchSources, existing.allowedPunchSources);
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Invalid allowedPunchSources',
            code: 'INVALID_PUNCH_SOURCES',
          });
          return;
        }
      }
    }

    const nextActive = typeof b.active === 'boolean' ? b.active : existing.active;
    const updated: WorkSite = {
      ...existing,
      code: nextCode,
      name: nextName,
      nameAr: nextNameAr,
      address: nextAddress,
      department: nextDepartment,
      siteType: b.siteType === 'remote_area' ? 'remote_area' : b.siteType === 'office' ? 'office' : existing.siteType,
      timezone: nextTz,
      latitude: nextLat,
      longitude: nextLng,
      radiusMeters: nextRadius,
      verificationMode: (['geofence', 'remote_reason', 'supervisor_approval'].includes(String(b.verificationMode))
        ? String(b.verificationMode)
        : existing.verificationMode) as WorkSite['verificationMode'],
      webPunchPolicy: webConfig.webPunchPolicy,
      allowedNetworkCidrs: webConfig.allowedNetworkCidrs,
      allowedPunchSources: nextAllowedPunchSources,
      defaultShiftId:
        b.defaultShiftId !== undefined
          ? typeof b.defaultShiftId === 'string' && b.defaultShiftId.trim()
            ? b.defaultShiftId.trim()
            : undefined
          : existing.defaultShiftId,
      shiftStartLocal: nextShiftStart,
      shiftEndLocal: nextShiftEnd,
      weekendDaysOverride: nextWeekendOverride,
      managerId: nextManagerId,
      managerName: nextManagerName,
      contactPhone: nextContactPhone,
      notes: nextNotes,
      active: nextActive,
      updatedAtUtc: new Date().toISOString(),
    };

    await store.updateWorkSite(updated);

    const action =
      existing.active && !updated.active
        ? 'worksites.deactivated'
        : !existing.active && updated.active
          ? 'worksites.activated'
          : 'worksites.updated';

    await store.appendAudit({
      companyId: cid,
      actorUserId: p.userId,
      actorRole: p.role,
      action,
      targetType: 'worksite',
      targetId: updated.id,
      summary: `${action === 'worksites.deactivated' ? 'Deactivated' : action === 'worksites.activated' ? 'Activated' : 'Updated'} work site "${updated.name}" (${updated.code || updated.id})`,
      before: beforeAudit,
      after: sanitizeWorkSiteAudit(updated, savedZones),
    });

    res.json(await enrichWorkSite(store, cid, updated, employees));
  });

  router.patch(
    '/worksites/:id',
    authMiddleware,
    requireModule('worksites'),
    requirePermission('worksites:write'),
    handleUpdateWorkSite,
  );

  router.put(
    '/worksites/:id',
    authMiddleware,
    requireModule('worksites'),
    requirePermission('worksites:write'),
    handleUpdateWorkSite,
  );

  router.post(
    '/worksites/:id/deactivate',
    authMiddleware,
    requireModule('worksites'),
    requirePermission('worksites:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [existing, preEmployees] = await Promise.all([
        store.getWorkSiteById(cid, id),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, preEmployees);
      if (allowedProjects && !allowedProjects.has(id)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      if (!existing) {
        res.status(404).json({ error: 'Work site not found', code: 'NOT_FOUND' });
        return;
      }
      const zones = ctx.geofence.listZones(cid, existing.id);
      const updated: WorkSite = { ...existing, active: false, updatedAtUtc: new Date().toISOString() };
      await store.updateWorkSite(updated);
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'worksites.deactivated',
        targetType: 'worksite',
        targetId: updated.id,
        summary: `Deactivated work site "${updated.name}" (${updated.code || updated.id})`,
        before: sanitizeWorkSiteAudit(existing, zones),
        after: sanitizeWorkSiteAudit(updated, zones),
      });
      res.json(await enrichWorkSite(store, cid, updated));
    }),
  );

  router.post(
    '/worksites/:id/activate',
    authMiddleware,
    requireModule('worksites'),
    requirePermission('worksites:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [existing, preEmployees] = await Promise.all([
        store.getWorkSiteById(cid, id),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, preEmployees);
      if (allowedProjects && !allowedProjects.has(id)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      if (!existing) {
        res.status(404).json({ error: 'Work site not found', code: 'NOT_FOUND' });
        return;
      }
      const zones = ctx.geofence.listZones(cid, existing.id);
      const updated: WorkSite = { ...existing, active: true, updatedAtUtc: new Date().toISOString() };
      await store.updateWorkSite(updated);
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'worksites.activated',
        targetType: 'worksite',
        targetId: updated.id,
        summary: `Activated work site "${updated.name}" (${updated.code || updated.id})`,
        before: sanitizeWorkSiteAudit(existing, zones),
        after: sanitizeWorkSiteAudit(updated, zones),
      });
      res.json(await enrichWorkSite(store, cid, updated));
    }),
  );

  router.delete(
    '/worksites/:id',
    authMiddleware,
    requireModule('worksites'),
    requirePermission('worksites:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [existing, preEmployees] = await Promise.all([
        store.getWorkSiteById(cid, id),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, preEmployees);
      if (allowedProjects && !allowedProjects.has(id)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      if (!existing) {
        res.status(404).json({ error: 'Work site not found', code: 'NOT_FOUND' });
        return;
      }

      const [employees, attendance] = await Promise.all([
        store.listEmployees(cid, '', ''),
        store.listAttendance(cid),
      ]);
      const assignedEmpCount = employees.filter((e) => e.workSiteId === id).length;
      const attCount =
        attendance.filter((a) => a.workSiteId === id).length +
        ctx.attendanceEngine.rawPunches.filter((punch) => punch.companyId === cid && punch.workSiteId === id).length;

      if (assignedEmpCount > 0 || attCount > 0) {
        res.status(409).json({
          error:
            'Sites with assigned employees or attendance records cannot be deleted; deactivate the site instead.',
          code: 'WORKSITE_IN_USE',
        });
        return;
      }

      const prevZones = ctx.geofence.listZones(cid, id);
      ctx.geofence.deleteZonesForWorkSite(cid, id);
      await store.deleteWorkSite(cid, id);
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'worksites.deleted',
        targetType: 'worksite',
        targetId: id,
        summary: `Deleted unused work site "${existing.name}" (${existing.code || existing.id})`,
        before: sanitizeWorkSiteAudit(existing, prevZones),
      });
      res.status(204).end();
    }),
  );

  router.get(
    '/worksites/:id/qr',
    authMiddleware,
    requireModule('worksites'),
    requirePermission('worksites:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [site, employees] = await Promise.all([
        store.getWorkSiteById(cid, id),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(id)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      if (!site) {
        res.status(404).json({ error: 'Work site not found', code: 'NOT_FOUND' });
        return;
      }
      let targetSite = site;
      if (!targetSite.qrSecret) {
        const nowIso = new Date().toISOString();
        targetSite = {
          ...targetSite,
          qrSecret: generateQrSecretToken(),
          qrUpdatedAtUtc: nowIso,
          updatedAtUtc: nowIso,
        };
        await store.updateWorkSite(targetSite);
      }
      const assets = await renderWorkSiteQrAssets(targetSite);
      res.json({
        workSiteId: targetSite.id,
        workSiteName: targetSite.name,
        workSiteCode: targetSite.code || targetSite.id,
        qrToken: targetSite.qrSecret,
        qrPayload: assets.qrPayload,
        qrSvg: assets.svg,
        qrPngDataUrl: assets.pngDataUrl,
        qrUpdatedAtUtc: targetSite.qrUpdatedAtUtc || targetSite.updatedAtUtc || targetSite.createdAtUtc,
      });
    }),
  );

  router.post(
    '/worksites/:id/qr/rotate',
    authMiddleware,
    requireModule('worksites'),
    requirePermission('worksites:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [site, employees] = await Promise.all([
        store.getWorkSiteById(cid, id),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(id)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      if (!site) {
        res.status(404).json({ error: 'Work site not found', code: 'NOT_FOUND' });
        return;
      }
      const nowIso = new Date().toISOString();
      const updated: WorkSite = {
        ...site,
        qrSecret: generateQrSecretToken(),
        qrUpdatedAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };
      await store.updateWorkSite(updated);
      const assets = await renderWorkSiteQrAssets(updated);
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'worksites.qr_rotated',
        targetType: 'worksite',
        targetId: updated.id,
        summary: `Rotated attendance QR secret for "${updated.name}"`,
      });
      res.json({
        workSiteId: updated.id,
        workSiteName: updated.name,
        workSiteCode: updated.code || updated.id,
        qrToken: updated.qrSecret,
        qrPayload: assets.qrPayload,
        qrSvg: assets.svg,
        qrPngDataUrl: assets.pngDataUrl,
        qrUpdatedAtUtc: nowIso,
      });
    }),
  );

  return router;
}
