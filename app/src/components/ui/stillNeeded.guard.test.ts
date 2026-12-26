// @vitest-environment node
/**
 * Every editor says what Save still needs with the one shared line (#8080):
 * "Still needed: a name, host", built by `ui/stillNeeded.ts` and rendered with
 * links by `ui/StillNeededMessage.tsx`. The automation and schedule editors
 * once said "To save: …" in words of their own (#8085). This guard keeps a
 * second wording or a second rendering from coming back.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

/** Production `.ts`/`.tsx` files under app/src, relative to it. */
function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules" || name === "generated") continue;
      out.push(...productionSources(full));
    } else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) {
      out.push(path.relative(SRC, full).split(path.sep).join("/"));
    }
  }
  return out;
}

const SOURCES = productionSources().map((file) => ({
  file,
  text: readFileSync(path.join(SRC, file), "utf8"),
}));

/** The shared line's own files. */
const SHARED = ["components/ui/stillNeeded.ts", "components/ui/StillNeededMessage.tsx"];

/** The catalog, which only defines the wording. */
const CATALOG = "i18n/catalog.ts";

/**
 * Copy that still says "To save: …" in words of its own, as `file: catalog key`
 * or `file`. Empty since the schedule editor joined the shared line (#8085).
 */
const OWN_WORDING_ALLOWED: string[] = [];

/** The editors whose missing-fields line links each field to it. */
const LINKED_EDITORS = [
  "components/ConnectionEditor/ConnectionEditor.tsx",
  "components/AutomationEditor/AutomationEditorDialog.tsx",
  "components/Schedules/ScheduleEditorDialog.tsx",
];

describe("every editor's still-needed line comes from the shared one (#8080)", () => {
  it("only the shared module fills the line's template", () => {
    const users = SOURCES.filter(
      ({ file, text }) => file !== CATALOG && text.includes('"server.editor.missing"')
    ).map(({ file }) => file);
    expect(users).toEqual(["components/ui/stillNeeded.ts"]);
  });

  it("no editor says what is missing in words of its own", () => {
    const own = SOURCES.flatMap(({ file, text }) =>
      text
        .split("\n")
        .filter((line) => /To save:/.test(line))
        .map((line) => {
          const key = /^\s*"([\w.]+)":/.exec(line)?.[1];
          return key ? `${file}: ${key}` : file;
        })
    );
    expect(own).toEqual(OWN_WORDING_ALLOWED);
  });

  it("the linked line is rendered only by the shared component", () => {
    const offLine = LINKED_EDITORS.filter((file) => {
      const text = SOURCES.find((s) => s.file === file)?.text ?? "";
      return (
        !text.includes('from "@/components/ui/StillNeededMessage"') ||
        !/<StillNeededMessage\b/.test(text)
      );
    });
    expect(offLine).toEqual([]);
    const definers = SOURCES.filter(({ text }) =>
      /export function StillNeededMessage\b/.test(text)
    ).map(({ file }) => file);
    expect(definers).toEqual([SHARED[1]]);
  });
});

describe("every go-to-field link is the shared FieldLink (#9104)", () => {
  it("only FieldLink renders the field link's look", () => {
    const users = SOURCES.filter(({ text }) => text.includes('"ui-field-link"')).map(
      ({ file }) => file
    );
    expect(users).toEqual(["components/ui/FieldLink.tsx"]);
  });

  it("the Still-needed line and a failed Test's 'Go to' both use it", () => {
    const users = [
      "components/ui/StillNeededMessage.tsx",
      "components/ConnectionEditor/TestFailureActions.tsx",
    ].filter((file) => {
      const text = SOURCES.find((s) => s.file === file)?.text ?? "";
      return /<FieldLink\b/.test(text);
    });
    expect(users).toHaveLength(2);
  });
});
