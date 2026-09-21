import { getJsonWithAuth, type RequestOptions } from "./client.mjs";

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
