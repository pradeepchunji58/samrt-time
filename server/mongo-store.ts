import { MongoClient, type Collection, type Db } from 'mongodb';
import { uuidv7 } from './crypto.ts';
import { defaultFeatureFlagsMap } from './version.ts';
import {
  decodeAuditCursor,
  DEFAULT_APP_NAME,
  DEFAULT_WORK_SITE_LABEL,
  defaultCompanyPolicies,
  encodeAuditCursor,
  normalizeCompanyCode,
  redactAuditSnapshot,
  type AttendanceAppealRecord,
  type AttendanceAppealStatus,
  type AttendanceRecord,
  type AuditEntry,
  type AuditPage,
  type AuditQueryParams,
  type CheckedZoneSnapshot,
  type Company,
  type CompanyPermissionMatrix,
  type CompanyRole,
  type CompanyShift,
  type DataStore,
  type DocumentVaultConfigRecord,
  type EarlyCheckoutReasonMode,
  type EmployeeRecord,
  type ExportedCollectionMap,
  type HelloGreeting,
  type LocationPingRecord,
  type PunchChannel,
  type RefreshTokenRecord,
  type Role,
  type SchemaMigrationRecord,
  type ShiftRosterAssignment,
  type StoredDocumentRecord,
  type SystemSchemaState,
  type SystemUpdateHistoryRecord,
  type TableColumnPreference,
  type ThemePreference,
  type User,
  type VaultProvider,
  type WizardDraftPayload,
  type WorkSite,
} from './store.ts';
import type {
  AssetActivityRecord,
  AssetAuditCycle,
  AssetAuditEntry,
  AssetCategory,
  AssetConfig,
  AssetCustodyRecord,
  AssetDocumentRecord,
  AssetRecord,
  AssetRequestRecord,
  AssetServiceRecord,
  AssetStatusHistoryRecord,
  Contractor,
  ProjectLocation,
} from './modules/assets.ts';
import { createSeedRolesForCompany } from './modules/rbac.ts';

