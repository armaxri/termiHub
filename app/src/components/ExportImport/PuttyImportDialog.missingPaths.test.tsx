import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { MobaxtermSession, PuttyImportPreview } from "@/types/connection";
import { PuttyImportDialog } from "./PuttyImportDialog";
import { discoverPuttySessions, locateImportKeyFiles, previewPuttyImport } from "@/services/api";
import { open as openFileDialog } from "@/services/nativeDialog";

vi.mock("@/services/api", () => ({
  discoverPuttySessions: vi.fn(),
  previewPuttyImport: vi.fn(),
  importPuttyHostKeys: vi.fn(),
  locateImportKeyFiles: vi.fn(),
}));

vi.mock("@/components/ui/Toast/toast", async (importOriginal) =>
  (await import("@/test/inlineStatusProbe")).probeInlineStatus(importOriginal)
);

vi.mock("@/services/nativeDialog", () => ({
  open: vi.fn(),
}));

const mockedDiscover = vi.mocked(discoverPuttySessions);
const mockedPreview = vi.mocked(previewPuttyImport);
const mockedPick = vi.mocked(openFileDialog);
const mockedLocate = vi.mocked(locateImportKeyFiles);

let container: HTMLDivElement;
let root: Root;

async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function q(testid: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testid}"]`);
}

async function click(testid: string) {
  await act(async () => {
    (q(testid) as HTMLElement).click();
  });
  await flush();
}

function keyed(i: number, keyPath: string): MobaxtermSession {
  return {
    key: `putty-${i}`,
    name: `host ${i}`,
    folderPath: [],
    sessionType: "SSH",
    target: `me@host${i}.example.com`,
    connectionType: "ssh",
    settings: { host: `host${i}.example.com`, authMethod: "key", keyPath },
    notes: [],
    missingLocal: [{ kind: "keyFile", setting: "/keyPath", path: keyPath }],
  };
}

const SERIAL: MobaxtermSession = {
  key: "putty-9",
  name: "console",
  folderPath: [],
  sessionType: "Serial",
  target: "COM3 @ 115200",
  connectionType: "serial",
  settings: { port: "COM3", baudRate: "115200" },
  notes: [],
  missingLocal: [{ kind: "serialPort", setting: "/port", path: "COM3" }],
};

function preview(sessions: MobaxtermSession[]): PuttyImportPreview {
  return { source: "/home/a/putty.reg", fromRegistry: false, sessions, hostKeys: [] };
}

function renderDialog() {
  const onImport = vi.fn().mockResolvedValue(undefined);
  act(() => {
    root.render(
      <PuttyImportDialog
        open
        onOpenChange={vi.fn()}
        folders={[]}
        existingConnections={[]}
        onImport={onImport}
      />
    );
  });
  return { onImport };
}

