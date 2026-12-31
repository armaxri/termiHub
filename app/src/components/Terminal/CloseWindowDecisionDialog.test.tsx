import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { collectWindowTabs } from "@/store/layoutHelpers";
import type { WindowCloseRequest } from "@/types/window";
import { serviceKindIconId } from "@/utils/serviceKindIcons";
import { CloseWindowDecisionDialog } from "./CloseWindowDecisionDialog";

const destroy = vi.fn(() => Promise.resolve());
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ destroy, label: "win-2" }),
}));
// The window goes through the hide-settle-destroy teardown (#6368); its timing
// is covered in destroyWindow.test.ts, so here it destroys at once.
const destroyWindowSafely = vi.fn((win: { destroy: () => Promise<void> }) => win.destroy());
vi.mock("@/utils/destroyWindow", () => ({
  destroyWindowSafely: (win: { destroy: () => Promise<void> }) => destroyWindowSafely(win),
}));

const endWindowSessions = vi.fn(() => Promise.resolve());
const moveWindowSessionsToWindow = vi.fn(() => Promise.resolve());
const endStartingConnects = vi.fn(() => Promise.resolve());

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => root.render(<CloseWindowDecisionDialog />));
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const qa = (testId: string) =>
  Array.from(document.querySelectorAll(`[data-testid="${testId}"]`)) as HTMLElement[];

function request(overrides: Partial<WindowCloseRequest> = {}): WindowCloseRequest {
  return {
    sessions: [
      {
        tabId: "t1",
        sessionId: "s1",
        title: "server-1",
        connectionType: "ssh",
        contentType: "terminal",
        outcome: "detach",
      },
      {
        tabId: "t2",
        sessionId: "s2",
        title: "build",
        connectionType: "local",
        contentType: "terminal",
        outcome: "terminate",
      },
    ],
    otherWindows: [{ label: "win-1" }],
    ...overrides,
  };
}

