import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { AppSettings } from "@/types/connection";
import { EditorOpeningSettings } from "./EditorOpeningSettings";
import { SETTINGS_REGISTRY } from "./settingsRegistry";

/** "Open saved file in tab" lives on the Editor page (#6548). */

const SETTINGS = {} as AppSettings;

let container: HTMLDivElement;
let root: Root;

function render(settings: AppSettings, onChange = vi.fn(), visibleFields?: Set<string>) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <EditorOpeningSettings
          settings={settings}
          onChange={onChange}
          visibleFields={visibleFields}
        />
      </TooltipProvider>
    );
  });
  return onChange;
}

const toggle = () =>
  container.querySelector<HTMLButtonElement>("[data-testid='settings-ask-open-saved-file-in-tab']");

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("EditorOpeningSettings (#6548)", () => {
  it("shows the toggle under an Opening files heading, on by default", () => {
    render(SETTINGS);
    expect(container.textContent).toContain("Opening files");
    expect(container.textContent).toContain("Open saved file in tab");
    expect(toggle()?.getAttribute("aria-checked")).toBe("true");
  });

  it("turns the question off", () => {
    const onChange = render(SETTINGS);
    act(() => toggle()!.click());
    expect(onChange).toHaveBeenCalledWith({ askOpenSavedFileInTab: false });
  });

  it("hides itself when search did not match it", () => {
    render(SETTINGS, vi.fn(), new Set(["fileLanguageMappings"]));
    expect(container.querySelector("[data-testid='settings-editor-opening']")).toBeNull();
  });

  it("is indexed under the Editor category", () => {
    const entry = SETTINGS_REGISTRY.find((s) => s.id === "askOpenSavedFileInTab");
    expect(entry?.category).toBe("editor");
  });
});
