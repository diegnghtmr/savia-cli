import { isRecord } from "../cli/input.mjs";
import type { Column } from "../output/render.mjs";

const FORMATS = ["json", "csv", "pdf"] as const;
const STATUSES = ["queued", "processing", "completed", "failed"] as const;
const PRESETS = [
  "monthly_summary",
  "cash_flow",
  "expenses",
  "income",
  "budget",
  "net_worth",
  "debts",
  "funds",
  "family_workspace",
  "multi_currency",
  "forecast",
  "period_comparison",
] as const;

type ReportFormat = (typeof FORMATS)[number];
export interface ReportRun {
  id: string;
  status: (typeof STATUSES)[number];
  format: ReportFormat;
  createdAt: string;
  definitionId?: string | null;
  preset?: string | null;
  snapshotId?: string | null;
  downloadUrl?: string | null;
  expiresAt?: string | null;
}
export class ReportRunResponseError extends Error {}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" && value.length === 36 && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
  );
}
function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
function isFormat(value: unknown): value is ReportFormat {
  return typeof value === "string" && (FORMATS as readonly string[]).includes(value);
}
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

/** URI syntax is metadata validation, never permission to retrieve the link. */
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

export function isCreateReportRunRequest(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !onlyKeys(value, ["definitionId", "preset", "format", "filters"])) return false;
  if (!Object.hasOwn(value, "format") || !isFormat(value.format)) return false;
  const definition = Object.hasOwn(value, "definitionId");
  const preset = Object.hasOwn(value, "preset");
  if (definition === preset) return false;
  return (
    (!definition || value.definitionId === null || isUuid(value.definitionId)) &&
    (!preset ||
      value.preset === null ||
      (typeof value.preset === "string" && (PRESETS as readonly string[]).includes(value.preset))) &&
    (!Object.hasOwn(value, "filters") || isRecord(value.filters))
  );
}

export function isReportRun(value: unknown): value is ReportRun {
  return (
    isRecord(value) &&
    onlyKeys(value, [
      "id",
      "status",
      "format",
      "createdAt",
      "definitionId",
      "preset",
      "snapshotId",
      "downloadUrl",
      "expiresAt",
    ]) &&
    ["id", "status", "format", "createdAt"].every((key) => Object.hasOwn(value, key)) &&
    isUuid(value.id) &&
    typeof value.status === "string" &&
    (STATUSES as readonly string[]).includes(value.status) &&
    isFormat(value.format) &&
    isDateTime(value.createdAt) &&
    ["definitionId", "snapshotId"].every(
      (key) => !Object.hasOwn(value, key) || value[key] === null || isUuid(value[key]),
    ) &&
    (!Object.hasOwn(value, "preset") || value.preset === null || typeof value.preset === "string") &&
    (!Object.hasOwn(value, "downloadUrl") || value.downloadUrl === null || isUri(value.downloadUrl)) &&
    (!Object.hasOwn(value, "expiresAt") || value.expiresAt === null || isDateTime(value.expiresAt))
  );
}

// Strict summary fields cannot contain formulas or display controls; optional metadata stays in JSON.
export const reportRunColumns: readonly Column<ReportRun>[] = [
  { header: "ID", value: (row) => row.id },
  { header: "STATUS", value: (row) => row.status },
  { header: "FORMAT", value: (row) => row.format },
  { header: "CREATED AT", value: (row) => row.createdAt },
];
