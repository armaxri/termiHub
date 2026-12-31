import { describe, it, expect, vi, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import { checkForUpdatesAndOpen, openUpdatesPage } from "./openUpdatesPage";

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

describe("checkForUpdatesAndOpen (#9975)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("runs the manual update check and opens Settings ▸ Updates for its result", () => {
    const openSettingsTab = vi.fn();
    const checkForUpdates = vi.fn(() => Promise.resolve());
    useAppStore.setState({ openSettingsTab, checkForUpdates });
    checkForUpdatesAndOpen();
    expect(checkForUpdates).toHaveBeenCalledWith(true);
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "updates" });
  });
});
