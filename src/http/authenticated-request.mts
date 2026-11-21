import { getJsonWithAuth, patchJson, postJson, postMultipartJson, putJson, type RequestOptions } from "./client.mjs";
import { ApiProblemError, NotAuthenticatedError } from "./errors.mjs";

/**
 * D5's authenticated request groundwork for T6-T12's workspace-scoped
 * commands (accounts, transactions, budgets, ...): Authorization is already
 * handled by src/http/client.mts's getJsonWithAuth; this adds the
 * `--workspace` > config `workspace_id` precedence and the
 * `X-Workspace-Id` header (`components/parameters/WorkspaceIdHeader` in
 * docs/savia-openapi.yaml). `savia workspace list/use/show` (this slice)
 * never calls getJsonWorkspaceScoped -- listWorkspaces and getWorkspace are
 * not workspace-scoped operations -- so this module has no consumer yet,
 * same as the file/keychain credential backends had none until T4 wired
 * them up.
 */
export class NoActiveWorkspaceError extends Error {
  constructor() {
    super("no active workspace — run 'savia workspace use <id>'");
    this.name = "NoActiveWorkspaceError";
  }
}

/** `--workspace <uuid>` wins over config `workspace_id`; neither set is NoActiveWorkspaceError. */
export function resolveWorkspaceId(flagWorkspaceId: string | undefined, configWorkspaceId: string | undefined): string {
  const workspaceId = flagWorkspaceId ?? configWorkspaceId;
  if (workspaceId === undefined) throw new NoActiveWorkspaceError();
  return workspaceId;
}

