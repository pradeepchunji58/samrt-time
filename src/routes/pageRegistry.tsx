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
import { EmployeeInformationPage } from '../pages/EmployeeInformationPage';
import { EmployeesPage } from '../pages/EmployeesPage';
import { EmployeeDocumentsPage } from '../pages/EmployeeDocumentsPage';
import { HelloPage } from '../pages/HelloPage';
import { InvitationsOnboardingPage } from '../pages/InvitationsOnboardingPage';
import { MonitoringPage } from '../pages/MonitoringPage';
import { PlaceholderPage } from '../pages/PlaceholderPage';
import { PayrollReportsPage } from '../pages/ReportsAndAccessPages';
import { RolesPermissionsPage } from '../pages/settings/RolesPermissionsPage';
import { DocumentVaultPage } from '../pages/settings/DocumentVaultPage';
import { DataConnectionsPage } from '../pages/settings/DataConnectionsPage';
import { SystemPerformancePage } from '../pages/settings/SystemPerformancePage';
import { MobileApplicationPage } from '../pages/settings/MobileApplicationPage';
import { MobileEmulatorPage } from '../pages/settings/MobileEmulatorPage';
import { ManagementPresentationPage } from '../pages/ManagementPresentationPage';
import { ShiftsPage } from '../pages/attendance/ShiftsPage';
import { ShiftRosterPage } from '../pages/attendance/ShiftRosterPage';
import { AttendanceAppealsPage } from '../pages/attendance/AttendanceAppealsPage';
import { AttendanceReportPage } from '../pages/attendance/AttendanceReportPage';
import { MyAttendancePage } from '../pages/MyAttendancePage';
import { MyAttendanceHistoryPage } from '../pages/my-space/MyAttendanceHistoryPage';
import { MyDocumentsPage } from '../pages/my-space/MyDocumentsPage';
import { MyProfileUpdatePage } from '../pages/my-space/MyProfileUpdatePage';
import { TimesheetsPage } from '../pages/AttendanceAnalyticsPages';
import { SchedulingPage } from '../pages/SchedulingPage';
import { SystemUpdatesPage } from '../pages/SystemUpdatesPage';
import { WorkSitesAndGeofencePage } from '../pages/WorkSitesAndGeofencePage';
import { AssetsConfigurationPage } from '../pages/assets/AssetsConfigurationPage';
import { AssetsDashboardPage } from '../pages/assets/AssetsDashboardPage';
import { AssetsRegisterPage } from '../pages/assets/AssetsRegisterPage';
import { AssetDetailPage } from '../pages/assets/AssetDetailPage';
import { AssetsHandoverPage } from '../pages/assets/AssetsHandoverPage';
import { AssetsAuditPage } from '../pages/assets/AssetsAuditPage';
import { AssetsValuationReportPage } from '../pages/assets/AssetsValuationReportPage';
import { AssetsDocumentVaultPage } from '../pages/assets/AssetsDocumentVaultPage';
import { AssetsSystemLogPage } from '../pages/assets/AssetsSystemLogPage';
import { AssetsRequestsPage } from '../pages/assets/AssetsRequestsPage';
import type {
  AttendanceRecord,
  AuditEntry,
  Company,
  EmployeeDTO,
  MaintenanceStatusDTO,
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
  '/teams/employees/add': '/onboarding/candidates',
  '/invitations': '/onboarding/dashboard',
  '/onboarding/tasks': '/my-space/documents',
  '/worksites': '/settings/work-sites-geofences',
  '/settings': '/settings/company-profile',
  '/assets': '/assets/dashboard',
  '/assets/register': '/assets/list',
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
  maintenance?: MaintenanceStatusDTO | null;
  onNavigate: (path: string) => void;
  onRefresh: (switchCompanyId?: string) => void;
  onSearchEmployees: (q: string) => void;
  onLoadMoreAudit: () => void;
  onOpenEmployeeInfo: (employee: EmployeeDTO) => void;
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
        onNavigate={ctx.onNavigate}
        onOpenEmployeeInfo={ctx.onOpenEmployeeInfo}
      />
    </RouteGuard>
  ),
  '/teams/employees/documents': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="employees" permission="employees:read">
      <EmployeeDocumentsPage
        lang={ctx.lang}
        user={ctx.user}
        workSites={ctx.workSites}
        onNavigate={ctx.onNavigate}
        onOpenEmployeeInfo={ctx.onOpenEmployeeInfo}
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
        onNavigate={ctx.onNavigate}
        onOpenEmployeeInfo={ctx.onOpenEmployeeInfo}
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
        onNavigate={ctx.onNavigate}
      />
    </RouteGuard>
  ),
  '/attendance/my': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:checkin">
      <MyAttendancePage
        lang={ctx.lang}
        user={ctx.user}
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/my-space/attendance-history': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:checkin">
      <MyAttendanceHistoryPage lang={ctx.lang} />
    </RouteGuard>
  ),
  '/my-space/documents': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="employees" permission="profile:self">
      <MyDocumentsPage lang={ctx.lang} />
    </RouteGuard>
  ),
  '/my-space/profile': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="employees" permission="profile:self">
      <MyProfileUpdatePage
        lang={ctx.lang}
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/attendance/appeals': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:appeals_approve">
      <AttendanceAppealsPage
        lang={ctx.lang}
        user={ctx.user}
        workSites={ctx.workSites}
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
        userId={ctx.user.userId}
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
  '/attendance/report': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="attendance" permission="attendance:report_read">
      <AttendanceReportPage lang={ctx.lang} workSites={ctx.workSites} employees={ctx.employees} />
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
          workSites={ctx.workSites}
          section="profile"
          initialSectionId={null}
          onNavigate={ctx.onNavigate}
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
          workSites={ctx.workSites}
          section="email"
          initialSectionId="email"
          onNavigate={ctx.onNavigate}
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
        initialTab="roles"
        onNavigate={ctx.onNavigate}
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
        maintenance={ctx.maintenance}
        onNavigate={ctx.onNavigate}
        onRefreshWorkspace={async () => {
          ctx.onRefresh(ctx.activeCompanyId);
        }}
      />
    </RouteGuard>
  ),
  '/settings/data-connections': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="system" permission="system:updates">
      <DataConnectionsPage
        lang={ctx.lang}
        user={ctx.user}
        onNavigate={ctx.onNavigate}
        onRefreshWorkspace={async () => {
          ctx.onRefresh(ctx.activeCompanyId);
        }}
      />
    </RouteGuard>
  ),
  '/settings/performance': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="system" permission="system:updates">
      <SystemPerformancePage lang={ctx.lang} />
    </RouteGuard>
  ),
  '/settings/mobile-application': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="system" permission="system:updates">
      <MobileApplicationPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        onNavigate={ctx.onNavigate}
        onRefreshWorkspace={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),
  '/settings/mobile-emulator': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="companies" permission="mobile_emulator:use">
      <MobileEmulatorPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
      />
    </RouteGuard>
  ),
  '/management-presentation': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="companies" permission="companies:read">
      <ManagementPresentationPage lang={ctx.lang} />
    </RouteGuard>
  ),

  // Assets Module (A1-A8)
  '/assets/dashboard': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
      <AssetsDashboardPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
        onNavigate={ctx.onNavigate}
      />
    </RouteGuard>
  ),
  '/assets/list': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
      <AssetsRegisterPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
        onNavigate={ctx.onNavigate}
      />
    </RouteGuard>
  ),
  '/assets/handover': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
      <AssetsHandoverPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
        employees={ctx.employees}
        onNavigate={ctx.onNavigate}
      />
    </RouteGuard>
  ),
  '/assets/audit': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
      <AssetsAuditPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
      />
    </RouteGuard>
  ),
  '/assets/requests': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
      <AssetsRequestsPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
      />
    </RouteGuard>
  ),
  '/assets/reports/valuation': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
      <AssetsValuationReportPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
        onNavigate={ctx.onNavigate}
      />
    </RouteGuard>
  ),
  '/assets/reports/warranty': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
      <AssetsValuationReportPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
        onNavigate={ctx.onNavigate}
      />
    </RouteGuard>
  ),
  '/assets/document-vault': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
      <AssetsDocumentVaultPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
        onNavigate={ctx.onNavigate}
      />
    </RouteGuard>
  ),
  '/assets/system-log': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
      <AssetsSystemLogPage
        lang={ctx.lang}
        userId={ctx.user.userId}
        company={ctx.company}
        onNavigate={ctx.onNavigate}
      />
    </RouteGuard>
  ),
  '/assets/configuration': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
      <AssetsConfigurationPage
        lang={ctx.lang}
        user={ctx.user}
        company={ctx.company}
        workSites={ctx.workSites}
        onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
      />
    </RouteGuard>
  ),

  // Legacy orphan utility routes kept working and linked from Roles and Access
  '/audit': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="audit" permission="audit:read">
      <AuditLogPage
        lang={ctx.lang}
        userId={ctx.user.userId}
        entries={ctx.auditLogs}
        loading={ctx.loadingData}
        hasMore={ctx.auditHasMore}
        onLoadMore={ctx.onLoadMoreAudit}
      />
    </RouteGuard>
  ),
  '/hello': (ctx) => (
    <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="hello" permission="hello:read">
      <HelloPage lang={ctx.lang} userId={ctx.user.userId} />
    </RouteGuard>
  ),
};

