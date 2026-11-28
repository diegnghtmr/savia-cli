import assert from "node:assert/strict";
import test from "node:test";
import { startFakeApi } from "./fake-api.mjs";

const probeHeaders = { "user-agent": "Go-http-client/1.1" };

test("fake API: background port discovery cannot affect the fixture's request sequence", async () => {
  const arrivals = [];
  const api = await startFakeApi((req, res) => {
    arrivals.push(`${req.method} ${req.url}`);
    res.writeHead(200);
    res.end("fixture response");
  });
  try {
    const probe = await fetch(`${api.baseUrl}/`, { headers: probeHeaders });
    assert.equal(probe.status, 404);
    assert.equal(await probe.text(), "");
    assert.deepEqual(arrivals, []);

    // Keep counting unexpected CLI traffic, including root paths and unauthenticated requests.
    for (const [method, path, headers] of [
      ["GET", "/", {}],
      ["GET", "/health", probeHeaders],
      ["POST", "/", probeHeaders],
      ["GET", "/", { ...probeHeaders, authorization: "Bearer test-fixture" }],
      ["GET", "/", { ...probeHeaders, "x-workspace-id": "test-fixture" }],
    ]) {
      const response = await fetch(`${api.baseUrl}${path}`, { method, headers });
      assert.equal(response.status, 200);
      assert.equal(await response.text(), "fixture response");
    }
    assert.deepEqual(arrivals, ["GET /", "GET /health", "POST /", "GET /", "GET /"]);
  } finally {
    await api.close();
  }
});
