import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  composePublicAppUrl,
  normalizeBasePath,
  normalizeOriginOrUrl,
} from '../../shared/base-path.ts';

export type WebPackageKind = 'full' | 'static';

export interface WebPackageStep {
  stepNumber: number;
  totalSteps: number;
  key: string;
  label: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  percent: number;
  message: string;
}

export interface WebPackageArtifact {
  kind: WebPackageKind;
  fileName: string;
  relativePath: string;
  version: string;
  sizeBytes: number;
  sha256: string;
  fileCount: number;
  buildDateUtc: string;
  basePath: string;
  apiBaseUrl: string;
  defaultCompanyCode: string;
  publicAppUrl: string;
  includedTopLevelItems: string[];
  excludedItems: string[];
  prunedOldZips: string[];
}

export interface WebPackageBuildResult extends WebPackageArtifact {
  fullPackage?: WebPackageArtifact;
  staticPackage?: WebPackageArtifact;
}

export interface WebPackageFileEntry {
  kind: WebPackageKind;
  fileName: string;
  relativePath: string;
  sizeBytes: number;
  sha256: string;
  createdAtUtc: string;
}

export interface WebPackageEnvironmentStatus {
  canBuild: boolean;
  hasVite: boolean;
  hasEsbuild: boolean;
  hasBuildScript: boolean;
  missingTools: string[];
  fallbackCommand: string;
  fallbackFiles: string[];
  message: string;
}

export interface WebPackageBuildOptions {
  basePath?: string;
  apiBaseUrl?: string;
  defaultCompanyCode?: string;
  publicAppUrl?: string;
}

export interface WebPackageBuildJob {
  jobId: string;
  status: 'idle' | 'running' | 'completed' | 'failed';
  startedAtUtc?: string;
  finishedAtUtc?: string;
  percent: number;
  options?: {
    basePath: string;
    apiBaseUrl: string;
    defaultCompanyCode: string;
    publicAppUrl: string;
  };
  steps: WebPackageStep[];
  logs: string[];
  result?: WebPackageBuildResult;
  error?: string;
  errorCode?: string;
  missingTools?: string[];
  fallbackCommand?: string;
  fallbackFiles?: string[];
}

const VALID_ZIP_NAME_RE = /^hrms-(full|static)-v[0-9A-Za-z._-]+\.zip$/;

const DEFAULT_STEPS: Array<Pick<WebPackageStep, 'stepNumber' | 'totalSteps' | 'key' | 'label'>> = [
  { stepNumber: 1, totalSteps: 5, key: 'preflight', label: 'Verify build tools & version' },
  { stepNumber: 2, totalSteps: 5, key: 'frontend_build', label: 'Build production frontend (Vite)' },
  { stepNumber: 3, totalSteps: 5, key: 'server_bundle', label: 'Compile Node 22 server (esbuild)' },
  { stepNumber: 4, totalSteps: 5, key: 'stage_audit', label: 'Stage Full & Static bundles & run secret audit' },
  { stepNumber: 5, totalSteps: 5, key: 'write_zip', label: 'Create dual zips in web-app/' },
];

const shaCache = new Map<string, { size: number; mtimeMs: number; sha256: string }>();

function fileSha256Cached(filePath: string, size: number, mtimeMs: number): string {
  const prev = shaCache.get(filePath);
  if (prev && prev.size === size && prev.mtimeMs === mtimeMs) {
    return prev.sha256;
  }
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  shaCache.set(filePath, { size, mtimeMs, sha256 });
  return sha256;
}

export function getWebAppDir(rootDir = process.cwd()): string {
  return path.resolve(rootDir, 'web-app');
}

export const getWebSetupDir = getWebAppDir;

function inferPackageKind(fileName: string): WebPackageKind {
  return /^hrms-static-/i.test(fileName) ? 'static' : 'full';
}

