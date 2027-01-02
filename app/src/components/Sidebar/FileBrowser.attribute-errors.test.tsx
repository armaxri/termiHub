/**
 * A refused chmod / chown / symlink on an SSH session's file browser (#5320).
 *
 * The backend maps an SFTP refusal to a typed code per cause and a plain
 * message (`app/src-tauri/src/files/sftp.rs::sftp_op_error`, #6592). The file
 * browser words the toast from the operation, the name and the cause, keeps
 * the server's words on the detail line, and a failed operation must never
 * look like a success: no success toast, the dialog stays open, and the
 * listing is not reloaded as if something had changed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { flushAsync } from "@/test/flushAsync";
import { seedLayoutState } from "@/test/layoutState";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import type { FileEntry } from "@/types/connection";

const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastInfo = vi.fn();

vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return {
    ...actual,
    toast: {
      success: (...args: unknown[]) => toastSuccess(...args),
      error: (...args: unknown[]) => toastError(...args),
      info: (...args: unknown[]) => toastInfo(...args),
      loading: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onDragDropEvent: vi.fn(() => Promise.resolve(vi.fn())),
  }),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/events", () => ({
  onVscodeEditComplete: vi.fn(() => Promise.resolve(vi.fn())),
  onLocalDirChanged: vi.fn(() => Promise.resolve(vi.fn())),
  base64ToBytes: vi.fn(() => new Uint8Array()),
}));

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return { ...actual, getHomeDir: vi.fn(() => Promise.resolve("/home/test")) };
});

const mockedInvoke = vi.mocked(invoke);

const SESSION_ID = "ssh-sess-1";

/** The IPC envelope a refused SFTP operation rejects with. */
function sftpRefusal(message: string, code = "permission_denied") {
  return { code, message, details: null };
}

const passwd: FileEntry = {
  name: "passwd",
  path: "/etc/passwd",
  isDirectory: false,
  size: 1800,
  modified: "2026-09-01T00:00:00Z",
  permissions: "rw-r--r--",
  writable: false,
};

let container: HTMLDivElement;
let root: Root;
/** Backend command → its rejection, for the operation under test. */
let refusals: Record<string, unknown>;

setupFileBrowsersRegion();
setupVirtualListSizing();

function seedSshSession() {
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId: SESSION_ID,
    title: "ssh",
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: { host: "example.com", port: 22, username: "testuser" } },
    panelId: "panel-1",
    isActive: true,
  };
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
  useAppStore.setState({
    sidebarView: "files",
    connectionTypes: [
      {
        typeId: "ssh",
        displayName: "SSH",
        icon: "terminal",
        schema: { groups: [] },
        capabilities: { monitoring: false, fileBrowser: true, resize: true, persistent: false },
      },
    ],
  });
}

async function renderBrowser() {
  seedSshSession();
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <FileBrowser />
      </TooltipProvider>
    );
  });
  await flushAsync();
  await flushAsync();
}

const inBody = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

