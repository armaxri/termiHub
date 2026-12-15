import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { SpawnPicker } from "./SpawnPicker";
import type { SpawnChoice } from "@/types/spawn";

vi.mock("@/services/api", () => ({
  listSpawnOptions: vi.fn(),
}));
import { listSpawnOptions, type SpawnOptions } from "@/services/api";
const mockedListSpawnOptions = vi.mocked(listSpawnOptions);

let container: HTMLDivElement;
let root: Root;

/** Radix portals render outside `container`, so query the whole document. */
function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function click(testId: string): void {
  const el = query(testId);
  if (!el) throw new Error(`no element with testid "${testId}"`);
  act(() => {
    el.click();
  });
}

const OPTIONS: SpawnOptions = {
  shells: ["bash", "zsh"],
  wslDistros: [],
  dockerAvailable: true,
  dockerInstalled: true,
  dockerImages: ["alpine:3"],
  podmanAvailable: false,
  podmanInstalled: false,
  podmanImages: [],
};

/** Render the picker and settle the async option enumeration. */
async function renderPicker(
  options: Partial<SpawnOptions> = {},
  onConfirm: (choice: SpawnChoice) => void = vi.fn(),
  onCancel: () => void = vi.fn(),
  defaults: { defaultShell?: string; platformDefaultShell?: string } = {}
): Promise<void> {
  mockedListSpawnOptions.mockResolvedValue({ ...OPTIONS, ...options });
  await act(async () => {
    root.render(
      <SpawnPicker
        open
        location="/home/user/app"
        onConfirm={onConfirm}
        onCancel={onCancel}
        {...defaults}
      />
    );
  });
}

