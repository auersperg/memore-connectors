import type { ProviderErrorCode, ProviderErrorPayload } from "./types.ts";

/**
 * Structured provider error aligned 1:1 with `providers::contracts::ProviderError`.
 *
 * `.code` is propagated by `providers/runtime/harness.ts` in JSON-RPC `error.data.code`.
 */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly detail: string;

  constructor(code: ProviderErrorCode, detail: string) {
    super(detail);
    this.name = "ProviderError";
    this.code = code;
    this.detail = detail;
  }

  toPayload(): ProviderErrorPayload {
    return {
      code: this.code,
      message: this.detail,
    };
  }
}

export function toProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  return new ProviderError("INTERNAL", msg || "Unexpected provider error");
}
