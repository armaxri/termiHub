/**
 * A plugin's page says its state with its row's mark (#8227): the detail
 * pill and the row mark take glyph, tone and word from one function
 * (`pluginStateMark`), so a red/amber row never opens to a grey pill or a
 * blue "info" banner. Covers the five fixture states plus a plain Off and On.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin, PluginManifest, PluginState } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import { PluginDetailPanel } from "./PluginDetailPanel";
import { PluginRow } from "./PluginRow";
import { pluginStateMark } from "./pluginStateMark";

vi.mock("./pluginStateMark", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./pluginStateMark")>();
  return { ...actual, pluginStateMark: vi.fn(actual.pluginStateMark) };
});

vi.mock("@/hooks/usePluginHostPlatform", () => ({
  usePluginHostPlatform: () => "aarch64-apple-darwin",
}));

vi.mock("@/store/useProjectedSettings", () => ({
  useProjectedSettings: () => ({ frontendPluginsEnabled: false }),
}));

const NATIVE_OFF =
  "native plugins are disabled; enable native plugins and trust this plugin to load it";
const CRASHED = "Switched off after 3 crashes";

function plugin(
  state: PluginState,
  extra: Partial<InstalledPlugin> = {},
  m: Partial<PluginManifest> = {}
): InstalledPlugin {
  return {
    manifest: {
      id: "k8s",
      name: "Kubernetes Exec",
      version: "1.2.0",
      author: "k8s-contrib",
      description: "Terminal backend for Kubernetes pod exec sessions.",
      license: "MIT",
      apiVersion: "1.0",
      platforms: ["macos"],
      permissions: ["terminal"],
      extensions: {
        terminalBackend: {
          connectionType: "k8s-exec",
          displayName: "Kubernetes Exec",
          configSchema: {},
        },
      },
      ...m,
    },
    state,
    installedAt: 1767225600000,
    ...extra,
  };
}

const PARSER: Partial<PluginManifest> = {
  extensions: { protocolParser: { name: "hex", description: "Hex", entryPoint: "parser.js" } },
};

/** The shared badge tone the detail pill draws for each row-mark tone (#9715). */
const BADGE_TONE = { error: "danger", warning: "warning", muted: "neutral" } as const;

/** The fixture plugins: what the row mark and the page say for each. */
const CASES = [
  {
    name: "invalid manifest (Error)",
    plugin: plugin("error", { invalidManifest: true, errorMessage: "manifest is not valid JSON" }),
    tone: "error",
    word: "Error",
    glyph: "svg[data-icon=failure]",
    banner: "plugin-detail-error-icon",
  },
  {
    name: "native switch off (Blocked)",
    plugin: plugin("error", { errorMessage: NATIVE_OFF }),
    tone: "warning",
    word: "Blocked",
    glyph: "svg.lucide-ban",
    banner: "plugin-detail-gate-wait-icon",
  },
  {
    name: "frontend switch off (Blocked)",
    plugin: plugin("active", {}, PARSER),
    tone: "warning",
    word: "Blocked",
    glyph: "svg.lucide-ban",
    banner: "plugin-detail-gate-wait-icon",
  },
  {
    name: "switched off after crashes (Crashed)",
    plugin: plugin("disabled", { errorMessage: CRASHED }),
    offReason: CRASHED,
    // A crash is a failure (#8286): red, the octagon on its banner.
    tone: "error",
    word: "Crashed",
    glyph: null,
    banner: "plugin-detail-disabled-reason-icon",
    bannerGlyph: "svg[data-icon=failure]",
  },
  {
    name: "switched off by the user (Off)",
    plugin: plugin("disabled"),
    tone: "muted",
    word: "Off",
    glyph: null,
    banner: null,
  },
] as const;

let rowHost: HTMLDivElement;
let pageHost: HTMLDivElement;
let rowRoot: Root;
let pageRoot: Root;

