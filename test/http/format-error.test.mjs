import assert from "node:assert/strict";
import test from "node:test";
import { ApiProblemError, NotAuthenticatedError, RateLimitedError } from "../../dist/http/errors.mjs";
import { exitCodeForError, formatCliError } from "../../dist/http/format-error.mjs";

// Direct unit coverage for D5's extended exit-code table (6-10) and its new
// stderr shape (`Error: <title>: <detail> (code <code>, trace <traceId>)`).
// End-to-end proof through a real command lives in
// test/commands/api-ping.test.mjs (503) and test/commands/auth-status.test.mjs
// (503), both updated to this exact shape, plus the new workspace command
// tests (404/403/409).

function problem(status, code, overrides = {}) {
  return new ApiProblemError({ status, code, title: "A Title", traceId: "trace-1", ...overrides });
}

test("format-cli-error:api-problem-with-detail", () => {
  assert.equal(
    formatCliError(problem(503, "server_error", { detail: "db down" })),
    "Error: A Title: db down (code server_error, trace trace-1)\n",
  );
});

test("format-cli-error:api-problem-without-detail", () => {
  assert.equal(formatCliError(problem(404, "not_found")), "Error: A Title (code not_found, trace trace-1)\n");
});

test("format-cli-error:api-problem-403-with-a-required-scope-names-it", () => {
  assert.equal(
    formatCliError(problem(403, "forbidden", { requiredScope: "workspace:admin" })),
    "Error: A Title (code forbidden, trace trace-1, required scope workspace:admin)\n",
  );
});

test("exit-code-for-error:maps-every-new-status-family", () => {
  assert.equal(exitCodeForError(problem(403, "forbidden")), 6);
  assert.equal(exitCodeForError(problem(404, "not_found")), 7);
  assert.equal(exitCodeForError(problem(409, "conflict")), 8);
  assert.equal(exitCodeForError(problem(412, "precondition_failed")), 8);
  assert.equal(exitCodeForError(problem(422, "validation")), 8);
  assert.equal(exitCodeForError(problem(429, "rate_limited")), 9);
  assert.equal(exitCodeForError(problem(500, "server_error")), 10);
  assert.equal(exitCodeForError(problem(503, "unavailable")), 10);
});

test("exit-code-for-error:unmapped-problem-status-and-generic-errors-stay-1", () => {
  assert.equal(exitCodeForError(problem(400, "bad_request")), 1);
  assert.equal(exitCodeForError(new Error("boom")), 1);
});

test("exit-code-for-error:not-authenticated-is-3-and-rate-limited-is-9", () => {
  assert.equal(exitCodeForError(new NotAuthenticatedError()), 3);
  assert.equal(exitCodeForError(new RateLimitedError(1000)), 9);
});
