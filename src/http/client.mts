import { getVersion } from "../version.mjs";
import {
  ApiProblemError,
  NetworkError,
  NotAuthenticatedError,
  RateLimitedError,
  TimeoutError,
  UnexpectedResponseError,
  parseProblemDetails,
} from "./errors.mjs";
import { readServerEvents } from "./server-events.mjs";

const DEFAULT_TIMEOUT_MS = 30_000;
// Used only when a 429 response omits Retry-After (the contract always sends
// it, but a caller must never crash reading a header a future or third-party
// deployment forgets).
const DEFAULT_RETRY_AFTER_SECONDS = 1;

export interface RequestOptions {
  /**
   * Request timeout in milliseconds (default 30s). Not yet exposed as a CLI
   * flag -- that lands with the output/flags layer (T5) -- but already
   * configurable per call, and overridable end to end today via the
   * SAVIA_API_TIMEOUT_MS environment variable read by each command.
   */
  timeoutMs?: number;
  /**
   * Extra request headers, merged over accept/user-agent. Used by
   * getJsonWithAuth to add Authorization without every caller of getJson
   * needing to know about it.
   */
  headers?: Record<string, string>;
  /**
   * A caller-supplied cancellation signal, combined (via AbortSignal.any)
   * with this request's own timeout signal so either one aborts the
   * underlying fetch. Used by `savia auth login` (T4) so Ctrl+C during an
   * in-flight authorize or token POST aborts that request immediately
   * instead of the process silently waiting out the full request timeout
   * before it notices the cancellation.
   */
  signal?: AbortSignal;
}

function isTimeoutError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "TimeoutError";
}

function describeTransportFailure(error: unknown): string {
  if (error instanceof Error) {
    if (error.cause instanceof Error) return error.cause.message;
    return error.message;
  }
  return "unknown network failure";
}

async function readBodyPreview(response: Response): Promise<unknown> {
  try {
    return await response.text().then((text) => (text.length > 0 ? JSON.parse(text) : undefined));
  } catch {
    return undefined;
  }
}

function parseRetryAfterMs(response: Response): number {
  const raw = response.headers.get("retry-after");
  const seconds = raw === null ? Number.NaN : Number(raw);
  const safeSeconds = Number.isFinite(seconds) && seconds >= 0 ? seconds : DEFAULT_RETRY_AFTER_SECONDS;
  return safeSeconds * 1000;
}

/**
 * Combines the per-request timeout signal with an optional caller-supplied
 * cancellation signal, so whichever fires first aborts the fetch. Kept
 * separate so a plain timeout (no caller signal) never pays for
 * AbortSignal.any's extra listener bookkeeping.
 */
function requestSignal(timeoutMs: number, callerSignal: AbortSignal | undefined): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return callerSignal === undefined ? timeoutSignal : AbortSignal.any([callerSignal, timeoutSignal]);
}

/**
 * Sends the request and returns the raw Response, mapping only
 * transport-level failures (never a response body). Shared by getJson and
 * postJson so both a device-authorization POST (T4) and every existing GET
 * apply the identical timeout/network-error handling and headers.
 */
async function sendRequest(
  baseUrl: URL,
  path: string,
  method: "GET" | "POST" | "PATCH" | "PUT",
  options: RequestOptions & { body?: unknown },
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const url = new URL(path, baseUrl);
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": `savia-cli/${getVersion()}`,
    ...options.headers,
  };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  try {
    return await fetch(url, { method, headers, body, signal: requestSignal(timeoutMs, options.signal) });
  } catch (error) {
    if (isTimeoutError(error)) throw new TimeoutError(timeoutMs);
    throw new NetworkError(describeTransportFailure(error));
  }
}

/**
 * Parses a JSON response body, or throws the right error for every failure
 * shape a Savia API response can take: a 429 (RateLimitedError, checked
 * ahead of everything else so a caller never has to also inspect
 * problem+json to notice it is being rate-limited), any other non-2xx
 * problem+json body, and a 2xx body that is missing or not JSON.
 */
async function parseJsonResponse<T>(response: Response): Promise<T> {
  const contentType = response.headers.get("content-type") ?? "";

  if (!response.ok) {
    if (response.status === 429) throw new RateLimitedError(parseRetryAfterMs(response));
    if (contentType.includes("application/problem+json")) {
      const problem = parseProblemDetails(response.status, await readBodyPreview(response));
      if (problem) throw problem;
    }
    throw new UnexpectedResponseError(response.status);
  }

  if (!contentType.includes("application/json")) {
    throw new UnexpectedResponseError(response.status);
  }

  const body = await readBodyPreview(response);
  if (body === undefined) throw new UnexpectedResponseError(response.status);
  return body as T;
}

/**
 * Performs a GET request against `path` (resolved against `baseUrl`) and
 * parses the JSON response. Never sends anything but Accept and User-Agent
 * headers in this slice (no Authorization header exists yet), and never
 * builds an error message out of request headers, so there is nothing to
 * leak as credentials land in later slices.
 */
export async function getJson<T>(baseUrl: URL, path: string, options: RequestOptions = {}): Promise<T> {
  const response = await sendRequest(baseUrl, path, "GET", options);
  return parseJsonResponse<T>(response);
}

