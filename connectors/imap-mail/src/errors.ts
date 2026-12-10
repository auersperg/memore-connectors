import type { ProviderErrorCode } from "./types.ts";

/**
 * Structured provider error whose `.code` is propagated by `providers/runtime/harness.ts`
 * in JSON-RPC `error.data.code` without leaking secrets, proxy credentials, or mail content.
 */
export class ProviderCallError extends Error {
  readonly code: ProviderErrorCode;
  readonly retryable?: boolean;

  constructor(code: ProviderErrorCode, message: string, retryable?: boolean) {
    super(message);
    this.name = "ProviderCallError";
    this.code = code;
    this.retryable = retryable;
  }
}

export function invalidInput(message: string): ProviderCallError {
  return new ProviderCallError("INVALID_INPUT", message, false);
}

export function unauthorized(message: string): ProviderCallError {
  return new ProviderCallError("UNAUTHORIZED", message, false);
}

export function notFound(message: string): ProviderCallError {
  return new ProviderCallError("NOT_FOUND", message, false);
}

export function payloadTooLarge(message: string): ProviderCallError {
  return new ProviderCallError("PAYLOAD_TOO_LARGE", message, false);
}

export function unavailable(message: string): ProviderCallError {
  return new ProviderCallError("UNAVAILABLE", message, true);
}

export function missingSecret(message: string): ProviderCallError {
  return new ProviderCallError("MISSING_SECRET", message, false);
}

export function internalError(message: string): ProviderCallError {
  return new ProviderCallError("INTERNAL", message, false);
}

/**
 * Redacts credentials and embedded proxy auth tokens from any diagnostic string.
 * Mail addresses, subjects, and bodies are never included in provider errors.
 */
export function sanitizeErrorText(raw: string, secrets: readonly string[]): string {
  let out = raw.replace(/(https?:\/\/[^/\s:@]+):([^/\s@]+)@/gi, "$1:[REDACTED]@");
  for (const s of secrets) {
    if (s && s.length >= 4) {
      out = out.split(s).join("[REDACTED]");
    }
  }
  return out;
}
