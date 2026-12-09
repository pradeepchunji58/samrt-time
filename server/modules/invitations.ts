import zlib from 'node:zlib';
import { FieldCipher, uuidv7 } from '../crypto.ts';

export type NationalIdType = 'saudi_national_id' | 'iqama' | 'passport';

export type InvitationStatus =
  | 'Invited'
  | 'Verified'
  | 'Submitted'
  | 'ChangesRequested'
  | 'Approved'
  | 'Rejected'
  | 'Revoked'
  | 'Expired';

export interface InvitationRecord {
  id: string;
  companyId: string;
  email: string;
  mobileE164: string;
  mobileMasked: string;
  mobileEncrypted: string;
  nationalIdType: NationalIdType;
  nationalIdMasked: string;
  nationalIdEncrypted: string;
  nationalIdHash: string;
  compositeHash: string;
  fullName?: string;
  department?: string;
  workSiteId?: string;
  managerId?: string;
  joiningDate?: string;
  status: InvitationStatus;
  invitedBy: string;
  createdAtUtc: string;
  updatedAtUtc: string;
  expiresAtUtc: string;
  lastSentAtUtc: string;
}

export interface InvitationPublicDTO {
  id: string;
  companyId: string;
  email: string;
  mobileMasked: string;
  nationalIdType: NationalIdType;
  nationalIdMasked: string;
  fullName?: string;
  department?: string;
  workSiteId?: string;
  managerId?: string;
  joiningDate?: string;
  status: InvitationStatus;
  invitedBy: string;
  createdAtUtc: string;
  updatedAtUtc: string;
  expiresAtUtc: string;
  lastSentAtUtc: string;
}

export interface ImportRowResult {
  rowNumber: number;
  email: string;
  status: 'imported' | 'error';
  error?: string;
  invitationId?: string;
}

export function normalizeEmail(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function normalizeE164(raw: string, defaultCountryCallingCode = '966'): { ok: true; value: string } | { ok: false; error: string } {
  const cleaned = String(raw || '').trim().replace(/[\s\-().]/g, '');
  if (!cleaned) {
    return { ok: false, error: 'Mobile number is required' };
  }
  let digits = '';
  if (cleaned.startsWith('+')) {
    digits = cleaned.slice(1);
  } else if (cleaned.startsWith('00')) {
    digits = cleaned.slice(2);
  } else if (cleaned.startsWith('0') && cleaned.length === 10 && cleaned.startsWith('05')) {
    digits = `${defaultCountryCallingCode}${cleaned.slice(1)}`;
  } else if (/^5\d{8}$/.test(cleaned)) {
    digits = `${defaultCountryCallingCode}${cleaned}`;
  } else {
    digits = cleaned;
  }
  if (!/^\d{8,15}$/.test(digits)) {
    return { ok: false, error: 'Mobile number must be valid E.164 (8–15 digits)' };
  }
  return { ok: true, value: `+${digits}` };
}

export function validateNationalId(
  type: NationalIdType,
  raw: string,
): { ok: true; normalized: string } | { ok: false; error: string } {
  const trimmed = String(raw || '').trim().toUpperCase();
  if (!trimmed) {
    return { ok: false, error: 'National ID / Iqama / Passport is required' };
  }
  if (type === 'saudi_national_id') {
    if (!/^1\d{9}$/.test(trimmed)) {
      return { ok: false, error: 'Saudi National ID must be 10 digits starting with 1' };
    }
    return { ok: true, normalized: trimmed };
  }
  if (type === 'iqama') {
    if (!/^2\d{9}$/.test(trimmed)) {
      return { ok: false, error: 'Iqama must be 10 digits starting with 2' };
    }
    return { ok: true, normalized: trimmed };
  }
  if (type === 'passport') {
    if (!/^[A-Z0-9]{6,15}$/.test(trimmed)) {
      return { ok: true, normalized: trimmed.replace(/[^A-Z0-9]/g, '') } as const;
    }
    return { ok: true, normalized: trimmed };
  }
  return { ok: false, error: 'Unsupported national ID type' };
}

export function computeInvitationCompositeHash(
  cipher: FieldCipher,
  email: string,
  mobileE164: string,
  nationalIdNormalized: string,
): string {
  return cipher.compositeHash([email.trim().toLowerCase(), mobileE164.trim(), nationalIdNormalized.trim().toUpperCase()]);
}

export function toInvitationDTO(rec: InvitationRecord, nowMs = Date.now()): InvitationPublicDTO {
  const effectiveStatus =
    (rec.status === 'Invited' || rec.status === 'Verified') && new Date(rec.expiresAtUtc).getTime() < nowMs
      ? 'Expired'
      : rec.status;
  return {
    id: rec.id,
    companyId: rec.companyId,
    email: rec.email,
    mobileMasked: rec.mobileMasked,
    nationalIdType: rec.nationalIdType,
    nationalIdMasked: rec.nationalIdMasked,
    fullName: rec.fullName,
    department: rec.department,
    workSiteId: rec.workSiteId,
    managerId: rec.managerId,
    joiningDate: rec.joiningDate,
    status: effectiveStatus,
    invitedBy: rec.invitedBy,
    createdAtUtc: rec.createdAtUtc,
    updatedAtUtc: rec.updatedAtUtc,
    expiresAtUtc: rec.expiresAtUtc,
    lastSentAtUtc: rec.lastSentAtUtc,
  };
}

function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const src = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === '\t') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

