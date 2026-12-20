import fs from 'node:fs';
import path from 'node:path';
import {
  FieldCipher,
  generateActivationCode,
  generateOpaqueToken,
  sha256Hex,
  uuidv7,
} from '../crypto.ts';
import type { InvitationRecord, InvitationStore } from './invitations.ts';

export interface StoredFileMeta {
  id: string;
  companyId: string;
  ownerInvitationId: string;
  purpose?: 'onboarding' | 'company_logo' | 'mobile_release' | 'duckdb_backup';
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  createdAtUtc: string;
}

export interface FileStorage {
  put(params: {
    companyId: string;
    ownerInvitationId: string;
    purpose?: 'onboarding' | 'company_logo' | 'mobile_release' | 'duckdb_backup';
    originalName: string;
    mimeType: string;
    buffer: Buffer;
  }): Promise<StoredFileMeta>;
  getMeta(id: string): StoredFileMeta | null;
  get(meta: StoredFileMeta): Promise<Buffer>;
  delete(meta: StoredFileMeta): Promise<void>;
  listAll?(): StoredFileMeta[];
  restoreEntry?(meta: StoredFileMeta, buffer: Buffer): Promise<void>;
}

const ALLOWED_UPLOAD_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_MOBILE_RELEASE_BYTES = 200 * 1024 * 1024; // 200 MB

export class LocalFileStorage implements FileStorage {
  private readonly baseDir: string;
  private readonly indexFilePath: string;
  private readonly files = new Map<string, StoredFileMeta>();

  constructor(baseDir = path.resolve(process.cwd(), '.smart-attendance-uploads')) {
    this.baseDir = path.resolve(baseDir);
    this.indexFilePath = path.join(this.baseDir, 'index.json');
    fs.mkdirSync(this.baseDir, { recursive: true });
    this.loadIndex();
  }

