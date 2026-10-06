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

for (const ifMatch of [undefined, 'W/"version-1"']) {
  test(`patch-json-keyed-workspace-scoped: required key and authoritative headers, If-Match ${ifMatch}`, async () => {
    assert.equal(
      typeof authenticated.patchJsonKeyedWorkspaceScoped,
      "function",
      "missing explicitly keyed PATCH helper",
    );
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
      const key = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
      const payload = { categoryId: null, notes: "Unchanged" };
      const result = await authenticated.patchJsonKeyedWorkspaceScoped(
        new URL(api.baseUrl),
        "/v1/transactions/id",
        "token",
        "workspace",
        key,
        payload,
        ifMatch,
        {
          headers: {
            authorization: "wrong",
            Authorization: "wrong-case",
            "x-workspace-id": "wrong",
            "X-Workspace-Id": "wrong-case",
            "idempotency-key": "wrong",
            "Idempotency-Key": "wrong-case",
            "if-match": "wrong",
            "If-Match": "wrong-case",
            "x-test": "kept",
          },
        },
      );
      assert.deepEqual(result, { ok: true });
      assert.equal(requests.length, 1);
      assert.equal(requests[0].method, "PATCH");
      assert.equal(requests[0].path, "/v1/transactions/id");
      assert.deepEqual(JSON.parse(requests[0].body), payload);
      assert.equal(requests[0].headers.authorization, "Bearer token");
      assert.equal(requests[0].headers["x-workspace-id"], "workspace");
      assert.equal(requests[0].headers["idempotency-key"], key);
      assert.equal(requests[0].headers["if-match"], ifMatch);
      assert.equal(requests[0].headers["x-test"], "kept");
    } finally {
      await api.close();
    }
  });
}

test("patch-json-keyed-workspace-scoped: 401 maps to fixed authentication error without retry", async () => {
  assert.equal(typeof authenticated.patchJsonKeyedWorkspaceScoped, "function", "missing explicitly keyed PATCH helper");
  let writes = 0;
  const api = await startFakeApi((req, res) => {
    if (req.method === "PATCH") writes++;
    res.writeHead(401, { "content-type": "application/problem+json" });
    res.end(
      JSON.stringify({ type: "about:blank", title: "Rejected", status: 401, code: "unauthorized", traceId: "test" }),
    );
  });
  try {
    await assert.rejects(
      authenticated.patchJsonKeyedWorkspaceScoped(
        new URL(api.baseUrl),
        "/v1/transactions/id",
        "token",
        "workspace",
        "0c9e4f2a-1111-4b22-9c33-abcdefabcdef",
        { notes: null },
      ),
      { name: "NotAuthenticatedError" },
    );
    assert.equal(writes, 1);
  } finally {
    await api.close();
  }
});

