/**
 * A CLI access token record, keyed by API base URL origin by every
 * CredentialStore backend (src/credentials/store.mts). `expiresAt` is an ISO
 * 8601 timestamp; `scopes` and `workspaceId` mirror the fields the
 * `pollCliDeviceToken` response and its scope grant carry (workspaceId is
 * optional because the current CliDeviceTokenResponse schema in
 * docs/savia-openapi.yaml does not return one -- it is here so a later token
 * response that adds it has somewhere to land without a schema change).
 */
export interface StoredCredential {
  token: string;
  expiresAt: string;
  scopes: readonly string[];
  workspaceId?: string;
}

// Per ADR-0019 / components.schemas.CliDeviceTokenResponse.accessToken in
// docs/savia-openapi.yaml: `^svt_[A-Za-z0-9_-]{43}$`. Enforced identically
// here so a corrupt or hand-edited stored credential, or an invalid
// SAVIA_TOKEN override, is rejected before it is ever sent as a bearer
// credential.
const CLI_TOKEN_SOURCE = "svt_[A-Za-z0-9_-]{43}";
export const CLI_TOKEN_PATTERN = new RegExp(`^${CLI_TOKEN_SOURCE}$`);
export const CLI_TOKEN_IN_TEXT_PATTERN = new RegExp(CLI_TOKEN_SOURCE);

export function isValidCliToken(value: string): boolean {
  return CLI_TOKEN_PATTERN.test(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

// A conservative ISO 8601 timestamp: full date, `T`, full time, optional
// fractional seconds, and either `Z` or a numeric UTC offset. `Date.parse`
// alone is not enough to validate this field (it also accepts many
// non-ISO-8601 formats, and returns NaN -- a value that compares false to
// every "<=" check -- for anything it cannot parse at all, which is what let
// an unparseable expiresAt read as "not expired" before this fix).
const ISO_8601_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

export function isValidExpiresAt(value: string): boolean {
  return ISO_8601_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
}

/**
 * Validates a parsed JSON value against the StoredCredential shape. This is
 * the single place every CredentialStore backend (file, Linux keychain,
 * Windows keychain) validates a stored record, so the rules -- including
 * `expiresAt` being a genuine ISO 8601 timestamp -- can never drift between
 * them. `onInvalid` is called with a short, field-specific reason (e.g. "has
 * an invalid token") on the first mismatch; it must throw (its return type
 * is `never`) so a caller can shape that failure into its own error type
 * (src/credentials/file-store.mts names the file and account, a keychain
 * backend names the store and action) without this function knowing about
 * either.
 */
export function validateStoredCredential(value: unknown, onInvalid: (reason: string) => never): StoredCredential {
  if (typeof value !== "object" || value === null) return onInvalid("must be an object");
  const record = value as Record<string, unknown>;
  if (typeof record.token !== "string" || !isValidCliToken(record.token)) return onInvalid("has an invalid token");
  if (typeof record.expiresAt !== "string" || !isValidExpiresAt(record.expiresAt)) {
    return onInvalid("has an invalid expiresAt");
  }
  if (!isStringArray(record.scopes)) return onInvalid("has an invalid scopes list");
  if (record.workspaceId !== undefined && typeof record.workspaceId !== "string") {
    return onInvalid("has an invalid workspaceId");
  }
  const credential: StoredCredential = { token: record.token, expiresAt: record.expiresAt, scopes: record.scopes };
  if (record.workspaceId !== undefined) credential.workspaceId = record.workspaceId;
  return credential;
}

/**
 * Parses a raw JSON string (a keychain item's secret value) and validates it
 * against the StoredCredential shape, sharing the same field rules as every
 * other backend via validateStoredCredential. `onInvalid` is also used for a
 * JSON syntax error, with the fixed reason "invalid JSON".
 */
export function parseStoredCredentialRecord(raw: string, onInvalid: (reason: string) => never): StoredCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    onInvalid("invalid JSON");
  }
  return validateStoredCredential(parsed, onInvalid);
}
