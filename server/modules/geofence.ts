import fs from 'node:fs';
import path from 'node:path';
import { uuidv7 } from '../crypto.ts';
import type { CheckedZoneSnapshot } from '../store.ts';

export type ZoneShape = 'circle' | 'polygon';
export type OutsideZonePolicy = 'block' | 'allow_and_flag' | 'require_reason_and_approval';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface GeofenceZone {
  id: string;
  companyId: string;
  workSiteId: string;
  name: string;
  shape: ZoneShape;
  centerLat: number;
  centerLng: number;
  radiusMeters: number; // used for circle
  vertices: LatLng[];   // used for polygon (>= 3 points)
  outsidePolicy: OutsideZonePolicy;
  maxAccuracyMeters: number; // default 150
  rejectOnLowAccuracy?: boolean;
  temporary: boolean;
  expiresAtUtc?: string;
  assignedEmployeeIds: string[];
  assignedDepartments: string[];
  assignedShiftIds: string[];
  active: boolean;
  createdAtUtc: string;
}

export interface MapProvider {
  readonly providerName: string;
  readonly tileUrlTemplate: string;
  readonly attribution: string;
  readonly maxZoom: number;
}

export class OpenStreetMapProvider implements MapProvider {
  readonly providerName = 'openstreetmap';
  readonly tileUrlTemplate = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  readonly attribution = '© OpenStreetMap contributors';
  readonly maxZoom = 19;
}

export const BROWSER_LOCATION_SPOOF_NOTICE =
  'Browser GPS coordinates can be spoofed via developer tools or extensions. Server-side distance, accuracy, travel speed, and clock-skew checks remain authoritative. Browser geolocation requires HTTPS outside localhost.';

const EARTH_RADIUS_M = 6371000;

export function haversineDistanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Ray-casting point-in-polygon check in pure domain code (no DB geo queries).
 */
