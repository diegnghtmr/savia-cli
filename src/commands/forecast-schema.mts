import { isRecord } from "../cli/input.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}

/** Optional contract fields only; preserve omission instead of inserting server defaults. */
export function isForecastRequest(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) => ["horizonDays", "accountIds", "includeScenarios"].includes(key)) &&
    (!Object.hasOwn(value, "horizonDays") ||
      (typeof value.horizonDays === "number" &&
        Number.isInteger(value.horizonDays) &&
        value.horizonDays >= 1 &&
        value.horizonDays <= 730)) &&
    (!Object.hasOwn(value, "accountIds") ||
      (Array.isArray(value.accountIds) &&
        value.accountIds.every(isUuid) &&
        new Set(value.accountIds).size === value.accountIds.length)) &&
    (!Object.hasOwn(value, "includeScenarios") || typeof value.includeScenarios === "boolean")
  );
}
