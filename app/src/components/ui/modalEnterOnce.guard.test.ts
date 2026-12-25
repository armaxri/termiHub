/**
 * Guard: one Enter submits once (#8651).
 *
 * `Modal` forwards its `onKeyDown` to the dialog content, so a field's key
 * event bubbles up to it. A dialog that passes the same Enter handler to the
 * `Modal` and to a field inside it runs the handler twice per keypress: the
 * sudo prompt burned two of its three attempts on one Enter. Wire Enter in one
 * place only (the field, as the connect and unlock prompts do).
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative } from "path";
import { fileURLToPath } from "url";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function collectTsx(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectTsx(full));
    else if (entry.endsWith(".tsx") && !entry.includes(".test.")) out.push(full);
  }
  return out;
}

/**
 * The handler names passed straight to `onKeyDown={name}` on a `<Modal …>`
 * opening tag. Attributes nested inside braces (e.g. a `footer` element's own
 * buttons) are skipped by tracking brace depth.
 */
function modalKeyHandlers(source: string): string[] {
  const names: string[] = [];
  const tagRe = /<Modal\b/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(source)) !== null) {
    let depth = 0;
    let i = m.index + m[0].length;
    for (; i < source.length; i++) {
      const ch = source[i];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      else if (depth === 0 && ch === ">") break;
      else if (depth === 0 && source.startsWith("onKeyDown={", i)) {
        const hit = /^onKeyDown=\{([A-Za-z_$][\w$]*)\}/.exec(source.slice(i));
        if (hit) names.push(hit[1]);
      }
    }
  }
  return names;
}

const FILES = collectTsx(join(SRC_DIR, "components")).map((full) => ({
  file: relative(SRC_DIR, full).split("\\").join("/"),
  source: readFileSync(full, "utf8"),
}));

describe("modal Enter-once guard (#8651)", () => {
  it("finds a Modal-level handler but not a footer button's", () => {
    const src = `<Modal open onKeyDown={onKey} footer={<Input onKeyDown={other} />}>
      <Input onKeyDown={onKey} />
    </Modal>`;
    expect(modalKeyHandlers(src)).toEqual(["onKey"]);
  });

  it("no dialog passes its Modal's key handler to a field inside it too", () => {
    const offenders = FILES.flatMap(({ file, source }) =>
      modalKeyHandlers(source)
        .filter((name) => source.split(`onKeyDown={${name}}`).length - 1 > 1)
        .map((name) => `${file}: ${name}`)
    );
    expect(offenders, "wire Enter once: on the field, or on the Modal, never both (#8651)").toEqual(
      []
    );
  });
});