/** One authenticated workspace JSON write, with no mutation retries. */
export async function postJsonWorkspaceScoped<T>(
  baseUrl: URL,
  path: string,
  token: string,
  workspaceId: string,
  idempotencyKey: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<T> {
  try {
    return await postJson<T>(baseUrl, path, body, {
      ...options,
      headers: {
        ...options.headers,
        authorization: `Bearer ${token}`,
        "x-workspace-id": workspaceId,
        "idempotency-key": idempotencyKey,
      },
    });
  } catch (error) {
    if (error instanceof ApiProblemError && error.status === 401) throw new NotAuthenticatedError();
    throw error;
  }
}

/** Keyed POST has authoritative auth/workspace/key headers and never sends If-Match. */
export async function postJsonKeyedWorkspaceScoped<T>(
  baseUrl: URL,
  path: string,
  token: string,
  workspaceId: string,
  idempotencyKey: string,
  body: unknown,
  options: RequestOptions = {},
): Promise<T> {
  const protectedHeaders = ["authorization", "x-workspace-id", "idempotency-key", "if-match"];
  const headers = Object.fromEntries(
    Object.entries(options.headers ?? {}).filter(([name]) => !protectedHeaders.includes(name.toLowerCase())),
  );
  try {
    return await postJson<T>(baseUrl, path, body, {
      ...options,
      headers: {
        ...headers,
        authorization: `Bearer ${token}`,
        "x-workspace-id": workspaceId,
        "idempotency-key": idempotencyKey,
      },
    });
  } catch (error) {
    if (error instanceof ApiProblemError && error.status === 401) throw new NotAuthenticatedError();
    throw error;
  }
}

/** One protected native multipart POST; caller casing cannot override write headers. */
export async function postMultipartKeyedWorkspaceScoped<T>(
  baseUrl: URL,
  path: string,
  token: string,
  workspaceId: string,
  idempotencyKey: string,
  body: FormData,
  options: RequestOptions = {},
): Promise<T> {
  const protectedHeaders = ["authorization", "x-workspace-id", "idempotency-key", "if-match"];
  const headers = Object.fromEntries(
    Object.entries(options.headers ?? {}).filter(([name]) => !protectedHeaders.includes(name.toLowerCase())),
  );
  try {
    return await postMultipartJson<T>(baseUrl, path, body, {
      ...options,
      headers: {
        ...headers,
        authorization: `Bearer ${token}`,
        "x-workspace-id": workspaceId,
        "idempotency-key": idempotencyKey,
      },
    });
  } catch (error) {
    if (error instanceof ApiProblemError && error.status === 401) throw new NotAuthenticatedError();
    throw error;
  }
}

/** Metadata PATCH has no replay key; If-Match is an optional raw precondition. */
export async function patchJsonWorkspaceScoped<T>(
  baseUrl: URL,
  path: string,
  token: string,
  workspaceId: string,
  body: unknown,
  ifMatch?: string,
  options: RequestOptions = {},
): Promise<T> {
  try {
    return await patchJson<T>(baseUrl, path, body, {
      ...options,
      headers: {
        ...options.headers,
        authorization: `Bearer ${token}`,
        "x-workspace-id": workspaceId,
        ...(ifMatch === undefined ? {} : { "if-match": ifMatch }),
      },
    });
  } catch (error) {
    if (error instanceof ApiProblemError && error.status === 401) throw new NotAuthenticatedError();
    throw error;
  }
}

/** Financial PATCH requires an explicit replay key; account metadata keeps its separate keyless API. */
export async function patchJsonKeyedWorkspaceScoped<T>(
  baseUrl: URL,
  path: string,
  token: string,
  workspaceId: string,
  idempotencyKey: string,
  body: unknown,
  ifMatch?: string,
  options: RequestOptions = {},
): Promise<T> {
  // Header names are case-insensitive. Remove every caller spelling of protected headers.
  const protectedHeaders = ["authorization", "x-workspace-id", "idempotency-key", "if-match"];
  const headers = Object.fromEntries(
    Object.entries(options.headers ?? {}).filter(([name]) => !protectedHeaders.includes(name.toLowerCase())),
  );
  try {
    return await patchJson<T>(baseUrl, path, body, {
      ...options,
      headers: {
        ...headers,
        authorization: `Bearer ${token}`,
        "x-workspace-id": workspaceId,
        "idempotency-key": idempotencyKey,
        ...(ifMatch === undefined ? {} : { "if-match": ifMatch }),
      },
    });
  } catch (error) {
    if (error instanceof ApiProblemError && error.status === 401) throw new NotAuthenticatedError();
    throw error;
  }
}

/** Financial PUT requires a positional replay key and authoritative protected headers. */
export async function putJsonKeyedWorkspaceScoped<T>(
  baseUrl: URL,
  path: string,
  token: string,
  workspaceId: string,
  idempotencyKey: string,
  body: unknown,
  ifMatch?: string,
  options: RequestOptions = {},
): Promise<T> {
  const protectedHeaders = ["authorization", "x-workspace-id", "idempotency-key", "if-match"];
  const headers = Object.fromEntries(
    Object.entries(options.headers ?? {}).filter(([name]) => !protectedHeaders.includes(name.toLowerCase())),
  );
  try {
    return await putJson<T>(baseUrl, path, body, {
      ...options,
      headers: {
        ...headers,
        authorization: `Bearer ${token}`,
        "x-workspace-id": workspaceId,
        "idempotency-key": idempotencyKey,
        ...(ifMatch === undefined ? {} : { "if-match": ifMatch }),
      },
    });
  } catch (error) {
    if (error instanceof ApiProblemError && error.status === 401) throw new NotAuthenticatedError();
    throw error;
  }
}

/** An authenticated GET that also sends `X-Workspace-Id: workspaceId`, for a workspace-scoped operation. */
export async function getJsonWorkspaceScoped<T>(
  baseUrl: URL,
  path: string,
  token: string,
  workspaceId: string,
  options: RequestOptions = {},
): Promise<T> {
  return getJsonWithAuth<T>(baseUrl, path, token, {
    ...options,
    headers: { ...options.headers, "x-workspace-id": workspaceId },
  });
}
