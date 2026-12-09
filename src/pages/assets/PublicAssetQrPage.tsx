import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { assetBadgeStyle, formatMoney, statusColorToken } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import type { Lang } from '../../i18n/translations';
import type { PublicAssetQrDTO } from '../../types/api';

interface Props {
  token: string;
  lang: Lang;
  onToggleLang: () => void;
  isAuthenticated?: boolean;
  onGoSignIn?: () => void;
}

export function PublicAssetQrPage({ token, lang, onToggleLang, isAuthenticated, onGoSignIn }: Props) {
  const isAr = lang === 'ar';
  const [data, setData] = useState<PublicAssetQrDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let robotsMeta = document.querySelector('meta[name="robots"]') as HTMLMetaElement | null;
    if (!robotsMeta) {
      robotsMeta = document.createElement('meta');
      robotsMeta.name = 'robots';
      document.head.appendChild(robotsMeta);
    }
    const prev = robotsMeta.content;
    robotsMeta.content = 'noindex, nofollow';
    return () => {
      if (robotsMeta) robotsMeta.content = prev || '';
    };
  }, []);

  useEffect(() => {
    setLoading(true);
    setUnavailable(false);
    api
      .publicAssetQr(token)
      .then((res) => {
        if (!res.available) {
          setUnavailable(true);
        } else {
          setData(res);
        }
      })
      .catch(() => {
        setUnavailable(true);
      })
      .finally(() => setLoading(false));
  }, [token]);

  const rows: Array<{ label: string; value: string }> = data
    ? [
        data.tag ? { label: isAr ? 'رمز الأصل' : 'Asset Tag', value: data.tag } : null,
        data.description ? { label: isAr ? 'الوصف' : 'Description', value: data.description } : null,
        data.categoryName ? { label: isAr ? 'الفئة' : 'Category', value: data.categoryName } : null,
        data.brand || data.model
          ? { label: isAr ? 'الماركة والموديل' : 'Brand / Model', value: [data.brand, data.model].filter(Boolean).join(' ') }
          : null,
        data.serialNumber ? { label: isAr ? 'الرقم التسلسلي' : 'Serial Number', value: data.serialNumber } : null,
        data.oemSerialNumber ? { label: isAr ? 'الرقم التسلسلي OEM' : 'OEM Serial', value: data.oemSerialNumber } : null,
        data.status || data.condition
          ? { label: isAr ? 'الحالة والوضع' : 'Status / Condition', value: [data.status, data.condition].filter(Boolean).join(' · ') }
          : null,
        data.projectName || data.locationName
          ? { label: isAr ? 'المشروع والموقع' : 'Project / Location', value: [data.projectName, data.locationName].filter(Boolean).join(' · ') }
          : null,
        data.custodianName
          ? {
              label: isAr ? 'المستلم' : 'Custodian',
              value: data.secondaryCustodianName
                ? `${data.custodianName} (+ ${data.secondaryCustodianName})`
                : data.custodianName,
            }
          : null,
        data.custodianCode ? { label: isAr ? 'الرقم الوظيفي' : 'Custodian Code', value: data.custodianCode } : null,
        data.contractorName ? { label: isAr ? 'شركة المقاول' : 'Contractor Company', value: data.contractorName } : null,
        data.warrantyExpiry
          ? { label: isAr ? 'انتهاء الضمان' : 'Warranty Expiry', value: `${data.warrantyExpiry} (${data.warrantyStatus || ''})` }
          : null,
        data.vendor || data.invoiceNumber || data.oracleRef
          ? {
              label: isAr ? 'المورد / الفاتورة / أوراكل' : 'Vendor / Invoice / Oracle',
              value: [data.vendor, data.invoiceNumber, data.oracleRef].filter(Boolean).join(' · '),
            }
          : null,
        data.totalCostValue !== undefined
          ? { label: isAr ? 'القيمة الإجمالية' : 'Total Cost Value', value: formatMoney(data.totalCostValue) }
          : null,
        data.currentBookValue !== undefined
          ? { label: isAr ? 'القيمة الدفترية' : 'Book Value', value: formatMoney(data.currentBookValue) }
          : null,
        data.notes ? { label: isAr ? 'ملاحظات' : 'Notes', value: data.notes } : null,
      ].filter((r): r is { label: string; value: string } => Boolean(r))
    : [];

  return (
    <div style={{ maxWidth: 540, margin: '24px auto', padding: '0 16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div style={{ fontWeight: 700, fontSize: 16 }}>
          {data?.companyName || (isAr ? 'التحقق من الأصل' : 'Asset Verification')}
        </div>
        <div className={styles.actionsRow}>
          <Button size="sm" variant="secondary" onClick={onToggleLang}>
            {isAr ? 'EN' : 'AR'}
          </Button>
          {!isAuthenticated && onGoSignIn && (
            <Button size="sm" onClick={onGoSignIn}>
              {isAr ? 'تسجيل الدخول' : 'Sign in'}
            </Button>
          )}
        </div>
      </div>

      {loading ? (
        <Card title={isAr ? 'جارٍ التحقق...' : 'Verifying Asset QR...'}>{isAr ? 'يرجى الانتظار' : 'Loading...'}</Card>
      ) : unavailable || !data ? (
        <Card title={isAr ? 'رمز غير متاح' : 'Asset QR Unavailable'}>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-secondary)' }}>
            {isAr
              ? 'هذا الرمز غير نشط أو غير صالح أو تم استبداله.'
              : 'This asset QR code is invalid, retired, or currently disabled.'}
          </p>
        </Card>
      ) : (
        <Card
          title={data.tag || (isAr ? 'بيانات الأصل' : 'Asset Details')}
          action={
            <div className={styles.actionsRow}>
              {data.status && (
                <span className={styles.statusBadge} style={assetBadgeStyle(statusColorToken(data.status))}>
                  {data.status}
                </span>
              )}
              <span className={styles.statusBadge}>
                {data.viewerAuthenticated
                  ? isAr
                    ? 'مسجل الدخول'
                    : 'Signed-in'
                  : isAr
                    ? 'عرض عام'
                    : 'Public View'}
              </span>
            </div>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {rows.length === 0 ? (
              <div className={styles.mutedText}>
                {isAr
                  ? 'لا توجد حقول عامة ظاهرة لهذا الأصل. سجل الدخول لعرض التفاصيل المصرح بها.'
                  : 'No public fields are enabled for unauthenticated viewing. Sign in for authorized details.'}
              </div>
            ) : (
              rows.map((row) => (
                <div
                  key={row.label}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 12,
                    borderBottom: '1px solid var(--color-border)',
                    paddingBottom: 8,
                    fontSize: 13,
                  }}
                >
                  <span style={{ color: 'var(--color-text-secondary)' }}>{row.label}</span>
                  <strong style={{ textAlign: 'end' }}>{row.value}</strong>
                </div>
              ))
            )}

            {!data.viewerAuthenticated && !isAuthenticated && onGoSignIn && (
              <div style={{ marginTop: 8, fontSize: 12, color: 'var(--color-text-muted)' }}>
                {isAr
                  ? 'لعرض بيانات المستلم أو التفاصيل المالية المصرح بها يرجى تسجيل الدخول.'
                  : 'Sign in with your corporate account to view authorized internal fields.'}
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
