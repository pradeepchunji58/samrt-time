import crypto from 'node:crypto';
import express from 'express';
import {
  generateTemporaryPassword,
  hashPassword,
  uuidv7,
  verifyPassword,
} from '../crypto.ts';
import type { AppContext } from '../app-context.ts';
import { getAllowedProjectIds, getVisibleTeamUserIds } from '../modules/identity.ts';
import {
  parseInvitationSpreadsheet,
  toInvitationDTO,
  type NationalIdType,
} from '../modules/invitations.ts';
import { evaluateCandidateCompleteness } from '../modules/onboarding.ts';
import {
  evaluateDailyAttendance,
  FIELD_ACTIVITY_CATEGORIES,
  getLocalMinutesOfDay,
  isIpAllowedInCidrs,
  StandardPunchSource,
  type ApprovalExceptionCode,
  type DailyApprovalState,
  type FieldActivityCategory,
  type PunchSourceType,
  type PunchType,
} from '../modules/attendance_engine.ts';
import {
  BROWSER_LOCATION_SPOOF_NOTICE,
  evaluateGeofenceCheck,
  type LatLng,
  type OutsideZonePolicy,
} from '../modules/geofence.ts';
import { GeocoderError } from '../modules/geocoder.ts';
import {
  rebuildSnapshotFromEvents,
  type ExpectedEmployeeMeta,
} from '../modules/monitoring.ts';
import {
  MAX_PHOTO_UPLOAD_BYTES,
  PHOTO_CONSENT_LINE,
  PLACEHOLDER_PORTRAIT_SVG,
  processEmployeePhoto,
  STANDARD_CHIN_CROP_RATIONALE,
  type PhotoAdjustments,
} from '../modules/photo-pipeline.ts';
import { VaultProviderError } from '../modules/document-vault.ts';
import { renderGenericTableReportPdf } from '../modules/pdf-engine.ts';
import {
  resolveEmployeeSchedule,
  type ShiftType,
} from '../modules/scheduling.ts';
import {
  buildBulkAttendanceGrid,
  formatHHMM24To12Label,
  formatUtcToLocalHHMM,
  getBulkCalendarMeta,
  isValidIsoDate,
  saveBulkAttendanceBatch,
  type BulkAttendanceSaveEntryInput,
} from '../modules/bulk_attendance.ts';
import {
  formatUtcTime12h,
  getTimezoneOffsetLabel,
  isCheckOutBeforeShiftEnd,
  resolveEarlyCheckoutMode,
  resolveEffectivePunchSources,
  resolveGreetingPeriod,
  verifyWorkSiteQrToken,
} from '../modules/attendance-policies.ts';
import { createAttendanceAppealsRouter } from './attendance-appeals-router.ts';
import { createAttendanceReportRouter } from './attendance-report-router.ts';
import { createMySpaceRouter } from './my-space-router.ts';
import { defaultFeatureFlagsMap } from '../version.ts';
import {
  collectAllPermissions,
  defaultCompanyPolicies,
  defaultOnboardingConfig,
  defaultPhotoSettings,
  type Company,
  type EmployeeRecord,
  type Role,
  type WorkSite,
} from '../store.ts';

export interface RequestPrincipal {
  sessionId: string;
  scope: 'workspace' | 'onboarding';
  invitationId?: string;
  userId: string;
  companyId: string;
  activeCompanyId: string;
  email: string;
  fullName: string;
  role: Role;
  projectScope?: 'all' | 'assigned';
  departmentScope?: 'all' | 'assigned' | 'specific';
  allowedDepartments?: string[];
  sensitiveData?: {
    salaryPayroll: boolean;
    nationalId: boolean;
    contactInfo: boolean;
    gpsLocation: boolean;
    confidentialDocs: boolean;
  };
  assignedProjectIds?: string[];
  permissions: string[];
  pageMatrix?: Record<string, { view: boolean; add: boolean; edit: boolean; delete: boolean; extras: Record<string, boolean> }>;
  mustChangePassword: boolean;
}

export interface RequestWithAuth extends express.Request {
  principal?: RequestPrincipal;
}

export interface RouterDeps {
  authMiddleware: express.RequestHandler;
  onboardingMiddleware: express.RequestHandler;
  optionalSessionMiddleware: express.RequestHandler;
  requirePermission: (perm: string) => express.RequestHandler;
  requireModule: (moduleId: string) => express.RequestHandler;
  asyncHandler: (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ) => express.RequestHandler;
  setSessionCookie: (req: express.Request, res: express.Response, value: string, maxAgeSeconds: number) => void;
  setCsrfCookie: (req: express.Request, res: express.Response, value: string) => void;
}

function validatePasswordAgainstPolicy(password: string, policy: Company['signInPolicy']): string | null {
  if (password.length < policy.minPasswordLength) {
    return `Password must be at least ${policy.minPasswordLength} characters per company sign-in policy`;
  }
  if (policy.requireUppercase && !/[A-Z]/.test(password)) {
    return 'Password must include at least one uppercase letter per company sign-in policy';
  }
  if (policy.requireNumber && !/[0-9]/.test(password)) {
    return 'Password must include at least one number per company sign-in policy';
  }
  return null;
}

function localDateInTimezone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function addDaysToIsoDate(dateStr: string, delta: number): string {
  const ms = Date.parse(`${dateStr}T12:00:00Z`) + delta * 86400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function csvEscape(v: string | number | boolean | null | undefined): string {
  const s = v === null || v === undefined ? '' : String(v);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function resolveEmployeePhotoUrl(
  emp: { photoStatus?: string; processedPhotoFileId?: string; photoFileId?: string } | null | undefined,
): string | null {
  if (!emp) return null;
  if (emp.photoStatus === 'needs_review') {
    return '/api/v1/employees/photos/placeholder';
  }
  if (emp.processedPhotoFileId) {
    return `/api/v1/employees/photos/${encodeURIComponent(emp.processedPhotoFileId)}`;
  }
  if (emp.photoFileId) {
    return `/api/v1/employees/photos/${encodeURIComponent(emp.photoFileId)}`;
  }
  return null;
}

function extractClientIp(req: express.Request): string {
  const xff = req.headers['x-forwarded-for'];
  const first = typeof xff === 'string' ? xff.split(',')[0]?.trim() : '';
  return first || req.ip || req.socket?.remoteAddress || '127.0.0.1';
}

function parseAdjustments(raw: unknown): PhotoAdjustments | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    zoom: typeof obj.zoom === 'number' && Number.isFinite(obj.zoom) ? obj.zoom : undefined,
    offsetX: typeof obj.offsetX === 'number' && Number.isFinite(obj.offsetX) ? obj.offsetX : undefined,
    offsetY: typeof obj.offsetY === 'number' && Number.isFinite(obj.offsetY) ? obj.offsetY : undefined,
    rotationDeg: typeof obj.rotationDeg === 'number' && Number.isFinite(obj.rotationDeg) ? obj.rotationDeg : undefined,
    brightness: typeof obj.brightness === 'number' && Number.isFinite(obj.brightness) ? obj.brightness : undefined,
  };
}

