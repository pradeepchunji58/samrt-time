import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { Button } from './ui/Button';
import { TextField } from './ui/Input';
import { Modal } from './ui/Modal';
import { StatusText } from './ui/StatusText';
import { Table, type Column } from './ui/Table';
import { translations, type Lang } from '../i18n/translations';
import type { SessionDeviceDTO } from '../types/api';
import { formatUtcTimestamp } from '../utils/format';
import styles from '../pages/Pages.module.css';

interface Props {
  lang: Lang;
  open: boolean;
  onClose: () => void;
}

export function SessionDevicesModal({ lang, open, onClose }: Props) {
  const t = translations[lang];
  const [devices, setDevices] = useState<SessionDeviceDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadDevices() {
    setLoading(true);
    try {
      const res = await api.sessions();
      setDevices(res.items);
    } catch {
      setDevices([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) {
      setNotice(null);
      setError(null);
      void loadDevices();
    }
  }, [open]);

  async function handleRevoke(id: string) {
    await api.revokeSession(id);
    await loadDevices();
  }

  async function handleRevokeOthers() {
    const res = await api.revokeOtherSessions();
    setNotice(`Revoked ${res.revokedCount} other session(s).`);
    await loadDevices();
  }

  async function handleChangePwd(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setNotice('Password updated cleanly.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password change failed');
    }
  }

  const columns: Column<SessionDeviceDTO>[] = [
    {
      key: 'device',
      header: 'Device',
      sortValue: (d) => d.deviceLabel,
      filterType: 'text',
      filterValue: (d) => `${d.deviceLabel} ${d.ipAddress}`,
      searchValue: (d) => `${d.deviceLabel} ${d.ipAddress}`,
      render: (d) => (
        <div>
          <div>{d.deviceLabel}</div>
          <div className={styles.moduleMeta}>{d.ipAddress}</div>
        </div>
      ),
    },
    {
      key: 'last',
      header: 'Last Active (UTC)',
      numeric: true,
      sortType: 'date',
      sortValue: (d) => d.lastSeenAtUtc,
      filterType: 'date',
      filterValue: (d) => d.lastSeenAtUtc,
      searchValue: (d) => formatUtcTimestamp(d.lastSeenAtUtc),
      render: (d) => <span className={styles.monoCell}>{formatUtcTimestamp(d.lastSeenAtUtc)}</span>,
    },
    {
      key: 'state',
      header: t.status,
      filterType: 'select',
      filterValue: (d) => (d.revoked ? 'Revoked' : d.current ? 'This device' : 'Active'),
      render: (d) => (
        <StatusText
          tone={d.revoked ? 'danger' : d.current ? 'success' : 'neutral'}
          label={d.revoked ? 'Revoked' : d.current ? 'This device' : 'Active'}
        />
      ),
    },
    {
      key: 'act',
      header: t.actions,
      sortable: false,
      filterType: 'none',
      render: (d) =>
        !d.revoked ? (
          <Button size="sm" variant="danger" onClick={() => void handleRevoke(d.id)}>
            {t.revokeSession}
          </Button>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <Modal open={open} title={t.sessionsAndSecurity} onClose={onClose}>
      <div className={styles.modalForm}>
        {error && <div className={styles.errorBox}>{error}</div>}
        {notice && <div className={styles.successBox}>{notice}</div>}

        <div className={styles.toolbar}>
          <span className={styles.sectionHeading}>{t.deviceSessionsTitle}</span>
          <Button size="sm" variant="secondary" onClick={() => void handleRevokeOthers()}>
            {t.revokeOtherSessions}
          </Button>
        </div>

        <Table
          tableId="my-session-devices"
          columns={columns}
          rows={devices}
          rowKey={(d) => d.id}
          loading={loading}
          emptyText="No active sessions"
        />

        <form className={styles.dbSection} onSubmit={handleChangePwd}>
          <span className={styles.sectionHeading}>{t.changePasswordBtn}</span>
          <div className={styles.twoCol}>
            <TextField
              id="sec-cur-pwd"
              type="password"
              label={t.currentPassword}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
            <TextField
              id="sec-new-pwd"
              type="password"
              label={t.newPassword}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
          </div>
          <div className={styles.actionRow}>
            <Button type="submit" size="sm">
              {t.changePasswordBtn}
            </Button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
