import type { CommandResult } from "../command-result.mjs";
import { InvalidBaseUrlError, resolveBaseUrl } from "../http/base-url.mjs";
import { getJson } from "../http/client.mjs";
import { ApiProblemError, NetworkError, TimeoutError, UnexpectedResponseError } from "../http/errors.mjs";

interface HealthResponse {
  status: string;
  time: string;
}

function readTimeoutOverride(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.SAVIA_API_TIMEOUT_MS;
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function formatError(error: unknown): string {
  if (error instanceof InvalidBaseUrlError) return `Error: ${error.message}\n`;
  if (error instanceof ApiProblemError) return `Error: ${error.message}\n`;
  if (error instanceof TimeoutError) return `Error: request to the Savia API ${error.message}\n`;
  if (error instanceof NetworkError) return `Error: could not reach the Savia API: ${error.message}\n`;
  if (error instanceof UnexpectedResponseError) return `Error: the Savia API returned an ${error.message}\n`;
  return "Error: internal failure.\n";
}

/** Checks API connectivity via GET /health and reports the result. */
export async function runApiPing(): Promise<CommandResult> {
  try {
    const baseUrl = resolveBaseUrl({ env: process.env });
    const health = await getJson<HealthResponse>(baseUrl, "/health", {
      timeoutMs: readTimeoutOverride(process.env),
    });
    return { stdout: `status: ${health.status}\ntime: ${health.time}\n`, stderr: "", exitCode: 0 };
  } catch (error) {
    return { stdout: "", stderr: formatError(error), exitCode: 1 };
  }
}
