import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { OwnerDialog } from "./OwnerDialog";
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
    name: "notes.txt",
    path: "/home/arne/notes.txt",
    isDirectory: false,
    size: 10,
    modified: "2026-01-01T00:00:00Z",
    permissions: "rw-r--r--",
    writable: true,
    owner: { uid: 1001, gid: 20, user: "arne", group: "staff" },
    ...overrides,
  } as FileEntry;
}

function q<T extends HTMLElement = HTMLElement>(testId: string): T {
  const el = document.body.querySelector<T>(`[data-testid="${testId}"]`);
  if (!el) throw new Error(`missing ${testId}`);
  return el;
}

function type(testId: string, value: string) {
  const el = q<HTMLInputElement>(testId);
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function clickApply() {
  await act(async () => {
    q<HTMLButtonElement>("owner-apply").click();
  });
}

describe("OwnerDialog (#8318)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("shows the current owner and group by name and id", () => {
    render(<OwnerDialog entry={makeEntry()} acceptsNames onApply={vi.fn()} onClose={vi.fn()} />);
    expect(q("owner-current").textContent).toBe("Now: arne (1001) / staff (20)");
  });

  it("says when the owner isn't known", () => {
    render(
      <OwnerDialog
        entry={makeEntry({ owner: undefined })}
        acceptsNames
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(q("owner-current").textContent).toBe("The current owner isn't known.");
  });

  it("accepts a user name where names resolve, and an id for the group", async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<OwnerDialog entry={makeEntry()} acceptsNames onApply={onApply} onClose={onClose} />);
    expect(q("owner-hint").textContent).toContain("Type a name or a numeric ID");

    type("owner-uid", "www-data");
    type("owner-gid", "33");
    await clickApply();

    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({ name: "notes.txt" }),
      "www-data",
      33
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("takes numeric ids only where names can't be resolved, and says so", async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    render(
      <OwnerDialog
        entry={makeEntry({ owner: { uid: 1001, gid: 20, user: null, group: null } })}
        acceptsNames={false}
        onApply={onApply}
        onClose={vi.fn()}
      />
    );
    expect(q("owner-current").textContent).toBe("Now: 1001 / 20");
    expect(q("owner-hint").textContent).toContain("can't look up user or group names");

    type("owner-uid", "arne");
    expect(q("owner-uid-error").textContent).toBe("Type the numeric user ID.");
    expect(q<HTMLButtonElement>("owner-apply").disabled).toBe(true);
    await clickApply();
    expect(onApply).not.toHaveBeenCalled();

    type("owner-uid", "1002");
    await clickApply();
    expect(onApply).toHaveBeenCalledWith(expect.anything(), 1002, null);
  });

  it("disables Apply while both fields are blank", () => {
    render(<OwnerDialog entry={makeEntry()} acceptsNames onApply={vi.fn()} onClose={vi.fn()} />);
    expect(q<HTMLButtonElement>("owner-apply").disabled).toBe(true);
  });
});
