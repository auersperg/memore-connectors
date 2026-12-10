import { type CountryCode, parsePhoneNumberFromString } from "libphonenumber-js";
import { ProviderOpError } from "./errors.ts";
import type { ContactPhoneWarning, ContactTypedEntry } from "./types.ts";

export function validatePhoneRegion(region?: string | null): CountryCode | undefined {
  if (region === undefined || region === null) return undefined;
  const up = region.trim().toUpperCase();
  if (!up) return undefined;
  if (!/^[A-Z]{2}$/.test(up)) {
    throw new ProviderOpError(
      "INVALID_INPUT",
      "`phoneRegion` must be a two-letter ISO 3166-1 country code (e.g. AT, DE, US)",
    );
  }
  return up as CountryCode;
}

export function normalizePhonesList(
  phones: ContactTypedEntry[],
  region?: CountryCode,
): { phones: ContactTypedEntry[]; warnings: ContactPhoneWarning[] } {
  const warnings: ContactPhoneWarning[] = [];
  const normalized: ContactTypedEntry[] = phones.map((entry) => {
    const raw = entry.value.trim();
    if (!raw) return entry;
    const hasIntlPrefix = raw.startsWith("+") || raw.startsWith("00");
    if (!hasIntlPrefix && !region) {
      warnings.push({ value: raw, reason: "needs_region" });
      return entry;
    }
    const parsed = parsePhoneNumberFromString(raw, region);
    if (!parsed || !parsed.isValid()) {
      warnings.push({ value: raw, reason: "invalid" });
      return entry;
    }
    return { ...entry, value: parsed.formatInternational() };
  });
  return { phones: normalized, warnings };
}
