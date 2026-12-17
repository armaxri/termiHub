/**
 * #7893: `SettingsField`'s `defaultState` puts the shared default marker on
 * the label row of any control, selects and switches included.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { SettingsField } from "./SettingsField";
import { Toggle } from "../ui/Toggle";

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("SettingsField defaultState (#7893)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows Default at the default, named after the control's test id", () => {
    act(() =>
      root.render(
        <SettingsField
          label="Cursor blink"
          defaultState={{ isDefault: true, onReset: vi.fn(), defaultText: "on" }}
        >
          <Toggle checked onCheckedChange={() => {}} data-testid="blink" />
        </SettingsField>
      )
    );
    expect(q("blink-default")?.textContent).toBe("Default");
    expect(q("blink-reset")).toBeNull();
    // On the label row, not the control row.
    expect(q("blink-default")?.closest(".settings-form__label-row")).not.toBeNull();
  });

  it("offers Reset to default once changed, and calls onReset", () => {
    const onReset = vi.fn();
    act(() =>
      root.render(
        <SettingsField
          label="Cursor blink"
          defaultState={{ isDefault: false, onReset, defaultText: "on" }}
        >
          <Toggle checked={false} onCheckedChange={() => {}} data-testid="blink" />
        </SettingsField>
      )
    );
    const reset = q("blink-reset")!;
    expect(reset.textContent).toBe("Reset to default");
    expect(reset.getAttribute("aria-label")).toBe("Reset cursor blink to the default (on)");
    act(() => reset.click());
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("uses an explicit test id over the control's", () => {
    act(() =>
      root.render(
        <SettingsField
          label="Theme"
          defaultState={{ isDefault: true, onReset: vi.fn(), testId: "theme" }}
        >
          <Toggle checked onCheckedChange={() => {}} data-testid="other" />
        </SettingsField>
      )
    );
    expect(q("theme-default")).not.toBeNull();
  });
});
