/**
 * #8040: one pane notice. The session-end strip, the view-mode banner, the
 * reconnect strip and the advisory strips had drifted into three look-alike
 * components with copied CSS. These guards keep every notice at the top of a
 * terminal pane on the shared `PaneNotice` (through `TerminalPaneNotice`), so
 * a new notice cannot draw its own strip again.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PANE_DIRS = [here, join(here, "../SplitView")];

/** The one file that may mount a top-of-pane notice itself. */
const WRAPPER = "TerminalPaneNotice.tsx";

/** Every terminal notice; each must render through the wrapper. */
const NOTICES = [
  "TerminalViewModeBanner.tsx",
  "TerminalReconnectStrip.tsx",
  "TerminalDisconnectOverlay.tsx",
  "TerminalPluginExitOverlay.tsx",
  "SerialAdvisoryStrip.tsx",
  "AgentForwardingStrip.tsx",
  "DirectoryFallbackStrip.tsx",
  "AutoLoginFailureStrip.tsx",
  "AgentSetupTabStrip.tsx",
  "TerminalEvictedOverlay.tsx",
];

function sources(ext: string): { file: string; text: string }[] {
  return PANE_DIRS.flatMap((dir) =>
    readdirSync(dir)
      .filter((f) => f.endsWith(ext) && !/\.test\.tsx?$/.test(f))
      .map((f) => ({ file: f, text: readFileSync(join(dir, f), "utf8") }))
  );
}

/** Source without comments, so a comment that names a class does not count. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("one pane notice (#8040)", () => {
  it("every terminal notice renders through TerminalPaneNotice", () => {
    for (const file of NOTICES) {
      const text = readFileSync(join(here, file), "utf8");
      expect(text, file).toContain("<TerminalPaneNotice");
    }
  });

  it("no terminal pane mounts a top notice of its own", () => {
    const offenders = sources(".tsx")
      .filter(({ file }) => file !== WRAPPER)
      .filter(({ text }) => {
        const c = code(text);
        // Publishing the top-notice inset or being a toast keep-clear zone is
        // what a top-of-pane notice does; only the shared notice does it.
        return /useTopNoticeInset\(/.test(c) || /TOAST_AVOID_PROPS|data-toast-avoid/.test(c);
      })
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("no terminal stylesheet draws a strip pinned to the top of the pane", () => {
    const offenders: string[] = [];
    for (const { file, text } of sources(".css")) {
      for (const m of code(text).matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        const body = m[2];
        const pinnedTop =
          /position:\s*absolute/.test(body) &&
          /(^|[\s;])top:\s*0/.test(body) &&
          /(^|[\s;])left:\s*0/.test(body) &&
          /(^|[\s;])right:\s*0/.test(body);
        if (pinnedTop) offenders.push(`${file} ${m[1].trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the drifted per-notice classes are gone", () => {
    const old =
      /terminal-disconnect-strip|terminal-reconnect-strip(?![-\w])|terminal-reconnect-strip__|terminal-view-mode-banner__/;
    const offenders = [...sources(".tsx"), ...sources(".css")]
      .filter(({ text }) => old.test(code(text)))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});
