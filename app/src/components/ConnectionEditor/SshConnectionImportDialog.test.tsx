import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SshConfigImportConnection } from "@/types/connection";
import { SshConnectionImportDialog } from "./SshConnectionImportDialog";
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

/** Let the mocked promise resolve and effects flush. */
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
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
    name: "target",
    host: "target.internal",
    port: 22,
    username: "alice",
    authMethod: "key",
    keyPath: "/home/me/.ssh/id_target",
    proxyJump: [{ host: "bastion.example.com", port: 2222, username: "bob", authMethod: "key" }],
  },
];

describe("SshConnectionImportDialog", () => {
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

  it("renders nothing when closed and does not query the config", () => {
    mockedImport.mockResolvedValue([]);
    render(<SshConnectionImportDialog open={false} onOpenChange={() => {}} onImport={() => {}} />);
    expect(document.querySelector('[data-testid="ssh-connection-import-dialog"]')).toBeNull();
    expect(mockedImport).not.toHaveBeenCalled();
  });

  it("lists both direct and proxy-jump connections when opened", async () => {
    mockedImport.mockResolvedValue(CONNECTIONS);
    render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
    await flush();

    expect(document.querySelector('[data-testid="ssh-connection-import-list"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="ssh-connection-import-host-web"]')).toBeTruthy();
    expect(
      document.querySelector('[data-testid="ssh-connection-import-host-target"]')
    ).toBeTruthy();
  });

  it("selecting a connection calls onImport with the whole connection and closes", async () => {
    mockedImport.mockResolvedValue(CONNECTIONS);
    const onImport = vi.fn();
    const onOpenChange = vi.fn();
    render(<SshConnectionImportDialog open onOpenChange={onOpenChange} onImport={onImport} />);
    await flush();

    act(() => {
      (
        document.querySelector('[data-testid="ssh-connection-import-host-target"]') as HTMLElement
      ).click();
    });

    expect(onImport).toHaveBeenCalledWith(CONNECTIONS[1]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows a friendly empty state when the config has no hosts", async () => {
    mockedImport.mockResolvedValue([]);
    render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
    await flush();

    expect(document.querySelector('[data-testid="ssh-connection-import-empty"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="ssh-connection-import-list"]')).toBeNull();
  });

  it("shows an error state (no crash) when the query rejects", async () => {
    mockedImport.mockRejectedValue(new Error("boom"));
    render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
    await flush();

    expect(document.querySelector('[data-testid="ssh-connection-import-error"]')).toBeTruthy();
  });

  it("shows the directives a host loses on import beside it (#7756)", async () => {
    mockedImport.mockResolvedValue([
      {
        name: "multi",
        host: "multi.internal",
        port: 22,
        username: "alice",
        authMethod: "key",
        keyPath: "/home/me/.ssh/id_first",
        proxyJump: [],
        warnings: [
          {
            directive: "IdentityFile",
            message: "Only the first IdentityFile is used; id_second is not offered.",
          },
        ],
      },
    ]);
    render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
    await flush();
    const warnings = document.querySelector('[data-testid="ssh-config-import-warnings-multi"]');
    expect(warnings?.textContent).toContain("Only the first IdentityFile is used");
  });

  describe("a ProxyCommand host (#7820)", () => {
    const PROXIED: SshConfigImportConnection = {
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
      ],
    };

    function renderProxied(onImport = vi.fn(), onOpenChange = vi.fn()) {
      mockedImport.mockResolvedValue([PROXIED]);
      render(<SshConnectionImportDialog open onOpenChange={onOpenChange} onImport={onImport} />);
      return { onImport, onOpenChange };
    }

    function byTestId(testid: string): HTMLElement | null {
      return document.querySelector(`[data-testid="${testid}"]`);
    }

    function idText(el: Element | null, attr: string): string {
      const ids = el?.getAttribute(attr)?.split(/\s+/).filter(Boolean) ?? [];
      return ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    }

    it("tags the row with Connects directly", async () => {
      renderProxied();
      await flush();
      expect(byTestId("ssh-connection-import-direct-corp")?.textContent).toBe("Connects directly");
    });

    it("asks before taking the host, and imports it on Import anyway", async () => {
      const { onImport, onOpenChange } = renderProxied();
      await flush();
      act(() => byTestId("ssh-connection-import-host-corp")!.click());
      expect(onImport).not.toHaveBeenCalled();
      const confirm = byTestId("ssh-connection-import-proxy-confirm");
      expect(confirm?.textContent).toContain("Import anyway");
      expect(document.body.textContent).toContain("cloudflared access ssh --hostname %h");

      act(() => confirm!.click());
      await flush();
      expect(onImport).toHaveBeenCalledWith(PROXIED);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("imports nothing when the question is cancelled", async () => {
      const { onImport } = renderProxied();
      await flush();
      act(() => byTestId("ssh-connection-import-host-corp")!.click());
      act(() => byTestId("ssh-connection-import-proxy-cancel")!.click());
      await flush();
      expect(onImport).not.toHaveBeenCalled();
      expect(byTestId("ssh-connection-import-proxy-confirm")).toBeNull();
    });

    it("names the row by host and describes it by its warnings, without a list", async () => {
      renderProxied();
      await flush();
      const row = byTestId("ssh-connection-import-host-corp");
      expect(idText(row, "aria-labelledby")).toBe("corp alice@corp.internal Connects directly");
      expect(idText(row, "aria-describedby")).toContain("ProxyCommand isn't supported");
      expect(row?.querySelector("ul, ol, li")).toBeNull();
      expect(await checkA11y()).toHaveNoViolations();
    });
  });
  describe("a translated ProxyCommand host (#7857)", () => {
    const SOCKS: SshConfigImportConnection = {
      // `ProxyCommand nc -X 5 -x proxy.example.com:1080 %h %p`.
      name: "legacy",
      host: "legacy.internal",
      port: 22,
      username: "alice",
      authMethod: "agent",
      proxyJump: [],
      proxy: { proxyType: "socks5", host: "proxy.example.com", port: 1080 },
    };
    const JUMP: SshConfigImportConnection = {
      // `ProxyCommand ssh -W %h:%p bastion`.
      name: "prod",
      host: "prod.internal",
      port: 22,
      username: "alice",
      authMethod: "agent",
      proxyJump: [{ host: "bastion.example.com", port: 22, username: "bob", authMethod: "agent" }],
    };

    it("shows the route with no Connects directly tag or warning", async () => {
      mockedImport.mockResolvedValue([SOCKS, JUMP]);
      render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      const text = (id: string) =>
        document.querySelector(`[data-testid="${id}"]`)?.textContent ?? "";
      expect(text("ssh-connection-import-host-legacy")).toContain(
        "alice@legacy.internal · via SOCKS5 proxy proxy.example.com:1080"
      );
      expect(text("ssh-connection-import-host-prod")).toContain(
        "alice@prod.internal · via bastion.example.com"
      );
      expect(document.querySelector('[data-testid^="ssh-connection-import-direct-"]')).toBeNull();
      expect(document.querySelector('[data-testid^="ssh-config-import-warnings-"]')).toBeNull();
    });

    it("imports the host straight away, without asking", async () => {
      mockedImport.mockResolvedValue([SOCKS]);
      const onImport = vi.fn();
      render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={onImport} />);
      await flush();
      act(() => {
        (
          document.querySelector('[data-testid="ssh-connection-import-host-legacy"]') as HTMLElement
        ).click();
      });
      expect(onImport).toHaveBeenCalledWith(SOCKS);
      expect(
        document.querySelector('[data-testid="ssh-connection-import-proxy-confirm"]')
      ).toBeNull();
    });
  });
});
