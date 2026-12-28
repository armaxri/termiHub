/**
 * #9610: a transfer pane's row menu offers the sidebar File browser's
 * Change permissions, Change owner, Create symlink…, VS Code and "Open a
 * terminal here" rows, run on the pane's own side through the sidebar's own
 * dialogs, on the sidebar's capability checks.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { DndContext } from "@dnd-kit/core";
import type { FileEntry } from "@/types/connection";

vi.mock("@/components/Sidebar/FileBookmarksMenu", () => ({
  FileBookmarksSubmenu: () => null,
  FileBookmarksManageDialog: () => null,
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendDurableInfo: vi.fn() }));

const probes = vi.hoisted(() => ({
  attributes: { permissions: false, owner: false, symlink: false },
  sftp: false,
}));
vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    sessionFileCapabilities: vi.fn(() => Promise.resolve(probes.attributes)),
    sessionHasExecCapability: vi.fn(() =>
      probes.sftp ? Promise.resolve(true) : Promise.reject(new Error("not sftp"))
    ),
  };
});
vi.mock("@/services/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/events")>();
  return { ...actual, onVscodeEditComplete: vi.fn(() => Promise.resolve(vi.fn())) };
});

import { TooltipProvider } from "@/components/ui";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { flushAsync } from "@/test/flushAsync";
import { offReasonOf } from "@/test/offReason";
import { useAppStore } from "@/store/appStore";
import type { PaneSide } from "@/services/paneTransfer";
import { TransferPane } from "./TransferPane";
import { ATTRIBUTE_ONE_AT_A_TIME, PANE_OMITTED_ROWS } from "./PaneRowMenu";
import type { PaneListing } from "./usePaneListing";
import type { PaneFileOps } from "./paneFileOps";

setupVirtualListSizing({
  listClass: "transfer-pane__list",
  innerClass: "transfer-pane__list-inner",
  height: 600,
});

const file: FileEntry = {
  name: "run.sh",
  path: "/home/run.sh",
  isDirectory: false,
  size: 1,
  modified: "",
  permissions: "rw-r--r--",
  writable: null,
};
const other: FileEntry = { ...file, name: "notes.md", path: "/home/notes.md" };
const folder: FileEntry = { ...file, name: "src", path: "/home/src", isDirectory: true };

type Ops = Required<Omit<PaneFileOps, "trash">>;

function makeOps(): Ops {
  return {
    list: vi.fn(() => Promise.resolve([])),
    mkdir: vi.fn(() => Promise.resolve()),
    rename: vi.fn(() => Promise.resolve()),
    remove: vi.fn(() => Promise.resolve()),
    setPermissions: vi.fn(() => Promise.resolve()),
    setOwner: vi.fn(() => Promise.resolve()),
    createSymlink: vi.fn(() => Promise.resolve()),
    openInVscode: vi.fn(() => Promise.resolve()),
  };
}

function makeListing(ops: Ops, sessionId: string | null): PaneListing {
  return {
    path: "/home",
    entries: [file, other, folder],
    loading: false,
    error: null,
    navigate: vi.fn(() => Promise.resolve()),
    refresh: vi.fn(() => Promise.resolve()),
    retry: vi.fn(() => Promise.resolve()),
    dismissError: vi.fn(),
    up: vi.fn(() => Promise.resolve()),
    backTarget: null,
    forwardTarget: null,
    back: vi.fn(() => Promise.resolve()),
    forward: vi.fn(() => Promise.resolve()),
    ops,
    sessionId,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  probes.attributes = { permissions: false, owner: false, symlink: false };
  probes.sftp = false;
  useAppStore.setState({ vscodeAvailable: false });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function render(side: PaneSide, listing: PaneListing) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <DndContext>
          <TransferPane
            side={side}
            title={side === "local" ? "Local" : "build"}
            listing={listing}
            onSelectionChange={vi.fn()}
            onCopy={vi.fn()}
            otherTitle="Other"
            onOpenFile={vi.fn()}
            copyBlocker={{ kind: "none" }}
            bookmarkScope={null}
          />
        </DndContext>
      </TooltipProvider>
    );
  });
  await flushAsync();
}

/** Open the row menu of `name` from its "…" button. */
async function openMenu(side: PaneSide, name: string) {
  const trigger = q(`transfer-pane-${side}-actions-${name}`)!;
  expect(trigger).not.toBeNull();
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await flushAsync();
}

