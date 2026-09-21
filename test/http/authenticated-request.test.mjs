import assert from "node:assert/strict";
import test from "node:test";
import {
  getJsonWorkspaceScoped,
  NoActiveWorkspaceError,
  resolveWorkspaceId,
} from "../../dist/http/authenticated-request.mjs";
import { startFakeApi } from "../support/fake-api.mjs";

// D5's authenticated-request groundwork: Authorization is already covered by
// src/http/client.mts's getJsonWithAuth (T1/T3); this module adds the
// `--workspace` > config `workspace_id` precedence and the X-Workspace-Id
// header every T6-T12 workspace-scoped command will need. No command in
// this slice sends that header (listWorkspaces/getWorkspace are not
// workspace-scoped per docs/savia-openapi.yaml), so this is covered here
// directly against a real fake HTTP server, exactly like
// test/credentials/process-runner.test.mjs covers its own groundwork module.

test("resolve-workspace-id:the---workspace-flag-wins-over-config", () => {
  assert.equal(resolveWorkspaceId("flag-id", "config-id"), "flag-id");
});

test("resolve-workspace-id:falls-back-to-config-when-no-flag-is-given", () => {
  assert.equal(resolveWorkspaceId(undefined, "config-id"), "config-id");
});

test("resolve-workspace-id:neither-set-is-a-clear-error", () => {
  assert.throws(
    () => resolveWorkspaceId(undefined, undefined),
    (error) => {
      assert.ok(error instanceof NoActiveWorkspaceError);
      assert.equal(error.message, "no active workspace — run 'savia workspace use <id>'");
      return true;
    },
  );
});

test("get-json-workspace-scoped:sends-authorization-and-x-workspace-id", async () => {
  let seenHeaders;
  const fakeApi = await startFakeApi((req, res) => {
    seenHeaders = req.headers;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  try {
    const body = await getJsonWorkspaceScoped(new URL(fakeApi.baseUrl), "/v1/accounts", "svt_token", "ws-123");
    assert.deepEqual(body, { ok: true });
    assert.equal(seenHeaders.authorization, "Bearer svt_token");
    assert.equal(seenHeaders["x-workspace-id"], "ws-123");
  } finally {
    await fakeApi.close();
  }
});
