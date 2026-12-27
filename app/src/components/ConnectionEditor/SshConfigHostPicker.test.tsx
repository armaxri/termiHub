import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { SshConfigImportConnection, SshConfigImportHost } from "@/types/connection";
import { importSshConfigConnections, importSshConfigHosts } from "@/services/api";
import { checkA11y } from "@/test/axe";
import { SshConnectionImportDialog } from "./SshConnectionImportDialog";
import { SshConfigImportDialog } from "./SshConfigImportDialog";
import { SSH_CONFIG_SEARCH_FROM } from "./SshConfigHostPicker";

vi.mock("@/services/api", () => ({
  importSshConfigConnections: vi.fn(),
  importSshConfigHosts: vi.fn(),
}));

const mockedConnections = vi.mocked(importSshConfigConnections);
const mockedHosts = vi.mocked(importSshConfigHosts);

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

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const hostRows = (prefix: string) =>
  Array.from(document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}-host-"]`)).map((el) =>
    el.dataset.testid?.slice(`${prefix}-host-`.length)
  );

/** Type into a React-controlled input. */
function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function key(target: HTMLElement, k: string) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  });
}

/** `count` direct hosts `host-0` … plus `db-prod-3` (user `dba`, host `db3.internal`). */
function manyConnections(count: number): SshConfigImportConnection[] {
  const list: SshConfigImportConnection[] = Array.from({ length: count }, (_, i) => ({
    name: `host-${i}`,
    host: `h${i}.example.com`,
    port: 22,
    username: "ops",
    authMethod: "agent",
    proxyJump: [],
  }));
  list.push({
    name: "db-prod-3",
    host: "db3.internal",
    port: 22,
    username: "dba",
    authMethod: "agent",
    proxyJump: [],
  });
  return list;
}

const FEW_HOSTS: SshConfigImportHost[] = [
  {
    name: "alpha",
    proxyJump: [{ host: "bastion.example.com", port: 22, username: "bob", authMethod: "agent" }],
  },
  {
    name: "beta",
    proxyJump: [{ host: "edge.example.com", port: 22, username: "eve", authMethod: "agent" }],
  },
  {
    name: "bravo",
    proxyJump: [{ host: "edge.example.com", port: 22, username: "eve", authMethod: "agent" }],
  },
];

