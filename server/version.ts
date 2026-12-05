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

export const BASELINE_SCHEMA_VERSION = '1.0.0';
