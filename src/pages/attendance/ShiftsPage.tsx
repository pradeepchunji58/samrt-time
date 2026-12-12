import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Modal } from '../../components/ui/Modal';
import { TextField, SelectField } from '../../components/ui/Input';
import { Table, type Column } from '../../components/ui/Table';
import { translations, type Lang } from '../../i18n/translations';
import type { Company, Principal, PunchChannel, WorkSite } from '../../types/api';
import pagesStyles from '../Pages.module.css';

interface ShiftsPageProps {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
}

export interface ShiftDefinitionDTO {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  type: 'day' | 'night' | 'flexible';
  startLocal: string;
  endLocal: string;
  crossMidnight: boolean;
  graceMinutes: number;
  overtimeAllowed: boolean;
  effectiveFrom: string;
  effectiveTo?: string;
  workSiteId?: string;
  allowedPunchSources?: PunchChannel[];
  active: boolean;
  staffCount?: number;
}

export function ShiftsPage({ lang, user: _user, company: _company, workSites }: ShiftsPageProps) {
  const t = translations[lang];
  const [shifts, setShifts] = useState<ShiftDefinitionDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editShift, setEditShift] = useState<ShiftDefinitionDTO | null>(null);
  const [deleteShiftTarget, setDeleteShiftTarget] = useState<ShiftDefinitionDTO | null>(null);

  const [formCode, setFormCode] = useState('');
  const [formNameEn, setFormNameEn] = useState('');
  const [formNameAr, setFormNameAr] = useState('');
  const [formType, setFormType] = useState<'day' | 'night' | 'flexible'>('day');
  const [formStart, setFormStart] = useState('08:30');
  const [formEnd, setFormEnd] = useState('17:00');
  const [formGrace, setFormGrace] = useState('10');
  const [formOvertime, setFormOvertime] = useState(true);
  const [formSiteId, setFormSiteId] = useState('');
  const [formAllowedSources, setFormAllowedSources] = useState<PunchChannel[]>([]);

  const loadShifts = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getCompanyShifts();
      setShifts(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load shifts');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadShifts();
  }, []);

  async function handleSaveShift(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const payload = {
        code: formCode || formNameEn.slice(0, 6).toUpperCase(),
        nameEn: formNameEn,
        nameAr: formNameAr,
        type: formType,
        startLocal: formStart,
        endLocal: formEnd,
        graceMinutes: Number(formGrace) || 10,
        overtimeAllowed: formOvertime,
        workSiteId: formSiteId || undefined,
        allowedPunchSources: formAllowedSources,
        effectiveFrom: new Date().toISOString().slice(0, 10),
      };
      if (editShift) {
        await api.updateCompanyShift(editShift.id, payload);
        setNotice('Shift updated successfully.');
      } else {
        await api.createCompanyShift(payload);
        setNotice('Shift created successfully.');
      }
      setModalOpen(false);
      setEditShift(null);
      setFormCode('');
      setFormNameEn('');
      setFormNameAr('');
      void loadShifts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save shift');
    }
  }

  async function confirmDeleteShift() {
    if (!deleteShiftTarget) return;
    const target = deleteShiftTarget;
    setDeleteShiftTarget(null);
    setError(null);
    try {
      await api.deleteCompanyShift(target.id);
      setNotice('Shift deleted.');
      void loadShifts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete shift');
    }
  }

  const columns: Column<ShiftDefinitionDTO>[] = [
    {
      key: 'code',
      header: 'Code',
      sortType: 'text',
      filterType: 'text',
      sortValue: (s) => s.code,
      filterValue: (s) => s.code,
      render: (s) => <span style={{ fontWeight: 600 }}>{s.code}</span>,
    },
    {
      key: 'name',
      header: 'Shift Name',
      sortType: 'text',
      filterType: 'select',
      sortValue: (s) => (lang === 'ar' ? s.nameAr : s.nameEn),
      filterValue: (s) => s.type,
      searchValue: (s) => `${s.nameEn} ${s.nameAr} ${s.type}`,
      render: (s) => <div>{lang === 'ar' ? s.nameAr : s.nameEn} <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>({s.type})</span></div>,
    },
    {
      key: 'time',
      header: 'Timing',
      sortType: 'text',
      filterType: 'text',
      sortValue: (s) => s.startLocal,
      filterValue: (s) => `${s.startLocal} - ${s.endLocal}${s.crossMidnight ? ' Overnight' : ''}`,
      render: (s) => <span>{s.startLocal} - {s.endLocal} {s.crossMidnight ? '(Overnight)' : ''}</span>,
    },
    {
      key: 'grace',
      header: 'Grace / OT',
      sortType: 'number',
      filterType: 'text',
      sortValue: (s) => s.graceMinutes,
      filterValue: (s) => `${s.graceMinutes}m ${s.overtimeAllowed ? 'OT Allowed' : 'No OT'}`,
      render: (s) => <span>{s.graceMinutes}m grace · {s.overtimeAllowed ? 'OT Allowed' : 'No OT'}</span>,
    },
    {
      key: 'staff',
      header: 'Assigned Staff',
      numeric: true,
      sortType: 'number',
      filterType: 'text',
      sortValue: (s) => s.staffCount ?? 0,
      filterValue: (s) => String(s.staffCount ?? 0),
      render: (s) => <span>{s.staffCount ?? 0} employees</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      sortable: false,
      filterType: 'none',
      render: (s) => (
        <div style={{ display: 'flex', gap: 6 }}>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setEditShift(s);
              setFormCode(s.code);
              setFormNameEn(s.nameEn);
              setFormNameAr(s.nameAr);
              setFormType(s.type);
              setFormStart(s.startLocal);
              setFormEnd(s.endLocal);
              setFormGrace(String(s.graceMinutes));
              setFormOvertime(s.overtimeAllowed);
              setFormSiteId(s.workSiteId || '');
              setFormAllowedSources(s.allowedPunchSources ? [...s.allowedPunchSources] : []);
              setModalOpen(true);
            }}
          >
            Edit
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setDeleteShiftTarget(s)}>
            Delete
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24, width: '100%' }}>
      <Card
        title="Working Shifts Catalog"
        action={
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="sm" variant="secondary" onClick={() => void loadShifts()}>
              Refresh
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setEditShift(null);
                setFormCode('');
                setFormNameEn('');
                setFormNameAr('');
                setFormAllowedSources([]);
                setModalOpen(true);
              }}
            >
              + Add Shift
            </Button>
          </div>
        }
      >
        {error && <div className={pagesStyles.errorBox} style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={pagesStyles.successBox} style={{ marginBottom: 12 }}>{notice}</div>}

        <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginTop: 0, marginBottom: 16 }}>
          Configure company working shifts, overnight cross-midnight handling, grace minutes, and overtime rules.
        </p>

        <Table
          tableId="company-shifts"
          userId={_user.userId}
          columns={columns}
          rows={shifts}
          rowKey={(s) => s.id}
          loading={loading}
          loadingText={t.loading}
          emptyText={t.emptyState}
        />
      </Card>

      <Modal open={modalOpen} title={editShift ? 'Edit Shift' : 'Add Working Shift'} onClose={() => setModalOpen(false)}>
        <form onSubmit={handleSaveShift} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <TextField
            id="shift-code"
            label="Shift Code"
            value={formCode}
            onChange={(e) => setFormCode(e.target.value)}
            placeholder="e.g. MORNING"
            required
          />
          <TextField
            id="shift-name-en"
            label="Shift Name (English)"
            value={formNameEn}
            onChange={(e) => setFormNameEn(e.target.value)}
            required
          />
          <TextField
            id="shift-name-ar"
            label="Shift Name (Arabic)"
            value={formNameAr}
            onChange={(e) => setFormNameAr(e.target.value)}
          />
          <SelectField
            id="shift-type"
            label="Shift Type"
            value={formType}
            onChange={(e) => setFormType(e.target.value as 'day' | 'night' | 'flexible')}
          >
            <option value="day">Day Shift</option>
            <option value="night">Night Shift (Overnight)</option>
            <option value="flexible">Flexible Shift</option>
          </SelectField>
          <div style={{ display: 'flex', gap: 10 }}>
            <TextField
              id="shift-start"
              label="Start Local (HH:MM)"
              value={formStart}
              onChange={(e) => setFormStart(e.target.value)}
              required
            />
            <TextField
              id="shift-end"
              label="End Local (HH:MM)"
              value={formEnd}
              onChange={(e) => setFormEnd(e.target.value)}
              required
            />
          </div>
          <TextField
            id="shift-grace"
            label="Grace Minutes"
            type="number"
            value={formGrace}
            onChange={(e) => setFormGrace(e.target.value)}
            required
          />
          <SelectField
            id="shift-site"
            label="Work Site Restriction"
            value={formSiteId}
            onChange={(e) => setFormSiteId(e.target.value)}
          >
            <option value="">All sites (Company wide)</option>
            {workSites.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </SelectField>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={formOvertime}
              onChange={(e) => setFormOvertime(e.target.checked)}
            />
            Allow Overtime calculation for this shift
          </label>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6, color: 'var(--color-text-secondary)' }}>
              Allowed Punch Channels (leave all unchecked to inherit site/company default)
            </div>
            <div className={pagesStyles.dayGrid}>
              {(
                [
                  ['web', 'Web Portal'],
                  ['mobile', 'Mobile App'],
                  ['qr', 'Project QR Scan'],
                ] as const
              ).map(([channel, label]) => {
                const checked = formAllowedSources.includes(channel);
                return (
                  <label key={channel} className={pagesStyles.dayChip}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setFormAllowedSources((prev) =>
                          checked ? prev.filter((item) => item !== channel) : [...prev, channel],
                        )
                      }
                    />
                    <span>{label}</span>
                  </label>
                );
              })}
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Save Shift</Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(deleteShiftTarget)}
        title={deleteShiftTarget ? `Delete Shift · ${deleteShiftTarget.nameEn}` : 'Delete Shift'}
        onClose={() => setDeleteShiftTarget(null)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ margin: 0, fontSize: 13 }}>
            {deleteShiftTarget
              ? `Delete shift "${deleteShiftTarget.nameEn}" (${deleteShiftTarget.code})?`
              : ''}
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button type="button" variant="secondary" onClick={() => setDeleteShiftTarget(null)}>
              {t.cancel}
            </Button>
            <Button type="button" variant="danger" onClick={() => void confirmDeleteShift()}>
              Delete
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
