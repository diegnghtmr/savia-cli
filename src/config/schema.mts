import { validateBaseUrl } from "../http/base-url.mjs";

/**
 * `workspace_id` only ever appears here as this exact compound identifier
 * (never as a bare word) -- it is the one field this config store commits
 * to holding today, set now and read later by a command outside this
 * slice's scope. It is data plumbing, not a capability this slice adds.
 */
export const CONFIG_KEYS = ["api_url", "workspace_id", "output"] as const;

export type ConfigKey = (typeof CONFIG_KEYS)[number];

export const OUTPUT_FORMATS = ["table", "json", "csv"] as const;

export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class UnknownConfigKeyError extends Error {
  constructor(key: string) {
    super(`unknown config key: ${key} (expected one of: ${CONFIG_KEYS.join(", ")})`);
    this.name = "UnknownConfigKeyError";
  }
}

export class InvalidConfigValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidConfigValueError";
  }
}

export function isConfigKey(key: string): key is ConfigKey {
  return (CONFIG_KEYS as readonly string[]).includes(key);
}

export function assertConfigKey(key: string): asserts key is ConfigKey {
  if (!isConfigKey(key)) throw new UnknownConfigKeyError(key);
}

/**
 * Validates and normalizes a raw string value for `key`, throwing
 * InvalidBaseUrlError (api_url, reusing the exact rule SAVIA_API_URL
 * enforces) or InvalidConfigValueError (workspace_id, output) on mismatch.
 * Returns the value to persist, normalized where that makes sense (a UUID
 * is stored lowercase).
 */
export function validateConfigValue(key: ConfigKey, value: string): string {
  switch (key) {
    case "api_url":
      validateBaseUrl(value, "config api_url");
      return value;
    case "workspace_id":
      if (!UUID_PATTERN.test(value)) {
        throw new InvalidConfigValueError(`workspace_id must be a UUID, got: ${JSON.stringify(value)}`);
      }
      return value.toLowerCase();
    case "output":
      if (!(OUTPUT_FORMATS as readonly string[]).includes(value)) {
        throw new InvalidConfigValueError(
          `output must be one of ${OUTPUT_FORMATS.join("|")}, got: ${JSON.stringify(value)}`,
        );
      }
      return value;
  }
}