export function createModulesRouter(ctx: AppContext, deps: RouterDeps): express.Router {
  const router = express.Router();
  const {
    authMiddleware,
    onboardingMiddleware,
    optionalSessionMiddleware,
    requirePermission,
    requireModule,
    asyncHandler,
    setSessionCookie,
    setCsrfCookie,
  } = deps;

  // =========================================================================
  // TASK 4: Identity, Sessions, Device Revoke, Forced Password Change & HR Reset
  // =========================================================================

  router.post(
    '/auth/change-password',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const { currentPassword, newPassword } = req.body ?? {};
      if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
        res.status(400).json({ error: 'Current password and new password are required', code: 'INVALID_INPUT' });
        return;
      }
      const store = ctx.getStore();
      const user = await store.getUserById(p.userId);
      if (!user || !verifyPassword(currentPassword, user.passwordHash)) {
        res.status(401).json({ error: 'Current password is incorrect', code: 'INVALID_CREDENTIALS' });
        return;
      }
      if (currentPassword === newPassword) {
        res.status(400).json({ error: 'New password must differ from temporary or current password', code: 'SAME_PASSWORD' });
        return;
      }
      const company = await store.getCompanyById(user.companyId);
      const policy = company?.signInPolicy ?? defaultCompanyPolicies().signInPolicy;
      const pwdErr = validatePasswordAgainstPolicy(newPassword, policy);
      if (pwdErr) {
        res.status(400).json({ error: pwdErr, code: 'WEAK_PASSWORD' });
        return;
      }
      await store.updateUserPassword(user.id, hashPassword(newPassword), false);
      ctx.sessions.setMustChangePassword(user.id, false);
      await store.appendAudit({
        companyId: p.activeCompanyId,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'auth.password_changed',
        targetType: 'user',
        targetId: user.id,
        summary: 'User updated password and cleared forced-change requirement',
      });
      res.json({ ok: true, mustChangePassword: false });
    }),
  );

  router.get(
    '/auth/sessions',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const devices = ctx.sessions.listDevicesForUser(p.userId, p.sessionId);
      res.json({ items: devices });
    }),
  );

  router.delete(
    '/auth/sessions/:sessionId',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const sessionId = String(req.params.sessionId || '');
      const ok = ctx.sessions.revokeSessionForUser(sessionId, p.userId);
      if (!ok) {
        res.status(404).json({ error: 'Session not found', code: 'NOT_FOUND' });
        return;
      }
      if (sessionId === p.sessionId) {
        setSessionCookie(req, res, '', -1);
      }
      await ctx.getStore().appendAudit({
        companyId: p.activeCompanyId,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'auth.session_revoked',
        targetType: 'session',
        targetId: sessionId,
        summary: 'User revoked a device session',
      });
      res.status(204).end();
    }),
  );

  router.post(
    '/auth/sessions/revoke-others',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const revokedCount = ctx.sessions.revokeOtherSessionsForUser(p.sessionId, p.userId);
      await ctx.getStore().appendAudit({
        companyId: p.activeCompanyId,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'auth.other_sessions_revoked',
        targetType: 'user',
        targetId: p.userId,
        summary: `Revoked ${revokedCount} other device session(s)`,
      });
      res.json({ revokedCount });
    }),
  );

  router.get(
    '/auth/permissions',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      res.json({
        allPermissions: collectAllPermissions(),
        rolePermissions: p.permissions,
        role: p.role,
      });
    }),
  );

  router.post(
    '/employees/:employeeId/reset-password',
    authMiddleware,
    requireModule('employees'),
    requirePermission('auth:reset_password'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const targetKey = String(req.params.employeeId || '');
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.id === targetKey || e.userId === targetKey);
      if (!emp) {
        res.status(404).json({ error: 'Employee not found in active company', code: 'NOT_FOUND' });
        return;
      }
      const temporaryPassword = generateTemporaryPassword();
      await store.updateUserPassword(emp.userId, hashPassword(temporaryPassword), true);
      ctx.sessions.revokeAllForUser(emp.userId);
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'auth.password_reset_by_hr',
        targetType: 'employee',
        targetId: emp.id,
        summary: `Issued one-time temporary password for ${emp.employeeCode || emp.fullName}`,
      });
      res.json({
        userId: emp.userId,
        employeeId: emp.id,
        employeeCode: emp.employeeCode,
        temporaryPassword,
        mustChangePassword: true,
      });
    }),
  );

  // =========================================================================
  // TASK C3: Per-user Table Column Preferences, All Employees, Documents
  // =========================================================================

  router.get(
    '/preferences/table-columns/:tableKey',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const tableKey = String(req.params.tableKey || '').trim().slice(0, 120);
      if (!tableKey) {
        res.status(400).json({ error: 'tableKey is required', code: 'INVALID_INPUT' });
        return;
      }
      const pref = await ctx.getStore().getTableColumnPreference(p.activeCompanyId, p.userId, tableKey);
      res.json({
        tableKey,
        visibleColumns: pref?.visibleColumns ?? null,
        columnOrder: pref?.columnOrder ?? null,
        updatedAtUtc: pref?.updatedAtUtc ?? null,
      });
    }),
  );

  router.put(
    '/preferences/table-columns/:tableKey',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const tableKey = String(req.params.tableKey || '').trim().slice(0, 120);
      if (!tableKey) {
        res.status(400).json({ error: 'tableKey is required', code: 'INVALID_INPUT' });
        return;
      }
      const b = req.body ?? {};
      const visibleColumns = Array.isArray(b.visibleColumns)
        ? b.visibleColumns.map((x: unknown) => String(x || '').trim()).filter(Boolean)
        : [];
      const columnOrder = Array.isArray(b.columnOrder)
        ? b.columnOrder.map((x: unknown) => String(x || '').trim()).filter(Boolean)
        : [];
      const pref = {
        id: `${p.activeCompanyId}:${p.userId}:${tableKey}`,
        companyId: p.activeCompanyId,
        userId: p.userId,
        tableKey,
        visibleColumns,
        columnOrder,
        updatedAtUtc: new Date().toISOString(),
      };
      await ctx.getStore().saveTableColumnPreference(pref);
      res.json(pref);
    }),
  );

  router.delete(
    '/preferences/table-columns/:tableKey',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const tableKey = String(req.params.tableKey || '').trim().slice(0, 120);
      if (!tableKey) {
        res.status(400).json({ error: 'tableKey is required', code: 'INVALID_INPUT' });
        return;
      }
      await ctx.getStore().deleteTableColumnPreference(p.activeCompanyId, p.userId, tableKey);
      res.json({ ok: true, tableKey });
    }),
  );

  function parseMultiFilterParam(raw: unknown): string[] {
    if (Array.isArray(raw)) {
      return raw.flatMap((v) => String(v || '').split(',')).map((s) => s.trim()).filter(Boolean);
    }
    if (typeof raw === 'string') {
      return raw.split(',').map((s) => s.trim()).filter(Boolean);
    }
    return [];
  }

  function safeDecryptSensitive(cipherText: string, maskedFallback: string): string {
    try {
      const dec = ctx.cipher.decrypt(cipherText);
      return dec || maskedFallback;
    } catch {
      return maskedFallback;
    }
  }

  function filterAndSortEmployees(params: {
    principal: RequestPrincipal;
    allInCompany: EmployeeRecord[];
    matched: EmployeeRecord[];
    sites: WorkSite[];
    workSiteIds: string[];
    departments: string[];
    sortBy: string;
    sortDir: 'asc' | 'desc';
  }): { forbidden: boolean; rows: EmployeeRecord[]; siteMap: Map<string, WorkSite> } {
    const { principal: p, allInCompany, matched, sites, workSiteIds, departments, sortBy, sortDir } = params;
    const siteMap = new Map(sites.map((s) => [s.id, s]));
    const visibleSet = getVisibleTeamUserIds(p, allInCompany);
    const allowedProjects = getAllowedProjectIds(p, allInCompany);
    if (workSiteIds.length > 0 && allowedProjects && workSiteIds.some((id) => !allowedProjects.has(id))) {
      return { forbidden: true, rows: [], siteMap };
    }
    const wsFilterSet = workSiteIds.length > 0 ? new Set(workSiteIds) : null;
    const deptFilterSet = departments.length > 0 ? new Set(departments.map((d) => d.toLowerCase())) : null;

    const filtered = matched.filter((e) => {
      if (visibleSet && !visibleSet.has(e.userId)) return false;
      if (allowedProjects) {
        const inAllowed =
          allowedProjects.has(e.workSiteId) ||
          (Array.isArray(e.assignedProjectIds) && e.assignedProjectIds.some((pid) => allowedProjects.has(pid)));
        if (!inAllowed && e.userId !== p.userId) return false;
      }
      if (wsFilterSet) {
        const matchesWs =
          wsFilterSet.has(e.workSiteId) ||
          (Array.isArray(e.assignedProjectIds) && e.assignedProjectIds.some((pid) => wsFilterSet.has(pid)));
        if (!matchesWs) return false;
      }
      if (deptFilterSet && !deptFilterSet.has((e.department || '').toLowerCase())) return false;
      return true;
    });

    const dir = sortDir === 'desc' ? -1 : 1;
    const sorted = [...filtered].sort((a, b) => {
      let va = '';
      let vb = '';
      if (sortBy === 'employeeCode') {
        va = (a.employeeCode || a.userId || '').toLowerCase();
        vb = (b.employeeCode || b.userId || '').toLowerCase();
      } else if (sortBy === 'projectName') {
        va = (siteMap.get(a.workSiteId)?.name || a.workSiteId || '').toLowerCase();
        vb = (siteMap.get(b.workSiteId)?.name || b.workSiteId || '').toLowerCase();
      } else if (sortBy === 'department') {
        va = `${a.department || ''} ${a.role}`.toLowerCase();
        vb = `${b.department || ''} ${b.role}`.toLowerCase();
      } else if (sortBy === 'role') {
        va = (a.role || '').toLowerCase();
        vb = (b.role || '').toLowerCase();
      } else if (sortBy === 'designation') {
        va = (a.designation || a.jobTitle || '').toLowerCase();
        vb = (b.designation || b.jobTitle || '').toLowerCase();
      } else if (sortBy === 'email') {
        va = (a.email || '').toLowerCase();
        vb = (b.email || '').toLowerCase();
      } else if (sortBy === 'active') {
        va = a.active ? '1' : '0';
        vb = b.active ? '1' : '0';
      } else if (sortBy === 'createdAtUtc') {
        va = a.createdAtUtc || '';
        vb = b.createdAtUtc || '';
      } else {
        va = (a.fullName || '').toLowerCase();
        vb = (b.fullName || '').toLowerCase();
      }
      if (va < vb) return -1 * dir;
      if (va > vb) return 1 * dir;
      return 0;
    });

    return { forbidden: false, rows: sorted, siteMap };
  }

  const EMPLOYEE_EXPORT_COLUMNS: Record<
    string,
    { header: string; weight: number; getValue: (e: EmployeeRecord, siteMap: Map<string, WorkSite>, canViewSensitive: boolean, canUnmaskPhone: boolean) => string }
  > = {
    employeeCode: {
      header: 'Employee ID',
      weight: 1.0,
      getValue: (e) => e.employeeCode || e.userId,
    },
    fullName: {
      header: 'Employee Name',
      weight: 1.8,
      getValue: (e) => (e.fullNameAr ? `${e.fullName} (${e.fullNameAr})` : e.fullName),
    },
    workSiteName: {
      header: 'Project',
      weight: 1.3,
      getValue: (e, siteMap) => siteMap.get(e.workSiteId)?.name || (e.workSiteId || 'No project'),
    },
    departmentRole: {
      header: 'Department / Role',
      weight: 1.4,
      getValue: (e) => `${e.department} / ${e.role}`,
    },
    nationalId: {
      header: 'Iqama ID',
      weight: 1.15,
      getValue: (e, _sm, canViewSensitive) =>
        canViewSensitive ? safeDecryptSensitive(e.nationalIdEncrypted, e.nationalIdMasked) : e.nationalIdMasked,
    },
    mobile: {
      header: 'Mobile Number',
      weight: 1.15,
      getValue: (e, _sm, _cvs, canUnmaskPhone) =>
        canUnmaskPhone ? safeDecryptSensitive(e.mobileEncrypted, e.mobileMasked) : e.mobileMasked,
    },
    email: {
      header: 'Email',
      weight: 1.5,
      getValue: (e) => e.email,
    },
    designation: {
      header: 'Designation',
      weight: 1.2,
      getValue: (e) => e.designation || e.jobTitle || '—',
    },
    employeeType: {
      header: 'Personnel Type',
      weight: 0.9,
      getValue: (e) => e.employeeType || 'TDC',
    },
    photoStatus: {
      header: 'Photo Status',
      weight: 0.9,
      getValue: (e) => e.photoStatus || 'none',
    },
    consent: {
      header: 'Consent',
      weight: 1.0,
      getValue: (e) => `${e.consentVersion} · ${e.consentRecordedAtUtc.slice(0, 10)}`,
    },
    active: {
      header: 'Status',
      weight: 0.75,
      getValue: (e) => (e.active ? 'Active' : 'Inactive'),
    },
  };

  const DEFAULT_EMPLOYEE_COLUMNS = ['employeeCode', 'fullName', 'workSiteName', 'departmentRole', 'nationalId', 'mobile'];

  router.get(
    '/employees',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const rawQuery = typeof req.query.q === 'string' ? req.query.q : typeof req.query.search === 'string' ? req.query.search : '';
      const q = rawQuery.trim();
      const singleSite = typeof req.query.workSiteId === 'string' && req.query.workSiteId.trim() ? [req.query.workSiteId.trim()] : [];
      const workSiteIds = Array.from(new Set([...singleSite, ...parseMultiFilterParam(req.query.workSiteIds)]));
      const departments = parseMultiFilterParam(req.query.departments);
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy.trim() : 'fullName';
      const sortDir = req.query.sortDir === 'desc' ? 'desc' : 'asc';
      const searchHash = q ? ctx.cipher.searchHash(q) : '';

      const [allInCompany, matched, sites] = await Promise.all([
        store.listEmployees(cid, '', ''),
        store.listEmployees(cid, q, searchHash),
        store.listWorkSites(cid),
      ]);
      const { forbidden, rows, siteMap } = filterAndSortEmployees({
        principal: p,
        allInCompany,
        matched,
        sites,
        workSiteIds,
        departments,
        sortBy,
        sortDir,
      });
      if (forbidden) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const canViewSensitive = p.permissions.includes('*') || p.permissions.includes('employees:view_sensitive');
      const canUnmaskPhone = canViewSensitive || p.permissions.includes('employees:unmask_phone');

      const items = rows.map((e) => ({
        id: e.id,
        companyId: e.companyId,
        userId: e.userId,
        employeeCode: e.employeeCode,
        fullName: e.fullName,
        fullNameAr: e.fullNameAr,
        email: e.email,
        role: e.role,
        employeeType: e.employeeType ?? 'TDC',
        contractorId: e.contractorId ?? null,
        assignedProjectIds: e.assignedProjectIds,
        department: e.department,
        jobTitle: e.jobTitle,
        designation: e.designation || e.jobTitle || '',
        workSiteId: e.workSiteId,
        workSiteName: siteMap.get(e.workSiteId)?.name || (e.workSiteId || ''),
        managerId: e.managerId,
        joiningDate: e.joiningDate,
        shiftId: e.shiftId,
        geofenceZoneId: e.geofenceZoneId,
        photoFileId: e.photoFileId,
        processedPhotoFileId: e.processedPhotoFileId,
        pendingPhotoFileId: e.pendingPhotoFileId,
        processedPhotoUrl: resolveEmployeePhotoUrl(e),
        photoStatus: e.photoStatus ?? 'none',
        photoReviewComment: e.photoReviewComment,
        photoUpdatedAtUtc: e.photoUpdatedAtUtc,
        photoChinCropRatio: e.photoChinCropRatio,
        nationalIdMasked: e.nationalIdMasked,
        ...(canViewSensitive ? { nationalId: safeDecryptSensitive(e.nationalIdEncrypted, e.nationalIdMasked) } : {}),
        mobileMasked: e.mobileMasked,
        ...(canUnmaskPhone ? { mobile: safeDecryptSensitive(e.mobileEncrypted, e.mobileMasked) } : {}),
        consentRecordedAtUtc: e.consentRecordedAtUtc,
        consentVersion: e.consentVersion,
        retentionUntilUtc: e.retentionUntilUtc,
        active: e.active,
        createdAtUtc: e.createdAtUtc,
      }));
      res.json({ items, canViewSensitive, canUnmaskPhone });
    }),
  );

  router.get(
    '/employees/export',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const singleSite = typeof req.query.workSiteId === 'string' && req.query.workSiteId.trim() ? [req.query.workSiteId.trim()] : [];
      const workSiteIds = Array.from(new Set([...singleSite, ...parseMultiFilterParam(req.query.workSiteIds)]));
      const departments = parseMultiFilterParam(req.query.departments);
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy.trim() : 'fullName';
      const sortDir = req.query.sortDir === 'desc' ? 'desc' : 'asc';
      const requestedCols = parseMultiFilterParam(req.query.columns).filter((k) => Boolean(EMPLOYEE_EXPORT_COLUMNS[k]));
      const colKeys = requestedCols.length > 0 ? requestedCols : DEFAULT_EMPLOYEE_COLUMNS;
      const searchHash = q ? ctx.cipher.searchHash(q) : '';

      const [allInCompany, matched, sites] = await Promise.all([
        store.listEmployees(cid, '', ''),
        store.listEmployees(cid, q, searchHash),
        store.listWorkSites(cid),
      ]);
      const { forbidden, rows: filtered, siteMap } = filterAndSortEmployees({
        principal: p,
        allInCompany,
        matched,
        sites,
        workSiteIds,
        departments,
        sortBy,
        sortDir,
      });
      if (forbidden) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const canViewSensitive = p.permissions.includes('*') || p.permissions.includes('employees:view_sensitive');
      const canUnmaskPhone = canViewSensitive || p.permissions.includes('employees:unmask_phone');
      const headers = colKeys.map((k) => EMPLOYEE_EXPORT_COLUMNS[k].header);
      const lines = [
        headers.map((h) => csvEscape(h)).join(','),
        ...filtered.map((e) =>
          colKeys
            .map((k) => csvEscape(EMPLOYEE_EXPORT_COLUMNS[k].getValue(e, siteMap, canViewSensitive, canUnmaskPhone)))
            .join(','),
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="employees-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.send(lines.join('\n'));
    }),
  );

  router.get(
    '/employees/pdf',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const singleSite = typeof req.query.workSiteId === 'string' && req.query.workSiteId.trim() ? [req.query.workSiteId.trim()] : [];
      const workSiteIds = Array.from(new Set([...singleSite, ...parseMultiFilterParam(req.query.workSiteIds)]));
      const departments = parseMultiFilterParam(req.query.departments);
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy.trim() : 'fullName';
      const sortDir = req.query.sortDir === 'desc' ? 'desc' : 'asc';
      const requestedCols = parseMultiFilterParam(req.query.columns).filter((k) => Boolean(EMPLOYEE_EXPORT_COLUMNS[k]));
      const colKeys = requestedCols.length > 0 ? requestedCols : DEFAULT_EMPLOYEE_COLUMNS;
      const searchHash = q ? ctx.cipher.searchHash(q) : '';

      const [company, allInCompany, matched, sites] = await Promise.all([
        store.getCompanyById(cid),
        store.listEmployees(cid, '', ''),
        store.listEmployees(cid, q, searchHash),
        store.listWorkSites(cid),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const { forbidden, rows: filtered, siteMap } = filterAndSortEmployees({
        principal: p,
        allInCompany,
        matched,
        sites,
        workSiteIds,
        departments,
        sortBy,
        sortDir,
      });
      if (forbidden) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const canViewSensitive = p.permissions.includes('*') || p.permissions.includes('employees:view_sensitive');
      const canUnmaskPhone = canViewSensitive || p.permissions.includes('employees:unmask_phone');
      const filterParts = [
        workSiteIds.length > 0 ? `Projects: ${workSiteIds.map((id) => siteMap.get(id)?.name || id).join(', ')}` : 'Projects: All',
        departments.length > 0 ? `Departments: ${departments.join(', ')}` : 'Departments: All',
        q ? `Search: "${q}"` : '',
      ].filter(Boolean);

      const pdfBuffer = await renderGenericTableReportPdf({
        company,
        fileStorage: ctx.fileStorage,
        title: 'Employee Directory Report',
        subtitle: `Total Employees: ${filtered.length}`,
        filtersSummary: filterParts.join(' · '),
        preparedBy: p.fullName,
        paperSize: 'A4',
        orientation: colKeys.length >= 6 ? 'landscape' : 'portrait',
        columns: colKeys.map((k) => ({
          key: k,
          header: EMPLOYEE_EXPORT_COLUMNS[k].header,
          widthWeight: EMPLOYEE_EXPORT_COLUMNS[k].weight,
          align: 'left',
        })),
        rows: filtered.map((e) => {
          const out: Record<string, string> = {};
          for (const k of colKeys) {
            out[k] = EMPLOYEE_EXPORT_COLUMNS[k].getValue(e, siteMap, canViewSensitive, canUnmaskPhone);
          }
          return out;
        }),
        footerNote: canViewSensitive ? 'Confidential — Sensitive IDs Authorized' : 'Official Employee Directory (IDs Masked)',
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="employees-${new Date().toISOString().slice(0, 10)}.pdf"`);
      res.send(pdfBuffer);
    }),
  );

  const EXCLUDED_DOC_TYPES_IN_DOCS_PAGE = new Set([
    'profile_photo_original',
    'profile_photo',
    'photo',
    'system_logo',
    'onboarding_internal',
  ]);

  router.get(
    '/employees/documents-overview',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const singleSite = typeof req.query.workSiteId === 'string' && req.query.workSiteId.trim() ? [req.query.workSiteId.trim()] : [];
      const workSiteIds = Array.from(new Set([...singleSite, ...parseMultiFilterParam(req.query.workSiteIds)]));
      const filterEmpId = typeof req.query.employeeId === 'string' ? req.query.employeeId.trim() : '';
      const filterDocType = typeof req.query.docType === 'string' ? req.query.docType.trim().toLowerCase() : '';
      const filterStatus = typeof req.query.reviewStatus === 'string' ? req.query.reviewStatus.trim().toLowerCase() : '';
      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

      const [employees, sites, storedDocs] = await Promise.all([
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
        store.listStoredDocuments(cid),
      ]);
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const visibleSet = getVisibleTeamUserIds(p, employees);
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (workSiteIds.length > 0 && allowedProjects && workSiteIds.some((id) => !allowedProjects.has(id))) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const empByAnyId = new Map<string, EmployeeRecord>();
      for (const emp of employees) {
        empByAnyId.set(emp.id, emp);
        empByAnyId.set(emp.userId, emp);
      }

      const wsFilterSet = workSiteIds.length > 0 ? new Set(workSiteIds) : null;
      const seenDocIds = new Set<string>();
      const items: Array<{
        id: string;
        employeeId: string;
        employeeUserId: string;
        employeeCode?: string;
        employeeName: string;
        department: string;
        workSiteId: string;
        workSiteName: string;
        docType: string;
        originalName: string;
        mimeType: string;
        sizeBytes: number;
        uploadedAtUtc: string;
        reviewStatus: 'pending' | 'approved' | 'rejected';
        reviewComment?: string;
        reviewedByName?: string;
        reviewedAtUtc?: string;
        url: string;
      }> = [];

      const isEmpAllowed = (emp: EmployeeRecord): boolean => {
        if (visibleSet && !visibleSet.has(emp.userId)) return false;
        if (allowedProjects) {
          const inAllowed =
            allowedProjects.has(emp.workSiteId) ||
            (Array.isArray(emp.assignedProjectIds) && emp.assignedProjectIds.some((pid) => allowedProjects.has(pid)));
          if (!inAllowed && emp.userId !== p.userId) return false;
        }
        if (wsFilterSet) {
          const inWs =
            wsFilterSet.has(emp.workSiteId) ||
            (Array.isArray(emp.assignedProjectIds) && emp.assignedProjectIds.some((pid) => wsFilterSet.has(pid)));
          if (!inWs) return false;
        }
        if (filterEmpId && emp.id !== filterEmpId && emp.userId !== filterEmpId) return false;
        return true;
      };

      for (const d of storedDocs) {
        const cleanType = (d.docType || '').trim().toLowerCase();
        if (!cleanType || EXCLUDED_DOC_TYPES_IN_DOCS_PAGE.has(cleanType) || cleanType.startsWith('system_')) continue;
        const emp = empByAnyId.get(d.employeeId);
        if (!emp || !isEmpAllowed(emp)) continue;
        seenDocIds.add(d.legacyFileId || d.id);
        seenDocIds.add(d.id);
        items.push({
          id: d.id,
          employeeId: emp.id,
          employeeUserId: emp.userId,
          employeeCode: emp.employeeCode,
          employeeName: emp.fullName,
          department: emp.department,
          workSiteId: emp.workSiteId,
          workSiteName: siteMap.get(emp.workSiteId)?.name || emp.workSiteId,
          docType: d.docType,
          originalName: d.originalName,
          mimeType: d.mimeType,
          sizeBytes: d.sizeBytes,
          uploadedAtUtc: d.uploadedAtUtc,
          reviewStatus: d.reviewStatus || 'pending',
          reviewComment: d.reviewComment,
          reviewedByName: d.reviewedByName,
          reviewedAtUtc: d.reviewedAtUtc,
          url: `/api/v1/employees/${encodeURIComponent(emp.id)}/documents/${encodeURIComponent(d.id)}`,
        });
      }

      for (const emp of employees) {
        if (!isEmpAllowed(emp)) continue;
        const prof = ctx.mobile.getOrCreateProfile(cid, emp);
        for (const md of prof.documents) {
          const cleanType = (md.kind || '').trim().toLowerCase();
          if (!cleanType || EXCLUDED_DOC_TYPES_IN_DOCS_PAGE.has(cleanType)) continue;
          if (seenDocIds.has(md.fileId) || seenDocIds.has(md.id)) continue;
          seenDocIds.add(md.fileId);
          items.push({
            id: md.fileId,
            employeeId: emp.id,
            employeeUserId: emp.userId,
            employeeCode: emp.employeeCode,
            employeeName: emp.fullName,
            department: emp.department,
            workSiteId: emp.workSiteId,
            workSiteName: siteMap.get(emp.workSiteId)?.name || emp.workSiteId,
            docType: md.kind,
            originalName: md.fileName,
            mimeType: md.mimeType,
            sizeBytes: md.sizeBytes,
            uploadedAtUtc: md.uploadedAtUtc,
            reviewStatus: 'pending',
            url: `/api/v1/employees/${encodeURIComponent(emp.id)}/documents/${encodeURIComponent(md.fileId)}`,
          });
        }
      }

      const filtered = items
        .filter((item) => {
          if (filterDocType && item.docType.toLowerCase() !== filterDocType) return false;
          if (filterStatus && item.reviewStatus !== filterStatus) return false;
          if (q) {
            const hay = `${item.employeeName} ${item.employeeCode || ''} ${item.originalName} ${item.docType} ${item.workSiteName}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
        .sort((a, b) => b.uploadedAtUtc.localeCompare(a.uploadedAtUtc));

      res.json({ items: filtered });
    }),
  );

  router.get(
    '/employees/documents/unassigned',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      try {
        const result = await ctx.documentVault.listUnassignedDriveFiles(cid);
        res.json(result);
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list unassigned files', code: 'VAULT_ERROR' });
      }
    }),
  );

  router.post(
    '/employees/documents/unassigned/sync',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const company = await store.getCompanyById(cid);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const overrideAccessToken = String(req.headers['x-google-access-token'] || '').trim() || undefined;
      try {
        const syncRes = await ctx.documentVault.syncPersonalGoogleDriveFolder({
          company,
          trigger: 'manual',
          actorUserId: p.userId,
          actorRole: p.role,
          actorName: p.fullName,
          overrideAccessToken,
        });
        const listed = await ctx.documentVault.listUnassignedDriveFiles(cid);
        res.json({ ...syncRes, syncState: listed.syncState });
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(500).json({ error: err instanceof Error ? err.message : 'Drive folder sync failed', code: 'VAULT_ERROR' });
      }
    }),
  );

  router.post(
    '/employees/documents/unassigned/:itemId/assign',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const itemId = String(req.params.itemId || '').trim();
      const body = (req.body ?? {}) as Record<string, unknown>;
      const employeeId = String(body.employeeId || '').trim();
      const docType = String(body.docType || '').trim();
      const renameInDrive = body.renameInDrive === true;
      const overrideAccessToken = String(req.headers['x-google-access-token'] || '').trim() || undefined;
      const store = ctx.getStore();
      const company = await store.getCompanyById(cid);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      try {
        const assigned = await ctx.documentVault.assignUnassignedDriveFile({
          company,
          itemId,
          employeeId,
          docType,
          renameInDrive,
          actorUserId: p.userId,
          actorRole: p.role,
          actorName: p.fullName,
          overrideAccessToken,
        });
        res.status(201).json(assigned);
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to assign document', code: 'VAULT_ERROR' });
      }
    }),
  );

  router.post(
    '/employees/:employeeId/documents/:docId/review',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const targetKey = String(req.params.employeeId || '').trim();
      const docId = String(req.params.docId || '').trim();
      const decisionRaw = String(req.body?.decision || '').trim().toLowerCase();
      const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
      if (decisionRaw !== 'approve' && decisionRaw !== 'reject') {
        res.status(400).json({ error: 'decision must be approve or reject', code: 'INVALID_DECISION' });
        return;
      }
      const nextStatus = decisionRaw === 'approve' ? ('approved' as const) : ('rejected' as const);
      if (nextStatus === 'rejected' && !comment) {
        res.status(400).json({ error: 'Rejection reason is required', code: 'COMMENT_REQUIRED' });
        return;
      }
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.id === targetKey || e.userId === targetKey);
      if (!emp) {
        res.status(404).json({ error: 'Employee not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (
        allowedProjects &&
        !allowedProjects.has(emp.workSiteId) &&
        !(Array.isArray(emp.assignedProjectIds) && emp.assignedProjectIds.some((pid) => allowedProjects.has(pid)))
      ) {
        res.status(403).json({ error: 'Cross-project document review denied', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const nowIso = new Date().toISOString();
      const existingStored =
        (await store.getStoredDocumentById(cid, docId)) ??
        (await store.getStoredDocumentByLegacyFileId(cid, docId));
      let stored: import('../modules/document-vault.ts').StoredDocumentRecord;
      if (existingStored) {
        stored = {
          ...existingStored,
          reviewStatus: nextStatus,
          reviewComment: comment || undefined,
          reviewedBy: p.userId,
          reviewedByName: p.fullName,
          reviewedAtUtc: nowIso,
        };
        await store.updateStoredDocument(stored);
      } else {
        const prof = ctx.mobile.getOrCreateProfile(cid, emp);
        const md = prof.documents.find((d) => d.fileId === docId || d.id === docId);
        if (!md) {
          res.status(404).json({ error: 'Document not found for employee', code: 'NOT_FOUND' });
          return;
        }
        stored = {
          id: md.fileId,
          companyId: cid,
          employeeId: emp.userId,
          legacyFileId: md.fileId,
          docType: md.kind,
          provider: 'builtin',
          providerRef: md.fileId,
          originalName: md.fileName,
          mimeType: md.mimeType,
          sizeBytes: md.sizeBytes,
          checksumSha256: '',
          uploaderUserId: emp.userId,
          uploadedAtUtc: md.uploadedAtUtc,
          reviewStatus: nextStatus,
          reviewComment: comment || undefined,
          reviewedBy: p.userId,
          reviewedByName: p.fullName,
          reviewedAtUtc: nowIso,
        };
        await store.createStoredDocument(stored);
      }

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: `employees.document_${nextStatus}`,
        targetType: 'stored_document',
        targetId: stored.id,
        summary: `${nextStatus === 'approved' ? 'Approved' : 'Rejected'} ${stored.docType} (${stored.originalName}) for ${emp.fullName}`,
        reason: comment || undefined,
      });

      res.json({
        id: stored.id,
        employeeId: emp.id,
        reviewStatus: stored.reviewStatus,
        reviewComment: stored.reviewComment,
        reviewedByName: stored.reviewedByName,
        reviewedAtUtc: stored.reviewedAtUtc,
      });
    }),
  );

  router.patch(
    '/employees/:employeeId',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const targetKey = String(req.params.employeeId || '');
      const store = ctx.getStore();
      const [employees, companyRoles] = await Promise.all([
        store.listEmployees(cid, '', ''),
        store.listCompanyRoles(cid),
      ]);
      const emp = employees.find((e) => e.id === targetKey || e.userId === targetKey);
      if (!emp) {
        res.status(404).json({ error: 'Employee not found', code: 'NOT_FOUND' });
        return;
      }
      const b = req.body ?? {};
      const activeRoleKeys = new Set(companyRoles.filter((r) => r.active).map((r) => r.key));
      const builtinFallbacks = new Set([
        'CompanyAdmin',
        'ProjectAdmin',
        'ProjectManager',
        'HR',
        'Manager',
        'Employee',
        'AssetManager',
        'StoreKeeper',
        'ProjectITAdmin',
        'DepartmentHead',
        'Auditor',
      ]);
      let nextRole: Role | undefined;
      if (typeof b.role === 'string' && b.role.trim()) {
        const candidate = b.role.trim();
        if (candidate === emp.role || activeRoleKeys.has(candidate) || builtinFallbacks.has(candidate)) {
          nextRole = candidate as Role;
        } else {
          res.status(400).json({ error: 'Selected role is invalid or retired', code: 'INVALID_ROLE' });
          return;
        }
      }

      const nextEmployeeType =
        b.employeeType === 'Contractor' || b.employeeType === 'TDC'
          ? (b.employeeType as 'TDC' | 'Contractor')
          : undefined;
      const nextContractorId =
        b.contractorId !== undefined
          ? typeof b.contractorId === 'string' && b.contractorId.trim()
            ? b.contractorId.trim()
            : undefined
          : undefined;

      if (nextEmployeeType === 'Contractor') {
        const custodies = await store.listAssetCustodies(cid);
        const primaryCustodies = custodies.filter(
          (c) => c.status === 'active' && !c.returnedAtUtc && (c.primaryEmployeeId === emp.id || c.primaryEmployeeId === emp.userId),
        );
        if (primaryCustodies.length > 0) {
          res.status(409).json({
            error: 'Employee holds active primary asset custody; return or transfer assets before switching type to Contractor.',
            code: 'CONTRACTOR_PRIMARY_CUSTODY_FORBIDDEN',
          });
          return;
        }
      }

      let projectMoveReasonNote = '';
      if (typeof b.workSiteId === 'string' && b.workSiteId !== emp.workSiteId) {
        const custodies = await store.listAssetCustodies(cid);
        const heldCustodies = custodies.filter(
          (c) =>
            c.status === 'active' &&
            !c.returnedAtUtc &&
            (c.primaryEmployeeId === emp.id ||
              c.primaryEmployeeId === emp.userId ||
              c.secondaryEmployeeId === emp.id ||
              c.secondaryEmployeeId === emp.userId),
        );
        if (heldCustodies.length > 0) {
          const [cfg, allAssets] = await Promise.all([store.getAssetConfig(cid), store.listAssets(cid)]);
          const policy = cfg?.projectMovePolicy ?? 'ask_reason';
          const assetMap = new Map(allAssets.map((a) => [a.id, a]));
          const outstandingAssets = heldCustodies.map((c) => {
            const a = assetMap.get(c.assetId);
            return {
              id: c.assetId,
              assetTag: a?.tag ?? c.assetTag,
              description: a?.description ?? '',
              custodyNumber: c.handoverNumber,
              role:
                c.primaryEmployeeId === emp.id || c.primaryEmployeeId === emp.userId ? 'primary' : 'secondary',
            };
          });
          if (policy === 'block') {
            res.status(409).json({
              error: 'Employee holds active asset custody at previous project; return or transfer assets first.',
              code: 'CUSTODY_BLOCKED',
              policy: 'block',
              outstandingAssets,
            });
            return;
          }
          const reasonRaw = typeof b.projectMoveReason === 'string' ? b.projectMoveReason.trim() : '';
          if (!reasonRaw) {
            res.status(409).json({
              error: 'Employee holds active asset custody; provide a reason to proceed with project move.',
              code: 'CUSTODY_REASON_REQUIRED',
              policy: 'ask_reason',
              outstandingAssets,
            });
            return;
          }
          projectMoveReasonNote = reasonRaw;
          const nowIso = new Date().toISOString();
          for (const oa of outstandingAssets) {
            await store.appendAssetActivity({
              id: uuidv7(),
              companyId: cid,
              assetId: oa.id,
              assetTag: oa.assetTag,
              action: 'custody.employee_project_moved',
              summary: `Custodian ${emp.fullName} moved project while holding asset: ${projectMoveReasonNote}`,
              actorUserId: p.userId,
              actorName: p.fullName,
              actorRole: p.role,
              createdAtUtc: nowIso,
            });
          }
        }
      }

      const nextAssignedProjects: string[] | undefined = Array.isArray(b.assignedProjectIds)
        ? Array.from(new Set(b.assignedProjectIds.map(String).filter(Boolean)))
        : undefined;
      const updated = await store.updateEmployeeProfile(cid, emp.id, {
        fullName: typeof b.fullName === 'string' && b.fullName.trim() ? b.fullName.trim() : undefined,
        fullNameAr: typeof b.fullNameAr === 'string' ? b.fullNameAr.trim() : undefined,
        department: typeof b.department === 'string' && b.department.trim() ? b.department.trim() : undefined,
        jobTitle: typeof b.jobTitle === 'string' ? b.jobTitle.trim() : undefined,
        workSiteId: typeof b.workSiteId === 'string' ? b.workSiteId : undefined,
        role: nextRole,
        employeeType: nextEmployeeType,
        ...(b.contractorId !== undefined ? { contractorId: nextContractorId } : {}),
        assignedProjectIds: nextAssignedProjects,
      });
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'employees.updated',
        targetType: 'employee',
        targetId: emp.id,
        summary: `Updated profile/project assignment for ${emp.fullName}${projectMoveReasonNote ? ` (Asset custody override: ${projectMoveReasonNote})` : ''}`,
        after: {
          role: updated?.role,
          employeeType: updated?.employeeType ?? 'TDC',
          contractorId: updated?.contractorId ?? null,
          workSiteId: updated?.workSiteId,
          assignedProjectIds: updated?.assignedProjectIds ?? [],
        },
        ...(projectMoveReasonNote ? { reason: projectMoveReasonNote } : {}),
      });
      res.json({
        ...updated,
        employeeType: updated?.employeeType ?? 'TDC',
        contractorId: updated?.contractorId ?? null,
        processedPhotoUrl: resolveEmployeePhotoUrl(updated),
      });
    }),
  );

  router.get(
    '/employees/:employeeId/documents',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const targetKey = String(req.params.employeeId || '');
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.id === targetKey || e.userId === targetKey);
      if (!emp) {
        res.status(404).json({ error: 'Employee not found in company', code: 'NOT_FOUND' });
        return;
      }
      const isSelf = emp.userId === p.userId;
      const visibleSet = getVisibleTeamUserIds(p, employees);
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (!isSelf) {
        if (visibleSet && !visibleSet.has(emp.userId)) {
          res.status(403).json({ error: 'Cross-team document access denied', code: 'FORBIDDEN' });
          return;
        }
        if (
          allowedProjects &&
          !allowedProjects.has(emp.workSiteId) &&
          !(Array.isArray(emp.assignedProjectIds) && emp.assignedProjectIds.some((pid) => allowedProjects.has(pid)))
        ) {
          res.status(403).json({ error: 'Cross-project document access denied', code: 'PROJECT_FORBIDDEN' });
          return;
        }
      }
      const storedDocs = (await store.listStoredDocuments(cid)).filter(
        (d) =>
          (d.employeeId === emp.id || d.employeeId === emp.userId) &&
          !EXCLUDED_DOC_TYPES_IN_DOCS_PAGE.has((d.docType || '').trim().toLowerCase()) &&
          !(d.docType || '').trim().toLowerCase().startsWith('system_'),
      );
      const seenIds = new Set<string>(storedDocs.map((d) => d.legacyFileId || d.id));
      const profile = ctx.mobile.getOrCreateProfile(cid, emp);
      const legacyItems = profile.documents
        .filter((d) => !seenIds.has(d.fileId) && !EXCLUDED_DOC_TYPES_IN_DOCS_PAGE.has((d.kind || '').trim().toLowerCase()))
        .map((d) => ({
          id: d.fileId,
          employeeId: emp.id,
          docType: d.kind,
          provider: 'builtin' as const,
          originalName: d.fileName,
          mimeType: d.mimeType,
          sizeBytes: d.sizeBytes,
          uploadedAtUtc: d.uploadedAtUtc,
          reviewStatus: 'pending' as const,
          url: `/api/v1/employees/${encodeURIComponent(emp.id)}/documents/${encodeURIComponent(d.fileId)}`,
        }));
      const items = [
        ...storedDocs.map((d) => ({
          id: d.id,
          employeeId: emp.id,
          docType: d.docType,
          provider: d.provider,
          originalName: d.originalName,
          mimeType: d.mimeType,
          sizeBytes: d.sizeBytes,
          checksumSha256: d.checksumSha256,
          uploadedAtUtc: d.uploadedAtUtc,
          reviewStatus: d.reviewStatus || ('pending' as const),
          reviewComment: d.reviewComment,
          reviewedByName: d.reviewedByName,
          reviewedAtUtc: d.reviewedAtUtc,
          url: `/api/v1/employees/${encodeURIComponent(emp.id)}/documents/${encodeURIComponent(d.id)}`,
        })),
        ...legacyItems,
      ];
      res.json({ items });
    }),
  );

  router.post(
    '/employees/:employeeId/documents',
    authMiddleware,
    requireModule('employees'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const targetKey = String(req.params.employeeId || '');
      const store = ctx.getStore();
      const [company, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.listEmployees(cid, '', ''),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const emp =
        targetKey === 'me'
          ? employees.find((e) => e.userId === p.userId)
          : employees.find((e) => e.id === targetKey || e.userId === targetKey);
      if (!emp) {
        res.status(404).json({ error: 'Employee not found in company', code: 'NOT_FOUND' });
        return;
      }
      const isSelf = emp.userId === p.userId;
      const canWrite =
        isSelf ||
        ['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role) ||
        p.permissions.includes('*') ||
        p.permissions.includes('employees:write');
      if (!canWrite) {
        res.status(403).json({ error: 'Permission denied to upload employee document', code: 'FORBIDDEN' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawData = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';
      if (!rawData) {
        res.status(400).json({ error: 'dataBase64 payload is required', code: 'VALIDATION_ERROR' });
        return;
      }
      let cleanMime = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
      let b64 = rawData;
      const dataUrlMatch = b64.match(/^data:([^;]+);base64,(.+)$/i);
      if (dataUrlMatch) {
        if (!cleanMime) cleanMime = dataUrlMatch[1].toLowerCase();
        b64 = dataUrlMatch[2];
      }
      const buffer = Buffer.from(b64, 'base64');
      const docType = typeof body.docType === 'string' && body.docType.trim()
        ? body.docType.trim()
        : typeof body.kind === 'string' && body.kind.trim()
          ? body.kind.trim()
          : 'document';
      const originalName = typeof body.originalName === 'string' && body.originalName.trim()
        ? body.originalName.trim()
        : `${docType}.bin`;

      try {
        const record = await ctx.documentVault.storeUploadedDocument({
          company,
          employeeId: emp.userId,
          docType,
          originalName,
          mimeType: cleanMime,
          buffer,
          uploaderUserId: p.userId,
          imagesOnly: docType === 'photo' || docType === 'profile_photo',
        });
        await store.appendAudit({
          companyId: cid,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'employees.document_uploaded',
          targetType: 'stored_document',
          targetId: record.id,
          summary: `Uploaded ${docType} (${record.mimeType}, ${record.sizeBytes} bytes) via ${record.provider}`,
          after: {
            employeeId: emp.id,
            docType,
            provider: record.provider,
            sizeBytes: record.sizeBytes,
          },
        });
        res.status(201).json({
          document: {
            id: record.id,
            employeeId: emp.id,
            docType: record.docType,
            provider: record.provider,
            originalName: record.originalName,
            mimeType: record.mimeType,
            sizeBytes: record.sizeBytes,
            checksumSha256: record.checksumSha256,
            uploadedAtUtc: record.uploadedAtUtc,
            url: `/api/v1/employees/${encodeURIComponent(emp.id)}/documents/${encodeURIComponent(record.id)}`,
          },
        });
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(502).json({ error: err instanceof Error ? err.message : 'Document upload failed', code: 'PROVIDER_ERROR' });
      }
    }),
  );

  router.get(
    '/employees/:employeeId/documents/:docId',
    authMiddleware,
    requireModule('employees'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const targetKey = String(req.params.employeeId || '');
      const docId = String(req.params.docId || '');
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.id === targetKey || e.userId === targetKey);
      if (!emp) {
        res.status(404).json({ error: 'Employee not found in company', code: 'NOT_FOUND' });
        return;
      }
      const isSelf = emp.userId === p.userId;
      const canRead =
        isSelf ||
        ['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role) ||
        p.permissions.includes('*') ||
        p.permissions.includes('employees:read');
      if (!canRead) {
        res.status(403).json({ error: 'Permission denied to download employee document', code: 'FORBIDDEN' });
        return;
      }
      const rec =
        (await store.getStoredDocumentById(cid, docId)) ??
        (await store.getStoredDocumentByLegacyFileId(cid, docId));
      const legacyMeta = ctx.fileStorage.getMeta(docId);
      const belongsToEmployee =
        (rec && (rec.employeeId === emp.userId || rec.employeeId === emp.id)) ||
        (legacyMeta && legacyMeta.companyId === cid && legacyMeta.ownerInvitationId === `employee:${emp.userId}`);
      if (!belongsToEmployee) {
        res.status(404).json({ error: 'Document not found for employee', code: 'NOT_FOUND' });
        return;
      }
      try {
        const doc = await ctx.documentVault.readDocumentBytesByFileId(cid, docId);
        if (!doc) {
          res.status(404).json({ error: 'Document bytes unavailable', code: 'NOT_FOUND' });
          return;
        }
        res.setHeader('Content-Type', doc.mimeType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Content-Disposition', `inline; filename="${doc.originalName.replace(/"/g, '')}"`);
        res.send(doc.buffer);
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(502).json({ error: err instanceof Error ? err.message : 'Document download failed', code: 'PROVIDER_ERROR' });
      }
    }),
  );

  router.get(
    '/employees/photos/config',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const company = await ctx.getStore().getCompanyById(cid);
      const ps = company?.photoSettings ?? defaultPhotoSettings();
      res.json({
        ...ps,
        chinCropRationale: ps.chinCropRationale || STANDARD_CHIN_CROP_RATIONALE,
        consentLine: ps.consentLine || PHOTO_CONSENT_LINE,
        processorName: ctx.imageProcessor.name,
      });
    }),
  );

  router.get(
    '/employees/photos/placeholder',
    (_req, res) => {
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(PLACEHOLDER_PORTRAIT_SVG);
    },
  );

  router.get(
    '/employees/photo-reviews',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role)) {
        res.status(403).json({ error: 'HR or Admin role required to access photo review queue', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const employees = await ctx.getStore().listEmployees(cid, '', '');
      const items = employees
        .filter((e) => e.photoStatus === 'needs_review' || e.photoStatus === 'pending_hr' || e.photoStatus === 'rejected')
        .map((e) => ({
          employeeId: e.id,
          userId: e.userId,
          employeeCode: e.employeeCode,
          fullName: e.fullName,
          department: e.department,
          workSiteId: e.workSiteId,
          photoStatus: e.photoStatus,
          photoReviewComment: e.photoReviewComment ?? null,
          photoUpdatedAtUtc: e.photoUpdatedAtUtc ?? null,
          photoChinCropRatio: e.photoChinCropRatio ?? null,
          photoProcessorName: e.photoProcessorName ?? null,
          processedPhotoUrl: resolveEmployeePhotoUrl(e),
          pendingPhotoUrl: e.pendingPhotoFileId
            ? `/api/v1/employees/photos/${encodeURIComponent(e.pendingPhotoFileId)}`
            : null,
          originalPhotoUrl: e.originalPhotoFileId
            ? `/api/v1/employees/photos/${encodeURIComponent(e.originalPhotoFileId)}`
            : null,
        }));
      res.json({ items });
    }),
  );

  router.get(
    '/employees/photos/:fileId',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const fileId = String(req.params.fileId || '');
      if (fileId === 'placeholder') {
        res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
        res.send(PLACEHOLDER_PORTRAIT_SVG);
        return;
      }
      const store = ctx.getStore();
      const meta = ctx.fileStorage.getMeta(fileId);
      const storedDoc =
        (await store.getStoredDocumentById(cid, fileId)) ??
        (await store.getStoredDocumentByLegacyFileId(cid, fileId));
      if ((!meta || meta.companyId !== cid) && !storedDoc) {
        res.status(404).json({ error: 'Photo not found', code: 'NOT_FOUND' });
        return;
      }
      const employees = await store.listEmployees(cid, '', '');
      const ownerOfOriginal = employees.find(
        (e) =>
          e.originalPhotoFileId === fileId &&
          e.processedPhotoFileId !== fileId &&
          e.pendingPhotoFileId !== fileId &&
          e.photoFileId !== fileId,
      );
      if (ownerOfOriginal) {
        const isSelf = ownerOfOriginal.userId === p.userId;
        const isHrOrAdmin = ['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role);
        if (!isSelf && !isHrOrAdmin) {
          res.status(403).json({ error: 'Original uploaded photo is private', code: 'FORBIDDEN' });
          return;
        }
      }
      const ownerOfProcessed = employees.find(
        (e) => e.processedPhotoFileId === fileId || e.pendingPhotoFileId === fileId || e.photoFileId === fileId,
      );
      if (ownerOfProcessed && ownerOfProcessed.userId !== p.userId) {
        const allowedProjects = getAllowedProjectIds(p, employees);
        if (allowedProjects && !allowedProjects.has(ownerOfProcessed.workSiteId)) {
          res.status(403).json({ error: 'Cross-project photo access denied', code: 'PROJECT_FORBIDDEN' });
          return;
        }
      }
      try {
        const doc = await ctx.documentVault.readDocumentBytesByFileId(cid, fileId);
        if (!doc) {
          res.status(404).json({ error: 'Photo bytes unavailable', code: 'NOT_FOUND' });
          return;
        }
        res.setHeader('Content-Type', doc.mimeType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.send(doc.buffer);
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(502).json({ error: 'Photo bytes unavailable', code: 'PROVIDER_ERROR' });
      }
    }),
  );

  async function processAndSaveEmployeePhoto(params: {
    req: RequestWithAuth;
    res: express.Response;
    targetKey: string;
    reuseOriginal?: boolean;
  }) {
    const { req, res, targetKey, reuseOriginal } = params;
    const p = req.principal!;
    const cid = p.activeCompanyId;
    const store = ctx.getStore();
    const [company, employees] = await Promise.all([
      store.getCompanyById(cid),
      store.listEmployees(cid, '', ''),
    ]);
    const emp =
      targetKey === 'me'
        ? employees.find((e) => e.userId === p.userId)
        : employees.find((e) => e.userId === targetKey || e.id === targetKey);
    if (!emp) {
      res.status(404).json({ error: 'Employee not found in company', code: 'NOT_FOUND' });
      return;
    }
    const isSelf = emp.userId === p.userId;
    const isHrOrAdmin = ['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role);
    if (!isSelf && !isHrOrAdmin) {
      res.status(403).json({ error: 'Only the employee or HR/Admin can update this profile photo', code: 'FORBIDDEN' });
      return;
    }

    const b = (req.body ?? {}) as Record<string, unknown>;
    const previewOnly = Boolean(b.previewOnly);
    const consentAccepted = b.consentAccepted !== false;
    if (!consentAccepted) {
      res.status(400).json({ error: 'Photo consent acknowledgement is required', code: 'CONSENT_REQUIRED' });
      return;
    }

    let buffer: Buffer | null = null;
    let cleanMime = 'image/jpeg';
    let originalName = typeof b.originalName === 'string' && b.originalName.trim() ? b.originalName.trim() : 'portrait.jpg';

    if (reuseOriginal) {
      if (!emp.originalPhotoFileId) {
        res.status(404).json({ error: 'No saved original photo found to reprocess', code: 'ORIGINAL_PHOTO_NOT_FOUND' });
        return;
      }
      try {
        const origDoc = await ctx.documentVault.readDocumentBytesByFileId(cid, emp.originalPhotoFileId);
        if (!origDoc) {
          res.status(404).json({ error: 'Original photo file missing from storage', code: 'ORIGINAL_PHOTO_NOT_FOUND' });
          return;
        }
        buffer = origDoc.buffer;
        cleanMime = origDoc.mimeType;
        originalName = origDoc.originalName;
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(404).json({ error: 'Original photo bytes missing', code: 'ORIGINAL_PHOTO_NOT_FOUND' });
        return;
      }
    } else {
      const rawData =
        typeof b.dataBase64 === 'string'
          ? b.dataBase64
          : typeof b.photoDataUrl === 'string'
            ? b.photoDataUrl
            : '';
      if (!rawData.trim()) {
        res.status(400).json({ error: 'Photo dataBase64 or photoDataUrl is required', code: 'EMPTY_PHOTO' });
        return;
      }
      let base64Str = rawData.trim();
      const match = base64Str.match(/^data:([^;]+);base64,(.+)$/i);
      if (match) {
        cleanMime = match[1].toLowerCase();
        base64Str = match[2];
      } else if (typeof b.mimeType === 'string' && b.mimeType.trim()) {
        cleanMime = b.mimeType.trim().toLowerCase();
      }
      if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(cleanMime)) {
        res.status(415).json({ error: 'Photo must be a JPEG, PNG, or WEBP image', code: 'UNSUPPORTED_MEDIA_TYPE' });
        return;
      }
      if (cleanMime === 'image/jpg') cleanMime = 'image/jpeg';
      if (base64Str.length > Math.ceil((MAX_PHOTO_UPLOAD_BYTES * 4) / 3) + 128) {
        res.status(413).json({ error: 'Photo file size must not exceed 2 MB', code: 'PHOTO_TOO_LARGE' });
        return;
      }
      buffer = Buffer.from(base64Str, 'base64');
      if (buffer.length === 0 || buffer.length > MAX_PHOTO_UPLOAD_BYTES) {
        res.status(413).json({ error: 'Photo file size must be between 1 byte and 2 MB', code: 'PHOTO_TOO_LARGE' });
        return;
      }
    }

    const ps = company?.photoSettings ?? defaultPhotoSettings();
    const chinCropRatio =
      typeof b.chinCropRatio === 'number' && b.chinCropRatio >= 0.35 && b.chinCropRatio <= 1.5
        ? b.chinCropRatio
        : ps.chinCropRatio;
    const adjustments = parseAdjustments(b.adjustments);

    let outcome;
    try {
      outcome = await processEmployeePhoto({
        buffer,
        mimeType: cleanMime,
        adjustments,
        chinCropRatio,
        processor: ctx.imageProcessor,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to decode uploaded photo',
        code: 'INVALID_IMAGE',
      });
      return;
    }

    const consentLine = ps.consentLine || PHOTO_CONSENT_LINE;
    if (previewOnly) {
      res.json({
        previewOnly: true,
        status: outcome.status,
        checks: outcome.quality.checks,
        failures: outcome.quality.failures,
        quality: outcome.quality,
        beforePreviewDataUrl: outcome.beforePreviewDataUrl,
        afterPreviewDataUrl: outcome.afterPreviewDataUrl ?? null,
        chinCropRatio: outcome.chinCropRatio,
        chinCropRationale: ps.chinCropRationale || outcome.chinCropRationale,
        consentLine,
        processorName: outcome.processorName,
      });
      return;
    }

    if (outcome.status === 'rejected') {
      res.status(422).json({
        status: 'rejected',
        code: 'PHOTO_QUALITY_FAILED',
        error: outcome.failureReason || outcome.quality.failures[0] || 'Photo failed quality checks',
        checks: outcome.quality.checks,
        failures: outcome.quality.failures,
        quality: outcome.quality,
        beforePreviewDataUrl: outcome.beforePreviewDataUrl,
        afterPreviewDataUrl: null,
        chinCropRatio: outcome.chinCropRatio,
        chinCropRationale: ps.chinCropRationale || outcome.chinCropRationale,
        consentLine,
      });
      return;
    }

    const useDocumentVault = Boolean(company?.featureFlags?.documentVault);
    const nowIso = new Date().toISOString();
    let originalFileId = emp.originalPhotoFileId;
    if (!reuseOriginal) {
      if (useDocumentVault && company) {
        try {
          const origDoc = await ctx.documentVault.storeUploadedDocument({
            company,
            employeeId: emp.userId,
            docType: 'profile_photo_original',
            originalName,
            mimeType: cleanMime,
            buffer: outcome.originalBuffer,
            uploaderUserId: p.userId,
            imagesOnly: true,
            skipValidationForSystemProcessed: true,
          });
          originalFileId = origDoc.id;
        } catch (err) {
          if (err instanceof VaultProviderError) {
            res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
            return;
          }
          res.status(502).json({ error: err instanceof Error ? err.message : 'Photo storage failed', code: 'PROVIDER_ERROR' });
          return;
        }
      } else {
        const origMeta = await ctx.fileStorage.put({
          companyId: cid,
          ownerInvitationId: `employee:${emp.userId}`,
          purpose: 'onboarding',
          originalName,
          mimeType: cleanMime,
          buffer: outcome.originalBuffer,
        });
        originalFileId = origMeta.id;
      }
    }

    if (outcome.status === 'needs_review' || !outcome.processedBuffer) {
      const updated = await store.updateEmployeeProfile(cid, emp.id, {
        originalPhotoFileId: originalFileId,
        processedPhotoFileId: '',
        pendingPhotoFileId: '',
        photoFileId: '',
        photoStatus: 'needs_review',
        photoReviewComment: outcome.failureReason || 'Photo needs review',
        photoConsentAcceptedAtUtc: nowIso,
        photoUpdatedAtUtc: nowIso,
        photoChinCropRatio: outcome.chinCropRatio,
        photoProcessorName: outcome.processorName,
      });
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'employees.photo_needs_review',
        targetType: 'employee',
        targetId: emp.id,
        summary: `Saved private original photo for ${emp.fullName} and marked photo needs review`,
        reason: outcome.failureReason,
      });
      res.status(200).json({
        status: 'needs_review',
        photoStatus: 'needs_review',
        message: 'Photo saved privately and marked "photo needs review".',
        failureReason: outcome.failureReason,
        processedPhotoUrl: '/api/v1/employees/photos/placeholder',
        beforePreviewDataUrl: outcome.beforePreviewDataUrl,
        afterPreviewDataUrl: null,
        checks: outcome.quality.checks,
        failures: [],
        chinCropRatio: outcome.chinCropRatio,
        chinCropRationale: ps.chinCropRationale || outcome.chinCropRationale,
        consentLine,
        employee: updated,
      });
      return;
    }

    let procFileId = '';
    if (useDocumentVault && company) {
      try {
        const procDoc = await ctx.documentVault.storeUploadedDocument({
          company,
          employeeId: emp.userId,
          docType: 'profile_photo',
          originalName: 'processed-portrait.jpg',
          mimeType: 'image/jpeg',
          buffer: outcome.processedBuffer,
          uploaderUserId: p.userId,
          imagesOnly: true,
          skipValidationForSystemProcessed: true,
        });
        procFileId = procDoc.id;
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(502).json({ error: err instanceof Error ? err.message : 'Photo storage failed', code: 'PROVIDER_ERROR' });
        return;
      }
    } else {
      const procMeta = await ctx.fileStorage.put({
        companyId: cid,
        ownerInvitationId: `employee:${emp.userId}`,
        purpose: 'onboarding',
        originalName: 'processed-portrait.jpg',
        mimeType: 'image/jpeg',
        buffer: outcome.processedBuffer,
      });
      procFileId = procMeta.id;
    }

    const requiresHr = Boolean(ps.requireHrApproval) && !isHrOrAdmin;
    const nextPhotoStatus = requiresHr ? ('pending_hr' as const) : ('approved' as const);
    const updated = await store.updateEmployeeProfile(cid, emp.id, {
      originalPhotoFileId: originalFileId,
      ...(requiresHr
        ? {
            pendingPhotoFileId: procFileId,
            photoStatus: nextPhotoStatus,
            photoReviewComment: 'Awaiting optional HR photo approval',
          }
        : {
            processedPhotoFileId: procFileId,
            pendingPhotoFileId: '',
            photoFileId: procFileId,
            photoStatus: nextPhotoStatus,
            photoReviewComment: 'Approved standard portrait (600x750 on white)',
          }),
      photoConsentAcceptedAtUtc: nowIso,
      photoUpdatedAtUtc: nowIso,
      photoChinCropRatio: outcome.chinCropRatio,
      photoProcessorName: outcome.processorName,
    });

    if (!requiresHr) {
      const mobileProfile = ctx.mobile.getOrCreateProfile(cid, emp);
      mobileProfile.photoFileId = procFileId;
      mobileProfile.updatedAtUtc = nowIso;
      ctx.mobile.updateProfile(cid, emp.userId, mobileProfile);
    }

    await store.appendAudit({
      companyId: cid,
      actorUserId: p.userId,
      actorRole: p.role,
      action: reuseOriginal ? 'employees.photo_reprocessed' : 'employees.photo_processed',
      targetType: 'employee',
      targetId: emp.id,
      summary: `Processed standard 600x750 portrait (${nextPhotoStatus}, processor=${outcome.processorName})`,
      after: {
        chinCropRatio: outcome.chinCropRatio,
        photoStatus: nextPhotoStatus,
        processorName: outcome.processorName,
      },
    });

    res.status(200).json({
      status: nextPhotoStatus,
      photoStatus: nextPhotoStatus,
      processedPhotoFileId: updated?.processedPhotoFileId ?? null,
      pendingPhotoFileId: updated?.pendingPhotoFileId ?? null,
      processedPhotoUrl: resolveEmployeePhotoUrl(updated),
      pendingPhotoUrl: updated?.pendingPhotoFileId
        ? `/api/v1/employees/photos/${encodeURIComponent(updated.pendingPhotoFileId)}`
        : null,
      beforePreviewDataUrl: outcome.beforePreviewDataUrl,
      afterPreviewDataUrl: outcome.afterPreviewDataUrl,
      checks: outcome.quality.checks,
      failures: outcome.quality.failures,
      quality: outcome.quality,
      chinCropRatio: outcome.chinCropRatio,
      chinCropRationale: ps.chinCropRationale || outcome.chinCropRationale,
      consentLine,
      processorName: outcome.processorName,
    });
  }

  router.post(
    '/employees/me/photo',
    authMiddleware,
    requireModule('employees'),
    asyncHandler(async (req, res) => {
      await processAndSaveEmployeePhoto({ req, res, targetKey: 'me', reuseOriginal: false });
    }),
  );

  router.post(
    '/employees/:userId/photo',
    authMiddleware,
    requireModule('employees'),
    asyncHandler(async (req, res) => {
      await processAndSaveEmployeePhoto({
        req,
        res,
        targetKey: String(req.params.userId || ''),
        reuseOriginal: false,
      });
    }),
  );

  router.post(
    '/employees/:userId/photo/reprocess',
    authMiddleware,
    requireModule('employees'),
    asyncHandler(async (req, res) => {
      await processAndSaveEmployeePhoto({
        req,
        res,
        targetKey: String(req.params.userId || ''),
        reuseOriginal: true,
      });
    }),
  );

  router.post(
    '/employees/:userId/photo/approve',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role)) {
        res.status(403).json({ error: 'HR or Admin role required to approve employee photos', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const targetKey = String(req.params.userId || '');
      const decision = String(req.body?.decision || '').trim().toLowerCase();
      const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
      if (decision !== 'approve' && decision !== 'reject') {
        res.status(400).json({ error: 'decision must be "approve" or "reject"', code: 'INVALID_DECISION' });
        return;
      }
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.userId === targetKey || e.id === targetKey);
      if (!emp) {
        res.status(404).json({ error: 'Employee not found', code: 'NOT_FOUND' });
        return;
      }
      const nowIso = new Date().toISOString();
      if (decision === 'approve') {
        const nextProcessedId = emp.pendingPhotoFileId || emp.processedPhotoFileId;
        if (!nextProcessedId) {
          res.status(400).json({ error: 'No processed portrait ready to approve; reprocess or replace first', code: 'NO_PROCESSED_PHOTO' });
          return;
        }
        const updated = await store.updateEmployeeProfile(cid, emp.id, {
          processedPhotoFileId: nextProcessedId,
          photoFileId: nextProcessedId,
          pendingPhotoFileId: '',
          photoStatus: 'approved',
          photoReviewComment: comment || 'Approved by HR',
          photoUpdatedAtUtc: nowIso,
        });
        const mobileProfile = ctx.mobile.getOrCreateProfile(cid, emp);
        mobileProfile.photoFileId = nextProcessedId;
        mobileProfile.updatedAtUtc = nowIso;
        ctx.mobile.updateProfile(cid, emp.userId, mobileProfile);

        ctx.attendanceEngine.pushNotification({
          companyId: cid,
          recipientUserId: emp.userId,
          title: 'Profile photo approved',
          message: comment || 'Your standard profile photo has been approved and published.',
          category: 'photo',
        });
        await store.appendAudit({
          companyId: cid,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'employees.photo_approved',
          targetType: 'employee',
          targetId: emp.id,
          summary: `HR approved profile photo for ${emp.fullName}`,
          reason: comment || undefined,
        });
        res.json({
          photoStatus: 'approved',
          processedPhotoUrl: resolveEmployeePhotoUrl(updated),
          employee: updated,
        });
        return;
      }

      const updated = await store.updateEmployeeProfile(cid, emp.id, {
        pendingPhotoFileId: '',
        photoStatus: 'rejected',
        photoReviewComment: comment || 'Rejected by HR — please retake photo',
        photoUpdatedAtUtc: nowIso,
      });
      ctx.attendanceEngine.pushNotification({
        companyId: cid,
        recipientUserId: emp.userId,
        title: 'Profile photo requires retake',
        message: comment || 'HR rejected your submitted photo. Please retake your photo with the guide overlay.',
        category: 'photo',
      });
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'employees.photo_rejected',
        targetType: 'employee',
        targetId: emp.id,
        summary: `HR rejected profile photo for ${emp.fullName}`,
        reason: comment || undefined,
      });
      res.json({
        photoStatus: 'rejected',
        processedPhotoUrl: resolveEmployeePhotoUrl(updated),
        employee: updated,
      });
    }),
  );

  router.get(
    '/employees/profile-reviews',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role)) {
        res.status(403).json({ error: 'HR or Admin role required to review employee profiles', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const items = ctx.mobile.listProfilesForReview(cid).map((item) => ({
        ...item,
        photoUrl: item.photoFileId
          ? `/api/v1/employees/profile-reviews/files/${encodeURIComponent(item.photoFileId)}`
          : null,
        documents: item.documents.map((d) => ({
          id: d.id,
          kind: d.kind,
          fileId: d.fileId,
          fileName: d.fileName,
          mimeType: d.mimeType,
          sizeBytes: d.sizeBytes,
          uploadedAtUtc: d.uploadedAtUtc,
          url: `/api/v1/employees/profile-reviews/files/${encodeURIComponent(d.fileId)}`,
        })),
      }));
      res.json({ items });
    }),
  );

  router.get(
    '/employees/profile-reviews/files/:fileId',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role)) {
        res.status(403).json({ error: 'HR or Admin role required to access employee documents', code: 'FORBIDDEN' });
        return;
      }
      const fileId = String(req.params.fileId || '');
      const store = ctx.getStore();
      const meta = ctx.fileStorage.getMeta(fileId);
      const storedDoc =
        (await store.getStoredDocumentById(p.activeCompanyId, fileId)) ??
        (await store.getStoredDocumentByLegacyFileId(p.activeCompanyId, fileId));
      if ((!meta || meta.companyId !== p.activeCompanyId) && !storedDoc) {
        res.status(404).json({ error: 'File not found', code: 'NOT_FOUND' });
        return;
      }
      try {
        const data = await ctx.documentVault.readDocumentBytesByFileId(p.activeCompanyId, fileId);
        if (!data) {
          res.status(404).json({ error: 'File bytes unavailable', code: 'NOT_FOUND' });
          return;
        }
        res.setHeader('Content-Type', data.mimeType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(data.buffer);
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(502).json({ error: 'File bytes unavailable', code: 'PROVIDER_ERROR' });
      }
    }),
  );

  router.post(
    '/employees/profile-reviews/:userId',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role)) {
        res.status(403).json({ error: 'HR or Admin role required to review employee profiles', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const targetUserId = String(req.params.userId || '').trim();
      const b = req.body ?? {};
      const rawDecision = String(b.decision || '').trim().toLowerCase();
      const comment = typeof b.comment === 'string' ? b.comment.trim() : '';

      const decisionMap: Record<string, { status: 'Approved' | 'ChangesRequested' | 'Rejected'; slug: 'approve' | 'request_changes' | 'reject' }> = {
        approve: { status: 'Approved', slug: 'approve' },
        approved: { status: 'Approved', slug: 'approve' },
        request_changes: { status: 'ChangesRequested', slug: 'request_changes' },
        changes_requested: { status: 'ChangesRequested', slug: 'request_changes' },
        reject: { status: 'Rejected', slug: 'reject' },
        rejected: { status: 'Rejected', slug: 'reject' },
      };
      const mapped = decisionMap[rawDecision];
      if (!targetUserId || !mapped) {
        res.status(400).json({
          error: 'decision must be approve, request_changes, or reject',
          code: 'INVALID_DECISION',
        });
        return;
      }

      const store = ctx.getStore();
      const [company, user, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.getUserById(targetUserId),
        store.listEmployees(cid, '', ''),
      ]);
      const emp = employees.find((e) => e.userId === targetUserId);
      if (!company || !user || !emp) {
        res.status(404).json({ error: 'Employee profile not found in active company', code: 'NOT_FOUND' });
        return;
      }

      const profile = ctx.mobile.getOrCreateProfile(cid, emp);
      const nowIso = new Date().toISOString();
      profile.submissionStatus = mapped.status;
      profile.reviewedBy = p.userId;
      profile.reviewedAtUtc = nowIso;
      profile.latestHrComment = comment || `Marked as ${mapped.status}`;
      profile.updatedAtUtc = nowIso;
      profile.hrComments.unshift({
        id: `${emp.id}:${Date.now()}`,
        authorUserId: p.userId,
        authorName: p.fullName,
        decision: mapped.status,
        comment: comment || `Marked as ${mapped.status}`,
        createdAtUtc: nowIso,
      });
      ctx.mobile.updateProfile(cid, targetUserId, profile);

      if (mapped.status === 'Approved') {
        await store.updateEmployeeProfile(cid, emp.id, {
          fullName: profile.fullNameEn || emp.fullName,
          fullNameAr: profile.fullNameAr || emp.fullNameAr,
          jobTitle: profile.designation || emp.jobTitle,
          department: profile.department || emp.department,
          photoFileId: profile.photoFileId || emp.photoFileId,
        });
      }

      ctx.mobile.addNotification({
        companyId: cid,
        userId: targetUserId,
        title:
          mapped.status === 'Approved'
            ? 'Profile approved by HR'
            : mapped.status === 'ChangesRequested'
              ? 'HR requested profile updates'
              : 'Profile submission rejected',
        titleAr:
          mapped.status === 'Approved'
            ? 'تم اعتماد ملفك الشخصي من الموارد البشرية'
            : mapped.status === 'ChangesRequested'
              ? 'طلبت الموارد البشرية تعديلات على ملفك'
              : 'تم رفض تحديث الملف الشخصي',
        body: comment || `Profile status updated to ${mapped.status}.`,
        bodyAr: comment || `تم تحديث حالة الملف الشخصي إلى ${mapped.status}.`,
        category: 'profile',
      });

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: `mobile.profile_${mapped.slug}`,
        targetType: 'employee',
        targetId: emp.id,
        summary: `HR reviewed mobile profile for ${emp.employeeCode || emp.fullName}: ${mapped.status}`,
        reason: comment || undefined,
      });

      res.json({
        profile: {
          ...profile,
          photoUrl: profile.photoFileId ? `/api/v1/mobile/files/${encodeURIComponent(profile.photoFileId)}` : null,
          documents: profile.documents.map((d) => ({
            id: d.id,
            kind: d.kind,
            fileId: d.fileId,
            fileName: d.fileName,
            mimeType: d.mimeType,
            sizeBytes: d.sizeBytes,
            uploadedAtUtc: d.uploadedAtUtc,
            url: d.url || `/api/v1/mobile/files/${encodeURIComponent(d.fileId)}`,
          })),
        },
        submissionStatus: profile.submissionStatus,
        hrComments: profile.hrComments,
        latestHrComment: profile.latestHrComment,
      });
    }),
  );

  router.get(
    '/employees/:employeeId/sessions',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role)) {
        res.status(403).json({ error: 'HR or Admin role required to list employee sessions', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const targetKey = String(req.params.employeeId || '');
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.id === targetKey || e.userId === targetKey || e.employeeCode === targetKey);
      if (!emp) {
        res.status(404).json({ error: 'Employee not found in active company', code: 'NOT_FOUND' });
        return;
      }
      const devices = ctx.sessions.listDevicesForUser(emp.userId, p.sessionId, cid);
      res.json({
        employeeId: emp.id,
        userId: emp.userId,
        employeeCode: emp.employeeCode,
        devices,
      });
    }),
  );

  router.delete(
    '/employees/:employeeId/sessions/:sessionId',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role)) {
        res.status(403).json({ error: 'HR or Admin role required to revoke employee sessions', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const targetKey = String(req.params.employeeId || '');
      const sessionId = String(req.params.sessionId || '');
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.id === targetKey || e.userId === targetKey || e.employeeCode === targetKey);
      if (!emp) {
        res.status(404).json({ error: 'Employee not found in active company', code: 'NOT_FOUND' });
        return;
      }
      const ok = ctx.sessions.revokeSessionAsHR(cid, emp.userId, sessionId);
      if (!ok) {
        res.status(404).json({ error: 'Device session not found for employee in this company', code: 'SESSION_NOT_FOUND' });
        return;
      }
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'auth.session_revoked_by_hr',
        targetType: 'device_session',
        targetId: sessionId,
        summary: `HR revoked device session for ${emp.employeeCode || emp.fullName}`,
      });
      res.json({ revoked: true, sessionId, employeeId: emp.id });
    }),
  );

  router.get(
    '/employees/:employeeId',
    authMiddleware,
    requireModule('employees'),
    requirePermission('employees:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const targetKey = String(req.params.employeeId || '').trim();
      const store = ctx.getStore();
      const [allInCompany, sites, custodies, allAssets] = await Promise.all([
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
        store.listAssetCustodies(cid),
        store.listAssets(cid),
      ]);
      const emp = allInCompany.find(
        (e) => e.id === targetKey || e.userId === targetKey || e.employeeCode === targetKey,
      );
      if (!emp) {
        res.status(404).json({ error: 'Employee not found', code: 'NOT_FOUND' });
        return;
      }

      const visibleSet = getVisibleTeamUserIds(p, allInCompany);
      const allowedProjects = getAllowedProjectIds(p, allInCompany);
      if (visibleSet && !visibleSet.has(emp.userId) && emp.userId !== p.userId) {
        res.status(403).json({ error: 'Access denied for this employee', code: 'FORBIDDEN' });
        return;
      }
      if (allowedProjects) {
        const inAllowed =
          allowedProjects.has(emp.workSiteId) ||
          (Array.isArray(emp.assignedProjectIds) && emp.assignedProjectIds.some((pid) => allowedProjects.has(pid)));
        if (!inAllowed && emp.userId !== p.userId) {
          res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
          return;
        }
      }

      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const assetMap = new Map(allAssets.map((a) => [a.id, a]));
      const heldCustodies = custodies.filter(
        (c) =>
          c.status === 'active' &&
          !c.returnedAtUtc &&
          (c.primaryEmployeeId === emp.id ||
            c.primaryEmployeeId === emp.userId ||
            c.secondaryEmployeeId === emp.id ||
            c.secondaryEmployeeId === emp.userId),
      );
      const outstandingAssets = heldCustodies.map((c) => {
        const a = assetMap.get(c.assetId);
        return {
          id: c.assetId,
          assetTag: a?.tag ?? c.assetTag,
          description: a?.description ?? '',
          custodyNumber: c.handoverNumber,
          role: c.primaryEmployeeId === emp.id || c.primaryEmployeeId === emp.userId ? 'primary' : 'secondary',
        };
      });

      const canViewSensitive = p.permissions.includes('*') || p.permissions.includes('employees:view_sensitive');
      const canUnmaskPhone = canViewSensitive || p.permissions.includes('employees:unmask_phone');
      const profile = ctx.mobile.getOrCreateProfile(cid, emp);
      const docCount = (await store.listStoredDocuments(cid, { employeeId: emp.id })).length;
      const sessions = ctx.sessions
        .listDevicesForUser(emp.userId, '', cid)
        .filter((d) => !d.revoked);

      res.json({
        id: emp.id,
        companyId: emp.companyId,
        userId: emp.userId,
        employeeCode: emp.employeeCode,
        fullName: emp.fullName,
        fullNameAr: emp.fullNameAr,
        email: emp.email,
        role: emp.role,
        employeeType: emp.employeeType ?? 'TDC',
        contractorId: emp.contractorId ?? null,
        assignedProjectIds: emp.assignedProjectIds ?? [],
        department: emp.department,
        jobTitle: emp.jobTitle,
        designation: emp.designation || emp.jobTitle || '',
        workSiteId: emp.workSiteId,
        workSiteName: siteMap.get(emp.workSiteId)?.name || emp.workSiteId,
        managerId: emp.managerId,
        joiningDate: emp.joiningDate,
        shiftId: emp.shiftId,
        geofenceZoneId: emp.geofenceZoneId,
        photoFileId: emp.photoFileId,
        processedPhotoFileId: emp.processedPhotoFileId,
        pendingPhotoFileId: emp.pendingPhotoFileId,
        processedPhotoUrl: resolveEmployeePhotoUrl(emp),
        photoStatus: emp.photoStatus ?? 'none',
        photoReviewComment: emp.photoReviewComment,
        photoUpdatedAtUtc: emp.photoUpdatedAtUtc,
        photoChinCropRatio: emp.photoChinCropRatio,
        nationalIdMasked: emp.nationalIdMasked,
        ...(canViewSensitive ? { nationalId: safeDecryptSensitive(emp.nationalIdEncrypted, emp.nationalIdMasked) } : {}),
        mobileMasked: emp.mobileMasked,
        ...(canUnmaskPhone ? { mobile: safeDecryptSensitive(emp.mobileEncrypted, emp.mobileMasked) } : {}),
        consentRecordedAtUtc: emp.consentRecordedAtUtc,
        consentVersion: emp.consentVersion,
        retentionUntilUtc: emp.retentionUntilUtc,
        active: emp.active,
        createdAtUtc: emp.createdAtUtc,
        outstandingCustodiesCount: outstandingAssets.length,
        outstandingAssets,
        documentsCount: docCount,
        activeSessionsCount: sessions.length,
        profileSubmissionStatus: profile.submissionStatus,
        canViewSensitive,
        canUnmaskPhone,
      });
    }),
  );

  // =========================================================================
  // TASK 5: Invitation Allowlist Module
  // =========================================================================

  router.get(
    '/invitations',
    authMiddleware,
    requireModule('invitations'),
    requirePermission('invitations:read'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const list = ctx.invitations.listByCompany(cid);
      const items = list.map((inv) => {
        const sub = ctx.onboarding.getSubmission(cid, inv.id);
        const comp = evaluateCandidateCompleteness(inv, sub);
        return {
          ...inv,
          completenessPercent: comp.completenessPercent,
          missingItems: comp.missingItems,
        };
      });
      res.json({ items });
    }),
  );

  router.post(
    '/invitations',
    authMiddleware,
    requireModule('invitations'),
    requirePermission('invitations:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const {
        email,
        mobile,
        nationalIdType,
        nationalId,
        fullName,
        department,
        workSiteId,
        managerId,
        joiningDate,
        expiresInDays,
      } = req.body ?? {};
      const result = ctx.invitations.create({
        companyId: cid,
        email: String(email || ''),
        mobile: String(mobile || ''),
        nationalIdType: (nationalIdType || 'saudi_national_id') as NationalIdType,
        nationalId: String(nationalId || ''),
        fullName: typeof fullName === 'string' ? fullName : undefined,
        department: typeof department === 'string' ? department : undefined,
        workSiteId: typeof workSiteId === 'string' ? workSiteId : undefined,
        managerId: typeof managerId === 'string' ? managerId : undefined,
        joiningDate: typeof joiningDate === 'string' ? joiningDate : undefined,
        invitedBy: p.userId,
        expiresInDays: typeof expiresInDays === 'number' ? expiresInDays : undefined,
      });
      if (!result.ok) {
        res.status(result.code === 'DUPLICATE_INVITATION' ? 409 : 400).json({ error: result.error, code: result.code });
        return;
      }
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'invitations.created',
        targetType: 'invitation',
        targetId: result.record.id,
        summary: `Added ${result.record.email} to invitation allowlist`,
      });
      res.status(201).json(toInvitationDTO(result.record));
    }),
  );

  router.post(
    '/invitations/import',
    authMiddleware,
    requireModule('invitations'),
    requirePermission('invitations:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const { text, base64, filename, expiresInDays } = req.body ?? {};
      const rows = parseInvitationSpreadsheet({
        text: typeof text === 'string' ? text : undefined,
        base64: typeof base64 === 'string' ? base64 : undefined,
        filename: typeof filename === 'string' ? filename : undefined,
      });
      if (rows.length === 0) {
        res.status(400).json({ error: 'No valid rows found in CSV or Excel file', code: 'EMPTY_IMPORT' });
        return;
      }
      const report = ctx.invitations.importBulk({
        companyId: cid,
        invitedBy: p.userId,
        rows,
        expiresInDays: typeof expiresInDays === 'number' ? expiresInDays : undefined,
      });
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'invitations.bulk_imported',
        targetType: 'invitation_batch',
        targetId: uuidv7(),
        summary: `Imported ${report.importedCount} invitations (${report.errorCount} row errors)`,
      });
      res.status(201).json(report);
    }),
  );

  router.post(
    '/invitations/:id/resend',
    authMiddleware,
    requireModule('invitations'),
    requirePermission('invitations:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const updated = ctx.invitations.resend(cid, id, Number(req.body?.expiresInDays) || 7);
      if (!updated) {
        res.status(404).json({ error: 'Invitation cannot be resent or was not found', code: 'NOT_FOUND' });
        return;
      }
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'invitations.resent',
        targetType: 'invitation',
        targetId: id,
        summary: `Extended expiry and resent invitation for ${updated.email}`,
      });
      res.json(toInvitationDTO(updated));
    }),
  );

  router.post(
    '/invitations/:id/revoke',
    authMiddleware,
    requireModule('invitations'),
    requirePermission('invitations:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const updated = ctx.invitations.revoke(cid, id);
      if (!updated) {
        res.status(404).json({ error: 'Invitation cannot be revoked or was not found', code: 'NOT_FOUND' });
        return;
      }
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'invitations.revoked',
        targetType: 'invitation',
        targetId: id,
        summary: `Revoked invitation for ${updated.email}`,
      });
      res.json(toInvitationDTO(updated));
    }),
  );

  router.post(
    '/invitations/:id/activation',
    authMiddleware,
    requireModule('invitations'),
    requirePermission('invitations:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const inv = ctx.invitations.getById(cid, id);
      if (!inv || inv.status === 'Approved' || inv.status === 'Rejected' || inv.status === 'Revoked') {
        res.status(400).json({ error: 'Invitation is not eligible for activation', code: 'INVALID_INVITATION_STATUS' });
        return;
      }
      if (new Date(inv.expiresAtUtc).getTime() < Date.now()) {
        ctx.invitations.resend(cid, id, 7);
      }
      const issued = ctx.onboarding.issueActivation({
        companyId: cid,
        invitationId: inv.id,
        expiresInHours: Number(req.body?.expiresInHours) || 48,
      });
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'onboarding.activation_issued',
        targetType: 'invitation',
        targetId: inv.id,
        summary: `Generated one-time activation link and code for ${inv.email}`,
      });
      const rawActPath = `/activate?token=${encodeURIComponent(issued.linkToken)}`;
      const fallbackOrigin = `${req.protocol}://${req.get('host') || 'localhost'}`;
      const basePublic = ctx.serverConfig?.getPublicAppUrl(fallbackOrigin) || fallbackOrigin;
      const rawBasePath = String(process.env.BASE_PATH || '/').trim();
      const normBasePath = rawBasePath && rawBasePath !== '/' ? `/${rawBasePath.replace(/^\/+|\/+$/g, '')}/` : '/';
      const basePrefix = normBasePath === '/' ? '' : normBasePath.slice(0, -1);
      let activationUrl = `${basePublic.replace(/\/+$/, '')}${rawActPath}`;
      try {
        const u = new URL(basePublic);
        if ((!u.pathname || u.pathname === '/') && basePrefix) {
          activationUrl = `${u.origin}${basePrefix}${rawActPath}`;
        }
      } catch {
        // fallback already set
      }
      res.status(201).json({
        ticketId: issued.ticketId,
        invitationId: inv.id,
        code: issued.code,
        linkToken: issued.linkToken,
        activationPath: rawActPath,
        activationUrl,
        expiresAtUtc: issued.expiresAtUtc,
      });
    }),
  );

  // =========================================================================
  // TASK 6: Activation Verification, Restricted Onboarding Portal & Approval Queue
  // =========================================================================

  router.post(
    '/activation/verify',
    asyncHandler(async (req, res) => {
      const { code, linkToken, email, mobile, nationalId } = req.body ?? {};
      const resVerify = ctx.onboarding.verifyActivation({
        code: String(code || ''),
        linkToken: typeof linkToken === 'string' ? linkToken : undefined,
        email: String(email || ''),
        mobile: String(mobile || ''),
        nationalId: String(nationalId || ''),
        invitations: ctx.invitations,
        cipher: ctx.cipher,
      });
      if (!resVerify.ok) {
        res.status(401).json({ error: resVerify.error, code: 'ACTIVATION_FAILED' });
        return;
      }
      const inv = resVerify.invitation;
      const ua = String(req.headers['user-agent'] || '');
      const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || 'unknown';
      const { rawToken } = ctx.sessions.createOnboardingSession({
        invitationId: inv.id,
        companyId: inv.companyId,
        email: inv.email,
        fullName: inv.fullName || inv.email,
        userAgent: ua,
        ipAddress: ip,
      });
      const csrfTok = crypto.randomBytes(24).toString('hex');
      setSessionCookie(req, res, rawToken, 4 * 3600);
      setCsrfCookie(req, res, csrfTok);

      const draft = ctx.onboarding.getOrCreateDraft(inv);
      const company = await ctx.getStore().getCompanyById(inv.companyId);
      const workSites = await ctx.getStore().listWorkSites(inv.companyId);

      await ctx.getStore().appendAudit({
        companyId: inv.companyId,
        actorUserId: `onboarding:${inv.id}`,
        actorRole: 'Employee',
        action: 'onboarding.activated',
        targetType: 'invitation',
        targetId: inv.id,
        summary: `Verified one-time activation code for ${inv.email}`,
      });

      res.json({
        csrfToken: csrfTok,
        invitation: toInvitationDTO(inv),
        draft,
        company: {
          id: inv.companyId,
          name: company?.name || 'Organization',
          onboardingConfig: company?.onboardingConfig || defaultOnboardingConfig(),
          departments: company?.departments || defaultCompanyPolicies().departments,
          workSites,
        },
      });
    }),
  );

  router.get(
    '/onboarding-portal/form',
    onboardingMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const invId = p.invitationId!;
      const inv = ctx.invitations.getById(p.companyId, invId);
      if (!inv) {
        res.status(404).json({ error: 'Onboarding invitation not found', code: 'NOT_FOUND' });
        return;
      }
      const company = await ctx.getStore().getCompanyById(p.companyId);
      const workSites = await ctx.getStore().listWorkSites(p.companyId);
      const draft = ctx.onboarding.getOrCreateDraft(inv);
      res.json({
        invitation: toInvitationDTO(inv),
        draft,
        company: {
          id: p.companyId,
          name: company?.name || 'Organization',
          onboardingConfig: company?.onboardingConfig || defaultOnboardingConfig(),
          departments: company?.departments || defaultCompanyPolicies().departments,
          workSites,
        },
      });
    }),
  );

  router.put(
    '/onboarding-portal/draft',
    onboardingMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const invId = p.invitationId!;
      const inv = ctx.invitations.getById(p.companyId, invId);
      if (!inv) {
        res.status(404).json({ error: 'Onboarding invitation not found', code: 'NOT_FOUND' });
        return;
      }
      ctx.onboarding.getOrCreateDraft(inv);
      const body = req.body ?? {};
      const saved = ctx.onboarding.saveDraft(invId, {
        consentAccepted: Boolean(body.consentAccepted),
        consentVersion: typeof body.consentVersion === 'string' && body.consentVersion ? body.consentVersion : 'v1.0',
        photoFileId: typeof body.photoFileId === 'string' ? body.photoFileId : undefined,
        idDocumentFileId: typeof body.idDocumentFileId === 'string' ? body.idDocumentFileId : undefined,
        fullNameEn: typeof body.fullNameEn === 'string' ? body.fullNameEn.trim() : undefined,
        fullNameAr: typeof body.fullNameAr === 'string' ? body.fullNameAr.trim() : undefined,
        dateOfBirth: typeof body.dateOfBirth === 'string' ? body.dateOfBirth.trim() : undefined,
        nationality: typeof body.nationality === 'string' ? body.nationality.trim() : undefined,
        gender: typeof body.gender === 'string' ? body.gender.trim() : undefined,
        address: typeof body.address === 'string' ? body.address.trim() : undefined,
        emergencyContactName: typeof body.emergencyContactName === 'string' ? body.emergencyContactName.trim() : undefined,
        emergencyContactPhone: typeof body.emergencyContactPhone === 'string' ? body.emergencyContactPhone.trim() : undefined,
        emergencyContactRelation:
          typeof body.emergencyContactRelation === 'string' ? body.emergencyContactRelation.trim() : undefined,
        department: typeof body.department === 'string' ? body.department.trim() : undefined,
        jobTitle: typeof body.jobTitle === 'string' ? body.jobTitle.trim() : undefined,
        workSiteId: typeof body.workSiteId === 'string' ? body.workSiteId.trim() : undefined,
        joiningDate: typeof body.joiningDate === 'string' ? body.joiningDate.trim() : undefined,
        customFields:
          body.customFields && typeof body.customFields === 'object'
            ? Object.fromEntries(Object.entries(body.customFields).map(([k, v]) => [String(k), String(v ?? '')]))
            : undefined,
      });
      res.json({ draft: saved });
    }),
  );

  router.post(
    '/onboarding-portal/upload',
    onboardingMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const invId = p.invitationId!;
      const inv = ctx.invitations.getById(p.companyId, invId);
      if (!inv) {
        res.status(404).json({ error: 'Onboarding invitation not found', code: 'NOT_FOUND' });
        return;
      }
      const { originalName, mimeType, dataBase64, kind } = req.body ?? {};
      if (typeof mimeType !== 'string' || typeof dataBase64 !== 'string' || !dataBase64) {
        res.status(400).json({ error: 'File MIME type and base64 payload are required', code: 'INVALID_UPLOAD' });
        return;
      }
      const stripped = dataBase64.includes(',') ? dataBase64.split(',').pop() || '' : dataBase64;
      const buffer = Buffer.from(stripped, 'base64');
      try {
        const company = await ctx.getStore().getCompanyById(p.companyId);
        let fileSummary: { id: string; originalName: string; mimeType: string; sizeBytes: number };
        if (company?.featureFlags?.documentVault) {
          const rec = await ctx.documentVault.storeUploadedDocument({
            company,
            employeeId: invId,
            docType: kind === 'photo' ? 'onboarding_photo' : 'id_document',
            originalName: String(originalName || 'document'),
            mimeType: mimeType.trim().toLowerCase(),
            buffer,
            uploaderUserId: `onboarding:${invId}`,
            imagesOnly: kind === 'photo',
          });
          fileSummary = {
            id: rec.id,
            originalName: rec.originalName,
            mimeType: rec.mimeType,
            sizeBytes: rec.sizeBytes,
          };
        } else {
          const meta = await ctx.fileStorage.put({
            companyId: p.companyId,
            ownerInvitationId: invId,
            originalName: String(originalName || 'document'),
            mimeType: mimeType.trim().toLowerCase(),
            buffer,
          });
          fileSummary = {
            id: meta.id,
            originalName: meta.originalName,
            mimeType: meta.mimeType,
            sizeBytes: meta.sizeBytes,
          };
        }
        ctx.onboarding.getOrCreateDraft(inv);
        if (kind === 'photo') {
          ctx.onboarding.saveDraft(invId, { photoFileId: fileSummary.id });
        } else {
          ctx.onboarding.saveDraft(invId, { idDocumentFileId: fileSummary.id });
        }
        res.status(201).json({
          file: fileSummary,
        });
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'Upload failed', code: 'UPLOAD_REJECTED' });
      }
    }),
  );

  router.post(
    '/onboarding-portal/submit',
    onboardingMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const invId = p.invitationId!;
      const inv = ctx.invitations.getById(p.companyId, invId);
      if (!inv) {
        res.status(404).json({ error: 'Onboarding invitation not found', code: 'NOT_FOUND' });
        return;
      }
      const draft = ctx.onboarding.getOrCreateDraft(inv);
      const patch = req.body ?? {};
      const updated = ctx.onboarding.saveDraft(invId, {
        ...patch,
        consentAccepted: patch.consentAccepted !== undefined ? Boolean(patch.consentAccepted) : draft.consentAccepted,
      })!;
      if (!updated.consentAccepted) {
        res.status(400).json({ error: 'Privacy & attendance consent must be accepted before submitting', code: 'CONSENT_REQUIRED' });
        return;
      }
      if (!updated.fullNameEn.trim()) {
        res.status(400).json({ error: 'Full name (English) is required', code: 'NAME_REQUIRED' });
        return;
      }
      updated.status = 'Submitted';
      ctx.invitations.setStatus(invId, 'Submitted');
      await ctx.getStore().appendAudit({
        companyId: p.companyId,
        actorUserId: `onboarding:${invId}`,
        actorRole: 'Employee',
        action: 'onboarding.submitted',
        targetType: 'invitation',
        targetId: invId,
        summary: `Submitted onboarding form for ${inv.email}`,
      });
      res.json({ submission: updated, invitation: toInvitationDTO(inv) });
    }),
  );

  router.get(
    '/onboarding/files/:fileId',
    optionalSessionMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal;
      if (!p) {
        res.status(401).json({ error: 'Authentication required', code: 'UNAUTHORIZED' });
        return;
      }
      const fileId = String(req.params.fileId || '');
      const companyId = p.scope === 'onboarding' ? p.companyId : p.activeCompanyId;
      const store = ctx.getStore();
      const meta = ctx.fileStorage.getMeta(fileId);
      if (meta && meta.purpose === 'company_logo') {
        res.status(404).json({ error: 'File not found', code: 'NOT_FOUND' });
        return;
      }
      const storedDoc =
        (await store.getStoredDocumentById(companyId, fileId)) ??
        (await store.getStoredDocumentByLegacyFileId(companyId, fileId));
      if (!meta && !storedDoc) {
        res.status(404).json({ error: 'File not found', code: 'NOT_FOUND' });
        return;
      }
      const targetCompanyId = storedDoc?.companyId ?? meta!.companyId;
      const ownerKey = storedDoc?.employeeId ?? meta!.ownerInvitationId;
      const canAccessAsOnboarding = p.scope === 'onboarding' && p.invitationId === ownerKey;
      const canAccessAsHr =
        p.scope === 'workspace' &&
        p.activeCompanyId === targetCompanyId &&
        (p.permissions.includes('*') || p.permissions.includes('invitations:read'));
      if (!canAccessAsOnboarding && !canAccessAsHr) {
        res.status(403).json({ error: 'Private file access denied', code: 'FORBIDDEN' });
        return;
      }
      try {
        const doc = await ctx.documentVault.readDocumentBytesByFileId(targetCompanyId, fileId);
        if (!doc) {
          res.status(404).json({ error: 'File bytes unavailable', code: 'NOT_FOUND' });
          return;
        }
        res.setHeader('Content-Type', doc.mimeType);
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', `inline; filename="${doc.originalName.replace(/"/g, '')}"`);
        res.send(doc.buffer);
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(502).json({ error: 'File bytes unavailable', code: 'PROVIDER_ERROR' });
      }
    }),
  );

  router.get(
    '/onboarding/dashboard',
    authMiddleware,
    requireModule('invitations'),
    requirePermission('invitations:read'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const filterSiteId = typeof req.query.workSiteId === 'string' ? req.query.workSiteId.trim() : '';
      const [sites, invitations] = await Promise.all([
        ctx.getStore().listWorkSites(cid),
        Promise.resolve(ctx.invitations.listByCompany(cid)),
      ]);
      const siteMap = new Map(sites.map((s) => [s.id, s.name]));

      const kpis = {
        invited: 0,
        inProgress: 0,
        readyForReview: 0,
        approved: 0,
        rejectedOrExpired: 0,
        total: 0,
      };
      const incompleteBreakdown = {
        missingDoc: 0,
        missingPhoto: 0,
        missingFields: 0,
      };
      const projectMap = new Map<
        string,
        {
          workSiteId: string;
          workSiteName: string;
          invited: number;
          inProgress: number;
          readyForReview: number;
          approved: number;
          rejectedOrExpired: number;
          total: number;
        }
      >();
      const statusCounts = new Map<string, number>();

      for (const inv of invitations) {
        const sub = ctx.onboarding.getSubmission(cid, inv.id);
        const siteId = sub?.workSiteId || inv.workSiteId || 'unassigned';
        if (filterSiteId && siteId !== filterSiteId) continue;

        const siteName = siteMap.get(siteId) || (siteId === 'unassigned' ? 'Unassigned' : siteId);
        if (!projectMap.has(siteId)) {
          projectMap.set(siteId, {
            workSiteId: siteId,
            workSiteName: siteName,
            invited: 0,
            inProgress: 0,
            readyForReview: 0,
            approved: 0,
            rejectedOrExpired: 0,
            total: 0,
          });
        }
        const proj = projectMap.get(siteId)!;
        proj.total += 1;
        kpis.total += 1;

        const comp = evaluateCandidateCompleteness(inv, sub);
        const effectiveStatus = inv.status;
        statusCounts.set(effectiveStatus, (statusCounts.get(effectiveStatus) ?? 0) + 1);

        if (inv.status === 'Approved' || sub?.status === 'Approved') {
          kpis.approved += 1;
          proj.approved += 1;
        } else if (
          inv.status === 'Rejected' ||
          inv.status === 'Revoked' ||
          inv.status === 'Expired' ||
          sub?.status === 'Rejected'
        ) {
          kpis.rejectedOrExpired += 1;
          proj.rejectedOrExpired += 1;
        } else if (sub && (sub.status === 'Submitted' || (sub.status !== 'Draft' && sub.status !== 'ChangesRequested' && comp.completenessPercent === 100))) {
          kpis.readyForReview += 1;
          proj.readyForReview += 1;
        } else if (inv.status === 'Verified' || inv.status === 'ChangesRequested' || Boolean(sub)) {
          kpis.inProgress += 1;
          proj.inProgress += 1;
          if (comp.missingDoc) incompleteBreakdown.missingDoc += 1;
          if (comp.missingPhoto) incompleteBreakdown.missingPhoto += 1;
          if (comp.missingFields) incompleteBreakdown.missingFields += 1;
        } else {
          kpis.invited += 1;
          proj.invited += 1;
          if (comp.missingDoc) incompleteBreakdown.missingDoc += 1;
          if (comp.missingPhoto) incompleteBreakdown.missingPhoto += 1;
          if (comp.missingFields) incompleteBreakdown.missingFields += 1;
        }
      }

      res.json({
        kpis,
        incompleteBreakdown,
        byProject: Array.from(projectMap.values()).sort((a, b) => b.total - a.total),
        byStatus: Array.from(statusCounts.entries()).map(([status, count]) => ({ status, count })),
      });
    }),
  );

  router.get(
    '/onboarding-reviews',
    authMiddleware,
    requireModule('invitations'),
    requirePermission('invitations:read'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const submissions = ctx.onboarding.listByCompany(cid);
      const items = submissions.map((s) => {
        const inv = ctx.invitations.getById(cid, s.invitationId);
        const comp = evaluateCandidateCompleteness(inv, s);
        return {
          submission: {
            ...s,
            completenessPercent: comp.completenessPercent,
            missingItems: comp.missingItems,
          },
          invitation: inv ? { ...toInvitationDTO(inv), completenessPercent: comp.completenessPercent, missingItems: comp.missingItems } : null,
        };
      });
      res.json({ items });
    }),
  );

  router.post(
    '/onboarding-reviews/:invitationId/decision',
    authMiddleware,
    requireModule('invitations'),
    requirePermission('invitations:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const invId = String(req.params.invitationId || '');
      const { decision, comment, workSiteId, shiftId, geofenceZoneId, managerId, role } = req.body ?? {};
      const inv = ctx.invitations.getById(cid, invId);
      const sub = ctx.onboarding.getSubmission(cid, invId);
      if (!inv || !sub) {
        res.status(404).json({ error: 'Onboarding submission not found', code: 'NOT_FOUND' });
        return;
      }

      const nowIso = new Date().toISOString();
      if (decision === 'request_changes') {
        sub.status = 'ChangesRequested';
        sub.reviewComment = typeof comment === 'string' ? comment.trim() : 'Please update missing details';
        sub.reviewedBy = p.userId;
        sub.reviewedAtUtc = nowIso;
        ctx.invitations.setStatus(invId, 'ChangesRequested');
        await ctx.getStore().appendAudit({
          companyId: cid,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'onboarding.changes_requested',
          targetType: 'invitation',
          targetId: invId,
          summary: `Requested onboarding changes for ${inv.email}`,
          reason: sub.reviewComment,
        });
        res.json({ submission: sub, invitation: toInvitationDTO(inv) });
        return;
      }

      if (decision === 'reject') {
        sub.status = 'Rejected';
        sub.reviewComment = typeof comment === 'string' ? comment.trim() : 'Application rejected';
        sub.reviewedBy = p.userId;
        sub.reviewedAtUtc = nowIso;
        ctx.invitations.setStatus(invId, 'Rejected');
        await ctx.getStore().appendAudit({
          companyId: cid,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'onboarding.rejected',
          targetType: 'invitation',
          targetId: invId,
          summary: `Rejected onboarding application for ${inv.email}`,
          reason: sub.reviewComment,
        });
        res.json({ submission: sub, invitation: toInvitationDTO(inv) });
        return;
      }

      if (decision !== 'approve') {
        res.status(400).json({ error: 'Decision must be approve, reject, or request_changes', code: 'INVALID_DECISION' });
        return;
      }
      if (sub.status === 'Approved') {
        res.status(409).json({ error: 'Onboarding application was already approved', code: 'ALREADY_APPROVED' });
        return;
      }

      const store = ctx.getStore();
      if (await store.hasDuplicateEmployee(cid, inv.nationalIdHash, inv.email)) {
        res.status(409).json({ error: 'Employee with this national ID or email already exists', code: 'DUPLICATE_EMPLOYEE' });
        return;
      }

      const company = await store.getCompanyById(cid);
      const existingEmps = await store.listEmployees(cid, '', '');
      const employeeCode = ctx.onboarding.nextEmployeeCode(
        cid,
        company?.onboardingConfig?.employeeIdFormat || 'EMP-{SEQ4}',
        existingEmps.length,
      );
      const temporaryPassword = generateTemporaryPassword();
      const userId = uuidv7();
      const assignedRole: Role = (
        ['CompanyAdmin', 'ProjectAdmin', 'ProjectManager', 'HR', 'Manager', 'Employee'].includes(role) ? role : 'Employee'
      ) as Role;

      await store.createUser({
        id: userId,
        companyId: cid,
        email: inv.email,
        employeeCode,
        fullName: sub.fullNameEn || inv.fullName || inv.email,
        passwordHash: hashPassword(temporaryPassword),
        role: assignedRole,
        active: true,
        mustChangePassword: true,
        createdAtUtc: nowIso,
      });

      const resolvedSiteId = typeof workSiteId === 'string' && workSiteId ? workSiteId : sub.workSiteId || inv.workSiteId || '';
      const resolvedShiftId = typeof shiftId === 'string' && shiftId ? shiftId : ctx.scheduling.listShifts(cid)[0]?.id;
      const resolvedZoneId = typeof geofenceZoneId === 'string' && geofenceZoneId ? geofenceZoneId : undefined;
      const retentionUntilUtc = new Date(Date.now() + (company?.retentionDays || 365) * 86400_000).toISOString();

      const empRecord = {
        id: uuidv7(),
        companyId: cid,
        userId,
        employeeCode,
        fullName: sub.fullNameEn || inv.fullName || inv.email,
        fullNameAr: sub.fullNameAr || undefined,
        email: inv.email,
        role: assignedRole,
        department: sub.department || inv.department || 'Operations',
        workSiteId: resolvedSiteId,
        managerId: typeof managerId === 'string' && managerId ? managerId : inv.managerId,
        joiningDate: sub.joiningDate || inv.joiningDate,
        shiftId: resolvedShiftId,
        geofenceZoneId: resolvedZoneId,
        nationalIdEncrypted: inv.nationalIdEncrypted,
        nationalIdHash: inv.nationalIdHash,
        nationalIdMasked: inv.nationalIdMasked,
        mobileEncrypted: inv.mobileEncrypted,
        mobileHash: ctx.cipher.searchHash(inv.mobileE164),
        mobileMasked: inv.mobileMasked,
        consentRecordedAtUtc: sub.consentRecordedAtUtc || nowIso,
        consentVersion: sub.consentVersion || 'v1.0',
        retentionUntilUtc,
        active: true,
        createdAtUtc: nowIso,
      };
      await store.createEmployee(empRecord);

      if (resolvedShiftId) {
        ctx.scheduling.assignShift({
          companyId: cid,
          employeeId: userId,
          department: empRecord.department,
          shiftId: resolvedShiftId,
          effectiveFrom: empRecord.joiningDate || nowIso.slice(0, 10),
          weeklyOffDays: company?.weekendDays ?? ['FRI', 'SAT'],
          published: true,
          publishedAtUtc: nowIso,
        });
      }

      if (resolvedZoneId) {
        const zone = ctx.geofence.zones.get(resolvedZoneId);
        if (zone && zone.companyId === cid && !zone.assignedEmployeeIds.includes(userId)) {
          zone.assignedEmployeeIds.push(userId);
        }
      }

      sub.status = 'Approved';
      sub.reviewComment = typeof comment === 'string' ? comment.trim() : 'Approved';
      sub.reviewedBy = p.userId;
      sub.reviewedAtUtc = nowIso;
      sub.createdEmployeeId = empRecord.id;
      sub.createdEmployeeCode = employeeCode;
      ctx.invitations.setStatus(invId, 'Approved');

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'onboarding.approved',
        targetType: 'employee',
        targetId: empRecord.id,
        summary: `Approved onboarding for ${empRecord.fullName} (${employeeCode}) with forced temp password`,
      });

      res.status(201).json({
        submission: sub,
        invitation: toInvitationDTO(inv),
        employeeCode,
        temporaryPassword,
        employee: {
          id: empRecord.id,
          userId: empRecord.userId,
          employeeCode: empRecord.employeeCode,
          fullName: empRecord.fullName,
          fullNameAr: empRecord.fullNameAr,
          email: empRecord.email,
          department: empRecord.department,
          workSiteId: empRecord.workSiteId,
          shiftId: empRecord.shiftId,
          geofenceZoneId: empRecord.geofenceZoneId,
          nationalIdMasked: empRecord.nationalIdMasked,
          mobileMasked: empRecord.mobileMasked,
        },
      });
    }),
  );

  // =========================================================================
  // TASK 7: Scheduling Module
  // =========================================================================

  router.get(
    '/scheduling/shifts',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:read'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const shifts = ctx.scheduling.listShifts(cid);
      const policy = ctx.scheduling.getActivePolicy(cid, new Date().toISOString().slice(0, 10));
      res.json({ items: shifts, activePolicy: policy });
    }),
  );

  router.post(
    '/scheduling/shifts',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const b = req.body ?? {};
      if (typeof b.name !== 'string' || !b.name.trim()) {
        res.status(400).json({ error: 'Shift name is required', code: 'INVALID_SHIFT' });
        return;
      }
      const type: ShiftType = (
        ['fixed', 'flexible', 'rotating', 'split', 'night_cross_midnight', 'remote_rotation'].includes(b.type)
          ? b.type
          : 'fixed'
      ) as ShiftType;
      const created = ctx.scheduling.createShift({
        companyId: cid,
        name: b.name.trim(),
        type,
        startLocal: String(b.startLocal || '08:30'),
        endLocal: String(b.endLocal || '17:00'),
        splitSecondStartLocal: typeof b.splitSecondStartLocal === 'string' ? b.splitSecondStartLocal : undefined,
        splitSecondEndLocal: typeof b.splitSecondEndLocal === 'string' ? b.splitSecondEndLocal : undefined,
        requiredMinutes: Math.max(60, Number(b.requiredMinutes) || 480),
        breakMinutes: Math.max(0, Number(b.breakMinutes ?? 30)),
        maxContinuousMinutes: Math.max(60, Number(b.maxContinuousMinutes ?? 300)),
        minBreakMinutes: Math.max(0, Number(b.minBreakMinutes ?? 30)),
        lateGraceMinutes: Math.max(0, Number(b.lateGraceMinutes ?? 10)),
        earlyLeaveGraceMinutes: Math.max(0, Number(b.earlyLeaveGraceMinutes ?? 10)),
        halfDayThresholdMinutes: Math.max(30, Number(b.halfDayThresholdMinutes ?? 240)),
        punchWindowBeforeMinutes: Math.max(0, Number(b.punchWindowBeforeMinutes ?? 60)),
        punchWindowAfterMinutes: Math.max(0, Number(b.punchWindowAfterMinutes ?? 120)),
        overtimeEnabled: b.overtimeEnabled !== false,
        overtimeMultiplier: Math.max(1, Number(b.overtimeMultiplier ?? 1.5)),
        rotationOnDays: b.rotationOnDays ? Number(b.rotationOnDays) : undefined,
        rotationOffDays: b.rotationOffDays ? Number(b.rotationOffDays) : undefined,
        rotationAnchorDate: typeof b.rotationAnchorDate === 'string' ? b.rotationAnchorDate : undefined,
        active: true,
      });
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'scheduling.shift_created',
        targetType: 'shift',
        targetId: created.shift.id,
        summary: `Created ${type} shift ${created.shift.name}`,
      });
      res.status(201).json(created);
    }),
  );

  router.get(
    '/scheduling/policy',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:read'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const active = ctx.scheduling.getActivePolicy(cid, new Date().toISOString().slice(0, 10));
      const history = ctx.scheduling.policies
        .filter((pol) => pol.companyId === cid)
        .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
      res.json({ active, history });
    }),
  );

  router.put(
    '/scheduling/policy',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const b = req.body ?? {};
      const rec = ctx.scheduling.upsertPolicy({
        companyId: cid,
        effectiveFrom: typeof b.effectiveFrom === 'string' && b.effectiveFrom ? b.effectiveFrom : new Date().toISOString().slice(0, 10),
        dailyHours: Math.max(1, Number(b.dailyHours ?? 8)),
        weeklyHours: Math.max(1, Number(b.weeklyHours ?? 48)),
        ramadanDailyHours: Math.max(1, Number(b.ramadanDailyHours ?? 6)),
        ramadanWeeklyHours: Math.max(1, Number(b.ramadanWeeklyHours ?? 36)),
        overtimeMultiplier: Math.max(1, Number(b.overtimeMultiplier ?? 1.5)),
        maxContinuousHours: Math.max(1, Number(b.maxContinuousHours ?? 5)),
        minBreakMinutes: Math.max(0, Number(b.minBreakMinutes ?? 30)),
      });
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'scheduling.policy_updated',
        targetType: 'scheduling_policy',
        targetId: rec.id,
        summary: `Updated effective-dated scheduling policy starting ${rec.effectiveFrom}`,
      });
      res.json(rec);
    }),
  );

  router.get(
    '/scheduling/holidays',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:read'),
    asyncHandler(async (req, res) => {
      res.json({ items: ctx.scheduling.listHolidays(req.principal!.activeCompanyId) });
    }),
  );

  router.post(
    '/scheduling/holidays',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const { siteId, date, name, paid } = req.body ?? {};
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof name !== 'string' || !name.trim()) {
        res.status(400).json({ error: 'Valid YYYY-MM-DD date and holiday name are required', code: 'INVALID_HOLIDAY' });
        return;
      }
      const entry = ctx.scheduling.addHoliday({
        companyId: cid,
        siteId: typeof siteId === 'string' && siteId ? siteId : 'all',
        date,
        name: name.trim(),
        paid: paid !== false,
      });
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'scheduling.holiday_added',
        targetType: 'holiday',
        targetId: entry.id,
        summary: `Added holiday "${entry.name}" on ${entry.date}`,
      });
      res.status(201).json(entry);
    }),
  );

  router.get(
    '/scheduling/ramadan',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:read'),
    asyncHandler(async (req, res) => {
      res.json({ items: ctx.scheduling.listRamadanSchedules(req.principal!.activeCompanyId) });
    }),
  );

  router.post(
    '/scheduling/ramadan',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const { name, startDate, endDate, dailyMinutes, weeklyMinutes, eligibility, eligibleEmployeeIds } = req.body ?? {};
      if (typeof startDate !== 'string' || typeof endDate !== 'string' || startDate > endDate) {
        res.status(400).json({ error: 'Valid Ramadan startDate and endDate are required', code: 'INVALID_RAMADAN' });
        return;
      }
      const rec = ctx.scheduling.addRamadanSchedule({
        companyId: cid,
        name: typeof name === 'string' && name.trim() ? name.trim() : 'Ramadan Schedule',
        startDate,
        endDate,
        dailyMinutes: Math.max(60, Number(dailyMinutes ?? 360)),
        weeklyMinutes: Math.max(60, Number(weeklyMinutes ?? 2160)),
        eligibility: eligibility === 'selected' ? 'selected' : 'all',
        eligibleEmployeeIds: Array.isArray(eligibleEmployeeIds) ? eligibleEmployeeIds.map(String) : [],
      });
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'scheduling.ramadan_configured',
        targetType: 'ramadan_schedule',
        targetId: rec.id,
        summary: `Configured Ramadan schedule ${rec.startDate} to ${rec.endDate}`,
      });
      res.status(201).json(rec);
    }),
  );

  router.get(
    '/scheduling/roster',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const company = await store.getCompanyById(cid);
      const allEmployees = await store.listEmployees(cid, '', '');
      const visibleSet = getVisibleTeamUserIds(p, allEmployees);
      const allowedProjects = getAllowedProjectIds(p, allEmployees);
      const visibleEmployees = allEmployees.filter((e) => {
        if (visibleSet && !visibleSet.has(e.userId)) return false;
        if (allowedProjects && !allowedProjects.has(e.workSiteId) && e.userId !== p.userId) return false;
        return true;
      });

      const startDate =
        typeof req.query.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.startDate)
          ? req.query.startDate
          : localDateInTimezone(new Date(), company?.defaultTimezone || 'Asia/Riyadh');
      const days = Math.max(1, Math.min(31, Number(req.query.days) || 7));
      const dates: string[] = [];
      for (let i = 0; i < days; i++) {
        dates.push(addDaysToIsoDate(startDate, i));
      }

      const roster = visibleEmployees.map((emp) => ({
        employeeId: emp.userId,
        employeeCode: emp.employeeCode,
        fullName: emp.fullName,
        department: emp.department,
        workSiteId: emp.workSiteId,
        days: dates.map((d) =>
          resolveEmployeeSchedule({
            store: ctx.scheduling,
            companyId: cid,
            employeeId: emp.userId,
            dateStr: d,
            siteId: emp.workSiteId,
            companyWeekendDays: company?.weekendDays,
          }),
        ),
      }));

      res.json({
        startDate,
        days,
        dates,
        shifts: ctx.scheduling.listShifts(cid),
        roster,
        notifications: ctx.scheduling.notifications.filter(
          (n) => n.companyId === cid && (!visibleSet || visibleSet.has(n.employeeId)),
        ),
      });
    }),
  );

  router.post(
    '/scheduling/assign',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const { employeeId, employeeIds, department, shiftId, effectiveFrom, effectiveTo, weeklyOffDays, published } =
        req.body ?? {};
      if (typeof shiftId !== 'string' || !shiftId) {
        res.status(400).json({ error: 'shiftId is required', code: 'INVALID_ASSIGNMENT' });
        return;
      }
      const store = ctx.getStore();
      const company = await store.getCompanyById(cid);
      const allEmps = await store.listEmployees(cid, '', '');
      const visibleSet = getVisibleTeamUserIds(p, allEmps);

      let targetUserIds: string[] = [];
      if (Array.isArray(employeeIds) && employeeIds.length) {
        targetUserIds = employeeIds.map(String);
      } else if (typeof employeeId === 'string' && employeeId) {
        targetUserIds = [employeeId];
      } else if (typeof department === 'string' && department) {
        targetUserIds = allEmps.filter((e) => e.department === department).map((e) => e.userId);
      }
      if (visibleSet) {
        targetUserIds = targetUserIds.filter((id) => visibleSet.has(id));
      }
      if (targetUserIds.length === 0) {
        res.status(400).json({ error: 'No eligible target employees selected', code: 'NO_TARGETS' });
        return;
      }

      const startStr =
        typeof effectiveFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)
          ? effectiveFrom
          : new Date().toISOString().slice(0, 10);
      const offs = Array.isArray(weeklyOffDays) ? weeklyOffDays.map(String) : (company?.weekendDays ?? ['FRI', 'SAT']);

      const createdAssignments = [];
      const allWarnings = [];
      for (const uid of targetUserIds) {
        const resAssign = ctx.scheduling.assignShift({
          companyId: cid,
          employeeId: uid,
          department: typeof department === 'string' ? department : undefined,
          shiftId,
          effectiveFrom: startStr,
          effectiveTo: typeof effectiveTo === 'string' && effectiveTo ? effectiveTo : undefined,
          weeklyOffDays: offs,
          published: Boolean(published),
          publishedAtUtc: published ? new Date().toISOString() : undefined,
        });
        createdAssignments.push(resAssign.assignment);
        allWarnings.push(...resAssign.warnings);
      }

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'scheduling.assigned',
        targetType: 'shift_assignment',
        targetId: shiftId,
        summary: `Assigned shift to ${targetUserIds.length} employee(s) starting ${startStr}`,
      });

      res.status(201).json({ assignments: createdAssignments, warnings: allWarnings });
    }),
  );

  router.post(
    '/scheduling/publish',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const employeeIds = Array.isArray(req.body?.employeeIds) ? req.body.employeeIds.map(String) : undefined;
      const publishedCount = ctx.scheduling.publishRoster(cid, employeeIds);
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'scheduling.published',
        targetType: 'roster',
        targetId: cid,
        summary: `Published ${publishedCount} shift assignment(s) and notified team`,
      });
      res.json({ publishedCount });
    }),
  );

  router.get(
    '/scheduling/swaps',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const emps = await ctx.getStore().listEmployees(cid, '', '');
      const visibleSet = getVisibleTeamUserIds(p, emps);
      const items = ctx.scheduling.swapRequests.filter(
        (s) =>
          s.companyId === cid &&
          (!visibleSet || visibleSet.has(s.requesterUserId) || visibleSet.has(s.targetUserId)),
      );
      res.json({ items });
    }),
  );

  router.post(
    '/scheduling/swaps',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const { targetUserId, date, requesterShiftId, targetShiftId, reason } = req.body ?? {};
      if (!targetUserId || !date || !requesterShiftId || !targetShiftId) {
        res.status(400).json({ error: 'targetUserId, date, requesterShiftId, and targetShiftId are required', code: 'INVALID_SWAP' });
        return;
      }
      const swap = ctx.scheduling.createSwapRequest({
        companyId: cid,
        requesterUserId: p.userId,
        targetUserId: String(targetUserId),
        date: String(date),
        requesterShiftId: String(requesterShiftId),
        targetShiftId: String(targetShiftId),
        reason: typeof reason === 'string' && reason.trim() ? reason.trim() : 'Shift swap request',
      });
      res.status(201).json(swap);
    }),
  );

  router.post(
    '/scheduling/swaps/:id/review',
    authMiddleware,
    requireModule('scheduling'),
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const approve = Boolean(req.body?.approve);
      const reviewed = ctx.scheduling.reviewSwapRequest(cid, id, approve, p.userId);
      if (!reviewed) {
        res.status(404).json({ error: 'Pending swap request not found', code: 'NOT_FOUND' });
        return;
      }
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'scheduling.swap_reviewed',
        targetType: 'shift_swap',
        targetId: id,
        summary: `Shift swap marked ${reviewed.status}`,
      });
      res.json(reviewed);
    }),
  );

  // =========================================================================
  // TASK R9 & TASK 8: Attendance Overview, Web Punch Policy & Rules Engine
  // =========================================================================

  router.get(
    '/attendance/overview',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const [company, allSites, employees, allAttendance] = await Promise.all([
        store.getCompanyById(cid),
        store.listWorkSites(cid),
        store.listEmployees(cid, '', ''),
        store.listAttendance(cid),
      ]);

      const allowedProjects = getAllowedProjectIds(p, employees);
      const visibleSet = getVisibleTeamUserIds(p, employees);
      const requestedProjectId =
        typeof req.query.workSiteId === 'string' && req.query.workSiteId.trim()
          ? req.query.workSiteId.trim()
          : '';
      if (requestedProjectId && allowedProjects && !allowedProjects.has(requestedProjectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const visibleSites = allowedProjects ? allSites.filter((s) => allowedProjects.has(s.id)) : allSites;
      const visibleEmployees = employees.filter((e) => {
        if (visibleSet && !visibleSet.has(e.userId)) return false;
        if (allowedProjects && !allowedProjects.has(e.workSiteId) && e.userId !== p.userId) return false;
        return true;
      });

      const currentEmp = employees.find((e) => e.userId === p.userId);
      const selectedProject =
        (requestedProjectId ? visibleSites.find((s) => s.id === requestedProjectId) : undefined) ??
        (currentEmp?.workSiteId ? visibleSites.find((s) => s.id === currentEmp.workSiteId) : undefined) ??
        visibleSites.find((s) => s.active) ??
        visibleSites[0] ??
        null;

      const tz = selectedProject?.timezone || company?.defaultTimezone || 'Asia/Riyadh';
      const todayLocal = localDateInTimezone(new Date(), tz);
      const empByUserId = new Map(employees.map((e) => [e.userId, e]));

      const visibleAttendance = allAttendance.filter((rec) => {
        if (rec.supersededAtUtc) return false;
        if (allowedProjects && !allowedProjects.has(rec.workSiteId)) return false;
        if (visibleSet && !visibleSet.has(rec.employeeId)) return false;
        return true;
      });

      const todayAttendance = visibleAttendance.filter((r) => {
        const recTz = r.siteTimezone || tz;
        return localDateInTimezone(new Date(r.checkInUtc), recTz) === todayLocal;
      });

      const checkedInEmployeeIds = new Set(todayAttendance.filter((r) => !r.checkOutUtc).map((r) => r.employeeId));
      const checkedOutEmployeeIds = new Set(todayAttendance.filter((r) => Boolean(r.checkOutUtc)).map((r) => r.employeeId));

      const pendingFieldActivities = ctx.attendanceEngine.listFieldActivities({
        companyId: cid,
        allowedProjectIds: allowedProjects,
        status: 'Pending',
      });
      const pendingRemoteAttCount = visibleAttendance.filter(
        (r) => r.approvalStatus === 'pending_review',
      ).length;

      const openAttendance = await store.findOpenAttendance(cid, p.userId);

      // Build newest-first recent punch activity cards across raw punches + legacy attendance
      const rawEvents = ctx.attendanceEngine.rawPunches
        .filter((ev) => {
          if (ev.companyId !== cid || ev.superseded) return false;
          if (allowedProjects && !allowedProjects.has(ev.workSiteId)) return false;
          if (visibleSet && !visibleSet.has(ev.employeeId)) return false;
          return true;
        })
        .map((ev) => {
          const emp = empByUserId.get(ev.employeeId);
          const site = allSites.find((s) => s.id === ev.workSiteId);
          return {
            id: ev.id,
            employeeId: ev.employeeId,
            employeeName: emp?.fullName || ev.employeeId,
            employeePhotoUrl: resolveEmployeePhotoUrl(emp),
            photoStatus: emp?.photoStatus ?? 'none',
            direction: ev.punchType === 'check_out' ? ('out' as const) : ('in' as const),
            punchType: ev.punchType,
            occurredAtUtc: ev.serverTimeUtc,
            workSiteId: ev.workSiteId,
            workSiteName: site?.name || ev.workSiteId,
            source: ev.source,
            status: ev.needsReview ? 'flagged' : 'verified',
            insideZone: ev.geofenceInside ?? true,
          };
        });

      const rawIdKeys = new Set(
        rawEvents.map((e) => `${e.employeeId}:${e.direction}:${e.occurredAtUtc.slice(0, 16)}`),
      );
      const legacyEvents: typeof rawEvents = [];
      for (const r of visibleAttendance) {
        const emp = empByUserId.get(r.employeeId);
        const inKey = `${r.employeeId}:in:${r.checkInUtc.slice(0, 16)}`;
        if (!rawIdKeys.has(inKey)) {
          legacyEvents.push({
            id: `${r.id}:in`,
            employeeId: r.employeeId,
            employeeName: r.employeeName,
            employeePhotoUrl: resolveEmployeePhotoUrl(emp),
            photoStatus: emp?.photoStatus ?? 'none',
            direction: 'in',
            punchType: 'check_in',
            occurredAtUtc: r.checkInUtc,
            workSiteId: r.workSiteId,
            workSiteName: r.workSiteName,
            source: r.source ?? (r.mode === 'remote_no_biometric' ? 'mobile' : 'web'),
            status:
              r.approvalStatus === 'pending_review'
                ? 'pending_review'
                : r.approvalStatus === 'rejected'
                  ? 'rejected'
                  : 'verified',
            insideZone: r.approvalStatus === 'auto_verified' || r.approvalStatus === 'approved',
          });
        }
        if (r.checkOutUtc) {
          const outKey = `${r.employeeId}:out:${r.checkOutUtc.slice(0, 16)}`;
          if (!rawIdKeys.has(outKey)) {
            legacyEvents.push({
              id: `${r.id}:out`,
              employeeId: r.employeeId,
              employeeName: r.employeeName,
              employeePhotoUrl: resolveEmployeePhotoUrl(emp),
              photoStatus: emp?.photoStatus ?? 'none',
              direction: 'out',
              punchType: 'check_out',
              occurredAtUtc: r.checkOutUtc,
              workSiteId: r.workSiteId,
              workSiteName: r.workSiteName,
              source: r.source ?? (r.mode === 'remote_no_biometric' ? 'mobile' : 'web'),
              status: r.approvalStatus,
              insideZone: r.approvalStatus === 'auto_verified' || r.approvalStatus === 'approved',
            });
          }
        }
      }

      const recentPunches = [...rawEvents, ...legacyEvents]
        .sort((a, b) => b.occurredAtUtc.localeCompare(a.occurredAtUtc))
        .slice(0, 30);

      const selectedZones = selectedProject
        ? ctx.geofence.listZones(cid, selectedProject.id)
        : [];

      const clientIp = extractClientIp(req);
      const selectedPolicy = selectedProject?.webPunchPolicy ?? 'allow';
      const webPunchAllowed =
        !selectedProject
          ? false
          : selectedPolicy === 'allow'
            ? true
            : selectedPolicy === 'allow_network_only'
              ? isIpAllowedInCidrs(clientIp, selectedProject.allowedNetworkCidrs)
              : false;

      res.json({
        tiles: {
          todayCheckedIn: checkedInEmployeeIds.size,
          todayCheckedOut: checkedOutEmployeeIds.size,
          todayTotal: todayAttendance.length,
          pendingRemoteReviews: pendingRemoteAttCount + pendingFieldActivities.length,
          activeEmployees: visibleEmployees.filter((e) => e.active).length,
          configuredSites: visibleSites.length,
        },
        punchSource: 'web',
        selectedProjectId: selectedProject?.id ?? null,
        webPunchAllowed,
        webPunchBlockedMessage: webPunchAllowed ? null : 'Open the Workspace app to punch',
        webPunchAppLink: '/mobile',
        projects: visibleSites.map((s) => ({
          id: s.id,
          code: s.code,
          name: s.name,
          nameAr: s.nameAr,
          siteType: s.siteType,
          timezone: s.timezone,
          latitude: s.latitude,
          longitude: s.longitude,
          radiusMeters: s.radiusMeters,
          active: s.active,
          webPunchPolicy: s.webPunchPolicy ?? 'allow',
          allowedNetworkCidrs: s.allowedNetworkCidrs ?? [],
        })),
        zones: selectedZones,
        openAttendance,
        recentPunches,
      });
    }),
  );

  router.get(
    '/attendance/my-status',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const [company, allSites, employees, shifts, openAttendance, allAppeals, empAttendance] = await Promise.all([
        store.getCompanyById(cid),
        store.listWorkSites(cid),
        store.listEmployees(cid, '', ''),
        store.listCompanyShifts(cid),
        store.findOpenAttendance(cid, p.userId),
        store.listAttendanceAppeals(cid),
        store.listAttendance(cid, p.userId),
      ]);

      const allowedProjects = getAllowedProjectIds(p, employees);
      const visibleSites = allowedProjects ? allSites.filter((s) => allowedProjects.has(s.id)) : allSites;
      const currentEmp = employees.find((e) => e.userId === p.userId);
      const requestedSiteId =
        typeof req.query.workSiteId === 'string' && req.query.workSiteId.trim()
          ? req.query.workSiteId.trim()
          : '';
      if (requestedSiteId && allowedProjects && !allowedProjects.has(requestedSiteId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const site =
        (requestedSiteId ? visibleSites.find((s) => s.id === requestedSiteId) : undefined) ??
        (currentEmp?.workSiteId ? visibleSites.find((s) => s.id === currentEmp.workSiteId) : undefined) ??
        visibleSites.find((s) => s.active) ??
        visibleSites[0] ??
        null;

      const tz = site?.timezone || company?.defaultTimezone || 'Asia/Riyadh';
      const now = new Date();
      const nowIso = now.toISOString();
      const siteLocalDate = localDateInTimezone(now, tz);
      const { minutes } = getLocalMinutesOfDay(nowIso, tz);
      const siteLocalTime = formatUtcToLocalHHMM(nowIso, tz);
      const siteLocalTime12h = formatUtcTime12h(now, tz);
      const timezoneOffsetLabel = getTimezoneOffsetLabel(now, tz);
      const greetingPeriod = resolveGreetingPeriod(minutes);

      const matchedShift =
        shifts.find((s) => s.id === currentEmp?.shiftId || s.id === site?.defaultShiftId) ?? null;
      const shiftStartLocal = matchedShift?.startLocal || site?.shiftStartLocal || company?.defaultShift.startLocal || '08:30';
      const shiftEndLocal = matchedShift?.endLocal || site?.shiftEndLocal || company?.defaultShift.endLocal || '17:00';
      const crossMidnight = Boolean(matchedShift?.crossMidnight);

      const allowedPunchSources = resolveEffectivePunchSources({ site, shift: matchedShift, company });
      const earlyCheckoutReasonMode = resolveEarlyCheckoutMode(company);
      const earlyCheckoutRequiredNow =
        earlyCheckoutReasonMode === 'always' ||
        (earlyCheckoutReasonMode === 'early_only' &&
          isCheckOutBeforeShiftEnd({
            checkOutTimeUtc: nowIso,
            timeZone: tz,
            shiftStartLocal,
            shiftEndLocal,
            crossMidnight,
          }));

      const clientIp = extractClientIp(req);
      const webPolicy = site?.webPunchPolicy ?? 'allow';
      const webSourceAllowed = allowedPunchSources.includes('web');
      const webPunchAllowed =
        Boolean(site) &&
        webSourceAllowed &&
        (webPolicy === 'allow' ||
          (webPolicy === 'allow_network_only' && isIpAllowedInCidrs(clientIp, site?.allowedNetworkCidrs)));

      const todayPunchesRaw = ctx.attendanceEngine
        .listPunches(cid, p.userId, siteLocalDate)
        .filter((ev) => !ev.superseded)
        .sort((a, b) => a.serverTimeUtc.localeCompare(b.serverTimeUtc));

      const todayPunches = todayPunchesRaw.map((ev) => ({
        id: ev.id,
        punchType: ev.punchType,
        occurredAtUtc: ev.serverTimeUtc,
        localTime: formatUtcToLocalHHMM(ev.serverTimeUtc, tz),
        localTime12h: formatUtcTime12h(new Date(ev.serverTimeUtc), tz),
        source: ev.sourceLabel || ev.source,
        workSiteId: ev.workSiteId,
        zoneName: ev.checkedZoneName || site?.name || '',
        needsReview: ev.needsReview,
      }));

      const activeRecords = empAttendance
        .filter((rec) => !rec.supersededAtUtc)
        .sort((a, b) => (b.workDateLocal || b.checkInUtc).localeCompare(a.workDateLocal || a.checkInUtc));

      const todayAttRec =
        openAttendance ||
        activeRecords.find(
          (rec) => (rec.workDateLocal || localDateInTimezone(new Date(rec.checkInUtc), rec.siteTimezone || tz)) === siteLocalDate,
        ) ||
        null;

      const formatAttRecord = (rec: NonNullable<typeof todayAttRec>) => {
        const recTz = rec.siteTimezone || tz;
        const recDate = rec.workDateLocal || localDateInTimezone(new Date(rec.checkInUtc), recTz);
        return {
          id: rec.id,
          workDateLocal: recDate,
          status: rec.status,
          source: rec.sourceLabel || rec.source || 'web',
          checkInUtc: rec.checkInUtc,
          checkOutUtc: rec.checkOutUtc || undefined,
          checkInLocal12: rec.checkInUtc ? formatUtcTime12h(new Date(rec.checkInUtc), recTz) : null,
          checkOutLocal12: rec.checkOutUtc ? formatUtcTime12h(new Date(rec.checkOutUtc), recTz) : null,
          workedMinutes: rec.workedMinutes || 0,
          earlyCheckoutReason: rec.earlyCheckoutReason,
        };
      };

      const todayRecord = todayAttRec ? formatAttRecord(todayAttRec) : null;
      const recentRecords = activeRecords.slice(0, 10).map(formatAttRecord);
      const lastPunchEv = todayPunchesRaw.length > 0 ? todayPunchesRaw[todayPunchesRaw.length - 1] : null;
      const lastPunch = lastPunchEv
        ? {
            id: lastPunchEv.id,
            punchType: lastPunchEv.punchType,
            source: lastPunchEv.sourceLabel || lastPunchEv.source,
            occurredAtUtc: lastPunchEv.serverTimeUtc,
            occurredLocal12: formatUtcTime12h(new Date(lastPunchEv.serverTimeUtc), tz),
          }
        : null;

      const myAppeals = allAppeals
        .filter((a) => a.employeeUserId === p.userId)
        .sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc))
        .slice(0, 15);

      const start12 = formatHHMM24To12Label(shiftStartLocal);
      const end12 = formatHHMM24To12Label(shiftEndLocal);
      const blockedReason = webPunchAllowed ? null : 'Open the Workspace app to punch';

      res.json({
        serverNowUtc: nowIso,
        timezone: tz,
        timezoneOffsetLabel,
        siteLocalDate,
        workDateLocal: siteLocalDate,
        siteLocalTime,
        siteLocalTime24: siteLocalTime,
        siteLocalTime12h,
        siteLocalTime12: siteLocalTime12h,
        greetingPeriod,
        employee: {
          id: currentEmp?.id || p.userId,
          userId: p.userId,
          fullName: currentEmp?.fullName || p.fullName,
          employeeCode: currentEmp?.employeeCode || '',
          department: currentEmp?.department || '',
          workSiteId: site?.id || currentEmp?.workSiteId || '',
          workSiteName: site?.name || '',
          workSiteCode: site?.code || site?.id || '',
        },
        site: site
          ? {
              id: site.id,
              code: site.code || site.id,
              name: site.name,
              nameAr: site.nameAr || site.name,
              timezone: site.timezone,
              webPunchPolicy: webPolicy,
              hasQrSecret: Boolean(site.qrSecret),
              active: site.active,
            }
          : null,
        projects: visibleSites.map((s) => ({
          id: s.id,
          code: s.code,
          name: s.name,
          nameAr: s.nameAr,
          timezone: s.timezone,
          active: s.active,
        })),
        shift: {
          id: matchedShift?.id || null,
          name: matchedShift ? matchedShift.nameEn : 'Default Shift',
          nameAr: matchedShift ? matchedShift.nameAr : 'الوردية الافتراضية',
          startLocal: shiftStartLocal,
          endLocal: shiftEndLocal,
          startLocal24: shiftStartLocal,
          endLocal24: shiftEndLocal,
          start12h: start12,
          end12h: end12,
          startLocal12: start12,
          endLocal12: end12,
          graceMinutes: matchedShift?.graceMinutes ?? 15,
          crossMidnight,
        },
        allowedPunchSources,
        webPunchPolicy: webPolicy,
        earlyCheckoutReasonMode,
        earlyCheckoutRequiredNow,
        earlyCheckoutReasonRequiredNow: earlyCheckoutRequiredNow,
        webPunchAllowed,
        requireMobileAppForWeb: !webSourceAllowed || webPolicy === 'require_mobile_app',
        webPunchBlockedMessage: blockedReason,
        webPunchBlockedReason: blockedReason,
        appealMaxDaysBack: company?.appealMaxDaysBack ?? 7,
        appealTwoStageApproval: Boolean(company?.appealTwoStageApproval),
        openAttendance,
        todayRecord,
        lastPunch,
        todayPunches,
        recentRecords,
        recentAppeals: myAppeals,
      });
    }),
  );

  router.post(
    '/attendance/punch',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:checkin'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const b = req.body ?? {};
      const punchType: PunchType = (
        ['check_in', 'check_out', 'break_start', 'break_end'].includes(b.punchType) ? b.punchType : 'check_in'
      ) as PunchType;

      const [company, employees, shifts] = await Promise.all([
        store.getCompanyById(cid),
        store.listEmployees(cid, '', ''),
        store.listCompanyShifts(cid),
      ]);
      const emp = employees.find((e) => e.userId === p.userId);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const siteId = typeof b.workSiteId === 'string' && b.workSiteId ? b.workSiteId : emp?.workSiteId || '';
      const site = await store.getWorkSiteById(cid, siteId);
      if (!site) {
        res.status(400).json({ error: 'Valid work site is required', code: 'INVALID_WORKSITE' });
        return;
      }
      if (allowedProjects && !allowedProjects.has(site.id)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      if (punchType === 'check_in' && !site.active) {
        res.status(400).json({
          error: 'This work site is inactive and cannot accept new check-ins.',
          code: 'WORKSITE_INACTIVE',
        });
        return;
      }

      const qrTokenRaw = typeof b.qrToken === 'string' ? b.qrToken.trim() : '';
      let sourceType: PunchSourceType = 'web';
      if (qrTokenRaw) {
        if (!verifyWorkSiteQrToken(site, qrTokenRaw)) {
          res.status(403).json({
            error: 'Invalid or expired project QR code token',
            code: 'INVALID_QR_TOKEN',
          });
          return;
        }
        sourceType = 'qr';
      }

      const matchedShift =
        shifts.find((s) => s.id === emp?.shiftId || s.id === site.defaultShiftId) ?? null;
      const allowedChannels = resolveEffectivePunchSources({ site, shift: matchedShift, company });
      if (!allowedChannels.includes(sourceType === 'qr' ? 'qr' : 'web')) {
        res.status(403).json({
          error: sourceType === 'qr'
            ? 'QR attendance punching is disabled for this project/shift'
            : 'Open the Workspace app to punch',
          code: 'SOURCE_NOT_ALLOWED',
          allowedPunchSources: allowedChannels,
        });
        return;
      }

      // Enforce R9 per-project web policy when punching via web browser without QR
      const webPolicy = site.webPunchPolicy ?? 'allow';
      const clientIp = extractClientIp(req);
      if (sourceType === 'web') {
        if (webPolicy === 'require_mobile_app') {
          res.status(403).json({
            error: 'Open the Workspace app to punch',
            code: 'WEB_PUNCH_BLOCKED',
            policy: 'require_mobile_app',
            appLink: '/mobile',
          });
          return;
        }
        if (webPolicy === 'allow_network_only' && !isIpAllowedInCidrs(clientIp, site.allowedNetworkCidrs)) {
          res.status(403).json({
            error: 'Open the Workspace app to punch',
            code: 'WEB_NETWORK_BLOCKED',
            policy: 'allow_network_only',
            appLink: '/mobile',
            clientIp,
          });
          return;
        }
      }

      const now = new Date();
      const serverTimeUtc = now.toISOString();
      const workDateLocal =
        typeof b.workDateLocal === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.workDateLocal)
          ? b.workDateLocal
          : localDateInTimezone(now, site.timezone);

      if (ctx.attendanceEngine.isMonthLocked(cid, workDateLocal)) {
        res.status(409).json({
          error: `Payroll month ${workDateLocal.slice(0, 7)} is locked; punches are disabled`,
          code: 'MONTH_LOCKED',
        });
        return;
      }

      const earlyCheckoutMode = resolveEarlyCheckoutMode(company);
      const earlyCheckoutReason =
        typeof b.earlyCheckoutReason === 'string' && b.earlyCheckoutReason.trim()
          ? b.earlyCheckoutReason.trim()
          : typeof b.reason === 'string' && b.reason.trim()
            ? b.reason.trim()
            : '';
      if (punchType === 'check_out') {
        const shiftStart = matchedShift?.startLocal || site.shiftStartLocal || company?.defaultShift.startLocal || '08:30';
        const shiftEnd = matchedShift?.endLocal || site.shiftEndLocal || company?.defaultShift.endLocal || '17:00';
        const needsReason =
          earlyCheckoutMode === 'always' ||
          (earlyCheckoutMode === 'early_only' &&
            isCheckOutBeforeShiftEnd({
              checkOutTimeUtc: serverTimeUtc,
              timeZone: site.timezone,
              shiftStartLocal: shiftStart,
              shiftEndLocal: shiftEnd,
              crossMidnight: Boolean(matchedShift?.crossMidnight),
            }));
        if (needsReason && earlyCheckoutReason.length < 3) {
          res.status(422).json({
            error:
              earlyCheckoutMode === 'always'
                ? 'Please provide a check-out note or reason before clocking out.'
                : 'Early check-out requires a brief reason before scheduled shift end.',
            code: 'EARLY_CHECKOUT_REASON_REQUIRED',
            earlyCheckoutReasonMode: earlyCheckoutMode,
          });
          return;
        }
      }

      const idempotencyKey =
        typeof b.idempotencyKey === 'string' && b.idempotencyKey.trim()
          ? b.idempotencyKey.trim()
          : `${punchType}:${workDateLocal}:${Math.floor(now.getTime() / 5000)}`;

      const deviceId = sourceType === 'qr' ? 'web-qr-kiosk' : 'web-browser';
      const remoteNote = typeof b.remoteNote === 'string' ? b.remoteNote.trim() : '';

      const punchSource = new StandardPunchSource(sourceType);
      const normalized = punchSource.normalize({
        companyId: cid,
        employeeId: p.userId,
        workSiteId: site.id,
        workDateLocal,
        siteTimezone: site.timezone,
        punchType,
        deviceTimeUtc: typeof b.deviceTimeUtc === 'string' ? b.deviceTimeUtc : serverTimeUtc,
        serverTimeUtc,
        deviceId,
        idempotencyKey,
        remoteNote: earlyCheckoutReason || remoteNote,
        isMockedLocation: false,
      });

      const recorded = ctx.attendanceEngine.recordPunch({
        ...normalized,
        riskFlags: [],
        geofenceInside: true,
        distanceMeters: null,
        checkedZoneId: null,
        checkedZoneName: site.name,
        checkedZoneSnapshot: null,
        needsReview: false,
      });

      const schedule = resolveEmployeeSchedule({
        store: ctx.scheduling,
        companyId: cid,
        employeeId: p.userId,
        dateStr: workDateLocal,
        siteId: site.id,
        companyWeekendDays: company?.weekendDays,
      });

      const summaryRes = ctx.attendanceEngine.recalculateDaily({
        companyId: cid,
        employeeId: p.userId,
        workDateLocal,
        schedule,
        reason: `${sourceType} ${punchType} punch`,
      });

      let attendanceRecordId: string | undefined;
      if (!recorded.deduplicated) {
        if (punchType === 'check_in') {
          const open = await store.findOpenAttendance(cid, p.userId);
          if (!open) {
            attendanceRecordId = uuidv7();
            await store.createAttendance({
              id: attendanceRecordId,
              companyId: cid,
              employeeId: p.userId,
              employeeName: p.fullName,
              workSiteId: site.id,
              workSiteName: site.name,
              siteTimezone: site.timezone,
              checkInUtc: serverTimeUtc,
              checkOutUtc: null,
              mode: 'office_geofence',
              status: summaryRes.ok && summaryRes.summary.status === 'Late' ? 'late' : 'on_time',
              approvalStatus: 'auto_verified',
              distanceMeters: null,
              checkedZoneId: null,
              checkedZoneName: site.name,
              checkedZoneSnapshot: null,
              remoteNote,
              workedMinutes: 0,
              source: sourceType,
            });
          } else {
            attendanceRecordId = open.id;
          }
        } else if (punchType === 'check_out') {
          const open = await store.findOpenAttendance(cid, p.userId);
          if (open) {
            attendanceRecordId = open.id;
            open.checkOutUtc = serverTimeUtc;
            open.workedMinutes = summaryRes.ok ? summaryRes.summary.workedMinutes : 1;
            open.status = 'checked_out';
            if (earlyCheckoutReason) {
              open.earlyCheckoutReason = earlyCheckoutReason;
            }
            await store.updateAttendance(open);
          }
        }

        const stagesRequired = company?.attendanceWorkflow?.approvalStages ?? 2;
        ctx.attendanceEngine.upsertDailyApproval({
          companyId: cid,
          employeeId: p.userId,
          employeeName: p.fullName,
          employeeCode: emp?.employeeCode,
          workSiteId: site.id,
          workSiteName: site.name,
          workDateLocal,
          attendanceRecordId,
          stagesRequired,
          exceptionFlags: [],
          workedMinutes: summaryRes.ok ? summaryRes.summary.workedMinutes : 0,
          source: sourceType,
        });

        ctx.monitoring.appendEvent(
          {
            companyId: cid,
            employeeId: p.userId,
            employeeName: p.fullName,
            department: emp?.department || 'Operations',
            workSiteId: site.id,
            workSiteName: site.name,
            shiftId: emp?.shiftId,
            type: punchType,
            occurredAtUtc: serverTimeUtc,
            insideZone: true,
            riskFlags: [],
          },
          'punch',
        );
        if (punchType === 'check_in' && summaryRes.ok && summaryRes.summary.lateMinutes > 0) {
          ctx.monitoring.appendEvent(
            {
              companyId: cid,
              employeeId: p.userId,
              employeeName: p.fullName,
              department: emp?.department || 'Operations',
              workSiteId: site.id,
              workSiteName: site.name,
              shiftId: emp?.shiftId,
              type: 'late',
              occurredAtUtc: serverTimeUtc,
            },
            'alert',
          );
        }

        await store.appendAudit({
          companyId: cid,
          actorUserId: p.userId,
          actorRole: p.role,
          action: `attendance.punch_${punchType}`,
          targetType: 'punch',
          targetId: recorded.event.id,
          summary: `Recorded ${sourceType} ${punchType} at "${site.name}"`,
          ...(earlyCheckoutReason ? { reason: earlyCheckoutReason } : {}),
        });
      }

      res.status(recorded.deduplicated ? 200 : 201).json({
        punch: recorded.event,
        source: sourceType,
        deduplicated: recorded.deduplicated,
        geofence: {
          inside: true,
          policyAction: 'allow',
          riskFlags: [],
          matchedZoneName: site.name,
        },
        summary: summaryRes.ok ? summaryRes.summary : null,
      });
    }),
  );

  // =========================================================================
  // TASK R7: Project-Scoped 1/2-Stage Attendance Approvals & Field Activity
  // =========================================================================

  router.get(
    '/attendance/daily/approvals',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const [company, employees, attendance] = await Promise.all([
        store.getCompanyById(cid),
        store.listEmployees(cid, '', ''),
        store.listAttendance(cid),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const visibleSet = getVisibleTeamUserIds(p, employees);
      const workSiteId = typeof req.query.workSiteId === 'string' && req.query.workSiteId.trim() ? req.query.workSiteId.trim() : undefined;
      if (workSiteId && allowedProjects && !allowedProjects.has(workSiteId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const includeEmulator = Boolean(company?.allowEmulatorPunches);
      const isEmulatorAtt = (rec: { isEmulator?: boolean; source?: string; sourceLabel?: string }) =>
        Boolean(rec.isEmulator || rec.source === 'emulator' || rec.sourceLabel === 'Emulator (test)');

      const stagesRequired = company?.attendanceWorkflow?.approvalStages ?? 2;
      const empByUserId = new Map(employees.map((e) => [e.userId, e]));
      for (const att of attendance) {
        if (att.supersededAtUtc) continue;
        if (!includeEmulator && isEmulatorAtt(att)) continue;
        const emp = empByUserId.get(att.employeeId);
        const recDate = localDateInTimezone(new Date(att.checkInUtc), att.siteTimezone || company?.defaultTimezone || 'Asia/Riyadh');
        const flags: ApprovalExceptionCode[] = [];
        if (att.approvalStatus === 'pending_review') flags.push('outside_zone');
        if (att.fieldActivityId) flags.push('field_activity');
        if (!att.checkOutUtc) flags.push('missing_punch');
        ctx.attendanceEngine.upsertDailyApproval({
          companyId: cid,
          employeeId: att.employeeId,
          employeeName: att.employeeName,
          employeeCode: emp?.employeeCode,
          workSiteId: att.workSiteId,
          workSiteName: att.workSiteName,
          workDateLocal: recDate,
          attendanceRecordId: att.id,
          stagesRequired,
          exceptionFlags: flags,
          workedMinutes: att.workedMinutes,
          source: att.source ?? 'web',
          sourceLabel: att.sourceLabel,
          isEmulator: att.isEmulator,
        });
      }

      let dateFrom = typeof req.query.dateFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.dateFrom) ? req.query.dateFrom : undefined;
      let dateTo = typeof req.query.dateTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.dateTo) ? req.query.dateTo : undefined;
      const period = typeof req.query.period === 'string' ? req.query.period.trim().toLowerCase() : '';
      if (!dateFrom && !dateTo && (period === 'daily' || period === 'weekly' || period === 'monthly')) {
        const todayStr = localDateInTimezone(new Date(), company?.defaultTimezone || 'Asia/Riyadh');
        dateTo = todayStr;
        dateFrom =
          period === 'daily'
            ? todayStr
            : period === 'weekly'
              ? addDaysToIsoDate(todayStr, -6)
              : `${todayStr.slice(0, 7)}-01`;
      }
      const stateFilter =
        typeof req.query.state === 'string' &&
        ['Pending', 'Approved by Project Admin', 'Approved by Project Manager', 'Rejected', 'Returned'].includes(req.query.state)
          ? (req.query.state as DailyApprovalState)
          : undefined;

      const items = ctx.attendanceEngine
        .listDailyApprovals({
          companyId: cid,
          allowedProjectIds: allowedProjects,
          workSiteId,
          dateFrom,
          dateTo,
          state: stateFilter,
        })
        .filter((item) => {
          if (visibleSet && !visibleSet.has(item.employeeId)) return false;
          if (!includeEmulator && isEmulatorAtt(item)) return false;
          return true;
        })
        .map((item) => {
          const emp = empByUserId.get(item.employeeId);
          return {
            ...item,
            processedPhotoUrl: resolveEmployeePhotoUrl(emp),
            photoStatus: emp?.photoStatus ?? 'none',
          };
        });

      if (req.query.format === 'csv') {
        const headers = ['Date', 'Employee', 'Project', 'State', 'Exceptions', 'WorkedMinutes', 'Source', 'LockedForPayroll'];
        const lines = [
          headers.join(','),
          ...items.map((r) =>
            [
              csvEscape(r.workDateLocal),
              csvEscape(r.employeeName),
              csvEscape(r.workSiteName),
              csvEscape(r.state),
              csvEscape(r.exceptionFlags.join(';')),
              csvEscape(r.workedMinutes),
              csvEscape(r.source || 'web'),
              csvEscape(r.lockedForPayroll),
            ].join(','),
          ),
        ];
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="daily-approvals-${new Date().toISOString().slice(0, 10)}.csv"`);
        res.send(lines.join('\n'));
        return;
      }

      res.json({
        items,
        stagesRequired,
        fieldActivityApprover: company?.attendanceWorkflow?.fieldActivityApprover ?? 'ProjectManager',
      });
    }),
  );

  router.post(
    '/attendance/daily/approve-stage1',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (
        !p.permissions.includes('*') &&
        !p.permissions.includes('attendance:approve_stage1') &&
        !p.permissions.includes('attendance:review')
      ) {
        res.status(403).json({ error: 'Stage 1 Project Admin approval permission required', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const [company, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const stagesRequired = company?.attendanceWorkflow?.approvalStages ?? 2;
      const ids: string[] = Array.isArray(req.body?.ids)
        ? req.body.ids.map(String)
        : typeof req.body?.id === 'string' && req.body.id
          ? [req.body.id]
          : [];
      if (ids.length === 0) {
        res.status(400).json({ error: 'id or ids[] is required', code: 'INVALID_INPUT' });
        return;
      }

      const updated = [];
      const errors = [];
      for (const id of ids) {
        const target = Array.from(ctx.attendanceEngine.dailyApprovals.values()).find(
          (r) => r.companyId === cid && r.id === id,
        );
        if (target && allowedProjects && !allowedProjects.has(target.workSiteId)) {
          res.status(403).json({ error: 'Cannot approve records outside your assigned project(s)', code: 'PROJECT_FORBIDDEN' });
          return;
        }
        const out = ctx.attendanceEngine.approveStage1({
          companyId: cid,
          id,
          actorUserId: p.userId,
          actorName: p.fullName,
          stagesRequired,
        });
        if (out.ok) {
          updated.push(out.record);
        } else {
          errors.push({ id, code: out.code, error: out.error });
        }
      }

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.stage1_approved',
        targetType: 'daily_approval',
        targetId: ids[0],
        summary: `Stage 1 approved ${updated.length} daily record(s) (stagesRequired=${stagesRequired})`,
      });
      res.json({ updatedCount: updated.length, updated, errors });
    }),
  );

  router.post(
    '/attendance/daily/bulk-approve',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (
        !p.permissions.includes('*') &&
        !p.permissions.includes('attendance:approve_stage1') &&
        !p.permissions.includes('attendance:review')
      ) {
        res.status(403).json({ error: 'Bulk approval permission required', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const [company, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const stagesRequired = company?.attendanceWorkflow?.approvalStages ?? 2;
      const b = req.body ?? {};
      const workSiteId = typeof b.workSiteId === 'string' && b.workSiteId.trim() ? b.workSiteId.trim() : undefined;
      if (workSiteId && allowedProjects && !allowedProjects.has(workSiteId)) {
        res.status(403).json({ error: 'Cannot bulk approve outside your assigned project(s)', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const approveIds: string[] = Array.isArray(b.ids) ? b.ids.map(String) : [];
      const rejectIds: string[] = Array.isArray(b.rejectIds) ? b.rejectIds.map(String) : [];
      const rejectReason = typeof b.reason === 'string' && b.reason.trim() ? b.reason.trim() : 'Bulk rejected during daily review';

      if (b.approveClean === true) {
        const cleanRecords = ctx.attendanceEngine.listDailyApprovals({
          companyId: cid,
          allowedProjectIds: allowedProjects,
          workSiteId,
          dateFrom: typeof b.dateFrom === 'string' ? b.dateFrom : undefined,
          dateTo: typeof b.dateTo === 'string' ? b.dateTo : undefined,
        }).filter((r) => !r.hasException && !r.lockedForPayroll && (r.state === 'Pending' || r.state === 'Returned'));
        for (const r of cleanRecords) {
          if (!approveIds.includes(r.id)) approveIds.push(r.id);
        }
      }

      for (const id of [...approveIds, ...rejectIds]) {
        const target = Array.from(ctx.attendanceEngine.dailyApprovals.values()).find(
          (r) => r.companyId === cid && r.id === id,
        );
        if (target && allowedProjects && !allowedProjects.has(target.workSiteId)) {
          res.status(403).json({ error: 'Cannot modify records outside your assigned project(s)', code: 'PROJECT_FORBIDDEN' });
          return;
        }
      }

      const approved = [];
      const rejected = [];
      for (const id of approveIds) {
        const resA = ctx.attendanceEngine.approveStage1({
          companyId: cid,
          id,
          actorUserId: p.userId,
          actorName: p.fullName,
          stagesRequired,
        });
        if (resA.ok) approved.push(resA.record);
      }
      for (const id of rejectIds) {
        const resR = ctx.attendanceEngine.rejectDailyApproval({
          companyId: cid,
          id,
          actorUserId: p.userId,
          actorName: p.fullName,
          reason: rejectReason,
        });
        if (resR.ok) rejected.push(resR.record);
      }

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.bulk_reviewed',
        targetType: 'daily_approval',
        targetId: workSiteId || cid,
        summary: `Bulk review: approved ${approved.length}, rejected ${rejected.length}`,
      });

      res.json({ approvedCount: approved.length, rejectedCount: rejected.length, approved, rejected });
    }),
  );

  router.post(
    '/attendance/daily/approve-stage2',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (
        !p.permissions.includes('*') &&
        !p.permissions.includes('attendance:approve_stage2') &&
        !['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role)
      ) {
        res.status(403).json({ error: 'Stage 2 Project Manager approval permission required', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const allowedProjects = getAllowedProjectIds(p, employees);
      const b = req.body ?? {};
      const workSiteId = typeof b.workSiteId === 'string' && b.workSiteId.trim() ? b.workSiteId.trim() : undefined;
      if (workSiteId && allowedProjects && !allowedProjects.has(workSiteId)) {
        res.status(403).json({ error: 'Cannot approve period outside assigned project(s)', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      let ids: string[] = Array.isArray(b.ids) ? b.ids.map(String) : [];
      if (ids.length === 0 && (workSiteId || b.dateFrom || b.dateTo)) {
        ids = ctx.attendanceEngine
          .listDailyApprovals({
            companyId: cid,
            allowedProjectIds: allowedProjects,
            workSiteId,
            dateFrom: typeof b.dateFrom === 'string' ? b.dateFrom : undefined,
            dateTo: typeof b.dateTo === 'string' ? b.dateTo : undefined,
          })
          .filter((r) => !r.lockedForPayroll && r.state === 'Approved by Project Admin')
          .map((r) => r.id);
      }

      for (const id of ids) {
        const target = Array.from(ctx.attendanceEngine.dailyApprovals.values()).find(
          (r) => r.companyId === cid && r.id === id,
        );
        if (target && allowedProjects && !allowedProjects.has(target.workSiteId)) {
          res.status(403).json({ error: 'Cannot approve records outside assigned project(s)', code: 'PROJECT_FORBIDDEN' });
          return;
        }
      }

      const out = ctx.attendanceEngine.approveStage2({
        companyId: cid,
        ids,
        actorUserId: p.userId,
        actorName: p.fullName,
      });

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.stage2_finalized',
        targetType: 'daily_approval',
        targetId: workSiteId || cid,
        summary: `Stage 2 finalized & locked ${out.updated.length} record(s) for payroll`,
      });

      res.json({ updatedCount: out.updated.length, updated: out.updated, skipped: out.skipped });
    }),
  );

  router.post(
    '/attendance/daily/return',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (
        !p.permissions.includes('*') &&
        !p.permissions.includes('attendance:approve_stage2') &&
        !['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role)
      ) {
        res.status(403).json({ error: 'Project Manager permission required to return records', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const allowedProjects = getAllowedProjectIds(p, employees);
      const id = String(req.body?.id || '');
      const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
      if (!id || comment.length < 3) {
        res.status(400).json({ error: 'id and return comment (min 3 characters) are required', code: 'INVALID_INPUT' });
        return;
      }
      const existing = Array.from(ctx.attendanceEngine.dailyApprovals.values()).find(
        (r) => r.companyId === cid && r.id === id,
      );
      if (existing && allowedProjects && !allowedProjects.has(existing.workSiteId)) {
        res.status(403).json({ error: 'Cannot return records outside assigned project(s)', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const out = ctx.attendanceEngine.returnToProjectAdmin({
        companyId: cid,
        id,
        actorUserId: p.userId,
        actorName: p.fullName,
        comment,
      });
      if (!out.ok) {
        res.status(out.code === 'LOCKED_FOR_PAYROLL' ? 409 : 404).json({ error: out.error, code: out.code });
        return;
      }
      if (out.record.stage1By) {
        ctx.attendanceEngine.pushNotification({
          companyId: cid,
          recipientUserId: out.record.stage1By,
          title: 'Daily attendance returned by Project Manager',
          message: `${out.record.employeeName} (${out.record.workDateLocal}) was returned: ${comment}`,
          category: 'approval',
          relatedId: out.record.id,
        });
      }
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.stage2_returned',
        targetType: 'daily_approval',
        targetId: id,
        summary: `Returned ${out.record.workDateLocal} record for ${out.record.employeeName} to Project Admin`,
        reason: comment,
      });
      res.json(out.record);
    }),
  );

  router.post(
    '/attendance/daily/reject',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (
        !p.permissions.includes('*') &&
        !p.permissions.includes('attendance:approve_stage1') &&
        !p.permissions.includes('attendance:approve_stage2') &&
        !p.permissions.includes('attendance:review')
      ) {
        res.status(403).json({ error: 'Approval review permission required to reject records', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const allowedProjects = getAllowedProjectIds(p, employees);
      const id = String(req.body?.id || '');
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (!id || reason.length < 3) {
        res.status(400).json({ error: 'id and rejection reason (min 3 characters) are required', code: 'INVALID_INPUT' });
        return;
      }
      const existing = Array.from(ctx.attendanceEngine.dailyApprovals.values()).find(
        (r) => r.companyId === cid && r.id === id,
      );
      if (existing && allowedProjects && !allowedProjects.has(existing.workSiteId)) {
        res.status(403).json({ error: 'Cannot reject records outside assigned project(s)', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const out = ctx.attendanceEngine.rejectDailyApproval({
        companyId: cid,
        id,
        actorUserId: p.userId,
        actorName: p.fullName,
        reason,
      });
      if (!out.ok) {
        res.status(out.code === 'LOCKED_FOR_PAYROLL' ? 409 : 404).json({ error: out.error, code: out.code });
        return;
      }
      ctx.attendanceEngine.pushNotification({
        companyId: cid,
        recipientUserId: out.record.employeeId,
        title: 'Daily attendance rejected',
        message: `Your attendance for ${out.record.workDateLocal} was rejected: ${reason}`,
        category: 'approval',
        relatedId: out.record.id,
      });
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.daily_rejected',
        targetType: 'daily_approval',
        targetId: id,
        summary: `Rejected daily attendance for ${out.record.employeeName} (${out.record.workDateLocal})`,
        reason,
      });
      res.json(out.record);
    }),
  );

  router.post(
    '/attendance/daily/correct',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (
        !p.permissions.includes('*') &&
        !p.permissions.includes('attendance:approve_stage2') &&
        !['SuperAdmin', 'CompanyAdmin', 'HR'].includes(p.role)
      ) {
        res.status(403).json({ error: 'Reasoned correction of locked days requires Project Manager, HR, or Admin', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const allowedProjects = getAllowedProjectIds(p, employees);
      const { id, nextState, reason } = req.body ?? {};
      const validStates: DailyApprovalState[] = [
        'Pending',
        'Approved by Project Admin',
        'Approved by Project Manager',
        'Rejected',
        'Returned',
      ];
      if (typeof id !== 'string' || !id || !validStates.includes(nextState)) {
        res.status(400).json({ error: 'Valid id and nextState are required', code: 'INVALID_INPUT' });
        return;
      }
      const existing = Array.from(ctx.attendanceEngine.dailyApprovals.values()).find(
        (r) => r.companyId === cid && r.id === id,
      );
      if (existing && allowedProjects && !allowedProjects.has(existing.workSiteId)) {
        res.status(403).json({ error: 'Cannot correct records outside assigned project(s)', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const out = ctx.attendanceEngine.correctLockedApproval({
        companyId: cid,
        id,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
        nextState,
        reason: typeof reason === 'string' ? reason : '',
      });
      if (!out.ok) {
        res.status(out.code === 'REASON_REQUIRED' ? 400 : 404).json({ error: out.error, code: out.code });
        return;
      }
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.locked_day_corrected',
        targetType: 'daily_approval',
        targetId: id,
        summary: `Applied reasoned correction to locked payroll day ${out.record.workDateLocal} -> ${nextState}`,
        reason: String(reason).trim(),
      });
      res.json(out.record);
    }),
  );

  router.get(
    '/attendance/field-activities',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const allowedProjects = getAllowedProjectIds(p, employees);
      const empByUserId = new Map(employees.map((e) => [e.userId, e]));
      const statusFilter =
        typeof req.query.status === 'string' && ['Pending', 'Approved', 'Rejected'].includes(req.query.status)
          ? (req.query.status as 'Pending' | 'Approved' | 'Rejected')
          : undefined;
      const items = ctx.attendanceEngine
        .listFieldActivities({
          companyId: cid,
          allowedProjectIds: p.role === 'Employee' ? null : allowedProjects,
          employeeId: p.role === 'Employee' ? p.userId : undefined,
          status: statusFilter,
        })
        .map((fa) => {
          const emp = empByUserId.get(fa.employeeId);
          return {
            ...fa,
            processedPhotoUrl: resolveEmployeePhotoUrl(emp),
            photoStatus: emp?.photoStatus ?? 'none',
          };
        });
      res.json({ items, categories: FIELD_ACTIVITY_CATEGORIES });
    }),
  );

  router.post(
    '/attendance/field-activities/:id/review',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = ctx.getStore();
      const [company, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const configuredApprover = company?.attendanceWorkflow?.fieldActivityApprover ?? 'ProjectManager';
      const isGlobalAdmin = ['SuperAdmin', 'CompanyAdmin'].includes(p.role);
      const canApprove =
        isGlobalAdmin ||
        (configuredApprover === 'ProjectManager' && (p.role === 'ProjectManager' || p.role === 'Manager' || p.permissions.includes('attendance:approve_stage2'))) ||
        (configuredApprover === 'ProjectAdmin' && (p.role === 'ProjectAdmin' || p.permissions.includes('attendance:approve_stage1'))) ||
        (configuredApprover === 'HR' && (p.role === 'HR' || p.permissions.includes('attendance:review')));
      if (!canApprove) {
        res.status(403).json({
          error: `Only ${configuredApprover} or Admin can approve/reject field activity requests`,
          code: 'FORBIDDEN',
        });
        return;
      }

      const fa = ctx.attendanceEngine.fieldActivities.get(id);
      if (!fa || fa.companyId !== cid) {
        res.status(404).json({ error: 'Field activity request not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(fa.workSiteId)) {
        res.status(403).json({ error: 'Cannot review field activity outside assigned project(s)', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const rawDecision = String(req.body?.decision || '').trim().toLowerCase();
      const decision: 'Approved' | 'Rejected' | null =
        rawDecision === 'approved' || rawDecision === 'approve'
          ? 'Approved'
          : rawDecision === 'rejected' || rawDecision === 'reject'
            ? 'Rejected'
            : null;
      if (!decision) {
        res.status(400).json({ error: 'decision must be "Approved" or "Rejected"', code: 'INVALID_DECISION' });
        return;
      }
      const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
      const out = ctx.attendanceEngine.reviewFieldActivity({
        companyId: cid,
        id,
        decision,
        actorUserId: p.userId,
        actorName: p.fullName,
        comment,
      });
      if (!out.ok) {
        res.status(404).json({ error: out.error, code: out.code });
        return;
      }

      if (fa.attendanceRecordId) {
        const att = await store.getAttendanceById(cid, fa.attendanceRecordId);
        if (att) {
          att.fieldActivityStatus = decision === 'Approved' ? 'approved' : 'rejected';
          att.approvalStatus = decision === 'Approved' ? 'approved' : 'rejected';
          att.reviewedBy = p.userId;
          att.reviewedAtUtc = new Date().toISOString();
          await store.updateAttendance(att);
        }
      }

      const emp = employees.find((e) => e.userId === fa.employeeId);
      const schedule = resolveEmployeeSchedule({
        store: ctx.scheduling,
        companyId: cid,
        employeeId: fa.employeeId,
        dateStr: fa.workDateLocal,
        siteId: fa.workSiteId,
        companyWeekendDays: company?.weekendDays,
      });
      const summaryRes = ctx.attendanceEngine.recalculateDaily({
        companyId: cid,
        employeeId: fa.employeeId,
        workDateLocal: fa.workDateLocal,
        schedule,
        reason: `Field activity ${decision} (${fa.category})`,
      });

      const approvalRec = Array.from(ctx.attendanceEngine.dailyApprovals.values()).find(
        (r) => r.companyId === cid && r.employeeId === fa.employeeId && r.workDateLocal === fa.workDateLocal,
      );
      if (approvalRec) {
        if (decision === 'Approved') {
          approvalRec.exceptionFlags = approvalRec.exceptionFlags.filter((f) => f !== 'field_activity' && f !== 'outside_zone');
          approvalRec.hasException = approvalRec.exceptionFlags.length > 0;
        } else {
          approvalRec.state = 'Rejected';
          approvalRec.rejectedBy = p.userId;
          approvalRec.rejectedByName = p.fullName;
          approvalRec.rejectedReason = comment || 'Field activity rejected';
          approvalRec.rejectedAtUtc = new Date().toISOString();
        }
      }

      ctx.attendanceEngine.pushNotification({
        companyId: cid,
        recipientUserId: fa.employeeId,
        title: decision === 'Approved' ? 'Field activity approved (On Duty)' : 'Field activity rejected',
        message:
          decision === 'Approved'
            ? `Your ${fa.category} at "${fa.workSiteName}" (${fa.workDateLocal}) was approved as on-duty.`
            : `Your ${fa.category} at "${fa.workSiteName}" (${fa.workDateLocal}) was rejected${comment ? `: ${comment}` : '.'}`,
        category: 'field_activity',
        relatedId: fa.id,
      });
      ctx.mobile.addNotification({
        companyId: cid,
        userId: fa.employeeId,
        title: decision === 'Approved' ? 'Field activity approved' : 'Field activity rejected',
        titleAr: decision === 'Approved' ? 'تمت الموافقة على النشاط الميداني' : 'تم رفض النشاط الميداني',
        body:
          decision === 'Approved'
            ? `Approved ${fa.category} on ${fa.workDateLocal} as on-duty.`
            : `Rejected ${fa.category} on ${fa.workDateLocal}.`,
        bodyAr:
          decision === 'Approved'
            ? `تم اعتماد ${fa.category} بتاريخ ${fa.workDateLocal}.`
            : `تم رفض ${fa.category} بتاريخ ${fa.workDateLocal}.`,
        category: 'punch',
      });

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: `attendance.field_activity_${decision.toLowerCase()}`,
        targetType: 'field_activity',
        targetId: fa.id,
        summary: `${decision} field activity (${fa.category}) for ${emp?.fullName || fa.employeeName}`,
        reason: comment || undefined,
      });

      res.json({
        fieldActivity: out.record,
        summary: summaryRes.ok ? summaryRes.summary : null,
      });
    }),
  );

  router.get(
    '/notifications',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const items = ctx.attendanceEngine.listNotifications(p.activeCompanyId, p.userId);
      res.json({ items });
    }),
  );

  router.get(
    '/attendance/timeline',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const visibleSet = getVisibleTeamUserIds(p, employees);

      const requestedEmpId = typeof req.query.employeeId === 'string' && req.query.employeeId.trim() ? req.query.employeeId.trim() : undefined;
      if (requestedEmpId && visibleSet && !visibleSet.has(requestedEmpId)) {
        res.status(403).json({ error: 'Cannot view attendance outside your team', code: 'FORBIDDEN' });
        return;
      }
      const yearMonth = typeof req.query.yearMonth === 'string' && req.query.yearMonth.trim() ? req.query.yearMonth.trim() : undefined;
      const empFilter = requestedEmpId || (p.role === 'Employee' ? p.userId : undefined);

      const punches = ctx.attendanceEngine
        .listPunches(cid, empFilter)
        .filter((ev) => (!visibleSet || visibleSet.has(ev.employeeId)) && (!yearMonth || ev.workDateLocal.startsWith(yearMonth)));
      const summaries = ctx.attendanceEngine
        .listSummaries(cid, empFilter, yearMonth)
        .filter((s) => !visibleSet || visibleSet.has(s.employeeId));
      const monthLocks = Array.from(ctx.attendanceEngine.monthLocks.values()).filter((l) => l.companyId === cid);
      const leaves = ctx.attendanceEngine.leaves.filter(
        (l) => l.companyId === cid && (!visibleSet || visibleSet.has(l.employeeId)),
      );

      res.json({ punches, summaries, monthLocks, leaves });
    }),
  );

  router.post(
    '/attendance/recalculate',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:review'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const { employeeId, workDateLocal, reason } = req.body ?? {};
      if (typeof employeeId !== 'string' || !employeeId || typeof workDateLocal !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(workDateLocal)) {
        res.status(400).json({ error: 'employeeId and YYYY-MM-DD workDateLocal are required', code: 'INVALID_INPUT' });
        return;
      }
      const store = ctx.getStore();
      const company = await store.getCompanyById(cid);
      const emps = await store.listEmployees(cid, '', '');
      const emp = emps.find((e) => e.userId === employeeId);
      const schedule = resolveEmployeeSchedule({
        store: ctx.scheduling,
        companyId: cid,
        employeeId,
        dateStr: workDateLocal,
        siteId: emp?.workSiteId,
        companyWeekendDays: company?.weekendDays,
      });
      const resRecalc = ctx.attendanceEngine.recalculateDaily({
        companyId: cid,
        employeeId,
        workDateLocal,
        schedule,
        reason: typeof reason === 'string' && reason.trim() ? reason.trim() : 'Manual recalculation',
      });
      if (!resRecalc.ok) {
        res.status(409).json({ error: resRecalc.error, code: 'MONTH_LOCKED' });
        return;
      }
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.recalculated',
        targetType: 'daily_summary',
        targetId: resRecalc.summary.id,
        summary: `Recalculated ${workDateLocal} summary v${resRecalc.summary.version} (${resRecalc.summary.status})`,
      });
      res.json(resRecalc.summary);
    }),
  );

  router.get(
    '/attendance/month-locks',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:read'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const items = Array.from(ctx.attendanceEngine.monthLocks.values()).filter((l) => l.companyId === cid);
      res.json({ items });
    }),
  );

  router.post(
    '/attendance/month-locks',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:review'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const { yearMonth, locked } = req.body ?? {};
      if (typeof yearMonth !== 'string' || !/^\d{4}-\d{2}$/.test(yearMonth)) {
        res.status(400).json({ error: 'Valid YYYY-MM yearMonth is required', code: 'INVALID_MONTH' });
        return;
      }
      if (locked === false) {
        ctx.attendanceEngine.unlockMonth(cid, yearMonth);
        await ctx.getStore().appendAudit({
          companyId: cid,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'attendance.month_unlocked',
          targetType: 'payroll_month',
          targetId: yearMonth,
          summary: `Unlocked payroll month ${yearMonth}`,
        });
        res.json({ yearMonth, locked: false });
        return;
      }
      const lock = ctx.attendanceEngine.lockMonth(cid, yearMonth, p.userId);
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.month_locked',
        targetType: 'payroll_month',
        targetId: yearMonth,
        summary: `Locked payroll month ${yearMonth}`,
      });
      res.status(201).json({ ...lock, locked: true });
    }),
  );

  router.get(
    '/attendance/reminders',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const maxOpenHours = Math.max(1, Number(req.query.maxOpenHours) || 12);
      const emps = await ctx.getStore().listEmployees(cid, '', '');
      const visibleSet = getVisibleTeamUserIds(p, emps);
      const missed = ctx.attendanceEngine
        .findOpenMissedCheckouts(cid, maxOpenHours)
        .filter((ev) => !visibleSet || visibleSet.has(ev.employeeId))
        .map((ev) => {
          const emp = emps.find((e) => e.userId === ev.employeeId);
          return {
            punchId: ev.id,
            employeeId: ev.employeeId,
            employeeName: emp?.fullName || ev.employeeId,
            workDateLocal: ev.workDateLocal,
            checkInUtc: ev.serverTimeUtc,
            workSiteId: ev.workSiteId,
            message: `Missing check-out for check-in on ${ev.workDateLocal}`,
          };
        });
      res.json({ items: missed });
    }),
  );

  router.post(
    '/attendance/auto-close',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:review'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const maxOpenHours = Math.max(1, Number(req.body?.maxOpenHours) || 12);
      const missed = ctx.attendanceEngine.findOpenMissedCheckouts(cid, maxOpenHours);
      const company = await store.getCompanyById(cid);
      const emps = await store.listEmployees(cid, '', '');
      const closedSummaries = [];

      for (const checkIn of missed) {
        if (ctx.attendanceEngine.isMonthLocked(cid, checkIn.workDateLocal)) continue;
        const emp = emps.find((e) => e.userId === checkIn.employeeId);
        const schedule = resolveEmployeeSchedule({
          store: ctx.scheduling,
          companyId: cid,
          employeeId: checkIn.employeeId,
          dateStr: checkIn.workDateLocal,
          siteId: checkIn.workSiteId,
          companyWeekendDays: company?.weekendDays,
        });
        const autoOutMs = Math.min(Date.now(), Date.parse(checkIn.serverTimeUtc) + Math.max(60, schedule.expectedMinutes) * 60_000);
        const autoOutUtc = new Date(autoOutMs).toISOString();
        ctx.attendanceEngine.recordPunch({
          companyId: cid,
          employeeId: checkIn.employeeId,
          workSiteId: checkIn.workSiteId,
          workDateLocal: checkIn.workDateLocal,
          siteTimezone: checkIn.siteTimezone,
          punchType: 'check_out',
          deviceTimeUtc: autoOutUtc,
          serverTimeUtc: autoOutUtc,
          source: 'manual',
          deviceId: 'system-auto-close',
          idempotencyKey: `auto-close:${checkIn.id}`,
          remoteNote: 'System auto-close pending supervisor review',
          riskFlags: ['auto_closed'],
          needsReview: true,
          autoClosed: true,
        });
        const recalc = ctx.attendanceEngine.recalculateDaily({
          companyId: cid,
          employeeId: checkIn.employeeId,
          workDateLocal: checkIn.workDateLocal,
          schedule,
          reason: 'Auto-closed missed punch',
        });
        if (recalc.ok) {
          closedSummaries.push(recalc.summary);
        }
        ctx.monitoring.appendEvent(
          {
            companyId: cid,
            employeeId: checkIn.employeeId,
            employeeName: emp?.fullName || checkIn.employeeId,
            department: emp?.department || 'Operations',
            workSiteId: checkIn.workSiteId,
            workSiteName: checkIn.workSiteId,
            type: 'check_out',
            occurredAtUtc: autoOutUtc,
            riskFlags: ['auto_closed'],
          },
          'punch',
        );
      }

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.auto_closed',
        targetType: 'attendance_batch',
        targetId: cid,
        summary: `Auto-closed ${closedSummaries.length} open missed check-in(s) flagged for review`,
      });

      res.json({ closedCount: closedSummaries.length, summaries: closedSummaries });
    }),
  );

  router.post(
    '/attendance/leaves',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:review'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const { employeeId, startDate, endDate, type } = req.body ?? {};
      if (!employeeId || !startDate || !endDate) {
        res.status(400).json({ error: 'employeeId, startDate, and endDate are required', code: 'INVALID_LEAVE' });
        return;
      }
      const leave = {
        id: uuidv7(),
        companyId: cid,
        employeeId: String(employeeId),
        startDate: String(startDate),
        endDate: String(endDate),
        type: typeof type === 'string' && type.trim() ? type.trim() : 'Annual Leave',
      };
      ctx.attendanceEngine.leaves.push(leave);
      const company = await ctx.getStore().getCompanyById(cid);
      let d = leave.startDate;
      for (let i = 0; i < 31 && d <= leave.endDate; i++) {
        const sched = resolveEmployeeSchedule({
          store: ctx.scheduling,
          companyId: cid,
          employeeId: leave.employeeId,
          dateStr: d,
          companyWeekendDays: company?.weekendDays,
        });
        ctx.attendanceEngine.recalculateDaily({
          companyId: cid,
          employeeId: leave.employeeId,
          workDateLocal: d,
          schedule: sched,
          reason: `Leave recorded (${leave.type})`,
        });
        d = addDaysToIsoDate(d, 1);
      }
      res.status(201).json(leave);
    }),
  );

  // =========================================================================
  // TASK N2: Bulk Attendance (Calendar Meta, Scoped Paged Grid, Transactional Save)
  // =========================================================================

  router.get(
    '/attendance/bulk/calendar-meta',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance.bulk'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const [company, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.listEmployees(cid, '', ''),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const flags = defaultFeatureFlagsMap(company.featureFlags);
      if (flags.bulk_attendance === false) {
        res.status(403).json({ error: 'Bulk Attendance feature is disabled for this company', code: 'FEATURE_FLAG_DISABLED' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      const workSiteId =
        typeof req.query.workSiteId === 'string' && req.query.workSiteId.trim()
          ? req.query.workSiteId.trim()
          : undefined;
      if (workSiteId && allowedProjects && !allowedProjects.has(workSiteId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const fallbackYm = localDateInTimezone(new Date(), company.defaultTimezone || 'Asia/Riyadh').slice(0, 7);
      const yearMonth =
        typeof req.query.yearMonth === 'string' && /^\d{4}-\d{2}$/.test(req.query.yearMonth.trim())
          ? req.query.yearMonth.trim()
          : fallbackYm;

      res.json(getBulkCalendarMeta({ ctx, company, yearMonth, workSiteId }));
    }),
  );

  router.get(
    '/attendance/bulk/grid',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance.bulk'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const [company, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.listEmployees(cid, '', ''),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const flags = defaultFeatureFlagsMap(company.featureFlags);
      if (flags.bulk_attendance === false) {
        res.status(403).json({ error: 'Bulk Attendance feature is disabled for this company', code: 'FEATURE_FLAG_DISABLED' });
        return;
      }

      const allowedProjects = getAllowedProjectIds(p, employees);
      const visibleSet = getVisibleTeamUserIds(p, employees);
      const workSiteId =
        typeof req.query.workSiteId === 'string' && req.query.workSiteId.trim()
          ? req.query.workSiteId.trim()
          : undefined;
      if (workSiteId && allowedProjects && !allowedProjects.has(workSiteId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const rawDatesParam = req.query.dates;
      const parsedDates: string[] = [];
      if (Array.isArray(rawDatesParam)) {
        for (const item of rawDatesParam) {
          for (const part of String(item).split(',')) {
            const clean = part.trim();
            if (clean) parsedDates.push(clean);
          }
        }
      } else if (typeof rawDatesParam === 'string' && rawDatesParam.trim()) {
        for (const part of rawDatesParam.split(',')) {
          const clean = part.trim();
          if (clean) parsedDates.push(clean);
        }
      }

      const defaultToday = localDateInTimezone(new Date(), company.defaultTimezone || 'Asia/Riyadh');
      const uniqueDates = Array.from(new Set(parsedDates.length > 0 ? parsedDates : [defaultToday])).sort();
      if (uniqueDates.some((d) => !isValidIsoDate(d))) {
        res.status(400).json({ error: 'All selected dates must be valid YYYY-MM-DD dates', code: 'INVALID_DATES' });
        return;
      }
      if (uniqueDates.length > 31) {
        res.status(400).json({ error: 'Select up to 31 days at a time', code: 'TOO_MANY_DATES' });
        return;
      }

      const recordFilter =
        req.query.recordFilter === 'marked' ? ('marked' as const) : ('unmarked' as const);
      const department =
        typeof req.query.department === 'string' && req.query.department.trim()
          ? req.query.department.trim()
          : undefined;
      const q =
        typeof req.query.q === 'string' && req.query.q.trim()
          ? req.query.q.trim()
          : typeof req.query.search === 'string' && req.query.search.trim()
            ? req.query.search.trim()
            : undefined;
      const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
      const pageSize = Math.max(1, Math.min(500, Math.floor(Number(req.query.pageSize) || 50)));

      const grid = await buildBulkAttendanceGrid({
        ctx,
        company,
        allowedProjects,
        visibleSet,
        dates: uniqueDates,
        department,
        workSiteId,
        q,
        recordFilter,
        page,
        pageSize,
      });

      res.json(grid);
    }),
  );

  router.post(
    '/attendance/bulk/save',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance.bulk'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const [company, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.listEmployees(cid, '', ''),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const flags = defaultFeatureFlagsMap(company.featureFlags);
      if (flags.bulk_attendance === false) {
        res.status(403).json({ error: 'Bulk Attendance feature is disabled for this company', code: 'FEATURE_FLAG_DISABLED' });
        return;
      }

      const allowedProjects = getAllowedProjectIds(p, employees);
      const visibleSet = getVisibleTeamUserIds(p, employees);
      const b = (req.body ?? {}) as Record<string, unknown>;
      const bulkNote = typeof b.bulkNote === 'string' ? b.bulkNote : typeof b.note === 'string' ? b.note : '';
      const overwrite = Boolean(b.overwrite);
      const idempotencyKey = typeof b.idempotencyKey === 'string' ? b.idempotencyKey : undefined;
      const entriesRaw = Array.isArray(b.entries) ? b.entries : [];
      const entries: BulkAttendanceSaveEntryInput[] = entriesRaw
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
        .map((e) => ({
          employeeId: String(e.employeeId || ''),
          workDateLocal: String(e.workDateLocal || ''),
          status: String(e.status || '') as BulkAttendanceSaveEntryInput['status'],
          checkInLocal: typeof e.checkInLocal === 'string' ? e.checkInLocal : undefined,
          checkOutLocal: typeof e.checkOutLocal === 'string' ? e.checkOutLocal : undefined,
          note: typeof e.note === 'string' ? e.note : undefined,
        }));

      const out = await saveBulkAttendanceBatch({
        ctx,
        company,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
        allowedProjects,
        visibleSet,
        idempotencyKey,
        bulkNote,
        overwrite,
        entries,
      });

      if (!out.ok) {
        res.status(out.statusCode).json({ error: out.error, code: out.code });
        return;
      }
      ctx.reportingStore?.triggerSyncAfterBulkChange(req.principal!.activeCompanyId);
      res.status(out.statusCode).json(out.result);
    }),
  );

  // =========================================================================
  // TASK 9: Geofence Module & Pure Domain Math
  // =========================================================================

  router.get(
    '/geofence/map-config',
    authMiddleware,
    requireModule('geofence'),
    requirePermission('geofence:read'),
    asyncHandler(async (_req, res) => {
      res.json({
        provider: ctx.geofence.mapProvider,
        spoofNotice: BROWSER_LOCATION_SPOOF_NOTICE,
      });
    }),
  );

  router.get(
    '/geofence/zones',
    authMiddleware,
    requireModule('geofence'),
    requirePermission('geofence:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const workSiteId = typeof req.query.workSiteId === 'string' && req.query.workSiteId ? req.query.workSiteId : undefined;
      const employees = await ctx.getStore().listEmployees(cid, '', '');
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (workSiteId && allowedProjects && !allowedProjects.has(workSiteId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const zones = ctx.geofence
        .listZones(cid, workSiteId)
        .filter((z) => !allowedProjects || allowedProjects.has(z.workSiteId));
      res.json({
        zones,
        mapProvider: ctx.geofence.mapProvider,
        spoofNotice: BROWSER_LOCATION_SPOOF_NOTICE,
      });
    }),
  );

  router.post(
    '/geofence/zones',
    authMiddleware,
    requireModule('geofence'),
    requirePermission('geofence:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const b = req.body ?? {};
      if (typeof b.name !== 'string' || !b.name.trim() || typeof b.workSiteId !== 'string' || !b.workSiteId) {
        res.status(400).json({ error: 'Zone name and workSiteId are required', code: 'INVALID_ZONE' });
        return;
      }
      const employees = await ctx.getStore().listEmployees(cid, '', '');
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(b.workSiteId)) {
        res.status(403).json({ error: 'Cannot create geofence zone outside assigned project(s)', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const shape = b.shape === 'polygon' ? ('polygon' as const) : ('circle' as const);
      const vertices: LatLng[] = Array.isArray(b.vertices)
        ? b.vertices
            .map((v: { lat?: unknown; lng?: unknown }) => ({ lat: Number(v.lat), lng: Number(v.lng) }))
            .filter((v: LatLng) => Number.isFinite(v.lat) && Number.isFinite(v.lng))
        : [];
      if (shape === 'polygon' && vertices.length < 3) {
        res.status(400).json({ error: 'Polygon geofence zone requires at least 3 vertices', code: 'INVALID_POLYGON' });
        return;
      }
      const outsidePolicy: OutsideZonePolicy = (
        ['block', 'allow_and_flag', 'require_reason_and_approval'].includes(b.outsidePolicy)
          ? b.outsidePolicy
          : 'allow_and_flag'
      ) as OutsideZonePolicy;

      const zone = ctx.geofence.createZone({
        companyId: cid,
        workSiteId: b.workSiteId,
        name: b.name.trim(),
        shape,
        centerLat: Number(b.centerLat) || vertices[0]?.lat || 24.7136,
        centerLng: Number(b.centerLng) || vertices[0]?.lng || 46.6753,
        radiusMeters: Math.max(20, Number(b.radiusMeters) || 250),
        vertices,
        outsidePolicy,
        maxAccuracyMeters: Math.max(10, Number(b.maxAccuracyMeters) || 150),
        temporary: Boolean(b.temporary),
        expiresAtUtc: typeof b.expiresAtUtc === 'string' && b.expiresAtUtc ? b.expiresAtUtc : undefined,
        assignedEmployeeIds: Array.isArray(b.assignedEmployeeIds) ? b.assignedEmployeeIds.map(String) : [],
        assignedDepartments: Array.isArray(b.assignedDepartments) ? b.assignedDepartments.map(String) : [],
        assignedShiftIds: Array.isArray(b.assignedShiftIds) ? b.assignedShiftIds.map(String) : [],
        active: true,
      });

      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'geofence.zone_created',
        targetType: 'geofence_zone',
        targetId: zone.id,
        summary: `Created ${zone.shape} geofence "${zone.name}" (${zone.outsidePolicy})`,
      });
      res.status(201).json(zone);
    }),
  );

  const handleUpdateZone: express.RequestHandler = asyncHandler(async (req: RequestWithAuth, res) => {
    const p = req.principal!;
    const cid = p.activeCompanyId;
    const id = String(req.params.id || '');
    const b = req.body ?? {};
    const existing = ctx.geofence.listZones(cid).find((z) => z.id === id);
    if (!existing) {
      res.status(404).json({ error: 'Geofence zone not found', code: 'NOT_FOUND' });
      return;
    }
    const employees = await ctx.getStore().listEmployees(cid, '', '');
    const allowedProjects = getAllowedProjectIds(p, employees);
    if (allowedProjects && !allowedProjects.has(existing.workSiteId)) {
      res.status(403).json({ error: 'Cannot edit geofence zone outside assigned project(s)', code: 'PROJECT_FORBIDDEN' });
      return;
    }

    const nextShape = b.shape === 'polygon' ? ('polygon' as const) : b.shape === 'circle' ? ('circle' as const) : existing.shape;
    const nextVertices: LatLng[] = Array.isArray(b.vertices)
      ? b.vertices
          .map((v: { lat?: unknown; lng?: unknown }) => ({ lat: Number(v.lat), lng: Number(v.lng) }))
          .filter((v: LatLng) => Number.isFinite(v.lat) && Number.isFinite(v.lng))
      : existing.vertices;

    if (nextShape === 'polygon' && nextVertices.length < 3) {
      res.status(400).json({ error: 'Polygon geofence zone requires at least 3 vertices', code: 'INVALID_POLYGON' });
      return;
    }

    const nextName = typeof b.name === 'string' ? b.name.trim() : existing.name;
    if (!nextName) {
      res.status(400).json({ error: 'Zone name cannot be empty', code: 'INVALID_ZONE' });
      return;
    }

    const nextPolicy: OutsideZonePolicy = (
      ['block', 'allow_and_flag', 'require_reason_and_approval'].includes(b.outsidePolicy)
        ? b.outsidePolicy
        : existing.outsidePolicy
    ) as OutsideZonePolicy;

    const updated = ctx.geofence.updateZone(cid, id, {
      workSiteId: typeof b.workSiteId === 'string' && b.workSiteId ? b.workSiteId : existing.workSiteId,
      name: nextName,
      shape: nextShape,
      centerLat:
        typeof b.centerLat === 'number' && Number.isFinite(b.centerLat)
          ? b.centerLat
          : nextVertices[0]?.lat ?? existing.centerLat,
      centerLng:
        typeof b.centerLng === 'number' && Number.isFinite(b.centerLng)
          ? b.centerLng
          : nextVertices[0]?.lng ?? existing.centerLng,
      radiusMeters:
        typeof b.radiusMeters === 'number' && Number.isFinite(b.radiusMeters)
          ? Math.max(20, b.radiusMeters)
          : existing.radiusMeters,
      vertices: nextVertices,
      outsidePolicy: nextPolicy,
      maxAccuracyMeters:
        typeof b.maxAccuracyMeters === 'number' && Number.isFinite(b.maxAccuracyMeters)
          ? Math.max(10, b.maxAccuracyMeters)
          : existing.maxAccuracyMeters,
      temporary: typeof b.temporary === 'boolean' ? b.temporary : existing.temporary,
      expiresAtUtc:
        b.temporary === false
          ? undefined
          : typeof b.expiresAtUtc === 'string' && b.expiresAtUtc
            ? b.expiresAtUtc
            : existing.expiresAtUtc,
      assignedEmployeeIds: Array.isArray(b.assignedEmployeeIds)
        ? b.assignedEmployeeIds.map(String)
        : existing.assignedEmployeeIds,
      assignedDepartments: Array.isArray(b.assignedDepartments)
        ? b.assignedDepartments.map(String)
        : existing.assignedDepartments,
      assignedShiftIds: Array.isArray(b.assignedShiftIds)
        ? b.assignedShiftIds.map(String)
        : existing.assignedShiftIds,
      active: typeof b.active === 'boolean' ? b.active : existing.active,
    });

    if (!updated) {
      res.status(404).json({ error: 'Geofence zone not found', code: 'NOT_FOUND' });
      return;
    }

    await ctx.getStore().appendAudit({
      companyId: cid,
      actorUserId: p.userId,
      actorRole: p.role,
      action: 'geofence.zone_updated',
      targetType: 'geofence_zone',
      targetId: updated.id,
      summary: `Updated ${updated.shape} geofence "${updated.name}" (${updated.outsidePolicy})`,
    });
    res.json(updated);
  });

  router.patch(
    '/geofence/zones/:id',
    authMiddleware,
    requireModule('geofence'),
    requirePermission('geofence:write'),
    handleUpdateZone,
  );

  router.put(
    '/geofence/zones/:id',
    authMiddleware,
    requireModule('geofence'),
    requirePermission('geofence:write'),
    handleUpdateZone,
  );

  router.get(
    '/geofence/geocode',
    authMiddleware,
    requireModule('geofence'),
    requirePermission('geofence:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const actorKey = `${p.activeCompanyId}:${p.userId}:${req.ip || 'unknown'}`;
      const limit = ctx.geocodeLimiter.allow(actorKey);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSec));
        res.status(429).json({
          error: `Too many map searches. Try again in ${limit.retryAfterSec}s.`,
          code: 'RATE_LIMITED',
        });
        return;
      }

      const q = typeof req.query.q === 'string' ? req.query.q : '';
      try {
        const result = await ctx.geocoder.geocode(q);
        res.json(result);
      } catch (err) {
        if (err instanceof GeocoderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(502).json({ error: 'Geocoding service failed', code: 'GEOCODER_ERROR' });
      }
    }),
  );

  router.delete(
    '/geofence/zones/:id',
    authMiddleware,
    requireModule('geofence'),
    requirePermission('geofence:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const existing = ctx.geofence.listZones(cid).find((z) => z.id === id);
      if (existing) {
        const employees = await ctx.getStore().listEmployees(cid, '', '');
        const allowedProjects = getAllowedProjectIds(p, employees);
        if (allowedProjects && !allowedProjects.has(existing.workSiteId)) {
          res.status(403).json({ error: 'Cannot delete geofence zone outside assigned project(s)', code: 'PROJECT_FORBIDDEN' });
          return;
        }
      }
      const ok = ctx.geofence.deleteZone(cid, id);
      if (!ok) {
        res.status(404).json({ error: 'Geofence zone not found', code: 'NOT_FOUND' });
        return;
      }
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'geofence.zone_deleted',
        targetType: 'geofence_zone',
        targetId: id,
        summary: 'Removed geofence zone',
      });
      res.status(204).end();
    }),
  );

  router.post(
    '/geofence/evaluate',
    authMiddleware,
    requireModule('geofence'),
    requirePermission('geofence:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const { workSiteId, latitude, longitude, accuracyMeters } = req.body ?? {};
      const employees = await ctx.getStore().listEmployees(cid, '', '');
      const emp = employees.find((e) => e.userId === p.userId);
      const siteId = typeof workSiteId === 'string' && workSiteId ? workSiteId : emp?.workSiteId || '';
      let zones = ctx.geofence.getApplicableZones({
        companyId: cid,
        workSiteId: siteId,
        employeeId: p.userId,
        department: emp?.department,
        shiftId: emp?.shiftId,
      });
      if (zones.length === 0 && siteId) {
        const site = await ctx.getStore().getWorkSiteById(cid, siteId);
        if (site) {
          zones = [
            {
              id: `site:${site.id}`,
              companyId: cid,
              workSiteId: site.id,
              name: site.name,
              shape: 'circle',
              centerLat: site.latitude,
              centerLng: site.longitude,
              radiusMeters: Math.max(20, site.radiusMeters || 250),
              vertices: [],
              outsidePolicy: site.verificationMode === 'remote_reason' ? 'require_reason_and_approval' : 'allow_and_flag',
              maxAccuracyMeters: 150,
              temporary: false,
              assignedEmployeeIds: [],
              assignedDepartments: [],
              assignedShiftIds: [],
              active: true,
              createdAtUtc: site.createdAtUtc,
            },
          ];
        }
      }
      const point = typeof latitude === 'number' && typeof longitude === 'number' ? { lat: latitude, lng: longitude } : null;
      const decision = evaluateGeofenceCheck({
        zones,
        point,
        accuracyMeters: typeof accuracyMeters === 'number' ? accuracyMeters : undefined,
      });
      res.json({ decision, zones, spoofNotice: BROWSER_LOCATION_SPOOF_NOTICE });
    }),
  );

  // =========================================================================
  // TASK 10: Live Attendance Monitoring, SSE Stream, Heartbeat & Roll-Call
  // =========================================================================

  router.get(
    '/monitoring/dashboard',
    authMiddleware,
    requireModule('monitoring'),
    requirePermission('monitoring:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const [employees, sites, company, attendanceRows] = await Promise.all([
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
        store.getCompanyById(cid),
        store.listAttendance(cid),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const visibleSites = allowedProjects ? sites.filter((s) => allowedProjects.has(s.id)) : sites;
      const siteMap = new Map(visibleSites.map((s) => [s.id, s]));
      const visibleSet = getVisibleTeamUserIds(p, employees);
      const workSiteFilter = typeof req.query.workSiteId === 'string' && req.query.workSiteId ? req.query.workSiteId : undefined;
      if (workSiteFilter && allowedProjects && !allowedProjects.has(workSiteFilter)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const expectedEmployees: ExpectedEmployeeMeta[] = employees
        .filter((e) => e.active && (!visibleSet || visibleSet.has(e.userId)) && (!allowedProjects || allowedProjects.has(e.workSiteId)))
        .map((e) => ({
          employeeId: e.userId,
          employeeName: e.fullName,
          department: e.department,
          workSiteId: e.workSiteId,
          workSiteName: siteMap.get(e.workSiteId)?.name || 'Unassigned Site',
          shiftId: e.shiftId,
          managerId: e.managerId,
          consentAccepted: Boolean(e.consentRecordedAtUtc),
        }));

      const scopedEvents = ctx.monitoring.events.filter(
        (ev) => !allowedProjects || allowedProjects.has(ev.workSiteId),
      );
      const shiftLifecycleByEmp = new Set(
        scopedEvents
          .filter((ev) => ev.type === 'check_in' || ev.type === 'check_out')
          .map((ev) => ev.employeeId),
      );
      const empByUserId = new Map(employees.map((e) => [e.userId, e]));
      const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;
      for (const att of attendanceRows) {
        if (att.checkOutUtc) continue;
        if (allowedProjects && !allowedProjects.has(att.workSiteId)) continue;
        if (Date.parse(att.checkInUtc) < cutoff24h) continue;
        if (!shiftLifecycleByEmp.has(att.employeeId)) {
          const metaEmp = empByUserId.get(att.employeeId);
          scopedEvents.push({
            id: `att-${att.id}`,
            companyId: cid,
            employeeId: att.employeeId,
            employeeName: att.employeeName,
            department: metaEmp?.department || '',
            workSiteId: att.workSiteId,
            workSiteName: att.workSiteName || siteMap.get(att.workSiteId)?.name || 'Site',
            shiftId: metaEmp?.shiftId,
            type: 'check_in',
            occurredAtUtc: att.checkInUtc,
            insideZone: true,
            riskFlags: [],
          });
          shiftLifecycleByEmp.add(att.employeeId);
        }
      }

      const snapshot = rebuildSnapshotFromEvents({
        companyId: cid,
        expectedEmployees,
        events: scopedEvents,
        staleThresholdMinutes: Number(req.query.staleMinutes) || 15,
        filters: {
          workSiteId: workSiteFilter,
          department: typeof req.query.department === 'string' && req.query.department ? req.query.department : undefined,
          shiftId: typeof req.query.shiftId === 'string' && req.query.shiftId ? req.query.shiftId : undefined,
        },
      });

      const nowMs = Date.now();
      const staleMin = snapshot.staleThresholdMinutes;
      for (const snapEmp of snapshot.employees) {
        let trail = await ctx.cache.getLocationTrail(cid, snapEmp.employeeId);
        if (trail.length === 0) {
          const dbPings = await store.listLocationPings(cid, {
            employeeId: snapEmp.employeeId,
            limit: 3,
          });
          if (dbPings.length > 0) {
            trail = [...dbPings]
              .reverse()
              .map((lp) => ({
                latitude: lp.latitude,
                longitude: lp.longitude,
                ...(typeof lp.accuracyMeters === 'number' ? { accuracyMeters: lp.accuracyMeters } : {}),
                ...(typeof lp.insideZone === 'boolean' ? { insideZone: lp.insideZone } : {}),
                recordedAtUtc: lp.capturedAtUtc,
              }));
          }
        }
        if (trail.length > 0) {
          snapEmp.trail = trail;
          const latest = trail[trail.length - 1];
          if (!snapEmp.lastSignalUtc || latest.recordedAtUtc > snapEmp.lastSignalUtc) {
            snapEmp.lastSignalUtc = latest.recordedAtUtc;
            snapEmp.latitude = latest.latitude;
            snapEmp.longitude = latest.longitude;
            snapEmp.accuracyMeters = latest.accuracyMeters;
            if (typeof latest.insideZone === 'boolean') {
              snapEmp.outsideZone = !latest.insideZone;
            }
          }
        }
        if ((snapEmp.state === 'checked_in' || snapEmp.state === 'outside_zone' || snapEmp.state === 'on_break') && snapEmp.lastSignalUtc) {
          const ageMin = (nowMs - Date.parse(snapEmp.lastSignalUtc)) / 60000;
          snapEmp.signalStatus = ageMin <= Math.min(5, staleMin) ? 'live' : 'stale';
        } else {
          snapEmp.signalStatus = 'no_signal';
        }
      }

      res.json({
        snapshot,
        mapProvider: ctx.geofence.mapProvider,
        workSites: visibleSites,
        zones: ctx.geofence.listZones(cid),
        locationTrackingEnabled: company?.locationTrackingEnabled !== false,
        locationRetentionDays: company?.locationRetentionDays ?? 30,
      });
    }),
  );

  router.get(
    '/monitoring/stream',
    authMiddleware,
    requireModule('monitoring'),
    requirePermission('monitoring:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const [employees, sites] = await Promise.all([
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const visibleSites = allowedProjects ? sites.filter((s) => allowedProjects.has(s.id)) : sites;
      const siteMap = new Map(visibleSites.map((s) => [s.id, s]));
      const visibleSet = getVisibleTeamUserIds(p, employees);

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const expectedEmployees: ExpectedEmployeeMeta[] = employees
        .filter((e) => e.active && (!visibleSet || visibleSet.has(e.userId)) && (!allowedProjects || allowedProjects.has(e.workSiteId)))
        .map((e) => ({
          employeeId: e.userId,
          employeeName: e.fullName,
          department: e.department,
          workSiteId: e.workSiteId,
          workSiteName: siteMap.get(e.workSiteId)?.name || 'Unassigned Site',
          shiftId: e.shiftId,
          managerId: e.managerId,
          consentAccepted: Boolean(e.consentRecordedAtUtc),
        }));

      const initial = rebuildSnapshotFromEvents({
        companyId: cid,
        expectedEmployees,
        events: ctx.monitoring.events.filter((ev) => !allowedProjects || allowedProjects.has(ev.workSiteId)),
      });
      res.write(`event: snapshot\ndata: ${JSON.stringify(initial)}\n\n`);

      const unsub = ctx.monitoring.publisher.subscribe(cid, (msg) => {
        const ev = msg.payload as { employeeId?: string; workSiteId?: string };
        if (visibleSet && ev?.employeeId && !visibleSet.has(ev.employeeId)) return;
        if (allowedProjects && ev?.workSiteId && !allowedProjects.has(ev.workSiteId)) return;
        res.write(`event: ${msg.event}\ndata: ${JSON.stringify(msg)}\n\n`);
      });

      const timer = setInterval(() => {
        res.write(': keepalive\n\n');
      }, 20000);

      req.on('close', () => {
        clearInterval(timer);
        unsub();
      });
    }),
  );

  router.post(
    '/monitoring/heartbeat',
    authMiddleware,
    requireModule('monitoring'),
    requirePermission('monitoring:heartbeat'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.userId === p.userId);
      if (!emp || !emp.consentRecordedAtUtc) {
        res.status(403).json({
          error: 'Location consent has not been recorded; heartbeat ignored and nothing stored',
          code: 'CONSENT_REQUIRED',
        });
        return;
      }

      // Strictly accept location heartbeats ONLY between check-in and check-out
      const openAttendance = await store.findOpenAttendance(cid, p.userId);
      const lastPunch = ctx.attendanceEngine.getLastPunchForEmployee(cid, p.userId);
      const hasActiveShift =
        Boolean(openAttendance) ||
        Boolean(lastPunch && ['check_in', 'break_start', 'break_end'].includes(lastPunch.punchType));

      if (!hasActiveShift) {
        res.status(409).json({
          error: 'Location heartbeats are only accepted while checked in on shift; off-shift location was not stored',
          code: 'NOT_ON_SHIFT',
        });
        return;
      }

      const pingsRaw = Array.isArray(req.body?.pings) ? req.body.pings : [req.body ?? {}];
      if (pingsRaw.length === 0) {
        res.status(400).json({ error: 'At least one location ping is required', code: 'EMPTY_PINGS' });
        return;
      }

      const siteId = openAttendance?.workSiteId || emp.workSiteId;
      const site = await store.getWorkSiteById(cid, siteId);
      const zones = ctx.geofence.getApplicableZones({
        companyId: cid,
        workSiteId: siteId,
        employeeId: p.userId,
        department: emp.department,
        shiftId: emp.shiftId,
      });

      const accepted = [];
      for (const ping of pingsRaw) {
        if (typeof ping.latitude !== 'number' || typeof ping.longitude !== 'number') continue;
        const occurredAtUtc = typeof ping.capturedAtUtc === 'string' && ping.capturedAtUtc ? ping.capturedAtUtc : new Date().toISOString();
        const geo = evaluateGeofenceCheck({
          zones,
          point: { lat: ping.latitude, lng: ping.longitude },
          accuracyMeters: typeof ping.accuracyMeters === 'number' ? ping.accuracyMeters : undefined,
          isMockedSignal: Boolean(ping.isMockedLocation),
        });
        const ev = ctx.monitoring.appendEvent(
          {
            companyId: cid,
            employeeId: p.userId,
            employeeName: emp.fullName,
            department: emp.department,
            workSiteId: siteId,
            workSiteName: site?.name || openAttendance?.workSiteName || 'Site',
            shiftId: emp.shiftId,
            type: 'heartbeat',
            occurredAtUtc,
            latitude: ping.latitude,
            longitude: ping.longitude,
            accuracyMeters: typeof ping.accuracyMeters === 'number' ? ping.accuracyMeters : undefined,
            insideZone: geo.inside,
            riskFlags: geo.riskFlags,
          },
          'heartbeat',
        );
        accepted.push(ev);
      }

      res.status(202).json({ acceptedCount: accepted.length, events: accepted });
    }),
  );

  router.get(
    '/monitoring/roll-call',
    authMiddleware,
    requireModule('monitoring'),
    requirePermission('monitoring:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const [employees, sites] = await Promise.all([
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const workSiteFilter = typeof req.query.workSiteId === 'string' && req.query.workSiteId ? req.query.workSiteId : undefined;
      if (workSiteFilter && allowedProjects && !allowedProjects.has(workSiteFilter)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const visibleSet = getVisibleTeamUserIds(p, employees);

      const expectedEmployees: ExpectedEmployeeMeta[] = employees
        .filter((e) => e.active && (!visibleSet || visibleSet.has(e.userId)) && (!allowedProjects || allowedProjects.has(e.workSiteId)))
        .map((e) => ({
          employeeId: e.userId,
          employeeName: e.fullName,
          department: e.department,
          workSiteId: e.workSiteId,
          workSiteName: siteMap.get(e.workSiteId)?.name || 'No project',
          shiftId: e.shiftId,
          managerId: e.managerId,
          consentAccepted: Boolean(e.consentRecordedAtUtc),
        }));

      const snapshot = rebuildSnapshotFromEvents({
        companyId: cid,
        expectedEmployees,
        events: ctx.monitoring.events.filter((ev) => !allowedProjects || allowedProjects.has(ev.workSiteId)),
        filters: {
          workSiteId: workSiteFilter,
          department: typeof req.query.department === 'string' && req.query.department ? req.query.department : undefined,
        },
      });

      if (req.query.format === 'csv') {
        const headers = ['EmployeeID', 'Name', 'Department', 'Site', 'State', 'OutsideZone', 'Late', 'Stale', 'CheckInUTC', 'LastSignalUTC', 'RiskFlags'];
        const lines = [
          headers.join(','),
          ...snapshot.employees.map((row) =>
            [
              csvEscape(row.employeeId),
              csvEscape(row.employeeName),
              csvEscape(row.department),
              csvEscape(row.workSiteName),
              csvEscape(row.state),
              csvEscape(row.outsideZone),
              csvEscape(row.isLate),
              csvEscape(row.stale),
              csvEscape(row.checkInUtc),
              csvEscape(row.lastSignalUtc),
              csvEscape(row.riskFlags.join(';')),
            ].join(','),
          ),
        ];
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="emergency-roll-call-${new Date().toISOString().slice(0, 10)}.csv"`);
        res.send(lines.join('\n'));
        return;
      }

      res.json({
        generatedAtUtc: snapshot.generatedAtUtc,
        counts: snapshot.counts,
        onSitePresent: snapshot.employees.filter((e) => e.state === 'checked_in' || e.state === 'on_break' || e.state === 'outside_zone'),
        unaccountedAbsent: snapshot.employees.filter((e) => e.state === 'absent'),
        all: snapshot.employees,
      });
    }),
  );

  router.post(
    '/monitoring/purge-locations',
    authMiddleware,
    requireModule('monitoring'),
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const company = await ctx.getStore().getCompanyById(cid);
      const retentionDays = Number(req.body?.retentionDays) || company?.locationRetentionDays || 30;
      const cutoffIso = new Date(Date.now() - Math.max(1, retentionDays) * 86400_000).toISOString();
      const memPurged = ctx.monitoring.purgeExpiredLocations(cid, retentionDays);
      const dbPurged = await ctx.getStore().purgeLocationPingsBefore(cid, cutoffIso);
      const purgedCount = memPurged + dbPurged;
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'monitoring.locations_purged',
        targetType: 'company',
        targetId: cid,
        summary: `Purged ${purgedCount} expired location coordinate record(s) older than ${retentionDays} days`,
      });
      res.json({ purgedCount, memPurged, dbPurged, retentionDays });
    }),
  );

  router.use(
    createAttendanceAppealsRouter({
      ctx,
      authMiddleware,
      requireModule,
      requirePermission,
      asyncHandler,
    }),
  );

  router.use(
    createMySpaceRouter({
      ctx,
      authMiddleware,
      requireModule,
      asyncHandler,
    }),
  );

  router.use(
    createAttendanceReportRouter({
      ctx,
      authMiddleware,
      requireModule,
      requirePermission,
      asyncHandler,
    }),
  );

  // Silence unused evaluateDailyAttendance warning if needed by exports
  void evaluateDailyAttendance;
  void getLocalMinutesOfDay;

  return router;
}
