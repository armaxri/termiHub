import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { RestorePrompt } from "@/utils/restoreMode";

const confirmRestorePrompt = vi.fn(() => Promise.resolve());
const dismissRestorePrompt = vi.fn(() => Promise.resolve());
const deferRestorePrompt = vi.fn();
const refreshRestorePrompt = vi.fn(() => Promise.resolve());

/** Mutable slice the mocked store selector reads from. */
const storeState: {
  restorePrompt: RestorePrompt | null;
  confirmRestorePrompt: typeof confirmRestorePrompt;
  dismissRestorePrompt: typeof dismissRestorePrompt;
  deferRestorePrompt: typeof deferRestorePrompt;
  refreshRestorePrompt: typeof refreshRestorePrompt;
  unlockDialogOpen: boolean;
  recoveryDialogOpen: boolean;
} = {
  restorePrompt: null,
  unlockDialogOpen: false,
  recoveryDialogOpen: false,
  confirmRestorePrompt,
  dismissRestorePrompt,
  deferRestorePrompt,
  refreshRestorePrompt,
};

vi.mock("@/store/appStore", () => ({
  useAppStore: <T,>(selector: (s: typeof storeState) => T): T => selector(storeState),
}));

import { SessionRestoreDialog } from "./SessionRestoreDialog";
import { useStartupRestoreStore } from "@/utils/startupRestore";
import { t } from "@/i18n/catalog";
import { TooltipProvider } from "@/components/ui";

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    // The app root provides the tooltip layer (App.tsx).
    root.render(
      <TooltipProvider delayDuration={0}>
        <SessionRestoreDialog />
      </TooltipProvider>
    );
  });
}

function byTestId(id: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${id}"]`);
}

