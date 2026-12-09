import express from 'express';
import { uuidv7 } from '../crypto.ts';
import type { AppContext } from '../app-context.ts';
import { VaultProviderError } from '../modules/document-vault.ts';
import {
  StandardPunchSource,
  type PunchType,
} from '../modules/attendance_engine.ts';
import {
  parseFlexibleTimeToHHMM,
} from '../modules/attendance-policies.ts';
import {
  addDaysIso,
  isValidIsoDate,
  localDateInTimezone,
  zonedLocalDateTimeToUtcIso,
} from '../modules/bulk_attendance.ts';
import { getAllowedProjectIds, getVisibleTeamUserIds } from '../modules/identity.ts';
import { resolveEmployeeSchedule } from '../modules/scheduling.ts';
import type {
  AttendanceAppealReasonCode,
  AttendanceAppealRecord,
  AttendanceAppealStatus,
  AttendanceRecord,
  DataStore,
  EmployeeRecord,
  Role,
} from '../store.ts';
import type { RequestPrincipal, RequestWithAuth } from './modules-router.ts';

const VALID_REASON_CODES = new Set<AttendanceAppealReasonCode>([
  'forgot_punch',
  'gps_signal_issue',
  'device_issue',
  'field_visit',
  'shift_exception',
  'other',
]);

const APPEAL_APPROVER_ROLES = new Set<Role>([
  'SuperAdmin',
  'CompanyAdmin',
  'ProjectAdmin',
  'ProjectManager',
  'HR',
  'Manager',
]);

export function canReviewAttendanceAppeals(p: RequestPrincipal): boolean {
  if (p.permissions.includes('*')) return true;
  if (
    p.permissions.includes('attendance:review') ||
    p.permissions.includes('attendance:approve_stage1') ||
    p.permissions.includes('attendance:approve_stage2')
  ) {
    return true;
  }
  return APPEAL_APPROVER_ROLES.has(p.role);
}

