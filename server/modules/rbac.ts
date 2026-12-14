import { uuidv7 } from '../crypto.ts';
import type { Company, MenuEntryDescriptor, ModuleDescriptor, Role } from '../store.ts';

export type MatrixAction = 'view' | 'add' | 'edit' | 'delete';
export type RoleColorKey = 'amber' | 'emerald' | 'blue' | 'indigo' | 'slate' | 'teal' | 'violet' | 'rose';
export type RoleIconKey = 'crown' | 'shield' | 'users' | 'briefcase' | 'user' | 'wrench' | 'checkSquare' | 'star';

export interface RoleDataScopeConfig {
  projectScope: 'all' | 'assigned';
  departmentScope: 'all' | 'assigned' | 'specific';
  allowedDepartments: string[];
}

export interface RoleSensitiveDataConfig {
  salaryPayroll: boolean;
  nationalId: boolean;
  contactInfo: boolean;
  gpsLocation: boolean;
  confidentialDocs: boolean;
}

export interface CompanyRole {
  id: string;
  companyId: string;
  key: string;
  nameEn: string;
  nameAr: string;
  description: string;
  color: RoleColorKey;
  icon: RoleIconKey;
  isSystem: boolean;
  isBuiltIn: boolean;
  isCrown?: boolean;
  projectScope: 'all' | 'assigned';
  dataScope?: RoleDataScopeConfig;
  sensitiveData?: RoleSensitiveDataConfig;
  active: boolean;
  version: number;
  lastChangedAtUtc: string | null;
  lastChangedBy: string | null;
  lastChangedByName: string | null;
  createdAtUtc: string;
}

export function defaultDataScopeForRole(roleKey: string, projectScope: 'all' | 'assigned'): RoleDataScopeConfig {
  if (roleKey === 'CompanyAdmin' || roleKey === 'HR' || roleKey === 'AssetManager' || roleKey === 'Auditor' || projectScope === 'all') {
    return { projectScope: 'all', departmentScope: 'all', allowedDepartments: [] };
  }
  if (roleKey === 'DepartmentHead' || roleKey === 'Manager' || roleKey === 'Employee' || roleKey === 'User') {
    return { projectScope, departmentScope: 'assigned', allowedDepartments: [] };
  }
  return { projectScope, departmentScope: 'all', allowedDepartments: [] };
}

export function defaultSensitiveDataForRole(roleKey: string): RoleSensitiveDataConfig {
  if (roleKey === 'CompanyAdmin' || roleKey === 'HR') {
    return {
      salaryPayroll: true,
      nationalId: true,
      contactInfo: true,
      gpsLocation: true,
      confidentialDocs: true,
    };
  }
  if (roleKey === 'ProjectAdmin' || roleKey === 'ProjectManager') {
    return {
      salaryPayroll: false,
      nationalId: false,
      contactInfo: true,
      gpsLocation: true,
      confidentialDocs: false,
    };
  }
  if (roleKey === 'AssetManager' || roleKey === 'Auditor') {
    return {
      salaryPayroll: false,
      nationalId: false,
      contactInfo: true,
      gpsLocation: false,
      confidentialDocs: true,
    };
  }
  if (roleKey === 'DepartmentHead' || roleKey === 'Manager' || roleKey === 'StoreKeeper' || roleKey === 'ProjectITAdmin') {
    return {
      salaryPayroll: false,
      nationalId: false,
      contactInfo: true,
      gpsLocation: false,
      confidentialDocs: false,
    };
  }
  return {
    salaryPayroll: false,
    nationalId: false,
    contactInfo: false,
    gpsLocation: false,
    confidentialDocs: false,
  };
}

export interface PageActionPermissions {
  view: boolean;
  add: boolean;
  edit: boolean;
  delete: boolean;
  extras: Record<string, boolean>;
}

export interface ExtraActionDefinition {
  key: string;
  labelEn: string;
  labelAr: string;
  permissionCode?: string;
}

export interface MatrixPageDefinition {
  pageId: string;
  moduleId: string;
  groupId: string;
  groupLabelEn: string;
  groupLabelAr: string;
  groupOrder: number;
  subGroup?: string;
  subGroupAr?: string;
  labelEn: string;
  labelAr: string;
  path: string;
  order: number;
  status: 'built' | 'placeholder';
  superAdminOnly: boolean;
  readPermission: string;
  addPermission?: string;
  editPermission?: string;
  deletePermission?: string;
  extraActions: ExtraActionDefinition[];
}

export interface CompanyPermissionMatrix {
  id: string;
  companyId: string;
  version: number;
  permissionVersion: number;
  cells: Record<string, Record<string, PageActionPermissions>>; // roleKey -> pageId -> perms
  updatedAtUtc: string;
  updatedBy?: string;
  updatedByName?: string;
}

