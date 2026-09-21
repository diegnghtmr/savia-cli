import type { CommandResult } from "../command-result.mjs";
import { ConfigReadError, getConfigValue } from "../config/store.mjs";
import { InvalidBaseUrlError, resolveBaseUrl } from "../http/base-url.mjs";
import { getJson } from "../http/client.mjs";
import { ApiProblemError, NetworkError, TimeoutError, UnexpectedResponseError } from "../http/errors.mjs";
import { InvalidTimeoutError, resolveTimeoutMs } from "../http/timeout.mjs";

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
  if (error instanceof InvalidBaseUrlError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidTimeoutError) return `Error: ${error.message}\n`;
  if (error instanceof ConfigReadError) return `Error: ${error.message}\n`;
  if (error instanceof ApiProblemError) return `Error: ${error.message}\n`;
  if (error instanceof TimeoutError) return `Error: request to the Savia API ${error.message}\n`;
  if (error instanceof NetworkError) return `Error: could not reach the Savia API: ${error.message}\n`;
  if (error instanceof UnexpectedResponseError) return `Error: the Savia API returned an ${error.message}\n`;
  return "Error: internal failure.\n";
}

/** Checks API connectivity via GET /health and reports the result. */
export async function runApiPing(): Promise<CommandResult> {
  try {
    const timeoutMs = resolveTimeoutMs(process.env);
    const configuredBaseUrl = await getConfigValue("api_url");
    const baseUrl = resolveBaseUrl({ env: process.env, configuredBaseUrl });
    const body = await getJson<unknown>(baseUrl, "/health", { timeoutMs });
    if (!isHealthResponse(body)) throw new UnexpectedResponseError(200);
    return { stdout: `status: ${body.status}\ntime: ${body.time}\n`, stderr: "", exitCode: 0 };
  } catch (error) {
    return { stdout: "", stderr: formatError(error), exitCode: 1 };
  }
}