export async function createAttendanceAppealSubmission(params: {
  ctx: AppContext;
  store: DataStore;
  principal: RequestPrincipal;
  body: Record<string, unknown>;
  sourceChannel: 'web' | 'mobile';
}): Promise<{ ok: true; appeal: AttendanceAppealRecord } | { ok: false; status: number; code: string; error: string }> {
  const { ctx, store, principal: p, body: b, sourceChannel } = params;
  const cid = p.activeCompanyId;
  const [company, employees, sites] = await Promise.all([
    store.getCompanyById(cid),
    store.listEmployees(cid, '', ''),
    store.listWorkSites(cid),
  ]);
  if (!company) {
    return { ok: false, status: 404, code: 'COMPANY_NOT_FOUND', error: 'Company not found' };
  }

  const emp: EmployeeRecord | undefined = employees.find((e) => e.userId === p.userId);
  const requestedSiteId = typeof b.workSiteId === 'string' && b.workSiteId.trim() ? b.workSiteId.trim() : emp?.workSiteId || '';
  const site =
    (requestedSiteId ? sites.find((s) => s.id === requestedSiteId) : undefined) ??
    sites.find((s) => s.active) ??
    sites[0] ??
    null;
  if (!site) {
    return { ok: false, status: 400, code: 'WORKSITE_NOT_FOUND', error: 'Assigned work site is required to submit an appeal' };
  }

  const allowedProjects = getAllowedProjectIds(p, employees);
  if (allowedProjects && !allowedProjects.has(site.id) && emp?.workSiteId !== site.id) {
    return { ok: false, status: 403, code: 'PROJECT_FORBIDDEN', error: 'Access denied for unassigned project' };
  }

  const workDateLocal = typeof b.workDateLocal === 'string' ? b.workDateLocal.trim() : '';
  if (!isValidIsoDate(workDateLocal)) {
    return { ok: false, status: 400, code: 'INVALID_DATE', error: 'workDateLocal must be a valid YYYY-MM-DD date' };
  }

  const tz = site.timezone || company.defaultTimezone || 'Asia/Riyadh';
  const todayLocal = localDateInTimezone(new Date(), tz);
  if (workDateLocal >= todayLocal) {
    return {
      ok: false,
      status: 400,
      code: 'APPEAL_FUTURE_OR_TODAY_FORBIDDEN',
      error: 'Attendance appeals can only be submitted for past dates',
    };
  }

  const maxDaysBack =
    typeof company.appealMaxDaysBack === 'number' && company.appealMaxDaysBack >= 1
      ? Math.min(90, Math.round(company.appealMaxDaysBack))
      : 7;
  const earliestAllowedDate = addDaysIso(todayLocal, -maxDaysBack);
  if (workDateLocal < earliestAllowedDate) {
    return {
      ok: false,
      status: 400,
      code: 'APPEAL_WINDOW_EXPIRED',
      error: `Appeals can only be submitted within the last ${maxDaysBack} days (earliest allowed: ${earliestAllowedDate})`,
    };
  }

  if (ctx.attendanceEngine.isMonthLocked(cid, workDateLocal)) {
    return {
      ok: false,
      status: 409,
      code: 'MONTH_LOCKED',
      error: `Payroll month ${workDateLocal.slice(0, 7)} is locked; attendance appeals cannot be submitted`,
    };
  }

  const checkInHHMM = parseFlexibleTimeToHHMM(b.claimedCheckInLocal ?? b.checkInLocal);
  const checkOutHHMM = parseFlexibleTimeToHHMM(b.claimedCheckOutLocal ?? b.checkOutLocal);
  if (!checkInHHMM || !checkOutHHMM) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_APPEAL_TIME',
      error: 'Valid claimed Check-In and Check-Out times are required (HH:MM or hh:mm AM/PM)',
    };
  }

  const [inH, inM] = checkInHHMM.split(':').map(Number);
  const [outH, outM] = checkOutHHMM.split(':').map(Number);
  const inMin = inH * 60 + inM;
  const outMin = outH * 60 + outM;
  const crossMidnight = Boolean(b.crossMidnight) && outMin <= inMin;
  if (!crossMidnight && outMin <= inMin) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_TIME_RANGE',
      error: 'Claimed Check-Out time must be after Check-In time',
    };
  }
  const checkOutDate = crossMidnight ? addDaysIso(workDateLocal, 1) : workDateLocal;
  const claimedCheckInUtc = zonedLocalDateTimeToUtcIso(workDateLocal, checkInHHMM, tz);
  const claimedCheckOutUtc = zonedLocalDateTimeToUtcIso(checkOutDate, checkOutHHMM, tz);
  const workedMinutes = Math.max(1, Math.round((Date.parse(claimedCheckOutUtc) - Date.parse(claimedCheckInUtc)) / 60000));

  const reasonCodeRaw = typeof b.reasonCode === 'string' ? b.reasonCode.trim() : 'other';
  if (!VALID_REASON_CODES.has(reasonCodeRaw as AttendanceAppealReasonCode)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_REASON_CODE',
      error: 'Reason must be a valid attendance appeal reason code',
    };
  }
  const reasonCode = reasonCodeRaw as AttendanceAppealReasonCode;
  const reasonNote = typeof b.reasonNote === 'string' ? b.reasonNote.trim() : '';
  if (reasonCode === 'other' && reasonNote.length < 3) {
    return {
      ok: false,
      status: 400,
      code: 'REASON_NOTE_REQUIRED',
      error: 'Please enter a brief explanation when selecting "Other"',
    };
  }

  const existingAppeals = await store.listAttendanceAppeals(cid, { employeeId: emp?.id || p.userId });
  const existingByUser = existingAppeals.length > 0
    ? existingAppeals
    : (await store.listAttendanceAppeals(cid)).filter((a) => a.employeeUserId === p.userId);
  const conflicting = existingByUser.find(
    (a) => a.workDateLocal === workDateLocal && (a.status === 'pending' || a.status === 'pending_stage2' || a.status === 'approved'),
  );
  if (conflicting) {
    return {
      ok: false,
      status: 409,
      code: 'APPEAL_DUPLICATE',
      error: `An attendance appeal for ${workDateLocal} already exists (${conflicting.status})`,
    };
  }

  let proofDocumentId: string | undefined;
  let proofFileName: string | undefined;
  const rawProofB64 = typeof b.proofDataBase64 === 'string' ? b.proofDataBase64.trim() : '';
  if (rawProofB64) {
    let base64Str = rawProofB64;
    let mimeType = typeof b.proofMimeType === 'string' ? b.proofMimeType.trim().toLowerCase() : 'application/pdf';
    const dataUrlMatch = /^data:([^;]+);base64,(.+)$/i.exec(rawProofB64);
    if (dataUrlMatch) {
      mimeType = dataUrlMatch[1].toLowerCase();
      base64Str = dataUrlMatch[2];
    }
    if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'].includes(mimeType)) {
      return {
        ok: false,
        status: 415,
        code: 'UNSUPPORTED_PROOF_TYPE',
        error: 'Supporting proof must be a PDF, JPEG, PNG, or WEBP file',
      };
    }
    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
    const buf = Buffer.from(base64Str, 'base64');
    if (buf.length === 0 || buf.length > 2 * 1024 * 1024) {
      return {
        ok: false,
        status: 413,
        code: 'PROOF_TOO_LARGE',
        error: 'Supporting proof size must not exceed 2 MB',
      };
    }
    const cleanFileName =
      typeof b.proofFileName === 'string' && b.proofFileName.trim()
        ? b.proofFileName.trim()
        : `appeal-${workDateLocal}.${mimeType === 'application/pdf' ? 'pdf' : 'jpg'}`;
    try {
      const stored = await ctx.documentVault.storeUploadedDocument({
        company,
        employeeId: p.userId,
        docType: 'appeal_proof',
        originalName: cleanFileName,
        mimeType,
        buffer: buf,
        uploaderUserId: p.userId,
      });
      proofDocumentId = stored.id;
      proofFileName = stored.originalName;
    } catch (err) {
      if (err instanceof VaultProviderError) {
        return { ok: false, status: err.statusCode, code: err.code, error: err.message };
      }
      return {
        ok: false,
        status: 502,
        code: 'VAULT_UPLOAD_FAILED',
        error: err instanceof Error ? err.message : 'Failed to store supporting document',
      };
    }
  }

  const nowIso = new Date().toISOString();
  const appeal: AttendanceAppealRecord = {
    id: uuidv7(),
    companyId: cid,
    employeeId: emp?.id || p.userId,
    employeeUserId: p.userId,
    employeeName: emp?.fullName || p.fullName,
    employeeCode: emp?.employeeCode,
    workSiteId: site.id,
    workSiteName: site.name,
    siteTimezone: tz,
    workDateLocal,
    claimedCheckInLocal: checkInHHMM,
    claimedCheckOutLocal: checkOutHHMM,
    claimedCheckInUtc,
    claimedCheckOutUtc,
    workedMinutes,
    reasonCode,
    reasonNote,
    ...(proofDocumentId ? { proofDocumentId, proofFileName } : {}),
    status: 'pending',
    createdAtUtc: nowIso,
    updatedAtUtc: nowIso,
  };

  await store.upsertAttendanceAppeal(appeal);

  const approvers = employees.filter((candidate) => {
    if (candidate.userId === p.userId) return false;
    if (candidate.role === 'CompanyAdmin' || candidate.role === 'HR') return true;
    if (candidate.role === 'ProjectManager' || candidate.role === 'ProjectAdmin') {
      const assigned =
        candidate.assignedProjectIds && candidate.assignedProjectIds.length > 0
          ? candidate.assignedProjectIds
          : candidate.workSiteId
            ? [candidate.workSiteId]
            : [];
      return assigned.length === 0 || assigned.includes(site.id);
    }
    return false;
  });

  for (const approver of approvers) {
    ctx.attendanceEngine.pushNotification({
      companyId: cid,
      recipientUserId: approver.userId,
      title: `Attendance appeal: ${appeal.employeeName}`,
      message: `${appeal.workDateLocal} (${appeal.claimedCheckInLocal}–${appeal.claimedCheckOutLocal}) at ${site.name} — ${reasonCode}`,
      category: 'approval',
      relatedId: appeal.id,
    });
  }

  await store.appendAudit({
    companyId: cid,
    actorUserId: p.userId,
    actorRole: p.role,
    action: 'attendance.appeal_submitted',
    targetType: 'attendance_appeal',
    targetId: appeal.id,
    summary: `Submitted ${sourceChannel} attendance appeal for ${appeal.workDateLocal} (${checkInHHMM}-${checkOutHHMM})`,
    after: {
      workDateLocal: appeal.workDateLocal,
      claimedCheckInLocal: appeal.claimedCheckInLocal,
      claimedCheckOutLocal: appeal.claimedCheckOutLocal,
      reasonCode: appeal.reasonCode,
      workSiteId: appeal.workSiteId,
    },
  });

  return { ok: true, appeal };
}

