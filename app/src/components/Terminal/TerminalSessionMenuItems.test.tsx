/**
 * The session rows of a terminal's menus (#9750): broadcast, logging and
 * recording read the same words and keys in the toolbar's "…" menu, the tab
 * menu and the in-terminal menu, because all of them are built from the
 * palette's action ids and state labels. Logging and recording started from a
 * tab's own menu act on that tab.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { actionLabel } from "@/services/actionLabel";
import { clearOverrides, getActionAccelerator, setOverride } from "@/services/keybindings";
import { t } from "@/i18n/catalog";
import { TooltipProvider } from "@/components/ui";
import { getActiveTab, useAppStore } from "@/store/appStore";
import { useSessionLoggingStore } from "@/store/sessionLoggingState";
import type { TerminalTab } from "@/types/terminal";
import { terminalBroadcastMenuEntries } from "./TerminalBroadcastMenuItems";
import {
  terminalSessionMenuEntries,
  type TerminalSessionMenuState,
} from "./TerminalSessionMenuItems";
import { TerminalToolbarMore, type TerminalToolbarMoreProps } from "./TerminalToolbarMore";
import { Tab } from "./Tab";

const logging = vi.hoisted(() => ({
  startSessionLogging: vi.fn(() => Promise.resolve()),
  stopSessionLogging: vi.fn(() => Promise.resolve()),
}));
vi.mock("./sessionLoggingActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sessionLoggingActions")>()),
  ...logging,
}));

// The tab menu reads the live broadcast; a test turns one on with this tab as its source.
const bcast = vi.hoisted(() => ({ active: false, source: "" }));
vi.mock("@/store/useBroadcastRoles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store/useBroadcastRoles")>();
  return {
    ...actual,
    useBroadcastRoles: () => {
      const real = actual.useBroadcastRoles();
      if (!bcast.active) return real;
      return { ...real, active: true, sourceTabId: bcast.source, roleOf: () => "source" as const };
    },
  };
});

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

const noop = () => {};
const IDLE: TerminalSessionMenuState = {
  live: true,
  logging: false,
  recording: null,
  title: "bash",
};

describe("terminalSessionMenuEntries (#9750)", () => {
  const actions = { onToggleLogging: noop, onToggleRecording: noop };

  it("offers the palette's Log session output check row, with its key and description", () => {
    setOverride("toggle-session-logging", { key: "l", ctrl: true, shift: true });
    const row = terminalSessionMenuEntries(IDLE, actions).find(
      (e) => e.kind === "check" && e.testId === "tab-context-logging"
    );
    expect(row).toMatchObject({
      kind: "check",
      label: actionLabel("toggle-session-logging"),
      shortcut: getActionAccelerator("toggle-session-logging"),
      description: t("terminalToolbar.logging.description"),
      checked: false,
    });
    expect(row && "shortcut" in row && row.shortcut).toBeTruthy();
  });

  it("ticks the logging row while the tab logs", () => {
    const row = terminalSessionMenuEntries({ ...IDLE, logging: true }, actions).find(
      (e) => e.kind === "check"
    );
    expect(row).toMatchObject({ checked: true, label: actionLabel("toggle-session-logging") });
  });

  it("starts a recording in this tab, in the palette's words and key", () => {
    const row = terminalSessionMenuEntries(IDLE, actions).find(
      (e) => e.kind === "item" && e.testId === "tab-context-record"
    );
    expect(row).toMatchObject({
      label: actionLabel("toggle-macro-recording", { recording: false, runTarget: "bash" }),
      shortcut: getActionAccelerator("toggle-macro-recording"),
    });
    expect(row && "label" in row && row.label).toBe("Start recording in bash");
  });

  it("stops the recording of this tab in the palette's words", () => {
    const entries = terminalSessionMenuEntries({ ...IDLE, recording: "here" }, actions);
    expect(entries.find((e) => "testId" in e && e.testId === "tab-context-record")).toBeUndefined();
    expect(
      entries.find((e) => e.kind === "item" && e.testId === "tab-context-stop-recording")
    ).toMatchObject({
      label: actionLabel("toggle-macro-recording", { recording: true, runTarget: "bash" }),
      shortcut: getActionAccelerator("toggle-macro-recording"),
    });
  });

  it("offers no record row while another tab is recorded", () => {
    const ids = terminalSessionMenuEntries({ ...IDLE, recording: "elsewhere" }, actions).map((e) =>
      "testId" in e ? e.testId : e.kind
    );
    expect(ids).toEqual(["tab-context-logging"]);
  });

  it("offers nothing to start on a tab without a live session; a running log can still stop", () => {
    expect(terminalSessionMenuEntries({ ...IDLE, live: false }, actions)).toEqual([]);
    const ids = terminalSessionMenuEntries(
      { ...IDLE, live: false, logging: true, recording: "here" },
      actions
    ).map((e) => ("testId" in e ? e.testId : e.kind));
    expect(ids).toEqual(["tab-context-logging", "tab-context-stop-recording"]);
  });
});

describe("terminalBroadcastMenuEntries in the palette's words (#9750)", () => {
  const actions = { onStart: noop, onStop: noop, onAdd: noop, onRemove: noop };

  it("starts with the toggle-broadcast label and key", () => {
    const [start] = terminalBroadcastMenuEntries(
      { active: false, role: "none", inRange: false },
      actions
    );
    expect(start).toMatchObject({
      testId: "tab-context-broadcast",
      label: actionLabel("toggle-broadcast", { broadcasting: false }),
      shortcut: getActionAccelerator("toggle-broadcast"),
    });
    expect(start.label).toBe("Start broadcasting input…");
    expect(start.shortcut).toBeTruthy();
  });

  it("stops with the toggle-broadcast label and key, after Add / Remove", () => {
    const entries = terminalBroadcastMenuEntries(
      { active: true, role: "none", inRange: true },
      actions
    );
    expect(entries.map((e) => e.testId)).toEqual([
      "tab-context-broadcast-add",
      "tab-context-broadcast-stop",
    ]);
    expect(entries[1]).toMatchObject({
      label: actionLabel("toggle-broadcast", { broadcasting: true }),
      shortcut: getActionAccelerator("toggle-broadcast"),
    });
    expect(entries[1].label).toBe("Stop broadcasting input");
  });
});

// ── The toolbar's "…" menu and the tab menu say the same ─────────────────────

let root: Root | null = null;
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** A row's words without its key, and its key. */
function rowText(testId: string): { label: string; key: string | null } {
  const row = q(testId);
  if (!row) throw new Error(`no row ${testId}`);
  const key = row.querySelector(".ui-menu__shortcut")?.textContent ?? null;
  const title = row.querySelector(".ui-menu__title")?.textContent;
  const all = (row.textContent ?? "").replace(key ?? "", "");
  const description = row.querySelector(".ui-menu__description")?.textContent ?? "";
  return { label: (title ?? all.replace(description, "")).trim(), key };
}