/** Open the row's context menu and pick an action. */
async function contextAction(actionTestId: string) {
  const row = container.querySelector('[data-testid="file-row-passwd"]') as HTMLElement;
  expect(row).not.toBeNull();
  await act(async () => {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  const item = inBody(actionTestId);
  expect(item, `${actionTestId} must be offered on an SSH session`).not.toBeNull();
  await act(async () => {
    item!.click();
  });
  await flushAsync();
}

/** Click a dialog button and let the rejected operation settle. */
async function clickAndSettle(testId: string) {
  await act(async () => {
    inBody(testId)!.click();
  });
  await flushAsync();
  await flushAsync();
}

async function setInputValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const listCalls = () => mockedInvoke.mock.calls.filter(([cmd]) => cmd === "session_list_files");

/**
 * The failure is shown as `title` with the backend's message as its detail
 * line, and nothing reads as success.
 */
function expectShownFailure(command: string, title: string, message: string, dialogTestId: string) {
  expect(mockedInvoke.mock.calls.some(([cmd]) => cmd === command)).toBe(true);
  expect(toastSuccess).not.toHaveBeenCalled();
  expect(toastInfo, "no Undo offer for a change that failed").not.toHaveBeenCalled();
  expect(toastError).toHaveBeenCalledTimes(1);
  const [shownTitle, opts] = toastError.mock.calls[0] as [string, { description?: string }];
  expect(shownTitle).toBe(title);
  expect(opts.description).toBe(message);
  // No stacked backend prefix (#6592).
  expect(`${shownTitle} ${opts.description}`).not.toMatch(/SFTP error|Remote agent error/);
  expect(shownTitle).not.toContain("[object Object]");
  expect(inBody(dialogTestId), "the dialog stays open after a failure").not.toBeNull();
}

describe("FileBrowser — refused attribute operations on an SSH session (#5320)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    toastSuccess.mockClear();
    toastError.mockClear();
    toastInfo.mockClear();
    refusals = {};
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd in refusals) return Promise.reject(refusals[cmd]);
      if (cmd === "session_list_files") return Promise.resolve([passwd]);
      if (cmd === "session_has_exec_capability") return Promise.resolve(true);
      if (cmd === "session_file_capabilities") {
        return Promise.resolve({ permissions: true, owner: true, symlink: true });
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("names the current mode in the Change permissions item, never on the row (#8112)", async () => {
    await renderBrowser();
    const row = container.querySelector('[data-testid="file-row-passwd"]') as HTMLElement;
    // The row shows no mode: it covered the name and the Size column.
    expect(row.closest(".file-list__row")?.textContent).not.toContain("rw-r--r--");
    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    expect(inBody("context-file-permissions-mode")?.textContent).toBe("rw-r--r--");
  });

  it("shows a refused chmod's message and never reports success", async () => {
    const message = "Permission denied: cannot change the permissions of /etc/passwd";
    refusals.session_set_permissions = sftpRefusal(message);
    await renderBrowser();
    await contextAction("context-file-permissions");
    // Apply without a change is a no-op (#6649), so change one bit first.
    await clickAndSettle("perm-owner-execute");
    const listsBefore = listCalls().length;

    await clickAndSettle("permissions-apply");

    expectShownFailure(
      "session_set_permissions",
      "Couldn't change permissions for “passwd”: you don't have permission.",
      message,
      "permissions-dialog"
    );
    expect(listCalls().length, "a failed chmod does not reload the listing").toBe(listsBefore);
  });

  it("shows a refused chown's message and never reports success", async () => {
    const message = "Permission denied: cannot change the owner of /etc/passwd";
    refusals.session_set_owner = sftpRefusal(message);
    await renderBrowser();
    await contextAction("context-file-owner");
    await setInputValue(inBody("owner-uid") as HTMLInputElement, "0");
    const listsBefore = listCalls().length;

    await clickAndSettle("owner-apply");

    expectShownFailure(
      "session_set_owner",
      "Couldn't change the owner of “passwd”: you don't have permission.",
      message,
      "owner-dialog"
    );
    expect(listCalls().length, "a failed chown does not reload the listing").toBe(listsBefore);
  });

  it("shows a refused symlink's message and never reports success", async () => {
    const message = "Permission denied: cannot create the symlink /etc/passwd-link";
    refusals.session_create_symlink = sftpRefusal(message);
    await renderBrowser();
    await contextAction("context-file-symlink");
    await setInputValue(inBody("symlink-name") as HTMLInputElement, "passwd-link");
    const listsBefore = listCalls().length;

    await clickAndSettle("symlink-create");

    expectShownFailure(
      "session_create_symlink",
      "Couldn't create symlink “passwd-link”: you don't have permission.",
      message,
      "symlink-dialog"
    );
    expect(listCalls().length, "a failed symlink does not reload the listing").toBe(listsBefore);
  });

  it("offers Refresh when the file no longer exists (#6592)", async () => {
    const message = "File not found: /etc/passwd";
    refusals.session_set_permissions = sftpRefusal(message, "not_found");
    await renderBrowser();
    await contextAction("context-file-permissions");
    // Apply without a change is a no-op (#6649), so change one bit first.
    await clickAndSettle("perm-owner-execute");

    await clickAndSettle("permissions-apply");

    expectShownFailure(
      "session_set_permissions",
      "Couldn't change permissions for “passwd”: it no longer exists.",
      message,
      "permissions-dialog"
    );
    const opts = toastError.mock.calls[0][1] as { action?: { label: string; onClick: () => void } };
    expect(opts.action?.label).toBe("Refresh");
    const listsBefore = listCalls().length;
    await act(async () => opts.action!.onClick());
    await flushAsync();
    expect(listCalls().length, "Refresh re-lists the folder").toBeGreaterThan(listsBefore);
  });

  it("names a failure without a typed cause and keeps the server's words", async () => {
    const message = "chmod /etc/passwd failed: Failure: Failure";
    refusals.session_set_permissions = sftpRefusal(message, "file_operation_failed");
    await renderBrowser();
    await contextAction("context-file-permissions");
    // Apply without a change is a no-op (#6649), so change one bit first.
    await clickAndSettle("perm-owner-execute");

    await clickAndSettle("permissions-apply");

    expect(toastError).toHaveBeenCalledTimes(1);
    const [title, opts] = toastError.mock.calls[0] as [string, { action?: unknown }];
    expect(title).toBe(`Couldn't change permissions for “passwd”: ${message}`);
    expect(opts.action).toBeUndefined();
    expect(inBody("permissions-dialog")).not.toBeNull();
  });

  it("reports success only when the operation resolves", async () => {
    await renderBrowser();
    await contextAction("context-file-permissions");
    // Apply without a change is a no-op (#6649), so change one bit first.
    await clickAndSettle("perm-owner-execute");

    await clickAndSettle("permissions-apply");

    expect(toastError).not.toHaveBeenCalled();
    // The success is the shared Undo toast (#10181).
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(String(toastInfo.mock.calls[0][0])).toContain("Permissions of “passwd” changed to");
    expect(inBody("permissions-dialog")).toBeNull();
  });
});
