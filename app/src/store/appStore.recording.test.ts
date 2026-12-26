/**
 * Recording what the user types (#1674, #5818 slice 8): one terminal at a time,
 * every byte and its timing, and a take that only a save or a discard ends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn(() => vi.fn()) }));
vi.mock("@/services/automationApi", () => ({
  listAutomations: vi.fn(() => Promise.resolve([])),
  saveAutomation: vi.fn((a: unknown) => Promise.resolve(a)),
  deleteAutomation: vi.fn(() => Promise.resolve()),
}));

import { listAutomations, saveAutomation } from "@/services/automationApi";
import { toast } from "@/components/ui";
import { seedLayoutState } from "@/test/layoutState";
import type { Automation } from "@/types/generated/Automation";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import { useAppStore } from "./appStore";
import { automationLibraryState } from "./slices/automationStoreState";
import { recordingSteps, type SaveTakeRequest } from "./slices/recordingSlice";
import { STOP_READ_LIMIT_MS } from "@/services/inputRecorder";
import {
  readTerminalPrompt,
  registerTerminalPrompt,
  screenPromptReader,
  type PromptReader,
} from "@/services/passwordPrompt";
import { __emitSessionViewForTest, type ProjectedSessionLifecycle } from "./sessionBridge";

let version = 1000;
/** Set the projected sessions. */
function emitSessionViewForTest(
  sessions: Record<string, Partial<ProjectedSessionLifecycle>>
): void {
  version += 1;
  __emitSessionViewForTest(
    { sessions: sessions as Record<string, ProjectedSessionLifecycle> },
    version
  );
}

const store = () => useAppStore.getState();

function tab(id: string, over: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: id,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "leaf",
    isActive: id === "a",
    ...over,
  };
}

function seedTabs(tabs: TerminalTab[], active: string | null = tabs[0]?.id ?? null): void {
  const leaf: LeafPanel = { type: "leaf", id: "leaf", tabs, activeTabId: active };
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf" });
}

/** Record `keys` on terminal a and stop. */
function record(...keys: string[]): void {
  store().startRecording();
  for (const key of keys) store().recordInput("a", key);
  store().stopRecording();
}

const existing: Automation = {
  id: "x",
  name: "Deploy",
  tags: ["ops"],
  steps: [{ kind: "send-command", command: "make" }],
  triggers: [{ kind: "hotkey", binding: "F8" }],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  emitSessionViewForTest({});
  vi.clearAllMocks();
  seedTabs([tab("a"), tab("b")]);
  vi.spyOn(toast, "info").mockReturnValue("t");
  vi.spyOn(toast, "error").mockReturnValue("t");
});
afterEach(() => {
  if (store().recording) store().stopRecording();
  vi.restoreAllMocks();
});

describe("starting", () => {
  it("binds to the active terminal and focuses it", () => {
    const focused: string[] = [];
    const listen = (e: Event) => focused.push((e as CustomEvent).detail.tabId);
    window.addEventListener("termihub:focus-terminal", listen);
    expect(store().startRecording()).toBe(true);
    window.removeEventListener("termihub:focus-terminal", listen);
    expect(store().recording).toMatchObject({ tabId: "a", tabTitle: "a", keys: 0 });
    expect(focused).toEqual(["a"]);
  });

  it.each<[string, () => void]>([
    ["no tab", () => seedTabs([])],
    ["an editor tab", () => seedTabs([tab("a", { contentType: "settings" })])],
    ["a terminal that is not connected", () => seedTabs([tab("a", { sessionId: null })])],
  ])("with %s says to open a terminal", (_name, seed) => {
    seed();
    expect(store().startRecording()).toBe(false);
    expect(store().recording).toBeNull();
    expect(toast.info).toHaveBeenCalledWith("Open a terminal to record in");
  });

  it("with an unsaved take asks about that first, and loses neither", () => {
    record("ls\r");
    store().setRecordingSaveOpen(false);
    expect(store().startRecording()).toBe(false);
    expect(store()).toMatchObject({ recordingSaveOpen: true, recordingStartHeld: true });
    expect(store().recordedTake?.chunks).toHaveLength(1);
  });

  it("does nothing while a recording runs", () => {
    store().startRecording();
    store().recordInput("a", "x");
    expect(store().startRecording({ tabId: "b" })).toBe(false);
    expect(store().recording).toMatchObject({ tabId: "a", keys: 1 });
  });
});

