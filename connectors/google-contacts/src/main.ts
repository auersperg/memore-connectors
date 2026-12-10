import { people as createGooglePeople, type people_v1 } from "@googleapis/people";
import { mapGoogleError, ProviderOpError } from "./errors.ts";
import {
  applyPatchToPerson,
  DEFAULT_BOOK_ID,
  PERSON_FIELDS,
  personToContactRecord,
  WRITABLE_PERSON_FIELDS,
} from "./mapper.ts";
import { normalizePhonesList, validatePhoneRegion } from "./phones.ts";
import type {
  CallContext,
  ContactFieldDiff,
  ContactGroup,
  ContactGroupMember,
  ContactPatch,
  ContactPhoneWarning,
  ContactPhotoPatch,
  ContactRecord,
  ContactsBatchUpdateItemResult,
  ContactsBatchUpdateRequest,
  ContactsBatchUpdateResponse,
  ContactsBooksRequest,
  ContactsBooksResponse,
  ContactsCapabilities,
  ContactsCreateRequest,
  ContactsCreateResponse,
  ContactsDeleteRequest,
  ContactsDeleteResponse,
  ContactsGetRequest,
  ContactsGetResponse,
  ContactsGroupCreateRequest,
  ContactsGroupCreateResponse,
  ContactsGroupDeleteRequest,
  ContactsGroupDeleteResponse,
  ContactsGroupMembershipRequest,
  ContactsGroupMembershipResponse,
  ContactsGroupMembersRequest,
  ContactsGroupMembersResponse,
  ContactsGroupRenameRequest,
  ContactsGroupRenameResponse,
  ContactsGroupsListRequest,
  ContactsGroupsListResponse,
  ContactsRestoreRequest,
  ContactsRestoreResponse,
  ContactsSearchRequest,
  ContactsSearchResponse,
  ContactsUpdateRequest,
  ContactsUpdateResponse,
  JsonValue,
  RawContactSnapshot,
} from "./types.ts";

export const CONTACTS_CAPABILITIES: ContactsCapabilities = {
  supportsWrite: true,
  supportsGroups: true,
  supportsPhotos: true,
  supportsBatchUpdate: true,
  supportsRestore: true,
  supportsEtag: true,
  supportsPhoneNormalization: true,
  rawSnapshotFormat: "json",
};

const MAX_BATCH_UPDATES = 50;
const MAX_GROUP_MEMBER_REFS = 100;
const MAX_GROUP_MEMBERS_LISTED = 500;
const MAX_FULL_SEARCH_RESULTS = 25;

export interface GoogleContactsFactoryOptions {
  /** Test-only override for fake Google People REST endpoints. */
  rootUrl?: string;
}

function getAccessToken(ctx: CallContext): string {
  const token = ctx.secrets.get("access_token")?.trim();
  if (!token) {
    throw new ProviderOpError("MISSING_SECRET", "Missing required `access_token` process secret");
  }
  return token;
}

function makeClient(ctx: CallContext, opts?: GoogleContactsFactoryOptions): people_v1.People {
  const token = getAccessToken(ctx);
  return createGooglePeople({
    version: "v1",
    rootUrl: opts?.rootUrl,
    headers: { Authorization: `Bearer ${token}` },
    fetchImplementation: globalThis.fetch,
    retry: false,
  });
}

function validateAddressBookId(addressBookId?: string | null): void {
  if (addressBookId && addressBookId.trim() !== DEFAULT_BOOK_ID) {
    throw new ProviderOpError("NOT_FOUND", `Address book not found: ${addressBookId.trim()}`);
  }
}

function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function digitsOnly(s: string): string {
  return s.replace(/\D+/g, "");
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function computeContactDiff(
  before: ContactRecord,
  after: ContactRecord,
): { [key: string]: ContactFieldDiff } {
  const b = before as unknown as Record<string, JsonValue | undefined>;
  const a = after as unknown as Record<string, JsonValue | undefined>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].sort();
  const changes: { [key: string]: ContactFieldDiff } = {};
  for (const key of keys) {
    if (key === "uid" || key === "etag" || key === "id" || key === "addressBookId") continue;
    const bv = b[key] ?? null;
    const av = a[key] ?? null;
    if (JSON.stringify(bv) !== JSON.stringify(av)) {
      changes[key] = { before: bv, after: av };
    }
  }
  return changes;
}

