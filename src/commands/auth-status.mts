import type { CommandResult } from "../command-result.mjs";
import { getConfigValue } from "../config/store.mjs";
import { InvalidTokenError } from "../credentials/errors.mjs";
import { resolveCredentialStore } from "../credentials/resolve-store.mjs";
import { accountKeyFor } from "../credentials/store.mjs";
import { isValidCliToken, type StoredCredential } from "../credentials/token.mjs";
import { resolveBaseUrl } from "../http/base-url.mjs";
import { getJsonWithAuth } from "../http/client.mjs";
import { NotAuthenticatedError } from "../http/errors.mjs";
import { formatCliError } from "../http/format-error.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";

interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  locale: string;
  timezone: string;
  defaultCurrency: string;
  privacyModeEnabled?: boolean;
}

/**
 * Validates a parsed /v1/me body against components.schemas.UserProfile in
 * docs/savia-openapi.yaml (id, email, displayName, locale, timezone,
 * defaultCurrency required; privacyModeEnabled optional). None of these
 * fields is sensitive beyond what this command exists to show (proof the
 * token belongs to a real, identifiable account), so every one of them is
 * printed as returned; nothing is stripped.
 */
function isUserProfile(value: unknown): value is UserProfile {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.email === "string" &&
    typeof record.displayName === "string" &&
    typeof record.locale === "string" &&
    typeof record.timezone === "string" &&
    typeof record.defaultCurrency === "string"
  );
}

function formatError(error: unknown): string {
  return formatCliError(error) ?? "Error: internal failure.\n";
}

function notAuthenticated(): CommandResult {
  return { stdout: "", stderr: `Error: ${new NotAuthenticatedError().message}\n`, exitCode: 3 };
}

function expired(): CommandResult {
  return { stdout: "", stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n", exitCode: 3 };
}

interface ResolvedToken {
  token: string;
  storeName: string;
  credential?: StoredCredential;
}

/**
 * Resolves the token to use, per D4's precedence: SAVIA_TOKEN (never
 * persisted, always wins) beats a stored credential for the current API
 * base URL. Returns undefined when neither is present. An invalid
 * SAVIA_TOKEN throws InvalidTokenError directly (item 13) instead of a
 * string sentinel the caller had to remember to check for.
 */
async function resolveToken(baseUrl: URL): Promise<ResolvedToken | undefined> {
  const envToken = process.env.SAVIA_TOKEN;
  if (envToken !== undefined) {
    if (!isValidCliToken(envToken)) throw new InvalidTokenError("SAVIA_TOKEN");
    return { token: envToken, storeName: "env (SAVIA_TOKEN)" };
  }

  const { store } = await resolveCredentialStore();
  const credential = await store.get(accountKeyFor(baseUrl));
  if (credential === undefined) return undefined;
  return { token: credential.token, storeName: store.name, credential };
}

/**
 * Shows whether the CLI is authenticated (D4/D5 groundwork): resolves the
 * token (SAVIA_TOKEN or the credential store), rejects a locally expired
 * stored token without a network call, then calls `GET /v1/me` to confirm
 * the token still works against the API and prints the confirmed profile.
 * Every "not authenticated" outcome (nothing stored, locally expired, or a
 * live 401) exits 3, so a script can distinguish it from any other failure.
 */
export async function runAuthStatus(): Promise<CommandResult> {
  try {
    const timeoutMs = resolveTimeoutMs(process.env);
    const configuredBaseUrl = await getConfigValue("api_url");
    const baseUrl = resolveBaseUrl({ env: process.env, configuredBaseUrl });

    const resolved = await resolveToken(baseUrl);
    if (resolved === undefined) return notAuthenticated();

    const { token, storeName, credential } = resolved;
    if (credential !== undefined && Date.parse(credential.expiresAt) <= Date.now()) return expired();

    const profile = await getJsonWithAuth<unknown>(baseUrl, "/v1/me", token, { timeoutMs });
    if (!isUserProfile(profile)) throw new Error("the Savia API returned an unexpected /v1/me response");

    const lines = ["status: authenticated", `store: ${storeName}`, `api_url: ${baseUrl.origin}`];
    if (credential !== undefined) {
      lines.push(`expires_at: ${credential.expiresAt}`, `scopes: ${credential.scopes.join(" ")}`);
      if (credential.workspaceId !== undefined) lines.push(`workspace_id: ${credential.workspaceId}`);
    }
    lines.push(
      `user_id: ${profile.id}`,
      `email: ${profile.email}`,
      `display_name: ${profile.displayName}`,
      `locale: ${profile.locale}`,
      `timezone: ${profile.timezone}`,
      `default_currency: ${profile.defaultCurrency}`,
    );
    if (profile.privacyModeEnabled !== undefined) lines.push(`privacy_mode_enabled: ${profile.privacyModeEnabled}`);

    return { stdout: `${lines.join("\n")}\n`, stderr: "", exitCode: 0 };
  } catch (error) {
    if (error instanceof NotAuthenticatedError) return notAuthenticated();
    return { stdout: "", stderr: formatError(error), exitCode: 1 };
  }
}