describe("what is recorded", () => {
  it("is what is sent to its own terminal, byte for byte with the delays", () => {
    const now = vi.spyOn(performance, "now");
    store().startRecording();
    now.mockReturnValue(1000);
    store().recordInput("a", "l");
    store().recordInput("b", "other terminal");
    now.mockReturnValue(1200);
    store().recordInput("a", "\x1b[A");
    now.mockReturnValue(1250);
    store().recordInput("a", "\x1b[200~grüße\r\n🚀\x1b[201~");
    expect(store().recording?.keys).toBe(3);
    store().stopRecording();
    expect(store().recordedTake?.chunks).toEqual([
      { data: "l", delayMs: 0 },
      { data: "\x1b[A", delayMs: 200 },
      { data: "\x1b[200~grüße\r\n🚀\x1b[201~", delayMs: 50 },
    ]);
  });

  it("holds a paste in the place it was asked for", () => {
    store().startRecording();
    const paste = store().reserveRecordedPaste("a");
    expect(store().reserveRecordedPaste("b")).toBeNull();
    store().recordInput("a", "typed after");
    paste!.fill("pasted");
    store().stopRecording();
    expect(store().recordedTake?.chunks.map((c) => c.data)).toEqual(["pasted", "typed after"]);
  });

  it("leaves out a paste that lands after Stop", () => {
    store().startRecording();
    const paste = store().reserveRecordedPaste("a");
    store().recordInput("a", "x");
    store().stopRecording();
    const take = store().recordedTake;
    paste!.fill("late");
    expect(store().recordedTake).toBe(take);
    expect(take?.chunks.map((c) => c.data)).toEqual(["x"]);
  });

  it("is nothing while no recording runs", () => {
    store().recordInput("a", "noise");
    expect(store().reserveRecordedPaste("a")).toBeNull();
    expect(store().recordedTake).toBeNull();
  });

  it("says while a password prompt is answered", () => {
    store().startRecording();
    store().recordInput("a", "x", (then) => then("Password: "));
    expect(store().recording?.atPrompt).toBe(true);
    store().recordInput("a", "\r", (then) => then("Password: "));
    expect(store().recording?.atPrompt).toBe(false);
  });

  it("counts the keys whose prompt is still being read", () => {
    const answers: ((before: string) => void)[] = [];
    store().startRecording();
    expect(store().recording?.judging).toBe(0);
    store().recordInput("a", "x", (then) => answers.push(then));
    store().recordInput("a", "\r", (then) => answers.push(then));
    expect(store().recording?.judging).toBe(2);
    answers[0]("$ ");
    expect(store().recording?.judging).toBe(1);
    answers[1]("$ x");
    expect(store().recording?.judging).toBe(0);
  });
});

describe("stopping", () => {
  it("keeps the take and asks what to do with it", () => {
    record("ls\r");
    expect(store()).toMatchObject({ recording: null, recordingSaveOpen: true });
    expect(store().recordedTake).toMatchObject({ tabTitle: "a", ended: "stopped" });
  });

  it("with nothing typed says so and asks nothing", () => {
    record();
    expect(store()).toMatchObject({ recordedTake: null, recordingSaveOpen: false });
    expect(toast.info).toHaveBeenCalledWith("Nothing was typed, so nothing was recorded");
  });

  it("is a no-op when nothing is recorded", () => {
    store().stopRecording();
    expect(store().recordedTake).toBeNull();
  });

  it("toggles", () => {
    store().toggleRecording();
    expect(store().recording).not.toBeNull();
    store().recordInput("a", "x");
    store().toggleRecording();
    expect(store().recordedTake).not.toBeNull();
  });
});