export function inspectBuildEnvironment(rootDir = process.cwd()): WebPackageEnvironmentStatus {
  const missingTools: string[] = [];
  const buildScriptPath = path.resolve(rootDir, 'deploy', 'build-package.mjs');
  const hasBuildScript = fs.existsSync(buildScriptPath);
  if (!hasBuildScript) {
    missingTools.push('deploy/build-package.mjs');
  }

  let hasVite = false;
  let hasEsbuild = false;
  const pkgJsonPath = path.resolve(rootDir, 'package.json');
  if (fs.existsSync(pkgJsonPath)) {
    const req = createRequire(pkgJsonPath);
    try {
      const vitePkgJson = req.resolve('vite/package.json');
      const vitePkg = JSON.parse(fs.readFileSync(vitePkgJson, 'utf8')) as {
        bin?: string | Record<string, string>;
      };
      const binRel = typeof vitePkg.bin === 'string' ? vitePkg.bin : vitePkg.bin?.vite || 'bin/vite.js';
      if (fs.existsSync(path.resolve(path.dirname(vitePkgJson), binRel))) {
        hasVite = true;
      }
    } catch {
      // vite missing
    }

    try {
      req.resolve('esbuild');
      hasEsbuild = true;
    } catch {
      // esbuild missing
    }
  } else {
    missingTools.push('package.json');
  }

  if (!hasVite) missingTools.push('vite');
  if (!hasEsbuild) missingTools.push('esbuild');
  if (!fs.existsSync(path.resolve(rootDir, 'server.ts'))) {
    missingTools.push('server.ts (source file)');
  }
  if (!fs.existsSync(path.join(rootDir, 'index.html'))) {
    missingTools.push('index.html (frontend entry)');
  }

  const fallbackCommand = 'npm run package:web';
  const fallbackFiles = ['deploy/build-package.mjs', 'web-app/README.txt'];
  const canBuild = missingTools.length === 0;
  const message = canBuild
    ? 'vite, esbuild, and deploy/build-package.mjs are available to build hrms-full and hrms-static packages in web-app/.'
    : `Cannot build the web deployment zips here because required build tools or source files are missing: ${missingTools.join(', ')}. ` +
      `Run \`${fallbackCommand}\` from a full development checkout using \`${fallbackFiles[0]}\`, or follow \`${fallbackFiles[1]}\`.`;

  return {
    canBuild,
    hasVite,
    hasEsbuild,
    hasBuildScript,
    missingTools,
    fallbackCommand,
    fallbackFiles,
    message,
  };
}

export function listBuiltWebPackages(rootDir = process.cwd()): WebPackageFileEntry[] {
  const dir = getWebAppDir(rootDir);
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const out: Array<WebPackageFileEntry & { mtimeMs: number }> = [];

  for (const d of entries) {
    if (!d.isFile() || !VALID_ZIP_NAME_RE.test(d.name)) continue;
    const abs = path.resolve(dir, d.name);
    if (!abs.startsWith(dir + path.sep)) continue;
    const st = fs.statSync(abs);
    out.push({
      kind: inferPackageKind(d.name),
      fileName: d.name,
      relativePath: `web-app/${d.name}`,
      sizeBytes: st.size,
      sha256: fileSha256Cached(abs, st.size, st.mtimeMs),
      createdAtUtc: st.mtime.toISOString(),
      mtimeMs: st.mtimeMs,
    });
  }

  out.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    return b.fileName.localeCompare(a.fileName);
  });

  return out.map(({ mtimeMs: _m, ...rest }) => rest);
}

export function resolveWebPackageDownloadPath(
  rootDir = process.cwd(),
  requestedFileName?: string,
): { filePath: string; fileName: string; sizeBytes: number } {
  const baseDir = getWebAppDir(rootDir);
  let targetName = (requestedFileName || '').trim();
  if (!targetName) {
    const available = listBuiltWebPackages(rootDir);
    if (available.length === 0) {
      const err = new Error('No built zip package was found in web-app/. Build web packages first.') as Error & {
        status?: number;
        code?: string;
      };
      err.status = 404;
      err.code = 'PACKAGE_NOT_FOUND';
      throw err;
    }
    targetName = available[0].fileName;
  }

  if (!VALID_ZIP_NAME_RE.test(targetName) || targetName.includes('..') || targetName.includes('/') || targetName.includes('\\')) {
    const err = new Error('Invalid deployment package file name requested.') as Error & {
      status?: number;
      code?: string;
    };
    err.status = 400;
    err.code = 'INVALID_PACKAGE_NAME';
    throw err;
  }

  const resolved = path.resolve(baseDir, targetName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    const err = new Error('Package path resolves outside web-app/.') as Error & {
      status?: number;
      code?: string;
    };
    err.status = 400;
    err.code = 'INVALID_PACKAGE_PATH';
    throw err;
  }

  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    const err = new Error(`Deployment package "${targetName}" does not exist in web-app/.`) as Error & {
      status?: number;
      code?: string;
    };
    err.status = 404;
    err.code = 'PACKAGE_NOT_FOUND';
    throw err;
  }

  return {
    filePath: resolved,
    fileName: targetName,
    sizeBytes: fs.statSync(resolved).size,
  };
}

