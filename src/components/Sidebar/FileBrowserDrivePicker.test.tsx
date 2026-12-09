import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { FileBrowserPathBar } from "./FileBrowserPathBar";
import { TooltipProvider } from "@/components/ui";
import { fakeBackend } from "@/test/fakeBackend";
import type { LocalDrive } from "@/types/generated/LocalDrive";
import type { Platform } from "@/utils/platform";

let container: HTMLDivElement;
let root: Root;

const DRIVES: LocalDrive[] = [
  { path: "C:/", letter: "C:", label: "Windows", kind: "fixed" },
  { path: "E:/", letter: "E:", label: null, kind: "removable" },
  { path: "Z:/", letter: "Z:", label: null, kind: "network" },
];

function render(
  currentPath: string,
  localPlatform: Platform | undefined,
  { disabled = false, testIdPrefix }: { disabled?: boolean; testIdPrefix?: string } = {}
) {
  const onNavigate = vi.fn();
  act(() => {
    root.render(
      <TooltipProvider>
        <FileBrowserPathBar
          currentPath={currentPath}
          onNavigate={onNavigate}
          disabled={disabled}
          localPlatform={localPlatform}
          testIdPrefix={testIdPrefix}
        />
      </TooltipProvider>
    );
  });
  return onNavigate;
}

function byTestId(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

/** Open the drive menu from the keyboard (Enter on the focused trigger). */
async function openDrives(prefix = "file-browser") {
  const trigger = byTestId(`${prefix}-drives`);
  expect(trigger).not.toBeNull();
  await act(async () => {
    trigger!.focus();
    trigger!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  // Let the drive listing resolve.
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("FileBrowserDrivePicker (#7185)", () => {
  it("lists the drives Explorer-style and marks the current one", async () => {
    const backend = fakeBackend({ local_list_drives: () => DRIVES });
    render("C:/Users/me", "windows");
    await openDrives();

    expect(backend.callsTo("local_list_drives")).toHaveLength(1);
    expect(byTestId("file-browser-drive-C:")?.textContent).toBe("Windows (C:)current");
    expect(byTestId("file-browser-drive-E:")?.textContent).toBe("Removable Disk (E:)");
    expect(byTestId("file-browser-drive-Z:")?.textContent).toBe("Network Drive (Z:)");
  });

  it("navigates to a picked drive's root", async () => {
    fakeBackend({ local_list_drives: () => DRIVES });
    const onNavigate = render("C:/Users/me", "windows");
    await openDrives();
    await act(async () => {
      byTestId("file-browser-drive-Z:")!.click();
    });
    expect(onNavigate).toHaveBeenCalledWith("Z:/");
  });

  it("is a labelled menu button reachable from the keyboard", () => {
    fakeBackend({});
    render("C:/", "windows");
    const trigger = byTestId("file-browser-drives")!;
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.getAttribute("aria-label")).toBe("This PC: switch drive");
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.tabIndex).not.toBe(-1);
  });

  it("does not read the drives until the menu opens", () => {
    const backend = fakeBackend({ local_list_drives: () => DRIVES });
    render("C:/Users/me", "windows");
    expect(backend.callsTo("local_list_drives")).toHaveLength(0);
  });

  it("says so when no drive is found or the listing fails", async () => {
    fakeBackend({ local_list_drives: () => [] });
    render("C:/", "windows");
    await openDrives();
    expect(byTestId("file-browser-drives-empty")?.textContent).toBe("No drives found");
    act(() => root.unmount());
    root = createRoot(container);

    fakeBackend({
      local_list_drives: () => Promise.reject(new Error("boom")),
    });
    render("C:/", "windows");
    await openDrives();
    expect(byTestId("file-browser-drives-error")?.textContent).toBe("Could not read the drives");
  });

  it("uses the pane's test id prefix in the transfer view", async () => {
    fakeBackend({ local_list_drives: () => DRIVES });
    const onNavigate = render("D:/data", "windows", { testIdPrefix: "transfer-pane-local" });
    await openDrives("transfer-pane-local");
    await act(async () => {
      byTestId("transfer-pane-local-drive-C:")!.click();
    });
    expect(onNavigate).toHaveBeenCalledWith("C:/");
  });

  it("is absent off Windows, in a remote pane and while the bar is disabled", () => {
    fakeBackend({});
    render("/home/me", "linux");
    expect(byTestId("file-browser-drives")).toBeNull();
    render("/Users/me", "macos");
    expect(byTestId("file-browser-drives")).toBeNull();
    render("C:/Users/me", undefined);
    expect(byTestId("file-browser-drives")).toBeNull();
    render("C:/Users/me", "windows", { disabled: true });
    expect(byTestId("file-browser-drives")).toBeNull();
  });
});