function scoreQueryMatch(rec: ContactRecord, rawQuery: string): number | null {
  const tokens = fold(rawQuery).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;

  const fullFold = fold(rec.fullName);
  const nameFields = [rec.fullName, rec.firstName ?? "", rec.lastName ?? "", rec.nickname ?? ""]
    .map(fold)
    .filter(Boolean);
  const emailFields = (rec.emails ?? []).map((e) => fold(e.value));
  const phoneDigits = (rec.phones ?? []).map((p) => digitsOnly(p.value));
  const orgFields = [rec.organization ?? "", rec.department ?? "", rec.title ?? ""]
    .map(fold)
    .filter(Boolean);
  const allFields = [
    ...nameFields,
    ...emailFields,
    ...(rec.phones ?? []).map((p) => fold(p.value)),
    ...orgFields,
    fold(rec.notes ?? ""),
  ].filter(Boolean);

  const qFold = fold(rawQuery.trim());
  const qDigits = digitsOnly(rawQuery);

  if (fullFold === qFold) return 0;
  if (nameFields.some((f) => f.startsWith(qFold))) return 1;
  if (tokens.every((t) => nameFields.some((f) => f.includes(t)))) return 2;
  if (
    emailFields.some((e) => e.includes(qFold)) ||
    (qDigits.length >= 4 && phoneDigits.some((d) => d.includes(qDigits))) ||
    orgFields.some((o) => o.includes(qFold))
  ) {
    return 3;
  }
  if (tokens.every((t) => allFields.some((f) => f.includes(t)))) return 4;
  return null;
}

function matchesStructuredFilters(rec: ContactRecord, req: ContactsSearchRequest): boolean {
  if (req.name?.trim()) {
    const tokens = fold(req.name).split(/\s+/).filter(Boolean);
    const hay = fold(
      [rec.fullName, rec.firstName, rec.middleName, rec.lastName, rec.nickname]
        .filter(Boolean)
        .join(" "),
    );
    if (!tokens.every((t) => hay.includes(t))) return false;
  }
  if (req.email?.trim()) {
    const q = fold(req.email.trim());
    if (!(rec.emails ?? []).some((e) => fold(e.value).includes(q))) return false;
  }
  if (req.phone?.trim()) {
    const qDigits = digitsOnly(req.phone);
    const qFold = fold(req.phone.trim());
    const matched = (rec.phones ?? []).some((p) =>
      qDigits.length > 0 ? digitsOnly(p.value).includes(qDigits) : fold(p.value).includes(qFold)
    );
    if (!matched) return false;
  }
  if (req.org?.trim()) {
    const q = fold(req.org.trim());
    const hay = fold([rec.organization, rec.department, rec.title].filter(Boolean).join(" "));
    if (!hay.includes(q)) return false;
  }
  return true;
}

async function applyPhotoPatch(
  client: people_v1.People,
  resourceName: string,
  photo: ContactPhotoPatch,
  ctx: CallContext,
): Promise<void> {
  if (photo.op === "remove") {
    try {
      await client.people.deleteContactPhoto({ resourceName }, { signal: ctx.signal });
    } catch (err) {
      throw mapGoogleError(err, "delete contact photo");
    }
    return;
  }

  let photoBytes: string;
  if (photo.payload.kind === "inline") {
    photoBytes = photo.payload.dataBase64;
  } else {
    if (!ctx.readBinaryIn) {
      throw new ProviderOpError("INVALID_INPUT", "Binary stream reader unavailable for photo upload");
    }
    const bytes = await ctx.readBinaryIn();
    photoBytes = bytesToBase64(bytes);
  }
  try {
    await client.people.updateContactPhoto(
      { resourceName, requestBody: { photoBytes } },
      { signal: ctx.signal },
    );
  } catch (err) {
    throw mapGoogleError(err, "update contact photo");
  }
}

