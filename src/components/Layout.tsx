import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  BadgeAlert,
  Ban,
  Banknote,
  BarChart3,
  Bell,
  Building2,
  CalendarDays,
  CalendarPlus,
  CheckSquare,
  ChevronDown,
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
  HelpCircle,
  History,
  Layers,
  LayoutDashboard,
  ListChecks,
  Lock,
  LogOut,
  Mail,
  MapPin,
  Monitor,
  Moon,
  MoreHorizontal,
  Package,
  Plus,
  Presentation,
  Receipt,
  RefreshCw,
  Repeat,
  RotateCcw,
  Scale,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Table2,
  User,
  UserCheck,
  UserCog,
  UserMinus,
  UserPlus,
  Users,
  Wallet,
} from 'lucide-react';
import { api } from '../api/client';
import { translations, type Lang } from '../i18n/translations';
import type {
  AttendanceRecord,
  Company,
  ConnectionHealthState,
  EmployeeDTO,
  LiveConnectionsStatusDTO,
  MaintenanceStatusDTO,
  MenuEntry,
  MenuGroupDTO,
  Principal,
  Role,
  ThemeMode,
  WorkSite,
  WorkflowNotificationDTO,
} from '../types/api';
import { CompanyLogo } from './CompanyLogo';
import { EmployeeAvatar } from './EmployeeAvatar';
import { ThemeSwitcher } from './ThemeSwitcher';
import { Button } from './ui/Button';
import { SideDrawer } from './ui/SideDrawer';
import { SA_EASE, SA_FAST } from './ui/motionPrimitives';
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
  workSites?: WorkSite[];
  employees?: EmployeeDTO[];
  attendance?: AttendanceRecord[];
  activeProjectId?: string;
  onSelectProject?: (projectId: string) => void;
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

