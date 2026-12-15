/**
 * Tests for {@link passwordReentry} — inline password re-entry for VNC/RDP and
 * FTP tabs (#5377).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { storeCredential } from "@/services/api";
import { ensureCredentialStoreUnlocked } from "@/utils/ensureCredentialStoreUnlocked";
import { setConnectionsViewForTest } from "@/store/connectionsBridge";
import { useAppStore } from "@/store/appStore";
import { activeTreeTabs } from "@/store/layoutSelectors";
import type { SavedConnection } from "@/types/connection";
import {
  graphicalConnectFailed,
  graphicalConnectSucceeded,
} from "@/utils/graphicalSecretOnceConnected";
import { passwordReentryTarget, reconnectGraphicalWithPassword } from "./passwordReentry";

vi.mock("@/services/api", () => ({
  storeCredential: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/utils/ensureCredentialStoreUnlocked", () => ({
  ensureCredentialStoreUnlocked: vi.fn(() => Promise.resolve(true)),
}));

const mockedStore = vi.mocked(storeCredential);
const mockedUnlock = vi.mocked(ensureCredentialStoreUnlocked);

const SAVED = {
  id: "Lab/Desk",
  name: "Desk",
  config: { type: "rdp", config: {} },
  sourceFile: "/team.json",
} as unknown as SavedConnection;

const RDP = {
  type: "rdp",
  config: {
    host: "desk.lan",
    username: "ada",
    domain: "CORP",
    password: "old",
    savePassword: true,
  },
};

const VNC = { type: "vnc", config: { host: "desk.lan", username: "ada", password: "old" } };

function addRdpTab(connectionId?: string): string {
  return useAppStore
    .getState()
    .addTab("Desk", "rdp", RDP, { contentType: "remote-desktop", connectionId });
}

function tabSettings(tabId: string): Record<string, unknown> {
  const tab = activeTreeTabs(useAppStore.getState()).find((t) => t.id === tabId);
  return tab?.config.config as Record<string, unknown>;
}

function tabPassword(tabId: string): unknown {
  return tabSettings(tabId).password;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedUnlock.mockResolvedValue(true);
  useAppStore.setState(useAppStore.getInitialState());
  setConnectionsViewForTest({ folders: [], connections: [SAVED] });
});

describe("passwordReentryTarget", () => {
  it("is a password target carrying host, user and the Save default", () => {
    expect(passwordReentryTarget(RDP, "Lab/Desk", true)).toEqual({
      authMethod: "password",
      host: "desk.lan",
      username: "ada",
      keyPath: "",
      agentHosted: false,
      credentialId: "Lab/Desk",
      saveDefault: true,
      identity: { domain: "CORP" },
    });
  });

  it("offers the user name and domain for RDP only (#6933)", () => {
    expect(passwordReentryTarget(VNC, "Lab/Desk", true)).not.toHaveProperty("identity");
    const noDomain = { type: "rdp", config: { host: "h", username: "u" } };
    expect(passwordReentryTarget(noDomain, undefined, true)?.identity).toEqual({ domain: "" });
  });

  it("offers no Save for an unsaved tab, an unknown id, or when saving is off", () => {
    expect(passwordReentryTarget(RDP, undefined, true)?.credentialId).toBeNull();
    expect(passwordReentryTarget(RDP, "Gone/x", true)?.credentialId).toBeNull();
    expect(passwordReentryTarget(RDP, "Lab/Desk", false)?.credentialId).toBeNull();
  });

  it("is null without a config", () => {
    expect(passwordReentryTarget(undefined, "Lab/Desk", true)).toBeNull();
  });
});

describe("reconnectGraphicalWithPassword", () => {
  it("puts the password on the tab and reconnects", async () => {
    const tabId = addRdpTab("Lab/Desk");
    const reconnect = vi.fn();
    const target = passwordReentryTarget(RDP, "Lab/Desk", true)!;
    const ok = await reconnectGraphicalWithPassword(
      tabId,
      target,
      { secret: "new", save: false },
      reconnect
    );
    expect(ok).toBe(true);
    expect(tabPassword(tabId)).toBe("new");
    expect(reconnect).toHaveBeenCalledOnce();
    expect(mockedStore).not.toHaveBeenCalled();
  });

  it("saves only once the reconnect succeeds", async () => {
    const tabId = addRdpTab("Lab/Desk");
    const target = passwordReentryTarget(RDP, "Lab/Desk", true)!;
    await reconnectGraphicalWithPassword(tabId, target, { secret: "new", save: true }, vi.fn());
    expect(mockedStore).not.toHaveBeenCalled();
    graphicalConnectSucceeded(tabId);
    await flush();
    expect(mockedStore).toHaveBeenCalledWith("Lab/Desk", "password", "new", "/team.json");
  });

  it("never saves a password the server rejects again", async () => {
    const tabId = addRdpTab("Lab/Desk");
    const target = passwordReentryTarget(RDP, "Lab/Desk", true)!;
    await reconnectGraphicalWithPassword(tabId, target, { secret: "typo", save: true }, vi.fn());
    graphicalConnectFailed(tabId);
    graphicalConnectSucceeded(tabId);
    await flush();
    expect(mockedStore).not.toHaveBeenCalled();
  });

  it("still reconnects, unsaved, when the store unlock is declined", async () => {
    mockedUnlock.mockResolvedValueOnce(false);
    const tabId = addRdpTab("Lab/Desk");
    const reconnect = vi.fn();
    const target = passwordReentryTarget(RDP, "Lab/Desk", true)!;
    const ok = await reconnectGraphicalWithPassword(
      tabId,
      target,
      { secret: "new", save: true },
      reconnect
    );
    expect(ok).toBe(false);
    expect(reconnect).toHaveBeenCalledOnce();
    graphicalConnectSucceeded(tabId);
    await flush();
    expect(mockedStore).not.toHaveBeenCalled();
  });
});

describe("reconnectGraphicalWithPassword — user name and domain (#6933)", () => {
  let updateConnection: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    updateConnection = vi.fn(() => Promise.resolve("Lab/Desk"));
    useAppStore.setState({ updateConnection } as never);
    setConnectionsViewForTest({
      folders: [],
      connections: [
        {
          ...SAVED,
          config: { type: "rdp", config: { host: "desk.lan", username: "ada", domain: "CORP" } },
        } as SavedConnection,
      ],
    });
  });

  it("puts the edited user name and domain on the tab with the password", async () => {
    const tabId = addRdpTab("Lab/Desk");
    const target = passwordReentryTarget(RDP, "Lab/Desk", true)!;
    await reconnectGraphicalWithPassword(
      tabId,
      target,
      { secret: "new", save: false, username: "ada.l", domain: "" },
      vi.fn()
    );
    expect(tabSettings(tabId)).toMatchObject({ username: "ada.l", domain: "", password: "new" });
  });

  it("saves a changed user name and domain to the connection only once signed in", async () => {
    const tabId = addRdpTab("Lab/Desk");
    const target = passwordReentryTarget(RDP, "Lab/Desk", true)!;
    await reconnectGraphicalWithPassword(
      tabId,
      target,
      { secret: "new", save: false, username: "ada.l", domain: "LAB" },
      vi.fn()
    );
    expect(updateConnection).not.toHaveBeenCalled();
    graphicalConnectSucceeded(tabId);
    await flush();
    expect(updateConnection).toHaveBeenCalledOnce();
    const saved = updateConnection.mock.calls[0][0] as SavedConnection;
    const settings = saved.config.config as Record<string, unknown>;
    expect(settings).toMatchObject({ host: "desk.lan", username: "ada.l", domain: "LAB" });
    // The password never goes to the saved connection.
    expect(settings).not.toHaveProperty("password");
    // Save was unticked: the password is not written to the credential store.
    expect(mockedStore).not.toHaveBeenCalled();
  });

  it("writes both the identity and, with Save ticked, the password", async () => {
    const tabId = addRdpTab("Lab/Desk");
    const target = passwordReentryTarget(RDP, "Lab/Desk", true)!;
    await reconnectGraphicalWithPassword(
      tabId,
      target,
      { secret: "new", save: true, username: "ada", domain: "LAB" },
      vi.fn()
    );
    graphicalConnectSucceeded(tabId);
    await flush();
    const settings = (updateConnection.mock.calls[0][0] as SavedConnection).config.config;
    expect(settings).toMatchObject({ username: "ada", domain: "LAB" });
    expect(mockedStore).toHaveBeenCalledWith("Lab/Desk", "password", "new", "/team.json");
  });

  it("never saves an identity the server rejects again", async () => {
    const tabId = addRdpTab("Lab/Desk");
    const target = passwordReentryTarget(RDP, "Lab/Desk", true)!;
    await reconnectGraphicalWithPassword(
      tabId,
      target,
      { secret: "new", save: true, username: "typo", domain: "CORP" },
      vi.fn()
    );
    graphicalConnectFailed(tabId);
    await flush();
    expect(updateConnection).not.toHaveBeenCalled();
    expect(mockedStore).not.toHaveBeenCalled();
  });

  it("leaves the saved connection alone when the user name and domain are unchanged", async () => {
    const tabId = addRdpTab("Lab/Desk");
    const target = passwordReentryTarget(RDP, "Lab/Desk", true)!;
    await reconnectGraphicalWithPassword(
      tabId,
      target,
      { secret: "new", save: false, username: "ada", domain: "CORP" },
      vi.fn()
    );
    graphicalConnectSucceeded(tabId);
    await flush();
    expect(updateConnection).not.toHaveBeenCalled();
  });

  it("an unsaved tab uses the new identity for this attempt only", async () => {
    const tabId = addRdpTab();
    const target = passwordReentryTarget(RDP, undefined, true)!;
    await reconnectGraphicalWithPassword(
      tabId,
      target,
      { secret: "new", save: false, username: "ada.l", domain: "LAB" },
      vi.fn()
    );
    graphicalConnectSucceeded(tabId);
    await flush();
    expect(tabSettings(tabId)).toMatchObject({ username: "ada.l", domain: "LAB" });
    expect(updateConnection).not.toHaveBeenCalled();
  });
});
