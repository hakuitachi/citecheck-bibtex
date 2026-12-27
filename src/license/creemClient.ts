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
}

export class CreemLicenseClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: CreemClientOptions) {
    this.baseUrl = opts.apiBaseUrl.replace(/\/+$/, "");
    this.fetchFn = opts.fetchFn || fetch;
    this.timeoutMs = opts.timeoutMs ?? 12000;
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

      if (res.status === 404) {
        return {
          ok: false,
          kind: "not_found",
          status: 404,
          error: apiMessage || "License key or instance not found (404).",
        };
      }

      if (res.status === 400) {
        return {
          ok: false,
          kind: "bad_request",
          status: 400,
          error: apiMessage || "License request rejected (400: expired, disabled, or activation limit reached).",
        };
      }

      // 429, 5xx, or unexpected status -> transient (preserve offline grace period)
      return {
        ok: false,
        kind: "transient",
        status: res.status,
        error: apiMessage || `Creem API transient error (HTTP ${res.status}).`,
      };
    } catch (err: any) {
      clearTimeout(timer);
      return {
        ok: false,
        kind: "transient",
        status: 0,
        error: err?.message || "Network error contacting Creem.",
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
  expectedProductId: string
): { valid: boolean; reason?: string } {
  if (!expectedProductId || expectedProductId.trim().length === 0) {
    return { valid: false, reason: "Expected Creem product_id is not configured." };
  }
  if (data.product_id !== expectedProductId) {
    return {
      valid: false,
      reason: `License key belongs to a different product (got "${data.product_id ?? "unknown"}", expected "${expectedProductId}").`,
    };
  }
  if (data.status !== "active") {
    return { valid: false, reason: `License status is "${data.status}" (must be "active").` };
  }
  if (!data.instance || data.instance.status !== "active") {
    return {
      valid: false,
      reason: `Device instance status is "${data.instance?.status ?? "missing"}" (must be "active").`,
    };
  }
  return { valid: true };
}
