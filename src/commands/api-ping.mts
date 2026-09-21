import type { CommandResult } from "../command-result.mjs";
import { getConfigValue } from "../config/store.mjs";
import { resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { getJson } from "../http/client.mjs";
import { UnexpectedResponseError } from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";

interface HealthResponse {
  status: string;
  time: string;
}

/**
 * Validates a parsed /health body against components.schemas (implicit) of
 * docs/savia-openapi.yaml's `getHealth` 200 response: `status` is the
 * literal "ok" and `time` is a non-empty string (its DateTime schema). A 200
 * response can only mean healthy per the contract (an unhealthy service
 * answers 503 with a problem+json body instead), so anything else -- `{}`,
 * `null`, a bare number, or a wrong `status` value -- is treated the same as
 * any other response the API was never supposed to send.
 */
function isHealthResponse(value: unknown): value is HealthResponse {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.status === "ok" && typeof record.time === "string" && record.time.length > 0;
}

function formatError(error: unknown): string {
  return formatCliError(error) ?? "Error: internal failure.\n";
}

/** Checks API connectivity via GET /health and reports the result. */
export async function runApiPing(): Promise<CommandResult> {
  try {
    const timeoutMs = resolveTimeoutMs(process.env);
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const body = await getJson<unknown>(baseUrl, "/health", { timeoutMs });
    if (!isHealthResponse(body)) throw new UnexpectedResponseError(200);
    return { stdout: `status: ${body.status}\ntime: ${body.time}\n`, stderr: "", exitCode: 0 };
  } catch (error) {
    return { stdout: "", stderr: formatError(error), exitCode: exitCodeForError(error) };
  }
}
