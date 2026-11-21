import { isRecord } from "../cli/input.mjs";
import type { Column } from "../output/render.mjs";
import { isCliScope } from "../scopes.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";
import { escapeControls } from "./import-schema.mjs";
import { isCalendarDate } from "./transaction-schema.mjs";

const CREDENTIAL_TYPES = ["api_key", "oauth", "service_account", "access_token", "gateway_token", "local_endpoint"];
const PROVIDER_POLICIES = ["approved", "restricted", "disabled", "pending_review"];
const GRANT_STATUSES = ["active", "revoked", "expired"];

interface ProviderDescriptor {
  providerId: string;
  displayName: string;
  credentialTypes: string[];
  enabled: boolean;
  policyStatus: string;
  models?: string[];
}

export interface Conversation {
  id: string;
  title: string;
  modelRef?: string | null;
  createdAt: string;
  updatedAt: string;
}

// The remaining (optional) fields are validated below and preserved in raw JSON.
export interface Grant {
  id: string;
  clientName: string;
  scopes: string[];
  status: string;
  createdAt: string;
  expiresAt?: string | null;
}

export interface IntegrationPage<T> {
  items: T[];
  pageInfo: { hasNextPage: boolean; nextCursor?: string | null };
}

export class IntegrationResponseError extends Error {}

export function isIntegrationUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}

function onlyKeys(row: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(row).every((key) => keys.includes(key));
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isDateTime(value: unknown): value is string {
  if (!isString(value)) return false;
  const match =
    /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:(?:[0-5]\d|60)(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(
      value,
    );
  return match !== null && match[0] === value && isCalendarDate(match[1]);
}

export function isProviderDescriptor(row: unknown): row is ProviderDescriptor {
  return (
    isRecord(row) &&
    onlyKeys(row, ["providerId", "displayName", "credentialTypes", "enabled", "policyStatus", "models"]) &&
    isString(row.providerId) &&
    isString(row.displayName) &&
    typeof row.enabled === "boolean" &&
    isString(row.policyStatus) &&
    PROVIDER_POLICIES.includes(row.policyStatus) &&
    Array.isArray(row.credentialTypes) &&
    row.credentialTypes.every((type) => isString(type) && CREDENTIAL_TYPES.includes(type)) &&
    (!Object.hasOwn(row, "models") || (Array.isArray(row.models) && row.models.every(isString)))
  );
}

export function isConversation(row: unknown): row is Conversation {
  return (
    isRecord(row) &&
    onlyKeys(row, ["id", "title", "createdAt", "updatedAt", "modelRef"]) &&
    isIntegrationUuid(row.id) &&
    isString(row.title) &&
    isDateTime(row.createdAt) &&
    isDateTime(row.updatedAt) &&
    (!Object.hasOwn(row, "modelRef") || row.modelRef === null || isString(row.modelRef))
  );
}

function isGrantAmount(value: unknown): boolean {
  return (
    isRecord(value) &&
    onlyKeys(value, ["amountMinor", "currency"]) &&
    isString(value.amountMinor) &&
    /^-?\d+$/.test(value.amountMinor) &&
    isString(value.currency) &&
    ["COP", "USD", "EUR"].includes(value.currency)
  );
}

export function isGrant(row: unknown): row is Grant {
  return (
    isRecord(row) &&
    onlyKeys(row, [
      "id",
      "clientName",
      "scopes",
      "status",
      "createdAt",
      "expiresAt",
      "workspaceIds",
      "accountIds",
      "maxWriteAmount",
    ]) &&
    isIntegrationUuid(row.id) &&
    isString(row.clientName) &&
    Array.isArray(row.scopes) &&
    row.scopes.every((scope) => isString(scope) && isCliScope(scope)) &&
    isString(row.status) &&
    GRANT_STATUSES.includes(row.status) &&
    isDateTime(row.createdAt) &&
    (!Object.hasOwn(row, "expiresAt") || row.expiresAt === null || isDateTime(row.expiresAt)) &&
    ["workspaceIds", "accountIds"].every((key) => {
      const ids = row[key];
      return !Object.hasOwn(row, key) || (Array.isArray(ids) && ids.every(isIntegrationUuid));
    }) &&
    (!Object.hasOwn(row, "maxWriteAmount") || row.maxWriteAmount === null || isGrantAmount(row.maxWriteAmount))
  );
}

export function readIntegrationPage<T>(
  value: unknown,
  isItem: (item: unknown) => item is T,
  name: string,
): IntegrationPage<T> {
  const malformed = () => new IntegrationResponseError(`the Savia API returned an unexpected ${name} page.`);
  if (!isRecord(value) || !Array.isArray(value.items) || !value.items.every(isItem)) throw malformed();
  const info = value.pageInfo;
  if (
    !isRecord(info) ||
    !onlyKeys(info, ["hasNextPage", "nextCursor"]) ||
    typeof info.hasNextPage !== "boolean" ||
    (Object.hasOwn(info, "nextCursor") && info.nextCursor !== null && !isString(info.nextCursor))
  ) {
    throw malformed();
  }
  if (info.hasNextPage && (!isString(info.nextCursor) || info.nextCursor.trim().length === 0)) {
    throw new IntegrationResponseError("the Savia API reported hasNextPage: true without a usable next cursor.");
  }
  return value as unknown as IntegrationPage<T>;
}

export const PROVIDER_COLUMNS: Column<ProviderDescriptor>[] = [
  { header: "PROVIDER", value: (row) => escapeControls(row.providerId) },
  { header: "NAME", value: (row) => escapeControls(row.displayName) },
  { header: "CREDENTIAL TYPES", value: (row) => row.credentialTypes.join(", ") },
  { header: "ENABLED", value: (row) => String(row.enabled) },
  { header: "POLICY", value: (row) => row.policyStatus },
  { header: "MODELS", value: (row) => (row.models ?? []).map(escapeControls).join(", ") },
];

export const CONVERSATION_COLUMNS: Column<Conversation>[] = [
  { header: "ID", value: (row) => row.id },
  { header: "TITLE", value: (row) => escapeControls(row.title) },
  { header: "MODEL", value: (row) => escapeControls(row.modelRef ?? "") },
  { header: "UPDATED AT", value: (row) => row.updatedAt },
];

export const GRANT_COLUMNS: Column<Grant>[] = [
  { header: "ID", value: (row) => row.id },
  { header: "CLIENT", value: (row) => escapeControls(row.clientName) },
  { header: "SCOPES", value: (row) => row.scopes.join(", ") },
  { header: "STATUS", value: (row) => row.status },
  { header: "CREATED AT", value: (row) => row.createdAt },
  { header: "EXPIRES AT", value: (row) => row.expiresAt ?? "" },
];
