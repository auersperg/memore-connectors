import {
  CarddavContactsService,
  DEFAULT_ICLOUD_CONTACTS_BASE_URL,
  encodeAddressBookId,
  encodeContactId,
  extractResourceName,
  resolveBaseUrlFromConfig,
} from "../src/carddav.ts";
import { ProviderError } from "../src/error.ts";
import { digitsOnly, FoldedQuery } from "../src/fold.ts";
import {
  MAX_FOLD_OCTETS,
  parseContactPatch,
  VCard,
} from "../src/vcard.ts";
import {
  parseAddressBooks,
  parseBookSyncState,
  parseCardQuery,
  parseMemberHrefs,
  parseSingleHrefProp,
  parseSyncCollection,
} from "../src/xml.ts";

function assert(cond: unknown, msg?: string): asserts cond {
  if (!cond) throw new Error(msg ?? "assertion failed");
}

function assertEquals(actual: unknown, expected: unknown, msg?: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`${msg ?? "assertEquals failed"}\n  actual:   ${a}\n  expected: ${e}`);
  }
}

function assertThrowsCode(fn: () => unknown, code: string, msg?: string): void {
  try {
    fn();
  } catch (err) {
    if (err instanceof ProviderError && err.code === code) return;
    throw new Error(
      `${msg ?? "expected ProviderError"}: got ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  throw new Error(`${msg ?? "expected error"}: did not throw`);
}

function baseCard(): VCard {
  return VCard.parse(
    "BEGIN:VCARD\r\n" +
      "VERSION:3.0\r\n" +
      "UID:u-1\r\n" +
      "N:Schmidt;Anna;;Dr.;\r\n" +
      "FN:Annie\r\n" +
      "item1.EMAIL;TYPE=INTERNET:anna@example.invalid\r\n" +
      "item1.X-ABLabel:_$!<Work>!$_\r\n" +
      "item2.X-ABRELATEDNAMES:Old Friend\r\n" +
      "item2.X-ABLabel:_$!<Friend>!$_\r\n" +
      "TEL;TYPE=CELL:0664 1234567\r\n" +
      "PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ\r\n" +
      "END:VCARD\r\n",
  );
}

Deno.test("round_trip_apple_vcard_folding_grouping_escaping_and_unknown_props", () => {
  const raw =
    "BEGIN:VCARD\r\n" +
    "VERSION:3.0\r\n" +
    "PRODID:-//Apple Inc.//iCloud Web Address Book 2410B10//EN\r\n" +
    "UID:11111111-2222-3333-4444-555555555555\r\n" +
    "N:Müller\\;Sr.;Anna-Maria;Klara;Dr.;Jr.\r\n" +
    "FN:Dr. Anna-Maria Müller\\, Sr.\r\n" +
    "ORG:Acme\\; Research\\, GmbH;R&D\r\n" +
    "TITLE:Principal Architect\r\n" +
    "item1.EMAIL;type=INTERNET;type=pref:anna@example.invalid\r\n" +
    "item1.X-ABLabel:_$!<Other>!$_\r\n" +
    "item2.TEL;type=CELL;type=VOICE:+43 660 1234567\r\n" +
    "item2.X-ABLabel:Assistant\r\n" +
    "item3.ADR;type=HOME;type=pref:;;Ringstraße 1\\, Apt 4;Wien;Wien;1010;\r\n" +
    " Austria\r\n" +
    "item3.X-ABLabel:_$!<Home>!$_\r\n" +
    "NOTE:Line one\\nLine two with \\, comma and \\; semi\r\n" +
    "PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBw\r\n" +
    " cJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zND\r\n" +
    " L/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAA\r\n" +
    " AAAAD/2gAIAQEAAD8AVN//2Q==\r\n" +
    "X-ABUID:11111111-2222-3333-4444-555555555555:ABPerson\r\n" +
    "X-SOCIALPROFILE;type=linkedin:https://linkedin.invalid/in/anna\r\n" +
    "END:VCARD\r\n";

  const card = VCard.parse(raw);
  assert(!card.isGroup());
  const view = card.toContactView();
  assertEquals(view.uid, "11111111-2222-3333-4444-555555555555");
  assertEquals(view.fullName, "Dr. Anna-Maria Müller, Sr.");
  assertEquals(view.lastName, "Müller;Sr.");
  assertEquals(view.firstName, "Anna-Maria");
  assertEquals(view.middleName, "Klara");
  assertEquals(view.prefix, "Dr.");
  assertEquals(view.suffix, "Jr.");
  assertEquals(view.organization, "Acme; Research, GmbH");
  assertEquals(view.department, "R&D");
  assertEquals(view.emails.length, 1);
  assertEquals(view.emails[0].value, "anna@example.invalid");
  assertEquals(view.emails[0].label, "other");
  assert(view.emails[0].types?.includes("internet"));
  assertEquals(view.phones.length, 1);
  assertEquals(view.phones[0].value, "+43 660 1234567");
  assertEquals(view.phones[0].label, "Assistant");
  assertEquals(view.addresses.length, 1);
  assertEquals(view.addresses[0].street, "Ringstraße 1, Apt 4");
  assertEquals(view.addresses[0].country, "Austria");
  assertEquals(view.addresses[0].label, "home");
  assertEquals(view.notes, "Line one\nLine two with , comma and ; semi");
  assert(view.hasPhoto);

  card.applyPatch(
    {
      title: "Staff Architect",
      emails: [
        { value: "anna.new@example.invalid", types: ["work"], label: "Primary" },
        { value: "anna.home@example.invalid", types: ["home"] },
      ],
      normalizePhones: false,
    },
    false,
  );

  const serialized = card.serialize();
  const enc = new TextEncoder();
  for (const phys of serialized.split("\r\n").filter(Boolean)) {
    const octets = enc.encode(phys).length;
    assert(octets <= MAX_FOLD_OCTETS, `line too long (${octets}): ${phys}`);
  }
  assert(serialized.includes("PHOTO;ENCODING=b;TYPE=JPEG:"));
  assert(serialized.includes("X-ABUID:11111111-2222-3333-4444-555555555555:ABPerson"));
  assert(serialized.includes("X-SOCIALPROFILE;TYPE=linkedin:"));

  const v2 = VCard.parse(serialized).toContactView();
  assertEquals(v2.title, "Staff Architect");
  assertEquals(v2.emails.length, 2);
  assertEquals(v2.emails[0].value, "anna.new@example.invalid");
  assertEquals(v2.emails[0].label, "Primary");
  assertEquals(v2.phones.length, 1);
  assertEquals(v2.phones[0].label, "Assistant");
  assertEquals(v2.addresses.length, 1);
  assertEquals(v2.addresses[0].street, "Ringstraße 1, Apt 4");
  assert(v2.hasPhoto);
});

Deno.test("rejects_crlf_injection_across_fields", () => {
  const cases = [
    { fullName: "Alice\r\nEMAIL:evil@attacker.invalid", normalizePhones: false },
    { firstName: "Bob\nTITLE:Injected", normalizePhones: false },
    {
      fullName: "Carol",
      emails: [{ value: "c@example.invalid\r\nTEL:999" }],
      normalizePhones: false,
    },
    {
      fullName: "Dan",
      phones: [{ value: "+1 555 0100", types: ["HOME\r\nX-EVIL:1"] }],
      normalizePhones: false,
    },
    {
      fullName: "Eve",
      phones: [{ value: "+1 555 0101", label: "Boss\nNOTE:bad" }],
      normalizePhones: false,
    },
    { fullName: "Frank", notes: "Hello\r\nEND:VCARD", normalizePhones: false },
  ];
  for (const fields of cases) {
    assertThrowsCode(() => VCard.buildNew("uid-1", fields), "INVALID_INPUT");
  }
});

Deno.test("group_vcard_add_and_remove_members", () => {
  const raw =
    "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:grp-1\r\nFN:Family\r\nN:Family;;;;\r\n" +
    "X-ADDRESSBOOKSERVER-KIND:group\r\nX-ADDRESSBOOKSERVER-MEMBER:urn:uuid:c-1\r\nEND:VCARD\r\n";
  const card = VCard.parse(raw);
  assert(card.isGroup());
  const g = card.toGroupView()!;
  assertEquals(g.name, "Family");
  assertEquals(g.memberUids, ["c-1"]);

  assert(card.addGroupMember("c-2"));
  assert(!card.addGroupMember("c-2"));
  assertEquals(card.toGroupView()!.memberUids, ["c-1", "c-2"]);

  assert(card.removeGroupMember("c-1"));
  assert(!card.removeGroupMember("c-1"));
  assertEquals(VCard.parse(card.serialize()).toGroupView()!.memberUids, ["c-2"]);
});

Deno.test("full_name_recomputes_from_n_and_company_unless_explicit", () => {
  const card = baseCard();
  card.applyPatch({ title: "CTO", normalizePhones: false }, false);
  assertEquals(card.toContactView().fullName, "Annie");

  card.applyPatch({ middleName: "Maria", suffix: "PhD", normalizePhones: false }, false);
  assertEquals(card.toContactView().fullName, "Dr. Anna Maria Schmidt PhD");

  card.applyPatch({ isCompany: true, organization: "Vienna Labs", normalizePhones: false }, false);
  assert(card.toContactView().isCompany);
  assertEquals(card.toContactView().fullName, "Vienna Labs");
  assert(card.serialize().includes("X-ABSHOWAS:COMPANY"));

  card.applyPatch({ isCompany: false, normalizePhones: false }, false);
  assert(!card.toContactView().isCompany);
  assertEquals(card.toContactView().fullName, "Dr. Anna Maria Schmidt PhD");

  card.applyPatch({ fullName: "Dr. A.", firstName: "Ann", normalizePhones: false }, false);
  assertEquals(card.toContactView().fullName, "Dr. A.");

  const created = VCard.buildNew("u-2", {
    prefix: "Mag.",
    firstName: "Max",
    lastName: "Muster",
    normalizePhones: false,
  });
  assertEquals(created.toContactView().fullName, "Mag. Max Muster");
});

Deno.test("related_names_phone_labels_phonetics_and_photo_round_trip", () => {
  const card = baseCard();
  card.applyPatch(
    {
      relatedNames: [
        { name: "Eva Schmidt", label: "SPOUSE" },
        { name: "Leo", label: "Son" },
      ],
      phones: [
        { value: "+43 1 555", types: ["pref"], label: "Work Fax" },
        { value: "+43 660 1", types: [], label: "iphone" },
        { value: "+43 660 2", types: [], label: "Boat" },
      ],
      phoneticFirstName: "An-na",
      phoneticOrganization: "Vi-en-na",
      normalizePhones: false,
    },
    false,
  );
  const raw = card.serialize();
  assert(raw.includes("X-ABRELATEDNAMES:Eva Schmidt"));
  assert(raw.includes("X-ABLABEL:_$!<Spouse>!$_"));
  assert(raw.includes("X-ABLABEL:Son\r\n"));
  assert(!raw.includes("Old Friend") && !raw.includes("<Friend>"));
  assert(raw.includes("TEL;TYPE=WORK,FAX,PREF:+43 1 555"));
  assert(raw.includes("TEL;TYPE=IPHONE,CELL,VOICE:+43 660 1"));
  assert(raw.includes("X-ABLABEL:Boat"));
  assert(raw.includes("item1.EMAIL"));
  assert(raw.includes("X-PHONETIC-FIRST-NAME:An-na") && raw.includes("X-PHONETIC-ORG:Vi-en-na"));
  assert(raw.includes("PHOTO;ENCODING=b;TYPE=JPEG:"));

  const view = VCard.parse(raw).toContactView();
  assertEquals(view.relatedNames, [
    { name: "Eva Schmidt", label: "Spouse" },
    { name: "Leo", label: "Son" },
  ]);
  assertEquals(view.phones.map((p) => p.label), ["work fax", "iPhone", "Boat"]);
  assertEquals(view.phoneticFirstName, "An-na");
  assert(view.hasPhoto);

  const card2 = VCard.parse(raw);
  card2.applyPatch(
    { relatedNames: [], phoneticFirstName: null, photo: null, normalizePhones: false },
    false,
  );
  const v2 = card2.toContactView();
  assertEquals(v2.relatedNames, []);
  assertEquals(v2.phoneticFirstName, undefined);
  assert(!v2.hasPhoto);
  assert(!card2.serialize().includes("_$!<Spouse>!$_"));
});

Deno.test("phone_normalization_and_group_build_rename", () => {
  const card = baseCard();
  card.applyPatch(
    {
      phones: [
        { value: "0043664 1234567", types: ["cell"] },
        { value: "0664 7654321", types: [], label: "mobile" },
        { value: "12", types: [] },
      ],
      normalizePhones: false,
    },
    false,
  );
  const w1 = card.normalizePhoneNumbers(undefined);
  assertEquals(card.toContactView().phones[0].value, "+43 664 1234567");
  assertEquals(w1.map((w) => w.reason), ["needs_region", "needs_region"]);

  const w2 = card.normalizePhoneNumbers("at");
  const phones = card.toContactView().phones;
  assertEquals(phones[1].value, "+43 664 7654321");
  assertEquals(phones[1].label, "mobile");
  assertEquals(phones[2].value, "12");
  assertEquals(w2, [{ value: "12", reason: "invalid" }]);
  assertThrowsCode(() => card.normalizePhoneNumbers("XX"), "INVALID_INPUT");

  const group = VCard.buildGroup("g-1", " Family ");
  const raw = group.serialize();
  assert(raw.includes("X-ADDRESSBOOKSERVER-KIND:group"));
  assert(raw.includes("N:Family;;;;"));
  assert(raw.includes("FN:Family"));
  assertEquals(group.toGroupView()!.name, "Family");
  assert(group.renameGroup("Familie; Wien"));
  assert(!group.renameGroup("Familie; Wien"));
  assertEquals(VCard.parse(group.serialize()).toGroupView()!.name, "Familie; Wien");
  assertThrowsCode(() => VCard.buildGroup("g-2", "  "), "INVALID_INPUT");
  assertThrowsCode(() => group.renameGroup("Evil\r\nEND:VCARD"), "INVALID_INPUT");
  assertThrowsCode(() => baseCard().renameGroup("x"), "INVALID_INPUT");
});

Deno.test("dates_birthday_without_year_department_and_maiden_name", () => {
  const card = baseCard();
  card.applyPatch(
    {
      birthday: "--02-29",
      dates: [
        { date: "2010-06-15", label: "Anniversary" },
        { date: "--12-24", label: "Name day" },
      ],
      organization: "Vienna Labs",
      department: "R&D",
      maidenName: "Huber",
      normalizePhones: false,
    },
    false,
  );
  const raw = card.serialize();
  assert(raw.includes("BDAY;X-APPLE-OMIT-YEAR=1604:1604-02-29"));
  assert(raw.includes("X-ABDATE:2010-06-15") && raw.includes("X-ABLABEL:_$!<Anniversary>!$_"));
  assert(raw.includes("X-ABDATE;X-APPLE-OMIT-YEAR=1604:1604-12-24"));
  assert(raw.includes("ORG:Vienna Labs;R&D") && raw.includes("X-MAIDENNAME:Huber"));

  const view = VCard.parse(raw).toContactView();
  assertEquals(view.birthday, "--02-29");
  assertEquals(view.dates, [
    { date: "2010-06-15", label: "anniversary" },
    { date: "--12-24", label: "Name day" },
  ]);
  assertEquals(view.organization, "Vienna Labs");
  assertEquals(view.department, "R&D");
  assertEquals(view.maidenName, "Huber");

  card.applyPatch({ department: null, normalizePhones: false }, false);
  assert(card.serialize().includes("ORG:Vienna Labs\r\n"));

  for (const bad of ["2026-02-30", "02-29", "--13-01", "1990/01/01"]) {
    assertThrowsCode(
      () => baseCard().applyPatch({ birthday: bad, normalizePhones: false }, false),
      "INVALID_INPUT",
      bad,
    );
  }
});

Deno.test("email_url_address_labels_social_profiles_and_im_round_trip", () => {
  const card = baseCard();
  card.applyPatch(
    {
      emails: [
        { value: "a@home.invalid", label: "HOME" },
        { value: "a@icloud.invalid", label: "icloud" },
        { value: "a@x.invalid", label: "Club" },
      ],
      urls: [
        { value: "https://a.invalid", label: "HomePage" },
        { value: "https://w.invalid", label: "work" },
      ],
      addresses: [{ city: "Wien", label: "Work" }],
      socialProfiles: [
        { service: "Twitter", username: "anna" },
        { service: "mastodon", username: "@anna@social.invalid" },
      ],
      instantMessages: [{ service: "Skype", username: "anna.s", label: "work" }],
      normalizePhones: false,
    },
    false,
  );
  const raw = card.serialize().replace(/\r\n /g, "");
  assert(raw.includes("EMAIL;TYPE=HOME,INTERNET:a@home.invalid"));
  assert(raw.includes("X-ABLABEL:iCloud") && raw.includes("X-ABLABEL:Club"));
  assert(raw.includes("X-ABLABEL:_$!<HomePage>!$_") && raw.includes("URL;TYPE=WORK:https://w.invalid"));
  assert(raw.includes("ADR;TYPE=WORK:"));
  assert(raw.includes("X-SOCIALPROFILE;TYPE=twitter;X-USER=anna:https://twitter.com/anna"));
  assert(
    raw.includes(
      "X-SOCIALPROFILE;TYPE=mastodon;X-USER=@anna@social.invalid:x-apple:@anna@social.invalid",
    ),
  );
  assert(raw.includes("IMPP;X-SERVICE-TYPE=Skype;TYPE=WORK:skype:anna.s"));
  assert(raw.includes("PHOTO;ENCODING=b;TYPE=JPEG:"));

  const view = VCard.parse(raw).toContactView();
  assertEquals(view.emails.map((e) => e.label), ["home", "iCloud", "Club"]);
  assertEquals(view.urls.map((u) => u.label), ["homepage", "work"]);
  assertEquals(view.addresses[0].label, "work");
  assertEquals(view.socialProfiles[0], {
    service: "twitter",
    username: "anna",
    url: "https://twitter.com/anna",
  });
  assertEquals(view.socialProfiles[1].url, undefined);
  assertEquals(view.instantMessages, [{ service: "Skype", username: "anna.s", label: "work" }]);
});

Deno.test("decodes_legacy_quoted_printable_utf8_and_soft_line_breaks", () => {
  const raw =
    "BEGIN:VCARD\r\n" +
    "VERSION:2.1\r\n" +
    "UID:qp-1\r\n" +
    "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Dr. J=C3=BCrgen M=C3=BCller\r\n" +
    "N;CHARSET=UTF-8;QUOTED-PRINTABLE:M=C3=BCller;J=C3=BCrgen;;Dr.;\r\n" +
    "NOTE;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:B=C3=BCro in der=\r\n" +
    " Mariahilfer Stra=C3=9Fe 12\r\n" +
    "END:VCARD\r\n";
  const view = VCard.parse(raw).toContactView();
  assertEquals(view.fullName, "Dr. Jürgen Müller");
  assertEquals(view.lastName, "Müller");
  assertEquals(view.firstName, "Jürgen");
  assertEquals(view.notes, "Büro in der Mariahilfer Straße 12");
});

Deno.test("folded_query_german_diacritics_and_russian", () => {
  const q = FoldedQuery.parse("Mueller Anna")!;
  assert(q.matchesText("Anna Müller"));
  assert(q.matchesFields(["Anna", "Müller"]));
  assertEquals(q.matchTier("Müller Anna"), 0);
  assertEquals(q.matchTier("Müller Anna GmbH"), 1);
  assertEquals(q.matchTier("Anna Müller"), 2);

  const q2 = FoldedQuery.parse("Müller Strasse")!;
  assert(q2.matchesText("Mueller Straße 12, Wien"));

  const q3 = FoldedQuery.parse("Cafe elka")!;
  assert(q3.matchesText("Café Elka"));

  const ru = FoldedQuery.parse("елка йогурт")!;
  assert(ru.matchesText("Ёлка и йогурт"));
  assert(!ru.matchesText("Ёлка и иогурт"));
  assertEquals(digitsOnly("+43 (664) 123-4567"), "436641234567");
});

Deno.test("xml_parsers_and_url_allowlist", () => {
  const svc = new CarddavContactsService(new URL(DEFAULT_ICLOUD_CONTACTS_BASE_URL));
  const resolve = (b: URL, h: string) => svc.resolveHref(b, h);

  const homeXml = `<?xml version="1.0" encoding="UTF-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:response>
    <D:href>/1001/principal/</D:href>
    <D:propstat>
      <D:prop><C:addressbook-home-set><D:href>https://p42-contacts.icloud.com/1001/carddavhome/</D:href></C:addressbook-home-set></D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`;
  assertEquals(
    parseSingleHrefProp(homeXml, "addressbook-home-set"),
    "https://p42-contacts.icloud.com/1001/carddavhome/",
  );

  const booksXml = `<?xml version="1.0" encoding="UTF-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav" xmlns:CS="http://calendarserver.org/ns/">
  <D:response>
    <D:href>/1001/carddavhome/card/</D:href>
    <D:propstat>
      <D:prop>
        <D:resourcetype><D:collection/><C:addressbook/></D:resourcetype>
        <D:displayname>Contacts</D:displayname>
        <CS:getctag>ctag-card</CS:getctag>
        <D:current-user-privilege-set><D:privilege><D:read/></D:privilege><D:privilege><D:write/></D:privilege></D:current-user-privilege-set>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
  <D:response>
    <D:href>/1001/carddavhome/shared/</D:href>
    <D:propstat>
      <D:prop>
        <D:resourcetype><D:collection/><C:addressbook/></D:resourcetype>
        <D:displayname>Archive</D:displayname>
        <D:current-user-privilege-set><D:privilege><D:read/></D:privilege></D:current-user-privilege-set>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`;
  const home = new URL("https://p42-contacts.icloud.com/1001/carddavhome/");
  const books = parseAddressBooks(booksXml, home, resolve);
  assertEquals(books.length, 2);
  assertEquals(books[0].name, "Archive");
  assertEquals(books[0].readOnly, true);
  assertEquals(books[1].name, "Contacts");
  assertEquals(books[1].readOnly, false);

  const bookUrl = new URL("https://p42-contacts.icloud.com/1001/carddavhome/card/");
  const stateXml = `<?xml version="1.0" encoding="UTF-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:CS="http://calendarserver.org/ns/">
  <D:response>
    <D:href>/1001/carddavhome/card/</D:href>
    <D:propstat>
      <D:prop><CS:getctag>ctag-42</CS:getctag><D:sync-token>https://p42-contacts.icloud.com/sync/tok-42</D:sync-token></D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`;
  const st = parseBookSyncState(stateXml, bookUrl, resolve);
  assertEquals(st, { ctag: "ctag-42", syncToken: "https://p42-contacts.icloud.com/sync/tok-42" });

  const deltaXml = `<?xml version="1.0" encoding="UTF-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>/1001/carddavhome/card/changed.vcf</D:href>
    <D:propstat>
      <D:prop><D:getetag>"et-new"</D:getetag></D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
  <D:response>
    <D:href>/1001/carddavhome/card/gone.vcf</D:href>
    <D:status>HTTP/1.1 404 Not Found</D:status>
  </D:response>
  <D:sync-token>https://p42-contacts.icloud.com/sync/tok-43</D:sync-token>
</D:multistatus>`;
  const delta = parseSyncCollection(deltaXml, bookUrl, resolve);
  assertEquals(delta.changed, [
    { href: "https://p42-contacts.icloud.com/1001/carddavhome/card/changed.vcf", etag: '"et-new"' },
  ]);
  assertEquals(delta.deleted, ["https://p42-contacts.icloud.com/1001/carddavhome/card/gone.vcf"]);
  assertEquals(delta.nextSyncToken, "https://p42-contacts.icloud.com/sync/tok-43");

  const memberXml = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:response><D:href>/1001/carddavhome/card/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>
  <D:response><D:href>/1001/carddavhome/card/a.vcf</D:href><D:propstat><D:prop><D:resourcetype/><D:getetag>"e1"</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>
</D:multistatus>`;
  assertEquals(parseMemberHrefs(memberXml, bookUrl, resolve), [
    "https://p42-contacts.icloud.com/1001/carddavhome/card/a.vcf",
  ]);

  const queryXml = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
  <D:response>
    <D:href>/1001/carddavhome/card/a.vcf</D:href>
    <D:propstat>
      <D:prop><D:getetag>"e1"</D:getetag><C:address-data><![CDATA[BEGIN:VCARD\r\nVERSION:3.0\r\nUID:a\r\nFN:A & B\r\nEND:VCARD\r\n]]></C:address-data></D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`;
  const cards = parseCardQuery(queryXml, bookUrl, resolve);
  assertEquals(cards.length, 1);
  assertEquals(cards[0].etag, '"e1"');
  assert(cards[0].vcard.includes("FN:A & B"));

  // SSRF / host allowlist checks
  svc.validateTargetUrl(new URL("https://p42-contacts.icloud.com/1/carddavhome/card/"));
  svc.validateTargetUrl(new URL("https://p42-contacts.icloud.com:443/1/card/"));
  assertThrowsCode(
    () => svc.validateTargetUrl(new URL("https://p42-contacts.icloud.com:8443/1/card/")),
    "UNAVAILABLE",
  );
  assertThrowsCode(
    () => svc.validateTargetUrl(new URL("https://user@p42-contacts.icloud.com/1/card/")),
    "UNAVAILABLE",
  );
  assertThrowsCode(
    () => svc.validateTargetUrl(new URL("http://p42-contacts.icloud.com/1/card/")),
    "UNAVAILABLE",
  );
  assertThrowsCode(
    () => svc.validateTargetUrl(new URL("https://evil.example/card/")),
    "UNAVAILABLE",
  );

  // Generic config resolution + handle roundtrip
  const generic = resolveBaseUrlFromConfig({
    host: "dav.example.com",
    port: 443,
    basePath: "/remote.php/dav",
  });
  assertEquals(generic.baseUrl.toString(), "https://dav.example.com/remote.php/dav");

  const bookHref = "https://p42-contacts.icloud.com/1001/carddavhome/card/";
  const abId = encodeAddressBookId(bookHref);
  assertEquals(svc.decodeAddressBookId(abId, home.toString()), bookHref);
  const cId = encodeContactId(bookHref, "a.vcf");
  assertEquals(svc.decodeContactId(cId, home.toString()), {
    cardUrl: `${bookHref}a.vcf`,
    bookHref,
  });
  assertEquals(extractResourceName(`${bookHref}a.vcf`, bookHref), "a.vcf");
});

Deno.test("parseContactPatch_inline_photo_and_validation", async () => {
  const fields = await parseContactPatch({
    firstName: "  ",
    photo: {
      op: "set",
      payload: { kind: "inline", dataBase64: btoa("hello"), mimeType: "image/jpeg" },
    },
  });
  assertEquals(fields.firstName, null);
  assertEquals(new TextDecoder().decode(fields.photo!), "hello");

  let threw = false;
  try {
    await parseContactPatch({ fullName: "   " });
  } catch (err) {
    threw = err instanceof ProviderError && err.code === "INVALID_INPUT";
  }
  assert(threw, "empty fullName must fail with INVALID_INPUT");
});
