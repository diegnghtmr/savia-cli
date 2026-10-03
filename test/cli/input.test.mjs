import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { InputError, readJsonObject } from "../../dist/cli/input.mjs";

async function fixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), "savia-input-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
test("input: preserves huge signed amount and accepts exact 64 KiB", () =>
  fixture(async (dir) => {
    const path = join(dir, "input.json");
    const value = { openingBalance: { amountMinor: "-9999999999999999999999999999", currency: "USD" } };
    const text = JSON.stringify(value);
    writeFileSync(path, text + " ".repeat(65536 - Buffer.byteLength(text)));
    assert.deepEqual(await readJsonObject(path), value);
  }));
for (const content of ["null", "[]", "true", "12", '"string"', '{"secret":', " ".repeat(65537), Buffer.from([0xff])]) {
  test(`input: rejects wrong shape, invalid UTF8/JSON or overflow (${content.length}) without content`, () =>
    fixture(async (dir) => {
      const path = join(dir, "input.json");
      writeFileSync(path, content);
      await assert.rejects(
        readJsonObject(path),
        (error) => error instanceof InputError && !error.message.includes("secret") && !error.message.includes(path),
      );
    }));
}
test("input: rejects missing paths and directories content-free", () =>
  fixture(async (dir) => {
    await assert.rejects(readJsonObject(join(dir, "secret-missing")), InputError);
    await assert.rejects(readJsonObject(dir), InputError);
  }));
