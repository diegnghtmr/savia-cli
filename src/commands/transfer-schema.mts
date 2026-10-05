import { isRecord } from "../cli/input.mjs";
import { formatMinorMoney } from "../output/intl-format.mjs";
import type { Column } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";

interface Money {
  amountMinor: string;
  currency: string;
}
export interface Transfer {
  id: string;
  sourceAccountId: string;
  destinationAccountId: string;
  sourceAmount: Money;
  destinationAmount: Money;
  occurredAt: string;
  status: "draft" | "pending" | "confirmed" | "reconciled" | "voided";
  fee?: Money;
  transactionId?: string;
  exchangeRate?: string | null;
  referenceRate?: string | null;
}
export class TransferResponseError extends Error {}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
function uuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}
function money(value: unknown): value is Money {
  return (
    isRecord(value) &&
    onlyKeys(value, ["amountMinor", "currency"]) &&
    typeof value.amountMinor === "string" &&
    value.amountMinor === value.amountMinor.trim() &&
    /^-?[0-9]+$/.test(value.amountMinor) &&
    typeof value.currency === "string" &&
    value.currency.length === 3 &&
    /^[A-Z]{3}$/.test(value.currency)
  );
}
/** Match the existing date-time/calendar policy without parsing or rewriting the returned timestamp. */
function dateTime(value: unknown): value is string {
  if (typeof value !== "string" || value !== value.trim()) return false;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/i.exec(value);
  if (match === null) return false;
  const [year, month, day] = match[1].split("-").map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= days[month - 1] &&
    Number(match[2]) <= 23 &&
    Number(match[3]) <= 59 &&
    Number(match[4]) <= 60 &&
    (match[5] === undefined || (Number(match[6]) <= 23 && Number(match[7]) <= 59))
  );
}
function nullableRate(value: unknown): boolean {
  return (
    value === null || (typeof value === "string" && value === value.trim() && /^-?[0-9]+(?:\.[0-9]+)?$/.test(value))
  );
}

/** Contract checks only: the server owns account eligibility, currency matching and other business rules. */
export function isCreateTransferRequest(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    onlyKeys(value, ["sourceAccountId", "destinationAccountId", "amount", "occurredAt", "fee", "description"]) &&
    uuid(value.sourceAccountId) &&
    uuid(value.destinationAccountId) &&
    money(value.amount) &&
    dateTime(value.occurredAt) &&
    (!Object.hasOwn(value, "fee") || money(value.fee)) &&
    (!Object.hasOwn(value, "description") ||
      value.description === null ||
      (typeof value.description === "string" && [...value.description].length <= 500))
  );
}

/** Exchange supplies both amounts and an executed rate; request referenceRate is not nullable. */
export function isCreateCurrencyExchangeRequest(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    onlyKeys(value, [
      "sourceAccountId",
      "destinationAccountId",
      "sourceAmount",
      "destinationAmount",
      "executedRate",
      "occurredAt",
      "referenceRate",
      "fee",
      "description",
    ]) &&
    uuid(value.sourceAccountId) &&
    uuid(value.destinationAccountId) &&
    money(value.sourceAmount) &&
    money(value.destinationAmount) &&
    dateTime(value.occurredAt) &&
    typeof value.executedRate === "string" &&
    nullableRate(value.executedRate) &&
    (!Object.hasOwn(value, "referenceRate") ||
      (typeof value.referenceRate === "string" && nullableRate(value.referenceRate))) &&
    (!Object.hasOwn(value, "fee") || money(value.fee)) &&
    (!Object.hasOwn(value, "description") ||
      value.description === null ||
      (typeof value.description === "string" && [...value.description].length <= 500))
  );
}

/** Shared Transfer response contract, independent of create's request values or operation status. */
export function isTransfer(value: unknown): value is Transfer {
  return (
    isRecord(value) &&
    onlyKeys(value, [
      "id",
      "sourceAccountId",
      "destinationAccountId",
      "sourceAmount",
      "destinationAmount",
      "occurredAt",
      "status",
      "fee",
      "transactionId",
      "exchangeRate",
      "referenceRate",
    ]) &&
    uuid(value.id) &&
    uuid(value.sourceAccountId) &&
    uuid(value.destinationAccountId) &&
    money(value.sourceAmount) &&
    money(value.destinationAmount) &&
    dateTime(value.occurredAt) &&
    typeof value.status === "string" &&
    ["draft", "pending", "confirmed", "reconciled", "voided"].includes(value.status) &&
    (!Object.hasOwn(value, "fee") || money(value.fee)) &&
    (!Object.hasOwn(value, "transactionId") || uuid(value.transactionId)) &&
    (!Object.hasOwn(value, "exchangeRate") || nullableRate(value.exchangeRate)) &&
    (!Object.hasOwn(value, "referenceRate") || nullableRate(value.referenceRate))
  );
}

export function transferColumns(locale: string): readonly Column<Transfer>[] {
  return [
    { header: "ID", value: (row) => row.id },
    { header: "STATUS", value: (row) => row.status },
    { header: "SOURCE ACCOUNT ID", value: (row) => row.sourceAccountId },
    { header: "DESTINATION ACCOUNT ID", value: (row) => row.destinationAccountId },
    {
      header: "SOURCE AMOUNT",
      value: (row) => formatMinorMoney(row.sourceAmount.amountMinor, row.sourceAmount.currency, locale),
    },
    {
      header: "DESTINATION AMOUNT",
      value: (row) => formatMinorMoney(row.destinationAmount.amountMinor, row.destinationAmount.currency, locale),
    },
    { header: "OCCURRED AT", value: (row) => row.occurredAt },
  ];
}
