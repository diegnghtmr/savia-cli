// Production default: the first `servers` entry in docs/savia-openapi.yaml
// (Production, https://api.savia.app). Staging and local-development servers
// listed there are reachable only by explicitly setting SAVIA_API_URL.
const DEFAULT_BASE_URL = "https://api.savia.app";

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "::1", "localhost"]);

export class InvalidBaseUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidBaseUrlError";
  }
}

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTNAMES.has(hostname);
}

export interface ResolveBaseUrlOptions {
  env?: NodeJS.ProcessEnv;
  /**
   * Seam for the T2 config store (`savia config get apiUrl`): T2 will read
   * the configured API URL from the XDG config file and pass it here. Until
   * then this is always left undefined, and resolution falls straight
   * through to the default. Precedence stays fixed regardless: SAVIA_API_URL
   * env var > config store > built-in default.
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
  const raw = env.SAVIA_API_URL ?? options.configuredBaseUrl ?? DEFAULT_BASE_URL;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new InvalidBaseUrlError(`SAVIA_API_URL must be an absolute http(s) URL, got: ${JSON.stringify(raw)}`);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new InvalidBaseUrlError(`SAVIA_API_URL must be an absolute http(s) URL, got: ${JSON.stringify(raw)}`);
  }
  if (url.protocol === "http:" && !isLoopbackHostname(url.hostname)) {
    throw new InvalidBaseUrlError(`SAVIA_API_URL must use https unless the host is loopback, got: ${url}`);
  }

  return url;
}
