/**
 * #9610: the sidebar File browser and a transfer pane both listen for the end
 * of a VS Code edit. The outcome is said once, however many listen, every
 * listening listing reloads after a save, and the one subscription ends with
 * the last listener.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { VscodeEditCompleteEvent } from "@/types/generated/VscodeEditCompleteEvent";
import { flushAsync } from "@/test/flushAsync";

const toastMock = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn(), failure: vi.fn() }));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: toastMock };
});
const events = vi.hoisted(() => ({
  cb: null as null | ((event: VscodeEditCompleteEvent) => void),
  unlisten: vi.fn(),
  subscribe: vi.fn(),
}));
vi.mock("@/services/events", () => ({
  onVscodeEditComplete: (cb: (event: VscodeEditCompleteEvent) => void) => {
    events.subscribe();
    events.cb = cb;
    return Promise.resolve(events.unlisten);
  },
}));

import { useVscodeEditFeedback } from "./vscodeEditFeedback";

function Listener({ refresh, enabled = true }: { refresh: () => void; enabled?: boolean }) {
  useVscodeEditFeedback(refresh, enabled);
  return null;
}

const saved: VscodeEditCompleteEvent = {
  editId: "e1",
  remotePath: "/etc/hosts",
  success: true,
  outcome: "saved",
  error: null,
  localPath: null,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  events.cb = null;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useVscodeEditFeedback (#9610)", () => {
  it("says a save once and reloads every listening listing", async () => {
    const sidebar = vi.fn();
    const pane = vi.fn();
    act(() =>
      root.render(
        <>
          <Listener refresh={sidebar} />
          <Listener refresh={pane} />
        </>
      )
    );
    await flushAsync();
    expect(events.subscribe).toHaveBeenCalledTimes(1);

    act(() => events.cb!(saved));

    expect(toastMock.success).toHaveBeenCalledTimes(1);
    expect(sidebar).toHaveBeenCalledTimes(1);
    expect(pane).toHaveBeenCalledTimes(1);
  });

  it("does not listen while off, and ends the subscription with the last listener", async () => {
    const refresh = vi.fn();
    act(() => root.render(<Listener refresh={refresh} enabled={false} />));
    await flushAsync();
    expect(events.subscribe).not.toHaveBeenCalled();

    act(() => root.render(<Listener refresh={refresh} />));
    await flushAsync();
    expect(events.subscribe).toHaveBeenCalledTimes(1);

    act(() => root.render(<></>));
    await flushAsync();
    expect(events.unlisten).toHaveBeenCalledTimes(1);
  });
});
