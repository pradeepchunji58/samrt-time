import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../../api/client';
import { assetBadgeStyle, formatDateShort, formatMoney, warrantyLabel } from '../../components/assets/assetHelpers';
import styles from '../../components/assets/assets.module.css';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField } from '../../components/ui/Input';
import { Table } from '../../components/ui/Table';
import type { Lang } from '../../i18n/translations';
import type { AssetsDashboardDTO, Company, Principal, WorkSite } from '../../types/api';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
  onNavigate: (path: string) => void;
}

export function AssetsDashboardPage({ lang, user, company, workSites, onNavigate }: Props) {
  const isAr = lang === 'ar';
  const [projectId, setProjectId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [data, setData] = useState<AssetsDashboardDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.assetsDashboard({
        projectId: projectId || undefined,
        locationId: locationId || undefined,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load assets dashboard');
    } finally {
      setLoading(false);
    }
  }, [projectId, locationId]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard, company?.id]);

  function openFilteredRegister(filter: Record<string, string>) {
    try {
      window.sessionStorage.setItem(
        'sa_assets_list_filter',
        JSON.stringify({
          ...(projectId ? { projectId } : {}),
          ...(locationId ? { locationId } : {}),
          ...filter,
        }),
      );
    } catch {
      // ignore storage failure
    }
    onNavigate('/assets/list');
  }

  const projectLocations = (data?.locations || []).filter((l) => !projectId || l.projectId === projectId);
  const maxProjectCount = Math.max(1, ...(data?.projectBreakdown.map((p) => p.assetCount) || [1]));

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <div className={styles.pageTitle}>{isAr ? 'لوحة تحكم الأصول' : 'Asset Dashboard'}</div>
          <div className={styles.pageSubtitle}>
            {company ? `${company.name} — ` : ''}
            {isAr ? 'ملخص الأصول، حالة الضمان، وتوزيع المشاريع' : 'Fleet totals, warranty status, and project distribution'}
          </div>
        </div>
        <div className={styles.actionsRow}>
          <Button size="sm" variant="secondary" onClick={() => void loadDashboard()}>
            <RefreshCw size={14} /> {isAr ? 'تحديث' : 'Refresh'}
          </Button>
          <Button size="sm" onClick={() => onNavigate('/assets/list')}>
            {isAr ? 'فتح سجل الأصول' : 'Open Register'}
          </Button>
        </div>
      </div>

      <div className={styles.filterBar}>
        <div style={{ minWidth: 220 }}>
          <SelectField
            id="dash-project"
            label={isAr ? 'المشروع / الموقع' : 'Project Filter'}
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value);
              setLocationId('');
            }}
          >
            <option value="">{isAr ? 'كل المشاريع المصرح بها' : 'All Accessible Projects'}</option>
            {workSites.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
          </SelectField>
        </div>
        <div style={{ minWidth: 220 }}>
          <SelectField
            id="dash-location"
            label={isAr ? 'الموقع / المخيم' : 'Location Filter'}
            value={locationId}
            onChange={(e) => setLocationId(e.target.value)}
          >
            <option value="">{isAr ? 'كل المواقع' : 'All Locations'}</option>
            {projectLocations.map((loc) => (
              <option key={loc.id} value={loc.id}>
                {loc.name} ({loc.type})
              </option>
            ))}
          </SelectField>
        </div>
      </div>

      {error && <div className={styles.errorBox}>{error}</div>}

      {loading && !data ? (
        <Card title={isAr ? 'ملخص الأصول' : 'Summary'}>{isAr ? 'جارٍ التحميل...' : 'Loading...'}</Card>
      ) : (
        data && (
          <>
            <div className={styles.kpiGrid}>
              {data.canViewValue && data.financialSummary && (
                <button
                  type="button"
                  className={styles.kpiCard}
                  onClick={() => openFilteredRegister({})}
                >
                  <span className={styles.kpiLabel}>{isAr ? 'إجمالي قيمة الأصول' : 'Total Asset Value'}</span>
                  <span className={styles.kpiValue}>{formatMoney(data.financialSummary.totalAssetValue)}</span>
                  <span className={styles.kpiSub}>
                    {isAr ? 'القيمة الدفترية:' : 'Book Value:'} {formatMoney(data.financialSummary.totalBookValue)}
                  </span>
                </button>
              )}

              <button type="button" className={styles.kpiCard} onClick={() => openFilteredRegister({})}>
                <span className={styles.kpiLabel}>{isAr ? 'إجمالي الأصول' : 'Total Assets'}</span>
                <span className={styles.kpiValue}>{data.totalAssets}</span>
                <span className={styles.kpiSub}>
                  {isAr ? 'في المخزن:' : 'In Store:'} {data.byStatus['In store'] || 0} ·{' '}
                  {isAr ? 'مصروفة:' : 'Deployed:'} {data.byStatus['Deployed'] || 0}
                </span>
              </button>

              <button
                type="button"
                className={styles.kpiCard}
                onClick={() => openFilteredRegister({ warrantyTier: 'valid' })}
              >
                <span className={styles.kpiLabel}>{isAr ? 'تحت الضمان' : 'Under Warranty'}</span>
                <span className={styles.kpiValue}>{data.underWarrantyCount}</span>
                <span className={styles.kpiSub}>{isAr ? 'ضمان ساري' : 'Active manufacturer coverage'}</span>
              </button>

              <button
                type="button"
                className={styles.kpiCard}
                onClick={() => openFilteredRegister({ warrantyTier: 'expired' })}
              >
                <span className={styles.kpiLabel}>{isAr ? 'خارج الضمان / منتهي' : 'Out of Warranty'}</span>
                <span className={styles.kpiValue}>{data.outOfWarrantyCount}</span>
                <span className={styles.kpiSub}>{isAr ? 'انتهى أو بدون ضمان' : 'Expired or no warranty set'}</span>
              </button>

              <button
                type="button"
                className={styles.kpiCard}
                onClick={() => openFilteredRegister({ status: 'Damaged' })}
              >
                <span className={styles.kpiLabel}>{isAr ? 'أصول تالفة' : 'Damaged Assets'}</span>
                <span className={styles.kpiValue}>{data.damagedCount}</span>
                <span className={styles.kpiSub}>{isAr ? 'تحتاج فحص أو إتلاف' : 'Requires review or disposal'}</span>
              </button>

              <button
                type="button"
                className={styles.kpiCard}
                onClick={() => openFilteredRegister({ status: 'Under repair' })}
              >
                <span className={styles.kpiLabel}>{isAr ? 'قيد الصيانة' : 'Under Repair'}</span>
                <span className={styles.kpiValue}>{data.underRepairCount}</span>
                <span className={styles.kpiSub}>{isAr ? 'في الصيانة حالياً' : 'Active service or workshop'}</span>
              </button>
            </div>

            <Card title={isAr ? 'توزيع الفئات (انقر للتصفية)' : 'Assets by Category (click to filter register)'}>
              <div className={styles.categoryScroll}>
                {data.byCategory.map((cat) => (
                  <button
                    key={cat.categoryKey}
                    type="button"
                    className={styles.catTile}
                    onClick={() => openFilteredRegister({ categoryKey: cat.categoryKey })}
                  >
                    <div style={{ fontSize: 12, color: 'var(--color-text-secondary)', fontWeight: 600 }}>
                      {cat.categoryName}
                    </div>
                    <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{cat.count}</div>
                  </button>
                ))}
              </div>
            </Card>

            <div className={styles.grid2}>
              <Card title={isAr ? 'توزيع الأصول حسب المشروع' : 'Fleet Breakdown by Project'}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                  {data.projectBreakdown.length === 0 ? (
                    <div className={styles.mutedText}>{isAr ? 'لا توجد أصول مسجلة.' : 'No project data available.'}</div>
                  ) : (
                    data.projectBreakdown.map((pb) => {
                      const pct = Math.round((pb.assetCount / maxProjectCount) * 100);
                      return (
                        <div key={pb.projectId} className={styles.barChartRow}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                            <strong>{pb.projectName}</strong>
                            <span>
                              {pb.assetCount} {isAr ? 'أصل' : 'assets'}
                              {data.canViewValue && pb.totalValue !== undefined ? ` · ${formatMoney(pb.totalValue)}` : ''}
                            </span>
                          </div>
                          <div className={styles.barTrack}>
                            <div className={styles.barFill} style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </Card>

              <Card
                title={isAr ? 'ضمانات تنتهي خلال 30 يوماً' : 'Warranties Expiring Within 30 Days'}
                action={
                  <Button size="sm" variant="secondary" onClick={() => onNavigate('/assets/reports/valuation')}>
                    {isAr ? 'التقرير الكامل' : 'Full Valuation & Warranty'}
                  </Button>
                }
              >
                <Table
                  tableId="assets-dashboard-expiring"
                  userId={user.userId}
                  columns={[
                    {
                      key: 'tag',
                      header: isAr ? 'الرمز' : 'Tag',
                      filterType: 'text',
                      sortValue: (item) => item.tag,
                      render: (item) => (
                        <button
                          type="button"
                          className={styles.linkBtn}
                          onClick={() => onNavigate(`/assets/detail/${item.id}`)}
                        >
                          {item.tag}
                        </button>
                      ),
                    },
                    {
                      key: 'description',
                      header: isAr ? 'الوصف' : 'Description',
                      filterType: 'text',
                      sortValue: (item) => item.description,
                      render: (item) => item.description,
                    },
                    {
                      key: 'projectName',
                      header: isAr ? 'المشروع' : 'Project',
                      filterType: 'select',
                      filterValue: (item) => item.projectName,
                      sortValue: (item) => item.projectName,
                      render: (item) => item.projectName,
                    },
                    {
                      key: 'warrantyExpiry',
                      header: isAr ? 'الانتهاء' : 'Expiry',
                      filterType: 'date',
                      sortType: 'date',
                      sortValue: (item) => item.warrantyExpiry,
                      render: (item) => (
                        <span className={styles.statusBadge} style={assetBadgeStyle(item.warrantyColorToken)}>
                          {formatDateShort(item.warrantyExpiry)} · {warrantyLabel(item.warrantyStatus, item.daysRemaining, lang)}
                        </span>
                      ),
                    },
                  ]}
                  rows={data.expiringSoon}
                  rowKey={(item) => item.id}
                  emptyText={isAr ? 'لا توجد ضمانات تنتهي قريباً.' : 'No warranties expiring in the next 30 days.'}
                />
              </Card>
            </div>
          </>
        )
      )}
    </div>
  );
}
