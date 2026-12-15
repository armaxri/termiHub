/**
 * A connection confirmation written while another window saved (#7146): window
 * A saves a newer settings document (another setting, or "Reset all settings"),
 * and before that save reaches window B's settings view, B confirms a saved
 * connection. B's write adds only its key to `workspaceImportAllowlist` on the
 * document the backend saved last, so it does not put back what A saved.
 *
 * This store is window B. Window A is a save straight to the backend, which B's
 * view does not see.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { fakeBackend } from "@/test/fakeBackend";
import { installSettingsHarness, settingsDoc } from "@/test/settingsRegionTestHarness";
import { __emitSettingsViewForTest, currentSettingsView } from "@/store/settingsBridge";
import { useAppStore } from "@/store/appStore";
import type { AppSettings } from "@/types/connection";
import type { ConnectionConfig } from "@/types/terminal";
import {
  SAVED_CONNECTION_BASELINE,
  confirmSavedConnection,
  resetSavedConnectionTrustForTest,
  savedConnectionKey,
} from "./savedConnectionTrust";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

/** What both windows saw before A's save: custom preferences, baseline confirmed. */
const BEFORE = settingsDoc({
  theme: "light",
  experimentalFeaturesEnabled: false,
  workspaceImportAllowlist: [SAVED_CONNECTION_BASELINE],
});

const PROD: ConnectionConfig = {
  type: "ssh",
  config: { host: "prod.example", port: 22, username: "ana" },
} as ConnectionConfig;

let teardown: () => void;

beforeEach(() => {
  resetSavedConnectionTrustForTest();
  useAppStore.setState(useAppStore.getInitialState());
  teardown = installSettingsHarness(BEFORE).teardown;
  // Window B's view: the document before A's save.
  __emitSettingsViewForTest(BEFORE, 1);
});

afterEach(() => {
  teardown();
  resetSavedConnectionTrustForTest();
});

/** The backend's settings file, shared by both windows. */
function sharedBackend(initial: AppSettings) {
  const disk = { doc: structuredClone(initial) };
  const saved: AppSettings[] = [];
  fakeBackend({
    get_settings: () => structuredClone(disk.doc),
    save_settings: ({ settings }) => {
      saved.push(settings as AppSettings);
      disk.doc = structuredClone(settings as AppSettings);
    },
  });
  return { disk, saved };
}

describe("a connection confirmation does not undo another window's save (#7146)", () => {
  it("keeps a setting window A changed while B confirmed a connection", async () => {
    const backend = sharedBackend(BEFORE);
    // Window A saves another setting; B's view does not have it yet.
    backend.disk.doc = { ...BEFORE, experimentalFeaturesEnabled: true };
    expect(currentSettingsView().experimentalFeaturesEnabled).toBe(false);

    await confirmSavedConnection(PROD);

    expect(backend.saved).toHaveLength(1);
    expect(backend.disk.doc.experimentalFeaturesEnabled).toBe(true);
    expect(backend.disk.doc.theme).toBe("light");
    expect(backend.disk.doc.workspaceImportAllowlist).toEqual([
      SAVED_CONNECTION_BASELINE,
      await savedConnectionKey(PROD),
    ]);
  });

  it("does not bring old preferences back after window A reset all settings", async () => {
    const backend = sharedBackend(BEFORE);
    // Window A resets all settings: the document without the custom values.
    const reset = settingsDoc();
    backend.disk.doc = reset;
    expect(currentSettingsView().theme).toBe("light");

    await confirmSavedConnection(PROD);

    // B's view still has the baseline, so only the connection's key is written.
    expect(backend.saved).toHaveLength(1);
    expect(backend.disk.doc).toEqual({
      ...reset,
      workspaceImportAllowlist: [await savedConnectionKey(PROD)],
    });
  });

  it("keeps a confirmation window A saved meanwhile, without writing it twice", async () => {
    const backend = sharedBackend(BEFORE);
    const other: ConnectionConfig = {
      type: "local",
      config: { shell: "zsh" },
    } as ConnectionConfig;
    const otherKey = await savedConnectionKey(other);
    const prodKey = await savedConnectionKey(PROD);
    // Window A confirmed two connections, one of them the one B confirms now.
    backend.disk.doc = {
      ...BEFORE,
      workspaceImportAllowlist: [SAVED_CONNECTION_BASELINE, otherKey, prodKey],
    };

    await confirmSavedConnection(PROD);

    expect(backend.disk.doc.workspaceImportAllowlist).toEqual([
      SAVED_CONNECTION_BASELINE,
      otherKey,
      prodKey,
    ]);
  });
});
