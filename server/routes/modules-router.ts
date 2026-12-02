import crypto from 'node:crypto';
import express from 'express';
import {
  generateTemporaryPassword,
  hashPassword,
  uuidv7,
  verifyPassword,
} from '../crypto.ts';
import type { AppContext } from '../app-context.ts';
import { getVisibleTeamUserIds } from '../modules/identity.ts';
import {
  parseInvitationSpreadsheet,
  toInvitationDTO,
  type NationalIdType,
} from '../modules/invitations.ts';
import {
  evaluateDailyAttendance,
  getLocalMinutesOfDay,
  StandardPunchSource,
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
  resolveEmployeeSchedule,
  type ShiftType,
} from '../modules/scheduling.ts';
import {
  collectAllPermissions,
  defaultCompanyPolicies,
  defaultOnboardingConfig,
  type Company,
  type Role,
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
  permissions: string[];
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
  // TASK 5: Invitation Allowlist Module
  // =========================================================================

  router.get(
    '/invitations',
    authMiddleware,
    requireModule('invitations'),
    requirePermission('invitations:read'),
    asyncHandler(async (req, res) => {
      const items = ctx.invitations.listByCompany(req.principal!.activeCompanyId);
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
      res.status(201).json({
        ticketId: issued.ticketId,
        invitationId: inv.id,
        code: issued.code,
        linkToken: issued.linkToken,
        activationPath: `/activate?token=${encodeURIComponent(issued.linkToken)}`,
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
        const meta = await ctx.fileStorage.put({
          companyId: p.companyId,
          ownerInvitationId: invId,
          originalName: String(originalName || 'document'),
          mimeType: mimeType.trim().toLowerCase(),
          buffer,
        });
        ctx.onboarding.getOrCreateDraft(inv);
        if (kind === 'photo') {
          ctx.onboarding.saveDraft(invId, { photoFileId: meta.id });
        } else {
          ctx.onboarding.saveDraft(invId, { idDocumentFileId: meta.id });
        }
        res.status(201).json({
          file: {
            id: meta.id,
            originalName: meta.originalName,
            mimeType: meta.mimeType,
            sizeBytes: meta.sizeBytes,
          },
        });
      } catch (err) {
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
      const meta = ctx.fileStorage.getMeta(fileId);
      if (!meta || meta.purpose === 'company_logo') {
        res.status(404).json({ error: 'File not found', code: 'NOT_FOUND' });
        return;
      }
      const canAccessAsOnboarding = p.scope === 'onboarding' && p.invitationId === meta.ownerInvitationId;
      const canAccessAsHr =
        p.scope === 'workspace' &&
        p.activeCompanyId === meta.companyId &&
        (p.permissions.includes('*') || p.permissions.includes('invitations:read'));
      if (!canAccessAsOnboarding && !canAccessAsHr) {
        res.status(403).json({ error: 'Private file access denied', code: 'FORBIDDEN' });
        return;
      }
      const buf = await ctx.fileStorage.get(meta);
      res.setHeader('Content-Type', meta.mimeType);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `inline; filename="${meta.originalName.replace(/"/g, '')}"`);
      res.send(buf);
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
        return {
          submission: s,
          invitation: inv ? toInvitationDTO(inv) : null,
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
      const assignedRole: Role = (['CompanyAdmin', 'HR', 'Manager', 'Employee'].includes(role) ? role : 'Employee') as Role;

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
      const visibleEmployees = allEmployees.filter((e) => !visibleSet || visibleSet.has(e.userId));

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
  // TASK 8 & TASK 9: Attendance Rules Engine & Geofence Check-in/out
  // =========================================================================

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
      const sourceType: PunchSourceType = (
        ['web', 'mobile', 'manual', 'biometric', 'kiosk', 'qr'].includes(b.source) ? b.source : 'web'
      ) as PunchSourceType;

      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.userId === p.userId);
      const siteId = typeof b.workSiteId === 'string' && b.workSiteId ? b.workSiteId : emp?.workSiteId || '';
      const site = await store.getWorkSiteById(cid, siteId);
      if (!site) {
        res.status(400).json({ error: 'Valid work site is required', code: 'INVALID_WORKSITE' });
        return;
      }
      if (punchType === 'check_in' && !site.active) {
        res.status(400).json({
          error: 'This work site is inactive and cannot accept new check-ins.',
          code: 'WORKSITE_INACTIVE',
        });
        return;
      }

      const now = new Date();
      const serverTimeUtc = now.toISOString();
      const workDateLocal =
        typeof b.workDateLocal === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.workDateLocal)
          ? b.workDateLocal
          : localDateInTimezone(now, site.timezone);

      if (ctx.attendanceEngine.isMonthLocked(cid, workDateLocal)) {
        res.status(409).json({
          error: `Payroll month ${workDateLocal.slice(0, 7)} is locked; punches and edits are disabled`,
          code: 'MONTH_LOCKED',
        });
        return;
      }

      const idempotencyKey =
        typeof b.idempotencyKey === 'string' && b.idempotencyKey.trim()
          ? b.idempotencyKey.trim()
          : `${punchType}:${workDateLocal}:${Math.floor(now.getTime() / 5000)}`;

      const deviceId = typeof b.deviceId === 'string' && b.deviceId.trim() ? b.deviceId.trim() : 'web-browser';
      const point: LatLng | null =
        typeof b.latitude === 'number' && typeof b.longitude === 'number'
          ? { lat: b.latitude, lng: b.longitude }
          : null;

      let applicableZones = ctx.geofence.getApplicableZones({
        companyId: cid,
        workSiteId: site.id,
        employeeId: p.userId,
        department: emp?.department,
        shiftId: emp?.shiftId,
      });
      if (applicableZones.length === 0) {
        applicableZones = [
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

      const lastPunch = ctx.attendanceEngine.getLastPunchForEmployee(cid, p.userId);
      const isNewDevice = !ctx.attendanceEngine.hasSeenDevice(cid, p.userId, deviceId);
      const geoDecision = evaluateGeofenceCheck({
        zones: applicableZones,
        point,
        accuracyMeters: typeof b.accuracyMeters === 'number' ? b.accuracyMeters : undefined,
        deviceTimeUtc: typeof b.deviceTimeUtc === 'string' ? b.deviceTimeUtc : serverTimeUtc,
        serverTimeUtc,
        previousPunch:
          lastPunch && typeof lastPunch.latitude === 'number' && typeof lastPunch.longitude === 'number'
            ? { lat: lastPunch.latitude, lng: lastPunch.longitude, timeUtc: lastPunch.serverTimeUtc }
            : null,
        isNewDevice,
        isMockedSignal: Boolean(b.isMockedLocation),
        nowMs: now.getTime(),
      });

      const remoteNote = typeof b.remoteNote === 'string' ? b.remoteNote.trim() : '';
      if ((punchType === 'check_in' || punchType === 'check_out') && !geoDecision.inside) {
        if (geoDecision.policyAction === 'block') {
          res.status(403).json({
            error: `Outside assigned geofence "${geoDecision.matchedZoneName || site.name}" (${geoDecision.distanceMeters}m away). Policy blocks outside punches.`,
            code: 'GEOFENCE_BLOCKED',
            geofence: geoDecision,
          });
          return;
        }
        if (geoDecision.policyAction === 'require_reason' && remoteNote.length < 5) {
          res.status(400).json({
            error: 'Outside assigned geofence zone: provide a field reason (min 5 characters) for supervisor review',
            code: 'REMOTE_NOTE_REQUIRED',
            geofence: geoDecision,
          });
          return;
        }
      }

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
        latitude: point?.lat,
        longitude: point?.lng,
        accuracyMeters: typeof b.accuracyMeters === 'number' ? b.accuracyMeters : undefined,
        deviceId,
        photoDataUrl: typeof b.photoDataUrl === 'string' && b.photoDataUrl.length <= 262144 ? b.photoDataUrl : undefined,
        idempotencyKey,
        remoteNote,
        isMockedLocation: Boolean(b.isMockedLocation),
      });

      const needsReview = !geoDecision.inside || geoDecision.riskFlags.length > 0;
      const recorded = ctx.attendanceEngine.recordPunch({
        ...normalized,
        riskFlags: geoDecision.riskFlags,
        geofenceInside: geoDecision.inside,
        distanceMeters: geoDecision.distanceMeters,
        checkedZoneId: geoDecision.matchedZoneId,
        checkedZoneName: geoDecision.matchedZoneName,
        checkedZoneSnapshot: geoDecision.matchedZone ?? null,
        needsReview,
      });

      const company = await store.getCompanyById(cid);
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
        reason: `Punch recorded (${punchType} via ${sourceType})`,
      });

      if (!recorded.deduplicated) {
        // Sync primary AttendanceRecord table on check_in / check_out
        if (punchType === 'check_in') {
          const open = await store.findOpenAttendance(cid, p.userId);
          if (!open) {
            await store.createAttendance({
              id: uuidv7(),
              companyId: cid,
              employeeId: p.userId,
              employeeName: p.fullName,
              workSiteId: site.id,
              workSiteName: site.name,
              siteTimezone: site.timezone,
              checkInUtc: serverTimeUtc,
              checkOutUtc: null,
              mode: site.siteType === 'remote_area' || !geoDecision.inside ? 'remote_no_biometric' : 'office_geofence',
              status: summaryRes.ok && summaryRes.summary.status === 'Late' ? 'late' : 'on_time',
              approvalStatus: needsReview ? 'pending_review' : 'auto_verified',
              distanceMeters: geoDecision.distanceMeters,
              checkedZoneId: geoDecision.matchedZoneId,
              checkedZoneName: geoDecision.matchedZoneName,
              checkedZoneSnapshot: geoDecision.matchedZone ?? null,
              remoteNote,
              workedMinutes: 0,
            });
          }
        } else if (punchType === 'check_out') {
          const open = await store.findOpenAttendance(cid, p.userId);
          if (open) {
            open.checkOutUtc = serverTimeUtc;
            open.workedMinutes = summaryRes.ok ? summaryRes.summary.workedMinutes : 1;
            open.status = 'checked_out';
            await store.updateAttendance(open);
          }
        }

        // Emit real-time monitoring event (Task 10)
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
            latitude: point?.lat,
            longitude: point?.lng,
            accuracyMeters: typeof b.accuracyMeters === 'number' ? b.accuracyMeters : undefined,
            insideZone: geoDecision.inside,
            riskFlags: geoDecision.riskFlags,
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
          summary: `Recorded ${punchType} via ${sourceType} (insideZone=${geoDecision.inside}, flags=${geoDecision.riskFlags.join(',') || 'none'})`,
        });
      }

      res.status(recorded.deduplicated ? 200 : 201).json({
        punch: recorded.event,
        deduplicated: recorded.deduplicated,
        geofence: geoDecision,
        summary: summaryRes.ok ? summaryRes.summary : null,
      });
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
      const cid = req.principal!.activeCompanyId;
      const workSiteId = typeof req.query.workSiteId === 'string' ? req.query.workSiteId : undefined;
      res.json({
        zones: ctx.geofence.listZones(cid, workSiteId),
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
      const employees = await store.listEmployees(cid, '', '');
      const sites = await store.listWorkSites(cid);
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const visibleSet = getVisibleTeamUserIds(p, employees);

      const expectedEmployees: ExpectedEmployeeMeta[] = employees
        .filter((e) => e.active && (!visibleSet || visibleSet.has(e.userId)))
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

      const snapshot = rebuildSnapshotFromEvents({
        companyId: cid,
        expectedEmployees,
        events: ctx.monitoring.events,
        staleThresholdMinutes: Number(req.query.staleMinutes) || 15,
        filters: {
          workSiteId: typeof req.query.workSiteId === 'string' && req.query.workSiteId ? req.query.workSiteId : undefined,
          department: typeof req.query.department === 'string' && req.query.department ? req.query.department : undefined,
          shiftId: typeof req.query.shiftId === 'string' && req.query.shiftId ? req.query.shiftId : undefined,
        },
      });

      res.json({
        snapshot,
        mapProvider: ctx.geofence.mapProvider,
        workSites: sites,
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
      const employees = await store.listEmployees(cid, '', '');
      const sites = await store.listWorkSites(cid);
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const visibleSet = getVisibleTeamUserIds(p, employees);

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const expectedEmployees: ExpectedEmployeeMeta[] = employees
        .filter((e) => e.active && (!visibleSet || visibleSet.has(e.userId)))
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
        events: ctx.monitoring.events,
      });
      res.write(`event: snapshot\ndata: ${JSON.stringify(initial)}\n\n`);

      const unsub = ctx.monitoring.publisher.subscribe(cid, (msg) => {
        const ev = msg.payload as { employeeId?: string };
        if (visibleSet && ev?.employeeId && !visibleSet.has(ev.employeeId)) return;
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
      const employees = await store.listEmployees(cid, '', '');
      const sites = await store.listWorkSites(cid);
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const visibleSet = getVisibleTeamUserIds(p, employees);

      const expectedEmployees: ExpectedEmployeeMeta[] = employees
        .filter((e) => e.active && (!visibleSet || visibleSet.has(e.userId)))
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

      const snapshot = rebuildSnapshotFromEvents({
        companyId: cid,
        expectedEmployees,
        events: ctx.monitoring.events,
        filters: {
          workSiteId: typeof req.query.workSiteId === 'string' && req.query.workSiteId ? req.query.workSiteId : undefined,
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
      const purgedCount = ctx.monitoring.purgeExpiredLocations(cid, retentionDays);
      await ctx.getStore().appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'monitoring.locations_purged',
        targetType: 'company',
        targetId: cid,
        summary: `Purged ${purgedCount} expired location coordinate record(s) older than ${retentionDays} days`,
      });
      res.json({ purgedCount, retentionDays });
    }),
  );

  // Silence unused evaluateDailyAttendance warning if needed by exports
  void evaluateDailyAttendance;
  void getLocalMinutesOfDay;

  return router;
}
