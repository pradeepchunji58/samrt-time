import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { Table, type Column } from '../components/ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type { Principal, WorkSite } from '../types/api';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  workSites: WorkSite[];
  loading: boolean;
  onRefresh: () => void;
}

export function WorkSitesPage({ lang, user, workSites, loading, onRefresh }: Props) {
  const t = translations[lang];
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [siteType, setSiteType] = useState<'office' | 'remote_area'>('remote_area');
  const [timezone, setTimezone] = useState('Asia/Riyadh');
  const [latitude, setLatitude] = useState('24.7136');
  const [longitude, setLongitude] = useState('46.6753');
  const [radiusMeters, setRadiusMeters] = useState('400');
  const [shiftStartLocal, setShiftStartLocal] = useState('08:00');
  const [shiftEndLocal, setShiftEndLocal] = useState('16:30');
  const [error, setError] = useState<string | null>(null);

  const canWrite = user.permissions.includes('*') || user.permissions.includes('worksites:write');

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.createWorkSite({
        name,
        siteType,
        timezone,
        latitude: Number(latitude),
        longitude: Number(longitude),
        radiusMeters: Number(radiusMeters),
        verificationMode: siteType === 'remote_area' ? 'remote_reason' : 'geofence',
        shiftStartLocal,
        shiftEndLocal,
      });
      setModalOpen(false);
      setName('');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create work site');
    }
  }

  const columns: Column<WorkSite>[] = [
    { key: 'name', header: t.siteName, render: (w) => w.name },
    {
      key: 'type',
      header: t.siteType,
      render: (w) => (w.siteType === 'remote_area' ? t.remoteNoBiometric : t.officeGeofence),
    },
    { key: 'tz', header: t.timezone, render: (w) => <span className={styles.monoCell}>{w.timezone}</span> },
    {
      key: 'shift',
      header: t.shiftStart,
      numeric: true,
      render: (w) => `${w.shiftStartLocal} – ${w.shiftEndLocal}`,
    },
    {
      key: 'radius',
      header: t.radiusMeters,
      numeric: true,
      render: (w) => `${w.radiusMeters} m`,
    },
  ];

  return (
    <>
      <Card
        title={t.workSites}
        action={canWrite ? <Button onClick={() => setModalOpen(true)}>{t.addWorkSite}</Button> : undefined}
      >
        <Table
          columns={columns}
          rows={workSites}
          rowKey={(w) => w.id}
          emptyText={t.emptyState}
          loading={loading}
          loadingText={t.loading}
        />
      </Card>

      <Modal open={modalOpen} title={t.addWorkSite} onClose={() => setModalOpen(false)}>
        <form className={styles.modalForm} onSubmit={handleCreate}>
          {error && <div className={styles.errorBox}>{error}</div>}
          <TextField id="ws-name" label={t.siteName} value={name} onChange={(e) => setName(e.target.value)} required />
          <div className={styles.twoCol}>
            <SelectField
              id="ws-type"
              label={t.siteType}
              value={siteType}
              onChange={(e) => setSiteType(e.target.value as 'office' | 'remote_area')}
            >
              <option value="office">{t.officeGeofence}</option>
              <option value="remote_area">{t.remoteNoBiometric}</option>
            </SelectField>
            <SelectField id="ws-tz" label={t.timezone} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              <option value="Asia/Riyadh">Asia/Riyadh</option>
              <option value="Asia/Dubai">Asia/Dubai</option>
              <option value="Asia/Kuwait">Asia/Kuwait</option>
              <option value="Africa/Cairo">Africa/Cairo</option>
              <option value="Europe/London">Europe/London</option>
              <option value="UTC">UTC</option>
            </SelectField>
          </div>
          <div className={styles.twoCol}>
            <TextField id="ws-lat" label={t.latitude} value={latitude} onChange={(e) => setLatitude(e.target.value)} required />
            <TextField id="ws-lng" label={t.longitude} value={longitude} onChange={(e) => setLongitude(e.target.value)} required />
          </div>
          <div className={styles.twoCol}>
            <TextField id="ws-rad" type="number" label={t.radiusMeters} value={radiusMeters} onChange={(e) => setRadiusMeters(e.target.value)} required />
            <TextField id="ws-start" label={t.shiftStart} value={shiftStartLocal} onChange={(e) => setShiftStartLocal(e.target.value)} required />
          </div>
          <TextField id="ws-end" label={t.shiftEnd} value={shiftEndLocal} onChange={(e) => setShiftEndLocal(e.target.value)} required />
          <div className={styles.actionRow}>
            <Button type="submit">{t.save}</Button>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              {t.cancel}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