async function applyApprovedAppealToAttendance(params: {
  ctx: AppContext;
  store: DataStore;
  appeal: AttendanceAppealRecord;
  actor: RequestPrincipal;
  comment: string;
}): Promise<string> {
  const { ctx, store, appeal, actor, comment } = params;
  const cid = appeal.companyId;
  const nowIso = new Date().toISOString();

  // Supersede existing active attendance records for the same employee & date
  const existingAtt = await store.listAttendance(cid, appeal.employeeUserId);
  const newRecordId = uuidv7();
  for (const rec of existingAtt) {
    if (rec.supersededAtUtc) continue;
    const recDate = rec.workDateLocal || localDateInTimezone(new Date(rec.checkInUtc), rec.siteTimezone || appeal.siteTimezone);
    if (recDate === appeal.workDateLocal) {
      rec.supersededAtUtc = nowIso;
      rec.supersededById = newRecordId;
      rec.supersededByUserId = actor.userId;
      await store.updateAttendance(rec);
    }
  }

  // Supersede raw punches for that date in engine memory
  for (const ev of ctx.attendanceEngine.rawPunches) {
    if (
      ev.companyId === cid &&
      ev.employeeId === appeal.employeeUserId &&
      ev.workDateLocal === appeal.workDateLocal &&
      !ev.superseded
    ) {
      ev.superseded = true;
      ev.supersededAtUtc = nowIso;
      ev.supersededByBatchId = `appeal:${appeal.id}`;
    }
  }

  // Record synthetic paired punches in engine so recalculation & reports see Appeal source
  const inSource = new StandardPunchSource('manual');
  const outSource = new StandardPunchSource('manual');
  const inNorm = inSource.normalize({
    companyId: cid,
    employeeId: appeal.employeeUserId,
    workSiteId: appeal.workSiteId,
    workDateLocal: appeal.workDateLocal,
    siteTimezone: appeal.siteTimezone,
    punchType: 'check_in' as PunchType,
    deviceTimeUtc: appeal.claimedCheckInUtc,
    serverTimeUtc: appeal.claimedCheckInUtc,
    deviceId: 'attendance-appeal',
    idempotencyKey: `appeal:${appeal.id}:in`,
    remoteNote: appeal.reasonNote || appeal.reasonCode,
    isMockedLocation: false,
  });
  ctx.attendanceEngine.recordPunch({
    ...inNorm,
    sourceLabel: 'Appeal',
    riskFlags: [],
    geofenceInside: true,
    checkedZoneName: appeal.workSiteName,
    needsReview: false,
  });

  const outNorm = outSource.normalize({
    companyId: cid,
    employeeId: appeal.employeeUserId,
    workSiteId: appeal.workSiteId,
    workDateLocal: appeal.workDateLocal,
    siteTimezone: appeal.siteTimezone,
    punchType: 'check_out' as PunchType,
    deviceTimeUtc: appeal.claimedCheckOutUtc,
    serverTimeUtc: appeal.claimedCheckOutUtc,
    deviceId: 'attendance-appeal',
    idempotencyKey: `appeal:${appeal.id}:out`,
    remoteNote: appeal.reasonNote || appeal.reasonCode,
    isMockedLocation: false,
  });
  ctx.attendanceEngine.recordPunch({
    ...outNorm,
    sourceLabel: 'Appeal',
    riskFlags: [],
    geofenceInside: true,
    checkedZoneName: appeal.workSiteName,
    needsReview: false,
  });

  const company = await store.getCompanyById(cid);
  const schedule = resolveEmployeeSchedule({
    store: ctx.scheduling,
    companyId: cid,
    employeeId: appeal.employeeUserId,
    dateStr: appeal.workDateLocal,
    siteId: appeal.workSiteId,
    companyWeekendDays: company?.weekendDays,
  });

  const sumRes = ctx.attendanceEngine.recalculateDaily({
    companyId: cid,
    employeeId: appeal.employeeUserId,
    workDateLocal: appeal.workDateLocal,
    schedule,
    reason: `Approved attendance appeal ${appeal.id}`,
  });

  const attRecord: AttendanceRecord = {
    id: newRecordId,
    companyId: cid,
    employeeId: appeal.employeeUserId,
    employeeName: appeal.employeeName,
    workSiteId: appeal.workSiteId,
    workSiteName: appeal.workSiteName,
    siteTimezone: appeal.siteTimezone,
    checkInUtc: appeal.claimedCheckInUtc,
    checkOutUtc: appeal.claimedCheckOutUtc,
    mode: 'office_geofence',
    status: 'checked_out',
    approvalStatus: 'approved',
    distanceMeters: null,
    checkedZoneId: null,
    checkedZoneName: appeal.workSiteName,
    checkedZoneSnapshot: null,
    remoteNote: appeal.reasonNote || `Approved appeal (${appeal.reasonCode})`,
    workedMinutes: sumRes.ok ? sumRes.summary.workedMinutes : appeal.workedMinutes,
    source: 'Appeal',
    sourceLabel: 'Appeal',
    workDateLocal: appeal.workDateLocal,
    appealId: appeal.id,
    reviewedBy: actor.userId,
    reviewedAtUtc: nowIso,
  };
  await store.createAttendance(attRecord);

  // Reflect on daily approval if workflow uses it
  ctx.attendanceEngine.upsertDailyApproval({
    companyId: cid,
    employeeId: appeal.employeeUserId,
    employeeName: appeal.employeeName,
    employeeCode: appeal.employeeCode,
    workSiteId: appeal.workSiteId,
    workSiteName: appeal.workSiteName,
    workDateLocal: appeal.workDateLocal,
    attendanceRecordId: newRecordId,
    stagesRequired: company?.attendanceWorkflow?.approvalStages ?? 2,
    exceptionFlags: [],
    workedMinutes: attRecord.workedMinutes,
    source: 'manual',
  });
  void comment;
  return newRecordId;
}

