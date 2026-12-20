import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { api } from '../api/client';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { SelectField, TextAreaField, TextField } from './ui/Input';
import { StatusChip } from './ui/StatusChip';
import { Stepper } from './ui/Stepper';
import type { Lang } from '../i18n/translations';
import type { InvitationDTO, OnboardingConfig, OnboardingSubmissionDTO, WorkSite } from '../types/api';
import pagesStyles from '../pages/Pages.module.css';

interface Props {
  lang: Lang;
  initialLinkToken?: string;
  initialCode?: string;
  onBackToLogin: () => void;
}

export function ActivationPortalPage({ initialLinkToken = '', initialCode = '', onBackToLogin }: Props) {
  const [step, setStep] = useState<'verify' | 'consent' | 'form' | 'submitted'>('verify');
  const [linkToken, setLinkToken] = useState(initialLinkToken);
  const [code, setCode] = useState(initialCode);
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [nationalId, setNationalId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [invitation, setInvitation] = useState<InvitationDTO | null>(null);
  const [companyInfo, setCompanyInfo] = useState<{
    id: string;
    name: string;
    onboardingConfig: OnboardingConfig;
    departments: string[];
    workSites: WorkSite[];
  } | null>(null);
  const [draft, setDraft] = useState<OnboardingSubmissionDTO | null>(null);

  useEffect(() => {
    // Attempt restoring restricted onboarding session if already activated in cookie
    api
      .getOnboardingPortalForm()
      .then((res) => {
        setInvitation(res.invitation);
        setCompanyInfo(res.company);
        setDraft(res.draft);
        if (res.draft.status === 'Submitted') setStep('submitted');
        else if (res.draft.consentAccepted) setStep('form');
        else setStep('consent');
      })
      .catch(() => undefined);
  }, []);

  async function handleVerify(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.verifyActivation({
        code,
        linkToken: linkToken.trim() || undefined,
        email,
        mobile,
        nationalId,
      });
      setInvitation(res.invitation);
      setCompanyInfo(res.company);
      setDraft(res.draft);
      setStep(res.draft.consentAccepted ? 'form' : 'consent');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleUpload(kind: 'photo' | 'id_document', e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await api.uploadOnboardingFile({
          originalName: file.name,
          mimeType: file.type || 'application/octet-stream',
          dataBase64: String(reader.result || ''),
          kind,
        });
        setDraft((prev) =>
          prev
            ? {
                ...prev,
                photoFileId: kind === 'photo' ? res.file.id : prev.photoFileId,
                idDocumentFileId: kind === 'id_document' ? res.file.id : prev.idDocumentFileId,
              }
            : prev,
        );
        setNotice(`Uploaded ${res.file.originalName} securely (${Math.round(res.file.sizeBytes / 1024)} KB)`);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Upload failed');
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  async function handleSaveDraft() {
    if (!draft) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await api.saveOnboardingPortalDraft(draft);
      setDraft(res.draft);
      setNotice('Draft saved safely.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save draft');
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitForm(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.submitOnboardingPortal(draft);
      setDraft(res.submission);
      setInvitation(res.invitation);
      setStep('submitted');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed');
    } finally {
      setBusy(false);
    }
  }

  const sections = companyInfo?.onboardingConfig.sections;

  const stepIndex = step === 'verify' ? 0 : step === 'consent' ? 1 : step === 'form' ? 2 : 3;

  return (
    <div style={{ width: '100%', maxWidth: 740, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <div>
            <h2 style={{ fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', margin: 0, color: 'var(--ink)' }}>
              Employee Activation & Onboarding
            </h2>
            <p className={pagesStyles.moduleMeta} style={{ marginTop: 4 }}>
              {companyInfo ? `${companyInfo.name} · Restricted Onboarding Portal` : 'Verify your one-time invitation code & identity'}
            </p>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={onBackToLogin}>
            Back to Sign In
          </Button>
        </div>

        <div style={{ marginBottom: 20 }}>
          <Stepper
            steps={[
              { id: 'verify', label: 'Verify Identity', completed: stepIndex > 0 },
              { id: 'consent', label: 'Privacy Consent', completed: stepIndex > 1 },
              { id: 'form', label: 'Profile & Docs', completed: stepIndex > 2 },
              { id: 'submitted', label: 'Submitted', completed: false },
            ]}
            activeId={step}
          />
        </div>

        {error && <div className={pagesStyles.errorBox} role="alert" style={{ marginBottom: 12 }}>{error}</div>}
        {notice && <div className={pagesStyles.successBox} role="status" style={{ marginBottom: 12 }}>{notice}</div>}

      {step === 'verify' && (
        <form className={pagesStyles.modalForm} onSubmit={handleVerify}>
          <div className={pagesStyles.twoCol}>
            <TextField
              id="act-code"
              label="One-Time Activation Code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="XXXX-XXXX"
              required
            />
            <TextField
              id="act-token"
              label="Activation Link Token (optional if link opened)"
              value={linkToken}
              onChange={(e) => setLinkToken(e.target.value)}
              placeholder="Paste token from link if applicable"
            />
          </div>
          <TextField
            id="act-email"
            type="email"
            label="Invited Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@company.sa"
            required
          />
          <div className={pagesStyles.twoCol}>
            <TextField
              id="act-mobile"
              label="Invited Mobile Number"
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              placeholder="+9665XXXXXXXX"
              required
            />
            <TextField
              id="act-nid"
              label="National ID / Iqama / Passport"
              value={nationalId}
              onChange={(e) => setNationalId(e.target.value)}
              placeholder="10XXXXXXXX or 20XXXXXXXX"
              required
            />
          </div>
          <Button type="submit" disabled={busy}>
            Verify & Continue to Consent
          </Button>
        </form>
      )}

      {step === 'consent' && draft && (
        <div className={pagesStyles.modalForm}>
          <div className={pagesStyles.dbStatusRow}>
            <div>
              <strong>Data Privacy & Attendance Monitoring Consent</strong>
              <p className={pagesStyles.moduleMeta} style={{ marginTop: 6 }}>
                Your national ID, mobile number, profile photograph, and shift-hours geofence / heartbeat checks are processed
                exclusively for employment, safety roll-call, and payroll verification. Off-shift locations are never stored.
              </p>
            </div>
          </div>
          <label className={pagesStyles.checkboxRow}>
            <input
              type="checkbox"
              checked={draft.consentAccepted}
              onChange={(e) => setDraft({ ...draft, consentAccepted: e.target.checked })}
            />
            <span>I accept the privacy notice and attendance verification consent (v1.0)</span>
          </label>
          <div className={pagesStyles.actionRow}>
            <Button
              disabled={!draft.consentAccepted}
              onClick={async () => {
                await handleSaveDraft();
                setStep('form');
              }}
            >
              Accept & Continue to Onboarding Form
            </Button>
          </div>
        </div>
      )}

      {step === 'form' && draft && companyInfo && (
        <form className={pagesStyles.modalForm} onSubmit={handleSubmitForm}>
          {draft.reviewComment && (
            <div className={pagesStyles.errorBox}>
              HR Requested Changes: {draft.reviewComment}
            </div>
          )}

          {sections?.namesEnAr !== false && (
            <div className={pagesStyles.twoCol}>
              <TextField
                id="ob-name-en"
                label="Full Name (English)"
                value={draft.fullNameEn}
                onChange={(e) => setDraft({ ...draft, fullNameEn: e.target.value })}
                required
              />
              <TextField
                id="ob-name-ar"
                label="الاسم الكامل (بالعربية)"
                value={draft.fullNameAr}
                onChange={(e) => setDraft({ ...draft, fullNameAr: e.target.value })}
              />
            </div>
          )}

          {sections?.photo !== false && (
            <div>
              <label className={pagesStyles.sectionHeading} htmlFor="ob-photo">
                Profile Photo (Camera or Upload, max 5 MB)
              </label>
              <input
                id="ob-photo"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="user"
                onChange={(e) => void handleUpload('photo', e)}
              />
              {draft.photoFileId && <span className={pagesStyles.moduleMeta}> · Photo uploaded</span>}
            </div>
          )}

          {sections?.personalDetails !== false && (
            <>
              <div className={pagesStyles.twoCol}>
                <TextField
                  id="ob-dob"
                  type="date"
                  label="Date of Birth"
                  value={draft.dateOfBirth}
                  onChange={(e) => setDraft({ ...draft, dateOfBirth: e.target.value })}
                />
                <TextField
                  id="ob-nat"
                  label="Nationality"
                  value={draft.nationality}
                  onChange={(e) => setDraft({ ...draft, nationality: e.target.value })}
                />
              </div>
              <TextAreaField
                id="ob-addr"
                label="Residential Address"
                value={draft.address}
                onChange={(e) => setDraft({ ...draft, address: e.target.value })}
              />
            </>
          )}

          {sections?.emergencyContact !== false && (
            <div className={pagesStyles.twoCol}>
              <TextField
                id="ob-emg-name"
                label="Emergency Contact Name"
                value={draft.emergencyContactName}
                onChange={(e) => setDraft({ ...draft, emergencyContactName: e.target.value })}
              />
              <TextField
                id="ob-emg-phone"
                label="Emergency Contact Mobile"
                value={draft.emergencyContactPhone}
                onChange={(e) => setDraft({ ...draft, emergencyContactPhone: e.target.value })}
              />
            </div>
          )}

          {sections?.jobDetails !== false && (
            <div className={pagesStyles.twoCol}>
              <SelectField
                id="ob-dept"
                label="Department"
                value={draft.department}
                onChange={(e) => setDraft({ ...draft, department: e.target.value })}
              >
                {companyInfo.departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </SelectField>
              <SelectField
                id="ob-site"
                label="Assigned Work Site"
                value={draft.workSiteId}
                onChange={(e) => setDraft({ ...draft, workSiteId: e.target.value })}
              >
                <option value="">Select site...</option>
                {companyInfo.workSites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </SelectField>
            </div>
          )}

          {sections?.idDocument !== false && (
            <div>
              <label className={pagesStyles.sectionHeading} htmlFor="ob-iddoc">
                ID / Iqama / Passport Document (PDF / JPG / PNG, max 5 MB)
              </label>
              <input
                id="ob-iddoc"
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                onChange={(e) => void handleUpload('id_document', e)}
              />
              {draft.idDocumentFileId && <span className={pagesStyles.moduleMeta}> · ID Document uploaded</span>}
            </div>
          )}

          {sections?.customFields !== false &&
            companyInfo.onboardingConfig.customFieldDefinitions.map((cf) => (
              <TextField
                key={cf.key}
                id={`ob-cf-${cf.key}`}
                label={cf.label}
                value={draft.customFields[cf.key] || ''}
                required={cf.required}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    customFields: { ...draft.customFields, [cf.key]: e.target.value },
                  })
                }
              />
            ))}

          <div className={pagesStyles.actionRow}>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void handleSaveDraft()}>
              Save Draft
            </Button>
            <Button type="submit" disabled={busy}>
              Submit for HR Approval
            </Button>
          </div>
        </form>
      )}

      {step === 'submitted' && (
        <div className={pagesStyles.modalForm}>
          <div className={pagesStyles.dbStatusRow}>
            <div>
              <strong>Onboarding Submitted — Pending Admin Approval</strong>
              <p className={pagesStyles.moduleMeta} style={{ marginTop: 6 }}>
                Your onboarding form has been sent to HR / Admin for review. You cannot access attendance features until approved
                and issued your Employee ID and temporary password.
              </p>
            </div>
            <StatusChip tone="peach" label={invitation?.status || 'Submitted'} />
          </div>
        </div>
      )}
      </Card>
    </div>
  );
}