export function createContactsHandlers(opts?: GoogleContactsFactoryOptions) {
  async function listUserGroupsMap(
    client: people_v1.People,
    signal: AbortSignal,
  ): Promise<{ groups: people_v1.Schema$ContactGroup[]; nameByResource: Map<string, string> }> {
    const groups: people_v1.Schema$ContactGroup[] = [];
    const nameByResource = new Map<string, string>();
    let pageToken: string | undefined;
    try {
      do {
        const res = await client.contactGroups.list(
          {
            pageSize: 1000,
            pageToken,
            groupFields: "name,groupType,memberCount,metadata",
          },
          { signal },
        );
        for (const g of res.data.contactGroups ?? []) {
          if (g.groupType === "USER_CONTACT_GROUP" && g.resourceName && g.name) {
            groups.push(g);
            nameByResource.set(g.resourceName, g.name);
          }
        }
        pageToken = res.data.nextPageToken ?? undefined;
      } while (pageToken);
    } catch (err) {
      throw mapGoogleError(err, "list contact groups");
    }
    return { groups, nameByResource };
  }

  async function fetchPerson(
    client: people_v1.People,
    resourceName: string,
    signal: AbortSignal,
  ): Promise<people_v1.Schema$Person> {
    try {
      const res = await client.people.get(
        { resourceName, personFields: PERSON_FIELDS },
        { signal },
      );
      return res.data;
    } catch (err) {
      throw mapGoogleError(err, "get contact");
    }
  }

  function prepareNormalizedPatch(
    patch: ContactPatch,
    defaultNormalize?: boolean | null,
    defaultRegion?: string | null,
  ): { patch: ContactPatch; warnings: ContactPhoneWarning[] } {
    const normalize = patch.normalizePhones ?? defaultNormalize ?? false;
    const region = validatePhoneRegion(patch.phoneRegion ?? defaultRegion);
    if (!normalize || !patch.phones) {
      return { patch, warnings: [] };
    }
    const { phones, warnings } = normalizePhonesList(patch.phones, region);
    return { patch: { ...patch, phones }, warnings };
  }

  return {
    handlers: {
      "contacts.books": async (
        _req: ContactsBooksRequest,
        ctx: CallContext,
      ): Promise<ContactsBooksResponse> => {
        const client = makeClient(ctx, opts);
        let cardCount: number | undefined;
        try {
          const res = await client.people.connections.list(
            { resourceName: DEFAULT_BOOK_ID, pageSize: 1, personFields: "names" },
            { signal: ctx.signal },
          );
          if (typeof res.data.totalPeople === "number") {
            cardCount = res.data.totalPeople;
          } else if (typeof res.data.totalItems === "number") {
            cardCount = res.data.totalItems;
          }
        } catch (err) {
          throw mapGoogleError(err, "list address books");
        }
        return {
          books: [
            {
              id: DEFAULT_BOOK_ID,
              name: "Contacts",
              readOnly: false,
              ...(cardCount !== undefined ? { cardCount } : {}),
            },
          ],
        };
      },

      "contacts.search": async (
        req: ContactsSearchRequest,
        ctx: CallContext,
      ): Promise<ContactsSearchResponse> => {
        validateAddressBookId(req.addressBookId);
        const fieldsMode = req.fields ?? "compact";
        if (fieldsMode !== "compact" && fieldsMode !== "all") {
          throw new ProviderOpError("INVALID_INPUT", '`fields` must be "compact" or "all"');
        }
        const rawLimit = req.limit ?? (fieldsMode === "all" ? MAX_FULL_SEARCH_RESULTS : 50);
        if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
          throw new ProviderOpError("INVALID_INPUT", "`limit` must be 1..100");
        }
        const effectiveLimit = fieldsMode === "all"
          ? Math.min(rawLimit, MAX_FULL_SEARCH_RESULTS)
          : rawLimit;

        const client = makeClient(ctx, opts);
        const nameByResource = fieldsMode === "all"
          ? (await listUserGroupsMap(client, ctx.signal)).nameByResource
          : undefined;

        const peopleList: people_v1.Schema$Person[] = [];
        let pageToken: string | undefined;
        try {
          do {
            const res = await client.people.connections.list(
              {
                resourceName: DEFAULT_BOOK_ID,
                pageSize: 1000,
                pageToken,
                personFields: PERSON_FIELDS,
              },
              { signal: ctx.signal },
            );
            peopleList.push(...(res.data.connections ?? []));
            pageToken = res.data.nextPageToken ?? undefined;
          } while (pageToken);
        } catch (err) {
          throw mapGoogleError(err, "search contacts");
        }

        const matched: Array<{ tier: number; record: ContactRecord }> = [];
        for (const person of peopleList) {
          const fullRec = personToContactRecord(person, nameByResource, false);
          if (!matchesStructuredFilters(fullRec, req)) continue;
          let tier = 0;
          if (req.query?.trim()) {
            const scored = scoreQueryMatch(fullRec, req.query.trim());
            if (scored === null) continue;
            tier = scored;
          }
          const projected = fieldsMode === "compact"
            ? personToContactRecord(person, undefined, true)
            : fullRec;
          projected.rankTier = tier;
          matched.push({ tier, record: projected });
        }

        matched.sort((a, b) =>
          a.tier - b.tier || a.record.fullName.localeCompare(b.record.fullName)
        );
        const truncated = matched.length > effectiveLimit;
        const contacts = matched.slice(0, effectiveLimit).map((m) => m.record);
        const out: ContactsSearchResponse = { contacts };
        if (truncated) out.truncated = true;
        return out;
      },

      "contacts.get": async (
        req: ContactsGetRequest,
        ctx: CallContext,
      ): Promise<ContactsGetResponse> => {
        const contactId = req?.contactId?.trim();
        if (!contactId) throw new ProviderOpError("INVALID_INPUT", "`contactId` is required");

        const client = makeClient(ctx, opts);
        const [person, { nameByResource }] = await Promise.all([
          fetchPerson(client, contactId, ctx.signal),
          listUserGroupsMap(client, ctx.signal),
        ]);
        const contact = personToContactRecord(person, nameByResource, false);
        const out: ContactsGetResponse = { contact };
        if (req.includeRaw) {
          out.raw = { format: "json", data: JSON.stringify(person) };
        }
        return out;
      },

      "contacts.create": async (
        req: ContactsCreateRequest,
        ctx: CallContext,
      ): Promise<ContactsCreateResponse> => {
        validateAddressBookId(req.addressBookId);
        const patch = req?.patch;
        if (!patch || typeof patch !== "object") {
          throw new ProviderOpError("INVALID_INPUT", "`patch` is required");
        }
        const { patch: normPatch, warnings } = prepareNormalizedPatch(patch);
        const { person: body } = applyPatchToPerson(null, normPatch);

        const client = makeClient(ctx, opts);
        let created: people_v1.Schema$Person;
        try {
          const res = await client.people.createContact(
            { personFields: PERSON_FIELDS, requestBody: body },
            { signal: ctx.signal },
          );
          created = res.data;
        } catch (err) {
          throw mapGoogleError(err, "create contact");
        }

        const id = created.resourceName?.trim();
        if (!id) {
          throw new ProviderOpError("UNAVAILABLE", "Google Contacts did not return resourceName");
        }

        if (normPatch.photo && normPatch.photo.op === "set") {
          await applyPhotoPatch(client, id, normPatch.photo, ctx);
        }

        const rec = personToContactRecord(created, undefined, true);
        const out: ContactsCreateResponse = {
          created: true,
          id,
          addressBookId: DEFAULT_BOOK_ID,
          uid: id,
          fullName: rec.fullName,
        };
        if (created.etag) out.etag = created.etag;
        if (warnings.length > 0) out.phoneWarnings = warnings;
        return out;
      },

      "contacts.update": async (
        req: ContactsUpdateRequest,
        ctx: CallContext,
      ): Promise<ContactsUpdateResponse> => {
        const contactId = req?.contactId?.trim();
        if (!contactId) throw new ProviderOpError("INVALID_INPUT", "`contactId` is required");
        const patch = req?.patch;
        if (!patch || typeof patch !== "object") {
          throw new ProviderOpError("INVALID_INPUT", "`patch` is required");
        }

        const client = makeClient(ctx, opts);
        const current = await fetchPerson(client, contactId, ctx.signal);
        if (req.etag?.trim() && current.etag && req.etag.trim() !== current.etag) {
          throw new ProviderOpError("CONFLICT", "Contact etag mismatch");
        }
        const rawBefore: RawContactSnapshot = { format: "json", data: JSON.stringify(current) };

        const { patch: normPatch, warnings } = prepareNormalizedPatch(patch);
        const { person: merged, updateFields } = applyPatchToPerson(current, normPatch);
        merged.etag = req.etag?.trim() || current.etag;

        let updated = current;
        if (updateFields.length > 0) {
          try {
            const res = await client.people.updateContact(
              {
                resourceName: contactId,
                updatePersonFields: updateFields.join(","),
                personFields: PERSON_FIELDS,
                requestBody: merged,
              },
              { signal: ctx.signal },
            );
            updated = res.data;
          } catch (err) {
            throw mapGoogleError(err, "update contact");
          }
        }

        if (normPatch.photo) {
          await applyPhotoPatch(client, contactId, normPatch.photo, ctx);
          updated = await fetchPerson(client, contactId, ctx.signal);
        }

        const rec = personToContactRecord(updated, undefined, true);
        const out: ContactsUpdateResponse = {
          updated: true,
          id: contactId,
          uid: contactId,
          fullName: rec.fullName,
          rawBefore,
        };
        if (updated.etag) out.etag = updated.etag;
        if (warnings.length > 0) out.phoneWarnings = warnings;
        return out;
      },

      "contacts.batchUpdate": async (
        req: ContactsBatchUpdateRequest,
        ctx: CallContext,
      ): Promise<ContactsBatchUpdateResponse> => {
        const updates = req?.updates;
        if (!Array.isArray(updates) || updates.length === 0 || updates.length > MAX_BATCH_UPDATES) {
          throw new ProviderOpError(
            "INVALID_INPUT",
            `\`updates\` must contain 1..${MAX_BATCH_UPDATES} items`,
          );
        }
        const dryRun = req.dryRun === true;
        validatePhoneRegion(req.phoneRegion);

        const client = makeClient(ctx, opts);
        const results: ContactsBatchUpdateItemResult[] = [];
        let okCount = 0;
        let errorCount = 0;

        for (const item of updates) {
          const contactId = item.contactId?.trim() ?? "";
          try {
            if (!contactId) {
              throw new ProviderOpError("INVALID_INPUT", "`contactId` is required");
            }
            const current = await fetchPerson(client, contactId, ctx.signal);
            if (item.etag?.trim() && current.etag && item.etag.trim() !== current.etag) {
              throw new ProviderOpError("CONFLICT", "Contact etag mismatch");
            }
            const beforeRec = personToContactRecord(current, undefined, false);
            const rawBefore: RawContactSnapshot = { format: "json", data: JSON.stringify(current) };

            const { patch: normPatch, warnings } = prepareNormalizedPatch(
              item.patch,
              req.normalizePhones,
              req.phoneRegion,
            );
            const { person: merged, updateFields } = applyPatchToPerson(current, normPatch);
            const afterRec = personToContactRecord(merged, undefined, false);
            const changes = computeContactDiff(beforeRec, afterRec);

            if (dryRun) {
              results.push({
                contactId,
                ok: true,
                fullName: afterRec.fullName,
                changes,
                ...(current.etag ? { etag: current.etag } : {}),
                ...(warnings.length > 0 ? { phoneWarnings: warnings } : {}),
              });
              okCount++;
              continue;
            }

            merged.etag = item.etag?.trim() || current.etag;
            let updated = current;
            if (updateFields.length > 0) {
              try {
                const res = await client.people.updateContact(
                  {
                    resourceName: contactId,
                    updatePersonFields: updateFields.join(","),
                    personFields: PERSON_FIELDS,
                    requestBody: merged,
                  },
                  { signal: ctx.signal },
                );
                updated = res.data;
              } catch (err) {
                throw mapGoogleError(err, "batch update contact");
              }
            }
            if (normPatch.photo) {
              await applyPhotoPatch(client, contactId, normPatch.photo, ctx);
              updated = await fetchPerson(client, contactId, ctx.signal);
            }
            const updatedRec = personToContactRecord(updated, undefined, true);
            results.push({
              contactId,
              ok: true,
              fullName: updatedRec.fullName,
              ...(updated.etag ? { etag: updated.etag } : {}),
              ...(warnings.length > 0 ? { phoneWarnings: warnings } : {}),
              rawBefore,
            });
            okCount++;
          } catch (err) {
            const mapped = mapGoogleError(err, "batch update item");
            results.push({
              contactId,
              ok: false,
              error: mapped.toJSON(),
            });
            errorCount++;
          }
        }

        return { dryRun, results, okCount, errorCount };
      },

      "contacts.delete": async (
        req: ContactsDeleteRequest,
        ctx: CallContext,
      ): Promise<ContactsDeleteResponse> => {
        const contactId = req?.contactId?.trim();
        if (!contactId) throw new ProviderOpError("INVALID_INPUT", "`contactId` is required");

        const client = makeClient(ctx, opts);
        const current = await fetchPerson(client, contactId, ctx.signal);
        if (req.etag?.trim() && current.etag && req.etag.trim() !== current.etag) {
          throw new ProviderOpError("CONFLICT", "Contact etag mismatch");
        }
        const rawBefore: RawContactSnapshot = { format: "json", data: JSON.stringify(current) };

        try {
          await client.people.deleteContact({ resourceName: contactId }, { signal: ctx.signal });
        } catch (err) {
          throw mapGoogleError(err, "delete contact");
        }
        return { deleted: true, id: contactId, rawBefore };
      },

      "contacts.restore": async (
        req: ContactsRestoreRequest,
        ctx: CallContext,
      ): Promise<ContactsRestoreResponse> => {
        const contactId = req?.contactId?.trim();
        if (!contactId) throw new ProviderOpError("INVALID_INPUT", "`contactId` is required");
        if (!req.snapshot || req.snapshot.format !== "json") {
          throw new ProviderOpError(
            "INVALID_INPUT",
            'Google Contacts restore requires `snapshot.format = "json"`',
          );
        }
        let saved: people_v1.Schema$Person;
        try {
          saved = JSON.parse(req.snapshot.data) as people_v1.Schema$Person;
        } catch {
          throw new ProviderOpError("INVALID_INPUT", "Invalid JSON contact snapshot");
        }
        if (!saved || typeof saved !== "object") {
          throw new ProviderOpError("INVALID_INPUT", "Invalid JSON contact snapshot");
        }

        const client = makeClient(ctx, opts);
        let existing: people_v1.Schema$Person | null = null;
        try {
          existing = await fetchPerson(client, contactId, ctx.signal);
        } catch (err) {
          const mapped = mapGoogleError(err, "check existing contact for restore");
          if (mapped.code !== "NOT_FOUND") throw mapped;
        }

        // Copy only writable fields from snapshot so Google People API accepts the payload.
        const payload: people_v1.Schema$Person = {};
        for (const field of WRITABLE_PERSON_FIELDS) {
          if (field in saved) {
            (payload as Record<string, unknown>)[field] =
              (saved as Record<string, unknown>)[field];
          }
        }

        if (existing) {
          const rawBefore: RawContactSnapshot = { format: "json", data: JSON.stringify(existing) };
          payload.etag = existing.etag;
          let restored: people_v1.Schema$Person;
          try {
            const res = await client.people.updateContact(
              {
                resourceName: contactId,
                updatePersonFields: WRITABLE_PERSON_FIELDS.join(","),
                personFields: PERSON_FIELDS,
                requestBody: payload,
              },
              { signal: ctx.signal },
            );
            restored = res.data;
          } catch (err) {
            throw mapGoogleError(err, "restore contact");
          }
          const rec = personToContactRecord(restored, undefined, true);
          return {
            restored: true,
            recreated: false,
            id: contactId,
            uid: contactId,
            fullName: rec.fullName,
            ...(restored.etag ? { etag: restored.etag } : {}),
            rawBefore,
          };
        }

        let recreated: people_v1.Schema$Person;
        try {
          const res = await client.people.createContact(
            { personFields: PERSON_FIELDS, requestBody: payload },
            { signal: ctx.signal },
          );
          recreated = res.data;
        } catch (err) {
          throw mapGoogleError(err, "recreate contact");
        }
        const newId = recreated.resourceName?.trim() || contactId;
        const rec = personToContactRecord(recreated, undefined, true);
        return {
          restored: true,
          recreated: true,
          id: newId,
          uid: newId,
          fullName: rec.fullName,
          ...(recreated.etag ? { etag: recreated.etag } : {}),
        };
      },

      "contacts.groups.list": async (
        req: ContactsGroupsListRequest,
        ctx: CallContext,
      ): Promise<ContactsGroupsListResponse> => {
        validateAddressBookId(req.addressBookId);
        const client = makeClient(ctx, opts);
        const { groups: userGroups } = await listUserGroupsMap(client, ctx.signal);

        const memberMap = new Map<string, string[]>();
        const resNames = userGroups
          .map((g) => g.resourceName)
          .filter((r): r is string => Boolean(r));
        for (let i = 0; i < resNames.length; i += 200) {
          try {
            const batch = await client.contactGroups.batchGet(
              {
                resourceNames: resNames.slice(i, i + 200),
                maxMembers: MAX_GROUP_MEMBERS_LISTED,
                groupFields: "name,memberCount,metadata",
              },
              { signal: ctx.signal },
            );
            for (const resp of batch.data.responses ?? []) {
              const g = resp.contactGroup;
              if (g?.resourceName) {
                memberMap.set(g.resourceName, g.memberResourceNames ?? []);
              }
            }
          } catch {
            // Fall back to empty member lists if batchGet is unsupported.
          }
        }

        const groups: ContactGroup[] = userGroups.map((g) => {
          const id = g.resourceName!;
          const memberUids = memberMap.get(id) ?? g.memberResourceNames ?? [];
          const out: ContactGroup = {
            id,
            addressBookId: DEFAULT_BOOK_ID,
            uid: id,
            name: g.name ?? id,
            memberCount: typeof g.memberCount === "number" ? g.memberCount : memberUids.length,
            memberUids,
          };
          if (g.etag) out.etag = g.etag;
          return out;
        });
        return { groups };
      },

      "contacts.groups.members": async (
        req: ContactsGroupMembersRequest,
        ctx: CallContext,
      ): Promise<ContactsGroupMembersResponse> => {
        const groupId = req?.groupId?.trim();
        if (!groupId) throw new ProviderOpError("INVALID_INPUT", "`groupId` is required");

        const client = makeClient(ctx, opts);
        let group: people_v1.Schema$ContactGroup;
        try {
          const res = await client.contactGroups.get(
            {
              resourceName: groupId,
              maxMembers: MAX_GROUP_MEMBERS_LISTED + 1,
              groupFields: "name,memberCount,metadata",
            },
            { signal: ctx.signal },
          );
          group = res.data;
        } catch (err) {
          throw mapGoogleError(err, "get contact group members");
        }

        const allUids = group.memberResourceNames ?? [];
        const truncated = allUids.length > MAX_GROUP_MEMBERS_LISTED;
        const pageUids = allUids.slice(0, MAX_GROUP_MEMBERS_LISTED);
        const members: ContactGroupMember[] = [];
        const unresolvedUids: string[] = [];

        for (let i = 0; i < pageUids.length; i += 200) {
          const slice = pageUids.slice(i, i + 200);
          try {
            const batch = await client.people.getBatchGet(
              { resourceNames: slice, personFields: "names,organizations,emailAddresses" },
              { signal: ctx.signal },
            );
            const resolved = new Map<string, people_v1.Schema$Person>();
            for (const r of batch.data.responses ?? []) {
              if (r.person?.resourceName) {
                resolved.set(r.person.resourceName, r.person);
              }
            }
            for (const uid of slice) {
              const p = resolved.get(uid);
              if (p) {
                const rec = personToContactRecord(p, undefined, true);
                members.push({ id: uid, uid, fullName: rec.fullName });
              } else {
                unresolvedUids.push(uid);
              }
            }
          } catch (err) {
            throw mapGoogleError(err, "batch get group members");
          }
        }

        const out: ContactsGroupMembersResponse = {
          groupId,
          name: group.name ?? groupId,
          memberCount: typeof group.memberCount === "number" ? group.memberCount : allUids.length,
          members,
        };
        if (unresolvedUids.length > 0) out.unresolvedUids = unresolvedUids;
        if (truncated) out.truncated = true;
        return out;
      },

      "contacts.groups.create": async (
        req: ContactsGroupCreateRequest,
        ctx: CallContext,
      ): Promise<ContactsGroupCreateResponse> => {
        validateAddressBookId(req.addressBookId);
        const name = req?.groupName?.trim();
        if (!name || name.length > 200) {
          throw new ProviderOpError("INVALID_INPUT", "`groupName` (1..200 chars) is required");
        }
        const client = makeClient(ctx, opts);
        let created: people_v1.Schema$ContactGroup;
        try {
          const res = await client.contactGroups.create(
            { requestBody: { contactGroup: { name } } },
            { signal: ctx.signal },
          );
          created = res.data;
        } catch (err) {
          throw mapGoogleError(err, "create contact group");
        }
        const id = created.resourceName?.trim();
        if (!id) {
          throw new ProviderOpError("UNAVAILABLE", "Google Contacts did not return group resourceName");
        }
        return {
          created: true,
          groupId: id,
          addressBookId: DEFAULT_BOOK_ID,
          uid: id,
          name: created.name ?? name,
          ...(created.etag ? { etag: created.etag } : {}),
        };
      },

      "contacts.groups.rename": async (
        req: ContactsGroupRenameRequest,
        ctx: CallContext,
      ): Promise<ContactsGroupRenameResponse> => {
        const groupId = req?.groupId?.trim();
        if (!groupId) throw new ProviderOpError("INVALID_INPUT", "`groupId` is required");
        const name = req?.groupName?.trim();
        if (!name || name.length > 200) {
          throw new ProviderOpError("INVALID_INPUT", "`groupName` (1..200 chars) is required");
        }
        const client = makeClient(ctx, opts);
        let current: people_v1.Schema$ContactGroup;
        try {
          const res = await client.contactGroups.get(
            { resourceName: groupId, groupFields: "name,memberCount,metadata" },
            { signal: ctx.signal },
          );
          current = res.data;
        } catch (err) {
          throw mapGoogleError(err, "get contact group");
        }
        if (req.etag?.trim() && current.etag && req.etag.trim() !== current.etag) {
          throw new ProviderOpError("CONFLICT", "Contact group etag mismatch");
        }
        if (current.name === name) {
          return {
            updated: true,
            changed: false,
            groupId,
            name: current.name,
            ...(current.etag ? { etag: current.etag } : {}),
          };
        }
        const rawBefore: RawContactSnapshot = { format: "json", data: JSON.stringify(current) };
        let updated: people_v1.Schema$ContactGroup;
        try {
          const res = await client.contactGroups.update(
            {
              resourceName: groupId,
              requestBody: {
                contactGroup: {
                  resourceName: groupId,
                  name,
                  etag: req.etag?.trim() || current.etag,
                },
              },
            },
            { signal: ctx.signal },
          );
          updated = res.data;
        } catch (err) {
          throw mapGoogleError(err, "rename contact group");
        }
        return {
          updated: true,
          changed: true,
          groupId,
          name: updated.name ?? name,
          ...(updated.etag ? { etag: updated.etag } : {}),
          rawBefore,
        };
      },

      "contacts.groups.delete": async (
        req: ContactsGroupDeleteRequest,
        ctx: CallContext,
      ): Promise<ContactsGroupDeleteResponse> => {
        const groupId = req?.groupId?.trim();
        if (!groupId) throw new ProviderOpError("INVALID_INPUT", "`groupId` is required");
        const client = makeClient(ctx, opts);
        let current: people_v1.Schema$ContactGroup;
        try {
          const res = await client.contactGroups.get(
            { resourceName: groupId, groupFields: "name,memberCount,metadata" },
            { signal: ctx.signal },
          );
          current = res.data;
        } catch (err) {
          throw mapGoogleError(err, "get contact group");
        }
        if (req.etag?.trim() && current.etag && req.etag.trim() !== current.etag) {
          throw new ProviderOpError("CONFLICT", "Contact group etag mismatch");
        }
        const rawBefore: RawContactSnapshot = { format: "json", data: JSON.stringify(current) };
        try {
          // Never delete member contacts when deleting a group.
          await client.contactGroups.delete(
            { resourceName: groupId, deleteContacts: false },
            { signal: ctx.signal },
          );
        } catch (err) {
          throw mapGoogleError(err, "delete contact group");
        }
        return {
          deleted: true,
          groupId,
          name: current.name ?? groupId,
          memberCount: current.memberCount ?? 0,
          rawBefore,
        };
      },

      "contacts.groups.addMembers": async (
        req: ContactsGroupMembershipRequest,
        ctx: CallContext,
      ): Promise<ContactsGroupMembershipResponse> => {
        return await modifyGroupMembership(
          makeClient(ctx, opts),
          req,
          "add",
          ctx.signal,
        );
      },

      "contacts.groups.removeMembers": async (
        req: ContactsGroupMembershipRequest,
        ctx: CallContext,
      ): Promise<ContactsGroupMembershipResponse> => {
        return await modifyGroupMembership(
          makeClient(ctx, opts),
          req,
          "remove",
          ctx.signal,
        );
      },
    },
  };
}

