import { useEffect, useMemo, useState, type ReactNode, useRef } from 'react';
import {
  AlertTriangle,
  BadgeAlert,
  Ban,
  Banknote,
  BarChart3,
  Building2,
  CalendarDays,
  CalendarPlus,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  Clock,
  CreditCard,
  Database,
  FileCheck2,
  FileSignature,
  FileSpreadsheet,
  FileText,
  Fingerprint,
  FolderKanban,
  History,
  Layers,
  LayoutDashboard,
  ListChecks,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Menu,
  Package,
  Pin,
  Receipt,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Table2,
  UserCheck,
  UserCog,
  UserMinus,
  UserPlus,
  Users,
  Wallet,
  X,
  Bell,
  User,
  Repeat,
} from 'lucide-react';
import { translations, type Lang } from '../i18n/translations';
import type { Company, MenuEntry, MenuGroupDTO, Principal, Role, ThemeMode } from '../types/api';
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
  menuGroups?: MenuGroupDTO[];
  hideSoonBadges?: boolean;
  activePath: string;
  onNavigate: (path: string) => void;
  companies: Company[];
  activeCompanyId: string;
  onSelectCompany: (companyId: string) => void;
  directMode?: boolean;
  onSwitchDirectRole?: (role: 'SuperAdmin' | 'Manager' | 'ProjectAdmin' | 'ProjectManager' | 'Employee') => void;
  onOpenSecurity?: () => void;
  onOpenPhoto?: () => void;
  onLogout: () => void;
  children: ReactNode;
}

function renderIcon(iconName: string | undefined, size = 15) {
  switch (iconName) {
    case 'users':
      return <Users size={size} aria-hidden="true" />;
    case 'userPlus':
      return <UserPlus size={size} aria-hidden="true" />;
    case 'userCheck':
      return <UserCheck size={size} aria-hidden="true" />;
    case 'userMinus':
      return <UserMinus size={size} aria-hidden="true" />;
    case 'clock':
      return <Clock size={size} aria-hidden="true" />;
    case 'layoutDashboard':
      return <LayoutDashboard size={size} aria-hidden="true" />;
    case 'listChecks':
      return <ListChecks size={size} aria-hidden="true" />;
    case 'fileCheck':
      return <FileCheck2 size={size} aria-hidden="true" />;
    case 'fileText':
      return <FileText size={size} aria-hidden="true" />;
    case 'fileSignature':
      return <FileSignature size={size} aria-hidden="true" />;
    case 'fingerprint':
      return <Fingerprint size={size} aria-hidden="true" />;
    case 'alertTriangle':
      return <AlertTriangle size={size} aria-hidden="true" />;
    case 'logOut':
      return <LogOut size={size} aria-hidden="true" />;
    case 'barChart':
      return <BarChart3 size={size} aria-hidden="true" />;
    case 'sliders':
      return <SlidersHorizontal size={size} aria-hidden="true" />;
    case 'calendar':
    case 'calendarDays':
      return <CalendarDays size={size} aria-hidden="true" />;
    case 'calendarPlus':
      return <CalendarPlus size={size} aria-hidden="true" />;
    case 'clipboardCheck':
      return <ClipboardCheck size={size} aria-hidden="true" />;
    case 'clipboardList':
      return <ClipboardList size={size} aria-hidden="true" />;
    case 'layers':
      return <Layers size={size} aria-hidden="true" />;
    case 'scale':
      return <Scale size={size} aria-hidden="true" />;
    case 'ban':
      return <Ban size={size} aria-hidden="true" />;
    case 'wallet':
      return <Wallet size={size} aria-hidden="true" />;
    case 'receipt':
      return <Receipt size={size} aria-hidden="true" />;
    case 'banknote':
      return <Banknote size={size} aria-hidden="true" />;
    case 'creditCard':
      return <CreditCard size={size} aria-hidden="true" />;
    case 'badgeAlert':
      return <BadgeAlert size={size} aria-hidden="true" />;
    case 'folderKanban':
      return <FolderKanban size={size} aria-hidden="true" />;
    case 'table':
      return <Table2 size={size} aria-hidden="true" />;
    case 'checkSquare':
      return <CheckSquare size={size} aria-hidden="true" />;
    case 'package':
      return <Package size={size} aria-hidden="true" />;
    case 'building':
      return <Building2 size={size} aria-hidden="true" />;
    case 'share2':
      return <Share2 size={size} aria-hidden="true" />;
    case 'history':
      return <History size={size} aria-hidden="true" />;
    case 'settings':
      return <Settings size={size} aria-hidden="true" />;
    case 'mapPin':
      return <MapPin size={size} aria-hidden="true" />;
    case 'mail':
      return <Mail size={size} aria-hidden="true" />;
    case 'shield':
      return <ShieldCheck size={size} aria-hidden="true" />;
    case 'refreshCw':
      return <RefreshCw size={size} aria-hidden="true" />;
    case 'rotateCcw':
      return <RotateCcw size={size} aria-hidden="true" />;
    case 'fileSpreadsheet':
      return <FileSpreadsheet size={size} aria-hidden="true" />;
    case 'userCog':
      return <UserCog size={size} aria-hidden="true" />;
    case 'lock':
      return <Lock size={size} aria-hidden="true" />;
    case 'database':
      return <Database size={size} aria-hidden="true" />;
    case 'smartphone':
      return <Smartphone size={size} aria-hidden="true" />;
    default:
      return <FileCheck2 size={size} aria-hidden="true" />;
  }
}

