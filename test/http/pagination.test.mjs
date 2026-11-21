import assert from "node:assert/strict";
import test from "node:test";
import { collectPages, MAX_PAGES, TooManyPagesError } from "../../dist/http/pagination.mjs";

function fixedPages(pages) {
  const calls = [];
  const fetchPage = async (options) => {
    calls.push(options);
    return pages[calls.length - 1];
  };
  return { fetchPage, calls: () => calls };
}

test("pagination:without---all-fetches-exactly-one-page", async () => {
  const { fetchPage, calls } = fixedPages([{ items: [1, 2], pageInfo: { nextCursor: "next-1", hasNextPage: true } }]);
  const result = await collectPages(fetchPage, { all: false });
  assert.deepEqual(result, { items: [1, 2], nextCursorToPrint: "next-1" });
  assert.deepEqual(calls(), [{ cursor: undefined, limit: undefined }]);
});

test("pagination:without---all-and-no-further-page-prints-nothing", async () => {
  const { fetchPage } = fixedPages([{ items: [1], pageInfo: { nextCursor: null, hasNextPage: false } }]);
  const result = await collectPages(fetchPage, { all: false });
  assert.deepEqual(result, { items: [1] });
});

test("pagination:passes-the-given-cursor-and-limit-through-to-the-first-fetch", async () => {
  const { fetchPage, calls } = fixedPages([{ items: [], pageInfo: { nextCursor: null, hasNextPage: false } }]);
  await collectPages(fetchPage, { all: false, cursor: "start", limit: "10" });
  assert.deepEqual(calls(), [{ cursor: "start", limit: "10" }]);
});

test("pagination:with---all-follows-nextCursor-until-hasNextPage-is-false", async () => {
  const { fetchPage, calls } = fixedPages([
    { items: [1, 2], pageInfo: { nextCursor: "p2", hasNextPage: true } },
    { items: [3, 4], pageInfo: { nextCursor: "p3", hasNextPage: true } },
    { items: [5], pageInfo: { nextCursor: null, hasNextPage: false } },
  ]);
  const result = await collectPages(fetchPage, { all: true });
  assert.deepEqual(result, { items: [1, 2, 3, 4, 5] });
  assert.deepEqual(
    calls().map((c) => c.cursor),
    [undefined, "p2", "p3"],
  );
});

test("pagination:with---all-and-an-initial-cursor-starts-from-it", async () => {
  const { fetchPage, calls } = fixedPages([{ items: [1], pageInfo: { nextCursor: null, hasNextPage: false } }]);
  await collectPages(fetchPage, { all: true, cursor: "mid" });
  assert.deepEqual(calls()[0].cursor, "mid");
});

test("pagination:with---all-stops-at-the-hard-page-cap-to-avoid-an-infinite-loop", async () => {
  let n = 0;
  const fetchPage = async () => {
    n++;
    return { items: [n], pageInfo: { nextCursor: `p${n}`, hasNextPage: true } };
  };
  await assert.rejects(collectPages(fetchPage, { all: true }), TooManyPagesError);
  assert.equal(n, MAX_PAGES);
});
