import { isRecord } from "../cli/input.mjs";
import type { Column } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";

export interface ScenarioRun {
  id: string;
  scenarioId: string;
  status: "completed" | "failed";
  baseline: Record<string, unknown>;
  projected: Record<string, unknown>;
  difference: Record<string, unknown>;
  risks?: string[];
}
export class ScenarioRunResponseError extends Error {}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}

/** Validate the closed result envelope, without imposing rules on its open JSON objects. */
export function isScenarioRun(value: unknown): value is ScenarioRun {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) =>
      ["id", "scenarioId", "status", "baseline", "projected", "difference", "risks"].includes(key),
    ) &&
    ["id", "scenarioId", "status", "baseline", "projected", "difference"].every((key) => Object.hasOwn(value, key)) &&
    isUuid(value.id) &&
    isUuid(value.scenarioId) &&
    (value.status === "completed" || value.status === "failed") &&
    isRecord(value.baseline) &&
    isRecord(value.projected) &&
    isRecord(value.difference) &&
    (!Object.hasOwn(value, "risks") ||
      (Array.isArray(value.risks) && value.risks.every((risk) => typeof risk === "string")))
  );
}

// Only validated UUIDs and the status enum reach summary cells; arbitrary results stay in JSON.
export const scenarioRunColumns: readonly Column<ScenarioRun>[] = [
  { header: "ID", value: (row) => row.id },
  { header: "SCENARIO ID", value: (row) => row.scenarioId },
  { header: "STATUS", value: (row) => row.status },
];