describe("a Stop right after Enter (#7263)", () => {
  afterEach(() => void vi.useRealTimers());

  /** Start, type `true` and an Enter whose read has not answered yet, and Stop. */
  function stopBeforeTheRead(): (before: string) => void {
    vi.useFakeTimers();
    let answer = (_: string) => {};
    store().startRecording();
    store().recordInput("a", "true", (then) => then("$ "));
    store().recordInput("a", "\r", (then) => ((answer = then), undefined));
    store().stopRecording();
    return answer;
  }

  it("waits for the Enter's read: it stays one keys part with its Enter", () => {
    const answer = stopBeforeTheRead();
    expect(store().recording).toMatchObject({ stopping: true, judging: 1 });
    expect(store().recordedTake).toBeNull();
    // Typed while stopping is not part of the take.
    store().recordInput("a", "late");
    expect(store().reserveRecordedPaste("a")).toBeNull();
    vi.advanceTimersByTime(STOP_READ_LIMIT_MS / 2);
    answer("$ true");
    expect(store().recording).toBeNull();
    expect(store().recordedTake?.secrets).toEqual([]);
    expect(recordingSteps(store().recordedTake!, false)).toEqual([
      {
        kind: "type-keys",
        chunks: [
          { data: "true", delayMs: 0 },
          { data: "\r", delayMs: 0 },
        ],
        timing: "recorded",
        recorded: true,
      },
    ]);
  });

  it("keeps the Enter apart when its read never answers", () => {
    stopBeforeTheRead();
    vi.advanceTimersByTime(STOP_READ_LIMIT_MS - 1);
    expect(store().recordedTake).toBeNull();
    vi.advanceTimersByTime(1);
    expect(store().recording).toBeNull();
    expect(store().recordedTake?.secrets).toEqual([{ start: 1, end: 2, prompt: "" }]);
  });

  it("stops at once with nothing pending", () => {
    vi.useFakeTimers();
    store().startRecording();
    store().recordInput("a", "ls\r", (then) => then("$ "));
    store().stopRecording();
    expect(store().recording).toBeNull();
    expect(store().recordedTake?.chunks).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps nothing when the recording is canceled while stopping", () => {
    stopBeforeTheRead();
    store().cancelRecording();
    vi.advanceTimersByTime(STOP_READ_LIMIT_MS);
    expect(store()).toMatchObject({ recording: null, recordedTake: null });
  });
});

describe("the recorded terminal", () => {
  const start = () => {
    store().startRecording();
    store().recordInput("a", "typed");
  };

  it("being closed, or moved to another window, stops and keeps the take", () => {
    start();
    seedTabs([tab("b")]);
    store().followRecordedTerminal();
    expect(store().recordedTake).toMatchObject({ ended: "tab-gone", tabTitle: "a" });
    expect(store().recordedTake?.chunks).toHaveLength(1);
  });

  it("moving to another panel or group changes nothing", () => {
    start();
    const other: LeafPanel = { type: "leaf", id: "other", tabs: [tab("a")], activeTabId: "a" };
    seedLayoutState({ rootPanel: other, activePanelId: "other" });
    store().followRecordedTerminal();
    store().recordInput("a", "more");
    expect(store().recording).toMatchObject({ tabId: "a", keys: 2 });
  });

  it.each(["clean", "killed"] as const)("ending its session (%s) stops and keeps", (reason) => {
    start();
    emitSessionViewForTest({ a: { status: "connected", exit: { code: 0, reason } } });
    store().followRecordedTerminal();
    expect(store().recordedTake).toMatchObject({ ended: "session-ended" });
  });

  it("being disconnected by the user stops and keeps", () => {
    start();
    emitSessionViewForTest({ a: { status: "disconnected", endReason: "user" } });
    store().followRecordedTerminal();
    expect(store().recordedTake?.ended).toBe("session-ended");
  });

  it("dropping and reconnecting goes on recording, in one take", () => {
    start();
    emitSessionViewForTest({
      a: {
        status: "disconnected",
        endReason: "unexpected",
        exit: { code: null, reason: "dropped" },
      },
    });
    store().followRecordedTerminal();
    emitSessionViewForTest({
      a: { status: "reconnecting", exit: { code: null, reason: "killed" } },
    });
    store().followRecordedTerminal();
    emitSessionViewForTest({ a: { status: "connected" } });
    store().followRecordedTerminal();
    store().recordInput("a", "after");
    store().stopRecording();
    expect(store().recordedTake?.chunks.map((c) => c.data)).toEqual(["typed", "after"]);
  });
});

