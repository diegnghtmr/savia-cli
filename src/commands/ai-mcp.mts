import { randomUUID } from "node:crypto";
import { MissingFlagValueError, parseArgs, UnknownFlagError } from "../cli/args.mjs";
import { isRecord } from "../cli/input.mjs";
import { InvalidOutputFlagError, parseProductArgs } from "../cli/product-args.mjs";
import { confirmSensitiveWrite, ConsentRequiredError, WriteCancelledError } from "../cli/sensitive-write.mjs";
import type { CommandResult } from "../command-result.mjs";
import type { OutputFormat } from "../config/schema.mjs";
import { getConfigValue } from "../config/store.mjs";
import { isCredentialExpired, resolveApiToken } from "../credentials/resolve-token.mjs";
import { getJsonWorkspaceScoped, NoActiveWorkspaceError, resolveWorkspaceId } from "../http/authenticated-request.mjs";
import { InvalidBaseUrlError, resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { deleteKeyedNoContent, getJsonWithAuth, postCreatedJson, postEventStream } from "../http/client.mjs";
import { NotAuthenticatedError } from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { collectPages, TooManyPagesError } from "../http/pagination.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";
import { type Column, renderCsv, renderJson, renderTable } from "../output/render.mjs";
import {
  CONVERSATION_COLUMNS,
  GRANT_COLUMNS,
  type IntegrationPage,
  IntegrationResponseError,
  isConversation,
  isGrant,
  isIntegrationUuid,
  isProviderDescriptor,
  PROVIDER_COLUMNS,
  readIntegrationPage,
} from "./ai-mcp-schema.mjs";
import { escapeControls } from "./import-schema.mjs";

const CONVERSATIONS = "/v1/agent/conversations";
const GRANTS = "/v1/mcp/grants";

class InvocationError extends Error {}
class ExpiredCredentialError extends Error {}

async function workspaceFor(flag: string | undefined): Promise<string> {
  if (flag !== undefined && !isIntegrationUuid(flag)) throw new InvocationError("--workspace must be a UUID.");
  const id = resolveWorkspaceId(flag, await getConfigValue("workspace_id"));
  if (!isIntegrationUuid(id)) throw new InvocationError("the active workspace must be a UUID.");
  return id;
}

async function apiContext() {
  const timeoutMs = resolveTimeoutMs(process.env);
  const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
  const resolved = await resolveApiToken(baseUrl);
  if (resolved === undefined) throw new NotAuthenticatedError();
  if (isCredentialExpired(resolved.credential)) throw new ExpiredCredentialError();
  return { baseUrl, token: resolved.token, timeoutMs };
}

async function resolvedOutput(flag: OutputFormat | undefined): Promise<OutputFormat> {
  return flag ?? ((await getConfigValue("output")) as OutputFormat | undefined) ?? "table";
}

function failed(error: unknown, token?: string): CommandResult {
  if (error instanceof WriteCancelledError) return { stdout: "", stderr: "Cancelled: no write sent.\n", exitCode: 130 };
  if (error instanceof ExpiredCredentialError) {
    return { stdout: "", stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n", exitCode: 3 };
  }
  const invocation =
    error instanceof InvocationError ||
    error instanceof UnknownFlagError ||
    error instanceof MissingFlagValueError ||
    error instanceof InvalidOutputFlagError ||
    error instanceof ConsentRequiredError ||
    error instanceof NoActiveWorkspaceError;
  const local = invocation || error instanceof IntegrationResponseError || error instanceof TooManyPagesError;
  const diagnostic =
    error instanceof InvalidBaseUrlError
      ? "Error: invalid configured API URL.\n"
      : (formatCliError(error) ?? (local ? `Error: ${error.message}\n` : "Error: internal failure.\n"));
  const safe = token ? diagnostic.replaceAll(token, "[redacted]") : diagnostic;
  return {
    stdout: "",
    stderr: `${escapeControls(safe.slice(0, -1))}\n`,
    exitCode: invocation ? 2 : exitCodeForError(error),
  };
}

export async function runAiProviderList(args: string[]): Promise<CommandResult> {
  let token: string | undefined;
  try {
    const { positionals, global } = parseProductArgs(args);
    if (positionals.length > 0) throw new InvocationError("ai provider list accepts no positional arguments.");
    const workspaceId = await workspaceFor(global.workspace);
    const output = await resolvedOutput(global.output);
    const api = await apiContext();
    token = api.token;
    const rows = await getJsonWorkspaceScoped<unknown>(api.baseUrl, "/v1/ai/providers", token, workspaceId, api);
    if (!Array.isArray(rows) || !rows.every(isProviderDescriptor)) {
      throw new IntegrationResponseError("the Savia API returned unexpected AI provider descriptors.");
    }
    const stdout = global.quiet
      ? rows.map((row) => `${escapeControls(row.providerId)}\n`).join("")
      : output === "json"
        ? renderJson(rows)
        : output === "csv"
          ? renderCsv(rows, PROVIDER_COLUMNS)
          : renderTable(rows, PROVIDER_COLUMNS);
    return { stdout, stderr: "", exitCode: 0 };
  } catch (error) {
    return failed(error, token);
  }
}

interface ListRoute<T> {
  path: string;
  name: string;
  workspaceScoped: boolean;
  isItem: (item: unknown) => item is T;
  columns: Column<T>[];
}

async function runPagedList<T extends { id: string }>(args: string[], route: ListRoute<T>): Promise<CommandResult> {
  let token: string | undefined;
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      cursor: { type: "string" },
      limit: { type: "string" },
      all: { type: "boolean" },
    });
    if (positionals.length > 0) throw new InvocationError(`${route.name} list accepts no positional arguments.`);
    const limit = typeof extra.limit === "string" ? extra.limit : "50";
    if (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) {
      throw new InvocationError("--limit must be an integer between 1 and 200.");
    }
    if (!route.workspaceScoped && global.workspace !== undefined) {
      throw new InvocationError(`${route.name} list does not accept --workspace.`);
    }
    const workspaceId = route.workspaceScoped ? await workspaceFor(global.workspace) : undefined;
    const output = await resolvedOutput(global.output);
    const api = await apiContext();
    token = api.token;
    let lastPage: IntegrationPage<T> | undefined;
    const all = extra.all === true;
    const { items, nextCursorToPrint } = await collectPages<T>(
      async ({ cursor, limit: pageLimit }) => {
        const query = new URLSearchParams({ limit: pageLimit ?? "50" });
        if (cursor !== undefined) query.set("cursor", cursor);
        const path = `${route.path}?${query}`;
        const page =
          workspaceId === undefined
            ? await getJsonWithAuth<unknown>(api.baseUrl, path, api.token, api)
            : await getJsonWorkspaceScoped<unknown>(api.baseUrl, path, api.token, workspaceId, api);
        lastPage = readIntegrationPage(page, route.isItem, route.name);
        return {
          items: lastPage.items,
          pageInfo: { ...lastPage.pageInfo, nextCursor: lastPage.pageInfo.nextCursor ?? null },
        };
      },
      { cursor: typeof extra.cursor === "string" ? extra.cursor : undefined, limit, all },
    );
    const stderr = nextCursorToPrint === undefined ? "" : `next cursor: ${escapeControls(nextCursorToPrint)}\n`;
    const stdout = global.quiet
      ? items.map((row) => `${row.id}\n`).join("")
      : output === "json"
        ? `${JSON.stringify(all ? { ...lastPage, items } : lastPage, null, 2)}\n`
        : output === "csv"
          ? renderCsv(items, route.columns)
          : renderTable(items, route.columns);
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    return failed(error, token);
  }
}