/**
 * Performs one POST with a JSON body and parses the JSON response,
 * identically to getJson otherwise. Device authorization supplies no bearer
 * header; the workspace write wrapper supplies authentication and idempotency
 * headers through options. This function never retries a mutation.
 */
export async function postJson<T>(baseUrl: URL, path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
  const response = await sendRequest(baseUrl, path, "POST", { ...options, body });
  return parseJsonResponse<T>(response);
}

/** Native multipart only: runtime boundary, one attempt, and no redirect following. */
export async function postMultipartJson<T>(
  baseUrl: URL,
  path: string,
  body: FormData,
  options: RequestOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const headers = {
    accept: "application/json",
    "user-agent": `savia-cli/${getVersion()}`,
    ...Object.fromEntries(
      Object.entries(options.headers ?? {}).filter(([name]) => name.toLowerCase() !== "content-type"),
    ),
  };
  let response: Response;
  try {
    response = await fetch(new URL(path, baseUrl), {
      method: "POST",
      headers,
      body,
      redirect: "error",
      signal: requestSignal(timeoutMs, options.signal),
    });
  } catch (error) {
    if (isTimeoutError(error)) throw new TimeoutError(timeoutMs);
    // Transport internals may contain request data; keep multipart failures fixed.
    throw new NetworkError("multipart upload failed.");
  }
  return parseJsonResponse<T>(response);
}

/** One JSON metadata PATCH; use the same timeout/problem mapping, never retry. */
export async function patchJson<T>(
  baseUrl: URL,
  path: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<T> {
  const response = await sendRequest(baseUrl, path, "PATCH", { ...options, body });
  return parseJsonResponse<T>(response);
}

/** One JSON PUT; mirror PATCH response/timeout policy and never retry a mutation. */
export async function putJson<T>(baseUrl: URL, path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
  const response = await sendRequest(baseUrl, path, "PUT", { ...options, body });
  return parseJsonResponse<T>(response);
}

/**
 * Performs an authenticated GET, identical to getJson except it sends
 * `Authorization: Bearer <token>` and maps a 401 problem+json response to
 * NotAuthenticatedError -- a fixed, token-free message every authenticated
 * command (starting with `savia auth status`, T3) can rely on instead of
 * re-deriving "not logged in" from a raw ApiProblemError itself.
 */
export async function getJsonWithAuth<T>(
  baseUrl: URL,
  path: string,
  token: string,
  options: RequestOptions = {},
): Promise<T> {
  try {
    return await getJson<T>(baseUrl, path, {
      ...options,
      headers: { ...options.headers, authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiProblemError && error.status === 401) throw new NotAuthenticatedError();
    throw error;
  }
}

interface KeyedRequest {
  baseUrl: URL;
  path: string;
  token: string;
  idempotencyKey: string;
  timeoutMs?: number;
  workspaceId?: string;
}

/** Keyed agent/MCP writes send to the configured API once; never follow a redirect. */
async function sendKeyedRequest(
  request: KeyedRequest,
  method: "POST" | "DELETE",
  accept: string,
  expectedStatus: number,
  body?: unknown,
): Promise<Response> {
  const { baseUrl, path, token, idempotencyKey, timeoutMs = DEFAULT_TIMEOUT_MS, workspaceId } = request;
  const headers = {
    accept,
    "user-agent": `savia-cli/${getVersion()}`,
    authorization: `Bearer ${token}`,
    "idempotency-key": idempotencyKey,
    ...(workspaceId === undefined ? {} : { "x-workspace-id": workspaceId }),
    ...(body === undefined ? {} : { "content-type": "application/json" }),
  };
  let response: Response;
  try {
    response = await fetch(new URL(path, baseUrl), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      signal: requestSignal(timeoutMs, undefined),
    });
  } catch (error) {
    if (isTimeoutError(error)) throw new TimeoutError(timeoutMs);
    throw new NetworkError("request failed.");
  }
  if (!response.ok) {
    try {
      await parseJsonResponse(response);
    } catch (error) {
      if (error instanceof ApiProblemError && error.status === 401) throw new NotAuthenticatedError();
      throw error;
    }
  }
  if (response.status !== expectedStatus) {
    await response.body?.cancel().catch(() => {});
    throw new UnexpectedResponseError(response.status);
  }
  return response;
}

export async function postCreatedJson<T>(request: KeyedRequest & { workspaceId: string }, body: unknown): Promise<T> {
  return parseJsonResponse<T>(await sendKeyedRequest(request, "POST", "application/json", 201, body));
}

export async function* postEventStream(request: KeyedRequest & { workspaceId: string }, body: unknown) {
  const response = await sendKeyedRequest(request, "POST", "text/event-stream", 200, body);
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "text/event-stream" || response.body === null) {
    await response.body?.cancel().catch(() => {});
    throw new UnexpectedResponseError(response.status);
  }
  try {
    yield* readServerEvents(response.body);
  } catch (error) {
    if (isTimeoutError(error)) throw new TimeoutError(request.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    throw new NetworkError("could not read the agent event stream.");
  }
}

export async function deleteKeyedNoContent(request: Omit<KeyedRequest, "workspaceId">): Promise<void> {
  await sendKeyedRequest(request, "DELETE", "application/json", 204);
}
