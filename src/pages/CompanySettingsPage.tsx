import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Download, PackageCheck, Smartphone } from 'lucide-react';
import { api } from '../api/client';
import { CompanyLogo } from '../components/CompanyLogo';
import { OnboardingWizard } from '../components/OnboardingWizard';
import { QrCodeMatrix } from '../components/QrCodeMatrix';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SelectField, TextField } from '../components/ui/Input';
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
} from '../types/api';
import styles from './Pages.module.css';

interface Props {
  lang: Lang;
  user: Principal;
  company: Company;
  modules: ModuleDescriptor[];
  section?: 'profile' | 'email';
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

export function CompanySettingsPage({ lang, user, company, modules, section = 'profile', onUpdated }: Props) {
  const t = translations[lang];

  // Profile fields
  const isSuperAdmin = user.role === 'SuperAdmin';
  const canEditSettings = user.permissions.includes('*') || user.permissions.includes('companies:settings');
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

  // Logo upload & feedback state
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [qrCopied, setQrCopied] = useState(false);

  // Mobile packaging & Hosted PUBLIC_APP_URL state (Task E1)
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
        setPublicUrlInput((prev) => prev || res.publicAppUrl || (typeof window !== 'undefined' ? window.location.origin : ''));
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
    return () => {
      if (logoPreviewUrl && logoPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(logoPreviewUrl);
      }
    };
  }, [logoPreviewUrl]);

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

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const errs = validateForm();
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) {
      setError('Please fix the highlighted fields before saving.');
      return;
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
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save company profile');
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

  const hasLogo = Boolean(logoPreviewUrl || company.logoUrl || company.logoDataUrl);
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const resolvedPublicBase = (mobileInfo?.publicAppUrl || publicUrlInput.trim() || origin).replace(/\/+$/, '');
  const codeParam = company.code || company.slug;
  const mobileOnboardingUrl = `${resolvedPublicBase}/api/v1/mobile/config${codeParam ? `?companyCode=${encodeURIComponent(codeParam)}` : ''}`;
  const mobileDownloadFullUrl = `${resolvedPublicBase}${mobileInfo?.downloadUrl || '/api/v1/mobile/download'}`;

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
    const trimmed = publicUrlInput.trim();
    if (!trimmed) {
      setMobileBuildError(
        lang === 'ar'
          ? 'يرجى إدخال عنوان الاستضافة العام (مثل https://attendance.company.com).'
          : 'Please enter the hosted Public App URL (e.g. https://attendance.company.com).',
      );
      return;
    }
    setBuildingMobileZip(true);
    try {
      const built = await api.buildMobilePackage(trimmed);
      const fresh = await api.mobileAppInfo().catch(() => null);
      if (fresh) {
        setMobileInfo(fresh);
        setPublicUrlInput(fresh.publicAppUrl || built.publicAppUrl);
      } else {
        setMobileInfo((prev) => ({
          appName: prev?.appName || 'Smart Attendance',
          version: built.packageInfo.version,
          buildNumber: built.packageInfo.buildNumber,
          minimumAppVersion: built.packageInfo.minimumAppVersion,
          minimumAndroidVersion: built.packageInfo.minimumAndroidVersion,
          publicAppUrl: built.publicAppUrl,
          downloadUrl: built.relativeDownloadUrl || '/api/v1/mobile/download',
          packageReady: true,
          packageInfo: built.packageInfo,
        }));
        setPublicUrlInput(built.publicAppUrl);
      }
      setMobileBuildNotice(
        lang === 'ar'
          ? `تم حفظ الرابط وبناء حزمة الأندرويد (${built.packageInfo.zipFileName}) بنجاح.`
          : `Saved hosted URL and built ${built.packageInfo.zipFileName} (${Math.max(1, Math.round(built.packageInfo.sizeBytes / 1024))} KB). Ready for download.`,
      );
    } catch (err) {
      setMobileBuildError(err instanceof Error ? err.message : 'Failed to build Android package');
    } finally {
      setBuildingMobileZip(false);
    }
  }

  if (section === 'email') {
    return (
      <Card title={`${t.emailSettingsSectionTitle} · ${company.name}`}>
        <form className={styles.modalForm} onSubmit={handleSave} noValidate>
          {!canEditSettings && (
            <div className={styles.moduleMeta}>
              Read-only view ({user.role}). Only SuperAdmin or CompanyAdmin can modify SMTP settings.
            </div>
          )}
          {error && <div className={styles.errorBox}>{error}</div>}
          {notice && <div className={styles.successBox}>{notice}</div>}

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

          {canEditSettings && (
            <div className={styles.actionRow}>
              <Button type="submit" disabled={saving}>
                {t.saveSettings}
              </Button>
              <Button type="button" variant="secondary" disabled={saving} onClick={handleCancel}>
                {t.cancel}
              </Button>
            </div>
          )}
        </form>
      </Card>
    );
  }

  return (
    <Card
      title={`${t.companyProfileTitle} · ${company.name}`}
      action={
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
          {user.role === 'SuperAdmin' && (
            <Button size="sm" onClick={() => setWizardOpen(true)}>
              {t.addCompanyWizard}
            </Button>
          )}
        </div>
      }
    >
      <form className={styles.modalForm} onSubmit={handleSave} noValidate>
        {!canEditSettings && (
          <div className={styles.moduleMeta}>
            Read-only view ({user.role}). Only SuperAdmin or CompanyAdmin can modify company settings.
          </div>
        )}
        {error && <div className={styles.errorBox}>{error}</div>}
        {notice && <div className={styles.successBox}>{notice}</div>}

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
                disabled={logoUploading}
                onClick={() => logoInputRef.current?.click()}
              >
                {hasLogo ? t.replaceLogo : t.uploadLogo}
              </Button>
              {hasLogo && (
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={logoUploading}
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
              id="comp-app-name"
              label={t.appNameLabel}
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
              placeholder="Workspace"
              disabled={!isSuperAdmin}
            />
            {fieldErrors.appName && <div className={styles.fieldError}>{fieldErrors.appName}</div>}
          </div>
        </div>

        <div className={styles.twoCol}>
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
              onChange={(e) => setRegistrationNumber(e.target.value)}
              placeholder="CR-1010456789"
            />
            {fieldErrors.registrationNumber && <div className={styles.fieldError}>{fieldErrors.registrationNumber}</div>}
          </div>
          <div>
            <TextField
              id="comp-address"
              label={t.companyAddress}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="King Fahd Rd, Riyadh, Saudi Arabia"
            />
            {fieldErrors.address && <div className={styles.fieldError}>{fieldErrors.address}</div>}
          </div>
        </div>

        <div className={styles.twoCol}>
          <div>
            <TextField
              id="comp-contact-email"
              type="email"
              label={t.contactEmail}
              value={contactEmail}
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
              onChange={(e) => setContactPhone(e.target.value)}
              placeholder="+966 11 400 0000"
            />
            {fieldErrors.contactPhone && <div className={styles.fieldError}>{fieldErrors.contactPhone}</div>}
          </div>
        </div>

        <div className={styles.twoCol}>
          <SelectField
            id="comp-tz"
            label={t.timezone}
            value={defaultTimezone}
            onChange={(e) => setDefaultTimezone(e.target.value)}
          >
            <option value="Asia/Riyadh">Asia/Riyadh</option>
            <option value="Asia/Dubai">Asia/Dubai</option>
            <option value="Asia/Kuwait">Asia/Kuwait</option>
            <option value="Africa/Cairo">Africa/Cairo</option>
            <option value="Europe/London">Europe/London</option>
            <option value="UTC">UTC</option>
          </SelectField>
          <SelectField
            id="comp-lang"
            label={t.defaultLanguage}
            value={defaultLanguage}
            onChange={(e) => setDefaultLanguage(e.target.value === 'ar' ? 'ar' : 'en')}
          >
            <option value="en">English (LTR)</option>
            <option value="ar">العربية (RTL)</option>
          </SelectField>
        </div>

        <div className={styles.twoCol}>
          <div>
            <TextField
              id="comp-ret"
              type="number"
              min={30}
              label={t.retentionDays}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
              required
            />
            {fieldErrors.retentionDays && <div className={styles.fieldError}>{fieldErrors.retentionDays}</div>}
          </div>
          <TextField
            id="comp-grace"
            type="number"
            min={0}
            label={t.graceMinutes}
            value={graceMinutes}
            onChange={(e) => setGraceMinutes(e.target.value)}
          />
        </div>

        <div className={styles.twoCol}>
          <TextField
            id="comp-shift-start"
            type="time"
            label={t.shiftStart}
            value={shiftStart}
            onChange={(e) => setShiftStart(e.target.value)}
          />
          <TextField
            id="comp-shift-end"
            type="time"
            label={t.shiftEnd}
            value={shiftEnd}
            onChange={(e) => setShiftEnd(e.target.value)}
          />
        </div>

        <div>
          <p className={styles.sectionHeading}>{t.signInPolicyLabel}</p>
          <div className={styles.twoCol}>
            <label className={styles.checkboxRow}>
              <input type="checkbox" checked={allowEmail} onChange={(e) => setAllowEmail(e.target.checked)} />
              <span>{t.allowEmailLogin}</span>
            </label>
            <label className={styles.checkboxRow}>
              <input type="checkbox" checked={allowEmployeeId} onChange={(e) => setAllowEmployeeId(e.target.checked)} />
              <span>{t.allowEmployeeIdLogin}</span>
            </label>
          </div>
          <div className={styles.spacedTwoCol}>
            <TextField
              id="comp-min-pwd"
              type="number"
              min={8}
              label={t.minPasswordLength}
              value={minPwdLen}
              onChange={(e) => setMinPwdLen(e.target.value)}
            />
          </div>
        </div>

        <div>
          <p className={styles.sectionHeading}>Onboarding & Location Retention</p>
          <div className={styles.twoCol}>
            <TextField
              id="comp-emp-id-fmt"
              label="Employee ID Format (e.g. EMP-{SEQ4})"
              value={employeeIdFormat}
              onChange={(e) => setEmployeeIdFormat(e.target.value)}
            />
            <TextField
              id="comp-loc-ret"
              type="number"
              min={1}
              label="GPS Coordinate Retention (Days)"
              value={locationRetentionDays}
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
              {lang === 'ar'
                ? 'تفعيل تتبع الموقع الدوري أثناء المناوبة فقط (PDPL؛ يتوقف أثناء الاستراحة وعند الانصراف)'
                : 'Enable shift-only employee GPS location pings every 5 minutes (PDPL-compliant; paused on break and clock-out)'}
            </span>
          </label>
          <div className={styles.dayGrid} style={{ marginTop: 10 }}>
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
                onChange={(e) => setRequireHrApproval(e.target.checked)}
              />
              <span>{t.requireHrApprovalLabel}</span>
            </label>
          </div>
        </div>

        <div>
          <p className={styles.sectionHeading}>{t.workflowSettingsTitle}</p>
          <div className={styles.twoCol}>
            <SelectField
              id="comp-approval-stages"
              label={t.approvalStagesLabel}
              value={approvalStages}
              onChange={(e) => setApprovalStages(e.target.value === '1' ? '1' : '2')}
            >
              <option value="2">{t.approvalTwoStages}</option>
              <option value="1">{t.approvalOneStage}</option>
            </SelectField>
            <SelectField
              id="comp-field-approver"
              label={t.fieldActivityApproverLabel}
              value={fieldActivityApprover}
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
          <div className={styles.twoCol} style={{ marginTop: 12 }}>
            <SelectField
              id="comp-early-checkout-mode"
              label={lang === 'ar' ? 'سبب الانصراف المبكر' : 'Early Check-Out Reason Policy'}
              value={earlyCheckoutReasonMode}
              onChange={(e) => {
                const v = e.target.value;
                setEarlyCheckoutReasonMode(v === 'always' || v === 'never' ? v : 'early_only');
              }}
            >
              <option value="early_only">
                {lang === 'ar' ? 'مطلوب فقط قبل نهاية الوردية' : 'Required only when checking out early'}
              </option>
              <option value="always">
                {lang === 'ar' ? 'مطلوب دائماً عند الانصراف' : 'Always require reason at check-out'}
              </option>
              <option value="never">
                {lang === 'ar' ? 'غير مطلوب' : 'Never require reason'}
              </option>
            </SelectField>
            <TextField
              id="comp-appeal-max-days"
              type="number"
              min={1}
              max={90}
              label={lang === 'ar' ? 'أقصى أيام لاستئناف الحضور' : 'Attendance Appeal Window (Days Back)'}
              value={appealMaxDaysBack}
              onChange={(e) => setAppealMaxDaysBack(e.target.value)}
            />
          </div>
          <div style={{ marginTop: 10 }}>
            <p className={styles.sectionHeading} style={{ marginBottom: 6 }}>
              {lang === 'ar' ? 'قنوات تسجيل الحضور الافتراضية' : 'Default Allowed Punch Channels'}
            </p>
            <div className={styles.dayGrid}>
              {(
                [
                  ['web', lang === 'ar' ? 'البوابة الإلكترونية' : 'Web Portal'],
                  ['mobile', lang === 'ar' ? 'تطبيق الجوال' : 'Mobile App'],
                  ['qr', lang === 'ar' ? 'رمز QR للموقع' : 'Project QR Scan'],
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
          <label className={styles.checkboxRow} style={{ marginTop: 10 }}>
            <input
              id="comp-appeal-two-stage"
              type="checkbox"
              checked={appealTwoStageApproval}
              disabled={!canEditSettings}
              onChange={(e) => setAppealTwoStageApproval(e.target.checked)}
            />
            <span>
              {lang === 'ar'
                ? 'اعتماد استئنافات الحضور على مرحلتين (مدير المشروع ← الموارد البشرية)'
                : 'Require 2-stage approval for Attendance Appeals (Project Manager → HR)'}
            </span>
          </label>
          <label className={styles.checkboxRow} style={{ marginTop: 10 }}>
            <input
              id="comp-allow-future-bulk"
              type="checkbox"
              checked={allowFutureBulkAttendance}
              disabled={!canEditSettings}
              onChange={(e) => setAllowFutureBulkAttendance(e.target.checked)}
            />
            <span>{t.allowFutureBulkAttendanceLabel}</span>
          </label>
          <label className={styles.checkboxRow} style={{ marginTop: 10 }}>
            <input
              id="comp-allow-emulator-punches"
              type="checkbox"
              checked={allowEmulatorPunches}
              disabled={!canEditSettings}
              onChange={(e) => setAllowEmulatorPunches(e.target.checked)}
            />
            <span>
              {lang === 'ar'
                ? 'احتساب بصمات محاكي الجوال (Emulator test) في التقارير والرواتب (مفعّل افتراضياً لشركة DEMO فقط)'
                : 'Include Mobile Emulator test punches in Attendance Reports & Payroll (default ON only in DEMO)'}
            </span>
          </label>
        </div>

        <div>
          <p className={styles.sectionHeading}>{t.weekendDays}</p>
          <div className={styles.dayGrid}>
            {ALL_WEEKDAYS.map((day) => (
              <label key={day} className={styles.dayChip}>
                <input type="checkbox" checked={weekendDays.includes(day)} onChange={() => toggleWeekday(day)} />
                <span>{day}</span>
              </label>
            ))}
          </div>
        </div>

        <div>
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
                    disabled={locked}
                    onChange={() => toggleModule(mod.id)}
                  />
                </label>
              );
            })}
          </div>
          <label className={styles.checkboxRow} style={{ marginTop: 10 }}>
            <input
              id="comp-hide-soon-badges"
              type="checkbox"
              checked={hideSoonBadges}
              disabled={!canEditSettings}
              onChange={(e) => setHideSoonBadges(e.target.checked)}
            />
            <span>{t.navHideSoonBadgesLabel}</span>
          </label>
        </div>

        {canEditSettings && (
            <div className={styles.actionRow}>
              <Button type="submit" disabled={saving || logoUploading}>
                {t.saveSettings}
              </Button>
              <Button type="button" variant="secondary" disabled={saving || logoUploading} onClick={handleCancel}>
                {t.cancel}
              </Button>
            </div>
          )}
        </form>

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
            {lang === 'ar'
              ? 'عنوان الاستضافة العام وحزمة تطبيق الأندرويد (PUBLIC_APP_URL)'
              : 'Hosted Production URL & Android App Package (PUBLIC_APP_URL)'}
          </p>
        </div>
        <p className={styles.moduleMeta}>
          {lang === 'ar'
            ? 'أدخل عنوان الاستضافة النهائي للخادم ثم اضغط "حفظ وبناء الحزمة" لتحديث رموز QR وروابط التحميل وإعدادات التطبيق وتجهيز ملف ZIP.'
            : 'Enter your hosted production URL and build the Android distribution ZIP. All QR codes, deep links, email links, and Flutter configuration update automatically.'}
        </p>

        {mobileBuildError && <div className={styles.errorBox}>{mobileBuildError}</div>}
        {mobileBuildNotice && <div className={styles.successBox}>{mobileBuildNotice}</div>}

        <div className={styles.urlReadonlyRow} style={{ alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 300px', minWidth: 0 }}>
            <TextField
              id="mobile-public-app-url"
              type="url"
              label={lang === 'ar' ? 'رابط الإنتاج العام (PUBLIC_APP_URL)' : 'Hosted Production URL (PUBLIC_APP_URL)'}
              value={publicUrlInput}
              disabled={!canEditSettings || buildingMobileZip}
              onChange={(e) => setPublicUrlInput(e.target.value)}
              placeholder="https://attendance.yourcompany.com"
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
                  ? lang === 'ar'
                    ? 'جاري البناء...'
                    : 'Building ZIP...'
                  : lang === 'ar'
                    ? 'حفظ الرابط وبناء حزمة الأندرويد'
                    : 'Save URL & Build Android ZIP'}
              </span>
            </Button>
          )}
        </div>

        {mobileInfo && (
          <div className={styles.dbStatusRow}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <span className={styles.dbBadge}>
                v{mobileInfo.version}+{mobileInfo.buildNumber}
              </span>
              <span className={styles.moduleMeta}>
                Min Android: {mobileInfo.minimumAndroidVersion} · Min App: {mobileInfo.minimumAppVersion}
              </span>
              {mobileInfo.packageReady && mobileInfo.packageInfo ? (
                <span className={`${styles.vaultBadge} ${styles.vaultBadgeConnected}`}>
                  ZIP Ready · {Math.max(1, Math.round(mobileInfo.packageInfo.sizeBytes / 1024))} KB ·{' '}
                  {mobileInfo.packageInfo.apkIncluded ? 'APK Embedded' : 'Config & Builder Bundle'}
                </span>
              ) : (
                <span className={`${styles.vaultBadge} ${styles.vaultBadgeNeutral}`}>
                  Not Built Yet
                </span>
              )}
            </div>
            <div className={styles.actionRow}>
              <Button type="button" variant="secondary" size="sm" onClick={() => void handleCopyDownloadUrl()}>
                {downloadUrlCopied ? t.copiedNotice : lang === 'ar' ? 'نسخ رابط التحميل' : 'Copy Download Link'}
              </Button>
              {mobileInfo.packageReady && (
                <a
                  href={api.mobileDownloadUrl()}
                  download={mobileInfo.packageInfo?.zipFileName || `smart-attendance-android-v${mobileInfo.version}.zip`}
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
                  <span>{lang === 'ar' ? 'تحميل ملف ZIP' : 'Download ZIP'}</span>
                </a>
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
                <strong>{lang === 'ar' ? 'ملف الحزمة:' : 'Archive:'}</strong>{' '}
                <span className={styles.monoCell}>{mobileInfo.packageInfo.zipFileName}</span>
              </div>
              <div className={styles.moduleMeta}>
                <strong>SHA-256:</strong>{' '}
                <span className={styles.monoCell} style={{ wordBreak: 'break-all' }}>
                  {mobileInfo.packageInfo.sha256}
                </span>
              </div>
              <div className={styles.moduleMeta}>
                <strong>{lang === 'ar' ? 'تعليمات التثبيت:' : 'Install Steps:'}</strong>{' '}
                {lang === 'ar'
                  ? 'قم بتحميل الملف وفك الضغط، ثم ثبّت ملف APK على جهاز الأندرويد وأدخل رمز الشركة والرقم الوظيفي.'
                  : 'Download & extract the ZIP archive, install the APK on Android (allow unknown sources if prompted), then sign in with Company Code, Employee ID, and Password.'}
              </div>
            </div>
          </div>
        )}
      </div>

      {user.role === 'SuperAdmin' && (
        <div className={styles.dbSection}>
          <div>
            <p className={styles.sectionHeading}>{t.databaseEngineTitle}</p>
            <p className={styles.moduleMeta}>{t.databaseEngineHint}</p>
          </div>

          {dbState && (
            <div className={styles.dbStatusRow}>
              <span className={styles.moduleMeta}>{t.activeEngineLabel}</span>
              <span className={styles.dbBadge}>
                {dbState.activeAdapter} · {dbState.activeDatabase}
              </span>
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
          </div>
        </div>
      )}
    </Card>
  );
}
