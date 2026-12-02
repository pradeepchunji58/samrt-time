import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MonitoringStore,
  rebuildSnapshotFromEvents,
  type ExpectedEmployeeMeta,
} from '../modules/monitoring.ts';

test('Monitoring: rebuilds state from event log, publishes real-time messages, and purges expired coordinates', () => {
  const store = new MonitoringStore();
  const received: string[] = [];
  const unsub = store.publisher.subscribe('c-1', (msg) => {
    received.push(msg.event);
  });

  const expected: ExpectedEmployeeMeta[] = [
    { employeeId: 'e1', employeeName: 'A', department: 'Ops', workSiteId: 's1', workSiteName: 'HQ', consentAccepted: true },
    { employeeId: 'e2', employeeName: 'B', department: 'Ops', workSiteId: 's1', workSiteName: 'HQ', consentAccepted: true },
    { employeeId: 'e3', employeeName: 'C', department: 'Field', workSiteId: 's2', workSiteName: 'Camp', consentAccepted: true },
    { employeeId: 'e4', employeeName: 'D', department: 'Field', workSiteId: 's2', workSiteName: 'Camp', consentAccepted: true },
  ];

  const baseMs = Date.parse('2026-05-04T06:00:00Z');
  store.appendEvent({
    companyId: 'c-1',
    employeeId: 'e1',
    employeeName: 'A',
    department: 'Ops',
    workSiteId: 's1',
    workSiteName: 'HQ',
    type: 'check_in',
    occurredAtUtc: new Date(baseMs).toISOString(),
    latitude: 24.7136,
    longitude: 46.6753,
    insideZone: true,
  });
  store.appendEvent({
    companyId: 'c-1',
    employeeId: 'e2',
    employeeName: 'B',
    department: 'Ops',
    workSiteId: 's1',
    workSiteName: 'HQ',
    type: 'check_in',
    occurredAtUtc: new Date(baseMs - 40 * 60_000).toISOString(), // 40m old -> stale
    insideZone: false,
  });
  store.appendEvent({
    companyId: 'c-1',
    employeeId: 'e2',
    employeeName: 'B',
    department: 'Ops',
    workSiteId: 's1',
    workSiteName: 'HQ',
    type: 'late',
    occurredAtUtc: new Date(baseMs - 39 * 60_000).toISOString(),
  }, 'alert');
  store.appendEvent({
    companyId: 'c-1',
    employeeId: 'e3',
    employeeName: 'C',
    department: 'Field',
    workSiteId: 's2',
    workSiteName: 'Camp',
    type: 'on_leave',
    occurredAtUtc: new Date(baseMs).toISOString(),
  });
  // e4 has no events -> absent

  unsub();
  assert.deepEqual(received, ['punch', 'punch', 'alert', 'punch']);

  const snap = rebuildSnapshotFromEvents({
    companyId: 'c-1',
    expectedEmployees: expected,
    events: store.events,
    staleThresholdMinutes: 15,
    nowMs: baseMs + 5 * 60_000,
  });

  assert.equal(snap.counts.expected, 4);
  assert.equal(snap.counts.checkedIn, 2);
  assert.equal(snap.counts.outsideZone, 1);
  assert.equal(snap.counts.late, 1);
  assert.equal(snap.counts.stale, 1);
  assert.equal(snap.counts.onLeave, 1);
  assert.equal(snap.counts.absent, 1);

  // Filter by site
  const hqOnly = rebuildSnapshotFromEvents({
    companyId: 'c-1',
    expectedEmployees: expected,
    events: store.events,
    nowMs: baseMs + 5 * 60_000,
    filters: { workSiteId: 's1' },
  });
  assert.equal(hqOnly.counts.expected, 2);

  // Location coordinate purge after retention window
  const purged = store.purgeExpiredLocations('c-1', 7, baseMs + 20 * 86400_000);
  assert.equal(purged, 1);
  assert.equal(store.events[0].latitude, undefined);
});

test('Monitoring load benchmark: rebuilds live snapshot for 5,000 employees rapidly', () => {
  const store = new MonitoringStore();
  const expected: ExpectedEmployeeMeta[] = [];
  const nowMs = Date.parse('2026-05-04T09:00:00Z');

  for (let i = 0; i < 5000; i++) {
    const empId = `emp-${i}`;
    const siteId = i % 5 === 0 ? 'site-remote' : 'site-hq';
    const dept = i % 2 === 0 ? 'Operations' : 'Field Engineering';
    expected.push({
      employeeId: empId,
      employeeName: `Worker ${i}`,
      department: dept,
      workSiteId: siteId,
      workSiteName: siteId,
      consentAccepted: true,
    });
    if (i < 4200) {
      store.appendEvent({
        companyId: 'c-load',
        employeeId: empId,
        employeeName: `Worker ${i}`,
        department: dept,
        workSiteId: siteId,
        workSiteName: siteId,
        type: 'check_in',
        occurredAtUtc: new Date(nowMs - (i % 60) * 60_000).toISOString(),
        latitude: 24.7136 + (i % 100) * 0.0001,
        longitude: 46.6753 + (i % 100) * 0.0001,
        insideZone: i % 20 !== 0,
      });
      store.appendEvent({
        companyId: 'c-load',
        employeeId: empId,
        employeeName: `Worker ${i}`,
        department: dept,
        workSiteId: siteId,
        workSiteName: siteId,
        type: 'heartbeat',
        occurredAtUtc: new Date(nowMs - 2 * 60_000).toISOString(),
        latitude: 24.7136,
        longitude: 46.6753,
        insideZone: i % 20 !== 0,
      }, 'heartbeat');
    }
  }

  const startHr = performance.now();
  const snap = rebuildSnapshotFromEvents({
    companyId: 'c-load',
    expectedEmployees: expected,
    events: store.events,
    staleThresholdMinutes: 15,
    nowMs,
  });
  const elapsedMs = performance.now() - startHr;

  assert.equal(snap.counts.expected, 5000);
  assert.equal(snap.counts.checkedIn, 4200);
  assert.equal(snap.counts.absent, 800);
  assert.equal(snap.counts.outsideZone, 210);
  assert.ok(elapsedMs < 1500, `Expected 5,000-employee snapshot rebuild < 1500ms, took ${elapsedMs.toFixed(1)}ms`);
});
