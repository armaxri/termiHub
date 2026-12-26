/** "Show tabs" (#9152): this window comes to the front and its tabs take focus. */
import { describe, it, expect, vi } from "vitest";

const focusWindow = vi.fn((_label: string) => Promise.resolve(true));
vi.mock("@/utils/focusWindowWithToast", () => ({
  focusWindowWithToast: (label: string) => focusWindow(label),
}));
vi.mock("@/store/windowHelpers", () => ({ currentWindowLabel: () => "main" }));

import { FOCUS_TERMINAL_AREA_EVENT } from "@/services/noticeFocus";
import { showOpenTabs } from "./showOpenTabs";

describe("showOpenTabs", () => {
  it("focuses this window, then asks for focus on the terminal area", async () => {
    const asked = vi.fn();
    window.addEventListener(FOCUS_TERMINAL_AREA_EVENT, asked);

    await showOpenTabs();

    expect(focusWindow).toHaveBeenCalledWith("main");
    expect(asked).toHaveBeenCalledTimes(1);
    window.removeEventListener(FOCUS_TERMINAL_AREA_EVENT, asked);
  });
});