export function renderRegisteredPage(
  path: string,
  ctx: PageRegistryContext,
  matchedEntry?: MenuEntry,
): ReactNode {
  if (path.startsWith('/assets/detail/')) {
    const assetId = decodeURIComponent(path.slice('/assets/detail/'.length).split('/')[0] || '');
    return (
      <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
        <AssetDetailPage
          assetId={assetId}
          lang={ctx.lang}
          user={ctx.user}
          company={ctx.company}
          onNavigate={ctx.onNavigate}
        />
      </RouteGuard>
    );
  }
  if (
    path.startsWith('/teams/employees/') &&
    path !== '/teams/employees/documents' &&
    path !== '/teams/employees/profile-updates'
  ) {
    const rest = path.slice('/teams/employees/'.length);
    const parts = rest.split('/').filter(Boolean);
    const employeeId = decodeURIComponent(parts[0] || '');
    const initialSection = parts[1] === 'transfer' ? 'transfer' : 'overview';
    if (employeeId) {
      return (
        <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="employees" permission="employees:read">
          <EmployeeInformationPage
            employeeId={employeeId}
            initialSection={initialSection}
            lang={ctx.lang}
            user={ctx.user}
            workSites={ctx.workSites}
            onNavigate={ctx.onNavigate}
            onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
          />
        </RouteGuard>
      );
    }
  }
  if (path.startsWith('/settings/company-profile/')) {
    const sectionId = decodeURIComponent(path.slice('/settings/company-profile/'.length).split('/')[0] || '');
    return ctx.company ? (
      <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="companies" permission="companies:read">
        <CompanySettingsPage
          lang={ctx.lang}
          user={ctx.user}
          company={ctx.company}
          modules={ctx.modules}
          workSites={ctx.workSites}
          section="profile"
          initialSectionId={sectionId || null}
          onNavigate={ctx.onNavigate}
          onUpdated={(switchCompanyId) => ctx.onRefresh(switchCompanyId || ctx.activeCompanyId)}
        />
      </RouteGuard>
    ) : null;
  }
  if (path.startsWith('/settings/email/')) {
    return ctx.company ? (
      <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="companies" permission="companies:read">
        <CompanySettingsPage
          lang={ctx.lang}
          user={ctx.user}
          company={ctx.company}
          modules={ctx.modules}
          workSites={ctx.workSites}
          section="email"
          initialSectionId="email"
          onNavigate={ctx.onNavigate}
          onUpdated={(switchCompanyId) => ctx.onRefresh(switchCompanyId || ctx.activeCompanyId)}
        />
      </RouteGuard>
    ) : null;
  }
  if (path.startsWith('/settings/roles-access/')) {
    const rawTab = decodeURIComponent(path.slice('/settings/roles-access/'.length).split('/')[0] || '');
    const validTab =
      rawTab === 'matrix' || rawTab === 'scope' || rawTab === 'sensitive' || rawTab === 'roles'
        ? rawTab
        : 'roles';
    return (
      <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="companies" permission="companies:read">
        <RolesPermissionsPage
          lang={ctx.lang}
          user={ctx.user}
          company={ctx.company}
          initialTab={validTab}
          onNavigate={ctx.onNavigate}
          onRefresh={() => ctx.onRefresh(ctx.activeCompanyId)}
        />
      </RouteGuard>
    );
  }
  if (path.startsWith('/assets/handover/')) {
    const modeParam = decodeURIComponent(path.slice('/assets/handover/'.length).split('/')[0] || '');
    return (
      <RouteGuard lang={ctx.lang} user={ctx.user} company={ctx.company} moduleId="assets" permission="assets:read">
        <AssetsHandoverPage
          lang={ctx.lang}
          user={ctx.user}
          company={ctx.company}
          workSites={ctx.workSites}
          employees={ctx.employees}
          initialLayer={modeParam || null}
          onNavigate={ctx.onNavigate}
        />
      </RouteGuard>
    );
  }
  const entry = matchedEntry || ctx.menu.find((m) => m.path === path);
  const handler = BUILT_PAGE_HANDLERS[path];
  if (handler) {
    return handler(ctx, entry);
  }
  return <PlaceholderPage lang={ctx.lang} entry={entry} fallbackTitle={path} onNavigate={ctx.onNavigate} />;
}
