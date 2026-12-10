/**
 * Exact TypeScript port of `backend/src/text/fold.rs` (`fold_base`, `fold_german`,
 * `FoldedQuery`) so `vault.items` query filtering and ranking match Rust 1:1.
 */

function isAscii(code: number): boolean {
  return code <= 0x7f;
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isCombiningDiacritic(code: number): boolean {
  return code >= 0x0300 && code <= 0x036f;
}

/**
 * Fold text to lowercase with Latin combining marks stripped, `ё -> е`,
 * and ligatures (`ß -> ss`, `æ -> ae`, `œ -> oe`, `ø -> o`, `ł -> l`) expanded.
 */
export function foldBase(input: string): string {
  let out = "";
  let prevAsciiLatin = false;
  for (const ch of input.toLowerCase()) {
    switch (ch) {
      case "ß":
        out += "ss";
        prevAsciiLatin = true;
        break;
      case "æ":
        out += "ae";
        prevAsciiLatin = true;
        break;
      case "œ":
        out += "oe";
        prevAsciiLatin = true;
        break;
      case "ø":
        out += "o";
        prevAsciiLatin = true;
        break;
      case "ł":
        out += "l";
        prevAsciiLatin = true;
        break;
      case "ё":
        out += "е";
        prevAsciiLatin = false;
        break;
      default: {
        const code = ch.codePointAt(0)!;
        if (prevAsciiLatin && isCombiningDiacritic(code)) {
          // Drop combining diacritics attached to a preceding Latin letter (NFD input).
          break;
        }
        if (isAscii(code)) {
          out += ch;
          prevAsciiLatin = isAsciiAlpha(code);
          break;
        }
        const nfd = ch.normalize("NFD");
        let firstDone = false;
        for (const piece of nfd) {
          const pCode = piece.codePointAt(0)!;
          if (!firstDone) {
            firstDone = true;
            out += piece;
            prevAsciiLatin = isAsciiAlpha(pCode);
          } else {
            if (prevAsciiLatin && isCombiningDiacritic(pCode)) {
              continue;
            }
            out += piece;
          }
        }
      }
    }
  }
  return out;
}

/**
 * Fold with German umlaut digraph expansion (`ä -> ae`, `ö -> oe`, `ü -> ue`)
 * so queries like `"Mueller"` match `"Müller"` and vice versa.
 */
export function foldGerman(input: string): string {
  let expanded = "";
  for (const ch of input.toLowerCase()) {
    if (ch === "ä") expanded += "ae";
    else if (ch === "ö") expanded += "oe";
    else if (ch === "ü") expanded += "ue";
    else expanded += ch;
  }
  return foldBase(expanded);
}

export class FoldedQuery {
  readonly rawBase: string;
  readonly rawGerman: string;
  private readonly tokens: ReadonlyArray<readonly [string, string]>;

  private constructor(
    rawBase: string,
    rawGerman: string,
    tokens: ReadonlyArray<readonly [string, string]>,
  ) {
    this.rawBase = rawBase;
    this.rawGerman = rawGerman;
    this.tokens = tokens;
  }

  static parse(query: string): FoldedQuery | null {
    const trimmed = query.trim();
    if (trimmed.length === 0) return null;
    const tokens: Array<readonly [string, string]> = [];
    for (const tok of trimmed.split(/\s+/)) {
      if (!tok) continue;
      const b = foldBase(tok);
      const g = foldGerman(tok);
      if (b.length > 0) {
        tokens.push([b, g]);
      }
    }
    if (tokens.length === 0) return null;
    return new FoldedQuery(foldBase(trimmed), foldGerman(trimmed), tokens);
  }

  matchesText(haystack: string): boolean {
    const hb = foldBase(haystack);
    const hg = foldGerman(haystack);
    return this.tokens.every(
      ([tb, tg]) =>
        hb.includes(tb) || hg.includes(tg) || hb.includes(tg) || hg.includes(tb),
    );
  }

  matchesFields(fields: readonly string[]): boolean {
    const folded: Array<readonly [string, string]> = [];
    for (const s of fields) {
      if (s.length > 0) {
        folded.push([foldBase(s), foldGerman(s)]);
      }
    }
    return this.tokens.every(([tb, tg]) =>
      folded.some(
        ([hb, hg]) =>
          hb.includes(tb) || hg.includes(tg) || hb.includes(tg) || hg.includes(tb),
      )
    );
  }

  matchTier(text: string): number {
    const fb = foldBase(text);
    const fg = foldGerman(text);
    if (fb === this.rawBase || fg === this.rawGerman) return 0;
    if (fb.startsWith(this.rawBase) || fg.startsWith(this.rawGerman)) return 1;
    return 2;
  }
}
