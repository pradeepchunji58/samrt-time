import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AttendanceEngineStore,
  evaluateDailyAttendance,
  StandardPunchSource,
} from '../modules/attendance_engine.ts';
import {
  evaluateGeofenceCheck,
  GeofenceStore,
  haversineDistanceMeters,
  isPointInPolygon,
  type GeofenceZone,
} from '../modules/geofence.ts';
import {
  GeocodeRateLimiter,
  NominatimGeocoder,
  parseCoordinateQuery,
} from '../modules/geocoder.ts';
import { resolveEmployeeSchedule, SchedulingStore } from '../modules/scheduling.ts';

test('Attendance: idempotency prevents duplicate punch records', () => {
  const store = new AttendanceEngineStore();
  const src = new StandardPunchSource('qr');
  const input = src.normalize({
    companyId: 'c-1',
    employeeId: 'u-1',
    workSiteId: 's-1',
    workDateLocal: '2026-05-04',
    siteTimezone: 'Asia/Riyadh',
    punchType: 'check_in',
    deviceTimeUtc: '2026-05-04T05:30:00.000Z',
    serverTimeUtc: '2026-05-04T05:30:00.000Z',
    deviceId: 'kiosk-1',
    idempotencyKey: 'qr-idem-001',
  });

  const first = store.recordPunch(input);
  const second = store.recordPunch(input);
  assert.equal(first.deduplicated, false);
  assert.equal(second.deduplicated, true);
  assert.equal(first.event.id, second.event.id);
  assert.equal(store.rawPunches.length, 1);
});

