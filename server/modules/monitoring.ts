import { uuidv7 } from '../crypto.ts';

export type MonitoringEmployeeState =
  | 'checked_in'
  | 'on_break'
  | 'late'
  | 'absent'
  | 'on_leave'
  | 'checked_out'
  | 'outside_zone'
  | 'stale';

export interface MonitoringEvent {
  id: string;
  companyId: string;
  employeeId: string;
  employeeName: string;
  department: string;
  workSiteId: string;
  workSiteName: string;
  shiftId?: string;
  type: 'check_in' | 'check_out' | 'break_start' | 'break_end' | 'heartbeat' | 'late' | 'on_leave';
  occurredAtUtc: string;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  insideZone?: boolean;
  riskFlags?: string[];
}

export interface ExpectedEmployeeMeta {
  employeeId: string;
  employeeName: string;
  department: string;
  workSiteId: string;
  workSiteName: string;
  shiftId?: string;
  managerId?: string;
  consentAccepted: boolean;
}

export interface LocationTrailPoint {
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  insideZone?: boolean;
  recordedAtUtc: string;
}

export interface LiveEmployeeSnapshot {
  employeeId: string;
  employeeName: string;
  department: string;
  workSiteId: string;
  workSiteName: string;
  shiftId?: string;
  state: MonitoringEmployeeState;
  signalStatus?: 'live' | 'stale' | 'no_signal';
  isLate: boolean;
  outsideZone: boolean;
  stale: boolean;
  lastSignalUtc: string | null;
  checkInUtc: string | null;
  checkOutUtc: string | null;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  trail?: LocationTrailPoint[];
  riskFlags: string[];
}

export interface LiveDashboardSnapshot {
  companyId: string;
  generatedAtUtc: string;
  staleThresholdMinutes: number;
  counts: {
    expected: number;
    checkedIn: number;
    onBreak: number;
    late: number;
    absent: number;
    onLeave: number;
    checkedOut: number;
    outsideZone: number;
    stale: number;
  };
  employees: LiveEmployeeSnapshot[];
}

export interface RealtimeMessage {
  event: 'snapshot' | 'punch' | 'heartbeat' | 'alert';
  companyId: string;
  timestampUtc: string;
  payload: unknown;
}

/**
 * RealtimePublisher interface allowing InMemoryRealtimePublisher now
 * and Redis Pub/Sub for horizontal multi-server scaling later.
 */
export interface RealtimePublisher {
  publish(companyId: string, msg: RealtimeMessage): void;
  subscribe(companyId: string, listener: (msg: RealtimeMessage) => void): () => void;
}

export class InMemoryRealtimePublisher implements RealtimePublisher {
  private readonly channels = new Map<string, Set<(msg: RealtimeMessage) => void>>();

