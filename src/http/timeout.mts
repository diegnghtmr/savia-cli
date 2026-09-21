/**
 * Shared bounds for SAVIA_API_TIMEOUT_MS, so every command that reads it
 * (currently `api ping`; more will read the same env var as they land)
 * enforces the identical valid range instead of each re-deriving its own.
 * 1ms is the practical floor (0 or negative never makes sense for a
 * request timeout); 300_000ms (5 minutes) is a generous ceiling that still
 * keeps a hung invocation from blocking a script indefinitely, and stays
 * well under the platform limit for `AbortSignal.timeout`.
 */
export const MIN_TIMEOUT_MS = 1;
export const MAX_TIMEOUT_MS = 300_000;

export class InvalidTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTimeoutError";
  }
}

/**
 * Resolves the SAVIA_API_TIMEOUT_MS override, if set. Rejects anything that
 * is not an integer within [MIN_TIMEOUT_MS, MAX_TIMEOUT_MS] -- 0, negative,
 * non-numeric ("NaN", "abc"), fractional, and out-of-range values are all
 * invocation errors rather than being silently ignored.
 */
export function resolveTimeoutMs(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.SAVIA_API_TIMEOUT_MS;
  if (raw === undefined) return undefined;

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < MIN_TIMEOUT_MS || parsed > MAX_TIMEOUT_MS) {
    throw new InvalidTimeoutError(
      `SAVIA_API_TIMEOUT_MS must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} (inclusive), got: ${JSON.stringify(raw)}`,
    );
  }
  return parsed;
}
