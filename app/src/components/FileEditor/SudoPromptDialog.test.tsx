import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SudoPromptDialog } from "./SudoPromptDialog";
import { useAppStore } from "@/store/appStore";
import type { CredentialStoreStatusInfo } from "@/types/credential";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

/** Drive a controlled input the way React expects (native setter + input event). */
function typeInto(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const BASE_PROPS = {
  open: true,
  hostLabel: "pi@raspberrypi:22",
  targetPath: "/etc/hosts",
  attempt: 1,
  maxAttempts: 3,
  onSubmit: vi.fn(),
  onCancel: vi.fn(),
};

describe("SudoPromptDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    useAppStore.setState(useAppStore.getInitialState());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders nothing when closed", () => {
    render(<SudoPromptDialog {...BASE_PROPS} open={false} />);
    expect(query("sudo-prompt-dialog")).toBeNull();
  });

  it("names the host, user, and target file", () => {
    render(<SudoPromptDialog {...BASE_PROPS} />);
    expect(query("sudo-prompt-host")?.textContent).toContain("raspberrypi");
    expect(query("sudo-prompt-user")?.textContent).toContain("pi");
    expect(query("sudo-prompt-target")?.textContent).toContain("/etc/hosts");
  });

  it("shows the whole path it asks to approve, wrapped at its joints, never cut (#9678)", () => {
    const longPath =
      "/etc/systemd/system/multi-user.target.wants/very-long-service-name-for-testing.service";
    render(<SudoPromptDialog {...BASE_PROPS} targetPath={longPath} />);
    const target = query("sudo-prompt-target")!;
    // The shared fact list draws it, not a one-off ellipsized cell.
    expect(target.tagName).toBe("DD");
    expect(target.closest("dl")?.classList.contains("ui-details")).toBe(true);
    expect(target.textContent).toBe(longPath);
    // Wrapped at the path's joints (BreakableToken), not clipped.
    expect(target.querySelector(".ui-wrap-token")).not.toBeNull();
    expect(target.querySelectorAll("wbr").length).toBeGreaterThan(3);
    expect(target.classList.contains("ui-details__value--mono")).toBe(true);
    // No CSS in the dialog clips a value.
    const css = readFileSync(join(__dirname, "SudoPromptDialog.css"), "utf8");
    expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(css).not.toMatch(/white-space:\s*nowrap/);
  });

  it("masks the password field by default", () => {
    render(<SudoPromptDialog {...BASE_PROPS} />);
    const input = query("sudo-prompt-input") as HTMLInputElement;
    expect(input.getAttribute("type")).toBe("password");
  });

  it("disables Authorize until a non-empty password is entered", () => {
    render(<SudoPromptDialog {...BASE_PROPS} />);
    const submit = query("sudo-prompt-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    typeInto(query("sudo-prompt-input") as HTMLInputElement, "hunter2");
    expect(submit.disabled).toBe(false);
  });

  function setStore(status: CredentialStoreStatusInfo | null): void {
    act(() => useAppStore.setState({ credentialStoreStatus: status }));
  }

  it("shows the connect prompt's 'Save password' box while the store is unlocked", () => {
    setStore({ mode: "master_password", status: "unlocked" });
    render(<SudoPromptDialog {...BASE_PROPS} />);
    expect(query("sudo-prompt-save-label")?.textContent).toBe("Save password");
    expect(query("sudo-prompt-save-checkbox")).not.toBeNull();
    expect(query("sudo-prompt-save-hint")).not.toBeNull();
  });

  it("keeps the 'Save password' box live while the store is locked (#8651)", () => {
    setStore({ mode: "master_password", status: "locked" });
    render(<SudoPromptDialog {...BASE_PROPS} />);
    expect(query("sudo-prompt-save-checkbox")).not.toBeNull();
    expect(query("sudo-prompt-save-hint")?.textContent).toMatch(/unlock/i);
  });

  it("keeps the box live before any storage choice, with the choose hint", () => {
    setStore({ mode: "none", status: "unlocked", storageChosen: false });
    render(<SudoPromptDialog {...BASE_PROPS} />);
    expect(query("sudo-prompt-save-checkbox")).not.toBeNull();
    expect(query("sudo-prompt-save-choose-hint")).not.toBeNull();
  });

  it("offers 'Turn on saving…' while storage is off by choice", () => {
    const onCancel = vi.fn();
    setStore({ mode: "none", status: "unlocked", storageChosen: true });
    render(<SudoPromptDialog {...BASE_PROPS} onCancel={onCancel} />);
    expect(query("sudo-prompt-save-checkbox")).toBeNull();
    expect(query("sudo-prompt-storage-off")).not.toBeNull();
    act(() => (query("sudo-prompt-enable-storage") as HTMLButtonElement).click());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("submits persistToStore when the box is ticked with a locked store", () => {
    const onSubmit = vi.fn();
    setStore({ mode: "master_password", status: "locked" });
    render(<SudoPromptDialog {...BASE_PROPS} onSubmit={onSubmit} />);
    typeInto(query("sudo-prompt-input") as HTMLInputElement, "pw");
    act(() => (query("sudo-prompt-save-checkbox") as HTMLButtonElement).click());
    act(() => (query("sudo-prompt-submit") as HTMLButtonElement).click());
    expect(onSubmit).toHaveBeenCalledWith("pw", {
      rememberForSession: true,
      persistToStore: true,
    });
  });

  it("attaches the wrong-password error to the field (#8651)", () => {
    render(<SudoPromptDialog {...BASE_PROPS} attempt={2} />);
    const input = query("sudo-prompt-input") as HTMLInputElement;
    const err = query("sudo-prompt-error") as HTMLElement;
    expect(err.id).not.toBe("");
    expect(input.getAttribute("aria-describedby") ?? "").toContain(err.id);
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  it("surfaces the attempt counter when re-prompting after a rejected password", () => {
    render(<SudoPromptDialog {...BASE_PROPS} attempt={2} />);
    const err = query("sudo-prompt-error");
    expect(err).not.toBeNull();
    expect(err?.textContent ?? "").toMatch(/attempt\s*2\s*of\s*3/i);
  });

  it("shows no attempt error on the first prompt", () => {
    render(<SudoPromptDialog {...BASE_PROPS} attempt={1} />);
    expect(query("sudo-prompt-error")).toBeNull();
  });

  it("submits the password with the caching choices (remember on by default)", () => {
    const onSubmit = vi.fn();
    render(<SudoPromptDialog {...BASE_PROPS} onSubmit={onSubmit} />);
    typeInto(query("sudo-prompt-input") as HTMLInputElement, "s3cret");
    act(() => {
      (query("sudo-prompt-submit") as HTMLButtonElement).click();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("s3cret", {
      rememberForSession: true,
      persistToStore: false,
    });
  });

  it("submits exactly once per Enter in the password field (#8651)", () => {
    const onSubmit = vi.fn();
    render(<SudoPromptDialog {...BASE_PROPS} onSubmit={onSubmit} />);
    const input = query("sudo-prompt-input") as HTMLInputElement;
    typeInto(input, "s3cret");
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("fires onCancel from the Cancel button", () => {
    const onCancel = vi.fn();
    render(<SudoPromptDialog {...BASE_PROPS} onCancel={onCancel} />);
    act(() => {
      (query("sudo-prompt-cancel") as HTMLButtonElement).click();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
