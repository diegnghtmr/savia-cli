import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import { confirmSensitiveWrite, ConsentRequiredError, WriteCancelledError } from "../../dist/cli/sensitive-write.mjs";

const preview = {
  method: "POST",
  path: "/v1/accounts",
  workspaceId: "workspace",
  idempotencyKey: "key",
  payload: { name: "Safe\u001b[2J\n\u202ename" },
};
test("consent: keyless PATCH preview is honest and POST bytes remain unchanged", async () => {
  const streams = io(false);
  await confirmSensitiveWrite(
    { method: "PATCH", path: "/v1/accounts/id", workspaceId: "workspace", payload: { name: "Updated" } },
    true,
    streams,
  );
  assert.equal(
    streams.text(),
    'PATCH /v1/accounts/id\nWorkspace: workspace\nPayload: {\\u000a  "name": "Updated"\\u000a}\n',
  );
  const create = io(false);
  await confirmSensitiveWrite(
    {
      method: "POST",
      path: "/v1/accounts",
      workspaceId: "workspace",
      idempotencyKey: "key",
      payload: { name: "Updated" },
    },
    true,
    create,
  );
  assert.equal(
    create.text(),
    'POST /v1/accounts\nWorkspace: workspace\nIdempotency-Key: key\nPayload: {\\u000a  "name": "Updated"\\u000a}\n',
  );
});

for (const answer of ["yes\n", "no\n", "", "yes"]) {
  test(`consent: keyless PATCH confirmation ${JSON.stringify(answer)}`, async () => {
    const streams = io();
    const promise = confirmSensitiveWrite(
      { method: "PATCH", path: "/v1/accounts/id", workspaceId: "workspace", payload: { includeInNetWorth: false } },
      false,
      streams,
    );
    setImmediate(() => streams.input.end(answer));
    if (answer === "yes\n") await promise;
    else await assert.rejects(promise, WriteCancelledError);
    assert.doesNotMatch(streams.text(), /Idempotency-Key|undefined/);
    assert.match(streams.text(), /Type yes or no/);
  });
}

const bodyless = { method: "POST", path: "/v1/accounts/id/close", workspaceId: "workspace", idempotencyKey: "key" };
test("consent: bodyless preview has no invented payload and escapes terminal controls", async () => {
  const streams = io(false);
  await confirmSensitiveWrite(bodyless, true, streams);
  assert.equal(streams.text(), "POST /v1/accounts/id/close\nWorkspace: workspace\nIdempotency-Key: key\nBody: none\n");
  const escaped = io(false);
  await confirmSensitiveWrite(
    { ...bodyless, path: "/safe\u001b\n\u202e", workspaceId: "ws\u0007", idempotencyKey: "key\u001b" },
    true,
    escaped,
  );
  for (const control of ["\u001b", "\u202e", "\u0007"]) assert.ok(!escaped.text().includes(control));
  assert.ok(escaped.text().includes("\\u001b"));
});
for (const outcome of ["yes", "no", "EOF", "SIGINT"]) {
  test(`consent: bodyless ${outcome} invokes write only after explicit consent`, async () => {
    const streams = io();
    let writes = 0;
    const action = confirmSensitiveWrite(bodyless, false, streams).then(() => {
      writes++;
    });
    setImmediate(() => {
      if (outcome === "SIGINT") process.emit("SIGINT");
      else streams.input.end(outcome === "EOF" ? "" : `${outcome}\n`);
    });
    if (outcome === "yes") await action;
    else await assert.rejects(action, WriteCancelledError);
    assert.equal(writes, outcome === "yes" ? 1 : 0);
    assert.ok(streams.text().indexOf("Body: none") < streams.text().indexOf("Type yes or no"));
  });
}
test("consent: bodyless preview failure invokes zero write callbacks", async () => {
  const streams = io(false);
  let writes = 0;
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback(new Error("preview failed"));
    },
  });
  output.on("error", () => {});
  await assert.rejects(
    confirmSensitiveWrite(bodyless, true, { ...streams, output }).then(() => {
      writes++;
    }),
    /preview failed/,
  );
  assert.equal(writes, 0);
});

