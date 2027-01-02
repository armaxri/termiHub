/**
 * Reveal a session's file in the file browser (#10183): a finished upload's
 * row menu shows the remote file in its session's pane. The file browser
 * follows the active tab, so the tab that owns the session comes forward
 * first; with no such tab there is nothing to reveal in.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/store/focusTab", () => ({ focusTabAnywhere: vi.fn(() => true) }));
vi.mock("@/services/sidebarFocus", () => ({ showSidebarView: vi.fn() }));

import { revealSessionFileInFileBrowser, sessionOwnerTabId } from "./revealInFileBrowser";
import { focusTabAnywhere } from "@/store/focusTab";
import { showSidebarView } from "@/services/sidebarFocus";
import { useAppStore } from "@/store/appStore";
import { clearFileBrowserReveal, useFileBrowserRevealStore } from "@/store/fileBrowserRevealStore";
import type { TabContent } from "@/types/terminal";

function tab(id: string, sessionId: string | null, contentType: TabContent["contentType"]) {
  return { id, sessionId, contentType, title: id } as unknown as TabContent;
}

describe("sessionOwnerTabId (#10183)", () => {
  it("names the terminal or file-browser tab that owns the session", () => {
    const tabs = {
      e1: tab("e1", "sess-a", "editor"),
      t1: tab("t1", "sess-a", "terminal"),
      f1: tab("f1", "sess-b", "file-browser"),
    };
    expect(sessionOwnerTabId(tabs, "sess-a")).toBe("t1");
    expect(sessionOwnerTabId(tabs, "sess-b")).toBe("f1");
  });

  it("is null when no open tab owns the session", () => {
    expect(sessionOwnerTabId({ e1: tab("e1", "sess-a", "editor") }, "sess-a")).toBeNull();
    expect(sessionOwnerTabId({}, "sess-a")).toBeNull();
  });
});

describe("revealSessionFileInFileBrowser (#10183)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    clearFileBrowserReveal();
    vi.clearAllMocks();
  });

  it("brings the owning tab forward, then opens the file's folder with it selected", () => {
    useAppStore.setState({ tabContent: { t1: tab("t1", "sess-a", "terminal") } });

    expect(revealSessionFileInFileBrowser("sess-a", "/srv/www/report.pdf", "file")).toBe(true);

    expect(focusTabAnywhere).toHaveBeenCalledWith("t1");
    expect(useFileBrowserRevealStore.getState().request).toMatchObject({
      tabId: "t1",
      path: "/srv/www",
      select: "report.pdf",
    });
    expect(showSidebarView).toHaveBeenCalledWith("files");
  });

  it("opens a folder at itself", () => {
    useAppStore.setState({ tabContent: { t1: tab("t1", "sess-a", "terminal") } });

    revealSessionFileInFileBrowser("sess-a", "/srv/site", "dir");

    expect(useFileBrowserRevealStore.getState().request).toMatchObject({
      tabId: "t1",
      path: "/srv/site",
    });
    expect(useFileBrowserRevealStore.getState().request?.select).toBeUndefined();
  });

  it("does nothing when the session is gone", () => {
    expect(revealSessionFileInFileBrowser("sess-a", "/srv/www/report.pdf", "file")).toBe(false);

    expect(focusTabAnywhere).not.toHaveBeenCalled();
    expect(useFileBrowserRevealStore.getState().request).toBeNull();
    expect(showSidebarView).not.toHaveBeenCalled();
  });
});