export const EXTRA_ACTIONS_BY_PAGE: Record<string, ExtraActionDefinition[]> = {
  'teams-employees-all': [
    { key: 'viewSensitiveId', labelEn: 'View sensitive data (Iqama / National ID)', labelAr: 'عرض البيانات الحساسة (الإقامة / الهوية)', permissionCode: 'employees:view_sensitive' },
    { key: 'unmaskPhone', labelEn: 'Unmask phone numbers', labelAr: 'إظهار أرقام الهواتف كاملة', permissionCode: 'employees:unmask_phone' },
    { key: 'export', labelEn: 'Export CSV', labelAr: 'تصدير CSV', permissionCode: 'employees:export' },
  ],
  'teams-employees-documents': [
    { key: 'viewSensitiveId', labelEn: 'View sensitive data (Iqama / National ID)', labelAr: 'عرض البيانات الحساسة', permissionCode: 'employees:view_sensitive' },
    { key: 'export', labelEn: 'Export', labelAr: 'تصدير', permissionCode: 'employees:export' },
  ],
  'attendance-list': [
    { key: 'approve', labelEn: 'Approve / Review', labelAr: 'اعتماد ومراجعة الحضور', permissionCode: 'attendance:review' },
    { key: 'approveStage1', labelEn: 'Approve Stage 1 (Project Admin)', labelAr: 'الاعتماد المرحلة ١', permissionCode: 'attendance:approve_stage1' },
    { key: 'approveStage2', labelEn: 'Approve Stage 2 (Project Manager)', labelAr: 'الاعتماد المرحلة ٢', permissionCode: 'attendance:approve_stage2' },
    { key: 'export', labelEn: 'Export CSV', labelAr: 'تصدير', permissionCode: 'attendance:export' },
  ],
  'attendance-appeals': [
    { key: 'approve', labelEn: 'Approve / Reject / Return Appeals', labelAr: 'اعتماد أو رفض التظلمات', permissionCode: 'attendance:appeals_approve' },
  ],
  'attendance-requests': [
    { key: 'approve', labelEn: 'Approve / Reject / Return', labelAr: 'اعتماد أو رفض الطلبات', permissionCode: 'attendance:review' },
    { key: 'approveStage1', labelEn: 'Approve Stage 1', labelAr: 'الاعتماد المرحلة ١', permissionCode: 'attendance:approve_stage1' },
    { key: 'approveStage2', labelEn: 'Approve Stage 2', labelAr: 'الاعتماد المرحلة ٢', permissionCode: 'attendance:approve_stage2' },
  ],
  'attendance-report': [
    { key: 'export', labelEn: 'Export A3 PDF / Excel / Print', labelAr: 'تصدير PDF A3 و Excel والطباعة', permissionCode: 'attendance:report_read' },
  ],
  'attendance-bulk': [
    { key: 'bulkSave', labelEn: 'Save / Overwrite Bulk Attendance', labelAr: 'حفظ واستبدال التحضير الجماعي', permissionCode: 'attendance.bulk' },
  ],
  'attendance-shifts': [
    { key: 'export', labelEn: 'Export CSV / PDF / Print', labelAr: 'تصدير وطباعة', permissionCode: 'shifts:export' },
    { key: 'import', labelEn: 'Import CSV', labelAr: 'استيراد CSV', permissionCode: 'shifts:import' },
  ],
  'attendance-shift-roster': [
    { key: 'publish', labelEn: 'Publish & Notify Roster', labelAr: 'نشر الجدول وإشعار الموظفين', permissionCode: 'roster:publish' },
    { key: 'export', labelEn: 'Export CSV / PDF / Print', labelAr: 'تصدير وطباعة', permissionCode: 'roster:export' },
  ],
  'leave-requests': [
    { key: 'approve', labelEn: 'Approve Leave Requests', labelAr: 'اعتماد طلبات الإجازة', permissionCode: 'leave:manage' },
  ],
  'onboarding-candidates': [
    { key: 'approve', labelEn: 'Approve Onboarding Review', labelAr: 'اعتماد طلبات التعيين', permissionCode: 'invitations:write' },
  ],
  'payroll-reports': [
    { key: 'export', labelEn: 'Export Payroll CSV', labelAr: 'تصدير تقارير الرواتب', permissionCode: 'payroll:reports' },
  ],
  'assets-dashboard': [
    { key: 'viewValue', labelEn: 'View asset financial values', labelAr: 'عرض القيم المالية للأصول', permissionCode: 'assets:view_value' },
  ],
  'assets-list': [
    { key: 'viewValue', labelEn: 'View financial values & costs', labelAr: 'عرض القيمة المالية والتكاليف', permissionCode: 'assets:view_value' },
    { key: 'viewDocuments', labelEn: 'View asset documents', labelAr: 'عرض مستندات الأصول', permissionCode: 'assets:view_documents' },
    { key: 'viewCustodian', labelEn: 'View custodian details', labelAr: 'عرض بيانات المستلم', permissionCode: 'assets:view_custodian' },
    { key: 'manageQr', labelEn: 'Regenerate / disable QR codes', labelAr: 'إدارة رموز QR', permissionCode: 'assets:manage_qr' },
    { key: 'export', labelEn: 'Export CSV & print QR labels', labelAr: 'تصدير CSV وطباعة ملصقات QR', permissionCode: 'assets:export' },
    { key: 'import', labelEn: 'Import CSV', labelAr: 'استيراد CSV', permissionCode: 'assets:import' },
  ],
  'assets-handover': [
    { key: 'viewValue', labelEn: 'View value on handover forms', labelAr: 'عرض القيمة في نموذج التسليم', permissionCode: 'assets:view_value' },
    { key: 'viewDocuments', labelEn: 'Upload / view signed forms', labelAr: 'رفع وعرض النماذج الموقعة', permissionCode: 'assets:view_documents' },
    { key: 'viewCustodian', labelEn: 'View custodian details', labelAr: 'عرض بيانات المستلم', permissionCode: 'assets:view_custodian' },
    { key: 'transfer', labelEn: 'Transfer custody (person / project)', labelAr: 'نقل العهدة بين الأشخاص والمشاريع', permissionCode: 'assets:transfer' },
    { key: 'approveTransfer', labelEn: 'Override incomplete asset warning', labelAr: 'تجاوز تحذير البيانات الناقصة', permissionCode: 'assets:approve_transfer' },
    { key: 'export', labelEn: 'Print A4 handover forms', labelAr: 'طباعة نماذج التسليم A4', permissionCode: 'assets:export' },
  ],
  'assets-audit': [
    { key: 'runAudit', labelEn: 'Verify & reset physical audit cycles', labelAr: 'تنفيذ الجرد وإعادة ضبط الدورات', permissionCode: 'assets:audit' },
    { key: 'export', labelEn: 'Export audit CSV / A4 report', labelAr: 'تصدير وطباعة تقارير الجرد', permissionCode: 'assets:export' },
  ],
  'assets-reports-valuation': [
    { key: 'viewValue', labelEn: 'View asset & book values', labelAr: 'عرض قيمة الأصول والقيمة الدفترية', permissionCode: 'assets:view_value' },
    { key: 'export', labelEn: 'Export valuation CSV / A4 PDF', labelAr: 'تصدير تقارير التقييم', permissionCode: 'assets:export' },
  ],
  'assets-document-vault': [
    { key: 'viewDocuments', labelEn: 'View & download asset documents', labelAr: 'عرض وتحميل مستندات الأصول', permissionCode: 'assets:view_documents' },
  ],
  'assets-system-log': [
    { key: 'viewValue', labelEn: 'View financial amounts in logs', labelAr: 'عرض المبالغ المالية في السجل', permissionCode: 'assets:view_value' },
    { key: 'export', labelEn: 'Export system log CSV / A4', labelAr: 'تصدير سجل الأصول', permissionCode: 'assets:export' },
  ],
  'assets-configuration': [
    { key: 'manageQrVisibility', labelEn: 'Configure QR visibility & handover templates', labelAr: 'إعداد ظهور QR وقوالب التسليم', permissionCode: 'assets:manage_qr_visibility' },
  ],
};

