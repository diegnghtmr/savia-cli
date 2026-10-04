// D5: money and dates are formatted with `Intl` using the locale from
// `LC_ALL`/`LC_MESSAGES`/`LANG` (POSIX precedence order), never a hardcoded
// "en-US" -- except as the fallback when none of those is set, is the
// POSIX "C"/"POSIX" locale, or is not a value `Intl` accepts. Table/CSV
// rendering is the only consumer (src/output/render.mts's Column.value);
// JSON output stays raw per D5, so it never calls into this module.

const POSIX_LOCALES = new Set(["c", "posix"]);

/** Strips a glibc-style encoding suffix (`.UTF-8`) and normalizes `_` to `-` for `Intl`. */
function normalizeLocaleTag(raw: string): string {
  return raw.split(".")[0].replace(/_/g, "-");
}

function isUsableLocale(tag: string): boolean {
  if (tag.length === 0 || POSIX_LOCALES.has(tag.toLowerCase())) return false;
  try {
    // Intl.DateTimeFormat throws RangeError for a tag it cannot parse.
    new Intl.DateTimeFormat(tag);
    return true;
  } catch {
    return false;
  }
}

/** Resolves the locale to format with: `LC_ALL` > `LC_MESSAGES` > `LANG`, falling back to `en-US`. */
export function resolveLocale(env: NodeJS.ProcessEnv): string {
  const raw = env.LC_ALL ?? env.LC_MESSAGES ?? env.LANG;
  if (raw === undefined) return "en-US";
  const tag = normalizeLocaleTag(raw);
  return isUsableLocale(tag) ? tag : "en-US";
}

/** Formats an ISO 8601 date/date-time string with `Intl.DateTimeFormat`, or returns it unchanged if it does not parse. */
export function formatDate(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
}

/** Formats a decimal-string or numeric amount as `currency` with `Intl.NumberFormat`, or returns it unchanged if it is not a finite number. */
export function formatMoney(amount: string | number, currency: string, locale: string): string {
  const numeric = typeof amount === "number" ? amount : Number(amount);
  if (!Number.isFinite(numeric)) return String(amount);
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(numeric);
}

/** Exact signed integer minor units; Intl owns currency scale, grouping, digits and sign placement. */
export function formatMinorMoney(amountMinor: string, currency: string, locale: string): string {
  const formatter = new Intl.NumberFormat(locale, { style: "currency", currency });
  const fractionDigits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  const scale = 10n ** BigInt(fractionDigits);
  const negative = amountMinor.startsWith("-");
  const magnitude = BigInt(negative ? amountMinor.slice(1) : amountMinor);
  const whole = magnitude / scale;
  // BigInt has no negative zero. This literal preserves the sign for -0 and negative fractions.
  const signedWhole = negative ? (whole === 0n ? -0 : -whole) : whole;
  const fraction = (magnitude % scale).toString().padStart(fractionDigits, "0");
  const digits = new Intl.NumberFormat(locale, { useGrouping: false });
  const localizedFraction = Array.from(fraction, (digit) => digits.format(BigInt(digit))).join("");
  return formatter
    .formatToParts(signedWhole)
    .map((part) => (part.type === "fraction" ? localizedFraction : part.value))
    .join("");
}
