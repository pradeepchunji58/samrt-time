import express from 'express';
import { processAndStoreCompanyLogo, LogoValidationError, MAX_COMPANY_LOGO_BYTES } from '../modules/company-logo.ts';
import { uuidv7 } from '../crypto.ts';
import type { AppContext } from '../app-context.ts';
import {
  buildDefaultMatrixCells,
  buildMatrixPagesFromModules,
  createSeedRolesForCompany,
  emptyPageActions,
  isLockoutProtectedCell,
  newCompanyRoleId,
  normalizePageActionsWithToggleRules,
  syncRolesAndMatrixWithCatalog,
  type CompanyRole,
  type PageActionPermissions,
} from '../modules/rbac.ts';
import {
  VaultProviderError,
  type GoogleDriveAccessMode,
  type VaultProvider,
} from '../modules/document-vault.ts';
import { parseAllowedPunchSources } from '../modules/attendance-policies.ts';
import {
  DEFAULT_APP_NAME,
  DEFAULT_WORK_SITE_LABEL,
  defaultOnboardingConfig,
  DEMO_COMPANY_CODE,
  REGISTERED_MODULES,
  rolePermissions,
  isValidCompanyCode,
  normalizeCompanyCode,
  sanitizeCompanyForClient,
  type Company,
  type CompanyShift,
  type DataStore,
  type ShiftRosterAssignment,
} from '../store.ts';
import type { RequestWithAuth } from './modules-router.ts';

export interface CompanyRouterDeps {
  ctx: AppContext;
  authMiddleware: express.RequestHandler;
  requirePermission: (permission: string) => express.RequestHandler;
  asyncHandler: (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ) => express.RequestHandler;
  getStore?: () => DataStore;
}

