import type { FieldCipher } from './crypto.ts';
import type { Company, DataStore } from './store.ts';
import { normalizeCompanyCode } from './store.ts';

export interface DedicatedDBConfig {
  provider: 'memory' | 'mongo' | 'mysql';
  encryptedUriRef?: string;
  databaseName?: string;
}

export interface TenantRouteConfig {
  companyId: string;
  companyCode?: string;
  companySlug: string;
  dedicatedDbConfigured: boolean;
  dedicatedDb?: DedicatedDBConfig;
}

export interface TenantResolver {
  resolveByCodeOrSlug(codeOrSlug: string): Promise<Company | null>;
  resolveTenantRoute(companyId: string): Promise<TenantRouteConfig | null>;
  setDedicatedDbConfig(companyId: string, config: DedicatedDBConfig | null): Promise<void>;
}

export function sanitizeTenantRouteForClient(route: TenantRouteConfig): Omit<TenantRouteConfig, 'dedicatedDb'> {
  return {
    companyId: route.companyId,
    companyCode: route.companyCode,
    companySlug: route.companySlug,
    dedicatedDbConfigured: route.dedicatedDbConfigured,
  };
}

export class StaticTenantResolver implements TenantResolver {
  private readonly getStore: () => DataStore;
  private readonly cipher: FieldCipher;

  constructor(getStore: () => DataStore, cipher: FieldCipher) {
    this.getStore = getStore;
    this.cipher = cipher;
  }

  async resolveByCodeOrSlug(codeOrSlug: string): Promise<Company | null> {
    const clean = (codeOrSlug || '').trim();
    if (!clean) return null;
    const store = this.getStore();
    return (
      (await store.findCompanyByCode(normalizeCompanyCode(clean))) ??
      (await store.findCompanyBySlug(clean.toLowerCase())) ??
      (await store.getCompanyById(clean))
    );
  }

  async resolveTenantRoute(companyId: string): Promise<TenantRouteConfig | null> {
    const store = this.getStore();
    const company = await store.getCompanyById(companyId);
    if (!company) return null;
    let dedicatedDb: DedicatedDBConfig | undefined;
    if (company.dedicatedDbConfigRef) {
      try {
        const parsed = JSON.parse(this.cipher.decrypt(company.dedicatedDbConfigRef)) as DedicatedDBConfig;
        dedicatedDb = parsed;
      } catch {
        dedicatedDb = undefined;
      }
    }
    return {
      companyId: company.id,
      companyCode: company.code,
      companySlug: company.slug,
      dedicatedDbConfigured: Boolean(company.dedicatedDbConfigured),
      dedicatedDb,
    };
  }

  async setDedicatedDbConfig(companyId: string, config: DedicatedDBConfig | null): Promise<void> {
    const store = this.getStore();
    const company = await store.getCompanyById(companyId);
    if (!company) {
      throw new Error('Company not found');
    }
    if (!config) {
      company.dedicatedDbConfigured = false;
      company.dedicatedDbConfigRef = undefined;
    } else {
      company.dedicatedDbConfigured = true;
      company.dedicatedDbConfigRef = this.cipher.encrypt(JSON.stringify(config));
    }
    company.updatedAtUtc = new Date().toISOString();
    await store.updateCompany(company);
  }
}
