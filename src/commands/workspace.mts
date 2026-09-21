import type { CommandResult } from "../command-result.mjs";
import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
import { InvalidOutputFlagError, parseProductArgs } from "../cli/product-args.mjs";
import { type OutputFormat } from "../config/schema.mjs";
import { getConfigValue, setConfigValue } from "../config/store.mjs";
import { isCredentialExpired, resolveApiToken } from "../credentials/resolve-token.mjs";
import { NoActiveWorkspaceError } from "../http/authenticated-request.mjs";
import { resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { getJsonWithAuth } from "../http/client.mjs";
import { NotAuthenticatedError } from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { collectPages } from "../http/pagination.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";
import { type Column, renderCsv, renderJson, renderTable } from "../output/render.mjs";

// `workspace` is now in scope (T5, Part B): docs/savia-openapi.yaml's
// listWorkspaces/getWorkspace back `savia workspace list/use/show` here.
// test/package.test.mjs's product-boundary audit is relaxed for this exact
// word accordingly; every other still-out-of-scope surface stays forbidden.

interface Workspace {
  id: string;
  name: string;
  kind: "personal" | "family" | "shared";
  baseCurrency: string;
  role: "owner" | "administrator" | "editor" | "viewer";
  createdAt: string;
  version: number;
}

/** Validates a parsed Workspace body against components.schemas.Workspace in docs/savia-openapi.yaml. */
function isWorkspace(value: unknown): value is Workspace {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.name === "string" &&
    typeof record.kind === "string" &&
    typeof record.baseCurrency === "string" &&
    typeof record.role === "string" &&
    typeof record.createdAt === "string" &&
    typeof record.version === "number"
  );
}

interface WorkspacePage {
  items: Workspace[];
  pageInfo: { nextCursor: string | null; hasNextPage: boolean };
}

function isWorkspacePage(value: unknown): value is WorkspacePage {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.items) || !record.items.every(isWorkspace)) return false;
  if (typeof record.pageInfo !== "object" || record.pageInfo === null) return false;
  const pageInfo = record.pageInfo as Record<string, unknown>;
  return (
    (typeof pageInfo.nextCursor === "string" || pageInfo.nextCursor === null) &&
    typeof pageInfo.hasNextPage === "boolean"
  );
}

function formatError(error: unknown): string {
  return formatCliError(error) ?? "Error: internal failure.\n";
}

function invocationError(message: string): CommandResult {
  return { stdout: "", stderr: `Error: ${message}\n`, exitCode: 2 };
}

function notAuthenticated(): CommandResult {
  return { stdout: "", stderr: `Error: ${new NotAuthenticatedError().message}\n`, exitCode: 3 };
}

