/**
 * OBS-008 / #7017 — every way logs leave the Log Viewer (Save logs, Copy entry,
 * Copy all logs) goes through the shared export redaction: the frontend secret
 * layer, then the backend diagnostics redactor that also masks host names, IP
 * addresses, usernames and home paths. A failed redaction lets nothing out.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { LogViewer } from "./LogViewer";

vi.mock("@/services/api", () => ({
  getLogs: vi.fn(),
  clearLogs: vi.fn(),
  redactDiagnosticText: vi.fn(),
}));

vi.mock("@/services/events", () => ({
  onLogEntry: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({
  onFrontendLog: vi.fn(() => () => {}),
  clearFrontendLogHistory: vi.fn(),
  fireAndForget: vi.fn(),
  frontendWarn: vi.fn(),
  frontendError: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  writeTextFile: vi.fn(),
}));

import { getLogs, redactDiagnosticText } from "@/services/api";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";

const mockedGetLogs = vi.mocked(getLogs);
const mockedSave = vi.mocked(save);
const mockedWrite = vi.mocked(writeTextFile);
const mockedRedact = vi.mocked(redactDiagnosticText);
const mockedCopy = vi.mocked(writeText);

/** Made-up identifiers in the buffered log line; none may leave the app. */
const IDENTIFIERS = {
  userAtHost: "deploy@build-01.corp.example.com",
  ip: "10.20.30.40",
  home: "/Users/alice",
} as const;

/**
 * Stand-in for the backend redactor (`redact_diagnostic_text`), whose real
 * masking is pinned by the Rust tests in `src-tauri/src/commands/diagnostics.rs`.
 */
async function fakeBackendRedact(text: string): Promise<string> {
  return text
    .split(IDENTIFIERS.userAtHost)
    .join("[user]@[host]")
    .split(IDENTIFIERS.ip)
    .join("[ip]")
    .split(IDENTIFIERS.home)
    .join("~");
}

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderViewer(): Promise<void> {
  await act(async () => {
    root.render(<LogViewer isVisible={true} />);
  });
  await flush();
}

async function clickSave(): Promise<void> {
  const saveButton = container.querySelector<HTMLButtonElement>(
    'button[title="Save logs to file"]'
  );
  expect(saveButton).not.toBeNull();
  await act(async () => {
    saveButton?.click();
  });
  await flush();
}

async function copyVia(label: "Copy entry" | "Copy all logs"): Promise<void> {
  const row = container.querySelector(".log-viewer__entry");
  expect(row).not.toBeNull();
  act(() => {
    row!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await flush();
  const item = Array.from(document.querySelectorAll<HTMLElement>("[role='menuitem']")).find((el) =>
    el.textContent?.includes(label)
  );
  expect(item).toBeDefined();
  await act(async () => item!.click());
  await flush();
}

/** The text left the app with every secret and identifier masked. */
function expectMasked(out: string): void {
  expect(out).not.toContain("hunter2");
  expect(out).not.toContain(IDENTIFIERS.userAtHost);
  expect(out).not.toContain(IDENTIFIERS.ip);
  expect(out).not.toContain(IDENTIFIERS.home);
  expect(out).toContain("***redacted***");
  expect(out).toContain("[user]@[host]");
  expect(out).toContain("[ip]");
  expect(out).toContain("~/.ssh/id_ed25519");
}

describe("LogViewer redaction on the way out (OBS-008, #7017)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    mockedGetLogs.mockResolvedValue([
      {
        timestamp: "2026-09-25T06:00:00Z",
        level: "INFO",
        target: "ssh",
        message: `connecting ${IDENTIFIERS.userAtHost} (${IDENTIFIERS.ip}) key ${IDENTIFIERS.home}/.ssh/id_ed25519 password=hunter2`,
      },
    ]);
    mockedRedact.mockImplementation(fakeBackendRedact);
    mockedCopy.mockReset().mockResolvedValue(undefined);
    mockedSave.mockResolvedValue("/tmp/termihub-logs.txt");
    mockedWrite.mockResolvedValue(undefined);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("masks secrets, hosts, IPs, users and home paths when saving logs", async () => {
    await renderViewer();
    await clickSave();

    // The secret layer runs first, so the backend never sees the password.
    expect(mockedRedact).toHaveBeenCalledTimes(1);
    expect(mockedRedact.mock.calls[0][0]).not.toContain("hunter2");
    expect(mockedWrite).toHaveBeenCalledTimes(1);
    expectMasked(mockedWrite.mock.calls[0][1] as string);
  });

  it("masks them when copying one entry", async () => {
    await renderViewer();
    await copyVia("Copy entry");

    expect(mockedCopy).toHaveBeenCalledTimes(1);
    expectMasked(mockedCopy.mock.calls[0][0]);
  });

  it("masks them when copying all logs", async () => {
    await renderViewer();
    await copyVia("Copy all logs");

    expect(mockedCopy).toHaveBeenCalledTimes(1);
    expectMasked(mockedCopy.mock.calls[0][0]);
  });

  it("saves and copies nothing when the backend redaction fails", async () => {
    mockedRedact.mockRejectedValue(new Error("redactor unavailable"));
    await renderViewer();

    await clickSave();
    await copyVia("Copy entry");
    await copyVia("Copy all logs");

    // Never falls back to the partly redacted text, and fails before the
    // save dialog opens.
    expect(mockedSave).not.toHaveBeenCalled();
    expect(mockedWrite).not.toHaveBeenCalled();
    expect(mockedCopy).not.toHaveBeenCalled();
  });
});
