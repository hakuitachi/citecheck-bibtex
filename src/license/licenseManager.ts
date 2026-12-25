import { CreemLicenseClient, evaluateCreemPayload } from "./creemClient";

export const REVALIDATE_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const SECRET_LICENSE_KEY = "citecheck.pro.licenseKey";
const SECRET_INSTANCE_ID = "citecheck.pro.instanceId";
const STATE_CACHE_KEY = "citecheck.pro.licenseCache";

export interface SecretStoreLike {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export interface StateStoreLike {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): PromiseLike<void>;
}

export interface CachedLicenseState {
  status: "active" | "inactive" | "invalid";
  lastValidatedAt: number; // epoch ms
  activation?: number;
  activationLimit?: number | null;
  productId?: string;
  isLocalTest?: boolean;
}

export interface LicenseConfig {
  expectedProductId: string;
  apiBaseUrl: string;
  allowLocalTestLicense?: boolean;
  instanceName?: string;
}

export interface LicenseStatusReport {
  isPro: boolean;
  source: "live" | "cache_fresh" | "offline_grace" | "local_test" | "none" | "revoked";
  message: string;
  activation?: number;
  activationLimit?: number | null;
  lastValidatedAt?: number;
}

export class LicenseManager {
  private readonly secrets: SecretStoreLike;
  private readonly state: StateStoreLike;
  private readonly getConfig: () => LicenseConfig;
  private readonly fetchFn?: typeof fetch;
  private readonly nowFn: () => number;

  constructor(opts: {
    secrets: SecretStoreLike;
    state: StateStoreLike;
    getConfig: () => LicenseConfig;
    fetchFn?: typeof fetch;
    nowFn?: () => number;
  }) {
    this.secrets = opts.secrets;
    this.state = opts.state;
    this.getConfig = opts.getConfig;
    this.fetchFn = opts.fetchFn;
    this.nowFn = opts.nowFn || (() => Date.now());
  }

  private getClient(): CreemLicenseClient {
    const cfg = this.getConfig();
    return new CreemLicenseClient({
      apiBaseUrl: cfg.apiBaseUrl,
      fetchFn: this.fetchFn,
    });
  }

  async activate(rawKey: string): Promise<LicenseStatusReport> {
    const key = rawKey.trim();
    const cfg = this.getConfig();
    if (!key) {
      return { isPro: false, source: "none", message: "License key cannot be empty." };
    }

    // Explicitly guarded local test license mode for pre-release offline QA only
    if (cfg.allowLocalTestLicense === true && key === "CITECHECK-LOCAL-TEST-PRO") {
      await this.secrets.store(SECRET_LICENSE_KEY, key);
      await this.secrets.store(SECRET_INSTANCE_ID, "local-test-instance");
      const cache: CachedLicenseState = {
        status: "active",
        lastValidatedAt: this.nowFn(),
        productId: cfg.expectedProductId,
        isLocalTest: true,
      };
      await this.state.update(STATE_CACHE_KEY, cache);
      return {
        isPro: true,
        source: "local_test",
        message: "Local test Pro license enabled (dev mode).",
        lastValidatedAt: cache.lastValidatedAt,
      };
    }

    const client = this.getClient();
    const instanceName = cfg.instanceName || `VS Code (${process.platform})`;
    const res = await client.activate(key, instanceName);

    if (!res.ok) {
      return {
        isPro: false,
        source: res.kind === "not_found" ? "revoked" : "none",
        message: `Activation failed: ${res.error}`,
      };
    }

    const evalRes = evaluateCreemPayload(res.data, cfg.expectedProductId);
    if (!evalRes.valid || !res.data.instance?.id) {
      return {
        isPro: false,
        source: "revoked",
        message: `Activation rejected: ${evalRes.reason || "Missing instance ID."}`,
      };
    }

    // Persist key & instanceId strictly in SecretStorage
    await this.secrets.store(SECRET_LICENSE_KEY, key);
    await this.secrets.store(SECRET_INSTANCE_ID, res.data.instance.id);

    const cache: CachedLicenseState = {
      status: "active",
      lastValidatedAt: this.nowFn(),
      activation: res.data.activation,
      activationLimit: res.data.activation_limit ?? null,
      productId: res.data.product_id,
    };
    await this.state.update(STATE_CACHE_KEY, cache);

    return {
      isPro: true,
      source: "live",
      message: `Pro license activated (${cache.activation ?? 1}/${cache.activationLimit ?? "∞"} devices).`,
      activation: cache.activation,
      activationLimit: cache.activationLimit,
      lastValidatedAt: cache.lastValidatedAt,
    };
  }

