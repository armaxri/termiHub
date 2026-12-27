import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { ExternalAgentFile } from "@/types/terminal";
import { TooltipProvider } from "@/components/ui";
import { AgentExternalFilesSettings } from "./AgentExternalFilesSettings";

let container: HTMLDivElement;
let root: Root;

function render(files: ExternalAgentFile[], onChange: (files: ExternalAgentFile[]) => void) {
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <AgentExternalFilesSettings files={files} onChange={onChange} />
      </TooltipProvider>
    );
  });
}

function query(testId: string): Element | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

/** Type into the path input so React's controlled onChange sees it. */
function typePath(value: string) {
  const input = query("agent-external-file-input") as HTMLInputElement;
  act(() => {
    const nativeSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set;
    nativeSetter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("AgentExternalFilesSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("renders a row per configured file", () => {
    render([{ path: "/etc/team.json", enabled: true }], vi.fn());
    expect(query("external-file-row")).not.toBeNull();
    expect(container.textContent).toContain("/etc/team.json");
  });

  it("renders the enable toggle as the shared Toggle primitive", () => {
    render([{ path: "/etc/team.json", enabled: true }], vi.fn());
    const toggle = query("external-file-toggle") as HTMLElement;
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.classList.contains("ui-toggle")).toBe(true);
  });

  it("renders the remove button as a shared ghost Button primitive (not the bespoke shell)", () => {
    render([{ path: "/etc/team.json", enabled: true }], vi.fn());
    const btn = query("external-file-remove") as HTMLButtonElement;
    expect(btn.classList.contains("ui-btn")).toBe(true);
    expect(btn.classList.contains("ui-btn--ghost")).toBe(true);
    expect(btn.classList.contains("settings-panel__file-remove")).toBe(false);
  });

  it("toggles a file's enabled state via onChange", () => {
    const onChange = vi.fn();
    render([{ path: "/etc/team.json", enabled: true }], onChange);
    act(() => {
      (query("external-file-toggle") as HTMLElement).click();
    });
    expect(onChange).toHaveBeenCalledWith([{ path: "/etc/team.json", enabled: false }]);
  });

  it("removes a file via onChange", () => {
    const onChange = vi.fn();
    render(
      [
        { path: "/etc/team.json", enabled: true },
        { path: "/etc/other.json", enabled: false },
      ],
      onChange
    );
    act(() => {
      (query("external-file-remove") as HTMLButtonElement).click();
    });
    expect(onChange).toHaveBeenCalledWith([{ path: "/etc/other.json", enabled: false }]);
  });

  it("adds a new file path via onChange", () => {
    const onChange = vi.fn();
    render([], onChange);
    const input = query("agent-external-file-input") as HTMLInputElement;
    act(() => {
      // Use the native value setter so React's value tracker sees the change
      // and fires the controlled onChange handler.
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      )?.set;
      nativeSetter?.call(input, "/home/user/team.json");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      (query("agent-external-file-add") as HTMLButtonElement).click();
    });
    expect(onChange).toHaveBeenCalledWith([{ path: "/home/user/team.json", enabled: true }]);
  });

  // #9679: the agent editor draws the same list as Settings ▸ External files.
  it("shows the shared empty state when no files are configured", () => {
    render([], vi.fn());
    expect(container.textContent).toContain("No external connection files configured.");
    expect(container.querySelector(".ui-empty")).not.toBeNull();
  });

  it("uses the shared sentence-case section heading and description", () => {
    render([], vi.fn());
    const heading = container.querySelector("h3");
    expect(heading?.textContent).toBe("External connection files");
    expect(heading?.classList.contains("settings-section__heading")).toBe(true);
    expect(container.querySelector(".settings-panel__description")).not.toBeNull();
    expect(container.querySelector(".settings-form__hint")).toBeNull();
  });

  it("labels the add action with visible text, not only a title", () => {
    render([], vi.fn());
    const add = query("agent-external-file-add") as HTMLButtonElement;
    expect(add.textContent?.trim()).toBe("Add path");
    expect(add.hasAttribute("title")).toBe(false);
  });

  it("shows the remove tooltip through the shared Tooltip, not a native title", async () => {
    render([{ path: "/etc/team.json", enabled: true }], vi.fn());
    const remove = query("external-file-remove") as HTMLButtonElement;
    expect(remove.hasAttribute("title")).toBe(false);
    await act(async () => {
      remove.focus();
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain("Remove file");
  });

  it("says so in place when a duplicate path is added, and keeps the input", () => {
    const onChange = vi.fn();
    render([{ path: "/etc/team.json", enabled: true }], onChange);
    typePath(" /etc/team.json ");
    act(() => {
      (query("agent-external-file-add") as HTMLButtonElement).click();
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(query("external-file-duplicate")?.textContent).toContain("already in the list");
    expect((query("agent-external-file-input") as HTMLInputElement).value).toBe(" /etc/team.json ");
    // Editing the path clears the message.
    typePath("/etc/other.json");
    expect(query("external-file-duplicate")).toBeNull();
  });
});
