/**
 * Creem Client License API integration (/v1/client/licenses/*).
 *
 * Security invariants:
 * - ZERO Creem API key is ever bundled or sent by this client.
 * - Uses public client endpoints requiring the product's
 *   "Let apps check keys without an API key" toggle to be enabled in Creem.
 * - Always checks status === "active", instance.status === "active",
 *   AND product_id === expectedProductId.
 */

import { Locale, isZhCn } from "../i18n";

export interface CreemLicenseInstance {
  id: string;
  name?: string;
  status: "active" | "deactivated" | string;
}

export interface CreemLicenseResponse {
  id?: string;
  status: "active" | "inactive" | "expired" | "disabled" | string;
  key?: string;
  product_id?: string;
  activation?: number;
  activation_limit?: number | null;
  expires_at?: string | null;
  instance?: CreemLicenseInstance;
}

export type CreemCallResult =
  | { ok: true; status: number; data: CreemLicenseResponse }
  | { ok: false; kind: "not_found" | "bad_request" | "transient"; status: number; error: string };

export interface CreemClientOptions {
  apiBaseUrl: string; // e.g. "https://api.creem.io" or "https://test-api.creem.io"
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  locale?: Locale;
}

export class CreemLicenseClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly locale?: Locale;

  constructor(opts: CreemClientOptions) {
    this.baseUrl = opts.apiBaseUrl.replace(/\/+$/, "");
    this.fetchFn = opts.fetchFn || fetch;
    this.timeoutMs = opts.timeoutMs ?? 12000;
    this.locale = opts.locale;
  }

  private async post(path: string, body: Record<string, string>): Promise<CreemCallResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);

      let parsed: any = undefined;
      try {
        parsed = await res.json();
      } catch {
        // Non-JSON response body
      }

      if (res.ok && parsed && typeof parsed === "object") {
        return { ok: true, status: res.status, data: parsed as CreemLicenseResponse };
      }

      const apiMessage = Array.isArray(parsed?.message)
        ? parsed.message.map(String).join("; ")
        : typeof parsed?.message === "string"
          ? parsed.message
          : undefined;

      const zh = isZhCn(this.locale);

      if (res.status === 404) {
        return {
          ok: false,
          kind: "not_found",
          status: 404,
          error: apiMessage || (zh ? "未找到该许可证密钥或设备实例（404）。" : "License key or instance not found (404)."),
        };
      }

      if (res.status === 400) {
        return {
          ok: false,
          kind: "bad_request",
          status: 400,
          error:
            apiMessage ||
            (zh
              ? "许可证请求被拒绝（400：已过期、已停用或激活数已达上限）。"
              : "License request rejected (400: expired, disabled, or activation limit reached)."),
        };
      }

      // 429, 5xx, or unexpected status -> transient (preserve offline grace period)
      return {
        ok: false,
        kind: "transient",
        status: res.status,
        error: apiMessage || (zh ? `Creem API 临时错误（HTTP ${res.status}）。` : `Creem API transient error (HTTP ${res.status}).`),
      };
    } catch (err: any) {
      clearTimeout(timer);
      return {
        ok: false,
        kind: "transient",
        status: 0,
        error: err?.message || (isZhCn(this.locale) ? "连接 Creem 时发生网络错误。" : "Network error contacting Creem."),
      };
    }
  }

  activate(key: string, instanceName: string): Promise<CreemCallResult> {
    return this.post("/v1/client/licenses/activate", {
      key: key.trim(),
      instance_name: instanceName,
    });
  }

  validate(key: string, instanceId: string): Promise<CreemCallResult> {
    return this.post("/v1/client/licenses/validate", {
      key: key.trim(),
      instance_id: instanceId,
    });
  }

  deactivate(key: string, instanceId: string): Promise<CreemCallResult> {
    return this.post("/v1/client/licenses/deactivate", {
      key: key.trim(),
      instance_id: instanceId,
    });
  }
}

/**
 * Evaluates whether a 200 OK Creem license payload grants active Pro access
 * for the expected product ID.
 */
export function evaluateCreemPayload(
  data: CreemLicenseResponse,
  expectedProductId: string,
  locale?: Locale
): { valid: boolean; reason?: string } {
  const zh = isZhCn(locale);
  if (!expectedProductId || expectedProductId.trim().length === 0) {
    return { valid: false, reason: zh ? "未配置预期的 Creem product_id。" : "Expected Creem product_id is not configured." };
  }
  if (data.product_id !== expectedProductId) {
    return {
      valid: false,
      reason: zh
        ? `许可证密钥属于其他产品（实际为 “${data.product_id ?? "unknown"}”，应为 “${expectedProductId}”）。`
        : `License key belongs to a different product (got "${data.product_id ?? "unknown"}", expected "${expectedProductId}").`,
    };
  }
  if (data.status !== "active") {
    return {
      valid: false,
      reason: zh
        ? `许可证状态为 “${data.status}”（应为 “active”）。`
        : `License status is "${data.status}" (must be "active").`,
    };
  }
  if (!data.instance || data.instance.status !== "active") {
    return {
      valid: false,
      reason: zh
        ? `设备实例状态为 “${data.instance?.status ?? "missing"}”（应为 “active”）。`
        : `Device instance status is "${data.instance?.status ?? "missing"}" (must be "active").`,
    };
  }
  return { valid: true };
}
