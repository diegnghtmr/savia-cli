import { isRecord } from "../cli/input.mjs";
import type { Column } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";
import { isCalendarDate } from "./transaction-schema.mjs";

interface Money {
  amountMinor: string;
  currency: string;
}
interface BudgetAllocation {
  categoryId: string;
  planned: Money;
  actual: Money;
  available: Money;
  rolloverPolicy: string;
  rolloverTargetId?: string | null;
}
export interface Budget {
  id: string;
  name: string;
  method: string;
  periodStart: string;
  periodEnd: string;
  currency: string;
  allocations: BudgetAllocation[];
  version: number;
}
export class BudgetResponseError extends Error {}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
export function isBudgetUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}
function currency(value: unknown): value is string {
  return typeof value === "string" && value.length === 3 && /^[A-Z]{3}$/.test(value);
}
function money(value: unknown): value is Money {
  return (
    isRecord(value) &&
    onlyKeys(value, ["amountMinor", "currency"]) &&
    typeof value.amountMinor === "string" &&
    value.amountMinor === value.amountMinor.trim() &&
    /^-?[0-9]+$/.test(value.amountMinor) &&
    currency(value.currency)
  );
}
/** Strict request structure only; the server owns allocation and rollover policy. */
export function isUpsertBudgetAllocationsRequest(value: unknown): boolean {
  return (
    isRecord(value) &&
    onlyKeys(value, ["allocations"]) &&
    Array.isArray(value.allocations) &&
    value.allocations.every(
      (entry) =>
        isRecord(entry) &&
        onlyKeys(entry, ["categoryId", "planned", "rolloverPolicy", "rolloverTargetId"]) &&
        isBudgetUuid(entry.categoryId) &&
        money(entry.planned) &&
        typeof entry.rolloverPolicy === "string" &&
        ["none", "surplus", "deficit", "both", "to_savings", "to_fund", "to_category"].includes(entry.rolloverPolicy) &&
        (!Object.hasOwn(entry, "rolloverTargetId") ||
          entry.rolloverTargetId === null ||
          isBudgetUuid(entry.rolloverTargetId)),
    )
  );
}
function allocation(value: unknown): value is BudgetAllocation {
  return (
    isRecord(value) &&
    onlyKeys(value, ["categoryId", "planned", "actual", "available", "rolloverPolicy", "rolloverTargetId"]) &&
    isBudgetUuid(value.categoryId) &&
    money(value.planned) &&
    money(value.actual) &&
    money(value.available) &&
    typeof value.rolloverPolicy === "string" &&
    ["none", "surplus", "deficit", "both", "to_savings", "to_fund", "to_category"].includes(value.rolloverPolicy) &&
    (!Object.hasOwn(value, "rolloverTargetId") ||
      value.rolloverTargetId === null ||
      isBudgetUuid(value.rolloverTargetId))
  );
}
/** Response contract only: no request-name limits, period ordering, sums or currency matching rules. */
export function isBudget(value: unknown): value is Budget {
  const date = (candidate: unknown): candidate is string => isCalendarDate(candidate) && candidate.length === 10;
  return (
    isRecord(value) &&
    onlyKeys(value, ["id", "name", "method", "periodStart", "periodEnd", "currency", "allocations", "version"]) &&
    isBudgetUuid(value.id) &&
    typeof value.name === "string" &&
    typeof value.method === "string" &&
    ["cash_flow", "zero_based", "envelope", "hybrid"].includes(value.method) &&
    date(value.periodStart) &&
    date(value.periodEnd) &&
    currency(value.currency) &&
    Array.isArray(value.allocations) &&
    value.allocations.every(allocation) &&
    typeof value.version === "number" &&
    Number.isInteger(value.version) &&
    value.version >= 1
  );
}

// Match transaction summary escaping without changing the raw JSON payload.
function safeDisplay(text: string): string {
  return Array.from(text, (char) => {
    const code = char.charCodeAt(0);
    const unsafe =
      code <= 31 ||
      (code >= 127 && code <= 159) ||
      (code >= 0x2028 && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f;
    return unsafe ? `\\u${code.toString(16).padStart(4, "0")}` : char;
  }).join("");
}

/** Singleton summary only; allocations remain complete and unmodified in JSON. */
export const BUDGET_COLUMNS: readonly Column<Budget>[] = [
  { header: "ID", value: (row) => row.id },
  { header: "NAME", value: (row) => safeDisplay(row.name) },
  { header: "METHOD", value: (row) => row.method },
  { header: "PERIOD START", value: (row) => row.periodStart },
  { header: "PERIOD END", value: (row) => row.periodEnd },
  { header: "CURRENCY", value: (row) => row.currency },
  { header: "VERSION", value: (row) => String(row.version) },
];