  private loadIndex(): void {
    try {
      if (!fs.existsSync(this.indexFilePath)) return;
      const raw = fs.readFileSync(this.indexFilePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as StoredFileMeta[];
      if (Array.isArray(parsed)) {
        for (const meta of parsed) {
          if (meta && typeof meta.id === 'string' && typeof meta.storageKey === 'string') {
            this.files.set(meta.id, meta);
          }
        }
      }
    } catch {
      // Ignore corrupt/empty index
    }
  }

  private persistIndex(): void {
    try {
      const tmp = `${this.indexFilePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Array.from(this.files.values()), null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.indexFilePath);
    } catch {
      // Non-fatal in read-only test containers
    }
  }

  private resolveSafePath(storageKey: string): string {
    const safeKey = storageKey.replace(/[^a-zA-Z0-9._-]/g, '_');
    const resolved = path.resolve(this.baseDir, safeKey);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw new Error('Invalid storage path');
    }
    return resolved;
  }

  async put(params: {
    companyId: string;
    ownerInvitationId: string;
    purpose?: 'onboarding' | 'company_logo' | 'mobile_release' | 'duckdb_backup';
    originalName: string;
    mimeType: string;
    buffer: Buffer;
  }): Promise<StoredFileMeta> {
    const isMobileRelease = params.purpose === 'mobile_release';
    const isDuckDbBackup = params.purpose === 'duckdb_backup';
    if (isMobileRelease) {
      if (params.mimeType !== 'application/zip' && params.mimeType !== 'application/octet-stream') {
        throw new Error('Unsupported mobile release file type. Allowed: application/zip');
      }
      if (params.buffer.length === 0 || params.buffer.length > MAX_MOBILE_RELEASE_BYTES) {
        throw new Error('Mobile release ZIP size must be between 1 byte and 200 MB');
      }
    } else if (isDuckDbBackup) {
      if (params.mimeType !== 'application/gzip' && params.mimeType !== 'application/x-gzip') {
        throw new Error('Unsupported DuckDB backup file type. Allowed: application/gzip');
      }
      if (params.buffer.length === 0 || params.buffer.length > MAX_MOBILE_RELEASE_BYTES) {
        throw new Error('DuckDB backup archive size must be between 1 byte and 200 MB');
      }
    } else {
      if (!ALLOWED_UPLOAD_MIMES.has(params.mimeType)) {
        throw new Error('Unsupported file type. Allowed: JPEG, PNG, WEBP, PDF');
      }
      if (params.buffer.length === 0 || params.buffer.length > MAX_UPLOAD_BYTES) {
        throw new Error('File size must be between 1 byte and 5 MB');
      }
    }
    const id = uuidv7();
    const ext = isMobileRelease
      ? '.zip'
      : isDuckDbBackup
        ? '.gz'
        : params.mimeType === 'image/png'
          ? '.png'
          : params.mimeType === 'image/webp'
            ? '.webp'
            : params.mimeType === 'application/pdf'
              ? '.pdf'
              : '.jpg';
    const storageKey = `${params.companyId}_${id}${ext}`;
    const fullPath = this.resolveSafePath(storageKey);
    await fs.promises.writeFile(fullPath, params.buffer, { mode: 0o600 });
    const meta: StoredFileMeta = {
      id,
      companyId: params.companyId,
      ownerInvitationId: params.ownerInvitationId,
      purpose: params.purpose ?? 'onboarding',
      originalName: path.basename(params.originalName || `upload${ext}`),
      mimeType: params.mimeType,
      sizeBytes: params.buffer.length,
      storageKey,
      createdAtUtc: new Date().toISOString(),
    };
    this.files.set(id, meta);
    this.persistIndex();
    return meta;
  }

  getMeta(id: string): StoredFileMeta | null {
    return this.files.get(id) ?? null;
  }

  async get(meta: StoredFileMeta): Promise<Buffer> {
    const fullPath = this.resolveSafePath(meta.storageKey);
    return fs.promises.readFile(fullPath);
  }

  async delete(meta: StoredFileMeta): Promise<void> {
    const fullPath = this.resolveSafePath(meta.storageKey);
    await fs.promises.unlink(fullPath).catch(() => undefined);
    this.files.delete(meta.id);
    this.persistIndex();
  }

  listAll(): StoredFileMeta[] {
    return Array.from(this.files.values());
  }

  async restoreEntry(meta: StoredFileMeta, buffer: Buffer): Promise<void> {
    const fullPath = this.resolveSafePath(meta.storageKey);
    await fs.promises.writeFile(fullPath, buffer, { mode: 0o600 });
    this.files.set(meta.id, { ...meta });
    this.persistIndex();
  }
}

export interface ActivationTicket {
  id: string;
  companyId: string;
  invitationId: string;
  codeHash: string;
  tokenHash: string;
  attempts: number;
  maxAttempts: number;
  createdAtUtc: string;
  expiresAtMs: number;
  usedAtUtc: string | null;
  invalidatedAtUtc: string | null;
}

export interface OnboardingSubmission {
  invitationId: string;
  companyId: string;
  consentAccepted: boolean;
  consentVersion: string;
  consentRecordedAtUtc?: string;
  photoFileId?: string;
  idDocumentFileId?: string;
  fullNameEn: string;
  fullNameAr: string;
  dateOfBirth: string;
  nationality: string;
  gender: string;
  address: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  emergencyContactRelation: string;
  department: string;
  jobTitle: string;
  workSiteId: string;
  joiningDate: string;
  customFields: Record<string, string>;
  status: 'Draft' | 'Submitted' | 'ChangesRequested' | 'Approved' | 'Rejected';
  reviewComment?: string;
  reviewedBy?: string;
  reviewedAtUtc?: string;
  createdEmployeeId?: string;
  createdEmployeeCode?: string;
  updatedAtUtc: string;
}

export function formatEmployeeCode(template: string, seqNumber: number, date = new Date()): string {
  const fmt = (template || 'EMP-{SEQ4}').trim();
  const yyyy = String(date.getUTCFullYear());
  const yy = yyyy.slice(-2);
  const seq4 = String(seqNumber).padStart(4, '0');
  const seq3 = String(seqNumber).padStart(3, '0');
  return fmt
    .replace(/\{YYYY\}/g, yyyy)
    .replace(/\{YY\}/g, yy)
    .replace(/\{SEQ4\}/g, seq4)
    .replace(/\{SEQ3\}/g, seq3)
    .replace(/\{SEQ\}/g, String(seqNumber))
    .toUpperCase();
}

export class OnboardingStore {
  private readonly tickets = new Map<string, ActivationTicket>();
  private readonly submissions = new Map<string, OnboardingSubmission>();
  private readonly companyEmployeeSeq = new Map<string, number>();

  issueActivation(params: {
    companyId: string;
    invitationId: string;
    expiresInHours?: number;
    nowMs?: number;
  }): { code: string; linkToken: string; expiresAtUtc: string; ticketId: string } {
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    // Invalidate any previous unused tickets for this invitation
    for (const t of this.tickets.values()) {
      if (t.invitationId === params.invitationId && !t.usedAtUtc && !t.invalidatedAtUtc) {
        t.invalidatedAtUtc = nowIso;
      }
    }

    const code = generateActivationCode();
    const normalizedCode = code.replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const linkToken = generateOpaqueToken(24);
    const expiresAtMs = nowMs + Math.max(1, params.expiresInHours ?? 48) * 3600 * 1000;
    const ticket: ActivationTicket = {
      id: uuidv7(),
      companyId: params.companyId,
      invitationId: params.invitationId,
      codeHash: sha256Hex(normalizedCode),
      tokenHash: sha256Hex(linkToken),
      attempts: 0,
      maxAttempts: 5,
      createdAtUtc: nowIso,
      expiresAtMs,
      usedAtUtc: null,
      invalidatedAtUtc: null,
    };
    this.tickets.set(ticket.id, ticket);
    return {
      ticketId: ticket.id,
      code,
      linkToken,
      expiresAtUtc: new Date(expiresAtMs).toISOString(),
    };
  }

  verifyActivation(params: {
    code: string;
    linkToken?: string;
    email: string;
    mobile: string;
    nationalId: string;
    invitations: InvitationStore;
    cipher: FieldCipher;
    nowMs?: number;
  }): { ok: true; invitation: InvitationRecord; ticket: ActivationTicket } | { ok: false; error: string } {
    const genericError = 'Verification failed. Check your activation code and personal details.';
    const nowMs = params.nowMs ?? Date.now();
    const cleanCode = String(params.code || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (!cleanCode) {
      return { ok: false, error: genericError };
    }
    const codeHash = sha256Hex(cleanCode);
    const tokenHash = params.linkToken ? sha256Hex(params.linkToken.trim()) : null;

    let ticket: ActivationTicket | undefined;
    for (const t of this.tickets.values()) {
      if (tokenHash && t.tokenHash === tokenHash) {
        ticket = t;
        break;
      }
      if (!tokenHash && t.codeHash === codeHash) {
        ticket = t;
        break;
      }
    }
    if (!ticket) {
      return { ok: false, error: genericError };
    }
    if (ticket.invalidatedAtUtc || ticket.usedAtUtc || nowMs > ticket.expiresAtMs || ticket.attempts >= ticket.maxAttempts) {
      return { ok: false, error: genericError };
    }
    ticket.attempts += 1;

    if (ticket.codeHash !== codeHash) {
      return { ok: false, error: genericError };
    }

    const inv = ticket.companyId ? params.invitations.getById(ticket.companyId, ticket.invitationId) : null;
    if (!inv || inv.status === 'Revoked' || inv.status === 'Rejected' || new Date(inv.expiresAtUtc).getTime() < nowMs) {
      return { ok: false, error: genericError };
    }

    // Must match the exact same allowlisted record across all 3 keys
    const matched = params.invitations.findMatchingAllowlist(
      ticket.companyId,
      params.email,
      params.mobile,
      params.nationalId,
    );
    if (!matched || matched.id !== inv.id) {
      return { ok: false, error: genericError };
    }

    ticket.usedAtUtc = new Date(nowMs).toISOString();
    if (inv.status === 'Invited') {
      params.invitations.setStatus(inv.id, 'Verified', nowMs);
    }
    return { ok: true, invitation: inv, ticket };
  }

  getOrCreateDraft(invitation: InvitationRecord): OnboardingSubmission {
    const existing = this.submissions.get(invitation.id);
    if (existing) return existing;
    const draft: OnboardingSubmission = {
      invitationId: invitation.id,
      companyId: invitation.companyId,
      consentAccepted: false,
      consentVersion: 'v1.0',
      fullNameEn: invitation.fullName || '',
      fullNameAr: '',
      dateOfBirth: '',
      nationality: '',
      gender: '',
      address: '',
      emergencyContactName: '',
      emergencyContactPhone: '',
      emergencyContactRelation: '',
      department: invitation.department || 'Operations',
      jobTitle: '',
      workSiteId: invitation.workSiteId || '',
      joiningDate: invitation.joiningDate || new Date().toISOString().slice(0, 10),
      customFields: {},
      status: 'Draft',
      updatedAtUtc: new Date().toISOString(),
    };
    this.submissions.set(invitation.id, draft);
    return draft;
  }

  saveDraft(invitationId: string, patch: Partial<OnboardingSubmission>): OnboardingSubmission | null {
    const existing = this.submissions.get(invitationId);
    if (!existing) return null;
    const updated: OnboardingSubmission = {
      ...existing,
      ...patch,
      invitationId: existing.invitationId,
      companyId: existing.companyId,
      customFields: {
        ...existing.customFields,
        ...(patch.customFields ?? {}),
      },
      consentRecordedAtUtc:
        patch.consentAccepted && !existing.consentRecordedAtUtc
          ? new Date().toISOString()
          : existing.consentRecordedAtUtc,
      updatedAtUtc: new Date().toISOString(),
    };
    this.submissions.set(invitationId, updated);
    return updated;
  }

  listByCompany(companyId: string): OnboardingSubmission[] {
    return Array.from(this.submissions.values())
      .filter((s) => s.companyId === companyId)
      .sort((a, b) => b.updatedAtUtc.localeCompare(a.updatedAtUtc));
  }

  getSubmission(companyId: string, invitationId: string): OnboardingSubmission | null {
    const s = this.submissions.get(invitationId);
    if (!s || s.companyId !== companyId) return null;
    return s;
  }

  nextEmployeeCode(companyId: string, template: string, existingCount = 0): string {
    const prev = this.companyEmployeeSeq.get(companyId) ?? existingCount;
    const next = prev + 1;
    this.companyEmployeeSeq.set(companyId, next);
    return formatEmployeeCode(template, next);
  }
}

export interface CandidateCompletenessResult {
  completenessPercent: number;
  missingItems: string[];
  missingDoc: boolean;
  missingPhoto: boolean;
  missingFields: boolean;
}

export function evaluateCandidateCompleteness(
  inv: InvitationRecord | { fullName?: string; department?: string; status?: string } | null | undefined,
  sub: OnboardingSubmission | null | undefined,
): CandidateCompletenessResult {
  const checks: Array<{ key: string; ok: boolean; kind: 'doc' | 'photo' | 'field' }> = [
    { key: 'fullNameEn', ok: Boolean((sub?.fullNameEn || inv?.fullName || '').trim()), kind: 'field' },
    { key: 'department', ok: Boolean((sub?.department || inv?.department || '').trim()), kind: 'field' },
    { key: 'emergencyContactName', ok: Boolean((sub?.emergencyContactName || '').trim()), kind: 'field' },
    { key: 'emergencyContactPhone', ok: Boolean((sub?.emergencyContactPhone || '').trim()), kind: 'field' },
    { key: 'consentAccepted', ok: Boolean(sub?.consentAccepted), kind: 'field' },
    { key: 'photoFileId', ok: Boolean(sub?.photoFileId), kind: 'photo' },
    { key: 'idDocumentFileId', ok: Boolean(sub?.idDocumentFileId), kind: 'doc' },
  ];
  const passed = checks.filter((c) => c.ok).length;
  const missingItems = checks.filter((c) => !c.ok).map((c) => c.key);
  const missingDoc = checks.some((c) => c.kind === 'doc' && !c.ok);
  const missingPhoto = checks.some((c) => c.kind === 'photo' && !c.ok);
  const missingFields = checks.some((c) => c.kind === 'field' && !c.ok);
  return {
    completenessPercent: inv?.status === 'Approved' || sub?.status === 'Approved'
      ? 100
      : Math.round((passed / checks.length) * 100),
    missingItems: inv?.status === 'Approved' || sub?.status === 'Approved' ? [] : missingItems,
    missingDoc: inv?.status === 'Approved' || sub?.status === 'Approved' ? false : missingDoc,
    missingPhoto: inv?.status === 'Approved' || sub?.status === 'Approved' ? false : missingPhoto,
    missingFields: inv?.status === 'Approved' || sub?.status === 'Approved' ? false : missingFields,
  };
}

const PENDING_ONBOARDING_STATUSES = new Set(['Invited', 'Verified', 'Submitted', 'ChangesRequested']);

export async function isPendingOnboardingLogin(params: {
  invitations: InvitationStore;
  companyId: string;
  identifier: string;
  userEmail?: string;
  userId?: string;
  employees?: Array<{ userId: string; status?: string; active?: boolean }>;
}): Promise<{ blocked: boolean; reason?: string }> {
  const { invitations, companyId, identifier, userEmail, userId, employees } = params;
  const matchedInv =
    invitations.findByLoginIdentifier(companyId, identifier) ??
    (userEmail ? invitations.findByLoginIdentifier(companyId, userEmail) : null);

  if (matchedInv && PENDING_ONBOARDING_STATUSES.has(matchedInv.status)) {
    const activeEmp = userId && employees
      ? employees.find((e) => e.userId === userId && e.active !== false && (!e.status || e.status === 'Active'))
      : undefined;
    if (!activeEmp) {
      return {
        blocked: true,
        reason: 'Your onboarding is pending approval. You can sign in once HR approves your application.',
      };
    }
  }

  if (userId && employees) {
    const emp = employees.find((e) => e.userId === userId);
    if (emp && emp.status && ['Pending', 'Onboarding', 'PendingApproval'].includes(emp.status)) {
      return {
        blocked: true,
        reason: 'Your onboarding is pending approval. You can sign in once HR approves your application.',
      };
    }
  }

  return { blocked: false };
}