export const PAGE_MUTATION_PERMISSION_MAP: Record<
  string,
  { add?: string; edit?: string; delete?: string }
> = {
  'my-space-attendance-history': {},
  'my-space-documents': { add: 'profile:self', edit: 'profile:self' },
  'my-space-profile': { edit: 'profile:self' },
  'teams-employees-all': { add: 'employees:write', edit: 'employees:write', delete: 'employees:write' },
  'teams-employees-documents': { add: 'employees:write', edit: 'employees:write' },
  'teams-employees-profile-updates': { edit: 'employees:write' },
  'attendance-my': { add: 'attendance:checkin', edit: 'attendance:checkin' },
  'attendance-list': { add: 'attendance:review', edit: 'attendance:review', delete: 'attendance:review' },
  'attendance-bulk': { add: 'attendance.bulk', edit: 'attendance.bulk' },
  'attendance-appeals': { edit: 'attendance:appeals_approve' },
  'attendance-requests': { edit: 'attendance:review' },
  'attendance-report': {},
  'attendance-time-policy': { add: 'scheduling:write', edit: 'scheduling:write', delete: 'scheduling:write' },
  'attendance-shifts': { add: 'shifts:add', edit: 'shifts:edit', delete: 'shifts:delete' },
  'attendance-shift-roster': { add: 'roster:add', edit: 'roster:edit', delete: 'roster:delete' },
  'leave-public-holidays': { add: 'scheduling:write', edit: 'scheduling:write', delete: 'scheduling:write' },
  'leave-my-requests': { add: 'leave:request_own', edit: 'leave:request_own' },
  'leave-requests': { edit: 'leave:manage' },
  'leave-allocation': { add: 'leave:manage', edit: 'leave:manage' },
  'leave-restricted': { add: 'leave:manage', edit: 'leave:manage' },
  'leave-config': { edit: 'leave:manage' },
  'onboarding-dashboard': { add: 'invitations:write', edit: 'invitations:write' },
  'onboarding-candidates': { add: 'invitations:write', edit: 'invitations:write' },
  'projects-dashboard': { add: 'monitoring:heartbeat', edit: 'monitoring:heartbeat' },
  'assets-dashboard': {},
  'assets-list': { add: 'assets:manage', edit: 'assets:manage', delete: 'assets:manage' },
  'assets-handover': { add: 'assets:manage', edit: 'assets:manage' },
  'assets-audit': { add: 'assets:audit', edit: 'assets:audit' },
  'assets-requests': { add: 'assets:request_own', edit: 'assets:manage' },
  'assets-document-vault': { add: 'assets:manage', delete: 'assets:manage' },
  'assets-configuration': { add: 'assets:config', edit: 'assets:config', delete: 'assets:config' },
  'settings-company-profile': { edit: 'companies:settings' },
  'settings-sites-geofences': { add: 'worksites:write', edit: 'worksites:write', delete: 'worksites:write' },
  'settings-email': { edit: 'companies:settings' },
  'settings-roles': { add: 'roles:add', edit: 'roles:edit', delete: 'roles:delete' },
  'settings-document-vault': { add: 'companies:settings', edit: 'companies:settings', delete: 'companies:settings' },
  'settings-mobile-emulator': {},
};

export interface BuiltinRoleSeed {
  key: string;
  nameEn: string;
  nameAr: string;
  description: string;
  color: RoleColorKey;
  icon: RoleIconKey;
  isSystem: boolean;
  isBuiltIn: boolean;
  isCrown?: boolean;
  projectScope: 'all' | 'assigned';
}

