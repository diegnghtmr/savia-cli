import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import "./network-sentinel.mjs";

// This file proves the sentinel's own contract in-process: loopback fetches
// are allowed through, and every non-loopback destination is still blocked.
// `node --test` runs each test file in its own process, so patching
// `globalThis.fetch` here never leaks into other test files.

test("sentinel:loopback-fetch-allowed", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(response.ok, true);
    assert.equal(await response.text(), "ok");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("sentinel:non-loopback-fetch-still-blocked", () => {
  // 198.51.100.1 is TEST-NET-2 (RFC 5737): reserved, never routable. The
  // sentinel must throw before any real connection attempt is made.
  assert.throws(() => fetch("https://198.51.100.1/"), /network blocked: fetch/);
});
