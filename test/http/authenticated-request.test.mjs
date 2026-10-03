import assert from "node:assert/strict";
import test from "node:test";
import {
  getJsonWorkspaceScoped,
  NoActiveWorkspaceError,
  resolveWorkspaceId,
} from "../../dist/http/authenticated-request.mjs";
import * as authenticated from "../../dist/http/authenticated-request.mjs";
import { startFakeApi } from "../support/fake-api.mjs";

// D5's authenticated-request groundwork: Authorization is already covered by
// src/http/client.mts's getJsonWithAuth (T1/T3); this module adds the
// `--workspace` > config `workspace_id` precedence and the X-Workspace-Id
// header every T6-T12 workspace-scoped command will need. No command in
// this slice sends that header (listWorkspaces/getWorkspace are not
// workspace-scoped per docs/savia-openapi.yaml), so this is covered here
// directly against a real fake HTTP server, exactly like
// test/credentials/process-runner.test.mjs covers its own groundwork module.

test("patch-json-workspace-scoped:one JSON PATCH with authoritative auth/workspace and optional raw If-Match", async () => {
  assert.equal(typeof authenticated.patchJsonWorkspaceScoped, "function");
  const requests = [];
  const api = await startFakeApi(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (
      req.method === "GET" &&
      req.url === "/" &&
      body === "" &&
      req.headers["user-agent"] === "Go-http-client/1.1" &&
      req.headers.authorization === undefined &&
      req.headers["x-workspace-id"] === undefined
    ) {
      res.writeHead(404);
      res.end();
      return;
    }
    requests.push({ method: req.method, path: req.url, body, headers: req.headers });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  try {
    const body = { institution: null, includeInNetWorth: false };
    assert.deepEqual(
      await authenticated.patchJsonWorkspaceScoped(
        new URL(api.baseUrl),
        "/v1/accounts/id",
        "token",
        "workspace",
        body,
        'W/"one"',
        { headers: { authorization: "wrong", "x-workspace-id": "wrong" } },
      ),
      { ok: true },
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "PATCH");
    assert.equal(requests[0].path, "/v1/accounts/id");
    assert.deepEqual(JSON.parse(requests[0].body), body);
    assert.equal(requests[0].headers.authorization, "Bearer token");
    assert.equal(requests[0].headers["x-workspace-id"], "workspace");
    assert.equal(requests[0].headers["if-match"], 'W/"one"');
    assert.equal(requests[0].headers["idempotency-key"], undefined);
  } finally {
    await api.close();
  }
});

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
