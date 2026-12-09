import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../app-context.ts';
import { hashPassword, uuidv7 } from '../crypto.ts';
import type { EmployeeRecord, Role, User, WorkSite } from '../store.ts';
import {
  computeAssetFlags,
  defaultAssetCategoriesSeed,
  defaultAssetConfig,
  generateQrToken,
  newAssetId,
  type AssetCategory,
  type AssetCustodyRecord,
  type AssetRecord,
  type Contractor,
  type ProjectLocation,
} from './assets.ts';

interface ParsedEmpRow {
  company: string;
  employeeCode: string;
  fullName: string;
  position: string;
  departmentRole: string;
  manpower: string;
}

interface ParsedAssetRow {
  sn: number;
  tag: string;
  empIdRaw: string;
  itemCode: string;
  device: string;
  assetUser: string;
  position: string;
  conditionRaw: string;
  serviceTag: string;
  description: string;
  assetStatusRaw: string;
  categoryType: string;
  qty: string;
  valueRaw: string;
  oracleAssetNo: string;
  custodyNoteRaw: string;
  idCfNo: string;
  poNoDate: string;
  previousUser: string;
  currentUserRaw: string;
}

const TDC_RAK_ASSETS_FILE = path.join('public', 'assets', 'aistudio', 'asset__821d20e7.txt');
const TDC_RAK_EMPLOYEES_FILE = path.join('public', 'assets', 'aistudio', 'emp-id_ab89d025.txt');

