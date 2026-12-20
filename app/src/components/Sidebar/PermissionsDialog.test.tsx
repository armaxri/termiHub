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

  describe("unparsable or missing mode (#6652)", () => {
    const UNPARSABLE = ["rwxr-xr-?", "rwZr-xr-x", "rw-r--r", "0644", "garbage"];

    function clickAllBoxes() {
      act(() => {
        document.body
          .querySelectorAll<HTMLButtonElement>('[data-testid^="perm-"]')
          .forEach((box) => box.click());
      });
    }

    it.each(UNPARSABLE)("shows the raw string %s and disables editing", (raw) => {
      render(
        <PermissionsDialog
          entry={makeEntry({ permissions: raw })}
          onApply={vi.fn()}
          onClose={vi.fn()}
        />
      );

      // Never "could not read" next to the string it shows (#8318).
      expect(q("permissions-unknown").textContent).not.toMatch(/could not read/i);
      expect(q("permissions-raw").textContent).toBe(raw);
      // The grid and the Special row read as unavailable.
      expect(q("permissions-grid").hasAttribute("data-disabled")).toBe(true);
      expect(q("permissions-special").hasAttribute("data-disabled")).toBe(true);
      expect(q<HTMLInputElement>("permissions-octal").value).toBe("");
      expect(q("permissions-preview").textContent).toBe("unknown");
      expect(q<HTMLButtonElement>("permissions-apply").disabled).toBe(true);
      const boxes = document.body.querySelectorAll<HTMLButtonElement>('[data-testid^="perm-"]');
      expect(boxes.length).toBe(12);
      boxes.forEach((box) => expect(box.disabled).toBe(true));
    });

    it("names an ACL (the trailing +) as extra access rules (#8318)", () => {
      render(
        <PermissionsDialog
          entry={makeEntry({ permissions: "rw-r-----+" })}
          onApply={vi.fn()}
          onClose={vi.fn()}
        />
      );
      const note = q("permissions-unknown").textContent ?? "";
      expect(note).toContain("This file has extra access rules (an ACL, the + in rw-r-----+)");
      expect(note).toContain("type the full octal mode");
    });

    it("keeps the grid enabled for a known mode", () => {
      render(
        <PermissionsDialog
          entry={makeEntry({ permissions: "rw-r--r--" })}
          onApply={vi.fn()}
          onClose={vi.fn()}
        />
      );
      expect(q("permissions-grid").hasAttribute("data-disabled")).toBe(false);
      expect(q("permissions-special").hasAttribute("data-disabled")).toBe(false);
    });

    it.each(UNPARSABLE)("never sends a chmod for %s from the checkboxes", async (raw) => {
      const onApply = vi.fn().mockResolvedValue(undefined);
      render(
        <PermissionsDialog
          entry={makeEntry({ permissions: raw })}
          onApply={onApply}
          onClose={vi.fn()}
        />
      );

      clickAllBoxes();
      expect(q<HTMLInputElement>("permissions-octal").value).toBe("");
      expect(q<HTMLButtonElement>("permissions-apply").disabled).toBe(true);

      await clickApply();

      expect(onApply).not.toHaveBeenCalled();
    });

    it("never sends a chmod when the permissions are missing", async () => {
      const onApply = vi.fn().mockResolvedValue(undefined);
      render(
        <PermissionsDialog
          entry={makeEntry({ permissions: null })}
          onApply={onApply}
          onClose={vi.fn()}
        />
      );

      expect(q("permissions-unknown").textContent).toContain("unknown");
      clickAllBoxes();
      await clickApply();

      expect(onApply).not.toHaveBeenCalled();
    });

    it("never sends a chmod for an invalid or cleared octal entry", async () => {
      const onApply = vi.fn().mockResolvedValue(undefined);
      render(
        <PermissionsDialog
          entry={makeEntry({ permissions: "rwxr-xr-?" })}
          onApply={onApply}
          onClose={vi.fn()}
        />
      );
      const octal = q<HTMLInputElement>("permissions-octal");

      act(() => {
        setInputValue(octal, "9");
      });
      expect(octal.getAttribute("aria-invalid")).toBe("true");
      expect(q<HTMLButtonElement>("permissions-apply").disabled).toBe(true);
      await clickApply();

      // A valid value typed and then cleared again leaves nothing to apply.
      act(() => {
        setInputValue(octal, "755");
      });
      act(() => {
        setInputValue(octal, "");
      });
      expect(octal.getAttribute("aria-invalid")).not.toBe("true");
      expect(q<HTMLButtonElement>("permissions-apply").disabled).toBe(true);
      expect(q("permissions-preview").textContent).toBe("unknown");
      await clickApply();

      expect(onApply).not.toHaveBeenCalled();
    });

    it("applies only an explicit, valid octal mode", async () => {
      const onApply = vi.fn().mockResolvedValue(undefined);
      const onClose = vi.fn();
      render(
        <PermissionsDialog
          entry={makeEntry({ permissions: "rwxr-xr-?" })}
          onApply={onApply}
          onClose={onClose}
        />
      );

      act(() => {
        setInputValue(q<HTMLInputElement>("permissions-octal"), "750");
      });
      expect(q("permissions-preview").textContent).toBe("rwxr-x---");
      // The grid mirrors the typed mode but stays read-only.
      expect(q("perm-owner-execute").getAttribute("aria-checked")).toBe("true");
      expect(q<HTMLButtonElement>("perm-owner-execute").disabled).toBe(true);

      await clickApply();

      expect(onApply).toHaveBeenCalledTimes(1);
      expect(onApply).toHaveBeenCalledWith(expect.anything(), 0o750);
      expect(onClose).toHaveBeenCalled();
    });
  });
});
