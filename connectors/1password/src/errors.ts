/**
 * Safe, static error classification for the 1Password provider.
 *
 * Matches `backend/src/connectors/onepassword/cli/mod.rs::classify_op_status`
 * error codes and messages exactly without ever echoing tokens, item titles,
 * field values, or raw upstream error text.
 */

import type { ProviderErrorCode } from "./types.ts";

export class VaultProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly rawMessage: string;

  constructor(code: ProviderErrorCode, message: string) {
    super(message);
    this.name = "VaultProviderError";
    this.code = code;
    this.rawMessage = message;
  }
}

export function isAuthExpiredLike(err: unknown): boolean {
  if (err instanceof VaultProviderError) {
    return err.code === "UNAUTHORIZED";
  }
  if (typeof err === "object" && err !== null && "name" in err) {
    const name = String((err as { name?: unknown }).name ?? "");
    if (name === "AuthExpiredError") return true;
  }
  return false;
}

/**
 * Normalize raw throws (including raw strings from `@1password/sdk-core` `invoke_sync`)
 * into a safe static [`VaultProviderError`].
 */
export function classifySdkError(err: unknown): VaultProviderError {
  if (err instanceof VaultProviderError) {
    return err;
  }

  let name = "";
  let rawText = "";
  let statusNum: number | undefined;

  if (typeof err === "string") {
    rawText = err;
  } else if (err instanceof Error) {
    name = err.name ?? "";
    rawText = err.message ?? "";
    const maybeStatus = (err as { status?: unknown; statusCode?: unknown }).status ??
      (err as { statusCode?: unknown }).statusCode;
    if (typeof maybeStatus === "number") {
      statusNum = maybeStatus;
    }
  } else if (typeof err === "object" && err !== null) {
    const obj = err as Record<string, unknown>;
    if (typeof obj.name === "string") name = obj.name;
    if (typeof obj.message === "string") rawText = obj.message;
    if (typeof obj.status === "number") statusNum = obj.status;
    else if (typeof obj.statusCode === "number") statusNum = obj.statusCode;
  }

  // Typed SDK errors first.
  if (name === "RateLimitExceededError") {
    return new VaultProviderError(
      "RATE_LIMITED",
      "1Password rate limit reached. Try again later.",
    );
  }
  if (name === "AuthExpiredError") {
    return new VaultProviderError(
      "UNAUTHORIZED",
      "Invalid or expired 1Password service account token",
    );
  }

  // Structured JSON status in error text, if present.
  if (statusNum === undefined && rawText.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(rawText.trim()) as Record<string, unknown>;
      if (typeof parsed.status === "number") statusNum = parsed.status;
      else if (typeof parsed.statusCode === "number") statusNum = parsed.statusCode;
    } catch {
      // Not JSON; fall through to substring matching.
    }
  }

  if (statusNum === 401) {
    return new VaultProviderError(
      "UNAUTHORIZED",
      "Invalid or expired 1Password service account token",
    );
  }
  if (statusNum === 403) {
    return new VaultProviderError(
      "FORBIDDEN",
      "1Password service account lacks permission for this vault or action",
    );
  }
  if (statusNum === 404) {
    return new VaultProviderError(
      "NOT_FOUND",
      "Requested 1Password vault, item, or OTP was not found",
    );
  }
  if (statusNum === 429) {
    return new VaultProviderError(
      "RATE_LIMITED",
      "1Password rate limit reached. Try again later.",
    );
  }

  const lower = rawText.toLowerCase();

  // Check explicit HTTP status tokens first so `(403) Forbidden: not authorized`
  // is classified as FORBIDDEN rather than UNAUTHORIZED (matching cli/mod.rs).
  if (
    lower.includes("(403)") ||
    lower.includes("403 forbidden") ||
    lower.includes("status 403") ||
    lower.includes("http 403")
  ) {
    return new VaultProviderError(
      "FORBIDDEN",
      "1Password service account lacks permission for this vault or action",
    );
  }
  if (
    lower.includes("(401)") ||
    lower.includes("401 unauthorized") ||
    lower.includes("status 401") ||
    lower.includes("http 401")
  ) {
    return new VaultProviderError(
      "UNAUTHORIZED",
      "Invalid or expired 1Password service account token",
    );
  }
  if (
    lower.includes("(429)") ||
    lower.includes("429 too many requests") ||
    lower.includes("status 429") ||
    lower.includes("http 429")
  ) {
    return new VaultProviderError(
      "RATE_LIMITED",
      "1Password rate limit reached. Try again later.",
    );
  }
  if (
    lower.includes("(404)") ||
    lower.includes("404 not found") ||
    lower.includes("status 404") ||
    lower.includes("http 404")
  ) {
    return new VaultProviderError(
      "NOT_FOUND",
      "Requested 1Password vault, item, or OTP was not found",
    );
  }

  if (
    lower.includes("decodesacredentials") ||
    lower.includes("unauthorized") ||
    lower.includes("invalid token") ||
    lower.includes("token expired") ||
    lower.includes("expired token") ||
    lower.includes("invalid service account") ||
    lower.includes("authentication") ||
    lower.includes("not signed in") ||
    lower.includes("secret key")
  ) {
    return new VaultProviderError(
      "UNAUTHORIZED",
      "Invalid or expired 1Password service account token",
    );
  }
  if (lower.includes("too many requests") || lower.includes("rate limit")) {
    return new VaultProviderError(
      "RATE_LIMITED",
      "1Password rate limit reached. Try again later.",
    );
  }
  if (
    lower.includes("more than one") ||
    lower.includes("ambiguous") ||
    lower.includes("incorrectitemversion") ||
    lower.includes("incorrect item version") ||
    lower.includes("conflict")
  ) {
    return new VaultProviderError(
      "CONFLICT",
      "Multiple matching 1Password items found; specify the exact item ID",
    );
  }
  if (
    lower.includes("isn't an item") ||
    lower.includes("isn't a vault") ||
    lower.includes("not found") ||
    lower.includes("itemnotfound") ||
    lower.includes("vaultnotfound") ||
    lower.includes("no one-time password") ||
    lower.includes("could not find") ||
    lower.includes("no item found")
  ) {
    return new VaultProviderError(
      "NOT_FOUND",
      "Requested 1Password vault, item, or OTP was not found",
    );
  }
  if (
    lower.includes("forbidden") ||
    lower.includes("access denied") ||
    lower.includes("not allowed") ||
    lower.includes("doesn't have permission") ||
    lower.includes("does not have permission") ||
    lower.includes("lack permission") ||
    lower.includes("lacks permission") ||
    lower.includes("insufficient permission") ||
    lower.includes("missing permission") ||
    lower.includes("permission to ") ||
    lower.includes("vault permission") ||
    lower.includes("itemstatuspermissionerror") ||
    lower.includes("aren't authorized") ||
    lower.includes("not authorized to")
  ) {
    return new VaultProviderError(
      "FORBIDDEN",
      "1Password service account lacks permission for this vault or action",
    );
  }
  if (lower.includes("not authorized")) {
    return new VaultProviderError(
      "UNAUTHORIZED",
      "Invalid or expired 1Password service account token",
    );
  }

  return new VaultProviderError(
    "UNAVAILABLE",
    "1Password is currently unavailable or rejected the request",
  );
}
