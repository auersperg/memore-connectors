import { Buffer } from "node:buffer";
import { simpleParser } from "mailparser";
import {
  buildRfc5322,
  generateMessageId,
  normalizeRawMessageId,
  parseAndValidateEmail,
  rejectHeaderInjection,
} from "../src/compose.ts";
import { ProviderCallError } from "../src/errors.ts";
import {
  DEFAULT_ICLOUD_IMAP_HOST,
  DEFAULT_ICLOUD_SMTP_HOST,
  resolveMailConfig,
} from "../src/imap_client.ts";
import {
  classifyBulkHeaders,
  clipChecked,
  decodeMessageId,
  decodePartSnippet,
  encodeMessageId,
  foldGerman,
  htmlText,
  htmlTextBody,
  isBulkHeaders,
  makeSnippet,
  selectMessageBody,
  stripHtmlComments,
} from "../src/text.ts";

function assertEq<T>(actual: T, expected: T, label?: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`${label ? label + ": " : ""}expected ${e}, got ${a}`);
  }
}

function assertThrowsCode(fn: () => unknown, expectedCode: string): void {
  try {
    fn();
  } catch (err) {
    if (err instanceof ProviderCallError && err.code === expectedCode) {
      return;
    }
    throw new Error(`expected ProviderCallError(${expectedCode}), got ${String(err)}`);
  }
  throw new Error(`expected ProviderCallError(${expectedCode}) to be thrown`);
}

Deno.test("htmlText and htmlTextBody match Rust backend/src/text/html.rs exactly", () => {
  const page =
    "<html><head><title>RIS &amp; Law</title><style>p{color:red}</style><script>var a='<p>x</p>';</script></head>" +
    "<body><!-- note --><h1>Section&nbsp;33</h1><p>Notstandshilfe &#8211; text</p><div>Second <b>line</b></div><noscript>enable js</noscript></body></html>";
  assertEq(
    htmlText(page),
    "RIS & Law\n\nSection 33\n\nNotstandshilfe \u2013 text\n\nSecond line",
    "htmlText",
  );
  assertEq(
    htmlTextBody(page),
    "Section 33\n\nNotstandshilfe \u2013 text\n\nSecond line",
    "htmlTextBody",
  );

  const rich =
    '<html><body><svg width="16" height="16"/><div title="a > b">&sect; 49 f&uuml;r &Ouml;sterreich: 120&nbsp;&euro; &mdash; Stra&szlig;e &bdquo;Wien&ldquo;</div><script src="x.js" /><p>Still visible after self-closing script</p></body></html>';
  assertEq(
    htmlText(rich),
    "§ 49 für Österreich: 120 € — Straße \u201EWien\u201C\n\nStill visible after self-closing script",
    "self-closing + entities",
  );

  assertEq(
    stripHtmlComments("<!-- hidden -->Budget < 100 EUR <!-- trailing"),
    "Budget < 100 EUR ",
    "stripHtmlComments",
  );
});

