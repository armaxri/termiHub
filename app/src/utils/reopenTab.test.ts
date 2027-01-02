/**
 * The coalesced "Closed … / Reopen" toast (#5828): closing several tabs in a
 * row shows one toast that is replaced in place, names a single tab, counts
 * several, and whose Reopen restores every closed tab in order.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ReopenTabPayload } from "@/types/terminal";

interface ShownToast {
  message: string;
  opts: {
    id: string;
    description?: string;
    duration?: number;
    testId?: string;
    dismissOnModal?: boolean;
    action: { label: string; onClick: () => void; testId?: string };
  };
}

/** A toast host that shows one toast per id, like sonner: a reused id replaces it. */
const shown = new Map<string, ShownToast>();
const info = vi.fn((message: string, opts: ShownToast["opts"]) => {
  shown.set(opts.id, { message, opts });
  return opts.id;
});

vi.mock("@/components/ui", () => ({
  toast: {
    info: (message: string, opts: ShownToast["opts"]) => info(message, opts),
    isActive: (id: string) => shown.has(id),
  },
}));

const addTab = vi.fn();
vi.mock("@/store/appStore", () => ({
  useAppStore: { getState: () => ({ addTab }) },
}));

import {
  REOPEN_COALESCE_MS,
  REOPEN_TOAST_ID,
  reopenPayloadForTab,
  distinctTabTitles,
  reopenToastDescription,
  reopenToastMessage,
  resetReopenToastBatch,
  showReopenToast,
} from "./reopenTab";

function payload(title: string): ReopenTabPayload {
  return { title, connectionType: "local", config: { type: "local", config: { title } } as never };
}

/** The one toast on screen (fails when there is not exactly one). */
function theToast(): ShownToast {
  expect(shown.size).toBe(1);
  return [...shown.values()][0];
}

/** Press the toast's action; like sonner, that also closes it. */
function pressReopen(): void {
  const t = theToast();
  shown.delete(t.opts.id);
  t.opts.action.onClick();
}

