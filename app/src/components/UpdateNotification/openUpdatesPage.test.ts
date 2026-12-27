import { describe, it, expect, vi, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import { openUpdatesPage } from "./openUpdatesPage";

describe("openUpdatesPage (#9373)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("opens Settings ▸ Updates, never the overlay dialog", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    openUpdatesPage();
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "updates" });
    expect(useAppStore.getState().overlayView).toBeNull();
  });
});
