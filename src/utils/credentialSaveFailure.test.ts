import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("@/utils/frontendLog", () => ({ frontendError: vi.fn(), frontendLog: vi.fn() }));

import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import {
  reportingSaveFailure,
  toastCredentialSaveFailed,
  toastingSaveFailure,
} from "./credentialSaveFailure";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("credential save failures (#6964)", () => {
  it("shows what was not saved, why, and offers Passwords settings", () => {
    const failure = vi.spyOn(toast, "failure").mockReturnValue("t");
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    const reason = new Error("NoStorageAccess: no secret service");

    toastCredentialSaveFailed({ kind: "key_passphrase", name: "prod" }, reason);

    const call = failure.mock.calls[0][0];
    expect(call.title).toBe("Couldn't save the passphrase for “prod”");
    expect(call.reason).toBe(reason);
    expect(call.action?.label).toBe("Open Passwords settings");
    call.action?.onClick();
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "security" });
  });

  it("never puts the secret in the toast", async () => {
    const failure = vi.spyOn(toast, "failure").mockReturnValue("t");
    const write = toastingSaveFailure({ kind: "password", name: "db" }, () =>
      Promise.reject(new Error("keychain denied"))
    );
    await expect(write()).rejects.toThrow("keychain denied");
    expect(JSON.stringify(failure.mock.calls[0][0])).not.toContain("hunter2");
  });

  it("rethrows so a waiting helper still reports the failure", async () => {
    const onFailure = vi.fn();
    const err = new Error("locked");
    await expect(reportingSaveFailure(() => Promise.reject(err), onFailure)()).rejects.toBe(err);
    expect(onFailure).toHaveBeenCalledWith(err);
  });

  it("does nothing on a successful write", async () => {
    const failure = vi.spyOn(toast, "failure").mockReturnValue("t");
    await toastingSaveFailure({ kind: "password", name: "db" }, () => Promise.resolve())();
    expect(failure).not.toHaveBeenCalled();
  });
});