function toolbarProps(state: { broadcasting: boolean; logging: boolean; recording: boolean }) {
  const p: TerminalToolbarMoreProps = {
    broadcastActive: state.broadcasting,
    onToggleBroadcast: noop,
    loggingActive: state.logging,
    onToggleLogging: noop,
    recordingLabel: null,
    recording: state.recording,
    onToggleRecording: noop,
    run: null,
    onRunAutomation: noop,
    onStopRun: noop,
  };
  return p;
}

async function openToolbarMenu(state: {
  broadcasting: boolean;
  logging: boolean;
  recording: boolean;
}) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root!.render(
      <TooltipProvider>
        <TerminalToolbarMore {...toolbarProps(state)} />
      </TooltipProvider>
    )
  );
  const trigger = q("terminal-view-more-actions")!;
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true })
    );
  });
  for (let i = 0; i < 20 && !q("terminal-view-more-menu"); i++) {
    await act(async () => {
      await Promise.resolve();
      await nextFrame();
    });
  }
}

/** The terminal whose menus open: the store's active tab, so the toolbar names it too. */
let TAB: TerminalTab;

function openTabMenu() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() =>
    root!.render(
      <TooltipProvider delayDuration={0}>
        <Tab tab={TAB} onActivate={noop} onClose={noop} onDisconnect={noop} />
      </TooltipProvider>
    )
  );
  act(() => {
    q(`tab-${TAB.id}`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  // Broadcast, logging and recording share the Session submenu (#9750).
  act(() => q("tab-context-session")!.click());
}

function unmount() {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
}

/** The toolbar row and the tab-menu row of each session action, by state. */
const PAIRS = (s: { broadcasting: boolean; recording: boolean }) => [
  [
    "terminal-view-broadcast",
    s.broadcasting ? "tab-context-broadcast-stop" : "tab-context-broadcast",
  ],
  ["terminal-view-toggle-logging", "tab-context-logging"],
  ["terminal-view-record", s.recording ? "tab-context-stop-recording" : "tab-context-record"],
];

describe("the toolbar's … menu and the tab menu name the session actions alike (#9750)", () => {
  beforeEach(() => {
    setOverride("toggle-session-logging", { key: "l", ctrl: true, shift: true });
    setOverride("toggle-macro-recording", { key: "r", ctrl: true, shift: true });
    useAppStore.setState({ recording: null });
    useAppStore.getState().addTab("bash", "local");
    const active = getActiveTab(useAppStore.getState())!;
    TAB = { ...active, sessionId: "sess-1" };
    useSessionLoggingStore.setState({ sessions: new Set() });
  });
  afterEach(() => {
    unmount();
    clearOverrides();
    bcast.active = false;
    vi.clearAllMocks();
  });

  it.each([
    { name: "idle", broadcasting: false, logging: false, recording: false },
    { name: "running", broadcasting: true, logging: true, recording: true },
  ])("$name: same label and key", async ({ broadcasting, logging: isLogging, recording }) => {
    if (isLogging) useSessionLoggingStore.setState({ sessions: new Set(["sess-1"]) });
    if (recording) {
      useAppStore.setState({
        recording: {
          tabId: TAB.id,
          tabTitle: "bash",
          keys: 0,
          atPrompt: false,
          judging: 0,
          stopping: false,
          intoEditor: null,
        },
      });
    }
    // The tab menu reads the live broadcast; the toolbar is told.
    bcast.active = broadcasting;
    bcast.source = TAB.id;
    await openToolbarMenu({ broadcasting, logging: isLogging, recording });
    const fromToolbar = PAIRS({ broadcasting, recording }).map(([id]) => rowText(id));
    unmount();
    openTabMenu();
    const fromTab = PAIRS({ broadcasting, recording }).map(([, id]) => rowText(id));
    expect(fromTab).toEqual(fromToolbar);
    for (const row of fromTab) expect(row.key).toBeTruthy();
    expect(q("tab-context-logging")!.getAttribute("aria-checked")).toBe(String(isLogging));
  });

  it("starts logging and recording in the tab whose menu it is", () => {
    const startRecording = vi.fn(() => true);
    useAppStore.setState({ startRecording });
    openTabMenu();
    act(() => q("tab-context-logging")!.click());
    expect(logging.startSessionLogging).toHaveBeenCalledWith("sess-1", {
      tabId: TAB.id,
      name: TAB.title,
    });
    openTabMenu();
    act(() => q("tab-context-record")!.click());
    expect(startRecording).toHaveBeenCalledWith({ tabId: TAB.id });
  });
});
