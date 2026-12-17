/**
 * Tab-group chips rename inline (#7929), as tabs and every named item do:
 * F2 on the focused chip, double-click or the chip menu's "Rename" turn the
 * chip into the shared inline field. Enter or leaving it saves, Escape
 * cancels, and an empty name restores the automatic "Group N". No dialog
 * (which used to say "Rename tab" for a group) opens.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { TooltipProvider } from "@/components/ui";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { TabGroupChips } from "./TabGroupChips";

let container: HTMLDivElement;
let root: Root;
let renameTabGroup: ReturnType<typeof vi.fn<(groupId: string, name: string) => void>>;

setupSettingsRegion();

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <TabGroupChips />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

/** Two groups; renames are spied. Returns the second group's id. */
async function seed(): Promise<string> {
  useAppStore.getState().addTabGroup();
  useAppStore.getState().addTabGroup();
  const id = getLayoutTabGroups()[1].id;
  renameTabGroup = vi.fn<(groupId: string, name: string) => void>();
  useAppStore.setState({ renameTabGroup });
  await render();
  return id;
}

const chipOf = (id: string) => container.querySelector<HTMLElement>(`[data-tab-group-id="${id}"]`)!;
const field = (id: string) =>
  container.querySelector<HTMLInputElement>(`[data-testid="tab-group-rename-input-${id}"]`);

function keydown(el: Element, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressF2(id: string) {
  act(() => chipOf(id).focus());
  keydown(chipOf(id), "F2");
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("TabGroupChips — inline rename (#7929)", () => {
  it("F2 on the focused chip turns it into the inline field, no dialog", async () => {
    const id = await seed();
    pressF2(id);
    const input = field(id);
    expect(input).not.toBeNull();
    expect(input!.value).toBe("Group 2");
    expect(document.activeElement).toBe(input);
    // The field is not inside a button.
    expect(input!.closest("button")).toBeNull();
    expect(document.querySelector(".ui-modal")).toBeNull();
    expect(document.body.textContent).not.toContain("Rename tab");
  });

  it("double-click starts the inline rename", async () => {
    const id = await seed();
    act(() => {
      chipOf(id).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(field(id)).not.toBeNull();
  });

  it("the menu's Rename shows F2 and starts the inline rename", async () => {
    const id = await seed();
    await act(async () => {
      chipOf(id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await flushAsync();
    const item = document.querySelector<HTMLElement>('[data-testid="tab-group-ctx-rename"]')!;
    expect(item.textContent).toContain("F2");
    await act(async () => {
      item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    // The field opens once the menu has finished closing.
    await vi.waitFor(() => expect(field(id)).not.toBeNull());
  });

  it("Enter saves and puts focus back on the chip", async () => {
    const id = await seed();
    pressF2(id);
    type(field(id)!, " prod ");
    keydown(field(id)!, "Enter");
    expect(renameTabGroup).toHaveBeenCalledWith(id, "prod");
    expect(field(id)).toBeNull();
    expect(document.activeElement).toBe(chipOf(id));
  });

  it("Escape cancels", async () => {
    const id = await seed();
    pressF2(id);
    type(field(id)!, "prod");
    keydown(field(id)!, "Escape");
    expect(renameTabGroup).not.toHaveBeenCalled();
    expect(field(id)).toBeNull();
  });

  it("leaving the field saves a changed name", async () => {
    const id = await seed();
    pressF2(id);
    type(field(id)!, "staging");
    act(() => field(id)!.blur());
    expect(renameTabGroup).toHaveBeenCalledWith(id, "staging");
  });

  it("an empty name restores the automatic Group N", async () => {
    useAppStore.getState().addTabGroup("prod");
    const id = getLayoutTabGroups()[1].id;
    renameTabGroup = vi.fn<(groupId: string, name: string) => void>();
    useAppStore.setState({ renameTabGroup });
    await render();
    pressF2(id);
    expect(field(id)!.placeholder).toBe("Group 2");
    type(field(id)!, "");
    keydown(field(id)!, "Enter");
    expect(renameTabGroup).toHaveBeenCalledWith(id, "Group 2");
  });
});
