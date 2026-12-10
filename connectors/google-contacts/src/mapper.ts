import type { people_v1 } from "@googleapis/people";
import { ProviderOpError } from "./errors.ts";
import type {
  ContactDateEntry,
  ContactInstantMessage,
  ContactPatch,
  ContactPostalAddress,
  ContactRecord,
  ContactRelatedName,
  ContactSocialProfile,
  ContactTypedEntry,
} from "./types.ts";

export const DEFAULT_BOOK_ID = "people/me";
export const PERSON_FIELDS =
  "names,nicknames,organizations,birthdays,emailAddresses,phoneNumbers,addresses,urls,relations,events,imClients,biographies,photos,memberships,metadata,userDefined";
export const WRITABLE_PERSON_FIELDS = [
  "names",
  "nicknames",
  "organizations",
  "birthdays",
  "emailAddresses",
  "phoneNumbers",
  "addresses",
  "urls",
  "relations",
  "events",
  "imClients",
  "biographies",
  "userDefined",
] as const;

const SOCIAL_USER_DEFINED_PREFIX = "social:";
const MAIDEN_USER_DEFINED_KEY = "maidenName";
const IS_COMPANY_USER_DEFINED_KEY = "isCompany";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

function formatGoogleDate(d?: people_v1.Schema$Date | null): string | undefined {
  if (!d || typeof d.month !== "number" || typeof d.day !== "number") return undefined;
  if (d.month < 1 || d.month > 12 || d.day < 1 || d.day > 31) return undefined;
  if (typeof d.year === "number" && d.year > 0) {
    return `${pad4(d.year)}-${pad2(d.month)}-${pad2(d.day)}`;
  }
  return `--${pad2(d.month)}-${pad2(d.day)}`;
}

export function parseContractDate(raw: string): people_v1.Schema$Date {
  const trimmed = raw.trim();
  const full = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (full) {
    const year = Number(full[1]);
    const month = Number(full[2]);
    const day = Number(full[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      throw new ProviderOpError("INVALID_INPUT", `Invalid date: ${trimmed}`);
    }
    return { year, month, day };
  }
  const yearless = trimmed.match(/^--(\d{2})-(\d{2})$/);
  if (yearless) {
    const month = Number(yearless[1]);
    const day = Number(yearless[2]);
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      throw new ProviderOpError("INVALID_INPUT", `Invalid date: ${trimmed}`);
    }
    return { month, day };
  }
  throw new ProviderOpError("INVALID_INPUT", `Date must be YYYY-MM-DD or --MM-DD: ${trimmed}`);
}

function mapTypedLabel(
  typeStr?: string | null,
  formattedType?: string | null,
): { types?: string[]; label?: string } {
  const t = typeStr?.trim().toLowerCase();
  const standard = new Set([
    "home",
    "work",
    "mobile",
    "main",
    "other",
    "homefax",
    "workfax",
    "pager",
    "blog",
    "profile",
    "homepage",
  ]);
  if (t && standard.has(t)) {
    const mapped = t === "mobile" ? "cell" : t;
    return { types: [mapped] };
  }
  const lbl = (formattedType ?? typeStr)?.trim();
  if (lbl) return { label: lbl };
  return {};
}

function entryToGoogleType(entry: { types?: string[]; label?: string | null }): string | undefined {
  if (entry.label?.trim()) return entry.label.trim();
  const first = entry.types?.find((t) => t.trim().length > 0)?.trim().toLowerCase();
  if (!first) return undefined;
  return first === "cell" ? "mobile" : first;
}

