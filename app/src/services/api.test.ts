import { describe, it, expect, vi, beforeEach } from "vitest";
import { flushMacrotask } from "@/test/flushAsync";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

// `sftpDownload` / `sftpUpload` await the terminal `transfer-progress` event
// after the command returns a transferId (#1245). Capture the registered
// listener so tests can drive the lifecycle deterministically.
let transferListener: ((event: { payload: unknown }) => void) | undefined;
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((_event: string, handler: (event: { payload: unknown }) => void) => {
    transferListener = handler;
    return Promise.resolve(() => {
      transferListener = undefined;
    });
  }),
}));

const mockedInvoke = vi.mocked(invoke);

// Import after mock setup
import {
  createTerminal,
  agentSessionSettings,
  createConnection,
  cancelConnecting,
  getConnectionTypes,
  sendInput,
  resizeTerminal,
  setTerminalOutputPaused,
  closeTerminal,
  listSerialPorts,
  listAvailableShells,
  loadConnectionsAndFolders,
  saveConnection,
  deleteConnectionFromBackend,
  saveFolder,
  deleteFolderFromBackend,
  getSettings,
  saveSettings,
  reloadExternalConnections,
  sftpCancelTransfer,
  getHomeDir,
  localListDir,
  localMkdir,
  localDelete,
  localRename,
  localReadFile,
  localReadFileBytes,
  localWriteFile,
  localOpenFolder,
  sessionUploadLocalFile,
  sessionDownloadToLocalFile,
  sessionRealpath,
  sessionCheckWritable,
  sessionWriteFileElevated,
  sessionReadFile,
  sessionWriteFile,
  readPluginFile,
  sessionHasExecCapability,
  sessionFileCapabilities,
  sessionSupportsTransferQueue,
  sessionDownload,
  localCopyStart,
  TransferTerminalError,
  sessionUpload,
  sessionCopyRemote,
  sessionVscodeOpenRemote,
  vscodeAvailable,
  vscodeOpenLocal,
  validateSshKey,
  checkDockerAvailable,
  listDockerContainers,
  listAgentDockerContainers,
  listAgentSerialPorts,
  checkPodmanAvailable,
  detectAgentArch,
  setupRemoteAgent,
  cancelAgentSetup,
  getLogs,
  clearLogs,
  getCredentialStoreStatus,
  unlockCredentialStore,
  lockCredentialStore,
  changeMasterPassword,
  switchCredentialStore,
  resolveCredential,
  storeCredential,
  sessionMonitoringOpen,
} from "./api";
import { holdSessionInput } from "./sessionInputGate";

