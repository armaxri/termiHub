import { describe, it, expect, beforeEach, vi } from "vitest";
import { isValidElement, type ReactElement } from "react";

// Mock sonner so the tests exercise the wrapper, not real DOM toasts.
const loading = vi.fn((_message: unknown, _opts?: unknown) => "toast-id");
const success = vi.fn((_message: unknown, _opts?: unknown) => undefined);
const error = vi.fn((_message: unknown, _opts?: unknown) => undefined);
const dismiss = vi.fn((_id?: unknown) => undefined);

vi.mock("sonner", () => ({
  toast: {
    loading: (message: unknown, opts?: unknown) => loading(message, opts),
    success: (message: unknown, opts?: unknown) => success(message, opts),
    error: (message: unknown, opts?: unknown) => error(message, opts),
    info: vi.fn(),
    warning: vi.fn(),
    dismiss: (id?: unknown) => dismiss(id),
  },
}));

import { toast } from "./toast";

/** A button sonner was given: its label text and click handler. */
interface SonnerButton {
  label: unknown;
  onClick: () => void;
}

/** The options of the last loading toast sonner showed. */
const lastOpts = () =>
  loading.mock.calls[loading.mock.calls.length - 1][1] as {
    description?: unknown;
    action?: SonnerButton;
    cancel?: SonnerButton;
  };

/** The options of the `n`th loading toast sonner showed. */
const lastOptsAt = (n: number) => loading.mock.calls[n][1] as { description?: unknown };

/** The text of a button label (a test-id span or a plain string). */
const labelText = (label: unknown): unknown =>
  isValidElement(label) ? (label as ReactElement<{ children: unknown }>).props.children : label;

describe("toast.progress (#9497)", () => {
  beforeEach(() => {
    toast.dismiss();
    vi.clearAllMocks();
  });

  it("always offers Hide, and no Stop when the work cannot be stopped", () => {
    toast.progress({ id: "p1", title: "Reconnecting 3 tabs…" });
    expect(loading).toHaveBeenCalledWith("Reconnecting 3 tabs…", expect.anything());
    expect(labelText(lastOpts().cancel?.label)).toBe("Hide");
    expect(lastOpts().action).toBeUndefined();
  });

  it("offers Stop when the work can be stopped; it takes the toast down, then stops", () => {
    const onStop = vi.fn(() => {
      // The toast is down before the work hears it, so its outcome can replace it.
      expect(dismiss).toHaveBeenCalled();
    });
    toast.progress({ id: "p1", title: "Scheduled run “Nightly”", onStop });
    const stop = lastOpts().action as SonnerButton;
    expect(labelText(stop.label)).toBe("Stop");
    stop.onClick();
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("says the caller's word for Stop", () => {
    toast.progress({ id: "p1", title: "Setting up…", onStop: vi.fn(), stopLabel: "Cancel" });
    expect(labelText(lastOpts().action?.label)).toBe("Cancel");
  });

  it("shows the current step under the title and updates it in place", () => {
    toast.progress({ id: "p1", title: "Setting up…", description: "Uploading the agent" });
    toast.progress({ id: "p1", title: "Setting up…", description: "Starting the install" });
    expect(loading).toHaveBeenCalledTimes(2);
    expect(lastOptsAt(1).description).not.toEqual(lastOptsAt(0).description);
  });

  it("stays hidden after Hide: later updates do not bring it back", () => {
    const onStop = vi.fn();
    toast.progress({ id: "p1", title: "Running…", description: "Step 1", onStop });
    lastOpts().cancel?.onClick();
    expect(dismiss).toHaveBeenCalled();
    toast.progress({ id: "p1", title: "Running…", description: "Step 2", onStop });
    expect(loading).toHaveBeenCalledTimes(1);
    expect(onStop).not.toHaveBeenCalled();
  });

  it("still toasts the outcome after Hide, and the next run shows again", () => {
    toast.progress({ id: "p1", title: "Running…" });
    lastOpts().cancel?.onClick();
    toast.success("Done", { id: "p1" });
    expect(success).toHaveBeenCalledWith("Done", expect.anything());
    toast.progress({ id: "p1", title: "Running again…" });
    expect(loading).toHaveBeenCalledTimes(2);
  });

  it("forgets the Hide when the caller takes the toast down itself", () => {
    toast.progress({ id: "p1", title: "Running…" });
    lastOpts().cancel?.onClick();
    toast.dismiss("p1");
    toast.progress({ id: "p1", title: "Running again…" });
    expect(loading).toHaveBeenCalledTimes(2);
  });

  it("hides only its own work: another id still shows", () => {
    toast.progress({ id: "p1", title: "One…" });
    lastOpts().cancel?.onClick();
    toast.progress({ id: "p2", title: "Two…" });
    expect(loading).toHaveBeenCalledTimes(2);
  });
});