export const DEFAULT_COMPANY_ROLES: BuiltinRoleSeed[] = [
  {
    key: 'CompanyAdmin',
    nameEn: 'Company Admin',
    nameAr: 'مدير الشركة',
    description: 'Full control over company settings, teams, attendance, and permissions',
    color: 'amber',
    icon: 'crown',
    isSystem: true,
    isBuiltIn: true,
    isCrown: true,
    projectScope: 'all',
  },
  {
    key: 'HR',
    nameEn: 'HR',
    nameAr: 'الموارد البشرية',
    description: 'Manage employees, attendance, shifts, leave, and onboarding across all sites',
    color: 'emerald',
    icon: 'users',
    isSystem: false,
    isBuiltIn: true,
    projectScope: 'all',
  },
  {
    key: 'ProjectAdmin',
    nameEn: 'Project Admin',
    nameAr: 'مدير المشروع الإداري',
    description: 'Manage work sites, shifts, roster, and Stage-1 approvals for assigned projects',
    color: 'blue',
    icon: 'briefcase',
    isSystem: false,
    isBuiltIn: true,
    projectScope: 'assigned',
  },
  {
    key: 'ProjectManager',
    nameEn: 'Project Manager',
    nameAr: 'مدير المشروع',
    description: 'Approve Stage-2 attendance, field activities, and shifts within assigned projects',
    color: 'indigo',
    icon: 'shield',
    isSystem: false,
    isBuiltIn: true,
    projectScope: 'assigned',
  },
  {
    key: 'Manager',
    nameEn: 'Manager',
    nameAr: 'مدير',
    description: 'Supervise direct reports, attendance reviews, and team schedules',
    color: 'violet',
    icon: 'users',
    isSystem: false,
    isBuiltIn: true,
    projectScope: 'assigned',
  },
  {
    key: 'Employee',
    nameEn: 'Employee',
    nameAr: 'موظف',
    description: 'Personal check-in/out, leave requests, pay slips, and own onboarding tasks',
    color: 'slate',
    icon: 'user',
    isSystem: false,
    isBuiltIn: true,
    projectScope: 'assigned',
  },
  {
    key: 'User',
    nameEn: 'User',
    nameAr: 'مستخدم',
    description: 'Minimal spare account role with personal attendance view only',
    color: 'teal',
    icon: 'user',
    isSystem: false,
    isBuiltIn: true,
    projectScope: 'assigned',
  },
  {
    key: 'AssetManager',
    nameEn: 'Asset Manager',
    nameAr: 'مدير الأصول',
    description: 'Full control over company asset register, handovers, QR config, physical audits, and valuation reports',
    color: 'indigo',
    icon: 'briefcase',
    isSystem: false,
    isBuiltIn: true,
    projectScope: 'all',
  },
  {
    key: 'StoreKeeper',
    nameEn: 'Store Keeper',
    nameAr: 'أمين المستودع',
    description: 'Manage store inventory, deploy/return handovers, and repairs for assigned sites',
    color: 'teal',
    icon: 'wrench',
    isSystem: false,
    isBuiltIn: true,
    projectScope: 'assigned',
  },
  {
    key: 'ProjectITAdmin',
    nameEn: 'Project IT Admin',
    nameAr: 'مسؤول تقنية معلومات المشروع',
    description: 'Manage IT assets, handovers, QR tags, and physical verification inside assigned projects',
    color: 'blue',
    icon: 'shield',
    isSystem: false,
    isBuiltIn: true,
    projectScope: 'assigned',
  },
  {
    key: 'DepartmentHead',
    nameEn: 'Department Head',
    nameAr: 'رئيس القسم',
    description: 'Review department custody, asset requests, and audit reports within assigned scope',
    color: 'violet',
    icon: 'users',
    isSystem: false,
    isBuiltIn: true,
    projectScope: 'assigned',
  },
  {
    key: 'Auditor',
    nameEn: 'Auditor',
    nameAr: 'مدقق أصول',
    description: 'Conduct physical asset audits, inspect documents/logs, and verify compliance across all sites',
    color: 'rose',
    icon: 'checkSquare',
    isSystem: false,
    isBuiltIn: true,
    projectScope: 'all',
  },
];

export function emptyPageActions(extrasList: ExtraActionDefinition[] = []): PageActionPermissions {
  const extras: Record<string, boolean> = {};
  for (const ex of extrasList) extras[ex.key] = false;
  return { view: false, add: false, edit: false, delete: false, extras };
}

export function buildMatrixPagesFromModules(modules: ModuleDescriptor[]): MatrixPageDefinition[] {
  const pages: MatrixPageDefinition[] = [];
  for (const mod of modules) {
    for (const entry of mod.menuEntries) {
      if (entry.hidden) continue;
      const extras = EXTRA_ACTIONS_BY_PAGE[entry.id] ?? [];
      const mut = PAGE_MUTATION_PERMISSION_MAP[entry.id] ?? {};
      pages.push({
        pageId: entry.id,
        moduleId: mod.id,
        groupId: entry.groupId,
        groupLabelEn: entry.groupLabelEn,
        groupLabelAr: entry.groupLabelAr,
        groupOrder: entry.groupOrder,
        ...(entry.subGroup ? { subGroup: entry.subGroup } : {}),
        ...(entry.subGroupAr ? { subGroupAr: entry.subGroupAr } : {}),
        labelEn: entry.labelEn,
        labelAr: entry.labelAr,
        path: entry.path,
        order: entry.order,
        status: entry.status,
        superAdminOnly: mod.id === 'system' || entry.permission === 'system:updates',
        readPermission: entry.permission,
        addPermission: mut.add,
        editPermission: mut.edit,
        deletePermission: mut.delete,
        extraActions: extras,
      });
    }
  }
  pages.sort((a, b) => (a.groupOrder !== b.groupOrder ? a.groupOrder - b.groupOrder : a.order - b.order));
  return pages;
}

