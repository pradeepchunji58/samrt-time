import type { ReactNode } from 'react';
import { RouteGuard } from '../components/RouteGuard';
import type { Lang } from '../i18n/translations';
import { AttendancePage } from '../pages/AttendancePage';
import { BulkAttendancePage } from '../pages/BulkAttendancePage';
import {
  EarlyDeparturesPage,
  LateArrivalsPage,
  MonthlySummaryPage,
} from '../pages/AttendanceAnalyticsPages';
import { AuditLogPage } from '../pages/AuditLogPage';
import { CompanySettingsPage } from '../pages/CompanySettingsPage';
import { DashboardPage } from '../pages/DashboardPage';
import { EmployeesPage } from '../pages/EmployeesPage';
import { HelloPage } from '../pages/HelloPage';
import { InvitationsOnboardingPage } from '../pages/InvitationsOnboardingPage';
import { MonitoringPage } from '../pages/MonitoringPage';
import { PlaceholderPage } from '../pages/PlaceholderPage';
import { PayrollReportsPage } from '../pages/ReportsAndAccessPages';
import { RolesPermissionsPage } from '../pages/settings/RolesPermissionsPage';
import { DocumentVaultPage } from '../pages/settings/DocumentVaultPage';
import { ShiftsPage } from '../pages/attendance/ShiftsPage';
import { ShiftRosterPage } from '../pages/attendance/ShiftRosterPage';
import { TimesheetsPage } from '../pages/AttendanceAnalyticsPages';
import { SchedulingPage } from '../pages/SchedulingPage';
import { SystemUpdatesPage } from '../pages/SystemUpdatesPage';
import { WorkSitesAndGeofencePage } from '../pages/WorkSitesAndGeofencePage';
import type {
  AttendanceRecord,
  AuditEntry,
  Company,
  EmployeeDTO,
  MenuEntry,
  ModuleDescriptor,
  Principal,
  Role,
  WorkSite,
} from '../types/api';

export const LEGACY_ROUTE_REDIRECTS: Record<string, string> = {
  '/monitoring': '/projects/dashboard',
  '/attendance': '/attendance/records',
  '/scheduling': '/attendance/time-policy',
  '/geofence': '/settings/work-sites-geofences',
  '/employees': '/teams/employees',
  '/invitations': '/onboarding/dashboard',
  '/worksites': '/settings/work-sites-geofences',
  '/settings': '/settings/company-profile',
};

export function resolveClientLegacyRoute(rawPath: string, role?: Role): string {
  const clean = (rawPath || '/').split('?')[0].replace(/\/+$/, '') || '/';
  if (clean === '/') {
    return role === 'Employee' ? '/attendance/my' : '/attendance/dashboard';
  }
  return LEGACY_ROUTE_REDIRECTS[clean] || clean;
}

export interface PageRegistryContext {
  lang: Lang;
  user: Principal;
  company?: Company;
  companies: Company[];
  activeCompanyId: string;
  modules: ModuleDescriptor[];
  menu: MenuEntry[];
  workSites: WorkSite[];
  employees: EmployeeDTO[];
  attendance: AttendanceRecord[];
  auditLogs: AuditEntry[];
  auditHasMore: boolean;
  loadingData: boolean;
  initialWorkSitesTab?: 'sites' | 'geofences';
  onNavigate: (path: string) => void;
  onRefresh: (switchCompanyId?: string) => void;
  onSearchEmployees: (q: string) => void;
  onLoadMoreAudit: () => void;
  onOpenPhoto: () => void;
  onOpenSecurity: () => void;
}

type PageRenderer = (ctx: PageRegistryContext, matchedEntry?: MenuEntry) => ReactNode;

