import type { CommandResult } from "../command-result.mjs";
import { resolveCredentialStore } from "../credentials/resolve-store.mjs";
import { accountKeyFor } from "../credentials/store.mjs";
import type { StoredCredential } from "../credentials/token.mjs";
import { getConfigValue } from "../config/store.mjs";
import { resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { postJson } from "../http/client.mjs";
import {
  ApiProblemError,
  NetworkError,
  RateLimitedError,
  TimeoutError,
  UnexpectedResponseError,
} from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { DEFAULT_LOGIN_SCOPES, InvalidScopeError, assertCliScope } from "../scopes.mjs";

// Identifies this CLI to the device-authorization flow (CliDeviceAuthorizationRequest.clientId
// / CliDeviceTokenRequest.clientId in docs/savia-openapi.yaml). The backend only uses it to
// correlate a poll with its own authorize call and for rate limiting (src/cli-device/cli-device.service.ts);
// it carries no other meaning, so a single fixed literal is enough.
const CLIENT_ID = "savia-cli";

// RFC 8628 (the standard this "OAuth-style device authorization" flow follows) increments the
// poll interval by 5 seconds on a `slow_down` response.
const SLOW_DOWN_INCREMENT_MS = 5_000;
// The floor applied to SAVIA_AUTH_POLL_INTERVAL_MS only -- a test/advanced-only override
// (documented in README.md) that intentionally goes far below the real floor below so this
// slice's own tests stay fast. 1ms, matching the literal value: it exists only so an override of
// exactly 0 can never spin this loop truly hot, never as a stand-in for the real server-facing
// floor (that job belongs to SERVER_POLL_INTERVAL_FLOOR_MS).
const MIN_POLL_INTERVAL_MS = 1;
// The real floor under a server-given `interval` (seconds -> ms): RFC 8628 suggests 5s as a
// sensible default, so 1000ms is a conservative floor under it, not the default itself -- large
// enough that even a buggy or hostile server response (e.g. `interval: 0`, rejected outright by
// isDeviceAuthorization below) can never make this CLI hammer the API in a hot loop.
const SERVER_POLL_INTERVAL_FLOOR_MS = 1_000;
// Bounded exponential backoff cap applied when a poll hits a transient failure (NetworkError,
// TimeoutError, or a 5xx) rather than a device-poll outcome: the wait interval doubles each time,
// up to this cap, so a prolonged API outage during the device code's own lifetime degrades
// gracefully instead of retrying as fast as possible.
const MAX_POLL_BACKOFF_INTERVAL_MS = 30_000;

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

// Rejects zero, negative, NaN, and Infinity -- a device authorization's expiresIn/interval must be
// a genuine positive duration; a non-positive or non-finite value here is what let interval: 0
// (or a garbage response) through to resolveInitialPollIntervalMs as a hot-loop floor before this
// fix, instead of being refused as an unexpected response up front.
function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isDeviceAuthorization(value: unknown): value is DeviceAuthorization {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.deviceCode === "string" &&
    typeof record.userCode === "string" &&
    typeof record.verificationUri === "string" &&
    isPositiveFiniteNumber(record.expiresIn) &&
    isPositiveFiniteNumber(record.interval)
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
  if (override === undefined) return Math.max(serverIntervalSeconds * 1000, SERVER_POLL_INTERVAL_FLOOR_MS);
  const parsed = Number(override);
  if (!Number.isInteger(parsed) || parsed < 0) throw new InvalidPollIntervalOverrideError(override);
  return Math.max(parsed, MIN_POLL_INTERVAL_MS);
}

/** Doubles the current poll interval on a transient failure, capped at MAX_POLL_BACKOFF_INTERVAL_MS. */
function nextBackoffIntervalMs(intervalMs: number): number {
  return Math.min(intervalMs * 2, MAX_POLL_BACKOFF_INTERVAL_MS);
}

/** A transient failure worth retrying while polling: a transport failure, or a 5xx from the API. */
function isTransientPollFailure(error: unknown): boolean {
  return (
    error instanceof NetworkError ||
    error instanceof TimeoutError ||
    (error instanceof ApiProblemError && error.status >= 500)
  );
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
  return formatCliError(error) ?? "Error: internal failure.\n";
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
      const response = await postJson<unknown>(
        baseUrl,
        "/v1/cli/device/token",
        { clientId: CLIENT_ID, deviceCode: authorization.deviceCode },
        { signal: cancellation.signal },
      );
      if (!isDeviceTokenResponse(response)) throw new UnexpectedResponseError(200);
      return { kind: "success", response };
    } catch (error) {
      if (cancellation.cancelled()) return { kind: "cancelled" };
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
      // A transient failure (transport error or 5xx) never ends the login by itself: back off and
      // keep polling within the device code's own lifetime (the deadline check at the top of this
      // loop), per RFC 8628 client resilience. Any other 4xx (not pending/slow_down/429) still
      // falls through and fails fast below.
      if (isTransientPollFailure(error)) {
        intervalMs = nextBackoffIntervalMs(intervalMs);
        await sleep(intervalMs, cancellation.signal);
        continue;
      }
      throw error;
    }
  }
}

