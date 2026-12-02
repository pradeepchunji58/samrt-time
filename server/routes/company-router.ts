import express from 'express';
import { processAndStoreCompanyLogo, LogoValidationError, MAX_COMPANY_LOGO_BYTES } from '../modules/company-logo.ts';
import type { AppContext } from '../app-context.ts';
import { defaultOnboardingConfig, withCompanyLogoUrl, type Company, type DataStore } from '../store.ts';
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
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[+\d\s()-]{5,32}$/;

function sanitizeProfileSnapshot(c: Company) {
  return {
    name: c.name,
    nameAr: c.nameAr ?? null,
    registrationNumber: c.registrationNumber ?? null,
    address: c.address ?? null,
    contactEmail: c.contactEmail ?? null,
    contactPhone: c.contactPhone ?? null,
    defaultTimezone: c.defaultTimezone,
    defaultLanguage: c.defaultLanguage,
    weekendDays: [...c.weekendDays],
    retentionDays: c.retentionDays,
    locationRetentionDays: c.locationRetentionDays ?? 30,
    enabledModules: [...c.enabledModules],
    logoFileId: c.logoFileId ?? null,
    logoVersion: c.logoVersion ?? 0,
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
      const companyCode = typeof req.query.companyCode === 'string' ? req.query.companyCode.trim().toLowerCase() : '';
      let company = companyCode ? await store.findCompanyBySlug(companyCode) : null;
      if (!company && !companyCode) {
        company = (await store.findCompanyBySlug('arabian-desert-ops')) || (await store.listCompanies())[0] || null;
      }
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const enriched = withCompanyLogoUrl(company);
      res.json({
        id: enriched.id,
        slug: enriched.slug,
        name: enriched.name,
        nameAr: enriched.nameAr,
        registrationNumber: enriched.registrationNumber,
        logoUrl: enriched.logoUrl,
        logoVersion: enriched.logoVersion ?? 0,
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
      const company = await resolveStore().getCompanyById(companyId);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      res.json(withCompanyLogoUrl(company));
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
        registrationNumber,
        address,
        contactEmail,
        contactPhone,
        defaultTimezone,
        defaultLanguage,
        weekendDays,
        retentionDays,
        locationRetentionDays,
        enabledModules,
        departments,
        defaultShift,
        signInPolicy,
        emailSettings,
        onboardingConfig,
        reason,
      } = body;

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
      existing.registrationNumber = nextRegNo;
      existing.address = nextAddress;
      existing.contactEmail = nextContactEmail;
      existing.contactPhone = nextContactPhone;
      existing.defaultTimezone = nextTimezone;
      existing.defaultLanguage = nextLanguage;
      existing.weekendDays = nextWeekendDays;
      existing.retentionDays = nextRetentionDays;
      existing.locationRetentionDays = nextLocationRetention;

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

      existing.updatedAtUtc = new Date().toISOString();
      await store.updateCompany(existing);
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
      res.json(withCompanyLogoUrl(existing));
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

      res.json(withCompanyLogoUrl(existing));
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

      res.json(withCompanyLogoUrl(existing));
    }),
  );

  return router;
}
