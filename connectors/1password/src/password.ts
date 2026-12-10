/**
 * Password recipe validation and generation matching `op` CLI recipes
 * (`letters`, `digits`, `symbols`, length `1..64`) with `@1password/sdk`
 * `Secrets.generatePassword` and Web Crypto fallback for SDK recipe limits
 * (P0 T7 finding #5: `Random` requires length >= 8 and always includes letters;
 * `Pin` rejects length > 16; `invoke_sync` throws raw strings).
 */

import { VaultProviderError } from "./errors.ts";
import type { GeneratePasswordSpec } from "./types.ts";

export type SdkPasswordRecipe =
  | {
    type: "Pin";
    parameters: { length: number };
  }
  | {
    type: "Random";
    parameters: {
      includeDigits: boolean;
      includeSymbols: boolean;
      length: number;
    };
  };

export type SdkGeneratePasswordFn = (recipe: SdkPasswordRecipe) => Promise<string> | string;

export interface ParsedPasswordRecipe {
  letters: boolean;
  digits: boolean;
  symbols: boolean;
  length: number;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
const SYMBOLS = "!@#$%^&*()-_=+[]{}|;:,.<>?";
const DEFAULT_LENGTH = 32;

/**
 * Exact equivalent of `backend/src/connectors/onepassword/cli/args.rs::validate_password_recipe`.
 */
export function validatePasswordRecipe(recipe: string): string {
  const trimmed = recipe.trim();
  if (trimmed.length === 0 || trimmed.length > 64) {
    throw new VaultProviderError(
      "INVALID_INPUT",
      "Password recipe must be 1 to 64 characters",
    );
  }
  let lengthSeen = false;
  const parts = trimmed.split(",").map((p) => p.trim());
  for (const p of parts) {
    if (p === "letters" || p === "digits" || p === "symbols") {
      continue;
    }
    if (/^\d+$/.test(p)) {
      const n = Number(p);
      if (Number.isInteger(n) && n >= 1 && n <= 64 && !lengthSeen) {
        lengthSeen = true;
        continue;
      }
    }
    throw new VaultProviderError(
      "INVALID_INPUT",
      "Password recipe accepts comma-separated letters, digits, symbols, and length 1..64",
    );
  }
  return parts.join(",");
}

export function parseGeneratePasswordSpec(
  raw: unknown,
): ParsedPasswordRecipe | null {
  if (raw === undefined || raw === null || raw === false) {
    return null;
  }
  if (raw === true) {
    return { letters: true, digits: true, symbols: true, length: DEFAULT_LENGTH };
  }
  if (typeof raw !== "string") {
    throw new VaultProviderError(
      "INVALID_INPUT",
      "`generatePassword` must be a boolean or recipe string",
    );
  }

  const canonical = validatePasswordRecipe(raw);
  let letters = false;
  let digits = false;
  let symbols = false;
  let length: number | undefined;

  for (const p of canonical.split(",")) {
    if (p === "letters") letters = true;
    else if (p === "digits") digits = true;
    else if (p === "symbols") symbols = true;
    else length = Number(p);
  }

  if (!letters && !digits && !symbols) {
    letters = true;
    digits = true;
    symbols = true;
  }
  return {
    letters,
    digits,
    symbols,
    length: length ?? DEFAULT_LENGTH,
  };
}

function randomIndex(maxExclusive: number): number {
  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) {
      return buf[0] % maxExclusive;
    }
  }
}

export function generatePasswordWebCrypto(recipe: ParsedPasswordRecipe): string {
  const sets: string[] = [];
  if (recipe.letters) sets.push(LETTERS);
  if (recipe.digits) sets.push(DIGITS);
  if (recipe.symbols) sets.push(SYMBOLS);
  const alphabet = sets.join("");

  const chars: string[] = [];
  if (recipe.length >= sets.length) {
    for (const s of sets) {
      chars.push(s[randomIndex(s.length)]);
    }
  }
  while (chars.length < recipe.length) {
    chars.push(alphabet[randomIndex(alphabet.length)]);
  }
  // Fisher-Yates shuffle using unbiased Web Crypto randomness.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join("");
}

/**
 * Generates a password honoring every valid `op` recipe. Uses `@1password/sdk`'s
 * WASM `Secrets.generatePassword` where supported (`Random` 8..64 with letters,
 * `Pin` 1..16 digits-only) and falls back to Web Crypto for edge recipes.
 */
export async function generatePasswordForRecipe(
  recipe: ParsedPasswordRecipe,
  sdkGenerate?: SdkGeneratePasswordFn,
): Promise<string> {
  if (sdkGenerate) {
    let sdkRecipe: SdkPasswordRecipe | null = null;
    if (recipe.letters && recipe.length >= 8 && recipe.length <= 64) {
      sdkRecipe = {
        type: "Random",
        parameters: {
          length: recipe.length,
          includeDigits: recipe.digits,
          includeSymbols: recipe.symbols,
        },
      };
    } else if (!recipe.letters && recipe.digits && !recipe.symbols && recipe.length >= 1 && recipe.length <= 16) {
      sdkRecipe = {
        type: "Pin",
        parameters: { length: recipe.length },
      };
    }

    if (sdkRecipe !== null) {
      try {
        const pw = await sdkGenerate(sdkRecipe);
        if (typeof pw === "string" && pw.length === recipe.length) {
          return pw;
        }
      } catch {
        // SDK `invoke_sync` can throw raw strings on edge constraints; fall back cleanly.
      }
    }
  }

  return generatePasswordWebCrypto(recipe);
}

export type { GeneratePasswordSpec };
