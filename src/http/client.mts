import { getVersion } from "../version.mjs";
import {
  ApiProblemError,
  NetworkError,
  NotAuthenticatedError,
  TimeoutError,
  UnexpectedResponseError,
  parseProblemDetails,
} from "./errors.mjs";

const DEFAULT_TIMEOUT_MS = 30_000;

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

/**
 * Performs a GET request against `path` (resolved against `baseUrl`) and
 * parses the JSON response. Never sends anything but Accept and User-Agent
 * headers in this slice (no Authorization header exists yet), and never
 * builds an error message out of request headers, so there is nothing to
 * leak as credentials land in later slices.
 */
export async function getJson<T>(baseUrl: URL, path: string, options: RequestOptions = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const url = new URL(path, baseUrl);

  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        accept: "application/json",
        "user-agent": `savia-cli/${getVersion()}`,
        ...options.headers,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (isTimeoutError(error)) throw new TimeoutError(timeoutMs);
    throw new NetworkError(describeTransportFailure(error));
  }

  const contentType = response.headers.get("content-type") ?? "";

  if (!response.ok) {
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
