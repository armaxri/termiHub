/**
 * #8834: file paths in terminal output open in termiHub's editor. Covers the
 * path matcher (`:line:col`, `(line,col)`, Windows paths, quotes/parens), the
 * resolution against the tab's working directory, the lazy existence check,
 * opening at line:col, and OSC 8 `file://` links.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ILink, Terminal as XTerm } from "@xterm/xterm";

const { localStat, getHomeDir, openEditorTab, failure, tabCwds } = vi.hoisted(() => ({
  localStat: vi.fn(),
  getHomeDir: vi.fn(() => Promise.resolve("/Users/me")),
  openEditorTab: vi.fn(),
  failure: vi.fn(),
  tabCwds: {} as Record<string, string>,
}));

vi.mock("@/services/api", () => ({ localStat, getHomeDir }));
vi.mock("@/store/appStore", () => ({
  useAppStore: { getState: () => ({ openEditorTab, tabCwds }) },
}));
vi.mock("@/components/ui", () => ({ toast: { failure } }));

const platform = vi.hoisted(() => ({ windows: false }));
vi.mock("@/utils/platform", () => ({
  isWindows: () => platform.windows,
  isMac: () => !platform.windows,
}));

import {
  clearPathStatCache,
  createPathLinkProvider,
  fileTargetFromUri,
  isLocalFileHost,
  openTerminalFileTarget,
  osc8LinkAllowed,
  pathLinkContextFor,
  rememberTabHost,
  forgetTabHost,
  statPathKind,
} from "./terminalPathLinks";
import { findPathCandidates, resolveTerminalPath, type PathLinkContext } from "./terminalPathMatch";
import { subscribeEditorReveal, takeEditorReveal } from "@/components/FileEditor/editorReveal";

const POSIX: PathLinkContext = { flavor: "posix", cwd: "/work/repo", home: "/Users/me" };
const WIN: PathLinkContext = { flavor: "windows", cwd: "C:\\work\\repo", home: "C:\\Users\\me" };
const WSL: PathLinkContext = {
  flavor: "wsl",
  cwd: "/home/me/repo",
  home: null,
  distro: "Ubuntu",
};

function paths(text: string) {
  return findPathCandidates(text).map((c) => ({
    path: c.path,
    line: c.line,
    col: c.col,
    linked: text.slice(c.start, c.end),
  }));
}

beforeEach(() => {
  localStat.mockReset();
  openEditorTab.mockReset();
  failure.mockReset();
  clearPathStatCache();
  for (const k of Object.keys(tabCwds)) delete tabCwds[k];
  platform.windows = false;
});

describe("findPathCandidates", () => {
  it("reads :line:col after a path and links the suffix too", () => {
    expect(paths("  --> src/main.rs:42:7")).toEqual([
      { path: "src/main.rs", line: 42, col: 7, linked: "src/main.rs:42:7" },
    ]);
  });

  it("reads grep -n hits (:line) and a bare file name with an extension", () => {
    expect(paths("main.go:12: func main() {")).toEqual([
      { path: "main.go", line: 12, col: undefined, linked: "main.go:12" },
    ]);
  });

  it("reads tsc's (line,col) form", () => {
    expect(paths("app/src/foo.ts(12,5): error TS2322")).toEqual([
      { path: "app/src/foo.ts", line: 12, col: 5, linked: "app/src/foo.ts(12,5)" },
    ]);
  });

  it('reads Python\'s File "x.py", line 12 and leaves the quotes out', () => {
    expect(paths('  File "/srv/app/main.py", line 12, in <module>')).toEqual([
      { path: "/srv/app/main.py", line: 12, col: undefined, linked: "/srv/app/main.py" },
    ]);
  });

  it("trims parentheses around a stack-trace path", () => {
    expect(paths("    at run (/Users/me/app/index.js:10:5)")).toEqual([
      { path: "/Users/me/app/index.js", line: 10, col: 5, linked: "/Users/me/app/index.js:10:5" },
    ]);
  });

  it("trims a sentence's trailing dot and surrounding quotes", () => {
    expect(paths("see 'docs/guide.md'.").map((p) => p.path)).toEqual(["docs/guide.md"]);
    expect(paths("wrote ./build/out.log.").map((p) => p.path)).toEqual(["./build/out.log"]);
  });

  it("reads Windows drive and UNC paths", () => {
    expect(paths("C:\\work\\repo\\src\\lib.rs:3:1")).toEqual([
      {
        path: "C:\\work\\repo\\src\\lib.rs",
        line: 3,
        col: 1,
        linked: "C:\\work\\repo\\src\\lib.rs:3:1",
      },
    ]);
    expect(paths("open \\\\server\\share\\a.txt").map((p) => p.path)).toEqual([
      "\\\\server\\share\\a.txt",
    ]);
  });

  it("skips URLs, scp targets, plain words, numbers and times", () => {
    expect(paths("https://example.com/a/b.html")).toEqual([]);
    expect(paths("me@host:/etc/hosts")).toEqual([]);
    expect(paths("hello world 1.2.3 at 12:30:45")).toEqual([]);
  });

  it("reads git status paths", () => {
    expect(paths("\tmodified:   app/src/a.ts").map((p) => p.path)).toEqual(["app/src/a.ts"]);
  });
});

describe("resolveTerminalPath", () => {
  it("resolves a relative path against the tab's working directory", () => {
    expect(resolveTerminalPath("src/main.rs", POSIX)).toBe("/work/repo/src/main.rs");
    expect(resolveTerminalPath("../other/x.ts", POSIX)).toBe("/work/other/x.ts");
    expect(resolveTerminalPath("./build/out.log", POSIX)).toBe("/work/repo/build/out.log");
  });

  it("keeps an absolute path and expands ~/", () => {
    expect(resolveTerminalPath("/etc/hosts", POSIX)).toBe("/etc/hosts");
    expect(resolveTerminalPath("~/notes.md", POSIX)).toBe("/Users/me/notes.md");
  });

  it("gives up on a relative path when the working directory is unknown", () => {
    expect(resolveTerminalPath("src/main.rs", { ...POSIX, cwd: null })).toBeNull();
  });

  it("does not read a Windows path in a POSIX shell", () => {
    expect(resolveTerminalPath("C:\\x\\y.rs", POSIX)).toBeNull();
  });

  it("resolves Windows paths against a Windows working directory", () => {
    expect(resolveTerminalPath("src\\lib.rs", WIN)).toBe("C:\\work\\repo\\src\\lib.rs");
    expect(resolveTerminalPath("src/lib.rs", WIN)).toBe("C:\\work\\repo\\src\\lib.rs");
    expect(resolveTerminalPath("D:/data/a.txt", WIN)).toBe("D:\\data\\a.txt");
    expect(resolveTerminalPath("..\\up.txt", WIN)).toBe("C:\\work\\up.txt");
  });

  it("maps WSL paths to the distro's share or the Windows drive", () => {
    expect(resolveTerminalPath("src/main.rs", WSL)).toBe("//wsl$/Ubuntu/home/me/repo/src/main.rs");
    expect(resolveTerminalPath("/mnt/c/Users/me/a.txt", WSL)).toBe("C:/Users/me/a.txt");
  });
});

describe("pathLinkContextFor", () => {
  it("gives local tabs the tracked cwd and refuses SSH tabs", () => {
    tabCwds["t1"] = "/work/repo";
    expect(pathLinkContextFor("t1", { type: "local", config: {} })?.cwd).toBe("/work/repo");
    expect(pathLinkContextFor("t1", { type: "local", config: {} })?.flavor).toBe("posix");
    expect(pathLinkContextFor("t1", { type: "ssh", config: { host: "h" } } as never)).toBeNull();
  });

  it("reads a WSL tab's distro", () => {
    const ctx = pathLinkContextFor("t1", {
      type: "wsl",
      config: { distribution: "Debian" },
    } as never);
    expect(ctx).toMatchObject({ flavor: "wsl", distro: "Debian" });
  });
});

describe("statPathKind", () => {
  it("caches a result and shares a check already running", async () => {
    localStat.mockResolvedValue({ isDirectory: false });
    const [a, b] = await Promise.all([statPathKind("/a"), statPathKind("/a")]);
    expect([a, b]).toEqual(["file", "file"]);
    expect(await statPathKind("/a")).toBe("file");
    expect(localStat).toHaveBeenCalledTimes(1);
  });

  it("reads a failed stat as missing and a folder as a folder", async () => {
    localStat.mockRejectedValueOnce(new Error("nope"));
    localStat.mockResolvedValueOnce({ isDirectory: true });
    expect(await statPathKind("/gone")).toBe("missing");
    expect(await statPathKind("/dir")).toBe("dir");
  });

  it("runs at most four stats at once", async () => {
    let live = 0;
    let peak = 0;
    localStat.mockImplementation(async () => {
      live++;
      peak = Math.max(peak, live);
      for (let i = 0; i < 3; i++) await Promise.resolve();
      live--;
      return { isDirectory: false };
    });
    await Promise.all(Array.from({ length: 10 }, (_, i) => statPathKind(`/f${i}`)));
    expect(peak).toBeLessThanOrEqual(4);
    expect(localStat).toHaveBeenCalledTimes(10);
  });
});

describe("openTerminalFileTarget", () => {
  it("opens the file in the editor at line:col, never the OS opener", async () => {
    localStat.mockResolvedValue({ isDirectory: false });
    const seen: unknown[] = [];
    const off = subscribeEditorReveal("/work/repo/src/main.rs", (t) => {
      seen.push(t);
      return true;
    });
    expect(await openTerminalFileTarget({ path: "/work/repo/src/main.rs", line: 42, col: 7 })).toBe(
      true
    );
    off();
    expect(openEditorTab).toHaveBeenCalledWith("/work/repo/src/main.rs", false);
    expect(seen).toEqual([{ line: 42, col: 7 }]);
  });

  it("keeps the position for an editor that mounts later", async () => {
    localStat.mockResolvedValue({ isDirectory: false });
    await openTerminalFileTarget({ path: "/a/b.ts", line: 3 });
    expect(takeEditorReveal("/a/b.ts")).toEqual({ line: 3, col: undefined });
  });

  it("says so instead of opening a missing file or a folder", async () => {
    localStat.mockRejectedValueOnce(new Error("ENOENT"));
    expect(await openTerminalFileTarget({ path: "/gone.txt" })).toBe(false);
    localStat.mockResolvedValueOnce({ isDirectory: true });
    expect(await openTerminalFileTarget({ path: "/dir" })).toBe(false);
    expect(openEditorTab).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledTimes(2);
  });
});

describe("OSC 8 file:// links", () => {
  it("accepts no host, localhost and the tab's own OSC 7 host", () => {
    rememberTabHost("t1", "file://my-mac.local/Users/me");
    expect(isLocalFileHost("t1", "")).toBe(true);
    expect(isLocalFileHost("t1", "localhost")).toBe(true);
    expect(isLocalFileHost("t1", "MY-MAC.local")).toBe(true);
    expect(isLocalFileHost("t1", "build-server")).toBe(false);
    forgetTabHost("t1");
    expect(isLocalFileHost("t1", "my-mac.local")).toBe(false);
  });

  it("reads the path and a #L12 position", () => {
    expect(fileTargetFromUri("file:///work/repo/a%20b.rs#L12", "t1", POSIX)).toEqual({
      path: "/work/repo/a b.rs",
      line: 12,
    });
  });

  it("maps a WSL file link to the distro share and a Windows one to its drive", () => {
    expect(fileTargetFromUri("file:///home/me/x.txt", "t1", WSL)?.path).toBe(
      "//wsl$/Ubuntu/home/me/x.txt"
    );
    expect(fileTargetFromUri("file:///C:/work/x.txt", "t1", WIN)?.path).toBe("C:\\work\\x.txt");
  });

  it("leaves another host's link and an SSH tab's link alone", () => {
    expect(fileTargetFromUri("file://other/etc/hosts", "t1", POSIX)).toBeNull();
    expect(fileTargetFromUri("file:///etc/hosts", "t1", null)).toBeNull();
  });

  it("lets web links through and keeps unknown schemes and foreign files plain", () => {
    expect(osc8LinkAllowed("https://example.com", "t1", POSIX)).toBe(true);
    expect(osc8LinkAllowed("file:///etc/hosts", "t1", POSIX)).toBe(true);
    expect(osc8LinkAllowed("file://other/etc/hosts", "t1", POSIX)).toBe(false);
    expect(osc8LinkAllowed("file:///etc/hosts", "t1", null)).toBe(false);
    expect(osc8LinkAllowed("javascript:alert(1)", "t1", POSIX)).toBe(false);
    expect(osc8LinkAllowed("mailto:a@b.c", "t1", POSIX)).toBe(false);
  });
});

/** A fake terminal whose buffer holds `rows` (no wrapping unless `wrapped`). */
function fakeTerm(rows: string[], wrapped: boolean[] = []): XTerm {
  const cols = 40;
  const lineAt = (i: number) => {
    const text = rows[i];
    if (text === undefined) return undefined;
    return {
      isWrapped: wrapped[i] ?? false,
      getCell: (x: number) =>
        x < cols ? { getChars: () => text[x] ?? "", getWidth: () => 1 } : undefined,
    };
  };
  return { cols, buffer: { active: { getLine: lineAt } } } as unknown as XTerm;
}

