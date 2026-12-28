// @vitest-environment node
/**
 * No native tooltips in the Services surfaces (#9821): the service activity
 * panel, the service rows' cut addresses, the tunnel editor and diagram, and
 * the Open connections rows. Every hover hint there goes through the shared
 * `Tooltip` (a cut text through `CutName`'s or `MiddleEllipsis`'s, an off
 * control through the shared `Button`'s `disabledReason`): a native `title=`
 * opens late, in the OS style, never on keyboard focus, never on a disabled
 * button in WebKit, and stacks on a child's own tooltip. `Button` forwards a
 * `title` to the DOM, so a `title=` on it counts as native too. A component's
 * own `title` prop (a dialog's, an empty state's) is fine.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** The folders checked. */
const DIRS = [
  "components/ServiceActivity",
  "components/ServiceListItem",
  "components/TunnelEditor",
  "components/OpenConnections",
];

/** Components that forward `title` to the DOM as a native tooltip. */
const FORWARDING = ["Button"];

/** The native titles of `file`, each prefixed with the file. */
function offendersIn(file: string): string[] {
  return nativeTitles(readFileSync(`${SRC}${file}`, "utf8"), FORWARDING).map(
    (hit) => `${file} ${hit}`
  );
}

describe("Services surfaces: no native tooltips (#9821)", () => {
  const files = DIRS.flatMap(componentSources);

  it("finds the components", () => {
    expect(files).toContain("components/ServiceActivity/ServiceActivity.tsx");
    expect(files).toContain("components/ServiceActivity/ServiceRemedies.tsx");
    expect(files).toContain("components/ServiceListItem/MiddleEllipsis.tsx");
    expect(files).toContain("components/TunnelEditor/TunnelEditor.tsx");
    expect(files).toContain("components/TunnelEditor/TunnelDiagram.tsx");
    expect(files).toContain("components/OpenConnections/ConnectionRow.tsx");
  });

  it("puts no native title= on an element or a Button", () => {
    const offenders = files.flatMap(offendersIn);
    expect(offenders).toEqual([]);
  });
});
