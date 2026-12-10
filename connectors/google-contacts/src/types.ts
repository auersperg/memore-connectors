/** Local contract and harness types matching `providers/sdk/contracts.ts` (`contacts@1`). */

export type NativeId = string;
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | Array<JsonValue>
  | { [key: string]: JsonValue };

export type ProviderErrorCode =
  | "INVALID_INPUT"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "UNSUPPORTED"
  | "PAYLOAD_TOO_LARGE"
  | "NOT_CONFIGURED"
  | "MISSING_SECRET"
  | "SOURCE_UNAVAILABLE"
  | "UNAVAILABLE"
  | "INTERNAL";

export interface ProviderError {
  code: ProviderErrorCode;
  message: string;
  retryable?: boolean | null;
  retryAfterMs?: number | null;
}

export type RawContactFormat = "vcard3" | "vcard4" | "json";
export type ContactSearchFields = "compact" | "all";
export type PhoneWarningReason = "needs_region" | "invalid";

export interface RawContactSnapshot {
  format: RawContactFormat;
  data: string;
}

export interface ContactsCapabilities {
  supportsWrite: boolean;
  supportsGroups: boolean;
  supportsPhotos: boolean;
  supportsBatchUpdate: boolean;
  supportsRestore: boolean;
  supportsEtag: boolean;
  supportsPhoneNormalization: boolean;
  rawSnapshotFormat?: RawContactFormat | null;
}

export type BinaryPayloadRef =
  | {
    kind: "stream";
    streamId: number;
    mimeType: string;
    filename?: string | null;
    sizeBytes?: number | null;
    sha256?: string | null;
  }
  | {
    kind: "inline";
    dataBase64: string;
    mimeType: string;
    filename?: string | null;
    sizeBytes?: number | null;
  };

export type ContactPhotoPatch =
  | { op: "set"; payload: BinaryPayloadRef }
  | { op: "remove" };

export interface ContactTypedEntry {
  value: string;
  types?: string[];
  label?: string | null;
}

export interface ContactPostalAddress {
  poBox?: string;
  extended?: string;
  street?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  country?: string;
  types?: string[];
  label?: string | null;
}

export interface ContactRelatedName {
  name: string;
  label?: string | null;
}

export interface ContactDateEntry {
  date: string;
  label?: string | null;
}

export interface ContactSocialProfile {
  service?: string;
  username: string;
  url?: string | null;
}

export interface ContactInstantMessage {
  service: string;
  username: string;
  label?: string | null;
}

export interface ContactPhoneWarning {
  value: string;
  reason: PhoneWarningReason;
}

export interface AddressBookInfo {
  id: NativeId;
  name: string;
  readOnly: boolean;
  cardCount?: number | null;
}

export interface ContactRecord {
  id: NativeId;
  addressBookId: NativeId;
  uid: string;
  fullName: string;
  etag?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  middleName?: string | null;
  prefix?: string | null;
  suffix?: string | null;
  nickname?: string | null;
  maidenName?: string | null;
  organization?: string | null;
  department?: string | null;
  title?: string | null;
  birthday?: string | null;
  emails?: ContactTypedEntry[];
  phones?: ContactTypedEntry[];
  addresses?: ContactPostalAddress[];
  urls?: ContactTypedEntry[];
  relatedNames?: ContactRelatedName[];
  dates?: ContactDateEntry[];
  socialProfiles?: ContactSocialProfile[];
  instantMessages?: ContactInstantMessage[];
  phoneticFirstName?: string | null;
  phoneticMiddleName?: string | null;
  phoneticLastName?: string | null;
  phoneticOrganization?: string | null;
  notes?: string | null;
  isCompany?: boolean | null;
  hasPhoto?: boolean | null;
  groups?: string[];
  rankTier?: number | null;
}

export interface ContactPatch {
  fullName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  middleName?: string | null;
  prefix?: string | null;
  suffix?: string | null;
  nickname?: string | null;
  maidenName?: string | null;
  organization?: string | null;
  department?: string | null;
  title?: string | null;
  isCompany?: boolean | null;
  phoneticFirstName?: string | null;
  phoneticMiddleName?: string | null;
  phoneticLastName?: string | null;
  phoneticOrganization?: string | null;
  birthday?: string | null;
  notes?: string | null;
  emails?: ContactTypedEntry[] | null;
  phones?: ContactTypedEntry[] | null;
  urls?: ContactTypedEntry[] | null;
  addresses?: ContactPostalAddress[] | null;
  relatedNames?: ContactRelatedName[] | null;
  dates?: ContactDateEntry[] | null;
  socialProfiles?: ContactSocialProfile[] | null;
  instantMessages?: ContactInstantMessage[] | null;
  photo?: ContactPhotoPatch | null;
  normalizePhones?: boolean | null;
  phoneRegion?: string | null;
}

export type ContactsBooksRequest = Record<string, never>;
export interface ContactsBooksResponse {
  books: AddressBookInfo[];
}

export interface ContactsSearchRequest {
  query?: string | null;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  org?: string | null;
  fields?: ContactSearchFields | null;
  limit?: number | null;
  addressBookId?: NativeId | null;
}

