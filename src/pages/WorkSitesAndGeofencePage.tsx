import { useEffect, useState } from 'react';
import { Card } from '../components/ui/Card';
import { Tabs } from '../components/ui/Tabs';
import { translations, type Lang } from '../i18n/translations';
import type { Company, EmployeeDTO, Principal, WorkSite } from '../types/api';
import { GeofencePage } from './GeofencePage';
import { WorkSitesPage } from './WorkSitesPage';

interface Props {
  lang: Lang;
  user: Principal;
  company?: Company;
  workSites: WorkSite[];
  employees: EmployeeDTO[];
  loading: boolean;
  initialTab?: 'sites' | 'geofences';
  onRefresh: () => void;
}

export function WorkSitesAndGeofencePage({
  lang,
  user,
  company,
  workSites,
  employees,
  loading,
  initialTab,
  onRefresh,
}: Props) {
  const t = translations[lang];
  const [tab, setTab] = useState<'sites' | 'geofences'>(initialTab || 'sites');

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card
        title={lang === 'ar' ? 'مواقع العمل والنطاقات الجغرافية' : 'Work Sites and Geofence Zones'}
        action={
          <Tabs
            value={tab}
            onChange={setTab}
            options={[
              { value: 'sites', label: `${t.workSitesGeofencesTabSites} (${workSites.length})` },
              { value: 'geofences', label: t.workSitesGeofencesTabZones },
            ]}
          />
        }
      >
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-muted)' }}>
          {lang === 'ar'
            ? 'إدارة مواقع العمل والمشاريع وحدود النطاق الجغرافي وسياسات التسجيل.'
            : 'Manage work sites, project locations, circle/polygon geofence boundaries, and web punch policies.'}
        </p>
      </Card>

      {tab === 'sites' ? (
        <WorkSitesPage
          lang={lang}
          user={user}
          company={company}
          workSites={workSites}
          employees={employees}
          loading={loading}
          onRefresh={onRefresh}
        />
      ) : (
        <GeofencePage lang={lang} user={user} workSites={workSites} employees={employees} />
      )}
    </div>
  );
}
