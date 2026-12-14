import express from 'express';
import type { AppContext } from '../app-context.ts';
import { VaultProviderError } from '../modules/document-vault.ts';
import { getAllowedProjectIds } from '../modules/identity.ts';
import {
  computeAssetFlags,
  defaultAssetCategoriesSeed,
  defaultAssetConfig,
  generateQrToken,
  newAssetId,
  parseCsvMatrix,
  renderAssetPattern,
  sanitizePublicAssetView,
  stripMonetaryFromActivity,
  stripMonetaryFromAssetDto,
  type AssetActivityRecord,
  type AssetAuditCycle,
  type AssetAuditEntry,
  type AssetCategory,
  type AssetColorToken,
  type AssetConfig,
  type AssetCustodyRecord,
  type AssetDocumentRecord,
  type AssetDocumentType,
  type AssetRequestRecord,
  type AssetRecord,
  type AssetServiceRecord,
  type AssetSparePart,
  type Contractor,
  type ProjectLocation,
  type QrFieldKey,
  type QrVisibilityTier,
  QR_FIELD_KEYS,
} from '../modules/assets.ts';
import {
  renderEmployeeCustodyFormPdf,
  renderGenericTableReportPdf,
} from '../modules/pdf-engine.ts';
import type { Company, DataStore, EmployeeRecord, WorkSite } from '../store.ts';
import type { RequestWithAuth } from './modules-router.ts';

export interface AssetsRouterDeps {
  ctx: AppContext;
  authMiddleware: express.RequestHandler;
  optionalSessionMiddleware: express.RequestHandler;
  requireModule: (moduleId: string) => express.RequestHandler;
  requirePermission: (permission: string) => express.RequestHandler;
  asyncHandler: (
    fn: (req: RequestWithAuth, res: express.Response, next: express.NextFunction) => Promise<void> | void,
  ) => express.RequestHandler;
  getStore?: () => DataStore;
}

const VALID_COLORS = new Set<AssetColorToken>([
  'red',
  'orange',
  'yellow',
  'emerald',
  'blue',
  'indigo',
  'amber',
  'slate',
  'rose',
  'teal',
]);
const VALID_QR_TIERS = new Set<QrVisibilityTier>(['anyone', 'logged_in', 'managers', 'admins']);
const qrRateBuckets = new Map<string, { count: number; windowStartMs: number }>();

function csvEscape(v: string | number | boolean | null | undefined): string {
  const s = v === null || v === undefined ? '' : String(v);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function hasPerm(p: { permissions: string[] }, code: string): boolean {
  return p.permissions.includes('*') || p.permissions.includes(code);
}

function extractIp(req: express.Request): string {
  const xff = req.headers['x-forwarded-for'];
  const first = typeof xff === 'string' ? xff.split(',')[0]?.trim() : '';
  return first || req.ip || req.socket?.remoteAddress || '127.0.0.1';
}

function checkPublicQrRateLimit(ip: string, nowMs = Date.now()): boolean {
  const key = `qr:${ip}`;
  const windowMs = 60_000;
  const maxReqs = 45;
  const rec = qrRateBuckets.get(key);
  if (!rec || nowMs - rec.windowStartMs > windowMs) {
    qrRateBuckets.set(key, { count: 1, windowStartMs: nowMs });
    return true;
  }
  rec.count += 1;
  return rec.count <= maxReqs;
}

function parseBase64Payload(raw: string, explicitMime?: string): { buffer: Buffer; mimeType: string } | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  let mime = String(explicitMime || '').trim().toLowerCase();
  let b64 = trimmed;
  const m = trimmed.match(/^data:([^;]+);base64,(.+)$/i);
  if (m) {
    if (!mime) mime = m[1].toLowerCase();
    b64 = m[2];
  }
  if (!mime) mime = 'application/octet-stream';
  return { buffer: Buffer.from(b64, 'base64'), mimeType: mime };
}

function extractQrTokenFromScannedInput(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const match = trimmed.match(/\/qr\/asset\/([A-Za-z0-9_-]+)/i);
  if (match) return match[1];
  return trimmed;
}

const assetsSetupInFlight = new WeakMap<
  DataStore,
  Map<string, Promise<{ config: AssetConfig; categories: AssetCategory[] }>>
>();

export async function ensureCompanyAssetsSetup(
  store: DataStore,
  companyId: string,
): Promise<{ config: AssetConfig; categories: AssetCategory[] }> {
  let byCompany = assetsSetupInFlight.get(store);
  if (!byCompany) {
    byCompany = new Map();
    assetsSetupInFlight.set(store, byCompany);
  }
  const existingPromise = byCompany.get(companyId);
  if (existingPromise) {
    return existingPromise;
  }
  const run = (async () => {
    let config = await store.getAssetConfig(companyId);
    if (!config) {
      config = defaultAssetConfig(companyId);
      await store.saveAssetConfig(config);
    }
    let categories = await store.listAssetCategories(companyId);
    if (categories.length === 0) {
      categories = defaultAssetCategoriesSeed(companyId);
      for (const c of categories) {
        await store.upsertAssetCategory(c);
      }
    }
    return { config, categories };
  })().finally(() => {
    byCompany?.delete(companyId);
  });
  byCompany.set(companyId, run);
  return run;
}

export async function generateUniqueAssetTag(
  store: DataStore,
  company: Company,
  config: AssetConfig,
  params: { categoryKey: string; projectCode?: string },
): Promise<{ tag: string; nextSeq: number }> {
  const existingTags = new Set((await store.listAssets(company.id)).map((a) => a.tag.trim().toUpperCase()));
  let seq = Math.max(1, config.nextTagSeq || 1);
  for (let i = 0; i < 500; i++) {
    const candidate = renderAssetPattern(config.tagPattern, {
      seq,
      categoryKey: params.categoryKey,
      projectCode: params.projectCode,
      companyCode: company.code || company.slug.slice(0, 4).toUpperCase(),
    });
    if (!existingTags.has(candidate.toUpperCase())) {
      return { tag: candidate, nextSeq: seq + 1 };
    }
    seq += 1;
  }
  return { tag: `AST-${Date.now()}`, nextSeq: seq + 1 };
}

export function generateNextHandoverNumber(
  company: Company,
  config: AssetConfig,
  projectCode?: string,
): { handoverNumber: string; nextSeq: number } {
  const seq = Math.max(1, config.nextHandoverSeq || 1);
  const handoverNumber = renderAssetPattern(config.handoverPattern, {
    seq,
    categoryKey: 'HO',
    projectCode,
    companyCode: company.code || company.slug.slice(0, 4).toUpperCase(),
  });
  return { handoverNumber, nextSeq: seq + 1 };
}

async function resolveEmployeeHandoverRevision(params: {
  store: DataStore;
  company: Company | null;
  config: AssetConfig;
  primaryEmployeeId: string;
  projectCode?: string;
}): Promise<{ baseFormNumber: string; revisionNumber: number; handoverNumber: string; nextSeq: number }> {
  const { store, company, config, primaryEmployeeId, projectCode } = params;
  const all = await store.listAssetCustodies(config.companyId);
  const empCustodies = all.filter((c) => c.primaryEmployeeId === primaryEmployeeId);
  let baseFormNumber = empCustodies.find((c) => c.baseFormNumber)?.baseFormNumber;
  if (!baseFormNumber && empCustodies.length > 0) {
    baseFormNumber = empCustodies[0].handoverNumber.replace(/-R\d+$/i, '');
  }
  let nextSeq = config.nextHandoverSeq;
  if (!baseFormNumber) {
    if (company) {
      const gen = generateNextHandoverNumber(company, config, projectCode);
      baseFormNumber = gen.handoverNumber;
      nextSeq = gen.nextSeq;
    } else {
      baseFormNumber = `HO-${Date.now()}`;
      nextSeq = (config.nextHandoverSeq || 1) + 1;
    }
  }
  const maxRev = empCustodies.reduce((m, c) => {
    const rev = typeof c.revisionNumber === 'number' ? c.revisionNumber : 1;
    return Math.max(m, rev);
  }, 0);
  const revisionNumber = empCustodies.length === 0 ? 1 : maxRev + 1;
  const handoverNumber = `${baseFormNumber}-R${revisionNumber}`;
  return { baseFormNumber, revisionNumber, handoverNumber, nextSeq };
}

function buildAssetDto(params: {
  asset: AssetRecord;
  config: AssetConfig;
  categoriesByKey: Map<string, AssetCategory>;
  sitesById: Map<string, WorkSite>;
  locationsById: Map<string, ProjectLocation>;
  activeCustody?: AssetCustodyRecord | null;
  canViewValue: boolean;
  canViewCustodian: boolean;
}) {
  const { asset, config, categoriesByKey, sitesById, locationsById, activeCustody, canViewValue, canViewCustodian } =
    params;
  const cat = categoriesByKey.get(asset.categoryKey) ?? categoriesByKey.get(asset.categoryId);
  const flags = computeAssetFlags(asset, config, cat);
  const site = asset.projectId ? sitesById.get(asset.projectId) : undefined;
  const loc = asset.locationId ? locationsById.get(asset.locationId) : undefined;

  const rawDto = {
    ...asset,
    currentBookValue: flags.currentBookValue,
    totalCostValue: flags.totalCostValue,
    missingBill: flags.missingBill,
    missingOracle: flags.missingOracle,
    warrantyStatus: flags.warrantyStatus,
    warrantyColorToken: flags.warrantyColorToken,
    daysToWarrantyExpiry: flags.daysToWarrantyExpiry,
    missingMandatoryDetails: flags.missingMandatoryDetails,
    missingFields: flags.missingFields,
    projectName: site?.name || '',
    projectCode: site?.code || '',
    locationName: loc?.name || '',
    locationType: loc?.type || '',
    activeCustody: canViewCustodian ? activeCustody ?? null : null,
  };
  return stripMonetaryFromAssetDto(rawDto, canViewValue);
}