function provide(term: XTerm, y: number, ctx: PathLinkContext | null) {
  const activate = vi.fn();
  const provider = createPathLinkProvider(term, () => ctx, { activate });
  return {
    activate,
    links: new Promise<ILink[] | undefined>((resolve) => provider.provideLinks(y, resolve)),
  };
}

describe("createPathLinkProvider", () => {
  it("links only paths that exist, with the cell range of the path and suffix", async () => {
    localStat.mockImplementation(async (p: string) => {
      if (p === "/work/repo/src/main.rs") return { isDirectory: false };
      throw new Error("ENOENT");
    });
    const { links, activate } = provide(fakeTerm(["err src/main.rs:4:2 and nope/x.rs"]), 1, POSIX);
    const result = await links;
    expect(result).toHaveLength(1);
    expect(result![0].text).toBe("src/main.rs:4:2");
    expect(result![0].range).toEqual({ start: { x: 5, y: 1 }, end: { x: 19, y: 1 } });
    expect(result![0].decorations).toEqual({ pointerCursor: true, underline: true });
    result![0].activate(new MouseEvent("click"), result![0].text);
    expect(activate).toHaveBeenCalledWith(
      expect.any(MouseEvent),
      { path: "/work/repo/src/main.rs", line: 4, col: 2 },
      "src/main.rs:4:2"
    );
  });

  it("does not link a folder", async () => {
    localStat.mockResolvedValue({ isDirectory: true });
    expect(await provide(fakeTerm(["see src/"]), 1, POSIX).links).toBeUndefined();
  });

  it("reads nothing and stats nothing in a tab without path links", async () => {
    expect(await provide(fakeTerm(["src/main.rs"]), 1, null).links).toBeUndefined();
    expect(localStat).not.toHaveBeenCalled();
  });

  it("follows a path that wraps onto the next row", async () => {
    localStat.mockResolvedValue({ isDirectory: false });
    // 31 + 1 + 8 = 40 cells: the path breaks exactly at the row end.
    const row0 = "y".repeat(31) + " src/a/b/";
    const wrappedTerm = fakeTerm([row0, "c.ts:9"], [false, true]);
    const result = await provide(wrappedTerm, 2, POSIX).links;
    expect(result?.[0].text).toBe("src/a/b/c.ts:9");
    expect(result?.[0].range).toEqual({ start: { x: 33, y: 1 }, end: { x: 6, y: 2 } });
  });
});