  async checkStatus(forceOnline = false): Promise<LicenseStatusReport> {
    const cfg = this.getConfig();
    const key = await this.secrets.get(SECRET_LICENSE_KEY);
    const instanceId = await this.secrets.get(SECRET_INSTANCE_ID);
    const cache = this.state.get<CachedLicenseState>(STATE_CACHE_KEY);

    if (!key || !instanceId) {
      return {
        isPro: false,
        source: "none",
        message: "No Pro license activated (using Free tier).",
      };
    }

    // Local test mode check
    if (cache?.isLocalTest) {
      if (cfg.allowLocalTestLicense === true && key === "CITECHECK-LOCAL-TEST-PRO") {
        return {
          isPro: true,
          source: "local_test",
          message: "Local test Pro license active (dev mode).",
          lastValidatedAt: cache.lastValidatedAt,
        };
      }
      await this.clearLocalState();
      return {
        isPro: false,
        source: "revoked",
        message: "Local test mode is disabled; test license cleared.",
      };
    }

    const now = this.nowFn();
    // Respect 24-hour revalidation throttle unless forced
    if (
      !forceOnline &&
      cache?.status === "active" &&
      cache.productId === cfg.expectedProductId &&
      now - cache.lastValidatedAt < REVALIDATE_INTERVAL_MS
    ) {
      return {
        isPro: true,
        source: "cache_fresh",
        message: "Pro license active (cached within 24h).",
        activation: cache.activation,
        activationLimit: cache.activationLimit,
        lastValidatedAt: cache.lastValidatedAt,
      };
    }

    // Perform live Creem /v1/client/licenses/validate
    const client = this.getClient();
    const res = await client.validate(key, instanceId);

    if (res.ok) {
      const evalRes = evaluateCreemPayload(res.data, cfg.expectedProductId);
      if (evalRes.valid) {
        const updated: CachedLicenseState = {
          status: "active",
          lastValidatedAt: now,
          activation: res.data.activation,
          activationLimit: res.data.activation_limit ?? null,
          productId: res.data.product_id,
        };
        await this.state.update(STATE_CACHE_KEY, updated);
        return {
          isPro: true,
          source: "live",
          message: `Pro license verified (${updated.activation ?? 1}/${updated.activationLimit ?? "∞"} devices).`,
          activation: updated.activation,
          activationLimit: updated.activationLimit,
          lastValidatedAt: now,
        };
      }

      // Explicit invalid/expired/deactivated/wrong product_id -> revoke Pro
      await this.state.update(STATE_CACHE_KEY, {
        status: "invalid",
        lastValidatedAt: now,
      } satisfies CachedLicenseState);
      return {
        isPro: false,
        source: "revoked",
        message: `Pro license is no longer valid: ${evalRes.reason}`,
      };
    }

    // 404 means Creem definitively does not recognize the license/instance
    if (res.kind === "not_found") {
      await this.state.update(STATE_CACHE_KEY, {
        status: "invalid",
        lastValidatedAt: now,
      } satisfies CachedLicenseState);
      return {
        isPro: false,
        source: "revoked",
        message: `Pro license invalid (404): ${res.error}`,
      };
    }

    // Transient network / 429 / 5xx -> honor 7-day offline grace period
    if (
      cache?.status === "active" &&
      cache.productId === cfg.expectedProductId &&
      now - cache.lastValidatedAt <= OFFLINE_GRACE_MS
    ) {
      const daysLeft = Math.max(
        1,
        Math.ceil((OFFLINE_GRACE_MS - (now - cache.lastValidatedAt)) / (24 * 60 * 60 * 1000))
      );
      return {
        isPro: true,
        source: "offline_grace",
        message: `Pro active (offline grace period: ~${daysLeft}d remaining; ${res.error})`,
        activation: cache.activation,
        activationLimit: cache.activationLimit,
        lastValidatedAt: cache.lastValidatedAt,
      };
    }

    return {
      isPro: false,
      source: "none",
      message: `Online license verification required (offline grace period expired or no valid cache): ${res.error}`,
    };
  }

  async deactivate(): Promise<{ ok: boolean; message: string }> {
    const key = await this.secrets.get(SECRET_LICENSE_KEY);
    const instanceId = await this.secrets.get(SECRET_INSTANCE_ID);
    const cache = this.state.get<CachedLicenseState>(STATE_CACHE_KEY);

    if (!key || !instanceId) {
      await this.clearLocalState();
      return { ok: true, message: "No active Pro license was stored on this device." };
    }

    if (cache?.isLocalTest) {
      await this.clearLocalState();
      return { ok: true, message: "Local test Pro license cleared." };
    }

    const client = this.getClient();
    const res = await client.deactivate(key, instanceId);
    await this.clearLocalState();

    if (res.ok || res.kind === "not_found") {
      return {
        ok: true,
        message: "Pro license deactivated on this device and local credentials cleared.",
      };
    }

    return {
      ok: false,
      message: `Local credentials cleared, but Creem deactivation returned an error (${res.error}). You may retry or manage devices in your Creem customer portal.`,
    };
  }

  private async clearLocalState(): Promise<void> {
    await this.secrets.delete(SECRET_LICENSE_KEY);
    await this.secrets.delete(SECRET_INSTANCE_ID);
    await this.state.update(STATE_CACHE_KEY, undefined);
  }
}
