// The tiny internal argument parser Part A (D5) introduces: no dependency,
// supports subcommand positionals, `--flag value`, `--flag=value`,
// repeatable flags, booleans, and `--` end of options. Every product command
// (`savia workspace ...` here, T6-T12 after it) declares its own small
// `FlagSpecs` and calls `parseArgs` with the args left over after its own
// subcommand words are stripped off -- it never has to hand-roll flag
// scanning again the way src/commands/auth-login.mts's pre-existing local
// `parseArgs` still does for its lone `--scope` flag (left as is: touching
// it is out of this slice's scope and would not change behavior).

export interface StringFlagSpec {
  type: "string";
  /** When true, every occurrence is collected in order instead of the last one winning. */
  repeatable?: boolean;
}

export interface BooleanFlagSpec {
  type: "boolean";
}

export type FlagSpec = StringFlagSpec | BooleanFlagSpec;

export type FlagSpecs = Record<string, FlagSpec>;

export type FlagValue = string | string[] | boolean;

export type FlagValues = Record<string, FlagValue>;

export interface ParsedArgs {
  positionals: string[];
  flags: FlagValues;
}

/** An invocation error: `--flag` is not declared in the FlagSpecs the caller parsed against. */
export class UnknownFlagError extends Error {
  constructor(flag: string) {
    super(`unknown flag: ${flag}`);
    this.name = "UnknownFlagError";
  }
}

/** An invocation error: a string flag was given with no value (no `=value` and nothing after it). */
export class MissingFlagValueError extends Error {
  constructor(flag: string) {
    super(`${flag} requires a value`);
    this.name = "MissingFlagValueError";
  }
}

/**
 * Parses `args` against `flagSpecs`. Every token starting with `--` (other
 * than the bare `--` end-of-options marker) must name a declared flag or
 * this throws UnknownFlagError naming exactly that flag, never the whole
 * argument list -- callers map this straight to exit code 2. Everything
 * else (including a single-dash token like `-h`, which this parser does not
 * treat specially) is a positional. `--` stops flag parsing for the rest of
 * `args`, so a positional that itself looks like a flag can still be passed.
 */
export function parseArgs(args: readonly string[], flagSpecs: FlagSpecs): ParsedArgs {
  const positionals: string[] = [];
  const flags: FlagValues = {};
  let endOfOptions = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (!endOfOptions && arg === "--") {
      endOfOptions = true;
      continue;
    }

    if (!endOfOptions && arg.startsWith("--") && arg.length > 2) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const flagToken = `--${name}`;
      const spec = flagSpecs[name];
      if (spec === undefined) throw new UnknownFlagError(flagToken);

      if (spec.type === "boolean") {
        if (eq !== -1) throw new UnknownFlagError(flagToken);
        flags[name] = true;
        continue;
      }

      let value: string;
      if (eq !== -1) {
        value = arg.slice(eq + 1);
      } else {
        const next = args[i + 1];
        if (next === undefined) throw new MissingFlagValueError(flagToken);
        value = next;
        i++;
      }

      if (spec.repeatable) {
        const existing = flags[name];
        flags[name] = existing === undefined ? [value] : [...(existing as string[]), value];
      } else {
        flags[name] = value;
      }
      continue;
    }

    positionals.push(arg);
  }

  return { positionals, flags };
}