function expired(): CommandResult {
  return { stdout: "", stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n", exitCode: 3 };
}

interface Context {
  baseUrl: URL;
  timeoutMs: number | undefined;
  token: string;
}

/**
 * Resolves the base URL, timeout, and an authenticated token shared by every
 * workspace command below, or returns the terminal CommandResult to send
 * back instead (not authenticated / expired). Mirrors src/commands/auth-status.mts's
 * own resolution, now shared via src/credentials/resolve-token.mts.
 */
async function resolveContext(): Promise<Context | CommandResult> {
  const timeoutMs = resolveTimeoutMs(process.env);
  const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
  const resolved = await resolveApiToken(baseUrl);
  if (resolved === undefined) return notAuthenticated();
  if (isCredentialExpired(resolved.credential)) return expired();
  return { baseUrl, timeoutMs, token: resolved.token };
}

function isContext(value: Context | CommandResult): value is Context {
  return "token" in value;
}

const WORKSPACE_COLUMNS = (activeId: string | undefined): readonly Column<Workspace>[] => [
  { header: "ID", value: (w) => w.id },
  { header: "NAME", value: (w) => w.name },
  { header: "ROLE", value: (w) => w.role },
  { header: "CURRENCY", value: (w) => w.baseCurrency },
  { header: "ACTIVE", value: (w) => (w.id === activeId ? "*" : "") },
];

function renderWorkspaces(
  workspaces: readonly Workspace[],
  output: OutputFormat,
  activeId: string | undefined,
): string {
  if (output === "json") return renderJson(workspaces);
  const columns = WORKSPACE_COLUMNS(activeId);
  return output === "csv" ? renderCsv(workspaces, columns) : renderTable(workspaces, columns);
}

/**
 * A single workspace, formatted like `renderWorkspaces` but as one row for
 * table/CSV. JSON prints the raw object itself (not wrapped in an array) --
 * GET /v1/workspaces/{workspaceId} returns one Workspace, not a page.
 */
function renderWorkspace(workspace: Workspace, output: OutputFormat): string {
  if (output === "json") return `${JSON.stringify(workspace, null, 2)}\n`;
  const columns = WORKSPACE_COLUMNS(undefined);
  return output === "csv" ? renderCsv([workspace], columns) : renderTable([workspace], columns);
}

/**
 * `savia workspace list [--cursor <c>] [--all] [--limit <n>] [--output ...] [--quiet]`:
 * lists every workspace the token can see (GET /v1/workspaces), marking the
 * active one (config `workspace_id`) in table/CSV output -- JSON stays the
 * raw API items per D5. `--quiet` prints just each id, one per line.
 */
export async function runWorkspaceList(args: string[]): Promise<CommandResult> {
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      cursor: { type: "string" },
      all: { type: "boolean" },
      limit: { type: "string" },
    });
    if (positionals.length > 0) return invocationError(`unexpected argument: ${positionals[0]}`);

    const context = await resolveContext();
    if (!isContext(context)) return context;
    const { baseUrl, timeoutMs, token } = context;

    const result = await collectPages<Workspace>(
      async ({ cursor, limit }) => {
        const query = new URLSearchParams();
        if (cursor !== undefined) query.set("cursor", cursor);
        if (limit !== undefined) query.set("limit", limit);
        const path = query.size > 0 ? `/v1/workspaces?${query}` : "/v1/workspaces";
        const page = await getJsonWithAuth<unknown>(baseUrl, path, token, { timeoutMs });
        if (!isWorkspacePage(page)) throw new Error("the Savia API returned an unexpected workspace page");
        return page;
      },
      {
        cursor: typeof extra.cursor === "string" ? extra.cursor : undefined,
        limit: typeof extra.limit === "string" ? extra.limit : undefined,
        all: extra.all === true,
      },
    );

    const stderr = result.nextCursorToPrint !== undefined ? `next cursor: ${result.nextCursorToPrint}\n` : "";
    if (global.quiet) return { stdout: result.items.map((w) => `${w.id}\n`).join(""), stderr, exitCode: 0 };

    const activeId = await getConfigValue("workspace_id");
    const output = global.output ?? ((await getConfigValue("output")) as OutputFormat | undefined) ?? "table";
    return { stdout: renderWorkspaces(result.items, output, activeId), stderr, exitCode: 0 };
  } catch (error) {
    if (
      error instanceof UnknownFlagError ||
      error instanceof MissingFlagValueError ||
      error instanceof InvalidOutputFlagError
    ) {
      return invocationError(error.message);
    }
    return { stdout: "", stderr: formatError(error), exitCode: exitCodeForError(error) };
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function fetchWorkspace(
  baseUrl: URL,
  token: string,
  timeoutMs: number | undefined,
  id: string,
): Promise<Workspace> {
  const workspace = await getJsonWithAuth<unknown>(baseUrl, `/v1/workspaces/${id}`, token, { timeoutMs });
  if (!isWorkspace(workspace)) throw new Error("the Savia API returned an unexpected workspace response");
  return workspace;
}

/** Lists every workspace via GET /v1/workspaces, following every page (there is no practical limit on workspace count worth pretending otherwise). */
async function listAllWorkspaces(baseUrl: URL, token: string, timeoutMs: number | undefined): Promise<Workspace[]> {
  const result = await collectPages<Workspace>(
    async ({ cursor }) => {
      const path = cursor !== undefined ? `/v1/workspaces?cursor=${encodeURIComponent(cursor)}` : "/v1/workspaces";
      const page = await getJsonWithAuth<unknown>(baseUrl, path, token, { timeoutMs });
      if (!isWorkspacePage(page)) throw new Error("the Savia API returned an unexpected workspace page");
      return page;
    },
    { all: true },
  );
  return result.items;
}

/**
 * `savia workspace use <id|name>`: resolves `id|name` to a workspace id (a
 * UUID is used directly; anything else is matched by exact name against
 * every visible workspace -- zero matches is "not found" (exit 7), more
 * than one is an "ambiguous name" error listing every match, mapped to
 * generic exit 1 since it is a CLI-side resolution ambiguity, not an API
 * problem), verifies it with GET /v1/workspaces/{id}, stores it as config
 * `workspace_id`, and prints the selected workspace (or just its id with
 * `--quiet`).
 */
export async function runWorkspaceUse(args: string[]): Promise<CommandResult> {
  try {
    const { positionals, global } = parseProductArgs(args);
    if (positionals.length === 0) return invocationError("missing required argument: <id|name>");
    if (positionals.length > 1) return invocationError(`unexpected argument: ${positionals[1]}`);
    const [target] = positionals;

    const context = await resolveContext();
    if (!isContext(context)) return context;
    const { baseUrl, timeoutMs, token } = context;

    let workspace: Workspace;
    if (UUID_PATTERN.test(target)) {
      workspace = await fetchWorkspace(baseUrl, token, timeoutMs, target);
    } else {
      const all = await listAllWorkspaces(baseUrl, token, timeoutMs);
      const matches = all.filter((candidate) => candidate.name === target);
      if (matches.length === 0) {
        return { stdout: "", stderr: `Error: no workspace named ${JSON.stringify(target)} found.\n`, exitCode: 7 };
      }
      if (matches.length > 1) {
        const list = matches.map((m) => `  ${m.id}  ${m.name}`).join("\n");
        return {
          stdout: "",
          stderr: `Error: ambiguous workspace name ${JSON.stringify(target)}, matches:\n${list}\n`,
          exitCode: 1,
        };
      }
      workspace = await fetchWorkspace(baseUrl, token, timeoutMs, matches[0].id);
    }

    await setConfigValue("workspace_id", workspace.id);

    if (global.quiet) return { stdout: `${workspace.id}\n`, stderr: "", exitCode: 0 };
    const output = global.output ?? ((await getConfigValue("output")) as OutputFormat | undefined) ?? "table";
    return { stdout: renderWorkspace(workspace, output), stderr: "", exitCode: 0 };
  } catch (error) {
    if (
      error instanceof UnknownFlagError ||
      error instanceof MissingFlagValueError ||
      error instanceof InvalidOutputFlagError
    ) {
      return invocationError(error.message);
    }
    return { stdout: "", stderr: formatError(error), exitCode: exitCodeForError(error) };
  }
}

/**
 * `savia workspace show [<id>]`: shows the given workspace, or the active
 * one (config `workspace_id`) when none is given -- a clear error (exit 1)
 * when neither is available, the same message `savia workspace use`'s own
 * groundwork (src/http/authenticated-request.mts's NoActiveWorkspaceError)
 * uses.
 */
export async function runWorkspaceShow(args: string[]): Promise<CommandResult> {
  try {
    const { positionals, global } = parseProductArgs(args);
    if (positionals.length > 1) return invocationError(`unexpected argument: ${positionals[1]}`);

    // Resolved before authentication: with neither an explicit id nor a
    // configured active workspace, there is nothing to fetch, so this never
    // spends a network round trip (or requires a token at all) just to
    // report that.
    const id = positionals[0] ?? (await getConfigValue("workspace_id"));
    if (id === undefined) {
      return { stdout: "", stderr: `Error: ${new NoActiveWorkspaceError().message}\n`, exitCode: 1 };
    }

    const context = await resolveContext();
    if (!isContext(context)) return context;
    const { baseUrl, timeoutMs, token } = context;

    const workspace = await fetchWorkspace(baseUrl, token, timeoutMs, id);
    if (global.quiet) return { stdout: `${workspace.id}\n`, stderr: "", exitCode: 0 };
    const output = global.output ?? ((await getConfigValue("output")) as OutputFormat | undefined) ?? "table";
    return { stdout: renderWorkspace(workspace, output), stderr: "", exitCode: 0 };
  } catch (error) {
    if (
      error instanceof UnknownFlagError ||
      error instanceof MissingFlagValueError ||
      error instanceof InvalidOutputFlagError
    ) {
      return invocationError(error.message);
    }
    return { stdout: "", stderr: formatError(error), exitCode: exitCodeForError(error) };
  }
}
