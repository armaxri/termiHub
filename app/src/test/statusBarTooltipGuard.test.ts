// @vitest-environment node
/**
 * One tooltip system and one menu primitive in the status bar (#8716). Every
 * status-bar item explains itself through the shared `Tooltip` (via
 * `StatusBarTip` or `StatusBarMenu`), never a native `title=` on an element,
 * which looks different and opens after a different delay. Every chip with a
 * menu builds it with `StatusBarMenu`, so chips that look alike behave alike.
 * A component prop named `title` (a dialog's, an empty state's) is fine: only
 * lowercase, intrinsic elements are checked.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** The folders whose components render in the status bar. */
const STATUS_BAR_DIRS = ["components/StatusBar", "components/CredentialStoreIndicator"];

describe("status bar: one tooltip system (#8716)", () => {
  const files = STATUS_BAR_DIRS.flatMap(componentSources);

  it("finds the status-bar components", () => {
    expect(files).toContain("components/StatusBar/StatusBar.tsx");
    expect(files).toContain("components/CredentialStoreIndicator/CredentialStoreIndicator.tsx");
  });

  it("puts no native title= on any element", () => {
    const offenders = files.flatMap((file) =>
      nativeTitles(readFileSync(`${SRC}${file}`, "utf8")).map((hit) => `${file} ${hit}`)
    );
    expect(offenders).toEqual([]);
  });

  it("builds every chip menu with StatusBarMenu", () => {
    const offenders = files.filter(
      (file) =>
        !file.endsWith("/StatusBarMenu.tsx") &&
        /<DropdownMenuRoot\b/.test(readFileSync(`${SRC}${file}`, "utf8"))
    );
    expect(offenders).toEqual([]);
  });

  it("catches a native title and leaves a component's title prop alone", () => {
    expect(nativeTitles('<span\n  className="x"\n  title={tip}\n>')).toEqual([
      "line 3: <span title=…>",
    ]);
    expect(nativeTitles('<Modal open title="Processes">')).toEqual([]);
    expect(nativeTitles("// a native title= is banned\n<b>")).toEqual([]);
  });
});
