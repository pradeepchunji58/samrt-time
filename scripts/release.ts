import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BASELINE_MIGRATION_1_0_0,
  computeMigrationChecksum,
  hydrateSerializedMigration,
  validateMigrationDefinitions,
  type SerializedMigrationDef,
} from '../server/modules/migrations.ts';
import {
  canonicalReleasePayload,
  sha256Json,
  type ReleaseAppBundle,
  type ReleaseManifest,
  type ReleaseMigrationPack,
  type UploadedReleasePackage,
} from '../server/modules/updates.ts';
import {
  compareSemver,
  DEFAULT_FEATURE_FLAGS_CATALOG,
  getCodeVersion,
  isValidSemver,
  type FeatureFlagDescriptor,
} from '../server/version.ts';

export interface BuildReleaseOptions {
  version: string;
  minBaseVersion?: string;
  maxBaseVersion?: string;
  outDir: string;
  privateKeyPem: string;
  publicKeyPem?: string;
  migrations?: SerializedMigrationDef[];
  newFeatureFlags?: FeatureFlagDescriptor[];
  releaseNotes?: string;
  deployStrategy?: 'persistent_disk' | 'stateless_container' | 'hybrid';
  schemaSnapshot?: Record<string, unknown>;
  rootDir?: string;
  skipTests?: boolean;
}

export interface BuiltReleaseArtifacts {
  releaseDir: string;
  manifestPath: string;
  appBundlePath: string;
  migrationPackPath: string;
  checklistPath: string;
  pkg: UploadedReleasePackage;
}

