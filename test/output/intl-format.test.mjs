import assert from "node:assert/strict";
import test from "node:test";
import * as intlFormat from "../../dist/output/intl-format.mjs";
const { formatDate, formatMoney, resolveLocale } = intlFormat;

// Namespace import keeps existing formatter tests runnable before the new export exists.
function minor(amount, currency, locale) {
  assert.equal(typeof intlFormat.formatMinorMoney, "function", "missing exact minor-unit formatter");
  return intlFormat.formatMinorMoney(amount, currency, locale);
}

for (const [amount, currency, expected] of [
  ["1234", "JPY", "¥1,234"],
  ["1234", "USD", "$12.34"],
  ["1234", "BHD", "BHD 1.234"],
  ["-1", "USD", "-$0.01"],
  ["-0", "USD", "-$0.00"],
  ["-000", "JPY", "-¥0"],
  ["000001234", "USD", "$12.34"],
  ["900719925474099312345678901", "USD", "$9,007,199,254,740,993,123,456,789.01"],
  ["-900719925474099312345678901", "USD", "-$9,007,199,254,740,993,123,456,789.01"],
  ["900719925474099312345678901", "BHD", "BHD 900,719,925,474,099,312,345,678.901"],
]) {
  test(`format-minor-money: exact ${currency} ${amount}`, () => {
    assert.equal(minor(amount, currency, "en-US"), expected);
  });
}

for (const [locale, expected] of [
  ["de-DE", "9.007.199.254.740.993.123.456.789,01 $"],
  ["en-IN", "$90,07,19,92,54,74,09,93,12,34,56,789.01"],
  ["ar-EG", "‏٩٬٠٠٧٬١٩٩٬٢٥٤٬٧٤٠٬٩٩٣٬١٢٣٬٤٥٦٬٧٨٩٫٠١ US$"],
]) {
  test(`format-minor-money: huge localized grouping and digits ${locale}`, () => {
    assert.equal(minor("900719925474099312345678901", "USD", locale), expected);
  });
}

test("format-money: existing major-unit and date semantics remain unchanged", () => {
  assert.equal(formatMoney("1234", "USD", "en-US"), "$1,234.00");
  assert.equal(formatMoney(-0, "USD", "en-US"), "-$0.00");
  assert.equal(
    formatDate("2026-01-15T00:00:00-05:00", "de-DE"),
    new Intl.DateTimeFormat("de-DE", { dateStyle: "medium" }).format(new Date("2026-01-15T00:00:00-05:00")),
  );
});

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