describe("CloseWindowDecisionDialog (#1903)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ endWindowSessions, moveWindowSessionsToWindow, endStartingConnects });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("renders nothing when no close is pending", () => {
    render();
    expect(q("close-window-decision-dialog")).toBeNull();
  });

  it("names the services that stop, with what is open on each (#6028)", () => {
    render();
    const services = [
      { key: "db", name: "Shop database", open: 2 },
      { key: "web", name: "Release builds", open: 0, agent: "Edge box" },
    ];
    act(() =>
      useAppStore
        .getState()
        .setPendingWindowClose(request({ sessions: [], mode: "quit", services }))
    );
    expect(q("close-window-decision-services").textContent).toBe(
      "2 services will be stopped, and 2 connections to them will be cut off."
    );
    expect(q("close-window-decision-service-db").textContent).toContain("2 connections open");
    expect(q("close-window-decision-service-web").textContent).toContain("agent Edge box");
    expect(q("close-window-decision-service-web").textContent).not.toContain("open");
    expect(q("close-window-decision-end").textContent).toContain("Quit & stop services");
  });

  it("draws each service in its Open connections row, saying once that they stop (#8502)", () => {
    useAppStore.setState({
      tunnels: [
        {
          id: "db",
          name: "Shop database",
          sshConnectionId: "ssh-1",
          tunnelType: {
            type: "local",
            config: {
              localHost: "127.0.0.1",
              localPort: 15432,
              remoteHost: "db",
              remotePort: 5432,
            },
          },
          autoStart: false,
          reconnectOnDisconnect: false,
        },
      ],
      tunnelStates: {
        db: {
          tunnelId: "db",
          status: "connected",
          stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 1, totalConnections: 1 },
        },
      },
    } as never);
    render();
    const services = [
      { key: "db", name: "Shop database", type: "local" as const, open: 1 },
      { key: "docs", name: "Docs", type: "http" as const, open: 0 },
    ];
    act(() =>
      useAppStore
        .getState()
        .setPendingWindowClose(request({ sessions: [], mode: "quit", services }))
    );
    const db = q("close-window-decision-service-db");
    // The row Open connections draws: its kind's glyph, not the generic one.
    expect(db.classList.contains("oc-row")).toBe(true);
    const glyph = (row: HTMLElement) =>
      row.querySelector(".oc-row__icon svg")?.getAttribute("data-icon");
    expect(glyph(db)).toBe(serviceKindIconId("local"));
    expect(glyph(q("close-window-decision-service-docs"))).toBe(serviceKindIconId("http"));
    // Its plain name, its address and its state, as in Open connections.
    expect(db.querySelector(".oc-row__name")?.textContent).toBe("Shop database");
    expect(db.textContent).toContain("localhost:15432");
    expect(db.querySelector(".oc-row__state")?.textContent).toBeTruthy();
    // "Will be stopped" is the header's, said once, never per row.
    const dialog = q("close-window-decision-dialog");
    expect(dialog.textContent).not.toContain("Will be stopped");
    expect(dialog.textContent).not.toContain("“Shop database”");
  });

  it("says how many services are out of view when the list is cut (#8420)", () => {
    render();
    const services = ["a", "b", "c"].map((key) => ({ key, name: key, open: 1 }));
    act(() =>
      useAppStore
        .getState()
        .setPendingWindowClose(request({ sessions: [], mode: "quit", services }))
    );
    const place = (el: Element, top: number, height: number) => {
      el.getBoundingClientRect = () => ({ top, height, bottom: top + height }) as DOMRect;
    };
    const body = document.querySelector(".ui-modal__body") as HTMLElement;
    place(body, 0, 100);
    services.forEach(({ key }, i) => place(q(`close-window-decision-service-${key}`), i * 45, 45));
    act(() => {
      body.dispatchEvent(new Event("scroll"));
    });
    expect(q("close-window-decision-dialog-more-below").textContent).toBe("1 more below");
  });

  it("names each session's kind as the palette does, never the raw type id (#9945)", () => {
    useAppStore.setState({
      connectionTypes: [{ typeId: "ssh", displayName: "SSH" }],
    } as never);
    render();
    act(() => useAppStore.getState().setPendingWindowClose(request({ otherWindows: [] })));

    const kinds = qa("close-loss-session-row").map(
      (row) => row.querySelector(".close-loss__row-type")?.firstChild?.textContent
    );
    // The registry's name, else the shared label while it has not loaded.
    expect(kinds).toEqual(["SSH", "Local shell"]);
  });

  it("lists per-session close outcomes (detach vs terminate)", () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(request({ otherWindows: [] })));

    expect(qa("close-loss-session-row")).toHaveLength(2);
    expect(q("close-loss-caption").textContent).toBe("If you close the window:");
    expect(q("close-loss-outcome-detach")).not.toBeNull();
    expect(q("close-loss-outcome-terminate")).not.toBeNull();
  });

  it("draws a remote desktop and a file browser as disconnects, not ends (#9592)", () => {
    render();
    act(() =>
      useAppStore.getState().setPendingWindowClose(
        request({
          mode: "quit",
          otherWindows: [],
          sessions: [
            {
              tabId: "t2",
              sessionId: "s2",
              title: "build",
              connectionType: "local",
              contentType: "terminal",
              outcome: "terminate",
            },
            {
              tabId: "d",
              sessionId: null,
              title: "desk",
              connectionType: "rdp",
              contentType: "remote-desktop",
              outcome: "terminate",
            },
            {
              tabId: "f",
              sessionId: null,
              title: "files",
              connectionType: "sftp",
              contentType: "file-browser",
              outcome: "terminate",
              paneTransfer: "uploading “x.zip” (40%)",
            },
          ],
        })
      )
    );
    const disconnects = qa("close-loss-outcome-disconnect");
    expect(disconnects.map((pill) => pill.textContent)).toEqual([
      "Disconnects — remote programs keep running",
      "Disconnects — stops uploading “x.zip” (40%)",
    ]);
    // Nothing is lost on the remote: neutral; a stopped upload is lost: red.
    expect(disconnects[0].className).toContain("ui-badge--neutral");
    expect(disconnects[1].className).toContain("ui-badge--danger");
    expect(qa("close-loss-outcome-terminate")).toHaveLength(1);
    expect(q("close-window-decision-end").textContent).toContain(
      "Quit, end 1 session and disconnect 2"
    );
  });

  it("names only the disconnect when no session ends (#9592)", () => {
    render();
    act(() =>
      useAppStore.getState().setPendingWindowClose(
        request({
          mode: "quit",
          otherWindows: [],
          sessions: [
            {
              tabId: "d",
              sessionId: null,
              title: "desk",
              connectionType: "rdp",
              contentType: "remote-desktop",
              outcome: "terminate",
            },
          ],
        })
      )
    );
    expect(q("close-window-decision-end").textContent).toContain("Quit and disconnect 1 session");
    expect(q("close-window-decision-end").textContent).not.toContain("end 1");
  });

  describe("rows follow the action about to be taken (#6474)", () => {
    const pills = () => qa("close-loss-session-row").map((row) => row.lastChild?.textContent);

    it("shows the Move outcome while Move is the default", async () => {
      render();
      act(() => useAppStore.getState().setPendingWindowClose(request()));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(q("close-loss-caption").textContent).toBe("If you move the tabs to Window 1:");
      expect(pills()).toEqual(["Moves to Window 1", "Moves to Window 1"]);
      expect(q("close-loss-outcome-terminate")).toBeNull();
    });

    it("shows the close outcome while the destructive button is focused or hovered", async () => {
      render();
      act(() => useAppStore.getState().setPendingWindowClose(request()));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const end = q("close-window-decision-end");
      const move = q("close-window-decision-move");

      act(() => end.focus());
      expect(q("close-loss-caption").textContent).toBe("If you close the window:");
      expect(pills()).toEqual(["Keeps in background", "Ends"]);

      // Hovering Move previews it; leaving goes back to the focused button.
      // React derives enter and leave from the mouseout of the left element.
      act(() => {
        end.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: move }));
      });
      expect(pills()).toEqual(["Moves to Window 1", "Moves to Window 1"]);
      act(() => {
        move.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: null }));
      });
      expect(q("close-loss-outcome-terminate")).not.toBeNull();

      act(() => move.focus());
      expect(q("close-loss-outcome-terminate")).toBeNull();
      expect(qa("close-loss-outcome-move")).toHaveLength(2);
    });

    it("starts a new close on the default again", async () => {
      render();
      act(() => useAppStore.getState().setPendingWindowClose(request()));
      act(() => q("close-window-decision-end").focus());
      expect(q("close-loss-outcome-terminate")).not.toBeNull();

      act(() => q("close-window-decision-cancel").click());
      act(() => useAppStore.getState().setPendingWindowClose(request()));
      expect(q("close-loss-outcome-terminate")).toBeNull();
      expect(qa("close-loss-outcome-move")).toHaveLength(2);
    });

    it("discards unsaved editors in the close outcome", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(
          request({
            sessions: [],
            dirtyEditors: [{ tabId: "e1", title: "nginx.conf", movable: true }],
          })
        )
      );
      expect(q("close-loss-outcome-move")).not.toBeNull();
      act(() => q("close-window-decision-end").focus());
      expect(q("close-loss-outcome-discard").textContent).toContain("Unsaved — discarded");
    });

    it("counts only the sessions the destructive button ends", () => {
      render();
      act(() => useAppStore.getState().setPendingWindowClose(request()));
      expect(q("close-window-decision-end").textContent).toBe("Close and end 1 session");
    });

    it("names the button Close window when it ends and discards nothing", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(
          request({
            sessions: [request().sessions[0]],
            runs: [],
          })
        )
      );
      expect(q("close-window-decision-end").textContent).toBe("Close window");
    });

    it("names the discarded editors when the close ends no session (#6889)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(
          request({
            sessions: [request().sessions[0]],
            dirtyEditors: [{ tabId: "e1", title: "nginx.conf", movable: true }],
          })
        )
      );
      expect(q("close-window-decision-end").textContent).toBe("Close and discard 1 editor");
    });

    it("leads with one sentence on the decision; the rows say the rest (#9151)", () => {
      render();
      act(() =>
        useAppStore
          .getState()
          .setPendingWindowClose(
            request({ dirtyEditors: [{ tabId: "e1", title: "nginx.conf", movable: true }] })
          )
      );
      const lead = q("close-window-decision-lead");
      expect(lead.textContent).toBe(
        "Move the tabs to keep everything, or close the window and lose what's marked below."
      );
      expect(lead.parentElement?.querySelectorAll("p")).toHaveLength(1);
    });
  });

  it("shows Move-to-window as the primary action when another window exists", () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(request()));

    const move = q("close-window-decision-move");
    expect(move).not.toBeNull();
    // Single other window → the button names it directly.
    expect(move.textContent).toContain("Move tabs to Window 1");
  });

  it("starts on Move, the safe primary action", async () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(request()));
    // Radix moves the focus on open in a later task.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(document.activeElement).toBe(q("close-window-decision-move"));
  });

  it("starts on Cancel, never on the destructive action, without a window to move to", async () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(request({ otherWindows: [] })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(document.activeElement).toBe(q("close-window-decision-cancel"));
  });

  it("hides the Move action when there is no other window to move to", () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(request({ otherWindows: [] })));

    expect(q("close-window-decision-move")).toBeNull();
    // The destructive action is still available.
    expect(q("close-window-decision-end")).not.toBeNull();
  });

  it("Close & end sessions ends sessions and destroys the window", async () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(request()));

    await act(async () => {
      q("close-window-decision-end").click();
    });

    expect(endWindowSessions).toHaveBeenCalledTimes(1);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().pendingWindowClose).toBeNull();
  });

  it("Move tabs re-parents sessions to the chosen window and destroys this one", async () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(request()));

    await act(async () => {
      q("close-window-decision-move").click();
    });

    expect(moveWindowSessionsToWindow).toHaveBeenCalledWith({ kind: "existing", label: "win-1" });
    expect(destroy).toHaveBeenCalledTimes(1);
    // Never a bare destroy right after the dialog unmounts (#6368).
    expect(destroyWindowSafely).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().pendingWindowClose).toBeNull();
  });

  it("Cancel keeps the window open (no destroy, no session teardown)", () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(request()));

    act(() => q("close-window-decision-cancel").click());

    expect(destroy).not.toHaveBeenCalled();
    expect(endWindowSessions).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingWindowClose).toBeNull();
  });

  describe("a connection still starting (#5112)", () => {
    const startingRow = {
      tabId: "t3",
      sessionId: null,
      title: "db-1",
      connectionType: "ssh",
      contentType: "terminal" as const,
      starting: true,
      outcome: "terminate" as const,
    };

    it("lists the tab as still starting and to be ended", () => {
      render();
      act(() =>
        useAppStore
          .getState()
          .setPendingWindowClose(request({ sessions: [startingRow], otherWindows: [] }))
      );

      expect(qa("close-loss-session-row")).toHaveLength(1);
      const pill = q("close-loss-outcome-starting");
      expect(pill.textContent).toContain("Still starting — will be ended");
      expect(q("close-loss-outcome-terminate")).toBeNull();
      expect(q("close-window-decision-lead").textContent).toBe(
        "Closing loses what's marked below."
      );
      expect(q("close-window-decision-end").textContent).toContain("Close and end 1 session");
    });

    it("lists live sessions and starting connections apart in the rows", () => {
      render();
      act(() =>
        useAppStore
          .getState()
          .setPendingWindowClose(
            request({ sessions: [...request().sessions, startingRow], mode: "quit" })
          )
      );

      expect(qa("close-loss-session-row")).toHaveLength(3);
      expect(qa("close-loss-outcome-starting")).toHaveLength(1);
      // The persistent one only detaches: the button counts the two it ends (#6474).
      expect(q("close-window-decision-end").textContent).toContain("Quit and end 2 sessions");
    });

    it("Move tabs ends the starting connections before the window goes", async () => {
      render();
      act(() =>
        useAppStore
          .getState()
          .setPendingWindowClose(request({ sessions: [...request().sessions, startingRow] }))
      );

      await act(async () => {
        q("close-window-decision-move").click();
      });

      expect(moveWindowSessionsToWindow).toHaveBeenCalledTimes(1);
      expect(endStartingConnects).toHaveBeenCalledTimes(1);
      expect(destroy).toHaveBeenCalledTimes(1);
    });
  });

  describe("a recording (#5818)", () => {
    const recording = { tabTitle: "prod-web", keys: 14 };
    const ask = (over: Partial<WindowCloseRequest> = {}) => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(request({ sessions: [], recording, ...over }))
      );
    };

    it("is named as lost", () => {
      ask();
      expect(q("close-window-decision-recording").textContent).toContain("Recording in prod-web");
      expect(q("close-window-decision-recording").textContent).toContain("Will be lost");
      expect(q("close-window-decision-end").textContent).toContain("Close without saving");
    });

    it("blocks moving the tabs, which would lose it", () => {
      ask({ sessions: request().sessions });
      expect((q("close-window-decision-move") as HTMLButtonElement).disabled).toBe(true);
      expect(q("close-window-decision-move-blocked").textContent).toBe(
        "Save the recording to move the tabs."
      );
    });

    it("can be saved instead: the close is called off", async () => {
      const stopRecording = vi.fn();
      const setRecordingSaveOpen = vi.fn();
      act(() =>
        useAppStore.setState({
          stopRecording,
          setRecordingSaveOpen,
          recording: {
            tabId: "t",
            tabTitle: "prod-web",
            keys: 14,
            atPrompt: false,
            judging: 0,
            stopping: false,
            intoEditor: null,
          },
        })
      );
      ask();
      await act(async () => q("close-window-decision-save-recording").click());
      expect(stopRecording).toHaveBeenCalledTimes(1);
      expect(useAppStore.getState().pendingWindowClose).toBeNull();
      expect(destroy).not.toHaveBeenCalled();

      act(() => useAppStore.setState({ recording: null }));
      act(() => useAppStore.getState().setPendingWindowClose(request({ sessions: [], recording })));
      await act(async () => q("close-window-decision-save-recording").click());
      expect(setRecordingSaveOpen).toHaveBeenCalledWith(true);
    });
  });

  it("names each running automation as stopped (#6026)", () => {
    render();
    const runs = [
      { key: "r1", name: "Deploy", tabTitle: "prod-web" },
      { key: "r2", name: "Backup", tabTitle: "db-1", waiting: true },
    ];
    act(() =>
      useAppStore.getState().setPendingWindowClose(request({ sessions: [], runs, mode: "quit" }))
    );
    expect(q("close-window-decision-run-r1").textContent).toContain(
      "“Deploy” is running in prod-web"
    );
    expect(q("close-window-decision-run-r2").textContent).toContain(
      "“Backup” waits for you in db-1"
    );
    expect(q("close-window-decision-run-r2").textContent).toContain("Will be stopped");
    // The rows say it; the lead does not repeat it (#9151).
    expect(q("close-window-decision-lead").textContent).toBe("Quitting loses what's marked below.");
  });

  describe("unsaved editors", () => {
    const dirtyEditors = [{ tabId: "e1", title: "nginx.conf" }];

    it("lists each unsaved editor as discarded when there is no window to move to", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(request({ dirtyEditors, otherWindows: [] }))
      );

      const rows = qa("close-loss-editor-row");
      expect(rows).toHaveLength(1);
      expect(rows[0].textContent).toContain("nginx.conf");
      expect(q("close-loss-outcome-discard")).not.toBeNull();
      // Each row has its own Save (#9148).
      expect(qa("close-loss-save")).toHaveLength(1);
    });

    it("offers to close and discard, and no move, for a window with only a dirty editor", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(request({ sessions: [], dirtyEditors }))
      );

      expect(q("close-window-decision-move")).toBeNull();
      expect(q("close-window-decision-end").textContent).toBe("Close and discard 1 editor");
      expect(q("close-window-decision-dialog").textContent).not.toContain("open session");
    });

    it("Cancel keeps the window and its editors", async () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(request({ sessions: [], dirtyEditors }))
      );
      await act(async () => q("close-window-decision-cancel").click());
      expect(destroy).not.toHaveBeenCalled();
      expect(useAppStore.getState().pendingWindowClose).toBeNull();
    });

    it("Close and discard destroys the window", async () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(request({ sessions: [], dirtyEditors }))
      );
      await act(async () => q("close-window-decision-end").click());
      expect(destroy).toHaveBeenCalledTimes(1);
    });
  });
  describe("moving unsaved editors (#4412)", () => {
    it("offers Move for a window holding only a movable dirty editor", async () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(
          request({
            sessions: [],
            dirtyEditors: [{ tabId: "e1", title: "nginx.conf", movable: true }],
          })
        )
      );

      expect(q("close-loss-outcome-move").textContent).toContain("moves with tabs");
      await act(async () => q("close-window-decision-move").click());

      expect(moveWindowSessionsToWindow).toHaveBeenCalledWith({ kind: "existing", label: "win-1" });
      expect(destroy).toHaveBeenCalledTimes(1);
    });

    it("blocks Move while an editor cannot carry its unsaved state", async () => {
      render();
      act(() =>
        useAppStore
          .getState()
          .setPendingWindowClose(
            request({ dirtyEditors: [{ tabId: "e1", title: "notes.txt", movable: false }] })
          )
      );

      const move = q("close-window-decision-move") as HTMLButtonElement;
      expect(move.disabled).toBe(true);
      expect(q("close-window-decision-move-blocked").textContent).toContain("notes.txt");
      expect(q("close-window-decision-outcome-blocked")).not.toBeNull();

      await act(async () => move.click());
      expect(moveWindowSessionsToWindow).not.toHaveBeenCalled();
      expect(destroy).not.toHaveBeenCalled();
    });

    it("Discard on a blocked editor closes that tab and unblocks Move", async () => {
      const tabId = useAppStore
        .getState()
        .addTab("New connection", "local", undefined, { contentType: "connection-editor" });
      useAppStore.getState().setEditorDirty(tabId, true);
      render();
      act(() =>
        useAppStore
          .getState()
          .setPendingWindowClose(
            request({ dirtyEditors: [{ tabId, title: "New connection", movable: false }] })
          )
      );

      await act(async () => q("close-window-decision-discard-editor").click());

      expect(collectWindowTabs(useAppStore.getState()).map((t) => t.id)).not.toContain(tabId);
      expect(useAppStore.getState().editorDirtyTabs[tabId]).toBeUndefined();
      expect(useAppStore.getState().pendingWindowClose?.dirtyEditors).toEqual([]);
      expect((q("close-window-decision-move") as HTMLButtonElement).disabled).toBe(false);
      expect(destroy).not.toHaveBeenCalled();
    });

    it("Save or discard opens the editor's own prompt and keeps the window", async () => {
      const tabId = useAppStore
        .getState()
        .addTab("New connection", "local", undefined, { contentType: "connection-editor" });
      useAppStore.getState().setEditorDirty(tabId, true);
      render();
      act(() =>
        useAppStore
          .getState()
          .setPendingWindowClose(
            request({ dirtyEditors: [{ tabId, title: "New connection", movable: false }] })
          )
      );

      await act(async () => q("close-window-decision-review-editor").click());

      expect(useAppStore.getState().pendingWindowClose).toBeNull();
      expect(useAppStore.getState().pendingCloseRequest?.tabId).toBe(tabId);
      expect(useAppStore.getState().editorDirtyTabs[tabId]).toBe(true);
      expect(destroy).not.toHaveBeenCalled();
    });

    it("keeps the window open when the move fails", async () => {
      moveWindowSessionsToWindow.mockImplementationOnce(() =>
        Promise.reject(new Error("hand-off failed"))
      );
      render();
      act(() => useAppStore.getState().setPendingWindowClose(request()));

      await act(async () => q("close-window-decision-move").click());

      expect(destroy).not.toHaveBeenCalled();
      expect(useAppStore.getState().pendingWindowClose).not.toBeNull();
    });
  });

  describe("other tabs (#4501)", () => {
    const savedEditor = {
      tabId: "e1",
      title: "hosts",
      contentType: "editor" as const,
      movable: true,
    };
    const settings = {
      tabId: "st",
      title: "Settings",
      contentType: "settings" as const,
      movable: true,
    };
    const stuckTab = {
      tabId: "nd",
      title: "Ping",
      contentType: "network-diagnostic" as const,
      movable: false,
    };
    const transferView = {
      tabId: "tv",
      title: "Transfer: build",
      contentType: "transfer-view" as const,
      movable: true,
    };

    it("names the tabs that move and the ones that close", () => {
      render();
      act(() =>
        useAppStore
          .getState()
          .setPendingWindowClose(request({ otherTabs: [savedEditor, settings, stuckTab] }))
      );

      expect(q("close-window-decision-move-summary").textContent).toBe(
        "Moving also reopens these tabs there: “hosts” and “Settings”. " +
          "“Ping” can't be moved and closes with the window."
      );
    });

    it("moves a paired transfer view without an unpaired note (#4751)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(request({ otherTabs: [transferView] }))
      );

      expect(q("close-window-decision-move-summary").textContent).toBe(
        "Moving also reopens this tab there: “Transfer: build”."
      );
      expect(q("close-window-decision-unpaired-note")).toBeNull();
    });

    it("says a transfer view whose terminal stays behind opens unpaired (#4751)", () => {
      render();
      act(() =>
        useAppStore
          .getState()
          .setPendingWindowClose(
            request({ otherTabs: [settings, { ...transferView, unpaired: true }] })
          )
      );

      expect(q("close-window-decision-move-summary").textContent).toBe(
        "Moving also reopens these tabs there: “Settings” and “Transfer: build”. " +
          "“Transfer: build” opens unpaired there, since its terminal doesn't move; " +
          "the local side stays as it is."
      );
    });

    it("uses the plural for several unpaired transfer views (#4751)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(
          request({
            otherTabs: [
              { ...transferView, unpaired: true },
              { ...transferView, tabId: "tv2", title: "Transfer: db", unpaired: true },
            ],
          })
        )
      );

      expect(q("close-window-decision-unpaired-note")?.textContent).toBe(
        " “Transfer: build” and “Transfer: db” open unpaired there, since their terminals " +
          "don't move; the local side stays as it is."
      );
    });

    it("uses the singular for one moving tab", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(request({ otherTabs: [savedEditor] }))
      );

      expect(q("close-window-decision-move-summary").textContent).toBe(
        "Moving also reopens this tab there: “hosts”."
      );
    });

    it("omits the summary when there is no window to move to", () => {
      render();
      act(() =>
        useAppStore
          .getState()
          .setPendingWindowClose(request({ otherWindows: [], otherTabs: [savedEditor] }))
      );

      expect(q("close-window-decision-move-summary")).toBeNull();
    });

    it("offers the destination picker when only unsaved editors are listed", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(
          request({
            sessions: [],
            otherWindows: [{ label: "win-1" }, { label: "win-3" }],
            dirtyEditors: [{ tabId: "e2", title: "notes.txt", movable: true }],
          })
        )
      );

      expect(q("close-window-decision-target")).not.toBeNull();
    });

    it("hints each destination with its active tab and tab count (#8681)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(
          request({
            otherWindows: [
              { label: "main", tabCount: 2, activeTabTitle: "build-server" },
              { label: "win-3", tabCount: 0, activeTabTitle: null },
            ],
          })
        )
      );

      const trigger = q("close-window-decision-target") as HTMLButtonElement;
      expect(trigger.textContent).toContain("Main window");
      act(() => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      const options = Array.from(document.querySelectorAll('[role="option"]'));
      expect(options.map((o) => o.querySelector(".ui-select__item-desc")?.textContent)).toEqual([
        "build-server · 2 tabs",
        "empty",
      ]);
    });
  });

  describe("unsaved form editors (#4500)", () => {
    it("moves a dirty connection, tunnel and workspace editor without blocking", async () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(
          request({
            sessions: [],
            dirtyEditors: [
              { tabId: "c1", title: "New connection", movable: true },
              { tabId: "t1", title: "New tunnel", movable: true },
              { tabId: "w1", title: "New workspace", movable: true },
            ],
          })
        )
      );

      expect(q("close-window-decision-move-blocked")).toBeNull();
      expect(qa("close-loss-outcome-move")).toHaveLength(3);
      expect(qa("close-loss-save")).toHaveLength(3);
      expect(q("close-window-decision-secrets-note")).toBeNull();
      const move = q("close-window-decision-move") as HTMLButtonElement;
      expect(move.disabled).toBe(false);
      await act(async () => move.click());
      expect(moveWindowSessionsToWindow).toHaveBeenCalledWith({ kind: "existing", label: "win-1" });
    });

    it("names the typed secrets that do not move to the other window", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(
          request({
            sessions: [],
            dirtyEditors: [
              {
                tabId: "c1",
                title: "Edit: prod-db",
                movable: true,
                clearedSecrets: ["Password"],
              },
              {
                tabId: "c2",
                title: "New connection",
                movable: true,
                clearedSecrets: ["Password", "SSH tunnel password", "Jump host password"],
              },
            ],
          })
        )
      );

      const rows = qa("close-window-decision-secrets-row").map((row) => row.textContent);
      expect(rows).toEqual([
        "“Edit: prod-db” moves without the Password typed into it, since typed secrets are " +
          "never copied to another window. Type it again there.",
        "“New connection” moves without the Password, SSH tunnel password and Jump host " +
          "password typed into it, since typed secrets are never copied to another window. " +
          "Type them again there.",
      ]);
      // Moving stays available: the user is told, nothing is blocked.
      expect((q("close-window-decision-move") as HTMLButtonElement).disabled).toBe(false);
    });

    it("moves an unsaved Settings panel, naming the secrets typed into it (#4758)", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(
          request({
            sessions: [],
            dirtyEditors: [
              { tabId: "st", title: "Settings", movable: true, clearedSecrets: ["API token"] },
            ],
          })
        )
      );

      expect(q("close-window-decision-move-blocked")).toBeNull();
      expect(q("close-loss-outcome-move")).not.toBeNull();
      expect(qa("close-window-decision-secrets-row").map((row) => row.textContent)).toEqual([
        "“Settings” moves without the API token typed into it, since typed secrets are never " +
          "copied to another window. Type it again there.",
      ]);
      expect((q("close-window-decision-move") as HTMLButtonElement).disabled).toBe(false);
    });

    it("says nothing about secrets when there is no window to move to", () => {
      render();
      act(() =>
        useAppStore.getState().setPendingWindowClose(
          request({
            sessions: [],
            otherWindows: [],
            dirtyEditors: [
              { tabId: "c1", title: "Edit: prod-db", movable: true, clearedSecrets: ["Password"] },
            ],
          })
        )
      );

      expect(q("close-window-decision-secrets-note")).toBeNull();
      expect(q("close-loss-outcome-discard")).not.toBeNull();
    });
  });
});

