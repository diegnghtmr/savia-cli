import { isRecord } from "../cli/input.mjs";
import { formatMinorMoney } from "../output/intl-format.mjs";
import type { Column } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";

export const TRANSACTION_STATUSES = ["draft", "pending", "confirmed", "reconciled", "voided"] as const;
const TYPES = ["income", "expense", "adjustment", "refund", "debt_payment", "fund_contribution"];
const SOURCES = ["web", "mobile", "cli", "mcp", "agent", "import", "system"];
const NULLABLE_IDS = ["categoryId", "payeeId", "receiptId", "reconciliationId"];
const TEXT_LIMITS = { description: 500, notes: 2000 };
const KEYS = [
  "id",
  "accountId",
  "type",
  "status",
  "amount",
  "baseCurrencyAmount",
  "occurredAt",
  "createdAt",
  "updatedAt",
  "version",
  "tagIds",
  "splits",
  "source",
  ...NULLABLE_IDS,
  ...Object.keys(TEXT_LIMITS),
];

interface Money {
  amountMinor: string;
  currency: string;
}
interface ConvertedMoney {
  original: Money;
  converted: Money;
  rate: string;
  rateDate: string;
  rateSource: string;
}
interface TransactionSplit {
  amount: Money;
  categoryId: string;
  notes?: string | null;
  tagIds?: string[];
}
export interface Transaction {
  id: string;
  accountId: string;
  type: string;
  status: (typeof TRANSACTION_STATUSES)[number];
  amount: Money;
  occurredAt: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  baseCurrencyAmount?: ConvertedMoney;
  categoryId?: string | null;
  payeeId?: string | null;
  receiptId?: string | null;
  reconciliationId?: string | null;
  description?: string | null;
  notes?: string | null;
  tagIds?: string[];
  splits?: TransactionSplit[];
  source?: string;
}
export interface TransactionPage {
  items: Transaction[];
  pageInfo: { hasNextPage: boolean; nextCursor?: string | null };
}
export class TransactionResponseError extends Error {}

/** Calendar validation without timezone conversion; used for Date filters and rateDate. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1];
}

function isDateTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/i.exec(value);
  return (
    match !== null &&
    isCalendarDate(match[1]) &&
    Number(match[2]) <= 23 &&
    Number(match[3]) <= 59 &&
    Number(match[4]) <= 60 &&
    (match[5] === undefined || (Number(match[6]) <= 23 && Number(match[7]) <= 59))
  );
}
function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}
function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
function nullableText(value: unknown, max: number): boolean {
  return value === null || (typeof value === "string" && [...value].length <= max);
}
function tags(value: unknown): boolean {
  return Array.isArray(value) && value.every(isUuid) && new Set(value).size === value.length;
}
function isMoney(value: unknown): value is Money {
  return (
    isRecord(value) &&
    onlyKeys(value, ["amountMinor", "currency"]) &&
    typeof value.amountMinor === "string" &&
    /^-?[0-9]+$/.test(value.amountMinor) &&
    typeof value.currency === "string" &&
    /^[A-Z]{3}$/.test(value.currency)
  );
}
function isConvertedMoney(value: unknown): boolean {
  return (
    isRecord(value) &&
    onlyKeys(value, ["original", "converted", "rate", "rateDate", "rateSource"]) &&
    isMoney(value.original) &&
    isMoney(value.converted) &&
    typeof value.rate === "string" &&
    /^-?[0-9]+(?:\.[0-9]+)?$/.test(value.rate) &&
    isCalendarDate(value.rateDate) &&
    typeof value.rateSource === "string"
  );
}
function isSplit(value: unknown): boolean {
  return (
    isRecord(value) &&
    onlyKeys(value, ["amount", "categoryId", "notes", "tagIds"]) &&
    isMoney(value.amount) &&
    isUuid(value.categoryId) &&
    (!Object.hasOwn(value, "notes") || nullableText(value.notes, 500)) &&
    (!Object.hasOwn(value, "tagIds") || tags(value.tagIds))
  );
}

/** Contract-only response checks: no sum, rate, currency-availability or business-rule validation. */
export function isTransaction(value: unknown): value is Transaction {
  return (
    isRecord(value) &&
    onlyKeys(value, KEYS) &&
    isUuid(value.id) &&
    isUuid(value.accountId) &&
    typeof value.type === "string" &&
    TYPES.includes(value.type) &&
    typeof value.status === "string" &&
    (TRANSACTION_STATUSES as readonly string[]).includes(value.status) &&
    isMoney(value.amount) &&
    isDateTime(value.occurredAt) &&
    isDateTime(value.createdAt) &&
    isDateTime(value.updatedAt) &&
    typeof value.version === "number" &&
    Number.isInteger(value.version) &&
    value.version >= 1 &&
    NULLABLE_IDS.every((key) => !Object.hasOwn(value, key) || value[key] === null || isUuid(value[key])) &&
    Object.entries(TEXT_LIMITS).every(([key, max]) => !Object.hasOwn(value, key) || nullableText(value[key], max)) &&
    (!Object.hasOwn(value, "source") || (typeof value.source === "string" && SOURCES.includes(value.source))) &&
    (!Object.hasOwn(value, "tagIds") || tags(value.tagIds)) &&
    (!Object.hasOwn(value, "splits") || (Array.isArray(value.splits) && value.splits.every(isSplit))) &&
    (!Object.hasOwn(value, "baseCurrencyAmount") || isConvertedMoney(value.baseCurrencyAmount))
  );
}