function renderIcon(iconName: string | undefined, size = 16, strokeWidth = 1.85) {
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

function getInitials(label: string): string {
  const parts = (label || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'PR';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
}

function dotClassForStatus(status: ConnectionHealthState): string {
  if (status === 'connected') return styles.dotConnected;
  if (status === 'degraded') return styles.dotDegraded;
  if (status === 'error') return styles.dotError;
  return styles.dotOff;
}

const MAX_PRIMARY_NAV_GROUPS = 7;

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
  workSites = [],
  employees = [],
  attendance = [],
  activeProjectId = '',
  onSelectProject,
  directMode,
  onSwitchDirectRole,
  onOpenSecurity,
  onOpenPhoto,
  onLogout,
  children,
}: LayoutProps) {
  const t = translations[lang];
  const isAr = lang === 'ar';
  const reduced = useReducedMotion();
  const activeCompany = companies.find((c) => c.id === activeCompanyId);
  const appTitle = activeCompany?.appName || t.appName;
  const companyDisplayName =
    isAr && activeCompany?.nameAr ? activeCompany.nameAr : activeCompany?.name || appTitle;
  const shouldHideSoon = Boolean(hideSoonBadges ?? activeCompany?.hideSoonBadges);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifError, setNotifError] = useState('');
  const [notifications, setNotifications] = useState<WorkflowNotificationDTO[]>([]);
  const [liveStatus, setLiveStatus] = useState<LiveConnectionsStatusDTO | null>(null);
  const [localProjectId, setLocalProjectId] = useState(activeProjectId);

  const effectiveProjectId = onSelectProject ? activeProjectId : localProjectId;
  const handlePickProject = (nextId: string) => {
    setLocalProjectId(nextId);
    onSelectProject?.(nextId);
  };

  const searchRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const timer = window.setTimeout(() => {
      const first = moreRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
      first?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [moreOpen]);

  function handleMoreMenuKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    );
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(idx + 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(idx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setMoreOpen(false);
      moreTriggerRef.current?.focus();
    }
  }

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
    const timer = window.setInterval(() => void fetchLive(), 30_000);
    const onUpdated = () => void fetchLive();
    window.addEventListener('sa:connections-updated', onUpdated);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('sa:connections-updated', onUpdated);
    };
  }, [user.role, user.userId]);

  // Load initial unread notifications count once for the red dot
  useEffect(() => {
    let cancelled = false;
    api
      .workflowNotifications()
      .then((res) => {
        if (!cancelled) setNotifications(res.items || []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeCompanyId, user.userId]);

  useEffect(() => {
    function handleOutside(e: PointerEvent) {
      const target = e.target as Node;
      if (searchRef.current && !searchRef.current.contains(target)) setSearchOpen(false);
      if (moreRef.current && !moreRef.current.contains(target)) setMoreOpen(false);
      if (notifRef.current && !notifRef.current.contains(target)) setNotifOpen(false);
      if (profileRef.current && !profileRef.current.contains(target)) setProfileOpen(false);
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        const wasMoreOpen = moreOpen;
        setSearchOpen(false);
        setMoreOpen(false);
        setNotifOpen(false);
        setProfileOpen(false);
        setHelpOpen(false);
        setMobileMoreOpen(false);
        if (wasMoreOpen) moreTriggerRef.current?.focus();
      }
    }
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [moreOpen]);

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

  const primaryGroups = useMemo(() => groups.slice(0, MAX_PRIMARY_NAV_GROUPS), [groups]);
  const overflowGroups = useMemo(() => groups.slice(MAX_PRIMARY_NAV_GROUPS), [groups]);

  const resolveMenuLabel = (item: MenuEntry) => (isAr ? item.labelAr : item.labelEn);
  const resolveGroupLabel = (g: MenuGroupDTO) => (isAr ? g.labelAr : g.labelEn);

  const currentEntry = menu.find((m) => isMenuItemActive(m.path, activePath));
  const currentGroup = groups.find((g) => g.items.some((m) => isMenuItemActive(m.path, activePath)));

  const canViewPresentation =
    !maintenance?.active &&
    ['SuperAdmin', 'CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager'].includes(user.role) &&
    (user.permissions.includes('*') || user.permissions.includes('companies:read'));
  const presentationLabel = isAr ? 'العرض التقديمي للإدارة' : 'Management Presentation';
  const isPresentationActive = activePath === '/management-presentation';

  const activeTitle = isPresentationActive
    ? presentationLabel
    : currentEntry
      ? resolveMenuLabel(currentEntry)
      : appTitle;
  const activeSubtitle = isPresentationActive
    ? isAr
      ? 'ملخص عرض جاهز للتصدير للإدارة التنفيذية'
      : 'Executive briefing deck and export summary'
    : currentGroup
      ? `${resolveGroupLabel(currentGroup)} · ${companyDisplayName}`
      : companyDisplayName;

  // Projects the current user is allowed to see
  const allowedProjects = useMemo(() => {
    if (
      user.role === 'SuperAdmin' ||
      user.role === 'CompanyAdmin' ||
      user.projectScope === 'all' ||
      !user.assignedProjectIds ||
      user.assignedProjectIds.length === 0
    ) {
      return workSites;
    }
    const allowedSet = new Set(user.assignedProjectIds);
    return workSites.filter((ws) => allowedSet.has(ws.id));
  }, [workSites, user.role, user.projectScope, user.assignedProjectIds]);

  // Real count of users with check-in activity today per project
  const onShiftByProject = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const map = new Map<string, Set<string>>();
    for (const rec of attendance) {
      if (!rec.workSiteId) continue;
      if ((rec.checkInUtc || '').slice(0, 10) !== today && rec.workDateLocal !== today) continue;
      if (!map.has(rec.workSiteId)) map.set(rec.workSiteId, new Set());
      map.get(rec.workSiteId)!.add(rec.employeeId);
    }
    return map;
  }, [attendance]);

  const unreadCount = notifications.filter((n) => !n.read).length;

  // Real count badges for group second-row tabs where a real count exists
  const getTabCount = (itemPath: string): number | undefined => {
    if (itemPath === '/teams/employees' && employees.length > 0) return employees.length;
    if ((itemPath === '/worksites' || itemPath === '/settings/work-sites-geofences') && allowedProjects.length > 0) {
      return allowedProjects.length;
    }
    if (itemPath === '/attendance/daily-approvals') {
      const pending = attendance.filter((a) => a.approvalStatus === 'pending_review').length;
      return pending > 0 ? pending : undefined;
    }
    if (itemPath === '/attendance/field-activities') {
      const c = notifications.filter((n) => n.category === 'field_activity' && !n.read).length;
      return c > 0 ? c : undefined;
    }
    if (itemPath === '/teams/photo-reviews') {
      const c = notifications.filter((n) => n.category === 'photo' && !n.read).length;
      return c > 0 ? c : undefined;
    }
    return undefined;
  };

  // Search results across allowed menu items
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const searchResults = useMemo(() => {
    const list = menu.filter((item) => {
      if (!normalizedSearch) return true;
      return (
        item.labelEn.toLowerCase().includes(normalizedSearch) ||
        item.labelAr.toLowerCase().includes(normalizedSearch) ||
        (item.groupLabelEn || '').toLowerCase().includes(normalizedSearch) ||
        item.path.toLowerCase().includes(normalizedSearch)
      );
    });
    return list.slice(0, 14);
  }, [menu, normalizedSearch]);

  const cycleTheme = () => {
    const next: ThemeMode = themeMode === 'light' ? 'dark' : themeMode === 'dark' ? 'system' : 'light';
    onChangeTheme(next);
  };

  const quickAddPath = menu.some((m) => m.path === '/teams/employees')
    ? '/teams/employees'
    : menu.some((m) => m.path === '/worksites' || m.path === '/settings/work-sites-geofences')
      ? menu.find((m) => m.path === '/worksites' || m.path === '/settings/work-sites-geofences')!.path
      : menu[0]?.path || '/';

  const homePath = user.role === 'Employee' ? '/attendance/my' : '/attendance/dashboard';
  const mobilePrimaryGroups = groups.slice(0, 4);
  const directRoles: Array<{ role: Role; label: string }> = [
    { role: 'SuperAdmin', label: 'Admin' },
    { role: 'ProjectAdmin', label: 'P.Admin' },
    { role: 'Manager', label: 'Manager' },
    { role: 'Employee', label: 'Employee' },
  ];

  const handleGroupClick = (g: MenuGroupDTO) => {
    const target = g.items[0];
    if (target) {
      setMoreOpen(false);
      setMobileMoreOpen(false);
      onNavigate(target.path);
    }
  };

  const showMorePill = overflowGroups.length > 0 || canViewPresentation;
  const isOverflowActive =
    isPresentationActive ||
    overflowGroups.some((g) => g.items.some((item) => isMenuItemActive(item.path, activePath)));

  return (
    <div className={styles.shell}>
      {/* Floating Rounded Pill Top Bar */}
      <header className={styles.topBarWrap}>
        <div className={styles.topBar}>
          {/* Start: Logo & App Name */}
          <button
            type="button"
            className={styles.brandBtn}
            onClick={() => onNavigate(homePath)}
            title={companyDisplayName}
          >
            <CompanyLogo company={activeCompany} size="sm" />
            <span className={styles.brandText}>
              <span className={styles.brandName}>{appTitle}</span>
              <span className={styles.brandSub}>{companyDisplayName}</span>
            </span>
          </button>

          {/* Centre: Floating Rounded Pill Nav */}
          <nav className={styles.centerNav} aria-label={isAr ? 'التنقل الرئيسي' : 'Main navigation'}>
            <div className={styles.navScrollTrack}>
              {primaryGroups.map((g) => {
                const gActive = g.items.some((item) => isMenuItemActive(item.path, activePath));
                const label = resolveGroupLabel(g);
                return (
                  <button
                    key={g.groupId}
                    type="button"
                    onClick={() => handleGroupClick(g)}
                    className={`${styles.navPillBtn} ${gActive ? styles.navPillBtnActive : ''}`}
                    aria-current={gActive ? 'page' : undefined}
                    data-nav-group={g.groupId}
                  >
                    {gActive && (
                      <motion.span
                        layoutId="sa-top-nav-active-pill"
                        className={styles.navPillActiveBg}
                        transition={{ duration: reduced ? 0 : SA_FAST + 0.04, ease: SA_EASE }}
                        aria-hidden="true"
                      />
                    )}
                    <span className={styles.navPillContent}>
                      {gActive && renderIcon(g.icon || g.items[0]?.icon, 15, 2)}
                      <span>{label}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            {showMorePill && (
              <div className={styles.moreWrap} ref={moreRef}>
                <button
                  ref={moreTriggerRef}
                  type="button"
                  onClick={() => {
                    setMoreOpen((v) => !v);
                    setSearchOpen(false);
                    setNotifOpen(false);
                    setProfileOpen(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown' && !moreOpen) {
                      e.preventDefault();
                      setMoreOpen(true);
                    }
                  }}
                  className={`${styles.navPillBtn} ${styles.moreTriggerBtn} ${isOverflowActive ? styles.navPillBtnActive : ''}`}
                  aria-expanded={moreOpen}
                  aria-haspopup="menu"
                >
                  {isOverflowActive && (
                    <motion.span
                      layoutId="sa-top-nav-active-pill"
                      className={styles.navPillActiveBg}
                      transition={{ duration: reduced ? 0 : SA_FAST + 0.04, ease: SA_EASE }}
                      aria-hidden="true"
                    />
                  )}
                  <span className={styles.navPillContent}>
                    {isOverflowActive && <MoreHorizontal size={15} aria-hidden="true" />}
                    <span>{isAr ? 'المزيد' : 'More'}</span>
                    <ChevronDown size={13} aria-hidden="true" />
                  </span>
                </button>

                {moreOpen && (
                  <div
                    className={styles.moreMenu}
                    role="menu"
                    onKeyDown={handleMoreMenuKeyDown}
                    aria-label={isAr ? 'المزيد من الأقسام' : 'More sections'}
                  >
                    {overflowGroups.map((g) => (
                      <div key={g.groupId}>
                        <div className={styles.moreGroupTitle}>{resolveGroupLabel(g)}</div>
                        {g.items.map((item) => {
                          const itemActive = isMenuItemActive(item.path, activePath);
                          return (
                            <button
                              key={item.id}
                              type="button"
                              role="menuitem"
                              className={`${styles.moreItem} ${itemActive ? styles.moreItemActive : ''}`}
                              onClick={() => {
                                setMoreOpen(false);
                                onNavigate(item.path);
                              }}
                            >
                              {renderIcon(item.icon, 15)}
                              <span>{resolveMenuLabel(item)}</span>
                            </button>
                          );
                        })}
                      </div>
                    ))}
                    {canViewPresentation && (
                      <>
                        {overflowGroups.length > 0 && <div className={styles.menuDivider} />}
                        <button
                          type="button"
                          role="menuitem"
                          className={`${styles.moreItem} ${isPresentationActive ? styles.moreItemActive : ''}`}
                          onClick={() => {
                            setMoreOpen(false);
                            onNavigate('/management-presentation');
                          }}
                        >
                          <Presentation size={15} aria-hidden="true" />
                          <span>{presentationLabel}</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </nav>

          {/* End: Search, Notifications, Help, Profile */}
          <div className={styles.endActions}>
            {/* Search */}
            <div className={styles.profileWrap} ref={searchRef}>
              <button
                type="button"
                className={styles.iconCircleBtn}
                onClick={() => {
                  setSearchOpen((v) => !v);
                  setNotifOpen(false);
                  setProfileOpen(false);
                }}
                aria-label={t.navSearchPlaceholder}
                title={t.navSearchPlaceholder}
              >
                <Search size={17} aria-hidden="true" />
              </button>

              {searchOpen && (
                <div className={styles.popover} role="dialog" aria-label={t.navSearchPlaceholder}>
                  <div className={styles.popoverSearchWrap}>
                    <input
                      autoFocus
                      type="search"
                      className={styles.popoverSearchInput}
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t.navSearchPlaceholder}
                      aria-label={t.navSearchPlaceholder}
                    />
                  </div>
                  <div className={styles.popoverBody}>
                    {searchResults.length === 0 ? (
                      <div className={styles.popoverEmpty}>{t.navNoMatches}</div>
                    ) : (
                      searchResults.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={`${styles.moreItem} ${isMenuItemActive(item.path, activePath) ? styles.moreItemActive : ''}`}
                          onClick={() => {
                            setSearchOpen(false);
                            setSearchQuery('');
                            onNavigate(item.path);
                          }}
                        >
                          {renderIcon(item.icon, 15)}
                          <span>{resolveMenuLabel(item)}</span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Notifications */}
            <div className={styles.profileWrap} ref={notifRef}>
              <button
                type="button"
                className={styles.iconCircleBtn}
                onClick={() => {
                  const next = !notifOpen;
                  setNotifOpen(next);
                  setSearchOpen(false);
                  setProfileOpen(false);
                  if (next) void loadNotifications();
                }}
                aria-label={isAr ? 'الإشعارات' : 'Notifications'}
                title={isAr ? 'الإشعارات' : 'Notifications'}
              >
                <Bell size={17} aria-hidden="true" />
                {unreadCount > 0 && (
                  <span className={styles.unreadDot} aria-label={`${unreadCount} unread`} />
                )}
              </button>

              {notifOpen && (
                <div className={styles.popover} role="dialog" aria-label={isAr ? 'الإشعارات' : 'Notifications'}>
                  <div className={styles.popoverHead}>
                    <span>{isAr ? 'إشعارات سير العمل' : 'Workflow notifications'}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      onClick={() => void loadNotifications()}
                      aria-label={isAr ? 'تحديث' : 'Refresh'}
                    >
                      <RefreshCw size={14} />
                    </Button>
                  </div>
                  <div className={styles.popoverBody}>
                    {notifLoading ? (
                      <div className={styles.popoverEmpty}>{isAr ? 'جارٍ التحميل...' : 'Loading...'}</div>
                    ) : notifError ? (
                      <div className={styles.popoverEmpty}>{notifError}</div>
                    ) : notifications.length === 0 ? (
                      <div className={styles.popoverEmpty}>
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
                          <span className={styles.notifItemTitle}>{n.title}</span>
                          <span className={styles.notifItemMsg}>{n.message}</span>
                          <span className={styles.notifItemTime}>
                            {new Date(n.createdAtUtc).toLocaleString()}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Help */}
            <button
              type="button"
              className={styles.iconCircleBtn}
              onClick={() => setHelpOpen(true)}
              aria-label={isAr ? 'المساعدة' : 'Help'}
              title={isAr ? 'المساعدة' : 'Help'}
            >
              <HelpCircle size={17} aria-hidden="true" />
            </button>

            {/* Profile Avatar Menu */}
            <div className={styles.profileWrap} ref={profileRef}>
              <button
                type="button"
                className={styles.profileBtn}
                onClick={() => {
                  setProfileOpen((v) => !v);
                  setNotifOpen(false);
                  setSearchOpen(false);
                }}
                aria-label={isAr ? 'قائمة الحساب' : 'Profile menu'}
                aria-expanded={profileOpen}
              >
                <EmployeeAvatar
                  name={user.fullName}
                  photoUrl={user.processedPhotoUrl}
                  photoStatus={user.photoStatus}
                  size="sm"
                />
                <ChevronDown size={14} aria-hidden="true" />
              </button>

              {profileOpen && (
                <div className={styles.profileMenu} role="menu">
                  <div className={styles.profileIdentity}>
                    <EmployeeAvatar
                      name={user.fullName}
                      photoUrl={user.processedPhotoUrl}
                      photoStatus={user.photoStatus}
                      size="sm"
                    />
                    <div className={styles.profileMeta}>
                      <span className={styles.profileName}>{user.fullName}</span>
                      <span className={styles.profileRole}>{user.role}</span>
                    </div>
                  </div>

                  {companies.length > 0 && (
                    <div className={styles.menuControlBlock}>
                      <span className={styles.menuControlLabel}>{t.companyLabel}</span>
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
                    </div>
                  )}

                  <div className={styles.menuControlBlock}>
                    <span className={styles.menuControlLabel}>{isAr ? 'المظهر' : 'Theme'}</span>
                    <ThemeSwitcher lang={lang} value={themeMode} onChange={onChangeTheme} />
                  </div>

                  <button
                    type="button"
                    className={styles.menuItemBtn}
                    onClick={() => {
                      onToggleLang();
                    }}
                  >
                    <Repeat size={15} aria-hidden="true" />
                    <span>{t.languageLabel}</span>
                  </button>

                  {user.role === 'SuperAdmin' && liveStatus && (
                    <button
                      type="button"
                      className={styles.connDotsBtn}
                      onClick={() => {
                        setProfileOpen(false);
                        onNavigate('/settings/data-connections');
                      }}
                    >
                      <span className={`${styles.connDot} ${dotClassForStatus(liveStatus.primaryDb.status)}`} />
                      <span className={`${styles.connDot} ${dotClassForStatus(liveStatus.cache.status)}`} />
                      <span>
                        {liveStatus.primaryDb.label} · {liveStatus.cache.label}
                      </span>
                    </button>
                  )}

                  <div className={styles.menuDivider} />

                  <button
                    type="button"
                    className={styles.menuItemBtn}
                    onClick={() => {
                      setProfileOpen(false);
                      onNavigate('/my-space/profile');
                    }}
                  >
                    <User size={15} aria-hidden="true" />
                    <span>{isAr ? 'ملفي الشخصي' : 'My profile'}</span>
                  </button>

                  {onOpenPhoto && (
                    <button
                      type="button"
                      className={styles.menuItemBtn}
                      onClick={() => {
                        setProfileOpen(false);
                        onOpenPhoto();
                      }}
                    >
                      <UserCheck size={15} aria-hidden="true" />
                      <span>{isAr ? 'تحديث الصورة الشخصية' : 'Update profile photo'}</span>
                    </button>
                  )}

                  {onOpenSecurity && (
                    <button
                      type="button"
                      className={styles.menuItemBtn}
                      onClick={() => {
                        setProfileOpen(false);
                        onOpenSecurity();
                      }}
                    >
                      <ShieldCheck size={15} aria-hidden="true" />
                      <span>{isAr ? 'الأجهزة والجلسات' : 'Sessions & security'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className={styles.menuItemBtn}
                    onClick={() => {
                      setProfileOpen(false);
                      onLogout();
                    }}
                  >
                    <Repeat size={15} aria-hidden="true" />
                    <span>{isAr ? 'تبديل الحساب' : 'Switch account'}</span>
                  </button>

                  {directMode && onSwitchDirectRole && (
                    <>
                      <div className={styles.menuDivider} />
                      <div className={styles.menuControlBlock}>
                        <span className={styles.menuControlLabel}>{isAr ? 'دور المعاينة' : 'Preview role'}</span>
                        <div className={styles.directRolesRow}>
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
                      </div>
                    </>
                  )}

                  <div className={styles.menuDivider} />

                  <button
                    type="button"
                    className={`${styles.menuItemBtn} ${styles.menuItemDanger}`}
                    onClick={() => {
                      setProfileOpen(false);
                      onLogout();
                    }}
                  >
                    <LogOut size={15} aria-hidden="true" />
                    <span>{isAr ? 'تسجيل الخروج' : 'Sign out'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Banners (Maintenance & Demo) */}
      {(maintenance?.active || activeCompany?.isDemo) && (
        <div className={styles.bannersWrap}>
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
        </div>
      )}

      {/* Body Frame: Slim Floating Project Rail + Full-Width Content */}
      <div className={styles.bodyFrame}>
        <aside className={styles.projectRail} aria-label={isAr ? 'تبديل المشروع' : 'Project switcher'}>
          <div className={styles.railBtnWrap}>
            <button
              type="button"
              className={`${styles.railCircleBtn} ${!effectiveProjectId ? styles.railCircleBtnActive : ''}`}
              onClick={() => handlePickProject('')}
              aria-label={isAr ? 'كل المشاريع' : 'All projects'}
              aria-pressed={!effectiveProjectId}
            >
              <Layers size={18} aria-hidden="true" />
            </button>
            <span className={styles.railTooltip}>
              {isAr ? `كل المشاريع (${allowedProjects.length})` : `All projects (${allowedProjects.length})`}
            </span>
          </div>

          {allowedProjects.length > 0 && <div className={styles.railDivider} />}

          {allowedProjects.slice(0, 6).map((ws) => {
            const isSel = effectiveProjectId === ws.id;
            const onShiftCount = onShiftByProject.get(ws.id)?.size ?? 0;
            const dotCls = !ws.active
              ? styles.railDotMuted
              : onShiftCount > 0
                ? styles.railDotGreen
                : styles.railDotPeach;
            const label = isAr && ws.nameAr ? ws.nameAr : ws.name;
            return (
              <div key={ws.id} className={styles.railBtnWrap}>
                <button
                  type="button"
                  className={`${styles.railCircleBtn} ${isSel ? styles.railCircleBtnActive : ''}`}
                  onClick={() => handlePickProject(ws.id)}
                  aria-label={label}
                  aria-pressed={isSel}
                >
                  <span>{getInitials(ws.code || ws.name)}</span>
                  <span className={`${styles.railStatusDot} ${dotCls}`} aria-hidden="true" />
                </button>
                <span className={styles.railTooltip}>
                  {label} · {onShiftCount} {isAr ? 'على المناوبة' : 'on shift'}
                </span>
              </div>
            );
          })}

          <div className={styles.railDivider} />

          <div className={styles.railBtnWrap}>
            <button
              type="button"
              className={`${styles.railCircleBtn} ${styles.railCircleBtnDark}`}
              onClick={() => onNavigate(quickAddPath)}
              aria-label={isAr ? 'إضافة سريعة' : 'Quick add'}
            >
              <Plus size={18} aria-hidden="true" />
            </button>
            <span className={styles.railTooltip}>{isAr ? 'إضافة سريعة' : 'Quick add'}</span>
          </div>

          <div className={styles.railBtnWrap}>
            <button
              type="button"
              className={styles.railCircleBtn}
              onClick={cycleTheme}
              aria-label={isAr ? 'تبديل المظهر' : 'Toggle theme'}
            >
              {themeMode === 'dark' ? (
                <Moon size={16} aria-hidden="true" />
              ) : themeMode === 'light' ? (
                <Sun size={16} aria-hidden="true" />
              ) : (
                <Monitor size={16} aria-hidden="true" />
              )}
            </button>
            <span className={styles.railTooltip}>
              {themeMode === 'dark'
                ? isAr ? 'الوضع الداكن' : 'Dark theme'
                : themeMode === 'light'
                  ? isAr ? 'الوضع الفاتح' : 'Light theme'
                  : isAr ? 'مظهر النظام' : 'System theme'}
            </span>
          </div>
        </aside>

        <main className={styles.main}>
          <div className={styles.shellPageIntro}>
            <div className={styles.shellHeadingRow}>
              <div className={styles.shellHeadingText}>
                <h1 className={styles.shellTitle}>{activeTitle}</h1>
                <p className={styles.shellSubtitle}>{activeSubtitle}</p>
              </div>

              {/* Tablet fallback dropdown for project switcher */}
              <div className={styles.tabletProjectSelectWrap}>
                <select
                  aria-label={isAr ? 'تبديل المشروع' : 'Switch project'}
                  className={styles.tabletProjectSelect}
                  value={effectiveProjectId}
                  onChange={(e) => handlePickProject(e.target.value)}
                >
                  <option value="">
                    {isAr ? `كل المشاريع (${allowedProjects.length})` : `All projects (${allowedProjects.length})`}
                  </option>
                  {allowedProjects.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {isAr && ws.nameAr ? ws.nameAr : ws.name} ({onShiftByProject.get(ws.id)?.size ?? 0})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Second Row: Group Pages as Segmented Tabs */}
            {currentGroup && currentGroup.items.length > 1 && !isPresentationActive && (
              <div className={styles.subTabsRow}>
                <div className={styles.subTabsPillBar} role="tablist" aria-label={resolveGroupLabel(currentGroup)}>
                  {currentGroup.items.map((item) => {
                    const isActive = isMenuItemActive(item.path, activePath);
                    const count = getTabCount(item.path);
                    const showSoon = item.status === 'placeholder' && !shouldHideSoon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        className={`${styles.subTabBtn} ${isActive ? styles.subTabBtnActive : ''}`}
                        onClick={() => onNavigate(item.path)}
                      >
                        {isActive && (
                          <motion.span
                            layoutId={`sa-subtab-${currentGroup.groupId}`}
                            className={styles.subTabActiveBg}
                            transition={{ duration: reduced ? 0 : SA_FAST + 0.04, ease: SA_EASE }}
                            aria-hidden="true"
                          />
                        )}
                        <span className={styles.subTabLabel}>{resolveMenuLabel(item)}</span>
                        {typeof count === 'number' && <span className={styles.subTabCount}>{count}</span>}
                        {showSoon && <span className={styles.subTabCount}>{t.navSoonBadge}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className={styles.content}>{children}</div>
        </main>
      </div>

      {/* Mobile Bottom Bar: 4 main items + More */}
      <nav className={styles.mobileBottomBar} aria-label={isAr ? 'التنقل السفلي' : 'Mobile navigation'}>
        {mobilePrimaryGroups.map((g) => {
          const gActive = g.items.some((item) => isMenuItemActive(item.path, activePath));
          return (
            <button
              key={g.groupId}
              type="button"
              className={`${styles.mobileNavBtn} ${gActive ? styles.mobileNavBtnActive : ''}`}
              onClick={() => handleGroupClick(g)}
            >
              {renderIcon(g.icon || g.items[0]?.icon, 18)}
              <span className={styles.mobileNavLabel}>{resolveGroupLabel(g)}</span>
            </button>
          );
        })}
        <button
          type="button"
          className={`${styles.mobileNavBtn} ${mobileMoreOpen ? styles.mobileNavBtnActive : ''}`}
          onClick={() => setMobileMoreOpen(true)}
        >
          <MoreHorizontal size={18} aria-hidden="true" />
          <span className={styles.mobileNavLabel}>{isAr ? 'المزيد' : 'More'}</span>
        </button>
      </nav>

      {/* Mobile "More" Drawer */}
      <SideDrawer
        open={mobileMoreOpen}
        title={isAr ? 'كل الأقسام' : 'All sections'}
        subtitle={companyDisplayName}
        onClose={() => setMobileMoreOpen(false)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {allowedProjects.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className={styles.menuControlLabel}>{isAr ? 'المشروع النشط' : 'Active project'}</span>
              <select
                className={styles.companySelect}
                value={effectiveProjectId}
                onChange={(e) => handlePickProject(e.target.value)}
              >
                <option value="">{isAr ? 'كل المشاريع' : 'All projects'}</option>
                {allowedProjects.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {isAr && ws.nameAr ? ws.nameAr : ws.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {groups.map((g) => (
            <div key={g.groupId} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div className={styles.moreGroupTitle}>{resolveGroupLabel(g)}</div>
              {g.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`${styles.moreItem} ${isMenuItemActive(item.path, activePath) ? styles.moreItemActive : ''}`}
                  onClick={() => {
                    setMobileMoreOpen(false);
                    onNavigate(item.path);
                  }}
                >
                  {renderIcon(item.icon, 15)}
                  <span>{resolveMenuLabel(item)}</span>
                </button>
              ))}
            </div>
          ))}

          {canViewPresentation && (
            <button
              type="button"
              className={`${styles.moreItem} ${isPresentationActive ? styles.moreItemActive : ''}`}
              onClick={() => {
                setMobileMoreOpen(false);
                onNavigate('/management-presentation');
              }}
            >
              <Presentation size={15} aria-hidden="true" />
              <span>{presentationLabel}</span>
            </button>
          )}
        </div>
      </SideDrawer>

      {/* Help Drawer */}
      <SideDrawer
        open={helpOpen}
        title={isAr ? 'المساعدة والإرشادات' : 'Workspace help'}
        subtitle={appTitle}
        onClose={() => setHelpOpen(false)}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13, lineHeight: 1.55 }}>
          <div style={{ padding: 14, borderRadius: 'var(--radius-tile)', background: 'var(--surface-2)' }}>
            <strong>{isAr ? 'التنقل السريع' : 'Navigation'}</strong>
            <p style={{ marginTop: 4, color: 'var(--ink-muted)' }}>
              {isAr
                ? 'استخدم شريط المجموعات العلوي للتبديل بين الأقسام الرئيسية، وصف التبويبات أسفل العنوان للصفحات الفرعية.'
                : 'Use the floating top pill bar to switch between main menu groups, and the segmented tabs under the title for pages inside each group.'}
            </p>
          </div>
          <div style={{ padding: 14, borderRadius: 'var(--radius-tile)', background: 'var(--surface-2)' }}>
            <strong>{isAr ? 'تبديل المشاريع' : 'Project switcher'}</strong>
            <p style={{ marginTop: 4, color: 'var(--ink-muted)' }}>
              {isAr
                ? 'يعرض الشريط الجانبي الرفيع المشاريع المصرح لك بها مع حالة المناوبة الحالية لكل مشروع.'
                : 'The slim start-edge rail shows only the projects you can access, with a status dot and tooltip showing who is on shift today.'}
            </p>
          </div>
          <div style={{ padding: 14, borderRadius: 'var(--radius-tile)', background: 'var(--surface-2)' }}>
            <strong>{isAr ? 'حسابك الحالي' : 'Current session'}</strong>
            <p style={{ marginTop: 4, color: 'var(--ink-muted)' }}>
              {user.fullName} · {user.role} · {companyDisplayName}
            </p>
          </div>
        </div>
      </SideDrawer>
    </div>
  );
}
