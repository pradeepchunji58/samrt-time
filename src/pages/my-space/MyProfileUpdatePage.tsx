import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Input';
import { StatusText } from '../../components/ui/StatusText';
import type { Lang } from '../../i18n/translations';
import type { MyProfileDetailDTO } from '../../types/api';
import styles from '../Pages.module.css';

interface Props {
  lang: Lang;
  onRefresh: () => void;
}

export function MyProfileUpdatePage({ lang, onRefresh }: Props) {
  const [data, setData] = useState<MyProfileDetailDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [values, setValues] = useState<Record<string, string>>({});
  const [customValues, setCustomValues] = useState<Record<string, string>>({});

  const syncForm = useCallback((res: MyProfileDetailDTO) => {
    setData(res);
    setValues({
      fullNameEn: res.profile.fullNameEn || '',
      fullNameAr: res.profile.fullNameAr || '',
      designation: res.profile.designation || '',
      department: res.profile.department || '',
      dateOfBirth: res.profile.dateOfBirth || '',
      nationality: res.profile.nationality || '',
      gender: res.profile.gender || '',
      address: res.profile.address || '',
      emergencyContactName: res.profile.emergencyContactName || '',
      emergencyContactPhone: res.profile.emergencyContactPhone || '',
      emergencyContactRelation: res.profile.emergencyContactRelation || '',
    });
    setCustomValues({ ...(res.profile.customFields || {}) });
  }, []);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.myProfile();
      syncForm(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load profile');
    } finally {
      setLoading(false);
    }
  }, [syncForm]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  async function save(submitForReview: boolean) {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        ...values,
        customFields: customValues,
      };
      const res = submitForReview
        ? await api.submitMyProfile(payload)
        : await api.updateMyProfile(payload);
      syncForm(res);
      setNotice(
        submitForReview
          ? lang === 'ar'
            ? 'تم إرسال طلب تحديث الملف الشخصي إلى الموارد البشرية.'
            : 'Profile update submitted for HR approval.'
          : lang === 'ar'
            ? 'تم حفظ المسودة بنجاح.'
            : 'Profile draft saved.',
      );
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile');
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void save(true);
  }

  if (loading && !data) {
    return (
      <Card title={lang === 'ar' ? 'تحديث الملف الشخصي' : 'Profile Update'}>
        <div style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>Loading profile details...</div>
      </Card>
    );
  }

  const pct = data?.completenessPercent ?? 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      {error && <div className={styles.errorBox}>{error}</div>}
      {notice && <div className={styles.successBox}>{notice}</div>}

      {data && (
        <Card
          title={lang === 'ar' ? 'ملخص اكتمال الملف الشخصي' : 'Profile Completeness & HR Status'}
          action={
            <StatusText
              tone={
                data.profile.submissionStatus === 'Approved'
                  ? 'success'
                  : data.profile.submissionStatus === 'Rejected' || data.profile.submissionStatus === 'ChangesRequested'
                    ? 'danger'
                    : 'warning'
              }
              label={data.profile.submissionStatus}
            />
          }
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>
              {data.employee.employeeCode ? `${data.employee.employeeCode} · ` : ''}
              {data.employee.workSiteName} · {data.employee.email}
            </span>
            <strong style={{ fontSize: 14, color: 'var(--color-text)' }}>{pct}% Complete</strong>
          </div>
          <div
            style={{
              height: 10,
              borderRadius: 'var(--radius-sm)',
              backgroundColor: 'var(--color-surface-subtle)',
              border: '1px solid var(--color-border)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${pct}%`,
                height: '100%',
                backgroundColor: pct === 100 ? 'var(--color-success)' : 'var(--color-accent)',
                transition: 'width 0.25s ease',
              }}
            />
          </div>
          {data.missingFields.length > 0 && (
            <div style={{ marginTop: 8, fontSize: 12, color: 'var(--color-danger)' }}>
              Missing required fields: {data.missingFields.join(', ')}
            </div>
          )}
          {data.profile.latestHrComment && (
            <div
              style={{
                marginTop: 10,
                padding: 'var(--space-3)',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-border)',
                backgroundColor: 'var(--color-surface-subtle)',
                fontSize: 13,
              }}
            >
              <strong>Latest HR Comment:</strong> {data.profile.latestHrComment}
            </div>
          )}
        </Card>
      )}

      {data && (
        <Card title={lang === 'ar' ? 'تعديل البيانات الشخصية' : 'Personal & Emergency Information'}>
          <form onSubmit={handleSubmit} className={styles.modalForm}>
            <div className={styles.twoCol}>
              {data.requiredFields.map((spec) => {
                const isCustom = spec.key.startsWith('customFields.');
                const subKey = isCustom ? spec.key.slice('customFields.'.length) : spec.key;
                const val = isCustom ? (customValues[subKey] || '') : (values[spec.key] || '');
                const labelText = `${lang === 'ar' ? spec.labelAr : spec.label}${spec.required ? ' *' : ''}`;
                return (
                  <TextField
                    key={spec.key}
                    id={`my-profile-${spec.key}`}
                    type={spec.type === 'date' ? 'date' : 'text'}
                    label={labelText}
                    value={val}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      if (isCustom) {
                        setCustomValues((prev) => ({ ...prev, [subKey]: nextVal }));
                      } else {
                        setValues((prev) => ({ ...prev, [spec.key]: nextVal }));
                      }
                    }}
                  />
                );
              })}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
              <Button type="button" variant="secondary" disabled={saving} onClick={() => void save(false)}>
                {lang === 'ar' ? 'حفظ كمسودة' : 'Save Draft'}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving
                  ? 'Saving...'
                  : lang === 'ar'
                    ? 'إرسال للمراجعة'
                    : 'Submit for HR Review'}
              </Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
