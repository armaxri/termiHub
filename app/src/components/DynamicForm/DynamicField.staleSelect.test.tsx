/**
 * #6991: a saved select value this computer no longer offers — an
 * unregistered WSL distribution, an uninstalled shell — shows as
 * "<value> (not found)", keeps the select editable and says why, instead of
 * a blank (and with one other option, locked) select.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type { SettingsField } from "@/types/schema";
import { DynamicField } from "./DynamicField";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn().mockResolvedValue(null) }));
vi.mock("@/services/api", () => ({ listSerialPorts: vi.fn().mockResolvedValue([]) }));

let container: HTMLDivElement;
let root: Root;

const query = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function selectField(key: string, values: string[]): SettingsField {
  return {
    key,
    label: key === "distribution" ? "Distribution" : "Shell",
    fieldType: { type: "select", options: values.map((value) => ({ value, label: value })) },
    required: true,
  };
}

function render(field: SettingsField, value: unknown, error?: string) {
  act(() => {
    root.render(
      withTooltip(<DynamicField field={field} value={value} onChange={vi.fn()} error={error} />)
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("DynamicField select with a stale saved value (#6991)", () => {
  it("shows the saved distribution as '(not found)' and keeps the select editable", () => {
    render(selectField("distribution", ["Ubuntu-24.04"]), "Ubuntu-22.04");
    const trigger = query("field-distribution") as HTMLButtonElement;
    expect(trigger.getAttribute("data-value")).toBe("Ubuntu-22.04");
    expect(trigger.textContent).toContain("Ubuntu-22.04 (not found)");
    // One other option would lock the select; a stale value must not.
    expect(trigger.hasAttribute("disabled")).toBe(false);
    const stale = query("field-distribution-stale");
    expect(stale?.textContent).toContain('"Ubuntu-22.04" is not available');
    expect(trigger.getAttribute("aria-describedby")).toContain(stale!.id);
  });

  it("covers the local Shell select too", () => {
    render(selectField("shell", ["zsh", "bash"]), "fish");
    const trigger = query("field-shell") as HTMLButtonElement;
    expect(trigger.textContent).toContain("fish (not found)");
    expect(query("field-shell-stale")).not.toBeNull();
  });

  it("leaves the line to the validation error once that is shown", () => {
    render(selectField("shell", ["zsh", "bash"]), "fish", '"fish" is not available');
    expect(query("field-shell-stale")).toBeNull();
  });

  it("changes nothing for an offered value", () => {
    render(selectField("shell", ["zsh", "bash"]), "zsh");
    const trigger = query("field-shell") as HTMLButtonElement;
    expect(trigger.textContent).not.toContain("(not found)");
    expect(query("field-shell-stale")).toBeNull();
  });

  it("still locks a one-option select whose value is offered", () => {
    render(selectField("distribution", ["Ubuntu-24.04"]), "Ubuntu-24.04");
    expect((query("field-distribution") as HTMLButtonElement).hasAttribute("disabled")).toBe(true);
    expect(query("field-distribution-stale")).toBeNull();
  });

  it("does not flag an empty value", () => {
    render(selectField("shell", ["zsh", "bash"]), undefined);
    expect(query("field-shell-stale")).toBeNull();
  });
});
