import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Building2,
  CalendarClock,
  CheckSquare,
  Database,
  Download,
  FolderLock,
  Mail,
  MapPin,
  PackageCheck,
  Palette,
  Phone,
  Shield,
  SlidersHorizontal,
  Smartphone,
} from 'lucide-react';
import { api } from '../api/client';
import { composePublicAppUrl } from '../../shared/base-path';
import { appPublicUrl, getApiBaseUrl, getBasePath } from '../config/runtime';
import { CompanyLogo } from '../components/CompanyLogo';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { QrCodeMatrix } from '../components/QrCodeMatrix';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
import { LayeredPage, type LayeredSectionItem } from '../components/ui/LayeredPage';
import { translations, type Lang } from '../i18n/translations';
import type {
  Company,
  CompanyTemplate,
  DatabaseConfigState,
  DbAdapterKind,
  EarlyCheckoutReasonMode,
  MobileAppInfoDTO,
  ModuleDescriptor,
  Principal,
  PunchChannel,
  TestResult,
  WorkSite,
} from '../types/api';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  company: Company;
  modules: ModuleDescriptor[];
  workSites?: WorkSite[];
  section?: 'profile' | 'email';
  initialSectionId?: string | null;
  onNavigate?: (path: string) => void;
  onUpdated: (switchCompanyId?: string) => void;
}

const ALL_WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const ALLOWED_LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/svg+xml']);
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[+\d\s()-]{5,32}$/;

const DEFAULT_ONBOARDING_SECTIONS = {
  photo: true,
  namesEnAr: true,
  personalDetails: true,
  emergencyContact: true,
  jobDetails: true,
  idDocument: true,
  customFields: true,
};

const EDITABLE_COMPANY_SECTIONS = new Set([
  'general',
  'contacts',
  'working-hours',
  'attendance-rules',
  'branding',
  'email',
  'document-vault',
  'security',
  'feature-switches',
]);

