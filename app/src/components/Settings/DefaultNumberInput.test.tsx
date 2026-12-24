import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  DefaultNumberInput,
  formatSettingNumber,
  NUMBER_COMMIT_DELAY_MS,
} from "./DefaultNumberInput";
import type { DefaultNumberInputProps } from "./DefaultNumberInput";
import {
  parseSettingNumber,
  settingDecimalSeparator,
  settingNumberError,
  settingNumberRule,
} from "./settingsNumber";

let container: HTMLDivElement;
let root: Root;

function render(value: number | undefined, onChange = vi.fn(), step?: number) {
  act(() => {
    root.render(
      <DefaultNumberInput
        value={value}
        defaultValue={1}
        step={step}
        onChange={onChange}
        data-testid="n"
      />
    );
  });
  return onChange;
}

function input(): HTMLInputElement {
  return container.querySelector('[data-testid="n-input"]') as HTMLInputElement;
}

function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("formatSettingNumber (#5632)", () => {
  it("pads to the step's decimals", () => {
    expect(formatSettingNumber(1, 0.1)).toBe("1.0");
    expect(formatSettingNumber(1.2, 0.1)).toBe("1.2");
  });

  it("never rounds away the value's own decimals", () => {
    expect(formatSettingNumber(1.25, 0.1)).toBe("1.25");
  });

  it("prints integers plainly without a fractional step", () => {
    expect(formatSettingNumber(10000)).toBe("10000");
    expect(formatSettingNumber(14, 1)).toBe("14");
  });
});

describe("DefaultNumberInput (#5632)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the default as the input's value, not as a placeholder", () => {
    render(undefined, vi.fn(), 0.1);
    expect(input().value).toBe("1.0");
    expect(input().placeholder).toBe("");
  });

  it("keeps a cleared field empty while it is being edited", () => {
    const onChange = render(1.5, vi.fn(), 0.1);
    act(() => input().focus());
    type("");
    expect(input().value).toBe("");
    // Clearing to retype does not reset the setting until the field is left.
    expect(onChange).not.toHaveBeenCalled();
  });

  it("returns to the default once a cleared field loses focus", () => {
    const onChange = render(1.5, vi.fn(), 0.1);
    act(() => input().focus());
    type("");
    act(() => input().blur());
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    render(undefined, onChange, 0.1);
    expect(input().value).toBe("1.0");
  });

  it("stores unset when the default value is typed", () => {
    const onChange = render(1.5, vi.fn(), 0.1);
    act(() => input().focus());
    type("1");
    act(() => input().blur());
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it("emits the parsed number for any other value", () => {
    const onChange = render(undefined, vi.fn(), 0.1);
    act(() => input().focus());
    type("1.3");
    act(() => input().blur());
    expect(onChange).toHaveBeenLastCalledWith(1.3);
  });
});

describe("settingNumberError (#7136)", () => {
  const font = { min: 8, max: 32 };

  it("accepts whole numbers inside the range", () => {
    expect(settingNumberError("8", font)).toBeNull();
    expect(settingNumberError("32", font)).toBeNull();
  });

  it("rejects out-of-range, fractional, negative and junk text", () => {
    for (const text of ["7", "200", "14.5", "-5", "abc", "1e9"]) {
      expect(settingNumberError(text, font)).toBe("Enter a whole number from 8 to 32");
    }
  });

  it("checks a fractional step from the minimum", () => {
    const line = { min: 1, max: 2, step: 0.1 };
    expect(settingNumberError("1.3", line)).toBeNull();
    expect(settingNumberError("2.0", line)).toBeNull();
    expect(settingNumberError("1.25", line)).toBe("Enter a number from 1.0 to 2.0 in steps of 0.1");
    expect(settingNumberError("0.8", line)).not.toBeNull();
  });

  it("states a coarser whole step", () => {
    expect(settingNumberRule({ min: 50, max: 300, step: 10 })).toBe(
      "Enter a whole number from 50 to 300 in steps of 10"
    );
  });
});

