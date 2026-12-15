import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fakeBackend } from "@/test/fakeBackend";
import { useAppStore } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import { LocalProgramsSettings } from "./LocalProgramsSettings";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

let container: HTMLDivElement;
let root: Root;

async function render(props: { visibleFields?: Set<string> } = {}) {
  await act(async () => {
    root.render(<LocalProgramsSettings {...props} />);
  });
}

function query(testId: string): Element | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

setupSettingsRegion();

/**
 * Settings ▸ Automation ▸ Local programs (#6677). The switch and its lists
 * moved here from Security with the same setting keys and default.
 */
describe("LocalProgramsSettings (#1857, #6677)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    fakeBackend({
      list_confirmed_local_commands: () => [],
      interpreters_among: () => [],
      save_settings: () => undefined,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("shows the opt-in toggle, off by default, with no allowlist section", async () => {
    await render();

    const toggle = query("workflow-local-process-toggle");
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    // The allowlist section only appears once the opt-in is on.
    expect(query("workflow-allowlist")).toBeNull();
    expect(query("workflow-allowlist-empty")).toBeNull();
  });

  it("enabling the opt-in persists the same setting key", async () => {
    // It only works with experimental features on (#6701).
    seedSettings({ experimentalFeaturesEnabled: true });
    await render();

    const toggle = query("workflow-local-process-toggle") as HTMLElement;
    await act(async () => {
      toggle.click();
    });

    expect(currentSettingsView().workflowLocalProcessEnabled).toBe(true);
  });

  it("lists allowed programs and removes one on click", async () => {
    seedSettings({
      workflowLocalProcessEnabled: true,
      workflowLocalProcessAllowlist: ["notify-send", "echo"],
    });
    await render();

    const list = query("workflow-allowlist");
    expect(list).not.toBeNull();
    expect(list?.querySelectorAll("li")).toHaveLength(2);

    const remove = query("workflow-allowlist-remove-echo") as HTMLElement;
    await act(async () => {
      remove.click();
    });

    expect(currentSettingsView().workflowLocalProcessAllowlist).toEqual(["notify-send"]);
  });

  it("renders nothing in a search that did not match it", async () => {
    await render({ visibleFields: new Set(["credentialStorageMode"]) });
    expect(query("settings-local-programs")).toBeNull();
  });

  it("renders in a search that matched it", async () => {
    await render({ visibleFields: new Set(["workflowLocalProcess"]) });
    expect(query("settings-local-programs")).not.toBeNull();
  });
});