async function select(id: string) {
  const item = q(id);
  expect(item, id).not.toBeNull();
  await act(async () => item!.click());
  await flushAsync();
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const L = "transfer-pane-local-menu";
const R = "transfer-pane-remote-menu";

describe("transfer pane row menu: the sidebar's attribute and editor rows (#9610)", () => {
  it("leaves out only the rows the transfer copy replaces", () => {
    expect([...PANE_OMITTED_ROWS].sort()).toEqual(["clipboard", "copyTo", "download", "moveTo"]);
  });

  it.each(["local", "remote"] as const)(
    "ends a %s row's menu with the delete rows, as the File browser does (#9714)",
    async (side) => {
      probes.attributes = { permissions: true, owner: true, symlink: true };
      const listing = makeListing(makeOps(), side === "local" ? null : "s1");
      await render(side, listing);
      await openMenu(side, "run.sh");
      const prefix = side === "local" ? L : R;
      const menu = document.querySelector('[role="menu"]')!;
      const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
      const ids = items.map((item) => item.getAttribute("data-testid"));
      // "New folder" acts on the pane's folder, not the row: it lives in the
      // list's empty-space menu and the pane's "…" menu, as in the sidebar.
      expect(ids).not.toContain(`${prefix}-new-folder`);
      const last = ids[ids.length - 1];
      expect([`${prefix}-delete`, `${prefix}-delete-permanently`]).toContain(last);
    }
  );

  it("changes a local file's permissions through the sidebar's dialog, then re-lists", async () => {
    const ops = makeOps();
    const listing = makeListing(ops, null);
    await render("local", listing);
    await openMenu("local", "run.sh");
    expect(q(`${L}-permissions-mode`)?.textContent).toBe("rw-r--r--");
    await select(`${L}-permissions`);

    const octal = q("permissions-octal") as HTMLInputElement;
    expect(octal.value).toBe("644");
    act(() => setInputValue(octal, "755"));
    await act(async () => q("permissions-apply")!.click());
    await flushAsync();

    expect(ops.setPermissions).toHaveBeenCalledWith("/home/run.sh", 0o755);
    expect(listing.refresh).toHaveBeenCalled();
    expect(q("permissions-dialog")).toBeNull();
  });

  it("changes a local file's owner, by name, through the sidebar's dialog", async () => {
    const ops = makeOps();
    await render("local", makeListing(ops, null));
    await openMenu("local", "run.sh");
    await select(`${L}-owner`);

    act(() => setInputValue(q("owner-uid") as HTMLInputElement, "alice"));
    await act(async () => q("owner-apply")!.click());
    await flushAsync();

    expect(ops.setOwner).toHaveBeenCalledWith("/home/run.sh", "alice", null);
  });

  it("creates a symlink to the row in the pane's folder", async () => {
    const ops = makeOps();
    await render("local", makeListing(ops, null));
    await openMenu("local", "run.sh");
    await select(`${L}-symlink`);

    act(() => setInputValue(q("symlink-name") as HTMLInputElement, "run-link"));
    await act(async () => q("symlink-create")!.click());
    await flushAsync();

    expect(ops.createSymlink).toHaveBeenCalledWith("/home/run.sh", "/home/run-link");
  });

  it("says why the attribute rows are off for a selection of more than one item", async () => {
    await render("local", makeListing(makeOps(), null));
    const row = (name: string) => q(`transfer-pane-local-row-${name}`)!;
    await act(async () => row("run.sh").dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await act(async () =>
      row("notes.md").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }))
    );
    await openMenu("local", "run.sh");

    expect(offReasonOf(q(`${L}-permissions`))).toBe(ATTRIBUTE_ONE_AT_A_TIME.permissions);
    expect(offReasonOf(q(`${L}-owner`))).toBe(ATTRIBUTE_ONE_AT_A_TIME.owner);
    expect(offReasonOf(q(`${L}-symlink`))).toBe(ATTRIBUTE_ONE_AT_A_TIME.symlink);
  });

  it("offers a session's attribute rows only as its capability probe says", async () => {
    probes.attributes = { permissions: true, owner: false, symlink: true };
    const ops = makeOps();
    await render("remote", makeListing(ops, "sess-1"));
    await openMenu("remote", "run.sh");

    expect(q(`${R}-permissions`)).not.toBeNull();
    expect(q(`${R}-owner`)).toBeNull();
    expect(q(`${R}-symlink`)).not.toBeNull();
  });

  it("offers no attribute rows on a session whose probe offers none", async () => {
    await render("remote", makeListing(makeOps(), "sess-1"));
    await openMenu("remote", "run.sh");

    expect(q(`${R}-permissions`)).toBeNull();
    expect(q(`${R}-owner`)).toBeNull();
    expect(q(`${R}-symlink`)).toBeNull();
  });

  it("opens a local file and folder in VS Code once it is installed", async () => {
    useAppStore.setState({ vscodeAvailable: true });
    const ops = makeOps();
    await render("local", makeListing(ops, null));
    await openMenu("local", "run.sh");
    await select(`${L}-vscode`);
    expect(ops.openInVscode).toHaveBeenCalledWith("/home/run.sh");

    await openMenu("local", "src");
    await select(`${L}-open-folder-vscode`);
    expect(ops.openInVscode).toHaveBeenCalledWith("/home/src");
  });

  it("offers VS Code for a remote file only on an SFTP-backed session", async () => {
    useAppStore.setState({ vscodeAvailable: true });
    await render("remote", makeListing(makeOps(), "sess-1"));
    await openMenu("remote", "run.sh");
    expect(q(`${R}-vscode`)).toBeNull();
    act(() => root.unmount());

    probes.sftp = true;
    root = createRoot(container);
    const ops = makeOps();
    await render("remote", makeListing(ops, "sess-2"));
    await openMenu("remote", "run.sh");
    await select(`${R}-vscode`);
    expect(ops.openInVscode).toHaveBeenCalledWith("/home/run.sh");
  });

  it("opens a terminal in a local folder", async () => {
    const addLocalShellTab = vi.fn();
    useAppStore.setState({ addLocalShellTab });
    await render("local", makeListing(makeOps(), null));
    await openMenu("local", "src");
    await select(`${L}-open-terminal-here`);

    expect(addLocalShellTab).toHaveBeenCalledWith({ startingDirectory: "/home/src" });
  });

  it("offers no terminal for a session with no shell to start in", async () => {
    await render("remote", makeListing(makeOps(), "sess-1"));
    await openMenu("remote", "src");

    expect(q(`${R}-open`)).not.toBeNull();
    expect(q(`${R}-open-terminal-here`)).toBeNull();
  });
});