const putPreview = {
  method: "PUT",
  path: "/v1/budgets/id/allocations",
  workspaceId: "workspace",
  idempotencyKey: "key",
  payload: { allocations: [] },
};
for (const outcome of ["yes", "no", "EOF", "SIGINT"]) {
  test(`consent: keyed PUT ${outcome} writes only after explicit consent`, async () => {
    const streams = io();
    let writes = 0;
    const action = confirmSensitiveWrite(putPreview, false, streams).then(() => {
      writes++;
    });
    setImmediate(() => {
      if (outcome === "SIGINT") process.emit("SIGINT");
      else streams.input.end(outcome === "EOF" ? "" : `${outcome}\n`);
    });
    if (outcome === "yes") await action;
    else await assert.rejects(action, WriteCancelledError);
    assert.equal(writes, outcome === "yes" ? 1 : 0);
    assert.ok(streams.text().indexOf("Payload:") < streams.text().indexOf("Type yes or no"));
    assert.match(streams.text(), /^PUT \/v1\/budgets\/id\/allocations\nWorkspace: workspace\nIdempotency-Key: key\n/);
  });
}
test("consent: keyed PUT waits for preview flush even with yes", async () => {
  const streams = io(false);
  let flush,
    writes = 0;
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      flush = callback;
    },
  });
  const action = confirmSensitiveWrite(putPreview, true, { ...streams, output }).then(() => {
    writes++;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes, 0);
  flush();
  await action;
  assert.equal(writes, 1);
});
test("consent: keyed PUT failed preview sends nothing", async () => {
  const streams = io(false);
  let writes = 0;
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback(new Error("preview failed"));
    },
  });
  output.on("error", () => {});
  await assert.rejects(
    confirmSensitiveWrite(putPreview, true, { ...streams, output }).then(() => {
      writes++;
    }),
    /preview failed/,
  );
  assert.equal(writes, 0);
});

function io(isTTY = true) {
  const input = new PassThrough();
  let text = "";
  const output = new Writable({
    write(chunk, _encoding, callback) {
      text += chunk;
      callback();
    },
  });
  return { input, output, isTTY, text: () => text };
}
for (const answer of ["yes", "YES", " yes "]) {
  test(`consent: accepts only explicit yes (${answer}) after preview`, async () => {
    const streams = io();
    const promise = confirmSensitiveWrite(preview, false, streams);
    setImmediate(() => streams.input.end(`${answer}\n`));
    await promise;
    assert.match(streams.text(), /^POST \/v1\/accounts/);
    assert.ok(streams.text().indexOf("Payload:") < streams.text().indexOf("Type yes or no"));
    assert.ok(!streams.text().includes("\u001b"));
    assert.ok(!streams.text().includes("\u202e"));
  });
}
for (const answer of ["no\n", "y\n", "\n", "", "yes"]) {
  test(`consent: refusal/EOF (${JSON.stringify(answer)}) cancels`, async () => {
    const streams = io();
    const promise = confirmSensitiveWrite(preview, false, streams);
    setImmediate(() => streams.input.end(answer));
    await assert.rejects(promise, WriteCancelledError);
  });
}
test("consent: abort while awaiting input cancels and cleans SIGINT listener", async () => {
  const streams = io();
  const controller = new AbortController();
  const before = process.listenerCount("SIGINT");
  const promise = confirmSensitiveWrite(preview, false, { ...streams, signal: controller.signal });
  setImmediate(() => controller.abort());
  await assert.rejects(promise, WriteCancelledError);
  assert.equal(process.listenerCount("SIGINT"), before);
});
test("consent: SIGINT cancels before write", async () => {
  const streams = io();
  const promise = confirmSensitiveWrite(preview, false, streams);
  setImmediate(() => process.emit("SIGINT"));
  await assert.rejects(promise, WriteCancelledError);
});
test("consent: nonTTY fails after preview, --yes bypasses only confirmation", async () => {
  const streams = io(false);
  await assert.rejects(confirmSensitiveWrite(preview, false, streams), ConsentRequiredError);
  assert.match(streams.text(), /Idempotency-Key: key/);
  await confirmSensitiveWrite(preview, true, streams);
  assert.ok(!streams.text().includes("Type yes or no"));
});
test("consent: aborted --yes and preview output failure cannot authorize write", async () => {
  const streams = io(false);
  await assert.rejects(
    confirmSensitiveWrite(preview, true, { ...streams, signal: AbortSignal.abort() }),
    WriteCancelledError,
  );
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback(new Error("output failed"));
    },
  });
  output.on("error", () => {});
  await assert.rejects(confirmSensitiveWrite(preview, true, { ...streams, output }), /output failed/);
});
