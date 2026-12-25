import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

// Mock sonner so tests exercise the wrapper's behavior, not real DOM toasts.
const error = vi.fn((_message: unknown, _opts?: unknown) => "sonner-id");

vi.mock("sonner", () => ({
  toast: {
    error: (message: unknown, opts?: unknown) => error(message, opts),
    dismiss: vi.fn(),
  },
}));

const frontendError = vi.fn();
vi.mock("@/utils/frontendLog", () => ({
  frontendError: (...args: unknown[]) => frontendError(...args),
}));

import { FAILURE_REASON_MAX, failureReason, toast } from "./toast";

/** The options sonner received for the last error toast. */
function lastOpts(): Record<string, unknown> {
  return error.mock.calls[error.mock.calls.length - 1][1] as Record<string, unknown>;
}

describe("toast.failure (#6903)", () => {
  beforeEach(() => {
    // The mocked sonner never closes a toast: start each test on an empty
    // stack, so a toast with a button left out of view by an earlier test is
    // not shown again in front (#8878) and taken for the last one raised.
    toast.dismiss();
    vi.clearAllMocks();
  });

  it("puts the title in the title and the error's message in the description", () => {
    toast.failure({ title: "Couldn't stop tunnel", reason: new Error("port in use") });
    expect(error).toHaveBeenCalledWith(
      "Couldn't stop tunnel",
      expect.objectContaining({ description: "port in use", duration: Infinity })
    );
  });

  it("words a request its reconnecting agent refused as one plain sentence (#7346)", () => {
    toast.failure({
      title: "Couldn't delete connection",
      reason: {
        code: "agent_transport_closed",
        details: null,
        message:
          "Remote agent error: The agent is reconnecting, so the request was not sent. Try again once the agent is connected.",
      },
    });
    expect(error).toHaveBeenCalledWith(
      "Couldn't delete connection",
      expect.objectContaining({
        description:
          "The agent is reconnecting, so this was not done. Try again once it is connected.",
      })
    );
  });

  it("accepts a string or a structured backend error as the reason", () => {
    toast.failure({ title: "Couldn't save", reason: "disk full" });
    expect(lastOpts().description).toBe("disk full");
    toast.failure({ title: "Couldn't save", reason: { code: "io", message: "read-only" } });
    expect(lastOpts().description).toBe("read-only");
  });

  it("strips a legacy backend code marker from the reason", () => {
    toast.failure({ title: "Couldn't connect", reason: "[thub-code:auth_failed] Wrong password" });
    expect(lastOpts().description).toBe("Wrong password");
  });

  it("ends the reason as a sentence before the next step (#7164)", () => {
    const next = "It runs this time; you are asked about it again the next time.";
    toast.failure({ title: "Couldn't remember the command", reason: "disk full", next });
    expect(lastOpts().description).toBe(`disk full. ${next}`);
    for (const reason of ["Disk full.", "Disk full!", "Disk full?", "Disk full…"]) {
      toast.failure({ title: "Couldn't save", reason, next });
      expect(lastOpts().description).toBe(`${reason} ${next}`);
    }
    // Without a next step the reason is shown as it is.
    toast.failure({ title: "Couldn't save", reason: "disk full" });
    expect(lastOpts().description).toBe("disk full");
    toast.failure({ title: "Couldn't save", next });
    expect(lastOpts().description).toBe(next);
  });

  it("shows no description without a reason", () => {
    toast.failure({ title: "Couldn't copy" });
    expect(lastOpts().description).toBeUndefined();
  });

  it("adds a Retry button that runs retry", () => {
    const retry = vi.fn();
    toast.failure({ title: "Couldn't pause monitor", reason: "boom", retry });
    const action = lastOpts().action as { label: unknown; onClick: () => void };
    expect(action.label).toBe("Retry");
    action.onClick();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("passes another recovery action through when there is no retry", () => {
    const onClick = vi.fn();
    toast.failure({ title: "Couldn't open file", action: { label: "Show", onClick } });
    // The button is the caller's, tracked by the notification history (#6904).
    const action = lastOpts().action as { label: string; onClick: () => void };
    expect(action.label).toBe("Show");
    action.onClick();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("prefers Retry over another action", () => {
    const retry = vi.fn();
    toast.failure({
      title: "Couldn't stop",
      retry,
      action: { label: "Show", onClick: vi.fn() },
    });
    expect((lastOpts().action as { label: unknown }).label).toBe("Retry");
  });

  it("keeps the caller's id and test id", () => {
    const id = toast.failure({ title: "Couldn't load", id: "load-1", testId: "load-error" });
    expect(id).toBe("load-1");
    expect(lastOpts()).toEqual(expect.objectContaining({ testId: "load-error" }));
  });

  it("shows only the first line of a multi-line reason and logs the rest", () => {
    toast.failure({ title: "Couldn't run", reason: "exit 1\nstack line 1\nstack line 2" });
    expect(lastOpts().description).toBe("exit 1");
    expect(frontendError).toHaveBeenCalledWith(
      "toast",
      "Couldn't run: exit 1\nstack line 1\nstack line 2"
    );
  });

  it("lists details behind a Details disclosure under the reason (#7197)", () => {
    toast.failure({
      title: "Couldn't import 4 host keys",
      reason: "k1, k2, k3 and 1 more",
      details: ["k1: invalid", "k2: conflict", "k3: invalid", "k4: invalid"],
      testId: "keys",
    });
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => root.render(lastOpts().description as ReactNode));
    expect(host.textContent).toContain("k1, k2, k3 and 1 more");
    const details = host.querySelector('details[data-testid="keys-details"]');
    expect(details?.querySelector("summary")?.textContent).toBe("Details");
    expect([...(details?.querySelectorAll("li") ?? [])].map((li) => li.textContent)).toEqual([
      "k1: invalid",
      "k2: conflict",
      "k3: invalid",
      "k4: invalid",
    ]);
    act(() => root.unmount());
  });

  it("keeps a plain string description without details", () => {
    toast.failure({ title: "Couldn't run", reason: "exit 1", details: [] });
    expect(lastOpts().description).toBe("exit 1");
  });

  it("does not log a reason that fits", () => {
    toast.failure({ title: "Couldn't run", reason: "exit 1" });
    expect(frontendError).not.toHaveBeenCalled();
  });
});

describe("failureReason", () => {
  it("cuts a long first line with an ellipsis", () => {
    const { description, full } = failureReason("x".repeat(FAILURE_REASON_MAX + 50));
    expect(description).toHaveLength(FAILURE_REASON_MAX);
    expect(description?.endsWith("…")).toBe(true);
    expect(full).toHaveLength(FAILURE_REASON_MAX + 50);
  });

  it("treats a blank reason as none", () => {
    expect(failureReason("   ")).toEqual({ description: undefined, full: undefined });
    expect(failureReason(null)).toEqual({ description: undefined, full: undefined });
  });
});