export function personToContactRecord(
  person: people_v1.Schema$Person,
  groupNameByResource?: Map<string, string>,
  compact = false,
): ContactRecord {
  const id = person.resourceName ?? "";
  const nameObj = person.names?.[0];
  const orgObj = person.organizations?.[0];
  const nickObj = person.nicknames?.[0];
  const bioObj = person.biographies?.[0];
  const bdayObj = person.birthdays?.[0];

  const userDefined = person.userDefined ?? [];
  const maidenEntry = userDefined.find((u) => u.key === MAIDEN_USER_DEFINED_KEY);
  const isCompanyEntry = userDefined.find((u) => u.key === IS_COMPANY_USER_DEFINED_KEY);

  const computedFullName = nameObj?.displayName?.trim() ||
    [nameObj?.givenName, nameObj?.middleName, nameObj?.familyName]
      .filter((s): s is string => Boolean(s?.trim()))
      .join(" ") ||
    orgObj?.name?.trim() ||
    person.emailAddresses?.[0]?.value?.trim() ||
    person.phoneNumbers?.[0]?.value?.trim() ||
    "(Unnamed)";

  const record: ContactRecord = {
    id,
    addressBookId: DEFAULT_BOOK_ID,
    uid: id,
    fullName: computedFullName,
  };

  if (person.etag) record.etag = person.etag;
  if (nameObj?.givenName?.trim()) record.firstName = nameObj.givenName.trim();
  if (nameObj?.familyName?.trim()) record.lastName = nameObj.familyName.trim();
  if (orgObj?.name?.trim()) record.organization = orgObj.name.trim();
  if (orgObj?.title?.trim()) record.title = orgObj.title.trim();

  const emails: ContactTypedEntry[] = [];
  for (const e of person.emailAddresses ?? []) {
    const val = e.value?.trim();
    if (!val) continue;
    const entry: ContactTypedEntry = { value: val };
    const tl = mapTypedLabel(e.type, e.formattedType);
    if (tl.types) entry.types = tl.types;
    if (tl.label) entry.label = tl.label;
    emails.push(entry);
  }
  if (emails.length > 0) record.emails = emails;

  const phones: ContactTypedEntry[] = [];
  for (const p of person.phoneNumbers ?? []) {
    const val = p.value?.trim();
    if (!val) continue;
    const entry: ContactTypedEntry = { value: val };
    const tl = mapTypedLabel(p.type, p.formattedType);
    if (tl.types) entry.types = tl.types;
    if (tl.label) entry.label = tl.label;
    phones.push(entry);
  }
  if (phones.length > 0) record.phones = phones;

  if (compact) {
    return record;
  }

  if (nameObj?.middleName?.trim()) record.middleName = nameObj.middleName.trim();
  if (nameObj?.honorificPrefix?.trim()) record.prefix = nameObj.honorificPrefix.trim();
  if (nameObj?.honorificSuffix?.trim()) record.suffix = nameObj.honorificSuffix.trim();
  if (nameObj?.phoneticGivenName?.trim()) record.phoneticFirstName = nameObj.phoneticGivenName.trim();
  if (nameObj?.phoneticMiddleName?.trim()) {
    record.phoneticMiddleName = nameObj.phoneticMiddleName.trim();
  }
  if (nameObj?.phoneticFamilyName?.trim()) {
    record.phoneticLastName = nameObj.phoneticFamilyName.trim();
  }
  if (nickObj?.value?.trim()) record.nickname = nickObj.value.trim();
  if (maidenEntry?.value?.trim()) record.maidenName = maidenEntry.value.trim();
  if (orgObj?.department?.trim()) record.department = orgObj.department.trim();
  if (orgObj?.phoneticName?.trim()) record.phoneticOrganization = orgObj.phoneticName.trim();
  if (isCompanyEntry?.value === "true") record.isCompany = true;

  const bday = formatGoogleDate(bdayObj?.date);
  if (bday) record.birthday = bday;

  const addresses: ContactPostalAddress[] = [];
  for (const a of person.addresses ?? []) {
    const addr: ContactPostalAddress = {};
    if (a.poBox?.trim()) addr.poBox = a.poBox.trim();
    if (a.extendedAddress?.trim()) addr.extended = a.extendedAddress.trim();
    if (a.streetAddress?.trim()) addr.street = a.streetAddress.trim();
    if (a.city?.trim()) addr.city = a.city.trim();
    if (a.region?.trim()) addr.region = a.region.trim();
    if (a.postalCode?.trim()) addr.postalCode = a.postalCode.trim();
    if (a.country?.trim()) addr.country = a.country.trim();
    const tl = mapTypedLabel(a.type, a.formattedType);
    if (tl.types) addr.types = tl.types;
    if (tl.label) addr.label = tl.label;
    if (Object.keys(addr).length > 0) addresses.push(addr);
  }
  if (addresses.length > 0) record.addresses = addresses;

  const urls: ContactTypedEntry[] = [];
  for (const u of person.urls ?? []) {
    const val = u.value?.trim();
    if (!val) continue;
    const entry: ContactTypedEntry = { value: val };
    const tl = mapTypedLabel(u.type, u.formattedType);
    if (tl.types) entry.types = tl.types;
    if (tl.label) entry.label = tl.label;
    urls.push(entry);
  }
  if (urls.length > 0) record.urls = urls;

  const relatedNames: ContactRelatedName[] = [];
  for (const r of person.relations ?? []) {
    const nm = r.person?.trim();
    if (!nm) continue;
    const entry: ContactRelatedName = { name: nm };
    const lbl = (r.formattedType ?? r.type)?.trim();
    if (lbl) entry.label = lbl;
    relatedNames.push(entry);
  }
  if (relatedNames.length > 0) record.relatedNames = relatedNames;

  const dates: ContactDateEntry[] = [];
  for (const ev of person.events ?? []) {
    const formatted = formatGoogleDate(ev.date);
    if (!formatted) continue;
    const entry: ContactDateEntry = { date: formatted };
    const lbl = (ev.formattedType ?? ev.type)?.trim();
    if (lbl) entry.label = lbl;
    dates.push(entry);
  }
  if (dates.length > 0) record.dates = dates;

  const socialProfiles: ContactSocialProfile[] = [];
  for (const u of userDefined) {
    if (u.key?.startsWith(SOCIAL_USER_DEFINED_PREFIX) && u.value?.trim()) {
      const service = u.key.slice(SOCIAL_USER_DEFINED_PREFIX.length);
      try {
        const parsed = JSON.parse(u.value) as { username?: string; url?: string };
        if (parsed.username) {
          socialProfiles.push({
            service,
            username: parsed.username,
            ...(parsed.url ? { url: parsed.url } : {}),
          });
          continue;
        }
      } catch {
        // Fallback plain username string
      }
      socialProfiles.push({ service, username: u.value.trim() });
    }
  }
  if (socialProfiles.length > 0) record.socialProfiles = socialProfiles;

  const instantMessages: ContactInstantMessage[] = [];
  for (const im of person.imClients ?? []) {
    const username = im.username?.trim();
    if (!username) continue;
    const entry: ContactInstantMessage = {
      service: (im.protocol ?? im.formattedProtocol ?? "im").trim(),
      username,
    };
    const lbl = (im.formattedType ?? im.type)?.trim();
    if (lbl) entry.label = lbl;
    instantMessages.push(entry);
  }
  if (instantMessages.length > 0) record.instantMessages = instantMessages;

  if (bioObj?.value?.trim()) record.notes = bioObj.value.trim();

  const hasNonDefaultPhoto = (person.photos ?? []).some((p) => !p.default && Boolean(p.url));
  if (hasNonDefaultPhoto) record.hasPhoto = true;

  if (groupNameByResource && person.memberships) {
    const groupNames: string[] = [];
    for (const m of person.memberships) {
      const grpRes = m.contactGroupMembership?.contactGroupResourceName;
      if (grpRes) {
        const name = groupNameByResource.get(grpRes);
        if (name && !groupNames.includes(name)) groupNames.push(name);
      }
    }
    groupNames.sort();
    if (groupNames.length > 0) record.groups = groupNames;
  }

  return record;
}