export function createAssetsRouter(deps: AssetsRouterDeps): express.Router {
  const router = express.Router();
  const {
    ctx,
    authMiddleware,
    optionalSessionMiddleware,
    requireModule,
    requirePermission,
    asyncHandler,
  } = deps;
  const resolveStore = deps.getStore ?? ctx.getStore;

  async function logAssetActivity(
    store: DataStore,
    params: {
      companyId: string;
      assetId: string;
      assetTag: string;
      action: string;
      summary: string;
      actorUserId: string;
      actorName: string;
      actorRole: string;
      hasMonetaryMeta?: boolean;
      meta?: Record<string, unknown>;
    },
  ) {
    const act: AssetActivityRecord = {
      id: newAssetId('aact'),
      companyId: params.companyId,
      assetId: params.assetId,
      assetTag: params.assetTag,
      action: params.action,
      summary: params.summary,
      actorUserId: params.actorUserId,
      actorName: params.actorName,
      actorRole: params.actorRole,
      ...(params.hasMonetaryMeta ? { hasMonetaryMeta: true } : {}),
      ...(params.meta ? { meta: params.meta } : {}),
      createdAtUtc: new Date().toISOString(),
    };
    await store.appendAssetActivity(act);
  }

  async function ensureActiveAuditCycle(store: DataStore, companyId: string, actorUserId: string, actorName: string) {
    const cycles = await store.listAssetAuditCycles(companyId);
    let active = cycles.find((c) => c.status === 'active');
    const assets = (await store.listAssets(companyId)).filter((a) => a.status !== 'Disposed');
    if (!active) {
      const today = new Date();
      const end = new Date(today.getTime() + 30 * 86400_000);
      active = {
        id: newAssetId('acyc'),
        companyId,
        name: `Audit Cycle ${today.toISOString().slice(0, 7)}`,
        cadence: '1_month',
        startDate: today.toISOString().slice(0, 10),
        endDate: end.toISOString().slice(0, 10),
        status: 'active',
        createdBy: actorUserId,
        createdByName: actorName,
        createdAtUtc: today.toISOString(),
      };
      await store.upsertAssetAuditCycle(active);
    }
    const existingEntries = await store.listAssetAuditEntries(companyId, active.id);
    const byAssetId = new Set(existingEntries.map((e) => e.assetId));
    const nowIso = new Date().toISOString();
    for (const a of assets) {
      if (!byAssetId.has(a.id)) {
        const entry: AssetAuditEntry = {
          id: newAssetId('aaud'),
          companyId,
          cycleId: active.id,
          assetId: a.id,
          assetTag: a.tag,
          projectId: a.projectId,
          locationId: a.locationId,
          status: 'pending',
          updatedAtUtc: nowIso,
        };
        await store.upsertAssetAuditEntry(entry);
        existingEntries.push(entry);
      }
    }
    return { activeCycle: active, allCycles: cycles.length ? cycles : [active], entries: existingEntries };
  }

  // =========================================================================
  // TASK A5: Public Unauthenticated / Role-Tiered Asset QR Endpoint
  // =========================================================================
  router.get(
    '/public/assets/qr/:token',
    optionalSessionMiddleware,
    asyncHandler(async (req, res) => {
      const ip = extractIp(req);
      if (!checkPublicQrRateLimit(ip)) {
        res.status(429).json({ available: false, error: 'Too many requests, retry shortly', code: 'RATE_LIMITED' });
        return;
      }

      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'no-store');

      const token = String(req.params.token || '').trim();
      if (!token) {
        res.status(404).json({ available: false, error: 'Asset QR code unavailable', code: 'QR_UNAVAILABLE' });
        return;
      }

      const store = resolveStore();
      const asset = await store.findAssetByQrToken(token);
      if (!asset || asset.qrDisabled) {
        // Uniform unavailable response — never distinguish missing token vs disabled
        res.status(404).json({ available: false, error: 'Asset QR code unavailable', code: 'QR_UNAVAILABLE' });
        return;
      }

      const [company, { config, categories }, sites, locations, custodies] = await Promise.all([
        store.getCompanyById(asset.companyId),
        ensureCompanyAssetsSetup(store, asset.companyId),
        store.listWorkSites(asset.companyId),
        store.listProjectLocations(asset.companyId),
        store.listAssetCustodies(asset.companyId, asset.id),
      ]);

      const cat = categories.find((c) => c.key === asset.categoryKey || c.id === asset.categoryId);
      const flags = computeAssetFlags(asset, config, cat);
      const site = sites.find((s) => s.id === asset.projectId);
      const loc = locations.find((l) => l.id === asset.locationId);
      const activeCustody = custodies.find((c) => c.status === 'active') ?? null;

      const principal = req.principal;
      const sameCompany = Boolean(principal && principal.activeCompanyId === asset.companyId);
      const viewer = {
        isAuthenticated: Boolean(principal),
        role: principal?.role,
        permissions: principal?.permissions,
        canViewValue: Boolean(principal && sameCompany && hasPerm(principal, 'assets:view_value')),
        canViewCustodian: Boolean(principal && sameCompany && hasPerm(principal, 'assets:view_custodian')),
        sameCompany,
      };

      const payload = sanitizePublicAssetView({
        asset,
        flags,
        config,
        companyName: company?.name || '',
        projectName: site?.name || '',
        locationName: loc?.name || '',
        activeCustody,
        viewer,
      });

      // Record scan activity & increment count without mutating updatedAtUtc
      asset.qrScanCount = (asset.qrScanCount || 0) + 1;
      await store.upsertAsset(asset);
      await logAssetActivity(store, {
        companyId: asset.companyId,
        assetId: asset.id,
        assetTag: asset.tag,
        action: 'assets.qr_scanned',
        summary: `QR code scanned (${viewer.isAuthenticated ? 'signed-in' : 'public'})`,
        actorUserId: principal?.userId || 'public',
        actorName: principal?.fullName || 'Public QR Visitor',
        actorRole: principal?.role || 'Public',
        meta: { viewerAuthenticated: viewer.isAuthenticated, ipHash: ip.slice(0, 8) },
      });

      res.json(payload);
    }),
  );

  // =========================================================================
  // TASK A1: Configuration, Categories, Project Locations & Contractors
  // =========================================================================
  router.get(
    '/assets/config',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const [{ config, categories }, allLocations, contractors, employees, sites] = await Promise.all([
        ensureCompanyAssetsSetup(store, cid),
        store.listProjectLocations(cid),
        store.listContractors(cid),
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const locations = allowedProjects
        ? allLocations.filter((l) => allowedProjects.has(l.projectId))
        : allLocations;
      const visibleSites = allowedProjects ? sites.filter((s) => allowedProjects.has(s.id)) : sites;
      res.json({
        config,
        categories,
        locations,
        contractors,
        projects: visibleSites.map((s) => ({ id: s.id, code: s.code || '', name: s.name, nameAr: s.nameAr || '' })),
      });
    }),
  );

  router.put(
    '/assets/config',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:config'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const { config: existing } = await ensureCompanyAssetsSetup(store, cid);
      const b = (req.body ?? {}) as Record<string, unknown>;
      const nowIso = new Date().toISOString();

      const next: AssetConfig = {
        ...existing,
        updatedBy: p.userId,
        updatedByName: p.fullName,
        updatedAtUtc: nowIso,
      };

      if (typeof b.tagPattern === 'string' && b.tagPattern.trim()) {
        next.tagPattern = b.tagPattern.trim().slice(0, 64);
      }
      if (typeof b.handoverPattern === 'string' && b.handoverPattern.trim()) {
        next.handoverPattern = b.handoverPattern.trim().slice(0, 64);
      }
      if (typeof b.salvageValuePct === 'number' && Number.isFinite(b.salvageValuePct)) {
        next.salvageValuePct = Math.max(0, Math.min(90, Number(b.salvageValuePct)));
      }
      if (b.projectMovePolicy === 'block' || b.projectMovePolicy === 'ask_reason') {
        next.projectMovePolicy = b.projectMovePolicy;
      }
      if (Array.isArray(b.customClasses)) {
        next.customClasses = Array.from(new Set(b.customClasses.map((x) => String(x).trim()).filter(Boolean)));
      }
      if (Array.isArray(b.customConditions)) {
        next.customConditions = Array.from(new Set(b.customConditions.map((x) => String(x).trim()).filter(Boolean)));
      }
      if (Array.isArray(b.customStatuses)) {
        next.customStatuses = Array.from(new Set(b.customStatuses.map((x) => String(x).trim()).filter(Boolean)));
      }
      if (Array.isArray(b.vendors)) {
        next.vendors = Array.from(new Set(b.vendors.map((x) => String(x).trim()).filter(Boolean)));
      }
      if (b.warrantyTiers && typeof b.warrantyTiers === 'object') {
        const wt = b.warrantyTiers as Record<string, unknown>;
        const crit = Number(wt.criticalDays ?? existing.warrantyTiers.criticalDays);
        const warn = Number(wt.warningDays ?? existing.warrantyTiers.warningDays);
        const notc = Number(wt.noticeDays ?? existing.warrantyTiers.noticeDays);
        next.warrantyTiers = {
          criticalDays: Number.isFinite(crit) && crit >= 1 ? Math.round(crit) : existing.warrantyTiers.criticalDays,
          warningDays: Number.isFinite(warn) && warn >= 1 ? Math.round(warn) : existing.warrantyTiers.warningDays,
          noticeDays: Number.isFinite(notc) && notc >= 1 ? Math.round(notc) : existing.warrantyTiers.noticeDays,
          criticalColor: VALID_COLORS.has(wt.criticalColor as AssetColorToken)
            ? (wt.criticalColor as AssetColorToken)
            : existing.warrantyTiers.criticalColor,
          warningColor: VALID_COLORS.has(wt.warningColor as AssetColorToken)
            ? (wt.warningColor as AssetColorToken)
            : existing.warrantyTiers.warningColor,
          noticeColor: VALID_COLORS.has(wt.noticeColor as AssetColorToken)
            ? (wt.noticeColor as AssetColorToken)
            : existing.warrantyTiers.noticeColor,
          expiredColor: VALID_COLORS.has(wt.expiredColor as AssetColorToken)
            ? (wt.expiredColor as AssetColorToken)
            : existing.warrantyTiers.expiredColor,
          validColor: VALID_COLORS.has(wt.validColor as AssetColorToken)
            ? (wt.validColor as AssetColorToken)
            : existing.warrantyTiers.validColor,
        };
      }

      if (b.qrVisibility !== undefined || b.qrShowPublicCompanyBrand !== undefined || b.handoverTemplate !== undefined) {
        if (!hasPerm(p, 'assets:manage_qr_visibility') && !hasPerm(p, 'assets:config')) {
          res.status(403).json({ error: 'Permission denied to modify QR visibility or handover templates', code: 'FORBIDDEN' });
          return;
        }
        if (b.qrVisibility && typeof b.qrVisibility === 'object') {
          const incoming = b.qrVisibility as Record<string, unknown>;
          const updatedVis = { ...existing.qrVisibility };
          for (const key of QR_FIELD_KEYS) {
            const val = incoming[key] as QrVisibilityTier;
            if (VALID_QR_TIERS.has(val)) {
              updatedVis[key as QrFieldKey] = val;
            }
          }
          next.qrVisibility = updatedVis;
        }
        if (typeof b.qrShowPublicCompanyBrand === 'boolean') {
          next.qrShowPublicCompanyBrand = b.qrShowPublicCompanyBrand;
        }
        if (b.handoverTemplate && typeof b.handoverTemplate === 'object') {
          const ht = b.handoverTemplate as Record<string, unknown>;
          const prevSnap = {
            version: existing.handoverTemplate.version,
            assetsPerPage: (existing.handoverTemplate.assetsPerPage === 6 ? 6 : 8) as 6 | 8,
            orientation: existing.handoverTemplate.orientation,
            showRemarksColumn: existing.handoverTemplate.showRemarksColumn,
            showValueColumn: existing.handoverTemplate.showValueColumn,
            showSignatureSection: existing.handoverTemplate.showSignatureSection,
            headerTitleEn: existing.handoverTemplate.headerTitleEn,
            headerTitleAr: existing.handoverTemplate.headerTitleAr,
            termsEn: existing.handoverTemplate.termsEn,
            termsAr: existing.handoverTemplate.termsAr,
            footerNoteEn: existing.handoverTemplate.footerNoteEn,
            footerNoteAr: existing.handoverTemplate.footerNoteAr,
            savedAtUtc: existing.updatedAtUtc,
            savedBy: existing.updatedBy || p.userId,
            savedByName: existing.updatedByName || p.fullName,
          };
          next.handoverTemplate = {
            version: (existing.handoverTemplate.version || 1) + 1,
            assetsPerPage: Number(ht.assetsPerPage) === 6 ? 6 : 8,
            orientation: ht.orientation === 'landscape' ? 'landscape' : 'portrait',
            showRemarksColumn:
              ht.showRemarksColumn === 'always' || ht.showRemarksColumn === 'never' ? ht.showRemarksColumn : 'auto',
            showValueColumn: ht.showValueColumn !== false,
            showSignatureSection: ht.showSignatureSection !== false,
            headerTitleEn:
              typeof ht.headerTitleEn === 'string' && ht.headerTitleEn.trim()
                ? ht.headerTitleEn.trim()
                : existing.handoverTemplate.headerTitleEn,
            headerTitleAr:
              typeof ht.headerTitleAr === 'string' && ht.headerTitleAr.trim()
                ? ht.headerTitleAr.trim()
                : existing.handoverTemplate.headerTitleAr,
            termsEn: typeof ht.termsEn === 'string' ? ht.termsEn : existing.handoverTemplate.termsEn,
            termsAr: typeof ht.termsAr === 'string' ? ht.termsAr : existing.handoverTemplate.termsAr,
            footerNoteEn:
              typeof ht.footerNoteEn === 'string' ? ht.footerNoteEn : existing.handoverTemplate.footerNoteEn,
            footerNoteAr:
              typeof ht.footerNoteAr === 'string' ? ht.footerNoteAr : existing.handoverTemplate.footerNoteAr,
            history: [prevSnap, ...(existing.handoverTemplate.history || [])].slice(0, 20),
          };
        }
      }

      await store.saveAssetConfig(next);
      await logAssetActivity(store, {
        companyId: cid,
        assetId: next.id,
        assetTag: 'CONFIG',
        action: b.qrVisibility ? 'assets.qr_visibility_updated' : 'assets.config_updated',
        summary: b.qrVisibility
          ? 'Updated Asset QR field visibility configuration'
          : b.handoverTemplate
            ? `Updated Handover Template (v${next.handoverTemplate.version})`
            : 'Updated Assets module configuration',
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'assets.config_updated',
        targetType: 'asset_config',
        targetId: next.id,
        summary: 'Updated Assets configuration',
      });

      res.json({ config: next });
    }),
  );

  // Categories
  router.get(
    '/assets/categories',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const { categories } = await ensureCompanyAssetsSetup(resolveStore(), req.principal!.activeCompanyId);
      res.json({ items: categories });
    }),
  );

  router.post(
    '/assets/categories',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:config'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const { categories } = await ensureCompanyAssetsSetup(store, cid);
      const b = (req.body ?? {}) as Record<string, unknown>;
      const key = String(b.key || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      const nameEn = String(b.nameEn || '').trim();
      if (!key || !nameEn) {
        res.status(400).json({ error: 'Category key and English name are required', code: 'VALIDATION_ERROR' });
        return;
      }
      if (categories.some((c) => c.key === key)) {
        res.status(409).json({ error: `Category key "${key}" already exists`, code: 'DUPLICATE_CATEGORY' });
        return;
      }
      const nowIso = new Date().toISOString();
      const cat: AssetCategory = {
        id: newAssetId('acat'),
        companyId: cid,
        key,
        nameEn,
        nameAr: String(b.nameAr || nameEn).trim(),
        defaultClass: String(b.defaultClass || 'Movable').trim(),
        usefulLifeMonths: Math.max(1, Number(b.usefulLifeMonths || 36)),
        specFields: Array.isArray(b.specFields) ? (b.specFields as AssetCategory['specFields']) : [],
        active: b.active !== false,
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };
      await store.upsertAssetCategory(cat);
      await logAssetActivity(store, {
        companyId: cid,
        assetId: cat.id,
        assetTag: cat.key,
        action: 'assets.category_created',
        summary: `Created category ${cat.nameEn} (${cat.key})`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      res.status(201).json(cat);
    }),
  );

  router.put(
    '/assets/categories/:id',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:config'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const { categories } = await ensureCompanyAssetsSetup(store, cid);
      const existing = categories.find((c) => c.id === id);
      if (!existing) {
        res.status(404).json({ error: 'Category not found', code: 'NOT_FOUND' });
        return;
      }
      const b = (req.body ?? {}) as Record<string, unknown>;
      const updated: AssetCategory = {
        ...existing,
        nameEn: typeof b.nameEn === 'string' && b.nameEn.trim() ? b.nameEn.trim() : existing.nameEn,
        nameAr: typeof b.nameAr === 'string' && b.nameAr.trim() ? b.nameAr.trim() : existing.nameAr,
        defaultClass: typeof b.defaultClass === 'string' && b.defaultClass.trim() ? b.defaultClass.trim() : existing.defaultClass,
        usefulLifeMonths:
          typeof b.usefulLifeMonths === 'number' && b.usefulLifeMonths >= 1
            ? Math.round(b.usefulLifeMonths)
            : existing.usefulLifeMonths,
        specFields: Array.isArray(b.specFields) ? (b.specFields as AssetCategory['specFields']) : existing.specFields,
        active: typeof b.active === 'boolean' ? b.active : existing.active,
        updatedAtUtc: new Date().toISOString(),
      };
      await store.upsertAssetCategory(updated);
      res.json(updated);
    }),
  );

  router.delete(
    '/assets/categories/:id',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:config'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const assets = await store.listAssets(cid);
      const categories = await store.listAssetCategories(cid);
      const target = categories.find((c) => c.id === id);
      if (!target) {
        res.status(404).json({ error: 'Category not found', code: 'NOT_FOUND' });
        return;
      }
      if (assets.some((a) => a.categoryId === id || a.categoryKey === target.key)) {
        res.status(409).json({ error: 'Cannot delete category referenced by assets', code: 'CATEGORY_IN_USE' });
        return;
      }
      await store.deleteAssetCategory(cid, id);
      res.status(204).end();
    }),
  );

  // Project Locations (strictly linked to existing WorkSite)
  router.get(
    '/assets/locations',
    authMiddleware,
    requireModule('assets'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!hasPerm(p, 'assets:read') && !hasPerm(p, 'worksites:read')) {
        res.status(403).json({ error: 'Insufficient permissions', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const projectId = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : undefined;
      const [locs, employees] = await Promise.all([
        store.listProjectLocations(cid, projectId),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const items = allowedProjects ? locs.filter((l) => allowedProjects.has(l.projectId)) : locs;
      res.json({ items });
    }),
  );

  router.post(
    '/assets/locations',
    authMiddleware,
    requireModule('assets'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!hasPerm(p, 'assets:config') && !hasPerm(p, 'worksites:write')) {
        res.status(403).json({ error: 'Insufficient permissions', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const b = (req.body ?? {}) as Record<string, unknown>;
      const projectId = String(b.projectId || '').trim();
      const name = String(b.name || '').trim();
      const locType = b.type === 'camp' ? 'camp' : b.type === 'site' ? 'site' : null;
      if (!projectId || !name || !locType) {
        res.status(400).json({ error: 'projectId, type (camp|site), and location name are required', code: 'VALIDATION_ERROR' });
        return;
      }
      const [site, employees] = await Promise.all([
        store.getWorkSiteById(cid, projectId),
        store.listEmployees(cid, '', ''),
      ]);
      if (!site) {
        res.status(400).json({ error: 'Location must be linked to an existing project (Work Site)', code: 'INVALID_PROJECT' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const nowIso = new Date().toISOString();
      const loc: ProjectLocation = {
        id: newAssetId('ploc'),
        companyId: cid,
        projectId,
        type: locType,
        name,
        ...(typeof b.nameAr === 'string' && b.nameAr.trim() ? { nameAr: b.nameAr.trim() } : {}),
        ...(typeof b.code === 'string' && b.code.trim() ? { code: b.code.trim().toUpperCase() } : {}),
        ...(typeof b.address === 'string' && b.address.trim() ? { address: b.address.trim() } : {}),
        ...(typeof b.notes === 'string' && b.notes.trim() ? { notes: b.notes.trim() } : {}),
        active: b.active !== false,
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };
      await store.upsertProjectLocation(loc);
      await logAssetActivity(store, {
        companyId: cid,
        assetId: loc.id,
        assetTag: loc.code || loc.name,
        action: 'assets.location_created',
        summary: `Added ${loc.type} location "${loc.name}" under project "${site.name}"`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      res.status(201).json(loc);
    }),
  );

  router.put(
    '/assets/locations/:id',
    authMiddleware,
    requireModule('assets'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!hasPerm(p, 'assets:config') && !hasPerm(p, 'worksites:write')) {
        res.status(403).json({ error: 'Insufficient permissions', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [locs, employees] = await Promise.all([
        store.listProjectLocations(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const existing = locs.find((l) => l.id === id);
      if (!existing) {
        res.status(404).json({ error: 'Location not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(existing.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const b = (req.body ?? {}) as Record<string, unknown>;
      const updated: ProjectLocation = {
        ...existing,
        type: b.type === 'camp' ? 'camp' : b.type === 'site' ? 'site' : existing.type,
        name: typeof b.name === 'string' && b.name.trim() ? b.name.trim() : existing.name,
        nameAr: typeof b.nameAr === 'string' ? b.nameAr.trim() || undefined : existing.nameAr,
        code: typeof b.code === 'string' ? b.code.trim().toUpperCase() || undefined : existing.code,
        address: typeof b.address === 'string' ? b.address.trim() || undefined : existing.address,
        notes: typeof b.notes === 'string' ? b.notes.trim() || undefined : existing.notes,
        active: typeof b.active === 'boolean' ? b.active : existing.active,
        updatedAtUtc: new Date().toISOString(),
      };
      await store.upsertProjectLocation(updated);
      res.json(updated);
    }),
  );

  router.delete(
    '/assets/locations/:id',
    authMiddleware,
    requireModule('assets'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!hasPerm(p, 'assets:config') && !hasPerm(p, 'worksites:write')) {
        res.status(403).json({ error: 'Insufficient permissions', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [locs, assets] = await Promise.all([
        store.listProjectLocations(cid),
        store.listAssets(cid),
      ]);
      if (!locs.some((l) => l.id === id)) {
        res.status(404).json({ error: 'Location not found', code: 'NOT_FOUND' });
        return;
      }
      if (assets.some((a) => a.locationId === id)) {
        res.status(409).json({ error: 'Location is referenced by existing assets', code: 'LOCATION_IN_USE' });
        return;
      }
      await store.deleteProjectLocation(cid, id);
      res.status(204).end();
    }),
  );

  // Contractors
  router.get(
    '/assets/contractors',
    authMiddleware,
    requireModule('assets'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!hasPerm(p, 'assets:read') && !hasPerm(p, 'employees:read')) {
        res.status(403).json({ error: 'Insufficient permissions', code: 'FORBIDDEN' });
        return;
      }
      const items = await resolveStore().listContractors(p.activeCompanyId);
      res.json({ items });
    }),
  );

  router.post(
    '/assets/contractors',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:config'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const b = (req.body ?? {}) as Record<string, unknown>;
      const companyName = String(b.companyName || '').trim();
      if (!companyName) {
        res.status(400).json({ error: 'Contractor company name is required', code: 'VALIDATION_ERROR' });
        return;
      }
      const nowIso = new Date().toISOString();
      const contractor: Contractor = {
        id: newAssetId('cntr'),
        companyId: cid,
        companyName,
        ...(typeof b.contactPerson === 'string' && b.contactPerson.trim() ? { contactPerson: b.contactPerson.trim() } : {}),
        ...(typeof b.phone === 'string' && b.phone.trim() ? { phone: b.phone.trim() } : {}),
        ...(typeof b.email === 'string' && b.email.trim() ? { email: b.email.trim() } : {}),
        ...(typeof b.contractNumber === 'string' && b.contractNumber.trim() ? { contractNumber: b.contractNumber.trim() } : {}),
        ...(typeof b.contractStart === 'string' && b.contractStart.trim() ? { contractStart: b.contractStart.trim() } : {}),
        ...(typeof b.contractExpiry === 'string' && b.contractExpiry.trim() ? { contractExpiry: b.contractExpiry.trim() } : {}),
        ...(typeof b.notes === 'string' && b.notes.trim() ? { notes: b.notes.trim() } : {}),
        active: b.active !== false,
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };
      await resolveStore().upsertContractor(contractor);
      res.status(201).json(contractor);
    }),
  );

  router.put(
    '/assets/contractors/:id',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:config'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const existing = (await store.listContractors(cid)).find((c) => c.id === id);
      if (!existing) {
        res.status(404).json({ error: 'Contractor not found', code: 'NOT_FOUND' });
        return;
      }
      const b = (req.body ?? {}) as Record<string, unknown>;
      const updated: Contractor = {
        ...existing,
        companyName: typeof b.companyName === 'string' && b.companyName.trim() ? b.companyName.trim() : existing.companyName,
        contactPerson: typeof b.contactPerson === 'string' ? b.contactPerson.trim() || undefined : existing.contactPerson,
        phone: typeof b.phone === 'string' ? b.phone.trim() || undefined : existing.phone,
        email: typeof b.email === 'string' ? b.email.trim() || undefined : existing.email,
        contractNumber: typeof b.contractNumber === 'string' ? b.contractNumber.trim() || undefined : existing.contractNumber,
        contractStart: typeof b.contractStart === 'string' ? b.contractStart.trim() || undefined : existing.contractStart,
        contractExpiry: typeof b.contractExpiry === 'string' ? b.contractExpiry.trim() || undefined : existing.contractExpiry,
        notes: typeof b.notes === 'string' ? b.notes.trim() || undefined : existing.notes,
        active: typeof b.active === 'boolean' ? b.active : existing.active,
        updatedAtUtc: new Date().toISOString(),
      };
      await store.upsertContractor(updated);
      res.json(updated);
    }),
  );

  router.delete(
    '/assets/contractors/:id',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:config'),
    asyncHandler(async (req, res) => {
      const cid = req.principal!.activeCompanyId;
      const id = String(req.params.id || '');
      const ok = await resolveStore().deleteContractor(cid, id);
      if (!ok) {
        res.status(404).json({ error: 'Contractor not found', code: 'NOT_FOUND' });
        return;
      }
      res.status(204).end();
    }),
  );

  // =========================================================================
  // TASK A2: Asset Dashboard
  // =========================================================================
  router.get(
    '/assets/dashboard',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const canViewValue = hasPerm(p, 'assets:view_value');
      const projectFilter = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
      const locationFilter = typeof req.query.locationId === 'string' ? req.query.locationId.trim() : '';

      const [{ config, categories }, allAssets, sites, locations, employees] = await Promise.all([
        ensureCompanyAssetsSetup(store, cid),
        store.listAssets(cid),
        store.listWorkSites(cid),
        store.listProjectLocations(cid),
        store.listEmployees(cid, '', ''),
      ]);

      const allowedProjects = getAllowedProjectIds(p, employees);
      if (projectFilter && allowedProjects && !allowedProjects.has(projectFilter)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const categoriesByKey = new Map(categories.map((c) => [c.key, c]));
      const sitesById = new Map(sites.map((s) => [s.id, s]));
      const locationsById = new Map(locations.map((l) => [l.id, l]));

      const scopedAssets = allAssets.filter((a) => {
        if (allowedProjects && !allowedProjects.has(a.projectId)) return false;
        if (projectFilter && a.projectId !== projectFilter) return false;
        if (locationFilter && a.locationId !== locationFilter) return false;
        return true;
      });

      let totalPurchaseValue = 0;
      let totalAdditionalCost = 0;
      let totalBookValue = 0;
      let underWarrantyCount = 0;
      let outOfWarrantyCount = 0;
      let damagedCount = 0;
      let underRepairCount = 0;

      const byStatus: Record<string, number> = {};
      const catCounts = new Map<string, { categoryKey: string; categoryName: string; count: number }>();
      const projMap = new Map<
        string,
        { projectId: string; projectName: string; assetCount: number; totalValue: number; bookValue: number }
      >();
      const expiringSoon: Array<Record<string, unknown>> = [];

      for (const a of scopedAssets) {
        const cat = categoriesByKey.get(a.categoryKey);
        const flags = computeAssetFlags(a, config, cat);
        byStatus[a.status] = (byStatus[a.status] || 0) + 1;
        if (a.status === 'Damaged') damagedCount += 1;
        if (a.status === 'Under repair') underRepairCount += 1;

        if (flags.warrantyStatus === 'expired' || flags.warrantyStatus === 'none') {
          outOfWarrantyCount += 1;
        } else {
          underWarrantyCount += 1;
        }

        if (flags.daysToWarrantyExpiry !== null && flags.daysToWarrantyExpiry >= 0 && flags.daysToWarrantyExpiry <= 30) {
          expiringSoon.push({
            id: a.id,
            tag: a.tag,
            description: a.description,
            categoryName: a.categoryName,
            projectId: a.projectId,
            projectName: sitesById.get(a.projectId)?.name || '',
            warrantyExpiry: a.warrantyExpiry,
            daysRemaining: flags.daysToWarrantyExpiry,
            warrantyColorToken: flags.warrantyColorToken,
            warrantyStatus: flags.warrantyStatus,
          });
        }

        const catEntry = catCounts.get(a.categoryKey) ?? {
          categoryKey: a.categoryKey,
          categoryName: a.categoryName || cat?.nameEn || a.categoryKey,
          count: 0,
        };
        catEntry.count += 1;
        catCounts.set(a.categoryKey, catEntry);

        const pId = a.projectId || 'unassigned';
        const pEntry = projMap.get(pId) ?? {
          projectId: pId,
          projectName: sitesById.get(pId)?.name || 'Unassigned / Central Store',
          assetCount: 0,
          totalValue: 0,
          bookValue: 0,
        };
        pEntry.assetCount += 1;
        if (a.status !== 'Disposed') {
          totalPurchaseValue += Number(a.purchaseValue || 0);
          totalAdditionalCost += Number(a.additionalCost || 0);
          totalBookValue += flags.currentBookValue;
          pEntry.totalValue += flags.totalCostValue;
          pEntry.bookValue += flags.currentBookValue;
        }
        projMap.set(pId, pEntry);
      }

      expiringSoon.sort((a, b) => Number(a.daysRemaining) - Number(b.daysRemaining));

      res.json({
        canViewValue,
        totalAssets: scopedAssets.length,
        byStatus,
        underWarrantyCount,
        outOfWarrantyCount,
        damagedCount,
        underRepairCount,
        byCategory: Array.from(catCounts.values()).sort((a, b) => b.count - a.count),
        financialSummary: canViewValue
          ? {
              totalAssetValue: Number((totalPurchaseValue + totalAdditionalCost).toFixed(2)),
              totalPurchaseValue: Number(totalPurchaseValue.toFixed(2)),
              totalAdditionalCost: Number(totalAdditionalCost.toFixed(2)),
              totalBookValue: Number(totalBookValue.toFixed(2)),
            }
          : null,
        projectBreakdown: Array.from(projMap.values()).map((pItem) => ({
          projectId: pItem.projectId,
          projectName: pItem.projectName,
          assetCount: pItem.assetCount,
          ...(canViewValue
            ? {
                totalValue: Number(pItem.totalValue.toFixed(2)),
                bookValue: Number(pItem.bookValue.toFixed(2)),
              }
            : {}),
        })),
        expiringSoon,
        locations: (allowedProjects ? locations.filter((l) => allowedProjects.has(l.projectId)) : locations).filter(
          (l) => !projectFilter || l.projectId === projectFilter,
        ),
      });
    }),
  );

  // =========================================================================
  // TASK A3: Asset Register, CSV Import/Export, Bulk Ops
  // =========================================================================
  async function queryFilteredAssets(req: RequestWithAuth) {
    const p = req.principal!;
    const cid = p.activeCompanyId;
    const store = resolveStore();
    const canViewValue = hasPerm(p, 'assets:view_value');
    const canViewCustodian = hasPerm(p, 'assets:view_custodian');

    const [{ config, categories }, allAssets, sites, locations, custodies, employees] = await Promise.all([
      ensureCompanyAssetsSetup(store, cid),
      store.listAssets(cid),
      store.listWorkSites(cid),
      store.listProjectLocations(cid),
      store.listAssetCustodies(cid),
      store.listEmployees(cid, '', ''),
    ]);

    const allowedProjects = getAllowedProjectIds(p, employees);
    const categoriesByKey = new Map<string, AssetCategory>();
    for (const c of categories) {
      categoriesByKey.set(c.key, c);
      categoriesByKey.set(c.id, c);
    }
    const sitesById = new Map(sites.map((s) => [s.id, s]));
    const locationsById = new Map(locations.map((l) => [l.id, l]));
    const activeCustodyByAsset = new Map<string, AssetCustodyRecord>();
    for (const cu of custodies) {
      if (cu.status === 'active') activeCustodyByAsset.set(cu.assetId, cu);
    }

    const q = String(req.query.q || '').trim().toLowerCase();
    const statusFilter = String(req.query.status || '').trim();
    const categoryFilter = String(req.query.categoryKey || '').trim();
    const classFilter = String(req.query.assetClass || '').trim();
    const projectFilter = String(req.query.projectId || '').trim();
    const locationFilter = String(req.query.locationId || '').trim();
    const warrantyFilter = String(req.query.warrantyTier || '').trim();
    const missingBillFilter = req.query.missingBill === 'true' || req.query.missingBill === '1';
    const missingOracleFilter = req.query.missingOracle === 'true' || req.query.missingOracle === '1';
    const missingMandatoryFilter = req.query.missingMandatory === 'true' || req.query.missingMandatory === '1';

    // Per-column inline table filters
    const colTag = String(req.query.colTag || '').trim().toLowerCase();
    const colDescription = String(req.query.colDescription || '').trim().toLowerCase();
    const colSerial = String(req.query.colSerial || '').trim().toLowerCase();
    const colCategory = String(req.query.colCategory || '').trim().toLowerCase();
    const colStatus = String(req.query.colStatus || '').trim().toLowerCase();
    const colProject = String(req.query.colProject || '').trim().toLowerCase();
    const colCustodian = String(req.query.colCustodian || '').trim().toLowerCase();
    const colWarranty = String(req.query.colWarranty || '').trim().toLowerCase();
    const colValue = String(req.query.colValue || '').trim().toLowerCase();
    const colFlags = String(req.query.colFlags || '').trim().toLowerCase();
    const warrantyFrom = String(req.query.warrantyFrom || '').trim();
    const warrantyTo = String(req.query.warrantyTo || '').trim();

    const scopedAll = allAssets.filter((a) => !allowedProjects || allowedProjects.has(a.projectId));

    let missingBillCount = 0;
    let missingOracleCount = 0;
    const enriched = scopedAll.map((asset) => {
      const activeCustody = activeCustodyByAsset.get(asset.id) ?? null;
      const dto = buildAssetDto({
        asset,
        config,
        categoriesByKey,
        sitesById,
        locationsById,
        activeCustody,
        canViewValue,
        canViewCustodian,
      });
      if (dto.missingBill && dto.status !== 'Disposed') missingBillCount += 1;
      if (dto.missingOracle && dto.status !== 'Disposed') missingOracleCount += 1;
      return { dto, activeCustody };
    });

    const filtered = enriched
      .filter(({ dto, activeCustody }) => {
        if (projectFilter && dto.projectId !== projectFilter) return false;
        if (locationFilter && dto.locationId !== locationFilter) return false;
        if (statusFilter) {
          const allowedStatuses = statusFilter.split(',').map((s) => s.trim()).filter(Boolean);
          if (allowedStatuses.length && !allowedStatuses.includes(dto.status)) return false;
        }
        if (categoryFilter && dto.categoryKey !== categoryFilter) return false;
        if (classFilter && dto.assetClass !== classFilter) return false;
        if (missingBillFilter && !dto.missingBill) return false;
        if (missingOracleFilter && !dto.missingOracle) return false;
        if (missingMandatoryFilter && !dto.missingMandatoryDetails) return false;
        if (warrantyFilter) {
          if (warrantyFilter === 'under_warranty' && (dto.warrantyStatus === 'expired' || dto.warrantyStatus === 'none')) {
            return false;
          } else if (
            warrantyFilter === 'out_of_warranty' &&
            dto.warrantyStatus !== 'expired' &&
            dto.warrantyStatus !== 'none'
          ) {
            return false;
          } else if (
            warrantyFilter !== 'under_warranty' &&
            warrantyFilter !== 'out_of_warranty' &&
            dto.warrantyStatus !== warrantyFilter
          ) {
            return false;
          }
        }
        if (colTag && !String(dto.tag || '').toLowerCase().includes(colTag)) return false;
        if (colDescription) {
          const dHay = [dto.description, dto.brand, dto.model].filter(Boolean).join(' ').toLowerCase();
          if (!dHay.includes(colDescription)) return false;
        }
        if (colSerial) {
          const sHay = [dto.serialNumber, dto.oemSerialNumber].filter(Boolean).join(' ').toLowerCase();
          if (!sHay.includes(colSerial)) return false;
        }
        if (colCategory) {
          const catMatch =
            String(dto.categoryKey || '').toLowerCase() === colCategory ||
            String(dto.categoryName || '').toLowerCase() === colCategory ||
            String(dto.assetClass || '').toLowerCase() === colCategory;
          if (!catMatch) return false;
        }
        if (colStatus && String(dto.status || '').toLowerCase() !== colStatus) return false;
        if (colProject) {
          const projMatch =
            String(dto.projectId || '').toLowerCase() === colProject ||
            String(dto.projectName || '').toLowerCase() === colProject ||
            String(dto.locationName || '').toLowerCase() === colProject;
          if (!projMatch) return false;
        }
        if (colCustodian) {
          const cHay = [
            dto.activeCustody?.primaryEmployeeName,
            dto.activeCustody?.primaryEmployeeCode,
            dto.activeCustody?.secondaryEmployeeName,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!cHay.includes(colCustodian)) return false;
        }
        if (colWarranty) {
          const wLabel = dto.warrantyExpiry || dto.warrantyStatus || '';
          if (
            String(dto.warrantyStatus || '').toLowerCase() !== colWarranty &&
            !wLabel.toLowerCase().includes(colWarranty)
          ) {
            return false;
          }
        }
        if (warrantyFrom || warrantyTo) {
          const wYmd = dto.warrantyExpiry ? String(dto.warrantyExpiry).slice(0, 10) : '';
          if (!wYmd) return false;
          if (warrantyFrom && wYmd < warrantyFrom) return false;
          if (warrantyTo && wYmd > warrantyTo) return false;
        }
        if (colValue) {
          const vHay = `${dto.currentBookValue ?? ''} ${dto.totalCostValue ?? ''}`.toLowerCase();
          if (!vHay.includes(colValue)) return false;
        }
        if (colFlags) {
          const flags: string[] = [];
          if (dto.missingBill) flags.push('no bill');
          if (dto.missingOracle) flags.push('no oracle');
          if (dto.missingMandatoryDetails) flags.push('incomplete');
          const flagHay = flags.join(' ').toLowerCase();
          if (!flagHay.includes(colFlags)) return false;
        }
        if (q) {
          const hay = [
            dto.tag,
            dto.description,
            dto.brand,
            dto.model,
            dto.serialNumber,
            dto.oemSerialNumber,
            dto.invoiceNumber,
            dto.oracleRef,
            dto.vendor,
            dto.categoryName,
            dto.status,
            dto.projectName,
            dto.locationName,
            activeCustody?.primaryEmployeeCode,
            activeCustody?.primaryEmployeeName,
            activeCustody?.secondaryEmployeeName,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .map((x) => x.dto);

    const rawSortBy = req.query.sortBy !== undefined ? String(req.query.sortBy).trim() : 'updatedAtUtc';
    const rawSortDir = req.query.sortDir !== undefined ? String(req.query.sortDir).trim() : 'desc';

    if (rawSortBy && rawSortBy !== 'none' && rawSortDir !== 'none' && rawSortDir !== '') {
      const sortDir = rawSortDir === 'asc' ? 1 : -1;
      const getSortKeyVal = (item: typeof filtered[number]): unknown => {
        switch (rawSortBy) {
          case 'category':
          case 'categoryName':
            return item.categoryName || item.categoryKey || '';
          case 'project':
          case 'projectName':
            return `${item.projectName || ''} ${item.locationName || ''}`.trim();
          case 'custodian':
            return item.activeCustody?.primaryEmployeeName || '';
          case 'warranty':
          case 'warrantyExpiry':
            return item.warrantyExpiry || '';
          case 'value':
          case 'currentBookValue':
            return item.totalCostValue ?? item.currentBookValue ?? null;
          case 'flags':
            return (item.missingBill ? 1 : 0) + (item.missingOracle ? 1 : 0) + (item.missingMandatoryDetails ? 1 : 0);
          default:
            return (item as Record<string, unknown>)[rawSortBy];
        }
      };

      filtered.sort((a, b) => {
        const va = getSortKeyVal(a);
        const vb = getSortKeyVal(b);
        const aEmpty = va === null || va === undefined || va === '';
        const bEmpty = vb === null || vb === undefined || vb === '';
        if (aEmpty && bEmpty) return 0;
        if (aEmpty) return 1;
        if (bEmpty) return -1;
        if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sortDir;
        const aDate = /^\d{4}-\d{2}-\d{2}/.test(String(va)) ? Date.parse(String(va)) : NaN;
        const bDate = /^\d{4}-\d{2}-\d{2}/.test(String(vb)) ? Date.parse(String(vb)) : NaN;
        if (Number.isFinite(aDate) && Number.isFinite(bDate)) return (aDate - bDate) * sortDir;
        return String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' }) * sortDir;
      });
    }

    return {
      filtered,
      summaryCounters: {
        missingBillCount,
        missingOracleCount,
        totalCount: scopedAll.length,
      },
      canViewValue,
      config,
      categories,
    };
  }

  router.get(
    '/assets',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const { filtered, summaryCounters, canViewValue } = await queryFilteredAssets(req);
      const page = Math.max(1, Number(req.query.page || 1));
      const pageSize = Math.max(1, Math.min(500, Number(req.query.pageSize || 50)));
      const start = (page - 1) * pageSize;
      const items = filtered.slice(start, start + pageSize);
      res.json({
        items,
        total: filtered.length,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)),
        summaryCounters,
        canViewValue,
      });
    }),
  );

  router.get(
    '/assets/export/csv',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:export'),
    asyncHandler(async (req, res) => {
      const { filtered, canViewValue } = await queryFilteredAssets(req);
      const headers = [
        'Tag',
        'Description',
        'Category',
        'Class',
        'Brand',
        'Model',
        'SerialNumber',
        'OemSerialNumber',
        'Condition',
        'Status',
        'Project',
        'Location',
        'Vendor',
        'InvoiceNumber',
        'OracleRef',
        'PurchaseDate',
        ...(canViewValue ? ['PurchaseValue', 'AdditionalCost', 'TotalValue', 'BookValue'] : []),
        'WarrantyExpiry',
        'WarrantyStatus',
        'Custodian',
      ];
      const lines = [
        headers.join(','),
        ...filtered.map((a) => {
          const row = a as Record<string, unknown>;
          const ac = row.activeCustody as AssetCustodyRecord | null;
          return [
            csvEscape(a.tag),
            csvEscape(a.description),
            csvEscape(a.categoryName),
            csvEscape(a.assetClass),
            csvEscape(a.brand),
            csvEscape(a.model),
            csvEscape(a.serialNumber),
            csvEscape(a.oemSerialNumber),
            csvEscape(a.condition),
            csvEscape(a.status),
            csvEscape(String(row.projectName || '')),
            csvEscape(String(row.locationName || '')),
            csvEscape(a.vendor),
            csvEscape(a.invoiceNumber),
            csvEscape(a.oracleRef),
            csvEscape(a.purchaseDate),
            ...(canViewValue
              ? [
                  csvEscape(row.purchaseValue as number),
                  csvEscape(row.additionalCost as number),
                  csvEscape(row.totalCostValue as number),
                  csvEscape(row.currentBookValue as number),
                ]
              : []),
            csvEscape(a.warrantyExpiry),
            csvEscape(String(row.warrantyStatus || '')),
            csvEscape(ac ? `${ac.primaryEmployeeName}${ac.secondaryEmployeeName ? ` + ${ac.secondaryEmployeeName}` : ''}` : ''),
          ].join(',');
        }),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="assets-register-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.send(lines.join('\n'));
    }),
  );

  router.get(
    '/assets/import/template',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:import'),
    (_req, res) => {
      const headers = [
        'tag',
        'description',
        'categoryKey',
        'assetClass',
        'brand',
        'model',
        'serialNumber',
        'oemSerialNumber',
        'condition',
        'status',
        'purchaseDate',
        'purchaseValue',
        'vendor',
        'invoiceNumber',
        'oracleRef',
        'warrantyStart',
        'warrantyExpiry',
        'projectCodeOrName',
        'locationCodeOrName',
        'processor',
        'ram',
        'storage',
        'os',
        'primaryEmployeeCode',
        'secondaryEmployeeCode',
        'notes',
      ];
      const sample = [
        '',
        'Dell Latitude 5540 Workstation',
        'LAP',
        'Movable',
        'Dell',
        'Latitude 5540',
        'SN-9001234',
        'OEM-5540-01',
        'Good',
        'Deployed',
        '2025-01-15',
        '5200',
        'Dell Technologies',
        'INV-2025-001',
        'ORA-10023',
        '2025-01-15',
        '2028-01-14',
        'RAK-01',
        'RAK-MAIN',
        'Intel Core i7-1365U',
        '16GB',
        '512GB NVMe',
        'Windows 11 Pro',
        '306786',
        '',
        'Initial store stock or RAK project deployment',
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="assets-import-template.csv"');
      res.send([headers.join(','), sample.map(csvEscape).join(',')].join('\n'));
    },
  );

  async function validateCsvImportRows(store: DataStore, p: RequestWithAuth['principal'], csvText: string) {
    const cid = p!.activeCompanyId;
    const [{ categories }, existingAssets, sites, locations, employees] = await Promise.all([
      ensureCompanyAssetsSetup(store, cid),
      store.listAssets(cid),
      store.listWorkSites(cid),
      store.listProjectLocations(cid),
      store.listEmployees(cid, '', ''),
    ]);
    const allowedProjects = getAllowedProjectIds(p!, employees);
    const catMap = new Map(categories.map((c) => [c.key.toUpperCase(), c]));
    const existingTags = new Set(existingAssets.map((a) => a.tag.trim().toUpperCase()));
    const matrix = parseCsvMatrix(csvText);
    if (matrix.length < 2) {
      return { headers: [], previewRows: [], validCount: 0, errorCount: 1, globalError: 'CSV must contain headers and at least one data row' };
    }
    const headers = matrix[0].map((h) => h.trim());
    const idx = (name: string) => headers.findIndex((h) => h.toLowerCase() === name.toLowerCase());
    const previewRows: Array<Record<string, unknown>> = [];
    let validCount = 0;
    let errorCount = 0;

    for (let r = 1; r < matrix.length; r++) {
      const cells = matrix[r];
      const get = (name: string) => {
        const i = idx(name);
        return i >= 0 ? (cells[i] || '').trim() : '';
      };
      const errors: string[] = [];
      const tag = get('tag').toUpperCase();
      const description = get('description');
      const categoryKey = get('categoryKey').toUpperCase();
      const projRaw = get('projectCodeOrName');
      const locRaw = get('locationCodeOrName');

      if (!description) errors.push('Description is required');
      const cat = catMap.get(categoryKey);
      if (!cat) errors.push(`Unknown categoryKey "${categoryKey}"`);
      if (tag && existingTags.has(tag)) errors.push(`Duplicate tag "${tag}"`);

      let matchedSite: WorkSite | undefined;
      if (projRaw) {
        matchedSite = sites.find(
          (s) =>
            (s.code || '').toUpperCase() === projRaw.toUpperCase() ||
            s.name.toLowerCase() === projRaw.toLowerCase() ||
            s.id === projRaw,
        );
        if (!matchedSite) errors.push(`Unknown project "${projRaw}"`);
      } else {
        matchedSite = allowedProjects ? sites.find((s) => allowedProjects.has(s.id)) : sites[0];
      }
      if (matchedSite && allowedProjects && !allowedProjects.has(matchedSite.id)) {
        errors.push(`No permission for project "${matchedSite.name}"`);
      }
      let matchedLoc: ProjectLocation | undefined;
      if (locRaw && matchedSite) {
        matchedLoc = locations.find(
          (l) =>
            l.projectId === matchedSite!.id &&
            ((l.code || '').toUpperCase() === locRaw.toUpperCase() || l.name.toLowerCase() === locRaw.toLowerCase()),
        );
        if (!matchedLoc) errors.push(`Unknown location "${locRaw}" in project "${matchedSite.name}"`);
      }
      const pVal = Number(get('purchaseValue') || 0);
      if (Number.isNaN(pVal) || pVal < 0) errors.push('purchaseValue must be a valid positive number');

      const primaryCode = get('primaryEmployeeCode') || get('custodianEmployeeId');
      const secondaryCode = get('secondaryEmployeeCode') || get('secondaryEmployeeId');
      let matchedPrimaryEmp: EmployeeRecord | undefined;
      let matchedSecondaryEmp: EmployeeRecord | undefined;
      if (primaryCode) {
        matchedPrimaryEmp = employees.find((e) => (e.employeeCode || '').toUpperCase() === primaryCode.toUpperCase());
        if (!matchedPrimaryEmp) {
          errors.push(`Unknown primaryEmployeeCode "${primaryCode}"`);
        } else if ((matchedPrimaryEmp.employeeType ?? 'TDC') !== 'TDC') {
          errors.push(`Primary custodian "${primaryCode}" must be a TDC employee`);
        }
      }
      if (secondaryCode) {
        matchedSecondaryEmp = employees.find((e) => (e.employeeCode || '').toUpperCase() === secondaryCode.toUpperCase());
        if (!matchedSecondaryEmp) {
          errors.push(`Unknown secondaryEmployeeCode "${secondaryCode}"`);
        }
      }

      if (errors.length === 0) validCount += 1;
      else errorCount += 1;

      previewRows.push({
        rowNumber: r + 1,
        tag,
        description,
        categoryKey: cat?.key || categoryKey,
        assetClass: get('assetClass') || cat?.defaultClass || 'Movable',
        brand: get('brand'),
        model: get('model'),
        serialNumber: get('serialNumber'),
        oemSerialNumber: get('oemSerialNumber'),
        condition: get('condition') || 'Good',
        status: get('status') || (matchedPrimaryEmp ? 'Deployed' : 'In store'),
        purchaseDate: get('purchaseDate'),
        purchaseValue: pVal,
        vendor: get('vendor'),
        invoiceNumber: get('invoiceNumber'),
        oracleRef: get('oracleRef'),
        warrantyStart: get('warrantyStart'),
        warrantyExpiry: get('warrantyExpiry'),
        projectId: matchedSite?.id || '',
        projectName: matchedSite?.name || '',
        locationId: matchedLoc?.id || '',
        locationName: matchedLoc?.name || '',
        processor: get('processor'),
        ram: get('ram'),
        storage: get('storage'),
        os: get('os'),
        primaryEmployeeId: matchedPrimaryEmp?.id || '',
        primaryEmployeeCode: matchedPrimaryEmp?.employeeCode || primaryCode,
        secondaryEmployeeId: matchedSecondaryEmp?.id || '',
        secondaryEmployeeCode: matchedSecondaryEmp?.employeeCode || secondaryCode,
        notes: get('notes'),
        errors,
      });
    }

    return { headers, previewRows, validCount, errorCount };
  }

  router.post(
    '/assets/import/preview',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:import'),
    asyncHandler(async (req, res) => {
      const csvText = String(req.body?.csvText || '');
      const result = await validateCsvImportRows(resolveStore(), req.principal!, csvText);
      res.json(result);
    }),
  );

  router.post(
    '/assets/import/commit',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:import'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const csvText = String(req.body?.csvText || '');
      const result = await validateCsvImportRows(store, p, csvText);
      const validRows = result.previewRows.filter((r) => (r.errors as string[]).length === 0);
      if (validRows.length === 0) {
        res.status(400).json({ error: 'No valid rows found in CSV import', code: 'IMPORT_EMPTY', ...result });
        return;
      }
      const company = await store.getCompanyById(cid);
      const { config, categories } = await ensureCompanyAssetsSetup(store, cid);
      const catByKey = new Map(categories.map((c) => [c.key, c]));
      const sitesById = new Map((await store.listWorkSites(cid)).map((s) => [s.id, s]));
      const empsById = new Map((await store.listEmployees(cid, '', '')).map((e) => [e.id, e]));
      const contractorsById = new Map((await store.listContractors(cid)).map((c) => [c.id, c]));

      const created: AssetRecord[] = [];
      let nextSeq = config.nextTagSeq;
      let nextHandoverSeq = config.nextHandoverSeq;
      for (const row of validRows) {
        const catKey = String(row.categoryKey);
        const cat = catByKey.get(catKey);
        const projId = String(row.projectId || '');
        const site = sitesById.get(projId);
        let tag = String(row.tag || '').trim().toUpperCase();
        if (!tag && company) {
          const gen = await generateUniqueAssetTag(store, company, { ...config, nextTagSeq: nextSeq }, {
            categoryKey: catKey,
            projectCode: site?.code,
          });
          tag = gen.tag;
          nextSeq = gen.nextSeq;
        }
        const nowIso = new Date().toISOString();
        const purchaseValue = Number(row.purchaseValue || 0);
        const primaryEmp = row.primaryEmployeeId ? empsById.get(String(row.primaryEmployeeId)) : undefined;
        const secondaryEmp = row.secondaryEmployeeId ? empsById.get(String(row.secondaryEmployeeId)) : undefined;
        const asset: AssetRecord = {
          id: newAssetId('ast'),
          companyId: cid,
          tag,
          description: String(row.description),
          categoryId: cat?.id || '',
          categoryKey: catKey,
          categoryName: cat?.nameEn || catKey,
          assetClass: String(row.assetClass || cat?.defaultClass || 'Movable'),
          brand: String(row.brand || ''),
          model: String(row.model || ''),
          serialNumber: String(row.serialNumber || ''),
          oemSerialNumber: String(row.oemSerialNumber || ''),
          specifications: {
            ...(row.processor ? { processor: String(row.processor) } : {}),
            ...(row.ram ? { ram: String(row.ram) } : {}),
            ...(row.storage ? { storage: String(row.storage) } : {}),
            ...(row.os ? { os: String(row.os) } : {}),
            custom: {},
          },
          condition: String(row.condition || 'Good'),
          status: primaryEmp ? 'Deployed' : String(row.status || 'In store'),
          purchaseDate: String(row.purchaseDate || ''),
          purchaseValue,
          additionalCost: 0,
          currentBookValue: purchaseValue,
          vendor: String(row.vendor || ''),
          invoiceNumber: String(row.invoiceNumber || ''),
          oracleRef: String(row.oracleRef || ''),
          warrantyStart: String(row.warrantyStart || ''),
          warrantyExpiry: String(row.warrantyExpiry || ''),
          projectId: projId,
          locationId: String(row.locationId || ''),
          notes: String(row.notes || ''),
          qrToken: generateQrToken(),
          qrDisabled: false,
          qrScanCount: 0,
          hasCustodyHistory: Boolean(primaryEmp),
          createdBy: p.userId,
          createdByName: p.fullName,
          createdAtUtc: nowIso,
          updatedBy: p.userId,
          updatedByName: p.fullName,
          updatedAtUtc: nowIso,
        };
        const flags = computeAssetFlags(asset, config, cat);
        asset.currentBookValue = flags.currentBookValue;
        await store.upsertAsset(asset);
        await store.appendAssetStatusHistory({
          id: newAssetId('ash'),
          companyId: cid,
          assetId: asset.id,
          fromStatus: '',
          toStatus: asset.status,
          toCondition: asset.condition,
          reason: 'Imported via CSV',
          changedBy: p.userId,
          changedByName: p.fullName,
          changedAtUtc: nowIso,
        });
        if (primaryEmp) {
          const contractor = secondaryEmp?.contractorId ? contractorsById.get(secondaryEmp.contractorId) : undefined;
          const handoverNumber = renderAssetPattern(config.handoverPattern, {
            seq: nextHandoverSeq,
            companyCode: company?.code || 'TDC',
            projectCode: site?.code,
          });
          nextHandoverSeq += 1;
          await store.upsertAssetCustody({
            id: newAssetId('cst'),
            companyId: cid,
            assetId: asset.id,
            assetTag: asset.tag,
            handoverNumber,
            status: 'active',
            primaryEmployeeId: primaryEmp.id,
            primaryEmployeeName: primaryEmp.fullName,
            primaryEmployeeCode: primaryEmp.employeeCode || '',
            primaryEmployeeType: 'TDC',
            ...(secondaryEmp
              ? {
                  secondaryEmployeeId: secondaryEmp.id,
                  secondaryEmployeeName: secondaryEmp.fullName,
                  secondaryEmployeeCode: secondaryEmp.employeeCode || '',
                  secondaryEmployeeType: secondaryEmp.employeeType ?? 'Contractor',
                  ...(contractor
                    ? { secondaryContractorId: contractor.id, secondaryContractorName: contractor.companyName }
                    : {}),
                }
              : {}),
            projectId: projId,
            projectName: site?.name || '',
            locationId: asset.locationId,
            deployDate: nowIso.slice(0, 10),
            note: 'Assigned during CSV import',
            createdBy: p.userId,
            createdByName: p.fullName,
            createdAtUtc: nowIso,
            updatedAtUtc: nowIso,
          });
        }
        created.push(asset);
      }
      config.nextTagSeq = nextSeq;
      config.nextHandoverSeq = nextHandoverSeq;
      await store.saveAssetConfig(config);
      await logAssetActivity(store, {
        companyId: cid,
        assetId: created[0]?.id || 'bulk-import',
        assetTag: `IMPORT-${created.length}`,
        action: 'assets.imported_csv',
        summary: `Imported ${created.length} asset(s) from CSV (${result.errorCount} skipped)`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });

      res.status(201).json({
        importedCount: created.length,
        skippedCount: result.errorCount,
        previewRows: result.previewRows,
      });
    }),
  );

  router.post(
    '/assets',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const b = (req.body ?? {}) as Record<string, unknown>;
      const description = String(b.description || '').trim();
      const categoryKey = String(b.categoryKey || '').trim().toUpperCase();
      const projectId = String(b.projectId || '').trim();
      if (!description || !categoryKey) {
        res.status(400).json({ error: 'Description and category are required', code: 'VALIDATION_ERROR' });
        return;
      }

      const [company, { config, categories }, sites, locations, employees, existingAssets] = await Promise.all([
        store.getCompanyById(cid),
        ensureCompanyAssetsSetup(store, cid),
        store.listWorkSites(cid),
        store.listProjectLocations(cid),
        store.listEmployees(cid, '', ''),
        store.listAssets(cid),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && sites.length > 0 && projectId && !allowedProjects.has(projectId)) {
        res.status(403).json({ error: 'Project must belong to your assigned projects', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const cat = categories.find((c) => c.key === categoryKey || c.id === categoryKey);
      if (!cat) {
        res.status(400).json({ error: 'Invalid asset category', code: 'INVALID_CATEGORY' });
        return;
      }
      const site = projectId ? sites.find((s) => s.id === projectId) : undefined;
      if (projectId && !site) {
        res.status(400).json({ error: 'Invalid project selected', code: 'INVALID_PROJECT' });
        return;
      }
      const locationId = String(b.locationId || '').trim();
      if (locationId) {
        const loc = locations.find((l) => l.id === locationId && l.projectId === projectId);
        if (!loc) {
          res.status(400).json({ error: 'Location does not belong to selected project', code: 'INVALID_LOCATION' });
          return;
        }
      }

      let tag = typeof b.tag === 'string' && b.tag.trim() ? b.tag.trim().toUpperCase() : '';
      if (tag) {
        if (existingAssets.some((a) => a.tag.toUpperCase() === tag)) {
          res.status(409).json({ error: `Asset tag "${tag}" already exists`, code: 'DUPLICATE_TAG' });
          return;
        }
      } else if (company) {
        const gen = await generateUniqueAssetTag(store, company, config, {
          categoryKey: cat.key,
          projectCode: site?.code,
        });
        tag = gen.tag;
        config.nextTagSeq = gen.nextSeq;
        await store.saveAssetConfig(config);
      }

      const nowIso = new Date().toISOString();
      const specsRaw = (b.specifications && typeof b.specifications === 'object' ? b.specifications : {}) as Record<string, unknown>;
      const purchaseValue = Math.max(0, Number(b.purchaseValue || 0));
      const asset: AssetRecord = {
        id: newAssetId('ast'),
        companyId: cid,
        tag,
        description,
        categoryId: cat.id,
        categoryKey: cat.key,
        categoryName: cat.nameEn,
        assetClass: String(b.assetClass || cat.defaultClass || 'Movable'),
        brand: String(b.brand || '').trim(),
        model: String(b.model || '').trim(),
        serialNumber: String(b.serialNumber || '').trim(),
        oemSerialNumber: String(b.oemSerialNumber || '').trim(),
        specifications: {
          ...(typeof specsRaw.processor === 'string' && specsRaw.processor.trim() ? { processor: specsRaw.processor.trim() } : {}),
          ...(typeof specsRaw.ram === 'string' && specsRaw.ram.trim() ? { ram: specsRaw.ram.trim() } : {}),
          ...(typeof specsRaw.storage === 'string' && specsRaw.storage.trim() ? { storage: specsRaw.storage.trim() } : {}),
          ...(typeof specsRaw.os === 'string' && specsRaw.os.trim() ? { os: specsRaw.os.trim() } : {}),
          custom:
            specsRaw.custom && typeof specsRaw.custom === 'object'
              ? Object.fromEntries(Object.entries(specsRaw.custom as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]))
              : {},
        },
        condition: String(b.condition || 'Good'),
        status: String(b.status || 'In store'),
        purchaseDate: String(b.purchaseDate || ''),
        purchaseValue,
        additionalCost: 0,
        currentBookValue: purchaseValue,
        vendor: String(b.vendor || '').trim(),
        invoiceNumber: String(b.invoiceNumber || '').trim(),
        oracleRef: String(b.oracleRef || '').trim(),
        warrantyStart: String(b.warrantyStart || ''),
        warrantyExpiry: String(b.warrantyExpiry || ''),
        projectId,
        locationId,
        notes: String(b.notes || '').trim(),
        qrToken: generateQrToken(),
        qrDisabled: false,
        qrScanCount: 0,
        hasCustodyHistory: false,
        createdBy: p.userId,
        createdByName: p.fullName,
        createdAtUtc: nowIso,
        updatedBy: p.userId,
        updatedByName: p.fullName,
        updatedAtUtc: nowIso,
      };
      const flags = computeAssetFlags(asset, config, cat);
      asset.currentBookValue = flags.currentBookValue;
      await store.upsertAsset(asset);
      await store.appendAssetStatusHistory({
        id: newAssetId('ash'),
        companyId: cid,
        assetId: asset.id,
        fromStatus: '',
        toStatus: asset.status,
        toCondition: asset.condition,
        reason: 'Asset created',
        changedBy: p.userId,
        changedByName: p.fullName,
        changedAtUtc: nowIso,
      });
      await logAssetActivity(store, {
        companyId: cid,
        assetId: asset.id,
        assetTag: asset.tag,
        action: 'assets.created',
        summary: `Created asset ${asset.tag} (${asset.description})`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
        hasMonetaryMeta: purchaseValue > 0,
        meta: { purchaseValue, categoryKey: asset.categoryKey, projectId },
      });

      const dto = buildAssetDto({
        asset,
        config,
        categoriesByKey: new Map([[cat.key, cat]]),
        sitesById: new Map(sites.map((s) => [s.id, s])),
        locationsById: new Map(locations.map((l) => [l.id, l])),
        canViewValue: hasPerm(p, 'assets:view_value'),
        canViewCustodian: hasPerm(p, 'assets:view_custodian'),
      });
      res.status(201).json(dto);
    }),
  );

  router.post(
    '/assets/bulk',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const b = (req.body ?? {}) as Record<string, unknown>;
      const action = String(b.action || '').trim();
      const assetIds = Array.isArray(b.assetIds) ? Array.from(new Set(b.assetIds.map(String))) : [];
      if (!assetIds.length || !['status', 'dispose', 'delete'].includes(action)) {
        res.status(400).json({ error: 'Valid action (status|dispose|delete) and assetIds[] required', code: 'VALIDATION_ERROR' });
        return;
      }
      const employees = await store.listEmployees(cid, '', '');
      const allowedProjects = getAllowedProjectIds(p, employees);
      const nowIso = new Date().toISOString();
      const updatedIds: string[] = [];
      const blocked: Array<{ id: string; tag: string; reason: string }> = [];

      for (const aid of assetIds) {
        const asset = await store.getAssetById(cid, aid);
        if (!asset) continue;
        if (allowedProjects && !allowedProjects.has(asset.projectId)) {
          blocked.push({ id: asset.id, tag: asset.tag, reason: 'Unassigned project' });
          continue;
        }
        if (action === 'delete') {
          const custodies = await store.listAssetCustodies(cid, asset.id);
          if (asset.hasCustodyHistory || custodies.length > 0) {
            blocked.push({ id: asset.id, tag: asset.tag, reason: 'Has custody history; dispose instead' });
            continue;
          }
          await store.deleteAsset(cid, asset.id);
          await logAssetActivity(store, {
            companyId: cid,
            assetId: asset.id,
            assetTag: asset.tag,
            action: 'assets.deleted',
            summary: `Deleted asset ${asset.tag} via bulk action`,
            actorUserId: p.userId,
            actorName: p.fullName,
            actorRole: p.role,
          });
          updatedIds.push(asset.id);
        } else if (action === 'dispose') {
          const reason = String(b.reason || '').trim();
          if (!reason) {
            res.status(400).json({ error: 'Disposal reason is required', code: 'REASON_REQUIRED' });
            return;
          }
          const prevStatus = asset.status;
          asset.status = 'Disposed';
          asset.disposedAtUtc = nowIso;
          asset.disposedBy = p.userId;
          asset.disposedReason = reason;
          asset.activeCustodyId = undefined;
          asset.updatedBy = p.userId;
          asset.updatedByName = p.fullName;
          asset.updatedAtUtc = nowIso;
          await store.upsertAsset(asset);
          const custodies = await store.listAssetCustodies(cid, asset.id);
          for (const cu of custodies) {
            if (cu.status === 'active') {
              await store.upsertAssetCustody({
                ...cu,
                status: 'returned',
                returnedAtUtc: nowIso,
                returnedBy: p.userId,
                returnedByName: p.fullName,
                returnNote: `Auto-closed upon disposal: ${reason}`,
                updatedAtUtc: nowIso,
              });
            }
          }
          await store.appendAssetStatusHistory({
            id: newAssetId('ash'),
            companyId: cid,
            assetId: asset.id,
            fromStatus: prevStatus,
            toStatus: 'Disposed',
            reason,
            changedBy: p.userId,
            changedByName: p.fullName,
            changedAtUtc: nowIso,
          });
          await logAssetActivity(store, {
            companyId: cid,
            assetId: asset.id,
            assetTag: asset.tag,
            action: 'assets.disposed',
            summary: `Disposed asset ${asset.tag}: ${reason}`,
            actorUserId: p.userId,
            actorName: p.fullName,
            actorRole: p.role,
          });
          updatedIds.push(asset.id);
        } else if (action === 'status') {
          const nextStatus = String(b.status || '').trim();
          if (!nextStatus) {
            res.status(400).json({ error: 'Target status is required', code: 'VALIDATION_ERROR' });
            return;
          }
          const prevStatus = asset.status;
          asset.status = nextStatus;
          if (typeof b.condition === 'string' && b.condition.trim()) {
            asset.condition = b.condition.trim();
          }
          asset.updatedBy = p.userId;
          asset.updatedByName = p.fullName;
          asset.updatedAtUtc = nowIso;
          await store.upsertAsset(asset);
          await store.appendAssetStatusHistory({
            id: newAssetId('ash'),
            companyId: cid,
            assetId: asset.id,
            fromStatus: prevStatus,
            toStatus: nextStatus,
            reason: String(b.reason || 'Bulk status update'),
            changedBy: p.userId,
            changedByName: p.fullName,
            changedAtUtc: nowIso,
          });
          await logAssetActivity(store, {
            companyId: cid,
            assetId: asset.id,
            assetTag: asset.tag,
            action: 'assets.status_changed',
            summary: `Changed status ${prevStatus} -> ${nextStatus}`,
            actorUserId: p.userId,
            actorName: p.fullName,
            actorRole: p.role,
          });
          updatedIds.push(asset.id);
        }
      }
      res.json({ updatedIds, blocked });
    }),
  );

  // =========================================================================
  // TASK A6: Deploy, Transfer & Return Handover (routes above /:id!)
  // =========================================================================
  router.get(
    '/assets/handover',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const canViewValue = hasPerm(p, 'assets:view_value');
      const canViewCustodian = hasPerm(p, 'assets:view_custodian');
      const tab = req.query.tab === 'history' ? 'history' : 'active';
      const projectFilter = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
      const locationFilter = typeof req.query.locationId === 'string' ? req.query.locationId.trim() : '';

      const [{ config, categories }, custodies, assets, employees, sites, locations, contractors] = await Promise.all([
        ensureCompanyAssetsSetup(store, cid),
        store.listAssetCustodies(cid),
        store.listAssets(cid),
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
        store.listProjectLocations(cid),
        store.listContractors(cid),
      ]);

      const allowedProjects = getAllowedProjectIds(p, employees);
      const assetMap = new Map(assets.map((a) => [a.id, a]));
      const catMap = new Map(categories.map((c) => [c.key, c]));
      const empById = new Map<string, EmployeeRecord>();
      for (const e of employees) {
        empById.set(e.id, e);
        empById.set(e.userId, e);
      }
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const locMap = new Map(locations.map((l) => [l.id, l]));
      const contractorMap = new Map(contractors.map((c) => [c.id, c]));

      const items = custodies
        .filter((cu) => {
          if (tab === 'active' && cu.status !== 'active') return false;
          if (tab === 'history' && cu.status === 'active') return false;
          if (allowedProjects && !allowedProjects.has(cu.projectId)) return false;
          if (projectFilter && cu.projectId !== projectFilter) return false;
          if (locationFilter && cu.locationId !== locationFilter) return false;
          return true;
        })
        .sort((a, b) => b.updatedAtUtc.localeCompare(a.updatedAtUtc))
        .map((cu) => {
          const asset = assetMap.get(cu.assetId);
          const flags = asset ? computeAssetFlags(asset, config, catMap.get(asset.categoryKey)) : null;
          const primEmp = empById.get(cu.primaryEmployeeId);
          const secEmp = cu.secondaryEmployeeId ? empById.get(cu.secondaryEmployeeId) : undefined;
          const secContr = cu.secondaryContractorId ? contractorMap.get(cu.secondaryContractorId) : undefined;
          return {
            ...(canViewCustodian
              ? cu
              : {
                  ...cu,
                  primaryEmployeeName: 'Restricted',
                  primaryEmployeeCode: undefined,
                  secondaryEmployeeName: undefined,
                  secondaryEmployeeCode: undefined,
                }),
            primaryEmployeeDepartment: primEmp?.department || '',
            primaryEmployeeJobTitle: primEmp?.jobTitle || '',
            primaryEmployeeIqama:
              canViewCustodian && primEmp
                ? hasPerm(p, 'employees:view_sensitive') || hasPerm(p, 'assets:manage')
                  ? ctx.cipher.decrypt(primEmp.nationalIdEncrypted) || primEmp.nationalIdMasked
                  : primEmp.nationalIdMasked
                : '',
            secondaryEmployeeDepartment: secEmp?.department || '',
            secondaryContractorName: cu.secondaryContractorName || secContr?.companyName || '',
            assetDescription: asset?.description || '',
            assetBrand: asset?.brand || '',
            assetModel: asset?.model || '',
            assetSerialNumber: asset?.serialNumber || '',
            assetBillNumber: asset?.invoiceNumber || '',
            assetOracleRef: asset?.oracleRef || '',
            assetCategoryName: asset?.categoryName || '',
            assetStatus: asset?.status || '',
            assetCondition: asset?.condition || '',
            assetQrToken: asset?.qrToken || '',
            locationType: cu.locationId ? locMap.get(cu.locationId)?.type || '' : '',
            projectCode: siteMap.get(cu.projectId)?.code || '',
            baseFormNumber: cu.baseFormNumber || cu.handoverNumber.replace(/-R\d+$/i, ''),
            revisionNumber: cu.revisionNumber ?? 1,
            missingMandatoryDetails: flags?.missingMandatoryDetails || false,
            missingFields: flags?.missingFields || [],
            ...(canViewValue && flags
              ? { totalCostValue: flags.totalCostValue, currentBookValue: flags.currentBookValue }
              : {}),
          };
        });

      // Group active custodies into ONE custody form per employee
      const byEmpMap = new Map<
        string,
        {
          primaryEmployeeId: string;
          primaryEmployeeName: string;
          primaryEmployeeCode?: string;
          primaryEmployeeDepartment?: string;
          primaryEmployeeIqama?: string;
          formNumber: string;
          baseFormNumber: string;
          revisionNumber: number;
          issueDate: string;
          projectId: string;
          projectName: string;
          locationName?: string;
          assetCount: number;
          totalValue?: number;
          custodies: typeof items;
        }
      >();
      if (tab === 'active') {
        for (const it of items) {
          const prev = byEmpMap.get(it.primaryEmployeeId);
          const itemRev = Number(it.revisionNumber ?? 1);
          const itemBase = String(it.baseFormNumber || it.handoverNumber.replace(/-R\d+$/i, ''));
          if (!prev) {
            byEmpMap.set(it.primaryEmployeeId, {
              primaryEmployeeId: it.primaryEmployeeId,
              primaryEmployeeName: it.primaryEmployeeName,
              primaryEmployeeCode: it.primaryEmployeeCode,
              primaryEmployeeDepartment: it.primaryEmployeeDepartment,
              primaryEmployeeIqama: it.primaryEmployeeIqama,
              formNumber: `${itemBase}-R${itemRev}`,
              baseFormNumber: itemBase,
              revisionNumber: itemRev,
              issueDate: it.deployDate,
              projectId: it.projectId,
              projectName: it.projectName,
              locationName: it.locationName,
              assetCount: 1,
              ...(canViewValue ? { totalValue: Number(it.totalCostValue || 0) } : {}),
              custodies: [it],
            });
          } else {
            prev.custodies.push(it);
            prev.assetCount += 1;
            if (itemRev >= prev.revisionNumber) {
              prev.revisionNumber = itemRev;
              prev.baseFormNumber = itemBase;
              prev.formNumber = `${itemBase}-R${itemRev}`;
            }
            if (it.deployDate > prev.issueDate) prev.issueDate = it.deployDate;
            if (canViewValue) {
              prev.totalValue = Number(((prev.totalValue || 0) + Number(it.totalCostValue || 0)).toFixed(2));
            }
          }
        }
      }

      const storeAssets = assets
        .filter((a) => a.status === 'In store' && (!allowedProjects || allowedProjects.has(a.projectId)))
        .map((a) =>
          buildAssetDto({
            asset: a,
            config,
            categoriesByKey: catMap,
            sitesById: siteMap,
            locationsById: locMap,
            canViewValue,
            canViewCustodian,
          }),
        );

      res.json({
        items,
        employeeForms: Array.from(byEmpMap.values()),
        storeAssets,
        handoverTemplate: config.handoverTemplate,
        canViewValue,
      });
    }),
  );

  // Per-employee B&W A4 PDF Custody Form (6 or 8 assets/page, QR codes per page, optional Document Vault save)
  router.get(
    '/assets/handover/pdf',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const employeeId = String(req.query.employeeId || '').trim();
      const handoverNumberFilter = String(req.query.handoverNumber || '').trim();
      const orientationOverride =
        req.query.orientation === 'landscape'
          ? 'landscape'
          : req.query.orientation === 'portrait'
            ? 'portrait'
            : undefined;
      const saveToVault = req.query.save === '1' || req.query.save === 'true';

      if (!employeeId && !handoverNumberFilter) {
        res.status(400).json({ error: 'employeeId or handoverNumber is required', code: 'VALIDATION_ERROR' });
        return;
      }

      const [company, { config, categories }, custodies, assets, employees, sites, locations, contractors] = await Promise.all([
        store.getCompanyById(cid),
        ensureCompanyAssetsSetup(store, cid),
        store.listAssetCustodies(cid),
        store.listAssets(cid),
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
        store.listProjectLocations(cid),
        store.listContractors(cid),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }

      const allowedProjects = getAllowedProjectIds(p, employees);
      const canViewValue = hasPerm(p, 'assets:view_value');
      const canViewCustodian = hasPerm(p, 'assets:view_custodian');

      let matching = custodies.filter((c) => {
        if (allowedProjects && !allowedProjects.has(c.projectId)) return false;
        if (employeeId) return c.status === 'active' && c.primaryEmployeeId === employeeId;
        return c.handoverNumber === handoverNumberFilter;
      });
      if (matching.length === 0 && employeeId) {
        matching = custodies.filter(
          (c) => c.primaryEmployeeId === employeeId && (!allowedProjects || allowedProjects.has(c.projectId)),
        );
      }
      if (matching.length === 0) {
        res.status(404).json({ error: 'No custody records found for employee', code: 'NOT_FOUND' });
        return;
      }

      const primEmp = employees.find((e) => e.id === matching[0].primaryEmployeeId || e.userId === matching[0].primaryEmployeeId);
      const assetMap = new Map(assets.map((a) => [a.id, a]));
      const catMap = new Map(categories.map((c) => [c.key, c]));
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const locMap = new Map(locations.map((l) => [l.id, l]));
      const contractorMap = new Map(contractors.map((c) => [c.id, c]));

      const latestRev = matching.reduce((m, c) => Math.max(m, Number(c.revisionNumber ?? 1)), 1);
      const baseNum = matching[0].baseFormNumber || matching[0].handoverNumber.replace(/-R\d+$/i, '');
      const formNumber = `${baseNum}-R${latestRev}`;
      const issueDate = matching.reduce((d, c) => (c.deployDate > d ? c.deployDate : d), matching[0].deployDate);
      const secMatch = matching.find((c) => c.secondaryEmployeeName || c.secondaryContractorName);

      const reqOrigin = `${req.protocol}://${req.get('host') || 'localhost'}`;
      const configuredPublic = ctx.serverConfig?.getPublicAppUrl(reqOrigin) || reqOrigin;
      const rawBp = String(process.env.BASE_PATH || '/').trim();
      const bpPrefix = rawBp && rawBp !== '/' ? `/${rawBp.replace(/^\/+|\/+$/g, '')}` : '';
      let basePublicUrl = configuredPublic.replace(/\/+$/, '');
      try {
        const u = new URL(configuredPublic);
        if ((!u.pathname || u.pathname === '/') && bpPrefix) {
          basePublicUrl = `${u.origin}${bpPrefix}`;
        }
      } catch {
        // use configuredPublic fallback
      }
      const lines = matching.map((cu) => {
        const asset = assetMap.get(cu.assetId);
        const flags = asset ? computeAssetFlags(asset, config, catMap.get(asset.categoryKey)) : null;
        return {
          assetId: cu.assetId,
          assetTag: cu.assetTag,
          description: asset?.description || '—',
          categoryName: asset?.categoryName || '—',
          brandModel: [asset?.brand, asset?.model].filter(Boolean).join(' ') || '—',
          serialNumber: asset?.serialNumber || '—',
          billNumber: asset?.invoiceNumber || '',
          oracleRef: asset?.oracleRef || '',
          value: canViewValue && flags ? flags.totalCostValue : undefined,
          remarks: [cu.remarks, cu.note, cu.accessories].filter(Boolean).join(' · '),
          status: asset?.status || cu.status,
          qrUrl: asset?.qrToken ? `${basePublicUrl}/qr/asset/${encodeURIComponent(asset.qrToken)}` : cu.assetTag,
        };
      });

      const iqamaPlain =
        canViewCustodian && primEmp
          ? hasPerm(p, 'employees:view_sensitive') || hasPerm(p, 'assets:manage')
            ? ctx.cipher.decrypt(primEmp.nationalIdEncrypted) || primEmp.nationalIdMasked
            : primEmp.nationalIdMasked
          : 'Restricted';

      const pdfBuffer = await renderEmployeeCustodyFormPdf({
        company,
        fileStorage: ctx.fileStorage,
        formNumber,
        revisionNumber: latestRev,
        issueDate,
        titleEn: config.handoverTemplate.headerTitleEn,
        titleAr: config.handoverTemplate.headerTitleAr,
        projectName: siteMap.get(matching[0].projectId)?.name || matching[0].projectName || 'No project',
        locationName: matching[0].locationId ? locMap.get(matching[0].locationId)?.name : matching[0].locationName,
        custodian: {
          fullName: canViewCustodian ? primEmp?.fullName || matching[0].primaryEmployeeName : 'Restricted',
          fullNameAr: canViewCustodian ? primEmp?.fullNameAr : undefined,
          employeeCode: canViewCustodian ? primEmp?.employeeCode || matching[0].primaryEmployeeCode : undefined,
          department: primEmp?.department,
          jobTitle: primEmp?.jobTitle,
          iqamaNumber: iqamaPlain,
          projectName: siteMap.get(matching[0].projectId)?.name || matching[0].projectName || 'No project',
        },
        secondaryCustodian: secMatch
          ? {
              fullName: canViewCustodian ? secMatch.secondaryEmployeeName || secMatch.secondaryContractorName || '' : 'Restricted',
              employeeCode: canViewCustodian ? secMatch.secondaryEmployeeCode : undefined,
              employeeType: secMatch.secondaryEmployeeType,
              contractorName:
                secMatch.secondaryContractorName ||
                (secMatch.secondaryContractorId ? contractorMap.get(secMatch.secondaryContractorId)?.companyName : ''),
            }
          : null,
        assets: lines,
        assetsPerPage: config.handoverTemplate.assetsPerPage === 6 ? 6 : 8,
        showValueColumn: canViewValue && config.handoverTemplate.showValueColumn,
        showRemarksColumn: config.handoverTemplate.showRemarksColumn,
        showSignatureSection: config.handoverTemplate.showSignatureSection,
        orientation: orientationOverride ?? config.handoverTemplate.orientation,
        termsEn: config.handoverTemplate.termsEn,
        termsAr: config.handoverTemplate.termsAr,
        footerNote: config.handoverTemplate.footerNoteEn,
        preparedBy: p.fullName,
      });

      if (saveToVault) {
        try {
          const stored = await ctx.documentVault.storeUploadedDocument({
            company,
            employeeId: matching[0].primaryEmployeeId,
            assetTag: matching[0].assetTag,
            docType: 'handover_generated',
            originalName: `${formNumber}.pdf`,
            mimeType: 'application/pdf',
            buffer: pdfBuffer,
            uploaderUserId: p.userId,
          });
          await store.upsertAssetDocument({
            id: newAssetId('adoc'),
            companyId: cid,
            assetId: matching[0].assetId,
            assetTag: formNumber,
            docType: 'handover_generated',
            title: `Custody Form ${formNumber} — ${matching[0].primaryEmployeeName}`,
            storedDocumentId: stored.id,
            legacyFileId: stored.legacyFileId || stored.id,
            originalName: stored.originalName,
            mimeType: 'application/pdf',
            sizeBytes: stored.sizeBytes,
            provider: stored.provider,
            uploadedBy: p.userId,
            uploadedByName: p.fullName,
            uploadedAtUtc: stored.uploadedAtUtc,
          });
        } catch {
          // Do not block PDF stream if archive fails
        }
      }

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${formNumber}.pdf"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(pdfBuffer);
    }),
  );

  router.post(
    '/assets/handover/deploy',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const b = (req.body ?? {}) as Record<string, unknown>;
      const assetIds = Array.isArray(b.assetIds)
        ? Array.from(new Set(b.assetIds.map(String).filter(Boolean)))
        : typeof b.assetId === 'string' && b.assetId.trim()
          ? [b.assetId.trim()]
          : [];
      const primaryEmployeeId = String(b.primaryEmployeeId || '').trim();
      const projectId = String(b.projectId || '').trim();
      const locationId = String(b.locationId || '').trim();
      const deployDate = String(b.deployDate || new Date().toISOString().slice(0, 10)).slice(0, 10);

      if (!assetIds.length || !primaryEmployeeId) {
        res.status(400).json({ error: 'Select at least one asset and a primary TDC custodian', code: 'VALIDATION_ERROR' });
        return;
      }

      const [company, { config, categories }, employees, sites, locations, contractors] = await Promise.all([
        store.getCompanyById(cid),
        ensureCompanyAssetsSetup(store, cid),
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
        store.listProjectLocations(cid),
        store.listContractors(cid),
      ]);

      const allowedProjects = getAllowedProjectIds(p, employees);
      if (projectId && allowedProjects && !allowedProjects.has(projectId)) {
        res.status(403).json({ error: 'Cannot deploy to an unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const site = projectId ? sites.find((s) => s.id === projectId) : undefined;
      if (projectId && !site) {
        res.status(400).json({ error: 'Selected project not found', code: 'INVALID_PROJECT' });
        return;
      }
      const loc = locationId && projectId ? locations.find((l) => l.id === locationId && l.projectId === projectId) : undefined;
      if (locationId && !loc) {
        res.status(400).json({ error: 'Location does not belong to selected project', code: 'INVALID_LOCATION' });
        return;
      }

      const primaryEmp = employees.find((e) => e.id === primaryEmployeeId || e.userId === primaryEmployeeId);
      if (!primaryEmp) {
        res.status(400).json({ error: 'Primary custodian employee not found', code: 'INVALID_EMPLOYEE' });
        return;
      }
      if ((primaryEmp.employeeType ?? 'TDC') !== 'TDC') {
        res.status(400).json({
          error: 'Primary custodian must be a company (TDC) employee; Contractor employees can only be assigned as secondary custodian.',
          code: 'PRIMARY_MUST_BE_TDC',
        });
        return;
      }

      let secondaryEmp: EmployeeRecord | undefined;
      let secondaryContractor: Contractor | undefined;
      const secondaryEmployeeId = typeof b.secondaryEmployeeId === 'string' ? b.secondaryEmployeeId.trim() : '';
      if (secondaryEmployeeId) {
        secondaryEmp = employees.find((e) => e.id === secondaryEmployeeId || e.userId === secondaryEmployeeId);
        if (!secondaryEmp) {
          res.status(400).json({ error: 'Secondary custodian employee not found', code: 'INVALID_EMPLOYEE' });
          return;
        }
        const cId = secondaryEmp.contractorId || (typeof b.secondaryContractorId === 'string' ? b.secondaryContractorId.trim() : '');
        if ((secondaryEmp.employeeType ?? 'TDC') === 'Contractor' && cId) {
          secondaryContractor = contractors.find((c) => c.id === cId);
        }
      }

      const catMap = new Map(categories.map((c) => [c.key, c]));
      const targetAssets: AssetRecord[] = [];
      const incompleteAssets: Array<{ id: string; tag: string; missingFields: string[] }> = [];

      for (const aid of assetIds) {
        const asset = await store.getAssetById(cid, aid);
        if (!asset) {
          res.status(404).json({ error: `Asset ${aid} not found`, code: 'NOT_FOUND' });
          return;
        }
        if (allowedProjects && !allowedProjects.has(asset.projectId)) {
          res.status(403).json({ error: `Access denied for asset ${asset.tag}`, code: 'PROJECT_FORBIDDEN' });
          return;
        }
        if (asset.status !== 'In store') {
          res.status(409).json({ error: `Asset ${asset.tag} is "${asset.status}" and must be "In store" to deploy`, code: 'ASSET_NOT_IN_STORE' });
          return;
        }
        const flags = computeAssetFlags(asset, config, catMap.get(asset.categoryKey));
        if (flags.missingMandatoryDetails) {
          incompleteAssets.push({ id: asset.id, tag: asset.tag, missingFields: flags.missingFields });
        }
        targetAssets.push(asset);
      }

      const overrideIncomplete = Boolean(b.overrideIncomplete);
      const overrideReason = String(b.overrideReason || '').trim();
      if (incompleteAssets.length > 0) {
        if (!overrideIncomplete) {
          res.status(409).json({
            error: 'Selected asset(s) are missing mandatory details. Complete them or provide an authorized override reason.',
            code: 'INCOMPLETE_ASSET_DETAILS',
            incompleteAssets,
          });
          return;
        }
        if (!hasPerm(p, 'assets:approve_transfer')) {
          res.status(403).json({
            error: 'Your role cannot override incomplete asset details during deploy',
            code: 'OVERRIDE_FORBIDDEN',
          });
          return;
        }
        if (!overrideReason) {
          res.status(400).json({ error: 'Override reason is required', code: 'REASON_REQUIRED' });
          return;
        }
      }

      const rev = await resolveEmployeeHandoverRevision({
        store,
        company,
        config,
        primaryEmployeeId: primaryEmp.id,
        projectCode: site?.code,
      });
      config.nextHandoverSeq = rev.nextSeq;
      await store.saveAssetConfig(config);

      const nowIso = new Date().toISOString();
      const createdCustodies: AssetCustodyRecord[] = [];
      for (const asset of targetAssets) {
        const custody: AssetCustodyRecord = {
          id: newAssetId('cust'),
          companyId: cid,
          assetId: asset.id,
          assetTag: asset.tag,
          handoverNumber: rev.handoverNumber,
          baseFormNumber: rev.baseFormNumber,
          revisionNumber: rev.revisionNumber,
          status: 'active',
          primaryEmployeeId: primaryEmp.id,
          primaryEmployeeName: primaryEmp.fullName,
          primaryEmployeeCode: primaryEmp.employeeCode,
          primaryEmployeeType: 'TDC',
          ...(secondaryEmp
            ? {
                secondaryEmployeeId: secondaryEmp.id,
                secondaryEmployeeName: secondaryEmp.fullName,
                secondaryEmployeeCode: secondaryEmp.employeeCode,
                secondaryEmployeeType: secondaryEmp.employeeType ?? 'TDC',
                ...(secondaryContractor
                  ? {
                      secondaryContractorId: secondaryContractor.id,
                      secondaryContractorName: secondaryContractor.companyName,
                    }
                  : {}),
              }
            : {}),
          projectId: site?.id || '',
          projectName: site?.name || 'No project',
          ...(loc ? { locationId: loc.id, locationName: loc.name } : {}),
          deployDate,
          ...(typeof b.accessories === 'string' && b.accessories.trim() ? { accessories: b.accessories.trim() } : {}),
          ...(typeof b.note === 'string' && b.note.trim() ? { note: b.note.trim() } : {}),
          ...(typeof b.remarks === 'string' && b.remarks.trim() ? { remarks: b.remarks.trim() } : {}),
          ...(overrideIncomplete ? { incompleteOverrideBy: p.fullName, incompleteOverrideReason: overrideReason } : {}),
          createdBy: p.userId,
          createdByName: p.fullName,
          createdAtUtc: nowIso,
          updatedAtUtc: nowIso,
        };
        await store.upsertAssetCustody(custody);
        createdCustodies.push(custody);

        const prevStatus = asset.status;
        asset.status = 'Deployed';
        asset.projectId = site?.id || '';
        asset.locationId = loc?.id || '';
        asset.hasCustodyHistory = true;
        asset.activeCustodyId = custody.id;
        asset.updatedBy = p.userId;
        asset.updatedByName = p.fullName;
        asset.updatedAtUtc = nowIso;
        await store.upsertAsset(asset);

        await store.appendAssetStatusHistory({
          id: newAssetId('ash'),
          companyId: cid,
          assetId: asset.id,
          fromStatus: prevStatus,
          toStatus: 'Deployed',
          reason: `Deployed on ${rev.handoverNumber} to ${primaryEmp.fullName}`,
          changedBy: p.userId,
          changedByName: p.fullName,
          changedAtUtc: nowIso,
        });
        await logAssetActivity(store, {
          companyId: cid,
          assetId: asset.id,
          assetTag: asset.tag,
          action: 'assets.deployed',
          summary: `Deployed ${asset.tag} to ${primaryEmp.fullName} (${rev.handoverNumber})`,
          actorUserId: p.userId,
          actorName: p.fullName,
          actorRole: p.role,
          meta: { handoverNumber: rev.handoverNumber, baseFormNumber: rev.baseFormNumber, revisionNumber: rev.revisionNumber, projectId: site?.id || '' },
        });
      }

      res.status(201).json({ handoverNumber: rev.handoverNumber, baseFormNumber: rev.baseFormNumber, revisionNumber: rev.revisionNumber, custodies: createdCustodies });
    }),
  );

  router.post(
    '/assets/handover/:custodyId/transfer-person',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:transfer'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const custodyId = String(req.params.custodyId || '');
      const store = resolveStore();
      const b = (req.body ?? {}) as Record<string, unknown>;
      const newPrimaryId = String(b.primaryEmployeeId || '').trim();
      if (!newPrimaryId) {
        res.status(400).json({ error: 'New primary TDC custodian is required', code: 'VALIDATION_ERROR' });
        return;
      }
      const [company, { config }, custodies, employees, contractors] = await Promise.all([
        store.getCompanyById(cid),
        ensureCompanyAssetsSetup(store, cid),
        store.listAssetCustodies(cid),
        store.listEmployees(cid, '', ''),
        store.listContractors(cid),
      ]);
      const prev = custodies.find((c) => c.id === custodyId && c.status === 'active');
      if (!prev) {
        res.status(404).json({ error: 'Active custody record not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(prev.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const primaryEmp = employees.find((e) => e.id === newPrimaryId || e.userId === newPrimaryId);
      if (!primaryEmp || (primaryEmp.employeeType ?? 'TDC') !== 'TDC') {
        res.status(400).json({ error: 'Primary custodian must be an active TDC employee', code: 'PRIMARY_MUST_BE_TDC' });
        return;
      }
      const secondaryEmployeeId = typeof b.secondaryEmployeeId === 'string' ? b.secondaryEmployeeId.trim() : '';
      const secondaryEmp = secondaryEmployeeId
        ? employees.find((e) => e.id === secondaryEmployeeId || e.userId === secondaryEmployeeId)
        : undefined;
      const secContrId = secondaryEmp?.contractorId || (typeof b.secondaryContractorId === 'string' ? b.secondaryContractorId.trim() : '');
      const secContractor = secContrId ? contractors.find((c) => c.id === secContrId) : undefined;

      const rev = await resolveEmployeeHandoverRevision({
        store,
        company,
        config,
        primaryEmployeeId: primaryEmp.id,
      });
      config.nextHandoverSeq = rev.nextSeq;
      await store.saveAssetConfig(config);

      const nowIso = new Date().toISOString();
      const nextCustody: AssetCustodyRecord = {
        id: newAssetId('cust'),
        companyId: cid,
        assetId: prev.assetId,
        assetTag: prev.assetTag,
        handoverNumber: rev.handoverNumber,
        baseFormNumber: rev.baseFormNumber,
        revisionNumber: rev.revisionNumber,
        status: 'active',
        primaryEmployeeId: primaryEmp.id,
        primaryEmployeeName: primaryEmp.fullName,
        primaryEmployeeCode: primaryEmp.employeeCode,
        primaryEmployeeType: 'TDC',
        ...(secondaryEmp
          ? {
              secondaryEmployeeId: secondaryEmp.id,
              secondaryEmployeeName: secondaryEmp.fullName,
              secondaryEmployeeCode: secondaryEmp.employeeCode,
              secondaryEmployeeType: secondaryEmp.employeeType ?? 'TDC',
              ...(secContractor
                ? { secondaryContractorId: secContractor.id, secondaryContractorName: secContractor.companyName }
                : {}),
            }
          : {}),
        projectId: prev.projectId,
        projectName: prev.projectName,
        locationId: prev.locationId,
        locationName: prev.locationName,
        deployDate: String(b.deployDate || nowIso.slice(0, 10)).slice(0, 10),
        accessories: typeof b.accessories === 'string' ? b.accessories.trim() : prev.accessories,
        note: typeof b.note === 'string' ? b.note.trim() : undefined,
        remarks: typeof b.remarks === 'string' ? b.remarks.trim() : undefined,
        transferReason: String(b.reason || 'Custodian transfer'),
        createdBy: p.userId,
        createdByName: p.fullName,
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };
      await store.upsertAssetCustody({
        ...prev,
        status: 'transferred',
        transferredToCustodyId: nextCustody.id,
        transferReason: nextCustody.transferReason,
        updatedAtUtc: nowIso,
      });
      await store.upsertAssetCustody(nextCustody);

      const asset = await store.getAssetById(cid, prev.assetId);
      if (asset) {
        asset.activeCustodyId = nextCustody.id;
        asset.updatedBy = p.userId;
        asset.updatedByName = p.fullName;
        asset.updatedAtUtc = nowIso;
        await store.upsertAsset(asset);
      }
      await logAssetActivity(store, {
        companyId: cid,
        assetId: prev.assetId,
        assetTag: prev.assetTag,
        action: 'assets.custody_transferred_person',
        summary: `Transferred ${prev.assetTag} from ${prev.primaryEmployeeName} to ${primaryEmp.fullName} (${rev.handoverNumber})`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      res.json({ handoverNumber: rev.handoverNumber, custody: nextCustody });
    }),
  );

  router.post(
    '/assets/handover/:custodyId/transfer-project',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:transfer'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const custodyId = String(req.params.custodyId || '');
      const store = resolveStore();
      const b = (req.body ?? {}) as Record<string, unknown>;
      const targetProjectId = String(b.projectId || '').trim();
      const targetLocationId = String(b.locationId || '').trim();
      if (!targetProjectId) {
        res.status(400).json({ error: 'Target projectId is required', code: 'VALIDATION_ERROR' });
        return;
      }

      const [company, { config }, custodies, employees, sites, locations] = await Promise.all([
        store.getCompanyById(cid),
        ensureCompanyAssetsSetup(store, cid),
        store.listAssetCustodies(cid),
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
        store.listProjectLocations(cid),
      ]);
      const prev = custodies.find((c) => c.id === custodyId && c.status === 'active');
      if (!prev) {
        res.status(404).json({ error: 'Active custody record not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && (!allowedProjects.has(prev.projectId) || !allowedProjects.has(targetProjectId))) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const targetSite = sites.find((s) => s.id === targetProjectId);
      if (!targetSite) {
        res.status(400).json({ error: 'Target project not found', code: 'INVALID_PROJECT' });
        return;
      }
      const targetLoc = targetLocationId
        ? locations.find((l) => l.id === targetLocationId && l.projectId === targetProjectId)
        : undefined;
      if (targetLocationId && !targetLoc) {
        res.status(400).json({ error: 'Location does not belong to target project', code: 'INVALID_LOCATION' });
        return;
      }
      let nextPrimary = employees.find((e) => e.id === prev.primaryEmployeeId || e.userId === prev.primaryEmployeeId);
      if (typeof b.primaryEmployeeId === 'string' && b.primaryEmployeeId.trim()) {
        nextPrimary = employees.find((e) => e.id === b.primaryEmployeeId || e.userId === b.primaryEmployeeId);
      }
      if (!nextPrimary || (nextPrimary.employeeType ?? 'TDC') !== 'TDC') {
        res.status(400).json({ error: 'Primary custodian must be a TDC employee', code: 'PRIMARY_MUST_BE_TDC' });
        return;
      }

      const rev = await resolveEmployeeHandoverRevision({
        store,
        company,
        config,
        primaryEmployeeId: nextPrimary.id,
        projectCode: targetSite.code,
      });
      config.nextHandoverSeq = rev.nextSeq;
      await store.saveAssetConfig(config);

      const nowIso = new Date().toISOString();
      const nextCustody: AssetCustodyRecord = {
        id: newAssetId('cust'),
        companyId: cid,
        assetId: prev.assetId,
        assetTag: prev.assetTag,
        handoverNumber: rev.handoverNumber,
        baseFormNumber: rev.baseFormNumber,
        revisionNumber: rev.revisionNumber,
        status: 'active',
        primaryEmployeeId: nextPrimary.id,
        primaryEmployeeName: nextPrimary.fullName,
        primaryEmployeeCode: nextPrimary.employeeCode,
        primaryEmployeeType: 'TDC',
        projectId: targetSite.id,
        projectName: targetSite.name,
        ...(targetLoc ? { locationId: targetLoc.id, locationName: targetLoc.name } : {}),
        deployDate: String(b.deployDate || nowIso.slice(0, 10)).slice(0, 10),
        accessories: prev.accessories,
        note: typeof b.note === 'string' ? b.note.trim() : undefined,
        transferReason: String(b.reason || 'Project transfer'),
        createdBy: p.userId,
        createdByName: p.fullName,
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };
      await store.upsertAssetCustody({
        ...prev,
        status: 'transferred',
        transferredToCustodyId: nextCustody.id,
        transferReason: nextCustody.transferReason,
        updatedAtUtc: nowIso,
      });
      await store.upsertAssetCustody(nextCustody);

      const asset = await store.getAssetById(cid, prev.assetId);
      if (asset) {
        asset.projectId = targetSite.id;
        asset.locationId = targetLoc?.id || '';
        asset.activeCustodyId = nextCustody.id;
        asset.updatedBy = p.userId;
        asset.updatedByName = p.fullName;
        asset.updatedAtUtc = nowIso;
        await store.upsertAsset(asset);
      }
      await logAssetActivity(store, {
        companyId: cid,
        assetId: prev.assetId,
        assetTag: prev.assetTag,
        action: 'assets.custody_transferred_project',
        summary: `Transferred ${prev.assetTag} from ${prev.projectName} to ${targetSite.name} (${rev.handoverNumber})`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      res.json({ handoverNumber: rev.handoverNumber, custody: nextCustody });
    }),
  );

  router.post(
    '/assets/handover/:custodyId/return',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const custodyId = String(req.params.custodyId || '');
      const store = resolveStore();
      const b = (req.body ?? {}) as Record<string, unknown>;
      const [custodies, employees] = await Promise.all([
        store.listAssetCustodies(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const cu = custodies.find((c) => c.id === custodyId && c.status === 'active');
      if (!cu) {
        res.status(404).json({ error: 'Active custody record not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(cu.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const nowIso = new Date().toISOString();
      const targetStatus = String(b.targetStatus || 'In store').trim() || 'In store';
      const returnCondition = String(b.returnCondition || '').trim();
      const returnNote = String(b.returnNote || '').trim();

      const returned: AssetCustodyRecord = {
        ...cu,
        status: 'returned',
        returnedAtUtc: nowIso,
        returnedBy: p.userId,
        returnedByName: p.fullName,
        ...(returnCondition ? { returnCondition } : {}),
        ...(returnNote ? { returnNote } : {}),
        updatedAtUtc: nowIso,
      };
      await store.upsertAssetCustody(returned);

      const asset = await store.getAssetById(cid, cu.assetId);
      if (asset) {
        const prevStatus = asset.status;
        asset.status = targetStatus;
        if (returnCondition) asset.condition = returnCondition;
        asset.activeCustodyId = undefined;
        asset.updatedBy = p.userId;
        asset.updatedByName = p.fullName;
        asset.updatedAtUtc = nowIso;
        await store.upsertAsset(asset);
        await store.appendAssetStatusHistory({
          id: newAssetId('ash'),
          companyId: cid,
          assetId: asset.id,
          fromStatus: prevStatus,
          toStatus: targetStatus,
          toCondition: asset.condition,
          reason: returnNote || `Returned to store from ${cu.handoverNumber}`,
          changedBy: p.userId,
          changedByName: p.fullName,
          changedAtUtc: nowIso,
        });
      }
      await logAssetActivity(store, {
        companyId: cid,
        assetId: cu.assetId,
        assetTag: cu.assetTag,
        action: 'assets.returned',
        summary: `Returned ${cu.assetTag} from ${cu.primaryEmployeeName} (${targetStatus})`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      res.json({ custody: returned });
    }),
  );

  router.post(
    '/assets/handover/:custodyId/signed-copy',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const custodyId = String(req.params.custodyId || '');
      const store = resolveStore();
      const [company, custodies, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.listAssetCustodies(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const cu = custodies.find((c) => c.id === custodyId);
      if (!cu || !company) {
        res.status(404).json({ error: 'Custody record not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(cu.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const b = (req.body ?? {}) as Record<string, unknown>;
      const parsed = parseBase64Payload(String(b.dataBase64 || ''), typeof b.mimeType === 'string' ? b.mimeType : undefined);
      if (!parsed || parsed.buffer.length === 0) {
        res.status(400).json({ error: 'Signed copy file dataBase64 is required', code: 'VALIDATION_ERROR' });
        return;
      }
      const originalName = String(b.originalName || `${cu.handoverNumber}-signed.pdf`).trim();
      try {
        const stored = await ctx.documentVault.storeUploadedDocument({
          company,
          employeeId: cu.assetId,
          assetTag: cu.assetTag,
          docType: 'handover_signed',
          originalName,
          mimeType: parsed.mimeType,
          buffer: parsed.buffer,
          uploaderUserId: p.userId,
        });
        const assetDoc: AssetDocumentRecord = {
          id: newAssetId('adoc'),
          companyId: cid,
          assetId: cu.assetId,
          assetTag: cu.assetTag,
          docType: 'handover_signed',
          title: `Signed Handover ${cu.handoverNumber}`,
          storedDocumentId: stored.id,
          legacyFileId: stored.legacyFileId || stored.id,
          originalName: stored.originalName,
          mimeType: stored.mimeType,
          sizeBytes: stored.sizeBytes,
          provider: stored.provider,
          uploadedBy: p.userId,
          uploadedByName: p.fullName,
          uploadedAtUtc: stored.uploadedAtUtc,
        };
        await store.upsertAssetDocument(assetDoc);
        const updatedCustody: AssetCustodyRecord = {
          ...cu,
          signedCopyDocId: assetDoc.id,
          signedCopyName: assetDoc.originalName,
          updatedAtUtc: new Date().toISOString(),
        };
        await store.upsertAssetCustody(updatedCustody);
        await logAssetActivity(store, {
          companyId: cid,
          assetId: cu.assetId,
          assetTag: cu.assetTag,
          action: 'assets.handover_signed_uploaded',
          summary: `Uploaded signed handover copy for ${cu.handoverNumber}`,
          actorUserId: p.userId,
          actorName: p.fullName,
          actorRole: p.role,
        });
        res.status(201).json({ document: assetDoc, custody: updatedCustody });
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(502).json({ error: err instanceof Error ? err.message : 'Upload failed', code: 'PROVIDER_ERROR' });
      }
    }),
  );

  // =========================================================================
  // TASK A7: Physical Audit Cycles, Barcode / Camera Scanning & Export
  // =========================================================================
  router.get(
    '/assets/audit/cycles',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const { activeCycle, allCycles } = await ensureActiveAuditCycle(store, cid, p.userId, p.fullName);
      res.json({ activeCycle, cycles: allCycles });
    }),
  );

  router.post(
    '/assets/audit/cycles/reset',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:audit'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const b = (req.body ?? {}) as Record<string, unknown>;
      const cadence =
        b.cadence === '3_months' ? '3_months' : b.cadence === 'custom' ? 'custom' : '1_month';
      const { activeCycle, entries } = await ensureActiveAuditCycle(store, cid, p.userId, p.fullName);
      const { config, categories } = await ensureCompanyAssetsSetup(store, cid);
      const assets = await store.listAssets(cid);
      const catMap = new Map(categories.map((c) => [c.key, c]));
      const now = new Date();
      const nowIso = now.toISOString();

      let missingBillSnapshot = 0;
      for (const a of assets) {
        if (a.status !== 'Disposed' && computeAssetFlags(a, config, catMap.get(a.categoryKey)).missingBill) {
          missingBillSnapshot += 1;
        }
      }

      const archived: AssetAuditCycle = {
        ...activeCycle,
        status: 'archived',
        archivedAtUtc: nowIso,
        archivedBy: p.userId,
        archivedByName: p.fullName,
        totalCountSnapshot: entries.length,
        verifiedCountSnapshot: entries.filter((e) => e.status === 'verified').length,
        notFoundCountSnapshot: entries.filter((e) => e.status === 'not_found').length,
        missingBillSnapshot,
      };
      await store.upsertAssetAuditCycle(archived);

      const startDate =
        typeof b.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.startDate)
          ? b.startDate
          : nowIso.slice(0, 10);
      const defaultDays = cadence === '3_months' ? 90 : 30;
      const endDate =
        typeof b.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.endDate)
          ? b.endDate
          : new Date(Date.parse(`${startDate}T00:00:00Z`) + defaultDays * 86400_000).toISOString().slice(0, 10);

      const nextCycle: AssetAuditCycle = {
        id: newAssetId('acyc'),
        companyId: cid,
        name:
          typeof b.name === 'string' && b.name.trim()
            ? b.name.trim()
            : `Audit Cycle (${startDate} – ${endDate})`,
        cadence,
        startDate,
        endDate,
        status: 'active',
        createdBy: p.userId,
        createdByName: p.fullName,
        createdAtUtc: nowIso,
      };
      await store.upsertAssetAuditCycle(nextCycle);

      const activeAssets = assets.filter((a) => a.status !== 'Disposed');
      for (const a of activeAssets) {
        await store.upsertAssetAuditEntry({
          id: newAssetId('aaud'),
          companyId: cid,
          cycleId: nextCycle.id,
          assetId: a.id,
          assetTag: a.tag,
          projectId: a.projectId,
          locationId: a.locationId,
          status: 'pending',
          updatedAtUtc: nowIso,
        });
      }

      await logAssetActivity(store, {
        companyId: cid,
        assetId: nextCycle.id,
        assetTag: 'AUDIT',
        action: 'assets.audit_cycle_reset',
        summary: `Archived "${archived.name}" and started new audit cycle "${nextCycle.name}"`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });

      res.status(201).json({ archivedCycle: archived, activeCycle: nextCycle });
    }),
  );

  router.get(
    '/assets/audit/entries',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const canViewCustodian = hasPerm(p, 'assets:view_custodian');
      const requestedCycleId = typeof req.query.cycleId === 'string' ? req.query.cycleId.trim() : '';
      const tab = String(req.query.tab || 'full_fleet');
      const projectFilter = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
      const locationFilter = typeof req.query.locationId === 'string' ? req.query.locationId.trim() : '';
      const q = String(req.query.q || '').trim().toLowerCase();

      const { activeCycle, allCycles } = await ensureActiveAuditCycle(store, cid, p.userId, p.fullName);
      const cycle = allCycles.find((c) => c.id === requestedCycleId) ?? activeCycle;

      const [{ config, categories }, rawEntries, assets, custodies, sites, locations, employees] = await Promise.all([
        ensureCompanyAssetsSetup(store, cid),
        store.listAssetAuditEntries(cid, cycle.id),
        store.listAssets(cid),
        store.listAssetCustodies(cid),
        store.listWorkSites(cid),
        store.listProjectLocations(cid),
        store.listEmployees(cid, '', ''),
      ]);

      const allowedProjects = getAllowedProjectIds(p, employees);
      const assetMap = new Map(assets.map((a) => [a.id, a]));
      const catMap = new Map(categories.map((c) => [c.key, c]));
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const locMap = new Map(locations.map((l) => [l.id, l]));
      const activeCustodyByAsset = new Map<string, AssetCustodyRecord>();
      for (const cu of custodies) {
        if (cu.status === 'active') activeCustodyByAsset.set(cu.assetId, cu);
      }

      const scoped = rawEntries
        .map((entry) => {
          const asset = assetMap.get(entry.assetId);
          if (!asset) return null;
          const projId = asset.projectId || entry.projectId;
          if (allowedProjects && !allowedProjects.has(projId)) return null;
          if (projectFilter && projId !== projectFilter) return null;
          if (locationFilter && asset.locationId !== locationFilter) return null;
          const flags = computeAssetFlags(asset, config, catMap.get(asset.categoryKey));
          const cu = activeCustodyByAsset.get(asset.id);
          return {
            ...entry,
            description: asset.description,
            categoryName: asset.categoryName,
            brand: asset.brand,
            model: asset.model,
            serialNumber: asset.serialNumber,
            statusInRegister: asset.status,
            condition: asset.condition,
            projectId: projId,
            projectName: siteMap.get(projId)?.name || '',
            locationId: asset.locationId,
            locationName: locMap.get(asset.locationId)?.name || '',
            custodianName: canViewCustodian ? cu?.primaryEmployeeName || '' : '',
            custodianCode: canViewCustodian ? cu?.primaryEmployeeCode || '' : '',
            missingBill: flags.missingBill,
            missingOracle: flags.missingOracle,
            qrToken: asset.qrToken,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      const total = scoped.length;
      const verified = scoped.filter((e) => e.status === 'verified').length;
      const notFound = scoped.filter((e) => e.status === 'not_found').length;
      const pending = scoped.filter((e) => e.status === 'pending').length;
      const missingBills = scoped.filter((e) => e.missingBill).length;
      const progressPct = total > 0 ? Math.round(((verified + notFound) / total) * 100) : 0;

      const items = scoped.filter((row) => {
        if (tab === 'verified' && row.status !== 'verified' && row.status !== 'not_found') return false;
        if (tab === 'pending' && row.status !== 'pending') return false;
        if (tab === 'missing_bills' && !row.missingBill) return false;
        if (q) {
          const hay = [
            row.assetTag,
            row.description,
            row.serialNumber,
            row.brand,
            row.model,
            row.custodianName,
            row.projectName,
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      res.json({
        cycle,
        cycles: allCycles,
        stats: { total, verified, notFound, pending, missingBills, progressPct },
        items,
      });
    }),
  );

  router.get(
    '/assets/audit/scan/:code',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:audit'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const rawCode = String(req.params.code || '').trim();
      const tokenOrCode = extractQrTokenFromScannedInput(rawCode);
      const lower = tokenOrCode.toLowerCase();
      const [assets, employees, sites] = await Promise.all([
        store.listAssets(cid),
        store.listEmployees(cid, '', ''),
        store.listWorkSites(cid),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const matched = assets.find(
        (a) =>
          a.qrToken === tokenOrCode ||
          a.tag.toLowerCase() === lower ||
          a.serialNumber.toLowerCase() === lower ||
          a.oemSerialNumber.toLowerCase() === lower,
      );
      if (!matched) {
        res.status(404).json({ error: `No asset matches scanned code "${rawCode}"`, code: 'SCAN_NOT_FOUND' });
        return;
      }
      if (allowedProjects && !allowedProjects.has(matched.projectId)) {
        res.status(403).json({ error: 'Asset belongs to an unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const { activeCycle, entries } = await ensureActiveAuditCycle(store, cid, p.userId, p.fullName);
      const entry = entries.find((e) => e.assetId === matched.id);
      res.json({
        asset: {
          id: matched.id,
          tag: matched.tag,
          description: matched.description,
          categoryName: matched.categoryName,
          serialNumber: matched.serialNumber,
          status: matched.status,
          condition: matched.condition,
          projectId: matched.projectId,
          projectName: sites.find((s) => s.id === matched.projectId)?.name || '',
        },
        cycleId: activeCycle.id,
        entry,
      });
    }),
  );

  router.post(
    '/assets/audit/entries/:assetId/mark',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:audit'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const assetId = String(req.params.assetId || '');
      const store = resolveStore();
      const b = (req.body ?? {}) as Record<string, unknown>;
      const status = b.status === 'not_found' ? 'not_found' : b.status === 'pending' ? 'pending' : 'verified';
      const scanMethod =
        b.scanMethod === 'usb_scanner' || b.scanMethod === 'camera_qr' ? b.scanMethod : 'manual';

      const [asset, employees] = await Promise.all([
        store.getAssetById(cid, assetId),
        store.listEmployees(cid, '', ''),
      ]);
      if (!asset) {
        res.status(404).json({ error: 'Asset not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const { activeCycle, entries } = await ensureActiveAuditCycle(store, cid, p.userId, p.fullName);
      const nowIso = new Date().toISOString();
      const existing = entries.find((e) => e.assetId === asset.id);
      const verifiedCondition =
        typeof b.verifiedCondition === 'string' && b.verifiedCondition.trim() ? b.verifiedCondition.trim() : undefined;

      const updated: AssetAuditEntry = {
        id: existing?.id || newAssetId('aaud'),
        companyId: cid,
        cycleId: activeCycle.id,
        assetId: asset.id,
        assetTag: asset.tag,
        projectId: asset.projectId,
        locationId: asset.locationId,
        status,
        scanMethod,
        ...(verifiedCondition ? { verifiedCondition } : {}),
        ...(typeof b.note === 'string' && b.note.trim() ? { note: b.note.trim() } : {}),
        checkedBy: p.userId,
        checkedByName: p.fullName,
        checkedAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };
      await store.upsertAssetAuditEntry(updated);

      if (verifiedCondition && verifiedCondition !== asset.condition) {
        asset.condition = verifiedCondition;
        asset.updatedBy = p.userId;
        asset.updatedByName = p.fullName;
        asset.updatedAtUtc = nowIso;
        await store.upsertAsset(asset);
      }

      await logAssetActivity(store, {
        companyId: cid,
        assetId: asset.id,
        assetTag: asset.tag,
        action: status === 'verified' ? 'assets.audit_verified' : 'assets.audit_not_found',
        summary: `Physical audit (${scanMethod}): ${asset.tag} marked "${status}"`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
        meta: { cycleId: activeCycle.id, scanMethod },
      });

      res.json({ entry: updated });
    }),
  );

  router.get(
    '/assets/audit/export',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:export'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const cycleId = typeof req.query.cycleId === 'string' ? req.query.cycleId.trim() : '';
      const { activeCycle, allCycles } = await ensureActiveAuditCycle(store, cid, p.userId, p.fullName);
      const cycle = allCycles.find((c) => c.id === cycleId) ?? activeCycle;
      const [entries, assets, sites, employees] = await Promise.all([
        store.listAssetAuditEntries(cid, cycle.id),
        store.listAssets(cid),
        store.listWorkSites(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const assetMap = new Map(assets.map((a) => [a.id, a]));
      const siteMap = new Map(sites.map((s) => [s.id, s]));

      const rows = entries.filter((e) => !allowedProjects || allowedProjects.has(e.projectId));
      const headers = ['Cycle', 'AssetTag', 'Description', 'SerialNumber', 'Project', 'AuditStatus', 'ScanMethod', 'CheckedBy', 'CheckedAtUtc', 'Note'];
      const lines = [
        headers.join(','),
        ...rows.map((e) => {
          const a = assetMap.get(e.assetId);
          return [
            csvEscape(cycle.name),
            csvEscape(e.assetTag),
            csvEscape(a?.description || ''),
            csvEscape(a?.serialNumber || ''),
            csvEscape(siteMap.get(e.projectId)?.name || ''),
            csvEscape(e.status),
            csvEscape(e.scanMethod || ''),
            csvEscape(e.checkedByName || ''),
            csvEscape(e.checkedAtUtc || ''),
            csvEscape(e.note || ''),
          ].join(',');
        }),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="physical-audit-${cycle.startDate}.csv"`);
      res.send(lines.join('\n'));
    }),
  );

  router.get(
    '/assets/audit/pdf',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const cycleId = typeof req.query.cycleId === 'string' ? req.query.cycleId.trim() : '';
      const orientation = req.query.orientation === 'portrait' ? 'portrait' : 'landscape';
      const [company, { activeCycle, allCycles }] = await Promise.all([
        store.getCompanyById(cid),
        ensureActiveAuditCycle(store, cid, p.userId, p.fullName),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const cycle = allCycles.find((c) => c.id === cycleId) ?? activeCycle;
      const [entries, assets, sites, employees] = await Promise.all([
        store.listAssetAuditEntries(cid, cycle.id),
        store.listAssets(cid),
        store.listWorkSites(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const assetMap = new Map(assets.map((a) => [a.id, a]));
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const rows = entries.filter((e) => !allowedProjects || allowedProjects.has(e.projectId));

      const pdfBuffer = await renderGenericTableReportPdf({
        company,
        fileStorage: ctx.fileStorage,
        title: `Physical Audit Report — ${cycle.name}`,
        filtersSummary: `Cycle: ${cycle.startDate} to ${cycle.endDate} · Total: ${rows.length}`,
        preparedBy: p.fullName,
        paperSize: 'A4',
        orientation,
        columns: [
          { key: 'tag', header: 'Tag', widthWeight: 1.1 },
          { key: 'desc', header: 'Description', widthWeight: 1.9 },
          { key: 'serial', header: 'Serial #', widthWeight: 1.1 },
          { key: 'proj', header: 'Project', widthWeight: 1.2 },
          { key: 'status', header: 'Audit Status', widthWeight: 0.9 },
          { key: 'by', header: 'Checked By', widthWeight: 1.1 },
          { key: 'note', header: 'Note', widthWeight: 1.2 },
        ],
        rows: rows.map((e) => {
          const a = assetMap.get(e.assetId);
          return {
            tag: e.assetTag,
            desc: a?.description || '—',
            serial: a?.serialNumber || '—',
            proj: siteMap.get(e.projectId)?.name || '—',
            status: e.status === 'verified' ? 'OK' : e.status === 'not_found' ? 'Missing' : 'Pending',
            by: e.checkedByName || '—',
            note: e.note || '—',
          };
        }),
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="physical-audit-${cycle.startDate}.pdf"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(pdfBuffer);
    }),
  );

  // =========================================================================
  // TASK A8: Valuation Report, Document Vault Hub, System Log & Requests
  // =========================================================================
  async function computeValuationReport(req: RequestWithAuth) {
    const p = req.principal!;
    const cid = p.activeCompanyId;
    const store = resolveStore();
    const canViewValue = hasPerm(p, 'assets:view_value');
    const canViewCustodian = hasPerm(p, 'assets:view_custodian');
    const projectFilter = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
    const locationFilter = typeof req.query.locationId === 'string' ? req.query.locationId.trim() : '';
    const warrantyDays = [30, 60, 90].includes(Number(req.query.warrantyDays))
      ? Number(req.query.warrantyDays)
      : 60;

    const [{ config, categories }, allAssets, custodies, sites, locations, employees, contractors] = await Promise.all([
      ensureCompanyAssetsSetup(store, cid),
      store.listAssets(cid),
      store.listAssetCustodies(cid),
      store.listWorkSites(cid),
      store.listProjectLocations(cid),
      store.listEmployees(cid, '', ''),
      store.listContractors(cid),
    ]);

    const allowedProjects = getAllowedProjectIds(p, employees);
    const catMap = new Map(categories.map((c) => [c.key, c]));
    const siteMap = new Map(sites.map((s) => [s.id, s]));
    const locMap = new Map(locations.map((l) => [l.id, l]));
    const contrMap = new Map(contractors.map((c) => [c.id, c]));
    const empById = new Map<string, EmployeeRecord>();
    for (const e of employees) {
      empById.set(e.id, e);
      empById.set(e.userId, e);
    }

    const scopedAssets = allAssets.filter((a) => {
      if (allowedProjects && !allowedProjects.has(a.projectId)) return false;
      if (projectFilter && a.projectId !== projectFilter) return false;
      if (locationFilter && a.locationId !== locationFilter) return false;
      return true;
    });

    const projectRowsMap = new Map<
      string,
      {
        projectId: string;
        projectName: string;
        assetCount: number;
        movableCount: number;
        fixedCount: number;
        nonMovableCount: number;
        movableValue: number;
        fixedValue: number;
        nonMovableValue: number;
        combinedTotalValue: number;
        bookValue: number;
      }
    >();

    const warrantyExpiryRows: Array<Record<string, unknown>> = [];
    const missingDocRows: Array<Record<string, unknown>> = [];
    const assetById = new Map<string, AssetRecord>();

    for (const a of scopedAssets) {
      assetById.set(a.id, a);
      const flags = computeAssetFlags(a, config, catMap.get(a.categoryKey));
      const pId = a.projectId || 'unassigned';
      const pr = projectRowsMap.get(pId) ?? {
        projectId: pId,
        projectName: siteMap.get(pId)?.name || 'Unassigned / Store',
        assetCount: 0,
        movableCount: 0,
        fixedCount: 0,
        nonMovableCount: 0,
        movableValue: 0,
        fixedValue: 0,
        nonMovableValue: 0,
        combinedTotalValue: 0,
        bookValue: 0,
      };
      if (a.status !== 'Disposed') {
        pr.assetCount += 1;
        const val = flags.totalCostValue;
        const cls = (a.assetClass || 'Movable').toLowerCase();
        if (cls.includes('non')) {
          pr.nonMovableCount += 1;
          pr.nonMovableValue += val;
        } else if (cls.includes('fix')) {
          pr.fixedCount += 1;
          pr.fixedValue += val;
        } else {
          pr.movableCount += 1;
          pr.movableValue += val;
        }
        pr.combinedTotalValue += val;
        pr.bookValue += flags.currentBookValue;
      }
      projectRowsMap.set(pId, pr);

      if (
        a.status !== 'Disposed' &&
        flags.daysToWarrantyExpiry !== null &&
        flags.daysToWarrantyExpiry <= warrantyDays
      ) {
        warrantyExpiryRows.push({
          assetId: a.id,
          tag: a.tag,
          description: a.description,
          categoryName: a.categoryName,
          projectName: siteMap.get(a.projectId)?.name || '',
          vendor: a.vendor,
          warrantyExpiry: a.warrantyExpiry,
          daysRemaining: flags.daysToWarrantyExpiry,
          warrantyStatus: flags.warrantyStatus,
          warrantyColorToken: flags.warrantyColorToken,
          ...(canViewValue ? { totalValue: flags.totalCostValue, bookValue: flags.currentBookValue } : {}),
        });
      }

      if (a.status !== 'Disposed' && (flags.missingBill || flags.missingOracle)) {
        missingDocRows.push({
          assetId: a.id,
          tag: a.tag,
          description: a.description,
          categoryName: a.categoryName,
          projectName: siteMap.get(a.projectId)?.name || '',
          locationName: locMap.get(a.locationId)?.name || '',
          invoiceNumber: a.invoiceNumber,
          oracleRef: a.oracleRef,
          missingBill: flags.missingBill,
          missingOracle: flags.missingOracle,
          ...(canViewValue ? { totalValue: flags.totalCostValue } : {}),
        });
      }
    }

    const activeCustodies = custodies.filter((cu) => {
      if (cu.status !== 'active') return false;
      if (allowedProjects && !allowedProjects.has(cu.projectId)) return false;
      if (projectFilter && cu.projectId !== projectFilter) return false;
      if (locationFilter && cu.locationId !== locationFilter) return false;
      return true;
    });

    const empGroup = new Map<
      string,
      {
        employeeId: string;
        employeeName: string;
        employeeCode: string;
        department: string;
        projectName: string;
        assetCount: number;
        totalValue: number;
        bookValue: number;
        tags: string[];
      }
    >();

    const contractorGroup = new Map<
      string,
      {
        contractorId: string;
        contractorName: string;
        liveHardwareCount: number;
        totalValue: number;
        bookValue: number;
        holders: Set<string>;
        tags: string[];
      }
    >();

    for (const cu of activeCustodies) {
      const a = assetById.get(cu.assetId);
      if (!a || a.status === 'Disposed') continue;
      const flags = computeAssetFlags(a, config, catMap.get(a.categoryKey));

      // Separate contractor-assigned hardware from company employee custody totals cleanly
      if (cu.secondaryEmployeeType === 'Contractor' || cu.secondaryContractorId) {
        const cKey = cu.secondaryContractorId || cu.secondaryContractorName || 'contractor-general';
        const contrName =
          cu.secondaryContractorName ||
          (cu.secondaryContractorId ? contrMap.get(cu.secondaryContractorId)?.companyName : '') ||
          'Contractor';
        const cg = contractorGroup.get(cKey) ?? {
          contractorId: cKey,
          contractorName: contrName,
          liveHardwareCount: 0,
          totalValue: 0,
          bookValue: 0,
          holders: new Set<string>(),
          tags: [],
        };
        cg.liveHardwareCount += 1;
        cg.totalValue += flags.totalCostValue;
        cg.bookValue += flags.currentBookValue;
        if (cu.secondaryEmployeeName) cg.holders.add(cu.secondaryEmployeeName);
        cg.tags.push(cu.assetTag);
        contractorGroup.set(cKey, cg);
      } else {
        const prim = empById.get(cu.primaryEmployeeId);
        const eg = empGroup.get(cu.primaryEmployeeId) ?? {
          employeeId: cu.primaryEmployeeId,
          employeeName: canViewCustodian ? cu.primaryEmployeeName : 'Restricted',
          employeeCode: canViewCustodian ? cu.primaryEmployeeCode || '' : '',
          department: prim?.department || '',
          projectName: cu.projectName,
          assetCount: 0,
          totalValue: 0,
          bookValue: 0,
          tags: [],
        };
        eg.assetCount += 1;
        eg.totalValue += flags.totalCostValue;
        eg.bookValue += flags.currentBookValue;
        eg.tags.push(cu.assetTag);
        empGroup.set(cu.primaryEmployeeId, eg);
      }
    }

    const projectValues = Array.from(projectRowsMap.values()).map((r) => ({
      projectId: r.projectId,
      projectName: r.projectName,
      assetCount: r.assetCount,
      movableCount: r.movableCount,
      fixedCount: r.fixedCount,
      nonMovableCount: r.nonMovableCount,
      ...(canViewValue
        ? {
            movableValue: Number(r.movableValue.toFixed(2)),
            fixedValue: Number(r.fixedValue.toFixed(2)),
            nonMovableValue: Number(r.nonMovableValue.toFixed(2)),
            combinedTotalValue: Number(r.combinedTotalValue.toFixed(2)),
            bookValue: Number(r.bookValue.toFixed(2)),
          }
        : {}),
    }));

    const employeeCustody = Array.from(empGroup.values()).map((e) => ({
      employeeId: e.employeeId,
      employeeName: e.employeeName,
      employeeCode: e.employeeCode,
      department: e.department,
      projectName: e.projectName,
      assetCount: e.assetCount,
      tags: e.tags,
      ...(canViewValue
        ? {
            totalValue: Number(e.totalValue.toFixed(2)),
            bookValue: Number(e.bookValue.toFixed(2)),
          }
        : {}),
    }));

    const contractorAssets = Array.from(contractorGroup.values()).map((c) => ({
      contractorId: c.contractorId,
      contractorName: c.contractorName,
      liveHardwareCount: c.liveHardwareCount,
      holderCount: c.holders.size,
      holders: canViewCustodian ? Array.from(c.holders) : [],
      tags: c.tags,
      ...(canViewValue
        ? {
            totalValue: Number(c.totalValue.toFixed(2)),
            bookValue: Number(c.bookValue.toFixed(2)),
          }
        : {}),
    }));

    warrantyExpiryRows.sort((a, b) => Number(a.daysRemaining) - Number(b.daysRemaining));

    return {
      canViewValue,
      warrantyDays,
      projectValues,
      employeeCustody,
      contractorAssets,
      warrantyExpiry: warrantyExpiryRows,
      missingDocs: missingDocRows,
    };
  }

  router.get(
    '/assets/reports/valuation',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      res.json(await computeValuationReport(req));
    }),
  );

  router.get(
    '/assets/reports/valuation/export',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:export'),
    asyncHandler(async (req, res) => {
      const report = await computeValuationReport(req);
      const tab = String(req.query.tab || 'project_values');
      let lines: string[] = [];

      if (tab === 'employee_custody') {
        const hdr = ['EmployeeCode', 'EmployeeName', 'Department', 'Project', 'AssetCount', 'Tags', ...(report.canViewValue ? ['TotalValue', 'BookValue'] : [])];
        lines = [
          hdr.join(','),
          ...report.employeeCustody.map((r) =>
            [
              csvEscape(r.employeeCode),
              csvEscape(r.employeeName),
              csvEscape(r.department),
              csvEscape(r.projectName),
              csvEscape(r.assetCount),
              csvEscape(r.tags.join('; ')),
              ...(report.canViewValue ? [csvEscape((r as { totalValue?: number }).totalValue), csvEscape((r as { bookValue?: number }).bookValue)] : []),
            ].join(','),
          ),
        ];
      } else if (tab === 'contractor_assets') {
        const hdr = ['Contractor', 'LiveHardwareCount', 'Tags', ...(report.canViewValue ? ['TotalValue', 'BookValue'] : [])];
        lines = [
          hdr.join(','),
          ...report.contractorAssets.map((r) =>
            [
              csvEscape(r.contractorName),
              csvEscape(r.liveHardwareCount),
              csvEscape(r.tags.join('; ')),
              ...(report.canViewValue ? [csvEscape((r as { totalValue?: number }).totalValue), csvEscape((r as { bookValue?: number }).bookValue)] : []),
            ].join(','),
          ),
        ];
      } else if (tab === 'warranty_expiry') {
        const hdr = ['AssetTag', 'Description', 'Category', 'Project', 'Vendor', 'WarrantyExpiry', 'DaysRemaining', 'Status'];
        lines = [
          hdr.join(','),
          ...report.warrantyExpiry.map((r) =>
            [
              csvEscape(String(r.tag)),
              csvEscape(String(r.description)),
              csvEscape(String(r.categoryName)),
              csvEscape(String(r.projectName)),
              csvEscape(String(r.vendor || '')),
              csvEscape(String(r.warrantyExpiry)),
              csvEscape(Number(r.daysRemaining)),
              csvEscape(String(r.warrantyStatus)),
            ].join(','),
          ),
        ];
      } else if (tab === 'missing_docs') {
        const hdr = ['AssetTag', 'Description', 'Project', 'Location', 'MissingBill', 'MissingOracle', 'InvoiceNumber', 'OracleRef'];
        lines = [
          hdr.join(','),
          ...report.missingDocs.map((r) =>
            [
              csvEscape(String(r.tag)),
              csvEscape(String(r.description)),
              csvEscape(String(r.projectName)),
              csvEscape(String(r.locationName)),
              csvEscape(Boolean(r.missingBill)),
              csvEscape(Boolean(r.missingOracle)),
              csvEscape(String(r.invoiceNumber || '')),
              csvEscape(String(r.oracleRef || '')),
            ].join(','),
          ),
        ];
      } else {
        const hdr = [
          'Project',
          'AssetCount',
          'MovableCount',
          'FixedCount',
          'NonMovableCount',
          ...(report.canViewValue ? ['MovableValue', 'FixedValue', 'NonMovableValue', 'CombinedTotalValue', 'BookValue'] : []),
        ];
        lines = [
          hdr.join(','),
          ...report.projectValues.map((r) => {
            const x = r as Record<string, unknown>;
            return [
              csvEscape(r.projectName),
              csvEscape(r.assetCount),
              csvEscape(r.movableCount),
              csvEscape(r.fixedCount),
              csvEscape(r.nonMovableCount),
              ...(report.canViewValue
                ? [
                    csvEscape(Number(x.movableValue || 0)),
                    csvEscape(Number(x.fixedValue || 0)),
                    csvEscape(Number(x.nonMovableValue || 0)),
                    csvEscape(Number(x.combinedTotalValue || 0)),
                    csvEscape(Number(x.bookValue || 0)),
                  ]
                : []),
            ].join(',');
          }),
        ];
      }

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="asset-valuation-${tab}.csv"`);
      res.send(lines.join('\n'));
    }),
  );

  router.get(
    '/assets/reports/valuation/pdf',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const store = resolveStore();
      const company = await store.getCompanyById(p.activeCompanyId);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const report = await computeValuationReport(req);
      const tab = String(req.query.tab || 'project_values');
      const orientation = req.query.orientation === 'portrait' ? 'portrait' : 'landscape';

      let title = 'Asset Valuation Report — Project Values';
      let columns: Array<{ key: string; header: string; widthWeight: number; align?: 'left' | 'right' | 'center' }> = [];
      let rows: Array<Record<string, string | number>> = [];

      if (tab === 'employee_custody') {
        title = 'Asset Valuation — Employee Custody Summary';
        columns = [
          { key: 'code', header: 'Emp ID', widthWeight: 1 },
          { key: 'name', header: 'Employee Name', widthWeight: 1.8 },
          { key: 'dept', header: 'Department', widthWeight: 1.2 },
          { key: 'proj', header: 'Project', widthWeight: 1.4 },
          { key: 'cnt', header: 'Assets', widthWeight: 0.7, align: 'right' },
          { key: 'tags', header: 'Tags', widthWeight: 2.2 },
          ...(report.canViewValue
            ? [
                { key: 'val', header: 'Total Value', widthWeight: 1.1, align: 'right' as const },
                { key: 'book', header: 'Book Value', widthWeight: 1.1, align: 'right' as const },
              ]
            : []),
        ];
        rows = report.employeeCustody.map((r) => ({
          code: r.employeeCode || '—',
          name: r.employeeName,
          dept: r.department || '—',
          proj: r.projectName || '—',
          cnt: r.assetCount,
          tags: r.tags.join(', '),
          ...(report.canViewValue
            ? {
                val: Number((r as { totalValue?: number }).totalValue || 0).toFixed(2),
                book: Number((r as { bookValue?: number }).bookValue || 0).toFixed(2),
              }
            : {}),
        }));
      } else if (tab === 'contractor_assets') {
        title = 'Asset Valuation — Contractor Hardware';
        columns = [
          { key: 'name', header: 'Contractor', widthWeight: 2 },
          { key: 'cnt', header: 'Live Hardware', widthWeight: 0.9, align: 'right' },
          { key: 'tags', header: 'Asset Tags', widthWeight: 2.6 },
          ...(report.canViewValue
            ? [
                { key: 'val', header: 'Total Value', widthWeight: 1.1, align: 'right' as const },
                { key: 'book', header: 'Book Value', widthWeight: 1.1, align: 'right' as const },
              ]
            : []),
        ];
        rows = report.contractorAssets.map((r) => ({
          name: r.contractorName,
          cnt: r.liveHardwareCount,
          tags: r.tags.join(', '),
          ...(report.canViewValue
            ? {
                val: Number((r as { totalValue?: number }).totalValue || 0).toFixed(2),
                book: Number((r as { bookValue?: number }).bookValue || 0).toFixed(2),
              }
            : {}),
        }));
      } else if (tab === 'warranty_expiry') {
        title = `Warranty Expiry Report (${report.warrantyDays} Days Window)`;
        columns = [
          { key: 'tag', header: 'Tag', widthWeight: 1.2 },
          { key: 'desc', header: 'Description', widthWeight: 2.0 },
          { key: 'proj', header: 'Project', widthWeight: 1.3 },
          { key: 'vendor', header: 'Vendor', widthWeight: 1.2 },
          { key: 'exp', header: 'Expiry Date', widthWeight: 1.0 },
          { key: 'days', header: 'Days Left', widthWeight: 0.8, align: 'right' },
          { key: 'st', header: 'Status', widthWeight: 0.9 },
        ];
        rows = report.warrantyExpiry.map((r) => ({
          tag: String(r.tag),
          desc: String(r.description),
          proj: String(r.projectName),
          vendor: String(r.vendor || '—'),
          exp: String(r.warrantyExpiry),
          days: Number(r.daysRemaining),
          st: String(r.warrantyStatus),
        }));
      } else if (tab === 'missing_docs') {
        title = 'Missing Documents & Oracle Reference Report';
        columns = [
          { key: 'tag', header: 'Tag', widthWeight: 1.2 },
          { key: 'desc', header: 'Description', widthWeight: 2.1 },
          { key: 'proj', header: 'Project', widthWeight: 1.3 },
          { key: 'bill', header: 'Bill / Invoice', widthWeight: 1.1 },
          { key: 'ora', header: 'Oracle Ref', widthWeight: 1.1 },
        ];
        rows = report.missingDocs.map((r) => ({
          tag: String(r.tag),
          desc: String(r.description),
          proj: String(r.projectName),
          bill: r.missingBill ? 'Missing' : String(r.invoiceNumber || 'OK'),
          ora: r.missingOracle ? 'Missing' : String(r.oracleRef || 'OK'),
        }));
      } else {
        columns = [
          { key: 'proj', header: 'Project', widthWeight: 1.8 },
          { key: 'cnt', header: 'Assets', widthWeight: 0.7, align: 'right' },
          { key: 'mov', header: 'Movable', widthWeight: 0.7, align: 'right' },
          { key: 'fix', header: 'Fixed', widthWeight: 0.7, align: 'right' },
          { key: 'nmov', header: 'Non-Movable', widthWeight: 0.8, align: 'right' },
          ...(report.canViewValue
            ? [
                { key: 'tot', header: 'Total Value', widthWeight: 1.1, align: 'right' as const },
                { key: 'book', header: 'Book Value', widthWeight: 1.1, align: 'right' as const },
              ]
            : []),
        ];
        rows = report.projectValues.map((r) => {
          const x = r as Record<string, unknown>;
          return {
            proj: r.projectName,
            cnt: r.assetCount,
            mov: r.movableCount,
            fix: r.fixedCount,
            nmov: r.nonMovableCount,
            ...(report.canViewValue
              ? {
                  tot: Number(x.combinedTotalValue || 0).toFixed(2),
                  book: Number(x.bookValue || 0).toFixed(2),
                }
              : {}),
          };
        });
      }

      const pdfBuffer = await renderGenericTableReportPdf({
        company,
        fileStorage: ctx.fileStorage,
        title,
        filtersSummary: `Tab: ${tab}`,
        preparedBy: p.fullName,
        paperSize: 'A4',
        orientation,
        columns,
        rows,
      });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="asset-valuation-${tab}.pdf"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(pdfBuffer);
    }),
  );

  router.get(
    '/assets/documents',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:view_documents'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const assetIdFilter = typeof req.query.assetId === 'string' ? req.query.assetId.trim() : undefined;
      const docTypeFilter = typeof req.query.docType === 'string' ? req.query.docType.trim() : '';
      const projectFilter = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
      const q = String(req.query.q || '').trim().toLowerCase();

      const [docs, assets, sites, employees] = await Promise.all([
        store.listAssetDocuments(cid, assetIdFilter),
        store.listAssets(cid),
        store.listWorkSites(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const assetMap = new Map(assets.map((a) => [a.id, a]));
      const siteMap = new Map(sites.map((s) => [s.id, s]));

      const items = docs
        .filter((d) => {
          const asset = assetMap.get(d.assetId);
          if (allowedProjects && asset && !allowedProjects.has(asset.projectId)) return false;
          if (projectFilter && asset?.projectId !== projectFilter) return false;
          if (docTypeFilter && d.docType !== docTypeFilter) return false;
          if (q) {
            const hay = [d.assetTag, d.title, d.originalName, d.docType, asset?.description || ''].join(' ').toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
        .map((d) => {
          const asset = assetMap.get(d.assetId);
          return {
            ...d,
            assetDescription: asset?.description || '',
            projectId: asset?.projectId || '',
            projectName: asset?.projectId ? siteMap.get(asset.projectId)?.name || '' : '',
            downloadUrl: `/api/v1/assets/documents/${encodeURIComponent(d.id)}/download`,
          };
        });
      res.json({ items });
    }),
  );

  router.get(
    '/assets/documents/:docId/download',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:view_documents'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const docId = String(req.params.docId || '');
      const store = resolveStore();
      const [docs, employees] = await Promise.all([
        store.listAssetDocuments(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const doc = docs.find((d) => d.id === docId || d.storedDocumentId === docId);
      if (!doc) {
        res.status(404).json({ error: 'Asset document not found', code: 'NOT_FOUND' });
        return;
      }
      const asset = await store.getAssetById(cid, doc.assetId);
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && asset && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      try {
        const file = await ctx.documentVault.readDocumentBytesByFileId(cid, doc.storedDocumentId);
        if (!file) {
          res.status(404).json({ error: 'Document bytes unavailable', code: 'NOT_FOUND' });
          return;
        }
        res.setHeader('Content-Type', file.mimeType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Content-Disposition', `inline; filename="${file.originalName.replace(/"/g, '')}"`);
        res.send(file.buffer);
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(502).json({ error: err instanceof Error ? err.message : 'Download failed', code: 'PROVIDER_ERROR' });
      }
    }),
  );

  router.delete(
    '/assets/documents/:docId',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const docId = String(req.params.docId || '');
      const store = resolveStore();
      const [docs, employees] = await Promise.all([
        store.listAssetDocuments(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const doc = docs.find((d) => d.id === docId);
      if (!doc) {
        res.status(404).json({ error: 'Document not found', code: 'NOT_FOUND' });
        return;
      }
      const asset = await store.getAssetById(cid, doc.assetId);
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && asset && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      await store.deleteAssetDocument(cid, doc.id);
      await logAssetActivity(store, {
        companyId: cid,
        assetId: doc.assetId,
        assetTag: doc.assetTag,
        action: 'assets.document_deleted',
        summary: `Removed ${doc.docType} document "${doc.originalName}"`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      res.status(204).end();
    }),
  );

  router.get(
    '/assets/system-log',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const canViewValue = hasPerm(p, 'assets:view_value');
      const actionFilter = String(req.query.action || '').trim().toLowerCase();
      const assetIdFilter = String(req.query.assetId || '').trim();
      const assetTagFilter = String(req.query.assetTag || '').trim().toLowerCase();
      const summaryFilter = String(req.query.summary || '').trim().toLowerCase();
      const actorNameFilter = String(req.query.actorName || '').trim().toLowerCase();
      const dateFrom = String(req.query.dateFrom || '').trim();
      const dateTo = String(req.query.dateTo || '').trim();
      const q = String(req.query.q || '').trim().toLowerCase();
      const [activities, assets, employees] = await Promise.all([
        store.listAssetActivities(cid, assetIdFilter || undefined),
        store.listAssets(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const assetMap = new Map(assets.map((a) => [a.id, a]));

      const actionSet = new Set<string>();
      for (const act of activities) {
        if (act.action) actionSet.add(act.action);
      }

      const filtered = activities
        .filter((act) => {
          const asset = assetMap.get(act.assetId);
          if (allowedProjects && asset && !allowedProjects.has(asset.projectId)) return false;
          if (actionFilter && String(act.action || '').toLowerCase() !== actionFilter) return false;
          if (assetTagFilter && !String(act.assetTag || '').toLowerCase().includes(assetTagFilter)) return false;
          if (summaryFilter && !String(act.summary || '').toLowerCase().includes(summaryFilter)) return false;
          if (actorNameFilter && !String(act.actorName || '').toLowerCase().includes(actorNameFilter)) return false;
          if (dateFrom || dateTo) {
            const ymd = String(act.createdAtUtc || '').slice(0, 10);
            if (!ymd) return false;
            if (dateFrom && ymd < dateFrom) return false;
            if (dateTo && ymd > dateTo) return false;
          }
          if (q) {
            const hay = [act.assetTag, act.action, act.summary, act.actorName, act.createdAtUtc].join(' ').toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
        .map((act) => stripMonetaryFromActivity(act, canViewValue));

      const sortBy = req.query.sortBy !== undefined ? String(req.query.sortBy).trim() : '';
      const sortDir = req.query.sortDir !== undefined ? String(req.query.sortDir).trim() : '';
      if (sortBy && sortBy !== 'none' && sortDir && sortDir !== 'none') {
        const mult = sortDir === 'desc' ? -1 : 1;
        filtered.sort((a, b) => {
          const va = (a as unknown as Record<string, unknown>)[sortBy];
          const vb = (b as unknown as Record<string, unknown>)[sortBy];
          if (sortBy === 'createdAtUtc') {
            return (Date.parse(String(va || '')) - Date.parse(String(vb || ''))) * mult;
          }
          return String(va ?? '').localeCompare(String(vb ?? ''), undefined, { numeric: true, sensitivity: 'base' }) * mult;
        });
      }

      const page = Math.max(1, Number(req.query.page || 1));
      const pageSize = Math.max(1, Math.min(500, Number(req.query.pageSize || 50)));
      const start = (page - 1) * pageSize;
      res.json({
        items: filtered.slice(start, start + pageSize),
        total: filtered.length,
        page,
        pageSize,
        actions: Array.from(actionSet).sort((a, b) => a.localeCompare(b)),
      });
    }),
  );

  router.get(
    '/assets/system-log/export',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:export'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const canViewValue = hasPerm(p, 'assets:view_value');
      const [activities, assets, employees] = await Promise.all([
        store.listAssetActivities(cid),
        store.listAssets(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const allowedProjects = getAllowedProjectIds(p, employees);
      const assetMap = new Map(assets.map((a) => [a.id, a]));
      const rows = activities
        .filter((act) => {
          const a = assetMap.get(act.assetId);
          return !allowedProjects || !a || allowedProjects.has(a.projectId);
        })
        .map((act) => stripMonetaryFromActivity(act, canViewValue));

      const headers = ['TimestampUtc', 'AssetTag', 'Action', 'Summary', 'Actor', 'Role'];
      const lines = [
        headers.join(','),
        ...rows.map((r) =>
          [
            csvEscape(r.createdAtUtc),
            csvEscape(r.assetTag),
            csvEscape(r.action),
            csvEscape(r.summary),
            csvEscape(r.actorName),
            csvEscape(r.actorRole),
          ].join(','),
        ),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="assets-system-log-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.send(lines.join('\n'));
    }),
  );

  router.get(
    '/assets/system-log/pdf',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const canViewValue = hasPerm(p, 'assets:view_value');
      const [company, activities, assets, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.listAssetActivities(cid),
        store.listAssets(cid),
        store.listEmployees(cid, '', ''),
      ]);
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      const assetMap = new Map(assets.map((a) => [a.id, a]));
      const rows = activities
        .filter((act) => {
          const a = assetMap.get(act.assetId);
          return !allowedProjects || !a || allowedProjects.has(a.projectId);
        })
        .slice(0, 200)
        .map((act) => stripMonetaryFromActivity(act, canViewValue));

      const pdfBuffer = await renderGenericTableReportPdf({
        company,
        fileStorage: ctx.fileStorage,
        title: 'Assets Audit & Activity Log',
        preparedBy: p.fullName,
        paperSize: 'A4',
        orientation: 'landscape',
        columns: [
          { key: 'ts', header: 'Timestamp UTC', widthWeight: 1.3 },
          { key: 'tag', header: 'Asset Tag', widthWeight: 1.1 },
          { key: 'act', header: 'Action', widthWeight: 1.4 },
          { key: 'sum', header: 'Summary', widthWeight: 2.6 },
          { key: 'actor', header: 'Actor', widthWeight: 1.2 },
          { key: 'role', header: 'Role', widthWeight: 0.9 },
        ],
        rows: rows.map((r) => ({
          ts: r.createdAtUtc.slice(0, 19).replace('T', ' '),
          tag: r.assetTag,
          act: r.action,
          sum: r.summary,
          actor: r.actorName,
          role: r.actorRole,
        })),
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="assets-system-log-${new Date().toISOString().slice(0, 10)}.pdf"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(pdfBuffer);
    }),
  );

  // Asset Requests (Employee self-service + manager review)
  router.get(
    '/assets/requests',
    authMiddleware,
    requireModule('assets'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      if (!hasPerm(p, 'assets:request_own') && !hasPerm(p, 'assets:read')) {
        res.status(403).json({ error: 'Insufficient permissions', code: 'FORBIDDEN' });
        return;
      }
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const [allReqs, employees] = await Promise.all([
        store.listAssetRequests(cid),
        store.listEmployees(cid, '', ''),
      ]);
      const canReadAll = hasPerm(p, 'assets:read');
      const allowedProjects = getAllowedProjectIds(p, employees);
      const items = allReqs.filter((r) => {
        if (!canReadAll) return r.requesterUserId === p.userId;
        if (allowedProjects && !allowedProjects.has(r.projectId) && r.requesterUserId !== p.userId) return false;
        return true;
      });
      res.json({ items });
    }),
  );

  router.post(
    '/assets/requests',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:request_own'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const store = resolveStore();
      const b = (req.body ?? {}) as Record<string, unknown>;
      const categoryKey = String(b.categoryKey || 'LAP').trim();
      const description = String(b.description || '').trim();
      const justification = String(b.justification || '').trim();
      if (!description) {
        res.status(400).json({ error: 'Description is required', code: 'VALIDATION_ERROR' });
        return;
      }
      const employees = await store.listEmployees(cid, '', '');
      const emp = employees.find((e) => e.userId === p.userId);
      const nowIso = new Date().toISOString();
      const rec: AssetRequestRecord = {
        id: newAssetId('areq'),
        companyId: cid,
        requesterUserId: p.userId,
        requesterName: p.fullName,
        requesterCode: emp?.employeeCode,
        projectId: String(b.projectId || emp?.workSiteId || ''),
        categoryKey,
        description,
        justification,
        status: 'pending',
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };
      await store.upsertAssetRequest(rec);
      res.status(201).json(rec);
    }),
  );

  router.patch(
    '/assets/requests/:id',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const list = await store.listAssetRequests(cid);
      const existing = list.find((r) => r.id === id);
      if (!existing) {
        res.status(404).json({ error: 'Asset request not found', code: 'NOT_FOUND' });
        return;
      }
      const b = (req.body ?? {}) as Record<string, unknown>;
      const status = (['pending', 'approved', 'rejected', 'fulfilled'].includes(String(b.status))
        ? String(b.status)
        : existing.status) as AssetRequestRecord['status'];
      const updated: AssetRequestRecord = {
        ...existing,
        status,
        reviewedBy: p.userId,
        reviewedByName: p.fullName,
        reviewedAtUtc: new Date().toISOString(),
        reviewNote: typeof b.reviewNote === 'string' ? b.reviewNote.trim() : existing.reviewNote,
        assignedAssetId: typeof b.assignedAssetId === 'string' ? b.assignedAssetId : existing.assignedAssetId,
        assignedAssetTag: typeof b.assignedAssetTag === 'string' ? b.assignedAssetTag : existing.assignedAssetTag,
        updatedAtUtc: new Date().toISOString(),
      };
      await store.upsertAssetRequest(updated);
      res.json(updated);
    }),
  );

  // =========================================================================
  // TASK A4 & A5: Single Asset Detail, Edit, Dispose, Delete, QR, Services, Docs
  // =========================================================================
  router.get(
    '/assets/:id',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:read'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const canViewValue = hasPerm(p, 'assets:view_value');
      const canViewDocuments = hasPerm(p, 'assets:view_documents');
      const canViewCustodian = hasPerm(p, 'assets:view_custodian');

      const [asset, { config, categories }, sites, locations, custodies, statusHistory, services, documents, activities, employees, contractors] =
        await Promise.all([
          store.getAssetById(cid, id),
          ensureCompanyAssetsSetup(store, cid),
          store.listWorkSites(cid),
          store.listProjectLocations(cid),
          store.listAssetCustodies(cid, id),
          store.listAssetStatusHistory(cid, id),
          store.listAssetServices(cid, id),
          store.listAssetDocuments(cid, id),
          store.listAssetActivities(cid, id),
          store.listEmployees(cid, '', ''),
          store.listContractors(cid),
        ]);
      if (!asset) {
        res.status(404).json({ error: 'Asset not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const activeCustody = custodies.find((c) => c.status === 'active') ?? null;
      const empById = new Map<string, EmployeeRecord>();
      for (const e of employees) {
        empById.set(e.id, e);
        empById.set(e.userId, e);
      }
      const contractorMap = new Map(contractors.map((c) => [c.id, c]));

      const categoriesByKey = new Map<string, AssetCategory>();
      for (const c of categories) {
        categoriesByKey.set(c.key, c);
        categoriesByKey.set(c.id, c);
      }
      const sitesById = new Map(sites.map((s) => [s.id, s]));
      const locationsById = new Map(locations.map((l) => [l.id, l]));

      const dto = buildAssetDto({
        asset,
        config,
        categoriesByKey,
        sitesById,
        locationsById,
        activeCustody,
        canViewValue,
        canViewCustodian,
      });

      const enrichCustody = (cu: AssetCustodyRecord) => {
        if (!canViewCustodian) {
          return {
            ...cu,
            primaryEmployeeName: 'Restricted',
            primaryEmployeeCode: undefined,
            secondaryEmployeeName: undefined,
            secondaryEmployeeCode: undefined,
          };
        }
        const prim = empById.get(cu.primaryEmployeeId);
        const sec = cu.secondaryEmployeeId ? empById.get(cu.secondaryEmployeeId) : undefined;
        const contr = cu.secondaryContractorId ? contractorMap.get(cu.secondaryContractorId) : undefined;
        const resolvePhoto = (e?: EmployeeRecord) =>
          !e
            ? null
            : e.photoStatus === 'needs_review'
              ? '/api/v1/employees/photos/placeholder'
              : e.processedPhotoFileId
                ? `/api/v1/employees/photos/${encodeURIComponent(e.processedPhotoFileId)}`
                : e.photoFileId
                  ? `/api/v1/employees/photos/${encodeURIComponent(e.photoFileId)}`
                  : null;
        return {
          ...cu,
          primaryEmployeeDepartment: prim?.department || '',
          primaryEmployeePhotoUrl: resolvePhoto(prim),
          secondaryEmployeeDepartment: sec?.department || '',
          secondaryEmployeePhotoUrl: resolvePhoto(sec),
          secondaryContractorName: cu.secondaryContractorName || contr?.companyName || '',
        };
      };

      const safeServices = canViewValue
        ? services
        : services.map((s) => ({
            ...s,
            laborCost: undefined,
            totalCost: undefined,
            spareParts: s.spareParts.map((sp) => ({ ...sp, unitCost: undefined, totalCost: undefined })),
          }));

      res.json({
        asset: dto,
        activeCustody: activeCustody ? enrichCustody(activeCustody) : null,
        custodies: custodies.sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc)).map(enrichCustody),
        statusHistory,
        services: safeServices,
        documents: canViewDocuments
          ? documents.map((d) => ({
              ...d,
              downloadUrl: `/api/v1/assets/documents/${encodeURIComponent(d.id)}/download`,
            }))
          : [],
        activities: activities.map((act) => stripMonetaryFromActivity(act, canViewValue)),
        permissions: {
          canViewValue,
          canViewDocuments,
          canViewCustodian,
          canManage: hasPerm(p, 'assets:manage'),
          canManageQr: hasPerm(p, 'assets:manage_qr'),
          canTransfer: hasPerm(p, 'assets:transfer'),
          canApproveTransfer: hasPerm(p, 'assets:approve_transfer'),
        },
      });
    }),
  );

  router.patch(
    '/assets/:id',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [asset, { config, categories }, employees, locations, sites] = await Promise.all([
        store.getAssetById(cid, id),
        ensureCompanyAssetsSetup(store, cid),
        store.listEmployees(cid, '', ''),
        store.listProjectLocations(cid),
        store.listWorkSites(cid),
      ]);
      if (!asset) {
        res.status(404).json({ error: 'Asset not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const b = (req.body ?? {}) as Record<string, unknown>;
      const prevStatus = asset.status;
      const prevCondition = asset.condition;
      const nowIso = new Date().toISOString();

      const nextProjectId = typeof b.projectId === 'string' ? b.projectId.trim() : asset.projectId;
      if (allowedProjects && nextProjectId && !allowedProjects.has(nextProjectId)) {
        res.status(403).json({ error: 'Cannot move asset to unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const nextLocationId = typeof b.locationId === 'string' ? b.locationId.trim() : asset.locationId;
      if (nextLocationId && nextProjectId) {
        const loc = locations.find((l) => l.id === nextLocationId && l.projectId === nextProjectId);
        if (!loc) {
          res.status(400).json({ error: 'Location does not belong to selected project', code: 'INVALID_LOCATION' });
          return;
        }
      }

      if (typeof b.categoryKey === 'string' && b.categoryKey.trim()) {
        const cat = categories.find((c) => c.key === b.categoryKey || c.id === b.categoryKey);
        if (cat) {
          asset.categoryId = cat.id;
          asset.categoryKey = cat.key;
          asset.categoryName = cat.nameEn;
        }
      }
      if (typeof b.description === 'string' && b.description.trim()) asset.description = b.description.trim();
      if (typeof b.assetClass === 'string' && b.assetClass.trim()) asset.assetClass = b.assetClass.trim();
      if (typeof b.brand === 'string') asset.brand = b.brand.trim();
      if (typeof b.model === 'string') asset.model = b.model.trim();
      if (typeof b.serialNumber === 'string') asset.serialNumber = b.serialNumber.trim();
      if (typeof b.oemSerialNumber === 'string') asset.oemSerialNumber = b.oemSerialNumber.trim();
      if (b.specifications && typeof b.specifications === 'object') {
        const sp = b.specifications as Record<string, unknown>;
        asset.specifications = {
          processor: typeof sp.processor === 'string' ? sp.processor.trim() : asset.specifications.processor,
          ram: typeof sp.ram === 'string' ? sp.ram.trim() : asset.specifications.ram,
          storage: typeof sp.storage === 'string' ? sp.storage.trim() : asset.specifications.storage,
          os: typeof sp.os === 'string' ? sp.os.trim() : asset.specifications.os,
          custom:
            sp.custom && typeof sp.custom === 'object'
              ? Object.fromEntries(Object.entries(sp.custom as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]))
              : asset.specifications.custom || {},
        };
      }
      if (typeof b.condition === 'string' && b.condition.trim()) asset.condition = b.condition.trim();
      if (typeof b.status === 'string' && b.status.trim()) asset.status = b.status.trim();
      if (typeof b.purchaseDate === 'string') asset.purchaseDate = b.purchaseDate.trim();
      if (typeof b.purchaseValue === 'number' && Number.isFinite(b.purchaseValue)) {
        asset.purchaseValue = Math.max(0, b.purchaseValue);
      }
      if (typeof b.vendor === 'string') asset.vendor = b.vendor.trim();
      if (typeof b.invoiceNumber === 'string') asset.invoiceNumber = b.invoiceNumber.trim();
      if (typeof b.oracleRef === 'string') asset.oracleRef = b.oracleRef.trim();
      if (typeof b.warrantyStart === 'string') asset.warrantyStart = b.warrantyStart.trim();
      if (typeof b.warrantyExpiry === 'string') asset.warrantyExpiry = b.warrantyExpiry.trim();
      if (typeof b.notes === 'string') asset.notes = b.notes.trim();
      asset.projectId = nextProjectId;
      asset.locationId = nextLocationId;

      const cat = categories.find((c) => c.key === asset.categoryKey);
      const flags = computeAssetFlags(asset, config, cat);
      asset.currentBookValue = flags.currentBookValue;
      asset.updatedBy = p.userId;
      asset.updatedByName = p.fullName;
      asset.updatedAtUtc = nowIso;

      await store.upsertAsset(asset);
      if (prevStatus !== asset.status || prevCondition !== asset.condition) {
        await store.appendAssetStatusHistory({
          id: newAssetId('ash'),
          companyId: cid,
          assetId: asset.id,
          fromStatus: prevStatus,
          toStatus: asset.status,
          fromCondition: prevCondition,
          toCondition: asset.condition,
          reason: typeof b.statusReason === 'string' ? b.statusReason.trim() : 'Asset details updated',
          changedBy: p.userId,
          changedByName: p.fullName,
          changedAtUtc: nowIso,
        });
      }
      await logAssetActivity(store, {
        companyId: cid,
        assetId: asset.id,
        assetTag: asset.tag,
        action: 'assets.updated',
        summary: `Updated asset ${asset.tag}`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });

      const dto = buildAssetDto({
        asset,
        config,
        categoriesByKey: new Map(categories.map((c) => [c.key, c])),
        sitesById: new Map(sites.map((s) => [s.id, s])),
        locationsById: new Map(locations.map((l) => [l.id, l])),
        canViewValue: hasPerm(p, 'assets:view_value'),
        canViewCustodian: hasPerm(p, 'assets:view_custodian'),
      });
      res.json(dto);
    }),
  );

  router.post(
    '/assets/:id/dispose',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const reason = String(req.body?.reason || '').trim();
      if (!reason) {
        res.status(400).json({ error: 'Disposal reason is required', code: 'REASON_REQUIRED' });
        return;
      }
      const store = resolveStore();
      const [asset, employees] = await Promise.all([
        store.getAssetById(cid, id),
        store.listEmployees(cid, '', ''),
      ]);
      if (!asset) {
        res.status(404).json({ error: 'Asset not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const nowIso = new Date().toISOString();
      const prevStatus = asset.status;
      asset.status = 'Disposed';
      asset.disposedAtUtc = nowIso;
      asset.disposedBy = p.userId;
      asset.disposedReason = reason;
      asset.activeCustodyId = undefined;
      asset.updatedBy = p.userId;
      asset.updatedByName = p.fullName;
      asset.updatedAtUtc = nowIso;
      await store.upsertAsset(asset);

      const custodies = await store.listAssetCustodies(cid, asset.id);
      for (const cu of custodies) {
        if (cu.status === 'active') {
          await store.upsertAssetCustody({
            ...cu,
            status: 'returned',
            returnedAtUtc: nowIso,
            returnedBy: p.userId,
            returnedByName: p.fullName,
            returnNote: `Disposed: ${reason}`,
            updatedAtUtc: nowIso,
          });
        }
      }

      await store.appendAssetStatusHistory({
        id: newAssetId('ash'),
        companyId: cid,
        assetId: asset.id,
        fromStatus: prevStatus,
        toStatus: 'Disposed',
        reason,
        changedBy: p.userId,
        changedByName: p.fullName,
        changedAtUtc: nowIso,
      });
      await logAssetActivity(store, {
        companyId: cid,
        assetId: asset.id,
        assetTag: asset.tag,
        action: 'assets.disposed',
        summary: `Disposed asset ${asset.tag}: ${reason}`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      res.json({ ok: true, asset });
    }),
  );

  router.delete(
    '/assets/:id',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [asset, custodies, employees] = await Promise.all([
        store.getAssetById(cid, id),
        store.listAssetCustodies(cid, id),
        store.listEmployees(cid, '', ''),
      ]);
      if (!asset) {
        res.status(404).json({ error: 'Asset not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      if (asset.hasCustodyHistory || custodies.length > 0) {
        res.status(409).json({
          error: 'Assets with custody history cannot be deleted; dispose the asset instead.',
          code: 'CUSTODY_HISTORY_BLOCKS_DELETE',
          canDispose: true,
        });
        return;
      }
      await store.deleteAsset(cid, asset.id);
      await logAssetActivity(store, {
        companyId: cid,
        assetId: asset.id,
        assetTag: asset.tag,
        action: 'assets.deleted',
        summary: `Deleted asset ${asset.tag}`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      res.status(204).end();
    }),
  );

  router.post(
    '/assets/:id/qr/regenerate',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage_qr'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [asset, employees] = await Promise.all([
        store.getAssetById(cid, id),
        store.listEmployees(cid, '', ''),
      ]);
      if (!asset) {
        res.status(404).json({ error: 'Asset not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      asset.qrToken = generateQrToken();
      asset.updatedBy = p.userId;
      asset.updatedByName = p.fullName;
      asset.updatedAtUtc = new Date().toISOString();
      await store.upsertAsset(asset);
      await logAssetActivity(store, {
        companyId: cid,
        assetId: asset.id,
        assetTag: asset.tag,
        action: 'assets.qr_regenerated',
        summary: `Regenerated QR token for ${asset.tag} (previous QR invalidated)`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      res.json({ qrToken: asset.qrToken, qrDisabled: asset.qrDisabled });
    }),
  );

  router.patch(
    '/assets/:id/qr/toggle',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage_qr'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [asset, employees] = await Promise.all([
        store.getAssetById(cid, id),
        store.listEmployees(cid, '', ''),
      ]);
      if (!asset) {
        res.status(404).json({ error: 'Asset not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const qrDisabled = Boolean(req.body?.qrDisabled);
      asset.qrDisabled = qrDisabled;
      asset.updatedBy = p.userId;
      asset.updatedByName = p.fullName;
      asset.updatedAtUtc = new Date().toISOString();
      await store.upsertAsset(asset);
      await logAssetActivity(store, {
        companyId: cid,
        assetId: asset.id,
        assetTag: asset.tag,
        action: qrDisabled ? 'assets.qr_disabled' : 'assets.qr_enabled',
        summary: `${qrDisabled ? 'Disabled' : 'Enabled'} public QR code for ${asset.tag}`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      res.json({ qrToken: asset.qrToken, qrDisabled: asset.qrDisabled });
    }),
  );

  // Repair & Spare Parts
  router.post(
    '/assets/:id/services',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [company, asset, { config, categories }, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.getAssetById(cid, id),
        ensureCompanyAssetsSetup(store, cid),
        store.listEmployees(cid, '', ''),
      ]);
      if (!asset || !company) {
        res.status(404).json({ error: 'Asset not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }

      const b = (req.body ?? {}) as Record<string, unknown>;
      const summary = String(b.summary || '').trim();
      if (!summary) {
        res.status(400).json({ error: 'Service summary is required', code: 'VALIDATION_ERROR' });
        return;
      }

      const rawParts = Array.isArray(b.spareParts) ? b.spareParts : [];
      const spareParts: AssetSparePart[] = rawParts.map((sp) => {
        const obj = sp as Record<string, unknown>;
        const qty = Math.max(1, Number(obj.qty || 1));
        const unitCost = Math.max(0, Number(obj.unitCost || 0));
        return {
          name: String(obj.name || 'Spare part').trim(),
          ...(typeof obj.partNumber === 'string' && obj.partNumber.trim() ? { partNumber: obj.partNumber.trim() } : {}),
          qty,
          unitCost,
          totalCost: Number((qty * unitCost).toFixed(2)),
        };
      });
      const laborCost = Math.max(0, Number(b.laborCost || 0));
      const partsTotal = spareParts.reduce((sum, sp) => sum + sp.totalCost, 0);
      const totalCost = Number((laborCost + partsTotal).toFixed(2));

      let attachmentDocId: string | undefined;
      let attachmentName: string | undefined;
      if (typeof b.attachmentDataBase64 === 'string' && b.attachmentDataBase64.trim()) {
        const parsed = parseBase64Payload(
          b.attachmentDataBase64,
          typeof b.attachmentMimeType === 'string' ? b.attachmentMimeType : undefined,
        );
        if (parsed) {
          try {
            const origName = String(b.attachmentOriginalName || `${asset.tag}-repair-receipt.pdf`);
            const stored = await ctx.documentVault.storeUploadedDocument({
              company,
              employeeId: asset.id,
              assetTag: asset.tag,
              docType: 'repair_receipt',
              originalName: origName,
              mimeType: parsed.mimeType,
              buffer: parsed.buffer,
              uploaderUserId: p.userId,
            });
            const docRec: AssetDocumentRecord = {
              id: newAssetId('adoc'),
              companyId: cid,
              assetId: asset.id,
              assetTag: asset.tag,
              docType: 'repair_receipt',
              title: `Repair Receipt — ${summary}`,
              storedDocumentId: stored.id,
              legacyFileId: stored.legacyFileId || stored.id,
              originalName: stored.originalName,
              mimeType: stored.mimeType,
              sizeBytes: stored.sizeBytes,
              provider: stored.provider,
              uploadedBy: p.userId,
              uploadedByName: p.fullName,
              uploadedAtUtc: stored.uploadedAtUtc,
            };
            await store.upsertAssetDocument(docRec);
            attachmentDocId = docRec.id;
            attachmentName = docRec.originalName;
          } catch (err) {
            if (err instanceof VaultProviderError) {
              res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
              return;
            }
            throw err;
          }
        }
      }

      const nowIso = new Date().toISOString();
      const svc: AssetServiceRecord = {
        id: newAssetId('asvc'),
        companyId: cid,
        assetId: asset.id,
        assetTag: asset.tag,
        serviceDate: String(b.serviceDate || nowIso.slice(0, 10)).slice(0, 10),
        serviceType: (['repair', 'maintenance', 'upgrade', 'inspection'].includes(String(b.serviceType))
          ? String(b.serviceType)
          : 'repair') as AssetServiceRecord['serviceType'],
        ...(typeof b.vendor === 'string' && b.vendor.trim() ? { vendor: b.vendor.trim() } : {}),
        ...(typeof b.invoiceNumber === 'string' && b.invoiceNumber.trim() ? { invoiceNumber: b.invoiceNumber.trim() } : {}),
        summary,
        ...(typeof b.notes === 'string' && b.notes.trim() ? { notes: b.notes.trim() } : {}),
        laborCost,
        spareParts,
        totalCost,
        ...(attachmentDocId ? { attachmentDocId, attachmentName } : {}),
        createdBy: p.userId,
        createdByName: p.fullName,
        createdAtUtc: nowIso,
      };
      await store.upsertAssetService(svc);

      const allServices = await store.listAssetServices(cid, asset.id);
      const nextAdditional = Number(allServices.reduce((s, r) => s + Number(r.totalCost || 0), 0).toFixed(2));
      asset.additionalCost = nextAdditional;
      const cat = categories.find((c) => c.key === asset.categoryKey);
      asset.currentBookValue = computeAssetFlags(asset, config, cat).currentBookValue;
      asset.updatedBy = p.userId;
      asset.updatedByName = p.fullName;
      asset.updatedAtUtc = nowIso;
      await store.upsertAsset(asset);

      await logAssetActivity(store, {
        companyId: cid,
        assetId: asset.id,
        assetTag: asset.tag,
        action: 'assets.service_added',
        summary: `Logged ${svc.serviceType} (${summary}) totaling ${totalCost.toFixed(2)} SAR`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
        hasMonetaryMeta: true,
        meta: { laborCost, partsCost: partsTotal, totalCost },
      });

      res.status(201).json({ service: svc, additionalCost: nextAdditional, currentBookValue: asset.currentBookValue });
    }),
  );

  router.delete(
    '/assets/:id/services/:serviceId',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const serviceId = String(req.params.serviceId || '');
      const store = resolveStore();
      const [asset, { config, categories }, employees] = await Promise.all([
        store.getAssetById(cid, id),
        ensureCompanyAssetsSetup(store, cid),
        store.listEmployees(cid, '', ''),
      ]);
      if (!asset) {
        res.status(404).json({ error: 'Asset not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const ok = await store.deleteAssetService(cid, serviceId);
      if (!ok) {
        res.status(404).json({ error: 'Service record not found', code: 'NOT_FOUND' });
        return;
      }
      const remaining = await store.listAssetServices(cid, asset.id);
      asset.additionalCost = Number(remaining.reduce((s, r) => s + Number(r.totalCost || 0), 0).toFixed(2));
      asset.currentBookValue = computeAssetFlags(asset, config, categories.find((c) => c.key === asset.categoryKey)).currentBookValue;
      asset.updatedBy = p.userId;
      asset.updatedByName = p.fullName;
      asset.updatedAtUtc = new Date().toISOString();
      await store.upsertAsset(asset);
      await logAssetActivity(store, {
        companyId: cid,
        assetId: asset.id,
        assetTag: asset.tag,
        action: 'assets.service_deleted',
        summary: `Removed repair/service record from ${asset.tag}`,
        actorUserId: p.userId,
        actorName: p.fullName,
        actorRole: p.role,
      });
      res.json({ ok: true, additionalCost: asset.additionalCost, currentBookValue: asset.currentBookValue });
    }),
  );

  // Asset Documents Upload (Document Vault)
  router.post(
    '/assets/:id/documents',
    authMiddleware,
    requireModule('assets'),
    requirePermission('assets:manage'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const id = String(req.params.id || '');
      const store = resolveStore();
      const [company, asset, employees] = await Promise.all([
        store.getCompanyById(cid),
        store.getAssetById(cid, id),
        store.listEmployees(cid, '', ''),
      ]);
      if (!asset || !company) {
        res.status(404).json({ error: 'Asset not found', code: 'NOT_FOUND' });
        return;
      }
      const allowedProjects = getAllowedProjectIds(p, employees);
      if (allowedProjects && !allowedProjects.has(asset.projectId)) {
        res.status(403).json({ error: 'Access denied for unassigned project', code: 'PROJECT_FORBIDDEN' });
        return;
      }
      const b = (req.body ?? {}) as Record<string, unknown>;
      const parsed = parseBase64Payload(String(b.dataBase64 || ''), typeof b.mimeType === 'string' ? b.mimeType : undefined);
      if (!parsed || parsed.buffer.length === 0) {
        res.status(400).json({ error: 'File dataBase64 is required', code: 'VALIDATION_ERROR' });
        return;
      }
      const docType = (
        ['invoice', 'warranty', 'handover_signed', 'repair_receipt', 'photo', 'other'].includes(String(b.docType))
          ? String(b.docType)
          : 'other'
      ) as AssetDocumentType;
      const originalName = String(b.originalName || `${asset.tag}-${docType}.bin`).trim();
      const title = String(b.title || originalName).trim();

      try {
        const stored = await ctx.documentVault.storeUploadedDocument({
          company,
          employeeId: asset.id,
          assetTag: asset.tag,
          docType,
          originalName,
          mimeType: parsed.mimeType,
          buffer: parsed.buffer,
          uploaderUserId: p.userId,
          imagesOnly: docType === 'photo',
        });
        const rec: AssetDocumentRecord = {
          id: newAssetId('adoc'),
          companyId: cid,
          assetId: asset.id,
          assetTag: asset.tag,
          docType,
          title,
          storedDocumentId: stored.id,
          legacyFileId: stored.legacyFileId || stored.id,
          originalName: stored.originalName,
          mimeType: stored.mimeType,
          sizeBytes: stored.sizeBytes,
          provider: stored.provider,
          uploadedBy: p.userId,
          uploadedByName: p.fullName,
          uploadedAtUtc: stored.uploadedAtUtc,
        };
        await store.upsertAssetDocument(rec);
        await logAssetActivity(store, {
          companyId: cid,
          assetId: asset.id,
          assetTag: asset.tag,
          action: 'assets.document_uploaded',
          summary: `Uploaded ${docType} document "${rec.originalName}" via ${rec.provider}`,
          actorUserId: p.userId,
          actorName: p.fullName,
          actorRole: p.role,
        });
        res.status(201).json({
          document: {
            ...rec,
            downloadUrl: `/api/v1/assets/documents/${encodeURIComponent(rec.id)}/download`,
          },
        });
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, provider: err.provider });
          return;
        }
        res.status(502).json({ error: err instanceof Error ? err.message : 'Upload failed', code: 'PROVIDER_ERROR' });
      }
    }),
  );

  return router;
}
