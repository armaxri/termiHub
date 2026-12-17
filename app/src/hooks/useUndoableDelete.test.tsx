/**
 * #7909: the one delete flow. Confirm (with "Don't ask again" unless the
 * delete must always ask), then an Undo toast that restores the item.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { useAppStore } from "@/store/appStore";
import type { AppSettings } from "@/types/connection";

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), fireAndForget: vi.fn() }));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      info: vi.fn(),
      error: vi.fn(),
      success: vi.fn(),
      failure: (f: ToastFailure) => failureTo(toast.error, f),
    },
  };
});

import { toast } from "@/components/ui";
import { createHiddenSet, flushPendingDeletes, useWithoutHidden } from "@/utils/undoableDelete";
import { useUndoableDelete, type UndoableDeleteSpec } from "./useUndoableDelete";

interface Item {
  id: string;
  name: string;
  used?: boolean;
}

const hidden = createHiddenSet();
const commit = vi.fn<(item: Item) => Promise<void>>(() => Promise.resolve());
const ITEMS: Item[] = [
  { id: "a", name: "Alpha" },
  { id: "b", name: "Beta", used: true },
];

let spec: Partial<UndoableDeleteSpec<Item>> = {};

function List() {
  const shown = useWithoutHidden(hidden, ITEMS, (item) => item.id);
  const deletion = useUndoableDelete<Item>({
    entity: "automation",
    describe: (item) => ({
      name: item.name,
      details: [item.used ? "It is used by schedule “Nightly”." : null],
      alwaysAsk: item.used,
    }),
    removal: { hidden, id: (item) => item.id, commit, toastTestId: "item-undo" },
    ...spec,
  });
  return (
    <div>
      {shown.map((item) => (
        <button
          key={item.id}
          data-testid={`delete-${item.id}`}
          onClick={() => deletion.request(item)}
        >
          {item.name}
        </button>
      ))}
      {deletion.dialog}
    </div>
  );
}

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const baseSettings: Partial<AppSettings> = { version: "1", externalConnectionFiles: [] };

setupSettingsRegion();

describe("useUndoableDelete (#7909)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await flushPendingDeletes();
    vi.clearAllMocks();
    hidden.setState({ ids: [] });
    spec = {};
    seedSettings({ ...baseSettings });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = () => act(() => root.render(<List />));
  const click = (id: string) => act(() => q(id)!.click());
  const undo = () => {
    const [, opts] = vi.mocked(toast.info).mock.calls[0];
    act(() => opts?.action?.onClick());
  };

  it("asks with the shared wording, then hides the item and offers Undo", async () => {
    render();
    click("delete-a");
    expect(q("confirm-delete-dialog")?.textContent).toContain("Delete automation “Alpha”?");
    expect(q("confirm-delete-dialog")?.textContent).toContain("You can undo it right after.");
    expect(q("confirm-delete-dont-ask-again")).not.toBeNull();

    click("confirm-delete-confirm");
    expect(q("delete-a")).toBeNull();
    expect(vi.mocked(toast.info)).toHaveBeenCalledWith(
      "Deleted automation “Alpha”",
      expect.objectContaining({ testId: "item-undo" })
    );
    expect(commit).not.toHaveBeenCalled();

    await act(() => flushPendingDeletes());
    expect(commit).toHaveBeenCalledWith(ITEMS[0]);
  });

  it("Cancel keeps the item", async () => {
    render();
    click("delete-a");
    click("confirm-delete-cancel");
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(q("delete-a")).not.toBeNull();
    await act(() => flushPendingDeletes());
    expect(commit).not.toHaveBeenCalled();
  });

  it("Undo restores the item and never commits", async () => {
    render();
    click("delete-a");
    click("confirm-delete-confirm");
    undo();
    expect(q("delete-a")).not.toBeNull();
    await act(() => flushPendingDeletes());
    expect(commit).not.toHaveBeenCalled();
  });

  it("a failed commit shows the item again and says so", async () => {
    commit.mockRejectedValueOnce(new Error("busy"));
    render();
    click("delete-a");
    click("confirm-delete-confirm");
    await act(() => flushPendingDeletes());
    await act(async () => {
      await Promise.resolve();
    });
    expect(q("delete-a")).not.toBeNull();
    expect(toast.error).toHaveBeenCalledWith("Couldn't delete automation “Alpha” — busy");
  });

  it("an item others use always asks, without Don't ask again", () => {
    seedSettings({ ...baseSettings, confirmUndoableDelete: false });
    render();
    click("delete-b");
    expect(q("confirm-delete-dialog")?.textContent).toContain(
      "It is used by schedule “Nightly”. You can undo it right after."
    );
    expect(q("confirm-delete-dont-ask-again")).toBeNull();
  });

  it("after Don't ask again, a plain delete runs straight away, still with Undo", () => {
    const updateSettingsWith = vi.fn(() => Promise.resolve());
    useAppStore.setState({ updateSettingsWith } as never);
    render();
    click("delete-a");
    click("confirm-delete-dont-ask-again");
    click("confirm-delete-confirm");
    expect(updateSettingsWith).toHaveBeenCalled();

    seedSettings({ ...baseSettings, confirmUndoableDelete: false });
    render();
    hidden.setState({ ids: [] });
    vi.mocked(toast.info).mockClear();
    render();
    click("delete-a");
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(q("delete-a")).toBeNull();
    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  it("removing a history entry never asks (#5859) but offers Undo", () => {
    spec = { entity: "historyEntry", confirm: false };
    render();
    click("delete-a");
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(q("delete-a")).toBeNull();
    expect(vi.mocked(toast.info).mock.calls[0][0]).toBe("Removed “Alpha” from history");
    undo();
    expect(q("delete-a")).not.toBeNull();
  });

  it("a store-owned delete runs the store's undoable delete", () => {
    const removeWithUndo = vi.fn();
    spec = { removal: { removeWithUndo } };
    render();
    click("delete-a");
    click("confirm-delete-confirm");
    expect(removeWithUndo).toHaveBeenCalledWith(ITEMS[0]);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("an immediate removal gets the shared Undo toast, and Undo runs its restore (#7940)", () => {
    const restore = vi.fn();
    const removeNow = vi.fn(() => restore);
    spec = { removal: { removeNow, toastTestId: "item-undo" } };
    render();
    click("delete-a");
    click("confirm-delete-confirm");
    expect(removeNow).toHaveBeenCalledWith(ITEMS[0], false);
    expect(vi.mocked(toast.info)).toHaveBeenCalledWith(
      "Deleted automation “Alpha”",
      expect.objectContaining({ testId: "item-undo" })
    );
    undo();
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it("an immediate removal saves Don't ask again itself, not through the store (#7940)", () => {
    const updateSettingsWith = vi.fn(() => Promise.resolve());
    useAppStore.setState({ updateSettingsWith } as never);
    const removeNow = vi.fn(() => vi.fn());
    spec = { removal: { removeNow } };
    render();
    click("delete-a");
    click("confirm-delete-dont-ask-again");
    click("confirm-delete-confirm");
    expect(removeNow).toHaveBeenCalledWith(ITEMS[0], true);
    expect(updateSettingsWith).not.toHaveBeenCalled();
  });
});
