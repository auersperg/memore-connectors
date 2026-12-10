/**
 * Exact port of `backend/src/text/fold.rs` (`FoldedQuery`) for multilingual diacritic-
 * and German-umlaut-tolerant contact search and tier ranking.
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
        const cp = ch.codePointAt(0)!;
        if (prevAsciiLatin && cp >= 0x0300 && cp <= 0x036f) {
          break;
        }
        if (cp < 128) {
          out += ch;
          prevAsciiLatin = (cp >= 97 && cp <= 122) || (cp >= 65 && cp <= 90);
        } else {
          const nfd = ch.normalize("NFD");
          let first = true;
          for (const part of nfd) {
            const pcp = part.codePointAt(0)!;
            if (first) {
              first = false;
              out += part;
              prevAsciiLatin = (pcp >= 97 && pcp <= 122) || (pcp >= 65 && pcp <= 90);
            } else if (prevAsciiLatin && pcp >= 0x0300 && pcp <= 0x036f) {
              continue;
            } else {
              out += part;
            }
          }
        }
      }
    }
  }
  return out;
}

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
  readonly tokens: Array<[string, string]>;

  private constructor(rawBase: string, rawGerman: string, tokens: Array<[string, string]>) {
    this.rawBase = rawBase;
    this.rawGerman = rawGerman;
    this.tokens = tokens;
  }

  static parse(query: string): FoldedQuery | null {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const tokens: Array<[string, string]> = [];
    for (const tok of trimmed.split(/\s+/)) {
      const b = foldBase(tok);
      const g = foldGerman(tok);
      if (b) tokens.push([b, g]);
    }
    if (tokens.length === 0) return null;
    return new FoldedQuery(foldBase(trimmed), foldGerman(trimmed), tokens);
  }

  matchesText(haystack: string): boolean {
    const hb = foldBase(haystack);
    const hg = foldGerman(haystack);
    return this.tokens.every(
      ([tb, tg]) => hb.includes(tb) || hg.includes(tg) || hb.includes(tg) || hg.includes(tb),
    );
  }

  matchesFoldedFields(folded: ReadonlyArray<[string, string]>): boolean {
    return this.tokens.every(([tb, tg]) =>
      folded.some(
        ([hb, hg]) => hb.includes(tb) || hg.includes(tg) || hb.includes(tg) || hg.includes(tb),
      ),
    );
  }

  matchesFields(fields: readonly string[]): boolean {
    const folded: Array<[string, string]> = [];
    for (const f of fields) {
      if (f) folded.push([foldBase(f), foldGerman(f)]);
    }
    return this.matchesFoldedFields(folded);
  }

  matchTier(text: string): number {
    return this.matchTierFolded(foldBase(text), foldGerman(text));
  }

  matchTierFolded(fb: string, fg: string): number {
    if (fb === this.rawBase || fg === this.rawGerman) return 0;
    if (fb.startsWith(this.rawBase) || fg.startsWith(this.rawGerman)) return 1;
    return 2;
  }
}

export function digitsOnly(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 48 && code <= 57) out += s[i];
  }
  return out;
}
