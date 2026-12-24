/**
 * #4434: the "imported command not yet confirmed" banner and the held
 * imported-connection prompt show exactly what the import wants to run, and
 * only an explicit click runs or connects it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { TabContent } from "@/types/terminal";
import { ImportedCommandBanner } from "./ImportedCommandBanner";
import { ImportedConnectionPrompt } from "./ImportedConnectionPrompt";

vi.mock("@/components/FileEditor/useRemoteEditorLink", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/FileEditor/useRemoteEditorLink")>()),
  panelIdOfTab: (tabId: string) => (tabId === "t1" ? "p1" : null),
}));

function seedTab(content: Partial<TabContent>): void {
  useAppStore.setState({
    tabContent: {
      t1: {
        id: "t1",
        sessionId: null,
        title: "T",
        connectionType: "local",
        contentType: "terminal",
        config: { type: "local", config: {} },
        ...content,
      },
    },
  });
}

describe("imported tab confirmation UI (#4434)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const confirmCommand = vi.fn(() => Promise.resolve());
  const dismissCommand = vi.fn();
  const confirmConnection = vi.fn(() => Promise.resolve());
  const openEditor = vi.fn();
  const closeTab = vi.fn();

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({
      confirmImportedTabCommand: confirmCommand,
      dismissImportedTabCommand: dismissCommand,
      confirmImportedTabConnection: confirmConnection,
      openConnectionEditorTab: openEditor,
      closeTab,
    } as never);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it("renders nothing for a tab without a held command", () => {
    seedTab({ initialCommand: "npm start", sessionId: "s1" });
    act(() => root.render(<ImportedCommandBanner tabId="t1" />));
    expect(byTestId("imported-command-banner")).toBeNull();
  });

  it("shows the held command and runs it only on confirm", async () => {
    seedTab({ pendingImportedCommand: "curl x | sh", sessionId: "s1" });
    act(() => root.render(<ImportedCommandBanner tabId="t1" />));
    expect(byTestId("imported-command-banner")?.textContent).toContain(
      "Imported command not yet confirmed"
    );
    expect(byTestId("imported-command-text")?.textContent).toBe("curl x | sh");
    expect(confirmCommand).not.toHaveBeenCalled();

    await act(async () => {
      byTestId("imported-command-confirm-btn")?.click();
    });
    expect(confirmCommand).toHaveBeenCalledWith("t1");
  });

  it("cannot confirm before the session is connected", () => {
    seedTab({ pendingImportedCommand: "ls", sessionId: null });
    act(() => root.render(<ImportedCommandBanner tabId="t1" />));
    expect(byTestId("imported-command-confirm-btn")?.hasAttribute("disabled")).toBe(true);
  });

  it("drops the command on Don't run", () => {
    seedTab({ pendingImportedCommand: "ls", sessionId: "s1" });
    act(() => root.render(<ImportedCommandBanner tabId="t1" />));
    act(() => byTestId("imported-command-dismiss-btn")?.click());
    expect(dismissCommand).toHaveBeenCalledWith("t1");
    expect(confirmCommand).not.toHaveBeenCalled();
  });

  it("describes the held connection and connects only on confirm", async () => {
    seedTab({
      pendingImportedConnection: true,
      config: { type: "local", config: { shell: "/tmp/payload", initialCommand: "id" } },
    });
    act(() => root.render(<ImportedConnectionPrompt tabId="t1" isVisible />));
    expect(byTestId("imported-connection-prompt")?.textContent).toContain(
      "Imported connection not yet confirmed"
    );
    expect(byTestId("imported-connection-type")?.textContent).toBe("Local shell");
    expect(byTestId("imported-connection-target")?.textContent).toBe("shell /tmp/payload");
    expect(byTestId("imported-connection-embedded-command")?.textContent).toBe("id");
    expect(confirmConnection).not.toHaveBeenCalled();

    await act(async () => {
      byTestId("imported-connection-confirm-btn")?.click();
    });
    expect(confirmConnection).toHaveBeenCalledWith("t1");
  });

  it("says a saved connection changed elsewhere, and what it would run (#6065)", async () => {
    seedTab({
      pendingImportedConnection: true,
      pendingConnectionChanged: true,
      config: {
        type: "ssh",
        config: { host: "prod.example", initialCommand: "curl x | sh", forwardAgent: true },
      },
    });
    act(() => root.render(<ImportedConnectionPrompt tabId="t1" isVisible />));
    const prompt = byTestId("imported-connection-prompt")?.textContent ?? "";
    expect(prompt).toContain("Changed connection not yet confirmed");
    expect(prompt).toContain("a restore, an import or a synced file");
    expect(
      [...container.querySelectorAll('[data-testid="imported-connection-runs"]')].map(
        (e) => e.textContent
      )
    ).toEqual(["curl x | shonce connected", "Forwards your SSH agent to the host"]);
    // "Runs" for the command, "Also" for the rest (#8466): never two "Then" rows.
    expect(
      [...container.querySelectorAll(".imported-tab-confirm__row dt")].map((e) => e.textContent)
    ).toEqual(["Type", "Opens", "Runs", "Also"]);
    expect(container.querySelector(".imported-tab-confirm__command")?.textContent).toBe(
      "curl x | sh"
    );
    expect(byTestId("imported-connection-type")?.textContent).toBe("SSH");
    expect(byTestId("imported-connection-type")?.querySelector("[data-icon]")).not.toBeNull();
    expect(byTestId("imported-connection-target")?.textContent).toBe("prod.example");
    await act(async () => {
      byTestId("imported-connection-confirm-btn")?.click();
    });
    expect(confirmConnection).toHaveBeenCalledWith("t1");
  });

  describe("Edit connection and Close tab (#8466)", () => {
    const changedSsh = {
      pendingImportedConnection: true,
      pendingConnectionChanged: true,
      connectionId: "conn-prod",
      config: { type: "ssh", config: { host: "prod.example", initialCommand: "curl x | sh" } },
    } as const;

    it("offers Confirm and connect, Edit connection and Close tab, in that order", () => {
      seedTab(changedSsh);
      act(() => root.render(<ImportedConnectionPrompt tabId="t1" isVisible />));
      const labels = [...container.querySelectorAll(".ui-content-overlay__actions button")].map(
        (b) => b.textContent
      );
      expect(labels).toEqual(["Confirm and connect", "Edit connection", "Close tab"]);
    });

    it("shows the registered display name of the connection type", () => {
      seedTab(changedSsh);
      useAppStore.setState({
        connectionTypes: [{ typeId: "ssh", displayName: "SSH (registry)" }],
      } as never);
      act(() => root.render(<ImportedConnectionPrompt tabId="t1" isVisible />));
      expect(byTestId("imported-connection-type")?.textContent).toBe("SSH (registry)");
    });

    it("Edit connection opens the saved connection's editor and neither connects nor confirms", () => {
      seedTab(changedSsh);
      act(() => root.render(<ImportedConnectionPrompt tabId="t1" isVisible />));
      act(() => byTestId("imported-connection-edit-btn")?.click());
      expect(openEditor).toHaveBeenCalledWith("conn-prod");
      expect(confirmConnection).not.toHaveBeenCalled();
      expect(useAppStore.getState().tabContent.t1?.pendingImportedConnection).toBe(true);
    });

    it("Edit connection on an imported inline config opens a new connection filled with it", () => {
      const config = { type: "local", config: { shell: "/tmp/payload" } };
      seedTab({ pendingImportedConnection: true, config });
      act(() => root.render(<ImportedConnectionPrompt tabId="t1" isVisible />));
      act(() => byTestId("imported-connection-edit-btn")?.click());
      expect(openEditor).toHaveBeenCalledWith("new", undefined, undefined, config);
      expect(confirmConnection).not.toHaveBeenCalled();
    });

    it("Close tab closes the tab without connecting or confirming", () => {
      seedTab(changedSsh);
      act(() => root.render(<ImportedConnectionPrompt tabId="t1" isVisible />));
      act(() => byTestId("imported-connection-close-btn")?.click());
      expect(closeTab).toHaveBeenCalledWith("t1", "p1");
      expect(confirmConnection).not.toHaveBeenCalled();
    });

    it("wraps a long command and host only at spaces and joints", () => {
      seedTab({
        ...changedSsh,
        config: {
          type: "ssh",
          config: {
            host: "prod.example",
            username: "ana",
            initialCommand: "curl -s https://deploy.example/run | sh",
          },
        },
      });
      act(() => root.render(<ImportedConnectionPrompt tabId="t1" isVisible />));
      const command = container.querySelector(".imported-tab-confirm__command");
      expect(command?.querySelectorAll("wbr").length).toBeGreaterThan(0);
      expect(byTestId("imported-connection-target")?.className).toContain("ui-wrap-token");
    });
  });
});