function hasKey<K extends keyof ContactPatch>(patch: ContactPatch, key: K): boolean {
  return Object.hasOwn(patch, key) && patch[key] !== undefined;
}

/**
 * Applies a 3-state `ContactPatch` onto a cloned Google `Person` and returns the
 * updated `Person` plus the list of modified Google `updatePersonFields`.
 */
export function applyPatchToPerson(
  base: people_v1.Schema$Person | null,
  patch: ContactPatch,
): { person: people_v1.Schema$Person; updateFields: string[] } {
  const person: people_v1.Schema$Person = base ? structuredClone(base) : {};
  const fields = new Set<string>();

  // 1. Names
  const nameKeys: Array<keyof ContactPatch> = [
    "fullName",
    "firstName",
    "lastName",
    "middleName",
    "prefix",
    "suffix",
    "phoneticFirstName",
    "phoneticMiddleName",
    "phoneticLastName",
  ];
  if (nameKeys.some((k) => hasKey(patch, k))) {
    const existing = person.names?.[0] ? { ...person.names[0] } : {};
    delete existing.metadata;
    delete existing.displayName;
    delete existing.displayNameLastFirst;
    delete existing.unstructuredName;
    if (hasKey(patch, "firstName")) existing.givenName = patch.firstName?.trim() || undefined;
    if (hasKey(patch, "lastName")) existing.familyName = patch.lastName?.trim() || undefined;
    if (hasKey(patch, "middleName")) existing.middleName = patch.middleName?.trim() || undefined;
    if (hasKey(patch, "prefix")) existing.honorificPrefix = patch.prefix?.trim() || undefined;
    if (hasKey(patch, "suffix")) existing.honorificSuffix = patch.suffix?.trim() || undefined;
    if (hasKey(patch, "phoneticFirstName")) {
      existing.phoneticGivenName = patch.phoneticFirstName?.trim() || undefined;
    }
    if (hasKey(patch, "phoneticMiddleName")) {
      existing.phoneticMiddleName = patch.phoneticMiddleName?.trim() || undefined;
    }
    if (hasKey(patch, "phoneticLastName")) {
      existing.phoneticFamilyName = patch.phoneticLastName?.trim() || undefined;
    }
    if (hasKey(patch, "fullName") && patch.fullName?.trim()) {
      existing.unstructuredName = patch.fullName.trim();
      if (!existing.givenName && !existing.familyName) {
        const parts = patch.fullName.trim().split(/\s+/);
        existing.givenName = parts[0];
        if (parts.length > 1) existing.familyName = parts.slice(1).join(" ");
      }
    }
    const hasAnyName = Object.values(existing).some((v) => typeof v === "string" && v.length > 0);
    person.names = hasAnyName ? [existing] : [];
    fields.add("names");
  }

  // 2. Nickname
  if (hasKey(patch, "nickname")) {
    const val = patch.nickname?.trim();
    person.nicknames = val ? [{ value: val }] : [];
    fields.add("nicknames");
  }

  // 3. Organization
  if (
    hasKey(patch, "organization") ||
    hasKey(patch, "department") ||
    hasKey(patch, "title") ||
    hasKey(patch, "phoneticOrganization")
  ) {
    const existing = person.organizations?.[0] ? { ...person.organizations[0] } : {};
    delete existing.metadata;
    if (hasKey(patch, "organization")) existing.name = patch.organization?.trim() || undefined;
    if (hasKey(patch, "department")) existing.department = patch.department?.trim() || undefined;
    if (hasKey(patch, "title")) existing.title = patch.title?.trim() || undefined;
    if (hasKey(patch, "phoneticOrganization")) {
      existing.phoneticName = patch.phoneticOrganization?.trim() || undefined;
    }
    const hasAnyOrg = Object.values(existing).some((v) => typeof v === "string" && v.length > 0);
    person.organizations = hasAnyOrg ? [existing] : [];
    fields.add("organizations");
  }

  // 4. Birthday
  if (hasKey(patch, "birthday")) {
    const val = patch.birthday?.trim();
    person.birthdays = val ? [{ date: parseContractDate(val) }] : [];
    fields.add("birthdays");
  }

  // 5. Emails
  if (hasKey(patch, "emails")) {
    person.emailAddresses = (patch.emails ?? [])
      .filter((e) => e.value.trim().length > 0)
      .map((e) => ({
        value: e.value.trim(),
        ...(entryToGoogleType(e) ? { type: entryToGoogleType(e) } : {}),
      }));
    fields.add("emailAddresses");
  }

  // 6. Phones
  if (hasKey(patch, "phones")) {
    person.phoneNumbers = (patch.phones ?? [])
      .filter((p) => p.value.trim().length > 0)
      .map((p) => ({
        value: p.value.trim(),
        ...(entryToGoogleType(p) ? { type: entryToGoogleType(p) } : {}),
      }));
    fields.add("phoneNumbers");
  }

  // 7. Addresses
  if (hasKey(patch, "addresses")) {
    person.addresses = (patch.addresses ?? []).map((a) => ({
      ...(a.poBox ? { poBox: a.poBox } : {}),
      ...(a.extended ? { extendedAddress: a.extended } : {}),
      ...(a.street ? { streetAddress: a.street } : {}),
      ...(a.city ? { city: a.city } : {}),
      ...(a.region ? { region: a.region } : {}),
      ...(a.postalCode ? { postalCode: a.postalCode } : {}),
      ...(a.country ? { country: a.country } : {}),
      ...(entryToGoogleType(a) ? { type: entryToGoogleType(a) } : {}),
    }));
    fields.add("addresses");
  }

  // 8. URLs
  if (hasKey(patch, "urls")) {
    person.urls = (patch.urls ?? [])
      .filter((u) => u.value.trim().length > 0)
      .map((u) => ({
        value: u.value.trim(),
        ...(entryToGoogleType(u) ? { type: entryToGoogleType(u) } : {}),
      }));
    fields.add("urls");
  }

  // 9. Related names
  if (hasKey(patch, "relatedNames")) {
    person.relations = (patch.relatedNames ?? [])
      .filter((r) => r.name.trim().length > 0)
      .map((r) => ({
        person: r.name.trim(),
        ...(r.label?.trim() ? { type: r.label.trim() } : {}),
      }));
    fields.add("relations");
  }

  // 10. Dates
  if (hasKey(patch, "dates")) {
    person.events = (patch.dates ?? []).map((d) => ({
      date: parseContractDate(d.date),
      ...(d.label?.trim() ? { type: d.label.trim() } : {}),
    }));
    fields.add("events");
  }

  // 11. Instant messages
  if (hasKey(patch, "instantMessages")) {
    person.imClients = (patch.instantMessages ?? [])
      .filter((im) => im.username.trim().length > 0)
      .map((im) => ({
        protocol: im.service.trim(),
        username: im.username.trim(),
        ...(im.label?.trim() ? { type: im.label.trim() } : {}),
      }));
    fields.add("imClients");
  }

  // 12. Notes -> biographies
  if (hasKey(patch, "notes")) {
    const val = patch.notes?.trim();
    person.biographies = val ? [{ value: val, contentType: "TEXT_PLAIN" }] : [];
    fields.add("biographies");
  }

  // 13. userDefined (maidenName, isCompany, socialProfiles)
  if (hasKey(patch, "maidenName") || hasKey(patch, "isCompany") || hasKey(patch, "socialProfiles")) {
    let ud = (person.userDefined ?? []).map((u) => ({ key: u.key ?? "", value: u.value ?? "" }));
    if (hasKey(patch, "maidenName")) {
      ud = ud.filter((u) => u.key !== MAIDEN_USER_DEFINED_KEY);
      if (patch.maidenName?.trim()) {
        ud.push({ key: MAIDEN_USER_DEFINED_KEY, value: patch.maidenName.trim() });
      }
    }
    if (hasKey(patch, "isCompany")) {
      ud = ud.filter((u) => u.key !== IS_COMPANY_USER_DEFINED_KEY);
      if (patch.isCompany === true) {
        ud.push({ key: IS_COMPANY_USER_DEFINED_KEY, value: "true" });
      }
    }
    if (hasKey(patch, "socialProfiles")) {
      ud = ud.filter((u) => !u.key.startsWith(SOCIAL_USER_DEFINED_PREFIX));
      for (const sp of patch.socialProfiles ?? []) {
        if (!sp.username.trim()) continue;
        const service = (sp.service ?? "other").trim();
        ud.push({
          key: `${SOCIAL_USER_DEFINED_PREFIX}${service}`,
          value: JSON.stringify({
            username: sp.username.trim(),
            ...(sp.url?.trim() ? { url: sp.url.trim() } : {}),
          }),
        });
      }
    }
    person.userDefined = ud;
    fields.add("userDefined");
  }

  return { person, updateFields: [...fields] };
}
