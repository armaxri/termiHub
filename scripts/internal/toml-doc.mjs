// Shared TOML access for the CI policy gates (#7560).
//
// The gates used to read Cargo.toml, Cargo.lock and deny.toml with line
// regexes, which missed valid spellings (dotted keys, multi-line arrays,
// `#` inside strings). They now parse with smol-toml (TOML 1.0) and read the
// resulting tree structurally through these helpers.

// Loaded lazily so a gate that never parses TOML (e.g. the Tauri drift check
// in a job without node_modules) still runs, and a missing install fails with
// a clear instruction instead of ERR_MODULE_NOT_FOUND.
const smolToml = await import("smol-toml").catch((error) => {
  if (error?.code === "ERR_MODULE_NOT_FOUND") return null;
  throw error;
});

/**
 * Parse TOML text into a plain object tree.
 *
 * @param {string} text - TOML document.
 * @returns {Record<string, unknown>} the parsed document.
 * @throws {Error} when the text is not valid TOML, or smol-toml is not installed.
 */
export function parseToml(text) {
  if (smolToml === null) {
    throw new Error(
      "smol-toml is not installed: run `pnpm install --frozen-lockfile` first " +
        "(the CI policy gates parse TOML with it, #7560)"
    );
  }
  return smolToml.parse(text);
}

/**
 * Whether a parsed value is a TOML table (not an array, date or scalar).
 *
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isTable(value) {
  return (
    value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)
  );
}

/**
 * Look up a table by its dotted name, e.g. "workspace.package".
 *
 * Segments are split on `.`, so this only addresses tables whose keys contain
 * no dot themselves — which covers every table the gates read.
 *
 * @param {Record<string, unknown>} doc - parsed document.
 * @param {string} name - dotted table name without brackets.
 * @returns {Record<string, unknown> | null} the table, or null if absent.
 */
export function tableAt(doc, name) {
  let current = doc;
  for (const key of name.split(".")) {
    if (!isTable(current) || !Object.hasOwn(current, key)) return null;
    current = current[key];
  }
  return isTable(current) ? current : null;
}

/**
 * The string entries of a parsed array value (non-strings dropped).
 *
 * @param {unknown} value
 * @returns {string[] | null} the strings, or null when the value is not an array.
 */
export function stringArray(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : null;
}

/**
 * The `[[package]]` entries of a Cargo.lock, as `{ name, version }` pairs.
 * Entries missing either string are skipped.
 *
 * @param {string} lockfile - Cargo.lock text.
 * @returns {{ name: string, version: string }[]}
 */
export function lockPackages(lockfile) {
  const packages = parseToml(lockfile).package;
  if (!Array.isArray(packages)) return [];
  return packages
    .filter(
      (pkg) => isTable(pkg) && typeof pkg.name === "string" && typeof pkg.version === "string"
    )
    .map((pkg) => ({ name: pkg.name, version: pkg.version }));
}