// Strips ASCII control characters (0x00-0x1F, 0x7F) from a server-provided string before it is
// ever written to the terminal, so a malicious or misbehaving API response cannot smuggle ANSI
// escape sequences, carriage returns that overwrite prior output, or other terminal-control bytes
// through the verification URL or user code.
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional strip of control characters
const CONTROL_CHARACTERS_PATTERN = /[\x00-\x1f\x7f]/g;

function sanitizeForTerminal(value: string): string {
  return value.replace(CONTROL_CHARACTERS_PATTERN, "");
}

function instructionsFor(authorization: DeviceAuthorization): string {
  const verificationUri = sanitizeForTerminal(authorization.verificationUri);
  const userCode = sanitizeForTerminal(authorization.userCode);
  const lines = [`To finish logging in, open: ${verificationUri}`, `And enter this code: ${userCode}`];
  if (authorization.verificationUriComplete !== undefined) {
    lines.push(`Or open directly: ${sanitizeForTerminal(authorization.verificationUriComplete)}`);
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

    // Resolved and validated before device authorization ever starts (not just before storing the
    // resulting token): an unusable store (bad SAVIA_CREDENTIAL_STORE, no keychain, an unwritable
    // credentials directory, ...) must fail before the user is asked to approve anything.
    const { store, fallbackWarning } = await resolveCredentialStore();
    await store.validate?.();

    const authorization = await postJson<unknown>(
      baseUrl,
      "/v1/cli/device/authorize",
      { clientId: CLIENT_ID, scopes },
      { signal: cancellation.signal },
    );
    if (!isDeviceAuthorization(authorization)) throw new UnexpectedResponseError(200);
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

    // Re-checked immediately before persisting anything: cancellation may have arrived while the
    // final, successful poll request was already in flight (and therefore not itself aborted by
    // it) -- the token it returned must still never be stored once the user has cancelled.
    if (cancellation.cancelled()) return { stdout: "", stderr: "\nCancelled. Nothing was stored.\n", exitCode: 130 };

    const { response } = outcome;
    const credential: StoredCredential = {
      token: response.accessToken,
      expiresAt: new Date(Date.now() + response.expiresIn * 1000).toISOString(),
      scopes: response.scope.length > 0 ? response.scope.split(" ") : [],
    };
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
    // A cancelled in-flight authorize request surfaces here as whatever transport error the abort
    // produced (never a dedicated "cancelled" outcome, since it never reaches pollForToken) --
    // cancellation always wins over that raw error so Ctrl+C is reported consistently regardless
    // of which request it interrupted.
    if (cancellation.cancelled()) return { stdout: "", stderr: "\nCancelled. Nothing was stored.\n", exitCode: 130 };
    return { stdout: "", stderr: formatError(error), exitCode: exitCodeForError(error) };
  } finally {
    cancellation.stopWatching();
  }
}