describe("api service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transferListener = undefined;
  });

  describe("terminal commands", () => {
    it("createConnection invokes with type ID and settings", async () => {
      mockedInvoke.mockResolvedValue("session-456");

      const result = await createConnection("ssh", { host: "pi.local", port: 22 });

      expect(mockedInvoke).toHaveBeenCalledWith("create_connection", {
        typeId: "ssh",
        settings: { host: "pi.local", port: 22 },
        agentId: null,
        connectId: null,
        spawned: false,
        resilientReconnect: false,
      });
      expect(result).toBe("session-456");
    });

    it("createConnection passes agentId when provided", async () => {
      mockedInvoke.mockResolvedValue("session-789");

      const result = await createConnection("local", { shell: "bash" }, "agent-1");

      expect(mockedInvoke).toHaveBeenCalledWith("create_connection", {
        typeId: "local",
        settings: { shell: "bash" },
        agentId: "agent-1",
        connectId: null,
        spawned: false,
        resilientReconnect: false,
      });
      expect(result).toBe("session-789");
    });

    it("createConnection forwards connectId for mid-connect cancellation", async () => {
      mockedInvoke.mockResolvedValue("session-c");

      await createConnection("ssh", { host: "h" }, undefined, "tab-7");

      expect(mockedInvoke).toHaveBeenCalledWith("create_connection", {
        typeId: "ssh",
        settings: { host: "h" },
        agentId: null,
        connectId: "tab-7",
        spawned: false,
        resilientReconnect: false,
      });
    });

    it("createTerminal forwards connectId to create_connection", async () => {
      mockedInvoke.mockResolvedValue("session-c2");
      const config = { type: "ssh", config: { host: "h" } };

      await createTerminal(config, "tab-9");

      expect(mockedInvoke).toHaveBeenCalledWith("create_connection", {
        typeId: "ssh",
        settings: { host: "h" },
        agentId: null,
        connectId: "tab-9",
        spawned: false,
        resilientReconnect: false,
      });
    });

    it("createTerminal forwards spawned to create_connection (#1466)", async () => {
      mockedInvoke.mockResolvedValue("session-spawn");
      const config = { type: "docker", config: { image: "alpine:3" } };

      await createTerminal(config, "tab-s", true);

      expect(mockedInvoke).toHaveBeenCalledWith("create_connection", {
        typeId: "docker",
        settings: { image: "alpine:3" },
        agentId: null,
        connectId: "tab-s",
        spawned: true,
        resilientReconnect: false,
      });
    });

    it("createTerminal forwards resilientReconnect to create_connection (#2439)", async () => {
      mockedInvoke.mockResolvedValue("session-r");
      const config = { type: "ssh", config: { host: "h", resilientReconnect: true } };

      await createTerminal(config, "tab-r", false, true);

      expect(mockedInvoke).toHaveBeenCalledWith("create_connection", {
        typeId: "ssh",
        settings: { host: "h", resilientReconnect: true },
        agentId: null,
        connectId: "tab-r",
        spawned: false,
        resilientReconnect: true,
      });
    });

    it("cancelConnecting invokes cancel_connecting with the connectId", async () => {
      mockedInvoke.mockResolvedValue(true);

      const result = await cancelConnecting("tab-7");

      expect(mockedInvoke).toHaveBeenCalledWith("cancel_connecting", { connectId: "tab-7" });
      expect(result).toBe(true);
    });

    it("getConnectionTypes returns available types", async () => {
      const types = [
        { typeId: "local", displayName: "Local shell", icon: "terminal", settingsSchema: {} },
      ];
      mockedInvoke.mockResolvedValue(types);

      const result = await getConnectionTypes();

      expect(mockedInvoke).toHaveBeenCalledWith("get_connection_types");
      expect(result).toEqual(types);
    });

    it("createTerminal adapter maps local config to create_connection", async () => {
      mockedInvoke.mockResolvedValue("session-123");
      const config = { type: "local", config: { shell: "bash" } };

      const result = await createTerminal(config);

      expect(mockedInvoke).toHaveBeenCalledWith("create_connection", {
        typeId: "local",
        settings: { shell: "bash" },
        agentId: null,
        connectId: null,
        spawned: false,
        resilientReconnect: false,
      });
      expect(result).toBe("session-123");
    });

    it("createTerminal adapter maps remote-session config to create_connection with agentId", async () => {
      mockedInvoke.mockResolvedValue("session-remote");
      const config = {
        type: "remote-session",
        config: {
          agentId: "agent-1",
          sessionType: "shell",
          shell: "/bin/bash",
          persistent: false,
        },
      };

      const result = await createTerminal(config);

      expect(mockedInvoke).toHaveBeenCalledWith("create_connection", {
        typeId: "shell",
        settings: { shell: "/bin/bash", persistent: false },
        agentId: "agent-1",
        connectId: null,
        spawned: false,
        resilientReconnect: false,
      });
      expect(result).toBe("session-remote");
    });

    it("an ad-hoc agent serial tab opens its port as `port`, the key the agent reads (#6970)", async () => {
      // Exactly the tab config the agent's "New serial session" menu builds.
      mockedInvoke.mockResolvedValue("session-serial");
      const config = {
        type: "remote-session",
        config: {
          agentId: "agent-1",
          sessionType: "serial",
          port: "/dev/ttyUSB0",
          persistent: false,
        },
      };

      await createTerminal(config);

      expect(mockedInvoke).toHaveBeenCalledWith("create_connection", {
        typeId: "serial",
        settings: { port: "/dev/ttyUSB0", persistent: false },
        agentId: "agent-1",
        connectId: null,
        spawned: false,
        resilientReconnect: false,
      });
    });

    it("a tab config still carrying `serialPort` is sent as `port` (#6970)", async () => {
      mockedInvoke.mockResolvedValue("session-serial");
      const config = {
        type: "remote-session",
        config: {
          agentId: "agent-1",
          sessionType: "serial",
          serialPort: "/dev/ttyUSB0",
          persistent: false,
        },
      };

      await createTerminal(config);

      expect(mockedInvoke).toHaveBeenCalledWith(
        "create_connection",
        expect.objectContaining({ settings: { port: "/dev/ttyUSB0", persistent: false } })
      );
    });

    it("agentSessionSettings keeps a set `port` and leaves other session types alone (#6970)", () => {
      expect(
        agentSessionSettings("serial", { port: "/dev/ttyUSB1", serialPort: "/dev/ttyUSB0" })
      ).toEqual({ port: "/dev/ttyUSB1" });
      expect(agentSessionSettings("serial", { port: "", serialPort: "/dev/ttyUSB0" })).toEqual({
        port: "/dev/ttyUSB0",
      });
      expect(agentSessionSettings("serial", { baudRate: 9600 })).toEqual({ baudRate: 9600 });
      const shell = { shell: "bash", serialPort: "x" };
      expect(agentSessionSettings("shell", shell)).toBe(shell);
    });

    it("createTerminal forwards resilientReconnect on the remote-session (agent) path (#2476)", async () => {
      // The agent path used to DROP resilientReconnect (create_connection was called
      // with only agentId + connectId), so the backend never saw it for an agent
      // session and could not retain the request for the reconnect redrive. It is
      // now threaded through — never spawn-origin, so `spawned` stays false.
      mockedInvoke.mockResolvedValue("session-agent-resilient");
      const config = {
        type: "remote-session",
        config: {
          agentId: "agent-9",
          sessionType: "shell",
          shell: "/bin/bash",
          persistent: false,
        },
      };

      await createTerminal(config, "tab-agent", false, true);

      expect(mockedInvoke).toHaveBeenCalledWith("create_connection", {
        typeId: "shell",
        settings: { shell: "/bin/bash", persistent: false },
        agentId: "agent-9",
        connectId: "tab-agent",
        spawned: false,
        resilientReconnect: true,
      });
    });

    it("sendInput waits while the session's input is held (#4942)", async () => {
      mockedInvoke.mockResolvedValue(undefined);
      const release = holdSessionInput("session-held", "resize");

      const sent = sendInput("session-held", "x");
      await Promise.resolve();
      expect(mockedInvoke).not.toHaveBeenCalledWith("send_input", expect.anything());

      release();
      await sent;
      expect(mockedInvoke).toHaveBeenCalledWith("send_input", {
        sessionId: "session-held",
        data: "x",
      });
    });

    it("sendInput invokes with session ID and data", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await sendInput("session-1", "ls -la\n");

      expect(mockedInvoke).toHaveBeenCalledWith("send_input", {
        sessionId: "session-1",
        data: "ls -la\n",
      });
    });

    it("resizeTerminal invokes with session ID, cols, and rows", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await resizeTerminal("session-1", 120, 40);

      expect(mockedInvoke).toHaveBeenCalledWith("resize_terminal", {
        sessionId: "session-1",
        cols: 120,
        rows: 40,
      });
    });

    it("setTerminalOutputPaused invokes with session ID and paused flag", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await setTerminalOutputPaused("session-1", true);

      expect(mockedInvoke).toHaveBeenCalledWith("set_terminal_output_paused", {
        sessionId: "session-1",
        paused: true,
      });
    });

    it("closeTerminal invokes with session ID (non-kill close by default)", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await closeTerminal("session-1");

      expect(mockedInvoke).toHaveBeenCalledWith("close_terminal", {
        sessionId: "session-1",
        intentional: false,
      });
    });

    it("closeTerminal forwards the intentional kill-intent flag (#2439)", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await closeTerminal("session-1", true);

      expect(mockedInvoke).toHaveBeenCalledWith("close_terminal", {
        sessionId: "session-1",
        intentional: true,
      });
    });

    it("listSerialPorts returns port names", async () => {
      mockedInvoke.mockResolvedValue(["/dev/ttyUSB0", "/dev/ttyACM0"]);

      const result = await listSerialPorts();

      expect(mockedInvoke).toHaveBeenCalledWith("list_serial_ports");
      expect(result).toEqual(["/dev/ttyUSB0", "/dev/ttyACM0"]);
    });

    it("listAvailableShells returns shell types", async () => {
      mockedInvoke.mockResolvedValue(["zsh", "bash"]);

      const result = await listAvailableShells();

      expect(mockedInvoke).toHaveBeenCalledWith("list_available_shells");
      expect(result).toEqual(["zsh", "bash"]);
    });
  });

  describe("connection persistence commands", () => {
    it("loadConnectionsAndFolders returns connection data", async () => {
      const data = { connections: [], folders: [], agents: [], externalErrors: [] };
      mockedInvoke.mockResolvedValue(data);

      const result = await loadConnectionsAndFolders();

      expect(mockedInvoke).toHaveBeenCalledWith("load_connections_and_folders");
      expect(result).toEqual(data);
    });

    it("saveConnection invokes with connection object", async () => {
      mockedInvoke.mockResolvedValue(undefined);
      const connection = {
        id: "conn-1",
        name: "Test",
        config: { type: "local", config: { shell: "bash" } },
        folderId: null,
      };

      await saveConnection(connection);

      expect(mockedInvoke).toHaveBeenCalledWith("save_connection", { connection });
    });

    it("deleteConnectionFromBackend invokes with ID", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await deleteConnectionFromBackend("conn-1");

      expect(mockedInvoke).toHaveBeenCalledWith("delete_connection", {
        id: "conn-1",
        sourceFile: null,
      });
    });

    it("saveFolder invokes with folder object", async () => {
      mockedInvoke.mockResolvedValue(undefined);
      const folder = { id: "folder-1", name: "Test", parentId: null, isExpanded: true };

      await saveFolder(folder);

      expect(mockedInvoke).toHaveBeenCalledWith("save_folder", { folder });
    });

    it("deleteFolderFromBackend invokes with ID", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await deleteFolderFromBackend("folder-1");

      expect(mockedInvoke).toHaveBeenCalledWith("delete_folder", { id: "folder-1" });
    });
  });

  describe("settings commands", () => {
    it("getSettings returns settings object", async () => {
      const settings = {
        version: "1",
        externalConnectionFiles: [],
        powerMonitoringEnabled: true,
        fileBrowserEnabled: true,
      };
      mockedInvoke.mockResolvedValue(settings);

      const result = await getSettings();

      expect(mockedInvoke).toHaveBeenCalledWith("get_settings");
      expect(result).toEqual(settings);
    });

    it("saveSettings invokes with settings object", async () => {
      mockedInvoke.mockResolvedValue(undefined);
      const settings = {
        version: "1",
        externalConnectionFiles: [],
        powerMonitoringEnabled: true,
        fileBrowserEnabled: true,
      };

      await saveSettings(settings);

      expect(mockedInvoke).toHaveBeenCalledWith("save_settings", { settings });
    });

    it("reloadExternalConnections returns sources", async () => {
      const sources = [
        { filePath: "/test", name: "Test", folders: [], connections: [], error: null },
      ];
      mockedInvoke.mockResolvedValue(sources);

      const result = await reloadExternalConnections();

      expect(mockedInvoke).toHaveBeenCalledWith("reload_external_connections");
      expect(result).toEqual(sources);
    });
  });

  // The standalone UUID `sftp_*` session commands (open/close/list/stat/…/
  // download/upload/…) were retired in #2314; SSH file browsing/editing/transfer
  // now goes through the `session_*` path (see "session-scoped SFTP advanced
  // commands" below). Only the shared, protocol-agnostic transfer cancellation
  // remains under the `sftp` name.
  describe("SFTP transfer cancellation", () => {
    it("sftpCancelTransfer invokes with the transfer id", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await sftpCancelTransfer("transfer-9");

      expect(mockedInvoke).toHaveBeenCalledWith("sftp_cancel_transfer", {
        transferId: "transfer-9",
      });
    });
  });

  // Session-path mirrors of the SFTP advanced ops (#2312/#2383), the frontend
  // half of the #2307 convergence (#2313). Each must invoke its `session_*`
  // command with the same camelCase arg shape as its `sftp_*` twin so an SSH
  // session id can drive the file browser / editor without a separate
  // `SftpManager` session.
  describe("session-scoped SFTP advanced commands", () => {
    // Wait until `awaitTransfer` has registered its `transfer-progress`
    // listener (it does so after a dynamic import), then emit `payload`.
    const fireWhenListening = async (payload: unknown) => {
      for (let i = 0; i < 50 && !transferListener; i++) {
        await flushMacrotask();
      }
      if (!transferListener) throw new Error("transfer listener never registered");
      transferListener({ payload });
    };

    it("sessionRealpath invokes with session ID and path", async () => {
      mockedInvoke.mockResolvedValue("/home/pi");

      const result = await sessionRealpath("ssh-1", ".");

      expect(mockedInvoke).toHaveBeenCalledWith("session_realpath", {
        sessionId: "ssh-1",
        path: ".",
      });
      expect(result).toBe("/home/pi");
    });

    it("sessionCheckWritable invokes with session ID and remote path", async () => {
      mockedInvoke.mockResolvedValue("writable");

      const result = await sessionCheckWritable("ssh-1", "/etc/hosts");

      expect(mockedInvoke).toHaveBeenCalledWith("session_check_writable", {
        sessionId: "ssh-1",
        remotePath: "/etc/hosts",
      });
      expect(result).toBe("writable");
    });

    it("sessionWriteFileElevated invokes with session ID, path, content and sudo password", async () => {
      mockedInvoke.mockResolvedValue({ kind: "success" });

      const result = await sessionWriteFileElevated("ssh-1", "/etc/hosts", "127.0.0.1 x", "pw");

      expect(mockedInvoke).toHaveBeenCalledWith("session_write_file_elevated", {
        sessionId: "ssh-1",
        remotePath: "/etc/hosts",
        content: "127.0.0.1 x",
        sudoPassword: "pw",
      });
      expect(result).toEqual({ kind: "success" });
    });

    it("sessionHasExecCapability invokes with session ID", async () => {
      mockedInvoke.mockResolvedValue(true);

      const result = await sessionHasExecCapability("ssh-1");

      expect(mockedInvoke).toHaveBeenCalledWith("session_has_exec_capability", {
        sessionId: "ssh-1",
      });
      expect(result).toBe(true);
    });

    it("sessionFileCapabilities invokes with session ID", async () => {
      const ops = { permissions: true, owner: true, symlink: true };
      mockedInvoke.mockResolvedValue(ops);

      const result = await sessionFileCapabilities("agent-ssh-1");

      expect(mockedInvoke).toHaveBeenCalledWith("session_file_capabilities", {
        sessionId: "agent-ssh-1",
      });
      expect(result).toEqual(ops);
    });

    it("sessionSupportsTransferQueue invokes with session ID", async () => {
      mockedInvoke.mockResolvedValue(true);

      const result = await sessionSupportsTransferQueue("ftp-1");

      expect(mockedInvoke).toHaveBeenCalledWith("session_supports_transfer_queue", {
        sessionId: "ftp-1",
      });
      expect(result).toBe(true);
    });

    it("sessionDownload invokes with correct params and returns bytes on the done event", async () => {
      mockedInvoke.mockResolvedValue("transfer-s1");

      const pending = sessionDownload("ssh-1", "/remote/file.txt", "/local/file.txt", false);
      await fireWhenListening({
        transferId: "transfer-s1",
        phase: "done",
        transferred: 4096,
      });

      const result = await pending;
      expect(mockedInvoke).toHaveBeenCalledWith("session_download", {
        sessionId: "ssh-1",
        remotePath: "/remote/file.txt",
        localPath: "/local/file.txt",
        overwrite: false,
      });
      expect(result).toBe(4096);
    });

    it("sessionDownload fires onRegistered with the transfer id before completion", async () => {
      mockedInvoke.mockResolvedValue("transfer-seed-s");
      const onRegistered = vi.fn();

      const pending = sessionDownload(
        "ssh-1",
        "/remote/file.txt",
        "/local/file.txt",
        false,
        onRegistered
      );
      // onRegistered fires from the command's synchronous return, ahead of the event.
      await flushMacrotask();
      expect(onRegistered).toHaveBeenCalledWith("transfer-seed-s");

      await fireWhenListening({ transferId: "transfer-seed-s", phase: "done", transferred: 1 });
      await pending;
    });

    it("sessionUpload invokes with correct params and returns bytes on the done event", async () => {
      mockedInvoke.mockResolvedValue("transfer-s2");

      const pending = sessionUpload("ssh-1", "/local/file.txt", "/remote/file.txt", true);
      await fireWhenListening({
        transferId: "transfer-s2",
        phase: "done",
        transferred: 8192,
      });

      const result = await pending;
      expect(mockedInvoke).toHaveBeenCalledWith("session_upload", {
        sessionId: "ssh-1",
        localPath: "/local/file.txt",
        remotePath: "/remote/file.txt",
        overwrite: true,
      });
      expect(result).toBe(8192);
    });

    it("sessionDownload rejects when the transfer errors", async () => {
      mockedInvoke.mockResolvedValue("transfer-s3");

      const pending = sessionDownload("ssh-1", "/remote/file.txt", "/local/file.txt", false);
      await fireWhenListening({
        transferId: "transfer-s3",
        phase: "error",
        message: "boom",
      });

      await expect(pending).rejects.toThrow("boom");
    });

    // #4922: a tiny file on a fast backend (an agent's ranged slices) settles
    // before the start command returns. The listener must already be live then,
    // or the `done` event is lost and the awaiting folder paste hangs forever.
    const settlesBeforeReturn = (transferId: string) =>
      mockedInvoke.mockImplementation(async () => {
        transferListener?.({ payload: { transferId, phase: "done", transferred: 7 } });
        return transferId;
      });

    it("sessionDownload never misses a transfer that settles before the command returns", async () => {
      settlesBeforeReturn("fast-dl");

      await expect(
        sessionDownload("agent-1", "/r/nested.txt", "/l/nested.txt", false)
      ).resolves.toBe(7);
      expect(transferListener).toBeUndefined();
    });

    it("sessionUpload never misses a transfer that settles before the command returns", async () => {
      settlesBeforeReturn("fast-ul");

      await expect(sessionUpload("agent-1", "/l/top.txt", "/r/top.txt", false)).resolves.toBe(7);
      expect(transferListener).toBeUndefined();
    });

    it("sessionCopyRemote never misses a transfer that settles before the command returns", async () => {
      settlesBeforeReturn("fast-cp");

      await expect(
        sessionCopyRemote("a-1", "/x/top.txt", "b-1", "/y/top.txt", false)
      ).resolves.toBe(7);
      expect(transferListener).toBeUndefined();
    });

    it("sessionCopyRemote forwards the confirmed-Replace flag (#7743)", async () => {
      settlesBeforeReturn("fast-cp");

      await sessionCopyRemote("a-1", "/x/top.txt", "b-1", "/y/top.txt", true);

      expect(mockedInvoke).toHaveBeenCalledWith("session_copy_remote", {
        srcSession: "a-1",
        srcPath: "/x/top.txt",
        dstSession: "b-1",
        dstPath: "/y/top.txt",
        overwrite: true,
      });
    });

    it("sessionDownload stops listening when the start command fails", async () => {
      mockedInvoke.mockRejectedValue(new Error("no such session"));

      await expect(sessionDownload("gone", "/r/f", "/l/f", false)).rejects.toThrow(
        "no such session"
      );
      expect(transferListener).toBeUndefined();
    });

    it("sessionVscodeOpenRemote invokes with session ID and remote path", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await sessionVscodeOpenRemote("ssh-1", "/remote/file.txt");

      expect(mockedInvoke).toHaveBeenCalledWith("session_vscode_open_remote", {
        sessionId: "ssh-1",
        remotePath: "/remote/file.txt",
      });
    });
  });

  describe("local filesystem commands", () => {
    it("getHomeDir returns home directory path", async () => {
      mockedInvoke.mockResolvedValue("/Users/testuser");

      const result = await getHomeDir();

      expect(mockedInvoke).toHaveBeenCalledWith("get_home_dir");
      expect(result).toBe("/Users/testuser");
    });

    it("localListDir invokes with path", async () => {
      const entries = [
        {
          name: "file.txt",
          path: "/home/file.txt",
          isDirectory: false,
          size: 50,
          modified: "2024-01-01",
          permissions: null,
        },
      ];
      mockedInvoke.mockResolvedValue(entries);

      const result = await localListDir("/home");

      expect(mockedInvoke).toHaveBeenCalledWith("local_list_dir", { path: "/home" });
      expect(result).toEqual(entries);
    });

    it("localListDir addresses an entry with raw bytes by its raw address (#7842)", async () => {
      const raw = {
        name: "caf\uFFFD",
        path: "/home/caf\uFFFD",
        isDirectory: true,
        size: 0,
        modified: "2024-01-01",
        permissions: null,
        undecodableName: true,
        rawPath: "L2hvbWUvY2Fm6Q",
      };
      const twin = { ...raw, undecodableName: undefined, rawPath: undefined };
      mockedInvoke.mockResolvedValue([raw, twin]);

      const [first, second] = await localListDir("/home");

      expect(first.path).toBe("\u0000raw:L2hvbWUvY2Fm6Q");
      expect(second.path).toBe("/home/caf\uFFFD");
    });

    it("localMkdir invokes with path", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await localMkdir("/home/newdir");

      expect(mockedInvoke).toHaveBeenCalledWith("local_mkdir", { path: "/home/newdir" });
    });

    it("localDelete invokes with path and isDirectory flag", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await localDelete("/home/file.txt", false);

      expect(mockedInvoke).toHaveBeenCalledWith("local_delete", {
        path: "/home/file.txt",
        isDirectory: false,
      });
    });

    it("localRename invokes with old and new paths", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await localRename("/home/old.txt", "/home/new.txt");

      expect(mockedInvoke).toHaveBeenCalledWith("local_rename", {
        oldPath: "/home/old.txt",
        newPath: "/home/new.txt",
      });
    });

    it("localReadFile invokes with path and returns content", async () => {
      mockedInvoke.mockResolvedValue("file content");

      const result = await localReadFile("/home/file.txt");

      expect(mockedInvoke).toHaveBeenCalledWith("local_read_file", { path: "/home/file.txt" });
      expect(result).toBe("file content");
    });

    it("localReadFileBytes decodes the base64 bytes the backend sends", async () => {
      mockedInvoke.mockResolvedValue(btoa(String.fromCharCode(0xef, 0xbb, 0xbf, 0x61, 0x00)));

      const result = await localReadFileBytes("/home/file.bin");

      expect(mockedInvoke).toHaveBeenCalledWith("local_read_file_bytes", {
        path: "/home/file.bin",
      });
      expect(Array.from(result)).toEqual([0xef, 0xbb, 0xbf, 0x61, 0x00]);
    });

    it("localWriteFile invokes with path and content", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await localWriteFile("/home/file.txt", "new content");

      expect(mockedInvoke).toHaveBeenCalledWith("local_write_file", {
        path: "/home/file.txt",
        content: "new content",
      });
    });

    it("localOpenFolder invokes the validated backend command (#3115)", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await localOpenFolder("/home/projects");

      expect(mockedInvoke).toHaveBeenCalledWith("local_open_folder", { path: "/home/projects" });
    });

    it("sessionUploadLocalFile sends only paths, never file bytes (#3115)", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await sessionUploadLocalFile("s1", "/home/a.bin", "/srv/a.bin", false);

      expect(mockedInvoke).toHaveBeenCalledWith("session_upload_local_file", {
        sessionId: "s1",
        localPath: "/home/a.bin",
        remotePath: "/srv/a.bin",
        overwrite: false,
      });
    });

    it("sessionDownloadToLocalFile sends only paths, never file bytes (#3115)", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await sessionDownloadToLocalFile("s1", "/srv/b.bin", "/home/b.bin", true);

      expect(mockedInvoke).toHaveBeenCalledWith("session_download_to_local_file", {
        sessionId: "s1",
        remotePath: "/srv/b.bin",
        localPath: "/home/b.bin",
        overwrite: true,
      });
    });
  });

  describe("VS Code integration", () => {
    it("vscodeAvailable returns boolean", async () => {
      mockedInvoke.mockResolvedValue(false);

      const result = await vscodeAvailable();

      expect(mockedInvoke).toHaveBeenCalledWith("vscode_available");
      expect(result).toBe(false);
    });

    it("vscodeOpenLocal invokes with path", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await vscodeOpenLocal("/home/file.txt");

      expect(mockedInvoke).toHaveBeenCalledWith("vscode_open_local", { path: "/home/file.txt" });
    });
  });

  describe("SSH key validation", () => {
    it("validateSshKey invokes with path and returns validation result", async () => {
      const validation = {
        status: "valid",
        message: "OpenSSH private key detected.",
        keyType: "OpenSSH",
      };
      mockedInvoke.mockResolvedValue(validation);

      const result = await validateSshKey("/home/user/.ssh/id_ed25519");

      expect(mockedInvoke).toHaveBeenCalledWith("validate_ssh_key", {
        path: "/home/user/.ssh/id_ed25519",
      });
      expect(result).toEqual(validation);
    });

    it("validateSshKey returns warning for public key", async () => {
      const validation = {
        status: "warning",
        message: "This looks like a public key (.pub).",
        keyType: "",
      };
      mockedInvoke.mockResolvedValue(validation);

      const result = await validateSshKey("/home/user/.ssh/id_ed25519.pub");

      expect(result.status).toBe("warning");
    });

    it("validateSshKey returns error for missing file", async () => {
      const validation = {
        status: "error",
        message: "File not found.",
        keyType: "",
      };
      mockedInvoke.mockResolvedValue(validation);

      const result = await validateSshKey("/nonexistent/key");

      expect(result.status).toBe("error");
    });
  });

  describe("docker commands", () => {
    it("checkDockerAvailable invokes correct command", async () => {
      mockedInvoke.mockResolvedValue(true);

      const result = await checkDockerAvailable();

      expect(mockedInvoke).toHaveBeenCalledWith("check_docker_available");
      expect(result).toBe(true);
    });

    it("checkDockerAvailable returns false when unavailable", async () => {
      mockedInvoke.mockResolvedValue(false);

      const result = await checkDockerAvailable();

      expect(result).toBe(false);
    });

    it("listDockerContainers passes the runtime to the command", async () => {
      const containers = [
        { id: "abc", name: "web", image: "nginx", state: "running", status: "Up", running: true },
      ];
      mockedInvoke.mockResolvedValue(containers);

      const result = await listDockerContainers("podman");

      expect(mockedInvoke).toHaveBeenCalledWith("list_docker_containers", { runtime: "podman" });
      expect(result).toEqual(containers);
    });

    it("listDockerContainers sends a null runtime when unset", async () => {
      mockedInvoke.mockResolvedValue([]);

      await listDockerContainers();

      expect(mockedInvoke).toHaveBeenCalledWith("list_docker_containers", { runtime: null });
    });

    it("listAgentDockerContainers forwards the agent id and runtime (#3424)", async () => {
      const reply = { supported: true, containers: [] };
      mockedInvoke.mockResolvedValue(reply);

      const result = await listAgentDockerContainers("agent-1", "docker");

      expect(mockedInvoke).toHaveBeenCalledWith("list_agent_docker_containers", {
        agentId: "agent-1",
        runtime: "docker",
      });
      expect(result).toEqual(reply);
    });

    it("listAgentDockerContainers sends a null runtime when unset (#3424)", async () => {
      mockedInvoke.mockResolvedValue({ supported: false, containers: [] });

      await listAgentDockerContainers("agent-1");

      expect(mockedInvoke).toHaveBeenCalledWith("list_agent_docker_containers", {
        agentId: "agent-1",
        runtime: null,
      });
    });
  });

  describe("agent serial ports", () => {
    it("listAgentSerialPorts forwards the agent id (#5069)", async () => {
      const reply = { supported: true, ports: ["/dev/ttyUSB0"] };
      mockedInvoke.mockResolvedValue(reply);

      const result = await listAgentSerialPorts("agent-1");

      expect(mockedInvoke).toHaveBeenCalledWith("list_agent_serial_ports", { agentId: "agent-1" });
      expect(result).toEqual(reply);
    });
  });

  describe("podman commands", () => {
    it("checkPodmanAvailable invokes correct command", async () => {
      mockedInvoke.mockResolvedValue(true);

      const result = await checkPodmanAvailable();

      expect(mockedInvoke).toHaveBeenCalledWith("check_podman_available");
      expect(result).toBe(true);
    });

    it("checkPodmanAvailable returns false when unavailable", async () => {
      mockedInvoke.mockResolvedValue(false);

      const result = await checkPodmanAvailable();

      expect(result).toBe(false);
    });
  });

  describe("agent setup commands", () => {
    it("detectAgentArch invokes with correct parameters", async () => {
      const base =
        "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-";
      const archInfo = {
        arch: "aarch64",
        os: "Linux",
        archSuffix: "linux-arm64",
        downloadBaseUrl: base,
        downloadUrl: `${base}linux-arm64`,
      };
      mockedInvoke.mockResolvedValue(archInfo);
      const config = {
        host: "pi.local",
        port: 22,
        username: "pi",
        authMethod: "key" as const,
      };

      const result = await detectAgentArch(config);

      expect(mockedInvoke).toHaveBeenCalledWith("detect_agent_arch", {
        config,
      });
      expect(result.arch).toBe("aarch64");
      expect(result.archSuffix).toBe("linux-arm64");
    });

    it("detectAgentArch returns null fields for unsupported arch", async () => {
      mockedInvoke.mockResolvedValue({
        arch: "mips",
        os: "Linux",
        archSuffix: null,
        downloadBaseUrl:
          "https://github.com/armaxri/termiHub/releases/download/dev-latest/termihub-agent-",
        downloadUrl: null,
      });

      const result = await detectAgentArch({
        host: "host",
        port: 22,
        username: "user",
        authMethod: "key",
      });

      expect(result.archSuffix).toBeNull();
      expect(result.downloadUrl).toBeNull();
    });

    it("setupRemoteAgent invokes with github download source", async () => {
      mockedInvoke.mockResolvedValue({ sessionId: "setup-123" });
      const config = {
        host: "pi.local",
        port: 22,
        username: "pi",
        authMethod: "key" as const,
      };
      const setupConfig = {
        binarySource: { type: "githubDownload" as const },
        remoteOs: "Linux",
        remoteArch: "aarch64",
        remotePath: "/usr/local/bin/termihub-agent",
        allowArchMismatch: false,
      };

      const result = await setupRemoteAgent("agent-1", config, setupConfig);

      expect(mockedInvoke).toHaveBeenCalledWith("setup_remote_agent", {
        agentId: "agent-1",
        config,
        setupConfig,
      });
      expect(result.sessionId).toBe("setup-123");
    });

    it("setupRemoteAgent invokes with local file source", async () => {
      mockedInvoke.mockResolvedValue({ sessionId: "setup-456" });
      const config = {
        host: "pi.local",
        port: 22,
        username: "pi",
        authMethod: "key" as const,
      };
      const setupConfig = {
        binarySource: { type: "localFile" as const, path: "/tmp/agent" },
        remoteOs: "Linux",
        remoteArch: "x86_64",
        allowArchMismatch: false,
      };

      const result = await setupRemoteAgent("agent-1", config, setupConfig);

      expect(result.sessionId).toBe("setup-456");
    });

    it("setupRemoteAgent propagates errors", async () => {
      mockedInvoke.mockRejectedValue("Binary not found");

      await expect(
        setupRemoteAgent(
          "agent-1",
          {
            host: "pi.local",
            port: 22,
            username: "pi",
            authMethod: "password",
          },
          {
            binarySource: { type: "githubDownload" },
            remoteOs: "Linux",
            remoteArch: "x86_64",
            allowArchMismatch: false,
          }
        )
      ).rejects.toEqual("Binary not found");
    });

    it("cancelAgentSetup invokes cancel_agent_setup with the agentId", async () => {
      mockedInvoke.mockResolvedValue(true);

      const result = await cancelAgentSetup("agent-1");

      expect(mockedInvoke).toHaveBeenCalledWith("cancel_agent_setup", { agentId: "agent-1" });
      expect(result).toBe(true);
    });

    it("cancelAgentSetup returns false when no run is in flight", async () => {
      mockedInvoke.mockResolvedValue(false);

      const result = await cancelAgentSetup("agent-2");

      expect(result).toBe(false);
    });
  });

  describe("log commands", () => {
    it("getLogs invokes with count and returns entries", async () => {
      const entries = [
        { timestamp: "12:00:00.000", level: "INFO", target: "test", message: "hello" },
      ];
      mockedInvoke.mockResolvedValue(entries);

      const result = await getLogs(100);

      expect(mockedInvoke).toHaveBeenCalledWith("get_logs", { count: 100 });
      expect(result).toEqual(entries);
    });

    it("clearLogs invokes correct command", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await clearLogs();

      expect(mockedInvoke).toHaveBeenCalledWith("clear_logs");
    });
  });

  describe("credential store commands", () => {
    it("getCredentialStoreStatus returns status info", async () => {
      const status = {
        mode: "master_password",
        status: "unlocked",
      };
      mockedInvoke.mockResolvedValue(status);

      const result = await getCredentialStoreStatus();

      expect(mockedInvoke).toHaveBeenCalledWith("get_credential_store_status");
      expect(result).toEqual(status);
    });

    it("unlockCredentialStore invokes with password", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await unlockCredentialStore("my-password");

      expect(mockedInvoke).toHaveBeenCalledWith("unlock_credential_store", {
        password: "my-password",
      });
    });

    it("lockCredentialStore invokes correct command", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await lockCredentialStore();

      expect(mockedInvoke).toHaveBeenCalledWith("lock_credential_store");
    });

    it("changeMasterPassword invokes with current and new password", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await changeMasterPassword("old-pass", "new-pass");

      expect(mockedInvoke).toHaveBeenCalledWith("change_master_password", {
        currentPassword: "old-pass",
        newPassword: "new-pass",
      });
    });

    it("switchCredentialStore invokes with mode and optional master password", async () => {
      const result = { migratedCount: 3, warnings: [] };
      mockedInvoke.mockResolvedValue(result);

      const switchResult = await switchCredentialStore("master_password", "my-pass");

      expect(mockedInvoke).toHaveBeenCalledWith("switch_credential_store", {
        newMode: "master_password",
        masterPassword: "my-pass",
      });
      expect(switchResult).toEqual(result);
    });

    it("switchCredentialStore sends null when no master password", async () => {
      mockedInvoke.mockResolvedValue({ migratedCount: 0, warnings: [] });

      await switchCredentialStore("none");

      expect(mockedInvoke).toHaveBeenCalledWith("switch_credential_store", {
        newMode: "none",
        masterPassword: null,
      });
    });

    it("resolveCredential returns stored password", async () => {
      mockedInvoke.mockResolvedValue("my-secret");

      const result = await resolveCredential("conn-1", "password");

      expect(mockedInvoke).toHaveBeenCalledWith("resolve_credential", {
        connectionId: "conn-1",
        credentialType: "password",
        sourceFile: null,
      });
      expect(result).toBe("my-secret");
    });

    it("resolveCredential returns null when not found", async () => {
      mockedInvoke.mockResolvedValue(null);

      const result = await resolveCredential("conn-1", "password");

      expect(mockedInvoke).toHaveBeenCalledWith("resolve_credential", {
        connectionId: "conn-1",
        credentialType: "password",
        sourceFile: null,
      });
      expect(result).toBeNull();
    });

    it("resolveCredential supports key_passphrase type", async () => {
      mockedInvoke.mockResolvedValue("key-pass");

      const result = await resolveCredential("conn-2", "key_passphrase");

      expect(mockedInvoke).toHaveBeenCalledWith("resolve_credential", {
        connectionId: "conn-2",
        credentialType: "key_passphrase",
        sourceFile: null,
      });
      expect(result).toBe("key-pass");
    });

    it("scopes credential commands by the connection's file (#3591)", async () => {
      mockedInvoke.mockResolvedValue(null);

      await storeCredential("x", "password", "secret", "/team/conns.json");
      await resolveCredential("x", "password", "/team/conns.json");

      const scope = {
        connectionId: "x",
        credentialType: "password",
        sourceFile: "/team/conns.json",
      };
      expect(mockedInvoke).toHaveBeenCalledWith("store_credential", { ...scope, value: "secret" });
      expect(mockedInvoke).toHaveBeenCalledWith("resolve_credential", scope);
    });
  });

  describe("session monitoring run-location (#2593)", () => {
    beforeEach(() => {
      mockedInvoke.mockReset();
      mockedInvoke.mockResolvedValue(undefined);
    });

    it("forwards an agent run-location to session_monitoring_open", async () => {
      await sessionMonitoringOpen("sess-1", "host-a", 2000, {
        kind: "agent",
        agentId: "build",
      });

      expect(mockedInvoke).toHaveBeenCalledWith("session_monitoring_open", {
        sessionId: "sess-1",
        host: "host-a",
        intervalMs: 2000,
        runLocation: { kind: "agent", agentId: "build" },
      });
    });

    it("omits the run-location by default (This computer preserved)", async () => {
      await sessionMonitoringOpen("sess-2", "host-b", 5000);

      expect(mockedInvoke).toHaveBeenCalledWith("session_monitoring_open", {
        sessionId: "sess-2",
        host: "host-b",
        intervalMs: 5000,
        runLocation: undefined,
      });
    });
  });

  // File bytes cross IPC as a compact base64 string rather than a JSON
  // number-array (~4x wire bloat + per-byte array allocation). The wrappers
  // encode/decode at the boundary so callers still deal in raw bytes; the
  // round-trip must be byte-exact for arbitrary bytes, including high bytes
  // (>127) and non-UTF8 sequences.
  describe("file bytes base64 IPC", () => {
    beforeEach(() => {
      mockedInvoke.mockReset();
    });

    // Includes 0x00, boundary 0x7f, high bytes 0x80/0xfe/0xff, and 0xc0 (an
    // invalid UTF-8 lead byte) — base64 must carry them all untouched.
    const bytes = new Uint8Array([0x00, 0x41, 0x7f, 0x80, 0xc0, 0xfe, 0xff]);
    const b64 = btoa(String.fromCharCode(...bytes));

    it("sessionReadFile decodes the backend base64 string to the exact bytes", async () => {
      mockedInvoke.mockResolvedValue(b64);

      const result = await sessionReadFile("docker-1", "/remote/file.bin");

      expect(mockedInvoke).toHaveBeenCalledWith("session_read_file", {
        sessionId: "docker-1",
        path: "/remote/file.bin",
      });
      expect(result).toBeInstanceOf(Uint8Array);
      expect(Array.from(result)).toEqual(Array.from(bytes));
    });

    it("sessionReadFile decodes an empty file (empty string) to zero bytes", async () => {
      mockedInvoke.mockResolvedValue("");

      const result = await sessionReadFile("docker-1", "/remote/empty");

      expect(result).toBeInstanceOf(Uint8Array);
      expect(result.length).toBe(0);
    });

    it("sessionWriteFile encodes bytes to base64 (byte-exact round trip)", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await sessionWriteFile("docker-1", "/remote/file.bin", bytes, false);

      const call = mockedInvoke.mock.calls.find((c) => c[0] === "session_write_file");
      expect(call).toBeDefined();
      const arg = call![1] as { sessionId: string; path: string; data: string };
      expect(arg.sessionId).toBe("docker-1");
      expect(arg.path).toBe("/remote/file.bin");
      // Wire form is a compact base64 string, not a JSON number-array.
      expect(typeof arg.data).toBe("string");
      expect(arg.data).toBe(b64);
      // Decoding the wire string yields the original bytes.
      const decoded = Uint8Array.from(atob(arg.data), (ch) => ch.charCodeAt(0));
      expect(Array.from(decoded)).toEqual(Array.from(bytes));
    });

    it("sessionWriteFile also accepts a plain number[] and round-trips it", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await sessionWriteFile("docker-1", "/remote/file.bin", Array.from(bytes), false);

      const call = mockedInvoke.mock.calls.find((c) => c[0] === "session_write_file");
      const arg = call![1] as { data: string };
      expect(arg.data).toBe(b64);
    });

    it("sessionWriteFile forwards whether it may replace a file (#7743)", async () => {
      mockedInvoke.mockResolvedValue(undefined);

      await sessionWriteFile("docker-1", "/remote/file.bin", bytes, true);

      const call = mockedInvoke.mock.calls.find((c) => c[0] === "session_write_file");
      expect((call![1] as { overwrite: boolean }).overwrite).toBe(true);
    });

    it("readPluginFile decodes the backend base64 string to the exact bytes", async () => {
      mockedInvoke.mockResolvedValue(b64);

      const result = await readPluginFile("theme-x", "theme.json");

      expect(mockedInvoke).toHaveBeenCalledWith("read_plugin_file", {
        id: "theme-x",
        path: "theme.json",
      });
      expect(Array.from(result)).toEqual(Array.from(bytes));
    });
  });

  // Queued local copies (#3567).
  describe("localCopyStart", () => {
    it("resolves false without waiting when the backend copied directly", async () => {
      mockedInvoke.mockResolvedValue({ queued: [], skipped: [] });
      const onRegistered = vi.fn();

      await expect(
        localCopyStart("/a/small.txt", "/b/small.txt", false, onRegistered)
      ).resolves.toBe(false);
      expect(mockedInvoke).toHaveBeenCalledWith("local_copy_start", {
        srcPath: "/a/small.txt",
        destPath: "/b/small.txt",
        overwrite: false,
      });
      expect(onRegistered).not.toHaveBeenCalled();
      expect(transferListener).toBeUndefined();
    });

    it("never misses a copy that settles before the command returns", async () => {
      // The listener is live before the command runs, so a `done` emitted while
      // it is still in flight is kept and settles the copy.
      mockedInvoke.mockImplementation(async () => {
        transferListener?.({
          payload: { transferId: "local-1", phase: "done", transferred: 9_000_000 },
        });
        return { queued: [{ transferId: "local-1", srcPath: "/a/big.iso" }], skipped: [] };
      });
      const onRegistered = vi.fn();

      await expect(localCopyStart("/a/big.iso", "/b/big.iso", false, onRegistered)).resolves.toBe(
        true
      );
      expect(onRegistered).toHaveBeenCalledWith("local-1", "/a/big.iso");
      expect(transferListener).toBeUndefined();
    });

    it("rejects with a TransferTerminalError when the queued copy is cancelled", async () => {
      mockedInvoke.mockResolvedValue({
        queued: [{ transferId: "local-2", srcPath: "/a/big.iso" }],
        skipped: [],
      });

      const pending = localCopyStart("/a/big.iso", "/b/big.iso", false);
      for (let i = 0; i < 50 && !mockedInvoke.mock.calls.length; i++) {
        await flushMacrotask();
      }
      await flushMacrotask();
      transferListener?.({ payload: { transferId: "other", phase: "done", transferred: 1 } });
      transferListener?.({ payload: { transferId: "local-2", phase: "cancelled" } });

      await expect(pending).rejects.toBeInstanceOf(TransferTerminalError);
    });

    // Folder copies queue each large file as its own row (#3605).
    it("seeds one row per queued file of a folder and waits for all of them", async () => {
      mockedInvoke.mockResolvedValue({
        queued: [
          { transferId: "f-1", srcPath: "/a/dir/one.iso" },
          { transferId: "f-2", srcPath: "/a/dir/sub/two.iso" },
        ],
        skipped: [],
      });
      const onRegistered = vi.fn();

      let settled = false;
      const pending = localCopyStart("/a/dir", "/b/dir", false, onRegistered).then((tracked) => {
        settled = true;
        return tracked;
      });
      for (let i = 0; i < 50 && onRegistered.mock.calls.length < 2; i++) {
        await flushMacrotask();
      }
      expect(onRegistered.mock.calls).toEqual([
        ["f-1", "/a/dir/one.iso"],
        ["f-2", "/a/dir/sub/two.iso"],
      ]);

      transferListener?.({ payload: { transferId: "f-1", phase: "done", transferred: 1 } });
      await flushMacrotask();
      expect(settled).toBe(false);
      transferListener?.({ payload: { transferId: "f-2", phase: "done", transferred: 1 } });

      await expect(pending).resolves.toBe(true);
    });

    it("rejects once every file settled when one file of a folder is cancelled", async () => {
      mockedInvoke.mockResolvedValue({
        queued: [
          { transferId: "c-1", srcPath: "/a/dir/one.iso" },
          { transferId: "c-2", srcPath: "/a/dir/two.iso" },
        ],
        skipped: [],
      });

      const pending = localCopyStart("/a/dir", "/b/dir", false);
      for (let i = 0; i < 50 && !mockedInvoke.mock.calls.length; i++) {
        await flushMacrotask();
      }
      await flushMacrotask();
      // The backend cancels the folder's other files along with it.
      transferListener?.({ payload: { transferId: "c-2", phase: "cancelled" } });
      transferListener?.({ payload: { transferId: "c-1", phase: "cancelled" } });

      await expect(pending).rejects.toBeInstanceOf(TransferTerminalError);
    });

    it("reports a folder's skipped special files", async () => {
      mockedInvoke.mockResolvedValue({ queued: [], skipped: ["run/app.sock"] });
      const onSkipped = vi.fn();

      await expect(localCopyStart("/a/dir", "/b/dir", false, undefined, onSkipped)).resolves.toBe(
        false
      );

      expect(onSkipped).toHaveBeenCalledWith(["run/app.sock"]);
    });

    it("does not report skipped items when there are none", async () => {
      mockedInvoke.mockResolvedValue({ queued: [], skipped: [] });
      const onSkipped = vi.fn();

      await localCopyStart("/a/dir", "/b/dir", false, undefined, onSkipped);

      expect(onSkipped).not.toHaveBeenCalled();
    });
  });
});
