/**
 * #7893: `SettingsField`'s `defaultState` puts the shared default marker on
 * the label row of any control, selects and switches included.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { SettingsField } from "./SettingsField";
import { Toggle } from "../ui/Toggle";
import { selectDefault, switchDefault } from "./settingDefault";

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
        <SettingsField label="Cursor blink" defaultState={switchDefault(undefined, true, vi.fn())}>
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
        <SettingsField label="Cursor blink" defaultState={switchDefault(false, true, onReset)}>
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

  it("names a select's default by its option label", () => {
    const state = selectDefault(
      "bar",
      "block",
      [
        { value: "block", label: "Block" },
        { value: "bar", label: "Bar" },
      ],
      vi.fn()
    );
    expect(state.isDefault).toBe(false);
    expect(state.defaultText).toBe("Block");
    expect(selectDefault("block", "block", [], vi.fn()).isDefault).toBe(true);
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
