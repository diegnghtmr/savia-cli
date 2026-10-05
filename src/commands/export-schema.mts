import { isRecord } from "../cli/input.mjs";
import type { Column } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";

const FORMATS = ["csv", "json_backup", "xlsx"] as const;
const RESOURCES = ["all", "transactions", "accounts", "budgets", "debts", "report"];
const STATUSES = ["queued", "processing", "completed", "failed"] as const;

type ExportFormat = (typeof FORMATS)[number];
export interface ExportJob {
  id: string;
  status: (typeof STATUSES)[number];
  format: ExportFormat;
  createdAt: string;
  downloadUrl?: string | null;
  expiresAt?: string | null;
}
export class ExportJobResponseError extends Error {}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}
function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
function isFormat(value: unknown): value is ExportFormat {
  return typeof value === "string" && (FORMATS as readonly string[]).includes(value);
}
function isDate(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1];
}
function isDateTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/i.exec(value);
  return (
    match !== null &&
    match[0].length === value.length &&
    isDate(match[1]) &&
    Number(match[2]) <= 23 &&
    Number(match[3]) <= 59 &&
    Number(match[4]) <= 60 &&
    (match[5] === undefined || (Number(match[5]) <= 23 && Number(match[6]) <= 59))
  );
}

/** Structural URI metadata only; validation never authorizes retrieval. */
function isUri(value: unknown): value is string {
  if (typeof value !== "string" || /[^\x21-\x7e]|%(?![0-9a-f]{2})/i.test(value)) return false;
  const match = /^[a-z][a-z0-9+.-]*:(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i.exec(value);
  if (match === null) return false;
  const [, authority, path, query, fragment] = match;
  if (!/^[a-z0-9._~!$&'()*+,;=:@%/-]*$/i.test(path)) return false;
  if ([query, fragment].some((part) => part !== undefined && !/^[a-z0-9._~!$&'()*+,;=:@%/?-]*$/i.test(part)))
    return false;
  if (authority !== undefined) {
    const hostMatch = /^(?:[a-z0-9._~!$&'()*+,;=:%-]*@)?(\[[^\]]+\]|[a-z0-9._~!$&'()*+,;=%-]*)(?::[0-9]*)?$/i.exec(
      authority,
    );
    if (hostMatch === null) return false;
    const host = hostMatch[1];
    if (/^https?:/i.test(value) && host.length === 0) return false;
    if (host.startsWith("[")) {
      const literal = host.slice(1, -1);
      if (!/^v[0-9a-f]+\.[a-z0-9._~!$&'()*+,;=:-]+$/i.test(literal)) {
        const [address, zone, extra] = literal.split("%25");
        if (extra !== undefined || (zone !== undefined && !/^(?:[a-z0-9._~-]|%[0-9a-f]{2})+$/i.test(zone)))
          return false;
        try {
          new URL(`http://[${address}]/`);
        } catch {
          return false;
        }
      }
    }
  }
  return true;
}

export function isCreateExportJobRequest(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    onlyKeys(value, ["format", "resource", "resourceId", "from", "to"]) &&
    Object.hasOwn(value, "format") &&
    isFormat(value.format) &&
    (!Object.hasOwn(value, "resource") || (typeof value.resource === "string" && RESOURCES.includes(value.resource))) &&
    (!Object.hasOwn(value, "resourceId") || value.resourceId === null || isUuid(value.resourceId)) &&
    ["from", "to"].every((key) => !Object.hasOwn(value, key) || value[key] === null || isDate(value[key]))
  );
}

export function isExportJob(value: unknown): value is ExportJob {
  return (
    isRecord(value) &&
    onlyKeys(value, ["id", "status", "format", "createdAt", "downloadUrl", "expiresAt"]) &&
    ["id", "status", "format", "createdAt"].every((key) => Object.hasOwn(value, key)) &&
    isUuid(value.id) &&
    typeof value.status === "string" &&
    (STATUSES as readonly string[]).includes(value.status) &&
    isFormat(value.format) &&
    isDateTime(value.createdAt) &&
    (!Object.hasOwn(value, "downloadUrl") || value.downloadUrl === null || isUri(value.downloadUrl)) &&
    (!Object.hasOwn(value, "expiresAt") || value.expiresAt === null || isDateTime(value.expiresAt))
  );
}

// Validated summary fields cannot contain formulas or display controls; links stay in raw JSON.
export const exportJobColumns: readonly Column<ExportJob>[] = [
  { header: "ID", value: (row) => row.id },
  { header: "STATUS", value: (row) => row.status },
  { header: "FORMAT", value: (row) => row.format },
  { header: "CREATED AT", value: (row) => row.createdAt },
];
