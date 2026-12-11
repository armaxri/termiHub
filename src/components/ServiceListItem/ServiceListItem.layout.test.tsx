/**
 * The service row at the product run's narrow sidebar (#6326, svc-r1, svc-r3).
 * An agent's running tunnel read `localhost:55⧉65`: Copy was drawn over the
 * port and the line ran past the sidebar, and a file server's URL lost its
 * host to `http:…st:55371`. A waiting row's "Cancel" squeezed the name until
 * it broke at a hyphen.
 *
 * jsdom does not lay out, so the contract is pinned on the DOM structure plus
 * the rules in `ServiceListItem.css` that keep it; the Rendered Visual Checks
 * (`tests/visual/servicesGallery.spec.ts`) measure the boxes in Chromium.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));
vi.mock("@/services/openExternalUrl", () => ({ openExternalUrl: vi.fn() }));

import { withTooltip } from "@/test/tooltip";
import type { EmbeddedServerConfig, ServerStatus } from "@/types/embeddedServer";
import type { TunnelConfig } from "@/types/tunnel";
import { fileServerModel, tunnelModel, type ServiceModel } from "@/utils/serviceModel";
import { ServiceListItem } from "./ServiceListItem";

const CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "ServiceListItem.css"),
  "utf8"
);

/** The declarations of the rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(CSS);
  if (!match) throw new Error(`no CSS rule for ${selector}`);
  return match[1];
}

const AGENT = "sys-pr-services-agent-cdbf4370";
const CONTEXT = {
  agents: [{ id: "edge", name: AGENT, config: {} as never }],
  connections: [],
};
const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
const ON_AGENT = { kind: "agent", agentId: "edge" } as const;

const tunnel = (): ServiceModel =>
  tunnelModel(
    {
      id: "t",
      name: "sys-pr-follow-tunnel-9b52b202",
      sshConnectionId: "ssh",
      autoStart: false,
      reconnectOnDisconnect: false,
      host: ON_AGENT,
      tunnelType: {
        type: "local",
        config: { localHost: "127.0.0.1", localPort: 55365, remoteHost: "db", remotePort: 22 },
      },
    } satisfies TunnelConfig,
    {
      tunnelId: "t",
      status: "connected",
      stats: STATS,
      boundAddress: "127.0.0.1:55365",
      reachableFrom: "agentOnly",
    },
    CONTEXT
  );
const server = (status: ServerStatus): ServiceModel =>
  fileServerModel(
    {
      id: "s",
      name: "sys-pr-agent-files-423741fe",
      serverType: "http",
      rootDirectory: "/srv",
      bindHost: "127.0.0.1",
      port: 55371,
      autoStart: true,
      readOnly: true,
      host: ON_AGENT,
    } satisfies EmbeddedServerConfig,
    { serverId: "s", status, error: "why", stats: STATS },
    CONTEXT
  );

let container: HTMLDivElement;
let root: Root;
const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function render(model: ServiceModel) {
  act(() =>
    root.render(
      withTooltip(
        <ServiceListItem model={model} tooltip={["a"]} onAction={vi.fn()} onNextStep={vi.fn()} />
      )
    )
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a running agent service at the narrow sidebar (#6326, svc-r1)", () => {
  it.each([
    ["tunnel", tunnel, "localhost", ":55365", ""],
    ["server", () => server("running"), "localhost", ":55371", "http://"],
  ] as const)(
    "%s: the agent and the address on lines of their own",
    (kind, model, host, port, scheme) => {
      const id = kind === "tunnel" ? "t" : "s";
      render(model());
      // The agent with its icon, on its own line, as in every other state.
      const machine = q(`${kind}-machine-${id}`)!;
      expect(machine.textContent).toBe(AGENT);
      expect(machine.querySelector("svg")).not.toBeNull();
      const address = q(`${kind}-address-${id}`)!;
      expect(address.textContent).not.toContain(AGENT);
      expect(machine.contains(address) || address.contains(machine)).toBe(false);

      // Only the host may give way; the scheme and the port stay whole.
      const code = address.querySelector("code")!;
      const hostPart = code.querySelector('[data-part="host"]')!;
      const portPart = code.querySelector('[data-part="port"]')!;
      expect(code.textContent).toBe(`${scheme}${host}${port}`);
      expect(host.startsWith(hostPart.textContent!)).toBe(true);
      expect(portPart.textContent).toBe(port);
      expect(portPart.classList.contains("service-address__fixed")).toBe(true);
      for (const fixed of Array.from(code.querySelectorAll(".service-address__fixed")))
        expect(host + port + scheme).toContain(fixed.textContent!);

      // Copy in its own slot after the text, never inside it.
      const copy = q(`${kind}-copy-address-${id}`)!;
      expect(code.contains(copy)).toBe(false);
      expect(code.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  );

  it("the CSS cuts the host with an ellipsis and never the port or Copy", () => {
    const host = rule(".service-address__host");
    expect(host).toMatch(/overflow:\s*hidden/);
    expect(host).toMatch(/text-overflow:\s*ellipsis/);
    // Room for the ellipsis itself: a cut always shows "…".
    expect(host).toMatch(/min-width:\s*1ch/);
    expect(rule(".service-address__fixed")).toMatch(/flex-shrink:\s*0/);
    expect(rule(".service-address")).toMatch(/min-width:\s*0/);
    expect(rule(".service-row__address-text code")).toMatch(/min-width:\s*0/);
    const copy = rule(".service-row__address-text .ui-btn");
    expect(copy).toMatch(/flex-shrink:\s*0/);
    expect(copy).toMatch(/width:\s*var\(--spacing-lg\)/);
  });
});

describe("the run slot holds one icon (#6326, svc-r3)", () => {
  it("is one line wide on every row, whatever it holds", () => {
    const slot = rule(".service-row .sidebar-list-item__primary");
    expect(slot).toMatch(/flex:\s*0 0 var\(--service-row-line\)/);
    expect(slot).toMatch(/(?:^|[\s;])width:\s*var\(--service-row-line\)/);
  });

  it("a waiting row says Don't start at the end of its state line, not in the slot", () => {
    render(server("waiting"));
    const word = q("server-stop-s")!;
    expect(word.textContent).toBe("Don't start");
    expect(q("server-kind-s")!.contains(word)).toBe(true);
    // The slot is empty, so the name has the same width as on every row.
    expect(container.querySelector(".sidebar-list-item__primary")?.contains(word)).not.toBe(true);
    expect(rule(".service-row__control .ui-btn")).toMatch(/white-space:\s*nowrap/);
  });

  it("an icon control stays in the slot", () => {
    render(server("stopped"));
    const start = q("server-start-s")!;
    expect(start.closest(".sidebar-list-item__primary")).not.toBeNull();
    expect(start.textContent).toBe("");
  });
});

describe("a long name takes at most two lines (#6469)", () => {
  it("renders the name as a two-line name that breaks at joints", () => {
    render(tunnel());
    const name = q("tunnel-name-t")!;
    const label = name.querySelector<HTMLElement>(".ui-two-lines")!;
    expect(label).not.toBeNull();
    expect(label.dataset.full).toBe("sys-pr-follow-tunnel-9b52b202");
    expect(name.textContent).toBe("sys-pr-follow-tunnel-9b52b202");
  });

  it("names it in full in the row's shared tooltip, not a native title", () => {
    render(tunnel());
    const name = q("tunnel-name-t")!;
    expect(name.hasAttribute("data-full-text-tooltip")).toBe(true);
    expect(name.querySelector("[title]")).toBeNull();
  });

  it("no longer lets the CSS wrap the name onto more lines", () => {
    expect(rule(".service-row .sidebar-list-item__name")).not.toMatch(/overflow-wrap/);
    expect(rule(".service-row__marked-name")).toMatch(/display:\s*flex/);
  });
});
