import type {
  ContractHandlers,
  MailV1Operations,
  WatchV1Operations,
} from "../../../sdk/contracts.ts";
import {
  createGmailHandlers,
  MAIL_CAPABILITIES,
  WATCH_CAPABILITIES,
} from "../src/main.ts";
import { decodeBase64UrlUtf8, encodeBase64Url, extractBulkSignals } from "../src/mime.ts";
import { ProviderOpError } from "../src/errors.ts";
import type { CallContext } from "../src/types.ts";

// Compile-time conformance check against both `MailV1Operations` and `WatchV1Operations`.
const _typeCheck: ContractHandlers<MailV1Operations & WatchV1Operations, CallContext> =
  createGmailHandlers().handlers;
void _typeCheck;

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, val]) => [k, canonical(val)]),
    );
  }
  return v;
}

function assertEq<T>(actual: T, expected: T, msg?: string): void {
  const a = JSON.stringify(canonical(actual));
  const e = JSON.stringify(canonical(expected));
  if (a !== e) {
    throw new Error(`${msg ?? "assertEq"}: expected ${e}, got ${a}`);
  }
}

function makeCtx(
  token?: string,
  opts?: { downloadStreamId?: number; streamedChunks?: Uint8Array[] },
): CallContext {
  const map = new Map<string, string>();
  if (token) map.set("access_token", token);
  return {
    signal: new AbortController().signal,
    access: "write",
    secretMode: "process",
    secrets: {
      mode: "process",
      get: (k) => map.get(k),
      require: (k) => {
        const v = map.get(k);
        if (!v) throw new Error(`missing ${k}`);
        return v;
      },
      keys: () => [...map.keys()],
    },
    downloadStreamId: opts?.downloadStreamId,
    writeBinaryOut: opts?.streamedChunks
      ? (chunks) => {
        if (chunks instanceof Uint8Array) {
          opts.streamedChunks!.push(chunks);
          return Promise.resolve(chunks.byteLength);
        }
        return Promise.resolve(0);
      }
      : undefined,
  };
}