export interface AppealsRouterDeps {
  ctx: AppContext;
  authMiddleware: express.RequestHandler;
  requireModule: (mod: string) => express.RequestHandler;
  requirePermission: (perm: string) => express.RequestHandler;
  asyncHandler: (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ) => express.RequestHandler;
}

export function createAttendanceAppealsRouter(deps: AppealsRouterDeps): express.Router {
  const router = express.Router();
  const { ctx, authMiddleware, requireModule, requirePermission, asyncHandler } = deps;

  router.get(
    '/attendance/appeals',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = ctx.getStore();
      const mineOnly = req.query.mine === '1' || req.query.mine === 'true' || !canReviewAttendanceAppeals(p);
      const statusFilter =
        typeof req.query.status === 'string' && req.query.status.trim()
          ? (req.query.status.trim() as AttendanceAppealStatus)
          : undefined;
      const workSiteFilter =
        typeof req.query.workSiteId === 'string' && req.query.workSiteId.trim()
          ? req.query.workSiteId.trim()
          : '';
      const monthFilter =
        typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month.trim())
          ? req.query.month.trim()
          : '';
      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

      const [company, employees, allAppeals] = await Promise.all([
        store.getCompanyById(cid),
        store.listEmployees(cid, '', ''),
        store.listAttendanceAppeals(cid, statusFilter ? { status: statusFilter } : undefined),
      ]);

      const allowedProjects = getAllowedProjectIds(p, employees);
      const visibleTeam = getVisibleTeamUserIds(p, employees);

      if (workSiteFilter && allowedProjects && !allowedProjects.has(workSiteFilter)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const items = allAppeals
        .filter((a) => {
          if (mineOnly) {
            return a.employeeUserId === p.userId;
          }
          if (allowedProjects && !allowedProjects.has(a.workSiteId)) return false;
          if (visibleTeam && !visibleTeam.has(a.employeeUserId)) return false;
          if (workSiteFilter && a.workSiteId !== workSiteFilter) return false;
          if (monthFilter && !a.workDateLocal.startsWith(monthFilter)) return false;
          if (q) {
            const hay = `${a.employeeName} ${a.employeeCode || ''} ${a.workSiteName} ${a.workDateLocal} ${a.reasonCode} ${a.reasonNote}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
        .sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));

      res.json({
        items,
        twoStageApproval: Boolean(company?.appealTwoStageApproval),
        maxDaysBack: company?.appealMaxDaysBack ?? 7,
      });
    }),
  );

  router.post(
    '/attendance/appeals',
    authMiddleware,
    requireModule('attendance'),
    requirePermission('attendance:checkin'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const store = ctx.getStore();
      const result = await createAttendanceAppealSubmission({
        ctx,
        store,
        principal: p,
        body: (req.body ?? {}) as Record<string, unknown>,
        sourceChannel: 'web',
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.status(201).json(result.appeal);
    }),
  );

  async function processAppealDecision(params: {
    store: DataStore;
    principal: RequestPrincipal;
    appealId: string;
    decision: 'approve' | 'reject' | 'return';
    comment: string;
    finalOverride?: boolean;
  }): Promise<{ ok: true; appeal: AttendanceAppealRecord } | { ok: false; status: number; code: string; error: string }> {
    const { store, principal: p, appealId, decision, comment, finalOverride } = params;
    const cid = p.activeCompanyId;
    if (!canReviewAttendanceAppeals(p)) {
      return { ok: false, status: 403, code: 'FORBIDDEN', error: 'You do not have permission to review attendance appeals' };
    }
    const [company, employees, appeal] = await Promise.all([
      store.getCompanyById(cid),
      store.listEmployees(cid, '', ''),
      store.getAttendanceAppealById(cid, appealId),
    ]);
    if (!appeal) {
      return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Attendance appeal not found' };
    }
    if (appeal.employeeUserId === p.userId && p.role !== 'SuperAdmin' && p.role !== 'CompanyAdmin') {
      return { ok: false, status: 403, code: 'SELF_APPROVAL_FORBIDDEN', error: 'You cannot approve or reject your own appeal' };
    }
    const allowedProjects = getAllowedProjectIds(p, employees);
    if (allowedProjects && !allowedProjects.has(appeal.workSiteId)) {
      return { ok: false, status: 403, code: 'PROJECT_FORBIDDEN', error: 'Access denied for unassigned project' };
    }
    if (appeal.status === 'approved' || appeal.status === 'rejected') {
      return { ok: false, status: 409, code: 'APPEAL_ALREADY_FINALIZED', error: `Appeal is already ${appeal.status}` };
    }
    if ((decision === 'reject' || decision === 'return') && comment.length < 3) {
      return { ok: false, status: 400, code: 'COMMENT_REQUIRED', error: 'A review comment (min 3 characters) is required when rejecting or returning an appeal' };
    }

    if (decision === 'approve' && ctx.attendanceEngine.isMonthLocked(cid, appeal.workDateLocal)) {
      return {
        ok: false,
        status: 409,
        code: 'MONTH_LOCKED',
        error: `Payroll month ${appeal.workDateLocal.slice(0, 7)} is locked`,
      };
    }

    const nowIso = new Date().toISOString();
    const twoStage = Boolean(company?.appealTwoStageApproval);

    if (decision === 'approve') {
      const canStage2 =
        p.role === 'SuperAdmin' ||
        p.role === 'CompanyAdmin' ||
        p.role === 'ProjectManager' ||
        p.role === 'HR' ||
        p.permissions.includes('attendance:approve_stage2');

      if (twoStage && appeal.status === 'pending' && !(finalOverride && canStage2)) {
        appeal.status = 'pending_stage2';
        appeal.stage1By = p.userId;
        appeal.stage1ByName = p.fullName;
        appeal.stage1AtUtc = nowIso;
        if (comment) appeal.stage1Note = comment;
        appeal.updatedAtUtc = nowIso;
        await store.upsertAttendanceAppeal(appeal);

        ctx.attendanceEngine.pushNotification({
          companyId: cid,
          recipientUserId: appeal.employeeUserId,
          title: `Appeal Stage 1 Approved (${appeal.workDateLocal})`,
          message: `${p.fullName} cleared Stage 1 for your ${appeal.workDateLocal} appeal. Awaiting Project Manager final approval.`,
          category: 'approval',
          relatedId: appeal.id,
        });
        await store.appendAudit({
          companyId: cid,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'attendance.appeal_stage1_approved',
          targetType: 'attendance_appeal',
          targetId: appeal.id,
          summary: `Stage 1 approved appeal for ${appeal.employeeName} (${appeal.workDateLocal})`,
          reason: comment || undefined,
        });
        return { ok: true, appeal };
      }

      if (twoStage && appeal.status === 'pending_stage2' && !canStage2) {
        return {
          ok: false,
          status: 403,
          code: 'STAGE2_APPROVAL_REQUIRED',
          error: 'Stage 2 final appeal approval requires ProjectManager, HR, or CompanyAdmin',
        };
      }

      const attendanceRecordId = await applyApprovedAppealToAttendance({
        ctx,
        store,
        appeal,
        actor: p,
        comment,
      });

      appeal.status = 'approved';
      appeal.reviewedBy = p.userId;
      appeal.reviewedByName = p.fullName;
      appeal.reviewedAtUtc = nowIso;
      if (comment) appeal.decisionComment = comment;
      appeal.attendanceRecordId = attendanceRecordId;
      appeal.updatedAtUtc = nowIso;
      await store.upsertAttendanceAppeal(appeal);

      ctx.attendanceEngine.pushNotification({
        companyId: cid,
        recipientUserId: appeal.employeeUserId,
        title: `Appeal Approved (${appeal.workDateLocal})`,
        message: `Your attendance appeal for ${appeal.workDateLocal} (${appeal.claimedCheckInLocal}–${appeal.claimedCheckOutLocal}) was approved and recorded as Source: Appeal.`,
        category: 'approval',
        relatedId: appeal.id,
      });
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'attendance.appeal_approved',
        targetType: 'attendance_appeal',
        targetId: appeal.id,
        summary: `Approved attendance appeal for ${appeal.employeeName} (${appeal.workDateLocal}) -> attendance ${attendanceRecordId}`,
        reason: comment || undefined,
      });
      return { ok: true, appeal };
    }

    appeal.status = decision === 'reject' ? 'rejected' : 'returned';
    appeal.reviewedBy = p.userId;
    appeal.reviewedByName = p.fullName;
    appeal.reviewedAtUtc = nowIso;
    appeal.decisionComment = comment;
    appeal.updatedAtUtc = nowIso;
    await store.upsertAttendanceAppeal(appeal);

    ctx.attendanceEngine.pushNotification({
      companyId: cid,
      recipientUserId: appeal.employeeUserId,
      title: `Appeal ${decision === 'reject' ? 'Rejected' : 'Returned'} (${appeal.workDateLocal})`,
      message: `${p.fullName}: ${comment}`,
      category: 'approval',
      relatedId: appeal.id,
    });
    await store.appendAudit({
      companyId: cid,
      actorUserId: p.userId,
      actorRole: p.role,
      action: decision === 'reject' ? 'attendance.appeal_rejected' : 'attendance.appeal_returned',
      targetType: 'attendance_appeal',
      targetId: appeal.id,
      summary: `${decision === 'reject' ? 'Rejected' : 'Returned'} attendance appeal for ${appeal.employeeName} (${appeal.workDateLocal})`,
      reason: comment,
    });
    return { ok: true, appeal };
  }

  router.post(
    '/attendance/appeals/:id/decision',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const id = String(req.params.id || '');
      const b = (req.body ?? {}) as Record<string, unknown>;
      const decisionRaw = String(b.decision || '').trim().toLowerCase();
      if (decisionRaw !== 'approve' && decisionRaw !== 'reject' && decisionRaw !== 'return') {
        res.status(400).json({ error: 'decision must be approve, reject, or return', code: 'INVALID_DECISION' });
        return;
      }
      const comment = typeof b.comment === 'string' ? b.comment.trim() : '';
      const out = await processAppealDecision({
        store: ctx.getStore(),
        principal: p,
        appealId: id,
        decision: decisionRaw,
        comment,
        finalOverride: Boolean(b.final),
      });
      if (!out.ok) {
        res.status(out.status).json({ error: out.error, code: out.code });
        return;
      }
      res.json(out.appeal);
    }),
  );

  router.post(
    '/attendance/appeals/batch-decision',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const b = (req.body ?? {}) as Record<string, unknown>;
      const ids = Array.isArray(b.ids) ? b.ids.map(String).filter(Boolean) : [];
      const decisionRaw = String(b.decision || '').trim().toLowerCase();
      if (ids.length === 0) {
        res.status(400).json({ error: 'At least one appeal id is required', code: 'EMPTY_IDS' });
        return;
      }
      if (decisionRaw !== 'approve' && decisionRaw !== 'reject') {
        res.status(400).json({ error: 'Batch decision must be approve or reject', code: 'INVALID_DECISION' });
        return;
      }
      const comment = typeof b.comment === 'string' ? b.comment.trim() : '';
      const store = ctx.getStore();
      const updated: AttendanceAppealRecord[] = [];
      const failed: Array<{ id: string; error: string }> = [];
      for (const id of ids) {
        const resItem = await processAppealDecision({
          store,
          principal: p,
          appealId: id,
          decision: decisionRaw,
          comment,
          finalOverride: Boolean(b.final),
        });
        if (resItem.ok) {
          updated.push(resItem.appeal);
        } else {
          failed.push({ id, error: resItem.error });
        }
      }
      res.json({ updated, failed });
    }),
  );

  return router;
}
