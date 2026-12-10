import type { ProviderError, ProviderErrorCode } from "./types.ts";

export class ProviderOpError extends Error {
  readonly code: ProviderErrorCode;
  readonly detail: string;
  readonly retryable?: boolean;
  readonly retryAfterMs?: number;

  constructor(
    code: ProviderErrorCode,
    detail: string,
    opts?: { retryable?: boolean; retryAfterMs?: number },
  ) {
    super(detail);
    this.name = "ProviderOpError";
    this.code = code;
    this.detail = detail;
    if (opts?.retryable !== undefined) this.retryable = opts.retryable;
    if (opts?.retryAfterMs !== undefined) this.retryAfterMs = opts.retryAfterMs;
  }

  toJSON(): ProviderError {
    const out: ProviderError = { code: this.code, message: this.detail };
    if (this.retryable !== undefined) out.retryable = this.retryable;
    if (this.retryAfterMs !== undefined) out.retryAfterMs = this.retryAfterMs;
    return out;
  }
}

interface GoogleErrorLike {
  code?: number | string;
  status?: number;
  message?: string;
  response?: {
    status?: number;
    headers?: Headers | Record<string, string | string[] | undefined>;
    data?: {
      error?: {
        code?: number;
        message?: string;
        status?: string;
        errors?: Array<{ reason?: string; message?: string }>;
      };
    };
  };
  errors?: Array<{ reason?: string; message?: string }>;
}

function getHeader(
  headers: Headers | Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name) ?? undefined;
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

function parseRetryAfterMs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts)) return Math.max(0, ts - Date.now());
  return undefined;
}

const RATE_LIMIT_REASONS = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "quotaExceeded",
  "dailyLimitExceeded",
]);

export function mapGoogleError(err: unknown, context: string): ProviderOpError {
  if (err instanceof ProviderOpError) return err;
  const g = (err ?? {}) as GoogleErrorLike;
  const status = typeof g.response?.status === "number"
    ? g.response.status
    : typeof g.status === "number"
    ? g.status
    : typeof g.code === "number"
    ? g.code
    : undefined;

  const reasons = (g.response?.data?.error?.errors ?? g.errors ?? [])
    .map((e) => e.reason ?? "")
    .filter(Boolean);
  const rpcStatus = g.response?.data?.error?.status ?? "";
  const apiMsg = g.response?.data?.error?.message ?? "";
  const retryAfterMs = parseRetryAfterMs(getHeader(g.response?.headers, "retry-after"));

  if (status === 401) {
    return new ProviderOpError("UNAUTHORIZED", `Google Contacts authentication failed (${context})`);
  }
  if (status === 403) {
    if (reasons.some((r) => RATE_LIMIT_REASONS.has(r)) || rpcStatus === "RESOURCE_EXHAUSTED") {
      return new ProviderOpError(
        "RATE_LIMITED",
        `Google Contacts rate limit exceeded (${context})`,
        { retryable: true, retryAfterMs },
      );
    }
    return new ProviderOpError("FORBIDDEN", `Google Contacts permission denied (${context})`);
  }
  if (status === 404 || status === 410) {
    return new ProviderOpError("NOT_FOUND", `Google Contacts resource not found (${context})`);
  }
  if (
    status === 409 ||
    status === 412 ||
    rpcStatus === "FAILED_PRECONDITION" ||
    (status === 400 && /etag/i.test(apiMsg))
  ) {
    return new ProviderOpError("CONFLICT", `Google Contacts etag conflict (${context})`);
  }
  if (status === 413) {
    return new ProviderOpError("PAYLOAD_TOO_LARGE", `Google Contacts payload too large (${context})`);
  }
  if (status === 429) {
    return new ProviderOpError(
      "RATE_LIMITED",
      `Google Contacts rate limit exceeded (${context})`,
      { retryable: true, retryAfterMs },
    );
  }
  if (status === 400 || status === 422) {
    return new ProviderOpError("INVALID_INPUT", `Google Contacts rejected request (${context})`);
  }
  if (status !== undefined && status >= 500) {
    return new ProviderOpError(
      "UNAVAILABLE",
      `Google Contacts temporarily unavailable (${context}, HTTP ${status})`,
      { retryable: true, retryAfterMs },
    );
  }
  return new ProviderOpError("UNAVAILABLE", `Google Contacts request failed (${context})`, {
    retryable: true,
  });
}