function startFakeGmail() {
  const enc = new TextEncoder();
  const labels = [
    { id: "INBOX", name: "INBOX", type: "system" },
    { id: "SENT", name: "SENT", type: "system" },
    { id: "DRAFT", name: "DRAFT", type: "system" },
    { id: "TRASH", name: "TRASH", type: "system" },
    { id: "SPAM", name: "SPAM", type: "system" },
    { id: "UNREAD", name: "UNREAD", type: "system" },
    { id: "Label_42", name: "Receipts", type: "user" },
  ];

  const messages = new Map<string, Record<string, unknown>>([
    [
      "msg-1",
      {
        id: "msg-1",
        threadId: "thr-1",
        labelIds: ["INBOX", "UNREAD", "STARRED"],
        snippet: "Hello &amp; welcome to the invoice summary.",
        sizeEstimate: 4096,
        internalDate: String(Date.parse("2026-12-10T08:00:00Z")),
        payload: {
          mimeType: "multipart/mixed",
          headers: [
            { name: "From", value: '"Alice Sender" <alice@example.invalid>' },
            { name: "To", value: "bob@example.invalid" },
            { name: "Subject", value: "Monthly Invoice 42" },
            { name: "Date", value: "Thu, 10 Dec 2026 08:00:00 +0000" },
            { name: "Message-ID", value: "<orig-1@example.invalid>" },
          ],
          parts: [
            {
              mimeType: "text/plain",
              body: {
                data: encodeBase64Url(
                  enc.encode("Hello Bob, please find your December invoice attached for review."),
                ),
              },
            },
            {
              mimeType: "application/pdf",
              filename: "invoice.pdf",
              body: { attachmentId: "att-1", size: 11 },
            },
          ],
        },
      },
    ],
    [
      "msg-bulk",
      {
        id: "msg-bulk",
        threadId: "thr-2",
        labelIds: ["INBOX", "UNREAD"],
        snippet: "Weekly newsletter",
        sizeEstimate: 1024,
        payload: {
          headers: [
            { name: "List-Id", value: "<news.example.invalid>" },
            { name: "Precedence", value: "Bulk" },
          ],
        },
      },
    ],
    [
      "msg-auto",
      {
        id: "msg-auto",
        threadId: "thr-3",
        labelIds: ["INBOX", "UNREAD"],
        snippet: "Out of office",
        sizeEstimate: 512,
        payload: {
          headers: [
            { name: "Auto-Submitted", value: "auto-replied (vacation)" },
          ],
        },
      },
    ],
    [
      "msg-unsub",
      {
        id: "msg-unsub",
        threadId: "thr-4",
        labelIds: ["INBOX", "UNREAD"],
        snippet: "Transactional receipt",
        sizeEstimate: 512,
        payload: {
          headers: [
            { name: "List-Unsubscribe", value: "<mailto:unsub@example.invalid>" },
          ],
        },
      },
    ],
  ]);

  const attachmentBytes = enc.encode("%PDF-1.4 OK");
  let profileHistoryId = "500";
  let lastAuth: string | null = null;
  let lastSearchQ: string | null = null;
  let lastSentRaw: string | null = null;
  let lastSentThreadId: string | undefined;
  let lastDraftRaw: string | null = null;
  let nextStatus: number | undefined;
  let forceHistoryExpired = false;

  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, async (req) => {
    lastAuth = req.headers.get("authorization");
    if (nextStatus) {
      const status = nextStatus;
      nextStatus = undefined;
      return new Response(
        JSON.stringify({ error: { code: status, message: "Forced error" } }),
        { status, headers: { "content-type": "application/json" } },
      );
    }

    const url = new URL(req.url);
    const path = url.pathname;

    // GET /gmail/v1/users/me/profile
    if (req.method === "GET" && path === "/gmail/v1/users/me/profile") {
      return Response.json({ emailAddress: "user@example.invalid", historyId: profileHistoryId });
    }

    // GET /gmail/v1/users/me/labels
    if (req.method === "GET" && path === "/gmail/v1/users/me/labels") {
      return Response.json({ labels });
    }

    // GET /gmail/v1/users/me/history
    if (req.method === "GET" && path === "/gmail/v1/users/me/history") {
      if (forceHistoryExpired) {
        forceHistoryExpired = false;
        return new Response(JSON.stringify({ error: { code: 404, message: "History expired" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      return Response.json({
        historyId: "505",
        history: [
          {
            id: "501",
            messagesAdded: [
              { message: { id: "msg-1", labelIds: ["INBOX", "UNREAD"] } },
              { message: { id: "msg-bulk", labelIds: ["INBOX", "UNREAD"] } },
              { message: { id: "msg-auto", labelIds: ["INBOX", "UNREAD"] } },
              { message: { id: "msg-unsub", labelIds: ["INBOX", "UNREAD"] } },
            ],
          },
        ],
      });
    }

    // POST /gmail/v1/users/me/messages/send
    if (req.method === "POST" && path === "/gmail/v1/users/me/messages/send") {
      const body = (await req.json()) as { raw: string; threadId?: string };
      lastSentRaw = decodeBase64UrlUtf8(body.raw);
      lastSentThreadId = body.threadId;
      return Response.json({ id: "sent-99", threadId: body.threadId ?? "thr-new" });
    }

    // POST /gmail/v1/users/me/drafts
    if (req.method === "POST" && path === "/gmail/v1/users/me/drafts") {
      const body = (await req.json()) as { message: { raw: string } };
      lastDraftRaw = decodeBase64UrlUtf8(body.message.raw);
      return Response.json({ id: "draft-77", message: { id: "msg-draft-77" } });
    }

    // GET /gmail/v1/users/me/messages/:id/attachments/:attId
    const attMatch = path.match(/^\/gmail\/v1\/users\/me\/messages\/([^/]+)\/attachments\/([^/]+)$/);
    if (req.method === "GET" && attMatch) {
      return Response.json({
        size: attachmentBytes.byteLength,
        data: encodeBase64Url(attachmentBytes),
      });
    }

    // POST /gmail/v1/users/me/messages/:id/modify
    const modMatch = path.match(/^\/gmail\/v1\/users\/me\/messages\/([^/]+)\/modify$/);
    if (req.method === "POST" && modMatch) {
      const id = decodeURIComponent(modMatch[1]);
      const msg = messages.get(id);
      if (!msg) {
        return new Response(JSON.stringify({ error: { code: 404, message: "Not found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      const body = (await req.json()) as { addLabelIds?: string[]; removeLabelIds?: string[] };
      const set = new Set((msg.labelIds as string[]) ?? []);
      for (const l of body.addLabelIds ?? []) set.add(l);
      for (const l of body.removeLabelIds ?? []) set.delete(l);
      msg.labelIds = [...set];
      return Response.json(msg);
    }

    // GET /gmail/v1/users/me/messages/:id
    const getMatch = path.match(/^\/gmail\/v1\/users\/me\/messages\/([^/]+)$/);
    if (req.method === "GET" && getMatch) {
      const id = decodeURIComponent(getMatch[1]);
      const msg = messages.get(id);
      if (!msg) {
        return new Response(JSON.stringify({ error: { code: 404, message: "Not found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      return Response.json(msg);
    }

    // GET /gmail/v1/users/me/messages
    if (req.method === "GET" && path === "/gmail/v1/users/me/messages") {
      lastSearchQ = url.searchParams.get("q");
      return Response.json({
        messages: [{ id: "msg-1", threadId: "thr-1" }],
      });
    }

    return new Response(JSON.stringify({ error: { code: 404, message: `Unhandled ${req.method} ${path}` } }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  });

  return {
    rootUrl: `http://127.0.0.1:${server.addr.port}`,
    messages,
    setNextStatus: (s: number) => {
      nextStatus = s;
    },
    setHistoryExpired: () => {
      forceHistoryExpired = true;
      profileHistoryId = "900";
    },
    getLastAuth: () => lastAuth,
    getLastSearchQ: () => lastSearchQ,
    getLastSentRaw: () => lastSentRaw,
    getLastSentThreadId: () => lastSentThreadId,
    getLastDraftRaw: () => lastDraftRaw,
    shutdown: () => server.shutdown(),
  };
}

Deno.test("gmail: capabilities, bulk signal parity, mail@1 operations, and watch@1 history", async () => {
  assertEq(MAIL_CAPABILITIES.supportsLabels, true);
  assertEq(MAIL_CAPABILITIES.supportsWatch, true);
  assertEq(WATCH_CAPABILITIES.supportsBulkSignals, true);
  assertEq(WATCH_CAPABILITIES.supportsCursorReset, true);

  // Unit check bulk header parity with iCloud (List-Unsubscribe intentionally ignored)
  assertEq(extractBulkSignals([{ name: "List-Unsubscribe", value: "<mailto:x@y>" }]), undefined);
  assertEq(extractBulkSignals([{ name: "Precedence", value: "normal" }]), undefined);
  assertEq(extractBulkSignals([{ name: "Auto-Submitted", value: "no" }]), undefined);
  assertEq(extractBulkSignals([{ name: "List-Id", value: "<a.b>" }]), { listHeader: true });
  assertEq(extractBulkSignals([{ name: "Precedence", value: " junk " }]), { bulkPrecedence: true });
  assertEq(extractBulkSignals([{ name: "Auto-Submitted", value: "auto-replied (ooo)" }]), {
    autoSubmitted: true,
  });

  const fake = startFakeGmail();
  try {
    const { handlers } = createGmailHandlers({ rootUrl: fake.rootUrl });
    const ctx = makeCtx("ya29.gmail-token");

    // 1. mailboxes
    const mb = await handlers["mail.mailboxes"]({}, ctx);
    assertEq(fake.getLastAuth(), "Bearer ya29.gmail-token");
    assert(mb.mailboxes.some((m) => m.id === "INBOX" && m.specialUse === "inbox"), "INBOX present");
    assert(mb.mailboxes.some((m) => m.id === "Label_42" && m.name === "Receipts"), "user label present");
    assert(!mb.mailboxes.some((m) => m.id === "UNREAD"), "UNREAD flag label excluded from mailboxes");

    // 2. search
    const search = await handlers["mail.search"](
      {
        mailbox: "INBOX",
        from: "alice@example.invalid",
        subject: "Monthly Invoice",
        since: "2026-12-01",
        unseen: true,
        flagged: true,
      },
      ctx,
    );
    assert(fake.getLastSearchQ()?.includes("is:unread"), "unseen mapped to is:unread");
    assert(fake.getLastSearchQ()?.includes("is:starred"), "flagged mapped to is:starred");
    assertEq(search.messages.length, 1);
    assertEq(search.messages[0].id, "msg-1");
    assertEq(search.messages[0].flags, ["flagged"]);
    assertEq(search.messages[0].snippet, "Hello & welcome to the invoice summary.");

    // 3. read
    const read = await handlers["mail.read"]({ messageId: "msg-1" }, ctx);
    assertEq(read.id, "msg-1");
    assertEq(read.from, ["Alice Sender <alice@example.invalid>"]);
    assertEq(read.messageIdHeader, "<orig-1@example.invalid>");
    assertEq(read.attachments, [
      { index: 0, filename: "invoice.pdf", mimeType: "application/pdf", size: 11 },
    ]);

    // 4. attachment streaming
    const streamed: Uint8Array[] = [];
    const att = await handlers["mail.attachment"](
      { messageId: "msg-1", attachmentIndex: 0 },
      makeCtx("ya29.gmail-token", { downloadStreamId: 7, streamedChunks: streamed }),
    );
    assertEq(att.filename, "invoice.pdf");
    assertEq(att.size, 11);
    assertEq(att.payload.kind, "stream");
    assertEq(new TextDecoder().decode(streamed[0]), "%PDF-1.4 OK");

    // 5. draft & send (with threading via replyToMessageId)
    const draft = await handlers["mail.draft"](
      { to: ["alice@example.invalid"], subject: "Re: Monthly Invoice 42", text: "Draft body" },
      ctx,
    );
    assertEq(draft.saved, true);
    assertEq(draft.draftId, "draft-77");
    assert(fake.getLastDraftRaw()?.includes("Subject: Re: Monthly Invoice 42"), "draft raw built");

    const sent = await handlers["mail.send"](
      {
        to: ["alice@example.invalid"],
        cc: ["finance@example.invalid"],
        subject: "Re: Monthly Invoice 42",
        text: "Paid today.",
        replyToMessageId: "msg-1",
      },
      ctx,
    );
    assertEq(sent.sent, true);
    assertEq(sent.recipientCount, 2);
    assertEq(fake.getLastSentThreadId(), "thr-1");
    assert(
      fake.getLastSentRaw()?.includes("In-Reply-To: <orig-1@example.invalid>"),
      "In-Reply-To header populated",
    );

    // 6. flag (seen=true removes UNREAD, flagged=false removes STARRED)
    const flagged = await handlers["mail.flag"](
      { messageId: "msg-1", seen: true, flagged: false },
      ctx,
    );
    assertEq(flagged, { updated: true, id: "msg-1", seen: true, flagged: false });
    const labelsAfterFlag = fake.messages.get("msg-1")!.labelIds as string[];
    assert(!labelsAfterFlag.includes("UNREAD"), "UNREAD removed");
    assert(!labelsAfterFlag.includes("STARRED"), "STARRED removed");

    // Restore UNREAD for watch test
    await handlers["mail.flag"]({ messageId: "msg-1", seen: false }, ctx);

    // 7. watch.poll baseline -> delta with bulk signals -> expired cursor reset
    const baseline = await handlers["watch.poll"]({ cursor: null }, ctx);
    assertEq(baseline, { cursor: { historyId: "500" }, items: [] });

    const delta = await handlers["watch.poll"]({ cursor: baseline.cursor }, ctx);
    assertEq(delta.cursor, { historyId: "505" });
    assertEq(delta.items?.length, 4);
    assertEq(delta.items?.[0], { id: "msg-1", kind: "mail", scope: "INBOX" });
    assertEq(delta.items?.[1], {
      id: "msg-bulk",
      kind: "mail",
      scope: "INBOX",
      signals: { listHeader: true, bulkPrecedence: true },
    });
    assertEq(delta.items?.[2], {
      id: "msg-auto",
      kind: "mail",
      scope: "INBOX",
      signals: { autoSubmitted: true },
    });
    assertEq(delta.items?.[3], { id: "msg-unsub", kind: "mail", scope: "INBOX" });

    fake.setHistoryExpired();
    const reset = await handlers["watch.poll"]({ cursor: { historyId: "1" } }, ctx);
    assertEq(reset, { cursor: { historyId: "900" }, items: [], reset: true });

    // 8. move (by user label name) and archive (removes INBOX)
    const moved = await handlers["mail.move"](
      { messageId: "msg-1", destinationMailbox: "Receipts" },
      ctx,
    );
    assertEq(moved, { moved: true, fromMailbox: "INBOX", toMailbox: "Receipts" });
    const labelsAfterMove = fake.messages.get("msg-1")!.labelIds as string[];
    assert(labelsAfterMove.includes("Label_42"), "Receipts label added");
    assert(!labelsAfterMove.includes("INBOX"), "INBOX removed on move");

    // Re-add INBOX then archive
    labelsAfterMove.push("INBOX");
    const archived = await handlers["mail.archive"]({ messageId: "msg-1" }, ctx);
    assertEq(archived, { archived: true, fromMailbox: "INBOX", toMailbox: "Archive" });
    assert(!(fake.messages.get("msg-1")!.labelIds as string[]).includes("INBOX"), "INBOX removed on archive");

    // 9. Error mapping
    for (const [status, code] of [
      [401, "UNAUTHORIZED"],
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
      [429, "RATE_LIMITED"],
    ] as const) {
      fake.setNextStatus(status);
      let err: unknown;
      try {
        await handlers["mail.mailboxes"]({}, ctx);
      } catch (e) {
        err = e;
      }
      assert(err instanceof ProviderOpError && err.code === code, `HTTP ${status} -> ${code}`);
    }
  } finally {
    await fake.shutdown();
  }
});
