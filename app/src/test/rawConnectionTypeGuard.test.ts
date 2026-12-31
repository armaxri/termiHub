// @vitest-environment node
/**
 * No raw connection type id as visible text (#9945): a connection's kind reads
 * as the palette names it ("SSH", "Local shell", a plugin's display name),
 * through the shared `connectionTypeName` / `useConnectionTypeName`, never as
 * its storage id (`ssh`, `local`, `remote-session`). The guard looks for a
 * type id put straight into JSX text, a template string or a `kind=` prop.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources } from "./nativeTitles";

/** A type id as JSX text, in a template string, or as a row's `kind`. */
const RAW_TYPE = /(?:>\s*|\$|kind=)\{\s*[\w.?]*(?:connectionType|config\.type|sessionType)\s*\}/g;

/** Not yet moved over: the workspace editor's own picker is reworked in #9946. */
const PENDING = new Set(["components/WorkspaceEditor/ConnectionPicker.tsx"]);

/** The raw type ids `file` shows, each as `file:line match`. */
function offendersIn(file: string): string[] {
  const source = readFileSync(`${SRC}${file}`, "utf8");
  return [...source.matchAll(RAW_TYPE)].map((m) => {
    const line = source.slice(0, m.index).split("\n").length;
    return `${file}:${line} ${m[0]}`;
  });
}

describe("No raw connection type ids shown (#9945)", () => {
  const files = componentSources("components");

  it("finds the components", () => {
    expect(files).toContain("components/Automations/ConnectionMultiPicker.tsx");
    expect(files).toContain("components/Terminal/CloseLossList.tsx");
    expect(files).toContain("components/Sidebar/FleetOnboardDialog.tsx");
  });

  it("catches a raw type id", () => {
    const hits = (text: string) => [...text.matchAll(RAW_TYPE)].length;
    expect(hits("<span>{session.connectionType}</span>")).toBe(1);
    expect(hits("label: `${c.name} (${c.config.type})`")).toBe(1);
    expect(hits("kind={conn.config.type}")).toBe(1);
    expect(hits("kind={typeName(conn.config.type)}")).toBe(0);
    expect(hits("<ConnectionTypeIcon type={session.connectionType} />")).toBe(0);
  });

  it("shows every connection type by its display name", () => {
    expect(files.filter((f) => !PENDING.has(f)).flatMap(offendersIn)).toEqual([]);
  });
});
