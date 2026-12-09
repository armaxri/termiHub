import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { TooltipProvider } from "@/components/ui";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";
import { UpdateSettings } from "./UpdateSettings";
import { formatDateTime } from "@/utils/formatters";

const toastSuccess = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());

const appInfo = vi.hoisted(() => ({
  current: {
    version: "0.1.0",
    gitHash: "1cdb14920",
    isDev: true,
    buildBranch: "develop",
    buildCommitTime: "2026-11-13T09:42:07Z" as string | null,
  },
}));

vi.mock("@/hooks/useAppInfo", () => ({
  useAppInfo: () => appInfo.current,
}));

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      success: toastSuccess,
      error: toastError,
      failure: (f: ToastFailure) => failureTo(toastError, f),
    },
  };
});

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

// Copy goes through the shared export redaction (#7017); build info has
// nothing it masks, so the stand-in passes the text through.
const redactForExport = vi.hoisted(() => vi.fn(async (text: string) => text));
vi.mock("@/utils/exportRedaction", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/exportRedaction")>()),
  redactForExport,
}));
vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  getPlatform: () => "linux",
}));

const mockedWriteText = vi.mocked(writeText);

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

describe("UpdateSettings build info (#5561)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockedWriteText.mockReset();
    mockedWriteText.mockResolvedValue(undefined);
    toastSuccess.mockClear();
    toastError.mockClear();
    appInfo.current = { ...appInfo.current, buildCommitTime: "2026-11-13T09:42:07Z" };
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <UpdateSettings />
        </TooltipProvider>
      );
    });
  }

  const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it("shows the one build-info block, with one copy button (#7020)", async () => {
    await render();
    expect(byId("update-current-version")?.textContent).toBe("v0.1.0");
    expect(byId("update-build-hash")?.textContent).toBe("1cdb14920");
    expect(byId("update-build-info-branch")?.textContent).toBe("develop");
    expect(byId("update-build-info-os")?.textContent).toBe("Linux");
    expect(byId("update-copy-build-info")?.textContent).toBe("Copy build info");
    expect(container.querySelectorAll("[data-testid$='copy-build-info']")).toHaveLength(1);
  });

  it("copies the block, redacted, and confirms with a toast", async () => {
    await render();
    await act(async () => {
      byId("update-copy-build-info")!.click();
    });
    const block =
      "Version: v0.1.0\nBuild: 1cdb14920\nBuild date: 2026-11-13T09:42:07Z\n" +
      "Branch: develop\nOS: Linux";
    expect(redactForExport).toHaveBeenCalledWith(block);
    expect(mockedWriteText).toHaveBeenCalledWith(block);
    expect(toastSuccess).toHaveBeenCalledWith("Build info copied to clipboard");
  });

  it("reports a clipboard failure instead of failing silently", async () => {
    mockedWriteText.mockRejectedValue(new Error("denied"));
    await render();
    await act(async () => {
      byId("update-copy-build-info")!.click();
    });
    expect(toastError).toHaveBeenCalledWith("Couldn't copy build info — denied");
  });

  it("copies nothing when redaction fails (#7017)", async () => {
    redactForExport.mockRejectedValueOnce(new Error("redactor unavailable"));
    await render();
    await act(async () => {
      byId("update-copy-build-info")!.click();
    });
    expect(mockedWriteText).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalled();
  });

  describe("build date (#5652)", () => {
    it("shows the commit time in the one date-time format (#7040)", async () => {
      await render();
      const date = byId("update-build-date");
      expect(date).not.toBeNull();
      expect(date!.getAttribute("title")).toBe("2026-11-13T09:42:07Z (commit time)");
      const text = date!.textContent ?? "";
      expect(text).toContain("2026");
      expect(text).toMatch(/Nov/);
      // The same format as "Last checked" under it; the raw UTC time is the tooltip.
      expect(text).toBe(formatDateTime("2026-11-13T09:42:07Z"));
      expect(text).not.toContain("Invalid");
    });

    it.each([
      ["missing", null],
      ["empty", ""],
      ["unparseable", "not-a-date"],
    ])("says unknown and copies unknown when the time is %s", async (_, value) => {
      appInfo.current = { ...appInfo.current, buildCommitTime: value };
      await render();
      expect(byId("update-build-date")?.textContent).toBe("unknown");
      expect(container.textContent).not.toContain("Invalid Date");
      await act(async () => {
        byId("update-copy-build-info")!.click();
      });
      expect(mockedWriteText.mock.calls[0][0]).toContain("Build date: unknown");
    });
  });
});
