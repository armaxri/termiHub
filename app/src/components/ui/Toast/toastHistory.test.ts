import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Mock sonner so tests exercise the wrapper's behavior, not real DOM toasts.
const sonner = vi.hoisted(() => ({
  success: vi.fn((_m: unknown, _o?: unknown) => "s"),
  info: vi.fn((_m: unknown, _o?: unknown) => "i"),
  error: vi.fn((_m: unknown, _o?: unknown) => "e"),
  warning: vi.fn((_m: unknown, _o?: unknown) => "w"),
  loading: vi.fn((_m: unknown, _o?: unknown) => "sonner-loading"),
  dismiss: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: sonner }));
vi.mock("@/utils/frontendLog", () => ({ frontendError: vi.fn() }));

import { MIN_ACTION_TOAST_MS, registerInlineStatusSink, toast } from "./toast";
import {
  MAX_HISTORY,
  clearToastHistory,
  closeNotificationHistory,
  getToastHistory,
  openNotificationHistory,
  resetToastHistory,
  runHistoryAction,
} from "./toastHistory";

/** The options sonner got for the last call of `fn`. */
function lastOpts(fn: { mock: { calls: unknown[][] } }): Record<string, unknown> {
  return fn.mock.calls[fn.mock.calls.length - 1][1] as Record<string, unknown>;
}

const entries = () => getToastHistory().entries;

describe("action toast minimum (#6904)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    toast.dismiss();
    resetToastHistory();
  });

  it("gives an info toast with a button at least the undo window", () => {
    toast.info("Connect canceled", { action: { label: "Retry", onClick: vi.fn() } });
    expect(lastOpts(sonner.info).duration).toBe(MIN_ACTION_TOAST_MS);
  });

  it("raises a shorter duration on a toast with a button to the minimum", () => {
    toast.success("Closed “zsh”", {
      duration: 6000,
      action: { label: "Reopen", onClick: vi.fn() },
    });
    expect(lastOpts(sonner.success).duration).toBe(MIN_ACTION_TOAST_MS);
  });

  it("keeps a longer or persistent duration", () => {
    toast.info("Offer", { duration: 30_000, action: { label: "Do", onClick: vi.fn() } });
    expect(lastOpts(sonner.info).duration).toBe(30_000);
    toast.info("Offer", { duration: Infinity, action: { label: "Do", onClick: vi.fn() } });
    expect(lastOpts(sonner.info).duration).toBe(Infinity);
  });

  it("leaves a toast without a button on its own lifetime", () => {
    toast.info("Download finished", { duration: 3000 });
    expect(lastOpts(sonner.info).duration).toBe(3000);
    toast.success("Done");
    expect(lastOpts(sonner.success).duration).toBeUndefined();
  });

  it("does not shorten an error that persists, nor let one with a button go early", () => {
    toast.error("Couldn't stop", { action: { label: "Retry", onClick: vi.fn() } });
    expect(lastOpts(sonner.error).duration).toBe(Infinity);
    toast.error("Couldn't stop", { duration: 2000, action: { label: "Retry", onClick: vi.fn() } });
    expect(lastOpts(sonner.error).duration).toBe(MIN_ACTION_TOAST_MS);
  });
});