const VALID_WEEKDAYS = new Set(['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']);
const VALID_VAULT_PROVIDERS = new Set<VaultProvider>(['builtin', 'r2', 'google_drive', 'onedrive']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[+\d\s()-]{5,32}$/;

function sanitizeProfileSnapshot(c: Company) {
  return {
    name: c.name,
    nameAr: c.nameAr ?? null,
    code: c.code ?? null,
    appName: c.appName ?? DEFAULT_APP_NAME,
    workSiteLabel: c.workSiteLabel ?? DEFAULT_WORK_SITE_LABEL,
    isDemo: Boolean(c.isDemo),
    registrationNumber: c.registrationNumber ?? null,
    address: c.address ?? null,
    contactEmail: c.contactEmail ?? null,
    contactPhone: c.contactPhone ?? null,
    defaultTimezone: c.defaultTimezone,
    defaultLanguage: c.defaultLanguage,
    weekendDays: [...c.weekendDays],
    retentionDays: c.retentionDays,
    locationRetentionDays: c.locationRetentionDays ?? 30,
    locationTrackingEnabled: c.locationTrackingEnabled !== false,
    enabledModules: [...c.enabledModules],
    logoFileId: c.logoFileId ?? null,
    logoVersion: c.logoVersion ?? 0,
    photoSettings: c.photoSettings ?? null,
    attendanceWorkflow: c.attendanceWorkflow ?? null,
    hideSoonBadges: Boolean(c.hideSoonBadges),
    allowFutureBulkAttendance: Boolean(c.allowFutureBulkAttendance),
    earlyCheckoutReasonMode: c.earlyCheckoutReasonMode || 'never',
    appealMaxDaysBack: c.appealMaxDaysBack ?? 7,
    appealTwoStageApproval: Boolean(c.appealTwoStageApproval),
    allowedPunchSources: c.allowedPunchSources ?? ['web', 'mobile', 'qr'],
    allowEmulatorPunches: Boolean(c.allowEmulatorPunches),
  };
}

function extractLogoUploadFromRequest(req: express.Request): {
  buffer: Buffer;
  originalName: string;
  declaredMimeType?: string;
} {
  const headerMime = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined;
  if (Buffer.isBuffer(req.body)) {
    const rawName = typeof req.headers['x-file-name'] === 'string' ? req.headers['x-file-name'] : 'company-logo';
    return {
      buffer: req.body,
      originalName: rawName,
      declaredMimeType: headerMime,
    };
  }
  const body = (req.body ?? {}) as {
    originalName?: unknown;
    mimeType?: unknown;
    dataBase64?: unknown;
  };
  if (typeof body.dataBase64 !== 'string' || !body.dataBase64.trim()) {
    throw new LogoValidationError('Logo file payload is required', 400, 'EMPTY_LOGO');
  }
  let base64Str = body.dataBase64.trim();
  let declaredMime = typeof body.mimeType === 'string' ? body.mimeType.trim() : undefined;
  const dataUrlMatch = base64Str.match(/^data:([^;]+);base64,(.+)$/i);
  if (dataUrlMatch) {
    if (!declaredMime) declaredMime = dataUrlMatch[1];
    base64Str = dataUrlMatch[2];
  }
  // Quick pre-decode length check (base64 expands by ~4/3)
  if (base64Str.length > Math.ceil((MAX_COMPANY_LOGO_BYTES * 4) / 3) + 64) {
    throw new LogoValidationError('Logo file size must not exceed 2 MB', 400, 'LOGO_TOO_LARGE');
  }
  const buffer = Buffer.from(base64Str, 'base64');
  if (buffer.length === 0) {
    throw new LogoValidationError('Logo file cannot be empty', 400, 'EMPTY_LOGO');
  }
  return {
    buffer,
    originalName: typeof body.originalName === 'string' && body.originalName.trim() ? body.originalName.trim() : 'company-logo',
    declaredMimeType: declaredMime,
  };
}

export function createCompanyRouter(deps: CompanyRouterDeps): express.Router {
  const router = express.Router();
  const { ctx, authMiddleware, requirePermission, asyncHandler } = deps;
  const resolveStore = deps.getStore ?? ctx.getStore;

  const rawLogoBodyMiddleware: express.RequestHandler = (req, res, next) => {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (ct.startsWith('application/json')) {
      next();
      return;
    }
    express.raw({
      limit: MAX_COMPANY_LOGO_BYTES + 1024,
      type: () => true,
    })(req, res, (err) => {
      if (err) {
        const status = (err as { status?: number; type?: string }).type === 'entity.too.large' ? 400 : 400;
        res.status(status).json({
          error:
            (err as { type?: string }).type === 'entity.too.large'
              ? 'Logo file size must not exceed 2 MB'
              : 'Invalid logo upload payload',
          code: (err as { type?: string }).type === 'entity.too.large' ? 'LOGO_TOO_LARGE' : 'INVALID_LOGO',
        });
        return;
      }
      next();
    });
  };

  // Public login branding endpoint (strictly non-sensitive display metadata + public logo URL)
  router.get(
    '/public/company-branding',
    asyncHandler(async (req, res) => {
      const store = resolveStore();
      const rawCode = typeof req.query.companyCode === 'string' ? req.query.companyCode.trim() : '';
      let company = rawCode
        ? (await store.findCompanyByCode(normalizeCompanyCode(rawCode))) ??
          (await store.findCompanyBySlug(rawCode.toLowerCase()))
        : null;
      if (!company && !rawCode) {
        company =
          (await store.findCompanyByCode(DEMO_COMPANY_CODE)) ??
          (await store.findCompanyBySlug('demo')) ??
          (await store.listCompanies())[0] ??
          null;
      }
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const safe = sanitizeCompanyForClient(company);
      res.json({
        id: safe.id,
        slug: safe.slug,
        code: safe.code ?? safe.slug.toUpperCase(),
        name: safe.name,
        nameAr: safe.nameAr,
        appName: safe.appName ?? DEFAULT_APP_NAME,
        workSiteLabel: safe.workSiteLabel ?? DEFAULT_WORK_SITE_LABEL,
        isDemo: Boolean(safe.isDemo),
        defaultLanguage: safe.defaultLanguage,
        registrationNumber: safe.registrationNumber,
        logoUrl: safe.logoUrl,
        logoVersion: safe.logoVersion ?? 0,
      });
    }),
  );

  // Dedicated read-only route that serves ONLY active company logos (onboarding & ID docs stay private)
  router.get(
    '/companies/:companyId/logo',
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const store = resolveStore();
      const company = await store.getCompanyById(companyId);
      if (!company || !company.logoFileId) {
        res.status(404).json({ error: 'Company logo not found', code: 'NOT_FOUND' });
        return;
      }
      const meta = ctx.fileStorage.getMeta(company.logoFileId);
      if (!meta || meta.companyId !== company.id || meta.purpose !== 'company_logo') {
        res.status(404).json({ error: 'Company logo not found', code: 'NOT_FOUND' });
        return;
      }
      const bytes = await ctx.fileStorage.get(meta).catch(() => null);
      if (!bytes) {
        res.status(404).json({ error: 'Company logo not found', code: 'NOT_FOUND' });
        return;
      }
      const hasVersion = typeof req.query.v === 'string' && req.query.v.trim().length > 0;
      res.setHeader('Content-Type', meta.mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
      res.setHeader('ETag', `"logo-${company.id}-${company.logoVersion || 1}"`);
      res.setHeader('Cache-Control', hasVersion ? 'public, max-age=31536000, immutable' : 'public, max-age=60, must-revalidate');
      res.send(bytes);
    }),
  );

  router.get(
    '/companies/:companyId',
    authMiddleware,
    requirePermission('companies:read'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const p = req.principal!;
      if (p.role !== 'SuperAdmin' && p.companyId !== companyId) {
        res.status(403).json({ error: 'Cross-company access denied', code: 'TENANT_FORBIDDEN' });
        return;
      }
      const store = resolveStore();
      const matrix = await store.getCompanyPermissionMatrix(companyId);
      const { value: company } = await ctx.cache.getOrSetSingleFlight({
        companyId,
        entity: 'company_settings',
        permissionVersion: matrix?.permissionVersion ?? 1,
        query: { companyId },
        ttlSeconds: 300,
        loader: () => store.getCompanyById(companyId),
      });
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      res.json(sanitizeCompanyForClient(company));
    }),
  );

  router.patch(
    '/companies/:companyId/settings',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const p = req.principal!;
      if (p.role !== 'SuperAdmin' && p.companyId !== companyId) {
        res.status(403).json({ error: 'Cannot update another company', code: 'TENANT_FORBIDDEN' });
        return;
      }
      const store = resolveStore();
      const existing = await store.getCompanyById(companyId);
      if (!existing) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }

      const beforeSnapshot = sanitizeProfileSnapshot(existing);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const {
        name,
        nameAr,
        code,
        appName,
        workSiteLabel,
        registrationNumber,
        address,
        contactEmail,
        contactPhone,
        defaultTimezone,
        defaultLanguage,
        weekendDays,
        retentionDays,
        locationRetentionDays,
        locationTrackingEnabled,
        enabledModules,
        departments,
        defaultShift,
        signInPolicy,
        emailSettings,
        onboardingConfig,
        photoSettings,
        attendanceWorkflow,
        hideSoonBadges,
        allowFutureBulkAttendance,
        earlyCheckoutReasonMode,
        appealMaxDaysBack,
        appealTwoStageApproval,
        allowedPunchSources,
        allowEmulatorPunches,
        reason,
      } = body;

      // Rules 13, 14, 17: company code, app name, and project/site label are SuperAdmin-only
      const codeAttempt =
        code !== undefined && normalizeCompanyCode(String(code)) !== normalizeCompanyCode(existing.code ?? '');
      const appNameAttempt =
        appName !== undefined && String(appName).trim() !== (existing.appName ?? DEFAULT_APP_NAME);
      const workSiteLabelAttempt =
        workSiteLabel !== undefined && String(workSiteLabel).trim() !== (existing.workSiteLabel ?? DEFAULT_WORK_SITE_LABEL);

      if (p.role !== 'SuperAdmin' && (codeAttempt || appNameAttempt || workSiteLabelAttempt)) {
        res.status(403).json({
          error: 'Only SuperAdmin can modify company code, app name, or project label',
          code: 'FORBIDDEN',
        });
        return;
      }

      let nextCode = existing.code;
      if (code !== undefined && codeAttempt) {
        if (typeof code !== 'string') {
          res.status(400).json({ error: 'Company code must be 4 or 5 uppercase ASCII letters', code: 'INVALID_COMPANY_CODE' });
          return;
        }
        const normCode = normalizeCompanyCode(code);
        if (!isValidCompanyCode(normCode)) {
          res.status(400).json({
            error: 'Company code must be 4 to 5 uppercase letters (A-Z)',
            code: 'INVALID_COMPANY_CODE',
          });
          return;
        }
        if (normCode === DEMO_COMPANY_CODE && !existing.isDemo) {
          res.status(409).json({
            error: 'Company code DEMO is reserved for the demo company',
            code: 'RESERVED_COMPANY_CODE',
          });
          return;
        }
        const duplicate = await store.findCompanyByCode(normCode);
        if (duplicate && duplicate.id !== existing.id) {
          res.status(409).json({
            error: `Company code ${normCode} is already assigned to another company`,
            code: 'DUPLICATE_COMPANY_CODE',
          });
          return;
        }
        nextCode = normCode;
      }

      let nextAppName = existing.appName ?? DEFAULT_APP_NAME;
      if (appName !== undefined && appNameAttempt) {
        if (typeof appName !== 'string' || appName.trim().length < 2 || appName.trim().length > 60) {
          res.status(400).json({ error: 'Application name must be 2 to 60 characters', code: 'INVALID_APP_NAME' });
          return;
        }
        nextAppName = appName.trim();
      }

      let nextWorkSiteLabel = existing.workSiteLabel ?? DEFAULT_WORK_SITE_LABEL;
      if (workSiteLabel !== undefined && workSiteLabelAttempt) {
        if (typeof workSiteLabel !== 'string' || workSiteLabel.trim().length < 2 || workSiteLabel.trim().length > 40) {
          res.status(400).json({ error: 'Project / work-site label must be 2 to 40 characters', code: 'INVALID_WORKSITE_LABEL' });
          return;
        }
        nextWorkSiteLabel = workSiteLabel.trim();
      }

      // Validate all profile fields before applying mutations
      let nextName = existing.name;
      if (name !== undefined) {
        if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 120) {
          res.status(400).json({ error: 'Company English name must be 2 to 120 characters', code: 'INVALID_COMPANY_NAME' });
          return;
        }
        nextName = name.trim();
      }

      let nextNameAr = existing.nameAr;
      if (nameAr !== undefined) {
        if (typeof nameAr !== 'string' || nameAr.trim().length > 120) {
          res.status(400).json({ error: 'Company Arabic name must be 120 characters or fewer', code: 'INVALID_COMPANY_NAME_AR' });
          return;
        }
        nextNameAr = nameAr.trim() || undefined;
      }

      let nextRegNo = existing.registrationNumber;
      if (registrationNumber !== undefined) {
        if (typeof registrationNumber !== 'string' || registrationNumber.trim().length > 80) {
          res.status(400).json({ error: 'Registration number must be 80 characters or fewer', code: 'INVALID_REGISTRATION_NUMBER' });
          return;
        }
        nextRegNo = registrationNumber.trim() || undefined;
      }

      let nextAddress = existing.address;
      if (address !== undefined) {
        if (typeof address !== 'string' || address.trim().length > 300) {
          res.status(400).json({ error: 'Address must be 300 characters or fewer', code: 'INVALID_ADDRESS' });
          return;
        }
        nextAddress = address.trim() || undefined;
      }

      let nextContactEmail = existing.contactEmail;
      if (contactEmail !== undefined) {
        if (typeof contactEmail !== 'string' || contactEmail.trim().length > 160) {
          res.status(400).json({ error: 'Invalid contact email', code: 'INVALID_CONTACT_EMAIL' });
          return;
        }
        const trimmed = contactEmail.trim().toLowerCase();
        if (trimmed && !EMAIL_RE.test(trimmed)) {
          res.status(400).json({ error: 'Please provide a valid contact email address', code: 'INVALID_CONTACT_EMAIL' });
          return;
        }
        nextContactEmail = trimmed || undefined;
      }

      let nextContactPhone = existing.contactPhone;
      if (contactPhone !== undefined) {
        if (typeof contactPhone !== 'string') {
          res.status(400).json({ error: 'Invalid contact phone', code: 'INVALID_CONTACT_PHONE' });
          return;
        }
        const trimmed = contactPhone.trim();
        const digitsCount = trimmed.replace(/\D/g, '').length;
        if (trimmed && (!PHONE_RE.test(trimmed) || digitsCount < 5)) {
          res.status(400).json({ error: 'Contact phone must contain valid phone digits (5-32 chars)', code: 'INVALID_CONTACT_PHONE' });
          return;
        }
        nextContactPhone = trimmed || undefined;
      }

      let nextTimezone = existing.defaultTimezone;
      if (defaultTimezone !== undefined) {
        if (typeof defaultTimezone !== 'string' || !defaultTimezone.trim()) {
          res.status(400).json({ error: 'Invalid IANA timezone', code: 'INVALID_TIMEZONE' });
          return;
        }
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: defaultTimezone.trim() });
          nextTimezone = defaultTimezone.trim();
        } catch {
          res.status(400).json({ error: 'Invalid IANA timezone', code: 'INVALID_TIMEZONE' });
          return;
        }
      }

      let nextLanguage = existing.defaultLanguage;
      if (defaultLanguage !== undefined) {
        if (defaultLanguage !== 'en' && defaultLanguage !== 'ar') {
          res.status(400).json({ error: 'Default language must be "en" or "ar"', code: 'INVALID_LANGUAGE' });
          return;
        }
        nextLanguage = defaultLanguage;
      }

      let nextWeekendDays = existing.weekendDays;
      if (weekendDays !== undefined) {
        if (!Array.isArray(weekendDays)) {
          res.status(400).json({ error: 'Weekend days must be a list of weekday codes', code: 'INVALID_WEEKEND_DAYS' });
          return;
        }
        const cleaned = Array.from(new Set(weekendDays.map((d) => String(d).trim().toUpperCase())));
        if (cleaned.some((d) => !VALID_WEEKDAYS.has(d))) {
          res.status(400).json({ error: 'Weekend days must use valid weekday codes (SUN-SAT)', code: 'INVALID_WEEKEND_DAYS' });
          return;
        }
        nextWeekendDays = cleaned;
      }

      let nextRetentionDays = existing.retentionDays;
      if (retentionDays !== undefined) {
        if (typeof retentionDays !== 'number' || !Number.isFinite(retentionDays) || retentionDays < 30 || retentionDays > 36500) {
          res.status(400).json({ error: 'Data retention must be between 30 and 36,500 days', code: 'INVALID_RETENTION_DAYS' });
          return;
        }
        nextRetentionDays = Math.floor(retentionDays);
      }

      let nextLocationRetention = existing.locationRetentionDays;
      if (locationRetentionDays !== undefined) {
        if (
          typeof locationRetentionDays !== 'number' ||
          !Number.isFinite(locationRetentionDays) ||
          locationRetentionDays < 1 ||
          locationRetentionDays > 3650
        ) {
          res.status(400).json({ error: 'Location retention must be between 1 and 3,650 days', code: 'INVALID_LOCATION_RETENTION' });
          return;
        }
        nextLocationRetention = Math.floor(locationRetentionDays);
      }

      existing.name = nextName;
      existing.nameAr = nextNameAr;
      existing.code = nextCode;
      existing.appName = nextAppName;
      existing.workSiteLabel = nextWorkSiteLabel;
      existing.registrationNumber = nextRegNo;
      existing.address = nextAddress;
      existing.contactEmail = nextContactEmail;
      existing.contactPhone = nextContactPhone;
      existing.defaultTimezone = nextTimezone;
      existing.defaultLanguage = nextLanguage;
      existing.weekendDays = nextWeekendDays;
      existing.retentionDays = nextRetentionDays;
      existing.locationRetentionDays = nextLocationRetention;
      if (locationTrackingEnabled !== undefined) {
        existing.locationTrackingEnabled = Boolean(locationTrackingEnabled);
      }

      if (Array.isArray(enabledModules)) {
        const next = new Set(enabledModules.map(String));
        next.add('companies');
        next.add('auth');
        existing.enabledModules = Array.from(next);
      }
      if (Array.isArray(departments)) {
        existing.departments = departments.map((d) => String(d).trim()).filter(Boolean);
      }
      if (defaultShift && typeof defaultShift === 'object') {
        const ds = defaultShift as Record<string, unknown>;
        existing.defaultShift = {
          startLocal: String(ds.startLocal || existing.defaultShift.startLocal),
          endLocal: String(ds.endLocal || existing.defaultShift.endLocal),
          graceMinutes: Math.max(0, Number(ds.graceMinutes ?? existing.defaultShift.graceMinutes) || 0),
        };
      }
      if (signInPolicy && typeof signInPolicy === 'object') {
        const sp = signInPolicy as Record<string, unknown>;
        existing.signInPolicy = {
          allowEmail: sp.allowEmail !== false,
          allowEmployeeId: sp.allowEmployeeId !== false,
          minPasswordLength: Math.max(8, Number(sp.minPasswordLength) || existing.signInPolicy.minPasswordLength),
          requireUppercase: sp.requireUppercase !== false,
          requireNumber: sp.requireNumber !== false,
          sessionTimeoutMinutes: Math.max(5, Number(sp.sessionTimeoutMinutes) || existing.signInPolicy.sessionTimeoutMinutes),
          ssoStatus: 'coming_soon',
        };
      }
      if (onboardingConfig && typeof onboardingConfig === 'object') {
        const oc = onboardingConfig as {
          employeeIdFormat?: unknown;
          sections?: Record<string, unknown>;
          customFieldDefinitions?: Array<{ key?: unknown; label?: unknown; required?: unknown }>;
        };
        const cur = existing.onboardingConfig ?? defaultOnboardingConfig();
        existing.onboardingConfig = {
          employeeIdFormat:
            typeof oc.employeeIdFormat === 'string' && oc.employeeIdFormat.trim()
              ? oc.employeeIdFormat.trim()
              : cur.employeeIdFormat,
          sections: {
            photo: oc.sections?.photo !== false,
            namesEnAr: oc.sections?.namesEnAr !== false,
            personalDetails: oc.sections?.personalDetails !== false,
            emergencyContact: oc.sections?.emergencyContact !== false,
            jobDetails: oc.sections?.jobDetails !== false,
            idDocument: oc.sections?.idDocument !== false,
            customFields: oc.sections?.customFields !== false,
          },
          customFieldDefinitions: Array.isArray(oc.customFieldDefinitions)
            ? oc.customFieldDefinitions
                .filter((f) => typeof f?.key === 'string' && typeof f?.label === 'string')
                .map((f) => ({
                  key: String(f.key).trim(),
                  label: String(f.label).trim(),
                  required: Boolean(f.required),
                }))
            : cur.customFieldDefinitions,
        };
      }
      if (emailSettings && typeof emailSettings === 'object') {
        const es = emailSettings as Record<string, unknown>;
        existing.emailSettings = {
          enabled: Boolean(es.enabled),
          provider: String(es.provider || existing.emailSettings.provider || 'smtp'),
          host: String(es.host || ''),
          port: Number(es.port || 587),
          username: String(es.username || ''),
          fromEmail: String(es.fromEmail || ''),
          useTls: es.useTls !== false,
          hasPassword: Boolean(es.hasPassword || existing.emailSettings.hasPassword),
        };
      }
      if (photoSettings && typeof photoSettings === 'object') {
        const ps = photoSettings as Record<string, unknown>;
        const curPs = existing.photoSettings ?? {
          chinCropRatio: 0.7,
          chinCropRationale:
            'Derived from ~15 cm of upper-chest clearance below the chin divided by ~21.5 cm average adult head height (15 / 21.5 = 0.70), framing head, neck, shoulders, and upper chest at 4:5 (600x750 px).',
          maxUploadBytes: 2 * 1024 * 1024,
          outputWidth: 600,
          outputHeight: 750,
          requireHrApproval: false,
          consentLine:
            'Your photo is used only for employee profiles, attendance cards, and team directories — never for facial recognition.',
        };
        let nextRatio = curPs.chinCropRatio;
        if (ps.chinCropRatio !== undefined) {
          const num = Number(ps.chinCropRatio);
          if (!Number.isFinite(num) || num < 0.35 || num > 1.5) {
            res.status(400).json({
              error: 'Chin crop ratio must be between 0.35 and 1.50 (default 0.70 ≈ 15 cm below chin)',
              code: 'INVALID_CHIN_CROP_RATIO',
            });
            return;
          }
          nextRatio = Number(num.toFixed(2));
        }
        existing.photoSettings = {
          ...curPs,
          chinCropRatio: nextRatio,
          requireHrApproval:
            ps.requireHrApproval !== undefined ? Boolean(ps.requireHrApproval) : curPs.requireHrApproval,
          ...(typeof ps.consentLine === 'string' && ps.consentLine.trim()
            ? { consentLine: ps.consentLine.trim() }
            : {}),
        };
      }
      if (attendanceWorkflow && typeof attendanceWorkflow === 'object') {
        const aw = attendanceWorkflow as Record<string, unknown>;
        const curAw = existing.attendanceWorkflow ?? {
          approvalStages: 2,
          fieldActivityApprover: 'ProjectManager' as const,
        };
        let nextStages: 1 | 2 = curAw.approvalStages;
        if (aw.approvalStages !== undefined) {
          const st = Number(aw.approvalStages);
          if (st !== 1 && st !== 2) {
            res.status(400).json({
              error: 'Attendance approval stages must be 1 or 2',
              code: 'INVALID_APPROVAL_STAGES',
            });
            return;
          }
          nextStages = st;
        }
        let nextApprover = curAw.fieldActivityApprover;
        if (aw.fieldActivityApprover !== undefined) {
          const appr = String(aw.fieldActivityApprover);
          if (appr !== 'ProjectManager' && appr !== 'ProjectAdmin' && appr !== 'HR') {
            res.status(400).json({
              error: 'Field activity approver must be ProjectManager, ProjectAdmin, or HR',
              code: 'INVALID_FIELD_ACTIVITY_APPROVER',
            });
            return;
          }
          nextApprover = appr;
        }
        existing.attendanceWorkflow = {
          approvalStages: nextStages,
          fieldActivityApprover: nextApprover,
        };
      }
      if (hideSoonBadges !== undefined) {
        existing.hideSoonBadges = Boolean(hideSoonBadges);
      }
      if (allowFutureBulkAttendance !== undefined) {
        existing.allowFutureBulkAttendance = Boolean(allowFutureBulkAttendance);
      }
      if (earlyCheckoutReasonMode !== undefined) {
        const mode = String(earlyCheckoutReasonMode);
        if (mode !== 'early_only' && mode !== 'always' && mode !== 'never') {
          res.status(400).json({
            error: 'earlyCheckoutReasonMode must be early_only, always, or never',
            code: 'INVALID_EARLY_CHECKOUT_MODE',
          });
          return;
        }
        existing.earlyCheckoutReasonMode = mode;
      }
      if (appealMaxDaysBack !== undefined) {
        const daysNum = Number(appealMaxDaysBack);
        if (!Number.isFinite(daysNum) || daysNum < 1 || daysNum > 90) {
          res.status(400).json({
            error: 'appealMaxDaysBack must be between 1 and 90 days',
            code: 'INVALID_APPEAL_MAX_DAYS',
          });
          return;
        }
        existing.appealMaxDaysBack = Math.round(daysNum);
      }
      if (appealTwoStageApproval !== undefined) {
        existing.appealTwoStageApproval = Boolean(appealTwoStageApproval);
      }
      if (allowedPunchSources !== undefined) {
        try {
          existing.allowedPunchSources = parseAllowedPunchSources(allowedPunchSources, existing.allowedPunchSources);
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Invalid allowedPunchSources',
            code: 'INVALID_PUNCH_SOURCES',
          });
          return;
        }
      }

      if (allowEmulatorPunches !== undefined) {
        existing.allowEmulatorPunches = Boolean(allowEmulatorPunches);
      }

      existing.updatedAtUtc = new Date().toISOString();
      await store.updateCompany(existing);
      await ctx.cache.invalidateCompany(existing.id).catch(() => undefined);
      await store.appendAudit({
        companyId: existing.id,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'companies.settings_updated',
        targetType: 'company',
        targetId: existing.id,
        summary: `Updated company profile and configuration for ${existing.name}`,
        before: beforeSnapshot,
        after: sanitizeProfileSnapshot(existing),
        reason: typeof reason === 'string' && reason.trim() ? reason.trim() : 'Company profile updated',
      });
      res.json(sanitizeCompanyForClient(existing));
    }),
  );

  router.post(
    '/companies/:companyId/logo',
    authMiddleware,
    requirePermission('companies:settings'),
    rawLogoBodyMiddleware,
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const p = req.principal!;
      if (p.role !== 'SuperAdmin' && p.companyId !== companyId) {
        res.status(403).json({ error: 'Cannot update logo for another company', code: 'TENANT_FORBIDDEN' });
        return;
      }
      const store = resolveStore();
      const existing = await store.getCompanyById(companyId);
      if (!existing) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }

      let uploadInput: { buffer: Buffer; originalName: string; declaredMimeType?: string };
      try {
        uploadInput = extractLogoUploadFromRequest(req);
      } catch (err) {
        if (err instanceof LogoValidationError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }

      let stored: Awaited<ReturnType<typeof processAndStoreCompanyLogo>>;
      try {
        stored = await processAndStoreCompanyLogo({
          companyId: existing.id,
          originalName: uploadInput.originalName,
          declaredMimeType: uploadInput.declaredMimeType,
          buffer: uploadInput.buffer,
          fileStorage: ctx.fileStorage,
        });
      } catch (err) {
        if (err instanceof LogoValidationError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        throw err;
      }

      const prevLogoFileId = existing.logoFileId;
      const prevVersion = existing.logoVersion ?? 0;

      if (prevLogoFileId) {
        const oldMeta = ctx.fileStorage.getMeta(prevLogoFileId);
        if (oldMeta && oldMeta.companyId === existing.id && oldMeta.purpose === 'company_logo') {
          await ctx.fileStorage.delete(oldMeta).catch(() => undefined);
        }
      }

      existing.logoFileId = stored.meta.id;
      existing.logoDataUrl = undefined;
      existing.logoVersion = prevVersion + 1;
      existing.updatedAtUtc = new Date().toISOString();

      await store.updateCompany(existing);
      await store.appendAudit({
        companyId: existing.id,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'companies.logo_updated',
        targetType: 'company',
        targetId: existing.id,
        summary: `Uploaded company logo (${stored.meta.mimeType}, ${stored.width}x${stored.height})`,
        before: { logoFileId: prevLogoFileId ?? null, logoVersion: prevVersion },
        after: {
          logoFileId: stored.meta.id,
          logoVersion: existing.logoVersion,
          mimeType: stored.meta.mimeType,
          sizeBytes: stored.meta.sizeBytes,
          width: stored.width,
          height: stored.height,
        },
        reason: 'Company logo updated',
      });

      res.json(sanitizeCompanyForClient(existing));
    }),
  );

  router.delete(
    '/companies/:companyId/logo',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const p = req.principal!;
      if (p.role !== 'SuperAdmin' && p.companyId !== companyId) {
        res.status(403).json({ error: 'Cannot remove logo for another company', code: 'TENANT_FORBIDDEN' });
        return;
      }
      const store = resolveStore();
      const existing = await store.getCompanyById(companyId);
      if (!existing) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }

      const prevLogoFileId = existing.logoFileId;
      const prevVersion = existing.logoVersion ?? 0;
      if (prevLogoFileId) {
        const oldMeta = ctx.fileStorage.getMeta(prevLogoFileId);
        if (oldMeta && oldMeta.companyId === existing.id && oldMeta.purpose === 'company_logo') {
          await ctx.fileStorage.delete(oldMeta).catch(() => undefined);
        }
      }

      existing.logoFileId = undefined;
      existing.logoDataUrl = undefined;
      existing.logoVersion = prevVersion + 1;
      existing.updatedAtUtc = new Date().toISOString();

      await store.updateCompany(existing);
      await store.appendAudit({
        companyId: existing.id,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'companies.logo_removed',
        targetType: 'company',
        targetId: existing.id,
        summary: `Removed company logo for ${existing.name}`,
        before: { logoFileId: prevLogoFileId ?? null, logoVersion: prevVersion },
        after: { logoFileId: null, logoVersion: existing.logoVersion },
        reason: 'Company logo removed',
      });

      res.json(sanitizeCompanyForClient(existing));
    }),
  );

  // --- Task N3: Roles & Permissions API ---
  router.get(
    '/company/roles-permissions',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      let roles = await store.listCompanyRoles(cid);
      if (!roles || roles.length === 0) {
        roles = createSeedRolesForCompany(cid);
        for (const r of roles) await store.createCompanyRole(r);
      }
      const existingMatrix = await store.getCompanyPermissionMatrix(cid);
      const sync = syncRolesAndMatrixWithCatalog({
        companyId: cid,
        roles,
        matrix: existingMatrix,
        modules: REGISTERED_MODULES,
        legacyRolePermissionsFn: rolePermissions,
      });
      for (const mr of sync.missingRoles) {
        await store.createCompanyRole(mr);
      }
      if (sync.matrixChanged) {
        await store.saveCompanyPermissionMatrix(sync.matrix);
      }
      roles = sync.roles;
      const matrix = sync.matrix;
      const pages = buildMatrixPagesFromModules(REGISTERED_MODULES);
      const [employees, sites] = await Promise.all([
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
      ]);
      const departments = Array.from(
        new Set(
          [
            ...employees.map((e) => (e.department || '').trim()),
            ...sites.map((s) => (s.department || '').trim()),
          ].filter(Boolean),
        ),
      ).sort((a, b) => a.localeCompare(b));
      const rolesWithCounts = roles.map((r) => ({
        ...r,
        accountsCount: employees.filter((e) => e.role === r.key).length,
      }));
      res.json({
        roles: rolesWithCounts,
        pages,
        cells: matrix.cells,
        departments,
        permissionVersion: matrix.permissionVersion,
      });
    }),
  );

  router.post(
    '/company/roles',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const b = req.body ?? {};
      const store = resolveStore();
      const key = String(b.key || b.nameEn || '').trim().replace(/\s+/g, '');
      const nameEn = String(b.nameEn || '').trim();
      if (!key || !nameEn) {
        res.status(400).json({ error: 'Role name and key are required', code: 'INVALID_ROLE' });
        return;
      }
      const existingRoles = await store.listCompanyRoles(cid);
      if (existingRoles.some((r) => r.key.toLowerCase() === key.toLowerCase())) {
        res.status(409).json({ error: `Role key "${key}" already exists`, code: 'DUPLICATE_ROLE_KEY' });
        return;
      }
      const nowIso = new Date().toISOString();
      const newRole: CompanyRole = {
        id: newCompanyRoleId(cid),
        companyId: cid,
        key,
        nameEn,
        nameAr: String(b.nameAr || '').trim(),
        description: String(b.description || '').trim(),
        color: b.color || 'indigo',
        icon: b.icon || 'shield',
        isSystem: false,
        isBuiltIn: false,
        projectScope: b.projectScope === 'all' ? 'all' : 'assigned',
        active: true,
        version: 1,
        lastChangedAtUtc: nowIso,
        lastChangedBy: p.userId,
        lastChangedByName: p.fullName,
        createdAtUtc: nowIso,
      };
      await store.createCompanyRole(newRole);

      const copyFromRoleKey = typeof b.copyFromRoleKey === 'string' ? b.copyFromRoleKey.trim() : '';
      const existingMatrix = await store.getCompanyPermissionMatrix(cid);
      const sync = syncRolesAndMatrixWithCatalog({
        companyId: cid,
        roles: [...existingRoles, newRole],
        matrix: existingMatrix,
        modules: REGISTERED_MODULES,
        legacyRolePermissionsFn: rolePermissions,
      });
      const matrix = sync.matrix;
      const pages = buildMatrixPagesFromModules(REGISTERED_MODULES);
      const clonedCells: Record<string, PageActionPermissions> = {};
      const sourceCells = copyFromRoleKey ? matrix.cells[copyFromRoleKey] : undefined;
      for (const pg of pages) {
        if (pg.superAdminOnly) {
          clonedCells[pg.pageId] = emptyPageActions(pg.extraActions);
        } else if (sourceCells?.[pg.pageId]) {
          clonedCells[pg.pageId] = {
            view: Boolean(sourceCells[pg.pageId].view),
            add: Boolean(sourceCells[pg.pageId].add),
            edit: Boolean(sourceCells[pg.pageId].edit),
            delete: Boolean(sourceCells[pg.pageId].delete),
            extras: { ...(sourceCells[pg.pageId].extras ?? {}) },
          };
        } else {
          clonedCells[pg.pageId] = emptyPageActions(pg.extraActions);
        }
      }
      matrix.cells[newRole.key] = clonedCells;
      matrix.version += 1;
      matrix.permissionVersion += 1;
      matrix.updatedAtUtc = nowIso;
      matrix.updatedBy = p.userId;
      matrix.updatedByName = p.fullName;
      await store.saveCompanyPermissionMatrix(matrix);

      res.status(201).json(newRole);
    }),
  );

  router.put(
    '/company/roles/:roleId',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const roleId = String(req.params.roleId || '');
      const store = resolveStore();
      const existing = await store.getCompanyRoleById(cid, roleId);
      if (!existing) {
        res.status(404).json({ error: 'Role not found', code: 'NOT_FOUND' });
        return;
      }
      const b = req.body ?? {};
      const nextProjectScope: 'all' | 'assigned' =
        b.dataScope?.projectScope === 'all' || b.dataScope?.projectScope === 'assigned'
          ? b.dataScope.projectScope
          : b.projectScope === 'all' || b.projectScope === 'assigned'
            ? b.projectScope
            : existing.projectScope;
      const nextDeptScope: 'all' | 'assigned' | 'specific' =
        b.dataScope?.departmentScope === 'all' ||
        b.dataScope?.departmentScope === 'assigned' ||
        b.dataScope?.departmentScope === 'specific'
          ? b.dataScope.departmentScope
          : existing.dataScope?.departmentScope ?? (nextProjectScope === 'all' ? 'all' : 'assigned');
      const nextAllowedDepts: string[] = Array.isArray(b.dataScope?.allowedDepartments)
        ? Array.from(new Set(b.dataScope.allowedDepartments.map((d: unknown) => String(d || '').trim()).filter(Boolean)))
        : existing.dataScope?.allowedDepartments ?? [];
      const nextSensitiveData =
        b.sensitiveData && typeof b.sensitiveData === 'object'
          ? {
              salaryPayroll: Boolean(b.sensitiveData.salaryPayroll),
              nationalId: Boolean(b.sensitiveData.nationalId),
              contactInfo: Boolean(b.sensitiveData.contactInfo),
              gpsLocation: Boolean(b.sensitiveData.gpsLocation),
              confidentialDocs: Boolean(b.sensitiveData.confidentialDocs),
            }
          : existing.sensitiveData;

      const updated: CompanyRole = {
        ...existing,
        nameEn: typeof b.nameEn === 'string' ? b.nameEn.trim() : existing.nameEn,
        nameAr: typeof b.nameAr === 'string' ? b.nameAr.trim() : existing.nameAr,
        description: typeof b.description === 'string' ? b.description.trim() : existing.description,
        color: b.color || existing.color,
        icon: b.icon || existing.icon,
        projectScope: nextProjectScope,
        dataScope: {
          projectScope: nextProjectScope,
          departmentScope: nextDeptScope,
          allowedDepartments: nextDeptScope === 'specific' ? nextAllowedDepts : [],
        },
        ...(nextSensitiveData ? { sensitiveData: nextSensitiveData } : {}),
        version: existing.version + 1,
        lastChangedAtUtc: new Date().toISOString(),
        lastChangedBy: p.userId,
        lastChangedByName: p.fullName,
      };
      await store.updateCompanyRole(updated);

      // Sync sensitiveData flags into permission matrix cells & bump permissionVersion when changed
      if (b.sensitiveData && typeof b.sensitiveData === 'object') {
        const matrix = await store.getCompanyPermissionMatrix(cid);
        if (matrix) {
          const rCells = matrix.cells[existing.key] ? { ...matrix.cells[existing.key] } : {};
          const setExtra = (pageId: string, key: string, val: boolean) => {
            if (!rCells[pageId]) return;
            rCells[pageId] = {
              ...rCells[pageId],
              ...(val ? { view: true } : {}),
              extras: { ...(rCells[pageId].extras ?? {}), [key]: val },
            };
          };
          setExtra('teams-employees-all', 'viewSensitiveId', Boolean(nextSensitiveData?.nationalId));
          setExtra('teams-employees-documents', 'viewSensitiveId', Boolean(nextSensitiveData?.nationalId));
          setExtra('teams-employees-all', 'unmaskPhone', Boolean(nextSensitiveData?.contactInfo));
          matrix.cells[existing.key] = rCells;
          matrix.version += 1;
          matrix.permissionVersion += 1;
          matrix.updatedAtUtc = new Date().toISOString();
          matrix.updatedBy = p.userId;
          matrix.updatedByName = p.fullName;
          await store.saveCompanyPermissionMatrix(matrix);
        }
      }

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'rbac.role_updated',
        targetType: 'company_role',
        targetId: updated.id,
        summary: `Updated role ${updated.key} scope and settings`,
      });
      res.json(updated);
    }),
  );

  router.patch(
    '/company/roles/:roleId/toggle',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const roleId = String(req.params.roleId || '');
      const active = Boolean(req.body?.active);
      const store = resolveStore();
      const existing = await store.getCompanyRoleById(cid, roleId);
      if (!existing) {
        res.status(404).json({ error: 'Role not found', code: 'NOT_FOUND' });
        return;
      }
      const updated: CompanyRole = {
        ...existing,
        active,
        version: existing.version + 1,
        lastChangedAtUtc: new Date().toISOString(),
        lastChangedBy: p.userId,
        lastChangedByName: p.fullName,
      };
      await store.updateCompanyRole(updated);
      res.json(updated);
    }),
  );

  router.delete(
    '/company/roles/:roleId',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const roleId = String(req.params.roleId || '');
      const store = resolveStore();
      const role = await store.getCompanyRoleById(cid, roleId);
      if (!role) {
        res.status(404).json({ error: 'Role not found', code: 'NOT_FOUND' });
        return;
      }
      if (role.isBuiltIn) {
        res.status(400).json({ error: 'Cannot delete built-in system role', code: 'BUILTIN_ROLE' });
        return;
      }
      const employees = await store.listEmployees(cid, '', '');
      const count = employees.filter((e) => e.role === role.key).length;
      if (count > 0) {
        res.status(400).json({ error: 'Cannot delete role with assigned accounts', code: 'ROLE_IN_USE' });
        return;
      }
      await store.deleteCompanyRole(cid, roleId);
      res.status(204).end();
    }),
  );

  router.get(
    '/company/roles/:roleId/users',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const roleId = String(req.params.roleId || '');
      const store = resolveStore();
      const role = await store.getCompanyRoleById(cid, roleId);
      if (!role) {
        res.status(404).json({ error: 'Role not found', code: 'NOT_FOUND' });
        return;
      }
      const employees = await store.listEmployees(cid, '', '');
      const matched = employees.filter((e) => e.role === role.key).map((e) => ({
        userId: e.userId,
        fullName: e.fullName,
        email: e.email,
        employeeCode: e.employeeCode,
      }));
      res.json({ users: matched });
    }),
  );

  router.put(
    '/company/permissions/cell',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const { roleKey, pageId, patch } = req.body ?? {};
      const store = resolveStore();
      let matrix = await store.getCompanyPermissionMatrix(cid);
      if (!matrix) {
        const roles = await store.listCompanyRoles(cid);
        const cells = buildDefaultMatrixCells({
          roleKeys: roles.map((r) => r.key),
          modules: REGISTERED_MODULES,
          legacyRolePermissionsFn: rolePermissions,
        });
        matrix = {
          id: `matrix-${cid}`,
          companyId: cid,
          version: 1,
          permissionVersion: 1,
          cells,
          updatedAtUtc: new Date().toISOString(),
        };
      }
      const pages = buildMatrixPagesFromModules(REGISTERED_MODULES);
      const pageDef = pages.find((pg) => pg.pageId === pageId);
      const prevCell = matrix.cells[roleKey]?.[pageId] || { view: false, add: false, edit: false, delete: false, extras: {} };
      const nextCell = normalizePageActionsWithToggleRules(prevCell, patch, pageDef?.extraActions ?? []);
      const lockoutErr = isLockoutProtectedCell(roleKey, pageId, nextCell);
      if (lockoutErr) {
        res.status(400).json({ error: lockoutErr, code: 'LOCKOUT_PROTECTION' });
        return;
      }
      if (!matrix.cells[roleKey]) matrix.cells[roleKey] = {};
      matrix.cells[roleKey][pageId] = nextCell;
      matrix.permissionVersion = (matrix.permissionVersion || 1) + 1;
      matrix.updatedAtUtc = new Date().toISOString();
      matrix.updatedBy = p.userId;
      matrix.updatedByName = p.fullName;
      await store.saveCompanyPermissionMatrix(matrix);
      await ctx.cache.invalidateCompany(cid).catch(() => undefined);
      res.json({ ok: true, permissionVersion: matrix.permissionVersion, cell: nextCell });
    }),
  );

  router.put(
    '/company/permissions/batch',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const roleKey = typeof req.body?.roleKey === 'string' ? req.body.roleKey.trim() : '';
      const pageIdsRaw: unknown[] = Array.isArray(req.body?.pageIds) ? req.body.pageIds : [];
      const selectAll = Boolean(req.body?.selectAll);
      if (!roleKey || pageIdsRaw.length === 0) {
        res.status(400).json({ error: 'roleKey and non-empty pageIds are required', code: 'VALIDATION_ERROR' });
        return;
      }

      const store = resolveStore();
      let matrix = await store.getCompanyPermissionMatrix(cid);
      if (!matrix) {
        const roles = await store.listCompanyRoles(cid);
        const cells = buildDefaultMatrixCells({
          roleKeys: roles.map((r) => r.key),
          modules: REGISTERED_MODULES,
          legacyRolePermissionsFn: rolePermissions,
        });
        matrix = {
          id: `matrix-${cid}`,
          companyId: cid,
          version: 1,
          permissionVersion: 1,
          cells,
          updatedAtUtc: new Date().toISOString(),
        };
      }

      const pages = buildMatrixPagesFromModules(REGISTERED_MODULES);
      const pageMap = new Map(pages.map((pg) => [pg.pageId, pg]));
      if (!matrix.cells[roleKey]) matrix.cells[roleKey] = {};

      const updatedCells: Record<string, PageActionPermissions> = {};
      const lockoutPreserved: string[] = [];

      for (const rawId of pageIdsRaw) {
        const pageId = String(rawId || '').trim();
        const pageDef = pageMap.get(pageId);
        if (!pageDef || pageDef.superAdminOnly) continue;

        const extras: Record<string, boolean> = {};
        for (const ex of pageDef.extraActions) {
          extras[ex.key] = selectAll;
        }
        let nextCell: PageActionPermissions = {
          view: selectAll,
          add: selectAll && Boolean(pageDef.addPermission),
          edit: selectAll && Boolean(pageDef.editPermission),
          delete: selectAll && Boolean(pageDef.deletePermission),
          extras,
        };

        if (isLockoutProtectedCell(roleKey, pageId, nextCell)) {
          nextCell = {
            ...nextCell,
            view: true,
            edit: true,
          };
          lockoutPreserved.push(pageId);
        }

        matrix.cells[roleKey][pageId] = nextCell;
        updatedCells[pageId] = nextCell;
      }

      matrix.permissionVersion = (matrix.permissionVersion || 1) + 1;
      matrix.updatedAtUtc = new Date().toISOString();
      matrix.updatedBy = p.userId;
      matrix.updatedByName = p.fullName;
      await store.saveCompanyPermissionMatrix(matrix);
      await ctx.cache.invalidateCompany(cid).catch(() => undefined);
      res.json({
        ok: true,
        permissionVersion: matrix.permissionVersion,
        updatedCells,
        lockoutPreserved,
      });
    }),
  );

  // --- Task N4: Shifts & Roster API ---
  router.get(
    '/company/shifts',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const store = resolveStore();
      const shifts = await store.listCompanyShifts(cid);
      res.json({ items: shifts });
    }),
  );

  router.post(
    '/company/shifts',
    authMiddleware,
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const b = req.body ?? {};
      const store = resolveStore();
      let parsedSources: CompanyShift['allowedPunchSources'];
      try {
        parsedSources = parseAllowedPunchSources(b.allowedPunchSources);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Invalid allowedPunchSources',
          code: 'INVALID_PUNCH_SOURCES',
        });
        return;
      }
      const shift: CompanyShift = {
        id: `shift-${uuidv7()}`,
        companyId: cid,
        code: String(b.code || '').trim().toUpperCase() || 'SHIFT',
        nameEn: String(b.nameEn || '').trim(),
        nameAr: String(b.nameAr || '').trim(),
        type: b.type === 'night' || b.type === 'flexible' ? b.type : 'day',
        startLocal: String(b.startLocal || '08:30'),
        endLocal: String(b.endLocal || '17:00'),
        crossMidnight: b.type === 'night' || Boolean(b.crossMidnight),
        graceMinutes: Number(b.graceMinutes) || 10,
        overtimeAllowed: b.overtimeAllowed !== false,
        ...(parsedSources ? { allowedPunchSources: parsedSources } : {}),
        effectiveFrom: String(b.effectiveFrom || new Date().toISOString().slice(0, 10)),
        workSiteId: typeof b.workSiteId === 'string' && b.workSiteId.trim() ? b.workSiteId.trim() : undefined,
        active: true,
        createdAtUtc: new Date().toISOString(),
      };
      await store.createCompanyShift(shift);
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'shifts.created',
        targetType: 'shift',
        targetId: shift.id,
        summary: `Created working shift "${shift.nameEn}" (${shift.startLocal} - ${shift.endLocal})`,
      });
      res.status(201).json(shift);
    }),
  );

  router.put(
    '/company/shifts/:shiftId',
    authMiddleware,
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const shiftId = String(req.params.shiftId || '');
      const store = resolveStore();
      const existing = await store.getCompanyShiftById(cid, shiftId);
      if (!existing) {
        res.status(404).json({ error: 'Shift not found', code: 'NOT_FOUND' });
        return;
      }
      const b = req.body ?? {};
      let parsedSources: CompanyShift['allowedPunchSources'] = existing.allowedPunchSources;
      if (b.allowedPunchSources !== undefined) {
        if (b.allowedPunchSources === null || (Array.isArray(b.allowedPunchSources) && b.allowedPunchSources.length === 0 && b.inherit === true)) {
          parsedSources = undefined;
        } else {
          try {
            parsedSources = parseAllowedPunchSources(b.allowedPunchSources, existing.allowedPunchSources);
          } catch (err) {
            res.status(400).json({
              error: err instanceof Error ? err.message : 'Invalid allowedPunchSources',
              code: 'INVALID_PUNCH_SOURCES',
            });
            return;
          }
        }
      }
      const updated: CompanyShift = {
        ...existing,
        code: typeof b.code === 'string' ? b.code.trim().toUpperCase() : existing.code,
        nameEn: typeof b.nameEn === 'string' ? b.nameEn.trim() : existing.nameEn,
        nameAr: typeof b.nameAr === 'string' ? b.nameAr.trim() : existing.nameAr,
        type: b.type || existing.type,
        startLocal: typeof b.startLocal === 'string' ? b.startLocal : existing.startLocal,
        endLocal: typeof b.endLocal === 'string' ? b.endLocal : existing.endLocal,
        crossMidnight: b.crossMidnight !== undefined ? Boolean(b.crossMidnight) : existing.crossMidnight,
        graceMinutes: b.graceMinutes !== undefined ? Number(b.graceMinutes) : existing.graceMinutes,
        overtimeAllowed: b.overtimeAllowed !== undefined ? Boolean(b.overtimeAllowed) : existing.overtimeAllowed,
        allowedPunchSources: parsedSources,
        workSiteId: b.workSiteId !== undefined ? (b.workSiteId ? String(b.workSiteId) : undefined) : existing.workSiteId,
        updatedAtUtc: new Date().toISOString(),
      };
      await store.updateCompanyShift(updated);
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'shifts.updated',
        targetType: 'shift',
        targetId: updated.id,
        summary: `Updated working shift "${updated.nameEn}"`,
      });
      res.json(updated);
    }),
  );

  router.delete(
    '/company/shifts/:shiftId',
    authMiddleware,
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const shiftId = String(req.params.shiftId || '');
      const store = resolveStore();
      const ok = await store.deleteCompanyShift(cid, shiftId);
      if (!ok) {
        res.status(404).json({ error: 'Shift not found', code: 'NOT_FOUND' });
        return;
      }
      res.status(204).end();
    }),
  );

  router.get(
    '/company/roster',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const month = typeof req.query.month === 'string' ? req.query.month : new Date().toISOString().slice(0, 7);
      const store = resolveStore();
      const assignments = await store.listShiftRoster(cid, month);
      const map: Record<string, Record<string, string>> = {};
      for (const a of assignments) {
        if (!map[a.employeeId]) map[a.employeeId] = {};
        map[a.employeeId][a.workDateLocal] = a.shiftCode;
      }
      res.json({ month, assignments: map });
    }),
  );

  router.post(
    '/company/roster',
    authMiddleware,
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const { employeeId, workDateLocal, shiftCode } = req.body ?? {};
      const store = resolveStore();
      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.id === employeeId || e.userId === employeeId);
      if (!emp) {
        res.status(404).json({ error: 'Employee not found', code: 'NOT_FOUND' });
        return;
      }
      const assignment: ShiftRosterAssignment = {
        id: `roster-${emp.id}-${workDateLocal}`,
        companyId: cid,
        employeeId: emp.id,
        employeeName: emp.fullName,
        shiftId: shiftCode,
        shiftCode: String(shiftCode || 'MORNING'),
        workDateLocal: String(workDateLocal),
        status: 'published',
        assignedBy: p.userId,
        assignedByName: p.fullName,
        updatedAtUtc: new Date().toISOString(),
      };
      await store.upsertShiftRoster(assignment);
      res.json(assignment);
    }),
  );

  router.post(
    '/company/roster/publish',
    authMiddleware,
    requirePermission('scheduling:write'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const month = String(req.body?.month || new Date().toISOString().slice(0, 7));
      const store = resolveStore();
      const assignments = await store.listShiftRoster(cid, month);
      for (const a of assignments) {
        await store.upsertShiftRoster({ ...a, status: 'published', updatedAtUtc: new Date().toISOString() });
      }
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'roster.published',
        targetType: 'roster',
        targetId: month,
        summary: `Published shift roster for month ${month} (${assignments.length} assignments)`,
      });
      res.json({ ok: true, publishedCount: assignments.length });
    }),
  );

  // =========================================================================
  // TASK R10: Per-company Document Vault (R2, Google Drive, OneDrive)
  // =========================================================================

  async function requireVaultAccess(
    req: RequestWithAuth,
    res: express.Response,
    companyId: string,
  ): Promise<Company | null> {
    const p = req.principal!;
    if (p.role !== 'SuperAdmin' && p.role !== 'CompanyAdmin') {
      res.status(403).json({
        error: 'Only SuperAdmin or CompanyAdmin can manage Document Vault settings',
        code: 'FORBIDDEN',
      });
      return null;
    }
    if (p.role === 'CompanyAdmin' && p.companyId !== companyId) {
      res.status(403).json({
        error: 'Cannot manage Document Vault settings for another company',
        code: 'TENANT_FORBIDDEN',
      });
      return null;
    }
    const company = await resolveStore().getCompanyById(companyId);
    if (!company) {
      res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
      return null;
    }
    if (!company.featureFlags?.documentVault) {
      res.status(403).json({
        error: 'Document Vault feature flag is disabled for this company',
        code: 'FEATURE_FLAG_DISABLED',
      });
      return null;
    }
    return company;
  }

  function parseVaultProviderParam(raw: string, res: express.Response): VaultProvider | null {
    const clean = String(raw || '').trim().toLowerCase() as VaultProvider;
    if (!VALID_VAULT_PROVIDERS.has(clean)) {
      res.status(400).json({
        error: 'Unsupported Document Vault provider. Expected builtin, r2, google_drive, or onedrive.',
        code: 'VALIDATION_ERROR',
      });
      return null;
    }
    return clean;
  }

  function sendVaultError(res: express.Response, err: unknown): void {
    if (err instanceof VaultProviderError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        provider: err.provider,
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Document Vault operation failed';
    res.status(500).json({ error: message, code: 'VAULT_ERROR' });
  }

  router.get(
    '/companies/:companyId/document-vault',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const company = await requireVaultAccess(req, res, companyId);
      if (!company) return;
      try {
        const overview = await ctx.documentVault.getOverview(company);
        const migration = ctx.documentVault.getMigrationStatus(company.id, overview.activeProvider);
        res.json({ ...overview, migration });
      } catch (err) {
        sendVaultError(res, err);
      }
    }),
  );

  router.put(
    '/companies/:companyId/document-vault/:provider',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const company = await requireVaultAccess(req, res, companyId);
      if (!company) return;
      const provider = parseVaultProviderParam(String(req.params.provider || ''), res);
      if (!provider) return;
      const p = req.principal!;
      try {
        const summary = await ctx.documentVault.saveProviderConfig({
          company,
          provider,
          body: (req.body ?? {}) as Record<string, unknown>,
          actorUserId: p.userId,
          actorRole: p.role,
          actorName: p.fullName,
        });
        const overview = await ctx.documentVault.getOverview(company);
        const migration = ctx.documentVault.getMigrationStatus(company.id, overview.activeProvider);
        res.json({ provider: summary, overview: { ...overview, migration } });
      } catch (err) {
        sendVaultError(res, err);
      }
    }),
  );

  router.post(
    '/companies/:companyId/document-vault/:provider/test',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const company = await requireVaultAccess(req, res, companyId);
      if (!company) return;
      const provider = parseVaultProviderParam(String(req.params.provider || ''), res);
      if (!provider) return;
      const p = req.principal!;
      try {
        const result = await ctx.documentVault.testProviderConnection({
          company,
          provider,
          actorUserId: p.userId,
          actorRole: p.role,
          actorName: p.fullName,
        });
        const overview = await ctx.documentVault.getOverview(company);
        const migration = ctx.documentVault.getMigrationStatus(company.id, overview.activeProvider);
        res.status(result.ok ? 200 : 422).json({
          ...result,
          overview: { ...overview, migration },
        });
      } catch (err) {
        sendVaultError(res, err);
      }
    }),
  );

  router.post(
    '/companies/:companyId/document-vault/:provider/activate',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const company = await requireVaultAccess(req, res, companyId);
      if (!company) return;
      const provider = parseVaultProviderParam(String(req.params.provider || ''), res);
      if (!provider) return;
      const p = req.principal!;
      try {
        const overview = await ctx.documentVault.activateProvider({
          company,
          provider,
          actorUserId: p.userId,
          actorRole: p.role,
          actorName: p.fullName,
        });
        const migration = ctx.documentVault.getMigrationStatus(company.id, overview.activeProvider);
        res.json({ ...overview, migration });
      } catch (err) {
        sendVaultError(res, err);
      }
    }),
  );

  router.delete(
    '/companies/:companyId/document-vault/:provider',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const company = await requireVaultAccess(req, res, companyId);
      if (!company) return;
      const provider = parseVaultProviderParam(String(req.params.provider || ''), res);
      if (!provider) return;
      const p = req.principal!;
      try {
        const overview = await ctx.documentVault.clearProviderConfig({
          company,
          provider,
          actorUserId: p.userId,
          actorRole: p.role,
        });
        const migration = ctx.documentVault.getMigrationStatus(company.id, overview.activeProvider);
        res.json({ ...overview, migration });
      } catch (err) {
        sendVaultError(res, err);
      }
    }),
  );

  router.get(
    '/companies/:companyId/document-vault/migration/status',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const company = await requireVaultAccess(req, res, companyId);
      if (!company) return;
      const overview = await ctx.documentVault.getOverview(company);
      res.json(ctx.documentVault.getMigrationStatus(company.id, overview.activeProvider));
    }),
  );

  router.post(
    '/companies/:companyId/document-vault/migration/start',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const company = await requireVaultAccess(req, res, companyId);
      if (!company) return;
      try {
        const job = await ctx.documentVault.startMigrationStub(company, req.principal!.fullName);
        res.status(202).json(job);
      } catch (err) {
        sendVaultError(res, err);
      }
    }),
  );

  // Task E6b: Personal Google Drive OAuth mode switching, connect, sharing & folder sync
  router.post(
    '/companies/:companyId/document-vault/google_drive/access-mode',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const company = await requireVaultAccess(req, res, companyId);
      if (!company) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawMode = String(body.accessMode || '').trim();
      if (rawMode !== 'app_files_only' && rawMode !== 'full_folder_access') {
        res.status(400).json({
          error: 'accessMode must be "app_files_only" or "full_folder_access".',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      const p = req.principal!;
      try {
        const result = await ctx.documentVault.switchGoogleDriveAccessMode({
          company,
          accessMode: rawMode as GoogleDriveAccessMode,
          rootFolderId: typeof body.rootFolderId === 'string' ? body.rootFolderId : undefined,
          actorUserId: p.userId,
          actorRole: p.role,
          actorName: p.fullName,
        });
        const migration = ctx.documentVault.getMigrationStatus(company.id, result.overview.activeProvider);
        res.json({
          provider: result.summary,
          overview: { ...result.overview, migration },
        });
      } catch (err) {
        sendVaultError(res, err);
      }
    }),
  );

  router.post(
    '/companies/:companyId/document-vault/google_drive/connect',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const company = await requireVaultAccess(req, res, companyId);
      if (!company) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const headerToken = String(req.headers['x-google-access-token'] || '').trim();
      const accessToken = String(body.accessToken || headerToken || '').trim();
      const rootFolderId = String(body.rootFolderId || '').trim();
      const rawMode = typeof body.accessMode === 'string' ? body.accessMode.trim() : '';
      const accessMode =
        rawMode === 'full_folder_access' || rawMode === 'app_files_only'
          ? (rawMode as GoogleDriveAccessMode)
          : undefined;
      const p = req.principal!;
      try {
        const result = await ctx.documentVault.connectPersonalGoogleDrive({
          company,
          accessToken,
          accessMode,
          rootFolderId,
          grantedScope: typeof body.grantedScope === 'string' ? body.grantedScope : undefined,
          connectedEmail: typeof body.connectedEmail === 'string' ? body.connectedEmail : undefined,
          syncIntervalMinutes: body.syncIntervalMinutes !== undefined ? Number(body.syncIntervalMinutes) : undefined,
          autoSyncEnabled: body.autoSyncEnabled !== undefined ? Boolean(body.autoSyncEnabled) : undefined,
          actorUserId: p.userId,
          actorRole: p.role,
          actorName: p.fullName,
        });
        const migration = ctx.documentVault.getMigrationStatus(company.id, result.overview.activeProvider);
        res.json({
          provider: result.summary,
          overview: { ...result.overview, migration },
          sharing: result.sharing,
        });
      } catch (err) {
        sendVaultError(res, err);
      }
    }),
  );

  router.get(
    '/companies/:companyId/document-vault/google_drive/sharing',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const company = await requireVaultAccess(req, res, companyId);
      if (!company) return;
      const overrideAccessToken = String(req.headers['x-google-access-token'] || '').trim() || undefined;
      try {
        const sharing = await ctx.documentVault.getPersonalGoogleDriveSharing({
          company,
          overrideAccessToken,
        });
        res.json(sharing);
      } catch (err) {
        sendVaultError(res, err);
      }
    }),
  );

  router.post(
    '/companies/:companyId/document-vault/google_drive/sync',
    authMiddleware,
    requirePermission('companies:settings'),
    asyncHandler(async (req, res) => {
      const companyId = String(req.params.companyId || '');
      const company = await requireVaultAccess(req, res, companyId);
      if (!company) return;
      const overrideAccessToken = String(req.headers['x-google-access-token'] || '').trim() || undefined;
      const p = req.principal!;
      try {
        const syncRes = await ctx.documentVault.syncPersonalGoogleDriveFolder({
          company,
          trigger: 'manual',
          actorUserId: p.userId,
          actorRole: p.role,
          actorName: p.fullName,
          overrideAccessToken,
        });
        const overview = await ctx.documentVault.getOverview(company);
        const migration = ctx.documentVault.getMigrationStatus(company.id, overview.activeProvider);
        res.json({
          ...syncRes,
          overview: { ...overview, migration },
        });
      } catch (err) {
        sendVaultError(res, err);
      }
    }),
  );

  return router;
}
