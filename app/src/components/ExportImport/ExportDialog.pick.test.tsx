/**
 * The connection export's picker (#8203): every own connection ticked by
 * default, in its folders; a pick exports only the ticked ones.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { SavedConnection } from "@/types/connection";
import { ExportDialog } from "./ExportDialog";

vi.mock("@/services/api", () => ({
  exportConnectionsEncrypted: vi.fn(),
  saveExportFile: vi.fn(),
}));
vi.mock("@/services/nativeDialog", () => ({ save: vi.fn() }));

const connection = (id: string, folderId: string | null, sourceFile?: string) =>
  ({
    id,
    name: id.toUpperCase(),
    folderId,
    config: { type: "local", config: {} },
    ...(sourceFile ? { sourceFile } : {}),
  }) as unknown as SavedConnection;

const CONNECTIONS = [
  connection("sw1", "lab"),
  connection("sw2", "lab"),
  connection("top", null),
  connection("shared", null, "/team/connections.json"),
];
const FOLDERS = [
  { id: "lab", name: "Lab", parentId: null, isExpanded: true },
  { id: "empty", name: "Empty", parentId: null, isExpanded: true },
];

vi.mock("@/store/useProjectedConnections", () => ({
  useProjectedConnections: () => ({ connections: CONNECTIONS, folders: FOLDERS }),
}));
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: [] }),
}));

import { exportConnectionsEncrypted, saveExportFile } from "@/services/api";
import { save } from "@/services/nativeDialog";

let container: HTMLDivElement;
let root: Root;

const query = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const click = (testId: string) => act(() => query(testId)!.click());

async function submit(): Promise<void> {
  vi.mocked(exportConnectionsEncrypted).mockResolvedValueOnce("{}");
  vi.mocked(save).mockResolvedValueOnce("/tmp/out.json");
  vi.mocked(saveExportFile).mockResolvedValueOnce(undefined);
  await act(async () => query("export-submit")!.click());
}

describe("ExportDialog picker (#8203)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ exportDialogOpen: true });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<ExportDialog />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("lists the own connections in their folders, all ticked", () => {
    expect(query("export-picker-count")!.textContent).toBe("3 of 3 connections selected");
    expect(query("export-picker-folder-lab")).not.toBeNull();
    expect(query("export-picker-folder-empty")).toBeNull();
    expect(query("export-picker-row-shared")).toBeNull();
    expect(query("export-scope")!.textContent).toContain("3 connections in 2 folders");
  });

  it("draws a folder as the shared folder row, like the connection pickers (#9664)", () => {
    const folder = query("export-picker-folder-lab")!;
    expect(folder.classList.contains("ui-pick-folder")).toBe(true);
    expect(folder.querySelector(".ui-pick-folder__head svg.ui-pick-folder__icon")).not.toBeNull();
    expect(
      query("export-picker-folder-lab-children")!.contains(query("export-picker-row-sw1"))
    ).toBe(true);
  });

  it("exports the whole list when everything is ticked", async () => {
    await submit();
    expect(exportConnectionsEncrypted).toHaveBeenCalledWith(null, null, null);
  });

  it("exports only the ticked connections", async () => {
    click("export-picker-check-sw2");
    expect(query("export-picker-folder-lab-check")!.getAttribute("aria-checked")).toBe("mixed");
    expect(query("export-scope")!.textContent).toContain("Exports 2 connections.");
    await submit();
    expect(exportConnectionsEncrypted).toHaveBeenCalledWith(null, ["sw1", "top"], null);
  });

  it("unticks a whole folder with its box", async () => {
    click("export-picker-folder-lab-check");
    await submit();
    expect(exportConnectionsEncrypted).toHaveBeenCalledWith(null, ["top"], null);
  });

  it("keeps the credentials choice for a pick", async () => {
    click("export-picker-check-top");
    click("export-mode-encrypted");
    const type = (testId: string, value: string) =>
      act(() => {
        const input = query(testId) as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    type("export-password", "long-enough-passphrase");
    type("export-confirm-password", "long-enough-passphrase");
    await submit();
    expect(exportConnectionsEncrypted).toHaveBeenCalledWith(
      "long-enough-passphrase",
      ["sw1", "sw2"],
      null
    );
  });

  it("cannot export with nothing ticked", () => {
    click("export-picker-select-all");
    expect((query("export-submit") as HTMLButtonElement).disabled).toBe(true);
  });
});
