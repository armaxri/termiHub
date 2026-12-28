// @vitest-environment node
/**
 * One tooltip system on the remote desktop toolbar (#9770). Every control, the
 * host label and the keyboard hint explain themselves through the shared
 * `Tooltip`, never a native `title=`: a native title looks different, opens
 * late and never on keyboard focus. The tab strip (#9751) and the status bar
 * (#8716) are kept the same way.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** The toolbar's components: `components/RemoteDesktop/RemoteDesktopToolbar*.tsx`. */
const TOOLBAR = componentSources("components/RemoteDesktop").filter((f) =>
  /\/RemoteDesktopToolbar[^/]*\.tsx$/.test(f)
);

describe("remote desktop toolbar: one tooltip system (#9770)", () => {
  it("finds the toolbar's components", () => {
    expect(TOOLBAR).toContain("components/RemoteDesktop/RemoteDesktopToolbar.tsx");
    expect(TOOLBAR).toContain("components/RemoteDesktop/RemoteDesktopToolbarHint.tsx");
  });

  it("puts no native title= on any element", () => {
    const offenders = TOOLBAR.flatMap((file) =>
      nativeTitles(readFileSync(`${SRC}${file}`, "utf8")).map((hit) => `${file} ${hit}`)
    );
    expect(offenders).toEqual([]);
  });
});
