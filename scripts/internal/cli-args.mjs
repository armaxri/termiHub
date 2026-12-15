/**
 * Shared argv parsing for the Node scripts under scripts/internal/ (#7563).
 *
 * A thin wrapper around the built-in `node:util` `parseArgs` that keeps each
 * script's own error wording. `parseArgs` throws generic messages such as
 * "Unknown option '--x'"; the scripts' tests and users rely on their own
 * messages ("unknown argument: --x", "--repo needs a value", ...). So this
 * first walks the tokens and reports the first problem through the caller's
 * `unknown` / `missingValue` callbacks, then runs `parseArgs` with
 * `strict: true` to build the result.
 *
 * Rules, the same for every script:
 * - An option not in `options` is unknown. So is `--flag=value` for a boolean
 *   flag, a positional when `allowPositionals` is false, and a bare `--`.
 * - A string option needs a value: `--flag value` or `--flag=value`. A missing
 *   value, or a next token that looks like a flag (`--repo --file`), is a
 *   missing value. Write `--flag=-x` to pass a value that starts with a dash.
 * - A repeated option keeps the last value, unless it has `multiple: true`.
 *
 * With `allowUnknown: true` unknown options are skipped and `parseArgs` runs
 * with `strict: false`. Like the old `--key value` loops, an unknown option
 * without `=value` also skips the next token when that is not a flag. Only use
 * it for a script whose old loop tolerated unknown flags.
 *
 * The result also carries the strict parse's `tokens`, for scripts where the
 * order of flags matters (`--check --update`: the last one wins).
 *
 * Usage:
 *   import { parseCliArgs } from "./cli-args.mjs";
 *   const { values, positionals } = parseCliArgs(argv, {
 *     options: { repo: { type: "string" }, help: { type: "boolean", short: "h" } },
 *     unknown: (arg) => `unknown argument: ${arg}`,
 *     missingValue: (flag) => `${flag} needs a value`,
 *   });
 */

import { parseArgs } from "node:util";

/** True for a token `parseArgs` would call option-like: "-x", "--x", not "-". */
function looksLikeOption(value) {
  return value.length > 1 && value.startsWith("-");
}

/**
 * @param {string[]} argv the arguments, without node and the script path
 * @param {object} config
 * @param {Record<string, {type: "string" | "boolean", short?: string, multiple?: boolean}>} config.options
 * @param {boolean} [config.allowPositionals] accept positionals (default false)
 * @param {boolean} [config.allowUnknown] skip unknown options (default false)
 * @param {(arg: string) => string} config.unknown message for an unknown argument
 * @param {(flag: string) => string} [config.missingValue] message for a string
 *   option without a value (default: the `unknown` message)
 * @returns {{ values: Record<string, any>, positionals: string[], tokens: object[] }}
 */
export function parseCliArgs(argv, config) {
  const {
    options,
    allowPositionals = false,
    allowUnknown = false,
    unknown,
    missingValue = unknown,
  } = config;
  const { tokens } = parseArgs({
    args: argv,
    options,
    strict: false,
    allowPositionals: true,
    tokens: true,
  });
  const skipped = new Set();
  tokens.forEach((token, k) => {
    const raw = argv[token.index];
    if (token.kind === "option-terminator") throw new Error(unknown(raw));
    if (token.kind === "positional") {
      if (!allowPositionals && !skipped.has(k)) throw new Error(unknown(raw));
      return;
    }
    const spec = Object.hasOwn(options, token.name) ? options[token.name] : undefined;
    if (!spec) {
      if (!allowUnknown) throw new Error(unknown(raw));
      if (!token.inlineValue && tokens[k + 1]?.kind === "positional") skipped.add(k + 1);
      return;
    }
    if (spec.type === "boolean" && token.inlineValue) throw new Error(unknown(raw));
    if (
      spec.type === "string" &&
      (token.value === undefined || (!token.inlineValue && looksLikeOption(token.value)))
    ) {
      throw new Error(missingValue(token.rawName));
    }
  });
  const parsed = parseArgs({
    args: argv,
    options,
    strict: !allowUnknown,
    allowPositionals: true,
    tokens: true,
  });
  const positionals = parsed.tokens
    .filter((token, k) => token.kind === "positional" && !skipped.has(k))
    .map((token) => token.value);
  return { values: parsed.values, positionals, tokens: parsed.tokens };
}
