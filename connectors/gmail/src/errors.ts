import type { ProviderErrorCode } from "./types.ts";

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

  toJSON(): {
    code: ProviderErrorCode;
    message: string;
    retryable?: boolean;
    retryAfterMs?: number;
  } {
    const out: {
      code: ProviderErrorCode;
      message: string;
      retryable?: boolean;
      retryAfterMs?: number;
    } = { code: this.code, message: this.detail };
    if (this.retryable !== undefined) out.retryable = this.retryable;
    if (this.retryAfterMs !== undefined) out.retryAfterMs = this.retryAfterMs;
    return out;
  }
}

interface GoogleErrorLike {
  code?: number | string;
  status?: number;
  response?: {
    status?: number;
    headers?: Headers | Record<string, string | string[] | undefined>;
    data?: {
      error?: {
        code?: number;
        status?: string;
        errors?: Array<{ reason?: string }>;
      };
    };
  };
  errors?: Array<{ reason?: string }>;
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

/** Maps Google Gmail API errors to `ProviderErrorCode` without ever echoing addresses, subjects, or bodies. */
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
  const retryAfterMs = parseRetryAfterMs(getHeader(g.response?.headers, "retry-after"));

  if (status === 401) {
    return new ProviderOpError("UNAUTHORIZED", `Gmail authentication failed (${context})`);
  }
  if (status === 403) {
    if (reasons.some((r) => RATE_LIMIT_REASONS.has(r))) {
      return new ProviderOpError("RATE_LIMITED", `Gmail rate limit exceeded (${context})`, {
        retryable: true,
        retryAfterMs,
      });
    }
    return new ProviderOpError("FORBIDDEN", `Gmail permission denied (${context})`);
  }
  if (status === 404 || status === 410) {
    return new ProviderOpError("NOT_FOUND", `Gmail resource not found (${context})`);
  }
  if (status === 409 || status === 412) {
    return new ProviderOpError("CONFLICT", `Gmail conflict (${context})`);
  }
  if (status === 413) {
    return new ProviderOpError("PAYLOAD_TOO_LARGE", `Gmail payload too large (${context})`);
  }
  if (status === 429) {
    return new ProviderOpError("RATE_LIMITED", `Gmail rate limit exceeded (${context})`, {
      retryable: true,
      retryAfterMs,
    });
  }
  if (status === 400 || status === 422) {
    return new ProviderOpError("INVALID_INPUT", `Gmail rejected request (${context})`);
  }
  if (status !== undefined && status >= 500) {
    return new ProviderOpError(
      "UNAVAILABLE",
      `Gmail temporarily unavailable (${context}, HTTP ${status})`,
      { retryable: true, retryAfterMs },
    );
  }
  return new ProviderOpError("UNAVAILABLE", `Gmail request failed (${context})`, {
    retryable: true,
  });
}
