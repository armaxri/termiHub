import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { DetectedTargetPicker, type DetectedTargetPickerProps } from "./DetectedTargetPicker";
import type { ComboboxOption } from "./Combobox";

let container: HTMLDivElement;
let root: Root;

const OPTIONS: ComboboxOption[] = [
  { value: "Ubuntu", label: "Ubuntu" },
  { value: "Debian", label: "Debian", description: "WSL 2" },
];

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function render(props: Partial<DetectedTargetPickerProps> = {}) {
  act(() => {
    root.render(
      <DetectedTargetPicker
        value=""
        onChange={() => {}}
        options={OPTIONS}
        toggleLabel="Show targets"
        data-testid="dt"
        {...props}
      />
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

describe("DetectedTargetPicker (#9505)", () => {
  it("is the shared combobox: the list opens from the chevron", () => {
    render();
    expect(q("dt")?.getAttribute("role")).toBe("combobox");
    act(() => q("dt-toggle")?.click());
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(2);
  });

  it("renders one status line with its state", () => {
    render({ status: { state: "found", text: "2 found" } });
    expect(q("dt-status")?.textContent).toBe("2 found");
    expect(q("dt-status")?.getAttribute("data-state")).toBe("found");
    expect(q("dt-status")?.getAttribute("role")).toBe("status");
  });

  it("leads the status line with the note about the pick", () => {
    render({ note: "FT232R USB UART", status: { state: "found", text: "1 found" } });
    expect(q("dt-status-line")?.textContent).toBe("FT232R USB UART · 1 found");
  });

  it("shows an unavailable reason as a warning with Details", () => {
    render({ status: { state: "unavailable", text: "Docker is not running", details: "sock" } });
    expect(q("dt-status-line")?.className).toContain("settings-form__hint--warning");
    expect(q("dt-status-details")?.closest("details")).not.toBeNull();
  });

  it("sets the engine's words behind Details apart from the hints (#10285)", () => {
    render({ status: { state: "unavailable", text: "Docker is not running", details: "sock" } });
    const details = q("dt-status-details");
    // The shared Details block for backend output: a code block inside the
    // disclosure, not one more hint line that runs into the description.
    expect(details?.tagName).toBe("CODE");
    expect(details?.className).toBe("ui-disclosure__code");
    expect(details?.parentElement?.tagName).toBe("DETAILS");
    expect(details?.textContent).toBe("sock");
  });

  it("marks the default option with the default chip", () => {
    render({ defaultValue: "Ubuntu" });
    act(() => q("dt-toggle")?.click());
    expect(q("dt-chip-Ubuntu")?.textContent).toBe("default");
    expect(q("dt-chip-Debian")).toBeNull();
  });

  it("offers one refresh button that runs onRefresh and waits for it", async () => {
    let finish: () => void = () => {};
    const onRefresh = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    render({ onRefresh, refreshLabel: "Refresh targets" });
    const button = q("dt-refresh") as HTMLButtonElement;
    expect(button.getAttribute("aria-label")).toBe("Refresh targets");
    act(() => button.click());
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    await act(async () => finish());
    expect(button.disabled).toBe(false);
  });

  it("has no refresh button without onRefresh", () => {
    render();
    expect(q("dt-refresh")).toBeNull();
  });

  it("disables refresh while the status is loading", () => {
    render({ onRefresh: vi.fn(), status: { state: "loading", text: "Loading…" } });
    expect((q("dt-refresh") as HTMLButtonElement).disabled).toBe(true);
  });

  it("refreshes once when shown with refreshOnShow", () => {
    const onRefresh = vi.fn();
    render({ onRefresh, refreshOnShow: true });
    render({ onRefresh, refreshOnShow: true, value: "Ubuntu" });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("says when the value is not listed, once the list is known", () => {
    const props = { value: "Arch", unlistedHint: "Arch (not found)" };
    render({ ...props, status: { state: "loading", text: "…" } });
    expect(q("dt-unlisted")).toBeNull();
    render({ ...props, status: { state: "empty", text: "None found" } });
    expect(q("dt-unlisted")).toBeNull();
    render({ ...props, status: { state: "found", text: "2 found" } });
    expect(q("dt-unlisted")?.textContent).toBe("Arch (not found)");
    render({ ...props, status: { state: "found", text: "2 found" }, error: true });
    expect(q("dt-unlisted")).toBeNull();
    render({ ...props, value: "Debian", status: { state: "found", text: "2 found" } });
    expect(q("dt-unlisted")).toBeNull();
  });

  describe("a missing value that blocks the form (#10268)", () => {
    const blocking = {
      id: "dt-id",
      value: "Arch",
      unlistedHint: "“Arch” is not available any more. Choose another.",
      unlistedBlocks: true,
      "aria-describedby": "dt-help",
    };

    it("draws the shared invalid state and error line at once", () => {
      render({ ...blocking, status: { state: "found", text: "2 found" } });
      const input = q("dt") as HTMLInputElement;
      expect(input.getAttribute("aria-invalid")).toBe("true");
      const error = q("dt-error");
      expect(error?.textContent).toBe("“Arch” is not available any more. Choose another.");
      expect(error?.classList.contains("ui-field__msg")).toBe(true);
      expect(error?.getAttribute("role")).toBe("alert");
      expect(input.getAttribute("aria-describedby")?.split(" ")).toEqual([
        "dt-id-error",
        "dt-help",
      ]);
      expect(error?.id).toBe("dt-id-error");
      // Not the neutral hint as well.
      expect(q("dt-unlisted")).toBeNull();
      expect(q("dt-status")?.textContent).toBe("2 found");
    });

    it("says it against an empty list too, with what to do in the same line", () => {
      render({
        ...blocking,
        unlistedHint: "“Arch” is not available any more.",
        status: { state: "empty", text: "None found. Install one, then refresh." },
      });
      expect((q("dt") as HTMLInputElement).getAttribute("aria-invalid")).toBe("true");
      expect(q("dt-error")?.textContent).toBe(
        "“Arch” is not available any more. None found. Install one, then refresh."
      );
      // The status line would repeat the what-to-do.
      expect(q("dt-status")).toBeNull();
    });

    it("says it without a status line as well", () => {
      render(blocking);
      expect(q("dt-error")?.textContent).toContain("“Arch” is not available");
    });

    it("waits while the list is loading or cannot be read", () => {
      render({ ...blocking, status: { state: "loading", text: "…" } });
      expect(q("dt-error")).toBeNull();
      render({ ...blocking, status: { state: "unavailable", text: "Can't list" } });
      expect(q("dt-error")).toBeNull();
    });

    it("is one line when the form shows its own error for the same value", () => {
      render({
        ...blocking,
        status: { state: "found", text: "2 found" },
        error: true,
        errorMessage: "Arch is not available",
      });
      expect(document.querySelectorAll(".ui-field__msg")).toHaveLength(1);
      expect(q("dt-error")?.textContent).toBe(blocking.unlistedHint);
    });

    it("clears once a listed value is picked", () => {
      render({ ...blocking, value: "Debian", status: { state: "found", text: "2 found" } });
      expect(q("dt-error")).toBeNull();
      expect((q("dt") as HTMLInputElement).hasAttribute("aria-invalid")).toBe(false);
    });
  });

  it("shows the form's error as the shared error line", () => {
    render({ id: "dt-id", value: "Arch", error: true, errorMessage: "Arch is required" });
    const error = q("dt-error");
    expect(error?.textContent).toBe("Arch is required");
    expect(error?.classList.contains("ui-field__msg")).toBe(true);
    expect((q("dt") as HTMLInputElement).getAttribute("aria-invalid")).toBe("true");
    // The form already names the error in aria-describedby: not twice.
    render({
      id: "dt-id",
      value: "Arch",
      error: true,
      errorMessage: "Arch is required",
      "aria-describedby": "dt-id-error",
    });
    expect((q("dt") as HTMLInputElement).getAttribute("aria-describedby")).toBe("dt-id-error");
  });

  it("takes a typed value the list does not have", () => {
    const onChange = vi.fn();
    render({ onChange });
    const input = q("dt") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "Fedora");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith("Fedora");
  });

  it("renders extra lines under the status line", () => {
    render({ children: <p data-testid="extra">Newly detected: COM3</p> });
    expect(q("extra")).not.toBeNull();
  });
});

describe("Combobox groups, chips and filter (#9505)", () => {
  const GROUPED: ComboboxOption[] = [
    { value: "shop-web-1", label: "shop-web-1", group: "Compose project: shop" },
    { value: "shop-db-1", label: "shop-db-1", group: "Compose project: shop", chip: "Stopped" },
    { value: "plain", label: "plain", group: "Other containers" },
  ];

  it("lists each run of a group under one heading, as an ARIA group", () => {
    render({ options: GROUPED });
    act(() => q("dt-toggle")?.click());
    const groups = [...document.querySelectorAll('[role="group"]')];
    expect(groups).toHaveLength(2);
    const label = document.getElementById(groups[0].getAttribute("aria-labelledby")!);
    expect(label?.textContent).toBe("Compose project: shop");
    expect(groups[0].querySelectorAll('[role="option"]')).toHaveLength(2);
  });

  it("shows an option's chip beside its label", () => {
    render({ options: GROUPED });
    act(() => q("dt-toggle")?.click());
    expect(q("dt-chip-shop-db-1")?.textContent).toBe("Stopped");
  });

  it("narrows by a custom filter", () => {
    render({ options: GROUPED, filter: (o, query) => o.value.endsWith(query) });
    const input = q("dt") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setter.call(input, "-1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const values = [...document.querySelectorAll('[role="option"]')].map((o) =>
      o.getAttribute("data-value")
    );
    expect(values).toEqual(["shop-web-1", "shop-db-1"]);
  });

  it("moves through grouped options with the arrow keys in list order", () => {
    render({ options: GROUPED });
    const input = q("dt") as HTMLInputElement;
    const key = (k: string) =>
      act(() => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
      });
    key("ArrowDown");
    key("ArrowDown");
    key("ArrowDown");
    const active = document.getElementById(input.getAttribute("aria-activedescendant")!);
    expect(active?.getAttribute("data-value")).toBe("plain");
  });
});