describe("CloseWindowDecisionDialog — running programs apart from idle sessions (#6805)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const shell = (
    title: string,
    activity: NonNullable<WindowCloseRequest["sessions"][number]["activity"]>
  ) => ({
    tabId: title,
    sessionId: `s-${title}`,
    title,
    connectionType: "local",
    contentType: "terminal" as const,
    outcome: "terminate" as const,
    activity,
  });

  it("says one build runs and two prompts sit idle, on the rows too", () => {
    render();
    act(() =>
      useAppStore.getState().setPendingWindowClose(
        request({
          sessions: [
            shell("build", { state: "running", program: "make" }),
            shell("idle-1", { state: "idle" }),
            shell("idle-2", { state: "idle" }),
          ],
        })
      )
    );
    expect(qa("close-loss-row-activity").map((el) => el.textContent)).toEqual([
      " · running “make”",
      " · idle",
      " · idle",
    ]);
  });

  it("adds nothing when what runs is unknown", () => {
    render();
    act(() =>
      useAppStore
        .getState()
        .setPendingWindowClose(request({ sessions: [shell("plain", { state: "unknown" })] }))
    );
    expect(q("close-window-decision-lead-activity")).toBeNull();
    expect(qa("close-loss-row-activity")).toHaveLength(0);
  });
});

