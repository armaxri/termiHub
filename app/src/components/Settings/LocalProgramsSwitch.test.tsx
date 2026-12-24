import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { currentSettingsView } from "@/store/settingsBridge";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { LOCAL_PROGRAMS_SETTING_LABEL } from "@/utils/localProcessGate";
import {
  LOCAL_PROGRAMS_HINT,
  LOCAL_PROGRAMS_NEEDS_EXPERIMENTAL,
  LocalProgramsSwitch,
} from "./LocalProgramsSwitch";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

async function render(checked: boolean, onCheckedChange = vi.fn(), onReset = vi.fn()) {
  await act(async () => {
    root.render(
      <LocalProgramsSwitch
        checked={checked}
        onCheckedChange={onCheckedChange}
        settings={{ ...currentSettingsView(), workflowLocalProcessEnabled: checked }}
        onReset={onReset}
      />
    );
  });
  return onCheckedChange;
}

setupSettingsRegion();

describe("LocalProgramsSwitch (#6701)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is disabled while experimental features are off, and says why", async () => {
    seedSettings({ experimentalFeaturesEnabled: false });
    const onChange = await render(false);

    const toggle = query("workflow-local-process-toggle")!;
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(toggle.getAttribute("aria-label")).toBe(LOCAL_PROGRAMS_SETTING_LABEL);
    expect(query("workflow-local-process-hint")?.textContent).toContain(
      LOCAL_PROGRAMS_NEEDS_EXPERIMENTAL
    );

    await act(async () => toggle.click());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("links to Settings ▸ General, where experimental features are turned on", async () => {
    seedSettings({ experimentalFeaturesEnabled: false });
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    await render(false);

    await act(async () => query("workflow-local-process-open-general")!.click());
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "general" });
  });

  it("works, without the dependency line, while experimental features are on", async () => {
    seedSettings({ experimentalFeaturesEnabled: true });
    const onChange = await render(false);

    const toggle = query("workflow-local-process-toggle")!;
    expect(toggle.hasAttribute("disabled")).toBe(false);
    expect(query("workflow-local-process-hint")?.textContent).toBe(LOCAL_PROGRAMS_HINT);
    expect(query("workflow-local-process-open-general")).toBeNull();

    await act(async () => toggle.click());
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("marks the switch Default while off, and resets it once on (#8402)", async () => {
    seedSettings({ experimentalFeaturesEnabled: true });
    await render(false);
    expect(query("workflow-local-process-toggle-default")).not.toBeNull();
    expect(query("workflow-local-process-toggle-reset")).toBeNull();

    const onReset = vi.fn();
    await render(true, vi.fn(), onReset);
    expect(query("workflow-local-process-toggle-default")).toBeNull();
    await act(async () => query("workflow-local-process-toggle-reset")!.click());
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
