/**
 * #8872: file paths in SSH and agent tabs, and folder paths. A remote tab's
 * path resolves against the cwd its shell reports, is checked through the
 * session's own file access and opens there; a folder path opens the file
 * browser at that folder.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ILink, Terminal as XTerm } from "@xterm/xterm";

const { localStat, sessionStat, openEditorTab, showSidebarView, tabCwds } = vi.hoisted(() => ({
  localStat: vi.fn(),
  sessionStat: vi.fn(),
  openEditorTab: vi.fn(),
  showSidebarView: vi.fn(),
  tabCwds: {} as Record<string, string>,
}));

vi.mock("@/services/api", () => ({
  localStat,
  sessionStat,
  getHomeDir: vi.fn(() => Promise.resolve("/Users/me")),
}));
vi.mock("@/store/appStore", () => ({
  useAppStore: { getState: () => ({ openEditorTab, tabCwds }) },
}));
vi.mock("@/services/sidebarFocus", () => ({ showSidebarView }));
vi.mock("@/components/ui", () => ({ toast: { failure: vi.fn() } }));
vi.mock("@/utils/platform", () => ({ isWindows: () => false, isMac: () => true }));

import {
  clearPathStatCache,
  createPathLinkProvider,
  fileTargetFromUri,
  openTerminalFileTarget,
  osc8LinkAllowed,
  pathLinkContextFor,
  rememberTabHost,
  forgetTabHost,
  revealTerminalFileTarget,
} from "./terminalPathLinks";
import { resolveTerminalPath, type PathLinkContext } from "./terminalPathMatch";
import { editorRevealKey, takeEditorReveal } from "@/components/FileEditor/editorReveal";
import {
  activeFileBrowserReveal,
  clearFileBrowserReveal,
  useFileBrowserRevealStore,
} from "@/store/fileBrowserRevealStore";
import type { ConnectionConfig } from "@/types/terminal";

const SSH_CONFIG = { type: "ssh", config: { host: "build" } } as unknown as ConnectionConfig;
const AGENT_CONFIG = {
  type: "remote-session",
  config: { agentId: "a1", sessionType: "shell" },
} as unknown as ConnectionConfig;
const SESSION = { sessionId: "ssh-1", connectionType: "ssh" } as const;
const REMOTE: PathLinkContext = {
  flavor: "remote",
  cwd: "/srv/app",
  home: null,
  session: SESSION,
  tabId: "t1",
};

/** A fake one-row-per-line terminal. */
function fakeTerm(rows: string[]): XTerm {
  const cols = 60;
  const lineAt = (i: number) => {
    const text = rows[i];
    if (text === undefined) return undefined;
    return {
      isWrapped: false,
      getCell: (x: number) =>
        x < cols ? { getChars: () => text[x] ?? "", getWidth: () => 1 } : undefined,
    };
  };
  return { cols, buffer: { active: { getLine: lineAt } } } as unknown as XTerm;
}

function provide(rows: string[], ctx: PathLinkContext | null): Promise<ILink[] | undefined> {
  const provider = createPathLinkProvider(fakeTerm(rows), () => ctx, { activate: vi.fn() });
  return new Promise((resolve) => provider.provideLinks(1, resolve));
}

beforeEach(() => {
  localStat.mockReset();
  sessionStat.mockReset();
  openEditorTab.mockReset();
  showSidebarView.mockReset();
  clearPathStatCache();
  clearFileBrowserReveal();
  for (const k of Object.keys(tabCwds)) delete tabCwds[k];
});

describe("pathLinkContextFor in SSH and agent tabs", () => {
  it("gives an SSH tab a remote context with its session and remote cwd", () => {
    tabCwds["t1"] = "/srv/app";
    expect(pathLinkContextFor("t1", SSH_CONFIG, "ssh-1")).toEqual({
      flavor: "remote",
      cwd: "/srv/app",
      home: null,
      session: { sessionId: "ssh-1", connectionType: "ssh" },
      tabId: "t1",
    });
  });

  it("gives an agent tab a remote context", () => {
    expect(pathLinkContextFor("t2", AGENT_CONFIG, "agent-s1")).toMatchObject({
      flavor: "remote",
      cwd: null,
      session: { sessionId: "agent-s1", connectionType: "remote-session" },
    });
  });

  it("has no context before the session exists", () => {
    expect(pathLinkContextFor("t1", SSH_CONFIG, null)).toBeNull();
  });
});

describe("resolveTerminalPath in a remote tab", () => {
  it("resolves a relative path against the remote cwd", () => {
    expect(resolveTerminalPath("src/main.rs", REMOTE)).toBe("/srv/app/src/main.rs");
    expect(resolveTerminalPath("../lib/x.py", REMOTE)).toBe("/srv/lib/x.py");
  });

  it("links only absolute paths while the remote cwd is unknown", () => {
    const noCwd = { ...REMOTE, cwd: null };
    expect(resolveTerminalPath("src/main.rs", noCwd)).toBeNull();
    expect(resolveTerminalPath("/etc/nginx/nginx.conf", noCwd)).toBe("/etc/nginx/nginx.conf");
  });

  it("does not guess the remote home", () => {
    expect(resolveTerminalPath("~/notes.md", REMOTE)).toBeNull();
  });
});

