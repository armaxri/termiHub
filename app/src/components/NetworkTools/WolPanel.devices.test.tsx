/**
 * The Wake-on-LAN panel's saved devices on the shared list pieces (#9686),
 * as the HTTP monitors beside them: one row menu (right-click, "…",
 * Shift+F10), the roving keys (Space wakes, Enter edits, F2 renames, Delete
 * deletes, Ctrl/Cmd+Shift+arrows move), Edit… in the save dialog, Duplicate,
 * and the one delete flow: the shared confirm, then Undo.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { WolDevice } from "@/types/network";
import { withTooltip } from "@/test/tooltip";
import { rowTip } from "@/test/sharedRow";
import {
  chooseMenuItem,
  expectOneRowMenu,
  keyDown,
  pressOnRow,
  renameField,
  rightClick,
  typeIn,
} from "@/test/rowMenuContract";
import { flushPendingDeletes } from "@/utils/undoableDelete";

const api = vi.hoisted(() => ({
  networkWolSend: vi.fn(() => Promise.resolve()),
  networkWolDevicesList: vi.fn(),
  networkWolDeviceSave: vi.fn(() => Promise.resolve()),
  networkWolDeviceDelete: vi.fn(() => Promise.resolve()),
  networkWolDeviceReorder: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/networkApi", () => api);
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const { toastInfo, toastFailure } = vi.hoisted(() => ({
  toastInfo: vi.fn(),
  toastFailure: vi.fn(),
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, info: toastInfo, failure: toastFailure } };
});

import { WolPanel } from "./WolPanel";

function device(id: string, name: string, host?: string): WolDevice {
  return {
    id,
    name,
    mac: "11:22:33:44:55:66",
    broadcast: "192.168.1.255",
    port: 7,
    ...(host ? { host } : {}),
  };
}

let container: HTMLDivElement;
let root: Root;

const q = <T extends HTMLElement = HTMLElement>(testId: string) =>
  document.querySelector<T>(`[data-testid="${testId}"]`);
const row = (id: string) => q(`wol-device-row-${id}`)!;
const flush = () => act(async () => void (await Promise.resolve()));

async function renderPanel(devices: WolDevice[]) {
  api.networkWolDevicesList.mockResolvedValue(devices);
  await act(async () => {
    root.render(withTooltip(<WolPanel />));
  });
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("WolPanel saved devices on the shared list (#9686)", () => {
  it("opens one menu by right-click, … and Shift+F10, in the shared order", async () => {
    await renderPanel([device("a", "NAS"), device("b", "Desk")]);
    const words = expectOneRowMenu(row("a")).map((e) =>
      e.replace(/(Ctrl|⌘|Cmd)\+Shift\+[↑↓]$/, "")
    );
    expect(words).toEqual([
      "WakeSpace",
      "---",
      "Edit…Enter",
      "RenameF2",
      "Duplicate",
      "Move up",
      "Move down",
      "---",
      "Delete…Delete",
    ]);
  });

  it("is a tree row with its MAC, broadcast and host in its tooltip", async () => {
    await renderPanel([device("a", "NAS", "nas.local")]);
    expect(row("a").getAttribute("role")).toBe("treeitem");
    expect(q("wol-device-name-a")!.textContent).toBe("NAS");
    expect(rowTip("wol-device-row-a")).toEqual([
      "11:22:33:44:55:66",
      "Broadcast 192.168.1.255, port 7",
      "Host nas.local",
    ]);
  });

  it("wakes with Space, its run action, and a click on the row sends nothing", async () => {
    await renderPanel([device("a", "NAS")]);
    act(() => row("a").click());
    await flush();
    expect(api.networkWolSend).not.toHaveBeenCalled();
    pressOnRow(row("a"), " ");
    await flush();
    expect(api.networkWolSend).toHaveBeenCalledWith("11:22:33:44:55:66", "192.168.1.255", 7);
  });

  it("asks first, then deletes with Undo once the window ends", async () => {
    await renderPanel([device("del1", "NAS"), device("keep1", "Desk")]);
    pressOnRow(row("del1"), "Delete");
    expect(q("confirm-delete-dialog")!.textContent).toContain("Delete device “NAS”?");
    await act(async () => q("confirm-delete-confirm")!.click());
    // The row goes at once; the delete waits out the Undo window (#7909).
    expect(q("wol-device-row-del1")).toBeNull();
    expect(toastInfo).toHaveBeenCalledWith(
      "Deleted device “NAS”",
      expect.objectContaining({ testId: "wol-delete-undo-toast" })
    );
    expect(api.networkWolDeviceDelete).not.toHaveBeenCalled();
    await act(() => flushPendingDeletes());
    expect(api.networkWolDeviceDelete).toHaveBeenCalledWith("del1");
  });

  it("Undo brings a deleted device back without touching the store; Cancel keeps it", async () => {
    await renderPanel([device("undo1", "NAS")]);
    rightClick(row("undo1"));
    chooseMenuItem("wol-device-menu-delete-undo1");
    await act(async () => q("confirm-delete-cancel")!.click());
    expect(q("wol-device-row-undo1")).not.toBeNull();

    rightClick(row("undo1"));
    chooseMenuItem("wol-device-menu-delete-undo1");
    await act(async () => q("confirm-delete-confirm")!.click());
    expect(q("wol-device-row-undo1")).toBeNull();
    const [, opts] = toastInfo.mock.calls[toastInfo.mock.calls.length - 1] as [
      string,
      { action: { onClick(): void } },
    ];
    act(() => opts.action.onClick());
    expect(q("wol-device-row-undo1")).not.toBeNull();
    await act(() => flushPendingDeletes());
    expect(api.networkWolDeviceDelete).not.toHaveBeenCalled();
    expect(api.networkWolDeviceSave).not.toHaveBeenCalled();
  });

  it("renames in place with F2: Enter saves the new name", async () => {
    await renderPanel([device("a", "NAS")]);
    pressOnRow(row("a"), "F2");
    const field = renameField()!;
    expect(field.value).toBe("NAS");
    typeIn(field, "Office NAS");
    await act(async () => keyDown(field, "Enter"));
    await flush();
    expect(api.networkWolDeviceSave).toHaveBeenCalledWith({
      ...device("a", "NAS"),
      name: "Office NAS",
    });
  });

  it("Escape ends a rename without saving", async () => {
    await renderPanel([device("a", "NAS")]);
    rightClick(row("a"));
    chooseMenuItem("wol-device-menu-rename-a");
    await flush();
    const field = renameField()!;
    typeIn(field, "Other");
    await act(async () => keyDown(field, "Escape"));
    expect(renameField()).toBeNull();
    expect(api.networkWolDeviceSave).not.toHaveBeenCalled();
  });

  it("Edit… opens the save dialog with the device in it and saves it in place", async () => {
    await renderPanel([device("a", "NAS", "nas.local")]);
    pressOnRow(row("a"), "Enter");
    await flush();
    expect(q("wol-save-modal")!.textContent).toContain("Edit Wake-on-LAN device");
    expect(q<HTMLInputElement>("wol-save-name")!.value).toBe("NAS");
    expect(q<HTMLInputElement>("wol-save-mac")!.value).toBe("11:22:33:44:55:66");
    expect(q<HTMLInputElement>("wol-save-mac")!.readOnly).toBe(false);
    expect(q<HTMLInputElement>("wol-save-broadcast")!.value).toBe("192.168.1.255");
    expect(q<HTMLInputElement>("wol-save-host")!.value).toBe("nas.local");
    typeIn(q<HTMLInputElement>("wol-save-mac")!, "AA:BB:CC:DD:EE:FF");
    await act(async () => q("confirm-dialog-confirm")!.click());
    await flush();
    expect(api.networkWolDeviceSave).toHaveBeenCalledWith({
      ...device("a", "NAS", "nas.local"),
      mac: "AA:BB:CC:DD:EE:FF",
    });
  });

  it("Duplicate saves a copy named Copy of …, right after its original", async () => {
    await renderPanel([device("a", "NAS"), device("b", "Desk")]);
    rightClick(row("a"));
    chooseMenuItem("wol-device-menu-duplicate-a");
    await flush();
    await flush();
    const [copy] = api.networkWolDeviceSave.mock.calls[0] as unknown as [WolDevice];
    expect(copy).toEqual({ ...device("a", "NAS"), id: copy.id, name: "Copy of NAS" });
    expect(copy.id).not.toBe("a");
    expect(api.networkWolDeviceReorder).toHaveBeenCalledWith(["a", copy.id, "b"]);
  });

  it("moves with Ctrl+Shift+ArrowDown and stores the order", async () => {
    await renderPanel([device("a", "NAS"), device("b", "Desk")]);
    pressOnRow(row("a"), "ArrowDown", { ctrlKey: true, metaKey: true, shiftKey: true });
    await flush();
    expect(api.networkWolDeviceReorder).toHaveBeenCalledWith(["b", "a"]);
    const names = [...document.querySelectorAll('[data-testid^="wol-device-name-"]')].map(
      (el) => el.textContent
    );
    expect(names).toEqual(["Desk", "NAS"]);
  });
});

describe("WolPanel row Wake feedback stays with the row (#9738)", () => {
  /** Fill the form's MAC and press its Send; the async Button absorbs a throw. */
  async function sendFromForm(mac: string) {
    typeIn(q<HTMLInputElement>("wol-mac")!, mac);
    await act(async () => q<HTMLButtonElement>("wol-send")!.click());
    await flush();
  }

  /** No form notice and no form field marked as the rejected value. */
  function expectFormUntouched() {
    expect(q("wol-error")).toBeNull();
    expect(document.querySelector(".network-error")).toBeNull();
    expect(q("wol-mac")!.getAttribute("aria-invalid")).not.toBe("true");
    expect(q("wol-broadcast")!.getAttribute("aria-invalid")).not.toBe("true");
  }

  it("clears a failed form Send's notice when a row Wake succeeds", async () => {
    await renderPanel([device("a", "NAS")]);
    api.networkWolSend.mockRejectedValueOnce(new Error("Network is unreachable"));
    await sendFromForm("AA:BB:CC:DD:EE:FF");
    expect(q("wol-error")).not.toBeNull();

    pressOnRow(row("a"), " ");
    await flush();

    expect(api.networkWolSend).toHaveBeenLastCalledWith("11:22:33:44:55:66", "192.168.1.255", 7);
    expect(toastInfo).toHaveBeenCalledWith("Packet sent to NAS", expect.anything());
    expectFormUntouched();
    expect(q("wol-sent")).toBeNull();
  });

  it("reports a failed row Wake once, as its toast, and marks no form field", async () => {
    await renderPanel([device("a", "NAS")]);
    await sendFromForm("AA:BB:CC:DD:EE:FF");
    expect(q("wol-sent")).not.toBeNull();

    api.networkWolSend.mockRejectedValueOnce(
      new Error("Invalid parameter: broadcast address 192.168.1.255 is not reachable")
    );
    pressOnRow(row("a"), " ");
    await flush();

    expect(toastFailure).toHaveBeenCalledTimes(1);
    expect(toastFailure).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringMatching(/^Couldn't wake .NAS.$/) })
    );
    // The earlier form Send's line is about a different send: it goes too.
    expect(q("wol-sent")).toBeNull();
    expectFormUntouched();
  });
});
