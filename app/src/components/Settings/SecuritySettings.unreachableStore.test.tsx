import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend, type FakeBackend } from "@/test/fakeBackend";
import type { CredentialStoreStatusInfo } from "@/types/credential";
import { OS_AUTH_UNAVAILABLE } from "@/test/osAuthFixtures";
import { useAppStore } from "@/store/appStore";
import { switchStorageTo } from "@/test/storageSwitch";
import { systemStoreUnreachableText } from "@/utils/credentialStorageCopy";
import { SecuritySettings } from "./SecuritySettings";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

/**
 * Settings ▸ Passwords ▸ Credential storage with a system store the backend
 * can't reach, before any storage choice exists (#9484). The cards must match
 * the first-use chooser (#9477): Master password badged, the reason line under
 * the system store, and picking it anyway fails inline with that sentence.
 */

let backend: FakeBackend;
let container: HTMLDivElement;
let root: Root;
/** What the fake backend's probe says about the system store. */
let reachable: boolean | undefined;

/** The status before any choice, carrying the probe result like the backend. */
function notChosen(): CredentialStoreStatusInfo {
  return {
    mode: "none",
    status: "unlocked",
    storageChosen: false,
    ...(reachable === undefined ? {} : { systemStoreReachable: reachable }),
  };
}

function query(testId: string): Element | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

async function render() {
  await act(async () => {
    root.render(<SecuritySettings visibleFields={new Set(["credentialStorageMode"])} />);
  });
}

setupSettingsRegion();

describe("SecuritySettings with an unreachable system store (#9484)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    reachable = false;
    useAppStore.setState({ credentialStoreStatus: notChosen() });

    backend = fakeBackend({
      list_credential_reset_backups: () => [],
      get_os_auth_info: () => OS_AUTH_UNAVAILABLE,
      get_credential_store_status: () => notChosen(),
      count_saved_credentials: () => 0,
      list_named_credentials: () => [],
      list_saved_secret_owners: () => [],
      list_confirmed_local_commands: () => [],
      interpreters_among: () => [],
      save_settings: () => undefined,
      switch_credential_store: () => ({
        status: "success",
        migratedCount: 0,
        failedCount: 0,
        warnings: [],
        removedCount: 0,
        remaining: [],
        rolledBack: false,
      }),
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("badges Master password instead of the system store", async () => {
    await render();

    expect(query("storage-mode-master-password-badge")?.textContent).toBe("Recommended");
    expect(query("storage-mode-os-keychain-badge")).toBeNull();
  });

  it("says under the system store why, in the shared note slot", async () => {
    await render();

    const note = query("storage-mode-os-keychain-note");
    expect(note?.textContent).toContain(systemStoreUnreachableText());
    expect(note?.classList.contains("credential-storage-option__note")).toBe(true);
    expect(query("storage-mode-master-password-note")).toBeNull();
    // Still selectable: the card is not disabled.
    expect(query("storage-mode-os-keychain")?.hasAttribute("disabled")).toBe(false);
  });

  it("keeps the system store badged when the probe found it reachable", async () => {
    reachable = true;
    useAppStore.setState({ credentialStoreStatus: notChosen() });
    await render();

    expect(query("storage-mode-os-keychain-badge")?.textContent).toBe("Recommended");
    expect(query("storage-mode-os-keychain-note")).toBeNull();
  });

  it("fails the switch to the system store inline, without switching", async () => {
    await render();
    await switchStorageTo(container, "storage-mode-os-keychain");

    expect(query("storage-switch-error")?.textContent).toContain(systemStoreUnreachableText());
    expect(backend.callsTo("switch_credential_store")).toHaveLength(0);
  });

  it("switches once a fresh probe reaches the store again", async () => {
    await render();
    reachable = true;
    await switchStorageTo(container, "storage-mode-os-keychain");

    expect(query("storage-switch-error")).toBeNull();
    expect(backend.callsTo("switch_credential_store")[0]).toMatchObject({
      newMode: "os_keychain",
    });
  });
});