describe("the link provider in a remote tab", () => {
  it("links an absolute path checked through the SSH session, never the local disk", async () => {
    sessionStat.mockResolvedValue({ isDirectory: false });
    const links = await provide(["error in /etc/app/config.toml:3:9"], {
      ...REMOTE,
      cwd: null,
    });
    expect(links).toHaveLength(1);
    expect(links![0].text).toBe("/etc/app/config.toml:3:9");
    expect(sessionStat).toHaveBeenCalledWith("ssh-1", "/etc/app/config.toml");
    expect(localStat).not.toHaveBeenCalled();
  });

  it("links a relative path resolved against the remote cwd", async () => {
    sessionStat.mockImplementation(async (_id: string, path: string) => {
      if (path === "/srv/app/src/main.rs") return { isDirectory: false };
      throw new Error("no such file");
    });
    const links = await provide(["  --> src/main.rs:42:7"], REMOTE);
    expect(links).toHaveLength(1);
    expect(sessionStat).toHaveBeenCalledWith("ssh-1", "/srv/app/src/main.rs");
  });

  it("links a folder", async () => {
    sessionStat.mockResolvedValue({ isDirectory: true });
    const links = await provide(["cd /var/log/nginx"], REMOTE);
    expect(links?.[0].text).toBe("/var/log/nginx");
  });

  it("keeps a session's stat apart from the same path on this machine", async () => {
    localStat.mockResolvedValue({ isDirectory: false });
    sessionStat.mockRejectedValue(new Error("no such file"));
    const local: PathLinkContext = { flavor: "posix", cwd: "/srv/app", home: null };
    expect(await provide(["/srv/app/a.rs"], local)).toHaveLength(1);
    expect(await provide(["/srv/app/a.rs"], REMOTE)).toBeUndefined();
  });
});

describe("opening a remote path", () => {
  it("opens the file through the SSH session at line:col", async () => {
    sessionStat.mockResolvedValue({ isDirectory: false });
    const opened = await openTerminalFileTarget({
      path: "/srv/app/src/main.rs",
      line: 42,
      col: 7,
      session: SESSION,
      tabId: "t1",
    });
    expect(opened).toBe(true);
    expect(openEditorTab).toHaveBeenCalledWith("/srv/app/src/main.rs", true, null, SESSION);
    expect(takeEditorReveal(editorRevealKey("/srv/app/src/main.rs", "ssh-1"))).toEqual({
      line: 42,
      col: 7,
    });
    // A local editor of the same path does not take the remote request.
    expect(takeEditorReveal("/srv/app/src/main.rs")).toBeNull();
  });
});

describe("folders open the file browser there", () => {
  it("opens the file browser at a remote folder instead of the editor", async () => {
    tabCwds["t1"] = "/srv/app";
    sessionStat.mockResolvedValue({ isDirectory: true });
    expect(await openTerminalFileTarget({ path: "/var/log", session: SESSION, tabId: "t1" })).toBe(
      true
    );
    expect(openEditorTab).not.toHaveBeenCalled();
    expect(showSidebarView).toHaveBeenCalledWith("files");
    expect(useFileBrowserRevealStore.getState().request).toMatchObject({
      tabId: "t1",
      path: "/var/log",
      cwd: "/srv/app",
    });
  });

  it("opens the file browser at a local folder", async () => {
    localStat.mockResolvedValue({ isDirectory: true });
    expect(await openTerminalFileTarget({ path: "/work/repo/src", tabId: "t3" })).toBe(true);
    expect(useFileBrowserRevealStore.getState().request?.path).toBe("/work/repo/src");
  });

  it("reveals a file's folder and a folder itself", () => {
    revealTerminalFileTarget({ path: "/srv/app/src/main.rs", kind: "file", tabId: "t1" });
    expect(useFileBrowserRevealStore.getState().request?.path).toBe("/srv/app/src");
    revealTerminalFileTarget({ path: "/srv/app/src", kind: "dir", tabId: "t1" });
    expect(useFileBrowserRevealStore.getState().request?.path).toBe("/srv/app/src");
    expect(useFileBrowserRevealStore.getState().request?.seq).toBe(2);
  });

  it("honours a reveal only while its tab is active and its cwd unchanged", () => {
    const request = { tabId: "t1", path: "/var/log", cwd: "/srv/app", seq: 1 };
    expect(activeFileBrowserReveal(request, "t1", "/srv/app")).toBe(request);
    expect(activeFileBrowserReveal(request, "t2", "/srv/app")).toBeNull();
    expect(activeFileBrowserReveal(request, "t1", "/srv")).toBeNull();
    expect(activeFileBrowserReveal(null, "t1", "/srv/app")).toBeNull();
  });
});

describe("OSC 8 file:// links in a remote tab", () => {
  it("accepts the host the remote shell reports in OSC 7 and opens through the session", () => {
    rememberTabHost("t1", "file://build-01/srv/app");
    const target = fileTargetFromUri("file://build-01/srv/app/README.md", "t1", REMOTE);
    expect(target).toEqual({ path: "/srv/app/README.md", session: SESSION, tabId: "t1" });
    expect(osc8LinkAllowed("file://build-01/srv/app", "t1", REMOTE)).toBe(true);
    expect(osc8LinkAllowed("file://other-host/srv/app", "t1", REMOTE)).toBe(false);
    expect(fileTargetFromUri("file:///C:/x.txt", "t1", REMOTE)).toBeNull();
    forgetTabHost("t1");
  });
});
