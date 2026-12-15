import { describe, it, expect, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin, PluginIndexEntryView } from "@/types/plugin";
import { usePluginUpdateStore } from "./pluginUpdateStore";
import { currentPluginUpdateCount, pluginUpdateCount } from "./usePluginUpdateCount";

const plugin = (id: string, version = "1.0.0") =>
  ({ manifest: { id, version }, state: "active", installedAt: 0 }) as unknown as InstalledPlugin;

const offer = (id: string, installedVersion = "1.0.0") =>
  ({ entry: { id, version: "2.0.0" }, installedVersion }) as unknown as PluginIndexEntryView;

describe("plugin update count (#6901)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    usePluginUpdateStore.setState({ entries: {}, indexOffers: {} });
  });

  it("counts plugins with an update from either source", () => {
    const plugins = [plugin("a"), plugin("b"), plugin("c")];
    const entries = {
      b: {
        phase: "checked",
        outcome: {
          pluginId: "b",
          installedVersion: "1.0.0",
          latestVersion: "1.1.0",
          status: "updateAvailable",
        },
      },
    } as never;
    expect(pluginUpdateCount(plugins, entries, { a: offer("a") })).toBe(2);
    expect(pluginUpdateCount(plugins, {}, {})).toBe(0);
  });

  it("does not count an offer made for a version since updated", () => {
    expect(pluginUpdateCount([plugin("a", "2.0.0")], {}, { a: offer("a", "1.0.0") })).toBe(0);
  });

  it("does not count an offer for a plugin that is no longer installed", () => {
    useAppStore.setState({ plugins: [plugin("a")] });
    usePluginUpdateStore.setState({ indexOffers: { a: offer("a"), gone: offer("gone") } });
    expect(currentPluginUpdateCount()).toBe(1);
  });
});