export function defaultPageActionsForRole(
  roleKey: string,
  page: MatrixPageDefinition,
  entry: MenuEntryDescriptor | undefined,
  legacyPerms: Set<string>,
): PageActionPermissions {
  const res = emptyPageActions(page.extraActions);
  if (page.superAdminOnly) {
    return res; // NEVER enabled for company roles
  }
  if (roleKey === 'User') {
    // Minimal spare role
    return res;
  }

  const allowedByDefaultRoles =
    !entry?.defaultRoles ||
    entry.defaultRoles.length === 0 ||
    entry.defaultRoles.includes(roleKey as Role);

  const hasRead = legacyPerms.has('*') || (allowedByDefaultRoles && legacyPerms.has(page.readPermission));
  if (!hasRead) {
    return res;
  }

  res.view = true;
  if (roleKey === 'CompanyAdmin') {
    res.add = true;
    res.edit = true;
    res.delete = true;
    for (const ex of page.extraActions) res.extras[ex.key] = true;
    return res;
  }

  if (roleKey === 'HR') {
    // HR can read Company Profile & Email settings, cannot mutate company settings
    const isRestrictedSettingsEdit =
      page.pageId === 'settings-company-profile' || page.pageId === 'settings-email';
    res.add = !isRestrictedSettingsEdit;
    res.edit = !isRestrictedSettingsEdit;
    res.delete = !isRestrictedSettingsEdit;
    for (const ex of page.extraActions) {
      res.extras[ex.key] = ex.permissionCode ? legacyPerms.has(ex.permissionCode) || true : true;
    }
    return res;
  }

  // Specialized built-in Asset roles
  if (roleKey === 'AssetManager') {
    const isAssets = page.moduleId === 'assets';
    if (!isAssets) return res;
    res.view = true;
    res.add = page.pageId !== 'assets-system-log';
    res.edit = page.pageId !== 'assets-system-log';
    res.delete = page.pageId === 'assets-list' || page.pageId === 'assets-document-vault' || page.pageId === 'assets-configuration';
    for (const ex of page.extraActions) res.extras[ex.key] = true;
    return res;
  }

  if (roleKey === 'StoreKeeper') {
    const allowedPages = new Set([
      'assets-dashboard',
      'assets-list',
      'assets-handover',
      'assets-audit',
      'assets-document-vault',
      'assets-requests',
    ]);
    if (!allowedPages.has(page.pageId)) return emptyPageActions(page.extraActions);
    res.view = true;
    res.add = page.pageId !== 'assets-dashboard';
    res.edit = page.pageId !== 'assets-dashboard';
    res.delete = false;
    for (const ex of page.extraActions) {
      res.extras[ex.key] = ex.key !== 'viewValue' && ex.key !== 'manageQrVisibility';
    }
    return res;
  }

  if (roleKey === 'ProjectITAdmin') {
    const allowedPages = new Set([
      'assets-dashboard',
      'assets-list',
      'assets-handover',
      'assets-audit',
      'assets-document-vault',
      'assets-requests',
      'assets-system-log',
    ]);
    if (!allowedPages.has(page.pageId)) return emptyPageActions(page.extraActions);
    res.view = true;
    res.add = page.pageId === 'assets-list' || page.pageId === 'assets-handover' || page.pageId === 'assets-audit' || page.pageId === 'assets-document-vault';
    res.edit = res.add || page.pageId === 'assets-requests';
    res.delete = false;
    for (const ex of page.extraActions) {
      res.extras[ex.key] = ex.key !== 'viewValue' && ex.key !== 'manageQrVisibility';
    }
    return res;
  }

  if (roleKey === 'DepartmentHead') {
    const allowedPages = new Set(['assets-dashboard', 'assets-list', 'assets-handover', 'assets-requests', 'assets-reports-valuation']);
    if (!allowedPages.has(page.pageId)) return emptyPageActions(page.extraActions);
    res.view = true;
    res.add = page.pageId === 'assets-requests';
    res.edit = page.pageId === 'assets-requests';
    for (const ex of page.extraActions) {
      res.extras[ex.key] = ex.key === 'viewCustodian' || ex.key === 'viewValue' || ex.key === 'export';
    }
    return res;
  }

  if (roleKey === 'Auditor') {
    const allowedPages = new Set([
      'assets-dashboard',
      'assets-list',
      'assets-audit',
      'assets-reports-valuation',
      'assets-document-vault',
      'assets-system-log',
    ]);
    if (!allowedPages.has(page.pageId)) return emptyPageActions(page.extraActions);
    res.view = true;
    res.add = page.pageId === 'assets-audit';
    res.edit = page.pageId === 'assets-audit';
    for (const ex of page.extraActions) {
      res.extras[ex.key] = ['runAudit', 'viewValue', 'viewDocuments', 'viewCustodian', 'export'].includes(ex.key);
    }
    return res;
  }

  // ProjectAdmin / ProjectManager / Manager / Employee
  res.add = page.addPermission ? legacyPerms.has(page.addPermission) : false;
  res.edit = page.editPermission ? legacyPerms.has(page.editPermission) : false;
  res.delete = page.deletePermission ? legacyPerms.has(page.deletePermission) : false;
  for (const ex of page.extraActions) {
    if (ex.permissionCode && legacyPerms.has(ex.permissionCode)) {
      res.extras[ex.key] = true;
    } else if (ex.key === 'export' && (roleKey === 'ProjectAdmin' || roleKey === 'ProjectManager')) {
      res.extras[ex.key] = true;
    } else if (ex.key === 'viewCustodian' && (roleKey === 'ProjectAdmin' || roleKey === 'ProjectManager')) {
      res.extras[ex.key] = true;
    }
  }
  return res;
}

