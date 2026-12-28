// @vitest-environment node
/**
 * No native tooltips on the session link notice (#9878): the file editor's
 * banner, the sidebar file browser's line and the transfer view's remote pane
 * draw its buttons from `components/SessionLink`. Their hints go through the
 * shared `Button`'s `tooltip` prop: a native `title=` opens late, in the OS
 * style, and never on keyboard focus. `Button` forwards a `title` to the DOM,
 * and so would the notice's own buttons if they took one, so a `title=` on any
 * of them counts as native too. A component's own `title` prop is fine.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** The notice's own buttons: a `title=` on one would reach the DOM. */
const NOTICE_BUTTONS = ["SessionNewShellButton", "SessionReconnectButton"];

/** Components that forward `title` to the DOM as a native tooltip. */
const FORWARDING = ["Button", ...NOTICE_BUTTONS];

/** The native titles of `file`, each prefixed with the file. */
function offendersIn(file: string): string[] {
  return nativeTitles(readFileSync(`${SRC}${file}`, "utf8"), FORWARDING).map(
    (hit) => `${file} ${hit}`
  );
}

/**
 * A `title=` passed to one of the notice's buttons in `file`. Only those: the
 * rest of a caller's folder is its own guard's (the file editor's, #9873).
 */
function noticeButtonTitlesIn(file: string): string[] {
  return nativeTitles(readFileSync(`${SRC}${file}`, "utf8"), NOTICE_BUTTONS)
    .filter((hit) => NOTICE_BUTTONS.some((name) => hit.includes(`<${name} `)))
    .map((hit) => `${file} ${hit}`);
}

/** The component sources outside the folder that import the notice. */
function callers(): string[] {
  return componentSources("components").filter(
    (file) =>
      !file.startsWith("components/SessionLink/") &&
      readFileSync(`${SRC}${file}`, "utf8").includes("SessionLink/sessionLinkNotice")
  );
}

describe("session link notice: no native tooltips (#9878)", () => {
  const files = componentSources("components/SessionLink");

  it("finds the notice and its callers", () => {
    expect(files).toContain("components/SessionLink/sessionLinkNotice.tsx");
    expect(callers()).toContain("components/FileEditor/EditorLinkBanner.tsx");
  });

  it("puts no native title= on an element, a Button or the notice's buttons", () => {
    expect(files.flatMap(offendersIn)).toEqual([]);
  });

  it("passes no title= to the notice's buttons anywhere they are used", () => {
    expect(callers().flatMap(noticeButtonTitlesIn)).toEqual([]);
  });

  it("catches a title= passed to the notice's own button", () => {
    const caller = [
      "<SessionNewShellButton",
      "  onClick={newShell}",
      '  title="Start a new shell"',
      "/>",
    ].join("\n");
    expect(nativeTitles(caller, FORWARDING)).toEqual(["line 3: <SessionNewShellButton title=…>"]);
  });
});