/** CreateTransactionRequest only; preserve omitted defaults and reuse the response's value checks. */
export function isCreateTransactionRequest(value: unknown): value is Record<string, unknown> {
  // Require whole UUID input strings without changing legacy response/list checks.
  const uuid = (candidate: unknown): candidate is string => isUuid(candidate) && candidate.length === 36;
  const createTags = (candidate: unknown): boolean =>
    Array.isArray(candidate) && tags(candidate) && candidate.every(uuid);
  const createSplit = (candidate: unknown): boolean =>
    isRecord(candidate) &&
    isSplit(candidate) &&
    uuid(candidate.categoryId) &&
    (!Object.hasOwn(candidate, "tagIds") || createTags(candidate.tagIds));
  const nullableIds = ["categoryId", "payeeId", "receiptId"];
  const keys = [
    "type",
    "accountId",
    "amount",
    "occurredAt",
    "status",
    "tagIds",
    "splits",
    ...nullableIds,
    ...Object.keys(TEXT_LIMITS),
  ];
  return (
    isRecord(value) &&
    onlyKeys(value, keys) &&
    typeof value.type === "string" &&
    TYPES.includes(value.type) &&
    uuid(value.accountId) &&
    isMoney(value.amount) &&
    isDateTime(value.occurredAt) &&
    value.occurredAt === value.occurredAt.trim() &&
    (!Object.hasOwn(value, "status") ||
      (typeof value.status === "string" && ["draft", "pending", "confirmed"].includes(value.status))) &&
    nullableIds.every((key) => !Object.hasOwn(value, key) || value[key] === null || uuid(value[key])) &&
    Object.entries(TEXT_LIMITS).every(([key, max]) => !Object.hasOwn(value, key) || nullableText(value[key], max)) &&
    (!Object.hasOwn(value, "tagIds") || createTags(value.tagIds)) &&
    (!Object.hasOwn(value, "splits") || (Array.isArray(value.splits) && value.splits.every(createSplit)))
  );
}

/** Contribution-only whole-value guards preserve the legacy transaction validators. */
export function isCreateFundContributionRequest(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !onlyKeys(value, ["accountId", "amount", "occurredAt", "notes"])) return false;
  return (
    isUuid(value.accountId) &&
    value.accountId.length === 36 &&
    isMoney(value.amount) &&
    value.amount.currency.length === 3 &&
    value.amount.amountMinor === value.amount.amountMinor.trim() &&
    typeof value.occurredAt === "string" &&
    value.occurredAt === value.occurredAt.trim() &&
    isDateTime(value.occurredAt) &&
    (!Object.hasOwn(value, "notes") || nullableText(value.notes, 500))
  );
}

