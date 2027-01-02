// @vitest-environment node
/**
 * Same look = same implementation for fingerprints (#9320). A host-key or
 * certificate fingerprint the user is asked to check is drawn by the shared
 * `FingerprintFact` (glyph, full wrapped value, copy button, copy toast). The
 * known_hosts replace confirm and the refused-key facts once built their own
 * fact rows from a bare `FingerprintText` and dropped the glyph the host-key
 * prompt teaches.
 *
 * The guard lists every production file that renders `<FingerprintText` and
 * requires it to be `FingerprintFact` itself, or an allow-listed surface that
 * draws the glyph in its own layout (a list, not a fact). It also pins the
 * three fact surfaces to `<FingerprintFact`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Files that may render `FingerprintText` outside `FingerprintFact`, and why.
 * Each must still draw `FingerprintGlyph` beside it.
 */
const ALLOWED: Record<string, string> = {
  "components/ui/FingerprintFact.tsx": "the shared fact itself",
  "components/Settings/TrustedIdentityList.tsx":
    "a list row with a forget action per key; draws the same glyph and copy button (#8648, #10126)",
};

/** The surfaces that show a host-key fingerprint as a fact (#9320). */
const FACT_SURFACES = [
  "components/ui/TrustPrompt.tsx",
  "components/SshHostKeyPrompt/KnownHostsReplaceConfirm.tsx",
  "components/Terminal/RefusedHostKeyFacts.tsx",
];

/** Production `.tsx` files under app/src, relative to it. */
function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full));
    } else if (name.endsWith(".tsx") && !/\.test\.tsx$/.test(name)) {
      out.push(path.relative(SRC, full).split(path.sep).join("/"));
    }
  }
  return out;
}

const read = (rel: string) => readFileSync(path.join(SRC, rel), "utf8");

describe("fingerprints render through FingerprintFact (#9320)", () => {
  it("renders FingerprintText only inside FingerprintFact or an allow-listed list", () => {
    const offenders = productionSources().filter(
      (rel) => /<FingerprintText\b/.test(read(rel)) && !(rel in ALLOWED)
    );
    expect(offenders).toEqual([]);
  });

  it("every allow-listed surface still draws the fingerprint glyph", () => {
    for (const rel of Object.keys(ALLOWED)) {
      expect(read(rel), rel).toMatch(/<FingerprintGlyph\b/);
    }
  });

  it("every allow-listed surface copies through the shared copy button (#10126)", () => {
    for (const rel of Object.keys(ALLOWED)) {
      expect(read(rel), rel).toMatch(/<FingerprintCopyButton\b/);
    }
  });

  it("the trust prompt, known_hosts replace confirm and refused-key facts use it", () => {
    for (const rel of FACT_SURFACES) {
      expect(read(rel), rel).toMatch(/<FingerprintFact\b/);
    }
  });
});
