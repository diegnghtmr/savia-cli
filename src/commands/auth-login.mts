import type { CommandResult } from "../command-result.mjs";
import {
  CredentialDirectoryError,
  CredentialReadError,
  InvalidCredentialStoreOverrideError,
  KeychainUnavailableError,
} from "../credentials/errors.mjs";
import { resolveCredentialStore } from "../credentials/resolve-store.mjs";
import { accountKeyFor } from "../credentials/store.mjs";
import type { StoredCredential } from "../credentials/token.mjs";
import { ConfigDirectoryError, ConfigReadError, getConfigValue } from "../config/store.mjs";
import { InvalidBaseUrlError, resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { postJson } from "../http/client.mjs";
import { ApiProblemError, RateLimitedError } from "../http/errors.mjs";
import { formatHttpError } from "../http/format-error.mjs";
import { InvalidTimeoutError } from "../http/timeout.mjs";
import { DEFAULT_LOGIN_SCOPES, InvalidScopeError, assertCliScope } from "../scopes.mjs";

// Identifies this CLI to the device-authorization flow (CliDeviceAuthorizationRequest.clientId
// / CliDeviceTokenRequest.clientId in docs/savia-openapi.yaml). The backend only uses it to
// correlate a poll with its own authorize call and for rate limiting (src/cli-device/cli-device.service.ts);
// it carries no other meaning, so a single fixed literal is enough.
const CLIENT_ID = "savia-cli";

// RFC 8628 (the standard this "OAuth-style device authorization" flow follows) increments the
// poll interval by 5 seconds on a `slow_down` response.
const SLOW_DOWN_INCREMENT_MS = 5_000;
// A floor under both the server-given interval and SAVIA_AUTH_POLL_INTERVAL_MS, so neither a
// buggy server response nor a careless test override can spin this loop hot against the API.
const MIN_POLL_INTERVAL_MS = 1;

/**
 * The increment applied on a `slow_down` response: RFC 8628's fixed 5
 * seconds by default, or the same SAVIA_AUTH_POLL_INTERVAL_MS test/advanced
 * override used for the base interval when one is set -- otherwise a test
 * exercising `slow_down` would still have to wait out a real 5-second bump
 * even though it already opted into a fast, tiny poll interval.
 */
function resolveSlowDownIncrementMs(env: NodeJS.ProcessEnv): number {
  const override = env.SAVIA_AUTH_POLL_INTERVAL_MS;
  if (override === undefined) return SLOW_DOWN_INCREMENT_MS;
  const parsed = Number(override);
  return Number.isInteger(parsed) && parsed >= 0 ? Math.max(parsed, MIN_POLL_INTERVAL_MS) : SLOW_DOWN_INCREMENT_MS;
}

interface DeviceAuthorization {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresIn: number;
  interval: number;
}

function isDeviceAuthorization(value: unknown): value is DeviceAuthorization {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.deviceCode === "string" &&
    typeof record.userCode === "string" &&
    typeof record.verificationUri === "string" &&
    typeof record.expiresIn === "number" &&
    typeof record.interval === "number"
  );
}

interface DeviceTokenResponse {
  accessToken: string;
  tokenType: "Bearer";
  expiresIn: number;
  scope: string;
}

function isDeviceTokenResponse(value: unknown): value is DeviceTokenResponse {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.accessToken === "string" &&
    record.tokenType === "Bearer" &&
    typeof record.expiresIn === "number" &&
    typeof record.scope === "string"
  );
}

class InvalidPollIntervalOverrideError extends Error {
  constructor(value: string) {
    super(`SAVIA_AUTH_POLL_INTERVAL_MS must be a non-negative integer, got: ${JSON.stringify(value)}`);
    this.name = "InvalidPollIntervalOverrideError";
  }
}

/**
 * Resolves the wait between polls. Honors the server-given `interval`
 * (seconds) by default, per RFC 8628 client behavior; SAVIA_AUTH_POLL_INTERVAL_MS
 * is a test/advanced override documented in README.md that replaces it outright
 * (e.g. to keep this slice's own tests fast without violating the contract's
 * `interval: minimum 1` by asking the fake API for less than that).
 */
