import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Combobox } from "@/components/ui";
import { dispatchCommand, type BridgeDeps } from "./dispatcher";

/**
 * The bridge `select` / `selectOptions` verbs drive the shared editable
 * combobox (the detected-target picker, #9505) as a user does: open the list
 * from the chevron and click the option. The system harness picks a WSL
 * distribution this way.
 */
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function deps(): BridgeDeps {
  return {
    root: document.body,
    actionTimeoutMs: 200,
    readTerminal: () => undefined,
    scrollTerminal: () => false,
    getTerminalViewport: () => undefined,
    getActiveTabId: () => undefined,
    getState: () => ({}),
    sendTerminalInput: async () => false,
    resizeWindow: async () => {},
    screenshot: async () => "data:image/png;base64,AAAA",
    emitEvent: async () => {},
  };
}

const OPTIONS = [
  { value: "Ubuntu-24.04", label: "Ubuntu-24.04" },
  { value: "Debian", label: "Debian" },
];

function renderCombobox(onChange: (v: string) => void, options = OPTIONS) {
  act(() => {
    root.render(
      <Combobox
        value=""
        onChange={onChange}
        options={options}
        toggleLabel="Show distributions"
        data-testid="field-distribution"
      />
    );
  });
}

describe("dispatchCommand against the shared Combobox (#9505)", () => {
  it("select opens the list and picks the listed option", async () => {
    const onChange = vi.fn();
    renderCombobox(onChange);
    // React renders the opened list when `act` ends, so (as the live
    // harness's `wait(select)` does) a retry converges; a WebView needs one.
    let res: unknown;
    for (let i = 0; i < 3 && onChange.mock.calls.length === 0; i++) {
      await act(async () => {
        res = await dispatchCommand(
          { action: "select", testId: "field-distribution", value: "Debian" },
          deps()
        );
      });
    }
    expect(res).toEqual({ ok: true, action: "select" });
    expect(onChange).toHaveBeenCalledWith("Debian");
  });

  it("select fails for a value the list does not offer", async () => {
    const onChange = vi.fn();
    renderCombobox(onChange);
    let res: { ok: boolean; error?: string } | undefined;
    await act(async () => {
      res = (await dispatchCommand(
        { action: "select", testId: "field-distribution", value: "Arch" },
        deps()
      )) as { ok: boolean; error?: string };
    });
    expect(res?.ok).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("select fails while nothing is listed yet, so the harness retries", async () => {
    renderCombobox(vi.fn(), []);
    const res = await dispatchCommand(
      { action: "select", testId: "field-distribution", value: "Debian" },
      deps()
    );
    expect(res.ok).toBe(false);
  });

  it("selectOptions reads the listed values", async () => {
    renderCombobox(vi.fn());
    let res: { value?: unknown } | undefined;
    for (let i = 0; i < 3 && !(Array.isArray(res?.value) && res.value.length > 0); i++) {
      await act(async () => {
        res = (await dispatchCommand(
          { action: "selectOptions", testId: "field-distribution" },
          deps()
        )) as { value?: unknown };
      });
    }
    expect(res).toEqual({ ok: true, action: "selectOptions", value: ["Ubuntu-24.04", "Debian"] });
  });
});
