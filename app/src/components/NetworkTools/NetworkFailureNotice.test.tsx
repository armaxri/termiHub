/**
 * Every network failure has one look (#8348): the shared inline notice with
 * the toned failure octagon. Covers the notice itself, a past run's error in
 * the run detail dialog and the unknown-tool fallback (the HTTP monitor's
 * error is covered in `HttpMonitorPanel.ipc-error.test.tsx`).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type { NetworkToolRun } from "@/types/network";
import type { NetworkDiagnosticMeta } from "@/types/terminal";

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./NetworkToolRunLocation", () => ({ NetworkToolRunLocation: () => <div /> }));

import { NetworkFailureNotice } from "./NetworkFailureNotice";
import { NetworkRunDetailDialog } from "./NetworkRunDetailDialog";
import { NetworkDiagnosticPanel } from "./NetworkDiagnosticPanel";

const failedRun: NetworkToolRun = {
  id: "ping-1",
  tool: "ping",
  params: { host: "example.com" },
  runLocation: { kind: "thisComputer" },
  startedAt: "2026-09-26T10:00:00Z",
  endedAt: "2026-09-26T10:00:04Z",
  status: "error",
  summary: "failed",
  error: "Host unreachable: no route",
};

let container: HTMLDivElement;
let root: Root;

/** Expect `el` to be the shared failure notice: an alert, inline, failure-toned, the octagon. */
function expectFailureNotice(el: Element | null) {
  expect(el).not.toBeNull();
  expect(el!.classList.contains("network-error")).toBe(true);
  expect(el!.getAttribute("role")).toBe("alert");
  expect(el!.querySelector(".ui-pane-notice--inline.ui-pane-notice--error")).not.toBeNull();
  expect(el!.querySelector('[data-icon="failure"]')).not.toBeNull();
}

describe("NetworkFailureNotice (#8348)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("draws a failure as the toned octagon on the inline notice", () => {
    act(() => {
      root.render(
        <NetworkFailureNotice heading="It failed" data-testid="n" className="extra">
          <p>why</p>
        </NetworkFailureNotice>
      );
    });
    const notice = container.querySelector('[data-testid="n"]');
    expectFailureNotice(notice);
    expect(notice!.classList.contains("extra")).toBe(true);
    expect(notice!.querySelector(".network-error__heading")?.textContent).toBe("It failed");
    expect(notice!.textContent).toContain("why");
  });

  it("draws a limit as the toned warning triangle", () => {
    act(() => {
      root.render(<NetworkFailureNotice heading="Limited" warning data-testid="n" />);
    });
    const notice = container.querySelector('[data-testid="n"]')!;
    expect(notice.querySelector(".ui-pane-notice--warning")).not.toBeNull();
    expect(notice.querySelector('[data-icon="warning"]')).not.toBeNull();
    expect(notice.querySelector('[data-icon="failure"]')).toBeNull();
  });

  it("shows a past run's error on the shared notice in the run detail dialog", () => {
    act(() => {
      root.render(
        withTooltip(<NetworkRunDetailDialog run={failedRun} agentNames={{}} onClose={vi.fn()} />)
      );
    });
    const notice = document.body.querySelector('[data-testid="network-run-detail-error"]');
    expectFailureNotice(notice);
    // The tool panel's copy for the same failure (#8435), the raw text behind Details.
    expect(notice!.querySelector(".network-error__heading")?.textContent).toBe("Host unreachable");
    expect(notice!.querySelector(".network-error__text")?.textContent).toBe(
      "Run a traceroute to see where the path stops."
    );
    expect(notice!.querySelector(".network-error__raw")?.textContent).toBe(
      "Host unreachable: no route"
    );
    expect(document.body.querySelector(".network-panel__error")).toBeNull();
  });

  it("shows no notice for a run that did not fail", () => {
    act(() => {
      root.render(
        withTooltip(
          <NetworkRunDetailDialog
            run={{ ...failedRun, status: "completed", error: undefined }}
            agentNames={{}}
            onClose={vi.fn()}
          />
        )
      );
    });
    expect(document.body.querySelector('[data-testid="network-run-detail-error"]')).toBeNull();
  });

  it("shows the unknown-tool fallback on the shared notice", () => {
    act(() => {
      root.render(
        withTooltip(
          <NetworkDiagnosticPanel
            tabId="tab-1"
            meta={{ tool: "teleport" } as unknown as NetworkDiagnosticMeta}
            isVisible
          />
        )
      );
    });
    const notice = container.querySelector('[data-testid="network-unknown-tool"]');
    expectFailureNotice(notice);
    expect(notice!.querySelector(".network-error__heading")?.textContent).toBe(
      "This tool is not available"
    );
    expect(notice!.querySelector(".network-error__text")?.textContent).toBe(
      "Unknown tool: teleport"
    );
    expect(container.querySelector(".network-panel__error")).toBeNull();
  });
});
