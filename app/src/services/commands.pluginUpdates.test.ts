/**
 * The palette offers the waiting plugin updates (#6901): "Review 1 plugin
 * update" opens the Plugins view, and is not listed when nothing waits.
 */
import { describe, it, expect, beforeEach } from "vitest";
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

const byId = (id: string) => buildCommands().find((c) => c.id === id);

describe("the palette reaches waiting plugin updates (#6901)", () => {
  beforeEach(() => {
    clearOverrides();
    useAppStore.setState({ ...useAppStore.getInitialState() });
    usePluginUpdateStore.setState({ entries: {}, indexOffers: {} });
    seedSettings({ showRecentSessions: undefined });
  });

  it("is not listed while no update waits", () => {
    useAppStore.setState({ plugins: [plugin("a")] });
    expect(byId("review-plugin-updates")).toBeUndefined();
  });

  it("says how many wait and opens the Plugins view", () => {
    useAppStore.setState({ plugins: [plugin("a"), plugin("b")] });
    usePluginUpdateStore.setState({ indexOffers: { a: offer("a") } });
    expect(byId("review-plugin-updates")?.label).toBe("Review 1 plugin update");

    usePluginUpdateStore.setState({ indexOffers: { a: offer("a"), b: offer("b") } });
    const command = byId("review-plugin-updates")!;
    expect(command.label).toBe("Review 2 plugin updates");
    command.run();
    expect(useAppStore.getState().sidebarView).toBe("plugins");
  });
});