Deno.test("snippet decoding, QP/base64 truncation, charsets, and preheader invisibles match Rust mime.rs", () => {
  const enc = new TextEncoder();

  const qpHtml =
    "<html><head><style>.a{color:blue}</style></head><body>" +
    "<p>Newsletter &amp; updates f=C3=BCr " +
    "you=\r\n here with url https://ex.invalid?a=1</p>" +
    "<p>Tail =C3";
  assertEq(
    decodePartSnippet(
      { part: "2", isHtml: true, charset: "utf-8", encoding: "quoted-printable", octets: qpHtml.length },
      enc.encode(qpHtml),
    ),
    "Newsletter & updates für you here with url https://ex.invalid?a=1 Tail",
    "truncated QP HTML",
  );

  const b64Full = Buffer.from(
    "<html><head><style>p{margin:0}</style></head><body><div>Fallback HTML snippet</div><p>Extra trailing text</p></body></html>",
    "utf8",
  ).toString("base64");
  const b64Trunc = b64Full.slice(0, b64Full.length - 3);
  const b64Snippet = decodePartSnippet(
    { part: "1", isHtml: true, charset: "utf-8", encoding: "base64", octets: b64Full.length },
    enc.encode(b64Trunc),
  );
  if (!b64Snippet.startsWith("Fallback HTML snippet")) {
    throw new Error(`unexpected b64 snippet: ${b64Snippet}`);
  }

  const redditHtml =
    '<html><head><style>body{margin:0}</style></head><body>' +
    '<div style="display:none">Top post in r/rust' +
    "&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#8203;&zwj;&shy;&nbsp;&nbsp;" +
    "\u034F\u200C\u200D\u200B\u00AD\u00A0\u00A0" +
    "</div><h1>Rust 2026 release notes</h1></body></html>";
  assertEq(
    decodePartSnippet(
      { part: "1", isHtml: true, charset: "utf-8", encoding: "plain", octets: redditHtml.length },
      enc.encode(redditHtml),
    ),
    "Top post in r/rust Rust 2026 release notes",
    "reddit preheader invisibles",
  );

  // iso-8859-1 bytes: "Caf\xe9 \xa0\xa0 menu"
  const latin1 = new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0xa0, 0xa0, 0x20, 0x6d, 0x65, 0x6e, 0x75]);
  assertEq(
    decodePartSnippet(
      { part: "1", isHtml: false, charset: "iso-8859-1", encoding: "plain", octets: latin1.length },
      latin1,
    ),
    "Café menu",
    "iso-8859-1",
  );

  // Broken charset label falls back cleanly to UTF-8 without throwing.
  assertEq(
    decodePartSnippet(
      { part: "1", isHtml: false, charset: "x-bogus-charset", encoding: "plain", octets: 12 },
      enc.encode("Fallback text"),
    ),
    "Fallback text",
    "unknown charset fallback",
  );

  // Exact 240 chars & word-boundary clipping
  const exact240 = "a".repeat(240);
  assertEq(makeSnippet(exact240), exact240);
  assertEq(makeSnippet("a".repeat(239) + " next"), "a".repeat(239) + "…");

  const clipped = clipChecked("Invoice for Magenta broadband 913126330926 due Friday", 34);
  assertEq(clipped.truncated, true);
  if (!clipped.text.endsWith("broadband…")) {
    throw new Error(`unexpected clip: ${clipped.text}`);
  }
});

Deno.test("message handle encoding, bulk headers, and German folding match Rust", () => {
  const id = encodeMessageId("INBOX", 42);
  // Rust: URL_SAFE_NO_PAD.encode(b"[\"INBOX\",42]") === "WyJJTkJPWCIsNDJd"
  assertEq(id, "WyJJTkJPWCIsNDJd", "legacy base64url handle");
  assertEq(decodeMessageId(id), ["INBOX", 42]);

  assertThrowsCode(() => decodeMessageId("not-valid!!!"), "INVALID_INPUT");
  assertThrowsCode(() => decodeMessageId(Buffer.from('["INBOX",0]').toString("base64url")), "INVALID_INPUT");
  assertThrowsCode(() => decodeMessageId(Buffer.from('["INBOX\\r\\n",1]').toString("base64url")), "INVALID_INPUT");

  assertEq(isBulkHeaders("list-id: <news.example.invalid>\r\n\r\n"), true);
  assertEq(isBulkHeaders("Precedence: Bulk\r\n\r\n"), true);
  assertEq(isBulkHeaders("Precedence:\r\n list\r\n\r\n"), true);
  assertEq(isBulkHeaders("Auto-Submitted: auto-replied (vacation)\r\n\r\n"), true);
  assertEq(isBulkHeaders("Auto-Submitted: no\r\n\r\n"), false);
  assertEq(isBulkHeaders("Precedence: normal\r\n\r\n"), false);
  assertEq(isBulkHeaders("List-Unsubscribe: <mailto:x@example.invalid>\r\n\r\n"), false);
  assertEq(
    classifyBulkHeaders("List-Id: <x>\r\nAuto-Submitted: auto-replied\r\n"),
    { listHeader: true, bulkPrecedence: false, autoSubmitted: true },
  );

  assertEq(foldGerman("Rechnung_März_Straße.pdf"), "rechnung_maerz_strasse.pdf");
  assertEq(foldGerman("Mueller"), foldGerman("Müller"));

  // Stub plain (<32 visible chars) falls back to HTML
  const body = selectMessageBody(
    ["View HTML"],
    ["<html><body><p>Dear customer,\u034F\u200B invoice 913126330926 is ready for EUR 49,90.</p></body></html>"],
  );
  if (!body.includes("913126330926") || body.includes("\u034F") || body.includes("\u200B")) {
    throw new Error(`unexpected selected body: ${body}`);
  }
});