const BUILT_PAGE_HANDLERS: Record<string, PageRenderer> = {
  // Teams > Employees
  '/teams/employees': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="employees" permission="employees:read">
      <EmployeesPage
        lang={ctx.lang}
        user={ctx.user}
        employees={ctx.employees}
        workSites={ctx.workSites}
        loading={ctx.loadingData}
        initialTab="directory"
        onSearch={ctx.onSearchEmployees}
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/teams/employees/add': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="employees" permission="employees:write">
      <EmployeesPage
        lang={ctx.lang}
        user={ctx.user}
        employees={ctx.employees}
        workSites={ctx.workSites}
        loading={ctx.loadingData}
        initialTab="directory"
        initialOpenAdd={true}
        onSearch={ctx.onSearchEmployees}
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/teams/employees/documents': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="employees" permission="employees:read">
      <EmployeesPage
        lang={ctx.lang}
        user={ctx.user}
        employees={ctx.employees}
        workSites={ctx.workSites}
        loading={ctx.loadingData}
        initialTab="photos"
        onSearch={ctx.onSearchEmployees}
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/teams/employees/profile-updates': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="employees" permission="employees:read">
      <EmployeesPage
        lang={ctx.lang}
        user={ctx.user}
        employees={ctx.employees}
        workSites={ctx.workSites}
        loading={ctx.loadingData}
        initialTab="reviews"
        onSearch={ctx.onSearchEmployees}
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),

  // Attendance
  '/attendance/dashboard': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:read">
      <DashboardPage
        lang={ctx.lang}
        user={ctx.user}
        workSites={ctx.workSites}
        employees={ctx.employees}
        attendance={ctx.attendance}
        loading={ctx.loadingData}
        view="dashboard"
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/attendance/my': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:checkin">
      <DashboardPage
        lang={ctx.lang}
        user={ctx.user}
        workSites={ctx.workSites}
        employees={ctx.employees}
        attendance={ctx.attendance}
        loading={ctx.loadingData}
        view="my"
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/attendance/records': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:read">
      <AttendancePage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
        records={ctx.attendance}
        loading={ctx.loadingData}
        initialViewMode="timeline"
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/attendance/bulk': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance.bulk">
      <BulkAttendancePage
        lang={ctx.lang}
        company={ctx.company}
        workSites={ctx.workSites}
        onClose={() => ctx.onNavigate('/attendance/records')}
        onSaved={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/attendance/requests': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:read">
      <AttendancePage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
        records={ctx.attendance}
        loading={ctx.loadingData}
        initialViewMode="approvals"
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/attendance/logs': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:read">
      <AttendancePage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
        records={ctx.attendance}
        loading={ctx.loadingData}
        initialViewMode="raw"
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/attendance/late-arrivals': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:read">
      <LateArrivalsPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        employees={ctx.employees}
        workSites={ctx.workSites}
      />
    </RouteGuard>
  ),
  '/attendance/early-departures': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:read">
      <EarlyDeparturesPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        employees={ctx.employees}
        workSites={ctx.workSites}
      />
    </RouteGuard>
  ),
  '/attendance/monthly-summary': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:read">
      <MonthlySummaryPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        employees={ctx.employees}
        workSites={ctx.workSites}
      />
    </RouteGuard>
  ),
  '/attendance/time-policy': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="scheduling" permission="scheduling:read">
      <SchedulingPage
        lang={ctx.lang}
        user={ctx.user}
        employees={ctx.employees}
        workSites={ctx.workSites}
        mode="time-policy"
      />
    </RouteGuard>
  ),

  // Leave (Public Holidays is built; all other Leave entries use PlaceholderPage)
  '/leave/public-holidays': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="scheduling" permission="scheduling:read">
      <SchedulingPage
        lang={ctx.lang}
        user={ctx.user}
        employees={ctx.employees}
        workSites={ctx.workSites}
        initialTab="calendars"
        mode="public-holidays"
      />
    </RouteGuard>
  ),

  // Payroll (Reports is built; all other Payroll entries use PlaceholderPage)
  '/payroll/reports': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="payroll" permission="payroll:reports">
      <PayrollReportsPage
        lang={ctx.lang}
        company={ctx.company}
        workSites={ctx.workSites}
        employees={ctx.employees}
      />
    </RouteGuard>
  ),

  // Onboarding
  '/onboarding/dashboard': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="invitations" permission="invitations:read">
      <InvitationsOnboardingPage
        lang={ctx.lang}
        user={ctx.user}
        workSites={ctx.workSites}
        employees={ctx.employees}
        mode="dashboard"
        initialTab="allowlist"
        onOpenPhoto={ctx.onOpenPhoto}
        onOpenSecurity={ctx.onOpenSecurity}
        onRefreshWorkspace={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/onboarding/candidates': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="invitations" permission="invitations:read">
      <InvitationsOnboardingPage
        lang={ctx.lang}
        user={ctx.user}
        workSites={ctx.workSites}
        employees={ctx.employees}
        mode="candidates"
        initialTab="reviews"
        onOpenPhoto={ctx.onOpenPhoto}
        onOpenSecurity={ctx.onOpenSecurity}
        onRefreshWorkspace={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/onboarding/tasks': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="invitations" permission="onboarding:tasks_own">
      <InvitationsOnboardingPage
        lang={ctx.lang}
        user={ctx.user}
        workSites={ctx.workSites}
        employees={ctx.employees}
        mode="tasks"
        initialTab="reviews"
        onOpenPhoto={ctx.onOpenPhoto}
        onOpenSecurity={ctx.onOpenSecurity}
        onRefreshWorkspace={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),

  // Projects
  '/projects/dashboard': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="monitoring" permission="monitoring:read">
      <MonitoringPage lang={ctx.lang} user={ctx.user} company={ctx.company} workSites={ctx.workSites} />
    </RouteGuard>
  ),
  '/projects/timesheets': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="monitoring" permission="attendance:read">
      <TimesheetsPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        employees={ctx.employees}
        workSites={ctx.workSites}
      />
    </RouteGuard>
  ),

  // Settings
  '/settings/company-profile': (ctx) =>
    ctx.company ? (
      <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="companies" permission="companies:read">
        <CompanySettingsPage
          lang={ctx.lang}
          user={ctx.user}
          company={ctx.company}
          modules={ctx.modules}
          section="profile"
          onUpdated={(switchCompanyId) => ctx.onRefresh(switchCompanyId || ctx.activeCompanyId)}
        />
      </RouteGuard>
    ) : null,
  '/settings/work-sites-geofences': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="worksites" permission="worksites:read">
      <WorkSitesAndGeofencePage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
        employees={ctx.employees}
        loading={ctx.loadingData}
        initialTab={ctx.initialWorkSitesTab}
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/settings/email': (ctx) =>
    ctx.company ? (
      <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="companies" permission="companies:read">
        <CompanySettingsPage
          lang={ctx.lang}
          user={ctx.user}
          company={ctx.company}
          modules={ctx.modules}
          section="email"
          onUpdated={(switchCompanyId) => ctx.onRefresh(switchCompanyId || ctx.activeCompanyId)}
        />
      </RouteGuard>
    ) : null,
  '/attendance/shifts': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="scheduling:read">
      <ShiftsPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
      />
    </RouteGuard>
  ),
  '/attendance/shift-roster': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="scheduling:read">
      <ShiftRosterPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        employees={ctx.employees}
        workSites={ctx.workSites}
      />
    </RouteGuard>
  ),
  '/settings/roles-access': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="companies" permission="companies:read">
      <RolesPermissionsPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/settings/document-vault': (ctx) =>
    ctx.company ? (
      <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="companies" permission="companies:settings">
        <DocumentVaultPage
          lang={ctx.lang}
          user={ctx.user}
          company={ctx.company}
          onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
        />
      </RouteGuard>
    ) : null,
  '/system/updates': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="system" permission="system:updates">
      <SystemUpdatesPage
        lang={ctx.lang}
        user={ctx.user}
        companies={ctx.companies}
        onRefreshWorkspace={async () => {
          ctx.onRefresh(ctx.activeCompanyId);
        }}
      />
    </RouteGuard>
  ),

  // Legacy orphan utility routes kept working and linked from Roles and Access
  '/audit': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="audit" permission="audit:read">
      <AuditLogPage
        lang={ctx.lang}
        entries={ctx.auditLogs}
        loading={ctx.loadingData}
        hasMore={ctx.auditHasMore}
        onLoadMore={ctx.onLoadMoreAudit}
      />
    </RouteGuard>
  ),
  '/hello': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="hello" permission="hello:read">
      <HelloPage lang={ctx.lang} />
    </RouteGuard>
  ),
};

export function renderRegisteredPage(
  path: string,
  ctx: PageRegistryContext,
  matchedEntry?: MenuEntry,
): ReactNode {
  const entry = matchedEntry || ctx.menu.find((m) => m.path === path);
  const handler = BUILT_PAGE_HANDLERS[path];
  if (handler) {
    return handler(ctx, entry);
  }
  return <PlaceholderPage lang={ctx.lang} entry={entry} fallbackTitle={path} onNavigate={ctx.onNavigate} />;
}
