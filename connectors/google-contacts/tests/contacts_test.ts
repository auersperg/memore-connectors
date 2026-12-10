import type { ContactsV1Operations, ContractHandlers } from "../../../sdk/contracts.ts";
import { CONTACTS_CAPABILITIES, createContactsHandlers } from "../src/main.ts";
import { ProviderOpError } from "../src/errors.ts";
import type { CallContext } from "../src/types.ts";

// Compile-time check that handlers satisfy `ContactsV1Operations` from the generated SDK.
const _typeCheck: ContractHandlers<ContactsV1Operations, CallContext> =
  createContactsHandlers().handlers;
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

function makeCtx(token?: string): CallContext {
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
  };
}

function startFakeGooglePeople() {
  const people = new Map<string, Record<string, unknown>>([
    [
      "people/c100",
      {
        resourceName: "people/c100",
        etag: "%etag-100",
        names: [{ displayName: "Anna Mueller", givenName: "Anna", familyName: "Mueller" }],
        emailAddresses: [{ value: "anna@example.invalid", type: "work" }],
        phoneNumbers: [{ value: "+43 1 234567", type: "mobile" }],
        organizations: [{ name: "Acme GmbH", department: "R&D", title: "Engineer" }],
        birthdays: [{ date: { year: 1990, month: 5, day: 14 } }],
        biographies: [{ value: "Met at Vienna summit", contentType: "TEXT_PLAIN" }],
        memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/g1" } }],
      },
    ],
  ]);

  const groups = new Map<string, Record<string, unknown>>([
    [
      "contactGroups/g1",
      {
        resourceName: "contactGroups/g1",
        etag: "g-etag-1",
        name: "Family",
        groupType: "USER_CONTACT_GROUP",
        memberCount: 1,
        memberResourceNames: ["people/c100"],
      },
    ],
    [
      "contactGroups/myContacts",
      {
        resourceName: "contactGroups/myContacts",
        name: "myContacts",
        groupType: "SYSTEM_CONTACT_GROUP",
        memberCount: 1,
      },
    ],
  ]);

  let seq = 200;
  let nextStatus: number | undefined;
  let lastAuth: string | null = null;
  let lastPhotoOp: string | undefined;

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

    // GET /v1/people/me/connections
    if (req.method === "GET" && path === "/v1/people/me/connections") {
      return Response.json({
        connections: [...people.values()],
        totalPeople: people.size,
        totalItems: people.size,
      });
    }

    // GET /v1/people:batchGet
    if (req.method === "GET" && path === "/v1/people:batchGet") {
      const names = url.searchParams.getAll("resourceNames");
      const responses = names.map((rn) =>
        people.has(rn) ? { requestedResourceName: rn, person: people.get(rn) } : { requestedResourceName: rn }
      );
      return Response.json({ responses });
    }

    // POST /v1/people:createContact
    if (req.method === "POST" && path === "/v1/people:createContact") {
      const body = (await req.json()) as Record<string, unknown>;
      const id = `people/c${++seq}`;
      const names = body.names as Array<{ givenName?: string; familyName?: string }> | undefined;
      const displayName = names?.[0]
        ? [names[0].givenName, names[0].familyName].filter(Boolean).join(" ")
        : "";
      const created = {
        ...body,
        resourceName: id,
        etag: `%etag-${seq}`,
        ...(names?.[0] ? { names: [{ ...names[0], displayName }] } : {}),
      };
      people.set(id, created);
      return Response.json(created);
    }

    // PATCH /v1/people/:id:updateContact
    const updMatch = path.match(/^\/v1\/(people\/[^/:]+):updateContact$/);
    if (req.method === "PATCH" && updMatch) {
      const rn = decodeURIComponent(updMatch[1]);
      const existing = people.get(rn);
      if (!existing) {
        return new Response(JSON.stringify({ error: { code: 404, message: "Not found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      const body = (await req.json()) as Record<string, unknown>;
      const updated = { ...existing, ...body, resourceName: rn, etag: `%etag-${++seq}` };
      people.set(rn, updated);
      return Response.json(updated);
    }

    // PATCH /v1/people/:id:updateContactPhoto
    const photoSetMatch = path.match(/^\/v1\/(people\/[^/:]+):updateContactPhoto$/);
    if (req.method === "PATCH" && photoSetMatch) {
      lastPhotoOp = `set:${photoSetMatch[1]}`;
      const rn = decodeURIComponent(photoSetMatch[1]);
      const p = people.get(rn);
      if (p) p.photos = [{ url: "https://lh3.example.invalid/photo.jpg", default: false }];
      return Response.json({ person: p });
    }

    // DELETE /v1/people/:id:deleteContactPhoto
    const photoDelMatch = path.match(/^\/v1\/(people\/[^/:]+):deleteContactPhoto$/);
    if (req.method === "DELETE" && photoDelMatch) {
      lastPhotoOp = `remove:${photoDelMatch[1]}`;
      const rn = decodeURIComponent(photoDelMatch[1]);
      const p = people.get(rn);
      if (p) p.photos = [];
      return Response.json({});
    }

    // DELETE /v1/people/:id:deleteContact
    const delMatch = path.match(/^\/v1\/(people\/[^/:]+):deleteContact$/);
    if (req.method === "DELETE" && delMatch) {
      const rn = decodeURIComponent(delMatch[1]);
      if (!people.delete(rn)) {
        return new Response(JSON.stringify({ error: { code: 404, message: "Not found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      return Response.json({});
    }

    // GET /v1/people/:id
    const getPersonMatch = path.match(/^\/v1\/(people\/[^/:]+)$/);
    if (req.method === "GET" && getPersonMatch) {
      const rn = decodeURIComponent(getPersonMatch[1]);
      const p = people.get(rn);
      if (!p) {
        return new Response(JSON.stringify({ error: { code: 404, message: "Not found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      return Response.json(p);
    }

    // GET /v1/contactGroups
    if (req.method === "GET" && path === "/v1/contactGroups") {
      return Response.json({ contactGroups: [...groups.values()] });
    }

    // GET /v1/contactGroups:batchGet
    if (req.method === "GET" && path === "/v1/contactGroups:batchGet") {
      const names = url.searchParams.getAll("resourceNames");
      return Response.json({
        responses: names
          .filter((rn) => groups.has(rn))
          .map((rn) => ({ requestedResourceName: rn, contactGroup: groups.get(rn) })),
      });
    }

    // POST /v1/contactGroups
    if (req.method === "POST" && path === "/v1/contactGroups") {
      const body = (await req.json()) as { contactGroup: { name: string } };
      const rn = `contactGroups/g${++seq}`;
      const grp = {
        resourceName: rn,
        etag: `g-etag-${seq}`,
        name: body.contactGroup.name,
        groupType: "USER_CONTACT_GROUP",
        memberCount: 0,
        memberResourceNames: [],
      };
      groups.set(rn, grp);
      return Response.json(grp);
    }

    // POST /v1/contactGroups/:id/members:modify
    const modMemMatch = path.match(/^\/v1\/(contactGroups\/[^/]+)\/members:modify$/);
    if (req.method === "POST" && modMemMatch) {
      const rn = decodeURIComponent(modMemMatch[1]);
      const grp = groups.get(rn);
      if (!grp) {
        return new Response(JSON.stringify({ error: { code: 404, message: "Not found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      const body = (await req.json()) as {
        resourceNamesToAdd?: string[];
        resourceNamesToRemove?: string[];
      };
      const set = new Set((grp.memberResourceNames as string[]) ?? []);
      for (const id of body.resourceNamesToAdd ?? []) set.add(id);
      for (const id of body.resourceNamesToRemove ?? []) set.delete(id);
      grp.memberResourceNames = [...set];
      grp.memberCount = set.size;
      return Response.json({});
    }

    // GET / PUT / DELETE /v1/contactGroups/:id
    const grpMatch = path.match(/^\/v1\/(contactGroups\/[^/:]+)$/);
    if (grpMatch) {
      const rn = decodeURIComponent(grpMatch[1]);
      const grp = groups.get(rn);
      if (!grp) {
        return new Response(JSON.stringify({ error: { code: 404, message: "Not found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      if (req.method === "GET") return Response.json(grp);
      if (req.method === "PUT") {
        const body = (await req.json()) as { contactGroup: { name: string } };
        grp.name = body.contactGroup.name;
        grp.etag = `g-etag-${++seq}`;
        return Response.json(grp);
      }
      if (req.method === "DELETE") {
        groups.delete(rn);
        return Response.json({});
      }
    }

    return new Response(JSON.stringify({ error: { code: 404, message: `Unhandled ${req.method} ${path}` } }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  });

  return {
    rootUrl: `http://127.0.0.1:${server.addr.port}`,
    setNextStatus: (s: number) => {
      nextStatus = s;
    },
    getLastAuth: () => lastAuth,
    getLastPhotoOp: () => lastPhotoOp,
    shutdown: () => server.shutdown(),
  };
}

Deno.test("google-contacts: books, search, get, CRUD, batchUpdate, restore, groups, and errors", async () => {
  assertEq(CONTACTS_CAPABILITIES.rawSnapshotFormat, "json");
  assertEq(CONTACTS_CAPABILITIES.supportsGroups, true);

  const fake = startFakeGooglePeople();
  try {
    const { handlers } = createContactsHandlers({ rootUrl: fake.rootUrl });
    const ctx = makeCtx("ya29.people-token");

    // 1. books
    const books = await handlers["contacts.books"]({}, ctx);
    assertEq(fake.getLastAuth(), "Bearer ya29.people-token");
    assertEq(books.books, [{ id: "people/me", name: "Contacts", readOnly: false, cardCount: 1 }]);

    // 2. search + get(includeRaw)
    const search = await handlers["contacts.search"]({ query: "Anna", fields: "all" }, ctx);
    assertEq(search.contacts.length, 1);
    assertEq(search.contacts[0].id, "people/c100");
    assertEq(search.contacts[0].groups, ["Family"]);
    assertEq(search.contacts[0].birthday, "1990-05-14");

    const got = await handlers["contacts.get"]({ contactId: "people/c100", includeRaw: true }, ctx);
    assertEq(got.contact.fullName, "Anna Mueller");
    assertEq(got.raw?.format, "json");
    const savedSnapshot = got.raw!;

    // 3. create with phone normalization + inline photo
    const created = await handlers["contacts.create"](
      {
        patch: {
          firstName: "Max",
          lastName: "Mustermann",
          phones: [{ value: "0664 1234567", types: ["cell"] }],
          normalizePhones: true,
          phoneRegion: "AT",
          photo: {
            op: "set",
            payload: { kind: "inline", dataBase64: "AQID", mimeType: "image/jpeg" },
          },
        },
      },
      ctx,
    );
    assertEq(created.created, true);
    assert(created.id.startsWith("people/c"), "native Google resourceName");
    assertEq(fake.getLastPhotoOp(), `set:${created.id}`);

    // 4. update with etag mismatch -> CONFLICT
    let conflictErr: unknown;
    try {
      await handlers["contacts.update"](
        { contactId: "people/c100", etag: "wrong-etag", patch: { title: "Lead" } },
        ctx,
      );
    } catch (e) {
      conflictErr = e;
    }
    assert(conflictErr instanceof ProviderOpError && conflictErr.code === "CONFLICT", "etag mismatch -> CONFLICT");

    // 5. batchUpdate dryRun diff
    const dry = await handlers["contacts.batchUpdate"](
      {
        dryRun: true,
        updates: [{ contactId: "people/c100", patch: { title: "Staff Engineer" } }],
      },
      ctx,
    );
    assertEq(dry.dryRun, true);
    assertEq(dry.okCount, 1);
    assertEq(dry.results[0].changes?.title, { before: "Engineer", after: "Staff Engineer" });

    // 6. delete + restore (recreated)
    const del = await handlers["contacts.delete"]({ contactId: "people/c100" }, ctx);
    assertEq(del.deleted, true);
    assertEq(del.rawBefore?.format, "json");

    const restored = await handlers["contacts.restore"](
      { contactId: "people/c100", snapshot: savedSnapshot },
      ctx,
    );
    assertEq(restored.restored, true);
    assertEq(restored.recreated, true);

    // 7. groups CRUD + membership
    const gList = await handlers["contacts.groups.list"]({}, ctx);
    assertEq(gList.groups.length, 1);
    assertEq(gList.groups[0].id, "contactGroups/g1");

    const gCreated = await handlers["contacts.groups.create"]({ groupName: "VIP" }, ctx);
    assertEq(gCreated.created, true);
    const gAdd = await handlers["contacts.groups.addMembers"](
      { groupId: gCreated.groupId, contactIds: [created.id] },
      ctx,
    );
    assertEq(gAdd.changed, true);
    assertEq(gAdd.changedCount, 1);

    const gMembers = await handlers["contacts.groups.members"]({ groupId: gCreated.groupId }, ctx);
    assertEq(gMembers.members.length, 1);
    assertEq(gMembers.members[0].id, created.id);

    const gRenamed = await handlers["contacts.groups.rename"](
      { groupId: gCreated.groupId, groupName: "VIPs" },
      ctx,
    );
    assertEq(gRenamed.changed, true);
    assertEq(gRenamed.name, "VIPs");

    const gRem = await handlers["contacts.groups.removeMembers"](
      { groupId: gCreated.groupId, contactIds: [created.id] },
      ctx,
    );
    assertEq(gRem.changedCount, 1);

    const gDel = await handlers["contacts.groups.delete"]({ groupId: gCreated.groupId }, ctx);
    assertEq(gDel.deleted, true);

    // 8. Error mapping
    for (const [status, code] of [
      [401, "UNAUTHORIZED"],
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
      [429, "RATE_LIMITED"],
    ] as const) {
      fake.setNextStatus(status);
      let err: unknown;
      try {
        await handlers["contacts.books"]({}, ctx);
      } catch (e) {
        err = e;
      }
      assert(err instanceof ProviderOpError && err.code === code, `HTTP ${status} -> ${code}`);
    }
  } finally {
    await fake.shutdown();
  }
});