Deno.test("compose validation, Message-ID generation, and keepBcc draft vs wire", async () => {
  assertThrowsCode(() => rejectHeaderInjection("Hi\r\nBcc: evil@x.invalid", "subject"), "INVALID_INPUT");
  assertThrowsCode(() => parseAndValidateEmail("not-an-email", "to"), "INVALID_INPUT");
  assertThrowsCode(() => normalizeRawMessageId("has space@example.invalid"), "INVALID_INPUT");
  assertEq(normalizeRawMessageId("msg-1@example.invalid"), "<msg-1@example.invalid>");

  const mid = generateMessageId("Alice <alice@Me.COM>");
  if (!mid.startsWith("<") || !mid.endsWith("@me.com>")) {
    throw new Error(`unexpected Message-ID: ${mid}`);
  }

  const draft = await buildRfc5322(
    "alice@icloud.invalid",
    {
      to: ["bob@example.invalid"],
      cc: ["cc@example.invalid"],
      bcc: ["bcc@example.invalid"],
      subject: "Draft Test",
      text: "Hello world",
    },
    { requireTo: false, keepBcc: true },
  );
  const parsedDraft = await simpleParser(Buffer.from(draft.raw));
  const draftBcc = Array.isArray(parsedDraft.bcc)
    ? parsedDraft.bcc.map((b) => b.text).join(",")
    : parsedDraft.bcc?.text ?? "";
  if (!draftBcc.includes("bcc@example.invalid")) {
    throw new Error(`draft must preserve Bcc header, got: ${draftBcc}`);
  }

  const wire = await buildRfc5322(
    "alice@icloud.invalid",
    {
      to: ["bob@example.invalid"],
      cc: ["cc@example.invalid"],
      bcc: ["bcc@example.invalid"],
      subject: "Wire Test",
      text: "Hello world",
    },
    { requireTo: true, keepBcc: false },
  );
  const parsedWire = await simpleParser(Buffer.from(wire.raw));
  if (parsedWire.bcc) {
    throw new Error("wire message must strip Bcc header");
  }
});

Deno.test("resolveMailConfig handles iCloud preset and generic IMAP/SMTP", () => {
  const icloud = resolveMailConfig({});
  assertEq(icloud.preset, "icloud");
  assertEq(icloud.imapHost, DEFAULT_ICLOUD_IMAP_HOST);
  assertEq(icloud.imapPort, 993);
  assertEq(icloud.imapTls, true);
  assertEq(icloud.smtpHost, DEFAULT_ICLOUD_SMTP_HOST);
  assertEq(icloud.smtpPort, 587);
  assertEq(icloud.smtpStarttls, true);

  const generic = resolveMailConfig({
    preset: "generic",
    imapHost: "imap.fastmail.example",
    imapPort: 993,
    smtpHost: "smtp.fastmail.example",
    smtpPort: 587,
  });
  assertEq(generic.preset, "generic");
  assertEq(generic.imapHost, "imap.fastmail.example");
  assertEq(generic.smtpHost, "smtp.fastmail.example");
  assertEq(generic.localPartFallbackDomains, []);
});
