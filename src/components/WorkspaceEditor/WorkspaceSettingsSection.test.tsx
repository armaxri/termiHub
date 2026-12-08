import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

import { WorkspaceSettingsSection } from "./WorkspaceSettingsSection";
import { withTooltip } from "@/test/tooltip";
import type { WorkspaceSettings } from "@/types/workspace";
import type { AppSettings } from "@/types/connection";
import type { FontResolution } from "@/components/Settings/fontCheck";
import { useAppStore } from "@/store/appStore";
import { darkTheme } from "@/themes/dark";
import type { ThemeDefinition } from "@/themes";

/** The global settings the section inherits from (#6680). */
let globalSettings: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};
vi.mock("@/store/useProjectedSettings", () => ({
  useProjectedSettings: () => globalSettings,
}));

/** The font resolution the section sees; jsdom has no canvas, so it is stubbed. */
let resolution: FontResolution | null = null;
vi.mock("@/components/Settings/useFontResolution", () => ({
  useFontResolution: () => resolution,
}));

const pluginTheme: ThemeDefinition = {
  ...darkTheme,
  id: "plugin:ocean/deep",
  name: "Deep Ocean",
};

vi.mock("@/themes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/themes")>();
  return { ...actual, applyTheme: vi.fn() };
});

let container: HTMLDivElement;
let root: Root;

function render(value: WorkspaceSettings, onChange = vi.fn()) {
  act(() => {
    root.render(withTooltip(<WorkspaceSettingsSection value={value} onChange={onChange} />));
  });
  return onChange;
}

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

