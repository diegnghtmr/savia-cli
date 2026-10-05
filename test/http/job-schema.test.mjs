import assert from "node:assert/strict";
import test from "node:test";

const schema = await import("../../dist/http/job-schema.mjs").catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND") return {};
  throw error;
});
const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const RESULT_ID = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const JOB = { id: ID, type: "future-server-type", status: "queued", createdAt: "2024-02-29T23:45:01.123456+05:30" };
const PROBLEM = { type: "../problems/balance", title: "", status: 100, code: "", traceId: "" };
const VIOLATION = { field: "", code: "", message: "" };
function guard(value) {
  assert.equal(typeof schema.isJob, "function", "missing isJob export");
  return schema.isJob(value);
}
const validJobs = [
  ["required only", JOB],
  ["uppercase UUID", { ...JOB, id: ID.toUpperCase() }],
  ["empty unconstrained type", { ...JOB, type: "" }],
  ["unsafe type is raw metadata", { ...JOB, type: '=Private, "type"\n\u001b[31m\u202e' }],
  [
    "all optional null",
    { ...JOB, progressPercent: null, resultResourceId: null, error: null, startedAt: null, completedAt: null },
  ],
  [
    "independent lifecycle and error",
    {
      ...JOB,
      status: "queued",
      progressPercent: 100,
      resultResourceId: RESULT_ID,
      error: PROBLEM,
      startedAt: "2026-01-01T00:00:00Z",
      completedAt: "2000-02-29T00:00:00.000001-05:30",
    },
  ],
  ["lowercase RFC3339", { ...JOB, createdAt: "2000-02-29t00:00:00z" }],
  ["large valid offset", { ...JOB, createdAt: "2024-02-29T00:00:00+23:59" }],
  ...["queued", "processing", "completed", "failed", "cancelled", "dead_letter"].map((status) => [
    `status ${status} no dependencies`,
    { ...JOB, status },
  ]),
  ...[0, 1, 100].map((progressPercent) => [`progress ${progressPercent}`, { ...JOB, progressPercent }]),
];
const invalidJobs = [
  ["null", null],
  ["array", []],
  ["scalar", false],
];
for (const key of Object.keys(JOB)) {
  const missing = { ...JOB };
  delete missing[key];
  invalidJobs.push([`missing ${key}`, missing], [`null ${key}`, { ...JOB, [key]: null }]);
}
for (const key of ["format", "downloadUrl", "expiresAt", "rows", "series", "forecastId", "unknown"])
  invalidJobs.push([`extra ${key}`, { ...JOB, [key]: null }]);
const badDateTimes = [
  "2024-01-01",
  "2024-01-01T00:00:00",
  "1900-02-29T00:00:00Z",
  "2023-02-29T00:00:00Z",
  "2024-04-31T00:00:00Z",
  "2024-00-01T00:00:00Z",
  "2024-13-01T00:00:00Z",
  "2024-01-00T00:00:00Z",
  "2024-01-01T24:00:00Z",
  "2024-01-01T00:60:00Z",
  "2024-01-01T00:00:61Z",
  "2024-01-01T00:00:00+24:00",
  "2024-01-01T00:00:00+00:60",
  "2024-01-01T00:00:00.Z",
  false,
  1,
  {},
  [],
];
for (const [key, values] of [
  ["id", [false, 1, {}, "bad", ID.slice(1), ID + "0"]],
  ["type", [false, 1, {}, []]],
  ["status", ["succeeded", "canceled", "deadletter", "COMPLETED", "", false, 1, {}, []]],
  ["progressPercent", [-1, 101, 0.5, "50", false, {}, [], Number.NaN, Number.POSITIVE_INFINITY]],
  ["resultResourceId", ["bad", RESULT_ID.slice(1), RESULT_ID + "0", false, 1, {}, []]],
  ["error", [false, 1, "private-job-error", [], {}]],
  ["createdAt", badDateTimes],
  ["startedAt", badDateTimes],
  ["completedAt", badDateTimes],
])
  for (const [i, value] of values.entries()) invalidJobs.push([`${key} ${i}`, { ...JOB, [key]: value }]);
for (const key of ["id", "resultResourceId", "createdAt", "startedAt", "completedAt"])
  for (const [i, suffix] of ["\n", "\r", "\u2028", "\u2029"].entries())
    invalidJobs.push([`${key} suffix ${i}`, { ...JOB, [key]: (key.endsWith("At") ? JOB.createdAt : ID) + suffix }]);
for (const [label, value] of validJobs) test(`Job guard: accepts ${label}`, () => assert.equal(guard(value), true));
for (const [label, value] of invalidJobs) test(`Job guard: rejects ${label}`, () => assert.equal(guard(value), false));
for (const key of ["progressPercent", "resultResourceId", "error", "startedAt", "completedAt"])
  test(`Job guard: explicit undefined ${key} is not omission`, () =>
    assert.equal(guard({ ...JOB, [key]: undefined }), false));

