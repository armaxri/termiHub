/**
 * Auto-lock timeout saves report their failures (#7135): the live timeout is
 * applied and stored with every error toasted (with Retry), never left as an
 * unhandled rejection, and a failed save puts the live timeout back.
 */
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend, type FakeBackend } from "@/test/fakeBackend";
import { OS_AUTH_UNAVAILABLE } from "@/test/osAuthFixtures";
import { useAppStore } from "@/store/appStore";
import { currentSettingsView } from "@/store/settingsBridge";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { SecuritySettings } from "./SecuritySettings";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

// A native select stands in for the Radix one, so a test can pick a value.
vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), failure: vi.fn() },
    Select: ({
      value,
      onChange,
      options,
      "data-testid": testId,
    }: {
      value: string;
      onChange: (value: string) => void;
      options: { value: string; label: string }[];
      "data-testid"?: string;
    }) => (
      <select data-testid={testId} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    ),
  };
});

import { toast } from "@/components/ui";

const mockedFailure = vi.mocked(toast.failure);

let backend: FakeBackend;
let container: HTMLDivElement;
let root: Root;
let timeouts: (number | null)[];

setupSettingsRegion();

async function settle() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

async function chooseAutoLock(value: string) {
  const select = container.querySelector<HTMLSelectElement>("[data-testid='auto-lock-timeout']");
  expect(select).not.toBeNull();
  await act(async () => {
    select!.value = value;
    select!.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

function lastFailure(): ToastFailure {
  const calls = mockedFailure.mock.calls;
  return calls[calls.length - 1][0];
}

describe("SecuritySettings — auto-lock save failures (#7135)", () => {
  beforeEach(async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
    timeouts = [];
    backend = fakeBackend({
      list_credential_reset_backups: () => [],
      get_os_auth_info: () => OS_AUTH_UNAVAILABLE,
      get_credential_store_status: () => ({ mode: "master_password", status: "unlocked" }),
      count_saved_credentials: () => 0,
      list_named_credentials: () => [],
      list_saved_secret_owners: () => [],
      list_confirmed_local_commands: () => [],
      interpreters_among: () => [],
      save_settings: () => undefined,
      set_auto_lock_timeout: (args) => {
        timeouts.push((args as { minutes: number | null }).minutes);
        return undefined;
      },
    });
    await act(async () => {
      root.render(<SecuritySettings />);
    });
    await settle();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("marks the timeout Default, and resets a changed one to 15 minutes (#8402)", async () => {
    const query = (id: string) => container.querySelector(`[data-testid='${id}']`);
    await act(async () => seedSettings({ credentialStorageMode: "master_password" }));
    await settle();
    expect(query("auto-lock-timeout-default")).not.toBeNull();

    await chooseAutoLock("60");
    expect(query("auto-lock-timeout-default")).toBeNull();
    const reset = query("auto-lock-timeout-reset") as HTMLElement;
    expect(reset.getAttribute("aria-label")).toContain("15 minutes");
    await act(async () => reset.click());
    await settle();
    expect(timeouts).toEqual([60, 15]);
    expect(currentSettingsView().credentialAutoLockMinutes).toBe(15);
    expect(query("auto-lock-timeout-default")).not.toBeNull();
  });

  it("applies and stores the timeout when both succeed", async () => {
    await chooseAutoLock("30");
    expect(timeouts).toEqual([30]);
    expect(currentSettingsView().credentialAutoLockMinutes).toBe(30);
    expect(mockedFailure).not.toHaveBeenCalled();
  });

  it("does not store a timeout the store rejected, and offers Retry", async () => {
    backend.handle({
      set_auto_lock_timeout: () => {
        throw new Error("store is locked");
      },
    });
    await chooseAutoLock("30");

    expect(currentSettingsView().credentialAutoLockMinutes ?? 15).toBe(15);
    expect(mockedFailure).toHaveBeenCalledTimes(1);
    expect(lastFailure().title).toBe("Couldn't save “Auto-lock timeout”");
    expect(lastFailure().retry).toBeTypeOf("function");

    // Retry once the store accepts it: applied and stored.
    backend.handle({
      set_auto_lock_timeout: (args) => {
        timeouts.push((args as { minutes: number | null }).minutes);
        return undefined;
      },
    });
    await act(async () => lastFailure().retry!());
    await settle();
    expect(timeouts).toEqual([30]);
    expect(currentSettingsView().credentialAutoLockMinutes).toBe(30);
  });

  it("puts the live timeout back when the settings save fails", async () => {
    backend.handle({
      save_settings: () => {
        throw new Error("settings file is read-only");
      },
    });
    await chooseAutoLock("5");

    // Applied, then restored to the stored default (15) after the save failed.
    expect(timeouts).toEqual([5, 15]);
    expect(currentSettingsView().credentialAutoLockMinutes ?? 15).toBe(15);
    expect(mockedFailure).toHaveBeenCalledTimes(1);
    expect(lastFailure().title).toBe("Couldn't save “Auto-lock timeout”");
    expect(lastFailure().retry).toBeTypeOf("function");
  });
});
