/**
 * The terminal toolbar's "…" menu (#5756) on the real Menu primitive: the
 * moved actions are menu rows with right-aligned registry shortcuts, the menu
 * is end-aligned to its trigger, and running actions show as chips.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { TerminalToolbarMore, type TerminalToolbarMoreProps } from "./TerminalToolbarMore";
import { useAppStore } from "@/store/appStore";

const serialApi = vi.hoisted(() => ({
  getSerialLineState: vi.fn(() =>
    Promise.resolve({ dtr: false, rts: true, rtsFlowControlled: false })
  ),
  serialLineControl: vi.fn(),
  sendTelnetCommand: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  ...serialApi,
}));

const MENU = '[data-testid="terminal-view-more-menu"]';

let container: HTMLDivElement;
let root: Root;

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function props(overrides: Partial<TerminalToolbarMoreProps> = {}): TerminalToolbarMoreProps {
  return {
    broadcastActive: false,
    onToggleBroadcast: vi.fn(),
    loggingActive: false,
    onToggleLogging: vi.fn(),
    recordingLabel: null,
    recording: (overrides.recordingLabel ?? null) !== null,
    onToggleRecording: vi.fn(),
    run: null,
    onRunAutomation: vi.fn(),
    onStopRun: vi.fn(),
    ...overrides,
  };
}

function render(p: TerminalToolbarMoreProps): void {
  act(() => {
    root.render(
      <TooltipProvider>
        <TerminalToolbarMore {...p} />
      </TooltipProvider>
    );
  });
}

function q(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

async function openMenu(): Promise<HTMLElement> {
  const trigger = q("terminal-view-more-actions")!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
  for (let i = 0; i < 20 && !document.querySelector(MENU); i++) {
    await act(async () => {
      await Promise.resolve();
      await nextFrame();
    });
  }
  const menu = document.querySelector<HTMLElement>(MENU);
  if (!menu) throw new Error("the … menu did not open");
  return menu;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearOverrides();
});

describe("TerminalToolbarMore (#5756)", () => {
  it("is one labelled … trigger; the actions mount only once it opens", () => {
    render(props());
    const trigger = q("terminal-view-more-actions")!;
    expect(trigger.getAttribute("aria-label")).toBe("More terminal actions");
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(q("terminal-view-broadcast")).toBeNull();
  });

  it("lists broadcast, logging, record and play, end-aligned to the trigger", async () => {
    render(props());
    const menu = await openMenu();
    const rows = Array.from(menu.querySelectorAll('[role^="menuitem"]')).map((r) => ({
      id: r.getAttribute("data-testid"),
      text: r.textContent,
    }));
    expect(rows.map((r) => r.id)).toEqual([
      "terminal-view-broadcast",
      "terminal-view-toggle-logging",
      "terminal-view-record",
      "terminal-view-run-automation",
    ]);
    // Each row carries its action's one name (#8735); a click asks for the scope.
    expect(rows[0].text).toContain("Start broadcasting input…");
    expect(rows[3].text).toContain("Run automation…");
    expect(menu.getAttribute("data-align")).toBe("end");
  });

  it("right-aligns each bound action's shortcut from the registry", async () => {
    setOverride("toggle-broadcast", { key: "F6" });
    setOverride("toggle-macro-recording", { key: "F4", ctrl: true });
    render(props());
    await openMenu();
    const shortcut = (id: string) => q(id)!.querySelector(".ui-menu__shortcut")?.textContent;
    expect(shortcut("terminal-view-broadcast")).toBe("F6");
    expect(shortcut("terminal-view-record")).toBe("Ctrl+F4");
    // Logging and playback ship unbound (#5779), so nothing is invented.
    expect(shortcut("terminal-view-toggle-logging")).toBeUndefined();
    expect(shortcut("terminal-view-run-automation")).toBeUndefined();
  });

  it("names the logging and play shortcuts once the user binds them (#5779)", async () => {
    setOverride("toggle-session-logging", { key: "L", alt: true, shift: true });
    setOverride("play-macro", { key: "F5", ctrl: true });
    render(props());
    await openMenu();
    const shortcut = (id: string) => q(id)!.querySelector(".ui-menu__shortcut")?.textContent;
    expect(shortcut("terminal-view-toggle-logging")).toBe("Shift+Alt+L");
    expect(shortcut("terminal-view-run-automation")).toBe("Ctrl+F5");
  });

  it("names the bound shortcut on the logging and playback chips (#5779)", () => {
    setOverride("toggle-session-logging", { key: "L", alt: true, shift: true });
    setOverride("play-macro", { key: "F5", ctrl: true });
    render(
      props({
        loggingActive: true,
        run: {
          chipLabel: "Stop “Deploy” (33 % typed)",
        },
      })
    );
    expect(q("terminal-view-active-logging")!.getAttribute("aria-label")).toBe(
      "Stop logging output (Shift+Alt+L)"
    );
    expect(q("terminal-view-active-playback")!.getAttribute("aria-label")).toBe(
      "Stop “Deploy” (33 % typed) (Ctrl+F5)"
    );
  });

  it("shows logging as the shared check-box row, ticked only while on (#5849, #8044)", async () => {
    render(props());
    let menu = await openMenu();
    const row = (id: string) => q(id)!;
    const box = (id: string) => row(id).querySelector(".ui-menu__check");
    expect(row("terminal-view-toggle-logging").getAttribute("role")).toBe("menuitemcheckbox");
    expect(row("terminal-view-toggle-logging").getAttribute("aria-checked")).toBe("false");
    expect(box("terminal-view-toggle-logging")?.getAttribute("data-menu-check")).toBe("unchecked");
    // Broadcast, record and play are actions, not on/off rows.
    for (const id of [
      "terminal-view-broadcast",
      "terminal-view-record",
      "terminal-view-run-automation",
    ]) {
      expect(row(id).getAttribute("role")).toBe("menuitem");
      expect(row(id).hasAttribute("aria-checked")).toBe(false);
    }
    // No bare tick anywhere. Only the on/off row draws a check box, in the icon
    // column, so it is the row's one leading glyph and labels line up (#8367).
    expect(menu.querySelector(".lucide-check")).toBeNull();
    expect(menu.querySelectorAll(".ui-menu__check")).toHaveLength(1);
    expect(row("terminal-view-toggle-logging").firstElementChild).toBe(
      box("terminal-view-toggle-logging")
    );
    act(() => root.unmount());
    root = createRoot(container);

    render(props({ loggingActive: true }));
    menu = await openMenu();
    expect(row("terminal-view-toggle-logging").getAttribute("aria-checked")).toBe("true");
    expect(box("terminal-view-toggle-logging")?.getAttribute("data-menu-check")).toBe("checked");
    expect(row("terminal-view-toggle-logging").querySelector(".ui-menu__title")?.textContent).toBe(
      "Log session output"
    );
    expect(menu).not.toBeNull();
  });

  it("says Stop recording on the record row while a recording runs (#8044)", async () => {
    render(props());
    await openMenu();
    // No terminal is active in this test: the palette's words (#8735).
    expect(q("terminal-view-record")!.textContent).toBe("Open a terminal and record");
    expect(q("terminal-view-record")!.querySelector(".lucide-circle-dot")).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(container);

    const p = props({ recording: true, recordingLabel: "Stop recording" });
    render(p);
    await openMenu();
    const row = q("terminal-view-record")!;
    // The chip's words, so the menu says what a click does.
    expect(row.textContent).toBe("Stop recording");
    expect(row.getAttribute("data-active")).toBe("true");
    expect(row.querySelector(".lucide-stop")).not.toBeNull();
    await act(async () => row.click());
    expect(p.onToggleRecording).toHaveBeenCalledTimes(1);
  });

  it("says Stop recording while the strip above the terminals owns the recording", async () => {
    // No chip (recordingLabel null), yet a recording runs.
    render(props({ recording: true, recordingLabel: null }));
    await openMenu();
    expect(q("terminal-view-record")!.textContent).toBe("Stop recording");
  });

  it("says on the logging row that a transcript holds everything printed (#7761)", async () => {
    render(props());
    await openMenu();
    const description = q("terminal-view-toggle-logging")!.querySelector(".ui-menu__description");
    expect(description?.textContent).toMatch(/everything the session prints/i);
  });

  it("toggles logging from its checkbox row", async () => {
    const p = props({ loggingActive: true });
    render(p);
    await openMenu();
    await act(async () => q("terminal-view-toggle-logging")!.click());
    expect(p.onToggleLogging).toHaveBeenCalledTimes(1);
  });

  it("fires the row's action on select", async () => {
    const p = props();
    render(p);
    await openMenu();
    await act(async () => q("terminal-view-run-automation")!.click());
    expect(p.onRunAutomation).toHaveBeenCalledTimes(1);
  });

  it("shows a chip per running action and the count on the trigger", () => {
    render(
      props({
        broadcastActive: true,
        loggingActive: true,
        recordingLabel: "Stop recording",
        run: {
          chipLabel: "Stop “Deploy” (50 % typed)",
        },
      })
    );
    const chips = Array.from(
      q("terminal-view-active-states")!.querySelectorAll("button"),
      (b) => b.textContent
    );
    expect(chips).toEqual([
      "Broadcasting",
      "Stop recording",
      "Stop “Deploy” (50 % typed)",
      "Stop logging",
    ]);
    expect(q("terminal-view-more-actions")!.getAttribute("data-active-count")).toBe("4");
  });

  it("stops a step-by-step run from its chip and its menu row (#8581)", async () => {
    const p = props({
      run: {
        chipLabel: "Stop “Health check” (step 2 of 3)",
      },
    });
    render(p);
    expect(q("terminal-view-active-playback")!.textContent).toBe(
      "Stop “Health check” (step 2 of 3)"
    );
    act(() => q("terminal-view-active-playback")!.click());
    expect(p.onStopRun).toHaveBeenCalledTimes(1);
    await openMenu();
    // The chip's words, as the palette says them (#8735).
    expect(q("terminal-view-run-automation")!.textContent).toContain(
      "Stop “Health check” (step 2 of 3)"
    );
  });

  it("stops an action from its chip", () => {
    const p = props({ broadcastActive: true });
    render(p);
    act(() => q("terminal-view-active-broadcast")!.click());
    expect(p.onToggleBroadcast).toHaveBeenCalledTimes(1);
  });

  it("names the source on the broadcast chip of a tab that is not it (#9114)", () => {
    render(props({ broadcastActive: true, broadcastLabel: "Broadcasting from “router-1”" }));
    expect(q("terminal-view-active-broadcast")!.textContent).toContain(
      "Broadcasting from “router-1”"
    );
  });
});

describe("Maximize panel row (#8864)", () => {
  it("lists Maximize panel first, with its live shortcut, and fires it", async () => {
    setOverride("zoom-panel", { key: "F7", alt: true });
    const onToggleMaximize = vi.fn();
    render(props({ onToggleMaximize }));
    const menu = await openMenu();
    const first = menu.querySelector('[role^="menuitem"]')!;
    expect(first.getAttribute("data-testid")).toBe("terminal-view-maximize-panel");
    expect(first.textContent).toContain("Maximize panel");
    expect(first.textContent).toContain("Alt+F7");
    await act(async () => q("terminal-view-maximize-panel")!.click());
    expect(onToggleMaximize).toHaveBeenCalledTimes(1);
  });

  it("says Restore panel while a tab is maximized", async () => {
    render(props({ onToggleMaximize: vi.fn(), maximized: true }));
    await openMenu();
    expect(q("terminal-view-maximize-panel")!.textContent).toContain("Restore panel");
  });

  it("sits with Merge and Even out when the window is split", async () => {
    render(props({ onToggleMaximize: vi.fn(), onMergePanel: vi.fn(), onEvenOutPanels: vi.fn() }));
    const menu = await openMenu();
    const ids = Array.from(menu.querySelectorAll('[role^="menuitem"]'))
      .slice(0, 3)
      .map((r) => r.getAttribute("data-testid"));
    expect(ids).toEqual([
      "terminal-view-maximize-panel",
      "terminal-view-merge-panel",
      "terminal-view-even-out-panels",
    ]);
  });

  it("is absent without an active tab", async () => {
    render(props());
    await openMenu();
    expect(q("terminal-view-maximize-panel")).toBeNull();
  });
});

describe("serial section (#6753)", () => {
  it("is absent on a tab that is not serial", async () => {
    render(props());
    await openMenu();
    expect(q("terminal-view-serial-break")).toBeNull();
  });

  it("shows Send break, ticked Assert DTR / RTS rows and Pulse DTR on a serial tab", async () => {
    render(props({ serialTab: { id: "t1", sessionId: "s1" } }));
    await openMenu();
    await act(async () => {
      await Promise.resolve();
    });

    expect(serialApi.getSerialLineState).toHaveBeenCalledWith("s1");
    expect(q("terminal-view-serial-break")!.textContent).toContain("Send break");
    expect(q("terminal-view-serial-pulse-dtr")!.textContent).toContain("Pulse DTR (reset board)");
    expect(q("terminal-view-serial-dtr")!.textContent).toContain("Assert DTR");
    expect(q("terminal-view-serial-rts")!.textContent).toContain("Assert RTS");
    expect(q("terminal-view-serial-dtr")!.getAttribute("aria-checked")).toBe("false");
    expect(q("terminal-view-serial-rts")!.getAttribute("aria-checked")).toBe("true");
  });
});

describe("telnet section (#9546)", () => {
  it("shows Send break on a telnet tab, the same row a serial tab has", async () => {
    render(props({ telnetTab: { id: "t1", sessionId: "s1" } }));
    await openMenu();

    const row = q("terminal-view-telnet-break")!;
    expect(row.textContent).toContain("Send break");
    expect(q("terminal-view-serial-break")).toBeNull();
    expect(q("terminal-view-serial-dtr")).toBeNull();

    await act(async () => {
      row.click();
      await Promise.resolve();
    });
    expect(serialApi.sendTelnetCommand).toHaveBeenCalledWith("s1", "break");
  });

  it("names the binding of Send break, shared with serial tabs", async () => {
    setOverride("serial-send-break", { key: "F8", ctrl: true });
    render(props({ telnetTab: { id: "t1", sessionId: "s1" } }));
    await openMenu();
    expect(q("terminal-view-telnet-break")!.querySelector(".ui-menu__shortcut")?.textContent).toBe(
      "Ctrl+F8"
    );
  });

  it("offers Are you there after Send break and sends IAC AYT (#9570)", async () => {
    render(props({ telnetTab: { id: "t1", sessionId: "s1" } }));
    await openMenu();

    const row = q("terminal-view-telnet-are-you-there")!;
    expect(row.textContent).toContain("Are you there");
    expect(q("terminal-view-serial-break")).toBeNull();

    await act(async () => {
      row.click();
      await Promise.resolve();
    });
    expect(serialApi.sendTelnetCommand).toHaveBeenCalledWith("s1", "areYouThere");
  });

  it("names a key bound to Are you there", async () => {
    setOverride("telnet-are-you-there", { key: "F9", ctrl: true });
    render(props({ telnetTab: { id: "t1", sessionId: "s1" } }));
    await openMenu();
    expect(
      q("terminal-view-telnet-are-you-there")!.querySelector(".ui-menu__shortcut")?.textContent
    ).toBe("Ctrl+F9");
  });
});

describe("serial local echo and line ending (#7110)", () => {
  beforeEach(() => {
    useAppStore.setState({ tabLocalEcho: {}, tabTerminalOptions: {} });
  });

  it("shows Echo input locally unticked by default and flips it for the tab", async () => {
    render(props({ serialTab: { id: "t1", sessionId: "s1" } }));
    await openMenu();
    const row = q("terminal-view-serial-local-echo")!;
    expect(row.textContent).toContain("Echo input locally");
    expect(row.getAttribute("aria-checked")).toBe("false");

    act(() => row.click());
    expect(useAppStore.getState().tabLocalEcho.t1).toBe(true);
  });

  it("ticks Local echo when the tab has it on", async () => {
    useAppStore.setState({ tabLocalEcho: { t1: true } });
    render(props({ serialTab: { id: "t1", sessionId: "s1" } }));
    await openMenu();
    expect(q("terminal-view-serial-local-echo")!.getAttribute("aria-checked")).toBe("true");
  });

  it("names the ending Enter sends in the Line ending row", async () => {
    useAppStore.setState({ tabTerminalOptions: { t1: { lineEnding: "crlf" } } });
    render(props({ serialTab: { id: "t1", sessionId: "s1" } }));
    await openMenu();
    expect(q("terminal-view-serial-line-ending")!.textContent).toContain("Line ending: CR+LF");
  });
});

describe("logging chip (#8816, #8817)", () => {
  it("reads as the control it is, naming the transcript, like the recording chip", () => {
    setOverride("toggle-session-logging", { key: "L", alt: true, shift: true });
    render(props({ loggingActive: true, loggingTranscript: { path: "/logs/sessions/web-1.log" } }));
    const chip = q("terminal-view-active-logging")!;
    expect(chip.textContent).toBe("Stop logging");
    expect(chip.className).toContain("terminal-view__state-chip--logging");
    expect(chip.getAttribute("aria-label")).toBe(
      "Logging this session to “web-1.log”. Click to stop. (Shift+Alt+L)"
    );
  });

  it("shows a transcript that can no longer be written in the error tone", () => {
    render(
      props({
        loggingActive: true,
        loggingTranscript: { path: "/logs/sessions/web-1.log", writeError: "disk full" },
      })
    );
    const chip = q("terminal-view-active-logging")!;
    expect(chip.textContent).toBe("Stop logging (writes failing)");
    expect(chip.className).toContain("terminal-view__state-chip--error");
    expect(chip.getAttribute("aria-label")).toContain("Couldn't write to “web-1.log”: disk full");
  });
});
