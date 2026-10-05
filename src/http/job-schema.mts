import { isRecord } from "../cli/input.mjs";
import { UUID_PATTERN } from "../commands/account-schema.mjs";
import type { Column } from "../output/render.mjs";

const STATUSES = ["queued", "processing", "completed", "failed", "cancelled", "dead_letter"] as const;
interface FieldViolation {
  field: string;
  code: string;
  message: string;
}
interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: string;
  traceId: string;
  detail?: string;
  instance?: string;
  errors?: FieldViolation[];
  retryable?: boolean;
  [key: string]: unknown;
}
export interface Job {
  id: string;
  type: string;
  status: (typeof STATUSES)[number];
  createdAt: string;
  progressPercent?: number | null;
  resultResourceId?: string | null;
  error?: ProblemDetails | null;
  startedAt?: string | null;
  completedAt?: string | null;
}
export class JobResponseError extends Error {}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}
function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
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

/** RFC URI references include relative and empty references; none authorize retrieval. */
function isUriReference(value: unknown): value is string {
  if (typeof value !== "string" || /[^\x21-\x7e]|%(?![0-9a-f]{2})/i.test(value)) return false;
  const match = /^(?:([a-z][a-z0-9+.-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i.exec(value);
  if (match === null) return false;
  const [, scheme, authority, path, query, fragment] = match;
  if (!/^[a-z0-9._~!$&'()*+,;=:@%/-]*$/i.test(path)) return false;
  if (scheme === undefined && authority === undefined && path.split("/")[0].includes(":")) return false;
  if ([query, fragment].some((part) => part !== undefined && !/^[a-z0-9._~!$&'()*+,;=:@%/?-]*$/i.test(part)))
    return false;
  if (authority !== undefined) {
    const hostMatch = /^(?:[a-z0-9._~!$&'()*+,;=:%-]*@)?(\[[^\]]+\]|[a-z0-9._~!$&'()*+,;=%-]*)(?::[0-9]*)?$/i.exec(
      authority,
    );
    if (hostMatch === null) return false;
    const host = hostMatch[1];
    if (scheme !== undefined && /^https?$/i.test(scheme) && host.length === 0) return false;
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

function isFieldViolation(value: unknown): value is FieldViolation {
  return (
    isRecord(value) &&
    onlyKeys(value, ["field", "code", "message"]) &&
    ["field", "code", "message"].every((key) => Object.hasOwn(value, key) && typeof value[key] === "string")
  );
}

/** Embedded problem data is validated, never normalized by the HTTP error parser. */
function isProblemDetails(value: unknown): value is ProblemDetails {
  return (
    isRecord(value) &&
    ["type", "title", "status", "code", "traceId"].every((key) => Object.hasOwn(value, key)) &&
    isUriReference(value.type) &&
    ["title", "code", "traceId"].every((key) => typeof value[key] === "string") &&
    typeof value.status === "number" &&
    Number.isInteger(value.status) &&
    value.status >= 100 &&
    value.status <= 599 &&
    (!Object.hasOwn(value, "detail") || typeof value.detail === "string") &&
    (!Object.hasOwn(value, "instance") || isUriReference(value.instance)) &&
    (!Object.hasOwn(value, "errors") || (Array.isArray(value.errors) && value.errors.every(isFieldViolation))) &&
    (!Object.hasOwn(value, "retryable") || typeof value.retryable === "boolean")
  );
}

export function isJob(value: unknown): value is Job {
  return (
    isRecord(value) &&
    onlyKeys(value, [
      "id",
      "type",
      "status",
      "createdAt",
      "progressPercent",
      "resultResourceId",
      "error",
      "startedAt",
      "completedAt",
    ]) &&
    ["id", "type", "status", "createdAt"].every((key) => Object.hasOwn(value, key)) &&
    isUuid(value.id) &&
    typeof value.type === "string" &&
    typeof value.status === "string" &&
    (STATUSES as readonly string[]).includes(value.status) &&
    isDateTime(value.createdAt) &&
    (!Object.hasOwn(value, "progressPercent") ||
      value.progressPercent === null ||
      (typeof value.progressPercent === "number" &&
        Number.isInteger(value.progressPercent) &&
        value.progressPercent >= 0 &&
        value.progressPercent <= 100)) &&
    (!Object.hasOwn(value, "resultResourceId") || value.resultResourceId === null || isUuid(value.resultResourceId)) &&
    (!Object.hasOwn(value, "error") || value.error === null || isProblemDetails(value.error)) &&
    ["startedAt", "completedAt"].every(
      (key) => !Object.hasOwn(value, key) || value[key] === null || isDateTime(value[key]),
    )
  );
}

// Only validated display-safe metadata is summarized; arbitrary type/problem text stays in raw JSON.
export const jobColumns: readonly Column<Job>[] = [
  { header: "ID", value: (row) => row.id },
  { header: "STATUS", value: (row) => row.status },
  { header: "PROGRESS", value: (row) => (row.progressPercent == null ? "" : String(row.progressPercent)) },
  { header: "CREATED AT", value: (row) => row.createdAt },
];