export function CompanySettingsPage({
  lang,
  user,
  company,
  modules,
  workSites = [],
  section = 'profile',
  initialSectionId,
  onNavigate,
  onUpdated,
}: Props) {
  const t = translations[lang];
  const isAr = lang === 'ar';

  const isSuperAdmin = user.role === 'SuperAdmin';
  const canEditSettings = user.permissions.includes('*') || user.permissions.includes('companies:settings');

  // Profile fields
  const [name, setName] = useState(company.name);
  const [nameAr, setNameAr] = useState(company.nameAr || '');
  const [companyCode, setCompanyCode] = useState(company.code || '');
  const [appName, setAppName] = useState(company.appName || 'Workspace');
  const [workSiteLabel, setWorkSiteLabel] = useState(company.workSiteLabel || 'Project');
  const [registrationNumber, setRegistrationNumber] = useState(company.registrationNumber || '');
  const [address, setAddress] = useState(company.address || '');
  const [contactEmail, setContactEmail] = useState(company.contactEmail || '');
  const [contactPhone, setContactPhone] = useState(company.contactPhone || '');

  // Configuration fields
  const [defaultTimezone, setDefaultTimezone] = useState(company.defaultTimezone);
  const [defaultLanguage, setDefaultLanguage] = useState<'en' | 'ar'>(company.defaultLanguage || 'en');
  const [weekendDays, setWeekendDays] = useState<string[]>(company.weekendDays);
  const [retentionDays, setRetentionDays] = useState(String(company.retentionDays));
  const [locationRetentionDays, setLocationRetentionDays] = useState(String(company.locationRetentionDays ?? 30));
  const [locationTrackingEnabled, setLocationTrackingEnabled] = useState<boolean>(
    company.locationTrackingEnabled !== false,
  );
  const [employeeIdFormat, setEmployeeIdFormat] = useState(company.onboardingConfig?.employeeIdFormat || 'EMP-{SEQ4}');
  const [onboardingSections, setOnboardingSections] = useState(
    company.onboardingConfig?.sections ?? DEFAULT_ONBOARDING_SECTIONS,
  );
  const [enabledModules, setEnabledModules] = useState<string[]>(company.enabledModules);
  const [hideSoonBadges, setHideSoonBadges] = useState<boolean>(Boolean(company.hideSoonBadges));
  const [shiftStart, setShiftStart] = useState(company.defaultShift?.startLocal || '08:30');
  const [shiftEnd, setShiftEnd] = useState(company.defaultShift?.endLocal || '17:00');
  const [graceMinutes, setGraceMinutes] = useState(String(company.defaultShift?.graceMinutes ?? 10));
  const [allowEmail, setAllowEmail] = useState(company.signInPolicy?.allowEmail ?? true);
  const [allowEmployeeId, setAllowEmployeeId] = useState(company.signInPolicy?.allowEmployeeId ?? true);
  const [minPwdLen, setMinPwdLen] = useState(String(company.signInPolicy?.minPasswordLength ?? 10));
  const [chinCropRatio, setChinCropRatio] = useState(String(company.photoSettings?.chinCropRatio ?? 0.7));
  const [requireHrApproval, setRequireHrApproval] = useState(Boolean(company.photoSettings?.requireHrApproval));
  const [approvalStages, setApprovalStages] = useState<'1' | '2'>(
    company.attendanceWorkflow?.approvalStages === 1 ? '1' : '2',
  );
  const [fieldActivityApprover, setFieldActivityApprover] = useState<'ProjectManager' | 'ProjectAdmin' | 'HR'>(
    company.attendanceWorkflow?.fieldActivityApprover || 'ProjectManager',
  );
  const [earlyCheckoutReasonMode, setEarlyCheckoutReasonMode] = useState<EarlyCheckoutReasonMode>(
    company.earlyCheckoutReasonMode || 'never',
  );
  const [appealMaxDaysBack, setAppealMaxDaysBack] = useState<string>(
    String(company.appealMaxDaysBack ?? 7),
  );
  const [appealTwoStageApproval, setAppealTwoStageApproval] = useState<boolean>(
    company.appealTwoStageApproval !== false,
  );
  const [allowedPunchSources, setAllowedPunchSources] = useState<PunchChannel[]>(
    company.allowedPunchSources?.length ? company.allowedPunchSources : ['web', 'mobile', 'qr'],
  );
  const [allowFutureBulkAttendance, setAllowFutureBulkAttendance] = useState<boolean>(
    Boolean(company.allowFutureBulkAttendance),
  );
  const [allowEmulatorPunches, setAllowEmulatorPunches] = useState<boolean>(
    Boolean(company.allowEmulatorPunches),
  );

  // Email (SMTP) settings fields
  const [emailEnabled, setEmailEnabled] = useState(Boolean(company.emailSettings?.enabled));
  const [emailHost, setEmailHost] = useState(company.emailSettings?.host || '');
  const [emailPort, setEmailPort] = useState(String(company.emailSettings?.port || 587));
  const [emailUsername, setEmailUsername] = useState(company.emailSettings?.username || '');
  const [emailFrom, setEmailFrom] = useState(company.emailSettings?.fromEmail || '');
  const [emailTls, setEmailTls] = useState(company.emailSettings?.useTls !== false);
  const [emailPasswordInput, setEmailPasswordInput] = useState('');

  // Active section tracking inside LayeredPage
  const [activeLayerId, setActiveLayerId] = useState<string | null>(() => {
    if (initialSectionId !== undefined) return initialSectionId;
    return section === 'email' ? 'email' : null;
  });

  // Logo upload & feedback state
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [qrCopied, setQrCopied] = useState(false);

  // Mobile packaging & Hosted PUBLIC_APP_URL state
  const [mobileInfo, setMobileInfo] = useState<MobileAppInfoDTO | null>(null);
  const [publicUrlInput, setPublicUrlInput] = useState('');
  const [buildingMobileZip, setBuildingMobileZip] = useState(false);
  const [mobileBuildError, setMobileBuildError] = useState<string | null>(null);
  const [mobileBuildNotice, setMobileBuildNotice] = useState<string | null>(null);
  const [downloadUrlCopied, setDownloadUrlCopied] = useState(false);

  // SuperAdmin Database Engine & Connection state
  const [dbState, setDbState] = useState<DatabaseConfigState | null>(null);
  const [dbAdapter, setDbAdapter] = useState<DbAdapterKind>('mongo');
  const [mongoDb, setMongoDb] = useState('ASmart');
  const [mongoUri, setMongoUri] = useState('');
  const [mysqlHost, setMysqlHost] = useState('');
  const [mysqlPort, setMysqlPort] = useState('3306');
  const [mysqlDatabase, setMysqlDatabase] = useState('time_db');
  const [mysqlUser, setMysqlUser] = useState('');
  const [mysqlPassword, setMysqlPassword] = useState('');
  const [dbTesting, setDbTesting] = useState(false);
  const [dbSwitching, setDbSwitching] = useState(false);
  const [dbTestResult, setDbTestResult] = useState<TestResult | null>(null);

  const importRef = useRef<HTMLInputElement | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  function syncFormFromCompany(c: Company) {
    setName(c.name);
    setNameAr(c.nameAr || '');
    setCompanyCode(c.code || '');
    setAppName(c.appName || 'Workspace');
    setWorkSiteLabel(c.workSiteLabel || 'Project');
    setRegistrationNumber(c.registrationNumber || '');
    setAddress(c.address || '');
    setContactEmail(c.contactEmail || '');
    setContactPhone(c.contactPhone || '');
    setDefaultTimezone(c.defaultTimezone);
    setDefaultLanguage(c.defaultLanguage || 'en');
    setWeekendDays(c.weekendDays);
    setRetentionDays(String(c.retentionDays));
    setLocationRetentionDays(String(c.locationRetentionDays ?? 30));
    setLocationTrackingEnabled(c.locationTrackingEnabled !== false);
    setEmployeeIdFormat(c.onboardingConfig?.employeeIdFormat || 'EMP-{SEQ4}');
    setOnboardingSections(c.onboardingConfig?.sections ?? DEFAULT_ONBOARDING_SECTIONS);
    setEnabledModules(c.enabledModules);
    setHideSoonBadges(Boolean(c.hideSoonBadges));
    setShiftStart(c.defaultShift?.startLocal || '08:30');
    setShiftEnd(c.defaultShift?.endLocal || '17:00');
    setGraceMinutes(String(c.defaultShift?.graceMinutes ?? 10));
    setAllowEmail(c.signInPolicy?.allowEmail ?? true);
    setAllowEmployeeId(c.signInPolicy?.allowEmployeeId ?? true);
    setMinPwdLen(String(c.signInPolicy?.minPasswordLength ?? 10));
    setChinCropRatio(String(c.photoSettings?.chinCropRatio ?? 0.7));
    setRequireHrApproval(Boolean(c.photoSettings?.requireHrApproval));
    setApprovalStages(c.attendanceWorkflow?.approvalStages === 1 ? '1' : '2');
    setFieldActivityApprover(c.attendanceWorkflow?.fieldActivityApprover || 'ProjectManager');
    setEarlyCheckoutReasonMode(c.earlyCheckoutReasonMode || 'never');
    setAppealMaxDaysBack(String(c.appealMaxDaysBack ?? 7));
    setAppealTwoStageApproval(c.appealTwoStageApproval !== false);
    setAllowedPunchSources(c.allowedPunchSources?.length ? c.allowedPunchSources : ['web', 'mobile', 'qr']);
    setAllowFutureBulkAttendance(Boolean(c.allowFutureBulkAttendance));
    setAllowEmulatorPunches(Boolean(c.allowEmulatorPunches));
    setEmailEnabled(Boolean(c.emailSettings?.enabled));
    setEmailHost(c.emailSettings?.host || '');
    setEmailPort(String(c.emailSettings?.port || 587));
    setEmailUsername(c.emailSettings?.username || '');
    setEmailFrom(c.emailSettings?.fromEmail || '');
    setEmailTls(c.emailSettings?.useTls !== false);
    setEmailPasswordInput('');
  }

  useEffect(() => {
    if (user.role !== 'SuperAdmin') return;
    api
      .getDatabaseConfig()
      .then((res) => {
        setDbState(res);
        setDbAdapter(res.config.dbAdapter);
        setMongoDb(res.config.mongoDb || 'ASmart');
        setMysqlHost(res.config.mysqlHost || '');
        setMysqlPort(String(res.config.mysqlPort || 3306));
        setMysqlDatabase(res.config.mysqlDatabase || 'time_db');
        setMysqlUser(res.config.mysqlUser || '');
      })
      .catch(() => undefined);
  }, [user.role]);

  useEffect(() => {
    let active = true;
    api
      .mobileAppInfo()
      .then((res) => {
        if (!active) return;
        setMobileInfo(res);
        setPublicUrlInput((prev) => prev || res.publicAppUrl || 'https://tdc-work.ai.studio');
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    syncFormFromCompany(company);
  }, [company]);

  useEffect(() => {
    if (initialSectionId !== undefined) {
      setActiveLayerId(initialSectionId);
    } else if (section === 'email') {
      setActiveLayerId('email');
    }
  }, [initialSectionId, section]);

  useEffect(() => {
    return () => {
      if (logoPreviewUrl && logoPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(logoPreviewUrl);
      }
    };
  }, [logoPreviewUrl]);

  const isDirty = useMemo(() => {
    const normalizeList = (arr: string[]) => [...arr].sort().join('|');
    const cSections = company.onboardingConfig?.sections ?? DEFAULT_ONBOARDING_SECTIONS;
    const cSources = company.allowedPunchSources?.length ? company.allowedPunchSources : ['web', 'mobile', 'qr'];
    return (
      name !== company.name ||
      nameAr !== (company.nameAr || '') ||
      companyCode !== (company.code || '') ||
      appName !== (company.appName || 'Workspace') ||
      workSiteLabel !== (company.workSiteLabel || 'Project') ||
      registrationNumber !== (company.registrationNumber || '') ||
      address !== (company.address || '') ||
      contactEmail !== (company.contactEmail || '') ||
      contactPhone !== (company.contactPhone || '') ||
      defaultTimezone !== company.defaultTimezone ||
      defaultLanguage !== (company.defaultLanguage || 'en') ||
      normalizeList(weekendDays) !== normalizeList(company.weekendDays) ||
      retentionDays !== String(company.retentionDays) ||
      locationRetentionDays !== String(company.locationRetentionDays ?? 30) ||
      locationTrackingEnabled !== (company.locationTrackingEnabled !== false) ||
      employeeIdFormat !== (company.onboardingConfig?.employeeIdFormat || 'EMP-{SEQ4}') ||
      JSON.stringify(onboardingSections) !== JSON.stringify(cSections) ||
      normalizeList(enabledModules) !== normalizeList(company.enabledModules) ||
      hideSoonBadges !== Boolean(company.hideSoonBadges) ||
      shiftStart !== (company.defaultShift?.startLocal || '08:30') ||
      shiftEnd !== (company.defaultShift?.endLocal || '17:00') ||
      graceMinutes !== String(company.defaultShift?.graceMinutes ?? 10) ||
      allowEmail !== (company.signInPolicy?.allowEmail ?? true) ||
      allowEmployeeId !== (company.signInPolicy?.allowEmployeeId ?? true) ||
      minPwdLen !== String(company.signInPolicy?.minPasswordLength ?? 10) ||
      chinCropRatio !== String(company.photoSettings?.chinCropRatio ?? 0.7) ||
      requireHrApproval !== Boolean(company.photoSettings?.requireHrApproval) ||
      approvalStages !== (company.attendanceWorkflow?.approvalStages === 1 ? '1' : '2') ||
      fieldActivityApprover !== (company.attendanceWorkflow?.fieldActivityApprover || 'ProjectManager') ||
      earlyCheckoutReasonMode !== (company.earlyCheckoutReasonMode || 'never') ||
      appealMaxDaysBack !== String(company.appealMaxDaysBack ?? 7) ||
      appealTwoStageApproval !== (company.appealTwoStageApproval !== false) ||
      normalizeList(allowedPunchSources) !== normalizeList(cSources) ||
      allowFutureBulkAttendance !== Boolean(company.allowFutureBulkAttendance) ||
      allowEmulatorPunches !== Boolean(company.allowEmulatorPunches) ||
      emailEnabled !== Boolean(company.emailSettings?.enabled) ||
      emailHost !== (company.emailSettings?.host || '') ||
      emailPort !== String(company.emailSettings?.port || 587) ||
      emailUsername !== (company.emailSettings?.username || '') ||
      emailFrom !== (company.emailSettings?.fromEmail || '') ||
      emailTls !== (company.emailSettings?.useTls !== false) ||
      emailPasswordInput !== ''
    );
  }, [
    name,
    nameAr,
    companyCode,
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
    employeeIdFormat,
    onboardingSections,
    enabledModules,
    hideSoonBadges,
    shiftStart,
    shiftEnd,
    graceMinutes,
    allowEmail,
    allowEmployeeId,
    minPwdLen,
    chinCropRatio,
    requireHrApproval,
    approvalStages,
    fieldActivityApprover,
    earlyCheckoutReasonMode,
    appealMaxDaysBack,
    appealTwoStageApproval,
    allowedPunchSources,
    allowFutureBulkAttendance,
    allowEmulatorPunches,
    emailEnabled,
    emailHost,
    emailPort,
    emailUsername,
    emailFrom,
    emailTls,
    emailPasswordInput,
    company,
  ]);

  function toggleWeekday(day: string) {
    setWeekendDays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]));
  }

  function toggleModule(modId: string) {
    if (modId === 'companies' || modId === 'auth') return;
    setEnabledModules((prev) => (prev.includes(modId) ? prev.filter((m) => m !== modId) : [...prev, modId]));
  }

  function validateForm(): Record<string, string> {
    const errs: Record<string, string> = {};
    const cleanName = name.trim();
    if (cleanName.length < 2 || cleanName.length > 120) {
      errs.name = 'Company English name must be 2 to 120 characters.';
    }
    if (nameAr.trim().length > 120) {
      errs.nameAr = 'Company Arabic name must be 120 characters or fewer.';
    }
    if (registrationNumber.trim().length > 80) {
      errs.registrationNumber = 'Registration number must be 80 characters or fewer.';
    }
    if (address.trim().length > 300) {
      errs.address = 'Address must be 300 characters or fewer.';
    }
    const cleanEmail = contactEmail.trim();
    if (cleanEmail && !EMAIL_RE.test(cleanEmail)) {
      errs.contactEmail = 'Please enter a valid contact email address.';
    }
    const cleanPhone = contactPhone.trim();
    if (cleanPhone && (!PHONE_RE.test(cleanPhone) || cleanPhone.replace(/\D/g, '').length < 5)) {
      errs.contactPhone = 'Contact phone must contain 5 to 32 valid phone characters.';
    }
    if (isSuperAdmin) {
      const cleanCode = companyCode.trim().toUpperCase();
      const unchangedSeededTdc = cleanCode === 'TDC' && company.code === 'TDC';
      if (cleanCode && !unchangedSeededTdc && !/^[A-Z]{4,5}$/.test(cleanCode)) {
        errs.companyCode = 'Company code must be 4 or 5 uppercase English letters (A–Z).';
      }
      if (cleanCode === 'DEMO' && !company.isDemo) {
        errs.companyCode = 'DEMO is reserved exclusively for the demo company.';
      }
      const cleanApp = appName.trim();
      if (cleanApp.length < 2 || cleanApp.length > 60) {
        errs.appName = 'Application name must be 2 to 60 characters.';
      }
      const cleanWsLabel = workSiteLabel.trim();
      if (cleanWsLabel.length < 2 || cleanWsLabel.length > 40) {
        errs.workSiteLabel = 'Work site label must be 2 to 40 characters.';
      }
    }
    const retNum = Number(retentionDays);
    if (!Number.isFinite(retNum) || retNum < 30 || retNum > 36500) {
      errs.retentionDays = 'Data retention must be between 30 and 36,500 days.';
    }
    const cropNum = Number(chinCropRatio);
    if (!Number.isFinite(cropNum) || cropNum < 0.25 || cropNum > 1.5) {
      errs.chinCropRatio = 'Chin-to-chest crop ratio must be between 0.25 and 1.50.';
    }
    return errs;
  }

  async function handleLogoSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);

    if (file.type && !ALLOWED_LOGO_TYPES.has(file.type.toLowerCase()) && !file.name.toLowerCase().endsWith('.svg')) {
      setError('Unsupported file type. Allowed formats: PNG, JPG, WebP, or SVG.');
      return;
    }
    if (file.size === 0 || file.size > MAX_LOGO_BYTES) {
      setError('Logo file size must not exceed 2 MB.');
      return;
    }

    const preview = URL.createObjectURL(file);
    setLogoPreviewUrl(preview);
    setLogoUploading(true);
    try {
      await api.uploadCompanyLogo(company.id, file);
      setNotice(t.logoUpdated);
      setLogoPreviewUrl(null);
      onUpdated();
    } catch (err) {
      setLogoPreviewUrl(null);
      setError(err instanceof Error ? err.message : 'Failed to upload company logo');
    } finally {
      setLogoUploading(false);
    }
  }

  async function handleRemoveLogo() {
    setError(null);
    setNotice(null);
    setLogoUploading(true);
    try {
      await api.removeCompanyLogo(company.id);
      setLogoPreviewUrl(null);
      setNotice(t.logoRemoved);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove company logo');
    } finally {
      setLogoUploading(false);
    }
  }

  function handleCancel() {
    syncFormFromCompany(company);
    setFieldErrors({});
    setError(null);
    setNotice(null);
  }

  async function saveCompanySettings(): Promise<boolean> {
    setError(null);
    setNotice(null);
    const errs = validateForm();
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) {
      setError(isAr ? 'يرجى تصحيح الحقول المحددة قبل الحفظ.' : 'Please fix the highlighted fields before saving.');
      return false;
    }

    setSaving(true);
    try {
      await api.updateCompanySettings(company.id, {
        name: name.trim(),
        nameAr: nameAr.trim(),
        ...(isSuperAdmin
          ? {
              ...(companyCode.trim() ? { code: companyCode.trim().toUpperCase() } : {}),
              appName: appName.trim(),
              workSiteLabel: workSiteLabel.trim(),
            }
          : {}),
        registrationNumber: registrationNumber.trim(),
        address: address.trim(),
        contactEmail: contactEmail.trim(),
        contactPhone: contactPhone.trim(),
        defaultTimezone,
        defaultLanguage,
        weekendDays,
        retentionDays: Number(retentionDays),
        locationRetentionDays: Math.max(1, Number(locationRetentionDays) || 30),
        locationTrackingEnabled,
        enabledModules,
        defaultShift: {
          startLocal: shiftStart,
          endLocal: shiftEnd,
          graceMinutes: Math.max(0, Number(graceMinutes) || 0),
        },
        signInPolicy: {
          ...company.signInPolicy,
          allowEmail,
          allowEmployeeId,
          minPasswordLength: Math.max(8, Number(minPwdLen) || 10),
          ssoStatus: 'coming_soon',
        },
        onboardingConfig: {
          employeeIdFormat: employeeIdFormat.trim() || 'EMP-{SEQ4}',
          sections: onboardingSections,
          customFieldDefinitions: company.onboardingConfig?.customFieldDefinitions || [],
        },
        photoSettings: {
          chinCropRatio: Number(chinCropRatio) || 0.7,
          chinCropRationale:
            company.photoSettings?.chinCropRationale ||
            '0.70 corresponds to ~15 cm below the chin divided by ~21.5 cm average adult head height.',
          requireHrApproval,
        },
        attendanceWorkflow: {
          approvalStages: approvalStages === '1' ? 1 : 2,
          fieldActivityApprover,
        },
        earlyCheckoutReasonMode,
        appealMaxDaysBack: Math.min(90, Math.max(1, Number(appealMaxDaysBack) || 7)),
        appealTwoStageApproval,
        allowedPunchSources: allowedPunchSources.length > 0 ? allowedPunchSources : ['mobile'],
        allowFutureBulkAttendance,
        allowEmulatorPunches,
        emailSettings: {
          enabled: emailEnabled,
          provider: company.emailSettings?.provider || 'smtp',
          host: emailHost.trim(),
          port: Number(emailPort) || 587,
          username: emailUsername.trim(),
          fromEmail: emailFrom.trim(),
          useTls: emailTls,
          hasPassword: Boolean(emailPasswordInput.trim() || company.emailSettings?.hasPassword),
        },
        hideSoonBadges,
      });
      setFieldErrors({});
      setEmailPasswordInput('');
      setNotice(t.profileSaved);
      onUpdated();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save company profile');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleExportTemplate() {
    setError(null);
    try {
      const tpl = await api.exportCompanyTemplate(company.id);
      const blob = new Blob([JSON.stringify(tpl, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `company-${company.slug}-template.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export template');
    }
  }

  function handleImportTemplate(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}')) as CompanyTemplate;
        await api.importCompanyTemplate(company.id, parsed);
        setNotice(t.templateImported);
        onUpdated();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to import template');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  async function handleTestDatabase() {
    setDbTesting(true);
    setDbTestResult(null);
    setError(null);
    try {
      const res = await api.testDatabaseConfig({
        adapter: dbAdapter,
        mongoDb: mongoDb.trim() || undefined,
        mongoUri: mongoUri.trim() || undefined,
        mysqlHost: mysqlHost.trim() || undefined,
        mysqlPort: Number(mysqlPort) || 3306,
        mysqlDatabase: mysqlDatabase.trim() || undefined,
        mysqlUser: mysqlUser.trim() || undefined,
        mysqlPassword: mysqlPassword || undefined,
      });
      setDbTestResult(res);
    } catch (err) {
      setDbTestResult({ ok: false, message: err instanceof Error ? err.message : 'Database test failed' });
    } finally {
      setDbTesting(false);
    }
  }

  async function handleApplyDatabase() {
    setDbSwitching(true);
    setDbTestResult(null);
    setError(null);
    setNotice(null);
    try {
      const res = await api.applyDatabaseConfig({
        adapter: dbAdapter,
        mongoDb: mongoDb.trim() || undefined,
        mongoUri: mongoUri.trim() || undefined,
        mysqlHost: mysqlHost.trim() || undefined,
        mysqlPort: Number(mysqlPort) || 3306,
        mysqlDatabase: mysqlDatabase.trim() || undefined,
        mysqlUser: mysqlUser.trim() || undefined,
        mysqlPassword: mysqlPassword || undefined,
      });
      setDbState(res);
      setMongoUri('');
      setMysqlPassword('');
      setDbTestResult({ ok: true, message: res.message || `Active database switched to ${res.activeAdapter}` });
      onUpdated(res.activeCompanyId);
    } catch (err) {
      setDbTestResult({ ok: false, message: err instanceof Error ? err.message : 'Database switch failed' });
    } finally {
      setDbSwitching(false);
    }
  }

  const hasLogo = Boolean(logoPreviewUrl || company.logoUrl || company.logoDataUrl);
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const apiBaseOverride = getApiBaseUrl();
  const publicBaseInput = mobileInfo?.publicAppUrl || publicUrlInput.trim() || 'https://tdc-work.ai.studio' || origin;
  const resolvedPublicBase = composePublicAppUrl(publicBaseInput, getBasePath()) || appPublicUrl('/').replace(/\/+$/, '');
  const codeParam = company.code || company.slug;
  const mobileOnboardingUrl = apiBaseOverride
    ? `${apiBaseOverride}/api/v1/mobile/config${codeParam ? `?companyCode=${encodeURIComponent(codeParam)}` : ''}`
    : `${resolvedPublicBase}/api/v1/mobile/config${codeParam ? `?companyCode=${encodeURIComponent(codeParam)}` : ''}`;
  const mobileDownloadFullUrl = appPublicUrl('/download', publicBaseInput);

  async function handleCopyMobileUrl() {
    try {
      await navigator.clipboard.writeText(mobileOnboardingUrl);
      setQrCopied(true);
      setTimeout(() => setQrCopied(false), 2000);
    } catch {
      setNotice(mobileOnboardingUrl);
    }
  }

  async function handleCopyDownloadUrl() {
    try {
      await navigator.clipboard.writeText(mobileDownloadFullUrl);
      setDownloadUrlCopied(true);
      setTimeout(() => setDownloadUrlCopied(false), 2000);
    } catch {
      setMobileBuildNotice(mobileDownloadFullUrl);
    }
  }

  async function handleBuildMobilePackage() {
    setMobileBuildError(null);
    setMobileBuildNotice(null);
    const trimmed = publicUrlInput.trim() || 'https://tdc-work.ai.studio';
    setBuildingMobileZip(true);
    try {
      const built = await api.buildMobilePackage(trimmed);
      const fresh = await api.mobileAppInfo().catch(() => null);
      if (fresh) {
        setMobileInfo(fresh);
        setPublicUrlInput(fresh.publicAppUrl || built.publicAppUrl);
      } else {
        setPublicUrlInput(built.publicAppUrl);
      }
      setMobileBuildNotice(
        isAr
          ? `تم حفظ عنوان الاستضافة العام (${built.publicAppUrl}) وتحديث إعدادات التطبيق.`
          : `Saved PUBLIC_APP_URL (${built.publicAppUrl}) and updated mobile app settings.`,
      );
    } catch (err) {
      setMobileBuildError(err instanceof Error ? err.message : 'Failed to save PUBLIC_APP_URL');
    } finally {
      setBuildingMobileZip(false);
    }
  }

  if (wizardOpen) {
    return (
      <Card title={t.addCompanyWizard}>
        <OnboardingWizard
          mode="add-company"
          lang={lang}
          modules={modules}
          onCancel={() => setWizardOpen(false)}
          onCompleted={({ company: created }) => {
            setWizardOpen(false);
            onUpdated(created.id);
          }}
        />
      </Card>
    );
  }

  const sectionsList: LayeredSectionItem[] = useMemo(() => {
    const generalOk = Boolean(name.trim() && (address.trim() || registrationNumber.trim()));
    const contactsOk = Boolean(contactEmail.trim() || contactPhone.trim());
    const emailOk = emailEnabled && Boolean(emailHost.trim() && emailFrom.trim());
    const sitesCount = workSites.length;

    return [
      {
        id: 'general',
        title: isAr ? 'معلومات الشركة والهوية' : 'General',
        summary: isAr
          ? 'الاسم، الشعار، السجل التجاري، العنوان، والقوالب.'
          : 'Company name, logo, legal and tax details, and address.',
        icon: <Building2 size={18} />,
        status: {
          label: generalOk ? (isAr ? 'مكتمل' : 'Complete') : isAr ? 'بحاجة للمراجعة' : 'Needs attention',
          tone: generalOk ? 'success' : 'warning',
        },
        tabs: [
          { id: 'identity', label: isAr ? 'الهوية والعنوان' : 'Identity & Legal' },
          { id: 'templates', label: isAr ? 'القوالب والإعداد' : 'Templates & Setup' },
        ],
      },
      {
        id: 'contacts',
        title: isAr ? 'جهات الاتصال' : 'Contacts',
        summary: isAr
          ? 'البريد الإلكتروني الرسمي ورقم هاتف الشركة.'
          : 'Primary company contact email and phone number.',
        icon: <Phone size={18} />,
        status: {
          label: contactsOk ? (isAr ? 'مكتمل' : 'Complete') : isAr ? 'غير مكتمل' : 'Needs attention',
          tone: contactsOk ? 'success' : 'warning',
        },
      },
      {
        id: 'working-hours',
        title: isAr ? 'ساعات العمل والتقويم' : 'Working hours and calendar',
        summary: isAr
          ? 'المنطقة الزمنية، الوردية الافتراضية، وفترة السماح وعطلة نهاية الأسبوع.'
          : `${defaultTimezone} · ${shiftStart}–${shiftEnd} (${weekendDays.length} weekend days)`,
        icon: <CalendarClock size={18} />,
        status: {
          label: isAr ? 'مكتمل' : 'Complete',
          tone: 'success',
        },
      },
      {
        id: 'work-sites',
        title: isAr ? 'المشاريع ومواقع العمل' : 'Work sites',
        summary: isAr
          ? `${sitesCount} مشروع / موقع عمل مسجل حالياً.`
          : `${sitesCount} work ${workSiteLabel.toLowerCase()}${sitesCount === 1 ? '' : 's'} currently configured.`,
        icon: <MapPin size={18} />,
        status: {
          label:
            sitesCount > 0 || company.isDemo
              ? isAr
                ? `${sitesCount} مواقع`
                : `${sitesCount} active`
              : isAr
                ? 'لا توجد مشاريع بعد'
                : 'No projects yet',
          tone: sitesCount > 0 || company.isDemo ? 'success' : 'neutral',
        },
      },
      {
        id: 'attendance-rules',
        title: isAr ? 'قواعد الحضور والصور' : 'Attendance rules',
        summary: isAr
          ? 'مراحل الاعتماد، قنوات البصمة، الاستئنافات، تتبع الموقع، وصور الموظفين.'
          : 'Approval workflow, punch channels, appeals, GPS tracking, and photo verification.',
        icon: <SlidersHorizontal size={18} />,
        status: {
          label: isAr ? `${approvalStages} مرحلة` : `${approvalStages}-stage workflow`,
          tone: 'success',
        },
        tabs: [
          { id: 'workflow', label: isAr ? 'الاعتمادات والقنوات' : 'Workflow & Channels' },
          { id: 'location-photo', label: isAr ? 'الموقع الجغرافي والصور' : 'Location & Photo Rules' },
        ],
      },
      {
        id: 'branding',
        title: isAr ? 'العلامة التجارية واللغة' : 'Branding and theme',
        summary: isAr
          ? 'اسم التطبيق، اللغة الافتراضية، وإعدادات المظهر.'
          : `${appName} · Default ${defaultLanguage.toUpperCase()}`,
        icon: <Palette size={18} />,
        status: {
          label: isAr ? 'مكتمل' : 'Complete',
          tone: 'success',
        },
      },
      {
        id: 'email',
        title: isAr ? 'البريد الإلكتروني (SMTP)' : 'Email (SMTP)',
        summary: isAr
          ? 'خادم إرسال التنبيهات والدعوات عبر البريد الإلكتروني.'
          : 'Outgoing SMTP relay for invitations, alerts, and notifications.',
        icon: <Mail size={18} />,
        status: {
          label: emailOk
            ? isAr
              ? 'مفعّل'
              : 'Complete'
            : emailEnabled
              ? isAr
                ? 'بيانات ناقصة'
                : 'Needs attention'
              : isAr
                ? 'غير مفعّل'
                : 'Disabled',
          tone: emailOk ? 'success' : emailEnabled ? 'warning' : 'neutral',
        },
      },
      {
        id: 'document-vault',
        title: isAr ? 'خزنة المستندات' : 'Document Vault',
        summary: isAr
          ? 'الربط مع التخزين السحابي وحفظ مستندات الموظفين والأصول.'
          : 'External storage connector for employee & asset files.',
        icon: <FolderLock size={18} />,
        status: {
          label:
            company.featureFlags?.documentVault === false
              ? isAr
                ? 'معطّل'
                : 'Disabled'
              : isAr
                ? 'مفعّل'
                : 'Enabled',
          tone: company.featureFlags?.documentVault === false ? 'neutral' : 'success',
        },
      },
      {
        id: 'data-connections',
        title: isAr ? 'اتصالات البيانات' : 'Data connections',
        summary: isAr
          ? 'محرك قاعدة البيانات النشط وإعدادات الاتصال والترحيل.'
          : 'Active database engine, connection testing, and safe switching.',
        icon: <Database size={18} />,
        hidden: !isSuperAdmin,
        status: dbState
          ? {
              label: `${dbState.activeAdapter} · ${dbState.activeDatabase}`,
              tone: 'success',
            }
          : undefined,
      },
      {
        id: 'security',
        title: isAr ? 'الأمان وتأهيل الموظفين' : 'Security',
        summary: isAr
          ? 'سياسة تسجيل الدخول، الاحتفاظ بالبيانات، وحقول التأهيل.'
          : `Min password ${minPwdLen} chars · Retention ${retentionDays} days.`,
        icon: <Shield size={18} />,
        status: {
          label: isAr ? 'مكتمل' : 'Complete',
          tone: 'success',
        },
        tabs: [
          { id: 'signin', label: isAr ? 'الدخول والاحتفاظ' : 'Sign-In & Retention' },
          { id: 'onboarding', label: isAr ? 'إعدادات التأهيل' : 'Onboarding Settings' },
        ],
      },
      {
        id: 'mobile-app',
        title: isAr ? 'تطبيق الجوال' : 'Mobile application',
        summary: isAr
          ? 'رابط الاستضافة العام، رمز QR للربط، وإصدار الأندرويد.'
          : 'Hosted PUBLIC_APP_URL, onboarding QR code, and APK download.',
        icon: <Smartphone size={18} />,
        status: {
          label: mobileInfo?.packageReady
            ? isAr
              ? 'حزمة جاهزة'
              : 'Complete'
            : isAr
              ? 'بانتظار الحزمة'
              : 'No APK yet',
          tone: mobileInfo?.packageReady ? 'success' : 'neutral',
        },
      },
      {
        id: 'feature-switches',
        title: isAr ? 'تفعيل الوحدات والميزات' : 'Feature switches',
        summary: isAr
          ? `${enabledModules.length} وحدة مفعّلة لهذه الشركة.`
          : `${enabledModules.length} modules enabled for this company.`,
        icon: <CheckSquare size={18} />,
        status: {
          label: `${enabledModules.length}/${modules.length || enabledModules.length}`,
          tone: 'neutral',
        },
      },
    ];
  }, [
    isAr,
    name,
    address,
    registrationNumber,
    contactEmail,
    contactPhone,
    defaultTimezone,
    shiftStart,
    shiftEnd,
    weekendDays.length,
    workSites.length,
    workSiteLabel,
    company.isDemo,
    company.featureFlags?.documentVault,
    approvalStages,
    appName,
    defaultLanguage,
    emailEnabled,
    emailHost,
    emailFrom,
    isSuperAdmin,
    dbState,
    minPwdLen,
    retentionDays,
    mobileInfo?.packageReady,
    enabledModules.length,
    modules.length,
  ]);

  const showSaveBarForActive = Boolean(
    canEditSettings && activeLayerId && EDITABLE_COMPANY_SECTIONS.has(activeLayerId),
  );

  function renderSectionBody(sectionId: string, activeTabId: string | undefined) {
    const feedbackBanner = (
      <>
        {!canEditSettings && (
          <div className={styles.moduleMeta}>
            {isAr
              ? `عرض للقراءة فقط (${user.role}). التعديل متاح لمسؤولي الشركة والنظام فقط.`
              : `Read-only view (${user.role}). Only SuperAdmin or CompanyAdmin can modify company settings.`}
          </div>
        )}
        {error && <div className={styles.errorBox}>{error}</div>}
        {notice && <div className={styles.successBox}>{notice}</div>}
      </>
    );

    if (sectionId === 'general') {
      if (activeTabId === 'templates') {
        return (
          <Card>
            <div className={styles.modalForm}>
              {feedbackBanner}
              <p className={styles.moduleMeta}>
                {isAr
                  ? 'تصدير أو استيراد قالب إعدادات الشركة كملف JSON، أو إنشاء شركة جديدة.'
                  : 'Export or import a JSON settings template for this company, or launch the New Company Setup Wizard.'}
              </p>
              <div className={styles.actionRow}>
                <input
                  ref={importRef}
                  type="file"
                  accept="application/json,.json"
                  className={styles.hiddenInput}
                  onChange={handleImportTemplate}
                />
                <Button variant="secondary" size="sm" onClick={() => void handleExportTemplate()}>
                  {t.exportTemplate}
                </Button>
                {canEditSettings && (
                  <Button variant="secondary" size="sm" onClick={() => importRef.current?.click()}>
                    {t.importTemplate}
                  </Button>
                )}
                {isSuperAdmin && (
                  <Button size="sm" onClick={() => setWizardOpen(true)}>
                    {t.addCompanyWizard}
                  </Button>
                )}
              </div>
            </div>
          </Card>
        );
      }

      return (
        <Card>
          <div className={styles.modalForm}>
            {feedbackBanner}
            <div className={styles.logoSection}>
              <CompanyLogo company={company} previewSrc={logoPreviewUrl} size="lg" />
              <div className={styles.logoActions}>
                <div className={styles.sectionHeading} style={{ marginBottom: 0 }}>
                  {t.companyName} · Logo
                </div>
                <div className={styles.moduleMeta}>{t.logoHint}</div>
                <div className={styles.actionRow}>
                  <input
                    ref={logoInputRef}
                    id="comp-logo-input"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg"
                    className={styles.hiddenInput}
                    onChange={handleLogoSelected}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={logoUploading || !canEditSettings}
                    onClick={() => logoInputRef.current?.click()}
                  >
                    {hasLogo ? t.replaceLogo : t.uploadLogo}
                  </Button>
                  {hasLogo && (
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      disabled={logoUploading || !canEditSettings}
                      onClick={() => void handleRemoveLogo()}
                    >
                      {t.removeLogo}
                    </Button>
                  )}
                </div>
              </div>
            </div>

            <div className={styles.twoCol}>
              <div>
                <TextField
                  id="comp-name-en"
                  label={t.companyNameEn}
                  value={name}
                  disabled={!canEditSettings}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
                {fieldErrors.name && <div className={styles.fieldError}>{fieldErrors.name}</div>}
              </div>
              <div>
                <TextField
                  id="comp-name-ar"
                  label={t.companyNameAr}
                  value={nameAr}
                  disabled={!canEditSettings}
                  onChange={(e) => setNameAr(e.target.value)}
                  dir="rtl"
                />
                {fieldErrors.nameAr && <div className={styles.fieldError}>{fieldErrors.nameAr}</div>}
              </div>
            </div>

            <div className={styles.twoCol}>
              <div>
                <TextField
                  id="comp-code"
                  label={t.companyCodeRuleLabel}
                  value={companyCode}
                  onChange={(e) => setCompanyCode(e.target.value.toUpperCase())}
                  placeholder="ACME"
                  maxLength={5}
                  disabled={!isSuperAdmin}
                />
                {fieldErrors.companyCode ? (
                  <div className={styles.fieldError}>{fieldErrors.companyCode}</div>
                ) : (
                  <div className={styles.moduleMeta}>{isSuperAdmin ? t.companyCodeHint : t.superAdminOnlyHint}</div>
                )}
              </div>
              <div>
                <TextField
                  id="comp-worksite-label"
                  label={t.workSiteLabelField}
                  value={workSiteLabel}
                  onChange={(e) => setWorkSiteLabel(e.target.value)}
                  placeholder="Project"
                  disabled={!isSuperAdmin}
                />
                {fieldErrors.workSiteLabel && <div className={styles.fieldError}>{fieldErrors.workSiteLabel}</div>}
              </div>
            </div>

            <div className={styles.twoCol}>
              <div>
                <TextField
                  id="comp-reg-no"
                  label={t.registrationNumber}
                  value={registrationNumber}
                  disabled={!canEditSettings}
                  onChange={(e) => setRegistrationNumber(e.target.value)}
                  placeholder="CR-1010456789"
                />
                {fieldErrors.registrationNumber && (
                  <div className={styles.fieldError}>{fieldErrors.registrationNumber}</div>
                )}
              </div>
              <div>
                <TextField
                  id="comp-address"
                  label={t.companyAddress}
                  value={address}
                  disabled={!canEditSettings}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="King Fahd Rd, Riyadh, Saudi Arabia"
                />
                {fieldErrors.address && <div className={styles.fieldError}>{fieldErrors.address}</div>}
              </div>
            </div>
          </div>
        </Card>
      );
    }

    if (sectionId === 'contacts') {
      return (
        <Card>
          <div className={styles.modalForm}>
            {feedbackBanner}
            <div className={styles.twoCol}>
              <div>
                <TextField
                  id="comp-contact-email"
                  type="email"
                  label={t.contactEmail}
                  value={contactEmail}
                  disabled={!canEditSettings}
                  onChange={(e) => setContactEmail(e.target.value)}
                  placeholder="hr@company.sa"
                />
                {fieldErrors.contactEmail && <div className={styles.fieldError}>{fieldErrors.contactEmail}</div>}
              </div>
              <div>
                <TextField
                  id="comp-contact-phone"
                  label={t.contactPhone}
                  value={contactPhone}
                  disabled={!canEditSettings}
                  onChange={(e) => setContactPhone(e.target.value)}
                  placeholder="+966 11 400 0000"
                />
                {fieldErrors.contactPhone && <div className={styles.fieldError}>{fieldErrors.contactPhone}</div>}
              </div>
            </div>
          </div>
        </Card>
      );
    }

    if (sectionId === 'working-hours') {
      return (
        <Card>
          <div className={styles.modalForm}>
            {feedbackBanner}
            <div className={styles.twoCol}>
              <SelectField
                id="comp-tz"
                label={t.timezone}
                value={defaultTimezone}
                disabled={!canEditSettings}
                onChange={(e) => setDefaultTimezone(e.target.value)}
              >
                <option value="Asia/Riyadh">Asia/Riyadh</option>
                <option value="Asia/Dubai">Asia/Dubai</option>
                <option value="Asia/Kuwait">Asia/Kuwait</option>
                <option value="Africa/Cairo">Africa/Cairo</option>
                <option value="Europe/London">Europe/London</option>
                <option value="UTC">UTC</option>
              </SelectField>
              <TextField
                id="comp-grace"
                type="number"
                min={0}
                label={t.graceMinutes}
                value={graceMinutes}
                disabled={!canEditSettings}
                onChange={(e) => setGraceMinutes(e.target.value)}
              />
            </div>

            <div className={styles.twoCol}>
              <TextField
                id="comp-shift-start"
                type="time"
                label={t.shiftStart}
                value={shiftStart}
                disabled={!canEditSettings}
                onChange={(e) => setShiftStart(e.target.value)}
              />
              <TextField
                id="comp-shift-end"
                type="time"
                label={t.shiftEnd}
                value={shiftEnd}
                disabled={!canEditSettings}
                onChange={(e) => setShiftEnd(e.target.value)}
              />
            </div>

            <div>
              <p className={styles.sectionHeading}>{t.weekendDays}</p>
              <div className={styles.dayGrid}>
                {ALL_WEEKDAYS.map((day) => (
                  <label key={day} className={styles.dayChip}>
                    <input
                      type="checkbox"
                      checked={weekendDays.includes(day)}
                      disabled={!canEditSettings}
                      onChange={() => toggleWeekday(day)}
                    />
                    <span>{day}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        </Card>
      );
    }

    if (sectionId === 'work-sites') {
      return (
        <Card>
          <div className={styles.modalForm}>
            {feedbackBanner}
            <p className={styles.moduleMeta}>
              {workSites.length === 0
                ? isAr
                  ? 'لا توجد مشاريع مضافة لهذه الشركة بعد. الموظفون والحضور والأصول تعمل دون اشتراط وجود مشروع، ويمكنك إضافة أول مشروع في أي وقت.'
                  : 'No projects are configured for this company yet. Employees, attendance, and assets work cleanly without a project, or you can add your first project now.'
                : isAr
                  ? `تم تكوين ${workSites.length} مشروع / موقع عمل ونطاق جغرافي.`
                  : `${workSites.length} project${workSites.length === 1 ? '' : 's'} / work site${workSites.length === 1 ? '' : 's'} and geofences configured.`}
            </p>
            <div className={styles.actionRow}>
              {onNavigate && (
                <Button onClick={() => onNavigate('/settings/work-sites-geofences')}>
                  {workSites.length === 0
                    ? isAr
                      ? 'إضافة أول مشروع'
                      : 'Add your first project'
                    : isAr
                      ? 'إدارة المشاريع والنطاقات الجغرافية'
                      : 'Manage projects & geofences'}
                </Button>
              )}
            </div>
          </div>
        </Card>
      );
    }

    if (sectionId === 'attendance-rules') {
      if (activeTabId === 'location-photo') {
        return (
          <Card>
            <div className={styles.modalForm}>
              {feedbackBanner}
              <div>
                <p className={styles.sectionHeading}>{t.photoSettingsTitle}</p>
                <div className={styles.twoCol}>
                  <div>
                    <TextField
                      id="comp-chin-crop-ratio"
                      type="number"
                      step="0.05"
                      min={0.25}
                      max={1.5}
                      label={t.chinCropRatioLabel}
                      value={chinCropRatio}
                      disabled={!canEditSettings}
                      onChange={(e) => setChinCropRatio(e.target.value)}
                    />
                    {fieldErrors.chinCropRatio ? (
                      <div className={styles.fieldError}>{fieldErrors.chinCropRatio}</div>
                    ) : (
                      <div className={styles.moduleMeta}>
                        {company.photoSettings?.chinCropRationale ||
                          'Default 0.70 corresponds to ~15 cm below the chin divided by ~21.5 cm average adult head height.'}
                      </div>
                    )}
                  </div>
                  <label className={styles.checkboxRow}>
                    <input
                      id="comp-require-hr-photo-approval"
                      type="checkbox"
                      checked={requireHrApproval}
                      disabled={!canEditSettings}
                      onChange={(e) => setRequireHrApproval(e.target.checked)}
                    />
                    <span>{t.requireHrApprovalLabel}</span>
                  </label>
                </div>
              </div>

              <div>
                <p className={styles.sectionHeading}>
                  {isAr ? 'سياسة تتبع الموقع الجغرافي (GPS)' : 'GPS Location Tracking Policy'}
                </p>
                <div className={styles.twoCol}>
                  <TextField
                    id="comp-loc-ret"
                    type="number"
                    min={1}
                    label="GPS Coordinate Retention (Days)"
                    value={locationRetentionDays}
                    disabled={!canEditSettings}
                    onChange={(e) => setLocationRetentionDays(e.target.value)}
                  />
                </div>
                <label className={styles.checkboxRow} style={{ marginTop: 10 }}>
                  <input
                    id="comp-location-tracking-enabled"
                    type="checkbox"
                    checked={locationTrackingEnabled}
                    disabled={!canEditSettings}
                    onChange={(e) => setLocationTrackingEnabled(e.target.checked)}
                  />
                  <span>
                    {isAr
                      ? 'تفعيل تتبع الموقع الدوري أثناء المناوبة فقط (PDPL؛ يتوقف أثناء الاستراحة وعند الانصراف)'
                      : 'Enable shift-only employee GPS location pings every 5 minutes (PDPL-compliant; paused on break and clock-out)'}
                  </span>
                </label>
              </div>
            </div>
          </Card>
        );
      }

      return (
        <Card>
          <div className={styles.modalForm}>
            {feedbackBanner}
            <p className={styles.sectionHeading}>{t.workflowSettingsTitle}</p>
            <div className={styles.twoCol}>
              <SelectField
                id="comp-approval-stages"
                label={t.approvalStagesLabel}
                value={approvalStages}
                disabled={!canEditSettings}
                onChange={(e) => setApprovalStages(e.target.value === '1' ? '1' : '2')}
              >
                <option value="2">{t.approvalTwoStages}</option>
                <option value="1">{t.approvalOneStage}</option>
              </SelectField>
              <SelectField
                id="comp-field-approver"
                label={t.fieldActivityApproverLabel}
                value={fieldActivityApprover}
                disabled={!canEditSettings}
                onChange={(e) => {
                  const v = e.target.value;
                  setFieldActivityApprover(v === 'ProjectAdmin' || v === 'HR' ? v : 'ProjectManager');
                }}
              >
                <option value="ProjectManager">ProjectManager</option>
                <option value="ProjectAdmin">ProjectAdmin</option>
                <option value="HR">HR</option>
              </SelectField>
            </div>

            <div className={styles.twoCol}>
              <SelectField
                id="comp-early-checkout-mode"
                label={isAr ? 'سبب الانصراف المبكر' : 'Early Check-Out Reason Policy'}
                value={earlyCheckoutReasonMode}
                disabled={!canEditSettings}
                onChange={(e) => {
                  const v = e.target.value;
                  setEarlyCheckoutReasonMode(v === 'always' || v === 'never' ? v : 'early_only');
                }}
              >
                <option value="early_only">
                  {isAr ? 'مطلوب فقط قبل نهاية الوردية' : 'Required only when checking out early'}
                </option>
                <option value="always">
                  {isAr ? 'مطلوب دائماً عند الانصراف' : 'Always require reason at check-out'}
                </option>
                <option value="never">{isAr ? 'غير مطلوب' : 'Never require reason'}</option>
              </SelectField>
              <TextField
                id="comp-appeal-max-days"
                type="number"
                min={1}
                max={90}
                label={isAr ? 'أقصى أيام لاستئناف الحضور' : 'Attendance Appeal Window (Days Back)'}
                value={appealMaxDaysBack}
                disabled={!canEditSettings}
                onChange={(e) => setAppealMaxDaysBack(e.target.value)}
              />
            </div>

            <div>
              <p className={styles.sectionHeading} style={{ marginBottom: 6 }}>
                {isAr ? 'قنوات تسجيل الحضور الافتراضية' : 'Default Allowed Punch Channels'}
              </p>
              <div className={styles.dayGrid}>
                {(
                  [
                    ['web', isAr ? 'البوابة الإلكترونية' : 'Web Portal'],
                    ['mobile', isAr ? 'تطبيق الجوال' : 'Mobile App'],
                    ['qr', isAr ? 'رمز QR للموقع' : 'Project QR Scan'],
                  ] as const
                ).map(([channel, label]) => {
                  const checked = allowedPunchSources.includes(channel);
                  return (
                    <label key={channel} className={styles.dayChip}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!canEditSettings}
                        onChange={() =>
                          setAllowedPunchSources((prev) =>
                            checked ? prev.filter((item) => item !== channel) : [...prev, channel],
                          )
                        }
                      />
                      <span>{label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <label className={styles.checkboxRow}>
              <input
                id="comp-appeal-two-stage"
                type="checkbox"
                checked={appealTwoStageApproval}
                disabled={!canEditSettings}
                onChange={(e) => setAppealTwoStageApproval(e.target.checked)}
              />
              <span>
                {isAr
                  ? 'اعتماد استئنافات الحضور على مرحلتين (مدير المشروع ← الموارد البشرية)'
                  : 'Require 2-stage approval for Attendance Appeals (Project Manager → HR)'}
              </span>
            </label>
            <label className={styles.checkboxRow}>
              <input
                id="comp-allow-future-bulk"
                type="checkbox"
                checked={allowFutureBulkAttendance}
                disabled={!canEditSettings}
                onChange={(e) => setAllowFutureBulkAttendance(e.target.checked)}
              />
              <span>{t.allowFutureBulkAttendanceLabel}</span>
            </label>
            <label className={styles.checkboxRow}>
              <input
                id="comp-allow-emulator-punches"
                type="checkbox"
                checked={allowEmulatorPunches}
                disabled={!canEditSettings}
                onChange={(e) => setAllowEmulatorPunches(e.target.checked)}
              />
              <span>
                {isAr
                  ? 'احتساب بصمات محاكي الجوال (Emulator test) في التقارير والرواتب (مفعّل افتراضياً لشركة DEMO فقط)'
                  : 'Include Mobile Emulator test punches in Attendance Reports & Payroll (default ON only in DEMO)'}
              </span>
            </label>
          </div>
        </Card>
      );
    }

    if (sectionId === 'branding') {
      return (
        <Card>
          <div className={styles.modalForm}>
            {feedbackBanner}
            <div className={styles.twoCol}>
              <div>
                <TextField
                  id="comp-app-name"
                  label={t.appNameLabel}
                  value={appName}
                  onChange={(e) => setAppName(e.target.value)}
                  placeholder="Workspace"
                  disabled={!isSuperAdmin}
                />
                {fieldErrors.appName && <div className={styles.fieldError}>{fieldErrors.appName}</div>}
              </div>
              <SelectField
                id="comp-lang"
                label={t.defaultLanguage}
                value={defaultLanguage}
                disabled={!canEditSettings}
                onChange={(e) => setDefaultLanguage(e.target.value === 'ar' ? 'ar' : 'en')}
              >
                <option value="en">English (LTR)</option>
                <option value="ar">العربية (RTL)</option>
              </SelectField>
            </div>
            <label className={styles.checkboxRow}>
              <input
                id="comp-hide-soon-badges"
                type="checkbox"
                checked={hideSoonBadges}
                disabled={!canEditSettings}
                onChange={(e) => setHideSoonBadges(e.target.checked)}
              />
              <span>{t.navHideSoonBadgesLabel}</span>
            </label>
            <div className={styles.moduleMeta}>
              {isAr
                ? 'يمكنك التبديل بين المظهر الفاتح والداكن أو مظهر النظام في أي وقت من الشريط العلوي.'
                : 'Personal Light / Dark / System theme mode can also be switched anytime from the header bar.'}
            </div>
          </div>
        </Card>
      );
    }

    if (sectionId === 'email') {
      return (
        <Card>
          <div className={styles.modalForm}>
            {feedbackBanner}
            <label className={styles.checkboxRow}>
              <input
                type="checkbox"
                checked={emailEnabled}
                disabled={!canEditSettings}
                onChange={(e) => setEmailEnabled(e.target.checked)}
              />
              <span>{t.emailEnabledLabel}</span>
            </label>

            <div className={styles.twoCol}>
              <TextField
                id="smtp-host"
                label={t.smtpHost}
                value={emailHost}
                disabled={!canEditSettings}
                onChange={(e) => setEmailHost(e.target.value)}
                placeholder="smtp.company.sa"
              />
              <TextField
                id="smtp-port"
                type="number"
                label={t.smtpPort}
                value={emailPort}
                disabled={!canEditSettings}
                onChange={(e) => setEmailPort(e.target.value)}
              />
            </div>

            <div className={styles.twoCol}>
              <TextField
                id="smtp-user"
                label={t.smtpUsername}
                value={emailUsername}
                disabled={!canEditSettings}
                onChange={(e) => setEmailUsername(e.target.value)}
              />
              <TextField
                id="smtp-from"
                type="email"
                label={t.smtpFrom}
                value={emailFrom}
                disabled={!canEditSettings}
                onChange={(e) => setEmailFrom(e.target.value)}
                placeholder="noreply@company.sa"
              />
            </div>

            <div className={styles.twoCol}>
              <TextField
                id="smtp-pass"
                type="password"
                label={t.smtpPassword}
                value={emailPasswordInput}
                disabled={!canEditSettings}
                onChange={(e) => setEmailPasswordInput(e.target.value)}
                placeholder={company.emailSettings?.hasPassword ? 'Saved on server (leave blank to keep)' : ''}
              />
              <label className={styles.checkboxRow} style={{ alignSelf: 'end', paddingBottom: 8 }}>
                <input
                  type="checkbox"
                  checked={emailTls}
                  disabled={!canEditSettings}
                  onChange={(e) => setEmailTls(e.target.checked)}
                />
                <span>{t.smtpTls}</span>
              </label>
            </div>
          </div>
        </Card>
      );
    }

    if (sectionId === 'document-vault') {
      return (
        <Card>
          <div className={styles.modalForm}>
            {feedbackBanner}
            <p className={styles.moduleMeta}>
              {isAr
                ? 'اضبط موفر خزنة المستندات (Google Drive أو SharePoint أو Amazon S3 أو المحلي) من صفحة إعدادات الخزنة المخصصة.'
                : 'Configure external Document Vault providers (Google Drive, SharePoint, S3, or local server storage) and test folder permissions.'}
            </p>
            <div className={styles.twoCol}>
              <div>
                <TextField
                  id="comp-ret"
                  type="number"
                  min={30}
                  label={t.retentionDays}
                  value={retentionDays}
                  disabled={!canEditSettings}
                  onChange={(e) => setRetentionDays(e.target.value)}
                  required
                />
                {fieldErrors.retentionDays && <div className={styles.fieldError}>{fieldErrors.retentionDays}</div>}
              </div>
              <div className={styles.actionRow} style={{ alignSelf: 'end', paddingBottom: 4 }}>
                {onNavigate && (
                  <Button type="button" onClick={() => onNavigate('/settings/document-vault')}>
                    {isAr ? 'فتح إعدادات خزنة المستندات' : 'Open Document Vault settings'}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </Card>
      );
    }

    if (sectionId === 'data-connections') {
      return (
        <Card>
          <div className={styles.modalForm}>
            <p className={styles.moduleMeta}>{t.databaseEngineHint}</p>
            {dbState && (
              <div className={styles.dbStatusRow}>
                <span className={styles.moduleMeta}>{t.activeEngineLabel}</span>
                <strong className={styles.monoCell}>
                  {dbState.activeAdapter} · {dbState.activeDatabase}
                </strong>
              </div>
            )}

            <div className={styles.twoCol}>
              <SelectField
                id="sys-db-adapter"
                label={t.dbAdapterLabel}
                value={dbAdapter}
                onChange={(e) => setDbAdapter(e.target.value as DbAdapterKind)}
              >
                <option value="mongo">MongoDB</option>
                <option value="postgres">PostgreSQL</option>
                <option value="mysql">MySQL</option>
                <option value="memory">In-Memory (Development)</option>
              </SelectField>

              {dbAdapter === 'mongo' && (
                <TextField
                  id="sys-mongo-db"
                  label={t.mongoDbNameLabel}
                  value={mongoDb}
                  onChange={(e) => setMongoDb(e.target.value)}
                />
              )}

              {dbAdapter === 'mysql' && (
                <TextField
                  id="sys-mysql-db"
                  label={t.mysqlDbNameLabel}
                  value={mysqlDatabase}
                  onChange={(e) => setMysqlDatabase(e.target.value)}
                />
              )}
            </div>

            {dbAdapter === 'mongo' && (
              <div>
                <TextField
                  id="sys-mongo-uri"
                  type="password"
                  label={t.mongoUriLabel}
                  value={mongoUri}
                  onChange={(e) => setMongoUri(e.target.value)}
                  placeholder={
                    dbState?.config.uriMasked
                      ? `Saved: ${dbState.config.uriMasked}`
                      : 'mongodb+srv://user:pass@host/db'
                  }
                />
                {dbState?.config.hasMongoUri && !mongoUri && (
                  <p className={styles.moduleMeta}>{t.dbSavedEncryptedNotice}</p>
                )}
              </div>
            )}

            {dbAdapter === 'mysql' && (
              <>
                <div className={styles.twoCol}>
                  <TextField
                    id="sys-mysql-host"
                    label={t.mysqlHostLabel}
                    value={mysqlHost}
                    onChange={(e) => setMysqlHost(e.target.value)}
                    placeholder="118.139.178.40"
                  />
                  <TextField
                    id="sys-mysql-port"
                    type="number"
                    label={t.mysqlPortLabel}
                    value={mysqlPort}
                    onChange={(e) => setMysqlPort(e.target.value)}
                  />
                </div>
                <div className={styles.twoCol}>
                  <TextField
                    id="sys-mysql-user"
                    label={t.mysqlUserLabel}
                    value={mysqlUser}
                    onChange={(e) => setMysqlUser(e.target.value)}
                    placeholder="time"
                  />
                  <TextField
                    id="sys-mysql-pwd"
                    type="password"
                    label={t.mysqlPasswordLabel}
                    value={mysqlPassword}
                    onChange={(e) => setMysqlPassword(e.target.value)}
                    placeholder={dbState?.config.mysqlHasPassword ? 'Saved encrypted on server' : ''}
                  />
                </div>
                {dbState?.config.mysqlHasPassword && !mysqlPassword && (
                  <p className={styles.moduleMeta}>{t.dbSavedEncryptedNotice}</p>
                )}
              </>
            )}

            {dbTestResult && (
              <div className={dbTestResult.ok ? styles.successBox : styles.errorBox}>{dbTestResult.message}</div>
            )}

            <div className={styles.actionRow}>
              <Button type="button" variant="secondary" disabled={dbTesting} onClick={() => void handleTestDatabase()}>
                {t.testDbButton}
              </Button>
              <Button type="button" disabled={dbSwitching} onClick={() => void handleApplyDatabase()}>
                {t.saveSwitchDbButton}
              </Button>
              {onNavigate && (
                <Button type="button" variant="secondary" onClick={() => onNavigate('/settings/data-connections')}>
                  {isAr ? 'فتح مركز اتصالات البيانات الكامل' : 'Open full Data Connections page'}
                </Button>
              )}
            </div>
          </div>
        </Card>
      );
    }

    if (sectionId === 'security') {
      if (activeTabId === 'onboarding') {
        return (
          <Card>
            <div className={styles.modalForm}>
              {feedbackBanner}
              <TextField
                id="comp-emp-id-fmt"
                label="Employee ID Format (e.g. EMP-{SEQ4})"
                value={employeeIdFormat}
                disabled={!canEditSettings}
                onChange={(e) => setEmployeeIdFormat(e.target.value)}
              />
              <div>
                <p className={styles.sectionHeading}>
                  {isAr ? 'أقسام نموذج التأهيل للموظف الجديد' : 'Visible Employee Onboarding Sections'}
                </p>
                <div className={styles.dayGrid}>
                  {(
                    [
                      ['photo', 'Camera/Upload Photo'],
                      ['namesEnAr', 'English & Arabic Names'],
                      ['personalDetails', 'Personal Details'],
                      ['emergencyContact', 'Emergency Contact'],
                      ['jobDetails', 'Job Details'],
                      ['idDocument', 'ID Document Upload'],
                      ['customFields', 'Custom Fields'],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className={styles.dayChip}>
                      <input
                        type="checkbox"
                        checked={onboardingSections[key]}
                        disabled={!canEditSettings}
                        onChange={(e) =>
                          setOnboardingSections((prev) => ({
                            ...prev,
                            [key]: e.target.checked,
                          }))
                        }
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          </Card>
        );
      }

      return (
        <Card>
          <div className={styles.modalForm}>
            {feedbackBanner}
            <p className={styles.sectionHeading}>{t.signInPolicyLabel}</p>
            <div className={styles.twoCol}>
              <label className={styles.checkboxRow}>
                <input
                  type="checkbox"
                  checked={allowEmail}
                  disabled={!canEditSettings}
                  onChange={(e) => setAllowEmail(e.target.checked)}
                />
                <span>{t.allowEmailLogin}</span>
              </label>
              <label className={styles.checkboxRow}>
                <input
                  type="checkbox"
                  checked={allowEmployeeId}
                  disabled={!canEditSettings}
                  onChange={(e) => setAllowEmployeeId(e.target.checked)}
                />
                <span>{t.allowEmployeeIdLogin}</span>
              </label>
            </div>
            <div className={styles.twoCol}>
              <TextField
                id="comp-min-pwd"
                type="number"
                min={8}
                label={t.minPasswordLength}
                value={minPwdLen}
                disabled={!canEditSettings}
                onChange={(e) => setMinPwdLen(e.target.value)}
              />
              <div>
                <TextField
                  id="comp-ret-sec"
                  type="number"
                  min={30}
                  label={t.retentionDays}
                  value={retentionDays}
                  disabled={!canEditSettings}
                  onChange={(e) => setRetentionDays(e.target.value)}
                  required
                />
                {fieldErrors.retentionDays && <div className={styles.fieldError}>{fieldErrors.retentionDays}</div>}
              </div>
            </div>
          </div>
        </Card>
      );
    }

    if (sectionId === 'mobile-app') {
      return (
        <Card>
          <div className={styles.modalForm}>
            <div className={styles.mobileQrSection}>
              <QrCodeMatrix value={mobileOnboardingUrl} label={`${company.name} QR`} />
              <div className={styles.mobileQrBody}>
                <p className={styles.sectionHeading} style={{ marginBottom: 0 }}>
                  {t.mobileOnboardingTitle}
                </p>
                <p className={styles.moduleMeta}>{t.mobileOnboardingHint}</p>
                <div className={styles.moduleMeta}>
                  {t.companyCodeLabel}: <strong className={styles.monoCell}>{codeParam}</strong>
                </div>
                <div className={styles.urlReadonlyRow}>
                  <div className={styles.urlBox} aria-label={t.mobileServerUrlLabel}>
                    {mobileOnboardingUrl}
                  </div>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void handleCopyMobileUrl()}>
                    {qrCopied ? t.copiedNotice : t.copyUrl}
                  </Button>
                </div>
              </div>
            </div>

            <div className={styles.dbSection} data-testid="mobile-package-builder">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Smartphone size={16} aria-hidden="true" />
                <p className={styles.sectionHeading} style={{ marginBottom: 0 }}>
                  {isAr
                    ? 'عنوان الاستضافة العام وتوزيع تطبيق الأندرويد (PUBLIC_APP_URL)'
                    : 'Hosted Production URL & Android App Distribution (PUBLIC_APP_URL)'}
                </p>
              </div>
              <p className={styles.moduleMeta}>
                {isAr
                  ? 'العنوان الافتراضي هو https://tdc-work.ai.studio. لإدارة الإصدارات وملفات APK انتقل إلى تطبيق الجوال.'
                  : 'Default hosted URL is https://tdc-work.ai.studio. SuperAdmins can upload APK-only .zip releases in Settings > Mobile Application.'}
              </p>

              {mobileBuildError && <div className={styles.errorBox}>{mobileBuildError}</div>}
              {mobileBuildNotice && <div className={styles.successBox}>{mobileBuildNotice}</div>}

              <div className={styles.urlReadonlyRow} style={{ alignItems: 'flex-end' }}>
                <div style={{ flex: '1 1 300px', minWidth: 0 }}>
                  <TextField
                    id="mobile-public-app-url"
                    type="url"
                    label={isAr ? 'رابط الإنتاج العام (PUBLIC_APP_URL)' : 'Hosted Production URL (PUBLIC_APP_URL)'}
                    value={publicUrlInput}
                    disabled={!canEditSettings || buildingMobileZip}
                    onChange={(e) => setPublicUrlInput(e.target.value)}
                    placeholder="https://tdc-work.ai.studio"
                  />
                </div>
                {canEditSettings && (
                  <Button
                    type="button"
                    disabled={buildingMobileZip}
                    onClick={() => void handleBuildMobilePackage()}
                  >
                    <PackageCheck size={15} aria-hidden="true" />
                    <span>
                      {buildingMobileZip
                        ? isAr
                          ? 'جاري الحفظ...'
                          : 'Saving...'
                        : isAr
                          ? 'حفظ العنوان العام'
                          : 'Save PUBLIC_APP_URL'}
                    </span>
                  </Button>
                )}
              </div>

              {mobileInfo && (
                <div className={styles.dbStatusRow}>
                  <div className={styles.moduleMeta}>
                    <strong>v{mobileInfo.version}</strong> · Min Android: {mobileInfo.minimumAndroidVersion} · Downloads:{' '}
                    {mobileInfo.downloadCount ?? mobileInfo.packageInfo?.downloadCount ?? 0} ·{' '}
                    {mobileInfo.packageReady && mobileInfo.packageInfo
                      ? `APK ZIP Ready (${Math.max(1, Math.round(mobileInfo.packageInfo.sizeBytes / 1024))} KB)`
                      : 'No APK Release Uploaded'}
                  </div>
                  <div className={styles.actionRow}>
                    <Button type="button" variant="secondary" size="sm" onClick={() => void handleCopyDownloadUrl()}>
                      {downloadUrlCopied ? t.copiedNotice : isAr ? 'نسخ رابط /download' : 'Copy /download Link'}
                    </Button>
                    {mobileInfo.packageReady && (
                      <a
                        href={api.mobileDownloadUrl()}
                        download={
                          mobileInfo.packageInfo?.zipFileName || `smart-attendance-android-v${mobileInfo.version}.zip`
                        }
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '6px 12px',
                          borderRadius: 'var(--radius-md)',
                          backgroundColor: 'var(--color-primary)',
                          color: 'var(--color-primary-contrast, #fff)',
                          fontSize: 12,
                          fontWeight: 600,
                          textDecoration: 'none',
                        }}
                      >
                        <Download size={14} aria-hidden="true" />
                        <span>{isAr ? 'تحميل ZIP' : 'Download ZIP'}</span>
                      </a>
                    )}
                    {isSuperAdmin && onNavigate && (
                      <Button type="button" variant="secondary" size="sm" onClick={() => onNavigate('/settings/mobile-application')}>
                        {isAr ? 'إدارة الإصدارات' : 'Manage Releases'}
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {mobileInfo?.packageReady && mobileInfo.packageInfo && (
                <div className={styles.mobileQrSection} style={{ marginTop: 4 }}>
                  <QrCodeMatrix
                    value={mobileDownloadFullUrl}
                    size={140}
                    label="Android Package Download QR"
                  />
                  <div className={styles.mobileQrBody}>
                    <div className={styles.moduleMeta}>
                      <strong>{isAr ? 'ملف الحزمة:' : 'Archive:'}</strong>{' '}
                      <span className={styles.monoCell}>{mobileInfo.packageInfo.zipFileName}</span> (
                      {mobileInfo.packageInfo.apkFileName})
                    </div>
                    <div className={styles.moduleMeta}>
                      <strong>SHA-256:</strong>{' '}
                      <span className={styles.monoCell} style={{ wordBreak: 'break-all' }}>
                        {mobileInfo.packageInfo.sha256}
                      </span>
                    </div>
                    <div className={styles.moduleMeta}>
                      <strong>{isAr ? 'تعليمات التثبيت:' : 'Install Steps:'}</strong>{' '}
                      {isAr
                        ? 'قم بتحميل الملف وفك الضغط، ثم ثبّت ملف APK على جهاز الأندرويد وسجّل الدخول برمز الشركة واسم المستخدم (أو الرقم الوظيفي) وكلمة المرور.'
                        : 'Download & extract the ZIP archive, install the APK on Android, then sign in with Company code, Username (or Employee ID), and Password.'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </Card>
      );
    }

    if (sectionId === 'feature-switches') {
      return (
        <Card>
          <div className={styles.modalForm}>
            {feedbackBanner}
            <p className={styles.sectionHeading}>{t.enabledModules}</p>
            <div className={styles.moduleList}>
              {modules.map((mod) => {
                const locked = mod.id === 'companies' || mod.id === 'auth';
                return (
                  <label key={mod.id} className={styles.moduleRow}>
                    <div>
                      <div className={styles.moduleName}>{mod.name}</div>
                      <div className={styles.moduleMeta}>
                        {mod.id}
                        {mod.dependencies.length > 0 ? ` · deps: ${mod.dependencies.join(', ')}` : ''}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={enabledModules.includes(mod.id)}
                      disabled={locked || !canEditSettings}
                      onChange={() => toggleModule(mod.id)}
                    />
                  </label>
                );
              })}
            </div>
            <label className={styles.checkboxRow}>
              <input
                id="comp-hide-soon-badges-fs"
                type="checkbox"
                checked={hideSoonBadges}
                disabled={!canEditSettings}
                onChange={(e) => setHideSoonBadges(e.target.checked)}
              />
              <span>{t.navHideSoonBadgesLabel}</span>
            </label>
          </div>
        </Card>
      );
    }

    return null;
  }

  return (
    <LayeredPage
      lang={lang}
      parentBreadcrumbs={[
        {
          label: isAr ? 'الإعدادات' : 'Settings',
          path: '/settings/company-profile',
        },
      ]}
      pageTitle={`${t.companyProfileTitle} · ${company.name}`}
      pageSubtitle={
        isAr
          ? 'اختر قسماً لتعديل إعدادات الشركة وتفضيلاتها بوضوح دون تشتيت.'
          : 'Choose a section card to configure your company settings step by step.'
      }
      basePath="/settings/company-profile"
      storageKey={`layered:company-profile:${company.id}`}
      sections={sectionsList}
      initialSectionId={initialSectionId !== undefined ? initialSectionId : section === 'email' ? 'email' : null}
      onSectionChange={(nextId) => {
        setActiveLayerId(nextId);
        setFieldErrors({});
        setError(null);
        setNotice(null);
      }}
      renderSection={renderSectionBody}
      isDirty={isDirty}
      isSaving={saving}
      showSaveBar={showSaveBarForActive}
      saveDisabled={saving || logoUploading || !canEditSettings}
      saveLabel={t.saveSettings}
      discardLabel={t.cancel}
      onSave={saveCompanySettings}
      onDiscard={handleCancel}
      onNavigateRoute={onNavigate}
      headerActions={
        <div className={styles.actionRow}>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            className={styles.hiddenInput}
            onChange={handleImportTemplate}
          />
          <Button variant="secondary" size="sm" onClick={() => void handleExportTemplate()}>
            {t.exportTemplate}
          </Button>
          {canEditSettings && (
            <Button variant="secondary" size="sm" onClick={() => importRef.current?.click()}>
              {t.importTemplate}
            </Button>
          )}
          {isSuperAdmin && (
            <Button size="sm" onClick={() => setWizardOpen(true)}>
              {t.addCompanyWizard}
            </Button>
          )}
        </div>
      }
    />
  );
}