describe("DefaultNumberInput validation (#7136)", () => {
  let errors: (string | undefined)[];

  function mount(props: Partial<DefaultNumberInputProps> = {}) {
    const onChange = vi.fn();
    errors = [];
    act(() => {
      root.render(
        <DefaultNumberInput
          value={undefined}
          defaultValue={14}
          min={8}
          max={32}
          onChange={onChange}
          onErrorChange={(e) => errors.push(e)}
          data-testid="n"
          {...props}
        />
      );
    });
    act(() => input().focus());
    return onChange;
  }

  const lastError = () => errors[errors.length - 1];
  const pause = () => act(() => vi.advanceTimersByTime(NUMBER_COMMIT_DELAY_MS));

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("typing 1 then 16 never applies 1", () => {
    const onChange = mount();
    type("1");
    act(() => vi.advanceTimersByTime(NUMBER_COMMIT_DELAY_MS - 100));
    type("16");
    pause();
    expect(onChange.mock.calls).toEqual([[16]]);
  });

  it("commits a valid value once typing pauses", () => {
    const onChange = mount();
    type("20");
    expect(onChange).not.toHaveBeenCalled();
    pause();
    expect(onChange).toHaveBeenCalledWith(20);
  });

  it("commits on Enter without waiting", () => {
    const onChange = mount();
    type("20");
    act(() => {
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith(20);
  });

  it("200 shows the error and is not saved", () => {
    const onChange = mount();
    type("200");
    pause();
    expect(lastError()).toBe("Enter a whole number from 8 to 32");
    expect(input().getAttribute("aria-invalid")).toBe("true");
    act(() => input().blur());
    expect(onChange).not.toHaveBeenCalled();
    // Leaving the field puts the last valid value back.
    expect(input().value).toBe("14");
  });

  it("14.5 and -5 are not saved", () => {
    const onChange = mount();
    type("14.5");
    act(() => input().blur());
    act(() => input().focus());
    type("-5");
    act(() => input().blur());
    expect(onChange).not.toHaveBeenCalled();
    expect(lastError()).toBe("Enter a whole number from 8 to 32");
  });

  it("does not flash an error while a valid value is still being typed", () => {
    mount();
    type("1");
    expect(lastError()).toBeUndefined();
  });

  it("clears the error once the draft is fixed", () => {
    mount();
    type("200");
    pause();
    type("20");
    expect(lastError()).toBeUndefined();
  });
});

/** Make the UI locale `tag` for one test (what a German Mac's WebView reports). */
function useLocale(tag: string) {
  vi.spyOn(navigator, "language", "get").mockReturnValue(tag);
  vi.spyOn(navigator, "languages", "get").mockReturnValue([tag]);
}

describe("settings numbers follow one locale (#8408)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("formats with the locale's decimal separator and never groups digits", () => {
    expect(formatSettingNumber(1, 0.1, "de-DE")).toBe("1,0");
    expect(formatSettingNumber(1.25, 0.1, "de-DE")).toBe("1,25");
    expect(formatSettingNumber(100000, undefined, "de-DE")).toBe("100000");
    expect(formatSettingNumber(1, 0.1, "en-US")).toBe("1.0");
    expect(formatSettingNumber(100000, undefined, "en-US")).toBe("100000");
    expect(settingDecimalSeparator("de-DE")).toBe(",");
    expect(settingDecimalSeparator("en-US")).toBe(".");
  });

  it("parses '.' everywhere and ',' only where it is the decimal separator", () => {
    expect(parseSettingNumber("1.2", "de-DE")).toBe(1.2);
    expect(parseSettingNumber("1,2", "de-DE")).toBe(1.2);
    expect(parseSettingNumber(" 14 ", "de-DE")).toBe(14);
    expect(parseSettingNumber("1.2", "en-US")).toBe(1.2);
    expect(parseSettingNumber("1,2", "en-US")).toBeNaN();
    for (const bad of ["", "1,2,3", "1.000,5", "1e1", "abc", "1.2.3"]) {
      expect(parseSettingNumber(bad, "de-DE")).toBeNaN();
    }
  });

  it("states the rule in the same locale as the value", () => {
    useLocale("de-DE");
    expect(settingNumberRule({ min: 1, max: 2, step: 0.1 })).toBe(
      "Enter a number from 1,0 to 2,0 in steps of 0,1"
    );
    expect(settingNumberError("1,3", { min: 1, max: 2, step: 0.1 })).toBeNull();
    expect(settingNumberError("1.3", { min: 1, max: 2, step: 0.1 })).toBeNull();
  });

  describe("the rendered input", () => {
    beforeEach(() => {
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
    });

    afterEach(() => {
      act(() => root.unmount());
      container.remove();
    });

    it("is a text spinbutton, so WebKit cannot reformat it with the OS region", () => {
      render(undefined, vi.fn(), 0.1);
      expect(input().type).toBe("text");
      expect(input().getAttribute("role")).toBe("spinbutton");
      expect(input().inputMode).toBe("decimal");
      expect(input().getAttribute("aria-valuenow")).toBe("1");
    });

    it("de-DE: shows 1,0 and accepts both 1,2 and 1.2", () => {
      useLocale("de-DE");
      const onChange = render(undefined, vi.fn(), 0.1);
      expect(input().value).toBe("1,0");
      act(() => input().focus());
      type("1,2");
      act(() => input().blur());
      expect(onChange).toHaveBeenLastCalledWith(1.2);
      act(() => input().focus());
      type("1.4");
      act(() => input().blur());
      expect(onChange).toHaveBeenLastCalledWith(1.4);
      render(1.4, onChange, 0.1);
      expect(input().value).toBe("1,4");
    });

    it("en-US: shows 1.0, accepts 1.2 and rejects 1,2", () => {
      useLocale("en-US");
      const onChange = render(undefined, vi.fn(), 0.1);
      expect(input().value).toBe("1.0");
      act(() => input().focus());
      type("1,2");
      act(() => input().blur());
      expect(onChange).not.toHaveBeenCalled();
      act(() => input().focus());
      type("1.2");
      act(() => input().blur());
      expect(onChange).toHaveBeenLastCalledWith(1.2);
    });

    it("ArrowUp / ArrowDown step the value within the range", () => {
      useLocale("de-DE");
      act(() => {
        root.render(
          <DefaultNumberInput
            value={undefined}
            defaultValue={1}
            min={1}
            max={2}
            step={0.1}
            onChange={vi.fn()}
            data-testid="n"
          />
        );
      });
      act(() => input().focus());
      const key = (k: string) =>
        act(() => {
          input().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
        });
      key("ArrowUp");
      expect(input().value).toBe("1,1");
      key("ArrowDown");
      key("ArrowDown");
      expect(input().value).toBe("1,0");
    });
  });
});