async function modifyGroupMembership(
  client: people_v1.People,
  req: ContactsGroupMembershipRequest,
  op: "add" | "remove",
  signal: AbortSignal,
): Promise<ContactsGroupMembershipResponse> {
  const groupId = req?.groupId?.trim();
  if (!groupId) throw new ProviderOpError("INVALID_INPUT", "`groupId` is required");
  const rawIds = req?.contactIds;
  if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > MAX_GROUP_MEMBER_REFS) {
    throw new ProviderOpError(
      "INVALID_INPUT",
      `\`contactIds\` must contain 1..${MAX_GROUP_MEMBER_REFS} ids`,
    );
  }
  const uniqueIds = [...new Set(rawIds.map((s) => s.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) {
    throw new ProviderOpError("INVALID_INPUT", "`contactIds` must not be empty");
  }

  let current: people_v1.Schema$ContactGroup;
  try {
    const res = await client.contactGroups.get(
      {
        resourceName: groupId,
        maxMembers: MAX_GROUP_MEMBERS_LISTED,
        groupFields: "name,memberCount,metadata",
      },
      { signal },
    );
    current = res.data;
  } catch (err) {
    throw mapGoogleError(err, "get contact group");
  }
  if (req.etag?.trim() && current.etag && req.etag.trim() !== current.etag) {
    throw new ProviderOpError("CONFLICT", "Contact group etag mismatch");
  }

  const existingMembers = new Set(current.memberResourceNames ?? []);
  const delta = op === "add"
    ? uniqueIds.filter((id) => !existingMembers.has(id))
    : uniqueIds.filter((id) => existingMembers.has(id));

  if (delta.length === 0) {
    return {
      updated: true,
      changed: false,
      changedCount: 0,
      groupId,
      name: current.name ?? groupId,
      memberCount: current.memberCount ?? existingMembers.size,
      ...(uniqueIds.length === 1 ? { memberUid: uniqueIds[0] } : { memberUids: uniqueIds }),
      ...(current.etag ? { etag: current.etag } : {}),
    };
  }

  const rawBefore: RawContactSnapshot = { format: "json", data: JSON.stringify(current) };
  try {
    await client.contactGroups.members.modify(
      {
        resourceName: groupId,
        requestBody: op === "add"
          ? { resourceNamesToAdd: delta }
          : { resourceNamesToRemove: delta },
      },
      { signal },
    );
  } catch (err) {
    throw mapGoogleError(err, `${op} group members`);
  }

  const afterCount = op === "add"
    ? (current.memberCount ?? existingMembers.size) + delta.length
    : Math.max(0, (current.memberCount ?? existingMembers.size) - delta.length);

  return {
    updated: true,
    changed: true,
    changedCount: delta.length,
    groupId,
    name: current.name ?? groupId,
    memberCount: afterCount,
    ...(delta.length === 1 ? { memberUid: delta[0] } : { memberUids: delta }),
    ...(current.etag ? { etag: current.etag } : {}),
    rawBefore,
  };
}

const defaultInstance = createContactsHandlers();

const provider = {
  name: "google-contacts",
  capabilities: ["contacts@1"],
  contactsCapabilities: CONTACTS_CAPABILITIES,
  handlers: defaultInstance.handlers,
};

export default provider;