describe("saving", () => {
  it("stores a new automation of one recorded step", async () => {
    record("echo hi", "\r");
    const id = await store().saveRecordedTake({
      to: "new",
      name: "Greeting",
      description: "says hi",
      tags: ["demo"],
      keepSecrets: false,
    });
    expect(saveAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        id,
        name: "Greeting",
        description: "says hi",
        tags: ["demo"],
        triggers: [],
        steps: [expect.objectContaining({ kind: "type-keys", timing: "recorded", recorded: true })],
      })
    );
    expect(store()).toMatchObject({ recordedTake: null, recordingSaveOpen: false });
  });

  it("adds to an existing automation at the end, and changes nothing else of it", async () => {
    useAppStore.setState(automationLibraryState([existing]));
    vi.mocked(listAutomations).mockResolvedValue([existing]);
    record("ls\r");
    await store().saveRecordedTake({ to: "existing", automationId: "x", keepSecrets: false });
    expect(saveAutomation).toHaveBeenCalledWith({
      ...existing,
      steps: [
        ...existing.steps,
        {
          kind: "type-keys",
          chunks: [{ data: "ls\r", delayMs: 0 }],
          timing: "recorded",
          recorded: true,
        },
      ],
    });
  });

  it.each<[string, () => void, "new" | "existing"]>([
    [
      "the backend fails",
      () => vi.mocked(saveAutomation).mockRejectedValueOnce(new Error("x")),
      "new",
    ],
    ["the automation is gone", () => undefined, "existing"],
  ])("keeps the take and the dialog when %s", async (_name, arrange, to) => {
    record("ls\r");
    arrange();
    const request: SaveTakeRequest =
      to === "new"
        ? { to, name: "n", tags: [], keepSecrets: false }
        : { to, automationId: "gone", keepSecrets: false };
    await expect(store().saveRecordedTake(request)).rejects.toThrow();
    expect(store()).toMatchObject({ recordingSaveOpen: true });
    expect(store().recordedTake?.chunks).toHaveLength(1);
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't save the recording",
      expect.objectContaining({ description: expect.any(String) })
    );
  });

  describe("what was typed at a password prompt", () => {
    const take = () => {
      store().startRecording();
      store().recordInput("a", "sudo -v\r", (then) => then("$ "));
      for (const key of ["p", "w", "\r"])
        store().recordInput("a", key, (then) => then("Password: "));
      store().recordInput("a", "ls\r", (then) => then("$ "));
      store().stopRecording();
      return store().recordedTake!;
    };
    const typed = (keep: boolean) => {
      const steps = recordingSteps(store().recordedTake!, keep);
      return steps.map((s) => (s.kind === "type-keys" ? s.chunks.map((c) => c.data) : s.kind));
    };

    it("is left out unless it is asked for", () => {
      expect(take().secrets).toEqual([{ start: 1, end: 4, prompt: "Password:" }]);
      expect(typed(false)).toEqual([["sudo -v\r"], "wait-for-user", ["ls\r"]]);
      expect(typed(true)).toEqual([["sudo -v\r", "p", "w", "\r", "ls\r"]]);
    });

    it("is kept apart while an automation waits for it, prompt or not (#6025)", () => {
      useAppStore.setState({
        automationWaits: [
          {
            runId: "r",
            tabId: "a",
            tabTitle: "prod-web",
            automationName: "Deploy",
            until: Date.now() + 1000,
            stillAsking: false,
          },
        ],
      });
      store().startRecording();
      // Echoed as it is: still not the recording's.
      for (const key of ["p", "w", "\r"]) store().recordInput("a", key, (then) => then("$ pw"));
      useAppStore.setState({ automationWaits: [] });
      store().recordInput("a", "ls\r", (then) => then("$ "));
      store().stopRecording();
      expect(store().recordedTake?.secrets).toEqual([{ start: 0, end: 3, prompt: "Deploy" }]);
      expect(typed(false)).toEqual(["wait-for-user", ["ls\r"]]);
    });

    it("a paste is kept apart too while an automation waits (#6025)", () => {
      useAppStore.setState({
        automationWaits: [
          {
            runId: "r",
            tabId: "a",
            tabTitle: "a",
            automationName: "Deploy",
            until: Date.now() + 1000,
            stillAsking: false,
          },
        ],
      });
      store().startRecording();
      store()
        .reserveRecordedPaste("a", (then) => then("$ "))!
        .fill("hunter2");
      store().stopRecording();
      expect(store().recordedTake?.secrets).toEqual([{ start: 0, end: 1, prompt: "Deploy" }]);
    });

    it("alone leaves nothing to save", async () => {
      store().startRecording();
      for (const key of ["p", "\r"]) store().recordInput("a", key, (then) => then("Password: "));
      store().stopRecording();
      await expect(
        store().saveRecordedTake({ to: "new", name: "n", tags: [], keepSecrets: false })
      ).rejects.toThrow("There is nothing to save");
      expect(saveAutomation).not.toHaveBeenCalled();
    });
  });
});

