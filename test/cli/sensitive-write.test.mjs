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
