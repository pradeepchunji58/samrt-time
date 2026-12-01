import type { ReactNode } from 'react';
import { Building2, Clock, FileCheck2, LayoutDashboard, MapPin, ShieldCheck, Users } from 'lucide-react';
import { translations, type Lang } from '../i18n/translations';
import type { Company, MenuEntry, Principal } from '../types/api';
import { Button } from './ui/Button';
import styles from './Layout.module.css';

interface LayoutProps {
  lang: Lang;
  onToggleLang: () => void;
  user: Principal;
  menu: MenuEntry[];
  activePath: string;
  onNavigate: (path: string) => void;
  companies: Company[];
  activeCompanyId: string;
  onSelectCompany: (companyId: string) => void;
  onLogout: () => void;
  children: ReactNode;
}

function menuIcon(id: string) {
  switch (id) {
    case 'dashboard':
      return <LayoutDashboard size={16} aria-hidden="true" />;
    case 'attendance':
      return <Clock size={16} aria-hidden="true" />;
    case 'employees':
      return <Users size={16} aria-hidden="true" />;
    case 'worksites':
      return <MapPin size={16} aria-hidden="true" />;
    case 'audit':
      return <ShieldCheck size={16} aria-hidden="true" />;
    case 'company-settings':
      return <Building2 size={16} aria-hidden="true" />;
    default:
      return <FileCheck2 size={16} aria-hidden="true" />;
  }
}

export function Layout({
  lang,
  onToggleLang,
  user,
  menu,
  activePath,
  onNavigate,
  companies,
  activeCompanyId,
  onSelectCompany,
  onLogout,
  children,
}: LayoutProps) {
  const t = translations[lang];
  const currentEntry = menu.find((m) => m.path === activePath);
  const pageTitle = currentEntry ? (lang === 'ar' ? currentEntry.labelAr : currentEntry.labelEn) : t.appName;
  const activeCompany = companies.find((c) => c.id === activeCompanyId);

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <div className={styles.brand}>
          {activeCompany?.logoDataUrl && (
            <img
              src={activeCompany.logoDataUrl}
              alt={`${activeCompany.name} logo`}
              className={styles.brandLogo}
            />
          )}
          <span>{t.appName}</span>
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
              <span>{lang === 'ar' ? item.labelAr : item.labelEn}</span>
            </button>
          ))}
        </nav>

        <div className={styles.sidebarFooter}>
          <div className={styles.userMeta}>
            <span className={styles.userName}>{user.fullName}</span>
            <span>
              {user.role} · {user.email}
            </span>
          </div>
          <Button variant="secondary" size="sm" onClick={onLogout}>
            {t.signOut}
          </Button>
        </div>
      </aside>

      <div className={styles.main}>
        <header className={styles.topbar}>
          <div className={styles.topbarLeft}>
            <h1 className={styles.pageHeading}>{pageTitle}</h1>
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
            <Button variant="secondary" size="sm" onClick={onToggleLang}>
              {t.languageLabel}
            </Button>
          </div>
        </header>

        <main className={styles.content}>{children}</main>
      </div>
    </div>
  );
}
