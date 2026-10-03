import { isRecord } from "../cli/input.mjs";
import type { Column } from "../output/render.mjs";

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ACCOUNT_STATUSES = ["active", "archived", "closed"] as const;
export const ACCOUNT_TYPES = [
  "cash",
  "savings",
  "checking",
  "digital_wallet",
  "credit_card",
  "loan",
  "investment_manual",
  "receivable",
  "generic",
] as const;
const OPTIONAL_TEXT_LIMITS = {
  institution: 120,
  maskedNumber: 32,
  description: 500,
  colorToken: Infinity,
  icon: Infinity,
};
const ACCOUNT_KEYS = [
  "id",
  "name",
  "type",
  "currency",
  "status",
  "includeInNetWorth",
  "createdAt",
  "updatedAt",
  "version",
  ...Object.keys(OPTIONAL_TEXT_LIMITS),
];

export interface Account {
  id: string;
  name: string;
  type: (typeof ACCOUNT_TYPES)[number];
  currency: string;
  status: (typeof ACCOUNT_STATUSES)[number];
  includeInNetWorth: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
}
export class AccountResponseError extends Error {}

function isDateTime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

/** Account has no balance field; preserve the list's existing response checks. */
export function isAccount(value: unknown): value is Account {
  if (!isRecord(value) || Object.keys(value).some((key) => !ACCOUNT_KEYS.includes(key))) return false;
  return (
    typeof value.id === "string" &&
    UUID_PATTERN.test(value.id) &&
    typeof value.name === "string" &&
    [...value.name].length >= 1 &&
    [...value.name].length <= 120 &&
    typeof value.type === "string" &&
    (ACCOUNT_TYPES as readonly string[]).includes(value.type) &&
    typeof value.currency === "string" &&
    /^[A-Z]{3}$/.test(value.currency) &&
    typeof value.status === "string" &&
    (ACCOUNT_STATUSES as readonly string[]).includes(value.status) &&
    typeof value.includeInNetWorth === "boolean" &&
    isDateTime(value.createdAt) &&
    isDateTime(value.updatedAt) &&
    typeof value.version === "number" &&
    Number.isInteger(value.version) &&
    value.version >= 1 &&
    Object.entries(OPTIONAL_TEXT_LIMITS).every(
      ([key, max]) =>
        !Object.hasOwn(value, key) ||
        value[key] === null ||
        (typeof value[key] === "string" && [...value[key]].length <= max),
    )
  );
}

export const ACCOUNT_COLUMNS: readonly Column<Account>[] = [
  { header: "ID", value: (account) => account.id },
  { header: "NAME", value: (account) => account.name },
  { header: "TYPE", value: (account) => account.type },
  { header: "CURRENCY", value: (account) => account.currency },
  { header: "STATUS", value: (account) => account.status },
  { header: "NET WORTH", value: (account) => String(account.includeInNetWorth) },
];