function extractZipEntries(buf: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let offset = 0;
  while (offset + 30 <= buf.length) {
    const sig = buf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const compression = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = buf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const compData = buf.subarray(dataStart, dataStart + compSize);
    if (compression === 0) {
      files.set(name, compData);
    } else if (compression === 8) {
      try {
        files.set(name, zlib.inflateRawSync(compData));
      } catch {
        // skip unreadable entry
      }
    }
    offset = dataStart + compSize;
  }
  return files;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, '').toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function parseXlsxBuffer(buf: Buffer): string[][] {
  const entries = extractZipEntries(buf);
  const sharedStringsXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') ?? '';
  const sharedStrings: string[] = [];
  if (sharedStringsXml) {
    const siMatches = sharedStringsXml.match(/<si>[\s\S]*?<\/si>/g) ?? [];
    for (const si of siMatches) {
      const tMatches = si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? [];
      const text = tMatches.map((m) => decodeXmlEntities(m.replace(/<t[^>]*>|<\/t>/g, ''))).join('');
      sharedStrings.push(text);
    }
  }
  const sheetKey = Array.from(entries.keys()).find((k) => /^xl\/worksheets\/sheet1\.xml$/i.test(k)) ??
    Array.from(entries.keys()).find((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
  if (!sheetKey) return [];
  const sheetXml = entries.get(sheetKey)?.toString('utf8') ?? '';
  const rows: string[][] = [];
  const rowMatches = sheetXml.match(/<row[^>]*>[\s\S]*?<\/row>/g) ?? [];
  for (const rXml of rowMatches) {
    const rowCells: string[] = [];
    const cellMatches = rXml.match(/<c\b[^>]*>[\s\S]*?<\/c>/g) ?? [];
    for (const cXml of cellMatches) {
      const refMatch = cXml.match(/\br="([A-Z]+\d+)"/i);
      const typeMatch = cXml.match(/\bt="([^"]+)"/i);
      const valMatch = cXml.match(/<v>([\s\S]*?)<\/v>/) ?? cXml.match(/<t[^>]*>([\s\S]*?)<\/t>/);
      const colIdx = refMatch ? colRefToIndex(refMatch[1]) : rowCells.length;
      while (rowCells.length <= colIdx) rowCells.push('');
      let val = valMatch ? decodeXmlEntities(valMatch[1]) : '';
      if (typeMatch?.[1] === 's') {
        const sIdx = Number(val);
        val = Number.isFinite(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx] : '';
      }
      rowCells[colIdx] = val.trim();
    }
    if (rowCells.some((c) => c !== '')) rows.push(rowCells);
  }
  return rows;
}

export function parseInvitationSpreadsheet(input: { text?: string; base64?: string; filename?: string }): Record<string, string>[] {
  let table: string[][] = [];
  const lowerName = (input.filename || '').toLowerCase();
  if (input.base64) {
    const buf = Buffer.from(input.base64, 'base64');
    if (lowerName.endsWith('.xlsx') || (buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b)) {
      table = parseXlsxBuffer(buf);
    } else {
      table = parseCsvLines(buf.toString('utf8'));
    }
  } else if (input.text) {
    table = parseCsvLines(input.text);
  }
  if (table.length < 2) return [];
  const headers = table[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const records: Record<string, string>[] = [];
  for (let i = 1; i < table.length; i++) {
    const row = table[i];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (key) obj[key] = (row[c] ?? '').trim();
    }
    records.push(obj);
  }
  return records;
}

export interface CreateInvitationInput {
  companyId: string;
  email: string;
  mobile: string;
  nationalIdType: NationalIdType;
  nationalId: string;
  fullName?: string;
  department?: string;
  workSiteId?: string;
  managerId?: string;
  joiningDate?: string;
  invitedBy: string;
  expiresInDays?: number;
  nowMs?: number;
}

export class InvitationStore {
  private readonly records = new Map<string, InvitationRecord>();
  private readonly cipher: FieldCipher;

  constructor(cipher: FieldCipher) {
    this.cipher = cipher;
  }

  create(input: CreateInvitationInput): { ok: true; record: InvitationRecord } | { ok: false; error: string; code: string } {
    const email = normalizeEmail(input.email);
    if (!isValidEmail(email)) {
      return { ok: false, error: 'Valid work or personal email is required', code: 'INVALID_EMAIL' };
    }
    const mobileRes = normalizeE164(input.mobile);
    if (!mobileRes.ok) {
      return { ok: false, error: mobileRes.error, code: 'INVALID_MOBILE' };
    }
    const idType: NationalIdType =
      input.nationalIdType === 'iqama' || input.nationalIdType === 'passport' ? input.nationalIdType : 'saudi_national_id';
    const nidRes = validateNationalId(idType, input.nationalId);
    if (!nidRes.ok) {
      return { ok: false, error: nidRes.error, code: 'INVALID_NATIONAL_ID' };
    }
    if (idType === 'passport' && !/^[A-Z0-9]{6,15}$/.test(nidRes.normalized)) {
      return { ok: false, error: 'Passport must be 6–15 alphanumeric characters', code: 'INVALID_NATIONAL_ID' };
    }

    const nidHash = this.cipher.searchHash(nidRes.normalized);
    const compositeHash = computeInvitationCompositeHash(this.cipher, email, mobileRes.value, nidRes.normalized);

    for (const existing of this.records.values()) {
      if (existing.companyId !== input.companyId) continue;
      if (existing.status === 'Revoked' || existing.status === 'Rejected') continue;
      if (existing.compositeHash === compositeHash || existing.email === email || existing.nationalIdHash === nidHash) {
        return {
          ok: false,
          error: 'Duplicate invitation: email or national ID already exists on the allowlist',
          code: 'DUPLICATE_INVITATION',
        };
      }
    }

    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresDays = Math.max(1, Math.min(90, input.expiresInDays ?? 7));
    const expiresAtUtc = new Date(nowMs + expiresDays * 86400_000).toISOString();

    const record: InvitationRecord = {
      id: uuidv7(),
      companyId: input.companyId,
      email,
      mobileE164: mobileRes.value,
      mobileMasked: this.cipher.maskTail(mobileRes.value, 4),
      mobileEncrypted: this.cipher.encrypt(mobileRes.value),
      nationalIdType: idType,
      nationalIdMasked: this.cipher.maskTail(nidRes.normalized, 4),
      nationalIdEncrypted: this.cipher.encrypt(nidRes.normalized),
      nationalIdHash: nidHash,
      compositeHash,
      fullName: input.fullName?.trim() || undefined,
      department: input.department?.trim() || undefined,
      workSiteId: input.workSiteId?.trim() || undefined,
      managerId: input.managerId?.trim() || undefined,
      joiningDate: input.joiningDate?.trim() || undefined,
      status: 'Invited',
      invitedBy: input.invitedBy,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
      expiresAtUtc,
      lastSentAtUtc: nowIso,
    };

    this.records.set(record.id, record);
    return { ok: true, record };
  }

  importBulk(params: {
    companyId: string;
    invitedBy: string;
    rows: Record<string, string>[];
    expiresInDays?: number;
  }): { importedCount: number; errorCount: number; results: ImportRowResult[] } {
    const results: ImportRowResult[] = [];
    let importedCount = 0;
    let errorCount = 0;

    params.rows.forEach((raw, idx) => {
      const rowNumber = idx + 2; // 1-indexed + header row
      const email = raw.email || raw.workemail || raw.mail || '';
      const mobile = raw.mobile || raw.mobilenumber || raw.phone || '';
      const rawType = (raw.nationalidtype || raw.idtype || 'saudi_national_id').toLowerCase();
      const idType: NationalIdType =
        rawType.includes('iqama')
          ? 'iqama'
          : rawType.includes('passport')
            ? 'passport'
            : 'saudi_national_id';
      const nationalId = raw.nationalid || raw.idnumber || raw.iqama || raw.passport || '';

      const res = this.create({
        companyId: params.companyId,
        email,
        mobile,
        nationalIdType: idType,
        nationalId,
        fullName: raw.name || raw.fullname,
        department: raw.department,
        workSiteId: raw.site || raw.worksiteid,
        managerId: raw.manager || raw.managerid,
        joiningDate: raw.joiningdate || raw.joindate,
        invitedBy: params.invitedBy,
        expiresInDays: params.expiresInDays,
      });

      if (res.ok) {
        importedCount += 1;
        results.push({ rowNumber, email: res.record.email, status: 'imported', invitationId: res.record.id });
      } else {
        errorCount += 1;
        results.push({ rowNumber, email: normalizeEmail(email), status: 'error', error: res.error });
      }
    });

    return { importedCount, errorCount, results };
  }

  listByCompany(companyId: string, nowMs = Date.now()): InvitationPublicDTO[] {
    const out: InvitationPublicDTO[] = [];
    for (const r of this.records.values()) {
      if (r.companyId === companyId) {
        out.push(toInvitationDTO(r, nowMs));
      }
    }
    return out.sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
  }

  getById(companyId: string, id: string): InvitationRecord | null {
    const r = this.records.get(id);
    if (!r || r.companyId !== companyId) return null;
    return r;
  }

  getByIdAnyCompany(id: string): InvitationRecord | null {
    return this.records.get(id) ?? null;
  }

  findMatchingAllowlist(companyId: string | undefined, email: string, mobile: string, nationalId: string): InvitationRecord | null {
    const cleanEmail = normalizeEmail(email);
    const mobileRes = normalizeE164(mobile);
    if (!cleanEmail || !mobileRes.ok) return null;
    const cleanNid = String(nationalId || '').trim().toUpperCase();
    const composite = computeInvitationCompositeHash(this.cipher, cleanEmail, mobileRes.value, cleanNid);
    for (const r of this.records.values()) {
      if (companyId && r.companyId !== companyId) continue;
      if (r.compositeHash === composite) {
        return r;
      }
    }
    return null;
  }

  resend(companyId: string, id: string, expiresInDays = 7, nowMs = Date.now()): InvitationRecord | null {
    const r = this.getById(companyId, id);
    if (!r || r.status === 'Approved' || r.status === 'Revoked') return null;
    const nowIso = new Date(nowMs).toISOString();
    r.status = 'Invited';
    r.lastSentAtUtc = nowIso;
    r.updatedAtUtc = nowIso;
    r.expiresAtUtc = new Date(nowMs + Math.max(1, expiresInDays) * 86400_000).toISOString();
    return r;
  }

  revoke(companyId: string, id: string, nowMs = Date.now()): InvitationRecord | null {
    const r = this.getById(companyId, id);
    if (!r || r.status === 'Approved') return null;
    r.status = 'Revoked';
    r.updatedAtUtc = new Date(nowMs).toISOString();
    return r;
  }

  findByLoginIdentifier(companyId: string, identifier: string): InvitationRecord | null {
    const raw = String(identifier || '').trim();
    if (!raw) return null;
    const cleanEmail = normalizeEmail(raw);
    const mobileRes = normalizeE164(raw);
    const matches: InvitationRecord[] = [];
    for (const r of this.records.values()) {
      if (r.companyId !== companyId) continue;
      if (r.email === cleanEmail || (mobileRes.ok && r.mobileE164 === mobileRes.value)) {
        matches.push(r);
      }
    }
    if (matches.length === 0) return null;
    const activePending = matches.find(
      (r) => r.status === 'Invited' || r.status === 'Verified' || r.status === 'Submitted' || r.status === 'ChangesRequested',
    );
    return activePending ?? matches[0];
  }

  setStatus(id: string, status: InvitationStatus, nowMs = Date.now()): void {
    const r = this.records.get(id);
    if (!r) return;
    r.status = status;
    r.updatedAtUtc = new Date(nowMs).toISOString();
  }
}
