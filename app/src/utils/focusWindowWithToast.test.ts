/**
 * The one "focus window" helper (#8682): the tab menu, Open Connections and a
 * moved tab's destination all focus a window through it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const ui = vi.hoisted(() => ({ toast: { failure: vi.fn() } }));
vi.mock("@/components/ui", () => ui);
const api = vi.hoisted(() => ({ focusWindow: vi.fn() }));
vi.mock("@/services/api", () => api);

import { focusWindowWithToast } from "./focusWindowWithToast";

beforeEach(() => vi.clearAllMocks());

describe("focusWindowWithToast", () => {
  it("focuses the window and shows no toast", async () => {
    api.focusWindow.mockResolvedValue(undefined);
    await expect(focusWindowWithToast("win-2")).resolves.toBe(true);
    expect(api.focusWindow).toHaveBeenCalledWith("win-2");
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("reports a failure with the shared failure toast and a Retry", async () => {
    const err = new Error("gone");
    api.focusWindow.mockRejectedValueOnce(err).mockResolvedValueOnce(undefined);
    await expect(focusWindowWithToast("win-2")).resolves.toBe(false);
    expect(ui.toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't focus Window 2", reason: err })
    );
    const { retry } = ui.toast.failure.mock.calls[0][0] as { retry: () => void };
    retry();
    await vi.waitFor(() => expect(api.focusWindow).toHaveBeenCalledTimes(2));
  });
});
