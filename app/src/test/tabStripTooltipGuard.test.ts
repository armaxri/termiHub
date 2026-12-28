// @vitest-environment node
/**
 * One tooltip system on the tab strip (#9751). A tab, its marks and badges, the
 * "N more" button and the tab-group chips explain themselves through the shared
 * `Tooltip`, never a native `title=`. A native title on the tab showed over its
 * ×, pin and badges as well, on top of their own themed tooltips, so one hover
 * gave two boxes; the status bar was fixed the same way (#8716).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** The tab strip's own components: `components/Terminal/Tab*.tsx`. */
const TAB_STRIP = componentSources("components/Terminal").filter((f) => /\/Tab[^/]*\.tsx$/.test(f));

/** Components drawn inside a tab that live elsewhere. */
const DRAWN_IN_A_TAB = [
  "components/Terminal/BroadcastRoleBadge.tsx",
  "components/Recording/TabRecordingBadge.tsx",
  "components/UnencryptedBadge/UnencryptedBadge.tsx",
];

describe("tab strip: one tooltip system (#9751)", () => {
  const files = [...TAB_STRIP, ...DRAWN_IN_A_TAB];

  it("finds the tab strip's components", () => {
    for (const file of [
      "components/Terminal/Tab.tsx",
      "components/Terminal/TabBar.tsx",
      "components/Terminal/TabListMenu.tsx",
      "components/Terminal/TabStatusMark.tsx",
      "components/Terminal/TabActivityMark.tsx",
      "components/Terminal/TabGroupChips.tsx",
    ]) {
      expect(files).toContain(file);
    }
  });

  it("puts no native title= on any element", () => {
    const offenders = files.flatMap((file) =>
      nativeTitles(readFileSync(`${SRC}${file}`, "utf8")).map((hit) => `${file} ${hit}`)
    );
    expect(offenders).toEqual([]);
  });

  it("names no native title in a props object either", () => {
    // `{ role: "img", "aria-label": label, title: label }` spread on a mark.
    const offenders = files.filter((file) =>
      /"aria-label":\s*\w+,\s*title:/.test(readFileSync(`${SRC}${file}`, "utf8"))
    );
    expect(offenders).toEqual([]);
  });
});
