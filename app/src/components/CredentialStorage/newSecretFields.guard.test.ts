// @vitest-environment node
/**
 * One "new secret + confirm" implementation (#8645).
 *
 * Six dialogs asked the user to type a new secret twice, each built by hand:
 * different labels, mismatch timing, hints and wording. They now all render
 * {@link NewSecretFields}. This guard rejects a hand-built confirm pair coming
 * back: a secret input whose label or test id says "confirm" / "repeat",
 * or a hand-written "do not match" message outside the catalog.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

/** The one place allowed to render the confirmation field. */
const ALLOWED = new Set(["components/CredentialStorage/NewSecretFields.tsx"]);

/** Non-test TypeScript sources under `app/src`, as paths relative to it. */
function sources(dir: string = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "node_modules" || name === "test" || name === "__mocks__") continue;
      out.push(...sources(path));
    } else if (
      /\.tsx?$/.test(name) &&
      !/\.(test|spec)\.tsx?$/.test(name) &&
      !/\.d\.ts$/.test(name)
    ) {
      out.push(relative(SRC, path).split("\\").join("/"));
    }
  }
  return out;
}

/** Every JSX element opening tag of a secret input in `text`. */
function secretInputTags(text: string): string[] {
  const tags: string[] = [];
  const open = /<(SecretField|PasswordInput)\b|<(?:Input|input)\b(?=[^>]*type=["']password["'])/g;
  for (const m of text.matchAll(open)) {
    const start = m.index ?? 0;
    // Up to the tag's end: the first `/>` or `>` not inside a `{…}` expression.
    let depth = 0;
    let end = start;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) {
        end = i;
        break;
      }
    }
    tags.push(text.slice(start, end + 1));
  }
  return tags;
}

/** A confirmation field: its label or test id says confirm / repeat / again. */
function isConfirmTag(tag: string): boolean {
  const attrs = /(?:label|aria-label|data-testid)\s*=\s*(\{[^}]*\}|"[^"]*"|'[^']*')/g;
  for (const m of tag.matchAll(attrs)) {
    if (/confirm|repeat|re-?enter|re-?type|again/i.test(m[1])) return true;
  }
  return false;
}

/** A hand-written mismatch message ("The passphrases do not match."). */
function hasHandBuiltMismatch(text: string): boolean {
  return /["'`][^"'`\n]*\b(passwords?|passphrases?|secrets?)\b[^"'`\n]*do(?: not|n['’]t) match/i.test(
    text
  );
}

describe("one new-secret field set (#8645)", () => {
  const files = sources();

  it("scans the app's sources", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files).toContain("components/CredentialStorage/NewSecretFields.tsx");
  });

  it("renders a confirmation field only in NewSecretFields", () => {
    const offenders = files.filter(
      (f) =>
        !ALLOWED.has(f) && secretInputTags(readFileSync(join(SRC, f), "utf8")).some(isConfirmTag)
    );
    expect(offenders).toEqual([]);
  });

  it("words a mismatch only in the catalog", () => {
    const offenders = files.filter(
      (f) => f !== "i18n/catalog.ts" && hasHandBuiltMismatch(readFileSync(join(SRC, f), "utf8"))
    );
    expect(offenders).toEqual([]);
  });

  it("catches a hand-built confirm pair", () => {
    const pair = `
      <SecretField label="Password" value={a} onChange={setA} />
      <SecretField
        label="Confirm password"
        value={b}
        onChange={(e) => setB(e.target.value)}
        data-testid="x-confirm"
      />`;
    expect(secretInputTags(pair).filter(isConfirmTag)).toHaveLength(1);
    expect(
      secretInputTags(`<Input type="password" aria-label="Repeat it" />`).some(isConfirmTag)
    ).toBe(true);
    expect(hasHandBuiltMismatch(`error={m ? "The passphrases do not match." : undefined}`)).toBe(
      true
    );
    expect(isConfirmTag(`<SecretField label="Current master password" value={v} />`)).toBe(false);
  });
});
