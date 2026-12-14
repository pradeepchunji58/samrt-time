import fs from 'node:fs';
import path from 'node:path';

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  raw: string;
}

export interface FeatureFlagDescriptor {
  key: string;
  labelEn: string;
  labelAr: string;
  description: string;
  defaultEnabled: boolean;
  introducedIn: string;
}

export const DEFAULT_FEATURE_FLAGS_CATALOG: FeatureFlagDescriptor[] = [
  {
    key: 'photo_pipeline',
    labelEn: 'Standard Profile Photo Pipeline',
    labelAr: 'معالج الصور القياسي للموظفين',
    description: 'Automatic 600x750 white-background employee portrait pipeline with retake studio',
    defaultEnabled: true,
    introducedIn: '1.0.0',
  },
  {
    key: 'two_stage_approvals',
    labelEn: 'Project-Scoped Two-Stage Approvals',
    labelAr: 'اعتماد الحضور على مرحلتين للمشاريع',
    description: 'Project Admin stage-1 and Project Manager stage-2 daily attendance approvals',
    defaultEnabled: true,
    introducedIn: '1.0.0',
  },
  {
    key: 'field_activity_workflow',
    labelEn: 'Field Activity Outside-Zone Workflow',
    labelAr: 'سير عمل النشاط الميداني خارج النطاق',
    description: 'Outside-zone punch categorization, attachment upload, and Project Manager approval',
    defaultEnabled: true,
    introducedIn: '1.0.0',
  },
  {
    key: 'mobile_geofence_precheck',
    labelEn: 'Mobile Geofence Location Test',
    labelAr: 'اختبار الموقع الجغرافي في تطبيق الجوال',
    description: 'Side-effect-free mobile punch precheck and explicit location turn-on flow',
    defaultEnabled: true,
    introducedIn: '1.0.0',
  },
  {
    key: 'shift_notes_v1_1',
    labelEn: 'Shift Handover Notes (1.1.0 Preview)',
    labelAr: 'ملاحظات تسليم الوردية',
    description: 'Optional shift handover note field rolled out behind per-company feature flag',
    defaultEnabled: false,
    introducedIn: '1.1.0',
  },
  {
    key: 'menu_leave',
    labelEn: 'Leave Menu Group (v1.1.0)',
    labelAr: 'قائمة الإجازات',
    description: 'Controls visibility and access to the Leave portal group (leave dashboard, requests, balance, holidays)',
    defaultEnabled: true,
    introducedIn: '1.1.0',
  },
  {
    key: 'menu_payroll',
    labelEn: 'Payroll Menu Group (v1.1.0)',
    labelAr: 'قائمة الرواتب',
    description: 'Controls visibility and access to Payroll portal entries (pay slips, loans, reimbursements, contracts, reports)',
    defaultEnabled: true,
    introducedIn: '1.1.0',
  },
  {
    key: 'menu_projects',
    labelEn: 'Projects Menu Group (v1.1.0)',
    labelAr: 'قائمة المشاريع',
    description: 'Controls visibility and access to Projects portal entries (project dashboard, tasks, timesheets)',
    defaultEnabled: true,
    introducedIn: '1.1.0',
  },
  {
    key: 'menu_assets',
    labelEn: 'Assets Menu Group (v1.1.0)',
    labelAr: 'قائمة الأصول والعهد',
    description: 'Controls visibility and access to Asset management entries (assets, branches, requests, allocations)',
    defaultEnabled: true,
    introducedIn: '1.1.0',
  },
  {
    key: 'menu_offboarding',
    labelEn: 'Offboarding Menu Group (v1.1.0)',
    labelAr: 'قائمة إنهاء الخدمة',
    description: 'Controls visibility and access to Offboarding portal entries',
    defaultEnabled: true,
    introducedIn: '1.1.0',
  },
  {
    key: 'bulk_attendance',
    labelEn: 'Bulk Attendance Entry (v1.2.0)',
    labelAr: 'التحضير الجماعي للموظفين',
    description: 'Enables Attendance > Bulk Attendance multi-day grid, quick fill, and overwrite history',
    defaultEnabled: true,
    introducedIn: '1.2.0',
  },
  {
    key: 'roles_permissions',
    labelEn: 'Roles & Permissions Matrix (v1.3.0)',
    labelAr: 'الأدوار والصلاحيات ومصفوفة التحكم',
    description: 'Enables Settings > Roles and Permissions custom roles, user group drawers, and instant V/A/E/D matrix enforcement',
    defaultEnabled: true,
    introducedIn: '1.3.0',
  },
  {
    key: 'attendance_shifts',
    labelEn: 'Working Shifts Management (v1.4.0)',
    labelAr: 'إدارة ورديات العمل',
    description: 'Enables Attendance > Shifts catalog, overnight rules, effective-dated changes, and CSV/PDF import-export',
    defaultEnabled: true,
    introducedIn: '1.4.0',
  },
  {
    key: 'attendance_shift_roster',
    labelEn: 'Shift Roster Scheduler (v1.4.0)',
    labelAr: 'جدول المناوبات والورديات',
    description: 'Enables Attendance > Shift Roster multi-day calendar, pattern repeat, conflict warnings, and mobile publish sync',
    defaultEnabled: true,
    introducedIn: '1.4.0',
  },
  {
    key: 'documentVault',
    labelEn: 'Per-Company Document Vault (v1.5.0)',
    labelAr: 'خزنة المستندات السحابية للشركة',
    description: 'Allows each company to choose built-in storage, Cloudflare R2, Google Drive, or Microsoft OneDrive for employee documents and photos',
    defaultEnabled: false,
    introducedIn: '1.5.0',
  },
  {
    key: 'assets_module',
    labelEn: 'Enterprise Assets & Custody Module (v1.6.0)',
    labelAr: 'وحدة إدارة الأصول والعهد',
    description: 'Enables full Asset Register, Deploy & Handover, Physical Audit, QR asset pages, spare parts & depreciation, and Valuation Reports',
    defaultEnabled: true,
    introducedIn: '1.6.0',
  },
  {
    key: 'my_space',
    labelEn: 'Employee My Space Portal (v1.7.0)',
    labelAr: 'بوابة مساحتي للموظف',
    description: 'Groups My Attendance, My Attendance History, My Documents, and Profile Update into the top My Space sidebar section',
    defaultEnabled: true,
    introducedIn: '1.7.0',
  },
  {
    key: 'attendance_appeals',
    labelEn: 'Attendance Appeals Workflow (v1.7.0)',
    labelAr: 'تظلمات الحضور والمراجعات',
    description: 'Allows employees to submit past-date attendance appeals and HR/managers to approve or reject them',
    defaultEnabled: true,
    introducedIn: '1.7.0',
  },
  {
    key: 'attendance_report',
    labelEn: 'Multi-Month Attendance Report (v1.7.0)',
    labelAr: 'تقرير الحضور الشهري الشامل',
    description: 'Enables A3 B&W PDF and Excel-formula Attendance Report grouped by project or department',
    defaultEnabled: true,
    introducedIn: '1.7.0',
  },
];