export function buildDefaultMatrixCells(params: {
  roleKeys: string[];
  modules: ModuleDescriptor[];
  legacyRolePermissionsFn: (role: Role) => string[];
}): Record<string, Record<string, PageActionPermissions>> {
  const pages = buildMatrixPagesFromModules(params.modules);
  const entryById = new Map<string, MenuEntryDescriptor>();
  for (const mod of params.modules) {
    for (const e of mod.menuEntries) entryById.set(e.id, e);
  }

  const cells: Record<string, Record<string, PageActionPermissions>> = {};
  for (const rKey of params.roleKeys) {
    const legacy = new Set(
      ['CompanyAdmin', 'HR', 'ProjectAdmin', 'ProjectManager', 'Manager', 'Employee'].includes(rKey)
        ? params.legacyRolePermissionsFn(rKey as Role)
        : [],
    );
    cells[rKey] = {};
    for (const p of pages) {
      cells[rKey][p.pageId] = defaultPageActionsForRole(rKey, p, entryById.get(p.pageId), legacy);
    }
  }
  return cells;
}

export function createSeedRolesForCompany(companyId: string): CompanyRole[] {
  const now = new Date().toISOString();
  return DEFAULT_COMPANY_ROLES.map((seed) => ({
    id: `role-${companyId}-${seed.key}`,
    companyId,
    key: seed.key,
    nameEn: seed.nameEn,
    nameAr: seed.nameAr,
    description: seed.description,
    color: seed.color,
    icon: seed.icon,
    isSystem: seed.isSystem,
    isBuiltIn: seed.isBuiltIn,
    ...(seed.isCrown ? { isCrown: true } : {}),
    projectScope: seed.projectScope,
    dataScope: defaultDataScopeForRole(seed.key, seed.projectScope),
    sensitiveData: defaultSensitiveDataForRole(seed.key),
    active: true,
    version: 1,
    lastChangedAtUtc: null,
    lastChangedBy: null,
    lastChangedByName: null,
    createdAtUtc: now,
  }));
}

export function normalizePageActionsWithToggleRules(
  prev: PageActionPermissions,
  patch: {
    action?: MatrixAction;
    extraKey?: string;
    value: boolean;
  },
  extraActions: ExtraActionDefinition[],
): PageActionPermissions {
  const next: PageActionPermissions = {
    view: prev.view,
    add: prev.add,
    edit: prev.edit,
    delete: prev.delete,
    extras: { ...(prev.extras ?? {}) },
  };
  for (const ex of extraActions) {
    if (next.extras[ex.key] === undefined) next.extras[ex.key] = false;
  }

  if (patch.action === 'view') {
    next.view = patch.value;
    if (!patch.value) {
      // Turning off View clears Add, Edit, Delete, and extras
      next.add = false;
      next.edit = false;
      next.delete = false;
      for (const k of Object.keys(next.extras)) next.extras[k] = false;
    }
  } else if (patch.action) {
    next[patch.action] = patch.value;
    if (patch.value) {
      // Turning on any action turns View on
      next.view = true;
    }
  } else if (patch.extraKey) {
    next.extras[patch.extraKey] = patch.value;
    if (patch.value) {
      next.view = true;
    }
  }
  return next;
}

export function isLockoutProtectedCell(roleKey: string, pageId: string, next: PageActionPermissions): string | null {
  if (roleKey === 'CompanyAdmin' && pageId === 'settings-roles') {
    if (!next.view || !next.edit) {
      return 'Lock-out protection: Company Admin must retain View and Edit permissions on Roles & Permissions.';
    }
  }
  return null;
}

export interface EffectiveRbacResolution {
  permissions: string[];
  roles: string[];
  projectScope: 'all' | 'assigned';
  departmentScope: 'all' | 'assigned' | 'specific';
  allowedDepartments: string[];
  sensitiveData: RoleSensitiveDataConfig;
  pageMatrix: Record<string, PageActionPermissions>;
  permissionVersion: number;
  unmaskPhone: boolean;
  viewSensitiveId: boolean;
}

/**
 * Resolves a principal's effective permissions strictly from the company's RBAC matrix & roles.
 * Unions across all assigned roles (including retired roles held by existing accounts).
 */
