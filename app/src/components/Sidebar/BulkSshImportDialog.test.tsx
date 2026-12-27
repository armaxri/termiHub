import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type {
  ConnectionFolder,
  SavedConnection,
  SshConfigImportConnection,
} from "@/types/connection";
import { BulkSshImportDialog } from "./BulkSshImportDialog";
import { importSshConfigConnections } from "@/services/api";
import { checkA11y } from "@/test/axe";

vi.mock("@/services/api", () => ({
  importSshConfigConnections: vi.fn(),
}));

const mockedImport = vi.mocked(importSshConfigConnections);

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function click(testid: string) {
  act(() => {
    (document.querySelector(`[data-testid="${testid}"]`) as HTMLElement).click();
  });
}

function checkbox(testid: string): HTMLButtonElement {
  return document.querySelector(`[data-testid="${testid}"]`) as HTMLButtonElement;
}

function text(testid: string): string {
  return document.querySelector(`[data-testid="${testid}"]`)?.textContent?.trim() ?? "";
}

const CONNECTIONS: SshConfigImportConnection[] = [
  {
    name: "web",
    host: "web.internal",
    port: 2022,
    username: "alice",
    authMethod: "agent",
    proxyJump: [],
  },
  {
    name: "db",
    host: "db.internal",
    port: 22,
    username: "alice",
    authMethod: "key",
    keyPath: "/home/me/.ssh/id_db",
    proxyJump: [{ host: "bastion.example.com", port: 2222, username: "bob", authMethod: "key" }],
  },
];

const FOLDERS: ConnectionFolder[] = [{ id: "f1", name: "Prod", parentId: null, isExpanded: false }];

