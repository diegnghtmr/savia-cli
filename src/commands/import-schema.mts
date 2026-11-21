import { isRecord } from "../cli/input.mjs";
import type { Column } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";

const STATUSES = [
  "uploaded",
  "analyzing",
  "awaiting_mapping",
  "awaiting_confirmation",
  "processing",
  "completed",
  "failed",
  "rolled_back",
] as const;
const FORMATS = ["csv", "xlsx", "qif", "ofx", "qfx"] as const;
const COUNTS = ["totalRows", "validRows", "duplicateRows", "errorRows"] as const;

export interface ImportJob {
  id: string;
  status: (typeof STATUSES)[number];
  fileName: string;
  createdAt: string;
  accountId?: string | null;
  detectedFormat?: (typeof FORMATS)[number] | null;
  totalRows?: number | null;
  validRows?: number | null;
  duplicateRows?: number | null;
  errorRows?: number | null;
}
export class ImportJobResponseError extends Error {}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}

// Match the report date-time precedent locally, without normalizing raw values.
// Second 60 remains a structural allowance, not an announced-leap-second oracle.
function isDateTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/i.exec(value);
  if (match === null || match[0].length !== value.length) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= days[month - 1] &&
    Number(match[4]) <= 23 &&
    Number(match[5]) <= 59 &&
    Number(match[6]) <= 60 &&
    (match[7] === undefined || (Number(match[7]) <= 23 && Number(match[8]) <= 59))
  );
}

export function isImportJob(value: unknown): value is ImportJob {
  if (!isRecord(value)) return false;
  const required = ["id", "status", "fileName", "createdAt"];
  const allowed = [...required, "accountId", "detectedFormat", ...COUNTS];
  return (
    Object.keys(value).every((key) => allowed.includes(key)) &&
    required.every((key) => Object.hasOwn(value, key)) &&
    isUuid(value.id) &&
    typeof value.status === "string" &&
    (STATUSES as readonly string[]).includes(value.status) &&
    typeof value.fileName === "string" &&
    isDateTime(value.createdAt) &&
    (!Object.hasOwn(value, "accountId") || value.accountId === null || isUuid(value.accountId)) &&
    (!Object.hasOwn(value, "detectedFormat") ||
      value.detectedFormat === null ||
      (typeof value.detectedFormat === "string" && (FORMATS as readonly string[]).includes(value.detectedFormat))) &&
    COUNTS.every((key) => !Object.hasOwn(value, key) || value[key] === null || Number.isInteger(value[key]))
  );
}

/** Display escaping only: every string remains valid raw API filename metadata. */
export function escapeControls(text: string): string {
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

export const importJobColumns: Column<ImportJob>[] = [
  { header: "ID", value: (job) => job.id },
  { header: "STATUS", value: (job) => job.status },
  { header: "FILE", value: (job) => escapeControls(job.fileName) },
  { header: "CREATED AT", value: (job) => job.createdAt },
];