function cleanCell(raw: string | undefined): string {
  return String(raw ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/^"+|"+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripBacktickAndDash(raw: string | undefined): string {
  const s = cleanCell(raw).replace(/^`+/, '').trim();
  if (!s || s === '-' || s === '--') return '';
  return s;
}

function parseEmployeeTsv(raw: string): ParsedEmpRow[] {
  const out: ParsedEmpRow[] = [];
  const seenCodes = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = line.split('\t').map((c) => cleanCell(c));
    if (!/^\d+$/.test(cols[0] || '')) continue;
    const company = cols[1] || 'TDC';
    const employeeCode = cleanCell(cols[2]);
    const fullName = cleanCell(cols[3]);
    if (!employeeCode || !fullName) continue;
    const codeKey = employeeCode.toUpperCase();
    if (seenCodes.has(codeKey)) continue;
    seenCodes.add(codeKey);
    out.push({
      company,
      employeeCode,
      fullName,
      position: cols[4] || '',
      departmentRole: cols[5] && cols[5] !== '#N/A' ? cols[5] : 'Operations',
      manpower: cols[6] || '',
    });
  }
  return out;
}

function parseAssetTsv(raw: string): ParsedAssetRow[] {
  const out: ParsedAssetRow[] = [];
  const seenTags = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cols = line.split('\t').map((c) => cleanCell(c));
    if (!/^\d+$/.test(cols[0] || '')) continue;
    const tag = (cols[1] || '').toUpperCase();
    if (!tag || seenTags.has(tag)) continue;
    seenTags.add(tag);
    out.push({
      sn: Number(cols[0]),
      tag,
      empIdRaw: stripBacktickAndDash(cols[2]),
      itemCode: cols[3] || '',
      device: cols[4] || '',
      assetUser: cols[5] || '',
      position: cols[6] || '',
      conditionRaw: cols[7] || '',
      serviceTag: stripBacktickAndDash(cols[8]),
      description: cols[9] || cols[4] || tag,
      assetStatusRaw: cols[10] || '',
      categoryType: cols[11] || 'Asset',
      qty: cols[12] || '1',
      valueRaw: cols[13] || '',
      oracleAssetNo: stripBacktickAndDash(cols[14]),
      custodyNoteRaw: stripBacktickAndDash(cols[15]),
      idCfNo: stripBacktickAndDash(cols[16]),
      poNoDate: stripBacktickAndDash(cols[17]),
      previousUser: stripBacktickAndDash(cols[18]),
      currentUserRaw: stripBacktickAndDash(cols[19]),
    });
  }
  return out;
}

function parseMoneyValue(raw: string): number {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : 0;
}

function mapDeviceToCategoryKey(device: string): string {
  const d = device.trim().toLowerCase();
  if (d === 'desktop') return 'DSK';
  if (d === 'laptop') return 'LAP';
  if (d === 'moniter' || d === 'monitor') return 'MON';
  if (d === 'tv') return 'TVD';
  if (d === 'printer' || d === 'lamination') return 'PRT';
  if (d.includes('router') || d === 'sim' || d === 'wifi ap' || d === 'switch' || d === 'antenna') return 'RTR';
  if (d.includes('camera') || d === 'hdd' || d === 'nvr' || d === 'sd card' || d === 'webcam') return 'CAM';
  return 'RTR';
}

function parseDeviceBrandModelSpecs(device: string, desc: string): {
  brand: string;
  model: string;
  processor?: string;
  ram?: string;
  storage?: string;
  oemImei?: string;
  simNumber?: string;
} {
  const upper = desc.toUpperCase();
  let brand = '';
  if (upper.includes('DELL')) brand = 'Dell';
  else if (upper.includes('HP') || upper.includes('HPI0')) brand = 'HP';
  else if (upper.includes('ACER')) brand = 'Acer';
  else if (upper.includes('IR-C3326') || upper.includes('CANON')) brand = 'Canon';
  else if (upper.includes('LEGION') || upper.includes('LENOVO')) brand = 'Lenovo';
  else if (upper.includes('NIKAI')) brand = 'Nikai';
  else if (upper.includes('HIKVISION')) brand = 'Hikvision';
  else if (upper.includes('TP-LINK')) brand = 'TP-Link';
  else if (upper.includes('LINKSYS')) brand = 'Linksys';
  else if (upper.includes('CISCO')) brand = 'Cisco';
  else if (upper.includes('WESTERN DIGITAL')) brand = 'Western Digital';
  else if (upper.includes('SANDISK')) brand = 'SanDisk';
  else if (upper.includes('LOGITECH')) brand = 'Logitech';
  else if (upper.includes('ATLAS')) brand = 'Atlas';
  else if (upper.includes('MODELH1') || upper.includes('MODELMC') || upper.includes('SIM NO')) brand = 'Huawei';

  let model = '';
  const modelMatch =
    desc.match(/Model\s*([A-Za-z0-9-]+)/i) ??
    desc.match(/(Vostro\s+\d+|OptiPlex\s+[A-Za-z0-9+\s]+?(?=\s*[-/])|290\s+G4\s+MT|Latitude\s+\d+|250\s+G8|ProBook\s+450\s+G7|LEGION\s+[A-Za-z0-9]+|EK241Y|P24v\s+G4|SE2422H|E2216HV|E245H|E215H|P19B\s+G4|NIKT-[A-Za-z0-9]+|Office\s*Jet\s*Pro\s*\d+|OfficeJet\s*Pro\s*\d+|IR-C3326i|Design\s*Jet\s*T850\s*MFP|INKJET\s*PRINTER\s*\(2800\)|TP-Link\s*AP-[A-Za-z0-9]+|Network\s*Switch[-\sA-Za-z0-9]+|IP\s*BULLET\s*8MP\s*CAMERA|WD-10\s*TB\s*PURPLE|12\/8P\/S\(STD\)[^/]*|4MP\s*ColorVu[^/]*|sandisk-256gb[^/]*|BRIO\s*100|A3\s*LAMINATION\s*MACHINE)/i);
  if (modelMatch) {
    model = cleanCell(modelMatch[1] || modelMatch[0]);
  } else {
    model = cleanCell(device);
  }

  const procMatch = desc.match(/(Intel\s+Core\s+i\d+[^/,]*)/i);
  const ramMatch = desc.match(/(\d+\s*GB(?:\s*(?:DDR4|DDR5|Ram))?)/i);
  const storageMatch = desc.match(/((?:\d+\s*(?:TB|GB)\s*(?:SSD|HDD))|10\s*TB|256gb)/i);
  const imeiMatch = desc.match(/IMEI[`\s]*(\d{10,20})/i);
  const simMatch = desc.match(/SIM\s*No-?[`\s]*(\d{10,25})/i);

  return {
    brand,
    model: model || device,
    ...(procMatch ? { processor: cleanCell(procMatch[1]) } : {}),
    ...(ramMatch ? { ram: cleanCell(ramMatch[1]) } : {}),
    ...(storageMatch ? { storage: cleanCell(storageMatch[1]) } : {}),
    ...(imeiMatch ? { oemImei: imeiMatch[1] } : {}),
    ...(simMatch ? { simNumber: simMatch[1] } : {}),
  };
}

function mapPositionToSystemRole(position: string, deptRole: string, isContractor: boolean): Role {
  if (isContractor) return 'Employee';
  const pos = position.trim().toLowerCase();
  const role = deptRole.trim().toLowerCase();
  if (pos === 'project manager' || role === 'project manager') return 'ProjectManager';
  if (pos === 'project admin') return 'ProjectAdmin';
  if (pos.includes('it network') || role === 'it support') return 'ProjectITAdmin';
  if (pos === 'store keeper' || role === 'store') return 'StoreKeeper';
  if (pos.includes('manager') || pos.includes('construction manager')) return 'Manager';
  return 'Employee';
}

function slugEmailPart(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 32);
  return s || 'user';
}

function extractEmployeeCodeFromToken(raw: string): string {
  if (!raw) return '';
  const m = raw.match(/\b(TFS-WK-\d+|E-\d+-\d+|SR-\d+|\d{5,10})\b/i);
  if (!m) return '';
  return m[1].replace(/^SR-/i, '').trim();
}

async function runInBatches<T>(items: T[], batchSize: number, fn: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += batchSize) {
    await Promise.all(items.slice(i, i + batchSize).map((item) => fn(item)));
  }
}

function resolveAttachmentPath(relPath: string): string | null {
  const p1 = path.resolve(process.cwd(), relPath);
  if (fs.existsSync(p1)) return p1;
  return null;
}

export async function seedTdcRakProjectData(ctx: AppContext): Promise<{
  seeded: boolean;
  usersCreated: number;
  employeesCreated: number;
  assetsCreated: number;
  custodiesCreated: number;
}> {
  const store = ctx.getStore();
  const cipher = ctx.cipher;

  const tdc = (await store.findCompanyByCode('TDC')) ?? (await store.findCompanyBySlug('tdc'));
  if (!tdc) {
    return { seeded: false, usersCreated: 0, employeesCreated: 0, assetsCreated: 0, custodiesCreated: 0 };
  }

  const empPath = resolveAttachmentPath(TDC_RAK_EMPLOYEES_FILE);
  const assetPath = resolveAttachmentPath(TDC_RAK_ASSETS_FILE);
  if (!empPath || !assetPath) {
    return { seeded: false, usersCreated: 0, employeesCreated: 0, assetsCreated: 0, custodiesCreated: 0 };
  }

  const [existingSites, existingAssets, existingEmps] = await Promise.all([
    store.listWorkSites(tdc.id),
    store.listAssets(tdc.id),
    store.listEmployees(tdc.id, '', ''),
  ]);

  const existingRakSite = existingSites.find(
    (s) => (s.code || '').toUpperCase() === 'RAK-01' || s.name.trim().toLowerCase() === 'rak project',
  );
  const hasSeededEmps = existingEmps.some((e) => e.employeeCode === '548822') && existingEmps.some((e) => e.employeeCode === '32892');
  const hasSeededAssets = existingAssets.some((a) => a.tag === 'TDC-RAK00001') && existingAssets.some((a) => a.tag === 'TDC-RAK00116');

  if (existingRakSite && hasSeededEmps && hasSeededAssets) {
    return { seeded: false, usersCreated: 0, employeesCreated: 0, assetsCreated: 0, custodiesCreated: 0 };
  }

  const nowIso = new Date().toISOString();
  const retentionUntil = new Date(Date.now() + 730 * 86400_000).toISOString();

  // 1. Ensure RAK Project WorkSite under TDC
  let rakSite: WorkSite | undefined = existingRakSite;
  if (!rakSite) {
    rakSite = {
      id: uuidv7(),
      companyId: tdc.id,
      code: 'RAK-01',
      name: 'RAK Project',
      nameAr: 'مشروع راك',
      address: 'RAK Project Site, Saudi Arabia',
      department: 'RAK Operations',
      siteType: 'remote_area',
      timezone: 'Asia/Riyadh',
      latitude: 24.185,
      longitude: 47.341,
      radiusMeters: 800,
      verificationMode: 'supervisor_approval',
      shiftStartLocal: '07:00',
      shiftEndLocal: '17:00',
      active: true,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    };
    await store.createWorkSite(rakSite);
  }

  // 2. Ensure TDC Asset Config, Categories (including TVD & CAM), and RAK Locations
  const cfg = (await store.getAssetConfig(tdc.id)) ?? defaultAssetConfig(tdc.id);
  cfg.tagPattern = '{COMP}-RAK{SEQ5}';
  cfg.nextTagSeq = Math.max(cfg.nextTagSeq || 1, 117);
  const vendorSet = new Set([
    ...(cfg.vendors || []),
    'Dell',
    'HP',
    'Acer',
    'Canon',
    'Lenovo',
    'Hikvision',
    'Cisco',
    'Linksys',
    'TP-Link',
    'Huawei',
    'SanDisk',
    'Western Digital',
    'Logitech',
    'Atlas',
    'Nikai',
  ]);
  cfg.vendors = Array.from(vendorSet);

  const existingCats = await store.listAssetCategories(tdc.id);
  const catByKey = new Map<string, AssetCategory>(existingCats.map((c) => [c.key.toUpperCase(), c]));
  for (const seedCat of defaultAssetCategoriesSeed(tdc.id)) {
    if (!catByKey.has(seedCat.key.toUpperCase())) {
      await store.upsertAssetCategory(seedCat);
      catByKey.set(seedCat.key.toUpperCase(), seedCat);
    }
  }
  const extraCats: AssetCategory[] = [
    {
      id: `cat-${tdc.id}-TVD`,
      companyId: tdc.id,
      key: 'TVD',
      nameEn: 'TV / Display Screen',
      nameAr: 'شاشة عرض / تلفزيون',
      defaultClass: 'Fixed',
      usefulLifeMonths: 60,
      specFields: [{ key: 'size', labelEn: 'Screen Size', labelAr: 'حجم الشاشة' }],
      active: true,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    },
    {
      id: `cat-${tdc.id}-CAM`,
      companyId: tdc.id,
      key: 'CAM',
      nameEn: 'CCTV & Surveillance Gear',
      nameAr: 'كاميرات وأنظمة المراقبة',
      defaultClass: 'Fixed',
      usefulLifeMonths: 48,
      specFields: [{ key: 'storage', labelEn: 'Storage / Capacity', labelAr: 'السعة' }],
      active: true,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    },
  ];
  for (const ec of extraCats) {
    if (!catByKey.has(ec.key)) {
      await store.upsertAssetCategory(ec);
      catByKey.set(ec.key, ec);
    }
  }

  const existingLocs = await store.listProjectLocations(tdc.id, rakSite.id);
  const locByCode = new Map<string, ProjectLocation>(
    existingLocs.map((l) => [(l.code || l.name).toUpperCase(), l]),
  );
  const ensureLoc = async (code: string, type: 'site' | 'camp', name: string, nameAr: string, address: string) => {
    const existing = locByCode.get(code.toUpperCase());
    if (existing) return existing;
    const loc: ProjectLocation = {
      id: newAssetId('loc'),
      companyId: tdc.id,
      projectId: rakSite!.id,
      type,
      name,
      nameAr,
      code,
      address,
      active: true,
      createdAtUtc: nowIso,
      updatedAtUtc: nowIso,
    };
    await store.upsertProjectLocation(loc);
    locByCode.set(code.toUpperCase(), loc);
    return loc;
  };
  const locMain = await ensureLoc('RAK-MAIN', 'site', 'RAK Main Site', 'الموقع الرئيسي - راك', 'RAK Project Main Camp & Office');
  const locStore = await ensureLoc('RAK-STORE', 'camp', 'RAK Central Store', 'المستودع المركزي - راك', 'RAK Project Warehouse & Store');
  const locAsphalt = await ensureLoc('RAK-ASPHALT', 'site', 'RAK Asphalt Plant', 'مصنع الأسفلت - راك', 'RAK Project Asphalt Plant');

  // 3. Parse employee & asset TSVs
  const empRows = parseEmployeeTsv(fs.readFileSync(empPath, 'utf8'));
  const assetRows = parseAssetTsv(fs.readFileSync(assetPath, 'utf8'));

  // Add employees referenced in the asset sheet if absent from emp-id list
  const empRowByCode = new Map<string, ParsedEmpRow>(empRows.map((e) => [e.employeeCode.toUpperCase(), e]));
  const extraAssetUsers: Array<ParsedEmpRow> = [
    {
      company: 'Task Force',
      employeeCode: 'TFS-WK-7040',
      fullName: 'Md Shahid Raja',
      position: 'Material Planner',
      departmentRole: 'PROCUREMENT',
      manpower: 'INDIRECT',
    },
    {
      company: 'TDC',
      employeeCode: '600205',
      fullName: 'MOHAMMAD SOHAIL AMIL',
      position: 'HSE Manager',
      departmentRole: 'SAFETY',
      manpower: 'INDIRECT',
    },
    {
      company: 'TDC',
      employeeCode: '536405',
      fullName: 'Naif Alafaleh',
      position: 'Civil Engineer',
      departmentRole: 'ENGINEER',
      manpower: 'INDIRECT',
    },
    {
      company: 'TDC',
      employeeCode: '541919',
      fullName: 'Elbassyouny',
      position: 'Site Coordinator',
      departmentRole: 'ENGINEER',
      manpower: 'INDIRECT',
    },
    {
      company: 'TDC',
      employeeCode: '600279',
      fullName: 'Khaja Mohideen',
      position: 'Mechanical Lead',
      departmentRole: 'ENGINEER',
      manpower: 'INDIRECT',
    },
    {
      company: 'TDC',
      employeeCode: '600244',
      fullName: 'Nolan Bacalo',
      position: 'QC Lead',
      departmentRole: 'QA/QC',
      manpower: 'INDIRECT',
    },
  ];
  for (const extra of extraAssetUsers) {
    if (!empRowByCode.has(extra.employeeCode.toUpperCase())) {
      empRows.push(extra);
      empRowByCode.set(extra.employeeCode.toUpperCase(), extra);
    }
  }

  // 4. Ensure Contractor records under TDC
  const existingContractors = await store.listContractors(tdc.id);
  const contractorByName = new Map<string, Contractor>(
    existingContractors.map((c) => [c.companyName.trim().toLowerCase(), c]),
  );
  const contractorNames = Array.from(
    new Set(
      empRows
        .map((e) => cleanCell(e.company))
        .filter((c) => c && c.toUpperCase() !== 'TDC'),
    ),
  );
  for (const cName of contractorNames) {
    const key = cName.toLowerCase();
    if (!contractorByName.has(key)) {
      const contractor: Contractor = {
        id: newAssetId('ctr'),
        companyId: tdc.id,
        companyName: cName,
        contactPerson: `${cName} Site Representative`,
        contractNumber: `TDC-RAK-${cName.replace(/[^A-Z0-9]/gi, '').slice(0, 6).toUpperCase()}`,
        notes: 'RAK Project contractor manpower vendor',
        active: true,
        createdAtUtc: nowIso,
        updatedAtUtc: nowIso,
      };
      await store.upsertContractor(contractor);
      contractorByName.set(key, contractor);
    }
  }

  // 5. Ensure Users + Employees for all entries (preserving existing records cleanly)
  const existingEmpByCode = new Map<string, EmployeeRecord>();
  const existingNationalHashes = new Set<string>();
  const existingEmpByUserId = new Map<string, EmployeeRecord>();
  for (const e of existingEmps) {
    if (e.employeeCode) existingEmpByCode.set(e.employeeCode.trim().toUpperCase(), e);
    if (e.nationalIdHash) existingNationalHashes.add(e.nationalIdHash);
    if (e.userId) existingEmpByUserId.set(e.userId, e);
  }

  const defaultUserPasswordHash = hashPassword('TdcUser@123');
  const userQueue: User[] = [];
  const empQueue: EmployeeRecord[] = [];
  const empRecordByCode = new Map<string, EmployeeRecord>(existingEmpByCode);

  for (const row of empRows) {
    const codeKey = row.employeeCode.toUpperCase();
    const isContractor = row.company.trim().toUpperCase() !== 'TDC';
    const contractor = isContractor ? contractorByName.get(row.company.trim().toLowerCase()) : undefined;
    const role = mapPositionToSystemRole(row.position, row.departmentRole, isContractor);

    const existingEmp = existingEmpByCode.get(codeKey);
    const existingUser = existingEmp
      ? await store.getUserById(existingEmp.userId)
      : await store.findUserByCompanyIdentifier(tdc.id, row.employeeCode);

    const cleanCodeSlug = row.employeeCode.toLowerCase().replace(/[^a-z0-9-]+/g, '');
    const domain = isContractor ? 'contractor.tdc-rak.sa' : 'tdc-rak.sa';
    let candidateEmail = existingUser?.email || `${slugEmailPart(row.fullName)}.${cleanCodeSlug}@${domain}`;
    if (!existingUser) {
      const taken = await store.findUserByEmail(candidateEmail);
      if (taken) {
        candidateEmail = `${cleanCodeSlug}.${uuidv7().slice(-6)}@${domain}`;
      }
    }

    const userId = existingUser?.id || uuidv7();
    const assignedProjectIds =
      role === 'ProjectManager' || role === 'ProjectAdmin' || role === 'ProjectITAdmin'
        ? [rakSite.id]
        : undefined;

    if (!existingUser) {
      const userObj: User = {
        id: userId,
        companyId: tdc.id,
        email: candidateEmail,
        employeeCode: row.employeeCode,
        fullName: row.fullName,
        passwordHash: defaultUserPasswordHash,
        role,
        ...(assignedProjectIds ? { assignedProjectIds } : {}),
        active: true,
        mustChangePassword: false,
        themePreference: 'system',
        createdAtUtc: nowIso,
      };
      userQueue.push(userObj);
    }

    if (!existingEmp && !existingEmpByUserId.has(userId)) {
      let natRaw = `RAK-${row.employeeCode}`;
      let natHash = cipher.searchHash(natRaw);
      while (existingNationalHashes.has(natHash)) {
        natRaw = `RAK-${row.employeeCode}-${uuidv7().slice(-4)}`;
        natHash = cipher.searchHash(natRaw);
      }
      existingNationalHashes.add(natHash);

      const mobRaw = `+96650${row.employeeCode.replace(/\D/g, '').padStart(7, '0').slice(-7)}`;
      const empObj: EmployeeRecord = {
        id: uuidv7(),
        companyId: tdc.id,
        userId,
        employeeCode: row.employeeCode,
        fullName: row.fullName,
        email: candidateEmail,
        role,
        ...(assignedProjectIds ? { assignedProjectIds } : {}),
        department: row.departmentRole || 'Operations',
        ...(row.position ? { jobTitle: row.position } : {}),
        workSiteId: rakSite.id,
        employeeType: isContractor ? 'Contractor' : 'TDC',
        ...(isContractor && contractor ? { contractorId: contractor.id } : {}),
        nationalIdEncrypted: cipher.encrypt(natRaw),
        nationalIdHash: natHash,
        nationalIdMasked: cipher.maskTail(natRaw, 4),
        mobileEncrypted: cipher.encrypt(mobRaw),
        mobileHash: cipher.searchHash(mobRaw),
        mobileMasked: cipher.maskTail(mobRaw, 4),
        consentRecordedAtUtc: nowIso,
        consentVersion: 'v1.0',
        retentionUntilUtc: retentionUntil,
        active: true,
        createdAtUtc: nowIso,
      };
      empQueue.push(empObj);
      empRecordByCode.set(codeKey, empObj);
    }
  }

  await runInBatches(userQueue, 25, async (u) => {
    await store.createUser(u);
  });
  await runInBatches(empQueue, 25, async (e) => {
    await store.createEmployee(e);
  });

  // 6. Seed Assets + Custodies from asset__821d20e7.txt
  const existingAssetByTag = new Map<string, AssetRecord>(
    existingAssets.map((a) => [a.tag.trim().toUpperCase(), a]),
  );
  const existingCustodies = await store.listAssetCustodies(tdc.id);
  const activeCustodyByAssetId = new Set<string>(
    existingCustodies.filter((c) => c.status === 'active').map((c) => c.assetId),
  );

  // Build fuzzy name index as secondary lookup fallback
  const empByLowerName = new Map<string, EmployeeRecord>();
  for (const e of empRecordByCode.values()) {
    empByLowerName.set(e.fullName.trim().toLowerCase(), e);
  }
  const defaultTdcCustodian =
    empRecordByCode.get('306786') ??
    empRecordByCode.get('537223') ??
    empRecordByCode.get('548822') ??
    Array.from(empRecordByCode.values()).find((e) => (e.employeeType ?? 'TDC') === 'TDC');

  const resolveEmp = (codeRaw: string, nameRaw: string): EmployeeRecord | undefined => {
    const cleanCode = extractEmployeeCodeFromToken(codeRaw) || codeRaw.trim().replace(/^SR-/i, '');
    if (cleanCode) {
      const hit = empRecordByCode.get(cleanCode.toUpperCase());
      if (hit) return hit;
    }
    const cleanName = nameRaw.trim().toLowerCase();
    if (cleanName) {
      const exact = empByLowerName.get(cleanName);
      if (exact) return exact;
      if (cleanName.includes('watter') || cleanName.includes('wattar')) {
        return empRecordByCode.get('600179');
      }
      if (cleanName.includes('javed')) {
        return empRecordByCode.get('600452');
      }
      for (const [k, v] of empByLowerName.entries()) {
        if (k.includes(cleanName) || cleanName.includes(k)) return v;
      }
    }
    return undefined;
  };

  const assetUpserts: AssetRecord[] = [];
  const custodyUpserts: AssetCustodyRecord[] = [];
  const statusHistoryUpserts: Parameters<typeof store.appendAssetStatusHistory>[0][] = [];

  let handoverSeq = Math.max(cfg.nextHandoverSeq || 1, 1);

  for (const row of assetRows) {
    if (existingAssetByTag.has(row.tag)) continue;

    const catKey = mapDeviceToCategoryKey(row.device);
    const cat = catByKey.get(catKey);
    const parsedSpecs = parseDeviceBrandModelSpecs(row.device, row.description);
    const condLower = row.conditionRaw.toLowerCase();
    const condition = condLower === 'old' ? 'Fair' : 'Good';

    const curLower = row.currentUserRaw.toLowerCase();
    const statusRawLower = row.assetStatusRaw.toLowerCase();
    const isStoreAsset =
      statusRawLower === 'ready to use' ||
      curLower === 'store' ||
      (!row.currentUserRaw && statusRawLower === 'un-deployable');

    const assetClass =
      row.categoryType.toLowerCase().includes('non') ? 'Non-movable' : cat?.defaultClass || 'Movable';
    const targetLocation =
      curLower.includes('asfalt') || curLower.includes('asphalt')
        ? locAsphalt
        : isStoreAsset
          ? locStore
          : locMain;

    // Resolve assignee and primary TDC custodian
    const holderEmp =
      resolveEmp(row.empIdRaw, row.assetUser) ??
      resolveEmp(row.currentUserRaw, row.currentUserRaw) ??
      resolveEmp(row.previousUser, '');

    const oracleHolderEmp =
      row.custodyNoteRaw && !row.custodyNoteRaw.toLowerCase().includes('oracle')
        ? resolveEmp(row.custodyNoteRaw, row.custodyNoteRaw)
        : undefined;

    const shouldDeploy = !isStoreAsset && Boolean(holderEmp || curLower.includes('asfalt'));
    const assetStatus = shouldDeploy ? 'Deployed' : 'In store';
    const purchaseValue = parseMoneyValue(row.valueRaw);

    const notesParts: string[] = [];
    if (row.conditionRaw) notesParts.push(`Original Condition: ${row.conditionRaw}`);
    if (row.assetStatusRaw) notesParts.push(`Sheet Status: ${row.assetStatusRaw}`);
    if (row.custodyNoteRaw) notesParts.push(`Oracle Custody: ${row.custodyNoteRaw}`);
    if (row.poNoDate) notesParts.push(`PO/Date: ${row.poNoDate}`);
    if (row.previousUser) notesParts.push(`Previous User: ${row.previousUser}`);
    if (parsedSpecs.simNumber) notesParts.push(`SIM: ${parsedSpecs.simNumber}`);

    const assetId = newAssetId('ast');
    const asset: AssetRecord = {
      id: assetId,
      companyId: tdc.id,
      tag: row.tag,
      description: row.description,
      categoryId: cat?.id || '',
      categoryKey: catKey,
      categoryName: cat?.nameEn || row.device || catKey,
      assetClass,
      brand: parsedSpecs.brand,
      model: parsedSpecs.model,
      serialNumber: row.serviceTag,
      oemSerialNumber: parsedSpecs.oemImei || '',
      specifications: {
        ...(parsedSpecs.processor ? { processor: parsedSpecs.processor } : {}),
        ...(parsedSpecs.ram ? { ram: parsedSpecs.ram } : {}),
        ...(parsedSpecs.storage ? { storage: parsedSpecs.storage } : {}),
        custom: {
          deviceType: row.device,
          ...(row.itemCode ? { itemCode: row.itemCode } : {}),
          ...(row.idCfNo ? { idCfNo: row.idCfNo } : {}),
          ...(row.poNoDate ? { poNoDate: row.poNoDate } : {}),
          ...(parsedSpecs.simNumber ? { simNumber: parsedSpecs.simNumber } : {}),
        },
      },
      condition,
      status: assetStatus,
      purchaseDate: '',
      purchaseValue,
      additionalCost: 0,
      currentBookValue: purchaseValue,
      vendor: parsedSpecs.brand,
      invoiceNumber: row.idCfNo || row.poNoDate,
      oracleRef: row.oracleAssetNo,
      warrantyStart: '',
      warrantyExpiry: '',
      projectId: rakSite.id,
      locationId: targetLocation.id,
      notes: notesParts.join(' | '),
      qrToken: generateQrToken(),
      qrDisabled: false,
      qrScanCount: 0,
      hasCustodyHistory: shouldDeploy,
      createdBy: 'system',
      createdByName: 'RAK Project Import',
      createdAtUtc: nowIso,
      updatedBy: 'system',
      updatedByName: 'RAK Project Import',
      updatedAtUtc: nowIso,
    };
    const flags = computeAssetFlags(asset, cfg, cat);
    asset.currentBookValue = flags.currentBookValue;
    assetUpserts.push(asset);

    statusHistoryUpserts.push({
      id: newAssetId('ash'),
      companyId: tdc.id,
      assetId: asset.id,
      fromStatus: '',
      toStatus: asset.status,
      toCondition: asset.condition,
      reason: 'Imported from TDC RAK Project register',
      changedBy: 'system',
      changedByName: 'RAK Project Import',
      changedAtUtc: nowIso,
    });

    if (shouldDeploy && !activeCustodyByAssetId.has(asset.id)) {
      let primaryTdc: EmployeeRecord | undefined;
      let secondaryEmp: EmployeeRecord | undefined;

      if (holderEmp && (holderEmp.employeeType ?? 'TDC') === 'TDC') {
        primaryTdc = holderEmp;
      } else if (holderEmp && holderEmp.employeeType === 'Contractor') {
        primaryTdc =
          oracleHolderEmp && (oracleHolderEmp.employeeType ?? 'TDC') === 'TDC'
            ? oracleHolderEmp
            : defaultTdcCustodian;
        secondaryEmp = holderEmp;
      } else {
        primaryTdc = defaultTdcCustodian;
      }

      if (primaryTdc) {
        const contractor =
          secondaryEmp?.contractorId
            ? existingContractors.find((c) => c.id === secondaryEmp.contractorId) ||
              Array.from(contractorByName.values()).find((c) => c.id === secondaryEmp.contractorId)
            : undefined;
        const handoverNumber = `HO-RAK-${String(handoverSeq).padStart(4, '0')}`;
        handoverSeq += 1;
        custodyUpserts.push({
          id: newAssetId('cst'),
          companyId: tdc.id,
          assetId: asset.id,
          assetTag: asset.tag,
          handoverNumber,
          status: 'active',
          primaryEmployeeId: primaryTdc.id,
          primaryEmployeeName: primaryTdc.fullName,
          primaryEmployeeCode: primaryTdc.employeeCode || '',
          primaryEmployeeType: 'TDC',
          ...(secondaryEmp
            ? {
                secondaryEmployeeId: secondaryEmp.id,
                secondaryEmployeeName: secondaryEmp.fullName,
                secondaryEmployeeCode: secondaryEmp.employeeCode || '',
                secondaryEmployeeType: secondaryEmp.employeeType ?? 'Contractor',
                ...(contractor ? { secondaryContractorId: contractor.id, secondaryContractorName: contractor.companyName } : {}),
              }
            : {}),
          projectId: rakSite.id,
          projectName: rakSite.name,
          locationId: targetLocation.id,
          locationName: targetLocation.name,
          deployDate: nowIso.slice(0, 10),
          note: [
            row.custodyNoteRaw ? `Oracle Custody: ${row.custodyNoteRaw}` : '',
            row.previousUser ? `Prev: ${row.previousUser}` : '',
          ]
            .filter(Boolean)
            .join(' | '),
          createdBy: 'system',
          createdByName: 'RAK Project Import',
          createdAtUtc: nowIso,
          updatedAtUtc: nowIso,
        });
      }
    }
  }

  cfg.nextHandoverSeq = Math.max(cfg.nextHandoverSeq || 1, handoverSeq);
  await store.saveAssetConfig(cfg);

  await runInBatches(assetUpserts, 25, async (a) => {
    await store.upsertAsset(a);
  });
  await runInBatches(custodyUpserts, 25, async (c) => {
    await store.upsertAssetCustody(c);
  });
  await runInBatches(statusHistoryUpserts, 25, async (sh) => {
    await store.appendAssetStatusHistory(sh);
  });

  if (assetUpserts.length > 0 || empQueue.length > 0) {
    await store.appendAssetActivity({
      id: newAssetId('act'),
      companyId: tdc.id,
      assetId: assetUpserts[0]?.id || 'tdc-rak-import',
      assetTag: 'TDC-RAK',
      action: 'assets.imported_rak_register',
      summary: `Seeded RAK Project under TDC: ${empQueue.length} employee profile(s), ${assetUpserts.length} asset(s), ${custodyUpserts.length} custody assignment(s)`,
      actorUserId: 'system',
      actorName: 'RAK Project Import',
      actorRole: 'SuperAdmin',
      createdAtUtc: nowIso,
    });
  }

  return {
    seeded: true,
    usersCreated: userQueue.length,
    employeesCreated: empQueue.length,
    assetsCreated: assetUpserts.length,
    custodiesCreated: custodyUpserts.length,
  };
}
