import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { Button } from './ui/Button';
import { TextField } from './ui/Input';
import { Modal } from './ui/Modal';
import { translations, type Lang } from '../i18n/translations';
import styles from '../pages/Pages.module.css';

interface Props {
  lang: Lang;
  open: boolean;
  onChanged: () => void;
  onLogout: () => void;
}

export function ForcePasswordChangeModal({ lang, open, onChanged, onLogout }: Props) {
  const t = translations[lang];
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match');
      return;
    }
    setBusy(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update password');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title={t.forcePasswordTitle} onClose={() => undefined}>
      <form className={styles.modalForm} onSubmit={handleSubmit}>
        <p className={styles.moduleMeta}>{t.forcePasswordDesc}</p>
        {error && <div className={styles.errorBox}>{error}</div>}
        <TextField
          id="force-cur-pwd"
          type="password"
          label={t.currentPassword}
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          required
        />
        <TextField
          id="force-new-pwd"
          type="password"
          label={t.newPassword}
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          required
        />
        <TextField
          id="force-confirm-pwd"
          type="password"
          label={t.confirmPassword}
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          required
        />
        <div className={styles.actionRow}>
          <Button type="submit" disabled={busy}>
            {t.changePasswordBtn}
          </Button>
          <Button type="button" variant="secondary" onClick={onLogout}>
            {t.signOut}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