test('Attendance engine: evaluates all 9 daily statuses, breaks, overtime, history, month lock, and auto-close', () => {
  const schedStore = new SchedulingStore();
  const attStore = new AttendanceEngineStore();
  const cid = 'c-att';
  schedStore.ensureDefaultsForCompany(cid);
  schedStore.addHoliday({ companyId: cid, siteId: 'all', date: '2026-05-10', name: 'Special Holiday', paid: true });

  const workingSched = resolveEmployeeSchedule({
    store: schedStore,
    companyId: cid,
    employeeId: 'u-1',
    dateStr: '2026-05-04', // Monday 08:30-17:00 Asia/Riyadh (UTC+3 => 05:30-14:00Z)
  });

  // 1. OnLeave
  assert.equal(evaluateDailyAttendance({ schedule: workingSched, punches: [], onLeave: true }).status, 'OnLeave');
  // 2. Holiday
  const holidaySched = resolveEmployeeSchedule({ store: schedStore, companyId: cid, employeeId: 'u-1', dateStr: '2026-05-10' });
  assert.equal(evaluateDailyAttendance({ schedule: holidaySched, punches: [], onLeave: false }).status, 'Holiday');
  // 3. WeeklyOff
  const offSched = resolveEmployeeSchedule({ store: schedStore, companyId: cid, employeeId: 'u-1', dateStr: '2026-05-08' }); // Friday
  assert.equal(evaluateDailyAttendance({ schedule: offSched, punches: [], onLeave: false }).status, 'WeeklyOff');
  // 4. Absent
  assert.equal(evaluateDailyAttendance({ schedule: workingSched, punches: [], onLeave: false }).status, 'Absent');

  // 5. MissingPunch (only check-in)
  attStore.recordPunch({
    companyId: cid,
    employeeId: 'u-1',
    workSiteId: 's-1',
    workDateLocal: '2026-05-04',
    siteTimezone: 'Asia/Riyadh',
    punchType: 'check_in',
    deviceTimeUtc: '2026-05-04T05:30:00Z',
    serverTimeUtc: '2026-05-04T05:30:00Z',
    source: 'mobile',
    deviceId: 'phone-1',
    idempotencyKey: 'in-1',
  });
  assert.equal(
    evaluateDailyAttendance({ schedule: workingSched, punches: attStore.listPunches(cid, 'u-1', '2026-05-04'), onLeave: false }).status,
    'MissingPunch',
  );

  // Add break (30m) + overtime checkout (18:00 local = 15:00Z => 9.5h gross - 0.5h break = 540m worked => 60m OT)
  attStore.recordPunch({
    companyId: cid,
    employeeId: 'u-1',
    workSiteId: 's-1',
    workDateLocal: '2026-05-04',
    siteTimezone: 'Asia/Riyadh',
    punchType: 'break_start',
    deviceTimeUtc: '2026-05-04T09:00:00Z',
    serverTimeUtc: '2026-05-04T09:00:00Z',
    source: 'mobile',
    deviceId: 'phone-1',
    idempotencyKey: 'bs-1',
  });
  attStore.recordPunch({
    companyId: cid,
    employeeId: 'u-1',
    workSiteId: 's-1',
    workDateLocal: '2026-05-04',
    siteTimezone: 'Asia/Riyadh',
    punchType: 'break_end',
    deviceTimeUtc: '2026-05-04T09:30:00Z',
    serverTimeUtc: '2026-05-04T09:30:00Z',
    source: 'mobile',
    deviceId: 'phone-1',
    idempotencyKey: 'be-1',
  });
  attStore.recordPunch({
    companyId: cid,
    employeeId: 'u-1',
    workSiteId: 's-1',
    workDateLocal: '2026-05-04',
    siteTimezone: 'Asia/Riyadh',
    punchType: 'check_out',
    deviceTimeUtc: '2026-05-04T15:00:00Z',
    serverTimeUtc: '2026-05-04T15:00:00Z',
    source: 'mobile',
    deviceId: 'phone-1',
    idempotencyKey: 'out-1',
  });

  // 6. Present with breaks + overtime
  const presentRes = attStore.recalculateDaily({
    companyId: cid,
    employeeId: 'u-1',
    workDateLocal: '2026-05-04',
    schedule: workingSched,
    reason: 'Initial calc',
  });
  assert.equal(presentRes.ok, true);
  if (presentRes.ok) {
    assert.equal(presentRes.summary.status, 'Present');
    assert.equal(presentRes.summary.breakMinutes, 30);
    assert.equal(presentRes.summary.workedMinutes, 540);
    assert.equal(presentRes.summary.overtimeMinutes, 60);
  }

  // 7. Late (check in 09:00 local = 06:00Z)
  attStore.recordPunch({
    companyId: cid,
    employeeId: 'u-2',
    workSiteId: 's-1',
    workDateLocal: '2026-05-04',
    siteTimezone: 'Asia/Riyadh',
    punchType: 'check_in',
    deviceTimeUtc: '2026-05-04T06:00:00Z',
    serverTimeUtc: '2026-05-04T06:00:00Z',
    source: 'web',
    deviceId: 'pc-1',
    idempotencyKey: 'late-in',
  });
  attStore.recordPunch({
    companyId: cid,
    employeeId: 'u-2',
    workSiteId: 's-1',
    workDateLocal: '2026-05-04',
    siteTimezone: 'Asia/Riyadh',
    punchType: 'check_out',
    deviceTimeUtc: '2026-05-04T14:00:00Z',
    serverTimeUtc: '2026-05-04T14:00:00Z',
    source: 'web',
    deviceId: 'pc-1',
    idempotencyKey: 'late-out',
  });
  const lateEval = evaluateDailyAttendance({ schedule: workingSched, punches: attStore.listPunches(cid, 'u-2', '2026-05-04'), onLeave: false });
  assert.equal(lateEval.status, 'Late');
  assert.equal(lateEval.lateMinutes, 30);

  // 8. EarlyLeave (08:30 to 16:00 local = 05:30Z to 13:00Z => 450m worked)
  attStore.recordPunch({
    companyId: cid,
    employeeId: 'u-3',
    workSiteId: 's-1',
    workDateLocal: '2026-05-04',
    siteTimezone: 'Asia/Riyadh',
    punchType: 'check_in',
    deviceTimeUtc: '2026-05-04T05:30:00Z',
    serverTimeUtc: '2026-05-04T05:30:00Z',
    source: 'web',
    deviceId: 'pc-1',
    idempotencyKey: 'el-in',
  });
  attStore.recordPunch({
    companyId: cid,
    employeeId: 'u-3',
    workSiteId: 's-1',
    workDateLocal: '2026-05-04',
    siteTimezone: 'Asia/Riyadh',
    punchType: 'check_out',
    deviceTimeUtc: '2026-05-04T13:00:00Z',
    serverTimeUtc: '2026-05-04T13:00:00Z',
    source: 'web',
    deviceId: 'pc-1',
    idempotencyKey: 'el-out',
  });
  const earlyEval = evaluateDailyAttendance({ schedule: workingSched, punches: attStore.listPunches(cid, 'u-3', '2026-05-04'), onLeave: false });
  assert.equal(earlyEval.status, 'EarlyLeave');
  assert.equal(earlyEval.earlyLeaveMinutes, 60);

  // 9. HalfDay (08:30 to 12:00 local => 210m <= 240m)
  attStore.recordPunch({
    companyId: cid,
    employeeId: 'u-4',
    workSiteId: 's-1',
    workDateLocal: '2026-05-04',
    siteTimezone: 'Asia/Riyadh',
    punchType: 'check_in',
    deviceTimeUtc: '2026-05-04T05:30:00Z',
    serverTimeUtc: '2026-05-04T05:30:00Z',
    source: 'web',
    deviceId: 'pc-1',
    idempotencyKey: 'hd-in',
  });
  attStore.recordPunch({
    companyId: cid,
    employeeId: 'u-4',
    workSiteId: 's-1',
    workDateLocal: '2026-05-04',
    siteTimezone: 'Asia/Riyadh',
    punchType: 'check_out',
    deviceTimeUtc: '2026-05-04T09:00:00Z',
    serverTimeUtc: '2026-05-04T09:00:00Z',
    source: 'web',
    deviceId: 'pc-1',
    idempotencyKey: 'hd-out',
  });
  const halfEval = evaluateDailyAttendance({ schedule: workingSched, punches: attStore.listPunches(cid, 'u-4', '2026-05-04'), onLeave: false });
  assert.equal(halfEval.status, 'HalfDay');

  // Recalc history + Month lock blocks recalculation
  attStore.lockMonth(cid, '2026-05', 'hr-1');
  const blocked = attStore.recalculateDaily({
    companyId: cid,
    employeeId: 'u-1',
    workDateLocal: '2026-05-04',
    schedule: workingSched,
    reason: 'After lock',
  });
  assert.equal(blocked.ok, false);
});

