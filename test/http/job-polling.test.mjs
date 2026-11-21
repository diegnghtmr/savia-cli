import assert from "node:assert/strict";
import test from "node:test";

// Missing Stage B modules must fail individual tests, not prevent suite discovery.
const polling = await import("../../dist/http/job-polling.mjs").catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND") return {};
  throw error;
});
function poll(options) {
  assert.equal(typeof polling.pollResourceStatus, "function", "missing pollResourceStatus export");
  return polling.pollResourceStatus(options);
}
// Proposed seam: initial, get({signal, timeoutMs}), classify(resource), intervalMs,
// timeoutMs, signal?, now(), sleep(ms, signal), scheduleDeadline(ms, expire).
// scheduleDeadline returns a disposer; the production default is a local timer. Result is
// {reason: 'terminal'|'timeout'|'aborted'|'error', resource, error?}.
// classify returns 'pending'|'terminal'; resource is always last validated value.
function harness(overrides = {}) {
  let time = 0;
  const calls = [],
    sleeps = [];
  const initial = { id: "accepted", status: "queued" };
  const options = {
    initial,
    intervalMs: 1000,
    timeoutMs: 120000,
    now: () => time,
    scheduleDeadline: () => () => {},
    sleep: async (ms, signal) => {
      assert.equal(signal.aborted, false);
      sleeps.push(ms);
      time += ms;
    },
    classify: (value) => (["completed", "failed"].includes(value.status) ? "terminal" : "pending"),
    get: async ({ timeoutMs, signal }) => {
      assert.equal(signal.aborted, false);
      calls.push({ timeoutMs, time });
      return { id: "accepted", status: "completed" };
    },
    ...overrides,
  };
  return {
    options,
    calls,
    sleeps,
    advance: (ms) => {
      time += ms;
    },
    now: () => time,
  };
}
for (const status of ["completed", "failed"])
  test(`poll: initial ${status} is terminal without GET or sleep`, async () => {
    const h = harness({ initial: { id: "accepted", status } });
    assert.deepEqual(await poll(h.options), { reason: "terminal", resource: h.options.initial });
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.sleeps, []);
  });
test("poll: queued and processing continue sequentially at one-second intervals", async () => {
  const resources = ["processing", "queued", "completed"].map((status) => ({ id: "accepted", status }));
  let active = 0,
    maximumActive = 0;
  const h = harness({
    get: async ({ timeoutMs, signal }) => {
      active++;
      maximumActive = Math.max(maximumActive, active);
      h.calls.push({ timeoutMs, time: h.now() });
      assert.equal(signal.aborted, false);
      await Promise.resolve();
      active--;
      return resources[h.calls.length - 1];
    },
  });
  const before = JSON.stringify(h.options.initial);
  const result = await poll(h.options);
  assert.deepEqual(result, { reason: "terminal", resource: resources[2] });
  assert.deepEqual(h.calls, [
    { timeoutMs: 119000, time: 1000 },
    { timeoutMs: 118000, time: 2000 },
    { timeoutMs: 117000, time: 3000 },
  ]);
  assert.deepEqual(h.sleeps, [1000, 1000, 1000]);
  assert.equal(maximumActive, 1);
  assert.equal(JSON.stringify(h.options.initial), before);
});
for (const timeoutMs of [0, 1, 999, 1000])
  test(`poll: ${timeoutMs}ms deadline prevents boundary GET`, async () => {
    const h = harness({ timeoutMs });
    assert.deepEqual(await poll(h.options), { reason: "timeout", resource: h.options.initial });
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.sleeps, timeoutMs === 0 ? [] : [timeoutMs]);
  });
test("poll: remaining GET budget accounts for both sleep and elapsed request", async () => {
  const h = harness({
    timeoutMs: 2500,
    get: async ({ timeoutMs }) => {
      h.calls.push(timeoutMs);
      h.advance(700);
      return { id: "accepted", status: "processing" };
    },
  });
  assert.deepEqual(await poll(h.options), { reason: "timeout", resource: { id: "accepted", status: "processing" } });
  assert.deepEqual(h.calls, [1500]);
  assert.deepEqual(h.sleeps, [1000, 800]);
});
test("poll: sleep overshoot never starts GET", async () => {
  const h = harness({ sleep: async () => h.advance(120001) });
  assert.equal((await poll(h.options)).reason, "timeout");
  assert.deepEqual(h.calls, []);
});
test("poll: fail fast and preserve exact error identity and last resource", async () => {
  const error = new Error("opaque transport failure");
  const h = harness({
    get: async () => {
      h.calls.push(1);
      throw error;
    },
  });
  const result = await poll(h.options);
  assert.equal(result.reason, "error");
  assert.equal(result.error, error);
  assert.equal(result.resource, h.options.initial);
  assert.equal(h.calls.length, 1);
});
test("poll: failure after a valid processing result preserves that result", async () => {
  const error = new Error("schema failure"),
    resource = { id: "accepted", status: "processing" };
  let count = 0;
  const h = harness({
    get: async () => {
      if (++count === 1) return resource;
      throw error;
    },
  });
  assert.deepEqual(await poll(h.options), { reason: "error", resource, error });
  assert.equal(count, 2);
});
test("poll: abort before waiting has no GET and no sleep", async () => {
  const controller = new AbortController();
  controller.abort();
  const h = harness({ signal: controller.signal });
  assert.deepEqual(await poll(h.options), { reason: "aborted", resource: h.options.initial });
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.sleeps, []);
});
test("poll: abort during sleep prevents GET", async () => {
  const controller = new AbortController();
  const h = harness({
    signal: controller.signal,
    sleep: async () => {
      controller.abort();
    },
  });
  assert.deepEqual(await poll(h.options), { reason: "aborted", resource: h.options.initial });
  assert.deepEqual(h.calls, []);
});
test("poll: abort immediately after pending GET never sleeps or polls again", async () => {
  const controller = new AbortController(),
    resource = { id: "accepted", status: "processing" };
  const h = harness({
    signal: controller.signal,
    get: async () => {
      h.calls.push(1);
      controller.abort();
      return resource;
    },
  });
  assert.deepEqual(await poll(h.options), { reason: "aborted", resource });
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.sleeps, [1000]);
});
test("poll: hanging GET receives local cancellation; no backend mutation", async () => {
  const controller = new AbortController();
  let observedSignal;
  const h = harness({
    signal: controller.signal,
    get: ({ signal }) =>
      new Promise((_resolve, reject) => {
        h.calls.push(1);
        observedSignal = signal;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        controller.abort();
      }),
  });
  const result = await poll(h.options);
  assert.equal(result.reason, "aborted");
  assert.equal(result.resource, h.options.initial);
  assert.equal(observedSignal.aborted, true);
  assert.equal(h.calls.length, 1);
});
test("poll: injected deadline cancels hanging GET rather than granting a fresh request timeout", async () => {
  let expire,
    disposed = 0;
  const h = harness({
    timeoutMs: 1200,
    scheduleDeadline: (ms, callback) => {
      assert.equal(ms, 1200);
      expire = callback;
      return () => {
        disposed++;
      };
    },
    get: ({ signal, timeoutMs }) =>
      new Promise((_resolve, reject) => {
        assert.equal(timeoutMs, 200);
        h.calls.push(1);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        h.advance(200);
        expire();
      }),
  });
  assert.deepEqual(await poll(h.options), { reason: "timeout", resource: h.options.initial });
  assert.equal(h.calls.length, 1);
  assert.equal(h.now(), 1200);
  assert.equal(disposed, 1);
});