export function runAiConversationList(args: string[]): Promise<CommandResult> {
  return runPagedList(args, {
    path: CONVERSATIONS,
    name: "ai conversation",
    workspaceScoped: true,
    isItem: isConversation,
    columns: CONVERSATION_COLUMNS,
  });
}

export function runMcpGrantList(args: string[]): Promise<CommandResult> {
  return runPagedList(args, {
    path: GRANTS,
    name: "mcp grant",
    workspaceScoped: false,
    isItem: isGrant,
    columns: GRANT_COLUMNS,
  });
}

function parseAgentEvent(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export async function runAiAsk(args: string[]): Promise<CommandResult> {
  let token: string | undefined;
  let needsNewline = false;
  try {
    const { positionals, flags } = parseArgs(args, { conversation: { type: "string" }, workspace: { type: "string" } });
    const question = positionals[0];
    if (positionals.length !== 1 || question.length === 0 || [...question].length > 20_000) {
      throw new InvocationError("ai ask requires one question of 1 to 20000 characters.");
    }
    let conversationId = flags.conversation;
    if (conversationId !== undefined && !isIntegrationUuid(conversationId)) {
      throw new InvocationError("--conversation must be a UUID.");
    }
    const workspaceId = await workspaceFor(typeof flags.workspace === "string" ? flags.workspace : undefined);
    const api = await apiContext();
    token = api.token;
    if (conversationId === undefined) {
      const created = await postCreatedJson<unknown>(
        { ...api, workspaceId, path: CONVERSATIONS, idempotencyKey: randomUUID() },
        {},
      );
      if (!isConversation(created)) {
        throw new IntegrationResponseError("the Savia API returned an unexpected agent conversation.");
      }
      conversationId = created.id;
    }
    process.stderr.write(`Conversation: ${conversationId}\n`);
    const events = postEventStream(
      { ...api, workspaceId, path: `${CONVERSATIONS}/${conversationId}/messages`, idempotencyKey: randomUUID() },
      { message: question },
    );
    for await (const frame of events) {
      const event = parseAgentEvent(frame.data);
      if (event?.type === "error" || event?.type === "run_failed" || frame.event === "error") {
        throw new IntegrationResponseError("the agent run failed.");
      }
      if (event?.type === "approval_required") {
        process.stderr.write("Action requires approval in the Savia web or mobile app.\n");
      }
      if (
        event?.type === "text_delta" &&
        isRecord(event.data) &&
        typeof event.data.text === "string" &&
        event.data.text
      ) {
        const text = event.data.text.replaceAll(api.token, "[redacted]");
        process.stdout.write(text.split("\n").map(escapeControls).join("\n"));
        needsNewline = !text.endsWith("\n");
      }
    }
    return { stdout: "", stderr: "", exitCode: 0 };
  } catch (error) {
    return failed(error, token);
  } finally {
    if (needsNewline) process.stdout.write("\n");
  }
}

export async function runMcpGrantRevoke(args: string[]): Promise<CommandResult> {
  let token: string | undefined;
  try {
    const { positionals, flags } = parseArgs(args, { yes: { type: "boolean" }, "idempotency-key": { type: "string" } });
    const grantId = positionals[0];
    if (positionals.length !== 1 || !isIntegrationUuid(grantId)) {
      throw new InvocationError("mcp grant revoke requires exactly one grant UUID.");
    }
    const suppliedKey = flags["idempotency-key"];
    if (suppliedKey !== undefined && !isIntegrationUuid(suppliedKey)) {
      throw new InvocationError("--idempotency-key must be a UUID.");
    }
    const api = await apiContext();
    token = api.token;
    const path = `${GRANTS}/${grantId}`;
    const idempotencyKey = suppliedKey ?? randomUUID();
    await confirmSensitiveWrite({ method: "DELETE", path, workspaceId: "none", idempotencyKey }, flags.yes === true);
    await deleteKeyedNoContent({ ...api, path, idempotencyKey });
    return { stdout: `Revoked MCP grant ${grantId}.\n`, stderr: "", exitCode: 0 };
  } catch (error) {
    return failed(error, token);
  }
}
