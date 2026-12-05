import type { ReactNode } from 'react';
import {
  Activity,
  Building2,
  CalendarDays,
  Clock,
  FileCheck2,
  LayoutDashboard,
  MapPin,
  Radar,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { translations, type Lang } from '../i18n/translations';
import type { Company, MenuEntry, Principal, ThemeMode } from '../types/api';
import { CompanyLogo } from './CompanyLogo';
import { EmployeeAvatar } from './EmployeeAvatar';
import { ThemeSwitcher } from './ThemeSwitcher';
import { Button } from './ui/Button';
import styles from './Layout.module.css';

interface LayoutProps {
  lang: Lang;
  onToggleLang: () => void;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  user: Principal;
  menu: MenuEntry[];
  activePath: string;
  onNavigate: (path: string) => void;
  companies: Company[];
  activeCompanyId: string;
  onSelectCompany: (companyId: string) => void;
  directMode?: boolean;
  onSwitchDirectRole?: (role: 'SuperAdmin' | 'Manager' | 'Employee') => void;
  onOpenSecurity?: () => void;
  onOpenPhoto?: () => void;
  onLogout: () => void;
  children: ReactNode;
}

function menuIcon(id: string) {
  switch (id) {
    case 'dashboard':
      return <LayoutDashboard size={16} aria-hidden="true" />;
    case 'monitoring':
      return <Activity size={16} aria-hidden="true" />;
    case 'attendance':
      return <Clock size={16} aria-hidden="true" />;
    case 'scheduling':
      return <CalendarDays size={16} aria-hidden="true" />;
    case 'geofence':
      return <Radar size={16} aria-hidden="true" />;
    case 'employees':
      return <Users size={16} aria-hidden="true" />;
    case 'invitations':
      return <UserPlus size={16} aria-hidden="true" />;
    case 'worksites':
      return <MapPin size={16} aria-hidden="true" />;
    case 'audit':
      return <ShieldCheck size={16} aria-hidden="true" />;
    case 'company-settings':
      return <Building2 size={16} aria-hidden="true" />;
    case 'system-updates':
      return <RefreshCw size={16} aria-hidden="true" />;
    default:
      return <FileCheck2 size={16} aria-hidden="true" />;
  }
}

export function Layout({
  lang,
  onToggleLang,
  themeMode,
  onChangeTheme,
  user,
  menu,
  activePath,
  onNavigate,
  companies,
  activeCompanyId,
  onSelectCompany,
  directMode,
  onSwitchDirectRole,
  onOpenSecurity,
  onOpenPhoto,
  onLogout,
  children,
}: LayoutProps) {
  const t = translations[lang];
  const activeCompany = companies.find((c) => c.id === activeCompanyId);
  const appTitle = activeCompany?.appName || t.appName;
  const workSitePlural =
    activeCompany?.workSiteLabel && activeCompany.workSiteLabel.trim()
      ? activeCompany.workSiteLabel.trim().endsWith('s')
        ? activeCompany.workSiteLabel.trim()
        : `${activeCompany.workSiteLabel.trim()}s`
      : null;
  const resolveMenuLabel = (item: MenuEntry) => {
    if (lang === 'ar') return item.labelAr;
    if (item.id === 'worksites' && workSitePlural) return workSitePlural;
    return item.labelEn;
  };
  const currentEntry = menu.find((m) => m.path === activePath);
  const pageTitle = currentEntry ? resolveMenuLabel(currentEntry) : appTitle;
  const companyDisplayName =
    lang === 'ar' && activeCompany?.nameAr ? activeCompany.nameAr : activeCompany?.name || appTitle;

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <div className={styles.brand}>
          <CompanyLogo company={activeCompany} size="sm" />
          <div className={styles.brandText}>
            <span className={styles.brandName}>{companyDisplayName}</span>
            {activeCompany?.name && <span className={styles.brandSub}>{appTitle}</span>}
          </div>
        </div>
        <nav className={styles.nav} aria-label="Main navigation">
          {menu.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.path)}
              className={`${styles.navLink} ${activePath === item.path ? styles.navActive : ''}`}
            >
              {menuIcon(item.id)}
              <span>{resolveMenuLabel(item)}</span>
            </button>
          ))}
        </nav>

        <div className={styles.sidebarFooter}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <EmployeeAvatar
              name={user.fullName}
              photoUrl={user.processedPhotoUrl}
              photoStatus={user.photoStatus}
              size="md"
            />
            <div className={styles.userMeta}>
              <span className={styles.userName}>{user.fullName}</span>
              <span>
                {user.role} · {user.email}
              </span>
            </div>
          </div>
          {onOpenPhoto && (
            <Button variant="secondary" size="sm" onClick={onOpenPhoto}>
              {t.updatePhotoBtn}
            </Button>
          )}
          {directMode && onSwitchDirectRole && (
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {(['SuperAdmin', 'Manager', 'Employee'] as const).map((r) => (
                <Button
                  key={r}
                  variant={user.role === r ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => onSwitchDirectRole(r)}
                >
                  {r === 'SuperAdmin' ? 'Admin' : r}
                </Button>
              ))}
            </div>
          )}
          {onOpenSecurity && !directMode && (
            <Button variant="secondary" size="sm" onClick={onOpenSecurity}>
              {t.sessionsAndSecurity}
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={onLogout}>
            {directMode ? 'Sign In / Activate' : t.signOut}
          </Button>
        </div>
      </aside>

      <div className={styles.main}>
        <header className={styles.topbar}>
          <div className={styles.topbarLeft}>
            <CompanyLogo company={activeCompany} size="sm" />
            <div className={styles.topbarTitleWrap}>
              <h1 className={styles.pageHeading}>{pageTitle}</h1>
              {activeCompany?.name && (
                <span className={styles.topbarCompanyName}>{companyDisplayName}</span>
              )}
            </div>
          </div>
          <div className={styles.topbarActions}>
            {companies.length > 0 && (
              <select
                aria-label={t.companyLabel}
                className={styles.companySelect}
                value={activeCompanyId}
                onChange={(e) => onSelectCompany(e.target.value)}
                disabled={user.role !== 'SuperAdmin' && companies.length <= 1}
              >
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.defaultTimezone})
                  </option>
                ))}
              </select>
            )}
            <ThemeSwitcher lang={lang} value={themeMode} onChange={onChangeTheme} />
            <Button variant="secondary" size="sm" onClick={onToggleLang}>
              {t.languageLabel}
            </Button>
            <button
              type="button"
              onClick={onOpenPhoto}
              aria-label={t.updatePhotoBtn}
              title={t.updatePhotoBtn}
              style={{ border: 'none', background: 'transparent', padding: 0, cursor: onOpenPhoto ? 'pointer' : 'default' }}
            >
              <EmployeeAvatar
                name={user.fullName}
                photoUrl={user.processedPhotoUrl}
                photoStatus={user.photoStatus}
                size="sm"
              />
            </button>
          </div>
        </header>

        {activeCompany?.isDemo && (
          <div className={styles.demoBanner} role="status">
            {t.demoResetBanner}
          </div>
        )}

        <main className={styles.content}>{children}</main>
      </div>
    </div>
  );
}