function resolveInitialPollIntervalMs(serverIntervalSeconds: number, env: NodeJS.ProcessEnv): number {
  const override = env.SAVIA_AUTH_POLL_INTERVAL_MS;
  if (override === undefined) return Math.max(serverIntervalSeconds * 1000, MIN_POLL_INTERVAL_MS);
  const parsed = Number(override);
  if (!Number.isInteger(parsed) || parsed < 0) throw new InvalidPollIntervalOverrideError(override);
  return Math.max(parsed, MIN_POLL_INTERVAL_MS);
}

function parseArgs(args: string[]): { scopes: string[] } | { error: string } {
  const scopes: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--scope") {
      const value = args[i + 1];
      if (value === undefined) return { error: "--scope requires a value" };
      scopes.push(value);
      i++;
      continue;
    }
    return { error: `unknown argument: ${args[i]}` };
  }
  return { scopes };
}

function formatError(error: unknown): string {
  if (error instanceof InvalidScopeError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidPollIntervalOverrideError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidBaseUrlError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidTimeoutError) return `Error: ${error.message}\n`;
  if (error instanceof ConfigReadError) return `Error: ${error.message}\n`;
  if (error instanceof ConfigDirectoryError) return `Error: ${error.message}\n`;
  if (error instanceof CredentialReadError) return `Error: ${error.message}\n`;
  if (error instanceof CredentialDirectoryError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidCredentialStoreOverrideError) return `Error: ${error.message}\n`;
  if (error instanceof KeychainUnavailableError) return `Error: ${error.message}\n`;
  if (error instanceof RateLimitedError) {
    return `Error: the Savia API is rate limiting this client; retry after ${Math.ceil(error.retryAfterMs / 1000)}s.\n`;
  }
  if (error instanceof ApiProblemError) return `Error: ${error.message}\n`;
  return formatHttpError(error) ?? "Error: internal failure.\n";
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Watches for Ctrl+C (SIGINT) for the lifetime of the poll loop below.
 * `cancelled` flips once and stays flipped; `signal` lets an in-progress
 * sleep between polls return immediately instead of waiting out its interval.
 */
function watchForCancellation(): { cancelled: () => boolean; signal: AbortSignal; stopWatching: () => void } {
  const controller = new AbortController();
  let cancelled = false;
  const onSigint = () => {
    cancelled = true;
    controller.abort();
  };
  process.once("SIGINT", onSigint);
  return {
    cancelled: () => cancelled,
    signal: controller.signal,
    stopWatching: () => process.removeListener("SIGINT", onSigint),
  };
}

type PollOutcome =
  | { kind: "success"; response: DeviceTokenResponse }
  | { kind: "denied" }
  | { kind: "expired" }
  | { kind: "cancelled" };

/**
 * Polls `/v1/cli/device/token` until success, a terminal outcome, the
 * device code's own expiry, or cancellation. The current reference backend
 * (savia-backend's cli-device.controller.ts) always answers every
 * pending/denied/expired case with the exact same flat 400
 * (`code: "bad-request"`) -- by the same "one fixed, indistinguishable
 * outcome" design it documents for the approve endpoint -- so this loop
 * also recognizes the RFC 8628 standard codes (`authorization_pending`,
 * `slow_down`, `access_denied`, `expired_token`) a future or
 * standard-compliant backend might send, and otherwise falls back to
 * "still pending, keep polling" for any other code. The local device-code
 * expiry (`expiresIn`) is therefore the only stop condition this CLI can
 * always rely on.
 */
async function pollForToken(
  baseUrl: URL,
  authorization: DeviceAuthorization,
  env: NodeJS.ProcessEnv,
  cancellation: ReturnType<typeof watchForCancellation>,
): Promise<PollOutcome> {
  const deadline = Date.now() + authorization.expiresIn * 1000;
  let intervalMs = resolveInitialPollIntervalMs(authorization.interval, env);

  while (true) {
    if (cancellation.cancelled()) return { kind: "cancelled" };
    if (Date.now() >= deadline) return { kind: "expired" };

    try {
      const response = await postJson<unknown>(baseUrl, "/v1/cli/device/token", {
        clientId: CLIENT_ID,
        deviceCode: authorization.deviceCode,
      });
      if (!isDeviceTokenResponse(response))
        throw new Error("the Savia API returned an unexpected device token response");
      return { kind: "success", response };
    } catch (error) {
      if (error instanceof RateLimitedError) {
        intervalMs = Math.max(intervalMs, error.retryAfterMs);
        await sleep(intervalMs, cancellation.signal);
        continue;
      }
      if (error instanceof ApiProblemError && error.status === 400) {
        if (error.code === "access_denied") return { kind: "denied" };
        if (error.code === "expired_token") return { kind: "expired" };
        if (error.code === "slow_down") intervalMs += resolveSlowDownIncrementMs(env);
        // "authorization_pending" and every other/unknown code (including
        // today's real backend's flat "bad-request"): still pending.
        await sleep(intervalMs, cancellation.signal);
        continue;
      }
      throw error;
    }
  }
}

function instructionsFor(authorization: DeviceAuthorization): string {
  const lines = [
    `To finish logging in, open: ${authorization.verificationUri}`,
    `And enter this code: ${authorization.userCode}`,
  ];
  if (authorization.verificationUriComplete !== undefined) {
    lines.push(`Or open directly: ${authorization.verificationUriComplete}`);
  }
  lines.push("Waiting for approval... (press Ctrl+C to cancel)");
  return `${lines.join("\n")}\n`;
}

/**
 * `savia auth login`: OAuth-style device authorization (ADR-0019). Starts a
 * device authorization, shows the user code and verification URL (never
 * the device code or the eventual token), polls for the result, and stores
 * the issued token via the D4 credential store, keyed by the current API
 * base URL. `--no-browser` is this command's only behavior -- it never
 * opens a browser itself, so there is no flag to accept or reject for it.
 */
export async function runAuthLogin(args: string[]): Promise<CommandResult> {
  const parsed = parseArgs(args);
  if ("error" in parsed) return { stdout: "", stderr: `Error: ${parsed.error}\n`, exitCode: 1 };

  const cancellation = watchForCancellation();
  try {
    for (const scope of parsed.scopes) assertCliScope(scope);
    const scopes = parsed.scopes.length > 0 ? parsed.scopes : [...DEFAULT_LOGIN_SCOPES];

    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const authorization = await postJson<unknown>(baseUrl, "/v1/cli/device/authorize", { clientId: CLIENT_ID, scopes });
    if (!isDeviceAuthorization(authorization)) {
      throw new Error("the Savia API returned an unexpected device authorization response");
    }
    process.stderr.write(instructionsFor(authorization));

    const outcome = await pollForToken(baseUrl, authorization, process.env, cancellation);
    if (outcome.kind === "cancelled")
      return { stdout: "", stderr: "\nCancelled. Nothing was stored.\n", exitCode: 130 };
    if (outcome.kind === "denied")
      return { stdout: "", stderr: "Error: the device authorization was denied.\n", exitCode: 4 };
    if (outcome.kind === "expired") {
      return {
        stdout: "",
        stderr: "Error: the device authorization expired before it was approved -- run 'savia auth login' again.\n",
        exitCode: 5,
      };
    }

    const { response } = outcome;
    const credential: StoredCredential = {
      token: response.accessToken,
      expiresAt: new Date(Date.now() + response.expiresIn * 1000).toISOString(),
      scopes: response.scope.length > 0 ? response.scope.split(" ") : [],
    };
    const { store, fallbackWarning } = await resolveCredentialStore();
    await store.set(accountKeyFor(baseUrl), credential);

    const lines = [
      "status: logged in",
      `store: ${store.name}`,
      `api_url: ${baseUrl.origin}`,
      `expires_at: ${credential.expiresAt}`,
      `scopes: ${credential.scopes.length > 0 ? credential.scopes.join(" ") : "(none)"}`,
    ];
    const stderr = fallbackWarning ? `Warning: ${fallbackWarning}; the token is stored unencrypted.\n` : "";
    return { stdout: `${lines.join("\n")}\n`, stderr, exitCode: 0 };
  } catch (error) {
    return { stdout: "", stderr: formatError(error), exitCode: 1 };
  } finally {
    cancellation.stopWatching();
  }
}
