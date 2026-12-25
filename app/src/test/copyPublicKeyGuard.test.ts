// @vitest-environment node
/**
 * One "Copy public key" (#8650). Same look = same implementation: every place
 * that offers a public key copies it through `components/CopyPublicKey`
 * (`useCopyPublicKey` + `CopyPublicKeyButton` / `CopyPublicKeyResult`), so the
 * label, the success wording and the failure wording are the same everywhere.
 * A component that reads the public key and writes the clipboard itself again,
 * or spells the label or a result by hand, fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** The one implementation, and the files that define what it uses. */
const OWNERS = new Set([
  "components/CopyPublicKey/useCopyPublicKey.ts",
  "components/CopyPublicKey/CopyPublicKeyButton.tsx",
  "services/api.ts",
  "i18n/catalog.ts",
]);

/** Every non-test source under `dir` (relative to `src/`). */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(`${SRC}${dir}`)) {
    const rel = dir ? `${dir}/${name}` : name;
    if (statSync(`${SRC}${rel}`).isDirectory()) {
      if (name === "node_modules" || name === "test" || name === "__mocks__") continue;
      out.push(...sources(rel));
    } else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) {
      out.push(rel);
    }
  }
  return out;
}

/** What a hand-built copy of a public key looks like. */
const HAND_BUILT: { what: string; pattern: RegExp }[] = [
  { what: "reads the public key itself", pattern: /\breadSshPublicKey\s*\(/ },
  {
    what: "writes a public key to the clipboard itself",
    pattern: /\b(?:writeClipboard\w*|writeText)\s*\([^)]*[pP]ublicKey/,
  },
  {
    what: "spells the button label",
    pattern: /connection\.action\.copyPublicKey|>\s*Copy public key\s*</,
  },
  {
    what: "spells a copy result",
    pattern:
      /connection\.publicKey\.cop(?:ied|yFailed)|["'`]Public key copied|(?:couldn't|could not) copy the public key/i,
  },
];

/** The hand-built copies in `source`, with their line numbers. */
export function handBuiltCopies(source: string): string[] {
  const found: string[] = [];
  source.split("\n").forEach((line, i) => {
    // Prose in a comment names the action; it does not build one.
    if (/^\s*(\*|\/\/|\/\*)/.test(line)) return;
    for (const { what, pattern } of HAND_BUILT) {
      if (pattern.test(line)) found.push(`line ${i + 1}: ${what}`);
    }
  });
  return found;
}

describe("one Copy public key (#8650)", () => {
  it("copies a public key only through components/CopyPublicKey", () => {
    const offenders = sources("")
      .filter((file) => !OWNERS.has(file))
      .flatMap((file) =>
        handBuiltCopies(readFileSync(`${SRC}${file}`, "utf8")).map((hit) => `${file} ${hit}`)
      );
    expect(
      offenders,
      "Use useCopyPublicKey with CopyPublicKeyButton and CopyPublicKeyResult from " +
        "@/components/CopyPublicKey instead of building the copy again"
    ).toEqual([]);
  });

  it("still finds the shared implementation it protects", () => {
    const hook = readFileSync(`${SRC}components/CopyPublicKey/useCopyPublicKey.ts`, "utf8");
    expect(hook).toMatch(/readSshPublicKey\(/);
    expect(hook).toMatch(/connection\.publicKey\.copied/);
    expect(hook).toMatch(/connection\.publicKey\.copyFailed/);
  });

  it("catches a hand-built copy (the guard is not vacuous)", () => {
    const handBuilt = [
      "const handleCopy = async () => {",
      "  try {",
      "    await writeClipboard(await readSshPublicKey(keyPath));",
      '    setStatus({ ok: true, text: "Public key copied to the clipboard." });',
      "  } catch (err) {",
      "    setStatus({ ok: false, text: `Could not copy the public key: ${errorMessage(err)}` });",
      "  }",
      "};",
      "<Button onClick={handleCopy}>",
      "  Copy public key",
      "</Button>",
      "<Button>Copy public key</Button>",
      "await writeText(result.publicKey);",
    ].join("\n");
    expect(handBuiltCopies(handBuilt)).toEqual([
      "line 3: reads the public key itself",
      "line 3: writes a public key to the clipboard itself",
      "line 4: spells a copy result",
      "line 6: spells a copy result",
      "line 12: spells the button label",
      "line 13: writes a public key to the clipboard itself",
    ]);
  });

  it("lets a comment name the action", () => {
    expect(handBuiltCopies(' * "Copy public key" under the Key path field.')).toEqual([]);
    expect(handBuiltCopies("// Copy public key shows once, beside the hint.")).toEqual([]);
    // An instruction to copy it is not a copy result (Install's no-shell detail).
    expect(handBuiltCopies('  detail: "Copy the public key and add it by hand.",')).toEqual([]);
  });
});
