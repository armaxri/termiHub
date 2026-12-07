import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { PermissionsDialog } from "./PermissionsDialog";
import type { FileEntry } from "@/types/connection";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

function makeEntry(overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    name: "script.sh",
    path: "/home/user/script.sh",
    isDirectory: false,
    size: 10,
    modified: "2026-01-01T00:00:00Z",
    permissions: "rw-r--r--",
    writable: true,
    isSymlink: false,
    symlinkTarget: null,
    ...overrides,
  } as FileEntry;
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("PermissionsDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("pre-fills the octal input and preview from the entry's mode", () => {
    render(<PermissionsDialog entry={makeEntry()} onApply={vi.fn()} onClose={vi.fn()} />);

    const octal = document.body.querySelector<HTMLInputElement>(
      '[data-testid="permissions-octal"]'
    );
    expect(octal?.value).toBe("644");

    const preview = document.body.querySelector('[data-testid="permissions-preview"]');
    expect(preview?.textContent).toBe("rw-r--r--");
  });

  it("applies the edited octal mode and closes", async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<PermissionsDialog entry={makeEntry()} onApply={onApply} onClose={onClose} />);

    const octal = document.body.querySelector<HTMLInputElement>(
      '[data-testid="permissions-octal"]'
    )!;
    act(() => {
      setInputValue(octal, "755");
    });

    // Preview reflects the new mode.
    const preview = document.body.querySelector('[data-testid="permissions-preview"]');
    expect(preview?.textContent).toBe("rwxr-xr-x");

    const apply = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="permissions-apply"]'
    )!;
    await act(async () => {
      apply.click();
    });

    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ name: "script.sh" }), 0o755);
    expect(onClose).toHaveBeenCalled();
  });

  it("disables Apply and marks the input invalid on a bad octal value", () => {
    render(<PermissionsDialog entry={makeEntry()} onApply={vi.fn()} onClose={vi.fn()} />);

    const octal = document.body.querySelector<HTMLInputElement>(
      '[data-testid="permissions-octal"]'
    )!;
    act(() => {
      setInputValue(octal, "8");
    });

    const apply = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="permissions-apply"]'
    )!;
    expect(apply.disabled).toBe(true);
    expect(octal.getAttribute("aria-invalid")).toBe("true");
  });

  function q<T extends Element = HTMLElement>(testId: string): T {
    return document.body.querySelector<T>(`[data-testid="${testId}"]`)!;
  }

  async function clickApply() {
    await act(async () => {
      q<HTMLButtonElement>("permissions-apply").click();
    });
  }

  it("sends no chmod when Apply is pressed without a change (#6649)", async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <PermissionsDialog
        entry={makeEntry({ permissions: "rwxrwxrwt" })}
        onApply={onApply}
        onClose={onClose}
      />
    );

    await clickApply();

    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the special bits from the entry (#6649)", () => {
    render(
      <PermissionsDialog
        entry={makeEntry({ permissions: "rwsr-xr-x" })}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(q<HTMLInputElement>("permissions-octal").value).toBe("4755");
    expect(q("permissions-preview").textContent).toBe("rwsr-xr-x");
    expect(q("perm-special-setuid").getAttribute("aria-checked")).toBe("true");
    expect(q("perm-special-setgid").getAttribute("aria-checked")).toBe("false");
    expect(q("perm-special-sticky").getAttribute("aria-checked")).toBe("false");
  });

  it("keeps setuid when only an rwx box changes (#6649)", async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    render(
      <PermissionsDialog
        entry={makeEntry({ permissions: "rwsr-xr-x" })}
        onApply={onApply}
        onClose={vi.fn()}
      />
    );

    act(() => {
      q<HTMLButtonElement>("perm-group-write").click();
    });
    expect(q<HTMLInputElement>("permissions-octal").value).toBe("4775");

    await clickApply();

    expect(onApply).toHaveBeenCalledWith(expect.anything(), 0o4775);
  });

  it("lets the user clear the sticky bit", async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    render(
      <PermissionsDialog
        entry={makeEntry({ permissions: "rwxrwxrwt", isDirectory: true })}
        onApply={onApply}
        onClose={vi.fn()}
      />
    );

    act(() => {
      q<HTMLButtonElement>("perm-special-sticky").click();
    });
    expect(q<HTMLInputElement>("permissions-octal").value).toBe("777");
    expect(q("permissions-preview").textContent).toBe("rwxrwxrwx");

    await clickApply();

    expect(onApply).toHaveBeenCalledWith(expect.anything(), 0o777);
  });
});