describe("notification history (#6904)", () => {
  let restoreFocus: () => void;

  beforeEach(() => {
    vi.clearAllMocks();
    toast.dismiss();
    resetToastHistory();
    const spy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    restoreFocus = () => spy.mockRestore();
  });

  afterEach(() => restoreFocus());

  it("records errors, failures, background events and undo offers, newest first", () => {
    toast.error("Couldn't connect", { description: "refused" });
    toast.failure({ title: "Couldn't stop tunnel “db”", reason: "port in use" });
    toast.success("Download finished");
    toast.info("Deleted “prod”", { action: { label: "Undo", onClick: vi.fn() } });
    expect(entries().map((e) => [e.kind, e.message, e.description])).toEqual([
      ["info", "Deleted “prod”", undefined],
      ["success", "Download finished", undefined],
      ["error", "Couldn't stop tunnel “db”", "port in use"],
      ["error", "Couldn't connect", "refused"],
    ]);
  });

  it("does not record loading toasts, but records what they resolve into", () => {
    const id = toast.loading("Deploying agent…");
    expect(entries()).toHaveLength(0);
    toast.error("Couldn't deploy agent", { id });
    expect(entries().map((e) => e.message)).toEqual(["Couldn't deploy agent"]);
  });

  it("records the error a toast.promise rejects into", async () => {
    await toast
      .promise(Promise.reject(new Error("x")), {
        loading: "Saving…",
        success: "Saved",
        error: "Couldn't save",
      })
      .catch(() => undefined);
    await Promise.resolve();
    expect(entries().map((e) => [e.kind, e.message])).toEqual([["error", "Couldn't save"]]);
  });

  it("keeps one entry per toast id: a re-raised toast replaces its older entry", () => {
    toast.info("Closed “a”", { id: "reopen", action: { label: "Reopen", onClick: vi.fn() } });
    toast.error("Couldn't save");
    toast.info("Closed 2 tabs", {
      id: "reopen",
      action: { label: "Reopen all", onClick: vi.fn() },
    });
    expect(entries().map((e) => e.message)).toEqual(["Closed 2 tabs", "Couldn't save"]);
  });

  it("does not record what an open dialog shows in its own status line", () => {
    const unregister = registerInlineStatusSink(vi.fn());
    toast.success("Saved");
    expect(entries()).toHaveLength(0);
    // An undo offer still goes to the stack, so it is recorded.
    toast.info("Deleted “a”", { action: { label: "Undo", onClick: vi.fn() } });
    expect(entries()).toHaveLength(1);
    unregister();
  });

  it("honours a toast's opt-out", () => {
    toast.error("Couldn't copy", { history: false });
    expect(entries()).toHaveLength(0);
  });

  it(`keeps at most ${MAX_HISTORY} entries, dropping the oldest`, () => {
    for (let i = 0; i < MAX_HISTORY + 5; i++) toast.error(`Error ${i}`);
    expect(entries()).toHaveLength(MAX_HISTORY);
    expect(entries()[0].message).toBe(`Error ${MAX_HISTORY + 4}`);
    expect(entries()[MAX_HISTORY - 1].message).toBe("Error 5");
  });

  it("runs an action from the history once and drops it", () => {
    const onClick = vi.fn();
    toast.failure({ title: "Couldn't pause monitor", retry: onClick });
    const [entry] = entries();
    expect(entry.action?.label).toBe("Retry");
    runHistoryAction(entry.key);
    runHistoryAction(entry.key);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(entries()[0].action).toBeUndefined();
  });

  it("drops the action from the history once it was pressed on the toast", () => {
    const onClick = vi.fn();
    toast.info("Deleted “a”", { action: { label: "Undo", onClick } });
    (lastOpts(sonner.info).action as { onClick: () => void }).onClick();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(entries()[0].action).toBeUndefined();
  });

  it("counts toasts that came while the window was in the background as missed", () => {
    toast.error("Seen");
    vi.mocked(document.hasFocus).mockReturnValue(false);
    toast.error("Missed 1");
    toast.success("Missed 2");
    expect(getToastHistory().missed).toBe(2);
    openNotificationHistory();
    expect(getToastHistory().missed).toBe(0);
    expect(getToastHistory().open).toBe(true);
    closeNotificationHistory();
    expect(getToastHistory().open).toBe(false);
  });

  it("keeps the entries the bell counted as fresh when the panel opens, until it opens again (#9232)", () => {
    toast.error("Seen");
    vi.mocked(document.hasFocus).mockReturnValue(false);
    toast.error("Missed 1");
    toast.success("Missed 2");
    vi.mocked(document.hasFocus).mockReturnValue(true);
    const counted = getToastHistory().missed;
    openNotificationHistory();
    const fresh = entries().filter((e) => e.fresh);
    expect(fresh.map((e) => e.message)).toEqual(["Missed 2", "Missed 1"]);
    expect(fresh).toHaveLength(counted);
    // Opening it again while open keeps the marks.
    openNotificationHistory();
    expect(entries().filter((e) => e.fresh)).toHaveLength(counted);
    closeNotificationHistory();
    openNotificationHistory();
    expect(entries().filter((e) => e.fresh)).toHaveLength(0);
  });

  it("clears only the entries the caller does not keep (#9232)", () => {
    toast.error("Couldn't connect", { action: { label: "Retry", onClick: vi.fn() } });
    toast.error("Couldn't save");
    clearToastHistory((e) => e.action !== undefined);
    expect(entries().map((e) => e.message)).toEqual(["Couldn't connect"]);
    clearToastHistory();
    expect(entries()).toHaveLength(0);
  });

  it("records details as lines, and the toast's link and decline (#9109)", () => {
    const show = { label: "Show", onClick: vi.fn() };
    const undo = { label: "Undo", onClick: vi.fn() };
    toast.failure({
      title: "Imported 9 of 12 connections",
      reason: "3 could not be read",
      details: ["“a”: bad port", "“b”: bad host"],
      retry: vi.fn(),
      // toast-decline: undo — test fixture
      cancel: undo,
      link: show,
    });
    const [entry] = entries();
    expect(entry.description).toBe("3 could not be read");
    expect(entry.details).toEqual(["“a”: bad port", "“b”: bad host"]);
    expect(entry.action?.label).toBe("Retry");
    expect(entry.cancel).toBe(undo);
    expect(entry.link).toBe(show);
  });

  it("runs the decline from the history once and drops both buttons, not the link", () => {
    const undo = vi.fn();
    const retry = vi.fn();
    // toast-decline: undo — test fixture
    toast.failure({
      title: "Imported 9 of 12",
      retry,
      cancel: { label: "Undo", onClick: undo },
      link: { label: "Show", onClick: vi.fn() },
    });
    runHistoryAction(entries()[0].key, "cancel");
    runHistoryAction(entries()[0].key, "action");
    expect(undo).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(entries()[0].action).toBeUndefined();
    expect(entries()[0].cancel).toBeUndefined();
    expect(entries()[0].link?.label).toBe("Show");
  });

  it("drops both buttons once the decline was pressed on the toast", () => {
    const undo = vi.fn();
    toast.error("Imported 9 of 12", {
      action: { label: "Retry", onClick: vi.fn() },
      // toast-decline: undo — test fixture
      cancel: { label: "Undo", onClick: undo },
    });
    (lastOpts(sonner.error).cancel as { onClick: () => void }).onClick();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(entries()[0].action).toBeUndefined();
    expect(entries()[0].cancel).toBeUndefined();
  });

  it("folds a repeat into one row at the top, counting it, with the newest button (#9109)", () => {
    const first = vi.fn();
    const newest = vi.fn();
    toast.error("Agent “pi” disconnected", {
      description: "timed out",
      action: { label: "Reconnect", onClick: first },
    });
    toast.error("Couldn't save");
    toast.error("Agent “pi” disconnected", { description: "timed out" });
    toast.error("Agent “pi” disconnected", {
      description: "timed out",
      action: { label: "Reconnect", onClick: newest },
    });
    expect(entries().map((e) => [e.message, e.count])).toEqual([
      ["Agent “pi” disconnected", 3],
      ["Couldn't save", 1],
    ]);
    runHistoryAction(entries()[0].key);
    expect(newest).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it("does not fold what differs in kind, description or details", () => {
    toast.error("Couldn't connect", { description: "refused" });
    toast.error("Couldn't connect", { description: "timed out" });
    toast.warning("Couldn't connect", { description: "refused" });
    toast.error("Couldn't connect", { description: "refused", details: ["port 22"] });
    expect(entries().map((e) => e.count)).toEqual([1, 1, 1, 1]);
  });

  it("does not count a toast updated in place under its id as a repeat", () => {
    toast.error("Couldn't connect", { id: "connect" });
    toast.error("Couldn't connect", { id: "connect" });
    expect(entries().map((e) => [e.message, e.count])).toEqual([["Couldn't connect", 1]]);
  });

  it("clears on request", () => {
    toast.error("Couldn't save");
    clearToastHistory();
    expect(entries()).toHaveLength(0);
  });
});

// #9498: an outcome its own strip shows on screen is said quietly but kept:
// no toast, any toast under its id taken down, and the entry recorded with
// its description, Details, button and link, so Retry still stands there.
describe("quiet toasts: recorded, never on screen (#9498)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    toast.dismiss();
    resetToastHistory();
  });

  it("records a quiet failure with its words and Retry, and shows no toast", () => {
    const retry = vi.fn();
    const link = { label: "Export diagnostics…", onClick: vi.fn() };
    toast.failure({
      title: "Couldn't update the agent",
      reason: "The host refused it.",
      next: "Set the agent up again.",
      details: ["line 1", "line 2"],
      retry,
      link,
      id: "agent-update-a",
      quiet: true,
    });
    expect(sonner.error).not.toHaveBeenCalled();
    expect(toast.isActive("agent-update-a")).toBe(false);
    expect(entries()).toHaveLength(1);
    const [entry] = entries();
    expect(entry).toMatchObject({
      id: "agent-update-a",
      kind: "error",
      message: "Couldn't update the agent",
      description: "The host refused it. Set the agent up again.",
      details: ["line 1", "line 2"],
      link,
    });
    expect(entry.action?.label).toBe("Retry");
    runHistoryAction(entry.key);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(entries()[0].action).toBeUndefined();
  });

  it("takes down the toast already up under its id", () => {
    toast.progress({ id: "agent-setup-a", title: "Setting up the agent on a…" });
    expect(sonner.loading).toHaveBeenCalledTimes(1);
    toast.failure({ title: "Couldn't set up the agent", id: "agent-setup-a", quiet: true });
    expect(sonner.dismiss).toHaveBeenCalled();
    expect(sonner.error).not.toHaveBeenCalled();
    expect(entries().map((e) => e.message)).toEqual(["Couldn't set up the agent"]);
  });

  it("records quiet success, info and warning toasts without showing them", () => {
    toast.success("Shop is up again", { id: "m", quiet: true });
    toast.info("Nothing to update", { quiet: true });
    toast.warning("Look at this", { quiet: true });
    expect(sonner.success).not.toHaveBeenCalled();
    expect(sonner.info).not.toHaveBeenCalled();
    expect(sonner.warning).not.toHaveBeenCalled();
    expect(entries().map((e) => [e.kind, e.message])).toEqual([
      ["warning", "Look at this"],
      ["info", "Nothing to update"],
      ["success", "Shop is up again"],
    ]);
  });

  it("raises the toast as usual when quiet is false", () => {
    toast.failure({ title: "Couldn't set up the agent", quiet: false });
    expect(sonner.error).toHaveBeenCalledTimes(1);
    expect(entries()).toHaveLength(1);
  });
});