export function isPointInPolygon(point: LatLng, vertices: LatLng[]): boolean {
  if (vertices.length < 3) return false;
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const xi = vertices[i].lng;
    const yi = vertices[i].lat;
    const xj = vertices[j].lng;
    const yj = vertices[j].lat;
    const intersect =
      yi > point.lat !== yj > point.lat &&
      point.lng < ((xj - xi) * (point.lat - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointToSegmentDistanceMeters(p: LatLng, a: LatLng, b: LatLng): number {
  const cosLat = Math.cos((p.lat * Math.PI) / 180);
  const kx = 111320 * cosLat;
  const ky = 110540;
  const px = p.lng * kx;
  const py = p.lat * ky;
  const ax = a.lng * kx;
  const ay = a.lat * ky;
  const bx = b.lng * kx;
  const by = b.lat * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

export function distanceToPolygonMeters(point: LatLng, vertices: LatLng[]): number {
  if (vertices.length < 3) return Infinity;
  if (isPointInPolygon(point, vertices)) return 0;
  let min = Infinity;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const d = pointToSegmentDistanceMeters(point, a, b);
    if (d < min) min = d;
  }
  return min;
}

export interface GeofenceDecision {
  inside: boolean;
  distanceMeters: number;
  distanceToNearestEdgeMeters: number;
  accuracyOk: boolean;
  maxAccuracyMeters: number;
  matchedZoneId: string | null;
  matchedZoneName: string | null;
  matchedZone: CheckedZoneSnapshot | null;
  outsidePolicy: OutsideZonePolicy;
  policyAction: 'allow' | 'block' | 'flag' | 'require_reason';
  riskFlags: string[];
}

export function toCheckedZoneSnapshot(zone: GeofenceZone | null): CheckedZoneSnapshot | null {
  if (!zone) return null;
  return {
    id: zone.id,
    name: zone.name,
    shape: zone.shape,
    centerLat: zone.centerLat,
    centerLng: zone.centerLng,
    radiusMeters: zone.radiusMeters,
    verticesCount: zone.vertices.length,
    outsidePolicy: zone.outsidePolicy,
    maxAccuracyMeters: zone.maxAccuracyMeters,
  };
}

export function evaluateGeofenceCheck(params: {
  zones: GeofenceZone[];
  point: LatLng | null;
  accuracyMeters?: number;
  deviceTimeUtc?: string;
  serverTimeUtc?: string;
  previousPunch?: { lat: number; lng: number; timeUtc: string } | null;
  isNewDevice?: boolean;
  isMockedSignal?: boolean;
  nowMs?: number;
}): GeofenceDecision {
  const nowMs = params.nowMs ?? Date.now();
  const activeZones = params.zones.filter((z) => {
    if (!z.active) return false;
    if (z.temporary && z.expiresAtUtc && Date.parse(z.expiresAtUtc) < nowMs) return false;
    return true;
  });

  const riskFlags: string[] = [];
  if (params.isMockedSignal) {
    riskFlags.push('mocked_location_signal');
  }
  if (params.isNewDevice) {
    riskFlags.push('new_device');
  }
  if (params.deviceTimeUtc && params.serverTimeUtc) {
    const skewSec = Math.abs(Date.parse(params.serverTimeUtc) - Date.parse(params.deviceTimeUtc)) / 1000;
    if (Number.isFinite(skewSec) && skewSec > 300) {
      riskFlags.push('clock_difference');
    }
  }
  if (params.point && params.previousPunch) {
    const dist = haversineDistanceMeters(
      params.previousPunch.lat,
      params.previousPunch.lng,
      params.point.lat,
      params.point.lng,
    );
    const dtHours = Math.max(0.0001, (nowMs - Date.parse(params.previousPunch.timeUtc)) / 3600_000);
    const speedKmh = (dist / 1000) / dtHours;
    if (dist > 500 && speedKmh > 150) {
      riskFlags.push('impossible_travel_speed');
    }
  }

  const primaryZone = activeZones[0] ?? null;
  const maxAccuracy = primaryZone?.maxAccuracyMeters ?? 150;
  const accuracyBad = typeof params.accuracyMeters === 'number' && params.accuracyMeters > maxAccuracy;
  if (accuracyBad) {
    riskFlags.push('low_accuracy');
  }

  if (!params.point || activeZones.length === 0) {
    const policy = primaryZone?.outsidePolicy ?? 'require_reason_and_approval';
    return {
      inside: false,
      distanceMeters: 0,
      distanceToNearestEdgeMeters: 0,
      accuracyOk: !accuracyBad,
      maxAccuracyMeters: maxAccuracy,
      matchedZoneId: primaryZone?.id ?? null,
      matchedZoneName: primaryZone?.name ?? null,
      matchedZone: toCheckedZoneSnapshot(primaryZone),
      outsidePolicy: policy,
      policyAction:
        policy === 'block' || (accuracyBad && primaryZone?.rejectOnLowAccuracy)
          ? 'block'
          : policy === 'allow_and_flag'
            ? 'flag'
            : 'require_reason',
      riskFlags: params.point ? riskFlags : [...riskFlags, 'outside_zone'],
    };
  }

  let bestDistance = Infinity;
  let bestEdgeDistance = Infinity;
  let bestZone: GeofenceZone | null = null;
  for (const z of activeZones) {
    if (z.shape === 'polygon' && z.vertices.length >= 3) {
      if (isPointInPolygon(params.point, z.vertices)) {
        const zoneAccuracyBad = typeof params.accuracyMeters === 'number' && params.accuracyMeters > z.maxAccuracyMeters;
        const zoneFlags = zoneAccuracyBad
          ? Array.from(new Set([...riskFlags.filter((f) => f !== 'low_accuracy'), 'low_accuracy']))
          : riskFlags.filter((f) => f !== 'low_accuracy');
        const blockedByAcc = zoneAccuracyBad && Boolean(z.rejectOnLowAccuracy);
        return {
          inside: true,
          distanceMeters: 0,
          distanceToNearestEdgeMeters: 0,
          accuracyOk: !zoneAccuracyBad,
          maxAccuracyMeters: z.maxAccuracyMeters,
          matchedZoneId: z.id,
          matchedZoneName: z.name,
          matchedZone: toCheckedZoneSnapshot(z),
          outsidePolicy: z.outsidePolicy,
          policyAction: blockedByAcc ? 'block' : zoneFlags.length > 0 ? 'flag' : 'allow',
          riskFlags: zoneFlags,
        };
      }
      const d = Math.round(distanceToPolygonMeters(params.point, z.vertices));
      if (d < bestEdgeDistance) {
        bestDistance = d;
        bestEdgeDistance = d;
        bestZone = z;
      }
    } else {
      const dist = Math.round(haversineDistanceMeters(z.centerLat, z.centerLng, params.point.lat, params.point.lng));
      const edgeDist = Math.max(0, dist - z.radiusMeters);
      if (dist <= z.radiusMeters) {
        const zoneAccuracyBad = typeof params.accuracyMeters === 'number' && params.accuracyMeters > z.maxAccuracyMeters;
        const zoneFlags = zoneAccuracyBad
          ? Array.from(new Set([...riskFlags.filter((f) => f !== 'low_accuracy'), 'low_accuracy']))
          : riskFlags.filter((f) => f !== 'low_accuracy');
        const blockedByAcc = zoneAccuracyBad && Boolean(z.rejectOnLowAccuracy);
        return {
          inside: true,
          distanceMeters: dist,
          distanceToNearestEdgeMeters: 0,
          accuracyOk: !zoneAccuracyBad,
          maxAccuracyMeters: z.maxAccuracyMeters,
          matchedZoneId: z.id,
          matchedZoneName: z.name,
          matchedZone: toCheckedZoneSnapshot(z),
          outsidePolicy: z.outsidePolicy,
          policyAction: blockedByAcc ? 'block' : zoneFlags.length > 0 ? 'flag' : 'allow',
          riskFlags: zoneFlags,
        };
      }
      if (edgeDist < bestEdgeDistance) {
        bestDistance = dist;
        bestEdgeDistance = edgeDist;
        bestZone = z;
      }
    }
  }

  riskFlags.push('outside_zone');
  const outsidePolicy = bestZone?.outsidePolicy ?? 'require_reason_and_approval';
  const bestMaxAcc = bestZone?.maxAccuracyMeters ?? maxAccuracy;
  const bestAccBad = typeof params.accuracyMeters === 'number' && params.accuracyMeters > bestMaxAcc;
  const finalFlags = bestAccBad
    ? Array.from(new Set([...riskFlags.filter((f) => f !== 'low_accuracy'), 'low_accuracy']))
    : riskFlags.filter((f) => f !== 'low_accuracy');
  const blocked = outsidePolicy === 'block' || (bestAccBad && Boolean(bestZone?.rejectOnLowAccuracy));
  return {
    inside: false,
    distanceMeters: Number.isFinite(bestDistance) ? bestDistance : 0,
    distanceToNearestEdgeMeters: Number.isFinite(bestEdgeDistance) ? bestEdgeDistance : 0,
    accuracyOk: !bestAccBad,
    maxAccuracyMeters: bestMaxAcc,
    matchedZoneId: bestZone?.id ?? null,
    matchedZoneName: bestZone?.name ?? null,
    matchedZone: toCheckedZoneSnapshot(bestZone),
    outsidePolicy,
    policyAction: blocked
      ? 'block'
      : outsidePolicy === 'allow_and_flag'
        ? 'flag'
        : 'require_reason',
    riskFlags: finalFlags,
  };
}

export type GeofenceZonePatch = Partial<
  Omit<GeofenceZone, 'id' | 'companyId' | 'createdAtUtc'>
>;

export class GeofenceStore {
  readonly zones = new Map<string, GeofenceZone>();
  readonly seededCompanies = new Set<string>();
  readonly mapProvider: MapProvider = new OpenStreetMapProvider();
  private readonly storageFilePath?: string;

  constructor(storageFilePath?: string) {
    this.storageFilePath = storageFilePath;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.storageFilePath) return;
    try {
      if (!fs.existsSync(this.storageFilePath)) return;
      const raw = fs.readFileSync(this.storageFilePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as {
        zones?: GeofenceZone[];
        seededCompanies?: string[];
      };
      if (Array.isArray(parsed.zones)) {
        for (const z of parsed.zones) {
          if (z && typeof z.id === 'string' && typeof z.companyId === 'string') {
            this.zones.set(z.id, z);
          }
        }
      }
      if (Array.isArray(parsed.seededCompanies)) {
        for (const cid of parsed.seededCompanies) {
          if (typeof cid === 'string') this.seededCompanies.add(cid);
        }
      }
    } catch {
      // Ignore corrupt/partial cache file; fall back to clean store
    }
  }

  private persistToDisk(): void {
    if (!this.storageFilePath) return;
    try {
      const dir = path.dirname(this.storageFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const payload = JSON.stringify(
        {
          zones: Array.from(this.zones.values()),
          seededCompanies: Array.from(this.seededCompanies.values()),
        },
        null,
        2,
      );
      const tmp = `${this.storageFilePath}.tmp`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.storageFilePath);
    } catch {
      // Non-fatal in read-only test containers
    }
  }

  markCompanySeeded(companyId: string): void {
    this.seededCompanies.add(companyId);
    this.persistToDisk();
  }

  isCompanySeeded(companyId: string): boolean {
    return this.seededCompanies.has(companyId);
  }

  createZone(input: Omit<GeofenceZone, 'id' | 'createdAtUtc'>): GeofenceZone {
    const zone: GeofenceZone = {
      ...input,
      assignedEmployeeIds: Array.isArray(input.assignedEmployeeIds) ? input.assignedEmployeeIds : [],
      assignedDepartments: Array.isArray(input.assignedDepartments) ? input.assignedDepartments : [],
      assignedShiftIds: Array.isArray(input.assignedShiftIds) ? input.assignedShiftIds : [],
      id: uuidv7(),
      createdAtUtc: new Date().toISOString(),
    };
    this.zones.set(zone.id, zone);
    this.seededCompanies.add(zone.companyId);
    this.persistToDisk();
    return zone;
  }

  updateZone(companyId: string, zoneId: string, patch: GeofenceZonePatch): GeofenceZone | null {
    const existing = this.zones.get(zoneId);
    if (!existing || existing.companyId !== companyId) return null;
    const updated: GeofenceZone = {
      ...existing,
      ...patch,
      assignedEmployeeIds: Array.isArray(patch.assignedEmployeeIds)
        ? patch.assignedEmployeeIds
        : existing.assignedEmployeeIds ?? [],
      assignedDepartments: Array.isArray(patch.assignedDepartments)
        ? patch.assignedDepartments
        : existing.assignedDepartments ?? [],
      assignedShiftIds: Array.isArray(patch.assignedShiftIds)
        ? patch.assignedShiftIds
        : existing.assignedShiftIds ?? [],
      id: existing.id,
      companyId: existing.companyId,
      createdAtUtc: existing.createdAtUtc,
    };
    this.zones.set(zoneId, updated);
    this.persistToDisk();
    return updated;
  }

  listZones(companyId: string, workSiteId?: string): GeofenceZone[] {
    return Array.from(this.zones.values()).filter((z) => {
      if (z.companyId !== companyId) return false;
      if (workSiteId && z.workSiteId !== workSiteId) return false;
      return true;
    });
  }

  getApplicableZones(params: {
    companyId: string;
    workSiteId: string;
    employeeId?: string;
    department?: string;
    shiftId?: string;
  }): GeofenceZone[] {
    const siteZones = this.listZones(params.companyId, params.workSiteId).filter((z) => z.active);
    const targeted = siteZones.filter(
      (z) =>
        (params.employeeId && (z.assignedEmployeeIds ?? []).includes(params.employeeId)) ||
        (params.department && (z.assignedDepartments ?? []).includes(params.department)) ||
        (params.shiftId && (z.assignedShiftIds ?? []).includes(params.shiftId)),
    );
    if (targeted.length > 0) return targeted;
    const general = siteZones.filter(
      (z) =>
        (z.assignedEmployeeIds ?? []).length === 0 &&
        (z.assignedDepartments ?? []).length === 0 &&
        (z.assignedShiftIds ?? []).length === 0,
    );
    return general.length > 0 ? general : siteZones;
  }

  deleteZone(companyId: string, zoneId: string): boolean {
    const z = this.zones.get(zoneId);
    if (!z || z.companyId !== companyId) return false;
    const deleted = this.zones.delete(zoneId);
    if (deleted) {
      this.persistToDisk();
    }
    return deleted;
  }

  deleteZonesForWorkSite(companyId: string, workSiteId: string): number {
    let removed = 0;
    for (const [id, z] of this.zones.entries()) {
      if (z.companyId === companyId && z.workSiteId === workSiteId) {
        this.zones.delete(id);
        removed += 1;
      }
    }
    if (removed > 0) {
      this.persistToDisk();
    }
    return removed;
  }

  syncZonesForWorkSite(
    companyId: string,
    workSiteId: string,
    desired: Array<{
      id?: string;
      name: string;
      shape: ZoneShape;
      centerLat: number;
      centerLng: number;
      radiusMeters: number;
      vertices: LatLng[];
      outsidePolicy: OutsideZonePolicy;
      maxAccuracyMeters: number;
      active?: boolean;
    }>,
  ): GeofenceZone[] {
    const existingList = this.listZones(companyId, workSiteId);
    const existingById = new Map(existingList.map((z) => [z.id, z]));
    const keepIds = new Set<string>();
    const out: GeofenceZone[] = [];
    const nowIso = new Date().toISOString();

    for (const item of desired) {
      const existing = item.id ? existingById.get(item.id) : undefined;
      if (existing) {
        const updated: GeofenceZone = {
          ...existing,
          name: item.name,
          shape: item.shape,
          centerLat: item.centerLat,
          centerLng: item.centerLng,
          radiusMeters: item.radiusMeters,
          vertices: item.shape === 'polygon' ? item.vertices.map((v) => ({ ...v })) : [],
          outsidePolicy: item.outsidePolicy,
          maxAccuracyMeters: item.maxAccuracyMeters,
          active: item.active !== undefined ? item.active : true,
        };
        this.zones.set(updated.id, updated);
        keepIds.add(updated.id);
        out.push(updated);
      } else {
        const created: GeofenceZone = {
          id: uuidv7(),
          companyId,
          workSiteId,
          name: item.name,
          shape: item.shape,
          centerLat: item.centerLat,
          centerLng: item.centerLng,
          radiusMeters: item.radiusMeters,
          vertices: item.shape === 'polygon' ? item.vertices.map((v) => ({ ...v })) : [],
          outsidePolicy: item.outsidePolicy,
          maxAccuracyMeters: item.maxAccuracyMeters,
          temporary: false,
          assignedEmployeeIds: [],
          assignedDepartments: [],
          assignedShiftIds: [],
          active: item.active !== undefined ? item.active : true,
          createdAtUtc: nowIso,
        };
        this.zones.set(created.id, created);
        keepIds.add(created.id);
        out.push(created);
      }
    }

    for (const prev of existingList) {
      if (!keepIds.has(prev.id) && !prev.temporary) {
        this.zones.delete(prev.id);
      }
    }
    this.seededCompanies.add(companyId);
    this.persistToDisk();
    return out;
  }
}
