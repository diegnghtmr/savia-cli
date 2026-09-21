export interface FieldViolation {
  field: string;
  code: string;
  message: string;
}

export interface ApiProblemInit {
  status: number;
  code: string;
  title: string;
  detail?: string;
  traceId: string;
  errors?: readonly FieldViolation[];
  /** The CLI scope a 403 is missing, when the problem body names one (D5: "print the required scope if the problem body names it"). */
  requiredScope?: string;
}

/** A parsed `application/problem+json` error, per components.schemas.ProblemDetails. */
export class ApiProblemError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail?: string;
  readonly traceId: string;
  readonly errors: readonly FieldViolation[];
  readonly requiredScope?: string;

  constructor(init: ApiProblemInit) {
    const summary = `${init.title} (${init.code})`;
    super(init.detail ? `${summary}: ${init.detail}` : summary);
    this.name = "ApiProblemError";
    this.status = init.status;
    this.code = init.code;
    this.title = init.title;
    this.detail = init.detail;
    this.traceId = init.traceId;
    this.errors = init.errors ?? [];
    this.requiredScope = init.requiredScope;
  }
}

/**
 * A transport-level failure: the request never produced a response (DNS
 * failure, connection refused, connection reset, and similar). Its message
 * is built only from the underlying transport error, never from anything we
 * sent -- request headers (including a future Authorization header) are
 * never interpolated into an error message anywhere in this module.
 */
export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkError";
  }
}

/** The request was aborted because it exceeded its timeout. */
export class TimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`timed out after ${timeoutMs}ms`);
    this.name = "TimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/**
 * The API rejected the request's bearer token (a problem+json 401). Its
 * message is a fixed, static string -- it never includes the token, the
 * request path, or the API's own problem detail, so nothing sent as a
 * credential can ever leak through it.
 */
export class NotAuthenticatedError extends Error {
  constructor() {
    super("not logged in or token expired — run 'savia auth login'.");
    this.name = "NotAuthenticatedError";
  }
}

/**
 * The API is rate-limiting this client (a 429 response, `TooManyRequests`
 * in docs/savia-openapi.yaml). `retryAfterMs` is derived from the
 * `Retry-After` header (seconds, per `components/headers/RetryAfter`);
 * checked ahead of any problem+json parsing so a 429 is never mistaken for
 * a generic ApiProblemError, since callers that retry (like the CLI device
 * token poll, T4) need this dedicated shape to read the wait time from.
 */
export class RateLimitedError extends Error {
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super(`rate limited; retry after ${retryAfterMs}ms`);
    this.name = "RateLimitedError";
    this.retryAfterMs = retryAfterMs;
  }
}

/** The response was neither a success JSON body nor a problem+json error body. */
export class UnexpectedResponseError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`unexpected response (status ${status})`);
    this.name = "UnexpectedResponseError";
    this.status = status;
  }
}

function hasStringField(value: Record<string, unknown>, field: string): boolean {
  return typeof value[field] === "string";
}

function isFieldViolation(value: unknown): value is FieldViolation {
  return (
    typeof value === "object" &&
    value !== null &&
    hasStringField(value as Record<string, unknown>, "field") &&
    hasStringField(value as Record<string, unknown>, "code") &&
    hasStringField(value as Record<string, unknown>, "message")
  );
}

/**
 * Validates a parsed JSON body against the required ProblemDetails fields
 * (title, status, code, traceId) before trusting it as an ApiProblemError.
 * Returns undefined for anything that does not match, so the caller can fall
 * back to UnexpectedResponseError instead of throwing on malformed data.
 */
export function parseProblemDetails(status: number, body: unknown): ApiProblemError | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  if (!hasStringField(record, "title") || !hasStringField(record, "code") || !hasStringField(record, "traceId")) {
    return undefined;
  }
  const errors = Array.isArray(record.errors) ? record.errors.filter(isFieldViolation) : [];
  return new ApiProblemError({
    status,
    code: record.code as string,
    title: record.title as string,
    detail: typeof record.detail === "string" ? record.detail : undefined,
    traceId: record.traceId as string,
    errors,
    requiredScope: readRequiredScope(record),
  });
}

/**
 * `ProblemDetails.additionalProperties: true` (docs/savia-openapi.yaml)
 * leaves room for a backend to name the missing CLI scope on a 403 without
 * a contract change. Neither exact field name is standardized yet, so both
 * a single `requiredScope` string and a `requiredScopes` array (joined) are
 * read; absent either, the 403 message simply omits the scope (D5: "print
 * the required scope if the problem body names it").
 */
function readRequiredScope(record: Record<string, unknown>): string | undefined {
  if (typeof record.requiredScope === "string") return record.requiredScope;
  if (Array.isArray(record.requiredScopes) && record.requiredScopes.every((item) => typeof item === "string")) {
    const scopes = record.requiredScopes as string[];
    return scopes.length > 0 ? scopes.join(", ") : undefined;
  }
  return undefined;
}