describe("BulkSshImportDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockedImport.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("does not query the config while closed", () => {
    mockedImport.mockResolvedValue([]);
    render(
      <BulkSshImportDialog
        open={false}
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={[]}
        onImport={() => {}}
      />
    );
    expect(document.querySelector('[data-testid="bulk-ssh-import-dialog"]')).toBeNull();
    expect(mockedImport).not.toHaveBeenCalled();
  });

  it("titles the dialog like the other importers (import-3, #7524)", async () => {
    mockedImport.mockResolvedValue(CONNECTIONS);
    render(
      <BulkSshImportDialog
        open
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={[]}
        onImport={() => {}}
      />
    );
    await flush();
    const dialog = document.querySelector('[data-testid="bulk-ssh-import-dialog"]');
    expect(dialog?.textContent).toContain("Import from ~/.ssh/config");
    expect(dialog?.textContent).not.toContain("Bulk import");
  });

  it("lists every host once opened", async () => {
    mockedImport.mockResolvedValue(CONNECTIONS);
    render(
      <BulkSshImportDialog
        open
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={[]}
        onImport={() => {}}
      />
    );
    await flush();
    expect(document.querySelector('[data-testid="bulk-ssh-import-list"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="bulk-ssh-import-host-web"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="bulk-ssh-import-host-db"]')).toBeTruthy();
  });

  it("starts with every host selected and says why Import is disabled once none is (#6698)", async () => {
    mockedImport.mockResolvedValue(CONNECTIONS);
    render(
      <BulkSshImportDialog
        open
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={[]}
        onImport={() => {}}
      />
    );
    await flush();
    const importBtn = document.querySelector(
      '[data-testid="bulk-ssh-import"]'
    ) as HTMLButtonElement;
    expect(importBtn.disabled).toBe(false);
    expect(importBtn.textContent).toBe("Import 2");
    expect(text("bulk-ssh-import-summary")).toBe("Adds 2 hosts.");

    click("bulk-ssh-import-select-all");
    expect(importBtn.disabled).toBe(true);
    expect(text("bulk-ssh-import-summary")).toBe("Select the hosts to import.");
    click("bulk-ssh-import-check-web");
    expect(importBtn.disabled).toBe(false);
  });

  it("imports every host and closes", async () => {
    mockedImport.mockResolvedValue(CONNECTIONS);
    const onImport = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <BulkSshImportDialog
        open
        onOpenChange={onOpenChange}
        folders={FOLDERS}
        existingConnections={[]}
        onImport={onImport}
      />
    );
    await flush();

    click("bulk-ssh-import");

    expect(onImport).toHaveBeenCalledTimes(1);
    const built = onImport.mock.calls[0][0] as SavedConnection[];
    expect(built).toHaveLength(2);
    expect(built.map((c) => c.name).sort()).toEqual(["db", "web"]);
    expect(built.every((c) => c.config.type === "ssh")).toBe(true);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("imports the selected subset; a host in another folder is not present", async () => {
    mockedImport.mockResolvedValue(CONNECTIONS);
    const onImport = vi.fn();
    const existing: SavedConnection[] = [
      { id: "e1", name: "web", config: { type: "ssh", config: {} }, folderId: "f1" },
    ];
    render(
      <BulkSshImportDialog
        open
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={existing}
        onImport={onImport}
      />
    );
    await flush();

    click("bulk-ssh-import-check-db");
    click("bulk-ssh-import");

    // Folder defaults to root; the existing "web" lives in folder f1, so a root
    // import of "web" is not a duplicate and keeps its name.
    const built = onImport.mock.calls[0][0] as SavedConnection[];
    expect(built).toHaveLength(1);
    expect(built[0].name).toBe("web");
    expect(built[0].folderId).toBeNull();
  });

  it("skips hosts already in the folder on a second import (#6698)", async () => {
    mockedImport.mockResolvedValue(CONNECTIONS);
    const onImport = vi.fn();
    const existing: SavedConnection[] = [
      { id: "e1", name: "web", config: { type: "ssh", config: {} }, folderId: null },
    ];
    render(
      <BulkSshImportDialog
        open
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={existing}
        onImport={onImport}
      />
    );
    await flush();

    expect(text("bulk-ssh-import-present-web")).toContain("Already in this folder");
    expect(document.querySelector('[data-testid="bulk-ssh-import-present-db"]')).toBeNull();
    expect(text("bulk-ssh-import")).toBe("Import 1");
    expect(text("bulk-ssh-import-summary")).toBe(
      "Adds 1 host; skips 1 host already in this folder."
    );
    // The present host is unticked and cannot be ticked; the count covers
    // only the new one (#8111).
    const webBox = checkbox("bulk-ssh-import-check-web");
    expect(webBox.getAttribute("data-state")).toBe("unchecked");
    expect(webBox.disabled).toBe(true);
    expect(text("bulk-ssh-import-count")).toBe("1 of 1 host selected");
    click("bulk-ssh-import");
    const built = onImport.mock.calls[0][0] as SavedConnection[];
    expect(built.map((c) => c.name)).toEqual(["db"]);
  });

  it("disables Import when every selected host is already there (#6698)", async () => {
    mockedImport.mockResolvedValue(CONNECTIONS);
    const existing: SavedConnection[] = CONNECTIONS.map((c, i) => ({
      id: `e${i}`,
      name: c.name,
      config: { type: "ssh", config: {} },
      folderId: null,
    }));
    render(
      <BulkSshImportDialog
        open
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={existing}
        onImport={() => {}}
      />
    );
    await flush();
    const importBtn = document.querySelector(
      '[data-testid="bulk-ssh-import"]'
    ) as HTMLButtonElement;
    expect(importBtn.disabled).toBe(true);
    expect(text("bulk-ssh-import-summary")).toBe(
      "All 2 hosts are already in this folder. Nothing new to import."
    );
    // Nothing is ticked, the count says nothing is new, and Import names its
    // reason (#8111).
    expect(text("bulk-ssh-import-count")).toBe("Nothing new to import");
    for (const name of ["web", "db"]) {
      const box = checkbox(`bulk-ssh-import-check-${name}`);
      expect(box.getAttribute("data-state")).toBe("unchecked");
      expect(box.disabled).toBe(true);
    }
    expect(checkbox("bulk-ssh-import-select-all").disabled).toBe(true);
    const reasonId = importBtn.getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    expect(document.getElementById(reasonId as string)?.textContent).toBe(
      "All 2 hosts are already in this folder. Nothing new to import."
    );

    // Turning skipping off offers the hosts again, ticked as on first open.
    click("bulk-ssh-import-dedupe");
    expect(text("bulk-ssh-import-count")).toBe("2 of 2 hosts selected");
    expect(importBtn.disabled).toBe(false);
    expect(importBtn.getAttribute("aria-describedby")).toBeNull();
  });

  it("adds a renamed copy when skipping is turned off", async () => {
    mockedImport.mockResolvedValue(CONNECTIONS);
    const onImport = vi.fn();
    const existing: SavedConnection[] = [
      { id: "e1", name: "web", config: { type: "ssh", config: {} }, folderId: null },
    ];
    render(
      <BulkSshImportDialog
        open
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={existing}
        onImport={onImport}
      />
    );
    await flush();
    click("bulk-ssh-import-dedupe");
    click("bulk-ssh-import-check-db");
    click("bulk-ssh-import");
    const built = onImport.mock.calls[0][0] as SavedConnection[];
    expect(built.map((c) => c.name)).toEqual(["web (2)"]);
  });

  it("shows a friendly empty state when the config has no hosts", async () => {
    mockedImport.mockResolvedValue([]);
    render(
      <BulkSshImportDialog
        open
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={[]}
        onImport={() => {}}
      />
    );
    await flush();
    expect(document.querySelector('[data-testid="bulk-ssh-import-empty"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="bulk-ssh-import-list"]')).toBeNull();
  });

  it("says which file it read and that Included files count when it is empty (#9366)", async () => {
    mockedImport.mockResolvedValue([]);
    render(
      <BulkSshImportDialog
        open
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={[]}
        onImport={() => {}}
      />
    );
    await flush();
    expect(text("bulk-ssh-import-empty")).toContain("No hosts were found in ~/.ssh/config.");
    expect(text("bulk-ssh-import-empty")).toContain(
      "termiHub read ~/.ssh/config and every file it pulls in with Include."
    );
  });

  it("shows the backend's reason when the config can't be read (#9366)", async () => {
    mockedImport.mockRejectedValue(
      new Error("Could not read /home/me/.ssh/config: Permission denied (os error 13)")
    );
    render(
      <BulkSshImportDialog
        open
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={[]}
        onImport={() => {}}
      />
    );
    await flush();
    const error = document.querySelector('[data-testid="bulk-ssh-import-error"]');
    expect(error).toBeTruthy();
    // The same title as the editor's host picker (#9360).
    expect(error?.textContent).toContain("Couldn't read ~/.ssh/config.");
    expect(text("bulk-ssh-import-error-reason")).toBe(
      "Could not read /home/me/.ssh/config: Permission denied (os error 13)"
    );
    expect(document.querySelector('[data-testid="bulk-ssh-import-list"]')).toBeNull();
    expect(await checkA11y()).toHaveNoViolations();
  });

  it("reads the config again on Try again (#9366)", async () => {
    mockedImport
      .mockRejectedValueOnce(new Error("Could not read ~/.ssh/config: Permission denied"))
      .mockResolvedValueOnce(CONNECTIONS);
    render(
      <BulkSshImportDialog
        open
        onOpenChange={() => {}}
        folders={FOLDERS}
        existingConnections={[]}
        onImport={() => {}}
      />
    );
    await flush();
    expect(mockedImport).toHaveBeenCalledTimes(1);
    click("bulk-ssh-import-retry");
    await flush();
    expect(mockedImport).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-testid="bulk-ssh-import-error"]')).toBeNull();
    expect(document.querySelector('[data-testid="bulk-ssh-import-host-web"]')).toBeTruthy();
    expect(text("bulk-ssh-import")).toBe("Import 2");
  });

  describe("directives termiHub can't carry (#7756)", () => {
    const WARNED: SshConfigImportConnection[] = [
      ...CONNECTIONS,
      {
        name: "corp",
        host: "corp.internal",
        port: 22,
        username: "alice",
        authMethod: "agent",
        proxyJump: [],
        proxyCommand: "cloudflared access ssh --hostname %h",
        warnings: [
          {
            directive: "ProxyCommand",
            message: "ProxyCommand isn't supported. Imported, it connects directly.",
          },
          {
            directive: "HostKeyAlias",
            message: "HostKeyAlias corp-key isn't used.",
          },
        ],
      },
    ];

    function renderWarned(onImport = vi.fn()) {
      mockedImport.mockResolvedValue(WARNED);
      render(
        <BulkSshImportDialog
          open
          onOpenChange={() => {}}
          folders={FOLDERS}
          existingConnections={[]}
          onImport={onImport}
        />
      );
      return onImport;
    }

    it("shows every warning on its host's row", async () => {
      renderWarned();
      await flush();
      const row = document.querySelector('[data-testid="bulk-ssh-import-host-corp"]');
      const warnings = row?.querySelector('[data-testid="ssh-config-import-warnings-corp"]');
      expect(warnings?.textContent).toContain("ProxyCommand isn't supported");
      expect(warnings?.textContent).toContain("HostKeyAlias corp-key isn't used.");
      expect(document.querySelector('[data-testid="ssh-config-import-warnings-web"]')).toBeNull();
    });

    it("leaves a ProxyCommand host unselected until the user opts in", async () => {
      const onImport = renderWarned();
      await flush();
      const importBtn = document.querySelector(
        '[data-testid="bulk-ssh-import"]'
      ) as HTMLButtonElement;
      expect(importBtn.textContent).toBe("Import 2");

      click("bulk-ssh-import-check-corp");
      expect(importBtn.textContent).toBe("Import 3");
      click("bulk-ssh-import");
      const built = onImport.mock.calls[0][0] as SavedConnection[];
      expect(built.map((c) => c.name).sort()).toEqual(["corp", "db", "web"]);
    });

    /** Text of every element named in `el`'s `aria-describedby`, in order. */
    function description(el: Element | null): string {
      const ids = el?.getAttribute("aria-describedby")?.split(/\s+/).filter(Boolean) ?? [];
      return ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    }

    it("says why the ProxyCommand host is not selected (#7820)", async () => {
      renderWarned();
      await flush();
      expect(text("bulk-ssh-import-held-back")).toContain(
        "1 host uses a ProxyCommand termiHub can't run and is not selected: termiHub would connect to it directly, not through the proxy."
      );
      // The select-all box points at the reason.
      const selectAll = document.querySelector('[data-testid="bulk-ssh-import-select-all"]');
      expect(description(selectAll)).toContain(
        "ProxyCommand termiHub can't run and is not selected"
      );

      // Ticked on purpose, the line goes and the summary says it connects directly.
      click("bulk-ssh-import-check-corp");
      expect(document.querySelector('[data-testid="bulk-ssh-import-held-back"]')).toBeNull();
      expect(text("bulk-ssh-import-summary")).toBe(
        "Adds 3 hosts (1 will connect directly, without its ProxyCommand)."
      );
    });

    it("shows no held-back line for a config without ProxyCommand hosts", async () => {
      mockedImport.mockResolvedValue(CONNECTIONS);
      render(
        <BulkSshImportDialog
          open
          onOpenChange={() => {}}
          folders={FOLDERS}
          existingConnections={[]}
          onImport={() => {}}
        />
      );
      await flush();
      expect(document.querySelector('[data-testid="bulk-ssh-import-held-back"]')).toBeNull();
      expect(
        document
          .querySelector('[data-testid="bulk-ssh-import-select-all"]')
          ?.getAttribute("aria-describedby")
      ).toBeNull();
    });

    it("Select all leaves a ProxyCommand host unticked (#7820)", async () => {
      renderWarned();
      await flush();
      const selectAll = document.querySelector('[data-testid="bulk-ssh-import-select-all"]');
      // Every non-ProxyCommand host is selected, so select-all reads checked.
      expect(selectAll?.getAttribute("aria-checked")).toBe("true");

      click("bulk-ssh-import-select-all"); // clear
      expect(text("bulk-ssh-import-summary")).toBe("Select the hosts to import.");
      click("bulk-ssh-import-select-all"); // select all again
      expect(
        document
          .querySelector('[data-testid="bulk-ssh-import-check-corp"]')
          ?.getAttribute("aria-checked")
      ).toBe("false");
      expect(text("bulk-ssh-import")).toBe("Import 2");
    });

    it("keeps a ProxyCommand host ticked on purpose when selecting all", async () => {
      renderWarned();
      await flush();
      click("bulk-ssh-import-select-all"); // clear
      click("bulk-ssh-import-check-corp");
      click("bulk-ssh-import-select-all"); // add the rest
      expect(text("bulk-ssh-import")).toBe("Import 3");
    });

    it("makes the warnings the host checkbox's description (#7820)", async () => {
      renderWarned();
      await flush();
      const check = document.querySelector('[data-testid="bulk-ssh-import-check-corp"]');
      expect(check?.getAttribute("aria-label")).toBe("Select corp");
      const desc = description(check);
      expect(desc).toContain("alice@corp.internal");
      expect(desc).toContain("ProxyCommand isn't supported");
      expect(desc).toContain("HostKeyAlias corp-key isn't used.");
      // A host without warnings is described by its target only.
      const web = document.querySelector('[data-testid="bulk-ssh-import-check-web"]');
      expect(description(web)).toBe("alice@web.internal:2022");
    });

    it("renders the warnings without a list inside the row label", async () => {
      renderWarned();
      await flush();
      const row = document.querySelector('[data-testid="bulk-ssh-import-host-corp"]');
      expect(row?.tagName).toBe("LABEL");
      expect(row?.querySelector("ul, ol, li")).toBeNull();
      expect(await checkA11y()).toHaveNoViolations();
    });
  });
  describe("translated ProxyCommands (#7857)", () => {
    const TRANSLATED: SshConfigImportConnection[] = [
      ...CONNECTIONS,
      {
        // `ProxyCommand ssh -W %h:%p bastion`, imported as a jump host.
        name: "prod",
        host: "prod.internal",
        port: 22,
        username: "alice",
        authMethod: "agent",
        proxyJump: [
          { host: "bastion.example.com", port: 22, username: "bob", authMethod: "agent" },
        ],
      },
      {
        // `ProxyCommand nc -X 5 -x proxy.example.com:1080 %h %p`.
        name: "legacy",
        host: "legacy.internal",
        port: 22,
        username: "alice",
        authMethod: "agent",
        proxyJump: [],
        proxy: { proxyType: "socks5", host: "proxy.example.com", port: 1080, username: "carol" },
      },
    ];

    function renderTranslated(onImport = vi.fn()) {
      mockedImport.mockResolvedValue(TRANSLATED);
      render(
        <BulkSshImportDialog
          open
          onOpenChange={() => {}}
          folders={FOLDERS}
          existingConnections={[]}
          onImport={onImport}
        />
      );
      return onImport;
    }

    it("selects translated hosts by default with no held-back line or warning", async () => {
      renderTranslated();
      await flush();
      expect(text("bulk-ssh-import")).toBe("Import 4");
      expect(text("bulk-ssh-import-summary")).toBe("Adds 4 hosts.");
      expect(document.querySelector('[data-testid="bulk-ssh-import-held-back"]')).toBeNull();
      expect(document.querySelector('[data-testid="ssh-config-import-warnings-prod"]')).toBeNull();
      expect(
        document.querySelector('[data-testid="ssh-config-import-warnings-legacy"]')
      ).toBeNull();
    });

    it("shows the jump host and the proxy on the rows", async () => {
      renderTranslated();
      await flush();
      expect(text("bulk-ssh-import-host-prod")).toContain(
        "alice@prod.internal · via bastion.example.com"
      );
      expect(text("bulk-ssh-import-host-legacy")).toContain(
        "alice@legacy.internal · via SOCKS5 proxy proxy.example.com:1080"
      );
    });

    it("imports the proxy into the connection's Proxy settings", async () => {
      const onImport = renderTranslated();
      await flush();
      click("bulk-ssh-import");
      const built = onImport.mock.calls[0][0] as SavedConnection[];
      const legacy = built.find((c) => c.name === "legacy");
      expect(legacy?.config.config).toEqual({
        host: "legacy.internal",
        port: 22,
        username: "alice",
        authMethod: "agent",
        proxyType: "socks5",
        proxyHost: "proxy.example.com",
        proxyPort: 1080,
        proxyUsername: "carol",
      });
      const prod = built.find((c) => c.name === "prod");
      expect(prod?.config.config).toMatchObject({
        proxyJump: [{ host: "bastion.example.com" }],
      });
      expect(prod?.config.config).not.toHaveProperty("proxyType");
    });
  });
});
