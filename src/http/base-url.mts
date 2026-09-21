// Production default: the first `servers` entry in docs/savia-openapi.yaml
// (Production, https://api.savia.app). Staging and local-development servers
// listed there are reachable only by explicitly setting SAVIA_API_URL.
const DEFAULT_BASE_URL = "https://api.savia.app";

// WHATWG URL keeps IPv6 hostnames bracketed (`new URL("http://[::1]/").hostname`
// is the literal string "[::1]"), unlike Node's legacy url.parse. Both the
// bracketed and bare forms are listed so a loopback IPv6 URL is never
// wrongly rejected regardless of which API produced the hostname.
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

export class InvalidBaseUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidBaseUrlError";
  }
}

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTNAMES.has(hostname);
}

/**
 * Validates that `raw` is an absolute http(s) URL, refusing plain http
 * except against a loopback host. `sourceLabel` names where `raw` came from
 * (an env var, a config key, ...) so the error reads naturally regardless of
 * caller -- this is the single rule shared by SAVIA_API_URL (T1) and the
 * config store's `api_url` key (T2).
 */
export function validateBaseUrl(raw: string, sourceLabel: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new InvalidBaseUrlError(`${sourceLabel} must be an absolute http(s) URL, got: ${JSON.stringify(raw)}`);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new InvalidBaseUrlError(`${sourceLabel} must be an absolute http(s) URL, got: ${JSON.stringify(raw)}`);
  }
  if (url.protocol === "http:" && !isLoopbackHostname(url.hostname)) {
    throw new InvalidBaseUrlError(`${sourceLabel} must use https unless the host is loopback, got: ${url}`);
  }

  return url;
}

export interface ResolveBaseUrlOptions {
  env?: NodeJS.ProcessEnv;
  /**
   * The `api_url` value read from the config store (src/config/store.mts),
   * when the caller has one. Precedence is fixed: SAVIA_API_URL env var >
   * config `api_url` > built-in default.
   */
  configuredBaseUrl?: string;
}

/**
 * Resolves and validates the Savia API base URL. Refuses anything that is
 * not an absolute http(s) URL, and refuses plain http except against a
 * loopback host (127.0.0.1 / ::1 / localhost), so a misconfigured
 * SAVIA_API_URL can never send requests in the clear over a real network.
 */
export function resolveBaseUrl(options: ResolveBaseUrlOptions = {}): URL {
  const env = options.env ?? process.env;
  if (env.SAVIA_API_URL !== undefined) return validateBaseUrl(env.SAVIA_API_URL, "SAVIA_API_URL");
  if (options.configuredBaseUrl !== undefined) return validateBaseUrl(options.configuredBaseUrl, "config api_url");
  return validateBaseUrl(DEFAULT_BASE_URL, "SAVIA_API_URL");
}

/**
 * Resolves the effective base URL exactly like resolveBaseUrl, but only
 * calls `getConfiguredBaseUrl` (a read of src/config/store.mts's config
 * file) when SAVIA_API_URL is absent. Fixes a T2 review finding: every
 * networked command used to read the config file unconditionally, so a
 * corrupt, unsafe-permission, or unreadable config.json broke a command
 * (`api ping`, `auth status`, `auth logout`) even when SAVIA_API_URL alone
 * was enough to answer it -- turning a harmless, unrelated local file
 * problem into a hard failure. `getConfiguredBaseUrl` is a thunk precisely
 * so its cost and its errors are only paid when the config value is
 * actually needed; every command that resolves a base URL should call this
 * instead of reading config directly.
 */
export async function resolveEffectiveBaseUrl(
  env: NodeJS.ProcessEnv,
  getConfiguredBaseUrl: () => Promise<string | undefined>,
): Promise<URL> {
  if (env.SAVIA_API_URL !== undefined) return resolveBaseUrl({ env });
  const configuredBaseUrl = await getConfiguredBaseUrl();
  return resolveBaseUrl({ env, configuredBaseUrl });
}
