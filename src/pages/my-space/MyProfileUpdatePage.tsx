import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Input';
import { GrowBar, PageHeader, StatusChip } from '../../components/ui';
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
    <div className={styles.pageStack}>
      <PageHeader
        title={lang === 'ar' ? 'تحديث الملف الشخصي' : 'Profile Update'}
        subtitle={
          data
            ? `${data.employee.employeeCode ? `${data.employee.employeeCode} · ` : ''}${data.employee.workSiteName}`
            : undefined
        }
      />

      {error && <div className={styles.errorBox}>{error}</div>}
      {notice && <div className={styles.successBox}>{notice}</div>}

      {data && (
        <Card
          title={lang === 'ar' ? 'ملخص اكتمال الملف الشخصي' : 'Profile Completeness & HR Status'}
          action={
            <StatusChip
              tone={
                data.profile.submissionStatus === 'Approved'
                  ? 'green'
                  : data.profile.submissionStatus === 'Rejected' || data.profile.submissionStatus === 'ChangesRequested'
                    ? 'red'
                    : 'peach'
              }
              label={data.profile.submissionStatus}
            />
          }
        >
          <div className={styles.completenessHeader}>
            <span className={styles.profileMetaText}>
              {data.employee.employeeCode ? `${data.employee.employeeCode} · ` : ''}
              {data.employee.workSiteName} · {data.employee.email}
            </span>
            <strong className={styles.moduleName}>{pct}% Complete</strong>
          </div>
          <GrowBar
            percent={pct}
            height={10}
            colorVar={pct === 100 ? 'var(--green-ink)' : 'var(--chart-1)'}
          />
          {data.missingFields.length > 0 && (
            <div className={styles.missingFieldsText}>
              Missing required fields: {data.missingFields.join(', ')}
            </div>
          )}
          {data.profile.latestHrComment && (
            <div className={styles.hrCommentBox}>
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

            <div className={styles.spacedActionEnd}>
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
