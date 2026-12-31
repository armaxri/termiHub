/**
 * The toolbar popovers' one action (#9769): Files and Clipboard draw their
 * actions with it, so a ready action reads as enabled in both and looks the
 * same in both, and an action that is off says why.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Upload } from "lucide-react";
import { withTooltip } from "@/test/tooltip";
import { offReasonOf } from "@/test/offReason";
import {
  RemoteDesktopPopoverAction,
  RemoteDesktopPopoverActions,
  RemoteDesktopPopoverStatus,
  usePopoverStatus,
} from "./RemoteDesktopPopoverAction";

let container: HTMLDivElement;
let root: Root;

function button(): HTMLButtonElement {
  return container.querySelector('[data-testid="action"]') as HTMLButtonElement;
}

function render(node: React.ReactNode) {
  act(() =>
    root.render(withTooltip(<RemoteDesktopPopoverActions>{node}</RemoteDesktopPopoverActions>))
  );
}

describe("RemoteDesktopPopoverAction (#9769)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is a full-width secondary button in primary text, never a ghost", () => {
    render(<RemoteDesktopPopoverAction icon={Upload} label="Send" data-testid="action" />);
    const b = button();
    expect(b.classList.contains("rd-popover-action")).toBe(true);
    expect(b.classList.contains("ui-btn--secondary")).toBe(true);
    expect(b.classList.contains("ui-btn--sm")).toBe(true);
    expect(b.classList.contains("ui-btn--full")).toBe(true);
    expect(b.classList.contains("ui-btn--ghost")).toBe(false);
    expect(b.closest(".rd-popover-actions")).not.toBeNull();
  });

  it("draws its glyph and its label, with the hint after it when given", () => {
    render(
      <RemoteDesktopPopoverAction
        icon={Upload}
        label="Upload files…"
        hint="or drop on screen"
        data-testid="action"
      />
    );
    const b = button();
    expect(b.querySelector(".ui-btn__icon svg")?.getAttribute("class")).toContain("lucide-upload");
    expect(b.querySelector(".rd-popover-action__label")?.textContent).toBe("Upload files…");
    expect(b.querySelector(".rd-popover-action__hint")?.textContent).toBe("or drop on screen");
  });

  it("has no hint element without a hint, so its name is the label alone", () => {
    render(
      <RemoteDesktopPopoverAction icon={Upload} label="Send to remote" data-testid="action" />
    );
    expect(button().querySelector(".rd-popover-action__hint")).toBeNull();
    expect(button().textContent).toBe("Send to remote");
  });

  it("runs its action on click", () => {
    const onClick = vi.fn();
    render(
      <RemoteDesktopPopoverAction
        icon={Upload}
        label="Send"
        onClick={onClick}
        data-testid="action"
      />
    );
    act(() => button().click());
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("stays in the tab order when off, says why and does not run", () => {
    const onClick = vi.fn();
    render(
      <RemoteDesktopPopoverAction
        icon={Upload}
        label="Send"
        disabledReason="No file route"
        onClick={onClick}
        data-testid="action"
      />
    );
    const b = button();
    expect(b.disabled).toBe(false);
    expect(b.getAttribute("aria-disabled")).toBe("true");
    expect(offReasonOf(b)).toContain("No file route");
    act(() => b.click());
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("RemoteDesktopPopoverStatus (#9887)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  let api: ReturnType<typeof usePopoverStatus> | null = null;

  function Harness() {
    const status = usePopoverStatus();
    api = status;
    return <RemoteDesktopPopoverStatus status={status.status} testId="status" />;
  }

  function line(): HTMLElement {
    return container.querySelector('[data-testid="status"]') as HTMLElement;
  }

  it("is an empty polite live region until an action reports", () => {
    act(() => root.render(<Harness />));
    expect(line().getAttribute("role")).toBe("status");
    expect(line().getAttribute("aria-live")).toBe("polite");
    expect(line().textContent).toBe("");
  });

  it("shows a success or info outcome in place, and clears", () => {
    act(() => root.render(<Harness />));
    act(() => api?.show("success", "Text sent to remote"));
    expect(line().textContent).toBe("Text sent to remote");
    expect(line().getAttribute("data-kind")).toBe("success");
    act(() => api?.show("info", "No remote files to paste"));
    expect(line().textContent).toBe("No remote files to paste");
    expect(line().getAttribute("data-kind")).toBe("info");
    act(() => api?.clear());
    expect(line().textContent).toBe("");
  });
});
