/**
 * The one "go to another Settings page" link (#8077): link look, trailing
 * chevron, opens the target through `openSettingsTab`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { SettingsPageLink } from "./SettingsPageLink";

let container: HTMLDivElement;
let root: Root;
const original = useAppStore.getState().openSettingsTab;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState({ openSettingsTab: original });
});

function link(): HTMLButtonElement {
  return container.querySelector('[data-testid="the-link"]') as HTMLButtonElement;
}

describe("SettingsPageLink", () => {
  it("renders the shared link look with a trailing chevron", () => {
    act(() =>
      root.render(
        <SettingsPageLink to={{ category: "appearance" }} data-testid="the-link">
          Open appearance
        </SettingsPageLink>
      )
    );
    expect(link().tagName).toBe("BUTTON");
    expect(link().className).toContain("ui-btn--link");
    expect(link().className).toContain("settings-page-link");
    expect(link().className).not.toContain("ui-btn--ghost");
    expect(link().textContent).toBe("Open appearance");
    expect(link().getAttribute("data-settings-page-link")).toBe("appearance");
    expect(link().lastElementChild?.matches("svg.lucide-chevron-right")).toBe(true);
    expect(link().lastElementChild?.getAttribute("aria-hidden")).toBe("true");
  });

  it("opens the target page through openSettingsTab", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    act(() =>
      root.render(
        <SettingsPageLink to={{ category: "import" }} data-testid="the-link">
          Open import &amp; migration
        </SettingsPageLink>
      )
    );
    act(() => link().click());
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "import" });
  });

  it("passes a section and an accessible name through", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    act(() =>
      root.render(
        <SettingsPageLink
          to={{ category: "plugins", section: "plugin-browse" }}
          aria-label="Plugins settings: browse"
          data-testid="the-link"
        >
          Plugins settings
        </SettingsPageLink>
      )
    );
    expect(link().getAttribute("aria-label")).toBe("Plugins settings: browse");
    act(() => link().click());
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "plugins", section: "plugin-browse" });
  });
});
