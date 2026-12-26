import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { JumpHostConfig, SshConfigImportHost } from "@/types/connection";
import { TooltipProvider } from "@/components/ui";
import { JumpHostSection } from "./JumpHostSection";
import { importSshConfigHosts } from "@/services/api";

// The section only pulls `importSshConfigHosts` from the api layer; an inline
// hop's JumpHostEntry needs nothing else from it here.
vi.mock("@/services/api", () => ({
  importSshConfigHosts: vi.fn(),
}));

const mockedImport = vi.mocked(importSshConfigHosts);

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** A blank inline hop: the chain is on, so the chain fill shows (#8890). */
const ONE_HOP: JumpHostConfig = { host: "", port: 22, username: "", authMethod: "key" };

const IMPORTABLE: SshConfigImportHost[] = [
  {
    name: "prod-target",
    proxyJump: [
      { host: "edge.example.com", port: 22, username: "e", authMethod: "agent" },
      { host: "bastion.example.com", port: 2222, username: "b", authMethod: "key" },
    ],
  },
];

describe("JumpHostSection — import from ~/.ssh/config", () => {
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

  it("offers no chain fill while jump hosts are off (#8890)", () => {
    act(() => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <JumpHostSection value={undefined} targetHost="target" onChange={vi.fn()} />
        </TooltipProvider>
      );
    });
    expect(query("jump-host-import-open")).toBeNull();
  });

  it("names the chain fill like the Host helper once jump hosts are on (#8890)", () => {
    act(() => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <JumpHostSection value={[ONE_HOP]} targetHost="target" onChange={vi.fn()} />
        </TooltipProvider>
      );
    });
    expect(query("jump-host-import-open")?.textContent).toBe("Fill chain from ~/.ssh/config…");
  });

  it("selecting an imported host calls onChange with the resolved hop chain", async () => {
    mockedImport.mockResolvedValue(IMPORTABLE);
    const onChange = vi.fn<(hops: JumpHostConfig[] | undefined) => void>();
    act(() => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <JumpHostSection value={[ONE_HOP]} targetHost="target" onChange={onChange} />
        </TooltipProvider>
      );
    });

    act(() => {
      query("jump-host-import-open")!.click();
    });
    await flush();

    act(() => {
      (
        document.querySelector('[data-testid="ssh-config-import-host-prod-target"]') as HTMLElement
      ).click();
    });

    expect(onChange).toHaveBeenCalledWith(IMPORTABLE[0].proxyJump);
  });
});
