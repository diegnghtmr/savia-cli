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
export const CLI_TOKEN_PATTERN = /^svt_[A-Za-z0-9_-]{43}$/;

export function isValidCliToken(value: string): boolean {
  return CLI_TOKEN_PATTERN.test(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * Validates a parsed JSON value against the StoredCredential shape, without
 * throwing -- used by a keychain backend (src/credentials/linux-keychain-store.mts)
 * whose corrupt-record case is rare and does not warrant the field-by-field
 * error detail src/credentials/file-store.mts gives for a hand-editable file.
 */
export function parseStoredCredential(value: unknown): StoredCredential | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.token !== "string" || !isValidCliToken(record.token)) return undefined;
  if (typeof record.expiresAt !== "string" || record.expiresAt.length === 0) return undefined;
  if (!isStringArray(record.scopes)) return undefined;
  if (record.workspaceId !== undefined && typeof record.workspaceId !== "string") return undefined;
  const credential: StoredCredential = { token: record.token, expiresAt: record.expiresAt, scopes: record.scopes };
  if (record.workspaceId !== undefined) credential.workspaceId = record.workspaceId;
  return credential;
}