function renderBoth(p: InstalledPlugin, offReason?: string) {
  useAppStore.setState({ plugins: [p] });
  const noop = () => {};
  act(() =>
    rowRoot.render(
      withTooltip(
        <PluginRow
          plugin={p}
          frontendPluginsEnabled={false}
          offReason={offReason}
          selected={false}
          siblings={[p.manifest.name]}
          updateVersion={null}
          updateCheckError={null}
          onSelect={noop}
          onEnable={noop}
          onDisable={noop}
          onCheckUpdate={noop}
          onUpdate={noop}
          onOpenPluginSettings={noop}
          onUninstall={noop}
          onOpenSettings={noop}
        />
      )
    )
  );
  act(() =>
    pageRoot.render(withTooltip(<PluginDetailPanel meta={{ pluginId: p.manifest.id }} isVisible />))
  );
  const mark = rowHost.querySelector<HTMLElement>(`[data-testid="plugin-marker-k8s"]`);
  const pill = pageHost.querySelector<HTMLElement>(`[data-testid="plugin-detail-status"]`);
  return { mark, pill };
}

describe("the plugin page says its state with the row's mark (#8227)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    rowHost = document.createElement("div");
    pageHost = document.createElement("div");
    document.body.append(rowHost, pageHost);
    rowRoot = createRoot(rowHost);
    pageRoot = createRoot(pageHost);
    vi.mocked(pluginStateMark).mockClear();
  });

  afterEach(() => {
    act(() => {
      rowRoot.unmount();
      pageRoot.unmount();
    });
    rowHost.remove();
    pageHost.remove();
  });

  it.each(CASES)("$name: the pill draws the row mark's glyph, tone and word", (c) => {
    const { mark, pill } = renderBoth(c.plugin, "offReason" in c ? c.offReason : undefined);
    expect(mark).not.toBeNull();
    expect(pill).not.toBeNull();
    // The same tone…
    expect(mark!.className).toContain(`tree-row-mark--${c.tone}`);
    // …drawn as the shared badge's tone (#9715)…
    expect(pill!.className).toContain(`ui-badge--${BADGE_TONE[c.tone]}`);
    // …the same word…
    expect(mark!.getAttribute("aria-label")).toMatch(new RegExp(`^${c.word}\\b`));
    expect(pill!.textContent).toBe(c.word);
    // …and the same glyph, drawn alike.
    const rowGlyph = mark!.querySelector("svg");
    const pillGlyph = pill!.querySelector("svg");
    if (c.glyph) {
      expect(mark!.querySelector(c.glyph)).not.toBeNull();
      expect(pill!.querySelector(c.glyph)).not.toBeNull();
      expect(pillGlyph?.outerHTML).toBe(rowGlyph?.outerHTML);
    } else {
      // A word mark: no glyph, and no grey or hollow dot on the pill either.
      expect(rowGlyph).toBeNull();
      expect(pill!.querySelector("svg, .status-dot")).toBeNull();
    }
  });

  it.each(CASES.filter((c) => c.banner))("$name: the banner draws the state's glyph", (c) => {
    renderBoth(c.plugin, "offReason" in c ? c.offReason : undefined);
    const icon = pageHost.querySelector(`[data-testid="${c.banner}"]`);
    const glyph = "bannerGlyph" in c ? c.bannerGlyph : c.glyph;
    expect(icon?.querySelector(glyph!)).not.toBeNull();
    // Never the old circle-! or the blue "info" glyph for a plugin state.
    expect(pageHost.querySelector("svg.lucide-circle-alert, svg.lucide-info")).toBeNull();
    expect(pageHost.querySelector(".ui-callout--info")).toBeNull();
  });

  it("an On plugin: no row mark, the pill keeps the green running dot", () => {
    const { mark, pill } = renderBoth(plugin("active"));
    expect(mark).toBeNull();
    expect(pill?.textContent).toBe("On");
    expect(pill?.className).toContain("ui-badge--success");
    expect(pill?.querySelector(".status-dot--connected")).not.toBeNull();
  });

  it("the row and the page take the mark from the one function", () => {
    for (const c of CASES) {
      vi.mocked(pluginStateMark).mockClear();
      renderBoth(c.plugin, "offReason" in c ? c.offReason : undefined);
      // Once for the row, once for the page; both for the same state.
      const states = vi.mocked(pluginStateMark).mock.calls.map(([state]) => state);
      expect(states.length).toBeGreaterThanOrEqual(2);
      expect(new Set(states).size).toBe(1);
    }
  });
});
