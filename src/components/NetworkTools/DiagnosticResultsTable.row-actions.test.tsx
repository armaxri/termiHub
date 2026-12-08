/**
 * Result rows lead somewhere (#6833): a row with actions opens them on
 * right-click and from its "More actions" button, and an action opens the tool
 * or a new connection prefilled with the row's host.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

const openNetworkDiagnosticTab = vi.fn();
const openConnectionEditorTab = vi.fn();
vi.mock("@/store/appStore", () => ({
  useAppStore: (select: (s: object) => unknown) =>
    select({ openNetworkDiagnosticTab, openConnectionEditorTab }),
}));

import { hostRowActions, portScanRowActions } from "@/utils/networkToolActions";
import { DiagnosticResultsTable } from "./DiagnosticResultsTable";

let container: HTMLDivElement;
let root: Root;

const COLUMNS = [
  { key: "host", label: "Host" },
  { key: "port", label: "Port" },
];
const ROWS = [
  { host: "10.0.0.5", port: 22, state: "open" },
  { host: "10.0.0.6", port: 80, state: "closed" },
];

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function renderTable(withActions = true) {
  act(() =>
    root.render(
      <DiagnosticResultsTable
        columns={COLUMNS}
        rows={ROWS.map(({ host, port }) => ({ host, port }))}
        rowTestIdPrefix="port-scanner-result"
        rowActions={
          withActions
            ? (i) => portScanRowActions(ROWS[i].host, ROWS[i].port, ROWS[i].state)
            : undefined
        }
        rowLabel={(i) => `${ROWS[i].host} port ${ROWS[i].port}`}
      />
    )
  );
}

function rightClick(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })
    );
  });
}

function select(testId: string) {
  const item = q(testId)!;
  act(() => {
    item.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    item.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    item.click();
  });
}

describe("DiagnosticResultsTable — row actions (#6833)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("opens the row's actions on right-click", () => {
    renderTable();
    rightClick(q("port-scanner-result-0")!);
    expect(q("row-menu-port-scanner-result")).not.toBeNull();
    const items = Array.from(document.querySelectorAll('[role="menuitem"]')).map(
      (el) => el.textContent
    );
    expect(items).toEqual([
      "Scan this port again",
      "Ping this host",
      "New SSH connection to this host",
    ]);
  });

  it("offers each row only its own actions", () => {
    renderTable();
    rightClick(q("port-scanner-result-1")!);
    expect(q("row-action-port-scanner-result-new-ssh")).toBeNull();
    expect(q("row-action-port-scanner-result-ping")).not.toBeNull();
  });

  it("opens the same menu from the row's named actions button", () => {
    renderTable();
    const button = q("row-actions-port-scanner-result-0")!;
    expect(button.getAttribute("aria-label")).toBe("Actions for 10.0.0.5 port 22");
    act(() => button.click());
    expect(q("row-action-port-scanner-result-scan-again")).not.toBeNull();
  });

  it("pings the row's host under the tool's tab rules", () => {
    renderTable();
    rightClick(q("port-scanner-result-0")!);
    select("row-action-port-scanner-result-ping");
    expect(openNetworkDiagnosticTab).toHaveBeenCalledWith("ping", "10.0.0.5", undefined, undefined);
  });

  it("scans the row's port again", () => {
    renderTable();
    rightClick(q("port-scanner-result-1")!);
    select("row-action-port-scanner-result-scan-again");
    expect(openNetworkDiagnosticTab).toHaveBeenCalledWith(
      "port-scanner",
      "10.0.0.6",
      undefined,
      "80"
    );
  });

  it("opens a new SSH connection prefilled with the host and port", () => {
    renderTable();
    rightClick(q("port-scanner-result-0")!);
    select("row-action-port-scanner-result-new-ssh");
    expect(openConnectionEditorTab).toHaveBeenCalledWith("new", null, undefined, {
      typeId: "ssh",
      settings: { host: "10.0.0.5", port: 22 },
    });
  });

  it("adds no actions column or menu without row actions", () => {
    renderTable(false);
    expect(container.querySelectorAll("th")).toHaveLength(2);
    rightClick(q("port-scanner-result-0")!);
    expect(q("row-menu-port-scanner-result")).toBeNull();
  });

  it("shows no menu for a row without actions", () => {
    act(() =>
      root.render(
        <DiagnosticResultsTable
          columns={COLUMNS}
          rows={[{ host: "", port: 1 }]}
          rowTestIdPrefix="ping-sweep-result"
          rowActions={() => hostRowActions("")}
        />
      )
    );
    expect(q("row-actions-ping-sweep-result-0")).toBeNull();
    rightClick(q("ping-sweep-result-0")!);
    expect(q("row-menu-ping-sweep-result")).toBeNull();
  });
});