export function resolveEffectiveRbac(params: {
  principalRole: Role | string;
  principalRoles?: string[];
  companyRoles: CompanyRole[];
  matrix: CompanyPermissionMatrix | null;
  modules: ModuleDescriptor[];
  company?: Company | null;
}): EffectiveRbacResolution {
  if (params.principalRole === 'SuperAdmin' || params.principalRoles?.includes('SuperAdmin')) {
    return {
      permissions: ['*'],
      roles: ['SuperAdmin'],
      projectScope: 'all',
      departmentScope: 'all',
      allowedDepartments: [],
      sensitiveData: {
        salaryPayroll: true,
        nationalId: true,
        contactInfo: true,
        gpsLocation: true,
        confidentialDocs: true,
      },
      pageMatrix: {},
      permissionVersion: params.matrix?.permissionVersion ?? 1,
      unmaskPhone: true,
      viewSensitiveId: true,
    };
  }

  const heldKeys = Array.from(
    new Set(
      (params.principalRoles && params.principalRoles.length > 0
        ? params.principalRoles
        : [params.principalRole]
      ).filter(Boolean),
    ),
  );

  const pages = buildMatrixPagesFromModules(params.modules);
  const roleByKey = new Map(params.companyRoles.map((r) => [r.key, r]));
  const pageMatrix: Record<string, PageActionPermissions> = {};
  const permSet = new Set<string>(['auth:session']); // baseline session self-management

  let hasAllScope = false;
  let hasAllDeptScope = false;
  let hasAssignedDeptScope = false;
  const specificDepts = new Set<string>();
  const sensitiveData: RoleSensitiveDataConfig = {
    salaryPayroll: false,
    nationalId: false,
    contactInfo: false,
    gpsLocation: false,
    confidentialDocs: false,
  };
  let unmaskPhone = false;
  let viewSensitiveId = false;

  for (const rKey of heldKeys) {
    const rDef = roleByKey.get(rKey);
    const scope = rDef?.dataScope ?? defaultDataScopeForRole(rKey, rDef?.projectScope ?? 'assigned');
    if (rDef?.projectScope === 'all' || scope.projectScope === 'all') {
      hasAllScope = true;
    } else if (!rDef && (rKey === 'CompanyAdmin' || rKey === 'HR' || rKey === 'AssetManager' || rKey === 'Auditor')) {
      hasAllScope = true;
    }
    if (scope.departmentScope === 'all') {
      hasAllDeptScope = true;
    } else if (scope.departmentScope === 'assigned') {
      hasAssignedDeptScope = true;
    } else if (scope.departmentScope === 'specific' && Array.isArray(scope.allowedDepartments)) {
      for (const d of scope.allowedDepartments) {
        if (String(d).trim()) specificDepts.add(String(d).trim());
      }
    }
    const sens = rDef?.sensitiveData ?? defaultSensitiveDataForRole(rKey);
    if (sens.salaryPayroll) sensitiveData.salaryPayroll = true;
    if (sens.nationalId) {
      sensitiveData.nationalId = true;
      viewSensitiveId = true;
      permSet.add('employees:view_sensitive');
    }
    if (sens.contactInfo) {
      sensitiveData.contactInfo = true;
      unmaskPhone = true;
      permSet.add('employees:unmask_phone');
    }
    if (sens.gpsLocation) {
      sensitiveData.gpsLocation = true;
      permSet.add('attendance:view_gps');
    }
    if (sens.confidentialDocs) {
      sensitiveData.confidentialDocs = true;
      permSet.add('documents:view_confidential');
    }
    if (sens.salaryPayroll) {
      permSet.add('payroll:view_salary');
    }
  }

  for (const page of pages) {
    const merged = emptyPageActions(page.extraActions);
    if (!page.superAdminOnly && params.matrix) {
      for (const rKey of heldKeys) {
        const cell = params.matrix.cells[rKey]?.[page.pageId];
        if (!cell) continue;
        if (cell.view) merged.view = true;
        if (cell.add) merged.add = true;
        if (cell.edit) merged.edit = true;
        if (cell.delete) merged.delete = true;
        for (const ex of page.extraActions) {
          if (cell.extras?.[ex.key]) {
            merged.extras[ex.key] = true;
          }
        }
      }
    }
    pageMatrix[page.pageId] = merged;

    if (merged.view && !page.superAdminOnly) {
      permSet.add(page.readPermission);
      if (page.moduleId === 'monitoring' || page.moduleId === 'attendance') {
        permSet.add('monitoring:heartbeat');
      }
    }
    if (merged.add && page.addPermission && !page.superAdminOnly) {
      permSet.add(page.addPermission);
    }
    if (merged.edit && page.editPermission && !page.superAdminOnly) {
      permSet.add(page.editPermission);
    }
    if (merged.delete && page.deletePermission && !page.superAdminOnly) {
      permSet.add(page.deletePermission);
    }
    for (const ex of page.extraActions) {
      if (merged.extras[ex.key] && !page.superAdminOnly) {
        if (ex.permissionCode) permSet.add(ex.permissionCode);
        if (ex.key === 'unmaskPhone') {
          unmaskPhone = true;
          sensitiveData.contactInfo = true;
        }
        if (ex.key === 'viewSensitiveId') {
          viewSensitiveId = true;
          sensitiveData.nationalId = true;
        }
      }
    }
  }

  // Inherit utility permissions for hidden audit/hello pages for CompanyAdmin / HR / ProjectAdmin / ProjectManager
  if (heldKeys.some((k) => k === 'CompanyAdmin' || k === 'HR')) {
    permSet.add('audit:read');
    permSet.add('hello:read');
    permSet.add('hello:write');
    permSet.add('auth:reset_password');
  } else if (heldKeys.some((k) => k === 'ProjectAdmin' || k === 'ProjectManager')) {
    permSet.add('audit:read');
    permSet.add('hello:read');
    permSet.add('hello:write');
  }
  if (pageMatrix['attendance-time-policy']?.view || pageMatrix['attendance-shifts']?.view || pageMatrix['attendance-shift-roster']?.view) {
    permSet.add('scheduling:read');
  }
  if (
    pageMatrix['attendance-time-policy']?.add ||
    pageMatrix['attendance-time-policy']?.edit ||
    pageMatrix['attendance-shifts']?.add ||
    pageMatrix['attendance-shifts']?.edit ||
    pageMatrix['attendance-shift-roster']?.add ||
    pageMatrix['attendance-shift-roster']?.edit
  ) {
    permSet.add('scheduling:write');
  }
  if (pageMatrix['settings-sites-geofences']?.view) {
    permSet.add('geofence:read');
  }
  if (pageMatrix['settings-sites-geofences']?.add || pageMatrix['settings-sites-geofences']?.edit) {
    permSet.add('geofence:write');
  }
  if (pageMatrix['projects-dashboard']?.view) {
    permSet.add('monitoring:read');
  }
  if (pageMatrix['settings-company-profile']?.view || pageMatrix['settings-roles']?.view) {
    permSet.add('companies:read');
  }
  if (pageMatrix['attendance-my']?.view || pageMatrix['my-space-attendance-history']?.view) {
    permSet.add('attendance:appeal_own');
    permSet.add('attendance:read');
  }
  if (pageMatrix['my-space-documents']?.view || pageMatrix['my-space-profile']?.view) {
    permSet.add('profile:self');
  }
  // Any asset viewer needs read access to worksites & employees list (for project/location/custodian lookup)
  if (
    pageMatrix['assets-dashboard']?.view ||
    pageMatrix['assets-list']?.view ||
    pageMatrix['assets-handover']?.view ||
    pageMatrix['assets-audit']?.view ||
    pageMatrix['assets-reports-valuation']?.view ||
    pageMatrix['assets-document-vault']?.view ||
    pageMatrix['assets-system-log']?.view ||
    pageMatrix['assets-configuration']?.view
  ) {
    permSet.add('assets:read');
    permSet.add('worksites:read');
    permSet.add('employees:read');
  }

  const departmentScope: 'all' | 'assigned' | 'specific' = hasAllDeptScope
    ? 'all'
    : specificDepts.size > 0 && !hasAssignedDeptScope
      ? 'specific'
      : 'assigned';

  return {
    permissions: Array.from(permSet),
    roles: heldKeys,
    projectScope: hasAllScope ? 'all' : 'assigned',
    departmentScope,
    allowedDepartments: Array.from(specificDepts),
    sensitiveData,
    pageMatrix,
    permissionVersion: params.matrix?.permissionVersion ?? 1,
    unmaskPhone,
    viewSensitiveId,
  };
}

