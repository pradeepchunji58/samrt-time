import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { StatusText } from '../components/ui/StatusText';
import { Table, type Column } from '../components/ui/Table';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type {
  EmployeeDTO,
  HolidayEntryDTO,
  Principal,
  RamadanScheduleDTO,
  ResolvedDayScheduleDTO,
  SchedulingPolicyDTO,
  ShiftDefinitionDTO,
  ShiftSwapRequestDTO,
  ShiftType,
  WorkSite,
} from '../types/api';
import pagesStyles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  employees: EmployeeDTO[];
  workSites: WorkSite[];
  initialTab?: 'roster' | 'shifts' | 'calendars' | 'swaps';
  mode?: 'time-policy' | 'public-holidays';
}

export function SchedulingPage({ lang, user, employees, workSites, initialTab, mode = 'time-policy' }: Props) {
  const t = translations[lang];
  const [tab, setTab] = useState<'roster' | 'shifts' | 'calendars' | 'swaps'>(
    initialTab || (mode === 'public-holidays' ? 'calendars' : 'roster'),
  );
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [dates, setDates] = useState<string[]>([]);
  const [shifts, setShifts] = useState<ShiftDefinitionDTO[]>([]);
  const [roster, setRoster] = useState<
    Array<{ employeeId: string; employeeCode?: string; fullName: string; department: string; days: ResolvedDayScheduleDTO[] }>
  >([]);
  const [policy, setPolicy] = useState<SchedulingPolicyDTO | null>(null);
  const [holidays, setHolidays] = useState<HolidayEntryDTO[]>([]);
  const [ramadanList, setRamadanList] = useState<RamadanScheduleDTO[]>([]);
  const [swaps, setSwaps] = useState<ShiftSwapRequestDTO[]>([]);
  const [warnings, setWarnings] = useState<Array<{ employeeId: string; type: string; message: string }>>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Drag & drop state
  const [dragShiftId, setDragShiftId] = useState<string | null>(null);

  // Bulk assign form
  const [assignShiftId, setAssignShiftId] = useState('');
  const [assignDept, setAssignDept] = useState('');
  const [assignFrom, setAssignFrom] = useState(new Date().toISOString().slice(0, 10));

  // New shift form
  const [shiftName, setShiftName] = useState('');
  const [shiftType, setShiftType] = useState<ShiftType>('fixed');
  const [startLocal, setStartLocal] = useState('08:30');
  const [endLocal, setEndLocal] = useState('17:00');
  const [requiredMinutes, setRequiredMinutes] = useState('480');
  const [breakMinutes, setBreakMinutes] = useState('30');
  const [rotOn, setRotOn] = useState('14');
  const [rotOff, setRotOff] = useState('7');

  // Policy editable fields
  const [polDaily, setPolDaily] = useState('8');
  const [polWeekly, setPolWeekly] = useState('48');
  const [polRamDaily, setPolRamDaily] = useState('6');
  const [polRamWeekly, setPolRamWeekly] = useState('36');
  const [polOtMult, setPolOtMult] = useState('1.5');

  // Holiday & Ramadan forms
  const [holDate, setHolDate] = useState('2026-09-23');
  const [holName, setHolName] = useState('Saudi National Day');
  const [holSiteId, setHolSiteId] = useState('all');
  const [ramName, setRamName] = useState('Ramadan Reduced Hours');
  const [ramStart, setRamStart] = useState('2026-02-18');
  const [ramEnd, setRamEnd] = useState('2026-03-19');
  const [ramElig, setRamElig] = useState<'all' | 'selected'>('all');

  // Swap form
  const [swapTargetUser, setSwapTargetUser] = useState(employees[0]?.userId || '');
  const [swapDate, setSwapDate] = useState(new Date().toISOString().slice(0, 10));
  const [swapTargetShiftId, setSwapTargetShiftId] = useState('');
  const [swapReason, setSwapReason] = useState('');

  const canWrite = user.permissions.includes('*') || user.permissions.includes('scheduling:write');

  const loadAll = useCallback(async () => {
    try {
      const [rosterRes, polRes, holRes, ramRes, swRes] = await Promise.all([
        api.roster(startDate, 7),
        api.schedulingPolicy(),
        api.holidays(),
        api.ramadanSchedules(),
        api.shiftSwaps(),
      ]);
      setDates(rosterRes.dates);
      setShifts(rosterRes.shifts);
      setRoster(rosterRes.roster);
      if (!assignShiftId && rosterRes.shifts[0]) setAssignShiftId(rosterRes.shifts[0].id);
      if (!swapTargetShiftId && rosterRes.shifts[0]) setSwapTargetShiftId(rosterRes.shifts[0].id);
      setPolicy(polRes.active);
      setPolDaily(String(polRes.active.dailyHours));
      setPolWeekly(String(polRes.active.weeklyHours));
      setPolRamDaily(String(polRes.active.ramadanDailyHours));
      setPolRamWeekly(String(polRes.active.ramadanWeeklyHours));
      setPolOtMult(String(polRes.active.overtimeMultiplier));
      setHolidays(holRes.items);
      setRamadanList(ramRes.items);
      setSwaps(swRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load scheduling data');
    }
  }, [startDate, assignShiftId, swapTargetShiftId]);

  useEffect(() => {
    if (initialTab) {
      setTab(initialTab);
    } else if (mode === 'public-holidays') {
      setTab('calendars');
    }
  }, [initialTab, mode]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleDropAssign(employeeId: string, dateStr: string) {
    if (!dragShiftId || !canWrite) return;
    setError(null);
    try {
      const res = await api.assignShift({
        employeeId,
        shiftId: dragShiftId,
        effectiveFrom: dateStr,
        effectiveTo: dateStr,
        published: false,
      });
      setWarnings(res.warnings);
      setDragShiftId(null);
      setNotice(`Assigned shift to ${dateStr} (draft). Click Publish & Notify to notify team.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to assign shift');
    }
  }

  async function handleBulkAssign(e: FormEvent) {
    e.preventDefault();
    if (!assignShiftId) return;
    setError(null);
    try {
      const targetIds = assignDept
        ? employees.filter((emp) => emp.department === assignDept).map((emp) => emp.userId)
        : employees.map((emp) => emp.userId);
      const res = await api.assignShift({
        employeeIds: targetIds,
        department: assignDept || undefined,
        shiftId: assignShiftId,
        effectiveFrom: assignFrom,
        published: false,
      });
      setWarnings(res.warnings);
      setNotice(`Assigned ${res.assignments.length} employee schedule(s) starting ${assignFrom}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk schedule assignment failed');
    }
  }

  async function handlePublish() {
    setError(null);
    try {
      const res = await api.publishRoster();
      setNotice(`Published ${res.publishedCount} schedule assignment(s) and sent team notifications.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish roster');
    }
  }

  async function handleCreateShift(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await api.createShift({
        name: shiftName,
        type: shiftType,
        startLocal,
        endLocal,
        requiredMinutes: Number(requiredMinutes) || 480,
        breakMinutes: Number(breakMinutes) || 30,
        lateGraceMinutes: 10,
        earlyLeaveGraceMinutes: 10,
        halfDayThresholdMinutes: 240,
        overtimeEnabled: true,
        overtimeMultiplier: Number(polOtMult) || 1.5,
        rotationOnDays: shiftType === 'remote_rotation' ? Number(rotOn) || 14 : undefined,
        rotationOffDays: shiftType === 'remote_rotation' ? Number(rotOff) || 7 : undefined,
        rotationAnchorDate: startDate,
      });
      setShiftName('');
      setNotice(res.warnings.length ? `Shift created with warning: ${res.warnings.join('; ')}` : 'Shift created.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create shift');
    }
  }

  async function handleSavePolicy(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.updateSchedulingPolicy({
        effectiveFrom: new Date().toISOString().slice(0, 10),
        dailyHours: Number(polDaily),
        weeklyHours: Number(polWeekly),
        ramadanDailyHours: Number(polRamDaily),
        ramadanWeeklyHours: Number(polRamWeekly),
        overtimeMultiplier: Number(polOtMult),
      });
      setNotice('Effective-dated scheduling policy saved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save scheduling policy');
    }
  }

  const swapColumns: Column<ShiftSwapRequestDTO>[] = [
    {
      key: 'date',
      header: 'Date',
      numeric: true,
      sortType: 'date',
      sortValue: (s) => s.date,
      filterType: 'date',
      filterValue: (s) => s.date,
      render: (s) => <span className={pagesStyles.monoCell}>{s.date}</span>,
    },
    {
      key: 'req',
      header: 'Requester',
      filterType: 'text',
      render: (s) => employees.find((e) => e.userId === s.requesterUserId)?.fullName || s.requesterUserId,
    },
    {
      key: 'tgt',
      header: 'Partner',
      filterType: 'text',
      render: (s) => employees.find((e) => e.userId === s.targetUserId)?.fullName || s.targetUserId,
    },
    { key: 'reason', header: 'Reason', filterType: 'text', render: (s) => s.reason },
    {
      key: 'st',
      header: 'Status',
      filterType: 'select',
      filterValue: (s) => s.status,
      render: (s) => <StatusText tone={s.status === 'Approved' ? 'success' : s.status === 'Rejected' ? 'danger' : 'warning'} label={s.status} />,
    },
    {
      key: 'act',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (s) =>
        canWrite && s.status === 'Pending' ? (
          <div className={pagesStyles.actionRow}>
            <Button size="sm" onClick={async () => { await api.reviewShiftSwap(s.id, true); await loadAll(); }}>
              Approve
            </Button>
            <Button size="sm" variant="danger" onClick={async () => { await api.reviewShiftSwap(s.id, false); await loadAll(); }}>
              Reject
            </Button>
          </div>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title={mode === 'public-holidays' ? (lang === 'ar' ? 'العطلات الرسمية وتقويم رمضان' : 'Public Holidays & Ramadan Calendar') : t.schedulingTitle}
        action={
          <div className={pagesStyles.actionRow}>
            <Tabs
              value={tab}
              onChange={(v) => setTab(v)}
              options={[
                { value: 'roster', label: 'Roster Calendar' },
                { value: 'shifts', label: 'Shifts & Policy' },
                { value: 'calendars', label: 'Holidays & Ramadan' },
                { value: 'swaps', label: `Swaps (${swaps.length})` },
              ]}
            />
            {canWrite && (
              <Button size="sm" onClick={() => void handlePublish()}>
                Publish & Notify
              </Button>
            )}
          </div>
        }
      >
        {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={pagesStyles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}
        {warnings.length > 0 && (
          <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>
            <strong>Schedule Conflict Warnings:</strong>
            {warnings.map((w, i) => (
              <div key={i}>
                {w.type}: {w.message}
              </div>
            ))}
          </div>
        )}

        {tab === 'roster' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {canWrite && (
              <>
                <div className={pagesStyles.dbStatusRow}>
                  <div>
                    <strong>Drag a shift onto any day cell</strong>
                    <div className={pagesStyles.moduleMeta}>Drag & drop reassigns that day directly</div>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {shifts.map((s) => (
                      <div
                        key={s.id}
                        draggable
                        onDragStart={() => setDragShiftId(s.id)}
                        style={{
                          padding: '6px 10px',
                          border: '1px solid var(--color-primary)',
                          borderRadius: 6,
                          fontSize: 12,
                          fontWeight: 600,
                          cursor: 'grab',
                          backgroundColor: 'var(--color-surface)',
                        }}
                      >
                        {s.name}
                      </div>
                    ))}
                  </div>
                </div>

                <form className={pagesStyles.toolbar} onSubmit={handleBulkAssign}>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className={pagesStyles.searchInput}
                    style={{ maxWidth: 160 }}
                  />
                  <select
                    value={assignShiftId}
                    onChange={(e) => setAssignShiftId(e.target.value)}
                    className={pagesStyles.searchInput}
                    style={{ maxWidth: 220 }}
                  >
                    {shifts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={assignDept}
                    onChange={(e) => setAssignDept(e.target.value)}
                    className={pagesStyles.searchInput}
                    style={{ maxWidth: 180 }}
                  >
                    <option value="">All Visible Team</option>
                    {Array.from(new Set(employees.map((e) => e.department))).map((d) => (
                      <option key={d} value={d}>
                        Dept: {d}
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    value={assignFrom}
                    onChange={(e) => setAssignFrom(e.target.value)}
                    className={pagesStyles.searchInput}
                    style={{ maxWidth: 160 }}
                  />
                  <Button type="submit" size="sm" variant="secondary">
                    Bulk Assign
                  </Button>
                </form>
              </>
            )}

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'start', padding: 8, borderBottom: '1px solid var(--color-border-strong)' }}>Employee</th>
                    {dates.map((d) => (
                      <th key={d} style={{ textAlign: 'start', padding: 8, borderBottom: '1px solid var(--color-border-strong)', fontFamily: 'var(--font-mono)' }}>
                        {d}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {roster.map((row) => (
                    <tr key={row.employeeId}>
                      <td style={{ padding: 8, borderBottom: '1px solid var(--color-border)', fontWeight: 600 }}>
                        <div>{row.fullName}</div>
                        <div className={pagesStyles.moduleMeta}>{row.department}</div>
                      </td>
                      {row.days.map((day) => (
                        <td
                          key={day.date}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={() => void handleDropAssign(row.employeeId, day.date)}
                          style={{
                            padding: 8,
                            borderBottom: '1px solid var(--color-border)',
                            backgroundColor:
                              day.status === 'Holiday' || day.status === 'WeeklyOff' || day.status === 'RemoteOff'
                                ? 'var(--color-surface-subtle)'
                                : 'var(--color-surface)',
                          }}
                        >
                          <div style={{ fontWeight: 600 }}>
                            {day.status === 'Working'
                              ? `${day.effectiveStartLocal}–${day.effectiveEndLocal}`
                              : day.holidayName || day.status}
                          </div>
                          <div className={pagesStyles.moduleMeta}>
                            {day.isRamadan ? 'Ramadan 6h · ' : ''}
                            {day.isNightCrossMidnight ? 'Night (+1d) · ' : ''}
                            {day.published ? 'Published' : 'Draft'}
                          </div>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'shifts' && (
          <div className={pagesStyles.twoCol}>
            <form className={pagesStyles.modalForm} onSubmit={handleCreateShift}>
              <div className={pagesStyles.sectionHeading}>Create Shift Definition (6 Types)</div>
              <TextField id="sh-name" label="Shift Name" value={shiftName} onChange={(e) => setShiftName(e.target.value)} required />
              <SelectField id="sh-type" label="Shift Type" value={shiftType} onChange={(e) => setShiftType(e.target.value as ShiftType)}>
                <option value="fixed">Fixed</option>
                <option value="flexible">Flexible (Required Hours)</option>
                <option value="rotating">Rotating</option>
                <option value="split">Split</option>
                <option value="night_cross_midnight">Night (Crosses Midnight)</option>
                <option value="remote_rotation">Remote Rotation (N On / M Off)</option>
              </SelectField>
              <div className={pagesStyles.twoCol}>
                <TextField id="sh-start" type="time" label="Start Local" value={startLocal} onChange={(e) => setStartLocal(e.target.value)} />
                <TextField id="sh-end" type="time" label="End Local" value={endLocal} onChange={(e) => setEndLocal(e.target.value)} />
              </div>
              <div className={pagesStyles.twoCol}>
                <TextField id="sh-req" type="number" label="Required Minutes" value={requiredMinutes} onChange={(e) => setRequiredMinutes(e.target.value)} />
                <TextField id="sh-brk" type="number" label="Break Minutes (>=30m after 5h)" value={breakMinutes} onChange={(e) => setBreakMinutes(e.target.value)} />
              </div>
              {shiftType === 'remote_rotation' && (
                <div className={pagesStyles.twoCol}>
                  <TextField id="sh-ron" type="number" label="Days On" value={rotOn} onChange={(e) => setRotOn(e.target.value)} />
                  <TextField id="sh-roff" type="number" label="Days Off" value={rotOff} onChange={(e) => setRotOff(e.target.value)} />
                </div>
              )}
              <Button type="submit" disabled={!canWrite}>
                Add Shift
              </Button>
            </form>

            <form className={pagesStyles.modalForm} onSubmit={handleSavePolicy}>
              <div className={pagesStyles.sectionHeading}>
                Policy Defaults (Effective {policy?.effectiveFrom})
              </div>
              <div className={pagesStyles.twoCol}>
                <TextField id="pol-dh" type="number" label="Daily Hours" value={polDaily} onChange={(e) => setPolDaily(e.target.value)} />
                <TextField id="pol-wh" type="number" label="Weekly Hours" value={polWeekly} onChange={(e) => setPolWeekly(e.target.value)} />
              </div>
              <div className={pagesStyles.twoCol}>
                <TextField id="pol-rdh" type="number" label="Ramadan Daily Hours" value={polRamDaily} onChange={(e) => setPolRamDaily(e.target.value)} />
                <TextField id="pol-rwh" type="number" label="Ramadan Weekly Hours" value={polRamWeekly} onChange={(e) => setPolRamWeekly(e.target.value)} />
              </div>
              <TextField id="pol-ot" type="number" step="0.1" label="Overtime Multiplier" value={polOtMult} onChange={(e) => setPolOtMult(e.target.value)} />
              <Button type="submit" disabled={!canWrite}>
                Save Effective-Dated Policy
              </Button>
            </form>
          </div>
        )}

        {tab === 'calendars' && (
          <div className={pagesStyles.twoCol}>
            <div className={pagesStyles.modalForm}>
              <div className={pagesStyles.sectionHeading}>Site Holiday Calendar</div>
              <div className={pagesStyles.twoCol}>
                <TextField id="hol-date" type="date" label="Date" value={holDate} onChange={(e) => setHolDate(e.target.value)} />
                <TextField id="hol-name" label="Holiday Name" value={holName} onChange={(e) => setHolName(e.target.value)} />
              </div>
              <SelectField id="hol-site" label="Site Scope" value={holSiteId} onChange={(e) => setHolSiteId(e.target.value)}>
                <option value="all">All Sites</option>
                {workSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </SelectField>
              <Button
                disabled={!canWrite}
                onClick={async () => {
                  await api.addHoliday({ siteId: holSiteId, date: holDate, name: holName, paid: true });
                  await loadAll();
                }}
              >
                Add Holiday
              </Button>
              {holidays.map((h) => (
                <div key={h.id} className={pagesStyles.dbStatusRow}>
                  <span>{h.name}</span>
                  <span className={pagesStyles.monoCell}>
                    {h.date} · {h.siteId === 'all' ? 'All Sites' : workSites.find((w) => w.id === h.siteId)?.name}
                  </span>
                </div>
              ))}
            </div>

            <div className={pagesStyles.modalForm}>
              <div className={pagesStyles.sectionHeading}>Ramadan Schedule Rules (6h/day, 36h/wk)</div>
              <TextField id="ram-name" label="Schedule Label" value={ramName} onChange={(e) => setRamName(e.target.value)} />
              <div className={pagesStyles.twoCol}>
                <TextField id="ram-s" type="date" label="Start Date" value={ramStart} onChange={(e) => setRamStart(e.target.value)} />
                <TextField id="ram-e" type="date" label="End Date" value={ramEnd} onChange={(e) => setRamEnd(e.target.value)} />
              </div>
              <SelectField id="ram-el" label="Eligibility" value={ramElig} onChange={(e) => setRamElig(e.target.value === 'selected' ? 'selected' : 'all')}>
                <option value="all">All Company Employees</option>
                <option value="selected">Selected Eligible Employees</option>
              </SelectField>
              <Button
                disabled={!canWrite}
                onClick={async () => {
                  await api.addRamadanSchedule({
                    name: ramName,
                    startDate: ramStart,
                    endDate: ramEnd,
                    dailyMinutes: 360,
                    weeklyMinutes: 2160,
                    eligibility: ramElig,
                    eligibleEmployeeIds: ramElig === 'selected' ? employees.slice(0, 2).map((e) => e.userId) : [],
                  });
                  await loadAll();
                }}
              >
                Save Ramadan Range
              </Button>
              {ramadanList.map((r) => (
                <div key={r.id} className={pagesStyles.dbStatusRow}>
                  <span>{r.name} ({r.eligibility})</span>
                  <span className={pagesStyles.monoCell}>
                    {r.startDate} to {r.endDate}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'swaps' && (
          <div className={pagesStyles.modalForm}>
            <div className={pagesStyles.twoCol}>
              <SelectField id="sw-tgt" label="Swap Partner" value={swapTargetUser} onChange={(e) => setSwapTargetUser(e.target.value)}>
                {employees.map((e) => (
                  <option key={e.userId} value={e.userId}>
                    {e.fullName}
                  </option>
                ))}
              </SelectField>
              <TextField id="sw-date" type="date" label="Date" value={swapDate} onChange={(e) => setSwapDate(e.target.value)} />
            </div>
            <div className={pagesStyles.twoCol}>
              <SelectField id="sw-sh" label="Target Shift" value={swapTargetShiftId} onChange={(e) => setSwapTargetShiftId(e.target.value)}>
                {shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </SelectField>
              <TextField id="sw-rsn" label="Reason" value={swapReason} onChange={(e) => setSwapReason(e.target.value)} />
            </div>
            <div className={pagesStyles.actionRow}>
              <Button
                size="sm"
                onClick={async () => {
                  if (!swapTargetUser || !swapTargetShiftId) return;
                  await api.createShiftSwap({
                    targetUserId: swapTargetUser,
                    date: swapDate,
                    requesterShiftId: shifts[0]?.id || swapTargetShiftId,
                    targetShiftId: swapTargetShiftId,
                    reason: swapReason || 'Requested swap',
                  });
                  setSwapReason('');
                  await loadAll();
                }}
              >
                Request Shift Swap
              </Button>
            </div>
            <Table
              tableId="scheduling-swaps"
              userId={user.userId}
              columns={swapColumns}
              rows={swaps}
              rowKey={(s) => s.id}
              emptyText="No shift swap requests."
            />
          </div>
        )}
      </Card>
    </div>
  );
}
