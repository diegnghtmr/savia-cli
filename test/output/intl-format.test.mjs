import assert from "node:assert/strict";
import test from "node:test";
import { formatDate, formatMoney, resolveLocale } from "../../dist/output/intl-format.mjs";

test("resolve-locale:falls-back-to-en-US-when-nothing-is-set", () => {
  assert.equal(resolveLocale({}), "en-US");
});

test("resolve-locale:falls-back-to-en-US-for-the-posix-C-locale", () => {
  assert.equal(resolveLocale({ LANG: "C" }), "en-US");
  assert.equal(resolveLocale({ LANG: "POSIX" }), "en-US");
});

test("resolve-locale:prefers-LC_ALL-then-LC_MESSAGES-then-LANG", () => {
  assert.equal(resolveLocale({ LC_ALL: "es-CO", LC_MESSAGES: "fr-FR", LANG: "de-DE" }), "es-CO");
  assert.equal(resolveLocale({ LC_MESSAGES: "fr-FR", LANG: "de-DE" }), "fr-FR");
  assert.equal(resolveLocale({ LANG: "de-DE" }), "de-DE");
});

test("resolve-locale:strips-a-glibc-encoding-suffix-and-normalizes-underscores", () => {
  assert.equal(resolveLocale({ LANG: "es_CO.UTF-8" }), "es-CO");
});

test("resolve-locale:falls-back-to-en-US-for-a-value-Intl-cannot-parse", () => {
  assert.equal(resolveLocale({ LANG: "not a locale!!" }), "en-US");
});

test("format-date:formats-a-valid-iso-date-with-the-given-locale", () => {
  assert.equal(
    formatDate("2026-01-15T00:00:00.000Z", "en-US"),
    new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(new Date("2026-01-15T00:00:00.000Z")),
  );
});

test("format-date:returns-the-raw-value-for-an-unparseable-date", () => {
  assert.equal(formatDate("not-a-date", "en-US"), "not-a-date");
});

test("format-money:formats-a-numeric-string-as-currency-in-the-given-locale", () => {
  assert.equal(
    formatMoney("42.5", "USD", "en-US"),
    new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(42.5),
  );
});

test("format-money:returns-the-raw-value-for-a-non-numeric-amount", () => {
  assert.equal(formatMoney("not-a-number", "USD", "en-US"), "not-a-number");
});
