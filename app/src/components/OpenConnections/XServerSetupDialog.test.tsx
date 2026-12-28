/**
 * Tests for the X server setup / provisioning dialog (#1053): consent → Enable
 * runs x_server_ensure and shows progress → resolve calls onProvisioned and
 * closes; a dependencyMissing rejection surfaces an Install action; a plain
 * rejection surfaces the message with a Retry action.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type { XServerError, XServerStatusReport } from "@/types/xserver";

const xServerEnsure = vi.fn<() => Promise<XServerStatusReport>>();
const xServerInstallDependency = vi.fn<() => Promise<void>>();
const onXServerProgress = vi.fn(() => Promise.resolve(() => {}));

vi.mock("@/services/api", () => ({
  xServerEnsure: () => xServerEnsure(),
  xServerInstallDependency: () => xServerInstallDependency(),
}));

vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);

vi.mock("@/services/events", () => ({
  onXServerProgress: () => onXServerProgress(),
}));

import { XServerSetupDialog } from "./XServerSetupDialog";
import { toast } from "@/components/ui";
import { recordToastCalls } from "@/test/inlineStatusProbe";

/** Flush pending microtasks (the async subscribe + ensure chain) inside act. */
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** A deferred promise whose resolve/reject can be triggered by the test. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Render under the shared tooltip provider the app root mounts (the copy button's tooltip). */
const renderInto = (r: Root, el: React.ReactElement) => r.render(withTooltip(el));

describe("XServerSetupDialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    xServerEnsure.mockReset();
    xServerInstallDependency.mockReset();
    onXServerProgress.mockClear();
    onXServerProgress.mockImplementation(() => Promise.resolve(() => {}));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  function renderDialog(props: {
    onOpenChange?: (open: boolean) => void;
    onProvisioned?: (report: XServerStatusReport) => void;
  }) {
    act(() => {
      renderInto(
        root,
        React.createElement(XServerSetupDialog, {
          open: true,
          onOpenChange: props.onOpenChange ?? (() => {}),
          onProvisioned: props.onProvisioned,
        })
      );
    });
  }

  function click(testId: string) {
    const el = document.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement | null;
    if (!el) throw new Error(`missing element: ${testId}`);
    el.click();
  }

  it("shows consent, runs ensure on Enable, then provisions and closes", async () => {
    const ensure = deferred<XServerStatusReport>();
    xServerEnsure.mockReturnValue(ensure.promise);
    const onOpenChange = vi.fn();
    const onProvisioned = vi.fn();

    renderDialog({ onOpenChange, onProvisioned });

    // Consent screen is visible; nothing provisioned yet.
    expect(document.querySelector('[data-testid="x-server-setup-consent"]')).not.toBeNull();
    expect(xServerEnsure).not.toHaveBeenCalled();

    await act(async () => {
      click("x-server-setup-enable");
      await Promise.resolve();
    });
    await flush();

    // Provisioning: ensure was called and the progress bar is shown.
    expect(xServerEnsure).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-testid="x-server-setup-progress"]')).not.toBeNull();

    const report: XServerStatusReport = {
      state: "running",
      platform: "windows",
      displayNumber: 0,
      managed: true,
      sessionCount: 0,
    };
    await act(async () => {
      ensure.resolve(report);
      await Promise.resolve();
    });
    await flush();

    expect(onProvisioned).toHaveBeenCalledWith(report);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows X server ready as a toast after the dialog closed (#6718)", async () => {
    const ensure = deferred<XServerStatusReport>();
    xServerEnsure.mockReturnValue(ensure.promise);
    const calls = recordToastCalls(vi.spyOn(toast, "success"));
    // A parent that really closes the dialog.
    const onOpenChange = (open: boolean) =>
      renderInto(root, React.createElement(XServerSetupDialog, { open, onOpenChange }));
    renderDialog({ onOpenChange });

    await act(async () => {
      click("x-server-setup-enable");
      await Promise.resolve();
    });
    await flush();
    await act(async () => {
      ensure.resolve({
        state: "running",
        platform: "windows",
        displayNumber: 0,
        managed: true,
        sessionCount: 0,
      });
      await Promise.resolve();
    });
    await flush();

    expect(document.querySelector('[data-testid="x-server-setup-progress"]')).toBeNull();
    expect(calls).toEqual([{ message: "X server ready", inline: false }]);
  });

  it("surfaces an Install action on a dependencyMissing failure", async () => {
    const ensure = deferred<XServerStatusReport>();
    xServerEnsure.mockReturnValue(ensure.promise);
    xServerInstallDependency.mockResolvedValue(undefined);

    renderDialog({});

    await act(async () => {
      click("x-server-setup-enable");
      await Promise.resolve();
    });
    await flush();

    const err: XServerError = {
      kind: "dependencyMissing",
      message: "VcXsrv is not installed",
      dependency: "VcXsrv",
      installHint: "Download VcXsrv from SourceForge",
      installCommand: "choco install vcxsrv",
    };
    await act(async () => {
      ensure.reject(err);
      await Promise.resolve();
    });
    await flush();

    const errEl = document.querySelector('[data-testid="x-server-setup-error"]');
    expect(errEl?.textContent).toContain("VcXsrv is not installed");
    expect(document.querySelector('[data-testid="x-server-setup-install-dep"]')).not.toBeNull();
    // The install command is rendered for copy/paste.
    expect(document.body.textContent).toContain("choco install vcxsrv");

    await act(async () => {
      click("x-server-setup-install-dep");
      await Promise.resolve();
    });
    await flush();

    expect(xServerInstallDependency).toHaveBeenCalledTimes(1);
  });

  it("surfaces the message and a Retry action on a generic failure", async () => {
    const ensure = deferred<XServerStatusReport>();
    xServerEnsure.mockReturnValue(ensure.promise);

    renderDialog({});

    await act(async () => {
      click("x-server-setup-enable");
      await Promise.resolve();
    });
    await flush();

    const err: XServerError = {
      kind: "launchFailed",
      message: "Provisioning is not available on this platform",
    };
    await act(async () => {
      ensure.reject(err);
      await Promise.resolve();
    });
    await flush();

    const errEl = document.querySelector('[data-testid="x-server-setup-error"]');
    expect(errEl?.textContent).toContain("Provisioning is not available on this platform");
    // No install action for a non-dependency failure, but Retry is offered.
    expect(document.querySelector('[data-testid="x-server-setup-install-dep"]')).toBeNull();
    expect(document.querySelector('[data-testid="x-server-setup-retry"]')).not.toBeNull();
  });

  it("toasts a structured IPC error's message when the dependency install fails (#4104)", async () => {
    const errorSpy = vi.spyOn(toast, "error").mockReturnValue("id");
    const ensure = deferred<XServerStatusReport>();
    xServerEnsure.mockReturnValue(ensure.promise);
    // Tauri rejects a command error as a `{ code, message }` envelope, not an Error.
    xServerInstallDependency.mockRejectedValue({
      code: "permission_denied",
      message: "installer needs administrator rights",
    });

    renderDialog({});
    await act(async () => {
      click("x-server-setup-enable");
      await Promise.resolve();
    });
    await flush();
    await act(async () => {
      ensure.reject({
        kind: "dependencyMissing",
        message: "VcXsrv is not installed",
        dependency: "VcXsrv",
      } satisfies XServerError);
      await Promise.resolve();
    });
    await flush();

    await act(async () => {
      click("x-server-setup-install-dep");
      await Promise.resolve();
    });
    await flush();

    // The outcome is the title, the IPC error's message the reason (#7012).
    expect(errorSpy).toHaveBeenCalledWith(
      "Couldn't install VcXsrv",
      expect.objectContaining({ description: "installer needs administrator rights" })
    );
    errorSpy.mockRestore();
  });
});
