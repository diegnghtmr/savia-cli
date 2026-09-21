import { OUTPUT_FORMATS, type OutputFormat } from "../config/schema.mjs";
import { type FlagSpecs, type FlagValues, parseArgs } from "./args.mjs";

/**
 * The three global flags D5 defines for every product command (`savia
 * workspace ...` here, T6-T12 after it): `--output`, `--quiet`, and
 * `--workspace`. A command adds its own flags (e.g. `--cursor`) on top of
 * these via `parseProductArgs`'s second argument; the two flag spaces are
 * merged so an unknown flag is still a single, unambiguous invocation error.
 */
const GLOBAL_FLAG_SPECS: FlagSpecs = {
  output: { type: "string" },
  quiet: { type: "boolean" },
  workspace: { type: "string" },
};

export class InvalidOutputFlagError extends Error {
  constructor(value: string) {
    super(`--output must be one of ${OUTPUT_FORMATS.join("|")}, got: ${JSON.stringify(value)}`);
    this.name = "InvalidOutputFlagError";
  }
}

export interface GlobalFlags {
  /** Undefined when not given; the caller resolves the effective format against config `output`, then "table". */
  output?: OutputFormat;
  quiet: boolean;
  /** Undefined when not given; the caller resolves the effective workspace against config `workspace_id`. */
  workspace?: string;
}

export interface ParsedProductArgs {
  positionals: string[];
  global: GlobalFlags;
  /** Every command-declared extra flag that was actually given, keyed exactly as declared. */
  extra: FlagValues;
}

function isOutputFormat(value: string): value is OutputFormat {
  return (OUTPUT_FORMATS as readonly string[]).includes(value);
}

/**
 * Parses `args` for a product command: the three global flags above, plus
 * whatever `extraSpecs` the command itself declares (e.g. workspace list's
 * `--cursor`/`--all`/`--limit`). Throws UnknownFlagError/MissingFlagValueError
 * from src/cli/args.mts for anything neither space declares, and
 * InvalidOutputFlagError for an `--output` value outside `table|json|csv` --
 * every one of these is an invocation error the caller maps to exit code 2.
 */
export function parseProductArgs(args: readonly string[], extraSpecs: FlagSpecs = {}): ParsedProductArgs {
  const { positionals, flags } = parseArgs(args, { ...GLOBAL_FLAG_SPECS, ...extraSpecs });

  const outputRaw = flags.output;
  let output: OutputFormat | undefined;
  if (typeof outputRaw === "string") {
    if (!isOutputFormat(outputRaw)) throw new InvalidOutputFlagError(outputRaw);
    output = outputRaw;
  }

  const extra: FlagValues = {};
  for (const name of Object.keys(extraSpecs)) {
    if (flags[name] !== undefined) extra[name] = flags[name];
  }

  return {
    positionals,
    global: {
      output,
      quiet: flags.quiet === true,
      workspace: typeof flags.workspace === "string" ? flags.workspace : undefined,
    },
    extra,
  };
}
