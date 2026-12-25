/**
 * Settings ▸ Passwords list of connections with a saved secret (#6965): built
 * from key names only, with Forget behind a confirmation.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend, type FakeBackend } from "@/test/fakeBackend";
import { useAppStore } from "@/store/appStore";
import type { SavedSecretOwner } from "@/types/generated/SavedSecretOwner";
import {
  SavedConnectionSecretsSettings,
  savedForLabel,
  savedKindsLabel,
} from "./SavedConnectionSecretsSettings";

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), failure: vi.fn() },
  };
});

import { toast } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";

const OWNERS: SavedSecretOwner[] = [
  { ownerId: "conn-b", name: "Bastion", kinds: ["keyPassphrase", "field"] },
  { ownerId: "conn-a", name: "Web", kinds: ["password"] },
  { ownerId: "gone-1", name: null, kinds: ["password"] },
];

let container: HTMLDivElement;
let root: Root;
let backend: FakeBackend;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render() {
  act(() => root.render(<SavedConnectionSecretsSettings />));
  await flush();
}

async function click(testId: string) {
  await act(async () => (query(testId) as HTMLButtonElement).click());
  await flush();
}

describe("SavedConnectionSecretsSettings (#6965)", () => {
  let owners: SavedSecretOwner[] | null;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    owners = [...OWNERS];
    useAppStore.setState({
      credentialStoreStatus: { mode: "os_keychain", status: "unlocked" },
      requestUnlock: vi.fn().mockResolvedValue(true),
    });
    backend = fakeBackend({
      list_saved_secret_owners: () => owners,
      forget_saved_secrets: ({ ownerId }) => {
        const before = owners?.length ?? 0;
        owners = (owners ?? []).filter((o) => o.ownerId !== ownerId);
        return before - owners.length;
      },
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("lists every connection with a saved secret, by name and kind", async () => {
    await render();

    expect(query("saved-connection-secrets-count")?.textContent).toContain(
      "Saved for 3 connections"
    );
    expect(query("saved-connection-secret-conn-b")?.textContent).toContain("Bastion");
    expect(query("saved-connection-secret-conn-b")?.textContent).toContain(
      "Key passphrase · Other secrets"
    );
    expect(query("saved-connection-secret-gone-1")?.textContent).toContain("Unknown connection");
    // Listing never reads a secret.
    expect(backend.callsTo("forget_saved_secrets")).toEqual([]);
  });

  it("forgets one connection's secrets after confirming, and drops its row", async () => {
    await render();

    await click("saved-connection-secret-forget-conn-a");
    await click("saved-connection-secret-forget-confirm");

    expect(backend.callsTo("forget_saved_secrets")).toEqual([{ ownerId: "conn-a" }]);
    expect(query("saved-connection-secret-conn-a")).toBeNull();
    expect(query("saved-connection-secrets-count")?.textContent).toContain(
      "Saved for 2 connections"
    );
  });

  it("forgets nothing when the confirmation is canceled", async () => {
    await render();

    await click("saved-connection-secret-forget-conn-a");
    await click("saved-connection-secret-forget-cancel");

    expect(backend.callsTo("forget_saved_secrets")).toEqual([]);
    expect(query("saved-connection-secret-conn-a")).toBeTruthy();
  });

  it("says why a forget failed", async () => {
    backend.handle({
      forget_saved_secrets: () => {
        throw new Error("store is locked");
      },
    });
    await render();

    await click("saved-connection-secret-forget-conn-a");
    await click("saved-connection-secret-forget-confirm");

    expect(vi.mocked(toast.failure)).toHaveBeenCalledTimes(1);
    const shown = vi.mocked(toast.failure).mock.calls[0][0];
    expect(shown.title).toBe("Couldn't forget the saved secrets of “Web”");
    expect(errorMessage(shown.reason)).toContain("store is locked");
    expect(query("saved-connection-secret-conn-a")).toBeTruthy();
  });

  it("offers to unlock while the store cannot list its keys", async () => {
    owners = null;
    await render();

    expect(query("saved-connection-secrets-locked")).toBeTruthy();
    expect(query("saved-connection-secrets-list")).toBeNull();
  });

  it("says when no connection has a saved secret", async () => {
    owners = [];
    await render();

    expect(query("saved-connection-secrets-empty")).toBeTruthy();
  });

  it("shows nothing with credential storage off", async () => {
    useAppStore.setState({ credentialStoreStatus: { mode: "none", status: "unlocked" } });
    await render();

    expect(query("saved-connection-secrets")).toBeNull();
    expect(backend.callsTo("list_saved_secret_owners")).toEqual([]);
  });
});

describe("saved secret labels", () => {
  it("names the kinds and the count", () => {
    expect(savedKindsLabel(["password", "sudoPassword"])).toBe("Password · Sudo password");
    expect(savedForLabel(1)).toBe("Saved for 1 connection");
    expect(savedForLabel(2)).toBe("Saved for 2 connections");
  });
});
