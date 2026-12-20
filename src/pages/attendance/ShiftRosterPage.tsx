import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmModal } from '../../components/ui/ConfirmModal';
import { SelectField, TextField } from '../../components/ui/Input';
import { translations, type Lang } from '../../i18n/translations';
import type { Company, EmployeeDTO, Principal, WorkSite } from '../../types/api';
import pagesStyles from '../Pages.module.css';

interface ShiftRosterPageProps {
  lang: Lang;
  user: Principal;
  company?: Company;
  employees: EmployeeDTO[];
  workSites: WorkSite[];
}

export function ShiftRosterPage({ lang, user: _user, company: _company, employees, workSites }: ShiftRosterPageProps) {
  const t = translations[lang];
  const [selectedMonth, setSelectedMonth] = useState(() => new Date().toISOString().slice(0, 7)); // YYYY-MM
  const [selectedSiteId, setSelectedSiteId] = useState('');
  const [rosterData, setRosterData] = useState<Record<string, Record<string, string>>>({}); // employeeId -> date -> shiftCode/Off
  const [shiftsCatalog, setShiftsCatalog] = useState<Array<{ id: string; code: string; nameEn: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmPublishOpen, setConfirmPublishOpen] = useState(false);

  const loadRoster = async () => {
    setLoading(true);
    setError(null);
    try {
      const [rosterRes, shiftsRes] = await Promise.all([
        api.getShiftRoster(selectedMonth),
        api.getCompanyShifts(),
      ]);
      setRosterData(rosterRes.assignments || {});
      setShiftsCatalog(shiftsRes.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load shift roster');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRoster();
  }, [selectedMonth]);

  const daysInMonth = (() => {
    const [y, m] = selectedMonth.split('-').map(Number);
    const count = new Date(y, m, 0).getDate();
    const arr: string[] = [];
    for (let d = 1; d <= count; d++) {
      const dayStr = String(d).padStart(2, '0');
      arr.push(`${selectedMonth}-${dayStr}`);
    }
    return arr;
  })();

  const filteredEmployees = employees.filter((e) => {
    if (selectedSiteId && e.workSiteId !== selectedSiteId) return false;
    return true;
  });

  async function handleAssignShift(employeeId: string, dateStr: string, shiftCode: string) {
    setError(null);
    try {
      await api.saveShiftRosterAssignment({
        employeeId,
        workDateLocal: dateStr,
        shiftCode,
      });
      setRosterData((prev) => ({
        ...prev,
        [employeeId]: {
          ...(prev[employeeId] || {}),
          [dateStr]: shiftCode,
        },
      }));
      setNotice('Roster updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update roster');
    }
  }

  async function confirmPublishRoster() {
    setConfirmPublishOpen(false);
    setError(null);
    try {
      await api.publishShiftRoster(selectedMonth);
      setNotice('Shift roster published and notifications sent successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish roster');
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24, width: '100%' }}>
      <Card
        title="Shift Roster Scheduler"
        action={
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="sm" variant="secondary" onClick={() => void loadRoster()}>
              Refresh
            </Button>
            <Button size="sm" onClick={() => setConfirmPublishOpen(true)}>
              Publish & Notify Roster
            </Button>
          </div>
        }
      >
        {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={pagesStyles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

        <div className={pagesStyles.toolbar} style={{ marginBottom: 16 }}>
          <div className={pagesStyles.toolbarGroup}>
            <TextField
              id="roster-month"
              label="Month"
              type="month"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
            />
            <SelectField
              id="roster-site"
              label="Work Site"
              value={selectedSiteId}
              onChange={(e) => setSelectedSiteId(e.target.value)}
            >
              <option value="">{t.filterAll}</option>
              {workSites.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </SelectField>
          </div>
        </div>

        {loading ? (
          <div style={{ padding: 24, textAlign: 'center', color: 'var(--color-text-muted)' }}>{t.loading}</div>
        ) : (
          <div style={{ overflowX: 'auto', width: '100%', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-card)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ background: 'var(--surface-2)', borderBottom: '1px solid var(--border-subtle)' }}>
                  <th style={{ padding: '10px 12px', textAlign: 'start', minWidth: 160, position: 'sticky', insetInlineStart: 0, background: 'var(--surface-2)', zIndex: 2 }}>Employee</th>
                  {daysInMonth.map((d) => (
                    <th key={d} style={{ padding: '8px 4px', textAlign: 'center', minWidth: 48, fontVariantNumeric: 'tabular-nums' }}>
                      {d.slice(8)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredEmployees.length === 0 ? (
                  <tr>
                    <td colSpan={daysInMonth.length + 1} style={{ padding: 28, textAlign: 'center', color: 'var(--ink-muted)' }}>
                      {t.emptyState}
                    </td>
                  </tr>
                ) : (
                  filteredEmployees.map((emp) => (
                    <tr key={emp.id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <td style={{ padding: '8px 12px', fontWeight: 600, position: 'sticky', insetInlineStart: 0, background: 'var(--surface)', zIndex: 1 }}>
                        <div>{emp.fullName}</div>
                        <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{emp.employeeCode || emp.department}</div>
                      </td>
                      {daysInMonth.map((dateStr) => {
                        const currentVal = rosterData[emp.id]?.[dateStr] || 'MORNING';
                        return (
                          <td key={dateStr} style={{ padding: '4px', textAlign: 'center' }}>
                            <select
                              aria-label={`Shift for ${emp.fullName} on ${dateStr}`}
                              value={currentVal}
                              onChange={(e) => void handleAssignShift(emp.id, dateStr, e.target.value)}
                              style={{
                                fontSize: 11,
                                fontWeight: currentVal === 'OFF' ? 500 : 600,
                                padding: '4px 6px',
                                borderRadius: 9999,
                                border: '1px solid var(--border-subtle)',
                                background: currentVal === 'OFF' ? 'var(--surface-2)' : 'var(--olive-bg)',
                                color: currentVal === 'OFF' ? 'var(--ink-muted)' : 'var(--olive-ink)',
                                cursor: 'pointer',
                              }}
                            >
                              <option value="OFF">OFF</option>
                              {shiftsCatalog.map((s) => (
                                <option key={s.id} value={s.code}>
                                  {s.code}
                                </option>
                              ))}
                            </select>
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <ConfirmModal
        open={confirmPublishOpen}
        title="Publish Shift Roster"
        consequence={`Publish and notify employees of this month’s shift roster (${selectedMonth})?`}
        confirmLabel="Publish & Notify"
        cancelLabel={t.cancel}
        onCancel={() => setConfirmPublishOpen(false)}
        onConfirm={() => void confirmPublishRoster()}
      />
    </div>
  );
}
