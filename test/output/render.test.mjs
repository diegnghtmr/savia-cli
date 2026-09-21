import assert from "node:assert/strict";
import test from "node:test";
import { renderCsv, renderJson, renderTable } from "../../dist/output/render.mjs";

const columns = [
  { header: "ID", value: (row) => row.id },
  { header: "NAME", value: (row) => row.name },
];
const rows = [
  { id: "1", name: "Ada" },
  { id: "2", name: "Grace Hopper" },
];

test("render-table:aligns-columns-with-a-header-row", () => {
  assert.equal(renderTable(rows, columns), "ID  NAME\n1   Ada\n2   Grace Hopper\n");
});

test("render-table:empty-rows-still-prints-the-header", () => {
  assert.equal(renderTable([], columns), "ID  NAME\n");
});

test("render-json:pretty-prints-the-raw-items-with-stable-key-order", () => {
  const items = [{ b: 2, a: 1 }];
  assert.equal(renderJson(items), `${JSON.stringify(items, null, 2)}\n`);
});

test("render-json:empty-array", () => {
  assert.equal(renderJson([]), "[]\n");
});

test("render-csv:header-row-and-plain-fields", () => {
  assert.equal(renderCsv(rows, columns), "ID,NAME\n1,Ada\n2,Grace Hopper\n");
});

test("render-csv:rfc4180-quotes-fields-containing-a-comma-quote-or-newline", () => {
  const quoted = [{ id: "1", name: 'Say "hi", please\nthanks' }];
  assert.equal(renderCsv(quoted, columns), 'ID,NAME\n1,"Say ""hi"", please\nthanks"\n');
});

test("render-csv:empty-rows-still-prints-the-header", () => {
  assert.equal(renderCsv([], columns), "ID,NAME\n");
});