/** The visible label of a picker row. */
function rowLabel(id: string): string | null | undefined {
  return query(`spawn-picker-row-${id}`)?.querySelector(".spawn-picker__row-label")?.textContent;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("SpawnPicker", () => {
  it("renders a row per detected shell and shows the resolved path", async () => {
    await renderPicker();

    expect(query("spawn-picker-path")?.textContent).toContain("/home/user/app");
    expect(query("spawn-picker-row-local:bash")).not.toBeNull();
    expect(query("spawn-picker-row-local:zsh")).not.toBeNull();
  });

  it("omits the WSL section when no distributions exist (every non-Windows host)", async () => {
    await renderPicker({ wslDistros: [] });

    expect(query("spawn-picker-row-wsl:Ubuntu-22.04")).toBeNull();
  });

  it("shows a WSL row per distribution when the host has them", async () => {
    await renderPicker({ wslDistros: ["Ubuntu-22.04", "Debian"] });

    expect(query("spawn-picker-row-wsl:Ubuntu-22.04")).not.toBeNull();
    expect(query("spawn-picker-row-wsl:Debian")).not.toBeNull();
  });

  it("omits a container section whose runtime is not installed", async () => {
    await renderPicker({
      dockerAvailable: false,
      dockerInstalled: false,
      podmanAvailable: true,
      podmanInstalled: true,
    });

    expect(query("spawn-picker-row-container:docker")).toBeNull();
    expect(query("spawn-picker-row-container:podman")).not.toBeNull();
  });

  it("expands the inline container form only once the Docker row is selected", async () => {
    await renderPicker();

    // Collapsed while a local shell is preselected.
    expect(query("spawn-picker-form-docker")).toBeNull();

    click("spawn-picker-row-container:docker");
    expect(query("spawn-picker-form-docker")).not.toBeNull();
    expect(query("spawn-picker-mount-docker")).not.toBeNull();
  });

  it("confirms the preselected local shell", async () => {
    const onConfirm = vi.fn();
    await renderPicker({}, onConfirm);

    click("spawn-picker-open");

    expect(onConfirm).toHaveBeenCalledWith({
      target: { kind: "local", shell: "bash" },
      newWindow: false,
      remember: false,
    });
  });

  it("carries remember and the container target into the confirm payload", async () => {
    const onConfirm = vi.fn();
    await renderPicker({}, onConfirm);

    click("spawn-picker-row-container:docker");
    click("spawn-picker-remember");
    click("spawn-picker-open");

    expect(onConfirm).toHaveBeenCalledWith({
      target: {
        kind: "container",
        runtime: "docker",
        image: "ubuntu:22.04",
        mount: "/workspace",
      },
      newWindow: false,
      remember: true,
    });
  });

  it("carries the new-window choice into the confirm payload", async () => {
    const onConfirm = vi.fn();
    await renderPicker({}, onConfirm);

    click("spawn-picker-new-window");
    click("spawn-picker-open");

    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ newWindow: true, remember: false })
    );
  });

  it("renders the footer options as checkboxes, not switches", async () => {
    await renderPicker();

    // Both options only take effect when Open is pressed, so the design draws
    // checkboxes (#1562). A switch would imply they apply immediately.
    for (const id of ["spawn-picker-new-window", "spawn-picker-remember"]) {
      const control = query(id) as HTMLElement;
      expect(control.getAttribute("role")).toBe("checkbox");
      expect(control.classList.contains("ui-checkbox")).toBe(true);
    }
  });

  it("cancels without confirming", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    await renderPicker({}, onConfirm, onCancel);

    click("spawn-picker-cancel");

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("reports no targets and blocks Open when the host offers nothing", async () => {
    await renderPicker({
      shells: [],
      dockerAvailable: false,
      dockerInstalled: false,
      podmanAvailable: false,
    });

    expect(query("spawn-picker-none")).not.toBeNull();
    expect((query("spawn-picker-open") as HTMLButtonElement).disabled).toBe(true);
  });

  it("names shells like Settings does and marks the default (#6996)", async () => {
    await renderPicker({ shells: ["pwsh", "gitbash", "nushell"] }, vi.fn(), vi.fn(), {
      platformDefaultShell: "pwsh",
    });

    expect(rowLabel("local:pwsh")).toBe("PowerShell 7 (default)");
    expect(rowLabel("local:gitbash")).toBe("Git Bash");
    expect(rowLabel("local:nushell")).toBe("Nushell");
  });

  it("preselects the configured default shell, not the first one (#6996)", async () => {
    const onConfirm = vi.fn();
    await renderPicker({ shells: ["zsh", "bash", "fish"] }, onConfirm, vi.fn(), {
      defaultShell: "fish",
      platformDefaultShell: "zsh",
    });

    expect(rowLabel("local:fish")).toBe("Fish (default)");
    expect(rowLabel("local:zsh")).toBe("Zsh");
    click("spawn-picker-open");
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ target: { kind: "local", shell: "fish" } })
    );
  });

  it("falls back to the platform default when the configured shell is gone", async () => {
    const onConfirm = vi.fn();
    await renderPicker({ shells: ["zsh", "bash"] }, onConfirm, vi.fn(), {
      defaultShell: "fish",
      platformDefaultShell: "bash",
    });

    expect(rowLabel("local:bash")).toBe("Bash (default)");
    click("spawn-picker-open");
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ target: { kind: "local", shell: "bash" } })
    );
  });

  it("shows an installed engine that is not running as a disabled row (#6996)", async () => {
    await renderPicker({
      dockerAvailable: false,
      dockerInstalled: true,
      dockerImages: [],
      podmanAvailable: false,
      podmanInstalled: true,
    });

    expect(rowLabel("container:docker")).toBe("Docker — not running");
    expect(rowLabel("container:podman")).toBe("Podman — not running");
    const radio = query("spawn-picker-radio-container:docker") as HTMLButtonElement;
    expect(radio.disabled).toBe(true);
    expect(query("spawn-picker-row-container:docker")?.className).toContain(
      "spawn-picker__row--disabled"
    );
    // The container form never opens for an engine that cannot run one.
    click("spawn-picker-row-container:docker");
    expect(query("spawn-picker-form-docker")).toBeNull();
  });

  it("keeps the empty state hidden while any row is listed (#6996)", async () => {
    // No shell to preselect, but a not-running engine is still a listed row.
    await renderPicker({
      shells: [],
      dockerAvailable: false,
      dockerInstalled: true,
      podmanAvailable: false,
      podmanInstalled: false,
    });

    expect(query("spawn-picker-row-container:docker")).not.toBeNull();
    expect(query("spawn-picker-none")).toBeNull();
    expect((query("spawn-picker-open") as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the empty state hidden when container rows exist but none is selected", async () => {
    await renderPicker({ shells: [], dockerAvailable: true, dockerInstalled: true });

    expect(query("spawn-picker-row-container:docker")).not.toBeNull();
    expect(query("spawn-picker-none")).toBeNull();
  });

  it("never paints the previous open's options when it is reopened (#4862)", async () => {
    await renderPicker();
    const props = { location: "/home/user/app", onConfirm: vi.fn(), onCancel: vi.fn() };
    await act(async () => {
      root.render(<SpawnPicker open={false} {...props} />);
    });

    // The fresh enumeration stays pending: every frame from here on must show
    // the loading placeholder, never a row from the previous snapshot. A row
    // painted and then replaced still shows up in the removed nodes.
    mockedListSpawnOptions.mockReturnValue(new Promise<SpawnOptions>(() => {}));
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, { childList: true, subtree: true });
    act(() => {
      root.render(<SpawnPicker open {...props} />);
    });
    const painted = observer
      .takeRecords()
      .flatMap((r) => [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)])
      .filter((n): n is Element => n instanceof Element);
    observer.disconnect();

    const staleRow = painted.some(
      (el) =>
        el.matches('[data-testid^="spawn-picker-row-"]') ||
        el.querySelector('[data-testid^="spawn-picker-row-"]') !== null
    );
    expect(staleRow).toBe(false);
    expect(query("spawn-picker-loading")).not.toBeNull();
  });
});
