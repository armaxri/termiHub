import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { SettingsPanel } from "./SettingsPanel";
import { checkA11y } from "@/test/axe";

/**
 * The Settings category nav is a real tab interface (#6598): each tab controls
 * the content panel, the panel is named by the active tab and starts with an
 * h2 for heading navigation. A search spans categories, so the content is then
 * a "Search results" region instead of one tab's panel.
 */

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

// The Editor page's lazy Monaco/Shiki chunk is not under test here (#6548).
vi.mock("./EditorSettingsSection", () => ({ EditorSettingsSection: () => null }));

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue([]),
  getWslDistroName: vi.fn(() => null),
}));

const { invoke } = await import("@tauri-apps/api/core");
const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsPanel tabId="settings-tabpanel-tab" isVisible={true} />
      </TooltipProvider>
    );
  });
}

function search(query: string) {
  const input = container.querySelector<HTMLInputElement>(".settings-search input");
  if (!input) throw new Error("search input not found");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/**
 * Search, then let the mounted sections' async loads settle inside act(). A
 * query that matches General mounts its log-path and shell lookups, whose
 * late state updates would otherwise each log an act() warning.
 */
async function searchSettled(query: string) {
  search(query);
  await act(async () => {
    await Promise.resolve();
  });
}

function navItem(id: string): HTMLElement | null {
  return container.querySelector(`[data-testid='settings-nav-${id}']`);
}

setupSettingsRegion();

function content(): HTMLElement {
  return container.querySelector<HTMLElement>("[data-testid='settings-panel-content']")!;
}

function pageHeading(): HTMLElement {
  return container.querySelector<HTMLElement>("[data-testid='settings-page-heading']")!;
}

describe("SettingsPanel — tabs control the content panel (#6598)", () => {
  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    useAppStore.setState(useAppStore.getInitialState());

    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "get_app_info") return Promise.resolve({ version: "0.0.0", gitHash: "abc" });
      if (cmd === "rdp_trust_list" || cmd === "ssh_trust_list") return Promise.resolve([]);
      if (cmd.startsWith("list_")) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("points every tab at the panel, and names the panel after the active tab", async () => {
    await render();
    const panel = content();
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panel.id).not.toBe("");
    const tabs = Array.from(container.querySelectorAll<HTMLElement>("[role='tab']"));
    expect(tabs.length).toBeGreaterThan(1);
    for (const tab of tabs) {
      expect(tab.id).not.toBe("");
      expect(tab.getAttribute("aria-controls")).toBe(panel.id);
    }
    expect(new Set(tabs.map((t) => t.id)).size).toBe(tabs.length);
    expect(document.getElementById(panel.getAttribute("aria-labelledby")!)).toBe(
      navItem("general")
    );
  });

  it("follows the selected tab and titles the page with an h2", async () => {
    await render();
    expect(pageHeading().tagName).toBe("H2");
    expect(pageHeading().textContent).toBe("General");
    act(() => navItem("updates")!.click());
    expect(content().getAttribute("aria-labelledby")).toBe(navItem("updates")!.id);
    expect(pageHeading().textContent).toBe("Updates");
  });

  it("is a named Search results region, not a tab panel, while searching", async () => {
    await render();
    await searchSettled("check now");
    const panel = content();
    expect(panel.getAttribute("role")).toBe("region");
    expect(panel.getAttribute("aria-label")).toBe("Search results");
    expect(panel.hasAttribute("aria-labelledby")).toBe(false);
    expect(pageHeading().textContent).toBe("Search results");
    // Clearing the search makes it the active tab's panel again.
    await searchSettled("");
    expect(content().getAttribute("role")).toBe("tabpanel");
  });

  it("has no axe violations on a category page or during a search", async () => {
    await render();
    expect(await checkA11y(container)).toHaveNoViolations();
    await searchSettled("check now");
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});