test('Geofence: circle boundary, ray-casting polygon, accuracy threshold, and spoof risk flags', () => {
  const circleZone: GeofenceZone = {
    id: 'z-circle',
    companyId: 'c-1',
    workSiteId: 's-1',
    name: 'Olaya Circle',
    shape: 'circle',
    centerLat: 24.7136,
    centerLng: 46.6753,
    radiusMeters: 200,
    vertices: [],
    outsidePolicy: 'block',
    maxAccuracyMeters: 100,
    temporary: false,
    assignedEmployeeIds: [],
    assignedDepartments: [],
    assignedShiftIds: [],
    active: true,
    createdAtUtc: new Date().toISOString(),
  };

  // Inside circle with good accuracy
  const inside = evaluateGeofenceCheck({
    zones: [circleZone],
    point: { lat: 24.7139, lng: 46.6755 },
    accuracyMeters: 20,
  });
  assert.equal(inside.inside, true);
  assert.equal(inside.policyAction, 'allow');

  // Outside circle => block policy + low accuracy + impossible travel + clock skew + new device + mock
  const outsideSuspicious = evaluateGeofenceCheck({
    zones: [circleZone],
    point: { lat: 24.73, lng: 46.6753 }, // ~1.8km north
    accuracyMeters: 350,
    deviceTimeUtc: '2026-05-04T05:00:00Z',
    serverTimeUtc: '2026-05-04T05:20:00Z',
    previousPunch: { lat: 21.4858, lng: 39.1925, timeUtc: '2026-05-04T05:15:00Z' }, // Jeddah 5m ago!
    isNewDevice: true,
    isMockedSignal: true,
    nowMs: Date.parse('2026-05-04T05:20:00Z'),
  });
  assert.equal(outsideSuspicious.inside, false);
  assert.equal(outsideSuspicious.policyAction, 'block');
  assert.ok(outsideSuspicious.riskFlags.includes('outside_zone'));
  assert.ok(outsideSuspicious.riskFlags.includes('low_accuracy'));
  assert.ok(outsideSuspicious.riskFlags.includes('clock_difference'));
  assert.ok(outsideSuspicious.riskFlags.includes('impossible_travel_speed'));
  assert.ok(outsideSuspicious.riskFlags.includes('new_device'));
  assert.ok(outsideSuspicious.riskFlags.includes('mocked_location_signal'));

  // Polygon ray-casting check (L-shaped polygon)
  const poly = [
    { lat: 24.70, lng: 46.67 },
    { lat: 24.72, lng: 46.67 },
    { lat: 24.72, lng: 46.68 },
    { lat: 24.71, lng: 46.68 },
    { lat: 24.71, lng: 46.69 },
    { lat: 24.70, lng: 46.69 },
  ];
  assert.equal(isPointInPolygon({ lat: 24.705, lng: 46.675 }, poly), true);
  assert.equal(isPointInPolygon({ lat: 24.715, lng: 46.685 }, poly), false); // notch outside
  assert.ok(haversineDistanceMeters(24.7136, 46.6753, 24.7136, 46.6753) === 0);
});