test("patch-json-workspace-scoped: account metadata remains keyless with absent precondition", async () => {
  const requests = [];
  const api = await startFakeApi((req, res) => {
    requests.push({ method: req.method, headers: req.headers });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  try {
    await authenticated.patchJsonWorkspaceScoped(new URL(api.baseUrl), "/v1/accounts/id", "token", "workspace", {
      description: null,
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "PATCH");
    assert.equal(requests[0].headers["idempotency-key"], undefined);
    assert.equal(requests[0].headers["if-match"], undefined);
  } finally {
    await api.close();
  }
});

for (const ifMatch of [undefined, 'W/"version-1"']) {
  for (const payload of [{ allocations: [] }, { allocations: [{ categoryId: "id" }, { categoryId: "id" }] }]) {
    test(`put-json-keyed-workspace-scoped: authoritative headers, raw body ${JSON.stringify(payload)} / ${ifMatch}`, async () => {
      assert.equal(typeof authenticated.putJsonKeyedWorkspaceScoped, "function", "missing explicitly keyed PUT helper");
      const requests = [];
      const api = await startFakeApi(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        requests.push({ method: req.method, path: req.url, headers: req.headers, body });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      try {
        const key = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
        const result = await authenticated.putJsonKeyedWorkspaceScoped(
          new URL(api.baseUrl),
          "/v1/budgets/id/allocations",
          "token",
          "workspace",
          key,
          payload,
          ifMatch,
          {
            headers: {
              authorization: "wrong",
              Authorization: "wrong",
              AUTHORIZATION: "wrong",
              "x-workspace-id": "wrong",
              "X-Workspace-Id": "wrong",
              "X-WORKSPACE-ID": "wrong",
              "idempotency-key": "wrong",
              "Idempotency-Key": "wrong",
              "IDEMPOTENCY-KEY": "wrong",
              "if-match": "wrong",
              "If-Match": "wrong",
              "IF-MATCH": "wrong",
              "x-test": "kept",
            },
          },
        );
        assert.deepEqual(result, { ok: true });
        assert.equal(requests.length, 1);
        assert.equal(requests[0].method, "PUT");
        assert.equal(requests[0].path, "/v1/budgets/id/allocations");
        assert.equal(requests[0].body, JSON.stringify(payload));
        assert.equal(requests[0].headers.authorization, "Bearer token");
        assert.equal(requests[0].headers["x-workspace-id"], "workspace");
        assert.equal(requests[0].headers["idempotency-key"], key);
        assert.equal(requests[0].headers["if-match"], ifMatch);
        assert.equal(requests[0].headers["x-test"], "kept");
      } finally {
        await api.close();
      }
    });
  }
}
test("put-json-keyed-workspace-scoped: fixed 401 error with exactly one arrival", async () => {
  assert.equal(typeof authenticated.putJsonKeyedWorkspaceScoped, "function", "missing explicitly keyed PUT helper");
  const requests = [];
  const api = await startFakeApi((req, res) => {
    requests.push(req.method);
    res.writeHead(401, { "content-type": "application/problem+json" });
    res.end(
      JSON.stringify({ type: "about:blank", title: "Rejected", status: 401, code: "unauthorized", traceId: "test" }),
    );
  });
  try {
    await assert.rejects(
      authenticated.putJsonKeyedWorkspaceScoped(
        new URL(api.baseUrl),
        "/v1/budgets/id/allocations",
        "token",
        "workspace",
        "0c9e4f2a-1111-4b22-9c33-abcdefabcdef",
        { allocations: [] },
      ),
      { name: "NotAuthenticatedError" },
    );
    assert.deepEqual(requests, ["PUT"]);
  } finally {
    await api.close();
  }
});

test("post-json-keyed-workspace-scoped: one raw POST with protected headers and no If-Match", async () => {
  assert.equal(typeof authenticated.postJsonKeyedWorkspaceScoped, "function", "missing explicitly keyed POST helper");
  const requests = [];
  const api = await startFakeApi(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, path: req.url, body, headers: req.headers });
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  try {
    const key = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
    const payload = {
      accountId: key,
      amount: { amountMinor: "-000900719925474099312345678901", currency: "ZZZ" },
      occurredAt: "2024-02-29T00:00:00.000001-05:30",
      notes: null,
    };
    const headers = { "x-test": "kept" };
    for (const name of ["authorization", "x-workspace-id", "idempotency-key", "if-match"])
      for (const spelling of [
        name,
        name.toUpperCase(),
        name.replace(/(^|-)([a-z])/g, (_, prefix, letter) => prefix + letter.toUpperCase()),
        Array.from(name, (letter, index) => (index % 2 ? letter.toUpperCase() : letter)).join(""),
      ])
        headers[spelling] = "caller-protected-value";
    const result = await authenticated.postJsonKeyedWorkspaceScoped(
      new URL(api.baseUrl),
      "/v1/funds/id/contributions",
      "token",
      "workspace",
      key,
      payload,
      { headers },
    );
    assert.deepEqual(result, { ok: true });
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.method, "POST");
    assert.equal(request.path, "/v1/funds/id/contributions");
    assert.equal(request.body, JSON.stringify(payload));
    // Boolean assertions keep authoritative values in memory, not failure diagnostics.
    assert.ok(request.headers.authorization === "Bearer token");
    assert.ok(request.headers["x-workspace-id"] === "workspace");
    assert.ok(request.headers["idempotency-key"] === key);
    assert.equal(request.headers["if-match"], undefined);
    assert.equal(request.headers["content-type"], "application/json");
    assert.equal(request.headers["x-test"], "kept");
    assert.ok(!Object.values(request.headers).some((value) => String(value).includes("caller-protected-value")));
  } finally {
    await api.close();
  }
});

for (const status of [200, 201, 202])
  test(`post-json-keyed-workspace-scoped: inherited JSON success ${status}, one arrival`, async () => {
    assert.equal(typeof authenticated.postJsonKeyedWorkspaceScoped, "function", "missing explicitly keyed POST helper");
    const arrivals = [];
    const api = await startFakeApi((req, res) => {
      arrivals.push(req.method);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    try {
      assert.deepEqual(
        await authenticated.postJsonKeyedWorkspaceScoped(
          new URL(api.baseUrl),
          "/v1/funds/id/contributions",
          "token",
          "workspace",
          "key",
          { notes: null },
        ),
        { ok: true },
      );
      assert.deepEqual(arrivals, ["POST"]);
    } finally {
      await api.close();
    }
  });

test("post-json-keyed-workspace-scoped: fixed 401 authentication error, one arrival without retry", async () => {
  assert.equal(typeof authenticated.postJsonKeyedWorkspaceScoped, "function", "missing explicitly keyed POST helper");
  const arrivals = [];
  const api = await startFakeApi((req, res) => {
    arrivals.push(req.method);
    res.writeHead(401, { "content-type": "application/problem+json" });
    res.end(
      JSON.stringify({
        type: "about:blank",
        title: "private-api-detail",
        detail: "private-api-detail",
        status: 401,
        code: "unauthorized",
        traceId: "test",
      }),
    );
  });
  try {
    await assert.rejects(
      authenticated.postJsonKeyedWorkspaceScoped(
        new URL(api.baseUrl),
        "/v1/funds/id/contributions",
        "token",
        "workspace",
        "key",
        { notes: null },
      ),
      (error) => {
        assert.equal(error.name, "NotAuthenticatedError");
        assert.equal(error.message, "not logged in or token expired — run 'savia auth login'.");
        assert.ok(!error.message.includes("private-api-detail"));
        assert.ok(!error.message.includes("Bearer token"));
        return true;
      },
    );
    assert.deepEqual(arrivals, ["POST"]);
  } finally {
    await api.close();
  }
});

test("post-json-keyed-workspace-scoped: empty 204 remains an invalid JSON response without retry", async () => {
  assert.equal(typeof authenticated.postJsonKeyedWorkspaceScoped, "function", "missing explicitly keyed POST helper");
  const arrivals = [];
  const api = await startFakeApi((req, res) => {
    arrivals.push(req.method);
    res.writeHead(204, { "content-type": "application/json" });
    res.end();
  });
  try {
    await assert.rejects(
      authenticated.postJsonKeyedWorkspaceScoped(
        new URL(api.baseUrl),
        "/v1/funds/id/contributions",
        "token",
        "workspace",
        "key",
        { notes: null },
      ),
      { name: "UnexpectedResponseError", status: 204 },
    );
    assert.deepEqual(arrivals, ["POST"]);
  } finally {
    await api.close();
  }
});

for (const route of ["/v1/accounts/id/close", "/v1/transactions/id/void"])
  for (const ifMatch of [undefined, 'W/"version-1"', "*"])
    test(`post-json-workspace-scoped: legacy ${route} retains raw If-Match ${ifMatch}`, async () => {
      const requests = [];
      const api = await startFakeApi(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        requests.push({ method: req.method, path: req.url, body, headers: req.headers });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
      try {
        const payload = route.endsWith("void") ? { reason: "unchanged" } : {};
        await authenticated.postJsonWorkspaceScoped(new URL(api.baseUrl), route, "token", "workspace", "key", payload, {
          headers: ifMatch === undefined ? {} : { "if-match": ifMatch },
        });
        assert.equal(requests.length, 1);
        assert.equal(requests[0].method, "POST");
        assert.equal(requests[0].path, route);
        assert.equal(requests[0].body, JSON.stringify(payload));
        assert.equal(requests[0].headers["if-match"], ifMatch);
        assert.ok(requests[0].headers.authorization === "Bearer token");
        assert.ok(requests[0].headers["x-workspace-id"] === "workspace");
        assert.ok(requests[0].headers["idempotency-key"] === "key");
      } finally {
        await api.close();
      }
    });

// Additive inherited-helper proofs: these are baseline behavior, not scenario command RED evidence.
test("post-json-keyed-workspace-scoped: undefined body sends zero bytes, absent automatic Content-Type and immutable authoritative headers", async () => {
  assert.equal(typeof authenticated.postJsonKeyedWorkspaceScoped, "function");
  const arrivals = [];
  const api = await startFakeApi(async (req, res) => {
    let bodyBytes = 0;
    for await (const chunk of req) bodyBytes += Buffer.byteLength(chunk);
    arrivals.push({ method: req.method, path: req.url, headers: req.headers, bodyBytes });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  try {
    const key = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
    const headers = { "x-test": "kept", accept: "application/json" };
    for (const name of ["authorization", "x-workspace-id", "idempotency-key", "if-match"])
      for (const spelling of [
        name,
        name.toUpperCase(),
        name.replace(/(^|-)([a-z])/g, (_, prefix, letter) => prefix + letter.toUpperCase()),
        Array.from(name, (letter, index) => (index % 2 ? letter.toUpperCase() : letter)).join(""),
      ])
        headers[spelling] = "caller-protected-value";
    const before = { ...headers };
    assert.deepEqual(
      await authenticated.postJsonKeyedWorkspaceScoped(
        new URL(api.baseUrl),
        "/v1/scenarios/id/runs",
        "token",
        "workspace",
        key,
        undefined,
        { headers },
      ),
      { ok: true },
    );
    assert.equal(arrivals.length, 1, "all arrivals counted, including root/probe/unknown requests");
    const request = arrivals[0];
    assert.equal(request.method, "POST");
    assert.equal(request.path, "/v1/scenarios/id/runs");
    assert.equal(request.bodyBytes, 0);
    assert.equal(request.headers["content-type"], undefined);
    if (request.headers["content-length"] !== undefined) assert.equal(request.headers["content-length"], "0");
    assert.ok(request.headers.authorization === "Bearer token");
    assert.ok(request.headers["x-workspace-id"] === "workspace");
    assert.ok(request.headers["idempotency-key"] === key);
    assert.equal(request.headers["if-match"], undefined);
    assert.equal(request.headers["x-test"], "kept");
    assert.equal(request.headers.accept, "application/json");
    assert.ok(!Object.values(request.headers).some((value) => String(value).includes("caller-protected-value")));
    assert.ok(JSON.stringify(headers) === JSON.stringify(before), "source header map remains unchanged");
  } finally {
    await api.close();
  }
});
test("post-json-keyed-workspace-scoped: undefined body 401 fixed error, zero bytes and no replay", async () => {
  assert.equal(typeof authenticated.postJsonKeyedWorkspaceScoped, "function");
  const arrivals = [];
  const api = await startFakeApi(async (req, res) => {
    let bodyBytes = 0;
    for await (const chunk of req) bodyBytes += Buffer.byteLength(chunk);
    arrivals.push({ method: req.method, bodyBytes, contentType: req.headers["content-type"] });
    res.writeHead(401, { "content-type": "application/problem+json", "retry-after": "0" });
    res.end(
      JSON.stringify({
        type: "about:blank",
        title: "private-api-detail",
        detail: "private-api-detail",
        status: 401,
        code: "unauthorized",
        traceId: "test",
      }),
    );
  });
  try {
    await assert.rejects(
      authenticated.postJsonKeyedWorkspaceScoped(
        new URL(api.baseUrl),
        "/v1/scenarios/id/runs",
        "token",
        "workspace",
        "key",
        undefined,
      ),
      (error) => {
        assert.equal(error.name, "NotAuthenticatedError");
        assert.equal(error.message, "not logged in or token expired — run 'savia auth login'.");
        assert.ok(!error.message.includes("private-api-detail"));
        assert.ok(!error.message.includes("Bearer token"));
        return true;
      },
    );
    assert.deepEqual(arrivals, [{ method: "POST", bodyBytes: 0, contentType: undefined }]);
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