const validProblems = [
  ["minimal empty strings", PROBLEM],
  ["upper status boundary", { ...PROBLEM, status: 599 }],
  [
    "open extra JSON",
    {
      ...PROBLEM,
      unknown: { nested: [null, true, 5, { url: "file:///tmp/never-follow" }] },
      retryAfter: "arbitrary",
      requiredScope: "future:scope",
    },
  ],
  [
    "raw errors",
    {
      ...PROBLEM,
      detail: "private-job-detail\n\u001b[31m",
      instance: "../requests/opaque",
      errors: [VIOLATION, { field: "accountIds[0]", code: "future", message: "=formula" }],
      retryable: true,
    },
  ],
  ["empty errors and false", { ...PROBLEM, errors: [], retryable: false }],
  ...[
    "",
    "#fragment",
    "?query=opaque",
    "/problems/balance",
    "relative/path",
    "../parent",
    "//example.invalid/path",
    "urn:example:problem",
    "https://example.invalid/problem",
    "mailto:problem@example.invalid",
    "file:///tmp/problem",
  ].map((type, i) => [`URI reference type ${i}`, { ...PROBLEM, type }]),
  ...["", "#fragment", "?query=opaque", "/requests/1", "relative/path", "urn:example:request"].map((instance, i) => [
    `URI reference instance ${i}`,
    { ...PROBLEM, instance },
  ]),
];
const invalidProblems = [];
for (const key of Object.keys(PROBLEM)) {
  const missing = { ...PROBLEM };
  delete missing[key];
  invalidProblems.push([`missing ${key}`, missing], [`null ${key}`, { ...PROBLEM, [key]: null }]);
}
for (const [key, values] of [
  ["type", [false, 1, {}, [], "bad URI", "1bad:opaque", "https://bad host/path", "relative/%zz"]],
  ["instance", [null, false, 1, {}, [], "bad URI", "1bad:opaque", "relative/%zz"]],
  ["status", [99, 600, 400.5, "400", false, {}, [], Number.NaN, Number.POSITIVE_INFINITY]],
  ["title", [false, 1, {}, []]],
  ["code", [false, 1, {}, []]],
  ["traceId", [false, 1, {}, []]],
  ["detail", [null, false, 1, {}, []]],
  ["retryable", [null, "false", 0, {}, []]],
  ["errors", [null, false, 1, {}, "text"]],
])
  for (const [i, value] of values.entries()) invalidProblems.push([`${key} ${i}`, { ...PROBLEM, [key]: value }]);
for (const key of ["type", "instance"])
  for (const [i, suffix] of ["\n", "\r", "\u2028", "\u2029"].entries())
    invalidProblems.push([`${key} suffix ${i}`, { ...PROBLEM, [key]: "relative/path" + suffix }]);
for (const [label, error] of validProblems)
  test(`Job ProblemDetails: accepts ${label} without HTTP normalization`, () =>
    assert.equal(guard({ ...JOB, error }), true));
for (const [label, error] of invalidProblems)
  test(`Job ProblemDetails: rejects ${label}`, () => assert.equal(guard({ ...JOB, error }), false));
for (const key of ["detail", "instance", "errors", "retryable"])
  test(`Job ProblemDetails: explicit undefined ${key} is not omission`, () =>
    assert.equal(guard({ ...JOB, error: { ...PROBLEM, [key]: undefined } }), false));
const invalidViolations = [
  ["null", null],
  ["array", []],
  ["scalar", false],
  ["extra", { ...VIOLATION, extra: null }],
];
for (const key of Object.keys(VIOLATION)) {
  const missing = { ...VIOLATION };
  delete missing[key];
  invalidViolations.push([`missing ${key}`, missing]);
  for (const [i, value] of [null, false, 1, {}, []].entries())
    invalidViolations.push([`${key} ${i}`, { ...VIOLATION, [key]: value }]);
}
for (const [label, violation] of invalidViolations)
  test(`Job FieldViolation: rejects ${label}, never filters invalid error entries`, () =>
    assert.equal(guard({ ...JOB, error: { ...PROBLEM, errors: [VIOLATION, violation] } }), false));
test("Job FieldViolation: duplicate entries and arbitrary strings remain valid", () =>
  assert.equal(
    guard({
      ...JOB,
      error: { ...PROBLEM, errors: [VIOLATION, VIOLATION, { field: "\u001b", code: "", message: "" }] },
    }),
    true,
  ));
test("Job schema: named response error export", () => {
  assert.equal(typeof schema.JobResponseError, "function", "missing JobResponseError export");
  assert.ok(new schema.JobResponseError("unexpected job") instanceof Error);
});
for (const progressPercent of [undefined, null, 0, 1, 100])
  test(`Job columns: safe four-column summary progress ${String(progressPercent)}`, () => {
    assert.ok(Array.isArray(schema.jobColumns), "missing jobColumns export");
    const resource = { ...JOB, type: '=Private, "type"\n\u001b[31m', error: PROBLEM, resultResourceId: RESULT_ID };
    if (progressPercent !== undefined) resource.progressPercent = progressPercent;
    assert.deepEqual(
      schema.jobColumns.map((column) => column.header),
      ["ID", "STATUS", "PROGRESS", "CREATED AT"],
    );
    assert.deepEqual(
      schema.jobColumns.map((column) => column.value(resource)),
      [ID, "queued", progressPercent == null ? "" : String(progressPercent), JOB.createdAt],
    );
  });
