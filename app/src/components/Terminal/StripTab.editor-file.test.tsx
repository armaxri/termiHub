/**
 * #9234: an editor tab says where its file is. The tooltip names the full
 * path (and the host of a remote file), and the tab menu offers Reveal in
 * file browser and Copy path, the words and actions of the file browser's and
 * a terminal path link's items.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { StripTab, type StripTabActions } from "./StripTab";
import { tabMenuCapabilities } from "./tabMenuCapabilities";
import { editorTabTooltip } from "./editorTabFile";
import { TooltipProvider } from "@/components/ui";
import { clearFileBrowserReveal, useFileBrowserRevealStore } from "@/store/fileBrowserRevealStore";
import type { EditorTabMeta, TerminalTab } from "@/types/terminal";

const { showSidebarView } = vi.hoisted(() => ({ showSidebarView: vi.fn() }));
vi.mock("@/services/sidebarFocus", () => ({ showSidebarView }));

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

const LOCAL: EditorTabMeta = { filePath: "/home/me/project/config.yaml", isRemote: false };
const REMOTE: EditorTabMeta = {
  filePath: "/etc/nginx/nginx.conf",
  isRemote: true,
  sessionBrowser: { sessionId: "sess-9", connectionType: "ssh" },
  sessionKey: "session:term-1",
};

function editorTab(meta: EditorTabMeta, extra: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: "t1",
    sessionId: null,
    title: meta.filePath.split("/").pop()!,
    connectionType: "local",
    contentType: "editor",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    // A background tab: Reveal in file browser shows it first.
    isActive: false,
    editorMeta: meta,
    ...extra,
  };
}

function makeActions(): StripTabActions {
  const handler = new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
    get: (target, key: string) => (target[key] ??= vi.fn()),
  });
  return handler as unknown as StripTabActions;
}

let root: Root | null = null;

function renderStripTab(tab: TerminalTab, actions: StripTabActions, fileHost?: string) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => {
    root!.render(
      <TooltipProvider delayDuration={0}>
        <StripTab
          tab={tab}
          actions={actions}
          index={0}
          count={2}
          pinnedCount={0}
          liveSession={false}
          horizontalScrolling={false}
          isDirty={false}
          windows={[]}
          currentWindowLabel="main"
          displayTitle={tab.title}
          otherTitles=""
          fileHost={fileHost}
          isRecording={false}
          runningAutomation={null}
          controlledByWindow={null}
          moveTargets={[]}
        />
      </TooltipProvider>
    );
  });
}

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function openMenu() {
  act(() => {
    q("tab-t1")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
}

function click(id: string) {
  act(() => {
    q(id)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(() => {
  clearFileBrowserReveal();
  showSidebarView.mockClear();
  vi.mocked(writeText).mockClear();
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("editor tab tooltip (#9234)", () => {
  it("names a local file's full path", () => {
    renderStripTab(editorTab(LOCAL), makeActions());
    expect(q("tab-t1")!.getAttribute("data-tooltip")).toBe("/home/me/project/config.yaml");
  });

  it("names a remote file's full path and its host", () => {
    renderStripTab(editorTab(REMOTE), makeActions(), "admin@web-01");
    expect(q("tab-t1")!.getAttribute("data-tooltip")).toBe("/etc/nginx/nginx.conf on admin@web-01");
  });

  it("keeps a renamed tab's title above the path", () => {
    expect(editorTabTooltip("Main config", LOCAL, undefined)).toBe(
      "Main config\n/home/me/project/config.yaml"
    );
    // The session qualifier of a title collision (#1640) is the host already.
    expect(editorTabTooltip("nginx.conf — web", REMOTE, "web")).toBe(
      "/etc/nginx/nginx.conf on web"
    );
  });
});

describe("editor tab menu: Copy path and Reveal in file browser (#9234)", () => {
  it("offers both in the tab's own section, before the tab-management items", () => {
    renderStripTab(editorTab(LOCAL), makeActions());
    openMenu();
    const reveal = q("tab-context-reveal-in-file-browser");
    const copy = q("tab-context-copy-path");
    expect(reveal!.textContent).toContain("Reveal in file browser");
    expect(copy!.textContent).toContain("Copy path");
    const color = q("tab-context-set-color")!;
    expect(copy!.compareDocumentPosition(color) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([
    ["local", LOCAL],
    ["remote", REMOTE],
  ] as const)("Copy path copies the %s file's full path", async (_kind, meta) => {
    renderStripTab(editorTab(meta), makeActions());
    openMenu();
    click("tab-context-copy-path");
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(meta.filePath));
  });

  it.each([
    ["local", LOCAL, "/home/me/project", "config.yaml"],
    ["remote", REMOTE, "/etc/nginx", "nginx.conf"],
  ] as const)(
    "Reveal in file browser shows the %s file selected in its folder",
    (_kind, meta, folder, name) => {
      const actions = makeActions();
      renderStripTab(editorTab(meta), actions);
      openMenu();
      click("tab-context-reveal-in-file-browser");
      // The file browser follows the active tab, so the tab is shown first.
      expect(actions.activate).toHaveBeenCalledWith("t1");
      expect(useFileBrowserRevealStore.getState().request).toMatchObject({
        tabId: "t1",
        path: folder,
        select: name,
      });
      expect(showSidebarView).toHaveBeenCalledWith("files");
    }
  );

  it("offers neither on a scratch buffer, and no reveal before a remote session is back", () => {
    const scratch = editorTab({ ...LOCAL, filePath: "", scratch: true });
    expect(tabMenuCapabilities(scratch)).toMatchObject({
      copyPath: false,
      revealInFileBrowser: false,
    });
    const restored = editorTab({ filePath: "/etc/hosts", isRemote: true });
    expect(tabMenuCapabilities(restored)).toMatchObject({
      copyPath: true,
      revealInFileBrowser: false,
    });
    renderStripTab(restored, makeActions());
    openMenu();
    expect(q("tab-context-reveal-in-file-browser")).toBeNull();
    expect(q("tab-context-copy-path")).not.toBeNull();
  });

  it("offers neither on a tab that is not an editor", () => {
    renderStripTab(
      editorTab(LOCAL, { contentType: "settings", editorMeta: undefined }),
      makeActions()
    );
    openMenu();
    expect(q("tab-context-reveal-in-file-browser")).toBeNull();
    expect(q("tab-context-copy-path")).toBeNull();
  });
});
