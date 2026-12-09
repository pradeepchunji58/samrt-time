import express from 'express';
import type { AppContext } from '../app-context.ts';
import { VaultProviderError } from '../modules/document-vault.ts';
import { buildMobileProfileRequirements, type MobileProfileDocument, type MobileProfileRecord } from '../modules/mobile.ts';
import { renderGenericTableReportPdf } from '../modules/pdf-engine.ts';
import { resolveEmployeeSchedule } from '../modules/scheduling.ts';
import {
  addDaysIso,
  formatUtcToLocalHHMM,
  localDateInTimezone,
} from '../modules/bulk_attendance.ts';
import { formatUtcTime12h } from '../modules/attendance-policies.ts';
import {
  defaultPhotoSettings,
  type Company,
  type EmployeeRecord,
} from '../store.ts';
import type { RequestPrincipal, RequestWithAuth, RouterDeps } from './modules-router.ts';

const EXCLUDED_VAULT_TYPES = new Set([
  'profile_photo',
  'profile_photo_original',
  'system_logo',
  'asset_document',
]);

function buildStubEmployee(company: Company, p: RequestPrincipal): EmployeeRecord {
  return {
    id: p.userId,
    companyId: company.id,
    userId: p.userId,
    employeeCode: '',
    fullName: p.fullName,
    email: p.email,
    department: 'General',
    workSiteId: '',
    role: p.role,
    nationalIdEncrypted: '',
    nationalIdHash: '',
    nationalIdMasked: '',
    mobileEncrypted: '',
    mobileHash: '',
    mobileMasked: '',
    consentRecordedAtUtc: '',
    consentVersion: 'v1.0',
    retentionUntilUtc: '',
    active: true,
    createdAtUtc: new Date().toISOString(),
  };
}

export function computeProfileCompleteness(
  profile: MobileProfileRecord,
  schema: ReturnType<typeof buildMobileProfileRequirements>,
): { completenessPercent: number; missingFields: string[] } {
  const requiredFields = schema.requiredFields.filter((f) => f.required);
  if (requiredFields.length === 0) {
    return { completenessPercent: 100, missingFields: [] };
  }
  const missingFields: string[] = [];
  for (const field of requiredFields) {
    if (field.key.startsWith('customFields.')) {
      const subKey = field.key.slice('customFields.'.length);
      if (!profile.customFields?.[subKey]?.trim()) {
        missingFields.push(field.key);
      }
    } else {
      const val = (profile as unknown as Record<string, unknown>)[field.key];
      if (typeof val !== 'string' || !val.trim()) {
        missingFields.push(field.key);
      }
    }
  }
  const filled = requiredFields.length - missingFields.length;
  const completenessPercent = Math.round((filled / requiredFields.length) * 100);
  return { completenessPercent, missingFields };
}

function getMonthDates(yearMonth: string): string[] {
  const [yStr, mStr] = yearMonth.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const totalDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out: string[] = [];
  for (let d = 1; d <= totalDays; d++) {
    out.push(`${yStr}-${mStr}-${String(d).padStart(2, '0')}`);
  }
  return out;
}

function mapCodeFromStatus(status: string): string {
  switch (status) {
    case 'Present':
    case 'On time':
    case 'on_time':
    case 'checked_out':
    case 'Appealed':
      return 'P';
    case 'Late':
    case 'late':
      return 'L';
    case 'Leave':
      return 'V';
    case 'Holiday':
      return 'H';
    case 'Off':
    case 'Off Day':
      return 'O';
    default:
      return 'A';
  }
}