describe("PuttyImportDialog: files and ports not on this computer (#7196)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockedDiscover.mockResolvedValue(1);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("notes each missing key file and serial port, and still imports them", async () => {
    mockedPreview.mockResolvedValue(preview([keyed(0, "C:\\Users\\me\\.ssh\\id.ppk"), SERIAL]));
    const { onImport } = renderDialog();
    await flush();

    // The file name in the note, the full path in its tooltip (import-2, #7524).
    expect(q("putty-import-missing-putty-0")?.textContent).toBe(
      "Key file id.ppk isn't on this computer. Copy it here, then set the key path after import."
    );
    expect(q("putty-import-missing-putty-0")?.getAttribute("title")).toBe(
      "C:\\Users\\me\\.ssh\\id.ppk"
    );
    expect(q("putty-import-missing-putty-9")?.textContent).toContain(
      "Serial port COM3 isn't on this computer."
    );
    expect(q("putty-import-missing-keys")?.textContent).toContain(
      "1 session uses key files from a folder that isn't on this computer:"
    );
    // The folder on its own line, cut in its middle, the whole path in its
    // tooltip (#7622).
    const folder = q("putty-import-missing-keys-folder")!;
    expect(folder.textContent).toBe("C:\\Users\\me\\.ssh");
    expect(folder.querySelector(".ui-truncate")).not.toBeNull();
    expect(q("putty-import-submit")?.textContent).toBe("Import 2");

    await click("putty-import-submit");
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(onImport.mock.calls[0][1]).toHaveLength(2);
  });

  it("re-points every key file found in the picked folder in one go", async () => {
    mockedPreview.mockResolvedValue(
      preview([
        keyed(0, "C:\\Users\\me\\.ssh\\deploy.ppk"),
        keyed(1, "C:\\Users\\me\\.ssh\\deploy.ppk"),
        keyed(2, "C:\\Users\\me\\.ssh\\lost.ppk"),
      ])
    );
    mockedPick.mockResolvedValue("/Users/me/keys");
    mockedLocate.mockResolvedValue([
      { original: "C:\\Users\\me\\.ssh\\deploy.ppk", found: "/Users/me/keys/deploy.ppk" },
    ]);
    const { onImport } = renderDialog();
    await flush();
    expect(q("putty-import-missing-keys")?.textContent).toContain("3 sessions use key files");

    await click("putty-import-look-for-keys");
    expect(mockedPick).toHaveBeenCalledWith(expect.objectContaining({ directory: true }));
    expect(mockedLocate).toHaveBeenCalledWith("/Users/me/keys", [
      "C:\\Users\\me\\.ssh\\deploy.ppk",
      "C:\\Users\\me\\.ssh\\lost.ppk",
    ]);
    expect(q("putty-import-missing-putty-0")).toBeNull();
    expect(q("putty-import-missing-putty-1")).toBeNull();
    expect(q("putty-import-missing-putty-2")).not.toBeNull();
    expect(q("putty-import-missing-keys")?.textContent).toContain("1 session uses key files");
    expect(q("putty-import-look-for-keys-status")?.textContent).toContain(
      "Found 1 key file in /Users/me/keys."
    );
    // Selection survives the remap.
    expect(q("putty-import-submit")?.textContent).toBe("Import 3");

    await click("putty-import-submit");
    const connections = onImport.mock.calls[0][1] as Array<{
      config: { config: Record<string, unknown> };
    }>;
    const keyPaths = connections.map((c) => c.config.config.keyPath);
    expect(keyPaths).toEqual([
      "/Users/me/keys/deploy.ppk",
      "/Users/me/keys/deploy.ppk",
      "C:\\Users\\me\\.ssh\\lost.ppk",
    ]);
  });

  it("says so when the folder has none of the key files", async () => {
    mockedPreview.mockResolvedValue(preview([keyed(0, "C:\\k\\id.ppk")]));
    mockedPick.mockResolvedValue("/tmp/empty");
    mockedLocate.mockResolvedValue([]);
    renderDialog();
    await flush();
    await click("putty-import-look-for-keys");
    expect(q("putty-import-look-for-keys-status")?.textContent).toContain(
      "No key files with those names in /tmp/empty."
    );
    expect(q("putty-import-missing-putty-0")).not.toBeNull();
  });

  it("does nothing when the folder picker is cancelled", async () => {
    mockedPreview.mockResolvedValue(preview([keyed(0, "C:\\k\\id.ppk")]));
    mockedPick.mockResolvedValue(null);
    renderDialog();
    await flush();
    await click("putty-import-look-for-keys");
    expect(mockedLocate).not.toHaveBeenCalled();
  });

  it("offers no fix when every key file is here", async () => {
    mockedPreview.mockResolvedValue(
      preview([{ ...keyed(0, "/Users/me/.ssh/id"), missingLocal: [] }])
    );
    renderDialog();
    await flush();
    expect(q("putty-import-missing-keys")).toBeNull();
    expect(q("putty-import-missing-putty-0")).toBeNull();
  });
});