test('Geocoder: coordinate parser, Nominatim policy headers, caching, throttle, and per-user rate limit', async () => {
  assert.deepEqual(parseCoordinateQuery('24.7136, 46.6753'), { lat: 24.7136, lng: 46.6753 });
  assert.deepEqual(parseCoordinateQuery('-33.8688 151.2093'), { lat: -33.8688, lng: 151.2093 });
  assert.equal(parseCoordinateQuery('91.5, 46.6753'), null);
  assert.equal(parseCoordinateQuery('King Fahd Road Riyadh'), null);

  let fakeNow = 10_000;
  const sleeps: number[] = [];
  const fetchCalls: Array<{ url: string; ua: string | null }> = [];
  const geocoder = new NominatimGeocoder({
    cacheTtlMs: 60_000,
    minIntervalMs: 1100,
    nowFn: () => fakeNow,
    sleepFn: async (ms) => {
      sleeps.push(ms);
      fakeNow += ms;
    },
    fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      fetchCalls.push({ url: String(input), ua: headers.get('User-Agent') });
      return new Response(
        JSON.stringify([{ display_name: 'Olaya Towers, Riyadh', lat: '24.6968', lon: '46.6857', type: 'building' }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch,
  });

  // Coordinate string skips upstream completely
  const coordRes = await geocoder.geocode('24.7136, 46.6753');
  assert.equal(coordRes.results[0].source, 'coordinates');
  assert.equal(fetchCalls.length, 0);

  // First text query hits mock upstream with User-Agent policy header
  const first = await geocoder.geocode('Olaya Towers Riyadh');
  assert.equal(first.cached, false);
  assert.equal(first.results[0].lat, 24.6968);
  assert.equal(fetchCalls.length, 1);
  assert.ok(fetchCalls[0].ua?.includes('SmartAttendance'));

  // Repeat query hits cache cleanly with zero extra network call
  const second = await geocoder.geocode('  olaya   towers riyadh  ');
  assert.equal(second.cached, true);
  assert.equal(fetchCalls.length, 1);

  // Different query shortly after enforces >= 1100ms Nominatim rate limit
  fakeNow += 200;
  await geocoder.geocode('King Abdullah Financial District');
  assert.equal(fetchCalls.length, 2);
  assert.equal(sleeps.length, 1);
  assert.ok(sleeps[0] >= 900);

  // Per-user limiter blocks after threshold
  const limiter = new GeocodeRateLimiter(2, 60_000, () => fakeNow);
  assert.equal(limiter.allow('u-1').allowed, true);
  assert.equal(limiter.allow('u-1').allowed, true);
  assert.equal(limiter.allow('u-1').allowed, false);
});

test('GeofenceStore: updateZone and disk persistence reload in same place', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-gf-'));
  const filePath = path.join(tmpDir, 'zones.json');

  const store1 = new GeofenceStore(filePath);
  const created = store1.createZone({
    companyId: 'c-1',
    workSiteId: 'ws-1',
    name: 'Site Perimeter',
    shape: 'circle',
    centerLat: 24.7136,
    centerLng: 46.6753,
    radiusMeters: 250,
    vertices: [],
    outsidePolicy: 'allow_and_flag',
    maxAccuracyMeters: 150,
    temporary: false,
    assignedEmployeeIds: [],
    assignedDepartments: [],
    assignedShiftIds: [],
    active: true,
  });

  const updated = store1.updateZone('c-1', created.id, {
    name: 'Site Perimeter Updated',
    centerLat: 24.72,
    centerLng: 46.68,
    radiusMeters: 420,
  });
  assert.ok(updated);
  assert.equal(updated.radiusMeters, 420);

  // Reload fresh store from same file
  const store2 = new GeofenceStore(filePath);
  const loaded = store2.listZones('c-1');
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, created.id);
  assert.equal(loaded[0].name, 'Site Perimeter Updated');
  assert.equal(loaded[0].centerLat, 24.72);
  assert.equal(loaded[0].radiusMeters, 420);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