interface StringIdDoc {
  _id: string;
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

function toOptionalIso(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  return toIso(val);
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function assertCompanyId(companyId: string): string {
  if (typeof companyId !== 'string' || !companyId.trim()) {
    throw new Error('companyId scope is required');
  }
  return companyId.trim();
}

function assertString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid ${field}`);
  }
  return value.trim();
}

export class MongoStore implements DataStore {
  readonly adapterName = 'mongo';
  readonly databaseName: string;

  private client: MongoClient;
  private db: Db;

  private companies: Collection<StringIdDoc & Record<string, unknown>>;
  private users: Collection<StringIdDoc & Record<string, unknown>>;
  private refreshTokens: Collection<StringIdDoc & Record<string, unknown>>;
  private worksites: Collection<StringIdDoc & Record<string, unknown>>;
  private employees: Collection<StringIdDoc & Record<string, unknown>>;
  private attendance: Collection<StringIdDoc & Record<string, unknown>>;
  private auditLogs: Collection<StringIdDoc & Record<string, unknown>>;
  private helloGreetings: Collection<StringIdDoc & Record<string, unknown>>;
  private wizardDrafts: Collection<StringIdDoc & Record<string, unknown>>;
  private schemaMigrations: Collection<StringIdDoc & Record<string, unknown>>;
  private schemaLocks: Collection<StringIdDoc & Record<string, unknown>>;
  private schemaState: Collection<StringIdDoc & Record<string, unknown>>;
  private updateHistory: Collection<StringIdDoc & Record<string, unknown>>;
  private documentVaultConfigs: Collection<StringIdDoc & Record<string, unknown>>;
  private storedDocuments: Collection<StringIdDoc & Record<string, unknown>>;
  private assetConfigs: Collection<StringIdDoc & Record<string, unknown>>;
  private assetCategories: Collection<StringIdDoc & Record<string, unknown>>;
  private projectLocations: Collection<StringIdDoc & Record<string, unknown>>;
  private contractors: Collection<StringIdDoc & Record<string, unknown>>;
  private assets: Collection<StringIdDoc & Record<string, unknown>>;
  private assetCustodies: Collection<StringIdDoc & Record<string, unknown>>;
  private assetStatusHistory: Collection<StringIdDoc & Record<string, unknown>>;
  private assetServices: Collection<StringIdDoc & Record<string, unknown>>;
  private assetDocuments: Collection<StringIdDoc & Record<string, unknown>>;
  private assetAuditCycles: Collection<StringIdDoc & Record<string, unknown>>;
  private assetAuditEntries: Collection<StringIdDoc & Record<string, unknown>>;
  private assetActivities: Collection<StringIdDoc & Record<string, unknown>>;
  private assetRequests: Collection<StringIdDoc & Record<string, unknown>>;
  private tableColumnPreferences: Collection<StringIdDoc & Record<string, unknown>>;
  private attendanceAppeals: Collection<StringIdDoc & Record<string, unknown>>;
  private locationPings: Collection<StringIdDoc & Record<string, unknown>>;
  private companyRoles = new Map<string, CompanyRole[]>();
  private companyPermissionMatrices = new Map<string, CompanyPermissionMatrix>();
  private companyShifts = new Map<string, CompanyShift[]>();
  private shiftRoster = new Map<string, ShiftRosterAssignment[]>();

  private constructor(client: MongoClient, db: Db, dbName: string) {
    this.client = client;
    this.db = db;
    this.databaseName = dbName;
    this.companies = db.collection('companies');
    this.users = db.collection('users');
    this.refreshTokens = db.collection('refresh_tokens');
    this.worksites = db.collection('worksites');
    this.employees = db.collection('employees');
    this.attendance = db.collection('attendance_records');
    this.auditLogs = db.collection('audit_logs');
    this.helloGreetings = db.collection('hello_greetings');
    this.wizardDrafts = db.collection('wizard_drafts');
    this.schemaMigrations = db.collection('schema_migrations');
    this.schemaLocks = db.collection('schema_locks');
    this.schemaState = db.collection('schema_state');
    this.updateHistory = db.collection('update_history');
    this.documentVaultConfigs = db.collection('document_vault_configs');
    this.storedDocuments = db.collection('stored_documents');
    this.assetConfigs = db.collection('asset_configs');
    this.assetCategories = db.collection('asset_categories');
    this.projectLocations = db.collection('project_locations');
    this.contractors = db.collection('contractors');
    this.assets = db.collection('assets');
    this.assetCustodies = db.collection('asset_custodies');
    this.assetStatusHistory = db.collection('asset_status_history');
    this.assetServices = db.collection('asset_services');
    this.assetDocuments = db.collection('asset_documents');
    this.assetAuditCycles = db.collection('asset_audit_cycles');
    this.assetAuditEntries = db.collection('asset_audit_entries');
    this.assetActivities = db.collection('asset_activities');
    this.assetRequests = db.collection('asset_requests');
    this.tableColumnPreferences = db.collection('table_column_preferences');
    this.attendanceAppeals = db.collection('attendance_appeals');
    this.locationPings = db.collection('location_pings');
  }

  static async connect(uri: string, dbName: string): Promise<MongoStore> {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
    await client.connect();
    const db = client.db(dbName);
    await db.command({ ping: 1 });
    const store = new MongoStore(client, db, dbName);
    void store.ensureIndexes().catch((err) => {
      console.warn('MongoDB background index sync warning:', err instanceof Error ? err.message : String(err));
    });
    return store;
  }

  private async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.companies.createIndex({ slug: 1 }, { unique: true }),
      this.companies.createIndex({ code: 1 }, { unique: true, sparse: true }),
      this.users.createIndex({ email: 1 }, { unique: true }),
      this.users.createIndex({ companyId: 1, employeeCode: 1 }),
      this.refreshTokens.createIndex({ tokenHash: 1 }, { unique: true }),
      this.refreshTokens.createIndex({ familyId: 1 }),
      this.worksites.createIndex({ companyId: 1, name: 1 }),
      this.worksites.createIndex({ companyId: 1, code: 1 }),
      this.employees.createIndex({ companyId: 1, nationalIdHash: 1 }, { unique: true }),
      this.employees.createIndex({ companyId: 1, mobileHash: 1 }),
      this.employees.createIndex({ companyId: 1, userId: 1 }),
      this.attendance.createIndex({ companyId: 1, checkInUtc: -1 }),
      this.attendance.createIndex({ companyId: 1, employeeId: 1, checkOutUtc: 1 }),
      this.auditLogs.createIndex({ companyId: 1, occurredAtUtc: -1, _id: -1 }),
      this.auditLogs.createIndex({ companyId: 1, action: 1 }),
      this.helloGreetings.createIndex({ companyId: 1, createdAtUtc: -1 }),
      this.schemaMigrations.createIndex({ version: 1, startedAtUtc: 1 }),
      this.schemaLocks.createIndex({ expiresAtUtc: 1 }),
      this.updateHistory.createIndex({ startedAtUtc: -1 }),
      this.documentVaultConfigs.createIndex({ companyId: 1, provider: 1 }, { unique: true }),
      this.storedDocuments.createIndex({ companyId: 1, employeeId: 1 }),
      this.storedDocuments.createIndex({ companyId: 1, legacyFileId: 1 }),
      this.assetCategories.createIndex({ companyId: 1, key: 1 }),
      this.projectLocations.createIndex({ companyId: 1, projectId: 1 }),
      this.contractors.createIndex({ companyId: 1, companyName: 1 }),
      this.assets.createIndex({ companyId: 1, tag: 1 }, { unique: true }),
      this.assets.createIndex({ qrToken: 1 }, { unique: true, sparse: true }),
      this.assets.createIndex({ companyId: 1, projectId: 1, status: 1 }),
      this.assetCustodies.createIndex({ companyId: 1, assetId: 1, status: 1 }),
      this.assetStatusHistory.createIndex({ companyId: 1, assetId: 1, changedAtUtc: -1 }),
      this.assetServices.createIndex({ companyId: 1, assetId: 1, serviceDate: -1 }),
      this.assetDocuments.createIndex({ companyId: 1, assetId: 1 }),
      this.assetAuditCycles.createIndex({ companyId: 1, status: 1 }),
      this.assetAuditEntries.createIndex({ companyId: 1, cycleId: 1, assetId: 1 }),
      this.assetActivities.createIndex({ companyId: 1, assetId: 1, createdAtUtc: -1 }),
      this.assetRequests.createIndex({ companyId: 1, requesterUserId: 1 }),
      this.tableColumnPreferences.createIndex({ companyId: 1, userId: 1, tableKey: 1 }, { unique: true }),
      this.attendanceAppeals.createIndex({ companyId: 1, employeeId: 1, workDateLocal: 1 }),
      this.attendanceAppeals.createIndex({ companyId: 1, status: 1, createdAtUtc: -1 }),
      this.locationPings.createIndex({ companyId: 1, employeeId: 1, recordedAtUtc: -1 }),
      this.locationPings.createIndex({ companyId: 1, recordedAtUtc: -1 }),
    ]);
  }

  async ping(): Promise<boolean> {
    try {
      await this.db.command({ ping: 1 });
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async countUsers(): Promise<number> {
    return this.users.countDocuments({});
  }

  async getUserById(userId: string): Promise<User | null> {
    const doc = await this.users.findOne({ _id: assertString(userId, 'userId') });
    return doc ? toUser(doc) : null;
  }

  async findUserByEmail(email: string): Promise<User | null> {
    const doc = await this.users.findOne({ email: assertString(email, 'email').toLowerCase() });
    return doc ? toUser(doc) : null;
  }

  async findUserByEmployeeCode(employeeCode: string): Promise<User | null> {
    const clean = employeeCode.trim().toUpperCase();
    if (!clean) return null;
    const doc = await this.users.findOne({ employeeCode: clean });
    return doc ? toUser(doc) : null;
  }

  async findUserByCompanyIdentifier(companyId: string, identifier: string): Promise<User | null> {
    const cid = assertCompanyId(companyId);
    const cleanLower = identifier.trim().toLowerCase();
    const cleanUpper = identifier.trim().toUpperCase();
    if (!cleanLower) return null;
    const doc = await this.users.findOne({
      companyId: cid,
      $or: [{ email: cleanLower }, { employeeCode: cleanUpper }],
    });
    return doc ? toUser(doc) : null;
  }

  async createUser(user: User): Promise<void> {
    await this.users.insertOne({
      _id: user.id,
      companyId: assertCompanyId(user.companyId),
      email: user.email.trim().toLowerCase(),
      ...(user.employeeCode ? { employeeCode: user.employeeCode.trim().toUpperCase() } : {}),
      fullName: user.fullName,
      passwordHash: user.passwordHash,
      role: user.role,
      ...(Array.isArray(user.assignedProjectIds) ? { assignedProjectIds: user.assignedProjectIds } : {}),
      active: user.active,
      mustChangePassword: Boolean(user.mustChangePassword),
      themePreference: user.themePreference ?? 'system',
      createdAtUtc: new Date(user.createdAtUtc),
    });
  }

  async updateUserPassword(userId: string, passwordHash: string, mustChangePassword: boolean): Promise<void> {
    await this.users.updateOne(
      { _id: assertString(userId, 'userId') },
      { $set: { passwordHash, mustChangePassword } },
    );
  }

  async updateUserThemePreference(userId: string, theme: ThemePreference): Promise<void> {
    await this.users.updateOne(
      { _id: assertString(userId, 'userId') },
      { $set: { themePreference: theme } },
    );
  }

  async updateUserLanguagePreference(userId: string, lang: 'en' | 'ar'): Promise<void> {
    await this.users.updateOne(
      { _id: assertString(userId, 'userId') },
      { $set: { languagePreference: lang } },
    );
  }

  async saveRefreshToken(token: RefreshTokenRecord): Promise<void> {
    await this.refreshTokens.insertOne({
      _id: token.id,
      familyId: token.familyId,
      userId: token.userId,
      companyId: assertCompanyId(token.companyId),
      tokenHash: token.tokenHash,
      expiresAtUtc: new Date(token.expiresAtMs),
      revokedAtUtc: token.revokedAtUtc ? new Date(token.revokedAtUtc) : null,
      createdAtUtc: new Date(),
    });
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    const doc = await this.refreshTokens.findOne({ tokenHash: assertString(tokenHash, 'tokenHash') });
    if (!doc) return null;
    const expiresRaw = doc.expiresAtUtc ?? doc.expiresAtMs;
    const expiresAtMs =
      expiresRaw instanceof Date ? expiresRaw.getTime() : typeof expiresRaw === 'number' ? expiresRaw : new Date(String(expiresRaw)).getTime();
    return {
      id: String(doc._id),
      familyId: String(doc.familyId),
      userId: String(doc.userId),
      companyId: String(doc.companyId),
      tokenHash: String(doc.tokenHash),
      expiresAtMs,
      revokedAtUtc: toOptionalIso(doc.revokedAtUtc),
    };
  }

  async revokeRefreshTokenById(id: string): Promise<void> {
    await this.refreshTokens.updateOne(
      { _id: assertString(id, 'id'), revokedAtUtc: null },
      { $set: { revokedAtUtc: new Date() } },
    );
  }

  async revokeRefreshFamily(familyId: string): Promise<void> {
    await this.refreshTokens.updateMany(
      { familyId: assertString(familyId, 'familyId'), revokedAtUtc: null },
      { $set: { revokedAtUtc: new Date() } },
    );
  }

  async listCompanies(): Promise<Company[]> {
    const docs = await this.companies.find({}).sort({ createdAtUtc: 1 }).toArray();
    return docs.map(toCompany);
  }

  async getCompanyById(companyId: string): Promise<Company | null> {
    const doc = await this.companies.findOne({ _id: assertCompanyId(companyId) });
    return doc ? toCompany(doc) : null;
  }

  async findCompanyBySlug(slug: string): Promise<Company | null> {
    const doc = await this.companies.findOne({ slug: assertString(slug, 'slug').toLowerCase() });
    return doc ? toCompany(doc) : null;
  }

  async findCompanyByCode(code: string): Promise<Company | null> {
    const clean = normalizeCompanyCode(code);
    if (!clean) return null;
    const doc = await this.companies.findOne({ code: clean });
    return doc ? toCompany(doc) : null;
  }

  async createCompany(company: Company): Promise<void> {
    await this.companies.insertOne(companyToDoc(company));
  }

  async updateCompany(company: Company): Promise<void> {
    await this.companies.replaceOne({ _id: company.id }, companyToDoc(company));
  }

  async listWorkSites(companyId: string): Promise<WorkSite[]> {
    const cid = assertCompanyId(companyId);
    const docs = await this.worksites.find({ companyId: cid }).sort({ createdAtUtc: 1 }).toArray();
    return docs.map(toWorkSite);
  }

  async getWorkSiteById(companyId: string, workSiteId: string): Promise<WorkSite | null> {
    const cid = assertCompanyId(companyId);
    const doc = await this.worksites.findOne({ _id: assertString(workSiteId, 'workSiteId'), companyId: cid });
    return doc ? toWorkSite(doc) : null;
  }

  async createWorkSite(site: WorkSite): Promise<void> {
    const cid = assertCompanyId(site.companyId);
    await this.worksites.insertOne(workSiteToDoc(cid, site));
  }

  async updateWorkSite(site: WorkSite): Promise<void> {
    const cid = assertCompanyId(site.companyId);
    await this.worksites.replaceOne({ _id: site.id, companyId: cid }, workSiteToDoc(cid, site));
  }

  async deleteWorkSite(companyId: string, workSiteId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const res = await this.worksites.deleteOne({ _id: assertString(workSiteId, 'workSiteId'), companyId: cid });
    return res.deletedCount > 0;
  }

  async listEmployees(companyId: string, query: string, searchHash: string): Promise<EmployeeRecord[]> {
    const cid = assertCompanyId(companyId);
    const filter: Record<string, unknown> = { companyId: cid };
    const cleanQ = typeof query === 'string' ? query.trim() : '';
    if (cleanQ) {
      const regex = new RegExp(escapeRegex(cleanQ), 'i');
      filter.$or = [
        { nationalIdHash: searchHash },
        { mobileHash: searchHash },
        { fullName: regex },
        { department: regex },
        { email: regex },
      ];
    }
    const docs = await this.employees.find(filter).sort({ createdAtUtc: 1 }).toArray();
    return docs.map(toEmployee);
  }

  async hasDuplicateEmployee(companyId: string, nationalIdHash: string, email: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const existing = await this.employees.findOne({
      companyId: cid,
      $or: [{ nationalIdHash }, { email: email.trim().toLowerCase() }],
    });
    return existing !== null;
  }

  async createEmployee(emp: EmployeeRecord): Promise<void> {
    const cid = assertCompanyId(emp.companyId);
    await this.employees.insertOne({
      _id: emp.id,
      companyId: cid,
      userId: emp.userId,
      ...(emp.employeeCode ? { employeeCode: emp.employeeCode.trim().toUpperCase() } : {}),
      fullName: emp.fullName,
      ...(emp.fullNameAr ? { fullNameAr: emp.fullNameAr } : {}),
      email: emp.email.trim().toLowerCase(),
      role: emp.role,
      ...(Array.isArray(emp.assignedProjectIds) ? { assignedProjectIds: emp.assignedProjectIds } : {}),
      department: emp.department,
      ...(emp.jobTitle ? { jobTitle: emp.jobTitle } : {}),
      ...(emp.photoFileId ? { photoFileId: emp.photoFileId } : {}),
      ...(emp.originalPhotoFileId ? { originalPhotoFileId: emp.originalPhotoFileId } : {}),
      ...(emp.processedPhotoFileId ? { processedPhotoFileId: emp.processedPhotoFileId } : {}),
      ...(emp.pendingPhotoFileId ? { pendingPhotoFileId: emp.pendingPhotoFileId } : {}),
      ...(emp.photoStatus ? { photoStatus: emp.photoStatus } : {}),
      ...(emp.photoReviewComment ? { photoReviewComment: emp.photoReviewComment } : {}),
      ...(emp.photoConsentAcceptedAtUtc ? { photoConsentAcceptedAtUtc: emp.photoConsentAcceptedAtUtc } : {}),
      ...(emp.photoUpdatedAtUtc ? { photoUpdatedAtUtc: emp.photoUpdatedAtUtc } : {}),
      ...(typeof emp.photoChinCropRatio === 'number' ? { photoChinCropRatio: emp.photoChinCropRatio } : {}),
      ...(emp.photoProcessorName ? { photoProcessorName: emp.photoProcessorName } : {}),
      ...(emp.designation ? { designation: emp.designation } : {}),
      ...(emp.dob ? { dob: emp.dob } : {}),
      ...(emp.nationality ? { nationality: emp.nationality } : {}),
      ...(emp.gender ? { gender: emp.gender } : {}),
      ...(emp.address ? { address: emp.address } : {}),
      ...(emp.secondaryPhone ? { secondaryPhone: emp.secondaryPhone } : {}),
      ...(emp.emergencyContactName ? { emergencyContactName: emp.emergencyContactName } : {}),
      ...(emp.emergencyContactPhone ? { emergencyContactPhone: emp.emergencyContactPhone } : {}),
      ...(emp.emergencyContactRelation ? { emergencyContactRelation: emp.emergencyContactRelation } : {}),
      ...(emp.profileSubmissionStatus ? { profileSubmissionStatus: emp.profileSubmissionStatus } : {}),
      ...(emp.profileReviewComment ? { profileReviewComment: emp.profileReviewComment } : {}),
      ...(emp.profileUpdatedAtUtc ? { profileUpdatedAtUtc: emp.profileUpdatedAtUtc } : {}),
      workSiteId: emp.workSiteId,
      ...(emp.managerId ? { managerId: emp.managerId } : {}),
      ...(emp.joiningDate ? { joiningDate: emp.joiningDate } : {}),
      ...(emp.shiftId ? { shiftId: emp.shiftId } : {}),
      ...(emp.geofenceZoneId ? { geofenceZoneId: emp.geofenceZoneId } : {}),
      ...(emp.employeeType ? { employeeType: emp.employeeType } : {}),
      ...(emp.contractorId ? { contractorId: emp.contractorId } : {}),
      nationalIdEncrypted: emp.nationalIdEncrypted,
      nationalIdHash: emp.nationalIdHash,
      nationalIdMasked: emp.nationalIdMasked,
      mobileEncrypted: emp.mobileEncrypted,
      mobileHash: emp.mobileHash,
      mobileMasked: emp.mobileMasked,
      consentRecordedAtUtc: new Date(emp.consentRecordedAtUtc),
      consentVersion: emp.consentVersion,
      retentionUntilUtc: new Date(emp.retentionUntilUtc),
      active: emp.active,
      createdAtUtc: new Date(emp.createdAtUtc),
    });
  }

  async updateEmployeeProfile(
    companyId: string,
    employeeId: string,
    patch: Parameters<DataStore['updateEmployeeProfile']>[2],
  ): Promise<EmployeeRecord | null> {
    const cid = assertCompanyId(companyId);
    const id = assertString(employeeId, 'employeeId');
    const updates: Record<string, unknown> = {};
    if (patch.fullName !== undefined) updates.fullName = patch.fullName;
    if (patch.fullNameAr !== undefined) updates.fullNameAr = patch.fullNameAr;
    if (patch.jobTitle !== undefined) updates.jobTitle = patch.jobTitle;
    if (patch.designation !== undefined) updates.designation = patch.designation;
    if (patch.dob !== undefined) updates.dob = patch.dob;
    if (patch.nationality !== undefined) updates.nationality = patch.nationality;
    if (patch.gender !== undefined) updates.gender = patch.gender;
    if (patch.address !== undefined) updates.address = patch.address;
    if (patch.secondaryPhone !== undefined) updates.secondaryPhone = patch.secondaryPhone;
    if (patch.emergencyContactName !== undefined) updates.emergencyContactName = patch.emergencyContactName;
    if (patch.emergencyContactPhone !== undefined) updates.emergencyContactPhone = patch.emergencyContactPhone;
    if (patch.emergencyContactRelation !== undefined) updates.emergencyContactRelation = patch.emergencyContactRelation;
    if (patch.profileSubmissionStatus !== undefined) updates.profileSubmissionStatus = patch.profileSubmissionStatus;
    if (patch.profileReviewComment !== undefined) updates.profileReviewComment = patch.profileReviewComment;
    if (patch.profileUpdatedAtUtc !== undefined) updates.profileUpdatedAtUtc = patch.profileUpdatedAtUtc;
    if (patch.employeeCode !== undefined) updates.employeeCode = patch.employeeCode;
    if (patch.active !== undefined) updates.active = patch.active;
    if (patch.photoFileId !== undefined) updates.photoFileId = patch.photoFileId;
    if (patch.originalPhotoFileId !== undefined) updates.originalPhotoFileId = patch.originalPhotoFileId;
    if (patch.processedPhotoFileId !== undefined) updates.processedPhotoFileId = patch.processedPhotoFileId;
    if (patch.pendingPhotoFileId !== undefined) updates.pendingPhotoFileId = patch.pendingPhotoFileId;
    if (patch.photoStatus !== undefined) updates.photoStatus = patch.photoStatus;
    if (patch.photoReviewComment !== undefined) updates.photoReviewComment = patch.photoReviewComment;
    if (patch.photoConsentAcceptedAtUtc !== undefined) updates.photoConsentAcceptedAtUtc = patch.photoConsentAcceptedAtUtc;
    if (patch.photoUpdatedAtUtc !== undefined) updates.photoUpdatedAtUtc = patch.photoUpdatedAtUtc;
    if (patch.photoChinCropRatio !== undefined) updates.photoChinCropRatio = patch.photoChinCropRatio;
    if (patch.photoProcessorName !== undefined) updates.photoProcessorName = patch.photoProcessorName;
    if (patch.department !== undefined) updates.department = patch.department;
    if (patch.workSiteId !== undefined) updates.workSiteId = patch.workSiteId;
    if (patch.role !== undefined) updates.role = patch.role;
    if (patch.assignedProjectIds !== undefined) updates.assignedProjectIds = patch.assignedProjectIds;
    if (patch.employeeType !== undefined) updates.employeeType = patch.employeeType;
    if (patch.contractorId !== undefined) updates.contractorId = patch.contractorId;
    if (Object.keys(updates).length > 0) {
      await this.employees.updateOne({ _id: id, companyId: cid }, { $set: updates });
    }
    const doc = await this.employees.findOne({ _id: id, companyId: cid });
    if (!doc) return null;
    const userUpdates: Record<string, unknown> = {};
    if (patch.fullName) userUpdates.fullName = patch.fullName;
    if (patch.role) userUpdates.role = patch.role;
    if (patch.assignedProjectIds !== undefined) userUpdates.assignedProjectIds = patch.assignedProjectIds;
    if (doc.userId && Object.keys(userUpdates).length > 0) {
      await this.users.updateOne({ _id: String(doc.userId) }, { $set: userUpdates });
    }
    return toEmployee(doc);
  }

  async listAttendance(companyId: string, employeeIdFilter?: string): Promise<AttendanceRecord[]> {
    const cid = assertCompanyId(companyId);
    const filter: Record<string, unknown> = { companyId: cid };
    if (employeeIdFilter) {
      filter.employeeId = assertString(employeeIdFilter, 'employeeId');
    }
    const docs = await this.attendance.find(filter).sort({ checkInUtc: -1 }).toArray();
    return docs.map(toAttendance);
  }

  async findOpenAttendance(companyId: string, employeeId: string): Promise<AttendanceRecord | null> {
    const cid = assertCompanyId(companyId);
    const doc = await this.attendance.findOne({
      companyId: cid,
      employeeId: assertString(employeeId, 'employeeId'),
      checkOutUtc: null,
    });
    return doc ? toAttendance(doc) : null;
  }

  async getAttendanceById(companyId: string, recordId: string): Promise<AttendanceRecord | null> {
    const cid = assertCompanyId(companyId);
    const doc = await this.attendance.findOne({ _id: assertString(recordId, 'recordId'), companyId: cid });
    return doc ? toAttendance(doc) : null;
  }

  async createAttendance(rec: AttendanceRecord): Promise<void> {
    const cid = assertCompanyId(rec.companyId);
    await this.attendance.insertOne(attendanceToDoc(cid, rec));
  }

  async updateAttendance(rec: AttendanceRecord): Promise<void> {
    const cid = assertCompanyId(rec.companyId);
    await this.attendance.replaceOne({ _id: rec.id, companyId: cid }, attendanceToDoc(cid, rec));
  }

  async appendAudit(entry: Omit<AuditEntry, 'id' | 'occurredAtUtc'>): Promise<void> {
    const cid = assertCompanyId(entry.companyId);
    await this.auditLogs.insertOne({
      _id: uuidv7(),
      companyId: cid,
      actorUserId: entry.actorUserId,
      actorRole: entry.actorRole,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      summary: entry.summary,
      before: redactAuditSnapshot(entry.before),
      after: redactAuditSnapshot(entry.after),
      reason: entry.reason ?? '',
      occurredAtUtc: new Date(),
    });
  }

  async queryAudit(params: AuditQueryParams): Promise<AuditPage> {
    const cid = assertCompanyId(params.companyId);
    const filter: Record<string, unknown> = { companyId: cid };
    if (params.action) {
      filter.action = assertString(params.action, 'action');
    }
    if (params.cursor) {
      const decodedId = decodeAuditCursor(params.cursor);
      if (decodedId) {
        filter._id = { $lt: decodedId };
      }
    }
    const docs = await this.auditLogs
      .find(filter)
      .sort({ occurredAtUtc: -1, _id: -1 })
      .limit(params.limit + 1)
      .toArray();
    const hasMore = docs.length > params.limit;
    const sliced = hasMore ? docs.slice(0, params.limit) : docs;
    const items = sliced.map(toAuditEntry);
    const nextCursor =
      hasMore && items.length > 0 ? encodeAuditCursor(items[items.length - 1].id) : undefined;
    return { items, nextCursor, hasMore };
  }

  async listHello(companyId: string): Promise<HelloGreeting[]> {
    const cid = assertCompanyId(companyId);
    const docs = await this.helloGreetings.find({ companyId: cid }).sort({ createdAtUtc: -1 }).toArray();
    return docs.map((d) => ({
      id: String(d._id),
      companyId: String(d.companyId),
      message: String(d.message),
      createdBy: String(d.createdBy),
      createdAtUtc: toIso(d.createdAtUtc),
    }));
  }

  async createHello(greeting: HelloGreeting): Promise<void> {
    const cid = assertCompanyId(greeting.companyId);
    await this.helloGreetings.insertOne({
      _id: greeting.id,
      companyId: cid,
      message: greeting.message,
      createdBy: greeting.createdBy,
      createdAtUtc: new Date(greeting.createdAtUtc),
    });
  }

  async getWizardDraft(key: string): Promise<WizardDraftPayload | null> {
    const doc = await this.wizardDrafts.findOne({ _id: assertString(key, 'draftKey') });
    if (!doc || !doc.payload || typeof doc.payload !== 'object') return null;
    return doc.payload as WizardDraftPayload;
  }

  async saveWizardDraft(key: string, payload: WizardDraftPayload): Promise<void> {
    await this.wizardDrafts.replaceOne(
      { _id: assertString(key, 'draftKey') },
      { _id: key.trim(), payload, updatedAtUtc: new Date() },
      { upsert: true },
    );
  }

  async listSchemaMigrations(): Promise<SchemaMigrationRecord[]> {
    const docs = await this.schemaMigrations.find({}).sort({ _id: 1 }).toArray();
    return docs.map((d) => ({
      id: String(d._id),
      version: String(d.version),
      name: String(d.name),
      checksum: String(d.checksum),
      status: String(d.status) as SchemaMigrationRecord['status'],
      startedAtUtc: toIso(d.startedAtUtc),
      ...(d.finishedAtUtc ? { finishedAtUtc: toIso(d.finishedAtUtc) } : {}),
      ...(typeof d.durationMs === 'number' ? { durationMs: d.durationMs } : {}),
      executedBy: String(d.executedBy || 'system'),
      log: Array.isArray(d.log) ? d.log.map(String) : [],
      ...(typeof d.cursorState === 'string' ? { cursorState: d.cursorState } : {}),
      ...(typeof d.processedCount === 'number' ? { processedCount: d.processedCount } : {}),
      ...(typeof d.totalCount === 'number' ? { totalCount: d.totalCount } : {}),
    }));
  }

  async upsertSchemaMigration(rec: SchemaMigrationRecord): Promise<void> {
    await this.schemaMigrations.replaceOne(
      { _id: rec.id },
      {
        _id: rec.id,
        version: rec.version,
        name: rec.name,
        checksum: rec.checksum,
        status: rec.status,
        startedAtUtc: rec.startedAtUtc,
        ...(rec.finishedAtUtc ? { finishedAtUtc: rec.finishedAtUtc } : {}),
        ...(typeof rec.durationMs === 'number' ? { durationMs: rec.durationMs } : {}),
        executedBy: rec.executedBy,
        log: [...rec.log],
        ...(rec.cursorState !== undefined ? { cursorState: rec.cursorState } : {}),
        ...(typeof rec.processedCount === 'number' ? { processedCount: rec.processedCount } : {}),
        ...(typeof rec.totalCount === 'number' ? { totalCount: rec.totalCount } : {}),
      },
      { upsert: true },
    );
  }

  async acquireMigrationLock(lockId: string, ownerId: string, ttlMs: number): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + Math.max(1000, ttlMs)).toISOString();
    const existing = await this.schemaLocks.findOne({ _id: lockId });
    if (existing) {
      const exp = String(existing.expiresAtUtc || '');
      if (String(existing.ownerId) !== ownerId && exp > nowIso) {
        return false;
      }
    }
    await this.schemaLocks.replaceOne(
      { _id: lockId },
      { _id: lockId, ownerId, acquiredAtUtc: nowIso, expiresAtUtc: expIso },
      { upsert: true },
    );
    return true;
  }

  async releaseMigrationLock(lockId: string, ownerId: string): Promise<void> {
    await this.schemaLocks.deleteOne({ _id: lockId, ownerId });
  }

  async getSystemSchemaState(): Promise<SystemSchemaState | null> {
    const doc = await this.schemaState.findOne({ _id: 'global' });
    if (!doc) return null;
    return {
      id: String(doc._id),
      schemaVersion: String(doc.schemaVersion),
      codeVersionAtUpdate: String(doc.codeVersionAtUpdate || doc.schemaVersion),
      lastUpdateAtUtc: toIso(doc.lastUpdateAtUtc),
      maintenanceMode: Boolean(doc.maintenanceMode),
      ...(typeof doc.maintenanceReason === 'string' ? { maintenanceReason: doc.maintenanceReason } : {}),
      ...(typeof doc.activeReleaseId === 'string' ? { activeReleaseId: doc.activeReleaseId } : {}),
    };
  }

  async saveSystemSchemaState(state: SystemSchemaState): Promise<void> {
    await this.schemaState.replaceOne(
      { _id: state.id || 'global' },
      {
        _id: state.id || 'global',
        schemaVersion: state.schemaVersion,
        codeVersionAtUpdate: state.codeVersionAtUpdate,
        lastUpdateAtUtc: state.lastUpdateAtUtc,
        maintenanceMode: Boolean(state.maintenanceMode),
        ...(state.maintenanceReason ? { maintenanceReason: state.maintenanceReason } : {}),
        ...(state.activeReleaseId ? { activeReleaseId: state.activeReleaseId } : {}),
      },
      { upsert: true },
    );
  }

  async listSystemUpdateHistory(): Promise<SystemUpdateHistoryRecord[]> {
    const docs = await this.updateHistory.find({}).sort({ startedAtUtc: -1 }).toArray();
    return docs.map((d) => ({
      id: String(d._id),
      type: String(d.type) as SystemUpdateHistoryRecord['type'],
      fromVersion: String(d.fromVersion),
      toVersion: String(d.toVersion),
      status: String(d.status) as SystemUpdateHistoryRecord['status'],
      executedBy: String(d.executedBy),
      startedAtUtc: toIso(d.startedAtUtc),
      ...(d.finishedAtUtc ? { finishedAtUtc: toIso(d.finishedAtUtc) } : {}),
      ...(typeof d.durationMs === 'number' ? { durationMs: d.durationMs } : {}),
      ...(typeof d.preUpdateBackupId === 'string' ? { preUpdateBackupId: d.preUpdateBackupId } : {}),
      ...(typeof d.dryRunAffectedCount === 'number' ? { dryRunAffectedCount: d.dryRunAffectedCount } : {}),
      logs: Array.isArray(d.logs) ? d.logs.map(String) : [],
      ...(typeof d.notes === 'string' ? { notes: d.notes } : {}),
    }));
  }

  async appendSystemUpdateHistory(rec: SystemUpdateHistoryRecord): Promise<void> {
    await this.updateHistory.replaceOne(
      { _id: rec.id },
      {
        _id: rec.id,
        type: rec.type,
        fromVersion: rec.fromVersion,
        toVersion: rec.toVersion,
        status: rec.status,
        executedBy: rec.executedBy,
        startedAtUtc: rec.startedAtUtc,
        ...(rec.finishedAtUtc ? { finishedAtUtc: rec.finishedAtUtc } : {}),
        ...(typeof rec.durationMs === 'number' ? { durationMs: rec.durationMs } : {}),
        ...(rec.preUpdateBackupId ? { preUpdateBackupId: rec.preUpdateBackupId } : {}),
        ...(typeof rec.dryRunAffectedCount === 'number' ? { dryRunAffectedCount: rec.dryRunAffectedCount } : {}),
        logs: [...rec.logs],
        ...(rec.notes ? { notes: rec.notes } : {}),
      },
      { upsert: true },
    );
  }

  async countCollections(): Promise<Record<string, number>> {
    const [
      companies,
      users,
      refresh_tokens,
      worksites,
      employees,
      attendance,
      audit_logs,
      hello_greetings,
      schema_migrations,
      update_history,
      document_vault_configs,
      stored_documents,
      asset_configs,
      asset_categories,
      project_locations,
      contractors,
      assets,
      asset_custodies,
      asset_status_history,
      asset_services,
      asset_documents,
      asset_audit_cycles,
      asset_audit_entries,
      asset_activities,
      asset_requests,
      table_column_preferences,
      attendance_appeals,
      location_pings,
    ] = await Promise.all([
      this.companies.countDocuments({}),
      this.users.countDocuments({}),
      this.refreshTokens.countDocuments({}),
      this.worksites.countDocuments({}),
      this.employees.countDocuments({}),
      this.attendance.countDocuments({}),
      this.auditLogs.countDocuments({}),
      this.helloGreetings.countDocuments({}),
      this.schemaMigrations.countDocuments({}),
      this.updateHistory.countDocuments({}),
      this.documentVaultConfigs.countDocuments({}),
      this.storedDocuments.countDocuments({}),
      this.assetConfigs.countDocuments({}),
      this.assetCategories.countDocuments({}),
      this.projectLocations.countDocuments({}),
      this.contractors.countDocuments({}),
      this.assets.countDocuments({}),
      this.assetCustodies.countDocuments({}),
      this.assetStatusHistory.countDocuments({}),
      this.assetServices.countDocuments({}),
      this.assetDocuments.countDocuments({}),
      this.assetAuditCycles.countDocuments({}),
      this.assetAuditEntries.countDocuments({}),
      this.assetActivities.countDocuments({}),
      this.assetRequests.countDocuments({}),
      this.tableColumnPreferences.countDocuments({}),
      this.attendanceAppeals.countDocuments({}),
      this.locationPings.countDocuments({}),
    ]);
    return {
      companies,
      users,
      refresh_tokens,
      worksites,
      employees,
      attendance,
      audit_logs,
      hello_greetings,
      schema_migrations,
      update_history,
      document_vault_configs,
      stored_documents,
      asset_configs,
      asset_categories,
      project_locations,
      contractors,
      assets,
      asset_custodies,
      asset_status_history,
      asset_services,
      asset_documents,
      asset_audit_cycles,
      asset_audit_entries,
      asset_activities,
      asset_requests,
      table_column_preferences,
      attendance_appeals,
      location_pings,
    };
  }

  async exportAllCollections(companyIdFilter?: string): Promise<ExportedCollectionMap> {
    const mapDocs = (docs: Array<Record<string, unknown>>) =>
      docs.map((d) => {
        const copy: Record<string, unknown> = { ...d };
        if (copy._id !== undefined && copy.id === undefined) {
          copy.id = String(copy._id);
        }
        return copy;
      });
    const compFilter = companyIdFilter ? { _id: companyIdFilter } : {};
    const cidFilter = companyIdFilter ? { companyId: companyIdFilter } : {};
    return {
      companies: (await this.listCompanies()).filter((c) => !companyIdFilter || c.id === companyIdFilter).map((c) => ({ ...c })),
      users: mapDocs(await this.users.find(cidFilter).toArray()),
      worksites: (await this.worksites.find(cidFilter).toArray()).map(toWorkSite).map((w) => ({ ...w })),
      employees: (await this.employees.find(cidFilter).toArray()).map(toEmployee).map((e) => ({ ...e })),
      attendance: (await this.attendance.find(cidFilter).toArray()).map(toAttendance).map((a) => ({ ...a })),
      audit_logs: (await this.auditLogs.find(cidFilter).toArray()).map(toAuditEntry).map((a) => ({ ...a })),
      hello_greetings: mapDocs(await this.helloGreetings.find(cidFilter).toArray()),
      schema_migrations: companyIdFilter ? [] : (await this.listSchemaMigrations()).map((m) => ({ ...m })),
      schema_state: companyIdFilter
        ? []
        : await (async () => {
            const st = await this.getSystemSchemaState();
            return st ? [{ ...st }] : [];
          })(),
      update_history: companyIdFilter ? [] : (await this.listSystemUpdateHistory()).map((h) => ({ ...h })),
      document_vault_configs: mapDocs(await this.documentVaultConfigs.find(cidFilter).toArray()),
      stored_documents: mapDocs(await this.storedDocuments.find(cidFilter).toArray()),
      asset_configs: mapDocs(await this.assetConfigs.find(cidFilter).toArray()),
      asset_categories: mapDocs(await this.assetCategories.find(cidFilter).toArray()),
      project_locations: mapDocs(await this.projectLocations.find(cidFilter).toArray()),
      contractors: mapDocs(await this.contractors.find(cidFilter).toArray()),
      assets: mapDocs(await this.assets.find(cidFilter).toArray()),
      asset_custodies: mapDocs(await this.assetCustodies.find(cidFilter).toArray()),
      asset_status_history: mapDocs(await this.assetStatusHistory.find(cidFilter).toArray()),
      asset_services: mapDocs(await this.assetServices.find(cidFilter).toArray()),
      asset_documents: mapDocs(await this.assetDocuments.find(cidFilter).toArray()),
      asset_audit_cycles: mapDocs(await this.assetAuditCycles.find(cidFilter).toArray()),
      asset_audit_entries: mapDocs(await this.assetAuditEntries.find(cidFilter).toArray()),
      asset_activities: mapDocs(await this.assetActivities.find(cidFilter).toArray()),
      asset_requests: mapDocs(await this.assetRequests.find(cidFilter).toArray()),
      table_column_preferences: mapDocs(await this.tableColumnPreferences.find(cidFilter).toArray()),
      attendance_appeals: mapDocs(await this.attendanceAppeals.find(cidFilter).toArray()),
      location_pings: mapDocs(await this.locationPings.find(cidFilter).toArray()),
      ...(Object.keys(compFilter).length ? {} : {}),
    };
  }

  async clearCollections(opts?: { companyIdFilter?: string }): Promise<void> {
    const cid = opts?.companyIdFilter;
    if (!cid) {
      await Promise.all([
        this.companies.deleteMany({}),
        this.users.deleteMany({}),
        this.refreshTokens.deleteMany({}),
        this.worksites.deleteMany({}),
        this.employees.deleteMany({}),
        this.attendance.deleteMany({}),
        this.auditLogs.deleteMany({}),
        this.helloGreetings.deleteMany({}),
        this.documentVaultConfigs.deleteMany({}),
        this.storedDocuments.deleteMany({}),
        this.assetConfigs.deleteMany({}),
        this.assetCategories.deleteMany({}),
        this.projectLocations.deleteMany({}),
        this.contractors.deleteMany({}),
        this.assets.deleteMany({}),
        this.assetCustodies.deleteMany({}),
        this.assetStatusHistory.deleteMany({}),
        this.assetServices.deleteMany({}),
        this.assetDocuments.deleteMany({}),
        this.assetAuditCycles.deleteMany({}),
        this.assetAuditEntries.deleteMany({}),
        this.assetActivities.deleteMany({}),
        this.assetRequests.deleteMany({}),
        this.tableColumnPreferences.deleteMany({}),
        this.attendanceAppeals.deleteMany({}),
        this.locationPings.deleteMany({}),
      ]);
      this.companyRoles.clear();
      this.companyPermissionMatrices.clear();
      this.companyShifts.clear();
      this.shiftRoster.clear();
      return;
    }
    await Promise.all([
      this.companies.deleteMany({ _id: cid }),
      this.users.deleteMany({ companyId: cid }),
      this.refreshTokens.deleteMany({ companyId: cid }),
      this.worksites.deleteMany({ companyId: cid }),
      this.employees.deleteMany({ companyId: cid }),
      this.attendance.deleteMany({ companyId: cid }),
      this.auditLogs.deleteMany({ companyId: cid }),
      this.helloGreetings.deleteMany({ companyId: cid }),
      this.documentVaultConfigs.deleteMany({ companyId: cid }),
      this.storedDocuments.deleteMany({ companyId: cid }),
      this.assetConfigs.deleteMany({ companyId: cid }),
      this.assetCategories.deleteMany({ companyId: cid }),
      this.projectLocations.deleteMany({ companyId: cid }),
      this.contractors.deleteMany({ companyId: cid }),
      this.assets.deleteMany({ companyId: cid }),
      this.assetCustodies.deleteMany({ companyId: cid }),
      this.assetStatusHistory.deleteMany({ companyId: cid }),
      this.assetServices.deleteMany({ companyId: cid }),
      this.assetDocuments.deleteMany({ companyId: cid }),
      this.assetAuditCycles.deleteMany({ companyId: cid }),
      this.assetAuditEntries.deleteMany({ companyId: cid }),
      this.assetActivities.deleteMany({ companyId: cid }),
      this.assetRequests.deleteMany({ companyId: cid }),
      this.tableColumnPreferences.deleteMany({ companyId: cid }),
      this.attendanceAppeals.deleteMany({ companyId: cid }),
      this.locationPings.deleteMany({ companyId: cid }),
    ]);
    this.companyRoles.delete(cid);
    this.companyPermissionMatrices.delete(cid);
    this.companyShifts.delete(cid);
    this.shiftRoster.delete(cid);
  }

  async listCompanyRoles(companyId: string): Promise<CompanyRole[]> {
    const cid = assertCompanyId(companyId);
    let list = this.companyRoles.get(cid);
    if (!list) {
      list = createSeedRolesForCompany(cid);
      this.companyRoles.set(cid, list);
    }
    return list;
  }
  async getCompanyRoleById(companyId: string, roleId: string): Promise<CompanyRole | null> {
    const roles = await this.listCompanyRoles(companyId);
    return roles.find((r) => r.id === roleId) || null;
  }
  async createCompanyRole(role: CompanyRole): Promise<void> {
    const roles = await this.listCompanyRoles(role.companyId);
    roles.push(role);
  }
  async updateCompanyRole(role: CompanyRole): Promise<void> {
    const roles = await this.listCompanyRoles(role.companyId);
    const idx = roles.findIndex((r) => r.id === role.id);
    if (idx >= 0) roles[idx] = role;
    else roles.push(role);
  }
  async deleteCompanyRole(companyId: string, roleId: string): Promise<boolean> {
    const roles = await this.listCompanyRoles(companyId);
    const idx = roles.findIndex((r) => r.id === roleId);
    if (idx >= 0) {
      roles.splice(idx, 1);
      return true;
    }
    return false;
  }
  async getCompanyPermissionMatrix(companyId: string): Promise<CompanyPermissionMatrix | null> {
    const cid = assertCompanyId(companyId);
    return this.companyPermissionMatrices.get(cid) || null;
  }
  async saveCompanyPermissionMatrix(matrix: CompanyPermissionMatrix): Promise<void> {
    this.companyPermissionMatrices.set(assertCompanyId(matrix.companyId), matrix);
  }

  async listCompanyShifts(companyId: string): Promise<CompanyShift[]> {
    const cid = assertCompanyId(companyId);
    let list = this.companyShifts.get(cid);
    if (!list) {
      list = [
        {
          id: `shift-${cid}-default`,
          companyId: cid,
          code: 'DAY',
          nameEn: 'General Day Shift',
          nameAr: 'وردية العمل النهارية العامة',
          type: 'day',
          startLocal: '08:30',
          endLocal: '17:00',
          crossMidnight: false,
          graceMinutes: 10,
          overtimeAllowed: true,
          effectiveFrom: '2025-01-01',
          active: true,
          createdAtUtc: new Date().toISOString(),
        },
      ];
      this.companyShifts.set(cid, list);
    }
    return list;
  }
  async getCompanyShiftById(companyId: string, shiftId: string): Promise<CompanyShift | null> {
    const shifts = await this.listCompanyShifts(companyId);
    return shifts.find((s) => s.id === shiftId) || null;
  }
  async createCompanyShift(shift: CompanyShift): Promise<void> {
    const shifts = await this.listCompanyShifts(shift.companyId);
    shifts.push(shift);
  }
  async updateCompanyShift(shift: CompanyShift): Promise<void> {
    const shifts = await this.listCompanyShifts(shift.companyId);
    const idx = shifts.findIndex((s) => s.id === shift.id);
    if (idx >= 0) shifts[idx] = shift;
    else shifts.push(shift);
  }
  async deleteCompanyShift(companyId: string, shiftId: string): Promise<boolean> {
    const shifts = await this.listCompanyShifts(companyId);
    const idx = shifts.findIndex((s) => s.id === shiftId);
    if (idx >= 0) {
      shifts.splice(idx, 1);
      return true;
    }
    return false;
  }

  async listShiftRoster(companyId: string, monthStr?: string): Promise<ShiftRosterAssignment[]> {
    const cid = assertCompanyId(companyId);
    let list = this.shiftRoster.get(cid);
    if (!list) {
      list = [];
      this.shiftRoster.set(cid, list);
    }
    if (monthStr) {
      return list.filter((r) => r.workDateLocal.startsWith(monthStr));
    }
    return list;
  }
  async upsertShiftRoster(assignment: ShiftRosterAssignment): Promise<void> {
    const list = await this.listShiftRoster(assignment.companyId);
    const idx = list.findIndex((r) => r.employeeId === assignment.employeeId && r.workDateLocal === assignment.workDateLocal);
    if (idx >= 0) {
      list[idx] = assignment;
    } else {
      list.push(assignment);
    }
  }

  async listDocumentVaultConfigs(companyId: string): Promise<DocumentVaultConfigRecord[]> {
    const cid = assertCompanyId(companyId);
    const docs = await this.documentVaultConfigs.find({ companyId: cid }).toArray();
    return docs.map((d) => ({ ...d, id: String(d.id || d._id) } as unknown as DocumentVaultConfigRecord));
  }

  async getDocumentVaultConfig(companyId: string, provider: VaultProvider): Promise<DocumentVaultConfigRecord | null> {
    const cid = assertCompanyId(companyId);
    const doc = await this.documentVaultConfigs.findOne({ companyId: cid, provider });
    return doc ? ({ ...doc, id: String(doc.id || doc._id) } as unknown as DocumentVaultConfigRecord) : null;
  }

  async upsertDocumentVaultConfig(record: DocumentVaultConfigRecord): Promise<void> {
    const cid = assertCompanyId(record.companyId);
    await this.documentVaultConfigs.replaceOne(
      { companyId: cid, provider: record.provider },
      { ...record, _id: record.id },
      { upsert: true },
    );
  }

  async deleteDocumentVaultConfig(companyId: string, provider: VaultProvider): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const res = await this.documentVaultConfigs.deleteOne({ companyId: cid, provider });
    return res.deletedCount > 0;
  }

  async listStoredDocuments(
    companyId: string,
    filter?: { employeeId?: string; docType?: string },
  ): Promise<StoredDocumentRecord[]> {
    const cid = assertCompanyId(companyId);
    const q: Record<string, unknown> = { companyId: cid };
    if (filter?.employeeId) q.employeeId = filter.employeeId;
    if (filter?.docType) q.docType = filter.docType;
    const docs = await this.storedDocuments.find(q).toArray();
    return docs.map((d) => ({ ...d, id: String(d.id || d._id) } as unknown as StoredDocumentRecord));
  }

  async getStoredDocumentById(companyId: string, docId: string): Promise<StoredDocumentRecord | null> {
    const cid = assertCompanyId(companyId);
    const doc = await this.storedDocuments.findOne({ companyId: cid, _id: docId });
    return doc ? ({ ...doc, id: String(doc.id || doc._id) } as unknown as StoredDocumentRecord) : null;
  }

  async getStoredDocumentByLegacyFileId(companyId: string, legacyFileId: string): Promise<StoredDocumentRecord | null> {
    const cid = assertCompanyId(companyId);
    const doc = await this.storedDocuments.findOne({
      companyId: cid,
      $or: [{ legacyFileId }, { _id: legacyFileId }],
    });
    return doc ? ({ ...doc, id: String(doc.id || doc._id) } as unknown as StoredDocumentRecord) : null;
  }

  async createStoredDocument(doc: StoredDocumentRecord): Promise<void> {
    const cid = assertCompanyId(doc.companyId);
    await this.storedDocuments.replaceOne({ _id: doc.id, companyId: cid }, { ...doc, _id: doc.id }, { upsert: true });
  }

  async updateStoredDocument(doc: StoredDocumentRecord): Promise<void> {
    const cid = assertCompanyId(doc.companyId);
    await this.storedDocuments.replaceOne({ _id: doc.id, companyId: cid }, { ...doc, _id: doc.id }, { upsert: true });
  }

  async importCollectionRecords(
    collectionName: string,
    records: Record<string, unknown>[],
    opts?: { mode?: 'replace' | 'merge'; companyIdFilter?: string },
  ): Promise<number> {
    const cid = opts?.companyIdFilter;
    const filtered = cid
      ? records.filter((r) => (collectionName === 'companies' ? r.id === cid || r._id === cid : r.companyId === cid))
      : records;
    const targetMap: Record<string, Collection<StringIdDoc & Record<string, unknown>> | undefined> = {
      companies: this.companies,
      users: this.users,
      worksites: this.worksites,
      employees: this.employees,
      attendance: this.attendance,
      audit_logs: this.auditLogs,
      hello_greetings: this.helloGreetings,
      schema_migrations: this.schemaMigrations,
      schema_state: this.schemaState,
      update_history: this.updateHistory,
      document_vault_configs: this.documentVaultConfigs,
      stored_documents: this.storedDocuments,
      asset_configs: this.assetConfigs,
      asset_categories: this.assetCategories,
      project_locations: this.projectLocations,
      contractors: this.contractors,
      assets: this.assets,
      asset_custodies: this.assetCustodies,
      asset_status_history: this.assetStatusHistory,
      asset_services: this.assetServices,
      asset_documents: this.assetDocuments,
      asset_audit_cycles: this.assetAuditCycles,
      asset_audit_entries: this.assetAuditEntries,
      asset_activities: this.assetActivities,
      asset_requests: this.assetRequests,
      table_column_preferences: this.tableColumnPreferences,
      attendance_appeals: this.attendanceAppeals,
      location_pings: this.locationPings,
    };
    const col = targetMap[collectionName];
    if (!col) return 0;
    if (opts?.mode === 'replace') {
      if (cid) {
        await col.deleteMany(collectionName === 'companies' ? { _id: cid } : { companyId: cid });
      } else {
        await col.deleteMany({});
      }
    }
    let count = 0;
    for (const r of filtered) {
      if (collectionName === 'companies') {
        const comp = r as unknown as Company;
        await col.replaceOne({ _id: comp.id }, companyToDoc(comp), { upsert: true });
        count++;
        continue;
      }
      const id = String(
        (collectionName === 'asset_configs' ? r.companyId : '') || r.id || r._id || uuidv7(),
      );
      const doc: StringIdDoc & Record<string, unknown> = { ...r, _id: id };
      await col.replaceOne({ _id: id }, doc, { upsert: true });
      count++;
    }
    return count;
  }

  async getAssetConfig(companyId: string): Promise<AssetConfig | null> {
    const cid = assertCompanyId(companyId);
    const doc = await this.assetConfigs.findOne({ companyId: cid });
    return doc ? (stripMongoId(doc) as unknown as AssetConfig) : null;
  }

  async saveAssetConfig(config: AssetConfig): Promise<void> {
    const cid = assertCompanyId(config.companyId);
    const existing = await this.assetConfigs.findOne({ companyId: cid }, { projection: { _id: 1 } });
    const targetId = existing?._id ?? cid;
    await this.assetConfigs.replaceOne({ _id: targetId }, { ...config, _id: targetId }, { upsert: true });
  }

  async listAssetCategories(companyId: string): Promise<AssetCategory[]> {
    const cid = assertCompanyId(companyId);
    const docs = await this.assetCategories.find({ companyId: cid }).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as AssetCategory);
  }

  async upsertAssetCategory(cat: AssetCategory): Promise<void> {
    const cid = assertCompanyId(cat.companyId);
    await this.assetCategories.replaceOne({ _id: cat.id, companyId: cid }, { ...cat, _id: cat.id }, { upsert: true });
  }

  async deleteAssetCategory(companyId: string, categoryId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const res = await this.assetCategories.deleteOne({ _id: categoryId, companyId: cid });
    return res.deletedCount > 0;
  }

  async listProjectLocations(companyId: string, projectId?: string): Promise<ProjectLocation[]> {
    const cid = assertCompanyId(companyId);
    const filter: Record<string, unknown> = { companyId: cid };
    if (projectId) filter.projectId = projectId;
    const docs = await this.projectLocations.find(filter).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as ProjectLocation);
  }

  async upsertProjectLocation(loc: ProjectLocation): Promise<void> {
    const cid = assertCompanyId(loc.companyId);
    await this.projectLocations.replaceOne({ _id: loc.id, companyId: cid }, { ...loc, _id: loc.id }, { upsert: true });
  }

  async deleteProjectLocation(companyId: string, locationId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const res = await this.projectLocations.deleteOne({ _id: locationId, companyId: cid });
    return res.deletedCount > 0;
  }

  async listContractors(companyId: string): Promise<Contractor[]> {
    const cid = assertCompanyId(companyId);
    const docs = await this.contractors.find({ companyId: cid }).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as Contractor);
  }

  async upsertContractor(contractor: Contractor): Promise<void> {
    const cid = assertCompanyId(contractor.companyId);
    await this.contractors.replaceOne({ _id: contractor.id, companyId: cid }, { ...contractor, _id: contractor.id }, { upsert: true });
  }

  async deleteContractor(companyId: string, contractorId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const res = await this.contractors.deleteOne({ _id: contractorId, companyId: cid });
    return res.deletedCount > 0;
  }

  async listAssets(companyId: string): Promise<AssetRecord[]> {
    const cid = assertCompanyId(companyId);
    const docs = await this.assets.find({ companyId: cid }).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as AssetRecord);
  }

  async getAssetById(companyId: string, assetId: string): Promise<AssetRecord | null> {
    const cid = assertCompanyId(companyId);
    const doc = await this.assets.findOne({ _id: assetId, companyId: cid });
    return doc ? (stripMongoId(doc) as unknown as AssetRecord) : null;
  }

  async findAssetByQrToken(qrToken: string): Promise<AssetRecord | null> {
    const tok = String(qrToken || '').trim();
    if (!tok) return null;
    const doc = await this.assets.findOne({ qrToken: tok });
    return doc ? (stripMongoId(doc) as unknown as AssetRecord) : null;
  }

  async upsertAsset(asset: AssetRecord): Promise<void> {
    const cid = assertCompanyId(asset.companyId);
    await this.assets.replaceOne({ _id: asset.id, companyId: cid }, { ...asset, _id: asset.id }, { upsert: true });
  }

  async deleteAsset(companyId: string, assetId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const res = await this.assets.deleteOne({ _id: assetId, companyId: cid });
    return res.deletedCount > 0;
  }

  async listAssetCustodies(companyId: string, assetId?: string): Promise<AssetCustodyRecord[]> {
    const cid = assertCompanyId(companyId);
    const filter: Record<string, unknown> = { companyId: cid };
    if (assetId) filter.assetId = assetId;
    const docs = await this.assetCustodies.find(filter).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as AssetCustodyRecord);
  }

  async upsertAssetCustody(custody: AssetCustodyRecord): Promise<void> {
    const cid = assertCompanyId(custody.companyId);
    await this.assetCustodies.replaceOne({ _id: custody.id, companyId: cid }, { ...custody, _id: custody.id }, { upsert: true });
  }

  async listAssetStatusHistory(companyId: string, assetId?: string): Promise<AssetStatusHistoryRecord[]> {
    const cid = assertCompanyId(companyId);
    const filter: Record<string, unknown> = { companyId: cid };
    if (assetId) filter.assetId = assetId;
    const docs = await this.assetStatusHistory.find(filter).sort({ changedAtUtc: -1 }).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as AssetStatusHistoryRecord);
  }

  async appendAssetStatusHistory(rec: AssetStatusHistoryRecord): Promise<void> {
    const cid = assertCompanyId(rec.companyId);
    await this.assetStatusHistory.replaceOne({ _id: rec.id, companyId: cid }, { ...rec, _id: rec.id }, { upsert: true });
  }

  async listAssetServices(companyId: string, assetId?: string): Promise<AssetServiceRecord[]> {
    const cid = assertCompanyId(companyId);
    const filter: Record<string, unknown> = { companyId: cid };
    if (assetId) filter.assetId = assetId;
    const docs = await this.assetServices.find(filter).sort({ serviceDate: -1 }).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as AssetServiceRecord);
  }

  async upsertAssetService(svc: AssetServiceRecord): Promise<void> {
    const cid = assertCompanyId(svc.companyId);
    await this.assetServices.replaceOne({ _id: svc.id, companyId: cid }, { ...svc, _id: svc.id }, { upsert: true });
  }

  async deleteAssetService(companyId: string, serviceId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const res = await this.assetServices.deleteOne({ _id: serviceId, companyId: cid });
    return res.deletedCount > 0;
  }

  async listAssetDocuments(companyId: string, assetId?: string): Promise<AssetDocumentRecord[]> {
    const cid = assertCompanyId(companyId);
    const filter: Record<string, unknown> = { companyId: cid };
    if (assetId) filter.assetId = assetId;
    const docs = await this.assetDocuments.find(filter).sort({ uploadedAtUtc: -1 }).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as AssetDocumentRecord);
  }

  async upsertAssetDocument(doc: AssetDocumentRecord): Promise<void> {
    const cid = assertCompanyId(doc.companyId);
    await this.assetDocuments.replaceOne({ _id: doc.id, companyId: cid }, { ...doc, _id: doc.id }, { upsert: true });
  }

  async deleteAssetDocument(companyId: string, docId: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const res = await this.assetDocuments.deleteOne({ _id: docId, companyId: cid });
    return res.deletedCount > 0;
  }

  async listAssetAuditCycles(companyId: string): Promise<AssetAuditCycle[]> {
    const cid = assertCompanyId(companyId);
    const docs = await this.assetAuditCycles.find({ companyId: cid }).sort({ createdAtUtc: -1 }).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as AssetAuditCycle);
  }

  async upsertAssetAuditCycle(cycle: AssetAuditCycle): Promise<void> {
    const cid = assertCompanyId(cycle.companyId);
    await this.assetAuditCycles.replaceOne({ _id: cycle.id, companyId: cid }, { ...cycle, _id: cycle.id }, { upsert: true });
  }

  async listAssetAuditEntries(companyId: string, cycleId?: string): Promise<AssetAuditEntry[]> {
    const cid = assertCompanyId(companyId);
    const filter: Record<string, unknown> = { companyId: cid };
    if (cycleId) filter.cycleId = cycleId;
    const docs = await this.assetAuditEntries.find(filter).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as AssetAuditEntry);
  }

  async upsertAssetAuditEntry(entry: AssetAuditEntry): Promise<void> {
    const cid = assertCompanyId(entry.companyId);
    await this.assetAuditEntries.replaceOne({ _id: entry.id, companyId: cid }, { ...entry, _id: entry.id }, { upsert: true });
  }

  async listAssetActivities(companyId: string, assetId?: string): Promise<AssetActivityRecord[]> {
    const cid = assertCompanyId(companyId);
    const filter: Record<string, unknown> = { companyId: cid };
    if (assetId) filter.assetId = assetId;
    const docs = await this.assetActivities.find(filter).sort({ createdAtUtc: -1 }).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as AssetActivityRecord);
  }

  async appendAssetActivity(act: AssetActivityRecord): Promise<void> {
    const cid = assertCompanyId(act.companyId);
    await this.assetActivities.replaceOne({ _id: act.id, companyId: cid }, { ...act, _id: act.id }, { upsert: true });
  }

  async listAssetRequests(companyId: string): Promise<AssetRequestRecord[]> {
    const cid = assertCompanyId(companyId);
    const docs = await this.assetRequests.find({ companyId: cid }).sort({ createdAtUtc: -1 }).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as AssetRequestRecord);
  }

  async upsertAssetRequest(req: AssetRequestRecord): Promise<void> {
    const cid = assertCompanyId(req.companyId);
    await this.assetRequests.replaceOne({ _id: req.id, companyId: cid }, { ...req, _id: req.id }, { upsert: true });
  }

  async getTableColumnPreference(
    companyId: string,
    userId: string,
    tableKey: string,
  ): Promise<TableColumnPreference | null> {
    const cid = assertCompanyId(companyId);
    const doc = await this.tableColumnPreferences.findOne({ companyId: cid, userId, tableKey });
    return doc ? (stripMongoId(doc) as unknown as TableColumnPreference) : null;
  }

  async saveTableColumnPreference(pref: TableColumnPreference): Promise<void> {
    const cid = assertCompanyId(pref.companyId);
    const id = pref.id || `${cid}:${pref.userId}:${pref.tableKey}`;
    await this.tableColumnPreferences.replaceOne(
      { companyId: cid, userId: pref.userId, tableKey: pref.tableKey },
      { ...pref, id, _id: id, companyId: cid },
      { upsert: true },
    );
  }

  async deleteTableColumnPreference(companyId: string, userId: string, tableKey: string): Promise<boolean> {
    const cid = assertCompanyId(companyId);
    const res = await this.tableColumnPreferences.deleteOne({ companyId: cid, userId, tableKey });
    return res.deletedCount > 0;
  }

  async listAttendanceAppeals(
    companyId: string,
    filter?: { employeeId?: string; status?: AttendanceAppealStatus },
  ): Promise<AttendanceAppealRecord[]> {
    const cid = assertCompanyId(companyId);
    const q: Record<string, unknown> = { companyId: cid };
    if (filter?.status) q.status = filter.status;
    if (filter?.employeeId) {
      q.$or = [{ employeeId: filter.employeeId }, { employeeUserId: filter.employeeId }];
    }
    const docs = await this.attendanceAppeals.find(q).sort({ createdAtUtc: -1 }).toArray();
    return docs.map((d) => stripMongoId(d) as unknown as AttendanceAppealRecord);
  }

  async getAttendanceAppealById(companyId: string, appealId: string): Promise<AttendanceAppealRecord | null> {
    const cid = assertCompanyId(companyId);
    const doc = await this.attendanceAppeals.findOne({ _id: appealId, companyId: cid });
    return doc ? (stripMongoId(doc) as unknown as AttendanceAppealRecord) : null;
  }

  async upsertAttendanceAppeal(appeal: AttendanceAppealRecord): Promise<void> {
    const cid = assertCompanyId(appeal.companyId);
    await this.attendanceAppeals.replaceOne(
      { _id: appeal.id, companyId: cid },
      { ...appeal, _id: appeal.id, companyId: cid },
      { upsert: true },
    );
  }

  async saveLocationPing(ping: LocationPingRecord): Promise<void> {
    const cid = assertCompanyId(ping.companyId);
    await this.locationPings.replaceOne(
      { _id: ping.id, companyId: cid },
      { ...ping, _id: ping.id, companyId: cid },
      { upsert: true },
    );
  }

  async listLocationPings(
    companyId: string,
    opts?: { employeeId?: string; sinceUtc?: string; limit?: number },
  ): Promise<LocationPingRecord[]> {
    const cid = assertCompanyId(companyId);
    const q: Record<string, unknown> = { companyId: cid };
    if (opts?.employeeId) {
      q.$or = [{ employeeId: opts.employeeId }, { userId: opts.employeeId }];
    }
    if (opts?.sinceUtc) {
      q.capturedAtUtc = { $gte: opts.sinceUtc };
    }
    const cursor = this.locationPings.find(q).sort({ capturedAtUtc: -1 });
    if (opts?.limit && opts.limit > 0) {
      cursor.limit(Math.max(1, opts.limit));
    }
    const docs = await cursor.toArray();
    return docs.map((d) => stripMongoId(d) as unknown as LocationPingRecord);
  }

  async purgeLocationPingsBefore(companyId: string, cutoffIso: string): Promise<number> {
    const cid = assertCompanyId(companyId);
    const res = await this.locationPings.deleteMany({ companyId: cid, capturedAtUtc: { $lt: cutoffIso } });
    return res.deletedCount ?? 0;
  }
}

function stripMongoId(d: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...d };
  const rawId = copy._id;
  delete copy._id;
  if (copy.id === undefined && rawId !== undefined) {
    copy.id = String(rawId);
  }
  return copy;
}

function toUser(d: Record<string, unknown>): User {
  const pref = d.themePreference === 'light' || d.themePreference === 'dark' ? d.themePreference : 'system';
  const lang = d.languagePreference === 'ar' ? 'ar' : d.languagePreference === 'en' ? 'en' : undefined;
  return {
    id: String(d._id),
    companyId: String(d.companyId),
    email: String(d.email),
    ...(d.employeeCode ? { employeeCode: String(d.employeeCode) } : {}),
    fullName: String(d.fullName),
    passwordHash: String(d.passwordHash),
    role: String(d.role) as Role,
    ...(Array.isArray(d.assignedProjectIds) ? { assignedProjectIds: d.assignedProjectIds.map(String) } : {}),
    active: Boolean(d.active),
    mustChangePassword: Boolean(d.mustChangePassword),
    themePreference: pref,
    ...(lang ? { languagePreference: lang } : {}),
    createdAtUtc: toIso(d.createdAtUtc),
  };
}

function companyToDoc(c: Company): StringIdDoc & Record<string, unknown> {
  return {
    _id: c.id,
    name: c.name,
    ...(c.nameAr ? { nameAr: c.nameAr } : {}),
    slug: c.slug,
    ...(c.code ? { code: normalizeCompanyCode(c.code) } : {}),
    appName: c.appName || DEFAULT_APP_NAME,
    workSiteLabel: c.workSiteLabel || DEFAULT_WORK_SITE_LABEL,
    isDemo: Boolean(c.isDemo),
    dedicatedDbConfigured: Boolean(c.dedicatedDbConfigured),
    ...(c.dedicatedDbConfigRef ? { dedicatedDbConfigRef: c.dedicatedDbConfigRef } : {}),
    ...(c.registrationNumber ? { registrationNumber: c.registrationNumber } : {}),
    ...(c.address ? { address: c.address } : {}),
    ...(c.contactEmail ? { contactEmail: c.contactEmail } : {}),
    ...(c.contactPhone ? { contactPhone: c.contactPhone } : {}),
    ...(c.logoDataUrl ? { logoDataUrl: c.logoDataUrl } : {}),
    ...(c.logoFileId ? { logoFileId: c.logoFileId } : {}),
    ...(typeof c.logoVersion === 'number' ? { logoVersion: c.logoVersion } : {}),
    defaultTimezone: c.defaultTimezone,
    defaultLanguage: c.defaultLanguage,
    weekendDays: c.weekendDays,
    retentionDays: c.retentionDays,
    ...(typeof c.locationRetentionDays === 'number' ? { locationRetentionDays: c.locationRetentionDays } : {}),
    locationTrackingEnabled: c.locationTrackingEnabled !== false,
    enabledModules: c.enabledModules,
    departments: c.departments,
    defaultShift: c.defaultShift,
    signInPolicy: c.signInPolicy,
    emailSettings: c.emailSettings,
    ...(c.photoSettings ? { photoSettings: c.photoSettings } : {}),
    ...(c.attendanceWorkflow ? { attendanceWorkflow: c.attendanceWorkflow } : {}),
    ...(c.featureFlags ? { featureFlags: c.featureFlags } : {}),
    allowFutureBulkAttendance: Boolean(c.allowFutureBulkAttendance),
    allowEmulatorPunches: c.allowEmulatorPunches !== undefined ? Boolean(c.allowEmulatorPunches) : Boolean(c.isDemo),
    earlyCheckoutReasonMode: c.earlyCheckoutReasonMode || 'never',
    appealMaxDaysBack: c.appealMaxDaysBack ?? 7,
    appealTwoStageApproval: Boolean(c.appealTwoStageApproval),
    allowedPunchSources:
      Array.isArray(c.allowedPunchSources) && c.allowedPunchSources.length > 0
        ? c.allowedPunchSources
        : ['web', 'mobile', 'qr'],
    createdAtUtc: new Date(c.createdAtUtc),
    updatedAtUtc: new Date(c.updatedAtUtc),
  };
}

function toCompany(d: Record<string, unknown>): Company {
  const defaults = defaultCompanyPolicies();
  const id = String(d._id);
  const logoFileId = typeof d.logoFileId === 'string' && d.logoFileId ? d.logoFileId : undefined;
  const logoVersion = typeof d.logoVersion === 'number' ? d.logoVersion : undefined;
  const logoDataUrl = typeof d.logoDataUrl === 'string' && d.logoDataUrl ? d.logoDataUrl : undefined;
  return {
    id,
    name: String(d.name),
    ...(typeof d.nameAr === 'string' && d.nameAr ? { nameAr: d.nameAr } : {}),
    slug: String(d.slug),
    ...(typeof d.code === 'string' && d.code ? { code: normalizeCompanyCode(d.code) } : {}),
    appName: typeof d.appName === 'string' && d.appName ? d.appName : DEFAULT_APP_NAME,
    workSiteLabel: typeof d.workSiteLabel === 'string' && d.workSiteLabel ? d.workSiteLabel : DEFAULT_WORK_SITE_LABEL,
    isDemo: Boolean(d.isDemo),
    dedicatedDbConfigured: Boolean(d.dedicatedDbConfigured),
    ...(typeof d.dedicatedDbConfigRef === 'string' && d.dedicatedDbConfigRef
      ? { dedicatedDbConfigRef: d.dedicatedDbConfigRef }
      : {}),
    ...(typeof d.registrationNumber === 'string' && d.registrationNumber ? { registrationNumber: d.registrationNumber } : {}),
    ...(typeof d.address === 'string' && d.address ? { address: d.address } : {}),
    ...(typeof d.contactEmail === 'string' && d.contactEmail ? { contactEmail: d.contactEmail } : {}),
    ...(typeof d.contactPhone === 'string' && d.contactPhone ? { contactPhone: d.contactPhone } : {}),
    ...(logoDataUrl ? { logoDataUrl } : {}),
    ...(logoFileId ? { logoFileId } : {}),
    ...(typeof logoVersion === 'number' ? { logoVersion } : {}),
    ...(logoFileId
      ? { logoUrl: `/api/v1/companies/${encodeURIComponent(id)}/logo?v=${logoVersion || 1}` }
      : logoDataUrl
        ? { logoUrl: logoDataUrl }
        : {}),
    defaultTimezone: String(d.defaultTimezone),
    defaultLanguage: d.defaultLanguage === 'ar' ? 'ar' : 'en',
    weekendDays: Array.isArray(d.weekendDays) ? d.weekendDays.map(String) : ['FRI', 'SAT'],
    retentionDays: Number(d.retentionDays) || 365,
    locationRetentionDays: typeof d.locationRetentionDays === 'number' ? d.locationRetentionDays : 30,
    locationTrackingEnabled: d.locationTrackingEnabled !== false,
    enabledModules: Array.isArray(d.enabledModules) ? d.enabledModules.map(String) : [],
    departments: Array.isArray(d.departments) && d.departments.length ? d.departments.map(String) : defaults.departments,
    defaultShift:
      d.defaultShift && typeof d.defaultShift === 'object'
        ? {
            startLocal: String((d.defaultShift as Record<string, unknown>).startLocal || defaults.defaultShift.startLocal),
            endLocal: String((d.defaultShift as Record<string, unknown>).endLocal || defaults.defaultShift.endLocal),
            graceMinutes: Number((d.defaultShift as Record<string, unknown>).graceMinutes ?? defaults.defaultShift.graceMinutes),
          }
        : defaults.defaultShift,
    signInPolicy:
      d.signInPolicy && typeof d.signInPolicy === 'object'
        ? {
            allowEmail: (d.signInPolicy as Record<string, unknown>).allowEmail !== false,
            allowEmployeeId: (d.signInPolicy as Record<string, unknown>).allowEmployeeId !== false,
            minPasswordLength: Number((d.signInPolicy as Record<string, unknown>).minPasswordLength || defaults.signInPolicy.minPasswordLength),
            requireUppercase: (d.signInPolicy as Record<string, unknown>).requireUppercase !== false,
            requireNumber: (d.signInPolicy as Record<string, unknown>).requireNumber !== false,
            sessionTimeoutMinutes: Number(
              (d.signInPolicy as Record<string, unknown>).sessionTimeoutMinutes || defaults.signInPolicy.sessionTimeoutMinutes,
            ),
            ssoStatus: 'coming_soon',
          }
        : defaults.signInPolicy,
    emailSettings:
      d.emailSettings && typeof d.emailSettings === 'object'
        ? {
            enabled: Boolean((d.emailSettings as Record<string, unknown>).enabled),
            provider: String((d.emailSettings as Record<string, unknown>).provider || 'smtp'),
            host: String((d.emailSettings as Record<string, unknown>).host || ''),
            port: Number((d.emailSettings as Record<string, unknown>).port || 587),
            username: String((d.emailSettings as Record<string, unknown>).username || ''),
            fromEmail: String((d.emailSettings as Record<string, unknown>).fromEmail || ''),
            useTls: (d.emailSettings as Record<string, unknown>).useTls !== false,
            hasPassword: Boolean((d.emailSettings as Record<string, unknown>).hasPassword),
          }
        : defaults.emailSettings,
    ...(d.photoSettings && typeof d.photoSettings === 'object'
      ? { photoSettings: { ...defaults.photoSettings!, ...(d.photoSettings as Partial<Company['photoSettings']>) } }
      : { photoSettings: defaults.photoSettings }),
    ...(d.attendanceWorkflow && typeof d.attendanceWorkflow === 'object'
      ? {
          attendanceWorkflow: {
            ...defaults.attendanceWorkflow!,
            ...(d.attendanceWorkflow as Partial<Company['attendanceWorkflow']>),
          },
        }
      : { attendanceWorkflow: defaults.attendanceWorkflow }),
    featureFlags: defaultFeatureFlagsMap(
      d.featureFlags && typeof d.featureFlags === 'object' ? (d.featureFlags as Record<string, boolean>) : undefined,
    ),
    allowFutureBulkAttendance: Boolean(d.allowFutureBulkAttendance),
    allowEmulatorPunches:
      d.allowEmulatorPunches !== undefined ? Boolean(d.allowEmulatorPunches) : Boolean(d.isDemo),
    earlyCheckoutReasonMode:
      d.earlyCheckoutReasonMode === 'always' || d.earlyCheckoutReasonMode === 'early_only'
        ? (d.earlyCheckoutReasonMode as EarlyCheckoutReasonMode)
        : 'never',
    appealMaxDaysBack: typeof d.appealMaxDaysBack === 'number' ? d.appealMaxDaysBack : 7,
    appealTwoStageApproval: Boolean(d.appealTwoStageApproval),
    allowedPunchSources:
      Array.isArray(d.allowedPunchSources) && d.allowedPunchSources.length > 0
        ? (d.allowedPunchSources.map(String) as PunchChannel[])
        : ['web', 'mobile', 'qr'],
    createdAtUtc: toIso(d.createdAtUtc),
    updatedAtUtc: toIso(d.updatedAtUtc),
  };
}

function workSiteToDoc(cid: string, site: WorkSite): StringIdDoc & Record<string, unknown> {
  return {
    _id: site.id,
    companyId: cid,
    ...(site.code ? { code: site.code } : {}),
    name: site.name,
    ...(site.nameAr ? { nameAr: site.nameAr } : {}),
    ...(site.address ? { address: site.address } : {}),
    ...(site.department ? { department: site.department } : {}),
    siteType: site.siteType,
    timezone: site.timezone,
    latitude: site.latitude,
    longitude: site.longitude,
    radiusMeters: site.radiusMeters,
    verificationMode: site.verificationMode,
    ...(site.webPunchPolicy ? { webPunchPolicy: site.webPunchPolicy } : {}),
    ...(Array.isArray(site.allowedNetworkCidrs) && site.allowedNetworkCidrs.length > 0
      ? { allowedNetworkCidrs: site.allowedNetworkCidrs }
      : {}),
    ...(Array.isArray(site.allowedPunchSources) && site.allowedPunchSources.length > 0
      ? { allowedPunchSources: site.allowedPunchSources }
      : {}),
    ...(site.qrSecret ? { qrSecret: site.qrSecret } : {}),
    ...(site.qrUpdatedAtUtc ? { qrUpdatedAtUtc: site.qrUpdatedAtUtc } : {}),
    ...(site.defaultShiftId ? { defaultShiftId: site.defaultShiftId } : {}),
    shiftStartLocal: site.shiftStartLocal,
    shiftEndLocal: site.shiftEndLocal,
    ...(Array.isArray(site.weekendDaysOverride) && site.weekendDaysOverride.length > 0
      ? { weekendDaysOverride: site.weekendDaysOverride }
      : {}),
    ...(site.managerId ? { managerId: site.managerId } : {}),
    ...(site.managerName ? { managerName: site.managerName } : {}),
    ...(site.contactPhone ? { contactPhone: site.contactPhone } : {}),
    ...(site.notes ? { notes: site.notes } : {}),
    active: site.active,
    createdAtUtc: new Date(site.createdAtUtc),
    ...(site.updatedAtUtc ? { updatedAtUtc: new Date(site.updatedAtUtc) } : {}),
  };
}

function toWorkSite(d: Record<string, unknown>): WorkSite {
  return {
    id: String(d._id),
    companyId: String(d.companyId),
    ...(d.code ? { code: String(d.code) } : {}),
    name: String(d.name),
    ...(d.nameAr ? { nameAr: String(d.nameAr) } : {}),
    ...(d.address ? { address: String(d.address) } : {}),
    ...(d.department ? { department: String(d.department) } : {}),
    siteType: d.siteType === 'remote_area' ? 'remote_area' : 'office',
    timezone: String(d.timezone),
    latitude: Number(d.latitude),
    longitude: Number(d.longitude),
    radiusMeters: Number(d.radiusMeters),
    verificationMode: (['geofence', 'remote_reason', 'supervisor_approval'].includes(String(d.verificationMode))
      ? String(d.verificationMode)
      : 'geofence') as WorkSite['verificationMode'],
    webPunchPolicy: (['allow', 'allow_network_only', 'require_mobile_app'].includes(String(d.webPunchPolicy))
      ? String(d.webPunchPolicy)
      : 'allow') as WorkSite['webPunchPolicy'],
    ...(Array.isArray(d.allowedNetworkCidrs) ? { allowedNetworkCidrs: d.allowedNetworkCidrs.map(String) } : {}),
    ...(Array.isArray(d.allowedPunchSources) ? { allowedPunchSources: d.allowedPunchSources.map(String) as PunchChannel[] } : {}),
    ...(d.qrSecret ? { qrSecret: String(d.qrSecret) } : {}),
    ...(d.qrUpdatedAtUtc ? { qrUpdatedAtUtc: toIso(d.qrUpdatedAtUtc) } : {}),
    ...(d.defaultShiftId ? { defaultShiftId: String(d.defaultShiftId) } : {}),
    shiftStartLocal: String(d.shiftStartLocal),
    shiftEndLocal: String(d.shiftEndLocal),
    ...(Array.isArray(d.weekendDaysOverride) && d.weekendDaysOverride.length > 0
      ? { weekendDaysOverride: d.weekendDaysOverride.map(String) }
      : {}),
    ...(d.managerId ? { managerId: String(d.managerId) } : {}),
    ...(d.managerName ? { managerName: String(d.managerName) } : {}),
    ...(d.contactPhone ? { contactPhone: String(d.contactPhone) } : {}),
    ...(d.notes ? { notes: String(d.notes) } : {}),
    active: Boolean(d.active),
    createdAtUtc: toIso(d.createdAtUtc),
    ...(d.updatedAtUtc ? { updatedAtUtc: toIso(d.updatedAtUtc) } : {}),
  };
}

function toEmployee(d: Record<string, unknown>): EmployeeRecord {
  return {
    id: String(d._id),
    companyId: String(d.companyId),
    userId: String(d.userId),
    ...(d.employeeCode ? { employeeCode: String(d.employeeCode) } : {}),
    fullName: String(d.fullName),
    ...(d.fullNameAr ? { fullNameAr: String(d.fullNameAr) } : {}),
    email: String(d.email),
    role: String(d.role) as Role,
    ...(Array.isArray(d.assignedProjectIds) ? { assignedProjectIds: d.assignedProjectIds.map(String) } : {}),
    department: String(d.department),
    ...(d.jobTitle ? { jobTitle: String(d.jobTitle) } : {}),
    ...(d.designation ? { designation: String(d.designation) } : {}),
    ...(d.dob ? { dob: String(d.dob) } : {}),
    ...(d.nationality ? { nationality: String(d.nationality) } : {}),
    ...(d.gender ? { gender: String(d.gender) } : {}),
    ...(d.address ? { address: String(d.address) } : {}),
    ...(d.secondaryPhone ? { secondaryPhone: String(d.secondaryPhone) } : {}),
    ...(d.emergencyContactName ? { emergencyContactName: String(d.emergencyContactName) } : {}),
    ...(d.emergencyContactPhone ? { emergencyContactPhone: String(d.emergencyContactPhone) } : {}),
    ...(d.emergencyContactRelation ? { emergencyContactRelation: String(d.emergencyContactRelation) } : {}),
    ...(d.profileSubmissionStatus
      ? { profileSubmissionStatus: String(d.profileSubmissionStatus) as EmployeeRecord['profileSubmissionStatus'] }
      : {}),
    ...(d.profileReviewComment ? { profileReviewComment: String(d.profileReviewComment) } : {}),
    ...(d.profileUpdatedAtUtc ? { profileUpdatedAtUtc: String(d.profileUpdatedAtUtc) } : {}),
    ...(d.photoFileId ? { photoFileId: String(d.photoFileId) } : {}),
    ...(d.originalPhotoFileId ? { originalPhotoFileId: String(d.originalPhotoFileId) } : {}),
    ...(d.processedPhotoFileId ? { processedPhotoFileId: String(d.processedPhotoFileId) } : {}),
    ...(d.pendingPhotoFileId ? { pendingPhotoFileId: String(d.pendingPhotoFileId) } : {}),
    ...(d.photoStatus ? { photoStatus: String(d.photoStatus) as EmployeeRecord['photoStatus'] } : {}),
    ...(d.photoReviewComment ? { photoReviewComment: String(d.photoReviewComment) } : {}),
    ...(d.photoConsentAcceptedAtUtc ? { photoConsentAcceptedAtUtc: String(d.photoConsentAcceptedAtUtc) } : {}),
    ...(d.photoUpdatedAtUtc ? { photoUpdatedAtUtc: String(d.photoUpdatedAtUtc) } : {}),
    ...(typeof d.photoChinCropRatio === 'number' ? { photoChinCropRatio: d.photoChinCropRatio } : {}),
    ...(d.photoProcessorName ? { photoProcessorName: String(d.photoProcessorName) } : {}),
    workSiteId: String(d.workSiteId),
    ...(d.managerId ? { managerId: String(d.managerId) } : {}),
    ...(d.joiningDate ? { joiningDate: String(d.joiningDate) } : {}),
    ...(d.shiftId ? { shiftId: String(d.shiftId) } : {}),
    ...(d.geofenceZoneId ? { geofenceZoneId: String(d.geofenceZoneId) } : {}),
    ...(d.employeeType === 'Contractor' ? { employeeType: 'Contractor' } : d.employeeType === 'TDC' ? { employeeType: 'TDC' } : {}),
    ...(d.contractorId ? { contractorId: String(d.contractorId) } : {}),
    nationalIdEncrypted: String(d.nationalIdEncrypted),
    nationalIdHash: String(d.nationalIdHash),
    nationalIdMasked: String(d.nationalIdMasked),
    mobileEncrypted: String(d.mobileEncrypted),
    mobileHash: String(d.mobileHash),
    mobileMasked: String(d.mobileMasked),
    consentRecordedAtUtc: toIso(d.consentRecordedAtUtc),
    consentVersion: String(d.consentVersion),
    retentionUntilUtc: toIso(d.retentionUntilUtc),
    active: Boolean(d.active),
    createdAtUtc: toIso(d.createdAtUtc),
  };
}

function attendanceToDoc(cid: string, r: AttendanceRecord): StringIdDoc & Record<string, unknown> {
  return {
    _id: r.id,
    companyId: cid,
    employeeId: r.employeeId,
    employeeName: r.employeeName,
    workSiteId: r.workSiteId,
    workSiteName: r.workSiteName,
    siteTimezone: r.siteTimezone,
    checkInUtc: new Date(r.checkInUtc),
    checkOutUtc: r.checkOutUtc ? new Date(r.checkOutUtc) : null,
    mode: r.mode,
    status: r.status,
    approvalStatus: r.approvalStatus,
    distanceMeters: r.distanceMeters,
    ...(r.checkedZoneId !== undefined ? { checkedZoneId: r.checkedZoneId } : {}),
    ...(r.checkedZoneName !== undefined ? { checkedZoneName: r.checkedZoneName } : {}),
    ...(r.checkedZoneSnapshot !== undefined ? { checkedZoneSnapshot: r.checkedZoneSnapshot } : {}),
    remoteNote: r.remoteNote,
    workedMinutes: r.workedMinutes,
    ...(r.source ? { source: r.source } : {}),
    ...(r.sourceLabel ? { sourceLabel: r.sourceLabel } : {}),
    ...(r.workDateLocal ? { workDateLocal: r.workDateLocal } : {}),
    ...(r.bulkStatus ? { bulkStatus: r.bulkStatus } : {}),
    ...(r.bulkBatchId ? { bulkBatchId: r.bulkBatchId } : {}),
    ...(r.bulkActorUserId ? { bulkActorUserId: r.bulkActorUserId } : {}),
    ...(r.bulkActorName ? { bulkActorName: r.bulkActorName } : {}),
    ...(r.bulkSavedAtUtc ? { bulkSavedAtUtc: new Date(r.bulkSavedAtUtc) } : {}),
    ...(r.idempotencyKey ? { idempotencyKey: r.idempotencyKey } : {}),
    ...(r.supersededAtUtc ? { supersededAtUtc: new Date(r.supersededAtUtc) } : {}),
    ...(r.supersededById ? { supersededById: r.supersededById } : {}),
    ...(r.supersededByUserId ? { supersededByUserId: r.supersededByUserId } : {}),
    ...(r.fieldActivityId ? { fieldActivityId: r.fieldActivityId } : {}),
    ...(r.fieldActivityCategory ? { fieldActivityCategory: r.fieldActivityCategory } : {}),
    ...(r.fieldActivityStatus ? { fieldActivityStatus: r.fieldActivityStatus } : {}),
    ...(r.earlyCheckoutReason ? { earlyCheckoutReason: r.earlyCheckoutReason } : {}),
    ...(r.appealId ? { appealId: r.appealId } : {}),
    ...(r.reviewedBy ? { reviewedBy: r.reviewedBy } : {}),
    ...(r.reviewedAtUtc ? { reviewedAtUtc: new Date(r.reviewedAtUtc) } : {}),
  };
}

function toAttendance(d: Record<string, unknown>): AttendanceRecord {
  return {
    id: String(d._id),
    companyId: String(d.companyId),
    employeeId: String(d.employeeId),
    employeeName: String(d.employeeName),
    workSiteId: String(d.workSiteId),
    workSiteName: String(d.workSiteName),
    siteTimezone: String(d.siteTimezone),
    checkInUtc: toIso(d.checkInUtc),
    checkOutUtc: toOptionalIso(d.checkOutUtc),
    mode: d.mode === 'remote_no_biometric' ? 'remote_no_biometric' : 'office_geofence',
    status: String(d.status) as AttendanceRecord['status'],
    approvalStatus: String(d.approvalStatus) as AttendanceRecord['approvalStatus'],
    distanceMeters: d.distanceMeters === null || d.distanceMeters === undefined ? null : Number(d.distanceMeters),
    ...(d.checkedZoneId !== undefined ? { checkedZoneId: d.checkedZoneId ? String(d.checkedZoneId) : null } : {}),
    ...(d.checkedZoneName !== undefined ? { checkedZoneName: d.checkedZoneName ? String(d.checkedZoneName) : null } : {}),
    ...(d.checkedZoneSnapshot && typeof d.checkedZoneSnapshot === 'object'
      ? { checkedZoneSnapshot: d.checkedZoneSnapshot as CheckedZoneSnapshot }
      : {}),
    remoteNote: String(d.remoteNote ?? ''),
    workedMinutes: Number(d.workedMinutes) || 0,
    ...(d.source ? { source: String(d.source) as AttendanceRecord['source'] } : {}),
    ...(d.sourceLabel ? { sourceLabel: String(d.sourceLabel) } : {}),
    ...(d.workDateLocal ? { workDateLocal: String(d.workDateLocal) } : {}),
    ...(d.bulkStatus ? { bulkStatus: String(d.bulkStatus) as AttendanceRecord['bulkStatus'] } : {}),
    ...(d.bulkBatchId ? { bulkBatchId: String(d.bulkBatchId) } : {}),
    ...(d.bulkActorUserId ? { bulkActorUserId: String(d.bulkActorUserId) } : {}),
    ...(d.bulkActorName ? { bulkActorName: String(d.bulkActorName) } : {}),
    ...(d.bulkSavedAtUtc ? { bulkSavedAtUtc: toIso(d.bulkSavedAtUtc) } : {}),
    ...(d.idempotencyKey ? { idempotencyKey: String(d.idempotencyKey) } : {}),
    ...(d.supersededAtUtc ? { supersededAtUtc: toIso(d.supersededAtUtc) } : {}),
    ...(d.supersededById ? { supersededById: String(d.supersededById) } : {}),
    ...(d.supersededByUserId ? { supersededByUserId: String(d.supersededByUserId) } : {}),
    ...(d.fieldActivityId ? { fieldActivityId: String(d.fieldActivityId) } : {}),
    ...(d.fieldActivityCategory
      ? { fieldActivityCategory: String(d.fieldActivityCategory) as AttendanceRecord['fieldActivityCategory'] }
      : {}),
    ...(d.fieldActivityStatus
      ? { fieldActivityStatus: String(d.fieldActivityStatus) as AttendanceRecord['fieldActivityStatus'] }
      : {}),
    ...(d.earlyCheckoutReason ? { earlyCheckoutReason: String(d.earlyCheckoutReason) } : {}),
    ...(d.appealId ? { appealId: String(d.appealId) } : {}),
    ...(d.reviewedBy ? { reviewedBy: String(d.reviewedBy) } : {}),
    ...(d.reviewedAtUtc ? { reviewedAtUtc: toIso(d.reviewedAtUtc) } : {}),
  };
}

function toAuditEntry(d: Record<string, unknown>): AuditEntry {
  return {
    id: String(d._id),
    companyId: String(d.companyId),
    actorUserId: String(d.actorUserId),
    actorRole: String(d.actorRole),
    action: String(d.action),
    targetType: String(d.targetType),
    targetId: String(d.targetId),
    summary: String(d.summary),
    ...(d.before && typeof d.before === 'object' ? { before: d.before as Record<string, unknown> } : {}),
    ...(d.after && typeof d.after === 'object' ? { after: d.after as Record<string, unknown> } : {}),
    ...(d.reason ? { reason: String(d.reason) } : {}),
    occurredAtUtc: toIso(d.occurredAtUtc),
  };
}
