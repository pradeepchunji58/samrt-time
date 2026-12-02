import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { FieldCipher } from '../crypto.ts';
import {
  InvitationStore,
  normalizeE164,
  normalizeEmail,
  parseInvitationSpreadsheet,
  toInvitationDTO,
  validateNationalId,
} from '../modules/invitations.ts';
import { formatEmployeeCode, LocalFileStorage, OnboardingStore } from '../modules/onboarding.ts';

function makeCipher() {
  return new FieldCipher(Buffer.alloc(32, 3), Buffer.alloc(32, 5));
}

test('Invitations: normalization, Saudi ID/Iqama validation, composite hash, duplicates, and masking', () => {
  const cipher = makeCipher();
  const invStore = new InvitationStore(cipher);

  assert.equal(normalizeEmail('  User.Name@Example.SA '), 'user.name@example.sa');
  assert.deepEqual(normalizeE164('0501234567'), { ok: true, value: '+966501234567' });
  assert.deepEqual(validateNationalId('saudi_national_id', '1099887766'), { ok: true, normalized: '1099887766' });
  assert.equal(validateNationalId('saudi_national_id', '2099887766').ok, false);
  assert.equal(validateNationalId('iqama', '2099887766').ok, true);
  assert.equal(validateNationalId('iqama', '1099887766').ok, false);

  const created = invStore.create({
    companyId: 'c-1',
    email: 'Test@Company.SA',
    mobile: '0551239999',
    nationalIdType: 'saudi_national_id',
    nationalId: '1011223344',
    fullName: 'Omar',
    invitedBy: 'hr-1',
  });
  assert.equal(created.ok, true);
  if (created.ok) {
    const dto = toInvitationDTO(created.record);
    assert.equal(dto.email, 'test@company.sa');
    assert.ok(dto.nationalIdMasked.endsWith('3344') && dto.nationalIdMasked.includes('*'));
    assert.ok(dto.mobileMasked.endsWith('9999') && dto.mobileMasked.includes('*'));
    assert.equal('nationalIdEncrypted' in dto, false);
  }

  // Reject duplicate
  const dup = invStore.create({
    companyId: 'c-1',
    email: 'test@company.sa',
    mobile: '+966551239999',
    nationalIdType: 'saudi_national_id',
    nationalId: '1011223344',
    invitedBy: 'hr-1',
  });
  assert.equal(dup.ok, false);
});

test('Invitations: CSV bulk import produces row-level error report', () => {
  const cipher = makeCipher();
  const invStore = new InvitationStore(cipher);
  const csv = [
    'email,mobile,nationalIdType,nationalId,name,department',
    'valid1@example.sa,0501112222,saudi_national_id,1022334455,Nadia,HR',
    'bad-email,0501112223,iqama,2022334455,Bad Email,Ops',
    'valid2@example.sa,0501112224,iqama,1022334456,Wrong Iqama Prefix,Ops',
  ].join('\n');

  const rows = parseInvitationSpreadsheet({ text: csv });
  const report = invStore.importBulk({ companyId: 'c-1', invitedBy: 'hr-1', rows });
  assert.equal(report.importedCount, 1);
  assert.equal(report.errorCount, 2);
  assert.equal(report.results[0].status, 'imported');
  assert.equal(report.results[1].rowNumber, 3);
  assert.equal(report.results[1].status, 'error');
  assert.equal(report.results[2].rowNumber, 4);
  assert.equal(report.results[2].status, 'error');
});

test('Onboarding: wrong, mismatched, expired, and reused activation codes fail with generic error', () => {
  const cipher = makeCipher();
  const invStore = new InvitationStore(cipher);
  const onboarding = new OnboardingStore();

  const invRes = invStore.create({
    companyId: 'c-1',
    email: 'candidate@example.sa',
    mobile: '+966509998877',
    nationalIdType: 'iqama',
    nationalId: '2055443322',
    invitedBy: 'hr-1',
  });
  assert.equal(invRes.ok, true);
  if (!invRes.ok) return;

  const t0 = 1_000_000;
  const ticket = onboarding.issueActivation({
    companyId: 'c-1',
    invitationId: invRes.record.id,
    expiresInHours: 2,
    nowMs: t0,
  });

  // Wrong code
  const wrongCode = onboarding.verifyActivation({
    code: 'WRNG-9999',
    linkToken: ticket.linkToken,
    email: 'candidate@example.sa',
    mobile: '+966509998877',
    nationalId: '2055443322',
    invitations: invStore,
    cipher,
    nowMs: t0 + 1000,
  });
  assert.equal(wrongCode.ok, false);

  // Mismatch on national ID returns exact same generic error
  const wrongKey = onboarding.verifyActivation({
    code: ticket.code,
    linkToken: ticket.linkToken,
    email: 'candidate@example.sa',
    mobile: '+966509998877',
    nationalId: '2999999999',
    invitations: invStore,
    cipher,
    nowMs: t0 + 2000,
  });
  assert.equal(wrongKey.ok, false);
  if (!wrongCode.ok && !wrongKey.ok) {
    assert.equal(wrongCode.error, wrongKey.error);
  }

  // Expired ticket fails
  const expired = onboarding.verifyActivation({
    code: ticket.code,
    linkToken: ticket.linkToken,
    email: 'candidate@example.sa',
    mobile: '+966509998877',
    nationalId: '2055443322',
    invitations: invStore,
    cipher,
    nowMs: t0 + 3 * 3600 * 1000,
  });
  assert.equal(expired.ok, false);

  // Reissue fresh ticket -> verify succeeds once -> reuse fails
  const fresh = onboarding.issueActivation({
    companyId: 'c-1',
    invitationId: invRes.record.id,
    expiresInHours: 4,
    nowMs: t0 + 4 * 3600 * 1000,
  });
  const okRes = onboarding.verifyActivation({
    code: fresh.code,
    linkToken: fresh.linkToken,
    email: 'CANDIDATE@EXAMPLE.SA',
    mobile: '0509998877',
    nationalId: '2055443322',
    invitations: invStore,
    cipher,
    nowMs: t0 + 4 * 3600 * 1000 + 1000,
  });
  assert.equal(okRes.ok, true);

  const reuseRes = onboarding.verifyActivation({
    code: fresh.code,
    linkToken: fresh.linkToken,
    email: 'candidate@example.sa',
    mobile: '+966509998877',
    nationalId: '2055443322',
    invitations: invStore,
    cipher,
    nowMs: t0 + 4 * 3600 * 1000 + 2000,
  });
  assert.equal(reuseRes.ok, false);
});

test('Onboarding: LocalFileStorage checks MIME/size and formatEmployeeCode renders templates', async () => {
  const storage = new LocalFileStorage(path.join(os.tmpdir(), 'sa-test-uploads'));
  await assert.rejects(() =>
    storage.put({
      companyId: 'c-1',
      ownerInvitationId: 'inv-1',
      originalName: 'evil.exe',
      mimeType: 'application/x-msdownload',
      buffer: Buffer.from('abc'),
    }),
  );

  const saved = await storage.put({
    companyId: 'c-1',
    ownerInvitationId: 'inv-1',
    originalName: '../portrait.png',
    mimeType: 'image/png',
    buffer: Buffer.from('pngbytes'),
  });
  const loaded = await storage.get(saved);
  assert.equal(loaded.toString(), 'pngbytes');
  await storage.delete(saved);

  const code = formatEmployeeCode('OPS-{YY}-{SEQ4}', 7, new Date('2026-03-10T00:00:00Z'));
  assert.equal(code, 'OPS-26-0007');
});
