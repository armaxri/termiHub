import { describe, it, expect, beforeEach, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { downloadUpdate, openUpdateDownloads, restartToUpdate } from "./appUpdateActions";
import type { AppUpdateErrorKind } from "@/types/generated/AppUpdateErrorKind";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/utils/safeOpenExternal", () => ({
  safeOpenExternal: vi.fn(() => Promise.resolve(true)),
}));

const { safeOpenExternal } = await import("@/utils/safeOpenExternal");
const RELEASE_URL = "https://github.com/armaxri/termiHub/releases/tag/v0.2.0";

describe("in-app update actions (#6899)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.restoreAllMocks();
    vi.mocked(safeOpenExternal).mockReset().mockResolvedValue(true);
  });

  it("offers Restart to update on the downloaded toast, through the same restart path", async () => {
    const success = vi.spyOn(toast, "success");
    const restartToInstallUpdate = vi.fn(() => Promise.resolve());
    useAppStore.setState({
      downloadAppUpdate: vi.fn(() => Promise.resolve()),
      restartToInstallUpdate,
    });
    await downloadUpdate("p");
    expect(success).toHaveBeenCalledWith(
      "Update downloaded and verified. Restart to finish.",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Restart to update", testId: "p-ready-restart" }),
      })
    );
    success.mock.calls[0][1]?.action?.onClick();
    await vi.waitFor(() => expect(restartToInstallUpdate).toHaveBeenCalledTimes(1));
  });

  it("toasts a failed restart with its plain copy", async () => {
    const error = vi.spyOn(toast, "error");
    useAppStore.setState({
      restartToInstallUpdate: vi.fn(() =>
        Promise.reject({ kind: "restart", message: "denied", version: "0.2.0" })
      ),
    });
    await restartToUpdate("p");
    expect(error).toHaveBeenCalledWith(
      "Restart termiHub to finish",
      expect.objectContaining({ testId: "p-error-toast", action: undefined })
    );
  });

  it("retries a dropped download from the error toast", async () => {
    const error = vi.spyOn(toast, "error");
    const downloadAppUpdate = vi
      .fn()
      .mockRejectedValueOnce({ kind: "network", message: "reset", version: "0.2.0" })
      .mockResolvedValue(undefined);
    useAppStore.setState({ downloadAppUpdate });
    await downloadUpdate("p");
    error.mock.calls[0][1]?.action?.onClick();
    await vi.waitFor(() => expect(downloadAppUpdate).toHaveBeenCalledTimes(2));
  });

  it("labels the dropped-download toast button Retry download (#9111)", async () => {
    const error = vi.spyOn(toast, "error");
    useAppStore.setState({
      downloadAppUpdate: vi.fn(() => Promise.reject({ kind: "timeout", message: "stalled" })),
    });
    await downloadUpdate("p");
    expect(error.mock.calls[0][1]?.action).toEqual(
      expect.objectContaining({ label: "Retry download", testId: "p-retry" })
    );
  });

  // Every failure whose copy sends the user to the downloads page carries the
  // button it names, through the one shared opener (#9111).
  it.each<AppUpdateErrorKind>(["signature", "manifest", "versionMismatch", "unavailable"])(
    "a %s download failure toasts Open downloads page, which opens the release page",
    async (kind) => {
      const error = vi.spyOn(toast, "error");
      useAppStore.setState({
        updateInfo: {
          available: true,
          latestVersion: "0.2.0",
          releaseUrl: RELEASE_URL,
          releaseNotes: "",
          isSecurity: false,
          channel: "stable",
          outcome: "updateAvailable",
          installMethod: "inApp",
        },
        downloadAppUpdate: vi.fn(() => Promise.reject({ kind, message: "x" })),
      });
      await downloadUpdate("p");
      const opts = error.mock.calls[0][1];
      expect(opts?.description).toMatch(/“Open downloads page”/);
      expect(opts?.action).toEqual(
        expect.objectContaining({ label: "Open downloads page", testId: "p-open-downloads" })
      );
      opts?.action?.onClick();
      await vi.waitFor(() => expect(safeOpenExternal).toHaveBeenCalledWith(RELEASE_URL));
    }
  );

  it("a failed install toasts Open downloads page", async () => {
    const error = vi.spyOn(toast, "error");
    useAppStore.setState({
      updateInfo: {
        available: true,
        latestVersion: "0.2.0",
        releaseUrl: RELEASE_URL,
        releaseNotes: "",
        isSecurity: false,
        channel: "stable",
        outcome: "updateAvailable",
        installMethod: "inApp",
      },
      restartToInstallUpdate: vi.fn(() => Promise.reject({ kind: "install", message: "x" })),
    });
    await restartToUpdate("p");
    const action = error.mock.calls[0][1]?.action;
    expect(action?.label).toBe("Open downloads page");
    action?.onClick();
    await vi.waitFor(() => expect(safeOpenExternal).toHaveBeenCalledWith(RELEASE_URL));
  });

  it("toasts when the downloads page can't be opened from the toast", async () => {
    const error = vi.spyOn(toast, "error");
    vi.mocked(safeOpenExternal).mockResolvedValue(false);
    useAppStore.setState({
      updateInfo: {
        available: true,
        latestVersion: "0.2.0",
        releaseUrl: RELEASE_URL,
        releaseNotes: "",
        isSecurity: false,
        channel: "stable",
        outcome: "updateAvailable",
        installMethod: "inApp",
      },
      downloadAppUpdate: vi.fn(() => Promise.reject({ kind: "signature", message: "x" })),
    });
    await downloadUpdate("p");
    error.mock.calls[0][1]?.action?.onClick();
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "Couldn't open the downloads page",
        expect.objectContaining({ testId: "p-open-downloads-error-toast" })
      )
    );
  });

  it("openUpdateDownloads rejects without an offered update", async () => {
    await expect(openUpdateDownloads()).rejects.toThrow(/downloads page/);
    expect(safeOpenExternal).not.toHaveBeenCalled();
  });
});