export interface ContactsSearchResponse {
  contacts: ContactRecord[];
  truncated?: boolean | null;
}

export interface ContactsGetRequest {
  contactId: NativeId;
  includeRaw?: boolean | null;
}

export interface ContactsGetResponse {
  contact: ContactRecord;
  raw?: RawContactSnapshot | null;
}

export interface ContactsCreateRequest {
  addressBookId?: NativeId | null;
  patch: ContactPatch;
}

export interface ContactsCreateResponse {
  created: boolean;
  id: NativeId;
  addressBookId: NativeId;
  uid: string;
  fullName: string;
  etag?: string | null;
  phoneWarnings?: ContactPhoneWarning[];
}

export interface ContactsUpdateRequest {
  contactId: NativeId;
  etag?: string | null;
  patch: ContactPatch;
}

export interface ContactsUpdateResponse {
  updated: boolean;
  id: NativeId;
  uid: string;
  fullName: string;
  etag?: string | null;
  phoneWarnings?: ContactPhoneWarning[];
  rawBefore?: RawContactSnapshot | null;
}

export interface ContactsBatchUpdateItem {
  contactId: NativeId;
  etag?: string | null;
  patch: ContactPatch;
}

export interface ContactsBatchUpdateRequest {
  dryRun?: boolean | null;
  normalizePhones?: boolean | null;
  phoneRegion?: string | null;
  updates: ContactsBatchUpdateItem[];
}

export interface ContactFieldDiff {
  before: JsonValue;
  after: JsonValue;
}

export interface ContactsBatchUpdateItemResult {
  contactId: NativeId;
  ok: boolean;
  fullName?: string | null;
  changes?: { [key: string]: ContactFieldDiff } | null;
  etag?: string | null;
  phoneWarnings?: ContactPhoneWarning[];
  rawBefore?: RawContactSnapshot | null;
  error?: ProviderError | null;
}

export interface ContactsBatchUpdateResponse {
  dryRun: boolean;
  results: ContactsBatchUpdateItemResult[];
  okCount: number;
  errorCount: number;
}

export interface ContactsDeleteRequest {
  contactId: NativeId;
  etag?: string | null;
}

export interface ContactsDeleteResponse {
  deleted: boolean;
  id: NativeId;
  rawBefore?: RawContactSnapshot | null;
}

export interface ContactGroup {
  id: NativeId;
  addressBookId: NativeId;
  uid: string;
  name: string;
  memberCount: number;
  memberUids: string[];
  etag?: string | null;
}

export interface ContactGroupMember {
  id: NativeId;
  uid: string;
  fullName: string;
}

export interface ContactsGroupsListRequest {
  addressBookId?: NativeId | null;
}

export interface ContactsGroupsListResponse {
  groups: ContactGroup[];
}

export interface ContactsGroupMembersRequest {
  groupId: NativeId;
}

export interface ContactsGroupMembersResponse {
  groupId: NativeId;
  name: string;
  memberCount: number;
  members: ContactGroupMember[];
  unresolvedUids?: string[];
  truncated?: boolean | null;
}

export interface ContactsGroupCreateRequest {
  groupName: string;
  addressBookId?: NativeId | null;
}

export interface ContactsGroupCreateResponse {
  created: boolean;
  groupId: NativeId;
  addressBookId: NativeId;
  uid: string;
  name: string;
  etag?: string | null;
}

export interface ContactsGroupRenameRequest {
  groupId: NativeId;
  groupName: string;
  etag?: string | null;
}

export interface ContactsGroupRenameResponse {
  updated: boolean;
  changed: boolean;
  groupId: NativeId;
  name?: string | null;
  etag?: string | null;
  rawBefore?: RawContactSnapshot | null;
}

export interface ContactsGroupDeleteRequest {
  groupId: NativeId;
  etag?: string | null;
}

export interface ContactsGroupDeleteResponse {
  deleted: boolean;
  groupId: NativeId;
  name: string;
  memberCount: number;
  rawBefore?: RawContactSnapshot | null;
}

export interface ContactsGroupMembershipRequest {
  groupId: NativeId;
  contactIds: NativeId[];
  etag?: string | null;
}

export interface ContactsGroupMembershipResponse {
  updated: boolean;
  changed: boolean;
  changedCount: number;
  groupId: NativeId;
  name: string;
  memberCount: number;
  memberUid?: string | null;
  memberUids?: string[];
  etag?: string | null;
  rawBefore?: RawContactSnapshot | null;
}

export interface ContactsRestoreRequest {
  contactId: NativeId;
  snapshot: RawContactSnapshot;
}

export interface ContactsRestoreResponse {
  restored: boolean;
  recreated: boolean;
  id: NativeId;
  uid?: string | null;
  fullName: string;
  etag?: string | null;
  rawBefore?: RawContactSnapshot | null;
}

export interface SecretAccessor {
  readonly mode: "sealed" | "process";
  get(key: string): string | undefined;
  require(key: string): string;
  keys(): string[];
}

export interface CallContext {
  signal: AbortSignal;
  access: "read" | "write";
  secretMode: "sealed" | "process";
  secrets: SecretAccessor;
  readBinaryIn?: () => Promise<Uint8Array>;
}