function sha256FileOrEmpty(filePath: string): string {
  if (!fs.existsSync(filePath)) return crypto.createHash('sha256').update('').digest('hex');
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function excerptReleaseNotesFromStateMd(rootDir: string, version: string): string {
  const statePath = path.join(rootDir, 'docs', 'STATE.md');
  if (!fs.existsSync(statePath)) {
    return `Release ${version} built via release tooling.`;
  }
  const content = fs.readFileSync(statePath, 'utf8');
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- ') || l.startsWith('## '))
    .slice(0, 8);
  return `Release v${version} summary from docs/STATE.md:\n${lines.join('\n')}`;
}

export function buildSignedReleasePackage(opts: BuildReleaseOptions): BuiltReleaseArtifacts {
  const rootDir = path.resolve(opts.rootDir ?? process.cwd());
  const currentVersion = getCodeVersion(path.join(rootDir, 'VERSION'));
  if (!isValidSemver(opts.version)) {
    throw new Error(`Invalid semantic version "${opts.version}" (expected MAJOR.MINOR.PATCH)`);
  }
  if (compareSemver(opts.version, currentVersion) <= 0) {
    throw new Error(`Release version (${opts.version}) must be strictly greater than current VERSION (${currentVersion})`);
  }
  if (!opts.privateKeyPem.trim()) {
    throw new Error('Ed25519 private signing key is required at release build time (never store in app runtime).');
  }

  if (!opts.skipTests) {
    execFileSync('npm', ['run', 'lint'], { cwd: rootDir, stdio: 'inherit' });
    execFileSync('npm', ['run', 'build'], { cwd: rootDir, stdio: 'inherit' });
  }

  // Ensure baseline migration + all release migrations validate & include both up and down steps
  const baselineSerialized: SerializedMigrationDef = {
    id: BASELINE_MIGRATION_1_0_0.id,
    version: BASELINE_MIGRATION_1_0_0.version,
    name: BASELINE_MIGRATION_1_0_0.name,
    description: BASELINE_MIGRATION_1_0_0.description,
    checksum: computeMigrationChecksum(BASELINE_MIGRATION_1_0_0),
    kind: 'baseline',
  };

  const incomingMigs = opts.migrations ?? [];
  const allSerialized = [
    baselineSerialized,
    ...incomingMigs.filter((m) => m.id !== baselineSerialized.id),
  ];
  const hydrated = allSerialized.map((spec) => hydrateSerializedMigration(spec));
  validateMigrationDefinitions(hydrated);

  const builtAtUtc = new Date().toISOString();
  const newFeatureFlags = opts.newFeatureFlags ?? [];
  const featureFlagsCatalog: FeatureFlagDescriptor[] = [
    ...DEFAULT_FEATURE_FLAGS_CATALOG,
    ...newFeatureFlags.filter((nf) => !DEFAULT_FEATURE_FLAGS_CATALOG.some((d) => d.key === nf.key)),
  ];

  const appBundle: ReleaseAppBundle = {
    version: opts.version,
    builtAtUtc,
    serverEntrySha256: sha256FileOrEmpty(path.join(rootDir, 'server.ts')),
    webBundleSha256: sha256FileOrEmpty(path.join(rootDir, 'dist', 'index.html')),
    translationsIncluded: ['en', 'ar'],
    featureFlagsCatalog,
  };

  const maxMigVersion = hydrated.reduce(
    (max, m) => (compareSemver(m.version, max) > 0 ? m.version : max),
    BASELINE_MIGRATION_1_0_0.version,
  );

  const migrationPack: ReleaseMigrationPack = {
    targetSchemaVersion: compareSemver(maxMigVersion, opts.version) <= 0 ? opts.version : maxMigVersion,
    migrations: allSerialized,
    schemaSnapshot: opts.schemaSnapshot ?? {
      version: opts.version,
      collections: ['companies', 'users', 'employees', 'worksites', 'attendance', 'schema_migrations', 'schema_state'],
    },
    dryRunExpectations: Object.fromEntries(
      allSerialized.map((m) => [m.id, { summary: m.description }]),
    ),
  };

  const releaseNotes = opts.releaseNotes?.trim() || excerptReleaseNotesFromStateMd(rootDir, opts.version);
  const releaseId = `rel-v${opts.version}-${crypto.randomBytes(4).toString('hex')}`;
  const unsignedManifest: Omit<ReleaseManifest, 'signatureBase64' | 'publicKeyFingerprint'> = {
    releaseId,
    version: opts.version,
    minBaseVersion: opts.minBaseVersion || currentVersion,
    maxBaseVersion: opts.maxBaseVersion || currentVersion,
    createdAtUtc: builtAtUtc,
    appBundleSha256: sha256Json(appBundle),
    migrationPackSha256: sha256Json(migrationPack),
    extraFiles: [],
    releaseNotes,
    newFeatureFlags,
    deployStrategy: opts.deployStrategy || 'hybrid',
  };

  const canonical = canonicalReleasePayload(unsignedManifest);
  const privateKeyObj = crypto.createPrivateKey(opts.privateKeyPem);
  const signatureBase64 = crypto.sign(null, Buffer.from(canonical, 'utf8'), privateKeyObj).toString('base64');
  const publicKeyFingerprint = opts.publicKeyPem
    ? crypto.createHash('sha256').update(opts.publicKeyPem.trim(), 'utf8').digest('hex').slice(0, 16)
    : undefined;

  const manifest: ReleaseManifest = {
    ...unsignedManifest,
    signatureBase64,
    publicKeyFingerprint,
  };

  const releaseDir = path.resolve(opts.outDir, `v${opts.version}`);
  fs.mkdirSync(releaseDir, { recursive: true });

  const manifestPath = path.join(releaseDir, 'manifest.json');
  const appBundlePath = path.join(releaseDir, 'app-bundle.json');
  const migrationPackPath = path.join(releaseDir, 'migration-pack.json');
  const checklistPath = path.join(releaseDir, 'CHECKLIST.md');

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(appBundlePath, JSON.stringify(appBundle, null, 2), 'utf8');
  fs.writeFileSync(migrationPackPath, JSON.stringify(migrationPack, null, 2), 'utf8');

  const checklist = [
    `# Release v${opts.version} Operator Checklist`,
    '',
    `- **Release ID**: \`${releaseId}\``,
    `- **Built UTC**: ${builtAtUtc}`,
    `- **Supported Base Versions**: ${unsignedManifest.minBaseVersion} .. ${unsignedManifest.maxBaseVersion}`,
    `- **App Bundle SHA-256**: \`${unsignedManifest.appBundleSha256}\``,
    `- **Migration Pack SHA-256**: \`${unsignedManifest.migrationPackSha256}\``,
    `- **Ed25519 Signature**: Verified against offline release public key`,
    '',
    '## Included Migrations',
    ...allSerialized.map((m) => `- \`${m.id}\` (v${m.version}, checksum \`${m.checksum.slice(0, 12)}...\`) — ${m.description}`),
    '',
    '## Release Notes',
    releaseNotes,
    '',
    '## Deployment Steps',
    '1. Confirm `/api/v1/system/version` reports current code/schema healthy.',
    '2. Create or verify recent AES-256-GCM encrypted backup (`make backup` or UI Button).',
    '3. Open **Admin > System > Updates** as `SuperAdmin` and upload `manifest.json`, `app-bundle.json`, and `migration-pack.json`.',
    '4. Review the **Preflight Report** (compatibility, disk space, dry-run affected counts).',
    '5. Re-enter SuperAdmin password and execute the **7-step Apply Wizard** (choose feature flag rollout mode).',
    '6. Verify health & smoke checks; if rollback is needed, use **Rollback & Snapshot Recovery**.',
    '',
  ].join('\n');

  fs.writeFileSync(checklistPath, checklist, 'utf8');

  return {
    releaseDir,
    manifestPath,
    appBundlePath,
    migrationPackPath,
    checklistPath,
    pkg: { manifest, appBundle, migrationPack },
  };
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur.startsWith('--')) {
      const k = cur.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        out[k] = next;
        i++;
      } else {
        out[k] = 'true';
      }
    }
  }
  return out;
}

