/**
 * One cancel, one notice (#8116). Connecting to a saved connection whose tab
 * was just closed, then canceling its prompt, showed two toasts at once: the
 * connect's "canceled · Retry" and the "Closed … · Reopen" undo of the earlier
 * close, which hid behind the prompt (#5914) and came back when it closed. Both
 * offer the same thing — start that connection again — so the canceled toast
 * takes the closed tab out of the reopen offer.
 *
 * Every attended cancel path (saved SSH/telnet/serial/RDP/VNC connects, the
 * spawn-request prompt, agent definitions) raises its notice through
 * `toastConnectCanceled`, so this covers each of them.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { drainSonnerRemovalTimers } from "@/test/sonnerTimers";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ToastProvider, toast } from "@/components/ui";
import type { ReopenTabPayload } from "@/types/terminal";

const addTab = vi.fn();
vi.mock("@/store/appStore", () => ({
  useAppStore: { getState: () => ({ addTab }) },
}));

import { resetReopenToastBatch, showReopenToast } from "./reopenTab";
import {
  CONNECT_CANCELED_TOAST_TEST_ID,
  toastConnectCanceled,
  toastConnectCanceledNotice,
} from "./connectCanceledToast";

let container: HTMLDivElement;
let root: Root;

/** Let sonner mount and unmount what was just raised or dismissed. */
async function settle() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25);
    });
  }
}

function payload(title: string): ReopenTabPayload {
  return { title, connectionType: "ssh", config: { type: "ssh", config: {} } as never };
}

function live(testId: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)).filter(
    (el) => el.getAttribute("data-removed") !== "true"
  );
}

function toastCount(): number {
  return Array.from(document.querySelectorAll("[data-sonner-toast]")).filter(
    (el) => el.getAttribute("data-removed") !== "true"
  ).length;
}

/** Close tabs, open a connect's prompt over their undo, cancel the prompt. */
async function cancelPromptAfterClosing(
  closed: string[],
  canceled: string,
  notify: (name: string) => void = (name) =>
    toastConnectCanceled(name, "prompt", { retry: vi.fn() })
) {
  for (const title of closed) act(() => showReopenToast(payload(title)));
  await settle();
  // The prompt: any modal dialog hides the undo offers (#5914).
  const prompt = document.createElement("div");
  prompt.setAttribute("role", "dialog");
  prompt.setAttribute("aria-modal", "true");
  await act(async () => document.body.appendChild(prompt));
  await settle();
  // Cancel closes the prompt and resolves it `null`: the connect raises its
  // notice, and the toast hub brings back the offers the prompt hid.
  act(() => {
    prompt.remove();
    notify(canceled);
  });
  await settle();
}

afterAll(drainSonnerRemovalTimers);

describe("a canceled connect raises one toast (#8116)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    addTab.mockClear();
    resetReopenToastBatch();
    act(() => root.render(<ToastProvider />));
  });

  afterEach(() => {
    toast.dismiss();
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("drops the closed tab's Reopen when its connection's connect is canceled", async () => {
    await cancelPromptAfterClosing(["prod-db"], "prod-db");

    expect(live(CONNECT_CANCELED_TOAST_TEST_ID)).toHaveLength(1);
    expect(live("reopen-tab-toast")).toHaveLength(0);
    expect(toastCount()).toBe(1);
  });

  it("keeps the Reopen for other closed tabs, without the canceled one", async () => {
    await cancelPromptAfterClosing(["prod-db", "web-1"], "prod-db");

    expect(live(CONNECT_CANCELED_TOAST_TEST_ID)).toHaveLength(1);
    const reopen = live("reopen-tab-toast");
    expect(reopen).toHaveLength(1);
    expect(reopen[0].textContent).toContain("Closed “web-1”");
    act(() =>
      document.querySelector<HTMLElement>('[data-testid="reopen-tab-toast-action"]')!.click()
    );
    expect(addTab.mock.calls.map((c) => c[0])).toEqual(["web-1"]);
  });

  it("leaves an unrelated tab's Reopen alone", async () => {
    await cancelPromptAfterClosing(["web-1"], "prod-db");

    expect(live(CONNECT_CANCELED_TOAST_TEST_ID)).toHaveLength(1);
    expect(live("reopen-tab-toast")).toHaveLength(1);
    expect(live("reopen-tab-toast")[0].textContent).toContain("Closed “web-1”");
  });

  it("drops a Reopen already back on screen when the cancel comes after", async () => {
    act(() => showReopenToast(payload("prod-db")));
    await settle();
    act(() => toastConnectCanceled("prod-db", "unlock", { retry: vi.fn() }));
    await settle();

    expect(live(CONNECT_CANCELED_TOAST_TEST_ID)).toHaveLength(1);
    expect(live("reopen-tab-toast")).toHaveLength(0);
  });

  it("a field-secret cancel names the secret and is the one toast", async () => {
    await cancelPromptAfterClosing(["desk"], "desk", (name) =>
      toastConnectCanceled(name, "prompt", {
        retry: vi.fn(),
        message: "Connect canceled — SSH Password is required.",
      })
    );

    const canceled = live(CONNECT_CANCELED_TOAST_TEST_ID);
    expect(canceled).toHaveLength(1);
    expect(canceled[0].textContent).toContain("SSH Password is required.");
    expect(toastCount()).toBe(1);
  });

  it("the connection editor's cancel notice is the one toast", async () => {
    await cancelPromptAfterClosing(["desk"], "desk", (name) =>
      toastConnectCanceledNotice(name, "Connect canceled — your changes were saved.")
    );

    expect(live(CONNECT_CANCELED_TOAST_TEST_ID)).toHaveLength(1);
    expect(live("reopen-tab-toast")).toHaveLength(0);
    expect(toastCount()).toBe(1);
  });

  it("a second cancel replaces the first one's toast", async () => {
    act(() => toastConnectCanceled("prod-db", "prompt", { retry: vi.fn() }));
    await settle();
    act(() => toastConnectCanceledNotice("desk", "Connect canceled — your changes were saved."));
    await settle();

    expect(live(CONNECT_CANCELED_TOAST_TEST_ID)).toHaveLength(1);
    expect(toastCount()).toBe(1);
  });
});
