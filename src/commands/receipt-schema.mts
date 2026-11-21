import { isRecord } from "../cli/input.mjs";
import type { Column } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";
import { escapeControls } from "./import-schema.mjs";

const STATUSES = ["uploaded", "processing", "awaiting_review", "confirmed", "failed"] as const;
const LOCATIONS = ["device", "savia", "external_provider"] as const;
const FIELDS = ["merchant", "date", "currency", "total"] as const;

export interface ReceiptField {
  value: unknown;
  confidence: number;
}
export interface Receipt {
  id: string;
  status: (typeof STATUSES)[number];
  fileName: string;
  processingLocation: (typeof LOCATIONS)[number];
  createdAt: string;
  merchant?: ReceiptField | null;
  date?: ReceiptField | null;
  currency?: ReceiptField | null;
  total?: ReceiptField | null;
  transactionId?: string | null;
}
export class ReceiptResponseError extends Error {}

export function isReceiptUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}

function isDateTime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function isField(value: unknown): value is ReceiptField {
  if (!isRecord(value)) return false;
  return (
    Object.keys(value).every((key) => key === "value" || key === "confidence") &&
    Object.hasOwn(value, "value") &&
    typeof value.confidence === "number" &&
    value.confidence >= 0 &&
    value.confidence <= 1
  );
}

export function isReceipt(value: unknown): value is Receipt {
  if (!isRecord(value)) return false;
  const required = ["id", "status", "fileName", "processingLocation", "createdAt"];
  const allowed = [...required, ...FIELDS, "transactionId"];
  return (
    Object.keys(value).every((key) => allowed.includes(key)) &&
    required.every((key) => Object.hasOwn(value, key)) &&
    isReceiptUuid(value.id) &&
    typeof value.status === "string" &&
    (STATUSES as readonly string[]).includes(value.status) &&
    typeof value.fileName === "string" &&
    typeof value.processingLocation === "string" &&
    (LOCATIONS as readonly string[]).includes(value.processingLocation) &&
    isDateTime(value.createdAt) &&
    FIELDS.every((key) => !Object.hasOwn(value, key) || value[key] === null || isField(value[key])) &&
    (!Object.hasOwn(value, "transactionId") || value.transactionId === null || isReceiptUuid(value.transactionId))
  );
}

function fieldText(field: ReceiptField | null | undefined): string {
  if (field === undefined || field === null) return "";
  const raw = typeof field.value === "string" ? field.value : (JSON.stringify(field.value) ?? "");
  return escapeControls(raw);
}

export const receiptColumns: Column<Receipt>[] = [
  { header: "ID", value: (r) => r.id },
  { header: "STATUS", value: (r) => r.status },
  { header: "FILE", value: (r) => escapeControls(r.fileName) },
  { header: "LOCATION", value: (r) => r.processingLocation },
  { header: "MERCHANT", value: (r) => fieldText(r.merchant) },
  { header: "TOTAL", value: (r) => fieldText(r.total) },
  { header: "CREATED AT", value: (r) => r.createdAt },
];
