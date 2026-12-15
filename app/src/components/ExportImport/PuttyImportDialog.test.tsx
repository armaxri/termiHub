import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type {
  ConnectionFolder,
  MobaxtermHostKey,
  MobaxtermSession,
  PuttyImportPreview,
  SavedConnection,
} from "@/types/connection";
import { PuttyImportDialog } from "./PuttyImportDialog";
import { discoverPuttySessions, importPuttyHostKeys, previewPuttyImport } from "@/services/api";
import { open as openFileDialog } from "@/services/nativeDialog";
import { toast } from "@/components/ui";
import { inlineStatusLive, recordToastCalls } from "@/test/inlineStatusProbe";

vi.mock("@/services/api", () => ({
  discoverPuttySessions: vi.fn(),
  previewPuttyImport: vi.fn(),
  importPuttyHostKeys: vi.fn(),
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
const mockedImportKeys = vi.mocked(importPuttyHostKeys);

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

const SSH: MobaxtermSession = {
  key: "putty-0",
  name: "web via socks",
  folderPath: [],
  sessionType: "SSH",
  target: "deploy@203.0.113.5",
  connectionType: "ssh",
  settings: { host: "203.0.113.5", port: 22, username: "deploy", authMethod: "password" },
  notes: ["Port forwardings were not imported; set them up as SSH tunnels in termiHub."],
};

const RAW: MobaxtermSession = {
  key: "putty-1",
  name: "legacy raw",
  folderPath: [],
  sessionType: "Raw",
  target: "198.51.100.7",
  skipReason: "termiHub has no Raw connection type.",
  notes: [],
};

const NEW_KEY: MobaxtermHostKey = {
  id: "ssh-ed25519@22:203.0.113.5",
  host: "203.0.113.5",
  port: 22,
  keyType: "ssh-ed25519",
  fingerprint: "SHA256:D0k/zRUCvz3ysFQzAG0q7hQl2n/TE2fiVuLyLO5vJFw",
  knownHostsLine: "203.0.113.5 ssh-ed25519 AAAA",
  status: "new",
};

const REGISTRY = "HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY";

function preview(
  sessions: MobaxtermSession[],
  hostKeys: MobaxtermHostKey[] = [],
  source = REGISTRY,
  fromRegistry = true
): PuttyImportPreview {
  return { source, fromRegistry, sessions, hostKeys };
}

const FOLDERS: ConnectionFolder[] = [];
const EXISTING: SavedConnection[] = [];

function renderDialog(open = true, existing: SavedConnection[] = EXISTING) {
  const onImport = vi.fn().mockResolvedValue(undefined);
  const onOpenChange = vi.fn();
  act(() => {
    root.render(
      <PuttyImportDialog
        open={open}
        onOpenChange={onOpenChange}
        folders={FOLDERS}
        existingConnections={existing}
        onImport={onImport}
      />
    );
  });
  return { onImport, onOpenChange };
}

describe("PuttyImportDialog (#6583)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("does nothing while closed", () => {
    renderDialog(false);
    expect(mockedDiscover).not.toHaveBeenCalled();
  });

  it("previews this computer's sessions when PuTTY has saved some", async () => {
    mockedDiscover.mockResolvedValue(2);
    mockedPreview.mockResolvedValue(preview([SSH, RAW]));
    renderDialog();
    await flush();

    expect(mockedPreview).toHaveBeenCalledWith(null);
    expect(q("putty-import-source")?.textContent).toContain(
      "Reading saved sessions from this computer"
    );
    expect(q("putty-import-row-putty-0")?.textContent).toContain("SSH · deploy@203.0.113.5");
    expect(q("putty-import-row-putty-0")?.textContent).toContain("Port forwardings");
    expect(q("putty-import-skip-putty-1")?.textContent).toContain("no Raw connection type");
    expect(q("putty-import-check-putty-1")).toBeNull();
    expect(q("putty-import-submit")?.textContent).toBe("Import 1");
  });

  it("offers a .reg file when nothing is found, and previews the picked file", async () => {
    mockedDiscover.mockResolvedValue(0);
    mockedPick.mockResolvedValue("/home/a/putty.reg");
    mockedPreview.mockResolvedValue(preview([SSH], [], "/home/a/putty.reg", false));
    renderDialog();
    await flush();

    expect(q("putty-import-source")?.textContent).toContain("No saved PuTTY sessions");
    expect((q("putty-import-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(mockedPreview).not.toHaveBeenCalled();

    await click("putty-import-choose-file");
    expect(mockedPick).toHaveBeenCalledWith(
      expect.objectContaining({ filters: [expect.objectContaining({ extensions: ["reg"] })] })
    );
    expect(mockedPreview).toHaveBeenCalledWith("/home/a/putty.reg");
    expect(q("putty-import-source")?.textContent).toContain("/home/a/putty.reg");
    expect(q("putty-import-row-putty-0")).not.toBeNull();
  });

  it("treats a discovery failure like nothing found", async () => {
    mockedDiscover.mockRejectedValue("boom");
    renderDialog();
    await flush();
    expect(q("putty-import-source")?.textContent).toContain("No saved PuTTY sessions");
  });

  it("shows a read error with the backend message", async () => {
    mockedDiscover.mockResolvedValue(0);
    mockedPick.mockResolvedValue("/tmp/x.reg");
    mockedPreview.mockRejectedValue("This file is not a registry export (.reg).");
    renderDialog();
    await flush();
    await click("putty-import-choose-file");
    expect(q("putty-import-error")?.textContent).toContain("not a registry export");
  });

  it("imports the selected sessions into the chosen folder and closes", async () => {
    mockedDiscover.mockResolvedValue(1);
    mockedPreview.mockResolvedValue(preview([SSH, RAW]));
    const { onImport, onOpenChange } = renderDialog();
    await flush();
    await click("putty-import-submit");

    expect(onImport).toHaveBeenCalledTimes(1);
    const [folders, connections] = onImport.mock.calls[0] as [
      ConnectionFolder[],
      SavedConnection[],
    ];
    expect(folders).toEqual([]);
    expect(connections).toHaveLength(1);
    expect(connections[0].name).toBe("web via socks");
    expect(connections[0].folderId).toBeNull();
    expect(connections[0].config).toEqual({ type: "ssh", config: SSH.settings });
    expect(mockedImportKeys).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("trusts host keys only after the opt-in, from the previewed source", async () => {
    mockedDiscover.mockResolvedValue(0);
    mockedPick.mockResolvedValue("/home/a/putty.reg");
    mockedPreview.mockResolvedValue(preview([], [NEW_KEY], "/home/a/putty.reg", false));
    mockedImportKeys.mockResolvedValue({ imported: 1, alreadyTrusted: 0, skipped: [] });
    renderDialog();
    await flush();
    await click("putty-import-choose-file");

    expect(q("putty-import-hostkey-ssh-ed25519@22:203.0.113.5")).not.toBeNull();
    expect((q("putty-import-submit") as HTMLButtonElement).disabled).toBe(true);

    await click("putty-import-hostkeys-optin");
    expect(q("putty-import-submit")?.textContent).toBe("Import host keys");
    await click("putty-import-submit");
    expect(mockedImportKeys).toHaveBeenCalledWith("/home/a/putty.reg", [
      { id: NEW_KEY.id, fingerprint: NEW_KEY.fingerprint },
    ]);
  });

  it("shows the trusted host keys message as a toast after the dialog closed (#6718)", async () => {
    mockedDiscover.mockResolvedValue(1);
    mockedPreview.mockResolvedValue(preview([SSH], [NEW_KEY]));
    mockedImportKeys.mockResolvedValue({ imported: 1, alreadyTrusted: 0, skipped: [] });
    const calls = recordToastCalls(vi.spyOn(toast, "success"));
    // A parent that really closes the dialog.
    const onImport = vi.fn().mockResolvedValue(undefined);
    const render = (open: boolean) =>
      root.render(
        <PuttyImportDialog
          open={open}
          onOpenChange={render}
          folders={FOLDERS}
          existingConnections={EXISTING}
          onImport={onImport}
        />
      );
    act(() => render(true));
    await flush();
    await click("putty-import-hostkeys-optin");
    await click("putty-import-submit");

    expect(q("putty-import-submit")).toBeNull();
    expect(calls).toEqual([{ message: "Trusted 1 SSH host key from PuTTY.", inline: false }]);
  });

  /** Import with the host keys opted in through a parent that really closes the dialog. */
  async function importHostKeysAndClose() {
    mockedDiscover.mockResolvedValue(1);
    mockedPreview.mockResolvedValue(preview([SSH], [NEW_KEY]));
    const onImport = vi.fn().mockResolvedValue(undefined);
    const render = (open: boolean) =>
      root.render(
        <PuttyImportDialog
          open={open}
          onOpenChange={render}
          folders={FOLDERS}
          existingConnections={EXISTING}
          onImport={onImport}
        />
      );
    act(() => render(true));
    await flush();
    await click("putty-import-hostkeys-optin");
    await click("putty-import-submit");
  }

  /** Each `toast.failure` title, with whether the dialog was still open when it was raised. */
  function recordFailures(): { title: string; dialogOpen: boolean }[] {
    const seen: { title: string; dialogOpen: boolean }[] = [];
    vi.spyOn(toast, "failure").mockImplementation((f) => {
      seen.push({ title: f.title, dialogOpen: inlineStatusLive() });
      return "id";
    });
    return seen;
  }

  it("reports skipped host keys as one failure with the right plural, after the close (#7197)", async () => {
    mockedImportKeys.mockResolvedValue({
      imported: 0,
      alreadyTrusted: 0,
      skipped: ["ssh-ed25519@22:203.0.113.5: fingerprint changed"],
    });
    const failures = recordFailures();
    await importHostKeysAndClose();
    expect(failures).toEqual([{ title: "Couldn't import 1 host key", dialogOpen: false }]);
  });

  it("reports a failed host-key import once the dialog closed (#7197)", async () => {
    mockedImportKeys.mockRejectedValue(new Error("registry locked"));
    const failures = recordFailures();
    await importHostKeysAndClose();
    expect(failures).toEqual([{ title: "Couldn't import the PuTTY host keys", dialogOpen: false }]);
  });

  it("re-reads the registry, not a file, for registry host keys", async () => {
    mockedDiscover.mockResolvedValue(1);
    mockedPreview.mockResolvedValue(preview([SSH], [NEW_KEY]));
    mockedImportKeys.mockResolvedValue({ imported: 1, alreadyTrusted: 0, skipped: [] });
    renderDialog();
    await flush();
    await click("putty-import-hostkeys-optin");
    await click("putty-import-submit");
    expect(mockedImportKeys).toHaveBeenCalledWith(null, [
      { id: NEW_KEY.id, fingerprint: NEW_KEY.fingerprint },
    ]);
  });

  it("says when the source holds no sessions", async () => {
    mockedDiscover.mockResolvedValue(0);
    mockedPick.mockResolvedValue("/home/a/empty.reg");
    mockedPreview.mockResolvedValue(preview([], [], "/home/a/empty.reg", false));
    renderDialog();
    await flush();
    await click("putty-import-choose-file");
    expect(q("putty-import-empty")).not.toBeNull();
  });
});

describe("PuttyImportDialog — sessions already in termiHub (#6812)", () => {
  const IMPORTED: SavedConnection = {
    id: "web via socks",
    name: "web via socks",
    folderId: null,
    config: { type: "ssh", config: { host: "203.0.113.5", port: 22, username: "deploy" } },
  };
  const FRESH: MobaxtermSession = {
    ...SSH,
    key: "putty-2",
    name: "db",
    target: "db.example.com",
    settings: { host: "db.example.com", port: 22, username: "deploy", authMethod: "password" },
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockedDiscover.mockResolvedValue(2);
    mockedPreview.mockResolvedValue(preview([SSH, FRESH]));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function checked(key: string): string | null {
    return q(`putty-import-check-${key}`)?.getAttribute("data-state") ?? null;
  }

  it("marks a session already in the folder and leaves it unticked", async () => {
    renderDialog(true, [IMPORTED]);
    await flush();
    expect(q("putty-import-present-putty-0")?.textContent).toBe("Already in this folder, skipped");
    expect(q("putty-import-present-putty-2")).toBeNull();
    expect(checked("putty-0")).toBe("unchecked");
    expect(checked("putty-2")).toBe("checked");
    expect(q("putty-import-present")?.textContent).toContain(
      "1 session already in this folder is skipped."
    );
    expect(q("putty-import-submit")?.textContent).toBe("Import 1");
  });

  it("imports only the new sessions by default", async () => {
    const { onImport } = renderDialog(true, [IMPORTED]);
    await flush();
    await click("putty-import-submit");
    const [, connections] = onImport.mock.calls[0] as [unknown, SavedConnection[]];
    expect(connections.map((c) => c.name)).toEqual(["db"]);
  });

  it("imports them again as copies when asked", async () => {
    const { onImport } = renderDialog(true, [IMPORTED]);
    await flush();
    await click("putty-import-copy-all");
    expect(checked("putty-0")).toBe("checked");
    expect(q("putty-import-present-putty-0")?.textContent).toBe(
      "Already in this folder, imported again as a copy"
    );
    expect(q("putty-import-copy-all")?.textContent).toBe("Skip them");
    await click("putty-import-submit");
    const [, connections] = onImport.mock.calls[0] as [unknown, SavedConnection[]];
    expect(connections.map((c) => c.name)).toEqual(["web via socks (2)", "db"]);
  });

  it("copies a single session when its row is ticked", async () => {
    renderDialog(true, [IMPORTED]);
    await flush();
    await click("putty-import-check-putty-0");
    expect(checked("putty-0")).toBe("checked");
    expect(q("putty-import-present")?.textContent).toContain(
      "1 of 1 session already in this folder will be imported again as copies."
    );
  });
});
