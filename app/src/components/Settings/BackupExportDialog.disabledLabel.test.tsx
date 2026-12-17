/**
 * A disabled choice in the backup export dialog looks disabled (#8061).
 *
 * "Save without a passphrase" is unavailable while the backup includes
 * credentials. Its label kept full contrast, so it looked clickable. The label
 * now carries the shared `data-disabled` marker (ui.css dims it with the
 * `--text-disabled` token, as every disabled control), the reason line stays
 * at hint contrast, and the checkbox points at the reason for assistive tech.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { useAppStore } from "@/store/appStore";
import type { BackupSectionInfo } from "@/types/backup";
import { BackupExportDialog } from "./BackupExportDialog";
import { OS_AUTH_UNAVAILABLE } from "@/test/osAuthFixtures";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    listBackupSections: vi.fn(),
    exportBackup: vi.fn(),
    getOsAuthInfo: vi.fn(),
    localOpenFolder: vi.fn(),
  };
});

import { getOsAuthInfo, listBackupSections } from "@/services/api";

const here = dirname(fileURLToPath(import.meta.url));
const backupCss = readFileSync(join(here, "BackupRestore.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  ""
);

const SECTIONS: BackupSectionInfo[] = [
  {
    id: "connections",
    label: "Connections",
    description: "Saved connections",
    containsSecrets: false,
    requiresEncryption: false,
    present: true,
    itemCount: 1,
  },
];

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function click(testId: string) {
  await act(async () => {
    query(testId)!.click();
  });
}

async function renderDialog() {
  useAppStore.setState({ credentialStoreStatus: { mode: "master_password", status: "unlocked" } });
  await act(async () => {
    root.render(<BackupExportDialog open onOpenChange={() => {}} />);
  });
  await act(async () => {});
}

/** The `<label for>` of the control carrying `testId`. */
function labelOf(testId: string): HTMLLabelElement {
  const control = query(testId)!;
  return document.querySelector<HTMLLabelElement>(`label[for="${control.id}"]`)!;
}

/** The body of the CSS rule whose selector is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
}

describe("BackupExportDialog disabled choice (#8061)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    vi.mocked(listBackupSections).mockResolvedValue(SECTIONS);
    vi.mocked(getOsAuthInfo).mockResolvedValue(OS_AUTH_UNAVAILABLE);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("marks the blocked 'Save without a passphrase' label disabled and says why", async () => {
    await renderDialog();
    await click("backup-export-next");

    const box = query("backup-export-plain") as HTMLButtonElement;
    expect(box.disabled).toBe(true);
    const label = labelOf("backup-export-plain");
    expect(label.hasAttribute("data-disabled")).toBe(true);

    // The reason is reachable: visible under the label and read with the box.
    const reason = query("backup-export-plain-detail")!;
    expect(reason.textContent).toBe("Not possible while the backup includes credentials.");
    expect(box.getAttribute("aria-describedby")).toBe(reason.id);

    // Not clickable: clicking the label does not tick the box.
    await act(async () => {
      label.click();
    });
    expect(box.getAttribute("aria-checked")).toBe("false");
  });

  it("drops the marker once the choice is available", async () => {
    await renderDialog();
    await click("backup-export-credentials");
    await click("backup-export-next");

    const box = query("backup-export-plain") as HTMLButtonElement;
    expect(box.disabled).toBe(false);
    expect(labelOf("backup-export-plain").hasAttribute("data-disabled")).toBe(false);
    expect(box.hasAttribute("aria-describedby")).toBe(false);
  });

  it("lets the name inherit the dimmed label colour; the reason keeps hint contrast", () => {
    // The shared `label[data-disabled]` rule dims the label; the name inherits it.
    expect(ruleBody(backupCss, ".backup-restore__name")).toMatch(/color:\s*inherit/);
    expect(ruleBody(backupCss, ".backup-restore__label")).toMatch(/color:\s*var\(--text-primary\)/);
    // The reason line keeps its own hint colour, never the disabled token.
    const detail = ruleBody(backupCss, ".backup-restore__detail");
    expect(detail).toMatch(/color:\s*var\(--text-secondary\)/);
    expect(backupCss).not.toMatch(/--text-disabled/);
  });
});