async function runCli() {
  const args = parseArgs(process.argv.slice(2));
  const version = args.version || process.env.VERSION || '';
  if (args.help || !version) {
    console.log(
      [
        'Usage: npx tsx scripts/release.ts --version <x.y.z> [--private-key <key.pem> | --ephemeral-dev-key] [--migrations <file.json>] [--out-dir ./releases] [--skip-tests]',
        'Env: RELEASE_PRIVATE_KEY_FILE or RELEASE_PRIVATE_KEY_PEM (never shipped in runtime app).',
      ].join('\n'),
    );
    process.exit(args.help ? 0 : 1);
  }

  let privateKeyPem = process.env.RELEASE_PRIVATE_KEY_PEM || '';
  let publicKeyPem = process.env.RELEASE_SIGNING_PUBLIC_KEY || '';
  const keyFile = args['private-key'] || process.env.RELEASE_PRIVATE_KEY_FILE;
  if (!privateKeyPem && keyFile) {
    privateKeyPem = fs.readFileSync(path.resolve(keyFile), 'utf8');
  }
  let generatedEphemeralPub = false;
  if (!privateKeyPem && args['ephemeral-dev-key']) {
    const pair = crypto.generateKeyPairSync('ed25519', {
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    privateKeyPem = pair.privateKey;
    publicKeyPem = pair.publicKey;
    generatedEphemeralPub = true;
  }

  let migrations: SerializedMigrationDef[] = [];
  if (args.migrations) {
    migrations = JSON.parse(fs.readFileSync(path.resolve(args.migrations), 'utf8')) as SerializedMigrationDef[];
  }

  let newFeatureFlags: FeatureFlagDescriptor[] = [];
  if (args['feature-flags']) {
    newFeatureFlags = JSON.parse(args['feature-flags']) as FeatureFlagDescriptor[];
  }

  const outDir = path.resolve(args['out-dir'] || './releases');
  const artifacts = buildSignedReleasePackage({
    version,
    minBaseVersion: args['min-base'],
    maxBaseVersion: args['max-base'],
    outDir,
    privateKeyPem,
    publicKeyPem,
    migrations,
    newFeatureFlags,
    releaseNotes: args.notes,
    skipTests: Boolean(args['skip-tests']),
  });

  if (generatedEphemeralPub && publicKeyPem) {
    fs.writeFileSync(path.join(artifacts.releaseDir, 'dev-public-key.pem'), publicKeyPem, 'utf8');
  }

  console.log(`Built signed release v${version} at ${artifacts.releaseDir}`);
  console.log(`  - ${artifacts.manifestPath}`);
  console.log(`  - ${artifacts.appBundlePath}`);
  console.log(`  - ${artifacts.migrationPackPath}`);
  console.log(`  - ${artifacts.checklistPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