function deriveGroupsFromFlatMenu(menu: MenuEntry[]): MenuGroupDTO[] {
  const map = new Map<string, MenuGroupDTO>();
  for (const item of menu) {
    const gId = item.groupId || 'general';
    const existing = map.get(gId);
    if (!existing) {
      map.set(gId, {
        groupId: gId,
        labelEn: item.groupLabelEn || gId,
        labelAr: item.groupLabelAr || gId,
        icon: item.groupIcon || item.icon,
        order: item.groupOrder ?? 100,
        ...(item.subGroup ? { subGroup: item.subGroup, subGroupAr: item.subGroupAr } : {}),
        items: [item],
      });
    } else {
      existing.items.push(item);
    }
  }
  return Array.from(map.values())
    .map((g) => ({ ...g, items: [...g.items].sort((a, b) => a.order - b.order) }))
    .sort((a, b) => a.order - b.order);
}

export function Layout({
  lang,
  onToggleLang,
  themeMode,
  onChangeTheme,
  user,
  menu,
  menuGroups,
  hideSoonBadges,
  activePath,
  onNavigate,
  companies,
  activeCompanyId,
  onSelectCompany,
  directMode,
  onSwitchDirectRole,
  onOpenSecurity,
  onLogout,
  children,
}: LayoutProps) {
  const t = translations[lang];
  const isAr = lang === 'ar';
  const activeCompany = companies.find((c) => c.id === activeCompanyId);
  const appTitle = activeCompany?.appName || t.appName;
  const shouldHideSoon = Boolean(hideSoonBadges ?? activeCompany?.hideSoonBadges);
  const [searchQuery, setSearchQuery] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [profileDropdownOpen, setProfileDropdownOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);

  const sidebarPinnedKey = `sa_sidebar_pinned_${user.userId}`;
  const sidebarCollapsedKey = `sa_sidebar_collapsed_${user.userId}`;

  const [sidebarPinned, setSidebarPinned] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(sidebarPinnedKey);
      return saved !== null ? saved === 'true' : true;
    } catch {
      return true;
    }
  });

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(sidebarCollapsedKey) === 'true';
    } catch {
      return false;
    }
  });

  function toggleSidebarPinned() {
    setSidebarPinned((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(sidebarPinnedKey, String(next));
      } catch {}
      return next;
    });
  }

  function toggleSidebarCollapse() {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(sidebarCollapsedKey, String(next));
      } catch {}
      return next;
    });
  }

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setProfileDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const groups = useMemo<MenuGroupDTO[]>(() => {
    if (menuGroups && menuGroups.length > 0) return menuGroups;
    return deriveGroupsFromFlatMenu(menu);
  }, [menuGroups, menu]);

  const storageKey = `sa_nav_groups_${user.userId}`;
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        return JSON.parse(saved) as Record<string, boolean>;
      }
    } catch {}
    return { teams: true, attendance: true };
  });

  useEffect(() => {
    const activeGroup = groups.find((g) => g.items.some((item) => item.path === activePath));
    if (activeGroup) {
      setExpandedGroups((prev) => {
        if (prev[activeGroup.groupId]) return prev;
        const next = { ...prev, [activeGroup.groupId]: true };
        try {
          localStorage.setItem(storageKey, JSON.stringify(next));
        } catch {}
        return next;
      });
    }
  }, [activePath, groups, storageKey]);

  function toggleGroup(groupId: string) {
    setExpandedGroups((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {}
      return next;
    });
  }

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const filteredGroups = useMemo(() => {
    if (!normalizedSearch) return groups;
    return groups
      .map((g) => {
        const groupMatches =
          g.labelEn.toLowerCase().includes(normalizedSearch) ||
          g.labelAr.toLowerCase().includes(normalizedSearch);
        const matchingItems = groupMatches
          ? g.items
          : g.items.filter(
              (item) =>
                item.labelEn.toLowerCase().includes(normalizedSearch) ||
                item.labelAr.toLowerCase().includes(normalizedSearch) ||
                item.path.toLowerCase().includes(normalizedSearch),
            );
        return { ...g, items: matchingItems };
      })
      .filter((g) => g.items.length > 0);
  }, [groups, normalizedSearch]);

  const resolveMenuLabel = (item: MenuEntry) => (lang === 'ar' ? item.labelAr : item.labelEn);
  const resolveGroupLabel = (g: MenuGroupDTO) => (lang === 'ar' ? g.labelAr : g.labelEn);

  const currentEntry = menu.find((m) => m.path === activePath);
  const currentGroup = groups.find((g) => g.items.some((m) => m.path === activePath));
  const pageTitle = currentEntry ? resolveMenuLabel(currentEntry) : appTitle;
  const companyDisplayName =
    lang === 'ar' && activeCompany?.nameAr ? activeCompany.nameAr : activeCompany?.name || appTitle;

  function handleSelectItem(path: string) {
    setDrawerOpen(false);
    if (!sidebarPinned) {
      setSidebarCollapsed(true);
    }
    onNavigate(path);
  }

  const directRoles: Array<{ role: Role; label: string }> = [
    { role: 'SuperAdmin', label: 'Admin' },
    { role: 'ProjectAdmin', label: 'P.Admin' },
    { role: 'Manager', label: 'Manager' },
    { role: 'Employee', label: 'Employee' },
  ];

  return (
    <div className={styles.shell}>
      {drawerOpen && (
        <div
          className={styles.drawerBackdrop}
          onClick={() => setDrawerOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside className={`${styles.sidebar} ${sidebarCollapsed ? styles.sidebarCollapsed : ''} ${drawerOpen ? styles.sidebarOpen : ''}`}>
        <div className={styles.brandRow}>
          <div className={styles.brand}>
            <CompanyLogo company={activeCompany} size="sm" />
            <div className={styles.brandText}>
              <span className={styles.brandName}>{companyDisplayName}</span>
              {activeCompany?.name && <span className={styles.brandSub}>{appTitle}</span>}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <button
              type="button"
              className={styles.pinBtn}
              onClick={toggleSidebarPinned}
              aria-label="Pin sidebar"
              title={sidebarPinned ? 'Sidebar pinned' : 'Sidebar unpinned'}
              style={{
                background: sidebarPinned ? 'var(--color-primary-soft)' : 'transparent',
                border: '1px solid var(--color-border)',
                borderRadius: 4,
                padding: 4,
                cursor: 'pointer',
                color: sidebarPinned ? 'var(--color-primary)' : 'var(--color-text-muted)',
              }}
            >
              <Pin size={14} />
            </button>
            <button
              type="button"
              className={styles.mobileCloseBtn}
              onClick={() => setDrawerOpen(false)}
              aria-label={t.cancel}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className={styles.searchWrap}>
          <Search size={14} className={styles.searchIcon} aria-hidden="true" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t.navSearchPlaceholder}
            aria-label={t.navSearchPlaceholder}
            className={styles.searchInput}
          />
        </div>

        <nav className={styles.nav} aria-label="Main navigation">
          {filteredGroups.length === 0 ? (
            <div className={styles.navEmpty}>{t.navNoMatches}</div>
          ) : (
            filteredGroups.map((group) => {
              const isExpanded = Boolean(normalizedSearch || expandedGroups[group.groupId]);
              const subGroupTitle = lang === 'ar' ? group.subGroupAr : group.subGroup;
              return (
                <div key={group.groupId} className={styles.navGroup} data-group-id={group.groupId}>
                  <button
                    type="button"
                    className={styles.groupToggle}
                    aria-expanded={isExpanded}
                    onClick={() => toggleGroup(group.groupId)}
                  >
                    <span className={styles.groupToggleLeft}>
                      {renderIcon(group.icon, 15)}
                      <span className={styles.groupLabel}>{resolveGroupLabel(group)}</span>
                    </span>
                    <span className={styles.groupChevron}>
                      {isExpanded ? (
                        <ChevronDown size={14} aria-hidden="true" />
                      ) : lang === 'ar' ? (
                        <ChevronLeft size={14} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={14} aria-hidden="true" />
                      )}
                    </span>
                  </button>

                  {isExpanded && (
                    <div className={styles.groupItems}>
                      {subGroupTitle && <div className={styles.subGroupLabel}>{subGroupTitle}</div>}
                      {group.items.map((item) => {
                        const isActive = activePath === item.path;
                        const showSoon = item.status === 'placeholder' && !shouldHideSoon;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => handleSelectItem(item.path)}
                            className={`${styles.navLink} ${isActive ? styles.navActive : ''}`}
                            data-nav-path={item.path}
                          >
                            <span className={styles.navLinkMain}>
                              {renderIcon(item.icon, 14)}
                              <span className={styles.navLinkLabel}>{resolveMenuLabel(item)}</span>
                            </span>
                            {showSoon && <span className={styles.soonBadge}>{t.navSoonBadge}</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </nav>

        {directMode && onSwitchDirectRole && (
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', padding: '8px 0', borderTop: '1px solid var(--color-border)' }}>
            {directRoles.map((r) => (
              <Button
                key={r.role}
                variant={user.role === r.role ? 'primary' : 'secondary'}
                size="sm"
                onClick={() =>
                  onSwitchDirectRole(
                    r.role as 'SuperAdmin' | 'Manager' | 'ProjectAdmin' | 'ProjectManager' | 'Employee',
                  )
                }
              >
                {r.label}
              </Button>
            ))}
          </div>
        )}
      </aside>

      <div className={styles.main}>
        <header className={styles.topbar}>
          <div className={styles.topbarLeft}>
            <button
              type="button"
              className={styles.mobileMenuBtn}
              onClick={() => {
                if (typeof window !== 'undefined' && window.innerWidth <= 860) {
                  setDrawerOpen(true);
                } else {
                  toggleSidebarCollapse();
                }
              }}
              aria-label={t.navToggleMenu}
              title="Toggle sidebar"
            >
              <Menu size={18} aria-hidden="true" />
            </button>
            <CompanyLogo company={activeCompany} size="sm" />
            <div className={styles.topbarTitleWrap}>
              <h1 className={styles.pageHeading}>
                {currentGroup ? `${resolveGroupLabel(currentGroup)} · ${pageTitle}` : pageTitle}
              </h1>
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

            <button
              type="button"
              style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: 6, cursor: 'pointer', color: 'var(--color-text)' }}
              title="Notifications"
            >
              <Bell size={16} />
            </button>

            <ThemeSwitcher lang={lang} value={themeMode} onChange={onChangeTheme} />
            <Button variant="secondary" size="sm" onClick={onToggleLang}>
              {t.languageLabel}
            </Button>

            {/* Profile Menu Dropdown */}
            <div className={styles.profileMenuContainer} ref={profileMenuRef} style={{ position: 'relative' }}>
              <button
                type="button"
                onClick={() => setProfileDropdownOpen(!profileDropdownOpen)}
                className={styles.profileTriggerBtn}
                aria-label="Profile menu"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  background: 'var(--color-surface-subtle)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-md)',
                  padding: '4px 10px 4px 4px',
                  cursor: 'pointer',
                }}
              >
                <EmployeeAvatar
                  name={user.fullName}
                  photoUrl={user.processedPhotoUrl}
                  photoStatus={user.photoStatus}
                  size="sm"
                />
                <span className={styles.profileTriggerName} style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-text)' }}>
                  {user.fullName}
                </span>
                <ChevronDown size={14} style={{ color: 'var(--color-text-muted)' }} />
              </button>

              {profileDropdownOpen && (
                <div
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 6px)',
                    right: 0,
                    minWidth: 200,
                    backgroundColor: 'var(--color-surface)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    boxShadow: 'var(--color-shadow-panel)',
                    zIndex: 100,
                    display: 'flex',
                    flexDirection: 'column',
                    padding: 4,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setProfileDropdownOpen(false);
                      onNavigate('/my-space/profile');
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '8px 12px',
                      background: 'none',
                      border: 'none',
                      borderRadius: 4,
                      textAlign: 'left',
                      fontSize: 13,
                      cursor: 'pointer',
                      color: 'var(--color-text)',
                    }}
                  >
                    <User size={15} />
                    <span>{isAr ? 'ملفي الشخصي' : 'My profile'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setProfileDropdownOpen(false);
                      onLogout();
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '8px 12px',
                      background: 'none',
                      border: 'none',
                      borderRadius: 4,
                      textAlign: 'left',
                      fontSize: 13,
                      cursor: 'pointer',
                      color: 'var(--color-text)',
                    }}
                  >
                    <Repeat size={15} />
                    <span>{isAr ? 'تبديل الحساب' : 'Switch account'}</span>
                  </button>

                  <div style={{ height: 1, backgroundColor: 'var(--color-border)', margin: '4px 0' }} />

                  <button
                    type="button"
                    onClick={() => {
                      setProfileDropdownOpen(false);
                      onLogout();
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '8px 12px',
                      background: 'none',
                      border: 'none',
                      borderRadius: 4,
                      textAlign: 'left',
                      fontSize: 13,
                      cursor: 'pointer',
                      color: 'var(--color-danger)',
                      fontWeight: 600,
                    }}
                  >
                    <LogOut size={15} />
                    <span>{isAr ? 'تسجيل الخروج' : 'Sign out'}</span>
                  </button>
                </div>
              )}
            </div>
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
