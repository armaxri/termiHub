/**
 * Guard for the one secret field (#8081).
 *
 * Every password and passphrase prompt renders through `SecretField`: a
 * visible label, no placeholder, show/hide. Only `SecretField` itself and the
 * two schema/editor fields that show a "saved secret" marker in the empty
 * input compose `PasswordInput` directly; no file renders a raw
 * `type="password"` input.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative } from "path";
import { fileURLToPath } from "url";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Files allowed to render `PasswordInput` directly, with the reason. */
const PASSWORD_INPUT_ALLOWED: Record<string, string> = {
  "components/ui/SecretField.tsx": "the shared secret field itself",
  "components/DynamicForm/DynamicField.tsx":
    "schema-driven editor field; the empty input reads 'saved' for a stored secret (#4431)",
  "components/ServiceEditor/FileServerEditor.tsx":
    "service editor field; the empty input reads 'saved' for a stored secret",
};

function collectTsx(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectTsx(full));
    else if (entry.endsWith(".tsx") && !entry.includes(".test.")) out.push(full);
  }
  return out;
}

const FILES = collectTsx(join(SRC_DIR, "components")).map((full) => ({
  file: relative(SRC_DIR, full).split("\\").join("/"),
  source: readFileSync(full, "utf8"),
}));

describe("secret field guard (#8081)", () => {
  it("only SecretField and the allow-listed editor fields render PasswordInput", () => {
    const offenders = FILES.filter(
      ({ file, source }) => source.includes("<PasswordInput") && !(file in PASSWORD_INPUT_ALLOWED)
    ).map(({ file }) => file);
    expect(offenders, "use SecretField from @/components/ui for secret prompts").toEqual([]);
  });

  it("no component renders a raw password input", () => {
    const offenders = FILES.filter(
      ({ file, source }) =>
        file !== "components/PasswordInput/PasswordInput.tsx" &&
        /type=["']password["']/.test(source)
    ).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("the allow-list holds no stale entries", () => {
    const stale = Object.keys(PASSWORD_INPUT_ALLOWED).filter(
      (file) => !FILES.some((f) => f.file === file && f.source.includes("<PasswordInput"))
    );
    expect(stale).toEqual([]);
  });

  it("SecretField declares no placeholder prop", () => {
    const source = FILES.find((f) => f.file === "components/ui/SecretField.tsx")!.source;
    expect(source).not.toMatch(/placeholder\??:/);
    expect(source).not.toMatch(/placeholder=/);
  });
});