  publish(companyId: string, msg: RealtimeMessage): void {
    const subs = this.channels.get(companyId);
    if (!subs) return;
    for (const fn of subs) {
      try {
        fn(msg);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  subscribe(companyId: string, listener: (msg: RealtimeMessage) => void): () => void {
    const set = this.channels.get(companyId) ?? new Set();
    set.add(listener);
    this.channels.set(companyId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.channels.delete(companyId);
    };
  }
}

export function rebuildSnapshotFromEvents(params: {
  companyId: string;
  expectedEmployees: ExpectedEmployeeMeta[];
  events: MonitoringEvent[];
  staleThresholdMinutes?: number;
  nowMs?: number;
  filters?: {
    workSiteId?: string;
    department?: string;
    shiftId?: string;
  };
}): LiveDashboardSnapshot {
  const nowMs = params.nowMs ?? Date.now();
  const staleMin = Math.max(1, params.staleThresholdMinutes ?? 15);

  const filteredExpected = params.expectedEmployees.filter((e) => {
    if (params.filters?.workSiteId && e.workSiteId !== params.filters.workSiteId) return false;
    if (params.filters?.department && e.department !== params.filters.department) return false;
    if (params.filters?.shiftId && e.shiftId !== params.filters.shiftId) return false;
    return true;
  });

  const byEmp = new Map<string, LiveEmployeeSnapshot>();
  for (const e of filteredExpected) {
    byEmp.set(e.employeeId, {
      employeeId: e.employeeId,
      employeeName: e.employeeName,
      department: e.department,
      workSiteId: e.workSiteId,
      workSiteName: e.workSiteName,
      shiftId: e.shiftId,
      state: 'absent',
      signalStatus: 'no_signal',
      isLate: false,
      outsideZone: false,
      stale: false,
      lastSignalUtc: null,
      checkInUtc: null,
      checkOutUtc: null,
      trail: [],
      riskFlags: [],
    });
  }

  const ordered = [...params.events]
    .filter((ev) => ev.companyId === params.companyId)
    .sort((a, b) => a.occurredAtUtc.localeCompare(b.occurredAtUtc));

  for (const ev of ordered) {
    const snap = byEmp.get(ev.employeeId);
    if (!snap) continue;
    snap.lastSignalUtc = ev.occurredAtUtc;
    if (typeof ev.latitude === 'number' && typeof ev.longitude === 'number') {
      snap.latitude = ev.latitude;
      snap.longitude = ev.longitude;
      snap.accuracyMeters = ev.accuracyMeters;
      const trail = snap.trail ?? [];
      trail.push({
        latitude: ev.latitude,
        longitude: ev.longitude,
        ...(typeof ev.accuracyMeters === 'number' ? { accuracyMeters: ev.accuracyMeters } : {}),
        ...(typeof ev.insideZone === 'boolean' ? { insideZone: ev.insideZone } : {}),
        recordedAtUtc: ev.occurredAtUtc,
      });
      if (trail.length > 3) {
        trail.splice(0, trail.length - 3);
      }
      snap.trail = trail;
    }
    if (ev.riskFlags?.length) {
      snap.riskFlags = Array.from(new Set([...snap.riskFlags, ...ev.riskFlags]));
    }
    if (ev.insideZone === false) {
      snap.outsideZone = true;
    } else if (ev.insideZone === true) {
      snap.outsideZone = false;
    }

    switch (ev.type) {
      case 'check_in':
        snap.state = ev.insideZone === false ? 'outside_zone' : 'checked_in';
        snap.checkInUtc = ev.occurredAtUtc;
        snap.checkOutUtc = null;
        break;
      case 'late':
        snap.isLate = true;
        break;
      case 'break_start':
        snap.state = 'on_break';
        break;
      case 'break_end':
        snap.state = snap.outsideZone ? 'outside_zone' : 'checked_in';
        break;
      case 'check_out':
        snap.state = 'checked_out';
        snap.checkOutUtc = ev.occurredAtUtc;
        snap.outsideZone = false;
        break;
      case 'on_leave':
        snap.state = 'on_leave';
        break;
      case 'heartbeat':
        if (snap.checkInUtc && !snap.checkOutUtc && snap.state !== 'on_break') {
          snap.state = snap.outsideZone ? 'outside_zone' : 'checked_in';
        }
        break;
    }
  }

  const counts = {
    expected: filteredExpected.length,
    checkedIn: 0,
    onBreak: 0,
    late: 0,
    absent: 0,
    onLeave: 0,
    checkedOut: 0,
    outsideZone: 0,
    stale: 0,
  };

  for (const snap of byEmp.values()) {
    if ((snap.state === 'checked_in' || snap.state === 'outside_zone' || snap.state === 'on_break') && snap.lastSignalUtc) {
      const ageMin = (nowMs - Date.parse(snap.lastSignalUtc)) / 60000;
      snap.signalStatus = ageMin <= Math.min(5, staleMin) ? 'live' : 'stale';
      if (ageMin > staleMin && snap.state !== 'on_break') {
        snap.stale = true;
        counts.stale++;
      }
    } else {
      snap.signalStatus = 'no_signal';
    }
    if (snap.state === 'checked_in' || snap.state === 'outside_zone' || snap.state === 'on_break') {
      counts.checkedIn++;
    }
    if (snap.state === 'on_break') counts.onBreak++;
    if (snap.isLate) counts.late++;
    if (snap.state === 'absent') counts.absent++;
    if (snap.state === 'on_leave') counts.onLeave++;
    if (snap.state === 'checked_out') counts.checkedOut++;
    if (snap.outsideZone) counts.outsideZone++;
  }

  return {
    companyId: params.companyId,
    generatedAtUtc: new Date(nowMs).toISOString(),
    staleThresholdMinutes: staleMin,
    counts,
    employees: Array.from(byEmp.values()),
  };
}

export class MonitoringStore {
  readonly events: MonitoringEvent[] = [];
  readonly publisher: RealtimePublisher;

  constructor(publisher: RealtimePublisher = new InMemoryRealtimePublisher()) {
    this.publisher = publisher;
  }

  appendEvent(event: Omit<MonitoringEvent, 'id'>, publishType: RealtimeMessage['event'] = 'punch'): MonitoringEvent {
    const rec: MonitoringEvent = { id: uuidv7(), ...event };
    this.events.push(rec);
    this.publisher.publish(rec.companyId, {
      event: publishType,
      companyId: rec.companyId,
      timestampUtc: rec.occurredAtUtc,
      payload: rec,
    });
    return rec;
  }

  purgeExpiredLocations(companyId: string, retentionDays: number, nowMs = Date.now()): number {
    const cutoffMs = nowMs - Math.max(1, retentionDays) * 86400_000;
    let purged = 0;
    for (const ev of this.events) {
      if (ev.companyId === companyId && Date.parse(ev.occurredAtUtc) < cutoffMs) {
        if (ev.latitude !== undefined || ev.longitude !== undefined) {
          delete ev.latitude;
          delete ev.longitude;
          delete ev.accuracyMeters;
          purged++;
        }
      }
    }
    return purged;
  }
}
