import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { flushAsync } from "@/test/flushAsync";
import type { RemoteDesktopFilesStatus } from "@/hooks/useRemoteDesktopFiles";
import type { TransferEntry } from "@/types/generated/TransferEntry";
import { MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import { offReasonOf } from "@/test/offReason";
import { RemoteDesktopFiles } from "./RemoteDesktopFiles";

const hoisted = vi.hoisted(() => ({
  queue: {} as Record<string, unknown>,
  list: vi.fn(),
}));

vi.mock("@/store/useProjectedTransfers", () => ({
  useProjectedTransfers: () => ({ queue: hoisted.queue, minimized: false }),
}));

vi.mock("./browseRemoteFiles", () => ({ listRemoteFolders: hoisted.list }));

/** A side-channel listing of `path` with the given sub-folders. */
function listing(path: string, names: string[]) {
  return {
    path,
    folders: names.map((name) => ({
      name,
      path: `${path}/${name}`,
      isDirectory: true,
      size: 0,
      modified: "",
      permissions: null,
      writable: null,
    })),
  };
}

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

const READY: RemoteDesktopFilesStatus = {
  status: "ready",
  channel: { kind: "ssh", host: "tiger-box", user: "arne", sameHost: true },
  agentId: null,
  defaultDir: "/home/arne/Desktop",
};

function entry(id: string, sessionId: string): TransferEntry {
  return {
    id,
    sessionId,
    direction: "upload",
    name: `${id}.bin`,
    path: `/home/arne/Desktop/${id}.bin`,
    state: "active",
    transferred: 10,
    totalBytes: 100,
    percent: 10,
    speedBytesPerSec: null,
    etaSeconds: null,
    updatedAt: 0,
  };
}

function render(files: RemoteDesktopFilesStatus, destDir: string | null = null) {
  const props = {
    onUpload: vi.fn(() => Promise.resolve()),
    onBrowse: vi.fn(),
    onRetry: vi.fn(),
    onClose: vi.fn(),
  };
  act(() => {
    root.render(
      withTooltip(
        <RemoteDesktopFiles sessionId="rd-1" files={files} destDir={destDir} {...props} />
      )
    );
  });
  return props;
}

describe("RemoteDesktopFiles popover (#4192, #4193)", () => {
  beforeEach(() => {
    hoisted.queue = {};
    useAppStore.setState(useAppStore.getInitialState());
    hoisted.list.mockReset();
    hoisted.list.mockImplementation((_sessionId: string, dir: string) =>
      Promise.resolve(listing(dir.replace(/^~/, "/home/arne"), ["inbox", "photos"]))
    );
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the route line as the trust statement", () => {
    render(READY);
    const route = query("remote-desktop-files-route")?.textContent ?? "";
    expect(route).toContain("/home/arne/Desktop on tiger-box");
    expect(route).toContain("SFTP via jump host (arne@tiger-box, host key verified)");
  });

  it("states that name clashes keep both files (#8479)", () => {
    render(READY);
    // Remote desktop uploads never ask about clashes, unlike the file browser.
    expect(query("remote-desktop-files-clash-note")?.textContent).toBe(
      "Name clashes keep both files."
    );
  });

  it("uploads picked files into the current folder", async () => {
    const props = render(READY, "/home/arne/in");
    expect(query("remote-desktop-files-route")?.textContent).toContain(
      "/home/arne/in on tiger-box"
    );
    await act(async () => query("remote-desktop-files-upload")?.click());
    expect(props.onUpload).toHaveBeenCalledWith();
  });

  it("uploads into a typed folder via Upload to folder…, listing it first (#8479)", async () => {
    const props = render(READY);
    act(() => query("remote-desktop-files-upload-folder")?.click());
    await flushAsync();
    const input = query("remote-desktop-upload-folder-input") as HTMLInputElement;
    expect(input.value).toBe("/home/arne/Desktop");
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "~/inbox");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => query("remote-desktop-upload-folder-submit")?.click());
    await flushAsync();
    // The typed folder is checked (and `~` resolved) before files are picked.
    expect(hoisted.list).toHaveBeenLastCalledWith("rd-1", "~/inbox");
    expect(props.onUpload).toHaveBeenCalledWith("/home/arne/inbox");
    expect(query("remote-desktop-upload-folder-dialog")).toBeNull();
  });

  it("picks the folder by browsing the side-channel host (#4204)", async () => {
    const props = render(READY);
    act(() => query("remote-desktop-files-upload-folder")?.click());
    await flushAsync();
    expect(hoisted.list).toHaveBeenCalledWith("rd-1", "/home/arne/Desktop");
    const entries = () =>
      [...document.querySelectorAll('[data-testid="remote-desktop-folder-picker-entry"]')].map(
        (e) => e.textContent
      );
    expect(entries()).toEqual(["inbox", "photos"]);

    // Into a sub-folder, then up again, then into the other one.
    act(() =>
      (
        document.querySelector(
          '[data-testid="remote-desktop-folder-picker-entry"]'
        ) as HTMLButtonElement
      ).click()
    );
    await flushAsync();
    expect(hoisted.list).toHaveBeenLastCalledWith("rd-1", "/home/arne/Desktop/inbox");
    expect((query("remote-desktop-upload-folder-input") as HTMLInputElement).value).toBe(
      "/home/arne/Desktop/inbox"
    );
    act(() => query("remote-desktop-folder-picker-up")?.click());
    await flushAsync();
    expect(hoisted.list).toHaveBeenLastCalledWith("rd-1", "/home/arne/Desktop");

    act(() => query("remote-desktop-upload-folder-submit")?.click());
    await flushAsync();
    expect(props.onUpload).toHaveBeenCalledWith("/home/arne/Desktop");
  });

  it("opens a typed folder on Enter and shows a listing error", async () => {
    render(READY);
    act(() => query("remote-desktop-files-upload-folder")?.click());
    await flushAsync();
    hoisted.list.mockRejectedValueOnce("the folder /nope does not exist");
    const input = query("remote-desktop-upload-folder-input") as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "/nope");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();
    expect(hoisted.list).toHaveBeenLastCalledWith("rd-1", "/nope");
    expect(query("remote-desktop-folder-picker")?.textContent).toContain("does not exist");
    // The file browser's failure block: the toned octagon, a plain sentence
    // and Retry (#8243, #8479).
    const status = query("remote-desktop-folder-picker")?.querySelector('[role="alert"]');
    expect(status?.classList.contains("file-browser__error")).toBe(true);
    expect(status?.querySelector("svg")?.classList.contains(MEANING_TONE_CLASS.failure)).toBe(true);
    // It names the folder it tried (#8804).
    expect(status?.textContent).toContain("Couldn't open “nope”");
    expect(query("remote-desktop-folder-picker-error-retry")).not.toBeNull();
  });

  it("opens Browse remote files on a ready route (#4193)", () => {
    const props = render(READY);
    const browse = query("remote-desktop-files-browse") as HTMLButtonElement;
    expect(browse.disabled).toBe(false);
    expect(browse.hasAttribute("aria-disabled")).toBe(false);
    act(() => browse.click());
    expect(props.onBrowse).toHaveBeenCalledOnce();
  });

  it("names the browse row for where it leads (#9292)", () => {
    render(READY);
    const browse = query("remote-desktop-files-browse");
    expect(browse?.querySelector(".rd-popover-action__label")?.textContent).toBe(
      "Browse remote files…"
    );
    expect(browse?.querySelector(".rd-popover-action__hint")?.textContent).toBe(
      "in the File browser"
    );
  });

  const ACTION_IDS = [
    "remote-desktop-files-upload",
    "remote-desktop-files-upload-folder",
    "remote-desktop-files-browse",
  ];

  it("draws its ready actions as the Clipboard popover's, never as ghosts (#9769)", () => {
    render(READY);
    for (const id of ACTION_IDS) {
      const button = query(id);
      // A ghost reads greyed out until hover; a ready action must not look off.
      expect(button?.classList.contains("rd-popover-action"), id).toBe(true);
      expect(button?.classList.contains("ui-btn--secondary"), id).toBe(true);
      expect(button?.classList.contains("ui-btn--ghost"), id).toBe(false);
      expect(button?.hasAttribute("aria-disabled"), id).toBe(false);
    }
  });

  it("gives each action a glyph that means its deed (#9769)", () => {
    render(READY);
    const glyph = (id: string) =>
      query(id)?.querySelector(".ui-btn__icon svg")?.getAttribute("class");
    expect(glyph("remote-desktop-files-upload")).toContain("lucide-upload");
    // Into a folder: not the toolbar Files button's open folder.
    expect(glyph("remote-desktop-files-upload-folder")).toContain("lucide-folder-input");
    expect(glyph("remote-desktop-files-upload-folder")).not.toContain("lucide-folder-open");
    // The File browser's own glyph (its activity-bar entry), never a download.
    expect(glyph("remote-desktop-files-browse")).toContain("lucide-folder-open");
    expect(glyph("remote-desktop-files-browse")).not.toContain("lucide-download");
  });

  it("keeps off-with-reason actions distinct from ready ones (#9769)", () => {
    render({ status: "unavailable", reason: "noRoute" });
    for (const id of ACTION_IDS) {
      expect(query(id)?.getAttribute("aria-disabled"), id).toBe("true");
    }
  });

  /** The three actions are off with the reason tied to each (#9023, #9292). */
  function expectActionsOff(reason: string) {
    for (const id of [
      "remote-desktop-files-upload",
      "remote-desktop-files-upload-folder",
      "remote-desktop-files-browse",
    ]) {
      const button = query(id) as HTMLButtonElement;
      // Off with a reason: still in the tab order, not natively disabled.
      expect(button.disabled, id).toBe(false);
      expect(offReasonOf(button), id).toContain(reason);
    }
  }

  it("offers no browsing without a ready route, and says why", () => {
    const props = render({ status: "unavailable", reason: "disabled" });
    expectActionsOff("Turn on File transfer in the connection settings");
    act(() => query("remote-desktop-files-browse")?.click());
    expect(props.onBrowse).not.toHaveBeenCalled();
  });

  it("turns the upload actions off without a route and says why", () => {
    const props = render({ status: "unavailable", reason: "noRoute" });
    expectActionsOff("Add a jump host");
    act(() => query("remote-desktop-files-upload")?.click());
    expect(props.onUpload).not.toHaveBeenCalled();
    expect(query("remote-desktop-files-route")?.textContent).toContain("Add a jump host");
  });

  it("says the route is being checked while it resolves (#9292)", () => {
    render({ status: "resolving" });
    expectActionsOff("Checking the file route…");
  });

  it("shows a degraded route's message with a retry", () => {
    const message =
      "File transfer to tiger-box is unavailable: SFTP is not enabled on the SSH server";
    const props = render({
      status: "degraded",
      channel: { kind: "ssh", host: "tiger-box", user: "arne", sameHost: true },
      agentId: null,
      message,
    });
    expect(query("remote-desktop-files-route")?.textContent).toContain("SFTP is not enabled");
    expectActionsOff(message);
    act(() => query("remote-desktop-files-retry")?.click());
    expect(props.onRetry).toHaveBeenCalledOnce();
  });

  it("lists only this session's transfers", () => {
    hoisted.queue = { a: entry("a", "rd-1"), b: entry("b", "ssh-9") };
    render(READY);
    const list = query("remote-desktop-files-transfers");
    expect(list?.textContent).toContain("a.bin");
    expect(list?.textContent).not.toContain("b.bin");
  });

  describe("the shared transfer list (#9287)", () => {
    const group = { id: "g1", name: "photos", destination: "/home/arne/Desktop/photos" };
    const rowNames = () =>
      Array.from(
        query("remote-desktop-files-transfers")?.querySelectorAll(
          ':scope > [role="treeitem"] [data-testid="transfer-row-name"]'
        ) ?? []
      ).map((el) => el.textContent);

    it("shows a dropped folder as one folder row with its files beneath it", () => {
      hoisted.queue = {
        a: { ...entry("a", "rd-1"), group },
        b: { ...entry("b", "rd-1"), group },
        c: { ...entry("c", "rd-1"), group },
      };
      render(READY);
      expect(document.querySelectorAll('[data-testid="transfer-folder"]')).toHaveLength(1);
      expect(rowNames()).toEqual(["photos"]);
      expect(query("remote-desktop-files-transfers")?.textContent).toContain("0 of 3 files");
      act(() => query("transfer-folder-toggle")?.click());
      expect(
        query("transfer-folder-files")?.querySelectorAll('[data-testid="transfer-row"]')
      ).toHaveLength(3);
    });

    it("lists a failed row first", () => {
      hoisted.queue = {
        done: { ...entry("done", "rd-1"), state: "completed", percent: 100 },
        live: entry("live", "rd-1"),
        bad: { ...entry("bad", "rd-1"), state: "failed", error: "Permission denied" },
      };
      render(READY);
      expect(rowNames()).toEqual(["bad.bin", "live.bin", "done.bin"]);
    });

    it("clears only this session's finished rows", () => {
      const removeTransfer = vi.fn();
      const clearFinished = vi.fn();
      useAppStore.setState({ removeTransfer, clearFinished });
      hoisted.queue = {
        done: { ...entry("done", "rd-1"), state: "completed", percent: 100 },
        live: entry("live", "rd-1"),
        other: { ...entry("other", "ssh-9"), state: "completed", percent: 100 },
      };
      render(READY);
      const clear = query("remote-desktop-files-clear-finished") as HTMLButtonElement;
      expect(clear.getAttribute("aria-disabled")).toBeNull();
      act(() => clear.click());
      expect(removeTransfer.mock.calls).toEqual([["done"]]);
      expect(clearFinished).not.toHaveBeenCalled();
    });

    it("disables Clear finished while nothing has finished", () => {
      hoisted.queue = { live: entry("live", "rd-1") };
      render(READY);
      // Off with a reason, still focusable (#9404).
      const clear = query("remote-desktop-files-clear-finished") as HTMLButtonElement;
      expect(clear.getAttribute("aria-disabled")).toBe("true");
      expect(clear.disabled).toBe(false);
    });
  });

  it("closes from its close button and on Escape", () => {
    const props = render(READY);
    act(() => query("remote-desktop-files-close")?.click());
    act(() => {
      query("remote-desktop-files")?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });
});
