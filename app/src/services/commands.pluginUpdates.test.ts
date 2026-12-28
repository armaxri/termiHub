/**
 * The palette offers the waiting plugin updates (#6901): "Review 1 plugin
 * update" shows the first plugin with one (#9843), and is not listed when nothing waits.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { buildCommands } from "./commands";
import { clearOverrides } from "./keybindings";
import { useAppStore } from "@/store/appStore";
import { usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import type { InstalledPlugin, PluginIndexEntryView } from "@/types/plugin";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";

setupSettingsRegion();

const plugin = (id: string) =>
  ({
    manifest: { id, version: "1.0.0" },
    state: "active",
    installedAt: 0,
  }) as unknown as InstalledPlugin;
const offer = (id: string) =>
  ({
    entry: { id, version: "2.0.0" },
    installedVersion: "1.0.0",
  }) as unknown as PluginIndexEntryView;

const selectPlugin = vi.fn<(id: string) => void>();
const byId = (id: string) => buildCommands().find((c) => c.id === id);

describe("the palette reaches waiting plugin updates (#6901)", () => {
  beforeEach(() => {
    clearOverrides();
    useAppStore.setState({ ...useAppStore.getInitialState(), selectPlugin });
    selectPlugin.mockClear();
    usePluginUpdateStore.setState({ entries: {}, indexOffers: {} });
    seedSettings({ showRecentSessions: undefined });
  });

  it("is not listed while no update waits", () => {
    useAppStore.setState({ plugins: [plugin("a")] });
    expect(byId("review-plugin-updates")).toBeUndefined();
  });

  it("says how many wait and shows the first plugin with one", () => {
    useAppStore.setState({ plugins: [plugin("c"), plugin("a"), plugin("b")] });
    usePluginUpdateStore.setState({ indexOffers: { a: offer("a") } });
    expect(byId("review-plugin-updates")?.label).toBe("Review 1 plugin update");

    usePluginUpdateStore.setState({ indexOffers: { a: offer("a"), b: offer("b") } });
    const command = byId("review-plugin-updates")!;
    expect(command.label).toBe("Review 2 plugin updates");
    command.run();
    expect(useAppStore.getState().sidebarView).toBe("plugins");
    // The first plugin with an update is selected (#9843).
    expect(selectPlugin).toHaveBeenCalledWith("a");
  });
});