describe("SshConfigHostPicker (#9360)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockedConnections.mockReset();
    mockedHosts.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  describe("search", () => {
    it("shows no search box for a short list", async () => {
      mockedConnections.mockResolvedValue(manyConnections(SSH_CONFIG_SEARCH_FROM - 2));
      render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      expect(q("ssh-connection-import-list")).toBeTruthy();
      expect(q("ssh-connection-import-search")).toBeNull();
    });

    it("shows a focused search box for a long list and filters by alias", async () => {
      mockedConnections.mockResolvedValue(manyConnections(20));
      render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      const search = q("ssh-connection-import-search") as HTMLInputElement;
      expect(search).toBeTruthy();
      expect(document.activeElement).toBe(search);

      typeInto(search, "prod");
      expect(hostRows("ssh-connection-import")).toEqual(["db-prod-3"]);
      // The match is marked in the alias.
      expect(q("ssh-connection-import-host-db-prod-3")?.querySelector("mark")?.textContent).toBe(
        "prod"
      );
    });

    it("matches the host and the user too", async () => {
      mockedConnections.mockResolvedValue(manyConnections(20));
      render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      const search = q("ssh-connection-import-search") as HTMLInputElement;
      typeInto(search, "db3.internal");
      expect(hostRows("ssh-connection-import")).toEqual(["db-prod-3"]);
      typeInto(search, "dba");
      expect(hostRows("ssh-connection-import")).toEqual(["db-prod-3"]);
    });

    it("says so when nothing matches", async () => {
      mockedConnections.mockResolvedValue(manyConnections(20));
      render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      typeInto(q("ssh-connection-import-search") as HTMLInputElement, "zzz-nothing");
      expect(q("ssh-connection-import-list")).toBeNull();
      expect(q("ssh-connection-import-no-match")?.textContent).toContain("zzz-nothing");
    });

    it("Enter in the search picks the first match", async () => {
      const list = manyConnections(20);
      mockedConnections.mockResolvedValue(list);
      const onImport = vi.fn();
      const onOpenChange = vi.fn();
      render(<SshConnectionImportDialog open onOpenChange={onOpenChange} onImport={onImport} />);
      await flush();
      const search = q("ssh-connection-import-search") as HTMLInputElement;
      typeInto(search, "prod");
      key(search, "Enter");
      expect(onImport).toHaveBeenCalledWith(list[list.length - 1]);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("searches the jump-host import by its hops", async () => {
      const hosts: SshConfigImportHost[] = [
        ...Array.from({ length: SSH_CONFIG_SEARCH_FROM }, (_, i) => ({
          name: `j${i}`,
          proxyJump: [
            { host: "bastion.example.com", port: 22, username: "bob", authMethod: "agent" },
          ],
        })),
        {
          name: "inner",
          proxyJump: [{ host: "edge.corp", port: 22, username: "carol", authMethod: "agent" }],
        },
      ];
      mockedHosts.mockResolvedValue(hosts);
      render(<SshConfigImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      typeInto(q("ssh-config-import-search") as HTMLInputElement, "carol");
      expect(hostRows("ssh-config-import")).toEqual(["inner"]);
    });

    it("passes axe with the search box", async () => {
      mockedConnections.mockResolvedValue(manyConnections(20));
      render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      await checkA11y(q("ssh-connection-import-dialog") as HTMLElement);
    });
  });

  describe("type-ahead without a search box", () => {
    it("moves to the next host starting with the typed letter", async () => {
      mockedHosts.mockResolvedValue(FEW_HOSTS);
      render(<SshConfigImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      const alpha = q("ssh-config-import-host-alpha") as HTMLElement;
      act(() => alpha.focus());
      key(alpha, "b");
      expect(document.activeElement).toBe(q("ssh-config-import-host-beta"));
      key(document.activeElement as HTMLElement, "b");
      expect(document.activeElement).toBe(q("ssh-config-import-host-bravo"));
    });
  });

  describe("failure", () => {
    it("shows the backend's reason (the jump-host import)", async () => {
      mockedHosts.mockRejectedValue({
        code: "file_operation_failed",
        message: "Couldn't open /home/me/.ssh/config: Permission denied (os error 13)",
      });
      render(<SshConfigImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      expect(q("ssh-config-import-error")).toBeTruthy();
      expect(q("ssh-config-import-error-reason")?.textContent).toBe(
        "Couldn't open /home/me/.ssh/config: Permission denied (os error 13)"
      );
    });

    it("Try again reads the config again and shows the hosts", async () => {
      mockedConnections
        .mockRejectedValueOnce(new Error("parse /home/me/.ssh/config: bad Include"))
        .mockResolvedValueOnce(manyConnections(1));
      render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      expect(q("ssh-connection-import-error-reason")?.textContent).toBe(
        "parse /home/me/.ssh/config: bad Include"
      );
      act(() => q("ssh-connection-import-retry")!.click());
      await flush();
      expect(mockedConnections).toHaveBeenCalledTimes(2);
      expect(q("ssh-connection-import-error")).toBeNull();
      expect(hostRows("ssh-connection-import")).toEqual(["host-0", "db-prod-3"]);
    });
  });

  describe("empty", () => {
    it("names the file read and says Include'd files count", async () => {
      mockedConnections.mockResolvedValue([]);
      render(<SshConnectionImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      const empty = q("ssh-connection-import-empty")?.textContent ?? "";
      expect(empty).toContain("~/.ssh/config");
      expect(empty).toContain("Include");
    });

    it("says the same in the jump-host import", async () => {
      mockedHosts.mockResolvedValue([]);
      render(<SshConfigImportDialog open onOpenChange={() => {}} onImport={() => {}} />);
      await flush();
      expect(q("ssh-config-import-empty")?.textContent).toContain("Include");
    });
  });
});
