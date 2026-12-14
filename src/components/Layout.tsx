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
  Presentation,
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
import { api } from '../api/client';
import { translations, type Lang } from '../i18n/translations';
import type {
  Company,
  ConnectionHealthState,
  LiveConnectionsStatusDTO,
  MaintenanceStatusDTO,
  MenuEntry,
  MenuGroupDTO,
  Principal,
  Role,
  ThemeMode,
  WorkflowNotificationDTO,
} from '../types/api';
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
  maintenance?: MaintenanceStatusDTO | null;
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

function isMenuItemActive(itemPath: string, activePath: string): boolean {
  if (itemPath === activePath) return true;
  if (itemPath === '/teams/employees' && activePath.startsWith('/teams/employees/')) return true;
  if (itemPath === '/settings/company-profile' && activePath.startsWith('/settings/company-profile/')) return true;
  if (itemPath === '/settings/email' && activePath.startsWith('/settings/email/')) return true;
  if (itemPath === '/settings/roles-access' && activePath.startsWith('/settings/roles-access/')) return true;
  if (itemPath === '/assets/handover' && activePath.startsWith('/assets/handover/')) return true;
  if (itemPath === '/assets/list' && activePath.startsWith('/assets/detail/')) return true;
  return false;
}

function renderIcon(iconName: string | undefined, size = 15, strokeWidth = 1.85) {
  switch (iconName) {
    case 'users':
      return <Users size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'userPlus':
      return <UserPlus size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'userCheck':
      return <UserCheck size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'userMinus':
      return <UserMinus size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'clock':
      return <Clock size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'layoutDashboard':
      return <LayoutDashboard size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'listChecks':
      return <ListChecks size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'fileCheck':
      return <FileCheck2 size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'fileText':
      return <FileText size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'fileSignature':
      return <FileSignature size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'fingerprint':
      return <Fingerprint size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'alertTriangle':
      return <AlertTriangle size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'logOut':
      return <LogOut size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'barChart':
      return <BarChart3 size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'sliders':
      return <SlidersHorizontal size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'calendar':
    case 'calendarDays':
      return <CalendarDays size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'calendarPlus':
      return <CalendarPlus size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'clipboardCheck':
      return <ClipboardCheck size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'clipboardList':
      return <ClipboardList size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'layers':
      return <Layers size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'scale':
      return <Scale size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'ban':
      return <Ban size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'wallet':
      return <Wallet size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'receipt':
      return <Receipt size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'banknote':
      return <Banknote size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'creditCard':
      return <CreditCard size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'badgeAlert':
      return <BadgeAlert size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'folderKanban':
      return <FolderKanban size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'table':
      return <Table2 size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'checkSquare':
      return <CheckSquare size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'package':
      return <Package size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'building':
      return <Building2 size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'share2':
      return <Share2 size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'history':
      return <History size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'settings':
      return <Settings size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'mapPin':
      return <MapPin size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'mail':
      return <Mail size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'shield':
      return <ShieldCheck size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'refreshCw':
      return <RefreshCw size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'rotateCcw':
      return <RotateCcw size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'fileSpreadsheet':
      return <FileSpreadsheet size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'userCog':
      return <UserCog size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'lock':
      return <Lock size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'database':
      return <Database size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'smartphone':
      return <Smartphone size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'presentation':
      return <Presentation size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
    default:
      return <FileCheck2 size={size} strokeWidth={strokeWidth} aria-hidden="true" />;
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

interface FlyoutAnchor {
  groupId: string;
  top: number;
  left?: number;
  right?: number;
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
  maintenance,
  activePath,
  onNavigate,
  companies,
  activeCompanyId,
  onSelectCompany,
  directMode,
  onSwitchDirectRole,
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
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifError, setNotifError] = useState('');
  const [notifications, setNotifications] = useState<WorkflowNotificationDTO[]>([]);
  const [liveStatus, setLiveStatus] = useState<LiveConnectionsStatusDTO | null>(null);

  const profileMenuRef = useRef<HTMLDivElement>(null);
  const notifContainerRef = useRef<HTMLDivElement>(null);
  const flyoutPanelRef = useRef<HTMLDivElement>(null);
  const sidebarNavRef = useRef<HTMLElement>(null);
  const flyoutCloseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (user.role !== 'SuperAdmin') {
      setLiveStatus(null);
      return;
    }
    let cancelled = false;
    const fetchLive = async () => {
      try {
        const res = await api.getLiveConnectionsStatus();
        if (!cancelled) setLiveStatus(res);
      } catch {
        // Keep last snapshot cleanly
      }
    };
    void fetchLive();
    const timer = window.setInterval(() => {
      void fetchLive();
    }, 20_000);
    const onUpdated = () => {
      void fetchLive();
    };
    window.addEventListener('sa:connections-updated', onUpdated);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('sa:connections-updated', onUpdated);
    };
  }, [user.role, user.userId]);

  const sidebarCollapsedKey = `sa_sidebar_collapsed_${user.userId}`;

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(sidebarCollapsedKey) === 'true';
    } catch {
      return false;
    }
  });

  function toggleSidebarCollapse() {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(sidebarCollapsedKey, String(next));
      } catch {}
      setFlyoutAnchor(null);
      return next;
    });
  }

  const [flyoutAnchor, setFlyoutAnchor] = useState<FlyoutAnchor | null>(null);

  function cancelFlyoutClose() {
    if (flyoutCloseTimerRef.current !== null) {
      window.clearTimeout(flyoutCloseTimerRef.current);
      flyoutCloseTimerRef.current = null;
    }
  }

  function scheduleFlyoutClose() {
    cancelFlyoutClose();
    flyoutCloseTimerRef.current = window.setTimeout(() => {
      setFlyoutAnchor(null);
    }, 150);
  }

  function openFlyoutForElement(groupId: string, triggerEl: HTMLElement | null) {
    if (!triggerEl) return;
    cancelFlyoutClose();
    const rect = triggerEl.getBoundingClientRect();
    const rtl = isAr || (typeof document !== 'undefined' && document.dir === 'rtl');
    const estimatedMaxHeight = 360;
    const clampedTop = Math.max(12, Math.min(rect.top, Math.max(12, window.innerHeight - estimatedMaxHeight - 12)));
    if (rtl) {
      setFlyoutAnchor({
        groupId,
        top: clampedTop,
        right: Math.max(8, window.innerWidth - rect.left + 8),
      });
    } else {
      setFlyoutAnchor({
        groupId,
        top: clampedTop,
        left: Math.min(rect.right + 8, Math.max(8, window.innerWidth - 260)),
      });
    }
  }

  useEffect(() => {
    return () => {
      cancelFlyoutClose();
    };
  }, []);

  useEffect(() => {
    function handleOutsidePointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (profileMenuRef.current && !profileMenuRef.current.contains(target)) {
        setProfileDropdownOpen(false);
      }
      if (notifContainerRef.current && !notifContainerRef.current.contains(target)) {
        setNotifOpen(false);
      }
      if (
        flyoutPanelRef.current &&
        !flyoutPanelRef.current.contains(target) &&
        (!sidebarNavRef.current || !sidebarNavRef.current.contains(target))
      ) {
        setFlyoutAnchor(null);
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setFlyoutAnchor(null);
        setProfileDropdownOpen(false);
        setNotifOpen(false);
      }
    }
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  async function loadNotifications() {
    setNotifLoading(true);
    setNotifError('');
    try {
      const res = await api.workflowNotifications();
      setNotifications(res.items || []);
    } catch (err) {
      setNotifError(err instanceof Error ? err.message : 'Unable to load notifications');
    } finally {
      setNotifLoading(false);
    }
  }

  function toggleNotifPopover() {
    setNotifOpen((prev) => {
      const next = !prev;
      if (next) {
        void loadNotifications();
      }
      return next;
    });
  }

  function handleNotificationClick(item: WorkflowNotificationDTO) {
    setNotifOpen(false);
    if (item.category === 'field_activity') {
      onNavigate('/attendance/field-activities');
    } else if (item.category === 'approval') {
      onNavigate('/attendance/daily-approvals');
    } else if (item.category === 'photo') {
      onNavigate('/teams/photo-reviews');
    }
  }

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
    const activeGroup = groups.find((g) => g.items.some((item) => isMenuItemActive(item.path, activePath)));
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

  const currentEntry = menu.find((m) => isMenuItemActive(m.path, activePath));
  const currentGroup = groups.find((g) => g.items.some((m) => isMenuItemActive(m.path, activePath)));
  const canViewPresentation =
    !maintenance?.active &&
    ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'].includes(user.role) &&
    (user.permissions.includes('*') || user.permissions.includes('companies:read'));
  const presentationLabel = lang === 'ar' ? 'العرض التقديمي للإدارة' : 'Management Presentation';
  const isPresentationActive = activePath === '/management-presentation';
  const pageTitle = isPresentationActive
    ? presentationLabel
    : currentEntry
      ? resolveMenuLabel(currentEntry)
      : appTitle;
  const companyDisplayName =
    lang === 'ar' && activeCompany?.nameAr ? activeCompany.nameAr : activeCompany?.name || appTitle;

  const activeFlyoutGroup = useMemo(
    () => (sidebarCollapsed && flyoutAnchor ? groups.find((g) => g.groupId === flyoutAnchor.groupId) ?? null : null),
    [sidebarCollapsed, flyoutAnchor, groups],
  );

  function handleSelectItem(path: string) {
    setDrawerOpen(false);
    setFlyoutAnchor(null);
    onNavigate(path);
  }

  const directRoles: Array<{ role: Role; label: string }> = [
    { role: 'SuperAdmin', label: 'Admin' },
    { role: 'ProjectAdmin', label: 'P.Admin' },
    { role: 'Manager', label: 'Manager' },
    { role: 'Employee', label: 'Employee' },
  ];

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div className={styles.shell}>
      {drawerOpen && (
        <div
          className={styles.drawerBackdrop}
          onClick={() => setDrawerOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside
        className={`${styles.sidebar} ${sidebarCollapsed ? styles.sidebarCollapsedRail : ''} ${drawerOpen ? styles.sidebarOpen : ''}`}
      >
        <div className={styles.brandRow}>
          <div
            className={styles.brand}
            onClick={() => sidebarCollapsed && toggleSidebarCollapse()}
            style={{ cursor: sidebarCollapsed ? 'pointer' : 'default' }}
            title={sidebarCollapsed ? (isAr ? 'توسيع القائمة' : 'Expand sidebar') : undefined}
          >
            <CompanyLogo company={activeCompany} size="sm" />
            {!sidebarCollapsed && (
              <div className={styles.brandText}>
                <span className={styles.brandName}>{companyDisplayName}</span>
                <span className={styles.brandSub}>{isAr ? 'مساحة العمل · Workspace' : 'Workspace'}</span>
              </div>
            )}
          </div>
          <button
            type="button"
            className={styles.mobileCloseBtn}
            onClick={() => setDrawerOpen(false)}
            aria-label={t.cancel}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {!sidebarCollapsed && (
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
        )}

        <nav ref={sidebarNavRef} className={styles.nav} aria-label="Main navigation">
          {filteredGroups.length === 0 ? (
            !sidebarCollapsed && <div className={styles.navEmpty}>{t.navNoMatches}</div>
          ) : (
            filteredGroups.map((group) => {
              const groupLabel = resolveGroupLabel(group);
              const isExpanded = Boolean(normalizedSearch || expandedGroups[group.groupId]);
              const subGroupTitle = lang === 'ar' ? group.subGroupAr : group.subGroup;
              const groupActive = group.items.some((i) => isMenuItemActive(i.path, activePath));

              if (sidebarCollapsed) {
                const flyoutOpen = flyoutAnchor?.groupId === group.groupId;
                return (
                  <div
                    key={group.groupId}
                    className={styles.railGroupContainer}
                    onMouseEnter={(e) => {
                      const btn = e.currentTarget.querySelector('button');
                      openFlyoutForElement(group.groupId, btn);
                    }}
                    onMouseLeave={scheduleFlyoutClose}
                  >
                    <button
                      type="button"
                      className={`${styles.railGroupBtn} ${groupActive ? styles.railGroupActive : ''} ${flyoutOpen ? styles.railGroupHovered : ''}`}
                      title={groupLabel}
                      aria-label={groupLabel}
                      aria-expanded={flyoutOpen}
                      aria-haspopup="menu"
                      data-rail-group={group.groupId}
                      onClick={(e) => {
                        if (flyoutOpen) {
                          setFlyoutAnchor(null);
                        } else {
                          openFlyoutForElement(group.groupId, e.currentTarget);
                        }
                      }}
                    >
                      {renderIcon(group.icon || group.items[0]?.icon, 20, 2)}
                    </button>
                  </div>
                );
              }

              return (
                <div key={group.groupId} className={styles.navGroup} data-group-id={group.groupId}>
                  <button
                    type="button"
                    className={styles.groupToggle}
                    aria-expanded={isExpanded}
                    onClick={() => toggleGroup(group.groupId)}
                  >
                    <span className={styles.groupToggleLeft}>
                      {renderIcon(group.icon, 16)}
                      <span className={styles.groupLabel}>{groupLabel}</span>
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
                        const isActive = isMenuItemActive(item.path, activePath);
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

        {!sidebarCollapsed &&
          canViewPresentation &&
          (!normalizedSearch ||
            'management presentation العرض التقديمي للإدارة'.includes(normalizedSearch)) && (
            <div style={{ padding: '6px 10px', borderTop: '1px solid var(--color-border)' }}>
              <button
                type="button"
                onClick={() => handleSelectItem('/management-presentation')}
                className={`${styles.navLink} ${isPresentationActive ? styles.navActive : ''}`}
                data-nav-path="/management-presentation"
                style={{ width: '100%' }}
              >
                <span className={styles.navLinkMain}>
                  <Presentation size={14} strokeWidth={1.85} aria-hidden="true" />
                  <span className={styles.navLinkLabel}>{presentationLabel}</span>
                </span>
              </button>
            </div>
          )}

        {sidebarCollapsed && canViewPresentation && (
          <div style={{ display: 'flex', justifyContent: 'center', paddingBottom: 6 }}>
            <button
              type="button"
              className={`${styles.railGroupBtn} ${isPresentationActive ? styles.railGroupActive : ''}`}
              title={presentationLabel}
              aria-label={presentationLabel}
              onClick={() => handleSelectItem('/management-presentation')}
              data-nav-path="/management-presentation"
            >
              <Presentation size={19} strokeWidth={1.9} aria-hidden="true" />
            </button>
          </div>
        )}

        {sidebarCollapsed && (
          <div className={styles.railFooter}>
            <button
              type="button"
              className={styles.railExpandBtn}
              onClick={toggleSidebarCollapse}
              title={isAr ? 'توسيع الشريط الجانبي' : 'Expand sidebar'}
              aria-label={isAr ? 'توسيع الشريط الجانبي' : 'Expand sidebar'}
            >
              {isAr ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
            </button>
          </div>
        )}

        {!sidebarCollapsed && directMode && onSwitchDirectRole && (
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

      {/* Non-clipped fixed-position fly-out menu for collapsed sidebar rail */}
      {sidebarCollapsed && activeFlyoutGroup && flyoutAnchor && (
        <div
          ref={flyoutPanelRef}
          className={styles.railFlyout}
          role="menu"
          aria-label={resolveGroupLabel(activeFlyoutGroup)}
          onMouseEnter={cancelFlyoutClose}
          onMouseLeave={scheduleFlyoutClose}
          style={{
            top: flyoutAnchor.top,
            ...(flyoutAnchor.left !== undefined ? { left: flyoutAnchor.left } : {}),
            ...(flyoutAnchor.right !== undefined ? { right: flyoutAnchor.right } : {}),
          }}
        >
          <div className={styles.railFlyoutHeader}>
            <span className={styles.railFlyoutHeaderIcon}>{renderIcon(activeFlyoutGroup.icon, 15, 2)}</span>
            <span className={styles.railFlyoutTitle}>{resolveGroupLabel(activeFlyoutGroup)}</span>
          </div>
          <div className={styles.railFlyoutList}>
            {activeFlyoutGroup.items.map((item) => {
              const isActive = isMenuItemActive(item.path, activePath);
              const showSoon = item.status === 'placeholder' && !shouldHideSoon;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  onClick={() => handleSelectItem(item.path)}
                  className={`${styles.railFlyoutItem} ${isActive ? styles.navActive : ''}`}
                  data-flyout-path={item.path}
                >
                  {renderIcon(item.icon, 15)}
                  <span className={styles.railFlyoutItemLabel}>{resolveMenuLabel(item)}</span>
                  {showSoon && <span className={styles.soonBadge}>{t.navSoonBadge}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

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
              title={isAr ? 'طي/توسيع القائمة' : 'Toggle sidebar'}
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

            {user.role === 'SuperAdmin' && liveStatus && (
              <HeaderConnectionDots
                isAr={isAr}
                status={liveStatus}
                onOpenConnections={() => onNavigate('/settings/data-connections')}
              />
            )}

            <div className={styles.notifContainer} ref={notifContainerRef}>
              <button
                type="button"
                className={styles.notifTriggerBtn}
                onClick={toggleNotifPopover}
                aria-label={isAr ? 'الإشعارات' : 'Notifications'}
                aria-expanded={notifOpen}
                title={isAr ? 'الإشعارات' : 'Notifications'}
              >
                <Bell size={16} aria-hidden="true" />
                {unreadCount > 0 && (
                  <span className={styles.notifBadge} aria-label={`${unreadCount} unread`}>
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className={styles.notifPopover} role="dialog" aria-label={isAr ? 'الإشعارات' : 'Notifications'}>
                  <div className={styles.notifPopoverHead}>
                    <span>{isAr ? 'إشعارات سير العمل' : 'Workflow notifications'}</span>
                    <button
                      type="button"
                      className={styles.notifRefreshBtn}
                      onClick={() => void loadNotifications()}
                      aria-label={isAr ? 'تحديث' : 'Refresh'}
                    >
                      <RefreshCw size={13} />
                    </button>
                  </div>
                  <div className={styles.notifPopoverBody}>
                    {notifLoading ? (
                      <div className={styles.notifEmpty}>{isAr ? 'جارٍ التحميل...' : 'Loading...'}</div>
                    ) : notifError ? (
                      <div className={styles.notifEmpty}>{notifError}</div>
                    ) : notifications.length === 0 ? (
                      <div className={styles.notifEmpty}>
                        {isAr ? 'لا توجد إشعارات حالياً.' : 'No notifications right now.'}
                      </div>
                    ) : (
                      notifications.slice(0, 12).map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          className={`${styles.notifItem} ${!n.read ? styles.notifItemUnread : ''}`}
                          onClick={() => handleNotificationClick(n)}
                        >
                          <div className={styles.notifItemTitle}>{n.title}</div>
                          <div className={styles.notifItemMsg}>{n.message}</div>
                          <div className={styles.notifItemTime}>
                            {new Date(n.createdAtUtc).toLocaleString()}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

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
                    insetInlineEnd: 0,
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
                      textAlign: 'start',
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
                      textAlign: 'start',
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
                      textAlign: 'start',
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

        {maintenance?.active && (
          <div className={styles.maintenanceBanner} role="alert" data-testid="maintenance-banner">
            <div className={styles.maintenanceBannerText}>
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <strong>{isAr ? 'وضع الصيانة نشط:' : 'Maintenance mode active:'}</strong>{' '}
                <span>
                  {maintenance.message ||
                    (isAr
                      ? 'يلزم إكمال ترحيل قاعدة البيانات أو تسجيل خط الأساس.'
                      : 'Database migrations or schema baseline must be completed before normal access resumes.')}
                </span>
              </div>
            </div>
            {user.role === 'SuperAdmin' && (
              <div className={styles.maintenanceBannerActions}>
                <Button size="sm" onClick={() => onNavigate('/system/updates')}>
                  {isAr ? 'تشغيل الترحيلات' : 'Run migrations'}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => onNavigate('/settings/data-connections')}>
                  {isAr ? 'اتصالات البيانات' : 'Data Connections'}
                </Button>
              </div>
            )}
          </div>
        )}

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

function dotClassForStatus(status: ConnectionHealthState): string {
  if (status === 'connected') return styles.dotConnected;
  if (status === 'degraded') return styles.dotDegraded;
  if (status === 'error') return styles.dotError;
  return styles.dotOff;
}

function formatChipLabel(label: string, isAr: boolean): string {
  if (!isAr) return label;
  if (label === 'Redis cache') return 'ذاكرة Redis المؤقتة';
  if (label === 'Memory') return 'الذاكرة';
  return label;
}

function formatStateText(
  status: ConnectionHealthState,
  isAr: boolean,
  stateLabel?: string,
): string {
  if (stateLabel === 'Cache off') return isAr ? 'التخزين المؤقت متوقف' : 'Cache off';
  if (status === 'connected') return isAr ? 'متصل' : 'Connected';
  if (status === 'degraded') return isAr ? 'بطيء' : 'Slow';
  if (status === 'error') return isAr ? 'خطأ' : 'Error';
  return isAr ? 'غير مهيأ' : 'Not configured';
}

function HeaderConnectionDots({
  isAr,
  status,
  onOpenConnections,
}: {
  isAr: boolean;
  status: LiveConnectionsStatusDTO;
  onOpenConnections: () => void;
}) {
  const db = status.primaryDb;
  const cache = status.cache;
  const cacheEnabled = status.items?.redis?.enabled !== false && cache.stateLabel !== 'Cache off';
  const dbEngine = formatChipLabel(db.label, isAr);
  const cacheEngine = formatChipLabel(cache.label, isAr);
  const dbState = formatStateText(db.status, isAr, db.stateLabel);
  const cacheState = formatStateText(cache.status, isAr, cache.stateLabel);

  const dbTitle = `${dbEngine}: ${dbState}${db.databaseName ? ` · ${db.databaseName}` : ''}${db.latencyMs != null ? ` · ${db.latencyMs}ms` : ''}`;
  const cacheTitle = `${cacheEngine}: ${cacheState}${cache.latencyMs != null ? ` · ${cache.latencyMs}ms` : ''}${cache.hitRate != null && cacheEnabled ? ` · ${cache.hitRate}% hit` : ''}`;
  const combinedTitle = `${dbTitle} | ${cacheTitle}`;

  return (
    <div className={styles.connDotsWrap}>
      <button
        type="button"
        className={styles.connDotsTrigger}
        onClick={onOpenConnections}
        title={combinedTitle}
        aria-label={combinedTitle}
        data-testid="header-connection-dots"
      >
        <span className={styles.connDotPair}>
          <span className={`${styles.connDot} ${dotClassForStatus(db.status)}`} aria-hidden="true" />
          <span className={`${styles.connDot} ${dotClassForStatus(cache.status)}`} aria-hidden="true" />
        </span>
      </button>

      <div className={styles.connTooltip} role="tooltip">
        <div className={styles.connTooltipRow}>
          <span className={`${styles.connDot} ${dotClassForStatus(db.status)}`} style={{ marginTop: 4 }} aria-hidden="true" />
          <div className={styles.connTooltipText}>
            <span className={styles.connTooltipTitle}>
              {dbEngine} · {dbState}
              {db.live ? (isAr ? ' · مباشر' : ' · Live') : ''}
            </span>
            <span className={styles.connTooltipSub}>
              {[
                db.databaseName,
                db.latencyMs != null ? `${db.latencyMs} ms` : null,
                db.serverVersion,
                db.status === 'error' && db.errorType ? db.errorType : null,
                db.usingFallback ? (isAr ? 'وضع احتياطي' : 'Using fallback') : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
        </div>

        <div className={styles.connTooltipRow}>
          <span className={`${styles.connDot} ${dotClassForStatus(cache.status)}`} style={{ marginTop: 4 }} aria-hidden="true" />
          <div className={styles.connTooltipText}>
            <span className={styles.connTooltipTitle}>
              {cacheEngine} · {cacheState}
              {cache.live ? (isAr ? ' · مباشر' : ' · Live') : ''}
            </span>
            <span className={styles.connTooltipSub}>
              {cacheEnabled
                ? [
                    cache.latencyMs != null ? `${cache.latencyMs} ms` : null,
                    cache.hitRate != null ? `${cache.hitRate}% ${isAr ? 'إصابة' : 'hit rate'}` : null,
                    cache.status === 'error' && cache.errorType ? cache.errorType : null,
                    cache.usingFallback ? (isAr ? 'وضع احتياطي' : 'Using fallback') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || (isAr ? 'جارٍ التهيئة' : 'Initializing')
                : isAr
                  ? 'التخزين المؤقت متوقف'
                  : 'Cache off'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