/**
 * Ensures any newly added built-in roles (e.g. Assets roles) and newly added
 * menu pages are backfilled idempotently into existing company roles/matrices
 * without altering any user-configured cells.
 */
export function syncRolesAndMatrixWithCatalog(params: {
  companyId: string;
  roles: CompanyRole[];
  matrix: CompanyPermissionMatrix | null;
  modules: ModuleDescriptor[];
  legacyRolePermissionsFn: (role: Role) => string[];
}): {
  roles: CompanyRole[];
  missingRoles: CompanyRole[];
  matrix: CompanyPermissionMatrix;
  matrixChanged: boolean;
} {
  const existingKeys = new Set(params.roles.map((r) => r.key));
  const now = new Date().toISOString();
  const missingRoles: CompanyRole[] = DEFAULT_COMPANY_ROLES.filter((seed) => !existingKeys.has(seed.key)).map((seed) => ({
    id: `role-${params.companyId}-${seed.key}`,
    companyId: params.companyId,
    key: seed.key,
    nameEn: seed.nameEn,
    nameAr: seed.nameAr,
    description: seed.description,
    color: seed.color,
    icon: seed.icon,
    isSystem: seed.isSystem,
    isBuiltIn: seed.isBuiltIn,
    ...(seed.isCrown ? { isCrown: true } : {}),
    projectScope: seed.projectScope,
    dataScope: defaultDataScopeForRole(seed.key, seed.projectScope),
    sensitiveData: defaultSensitiveDataForRole(seed.key),
    active: true,
    version: 1,
    lastChangedAtUtc: null,
    lastChangedBy: null,
    lastChangedByName: null,
    createdAtUtc: now,
  }));

  const normalizedRoles = params.roles.map((r) => ({
    ...r,
    dataScope: r.dataScope ?? defaultDataScopeForRole(r.key, r.projectScope),
    sensitiveData: r.sensitiveData ?? defaultSensitiveDataForRole(r.key),
  }));

  const allRoles = [...normalizedRoles, ...missingRoles];
  const defaultCells = buildDefaultMatrixCells({
    roleKeys: allRoles.map((r) => r.key),
    modules: params.modules,
    legacyRolePermissionsFn: params.legacyRolePermissionsFn,
  });

  if (!params.matrix) {
    return {
      roles: allRoles,
      missingRoles,
      matrix: {
        id: `matrix-${params.companyId}`,
        companyId: params.companyId,
        version: 1,
        permissionVersion: 1,
        cells: defaultCells,
        updatedAtUtc: now,
      },
      matrixChanged: true,
    };
  }

  let matrixChanged = false;
  const nextCells: Record<string, Record<string, PageActionPermissions>> = { ...params.matrix.cells };
  const pages = buildMatrixPagesFromModules(params.modules);

  for (const r of allRoles) {
    if (!nextCells[r.key]) {
      nextCells[r.key] = defaultCells[r.key] ?? {};
      matrixChanged = true;
      continue;
    }
    const roleCells = { ...nextCells[r.key] };
    for (const pg of pages) {
      if (!roleCells[pg.pageId]) {
        roleCells[pg.pageId] = defaultCells[r.key]?.[pg.pageId] ?? emptyPageActions(pg.extraActions);
        matrixChanged = true;
      } else {
        // Ensure new extraAction keys exist on existing page cell
        const curCell = roleCells[pg.pageId];
        let extrasAdded = false;
        const nextExtras = { ...(curCell.extras ?? {}) };
        for (const ex of pg.extraActions) {
          if (nextExtras[ex.key] === undefined) {
            nextExtras[ex.key] = defaultCells[r.key]?.[pg.pageId]?.extras?.[ex.key] ?? false;
            extrasAdded = true;
          }
        }
        if (extrasAdded) {
          roleCells[pg.pageId] = { ...curCell, extras: nextExtras };
          matrixChanged = true;
        }
      }
    }
    nextCells[r.key] = roleCells;
  }

  return {
    roles: allRoles,
    missingRoles,
    matrix: matrixChanged
      ? {
          ...params.matrix,
          cells: nextCells,
          updatedAtUtc: now,
        }
      : params.matrix,
    matrixChanged,
  };
}

export function newCompanyRoleId(companyId: string): string {
  return `role-${companyId}-${uuidv7().slice(-8)}`;
}