describe("CloseWindowDecisionDialog — what ends, what stays in the background (#6889)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  /** One running program, one idle prompt, one detaching session, two unsaved editors. */
  const mixed = (overrides: Partial<WindowCloseRequest> = {}): WindowCloseRequest => ({
    sessions: [
      {
        tabId: "build",
        sessionId: "s-build",
        title: "build",
        connectionType: "local",
        contentType: "terminal",
        outcome: "terminate",
        activity: { state: "running", program: "make" },
      },
      {
        tabId: "idle",
        sessionId: "s-idle",
        title: "zsh",
        connectionType: "local",
        contentType: "terminal",
        outcome: "terminate",
        activity: { state: "idle" },
      },
      {
        tabId: "prod",
        sessionId: "s-prod",
        title: "prod.example.com",
        connectionType: "ssh",
        contentType: "terminal",
        outcome: "detach",
      },
    ],
    otherWindows: [{ label: "win-1" }],
    dirtyEditors: [
      { tabId: "e1", title: "deploy.yaml", movable: true },
      { tabId: "e2", title: "nginx.conf", movable: true },
    ],
    ...overrides,
  });
  const sessionPills = () =>
    qa("close-loss-session-row").map((row) => row.lastChild?.textContent?.trim());

  it("keeps 'running' for programs and says detached sessions stay in the background", () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(mixed()));
    // The rows name the program and the background session; the lead does not (#9151).
    expect(q("close-window-decision-lead").textContent).not.toContain("make");
    expect(qa("close-loss-row-activity")[0].textContent).toBe(" · running “make”");
  });

  it("names the ended sessions and the discarded editors in the red button", () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(mixed()));
    expect(q("close-window-decision-end").textContent).toBe(
      "Close, end 2 sessions and discard 2 editors"
    );
  });

  it("says per row what closing does to it", () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(mixed()));
    act(() => q("close-window-decision-end").focus());
    expect(sessionPills()).toEqual([
      "Ends — running “make”",
      "Ends — idle prompt",
      "Keeps in background",
    ]);
    expect(qa("close-loss-outcome-discard").map((p) => p.textContent?.trim())).toEqual([
      "Unsaved — discarded",
      "Unsaved — discarded",
    ]);
    // The pill carries what runs, so it is not repeated beside the type.
    expect(qa("close-loss-row-activity")).toHaveLength(0);
  });

  it("shows what runs beside the type while the rows describe the move", () => {
    render();
    act(() => useAppStore.getState().setPendingWindowClose(mixed()));
    act(() => q("close-window-decision-move").focus());
    expect(qa("close-loss-row-activity").map((el) => el.textContent)).toEqual([
      " · running “make”",
      " · idle",
    ]);
  });

  it("says the same for a quit", () => {
    render();
    act(() =>
      useAppStore.getState().setPendingWindowClose(mixed({ mode: "quit", otherWindows: [] }))
    );
    expect(q("close-window-decision-end").textContent).toBe(
      "Quit, end 2 sessions and discard 2 editors"
    );
    expect(q("close-window-decision-lead").textContent).toBe("Quitting loses what's marked below.");
    expect(sessionPills()).toEqual([
      "Ends — running “make”",
      "Ends — idle prompt",
      "Keeps in background",
    ]);
  });
});