export function createMySpaceRouter(params: {
  ctx: AppContext;
  authMiddleware: RouterDeps['authMiddleware'];
  requireModule: RouterDeps['requireModule'];
  asyncHandler: RouterDeps['asyncHandler'];
}): express.Router {
  const { ctx, authMiddleware, requireModule, asyncHandler } = params;
  const router = express.Router();

  async function buildMyAttendanceHistoryPayload(
    p: RequestPrincipal,
    requestedMonth?: string,
  ) {
    const cid = p.activeCompanyId;
    const store = ctx.getStore();
    const [company, employees, sites, attList, allAppeals] = await Promise.all([
      store.getCompanyById(cid),
      store.listEmployees(cid, '', ''),
      store.listWorkSites(cid),
      store.listAttendance(cid, p.userId),
      store.listAttendanceAppeals(cid),
    ]);
    const emp = employees.find((e) => e.userId === p.userId) ?? null;
    const site =
      (emp?.workSiteId ? sites.find((s) => s.id === emp.workSiteId) : undefined) ??
      sites.find((s) => s.active) ??
      sites[0] ??
      null;
    const tz = site?.timezone || company?.defaultTimezone || 'Asia/Riyadh';
    const todayLocal = localDateInTimezone(new Date(), tz);
    const yearMonth =
      typeof requestedMonth === 'string' && /^\d{4}-\d{2}$/.test(requestedMonth.trim())
        ? requestedMonth.trim()
        : todayLocal.slice(0, 7);

    const monthDates = getMonthDates(yearMonth);
    const myAppeals = allAppeals
      .filter((a) => a.employeeUserId === p.userId && a.workDateLocal.startsWith(yearMonth))
      .sort((a, b) => b.workDateLocal.localeCompare(a.workDateLocal));
    const appealByDate = new Map(myAppeals.map((a) => [a.workDateLocal, a]));

    const summaries = ctx.attendanceEngine.listSummaries(cid, p.userId, yearMonth);
    const summaryByDate = new Map(summaries.map((s) => [s.workDateLocal, s]));

    const activeAtt = attList.filter((r) => !r.supersededAtUtc);
    const attByDate = new Map<string, (typeof activeAtt)[number]>();
    for (const r of activeAtt) {
      const rDate =
        r.workDateLocal ||
        (r.checkInUtc ? localDateInTimezone(new Date(r.checkInUtc), r.siteTimezone || tz) : '');
      if (rDate.startsWith(yearMonth)) {
        attByDate.set(rDate, r);
      }
    }

    const leaves = ctx.attendanceEngine.leaves.filter(
      (l) => l.companyId === cid && l.employeeId === p.userId,
    );

    const counts = {
      present: 0,
      late: 0,
      absent: 0,
      leave: 0,
      holiday: 0,
      off: 0,
      appealed: 0,
      totalWorkedMinutes: 0,
    };

    const rows = monthDates.map((dStr) => {
      const weekday = new Date(`${dStr}T12:00:00Z`).toLocaleDateString('en-US', {
        weekday: 'short',
        timeZone: 'UTC',
      });
      const rec = attByDate.get(dStr);
      const sum = summaryByDate.get(dStr);
      const appeal = appealByDate.get(dStr);
      const onLeave = leaves.some((l) => dStr >= l.startDate && dStr <= l.endDate);
      const sched = resolveEmployeeSchedule({
        store: ctx.scheduling,
        companyId: cid,
        employeeId: p.userId,
        dateStr: dStr,
        siteId: site?.id || emp?.workSiteId,
        companyWeekendDays: company?.weekendDays,
      });

      const isFuture = dStr > todayLocal;
      let status = 'Absent';
      let checkInLocal24: string | null = null;
      let checkOutLocal24: string | null = null;
      let checkInLocal12: string | null = null;
      let checkOutLocal12: string | null = null;
      let workedMinutes = 0;
      let lateMinutes = 0;
      let earlyLeaveMinutes = 0;
      let source = rec?.sourceLabel || rec?.source || '—';

      if (rec) {
        if (rec.bulkStatus === 'Off Day') {
          status = 'Off';
        } else if (rec.bulkStatus === 'Absent') {
          status = 'Absent';
        } else {
          const recTz = rec.siteTimezone || tz;
          checkInLocal24 = rec.checkInUtc ? formatUtcToLocalHHMM(rec.checkInUtc, recTz) : null;
          checkOutLocal24 = rec.checkOutUtc ? formatUtcToLocalHHMM(rec.checkOutUtc, recTz) : null;
          checkInLocal12 = rec.checkInUtc ? formatUtcTime12h(new Date(rec.checkInUtc), recTz) : null;
          checkOutLocal12 = rec.checkOutUtc ? formatUtcTime12h(new Date(rec.checkOutUtc), recTz) : null;
          workedMinutes = rec.workedMinutes || sum?.workedMinutes || 0;
          lateMinutes = sum?.lateMinutes || 0;
          earlyLeaveMinutes = sum?.earlyLeaveMinutes || 0;
          if (rec.source === 'Appeal' || rec.appealId) {
            status = 'Appealed';
            source = 'Appeal';
          } else if (rec.status === 'late' || (lateMinutes > 0 && !rec.bulkStatus)) {
            status = 'Late';
          } else {
            status = 'Present';
          }
        }
      } else if (onLeave || sum?.status === 'OnLeave') {
        status = 'Leave';
      } else if (sched.status === 'Holiday') {
        status = 'Holiday';
      } else if (sched.status === 'WeeklyOff' || sched.status === 'RemoteOff') {
        status = 'Off';
      } else if (isFuture) {
        status = 'Scheduled';
      } else if (sum) {
        if (sum.status === 'Present') status = 'Present';
        else if (sum.status === 'Late' || sum.status === 'EarlyLeave' || sum.status === 'HalfDay') status = 'Late';
        else if (sum.status === 'Holiday') status = 'Holiday';
        else if (sum.status === 'WeeklyOff') status = 'Off';
        else status = 'Absent';
        workedMinutes = sum.workedMinutes;
        lateMinutes = sum.lateMinutes;
        earlyLeaveMinutes = sum.earlyLeaveMinutes;
      }

      if (status === 'Present' || status === 'Appealed') counts.present += 1;
      if (status === 'Appealed') counts.appealed += 1;
      if (status === 'Late') counts.late += 1;
      if (status === 'Absent' && !isFuture) counts.absent += 1;
      if (status === 'Leave') counts.leave += 1;
      if (status === 'Holiday') counts.holiday += 1;
      if (status === 'Off') counts.off += 1;
      counts.totalWorkedMinutes += workedMinutes;

      return {
        workDateLocal: dStr,
        weekday,
        status,
        code: status === 'Scheduled' ? '—' : mapCodeFromStatus(status),
        source,
        checkInLocal24,
        checkOutLocal24,
        checkInLocal12,
        checkOutLocal12,
        workedMinutes,
        lateMinutes,
        earlyLeaveMinutes,
        earlyCheckoutReason: rec?.earlyCheckoutReason,
        appealId: rec?.appealId || appeal?.id,
        notes: rec?.remoteNote || appeal?.reasonNote || undefined,
      };
    });

    return {
      company,
      yearMonth,
      timezone: tz,
      employee: {
        id: emp?.id || p.userId,
        fullName: emp?.fullName || p.fullName,
        employeeCode: emp?.employeeCode || '',
        department: emp?.department || 'General',
        workSiteName: site?.name || emp?.workSiteId || '',
      },
      counts,
      rows,
      appeals: myAppeals,
    };
  }

  router.get(
    '/my/attendance-history',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const ym = typeof req.query.yearMonth === 'string' ? req.query.yearMonth : undefined;
      const data = await buildMyAttendanceHistoryPayload(req.principal!, ym);
      res.json({
        yearMonth: data.yearMonth,
        timezone: data.timezone,
        employee: data.employee,
        counts: data.counts,
        rows: data.rows,
        appeals: data.appeals,
      });
    }),
  );

  router.get(
    '/my/attendance-history/pdf',
    authMiddleware,
    requireModule('attendance'),
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const ym = typeof req.query.yearMonth === 'string' ? req.query.yearMonth : undefined;
      const data = await buildMyAttendanceHistoryPayload(p, ym);
      const company = data.company;
      if (!company) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }

      const pdfBuffer = await renderGenericTableReportPdf({
        company: {
          id: company.id,
          name: company.name,
          nameAr: company.nameAr,
          logoFileId: company.logoFileId,
          logoDataUrl: company.logoDataUrl,
        },
        fileStorage: ctx.fileStorage,
        title: `My Attendance History — ${data.yearMonth}`,
        subtitle: `${data.employee.fullName}${data.employee.employeeCode ? ` (${data.employee.employeeCode})` : ''} · ${data.employee.workSiteName}`,
        filtersSummary: `Month: ${data.yearMonth} · Timezone: ${data.timezone} · Legend: P=Present, L=Late, A=Absent, V=Leave, H=Holiday, O=Off`,
        preparedBy: p.fullName,
        paperSize: 'A4',
        orientation: 'portrait',
        columns: [
          { key: 'date', header: 'Date', widthWeight: 1.2 },
          { key: 'day', header: 'Day', widthWeight: 0.7 },
          { key: 'code', header: 'Code', widthWeight: 0.6, align: 'center' },
          { key: 'status', header: 'Status', widthWeight: 1.2 },
          { key: 'checkIn', header: 'Check In', widthWeight: 1.1 },
          { key: 'checkOut', header: 'Check Out', widthWeight: 1.1 },
          { key: 'source', header: 'Channel', widthWeight: 1.0 },
          { key: 'hours', header: 'Hours', widthWeight: 0.8, align: 'right' },
        ],
        rows: data.rows.map((r) => ({
          date: r.workDateLocal,
          day: r.weekday,
          code: r.code,
          status: r.status,
          checkIn: r.checkInLocal12 || '—',
          checkOut: r.checkOutLocal12 || '—',
          source: r.source,
          hours: r.workedMinutes > 0 ? (r.workedMinutes / 60).toFixed(2) : '0.00',
        })),
        totalsRow: {
          date: 'TOTALS',
          day: '',
          code: '',
          status: `P:${data.counts.present} L:${data.counts.late} A:${data.counts.absent}`,
          checkIn: `V:${data.counts.leave} H:${data.counts.holiday}`,
          checkOut: `Appeals:${data.counts.appealed}`,
          source: 'Total Hrs',
          hours: (data.counts.totalWorkedMinutes / 60).toFixed(2),
        },
        footerNote: `Employee Self-Service Statement · ${data.employee.fullName}`,
      });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', `inline; filename="my-attendance-${data.yearMonth}.pdf"`);
      res.send(pdfBuffer);
    }),
  );

  async function buildMyDocumentsPayload(p: RequestPrincipal) {
    const cid = p.activeCompanyId;
    const store = ctx.getStore();
    const [company, employees, sites, storedDocs] = await Promise.all([
      store.getCompanyById(cid),
      store.listEmployees(cid, '', ''),
      store.listWorkSites(cid),
      store.listStoredDocuments(cid, { employeeId: p.userId }),
    ]);
    const emp = employees.find((e) => e.userId === p.userId) ?? buildStubEmployee(company!, p);
    const site = sites.find((s) => s.id === emp.workSiteId);
    const profile = ctx.mobile.getOrCreateProfile(cid, emp);
    const schema = company
      ? buildMobileProfileRequirements(company)
      : { requiredFields: [], requiredDocuments: [] };

    const seen = new Set<string>();
    const documents: Array<{
      id: string;
      docType: string;
      originalName: string;
      mimeType: string;
      sizeBytes: number;
      uploadedAtUtc: string;
      reviewStatus: 'pending' | 'approved' | 'rejected';
      reviewComment?: string;
      url: string;
    }> = [];

    for (const d of storedDocs) {
      const cleanType = (d.docType || '').trim().toLowerCase();
      if (!cleanType || EXCLUDED_VAULT_TYPES.has(cleanType) || cleanType.startsWith('system_')) continue;
      seen.add(d.legacyFileId || d.id);
      seen.add(d.id);
      documents.push({
        id: d.id,
        docType: d.docType,
        originalName: d.originalName,
        mimeType: d.mimeType,
        sizeBytes: d.sizeBytes,
        uploadedAtUtc: d.uploadedAtUtc,
        reviewStatus: d.reviewStatus || 'pending',
        reviewComment: d.reviewComment,
        url: `/api/v1/my/documents/${encodeURIComponent(d.id)}`,
      });
    }

    for (const md of profile.documents) {
      const cleanType = (md.kind || '').trim().toLowerCase();
      if (!cleanType || EXCLUDED_VAULT_TYPES.has(cleanType)) continue;
      if (seen.has(md.fileId) || seen.has(md.id)) continue;
      seen.add(md.fileId);
      documents.push({
        id: md.fileId,
        docType: md.kind,
        originalName: md.fileName,
        mimeType: md.mimeType,
        sizeBytes: md.sizeBytes,
        uploadedAtUtc: md.uploadedAtUtc,
        reviewStatus: 'pending',
        url: `/api/v1/my/documents/${encodeURIComponent(md.fileId)}`,
      });
    }

    const uploadedKinds = new Set(documents.map((d) => d.docType.toLowerCase()));
    const requiredDocuments = schema.requiredDocuments
      .filter((rd) => rd.kind !== 'photo')
      .map((rd) => ({
        kind: rd.kind,
        label: rd.label,
        labelAr: rd.labelAr,
        required: rd.required,
        uploaded: uploadedKinds.has(rd.kind.toLowerCase()),
      }));
    const missingMandatoryDocuments = requiredDocuments
      .filter((rd) => rd.required && !rd.uploaded)
      .map((rd) => rd.kind);

    return {
      employee: {
        id: emp.id,
        fullName: emp.fullName,
        employeeCode: emp.employeeCode || '',
        workSiteName: site?.name || emp.workSiteId || '',
      },
      documents: documents.sort((a, b) => b.uploadedAtUtc.localeCompare(a.uploadedAtUtc)),
      requiredDocuments,
      missingMandatoryDocuments,
    };
  }

  router.get(
    '/my/documents',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const payload = await buildMyDocumentsPayload(req.principal!);
      res.json(payload);
    }),
  );

  router.get(
    '/my/documents/:docId',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const p = req.principal!;
      const cid = p.activeCompanyId;
      const docId = String(req.params.docId || '').trim();
      const store = ctx.getStore();
      const rec =
        (await store.getStoredDocumentById(cid, docId)) ??
        (await store.getStoredDocumentByLegacyFileId(cid, docId));
      const legacyMeta = ctx.fileStorage.getMeta(docId);
      const isMine =
        (rec && rec.employeeId === p.userId) ||
        (legacyMeta && legacyMeta.companyId === cid && legacyMeta.ownerInvitationId === `employee:${p.userId}`);
      if (!isMine) {
        res.status(404).json({ error: 'Document not found', code: 'NOT_FOUND' });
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
        res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to load document' });
      }
    }),
  );

  router.post(
    '/my/documents',
    authMiddleware,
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
      const emp = employees.find((e) => e.userId === p.userId) ?? buildStubEmployee(company, p);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawData = typeof body.dataBase64 === 'string' ? body.dataBase64.trim() : '';
      if (!rawData) {
        res.status(400).json({ error: 'dataBase64 is required', code: 'VALIDATION_ERROR' });
        return;
      }
      let cleanMime = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
      let b64 = rawData;
      const m = b64.match(/^data:([^;]+);base64,(.+)$/i);
      if (m) {
        if (!cleanMime) cleanMime = m[1].toLowerCase();
        b64 = m[2];
      }
      const buffer = Buffer.from(b64, 'base64');
      if (buffer.length === 0 || buffer.length > 2 * 1024 * 1024) {
        res.status(413).json({ error: 'Document must be between 1 byte and 2 MB', code: 'FILE_TOO_LARGE' });
        return;
      }
      const docType = typeof body.docType === 'string' && body.docType.trim() ? body.docType.trim() : 'id_document';
      const originalName = typeof body.originalName === 'string' && body.originalName.trim() ? body.originalName.trim() : `${docType}.pdf`;

      try {
        const stored = await ctx.documentVault.storeUploadedDocument({
          company,
          employeeId: emp.userId,
          docType,
          originalName,
          mimeType: cleanMime || 'application/pdf',
          buffer,
          uploaderUserId: p.userId,
          imagesOnly: false,
        });

        const profile = ctx.mobile.getOrCreateProfile(cid, emp);
        const docItem: MobileProfileDocument = {
          id: stored.id,
          kind: docType,
          fileId: stored.id,
          fileName: stored.originalName,
          mimeType: stored.mimeType,
          sizeBytes: stored.sizeBytes,
          url: `/api/v1/my/documents/${encodeURIComponent(stored.id)}`,
          uploadedAtUtc: stored.uploadedAtUtc,
        };
        profile.documents = profile.documents.filter((d) => d.kind !== docType);
        profile.documents.push(docItem);
        if (docType === 'id_document') profile.idDocumentFileId = stored.id;
        profile.updatedAtUtc = new Date().toISOString();
        ctx.mobile.updateProfile(cid, emp.userId, profile);

        await store.appendAudit({
          companyId: cid,
          actorUserId: p.userId,
          actorRole: p.role,
          action: 'my_space.document_uploaded',
          targetType: 'stored_document',
          targetId: stored.id,
          summary: `${p.fullName} uploaded personal document (${docType}: ${stored.originalName})`,
        });

        res.status(201).json({
          document: {
            id: stored.id,
            docType: stored.docType,
            originalName: stored.originalName,
            mimeType: stored.mimeType,
            sizeBytes: stored.sizeBytes,
            uploadedAtUtc: stored.uploadedAtUtc,
            reviewStatus: stored.reviewStatus || 'pending',
            url: `/api/v1/my/documents/${encodeURIComponent(stored.id)}`,
          },
        });
      } catch (err) {
        if (err instanceof VaultProviderError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(502).json({ error: err instanceof Error ? err.message : 'Document upload failed' });
      }
    }),
  );

  async function buildMyProfileResponse(p: RequestPrincipal) {
    const cid = p.activeCompanyId;
    const store = ctx.getStore();
    const [company, employees, sites] = await Promise.all([
      store.getCompanyById(cid),
      store.listEmployees(cid, '', ''),
      store.listWorkSites(cid),
    ]);
    if (!company) return null;
    const emp = employees.find((e) => e.userId === p.userId) ?? buildStubEmployee(company, p);
    const site = sites.find((s) => s.id === emp.workSiteId);
    const profile = ctx.mobile.getOrCreateProfile(cid, emp);
    const schema = buildMobileProfileRequirements(company);
    const comp = computeProfileCompleteness(profile, schema);
    const resolvedPhoto = emp.processedPhotoFileId
      ? `/api/v1/employees/${encodeURIComponent(emp.id)}/photo?variant=processed`
      : emp.photoFileId
        ? `/api/v1/employees/${encodeURIComponent(emp.id)}/photo?variant=original`
        : null;

    return {
      employee: {
        id: emp.id,
        userId: emp.userId,
        employeeCode: emp.employeeCode || '',
        email: emp.email || p.email,
        mobile: emp.mobileMasked || emp.secondaryPhone || '',
        department: emp.department || 'General',
        workSiteId: emp.workSiteId || '',
        workSiteName: site?.name || emp.workSiteId || '',
        role: emp.role,
      },
      profile: {
        fullNameEn: profile.fullNameEn,
        fullNameAr: profile.fullNameAr,
        designation: profile.designation,
        department: profile.department,
        dateOfBirth: profile.dateOfBirth,
        nationality: profile.nationality,
        gender: profile.gender,
        address: profile.address,
        emergencyContactName: profile.emergencyContactName,
        emergencyContactPhone: profile.emergencyContactPhone,
        emergencyContactRelation: profile.emergencyContactRelation,
        customFields: profile.customFields || {},
        submissionStatus: profile.submissionStatus,
        hrComments: profile.hrComments || [],
        latestHrComment: profile.latestHrComment,
        photoUrl: resolvedPhoto,
        photoStatus: emp.photoStatus ?? 'none',
      },
      photoSettings: company.photoSettings ?? defaultPhotoSettings(),
      requiredFields: schema.requiredFields,
      completenessPercent: comp.completenessPercent,
      missingFields: comp.missingFields,
    };
  }

  function applyProfilePatch(profile: MobileProfileRecord, body: Record<string, unknown>) {
    if (typeof body.fullNameEn === 'string' && body.fullNameEn.trim()) profile.fullNameEn = body.fullNameEn.trim();
    if (typeof body.fullNameAr === 'string') profile.fullNameAr = body.fullNameAr.trim();
    if (typeof body.designation === 'string') profile.designation = body.designation.trim();
    if (typeof body.department === 'string' && body.department.trim()) profile.department = body.department.trim();
    if (typeof body.dateOfBirth === 'string') profile.dateOfBirth = body.dateOfBirth.trim();
    if (typeof body.nationality === 'string') profile.nationality = body.nationality.trim();
    if (typeof body.gender === 'string') profile.gender = body.gender.trim();
    if (typeof body.address === 'string') profile.address = body.address.trim();
    if (typeof body.emergencyContactName === 'string') profile.emergencyContactName = body.emergencyContactName.trim();
    if (typeof body.emergencyContactPhone === 'string') profile.emergencyContactPhone = body.emergencyContactPhone.trim();
    if (typeof body.emergencyContactRelation === 'string') profile.emergencyContactRelation = body.emergencyContactRelation.trim();
    if (body.customFields && typeof body.customFields === 'object' && !Array.isArray(body.customFields)) {
      for (const [k, v] of Object.entries(body.customFields as Record<string, unknown>)) {
        profile.customFields[String(k)] = String(v ?? '').trim();
      }
    }
    profile.updatedAtUtc = new Date().toISOString();
  }

  router.get(
    '/my/profile',
    authMiddleware,
    asyncHandler(async (req, res) => {
      const payload = await buildMyProfileResponse(req.principal!);
      if (!payload) {
        res.status(404).json({ error: 'Company not found', code: 'NOT_FOUND' });
        return;
      }
      res.json(payload);
    }),
  );

  router.put(
    '/my/profile',
    authMiddleware,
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
      const emp = employees.find((e) => e.userId === p.userId) ?? buildStubEmployee(company, p);
      const profile = ctx.mobile.getOrCreateProfile(cid, emp);
      applyProfilePatch(profile, (req.body ?? {}) as Record<string, unknown>);
      profile.submissionStatus = 'Draft';
      ctx.mobile.updateProfile(cid, emp.userId, profile);

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'my_space.profile_draft_saved',
        targetType: 'mobile_profile',
        targetId: emp.id,
        summary: `${p.fullName} saved profile update draft`,
      });

      const payload = await buildMyProfileResponse(p);
      res.json(payload);
    }),
  );

  router.post(
    '/my/profile/submit',
    authMiddleware,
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
      const emp = employees.find((e) => e.userId === p.userId) ?? buildStubEmployee(company, p);
      const profile = ctx.mobile.getOrCreateProfile(cid, emp);
      applyProfilePatch(profile, (req.body ?? {}) as Record<string, unknown>);
      const schema = buildMobileProfileRequirements(company);
      const comp = computeProfileCompleteness(profile, schema);
      if (comp.missingFields.length > 0) {
        res.status(400).json({
          error: `Please complete required fields before submitting: ${comp.missingFields.join(', ')}`,
          code: 'MISSING_REQUIRED_FIELDS',
          missingFields: comp.missingFields,
        });
        return;
      }

      profile.submissionStatus = 'Submitted';
      profile.submittedAtUtc = new Date().toISOString();
      ctx.mobile.updateProfile(cid, emp.userId, profile);

      for (const hr of employees.filter((e) => e.role === 'HR' || e.role === 'CompanyAdmin')) {
        ctx.attendanceEngine.pushNotification({
          companyId: cid,
          recipientUserId: hr.userId,
          title: 'Employee profile update submitted',
          message: `${profile.fullNameEn} submitted a profile update for HR review.`,
          category: 'approval',
          relatedId: emp.id,
        });
      }

      await store.appendAudit({
        companyId: cid,
        actorUserId: p.userId,
        actorRole: p.role,
        action: 'my_space.profile_submitted',
        targetType: 'mobile_profile',
        targetId: emp.id,
        summary: `${p.fullName} submitted profile update (${comp.completenessPercent}% complete) for HR approval`,
      });

      const payload = await buildMyProfileResponse(p);
      res.json(payload);
    }),
  );

  addDaysIso;
  return router;
}
