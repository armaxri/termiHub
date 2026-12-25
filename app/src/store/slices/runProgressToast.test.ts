import { describe, it, expect, beforeEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toast: { loading: vi.fn(), dismiss: vi.fn() },
}));
vi.mock("@/components/ui", () => ({ toast: mocks.toast }));

import { runProgressToast } from "./runProgressToast";
import type { ToastAction, ToastOptions } from "@/components/ui/Toast/toast";

/** The options of the last progress toast shown. */
const lastOpts = (): ToastOptions =>
  mocks.toast.loading.mock.calls[mocks.toast.loading.mock.calls.length - 1][1] as ToastOptions;

describe("runProgressToast (#8581)", () => {
  beforeEach(() => {
    mocks.toast.loading.mockClear();
    mocks.toast.dismiss.mockClear();
  });

  it("offers Stop, which takes the toast down and stops the run", () => {
    const onStop = vi.fn();
    const show = runProgressToast({ id: "t1", title: "Running automation “Health”…", onStop });
    show("Step 2 of 3 in Bash 2");
    expect(mocks.toast.loading).toHaveBeenCalledWith(
      "Running automation “Health”…",
      expect.objectContaining({ id: "t1", description: "Step 2 of 3 in Bash 2" })
    );
    const stop = lastOpts().action as ToastAction;
    expect(stop.label).toBe("Stop");
    stop.onClick();
    expect(mocks.toast.dismiss).toHaveBeenCalledWith("t1");
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("offers Hide, after which later progress no longer brings it back", () => {
    const onStop = vi.fn();
    const show = runProgressToast({ id: "t1", title: "Running…", onStop });
    show("Step 1 of 3");
    const hide = lastOpts().cancel as ToastAction;
    expect(hide.label).toBe("Hide");
    hide.onClick();
    expect(mocks.toast.dismiss).toHaveBeenCalledWith("t1");
    show("Step 2 of 3");
    expect(mocks.toast.loading).toHaveBeenCalledTimes(1);
    expect(onStop).not.toHaveBeenCalled();
  });
});