export class WebPackageBuilder {
  private readonly rootDir: string;
  private activePromise: Promise<WebPackageBuildJob> | null = null;
  private currentJob: WebPackageBuildJob = {
    jobId: '',
    status: 'idle',
    percent: 0,
    steps: DEFAULT_STEPS.map((s) => ({ ...s, status: 'pending', percent: 0, message: 'Waiting to start' })),
    logs: [],
  };

  constructor(rootDir = process.cwd()) {
    this.rootDir = path.resolve(rootDir);
  }

  getEnvironment(): WebPackageEnvironmentStatus {
    return inspectBuildEnvironment(this.rootDir);
  }

  listPackages(): WebPackageFileEntry[] {
    return listBuiltWebPackages(this.rootDir);
  }

  getDownloadFile(requestedFileName?: string): { filePath: string; fileName: string; sizeBytes: number } {
    return resolveWebPackageDownloadPath(this.rootDir, requestedFileName);
  }

  getJobState(): WebPackageBuildJob {
    return {
      ...this.currentJob,
      steps: this.currentJob.steps.map((s) => ({ ...s })),
      logs: [...this.currentJob.logs],
      result: this.currentJob.result ? { ...this.currentJob.result } : undefined,
    };
  }

  async startBuild(waitForCompletion = true, rawOptions: WebPackageBuildOptions = {}): Promise<WebPackageBuildJob> {
    if (this.activePromise) {
      return waitForCompletion ? this.activePromise : this.getJobState();
    }

    const basePath = normalizeBasePath(rawOptions.basePath ?? process.env.BASE_PATH ?? '/');
    const apiBaseUrl = normalizeOriginOrUrl(rawOptions.apiBaseUrl ?? process.env.API_BASE_URL ?? '');
    const defaultCompanyCode = String(
      rawOptions.defaultCompanyCode ?? process.env.DEFAULT_COMPANY_CODE ?? '',
    )
      .trim()
      .toUpperCase();
    const publicAppUrl = composePublicAppUrl(
      rawOptions.publicAppUrl ?? process.env.PUBLIC_APP_URL ?? '',
      basePath,
    );

    const normalizedOpts = { basePath, apiBaseUrl, defaultCompanyCode, publicAppUrl };

    const envStatus = this.getEnvironment();
    const jobId = `pkg_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    if (!envStatus.canBuild) {
      const failedJob: WebPackageBuildJob = {
        jobId,
        status: 'failed',
        startedAtUtc: now,
        finishedAtUtc: now,
        percent: 0,
        options: normalizedOpts,
        steps: DEFAULT_STEPS.map((s, idx) => ({
          ...s,
          status: idx === 0 ? 'failed' : 'pending',
          percent: 0,
          message: idx === 0 ? envStatus.message : 'Skipped due to missing build tools',
        })),
        logs: [`[preflight] ${envStatus.message}`],
        error: envStatus.message,
        errorCode: 'BUILD_TOOLS_MISSING',
        missingTools: envStatus.missingTools,
        fallbackCommand: envStatus.fallbackCommand,
        fallbackFiles: envStatus.fallbackFiles,
      };
      this.currentJob = failedJob;
      return this.getJobState();
    }

    this.currentJob = {
      jobId,
      status: 'running',
      startedAtUtc: now,
      percent: 5,
      options: normalizedOpts,
      steps: DEFAULT_STEPS.map((s) => ({ ...s, status: 'pending', percent: 0, message: 'Queued' })),
      logs: [
        `[${now}] Starting dual hrms-full + hrms-static build (BASE_PATH=${basePath}, API_BASE_URL=${apiBaseUrl || 'same-origin'})...`,
      ],
    };

    const runPromise = this.executeBuildProcess(jobId, normalizedOpts);
    this.activePromise = runPromise;

    if (!waitForCompletion) {
      void runPromise.catch(() => {
        // state already captured inside currentJob
      });
      return this.getJobState();
    }

    return runPromise;
  }

  private async executeBuildProcess(
    jobId: string,
    options: NonNullable<WebPackageBuildJob['options']>,
  ): Promise<WebPackageBuildJob> {
    const buildScript = path.resolve(this.rootDir, 'deploy', 'build-package.mjs');
    const args = [
      buildScript,
      '--json-events',
      `--base-path=${options.basePath}`,
      `--api-base-url=${options.apiBaseUrl}`,
      `--company-code=${options.defaultCompanyCode}`,
    ];
    if (options.publicAppUrl) {
      args.push(`--public-app-url=${options.publicAppUrl}`);
    }

    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, args, {
          cwd: this.rootDir,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            BASE_PATH: options.basePath,
            API_BASE_URL: options.apiBaseUrl,
            DEFAULT_COMPANY_CODE: options.defaultCompanyCode,
          },
        });

        let stdoutBuf = '';
        let stderrBuf = '';

        const handleLine = (rawLine: string, isErr = false) => {
          const line = rawLine.trim();
          if (!line) return;
          if (line.startsWith('::G1B_EVENT::')) {
            try {
              const evt = JSON.parse(line.slice('::G1B_EVENT::'.length)) as Record<string, unknown>;
              if (evt.type === 'progress') {
                const idx = this.currentJob.steps.findIndex((s) => s.key === evt.key);
                if (idx >= 0) {
                  this.currentJob.steps[idx] = {
                    ...this.currentJob.steps[idx],
                    status: (evt.status as WebPackageStep['status']) || 'running',
                    percent: Number(evt.percent || this.currentJob.steps[idx].percent),
                    message: String(evt.message || ''),
                  };
                }
                if (typeof evt.percent === 'number') {
                  this.currentJob.percent = Math.max(this.currentJob.percent, evt.percent);
                }
                if (evt.message) {
                  this.currentJob.logs.push(`[step ${evt.stepNumber}/${evt.totalSteps}] ${String(evt.message)}`);
                }
              } else if (evt.type === 'result') {
                const { type: _t, ...resultPayload } = evt;
                this.currentJob.result = resultPayload as unknown as WebPackageBuildResult;
              } else if (evt.type === 'error') {
                this.currentJob.error = String(evt.message || 'Build failed');
              }
            } catch {
              this.currentJob.logs.push(line);
            }
            return;
          }
          if (this.currentJob.logs.length < 150) {
            this.currentJob.logs.push(isErr ? `[stderr] ${line}` : line);
          }
        };

        child.stdout.on('data', (chunk: Buffer) => {
          stdoutBuf += chunk.toString('utf8');
          const lines = stdoutBuf.split(/\r?\n/);
          stdoutBuf = lines.pop() || '';
          for (const l of lines) handleLine(l, false);
        });

        child.stderr.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          stderrBuf += text;
          const lines = text.split(/\r?\n/);
          for (const l of lines) handleLine(l, true);
        });

        child.on('error', (err) => reject(err));
        child.on('close', (code) => {
          if (stdoutBuf.trim()) handleLine(stdoutBuf, false);
          if (code === 0 && this.currentJob.result) {
            resolve();
          } else {
            const msg =
              this.currentJob.error ||
              stderrBuf.trim().split(/\r?\n/).slice(-3).join(' | ') ||
              `Packager exited with code ${code ?? 'unknown'}.`;
            reject(new Error(msg));
          }
        });
      });

      this.currentJob.status = 'completed';
      this.currentJob.percent = 100;
      this.currentJob.finishedAtUtc = new Date().toISOString();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.currentJob.status = 'failed';
      this.currentJob.error = msg;
      this.currentJob.errorCode = /missing build tool/i.test(msg) ? 'BUILD_TOOLS_MISSING' : 'BUILD_FAILED';
      this.currentJob.finishedAtUtc = new Date().toISOString();
      const runningIdx = this.currentJob.steps.findIndex((s) => s.status === 'running');
      const targetIdx = runningIdx >= 0 ? runningIdx : 0;
      this.currentJob.steps[targetIdx] = {
        ...this.currentJob.steps[targetIdx],
        status: 'failed',
        message: msg,
      };
      this.currentJob.logs.push(`[error] ${msg}`);
    } finally {
      if (this.currentJob.jobId === jobId) {
        this.activePromise = null;
      }
    }

    return this.getJobState();
  }
}