describe("SessionRestoreDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    storeState.restorePrompt = null;
    storeState.unlockDialogOpen = false;
    storeState.recoveryDialogOpen = false;
    useStartupRestoreStore.setState({
      outcome: null,
      crashedLastTime: false,
      askedAfterCrash: false,
    });
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders nothing when there is no pending prompt", async () => {
    await render();
    expect(byTestId("session-restore-dialog")).toBeNull();
  });

  it("shows the tab count and lists each tab with its type", async () => {
    storeState.restorePrompt = {
      tabCount: 2,
      tabs: [
        { title: "admin@prod-db", typeLabel: "SSH" },
        { title: "Local", typeLabel: "Local" },
      ],
    };
    await render();

    const dialog = byTestId("session-restore-dialog");
    expect(dialog?.textContent).toContain("termiHub closed with 2 tabs open:");
    const list = byTestId("session-restore-tabs");
    expect(list?.textContent).toContain("admin@prod-db");
    expect(list?.textContent).toContain("SSH");
    expect(list?.textContent).toContain("Local");
  });

  it("marks only the tabs that reattach to a background session (#7081)", async () => {
    storeState.restorePrompt = {
      tabCount: 2,
      tabs: [
        { title: "nightly logs", typeLabel: "Agent", reattaches: true },
        { title: "admin@prod-db", typeLabel: "SSH" },
      ],
    };
    await render();

    const marker = byTestId("session-restore-tab-background-0");
    // The quit dialog's wording, so a tab reads the same on quit and on reopen.
    expect(marker?.textContent).toBe("Keeps in background");
    expect(marker?.querySelector("svg")).not.toBeNull();
    expect(byTestId("session-restore-tab-background-1")).toBeNull();
  });

  it("explains Keeps in background through the shared tooltip, reachable by focus (#9804)", async () => {
    storeState.restorePrompt = {
      tabCount: 1,
      tabs: [{ title: "nightly logs", typeLabel: "Agent", reattaches: true }],
    };
    await render();

    const marker = byTestId("session-restore-tab-background-0")!;
    // No native title: it has the OS look and no keyboard or screen-reader path.
    expect(marker.hasAttribute("title")).toBe(false);
    expect(marker.classList.contains("ui-badge")).toBe(true);
    expect(marker.tabIndex).toBe(0);
    await act(async () => {
      marker.focus();
    });
    const tip = document.querySelector('[role="tooltip"]');
    expect(tip?.textContent).toBe(
      "A background session on a remote agent. It kept running, and the tab reattaches to it."
    );
  });

  it("says unavailable from the catalog when no reason is known (#9804)", async () => {
    storeState.restorePrompt = {
      tabCount: 1,
      tabs: [{ title: "one", typeLabel: "SSH", reachability: "unreachable" }],
    };
    await render();

    expect(t("restore.prompt.unreachable")).toBe("unavailable");
    expect(byTestId("session-restore-tab-warning-0")!.textContent).toBe(
      t("restore.prompt.unreachable")
    );
  });

  it("says the crash was why the tabs closed after a crash (#8573)", async () => {
    useStartupRestoreStore.setState({ crashedLastTime: true });
    storeState.restorePrompt = {
      tabCount: 3,
      tabs: [
        { title: "a", typeLabel: "Local" },
        { title: "b", typeLabel: "Local" },
        { title: "c", typeLabel: "Local" },
      ],
    };
    await render();
    const text = byTestId("session-restore-dialog")?.textContent;
    expect(text).toContain("Reopen your tabs from before the crash?");
    expect(text).toContain("termiHub quit unexpectedly with 3 tabs open:");
    expect(text).not.toContain("Reopen your last tabs?");
  });

  it("says why it asks when 'Always' was set and the last run crashed (#9369)", async () => {
    useStartupRestoreStore.setState({ crashedLastTime: true, askedAfterCrash: true });
    storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
    await render();
    const text = byTestId("session-restore-dialog")?.textContent;
    expect(text).toContain("Reopen your tabs from before the crash?");
    expect(text).toContain("termiHub quit unexpectedly last time, so it asks before reopening.");
  });

  it.each(["unlockDialogOpen", "recoveryDialogOpen"] as const)(
    "waits while the %s startup dialog is up (#9369)",
    async (flag) => {
      storeState[flag] = true;
      storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
      await render();
      expect(byTestId("session-restore-dialog")).toBeNull();

      storeState[flag] = false;
      await render();
      expect(byTestId("session-restore-dialog")).not.toBeNull();
    }
  );

  it.each(["unlockDialogOpen", "recoveryDialogOpen"] as const)(
    "rebuilds its list once the %s dialog closes, before showing it (#9378)",
    async (flag) => {
      storeState[flag] = true;
      storeState.restorePrompt = {
        tabCount: 1,
        tabs: [{ title: "Built while locked", typeLabel: "SSH" }],
      };
      let finish: () => void = () => {};
      refreshRestorePrompt.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = () => {
              storeState.restorePrompt = {
                tabCount: 1,
                tabs: [
                  {
                    title: "prod",
                    typeLabel: "SSH",
                    reachability: "unreachable",
                    unreachableReason: "connection deleted",
                  },
                ],
              };
              resolve();
            };
          })
      );
      await render();
      expect(refreshRestorePrompt).not.toHaveBeenCalled();

      storeState[flag] = false;
      await render();
      expect(refreshRestorePrompt).toHaveBeenCalledTimes(1);
      // The stale list never shows while the rebuild runs.
      expect(byTestId("session-restore-dialog")).toBeNull();

      await act(async () => finish());
      await render();
      expect(byTestId("session-restore-tabs")?.textContent).toContain("prod");
      expect(byTestId("session-restore-tabs")?.textContent).not.toContain("Built while locked");
      expect(byTestId("session-restore-tab-warning-0")?.textContent).toContain(
        "connection deleted"
      );
      // The gone tab starts unticked, so nothing is chosen.
      expect(byTestId("session-restore-confirm")?.textContent).toBe("Reopen selected");
    }
  );

  it("does not rebuild a prompt that never had to wait (#9378)", async () => {
    storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
    await render();
    expect(byTestId("session-restore-dialog")).not.toBeNull();
    expect(refreshRestorePrompt).not.toHaveBeenCalled();
  });

  it("uses the singular 'tab' after a crash too (#8573)", async () => {
    useStartupRestoreStore.setState({ crashedLastTime: true });
    storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
    await render();
    expect(byTestId("session-restore-dialog")?.textContent).toContain(
      "termiHub quit unexpectedly with 1 tab open:"
    );
  });

  it("uses the singular 'tab' for a single stored tab", async () => {
    storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
    await render();
    expect(byTestId("session-restore-dialog")?.textContent).toContain(
      "termiHub closed with 1 tab open:"
    );
  });

  it("restores all tabs (without remember) when Reopen is clicked", async () => {
    storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
    await render();

    await act(async () => {
      (byTestId("session-restore-confirm") as HTMLElement).click();
    });

    expect(confirmRestorePrompt).toHaveBeenCalledTimes(1);
    expect(confirmRestorePrompt).toHaveBeenCalledWith(false, [0]);
    expect(dismissRestorePrompt).not.toHaveBeenCalled();
  });

  it("starts fresh (without remember) when Start fresh is clicked", async () => {
    storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
    await render();

    await act(async () => {
      (byTestId("session-restore-cancel") as HTMLElement).click();
    });

    expect(dismissRestorePrompt).toHaveBeenCalledTimes(1);
    expect(dismissRestorePrompt).toHaveBeenCalledWith(false);
    expect(confirmRestorePrompt).not.toHaveBeenCalled();
  });

  it("passes remember=true to confirm after ticking 'Remember my choice'", async () => {
    storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
    await render();

    act(() => (byTestId("session-restore-remember") as HTMLElement).click());
    await act(async () => {
      (byTestId("session-restore-confirm") as HTMLElement).click();
    });

    expect(confirmRestorePrompt).toHaveBeenCalledWith(true, [0]);
  });

  describe("select-all header and what 'Don't ask again' stores (#8547)", () => {
    const three: RestorePrompt = {
      tabCount: 3,
      tabs: [
        { title: "a", typeLabel: "SSH" },
        { title: "b", typeLabel: "SSH" },
        { title: "c", typeLabel: "Serial", reachability: "unreachable" },
      ],
    };

    it("counts the ticked tabs and ticks or clears them all", async () => {
      storeState.restorePrompt = three;
      await render();
      // The unreachable tab starts unticked.
      expect(byTestId("session-restore-count")?.textContent).toBe("2 of 3 tabs selected");

      act(() => (byTestId("session-restore-select-all") as HTMLElement).click());
      expect(byTestId("session-restore-count")?.textContent).toBe("3 of 3 tabs selected");
      expect(byTestId("session-restore-confirm")?.textContent).toBe("Reopen");

      act(() => (byTestId("session-restore-select-all") as HTMLElement).click());
      expect(byTestId("session-restore-count")?.textContent).toBe("0 of 3 tabs selected");
      expect(byTestId("session-restore-confirm")?.getAttribute("aria-disabled")).toBe("true");

      act(() => (byTestId("session-restore-tab-checkbox-1") as HTMLElement).click());
      await act(async () => {
        (byTestId("session-restore-confirm") as HTMLElement).click();
      });
      expect(confirmRestorePrompt).toHaveBeenCalledWith(false, [1]);
    });

    it("says a partial pick is not what is remembered", async () => {
      storeState.restorePrompt = three;
      await render();
      expect(byTestId("session-restore-dialog")?.textContent).toContain("Don't ask again");
      expect(byTestId("session-restore-dialog")?.textContent).not.toContain("Remember my choice");
      expect(byTestId("session-restore-remember-hint")?.textContent).toBe(
        "With Reopen, termiHub reopens all tabs at every start, not only the ticked ones. With Start fresh, it never reopens them."
      );

      act(() => (byTestId("session-restore-select-all") as HTMLElement).click());
      expect(byTestId("session-restore-remember-hint")?.textContent).toBe(
        "With Reopen, termiHub reopens all tabs at every start without asking. With Start fresh, it never reopens them."
      );
    });
  });

  describe("names the tabs, not the session (#7078)", () => {
    const mixed: RestorePrompt = {
      tabCount: 4,
      tabs: [
        { title: "build shell", typeLabel: "Local" },
        { title: "admin@prod-db", typeLabel: "SSH" },
        { title: "Build desktop", typeLabel: "RDP" },
        { title: "logs", typeLabel: "Agent" },
      ],
    };

    it("asks to reopen the last tabs, never to restore a session", async () => {
      storeState.restorePrompt = mixed;
      await render();

      const dialog = byTestId("session-restore-dialog")!;
      expect(dialog.textContent).toContain("Reopen your last tabs?");
      expect(dialog.textContent).toContain("Choose which tabs to reopen.");
      expect(dialog.textContent).not.toMatch(/session\?/i);
      expect(dialog.textContent).not.toMatch(/previous session/i);
      expect(byTestId("session-restore-confirm")?.textContent).toBe("Reopen");
      expect(byTestId("session-restore-cancel")?.textContent).toBe("Start fresh");
    });

    it("says once that shells start fresh and background sessions reattach", async () => {
      storeState.restorePrompt = mixed;
      await render();

      const note = byTestId("session-restore-note")!;
      expect(note.textContent).toContain("start fresh");
      expect(note.textContent).toContain("programs that were running are not restarted");
      expect(note.textContent).toContain("Background sessions on a remote agent reattach");
      expect(document.querySelectorAll('[data-testid="session-restore-note"]')).toHaveLength(1);
    });

    it("counts the selected tabs on the confirm button", async () => {
      storeState.restorePrompt = mixed;
      await render();

      act(() => (byTestId("session-restore-tab-checkbox-2") as HTMLElement).click());
      expect(byTestId("session-restore-confirm")?.textContent).toBe("Reopen 3 selected");
    });

    it("labels each checkbox with the tab it reopens", async () => {
      storeState.restorePrompt = mixed;
      await render();

      expect(byTestId("session-restore-tab-checkbox-2")?.getAttribute("aria-label")).toBe(
        "Reopen Build desktop"
      );
    });
  });

  it("reads 'Reopen selected', disabled with its reason, when nothing is ticked (#8439)", async () => {
    storeState.restorePrompt = {
      tabCount: 1,
      tabs: [{ title: "one", typeLabel: "SSH" }],
    };
    await render();

    act(() => (byTestId("session-restore-tab-checkbox-0") as HTMLElement).click());
    const confirm = byTestId("session-restore-confirm") as HTMLButtonElement;
    expect(confirm.textContent).toBe("Reopen selected");
    // Off with a reason (#9023): still focusable, aria-disabled.
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    const reason = byTestId("session-restore-confirm-reason")!;
    expect(reason.textContent).toBe("Tick at least one tab to reopen it.");
    expect(confirm.getAttribute("aria-describedby")).toBe(reason.id);
  });

  it("renders each tab through the shared pick row, kind at the end of the name line (#8439)", async () => {
    storeState.restorePrompt = {
      tabCount: 1,
      tabs: [{ title: "one", typeLabel: "SSH", reachability: "unreachable" }],
    };
    await render();

    const row = byTestId("session-restore-tab-0")!;
    expect(row.classList.contains("ui-pick-row")).toBe(true);
    expect(row.querySelector(".ui-pick-row__head .ui-pick-row__kind")?.textContent).toBe("SSH");
    // The offline warning is its own line below the name, with the warning glyph.
    const warning = byTestId("session-restore-tab-warning-0")!;
    expect(warning.closest(".ui-pick-row__status")).not.toBeNull();
    expect(warning.getAttribute("data-kind")).toBe("warning");
    expect(warning.querySelector("svg.ui-inline-status__icon")).not.toBeNull();
  });

  it("renders a checkbox per tab", async () => {
    storeState.restorePrompt = {
      tabCount: 2,
      tabs: [
        { title: "one", typeLabel: "SSH" },
        { title: "two", typeLabel: "Local" },
      ],
    };
    await render();
    expect(byTestId("session-restore-tab-checkbox-0")).not.toBeNull();
    expect(byTestId("session-restore-tab-checkbox-1")).not.toBeNull();
  });

  it("restores only the checked tabs", async () => {
    storeState.restorePrompt = {
      tabCount: 2,
      tabs: [
        { title: "one", typeLabel: "SSH" },
        { title: "two", typeLabel: "Local" },
      ],
    };
    await render();

    // Uncheck the first tab, then confirm.
    act(() => (byTestId("session-restore-tab-checkbox-0") as HTMLElement).click());
    await act(async () => {
      (byTestId("session-restore-confirm") as HTMLElement).click();
    });

    expect(confirmRestorePrompt).toHaveBeenCalledWith(false, [1]);
  });

  it("shows a warning icon and starts unchecked for an unreachable tab", async () => {
    storeState.restorePrompt = {
      tabCount: 2,
      tabs: [
        { title: "reachable", typeLabel: "SSH", reachability: "reachable" },
        {
          title: "/dev/ttyUSB0",
          typeLabel: "Serial",
          reachability: "unreachable",
          unreachableReason: "device offline",
        },
      ],
    };
    await render();

    const warning = byTestId("session-restore-tab-warning-1");
    expect(warning).not.toBeNull();
    expect(warning?.textContent).toContain("device offline");
    // No warning on the reachable tab.
    expect(byTestId("session-restore-tab-warning-0")).toBeNull();

    // The unreachable tab starts unchecked, so restore excludes it by default.
    await act(async () => {
      (byTestId("session-restore-confirm") as HTMLElement).click();
    });
    expect(confirmRestorePrompt).toHaveBeenCalledWith(false, [0]);
  });

  it("disables the confirm button when every tab is unchecked", async () => {
    storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
    await render();

    act(() => (byTestId("session-restore-tab-checkbox-0") as HTMLElement).click());

    const confirm = byTestId("session-restore-confirm") as HTMLButtonElement;
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
  });

  it("passes remember=true to dismiss after ticking 'Remember my choice'", async () => {
    storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
    await render();

    act(() => (byTestId("session-restore-remember") as HTMLElement).click());
    await act(async () => {
      (byTestId("session-restore-cancel") as HTMLElement).click();
    });

    expect(dismissRestorePrompt).toHaveBeenCalledWith(true);
  });

  describe("passive dismissal defers instead of starting fresh (#5155)", () => {
    function pressEscape() {
      const content = byTestId("session-restore-dialog") as HTMLElement;
      content.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
    }

    it("Escape defers and never starts fresh", async () => {
      storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
      await render();

      await act(async () => pressEscape());

      expect(deferRestorePrompt).toHaveBeenCalledTimes(1);
      expect(dismissRestorePrompt).not.toHaveBeenCalled();
      expect(confirmRestorePrompt).not.toHaveBeenCalled();
    });

    it("Escape with 'Remember my choice' ticked still only defers", async () => {
      storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
      await render();

      act(() => (byTestId("session-restore-remember") as HTMLElement).click());
      await act(async () => pressEscape());

      expect(deferRestorePrompt).toHaveBeenCalledTimes(1);
      expect(dismissRestorePrompt).not.toHaveBeenCalled();
    });

    it("a backdrop click defers and never starts fresh", async () => {
      storeState.restorePrompt = { tabCount: 1, tabs: [{ title: "Shell", typeLabel: "Local" }] };
      await render();

      const overlay = document.querySelector(".ui-modal__overlay") as HTMLElement;
      expect(overlay).not.toBeNull();
      await act(async () => {
        overlay.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
        overlay.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
        overlay.click();
      });

      expect(deferRestorePrompt).toHaveBeenCalledTimes(1);
      expect(dismissRestorePrompt).not.toHaveBeenCalled();
    });
  });

  describe("tabs grouped by window (#8684)", () => {
    const multiWindow: RestorePrompt = {
      tabCount: 4,
      tabs: [
        { title: "main-a", typeLabel: "SSH" },
        { title: "w2-a", typeLabel: "Local", windowId: "win-2" },
        { title: "main-b", typeLabel: "Serial" },
        { title: "w2-b", typeLabel: "Local", windowId: "win-2" },
      ],
    };

    it("keeps one flat list when every tab was in one window", async () => {
      storeState.restorePrompt = {
        tabCount: 2,
        tabs: [
          { title: "a", typeLabel: "SSH" },
          { title: "b", typeLabel: "Local" },
        ],
      };
      await render();
      expect(document.querySelector('[data-testid^="session-restore-window-"]')).toBeNull();
      expect(byTestId("session-restore-tab-0")).not.toBeNull();
    });

    it("groups the rows under one heading per window, main first", async () => {
      storeState.restorePrompt = multiWindow;
      await render();

      expect(byTestId("session-restore-window-main-label")?.textContent).toBe(
        "Main window · 2 tabs"
      );
      expect(byTestId("session-restore-window-win-2-label")?.textContent).toBe("Window 2 · 2 tabs");
      const mainGroup = byTestId("session-restore-window-main");
      const secondGroup = byTestId("session-restore-window-win-2");
      expect(mainGroup?.contains(byTestId("session-restore-tab-0"))).toBe(true);
      expect(mainGroup?.contains(byTestId("session-restore-tab-2"))).toBe(true);
      expect(secondGroup?.contains(byTestId("session-restore-tab-1"))).toBe(true);
      expect(secondGroup?.contains(byTestId("session-restore-tab-3"))).toBe(true);
      // The main window's group comes first.
      const groups = [...document.querySelectorAll('[data-testid^="session-restore-window-"]')]
        .map((el) => el.getAttribute("data-testid"))
        .filter((id) => id && !/-(label|check)$/.test(id));
      expect(groups).toEqual(["session-restore-window-main", "session-restore-window-win-2"]);
    });

    it("a window's box clears or ticks only that window's tabs", async () => {
      storeState.restorePrompt = multiWindow;
      await render();

      act(() => (byTestId("session-restore-window-win-2-check") as HTMLElement).click());
      expect(byTestId("session-restore-count")?.textContent).toBe("2 of 4 tabs selected");
      await act(async () => {
        (byTestId("session-restore-confirm") as HTMLElement).click();
      });
      expect(confirmRestorePrompt).toHaveBeenCalledWith(false, [0, 2]);

      act(() => (byTestId("session-restore-window-win-2-check") as HTMLElement).click());
      expect(byTestId("session-restore-count")?.textContent).toBe("4 of 4 tabs selected");
    });

    it("a window with some tabs unticked shows a mixed box", async () => {
      storeState.restorePrompt = multiWindow;
      await render();

      act(() => (byTestId("session-restore-tab-checkbox-1") as HTMLElement).click());
      expect(byTestId("session-restore-window-win-2-check")?.getAttribute("aria-checked")).toBe(
        "mixed"
      );
      expect(byTestId("session-restore-window-main-check")?.getAttribute("aria-checked")).toBe(
        "true"
      );
    });
  });
});