beforeEach(() => {
  globalSettings = {
    version: "1",
    externalConnectionFiles: [],
    powerMonitoringEnabled: true,
    fileBrowserEnabled: true,
  };
  resolution = null;
  useAppStore.setState({ pluginThemes: [] });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("WorkspaceSettingsSection (PROD-052)", () => {
  it("renders every overridable field", () => {
    render({});
    for (const id of [
      "workspace-settings-theme",
      "workspace-settings-font-family-input",
      "workspace-settings-font-size",
      "workspace-settings-default-dir",
      "workspace-settings-env-add",
    ]) {
      expect(q(id), id).not.toBeNull();
    }
  });

  it("adds an empty environment variable row", () => {
    const onChange = render({});
    act(() => q("workspace-settings-env-add")?.click());
    expect(onChange).toHaveBeenCalledWith({ envVars: [{ key: "", value: "" }] });
  });

  it("removes an environment variable row", () => {
    const onChange = render({
      envVars: [
        { key: "A", value: "1" },
        { key: "B", value: "2" },
      ],
    });
    act(() => q("workspace-settings-env-remove-0")?.click());
    expect(onChange).toHaveBeenCalledWith({ envVars: [{ key: "B", value: "2" }] });
  });

  it("shows an inline error for an invalid variable name", () => {
    render({ envVars: [{ key: "BAD-NAME", value: "x" }] });
    expect(q("workspace-settings-env-field-0")?.textContent).toMatch(/letters, digits/);
  });

  it("warns when a variable name looks like a secret", () => {
    render({ envVars: [{ key: "API_TOKEN", value: "x" }] });
    expect(q("workspace-settings-env-field-0")?.textContent).toMatch(/plain text/);
  });

  it("reports edits to the default working directory", () => {
    const onChange = render({});
    const input = q("workspace-settings-default-dir") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(input, "/srv/app");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith({ defaultWorkingDirectory: "/srv/app" });
  });

  describe("shared theme list, font picker and inherited values (#6680)", () => {
    it("names the inherited global theme in the theme select", () => {
      globalSettings = { ...globalSettings, theme: "solarized-light" };
      render({});
      expect(q("workspace-settings-theme")?.textContent).toContain("Using global: Solarized Light");
    });

    it("names an inherited custom theme by its name", () => {
      globalSettings = {
        ...globalSettings,
        theme: "custom:mine",
        customThemes: [{ ...darkTheme, id: "mine", name: "My theme" }],
      };
      render({});
      expect(q("workspace-settings-theme")?.textContent).toContain("Using global: My theme");
    });

    it("offers plugin themes, shown with their swatches and badge", () => {
      useAppStore.setState({ pluginThemes: [pluginTheme] });
      render({ theme: pluginTheme.id });
      const trigger = q("workspace-settings-theme");
      expect(trigger?.textContent).toContain("Deep Ocean");
      expect(trigger?.querySelector('[data-testid="theme-swatch-strip"]')).not.toBeNull();
      expect(trigger?.querySelector(".theme-option__plugin-badge")).not.toBeNull();
    });

    it("names the inherited global plugin theme", () => {
      useAppStore.setState({ pluginThemes: [pluginTheme] });
      globalSettings = { ...globalSettings, theme: pluginTheme.id as AppSettings["theme"] };
      render({});
      expect(q("workspace-settings-theme")?.textContent).toContain("Using global: Deep Ocean");
    });

    it("shows the inherited global font family and size", () => {
      globalSettings = {
        ...globalSettings,
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 16,
      };
      render({});
      const family = q("workspace-settings-font-family-input") as HTMLInputElement;
      expect(family.placeholder).toBe("Using global: JetBrains Mono");
      expect(q("workspace-settings-font-family-hint")?.textContent).toBe(
        "Using global: JetBrains Mono"
      );
      const size = q("workspace-settings-font-size") as HTMLInputElement;
      expect(size.placeholder).toBe("Using global: 16");
    });

    it("falls back to the default chain and size when the global is unset", () => {
      render({});
      const family = q("workspace-settings-font-family-input") as HTMLInputElement;
      expect(family.placeholder).toBe("Using global: default font chain");
      const size = q("workspace-settings-font-size") as HTMLInputElement;
      expect(size.placeholder).toBe("Using global: 14");
    });

    it("drops the inherited hint once the font is overridden", () => {
      render({ fontFamily: "Menlo" });
      expect(q("workspace-settings-font-family-hint")).toBeNull();
    });

    it("warns when the override font is not installed", () => {
      resolution = {
        requested: "Nope Mono",
        effective: "monospace",
        requestedMissing: true,
        monospace: true,
      };
      render({ fontFamily: "Nope Mono" });
      expect(q("workspace-settings-font-family-hint")?.textContent).toMatch(
        /'Nope Mono' isn't installed/
      );
    });

    it("does not warn about the inherited global font", () => {
      resolution = {
        requested: null,
        effective: "serif",
        requestedMissing: false,
        monospace: false,
      };
      render({});
      expect(q("workspace-settings-font-family-hint")?.textContent).not.toMatch(/monospace/);
    });

    it("reports a typed font family and clears it back to inherit", () => {
      const onChange = render({});
      const input = q("workspace-settings-font-family-input") as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      act(() => {
        setter?.call(input, "Menlo");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(onChange).toHaveBeenLastCalledWith({ fontFamily: "Menlo" });
    });
  });
});

describe("default working directory focus request (#6757)", () => {
  function renderFocused(nonce: number | undefined) {
    act(() => {
      root.render(
        withTooltip(
          <WorkspaceSettingsSection
            value={{ defaultWorkingDirectory: "~/gone" }}
            onChange={vi.fn()}
            focusDefaultDirectory={nonce}
          />
        )
      );
    });
  }

  it("focuses the field when asked, and again for a repeat request", () => {
    renderFocused(undefined);
    expect(document.activeElement).not.toBe(q("workspace-settings-default-dir"));
    renderFocused(1);
    expect(document.activeElement).toBe(q("workspace-settings-default-dir"));
    (document.activeElement as HTMLElement).blur();
    renderFocused(2);
    expect(document.activeElement).toBe(q("workspace-settings-default-dir"));
  });
});
