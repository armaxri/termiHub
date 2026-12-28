// @vitest-environment node
/**
 * Every editor's footer status line is the shared `ModalFootStatus` row
 * (#9665, #9671, #9713): one component, one CSS rule (`.ui-modal__foot-status`),
 * on its own full-width row above the actions.
 *
 * - A class passed to `ModalFootStatus` loads after `ui.css` at the same
 *   specificity: a `flex`, `align-self` or `order` in its own rule overrides the
 *   row and puts the line back beside the buttons (the schedule summary did,
 *   #9665; the service editors' note did, #9713).
 * - No editor draws the row by hand: only `ModalFootStatus` names its class.
 * - Every editor's "Still needed" line is an info `InlineStatus`: one icon.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

/** Production files under app/src with one of the extensions, relative to it. */
function sources(ext: RegExp, dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules" || name === "generated") continue;
      out.push(...sources(ext, full));
    } else if (ext.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) {
      out.push(path.relative(SRC, full).split(path.sep).join("/"));
    }
  }
  return out;
}

const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");
const TSX = sources(/\.tsx?$/).map((file) => ({ file, text: read(file) }));
const CSS = sources(/\.css$/).map((file) => ({ file, text: read(file) }));

/** The BEM classes written in a `<ModalFootStatus …>` opening tag's props. */
function footStatusClasses(): Map<string, string> {
  const found = new Map<string, string>();
  for (const { file, text } of TSX) {
    for (const tag of text.matchAll(/<ModalFootStatus\b([^>]*)>/g)) {
      const className = /className=\{?([\s\S]*)/.exec(tag[1])?.[1] ?? "";
      for (const cls of className.matchAll(/[a-z][\w-]*__[\w-]+/g)) found.set(cls[0], file);
    }
  }
  return found;
}

/** The editors with a footer status line. */
const EDITORS = [
  "components/ConnectionEditor/ConnectionEditor.tsx",
  "components/AutomationEditor/AutomationEditorDialog.tsx",
  "components/Schedules/ScheduleEditorDialog.tsx",
  "components/TunnelEditor/TunnelEditor.tsx",
  "components/ServiceEditor/FileServerEditor.tsx",
  "components/WorkspaceEditor/WorkspaceEditor.tsx",
];

/** The shell the tunnel, file server and workspace editors draw their footer with. */
const SHELL = "components/ServiceEditor/ServiceEditorShell.tsx";

const textOf = (file: string) => TSX.find((s) => s.file === file)?.text ?? "";

describe("every editor's footer status is the shared ModalFootStatus row (#9665, #9713)", () => {
  it("finds the classes the editors give the row", () => {
    expect([...footStatusClasses().keys()]).toEqual(
      expect.arrayContaining([
        "schedule-editor__summary",
        "service-editor__note",
        "connection-editor__status",
      ])
    );
  });

  it("no such class's own rule moves the row back beside the buttons", () => {
    const offenders: string[] = [];
    for (const cls of footStatusClasses().keys()) {
      const rule = new RegExp(`(^|\\n)\\.${cls} \\{([^}]*)\\}`, "g");
      for (const { file, text } of CSS) {
        for (const match of text.matchAll(rule)) {
          const body = match[2];
          if (/(^|\s)(flex(-basis|-grow|-shrink)?|align-self|order):/.test(body)) {
            offenders.push(`${file}: .${cls}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("only ModalFootStatus names the row's class", () => {
    const users = TSX.filter(({ text }) => text.includes("ui-modal__foot-status")).map(
      ({ file }) => file
    );
    expect(users).toEqual(["components/ui/ModalFootStatus.tsx"]);
  });

  it("every editor draws its status line with ModalFootStatus, or through the shell", () => {
    expect(textOf(SHELL)).toMatch(/<ModalFootStatus\b/);
    const off = EDITORS.filter((file) => {
      const text = textOf(file);
      return !/<ModalFootStatus\b/.test(text) && !/<ServiceEditorShell\b/.test(text);
    });
    expect(off).toEqual([]);
  });

  it("every editor's Still needed line carries the info icon", () => {
    const off = EDITORS.filter((file) => {
      const text = textOf(file);
      return !/<StillNeededMessage\b/.test(text) || !/<InlineStatus\b[^>]*kind="info"/.test(text);
    });
    expect(off).toEqual([]);
  });
});
