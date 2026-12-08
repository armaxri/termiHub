/**
 * #6757: a local shell whose starting directory is missing started in home.
 * The strip above the terminal says so, offers to edit the connection (or the
 * agent definition, or the workspace whose default it was) on the directory
 * field, and goes away for the session when dismissed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { TabContent } from "@/types/terminal";
import type { DirectoryFallback } from "@/types/generated/DirectoryFallback";
import { checkA11y } from "@/test/axe";
import { resetDirectoryFallbacks } from "@/store/directoryFallbackStore";
import {
  __resetActiveWorkspaceForTest,
  setActiveWorkspaceLocal,
} from "@/services/workspaceSettings";
import { TooltipProvider } from "@/components/ui";
import { DirectoryFallbackStrip } from "./DirectoryFallbackStrip";

const getFallback = vi.fn(
  (_sessionId: string): Promise<DirectoryFallback | null> =>
    Promise.resolve({ missing: "/srv/build", startedIn: "/home/alice" })
);

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  getDirectoryFallback: (sessionId: string) => getFallback(sessionId),
}));

function seedTab(content: Partial<TabContent>): void {
  useAppStore.setState({
    tabContent: {
      t1: {
        id: "t1",
        sessionId: "s1",
        title: "T",
        connectionType: "local",
        contentType: "terminal",
        config: { type: "local", config: { startingDirectory: "/srv/build" } },
        connectionId: "conn-1",
        ...content,
      },
    },
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("DirectoryFallbackStrip (#6757)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    seedTab({});
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
    resetDirectoryFallbacks();
    __resetActiveWorkspaceForTest();
    vi.clearAllMocks();
  });

  const strip = () =>
    container.querySelector<HTMLElement>('[data-testid="directory-fallback-strip"]');
  const button = (id: string) =>
    container.querySelector<HTMLButtonElement>(`[data-testid="directory-fallback-${id}-btn"]`);

  async function render(): Promise<void> {
    act(() =>
      root.render(
        <TooltipProvider>
          <DirectoryFallbackStrip tabId="t1" />
        </TooltipProvider>
      )
    );
    await flush();
  }

  it("names the missing directory and where the shell started", async () => {
    await render();
    expect(getFallback).toHaveBeenCalledWith("s1");
    const text = strip()?.textContent ?? "";
    expect(text).toContain("Starting directory not found");
    expect(text).toContain("/srv/build does not exist, so the shell started in /home/alice.");
    expect(strip()?.dataset.variant).toBe("directory-fallback");
    // A live-session strip, not taken for a disconnect notice.
    expect(container.querySelector('[data-testid="terminal-disconnect-overlay"]')).toBeNull();
    await checkA11y(container);
  });

  it("renders nothing when the shell started where it was asked to", async () => {
    getFallback.mockResolvedValueOnce(null);
    await render();
    expect(strip()).toBeNull();
  });

  it("never asks for a session that is not a local shell", async () => {
    seedTab({ connectionType: "ssh", config: { type: "ssh", config: { host: "h" } } });
    await render();
    expect(getFallback).not.toHaveBeenCalled();
    expect(strip()).toBeNull();
  });

  it("shows for a WSL shell and edits its saved connection (#7000)", async () => {
    getFallback.mockResolvedValueOnce({ missing: "/srv/gone", startedIn: "/home/alice" });
    const open = vi.spyOn(useAppStore.getState(), "openConnectionEditorTab");
    useAppStore.setState({ openConnectionEditorTab: open });
    seedTab({
      connectionType: "wsl",
      config: { type: "wsl", config: { distribution: "Ubuntu", startingDirectory: "/srv/gone" } },
      connectionId: "conn-wsl",
    });
    await render();
    expect(getFallback).toHaveBeenCalledWith("s1");
    expect(strip()?.textContent).toContain(
      "/srv/gone does not exist, so the shell started in /home/alice."
    );
    expect(button("edit")?.textContent).toBe("Edit connection");
    act(() => button("edit")?.click());
    expect(open).toHaveBeenCalledWith(
      "conn-wsl",
      undefined,
      expect.objectContaining({ field: "startingDirectory" })
    );
  });

  it("offers no edit for an unsaved WSL terminal, never the workspace (#7000)", async () => {
    setActiveWorkspaceLocal({ id: "ws-1", name: "Work" });
    seedTab({
      connectionType: "wsl",
      config: { type: "wsl", config: { distribution: "Ubuntu" } },
      connectionId: undefined,
    });
    await render();
    expect(strip()).not.toBeNull();
    expect(button("edit")).toBeNull();
  });

  it("says 'the default directory' when home was not a directory either", async () => {
    getFallback.mockResolvedValueOnce({ missing: "/srv/build" });
    await render();
    expect(strip()?.textContent).toContain("so the shell started in the default directory.");
  });

  it("Edit connection opens the saved connection on its starting directory", async () => {
    const open = vi.spyOn(useAppStore.getState(), "openConnectionEditorTab");
    useAppStore.setState({ openConnectionEditorTab: open });
    await render();
    expect(button("edit")?.textContent).toBe("Edit connection");
    act(() => button("edit")?.click());
    expect(open).toHaveBeenCalledWith(
      "conn-1",
      undefined,
      expect.objectContaining({ field: "startingDirectory" })
    );
  });

  it("Edit connection opens an agent definition on its starting directory", async () => {
    seedTab({
      connectionType: "remote-session",
      connectionId: undefined,
      config: {
        type: "remote-session",
        config: {
          agentId: "agent-1",
          sessionType: "shell",
          startingDirectory: "/srv/build",
          definitionId: "def-1",
        },
      },
    });
    const open = vi.fn();
    useAppStore.setState({ openAgentDefinitionEditorTab: open });
    await render();
    act(() => button("edit")?.click());
    expect(open).toHaveBeenCalledWith(
      "agent-1",
      "def-1",
      undefined,
      expect.objectContaining({ field: "startingDirectory" })
    );
  });

  it("shows for a WSL shell on an agent and edits its agent definition (#7008)", async () => {
    getFallback.mockResolvedValueOnce({ missing: "/srv/gone", startedIn: "/home/alice" });
    seedTab({
      connectionType: "remote-session",
      connectionId: undefined,
      config: {
        type: "remote-session",
        config: {
          agentId: "agent-win",
          sessionType: "wsl",
          distribution: "Ubuntu",
          startingDirectory: "/srv/gone",
          definitionId: "def-wsl",
        },
      },
    });
    const open = vi.fn();
    useAppStore.setState({ openAgentDefinitionEditorTab: open });
    await render();
    expect(getFallback).toHaveBeenCalledWith("s1");
    expect(strip()?.textContent).toContain(
      "/srv/gone does not exist, so the shell started in /home/alice."
    );
    act(() => button("edit")?.click());
    expect(open).toHaveBeenCalledWith(
      "agent-win",
      "def-wsl",
      undefined,
      expect.objectContaining({ field: "startingDirectory" })
    );
  });

  it("never asks for an agent session that is neither a shell nor WSL", async () => {
    seedTab({
      connectionType: "remote-session",
      config: { type: "remote-session", config: { agentId: "agent-1", sessionType: "ssh" } },
    });
    await render();
    expect(getFallback).not.toHaveBeenCalled();
    expect(strip()).toBeNull();
  });

  it("Edit workspace opens the workspace whose default directory it was", async () => {
    seedTab({ config: { type: "local", config: {} } });
    setActiveWorkspaceLocal({ id: "ws-1", name: "Work" });
    const open = vi.fn();
    useAppStore.setState({ openWorkspaceEditorTab: open });
    await render();
    expect(button("edit")?.textContent).toBe("Edit workspace");
    act(() => button("edit")?.click());
    expect(open).toHaveBeenCalledWith(
      "ws-1",
      expect.objectContaining({ field: "defaultWorkingDirectory" })
    );
  });

  it("offers no edit for an unsaved terminal, only the dismiss", async () => {
    seedTab({ connectionId: undefined });
    await render();
    expect(strip()).not.toBeNull();
    expect(button("edit")).toBeNull();
    expect(button("dismiss")).not.toBeNull();
  });

  it("dismiss hides it for the session; a remount does not ask again", async () => {
    await render();
    act(() => button("dismiss")?.click());
    expect(strip()).toBeNull();
    act(() => root.render(<></>));
    await render();
    expect(strip()).toBeNull();
    expect(getFallback).toHaveBeenCalledTimes(1);
  });

  it("a new session (a reconnect) is asked again", async () => {
    await render();
    act(() => button("dismiss")?.click());
    act(() => seedTab({ sessionId: "s2" }));
    await flush();
    expect(getFallback).toHaveBeenLastCalledWith("s2");
    expect(strip()).not.toBeNull();
  });
});