export function defaultFeatureFlagsMap(overrides?: Record<string, boolean>): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const item of DEFAULT_FEATURE_FLAGS_CATALOG) {
    out[item.key] = item.defaultEnabled;
  }
  if (overrides) {
    for (const [k, v] of Object.entries(overrides)) {
      if (typeof v === 'boolean') {
        out[k] = v;
      }
    }
  }
  return out;
}

export function isValidSemver(version: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(version.trim());
}

export function parseSemver(version: string): ParsedSemver {
  const clean = version.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(clean);
  if (!match) {
    throw new Error(`Invalid semantic version "${version}". Expected MAJOR.MINOR.PATCH`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`,
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  return pa.patch - pb.patch;
}

export function isWithinRollbackWindow(olderVersion: string, newerVersion: string): boolean {
  const oldV = parseSemver(olderVersion);
  const newV = parseSemver(newerVersion);
  if (oldV.major !== newV.major) return false;
  return newV.minor - oldV.minor <= 1 && newV.minor >= oldV.minor;
}

let cachedCodeVersion: string | null = null;

export function getCodeVersion(versionFilePath = path.resolve(process.cwd(), 'VERSION')): string {
  if (process.env.APP_VERSION_OVERRIDE && isValidSemver(process.env.APP_VERSION_OVERRIDE)) {
    return process.env.APP_VERSION_OVERRIDE.trim();
  }
  if (cachedCodeVersion && versionFilePath === path.resolve(process.cwd(), 'VERSION')) {
    return cachedCodeVersion;
  }
  const raw = fs.readFileSync(versionFilePath, 'utf8').trim();
  const parsed = parseSemver(raw);
  if (versionFilePath === path.resolve(process.cwd(), 'VERSION')) {
    cachedCodeVersion = parsed.raw;
  }
  return parsed.raw;
}

export function resetCachedCodeVersion(): void {
  cachedCodeVersion = null;
}

export interface BuildMetadata {
  version: string;
  buildDateUtc: string | null;
  nodeVersion: string;
  target?: string;
}

let cachedBuildMeta: BuildMetadata | null = null;

export function getBuildMetadata(
  metaFilePath = path.resolve(process.cwd(), 'dist-server', 'build-meta.json'),
): BuildMetadata {
  if (cachedBuildMeta && metaFilePath === path.resolve(process.cwd(), 'dist-server', 'build-meta.json')) {
    return cachedBuildMeta;
  }
  let version = '1.5.0';
  try {
    version = getCodeVersion();
  } catch {
    // ignore missing VERSION in partial environments
  }
  let buildDateUtc: string | null = null;
  let target: string | undefined;
  try {
    if (fs.existsSync(metaFilePath)) {
      const parsed = JSON.parse(fs.readFileSync(metaFilePath, 'utf8')) as Partial<BuildMetadata>;
      if (parsed.version && isValidSemver(parsed.version)) version = parsed.version;
      if (typeof parsed.buildDateUtc === 'string' && parsed.buildDateUtc.trim()) {
        buildDateUtc = parsed.buildDateUtc.trim();
      }
      if (typeof parsed.target === 'string' && parsed.target.trim()) {
        target = parsed.target.trim();
      }
    }
  } catch {
    // ignore malformed build meta
  }
  const result: BuildMetadata = {
    version,
    buildDateUtc,
    nodeVersion: process.version,
    ...(target ? { target } : {}),
  };
  if (metaFilePath === path.resolve(process.cwd(), 'dist-server', 'build-meta.json')) {
    cachedBuildMeta = result;
  }
  return result;
}

export const BASELINE_SCHEMA_VERSION = '1.0.0';
