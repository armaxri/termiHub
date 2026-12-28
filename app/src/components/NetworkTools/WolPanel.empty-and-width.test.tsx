/**
 * The Wake-on-LAN saved devices' first-use empty and width (#9739): the empty
 * list is the shared compact first-use empty with "Save current" as its one
 * primary button, which says why while it is off; the standalone "Save current"
 * appears only once the list has rows; and the list stops at the shared
 * panel-list width so a row's Wake and "…" stay near its name.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { WolDevice } from "@/types/network";
import { withTooltip } from "@/test/tooltip";

const api = vi.hoisted(() => ({
  networkWolSend: vi.fn(() => Promise.resolve()),
  networkWolDevicesList: vi.fn(),
  networkWolDeviceSave: vi.fn(() => Promise.resolve()),
  networkWolDeviceDelete: vi.fn(() => Promise.resolve()),
  networkWolDeviceReorder: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/networkApi", () => api);
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

import { WolPanel } from "./WolPanel";

const DEVICE: WolDevice = {
  id: "d1",
  name: "Office NAS",
  mac: "11:22:33:44:55:66",
  broadcast: "192.168.1.255",
  port: 9,
};

const MAC_REASON = "Enter a valid MAC address first";

let container: HTMLDivElement;
let root: Root;

const q = <T extends HTMLElement = HTMLElement>(testId: string) =>
  container.querySelector<T>(`[data-testid="${testId}"]`);

async function renderPanel(devices: WolDevice[]) {
  api.networkWolDevicesList.mockResolvedValue(devices);
  await act(async () => {
    root.render(withTooltip(<WolPanel />));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

async function typeMac(value: string) {
  const input = q<HTMLInputElement>("wol-mac")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
      input,
      value
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** The text of the elements that describe a button. */
function description(button: HTMLElement): string {
  return (button.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

describe("WolPanel saved devices: first-use empty and width (#9739)", () => {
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

  it("says what the list is for and offers Save current as its one primary", async () => {
    await renderPanel([]);
    const empty = q("wol-devices-empty")!;
    expect(empty.classList.contains("ui-empty--sidebar-compact")).toBe(true);
    expect(empty.querySelector(".ui-empty__title")?.textContent).toBe("No saved devices yet");
    expect(empty.querySelector(".ui-empty__description")?.textContent).toBe(
      "Save a device to wake it later in one click, without typing its MAC address."
    );
    const save = empty.querySelector<HTMLButtonElement>('[data-testid="wol-save-device"]')!;
    expect(save.textContent).toContain("Save current");
    expect(save.classList.contains("ui-btn--primary")).toBe(true);
    // One Save current while the list is empty: the empty's.
    expect(container.querySelectorAll('[data-testid="wol-save-device"]')).toHaveLength(1);
  });

  it("says why Save current is off until the MAC is valid, then opens the save dialog", async () => {
    await renderPanel([]);
    let save = q<HTMLButtonElement>("wol-save-device")!;
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(description(save)).toContain(MAC_REASON);

    await typeMac("AA:BB:CC:DD:EE:FF");
    save = q<HTMLButtonElement>("wol-save-device")!;
    expect(save.getAttribute("aria-disabled")).toBeNull();
    expect(description(save)).not.toContain(MAC_REASON);
    await act(async () => save.click());
    await act(async () => {
      await Promise.resolve();
    });
    // The dialog renders in a portal, outside the panel.
    expect(document.querySelector('[data-testid="wol-save-modal"]')).not.toBeNull();
  });

  it("shows the standalone Save current under the rows, with the same reason", async () => {
    await renderPanel([DEVICE]);
    expect(q("wol-devices-empty")).toBeNull();
    const list = q("wol-devices-list")!;
    const save = q<HTMLButtonElement>("wol-save-device")!;
    expect(list.contains(save)).toBe(false);
    expect(list.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(save.classList.contains("ui-btn--secondary")).toBe(true);
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(description(save)).toContain(MAC_REASON);
  });

  it("caps the list and its empty at the shared panel-list width", async () => {
    await renderPanel([DEVICE]);
    expect(q("wol-devices-list")!.classList.contains("ui-panel-list")).toBe(true);
    act(() => root.unmount());
    root = createRoot(container);
    await renderPanel([]);
    expect(q("wol-devices-empty")!.classList.contains("ui-panel-list")).toBe(true);
  });
});

const here = dirname(fileURLToPath(import.meta.url));
const rowCss = readFileSync(join(here, "../ui/row.css"), "utf8");
const variablesCss = readFileSync(join(here, "../../styles/variables.css"), "utf8");
const networkCss = readFileSync(join(here, "NetworkTools.css"), "utf8");

describe("the shared panel-list width (#9739)", () => {
  it("is one token, used by one shared class", () => {
    expect(variablesCss).toMatch(/--panel-list-max-width:\s*\d+px/);
    const rule = /\.ui-panel-list\s*\{([^}]*)\}/.exec(rowCss)?.[1] ?? "";
    expect(rule).toContain("max-width: var(--panel-list-max-width)");
  });

  it("has no Wake-on-LAN-only width rule", () => {
    expect(networkCss).not.toMatch(/\.wol-devices[^{]*\{[^}]*max-width/);
  });
});
