import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { redactDiagnosticText } from "@/services/api";
import { MASKED_IDENTIFIERS_NOTE } from "@/utils/exportRedaction";
import { MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { CrashFallback, KEEPS_FAILING_AFTER } from "./CrashFallback";

vi.mock("@/services/api", () => ({ redactDiagnosticText: vi.fn() }));
vi.mock("@/hooks/useAppInfo", () => ({
  loadAppInfo: () =>
    Promise.resolve({
      version: "0.1.0",
      gitHash: "abc1234",
      isDev: false,
      buildBranch: "main",
      buildCommitTime: null,
    }),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendError: vi.fn(), frontendLog: vi.fn() }));

const mockedRedact = vi.mocked(redactDiagnosticText);
const mockedWriteText = vi.mocked(writeText);

let container: HTMLDivElement;
let root: Root;

const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** A crash whose message and stack carry a host, an IP, a user and a password. */
function leakyError(): Error {
  const error = new Error("ssh alice@prod-db.example.com (10.0.0.7) failed: password=hunter2");
  error.stack = `Error: ${error.message}\n    at /Users/alice/termihub/src/Panel.tsx:12:3`;
  return error;
}

function renderFallback(props: Partial<Parameters<typeof CrashFallback>[0]> = {}) {
  const onAction = vi.fn();
  const onReport = vi.fn();
  const onExport = vi.fn();
  act(() => {
    root.render(
      <CrashFallback
        title="The Connections sidebar crashed"
        hint="Your sessions and panels are still running."
        error={leakyError()}
        componentStack={"\n    at ConnectionList\n    at Sidebar"}
        action={{ label: "Retry", icon: null, onClick: onAction }}
        onReport={onReport}
        onExportDiagnostics={onExport}
        {...props}
      />
    );
  });
  return { onAction, onReport, onExport };
}

async function clickCopy(): Promise<void> {
  await act(async () => {
    byId("crash-fallback-copy")!.click();
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mockedRedact.mockReset();
  mockedRedact.mockImplementation(async (text) =>
    text
      .split("alice")
      .join("<user>")
      .split("prod-db.example.com")
      .join("<host>")
      .split("10.0.0.7")
      .join("<ip>")
  );
  mockedWriteText.mockReset();
  mockedWriteText.mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CrashFallback (#7018)", () => {
  it("names what crashed, says what still works and offers every action", () => {
    const { onAction, onReport, onExport } = renderFallback();

    const screen = byId("crash-fallback")!;
    expect(screen.getAttribute("role")).toBe("alert");
    expect(screen.textContent).toContain("The Connections sidebar crashed");
    expect(byId("crash-fallback-hint")!.textContent).toBe(
      "Your sessions and panels are still running."
    );
    expect(byId("crash-fallback-copy")!.textContent).toContain("Copy error details");

    byId("crash-fallback-action")!.click();
    byId("crash-fallback-report")!.click();
    byId("crash-fallback-export")!.click();
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onReport).toHaveBeenCalledTimes(1);
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it("hands the crash to Report a problem, so the report includes it (#9372)", () => {
    const error = leakyError();
    const { onReport } = renderFallback({ error });
    byId("crash-fallback-report")!.click();
    expect(onReport).toHaveBeenCalledWith({
      title: "The Connections sidebar crashed",
      error,
      componentStack: "\n    at ConnectionList\n    at Sidebar",
    });
  });

  it("keeps the stack behind a closed 'Show technical details' disclosure", () => {
    renderFallback();
    const details = byId("crash-fallback-details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")!.textContent).toBe("Show technical details");
    expect(details.textContent).toContain("Panel.tsx:12:3");
    expect(details.textContent).toContain("at ConnectionList");
  });

  it("hides Report and Export when no handler is given", () => {
    renderFallback({ onReport: undefined, onExportDiagnostics: undefined });
    expect(byId("crash-fallback-report")).toBeNull();
    expect(byId("crash-fallback-export")).toBeNull();
  });

  it("copies the details only after the shared export redaction", async () => {
    renderFallback();
    await clickCopy();

    expect(mockedRedact).toHaveBeenCalledTimes(1);
    // The frontend secret layer ran before the backend pass.
    expect(mockedRedact.mock.calls[0][0]).not.toContain("hunter2");
    expect(mockedWriteText).toHaveBeenCalledTimes(1);
    const copied = mockedWriteText.mock.calls[0][0];
    expect(copied).toContain("The Connections sidebar crashed");
    // The same build-info block every screen shows and copies (#7020).
    expect(copied).toContain("Version: v0.1.0\nBuild: abc1234");
    expect(copied).toContain("OS: ");
    expect(copied).toContain("Component stack:");
    for (const leak of ["alice", "prod-db.example.com", "10.0.0.7", "hunter2"]) {
      expect(copied).not.toContain(leak);
    }
    expect(byId("crash-fallback-copy-status")!.textContent).toContain(MASKED_IDENTIFIERS_NOTE);
  });

  it("copies nothing when redaction fails, and says so in place", async () => {
    mockedRedact.mockRejectedValue(new Error("redactor unavailable"));
    renderFallback();
    await clickCopy();

    expect(mockedWriteText).not.toHaveBeenCalled();
    const status = byId("crash-fallback-copy-status")!;
    expect(status.getAttribute("data-kind")).toBe("error");
    expect(status.textContent).toContain("Nothing was copied");
  });

  it("tells a clipboard failure apart from a redaction failure", async () => {
    mockedWriteText.mockRejectedValue(new Error("clipboard busy"));
    renderFallback();
    await clickCopy();

    expect(byId("crash-fallback-copy-status")!.textContent).toContain(
      "Couldn't copy the details: clipboard busy"
    );
  });

  it(`switches to the keeps-failing hint after ${KEEPS_FAILING_AFTER} failed retries`, () => {
    renderFallback({ failedRetries: KEEPS_FAILING_AFTER - 1 });
    expect(byId("crash-fallback-hint")!.textContent).toBe(
      "Your sessions and panels are still running."
    );

    renderFallback({ failedRetries: KEEPS_FAILING_AFTER });
    expect(byId("crash-fallback-hint")!.textContent).toBe(
      "This keeps failing: report it, then close the tab."
    );

    renderFallback({ failedRetries: KEEPS_FAILING_AFTER, keepsFailingHint: "Switch views." });
    expect(byId("crash-fallback-hint")!.textContent).toBe("Switch views.");
  });

  it.each(["page", "region", "dialog"] as const)(
    "marks the keeps-failing hint as an escalation with the warning glyph at %s size (#9398)",
    (size) => {
      renderFallback({ size, failedRetries: KEEPS_FAILING_AFTER - 1 });
      const firstHint = byId("crash-fallback-hint")!;
      expect(firstHint.dataset.keepsFailing).toBeUndefined();
      expect(firstHint.querySelector("svg")).toBeNull();

      renderFallback({ size, failedRetries: KEEPS_FAILING_AFTER });
      const hint = byId("crash-fallback-hint")!;
      expect(hint.dataset.keepsFailing).toBe("true");
      const glyph = hint.querySelector("svg")!;
      expect(glyph.classList.contains(MEANING_TONE_CLASS.warning)).toBe(true);
      expect(glyph.getAttribute("aria-hidden")).toBe("true");
      expect(hint.textContent).toBe("This keeps failing: report it, then close the tab.");
    }
  );

  it("offers the keeps-failing action only once the crash keeps failing (#9371)", () => {
    const onSkip = vi.fn();
    const keepsFailingAction = {
      label: "Reload without reopening tabs",
      icon: null,
      onClick: onSkip,
    };
    renderFallback({ failedRetries: KEEPS_FAILING_AFTER - 1, keepsFailingAction });
    expect(byId("crash-fallback-keeps-failing-action")).toBeNull();

    renderFallback({ failedRetries: KEEPS_FAILING_AFTER, keepsFailingAction });
    const button = byId("crash-fallback-keeps-failing-action")!;
    expect(button.textContent).toBe("Reload without reopening tabs");
    act(() => button.click());
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it("does not repeat its title inside a dialog whose title already names the crash", () => {
    renderFallback({ size: "dialog" });
    expect(container.querySelector("h2")).toBeNull();
  });
});