/** UpdateTransactionRequest is nonempty and cannot change the top-level type/account/amount. */
export function isUpdateTransactionRequest(value: unknown): value is Record<string, unknown> {
  const uuid = (candidate: unknown): candidate is string => isUuid(candidate) && candidate.length === 36;
  const updateTags = (candidate: unknown): boolean =>
    Array.isArray(candidate) && tags(candidate) && candidate.every(uuid);
  const updateSplit = (candidate: unknown): boolean =>
    isRecord(candidate) &&
    isSplit(candidate) &&
    uuid(candidate.categoryId) &&
    (!Object.hasOwn(candidate, "tagIds") || updateTags(candidate.tagIds));
  const nullableIds = ["categoryId", "payeeId"];
  const keys = ["occurredAt", "status", "tagIds", "splits", ...nullableIds, ...Object.keys(TEXT_LIMITS)];
  return (
    isRecord(value) &&
    Object.keys(value).length > 0 &&
    onlyKeys(value, keys) &&
    (!Object.hasOwn(value, "occurredAt") ||
      (isDateTime(value.occurredAt) && value.occurredAt === value.occurredAt.trim())) &&
    (!Object.hasOwn(value, "status") ||
      (typeof value.status === "string" && ["draft", "pending", "confirmed"].includes(value.status))) &&
    nullableIds.every((key) => !Object.hasOwn(value, key) || value[key] === null || uuid(value[key])) &&
    Object.entries(TEXT_LIMITS).every(([key, max]) => !Object.hasOwn(value, key) || nullableText(value[key], max)) &&
    (!Object.hasOwn(value, "tagIds") || updateTags(value.tagIds)) &&
    (!Object.hasOwn(value, "splits") || (Array.isArray(value.splits) && value.splits.every(updateSplit)))
  );
}

/** Void requires only a verbatim reason; whitespace is valid and length counts Unicode code points. */
export function isVoidTransactionRequest(value: unknown): value is { reason: string } {
  if (!isRecord(value) || !onlyKeys(value, ["reason"]) || typeof value.reason !== "string") return false;
  const length = [...value.reason].length;
  return length >= 3 && length <= 500;
}

export function readTransactionPage(value: unknown): TransactionPage {
  const malformed = () => new TransactionResponseError("the Savia API returned an unexpected transaction page.");
  if (!isRecord(value) || !Array.isArray(value.items) || !value.items.every(isTransaction)) throw malformed();
  const info = value.pageInfo;
  if (
    !isRecord(info) ||
    !onlyKeys(info, ["hasNextPage", "nextCursor"]) ||
    typeof info.hasNextPage !== "boolean" ||
    (Object.hasOwn(info, "nextCursor") && info.nextCursor !== null && typeof info.nextCursor !== "string")
  )
    throw malformed();
  if (info.hasNextPage && (typeof info.nextCursor !== "string" || info.nextCursor.trim().length === 0)) {
    throw new TransactionResponseError("the Savia API reported hasNextPage: true without a usable next cursor.");
  }
  // The envelope permits extras. Return it unchanged so JSON retains those metadata fields.
  return value as unknown as TransactionPage;
}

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

export function transactionColumns(locale: string): readonly Column<Transaction>[] {
  return [
    { header: "ID", value: (row) => row.id },
    { header: "TYPE", value: (row) => row.type },
    { header: "STATUS", value: (row) => row.status },
    { header: "ACCOUNT ID", value: (row) => row.accountId },
    {
      header: "AMOUNT",
      value: (row) => safeDisplay(formatMinorMoney(row.amount.amountMinor, row.amount.currency, locale)),
    },
    { header: "OCCURRED AT", value: (row) => row.occurredAt },
    { header: "DESCRIPTION", value: (row) => safeDisplay(row.description ?? "") },
  ];
}