describe("showReopenToast (#5828)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-24T10:00:00Z"));
    shown.clear();
    info.mockClear();
    addTab.mockClear();
    resetReopenToastBatch();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does nothing without a reopenable payload", () => {
    showReopenToast(null);
    expect(info).not.toHaveBeenCalled();
  });

  it("names a single closed tab and reopens it", () => {
    showReopenToast(payload("web-1"));
    const t = theToast();
    expect(t.message).toBe("Closed “web-1”");
    expect(t.opts.description).toBeUndefined();
    expect(t.opts.action.label).toBe("Reopen");
    // A dialog hides the undo and brings it back, rather than dismissing it (#5914).
    expect(t.opts.dismissOnModal).toBeUndefined();
    expect(t.opts.duration).toBe(REOPEN_COALESCE_MS);

    pressReopen();
    expect(addTab).toHaveBeenCalledTimes(1);
    expect(addTab).toHaveBeenCalledWith("web-1", "local", expect.anything(), {
      contentType: "terminal",
    });
  });

  it("three closes in a row leave ONE toast, replaced in place", () => {
    showReopenToast(payload("Terminal"));
    vi.advanceTimersByTime(500);
    showReopenToast(payload("Terminal"));
    vi.advanceTimersByTime(500);
    showReopenToast(payload("build-server"));

    expect(info).toHaveBeenCalledTimes(3);
    for (const call of info.mock.calls) expect(call[1].id).toBe(REOPEN_TOAST_ID);
    const t = theToast();
    expect(t.message).toBe("Closed 3 tabs");
    expect(t.opts.description).toBe("Terminal, Terminal (tab 2), build-server");
    expect(t.opts.action.label).toBe("Reopen all");
  });

  it("Reopen all restores every closed tab, in the order they were closed", () => {
    showReopenToast(payload("a"));
    showReopenToast(payload("b"));
    showReopenToast(payload("c"));
    pressReopen();
    expect(addTab.mock.calls.map((c) => c[0])).toEqual(["a", "b", "c"]);
  });

  it("after Reopen, the next close starts a fresh single-tab toast", () => {
    showReopenToast(payload("a"));
    showReopenToast(payload("b"));
    pressReopen();
    addTab.mockClear();

    showReopenToast(payload("c"));
    expect(theToast().message).toBe("Closed “c”");
    pressReopen();
    expect(addTab.mock.calls.map((c) => c[0])).toEqual(["c"]);
  });

  it("a close after the toast timed out starts a fresh toast instead of joining", () => {
    showReopenToast(payload("a"));
    vi.advanceTimersByTime(REOPEN_COALESCE_MS + 1);
    shown.clear(); // it timed out
    showReopenToast(payload("b"));
    expect(theToast().message).toBe("Closed “b”");
  });

  it("a close long after the last joins the toast still on offer (#5919)", () => {
    // Still on offer past its 6 s: hover-paused, or hidden behind a slow
    // confirm dialog (#5914). Starting afresh would lose a's undo.
    showReopenToast(payload("a"));
    vi.advanceTimersByTime(REOPEN_COALESCE_MS * 3);
    showReopenToast(payload("b"));
    expect(theToast().message).toBe("Closed 2 tabs");
    pressReopen();
    expect(addTab.mock.calls.map((c) => c[0])).toEqual(["a", "b"]);
  });

  it("a close after the toast went away (its close button, a timeout) starts afresh", () => {
    showReopenToast(payload("a"));
    shown.clear(); // e.g. its close button, or it timed out
    showReopenToast(payload("b"));
    expect(theToast().message).toBe("Closed “b”");
  });

  it("each close within the window extends it", () => {
    showReopenToast(payload("a"));
    vi.advanceTimersByTime(REOPEN_COALESCE_MS - 100);
    showReopenToast(payload("b"));
    vi.advanceTimersByTime(REOPEN_COALESCE_MS - 100);
    showReopenToast(payload("c"));
    expect(theToast().message).toBe("Closed 3 tabs");
  });
});

describe("reopen toast copy", () => {
  it("lists at most three titles, then a count of the rest", () => {
    const closed = ["a", "b", "c", "d", "e"].map(payload);
    expect(reopenToastMessage(closed)).toBe("Closed 5 tabs");
    expect(reopenToastDescription(closed)).toBe("a, b, c +2 more");
    expect(reopenToastDescription([payload("a")])).toBeUndefined();
  });

  it("tells closed tabs with the same title apart by their place (#6693)", () => {
    const closed = ["zsh", "zsh 2", "zsh"].map(payload);
    expect(reopenToastDescription(closed)).toBe("zsh, zsh 2, zsh (tab 3)");
    expect(reopenToastDescription(["zsh", "zsh"].map(payload))).toBe("zsh, zsh (tab 2)");
  });

  it("names a repeated title by its place in the whole batch", () => {
    expect(distinctTabTitles(["a", "b", "a", "a"])).toEqual(["a", "b", "a (tab 3)", "a (tab 4)"]);
    expect(distinctTabTitles(["a", "b", "c"])).toEqual(["a", "b", "c"]);
  });
});

describe("reopenPayloadForTab", () => {
  it("offers reopen for the tab kinds that can be opened again (#9149)", () => {
    const base = { title: "t", connectionType: "local" as const, config: payload("t").config };
    expect(reopenPayloadForTab({ ...base, contentType: "terminal" })).toMatchObject({ title: "t" });
    expect(reopenPayloadForTab({ ...base, contentType: "settings" })).toMatchObject({
      tab: { contentType: "settings" },
    });
    // An item's editor holds an unsaved form: it does not come back.
    expect(reopenPayloadForTab({ ...base, contentType: "connection-editor" })).toBeNull();
    // A background session's tab reattaches to its session (#10158).
    expect(
      reopenPayloadForTab({ ...base, contentType: "terminal", persistentConnectionId: "p" })
    ).toMatchObject({ title: "t", background: { connectionId: "p" } });
  });
});