describe("recording in a new terminal", () => {
  it("does not record a terminal the user left meanwhile", async () => {
    useAppStore.setState({ addLocalShellTab: () => "b" });
    expect(await store().recordInNewTerminal()).toBe(false);
    expect(store().recording).toBeNull();
  });

  it("records it once it is connected and in front", async () => {
    useAppStore.setState({ addLocalShellTab: () => "a" });
    expect(await store().recordInNewTerminal()).toBe(true);
    expect(store().recording?.tabId).toBe("a");
  });

  it("gives up when it is gone", async () => {
    useAppStore.setState({ addLocalShellTab: () => "nowhere" });
    expect(await store().recordInNewTerminal()).toBe(false);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});

describe("discarding", () => {
  /** Press Undo on the last toast. */
  const undo = () => {
    const calls = vi.mocked(toast.info).mock.calls;
    calls[calls.length - 1][1]!.action!.onClick();
  };

  it("can be undone", () => {
    record("ls\r");
    const take = store().recordedTake;
    store().discardRecordedTake();
    expect(store()).toMatchObject({ recordedTake: null, recordingSaveOpen: false });
    expect(toast.info).toHaveBeenCalledWith(
      "Discarded the recording in a",
      expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })
    );
    undo();
    expect(store()).toMatchObject({ recordedTake: take, recordingSaveOpen: true });
    expect(saveAutomation).not.toHaveBeenCalled();
  });

  it("undone while another recording runs, loses neither", async () => {
    record("first\r");
    store().discardRecordedTake();
    const calls = vi.mocked(toast.info).mock.calls;
    const undoFirst = calls[calls.length - 1][1]!.action!.onClick as () => void;
    store().startRecording();
    store().recordInput("a", "second\r");
    undoFirst();
    store().stopRecording();
    expect(store().recordedTake?.chunks[0].data).toBe("first\r");
    await store().saveRecordedTake({ to: "new", name: "1", tags: [], keepSecrets: false });
    expect(store().recordedTake?.chunks[0].data).toBe("second\r");
    expect(store().recordingSaveOpen).toBe(true);
    store().discardRecordedTake();
    expect(store().recordedTake).toBeNull();
  });
});

describe("into the editor", () => {
  it("hands the take over instead of asking, also an empty one", () => {
    store().startRecording({ tabId: "b", intoEditor: "Deploy" });
    expect(store().recording).toMatchObject({ tabId: "b", intoEditor: "Deploy" });
    store().stopRecording();
    expect(store().recordingSaveOpen).toBe(false);
    expect(store().takeForEditor()?.chunks).toEqual([]);
    expect(store().recordedTake).toBeNull();
    expect(store().takeForEditor()).toBeNull();
  });

  it("records every key typed at once, also when the echo checks come back out of order (#9048)", async () => {
    // A zsh prompt: its line editor reads with echo off but not a line at a time.
    let screen = "product-run ~ % ";
    const lookups: ((hidden: boolean | null) => void)[] = [];
    const off = registerTerminalPrompt("b", {
      read: screenPromptReader(
        (then) => then(),
        () => screen,
        () => new Promise((resolve) => lookups.push(resolve))
      ),
      arrived: () => 0,
      pin: () => ({ holds: () => true, dispose: () => {} }),
    });
    const readPrompt: PromptReader = (then) => readTerminalPrompt("b", then);
    try {
      expect(store().startRecording({ tabId: "b", intoEditor: "Deploy" })).toBe(true);
      for (const key of ["d", "a", "t", "e", "\r"]) {
        store().recordInput("b", key, readPrompt);
        screen += key === "\r" ? "" : key;
      }
      // The first key's round trip comes back last, as when the bar's resize holds it up.
      for (const answer of [...lookups].reverse()) answer(false);
      await vi.waitFor(() => expect(store().recording?.judging).toBe(0));
      store().stopRecording();
      const take = store().takeForEditor();
      expect(take?.chunks.map((c) => c.data).join("")).toBe("date\r");
      // Nothing is kept apart as a password typed at an empty prompt.
      expect(take?.secrets).toEqual([]);
    } finally {
      off();
    }
  });
});
