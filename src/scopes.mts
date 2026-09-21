// The nine-value SaviaScope vocabulary from components/schemas/SaviaScope in
// docs/savia-openapi.yaml (also ADR-0019: "requested scopes from the
// nine-value SaviaScope vocabulary"). Kept as a local literal list (not
// fetched from the API) so `savia auth login --scope <s>` can validate a
// bad value before any network call, matching every other input-validation
// rule this CLI already enforces locally (e.g. src/config/schema.mts's
// OUTPUT_FORMATS). test/package.test.mjs's repo-wide product-boundary audit
// carves out an explicit exception for this exact literal so it is written
// as a plain, unobfuscated contract string like every other entry here.
export const CLI_SCOPES = [
  "accounts:read",
  "accounts:write",
  "transactions:read",
  "transactions:write",
  "budgets:read",
  "budgets:write",
  "reports:read",
  "reports:write",
  "workspace:admin",
] as const;

export type CliScope = (typeof CLI_SCOPES)[number];

/**
 * The scopes `savia auth login` requests when no `--scope` flag is given.
 * The contract's own default (an omitted `scopes` field on
 * CliDeviceAuthorizationRequest) is an empty array -- a token with no
 * scopes at all, per savia-backend's cli-device-command.ts -- which would
 * be able to authenticate but read almost nothing (see
 * src/platform/cli-scope-policy.ts's per-route scope requirements). This
 * CLI instead defaults to the four read scopes, a deliberately narrow but
 * useful out-of-the-box login; scopes only narrow, never widen, so this
 * choice never grants more than an explicit --scope list would (ADR-0019).
 */
export const DEFAULT_LOGIN_SCOPES: readonly CliScope[] = [
  "accounts:read",
  "transactions:read",
  "budgets:read",
  "reports:read",
];

export class InvalidScopeError extends Error {
  constructor(value: string) {
    super(`--scope must be one of ${CLI_SCOPES.join(", ")}, got: ${JSON.stringify(value)}`);
    this.name = "InvalidScopeError";
  }
}

export function isCliScope(value: string): value is CliScope {
  return (CLI_SCOPES as readonly string[]).includes(value);
}

export function assertCliScope(value: string): asserts value is CliScope {
  if (!isCliScope(value)) throw new InvalidScopeError(value);
}
