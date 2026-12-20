export type DuckDbNodeApi = typeof import('@duckdb/node-api');
export type DuckDbModule = DuckDbNodeApi;
export type DuckDbInstance = import('@duckdb/node-api').DuckDBInstance;
export type DuckDbConnection = import('@duckdb/node-api').DuckDBConnection;
export type DuckDbPreparedStatement = import('@duckdb/node-api').DuckDBPreparedStatement;

let duckdbResolved = false;
let cachedDuckDb: DuckDbNodeApi | null = null;
let cachedLoadError: string | null = null;
let warnedMissingDuckDb = false;
let testOverride: { loader?: () => Promise<DuckDbNodeApi | null> } | null = null;

/**
 * Allows automated tests to simulate a missing native `@duckdb/node-api` module
 * without removing packages from `node_modules`.
 */
export function setDuckDbLoaderOverrideForTests(
  loader: (() => Promise<DuckDbNodeApi | null>) | null,
): void {
  testOverride = loader ? { loader } : null;
  duckdbResolved = false;
  cachedDuckDb = null;
  cachedLoadError = null;
  warnedMissingDuckDb = false;
}

export async function getOptionalDuckDb(): Promise<DuckDbNodeApi | null> {
  if (testOverride?.loader) {
    try {
      const mod = await testOverride.loader();
      cachedDuckDb = mod ?? null;
      cachedLoadError = mod ? null : 'Optional native module "@duckdb/node-api" is unavailable (simulated).';
      duckdbResolved = true;
      return cachedDuckDb;
    } catch (err) {
      cachedDuckDb = null;
      cachedLoadError = err instanceof Error ? err.message : String(err);
      duckdbResolved = true;
      return null;
    }
  }

  if (duckdbResolved) return cachedDuckDb;

  try {
    const mod = await import('@duckdb/node-api');
    if (mod && typeof mod.DuckDBInstance?.create === 'function') {
      cachedDuckDb = mod;
      cachedLoadError = null;
    } else {
      cachedDuckDb = null;
      cachedLoadError = '@duckdb/node-api loaded without DuckDBInstance.create export.';
    }
  } catch (err) {
    cachedDuckDb = null;
    cachedLoadError =
      err instanceof Error
        ? err.message
        : 'Optional native module "@duckdb/node-api" could not be loaded.';
  }

  duckdbResolved = true;
  if (!cachedDuckDb && !warnedMissingDuckDb) {
    warnedMissingDuckDb = true;
    console.warn(
      `[duckdb] Optional native module "@duckdb/node-api" could not be loaded (${cachedLoadError}); falling back to the built-in in-memory adapter.`,
    );
  }
  return cachedDuckDb;
}

export function isDuckDbLoadedSync(): boolean {
  return Boolean(duckdbResolved && cachedDuckDb);
}

export function getDuckDbLoadError(): string | null {
  return cachedLoadError;
}
