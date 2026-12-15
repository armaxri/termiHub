import { describe, it, expect, beforeEach, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { downloadUpdate, restartToUpdate } from "./appUpdateActions";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

describe("in-app update actions (#6899)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.restoreAllMocks();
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
});
