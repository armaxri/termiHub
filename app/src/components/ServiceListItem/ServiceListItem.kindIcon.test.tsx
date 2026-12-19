/**
 * A service row draws its kind's glyph, the one its New ▾ entry draws (#8198):
 * both come from `SERVICE_KIND_ICONS`, so HTTP is told from TFTP and a local
 * tunnel from a SOCKS proxy at rest, and the row and the menu cannot drift.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));
vi.mock("@/services/openExternalUrl", () => ({ openExternalUrl: vi.fn() }));

import { newServiceGroups } from "@/components/ServicesSidebar/newServiceEntries";
import { withTooltip } from "@/test/tooltip";
import type { EmbeddedServerConfig, ServerType } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelType } from "@/types/tunnel";
import { fileServerModel, tunnelModel, type ServiceModel } from "@/utils/serviceModel";
import {
  SERVICE_KIND_ICONS,
  serviceKindIcon,
  serviceKindIconId,
  type ServiceKindType,
} from "@/utils/serviceKindIcons";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { ServiceListItem } from "./ServiceListItem";

const CONTEXT = { agents: [], connections: [] };
const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
const LISTEN = { localHost: "127.0.0.1", localPort: 5432 };
const TUNNEL_TYPES: Record<TunnelType["type"], TunnelType> = {
  local: { type: "local", config: { ...LISTEN, remoteHost: "db", remotePort: 5432 } },
  remote: {
    type: "remote",
    config: { remoteHost: "localhost", remotePort: 9000, localHost: "localhost", localPort: 3000 },
  },
  dynamic: { type: "dynamic", config: { ...LISTEN, localPort: 1080 } },
};

function tunnelOf(type: TunnelType["type"]): ServiceModel {
  const config: TunnelConfig = {
    id: "t",
    name: `A ${type} tunnel`,
    sshConnectionId: "shop",
    autoStart: false,
    reconnectOnDisconnect: false,
    tunnelType: TUNNEL_TYPES[type],
  };
  return tunnelModel(config, { tunnelId: "t", status: "disconnected", stats: STATS }, CONTEXT);
}

function serverOf(type: ServerType): ServiceModel {
  const config: EmbeddedServerConfig = {
    id: "s",
    name: `A ${type} server`,
    serverType: type,
    rootDirectory: "/srv",
    bindHost: "127.0.0.1",
    port: 8080,
    autoStart: false,
    readOnly: true,
  };
  return fileServerModel(config, { serverId: "s", status: "stopped", stats: STATS }, CONTEXT);
}

const modelOf = (type: ServiceKindType): ServiceModel =>
  type === "local" || type === "remote" || type === "dynamic" ? tunnelOf(type) : serverOf(type);

const ENTRIES = newServiceGroups().flatMap((g) => g.entries);
const KINDS = Object.keys(SERVICE_KIND_ICONS) as ServiceKindType[];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** The glyph a row draws in its icon slot. */
function rowGlyph(model: ServiceModel, hop = false): SVGElement {
  act(() => {
    root.render(
      withTooltip(
        <ServiceListItem
          model={model}
          tooltip={{ type: "HTTP", listen: "http://localhost:8080" }}
          onAction={vi.fn()}
          rowProps={{ tabIndex: 0, role: "treeitem", "aria-level": 2 }}
          hop={hop}
        />
      )
    );
  });
  const glyph = container.querySelector<SVGElement>(".tree-list-row svg[data-icon]");
  expect(glyph).not.toBeNull();
  return glyph!;
}

/** The lucide class naming a glyph, e.g. `lucide-globe`. */
function lucideName(svg: Element): string {
  return Array.from(svg.classList).find((c) => c.startsWith("lucide-")) ?? "";
}

describe("one glyph per kind of service (#8198)", () => {
  it("has a New ▾ entry for every kind and a kind for every entry", () => {
    expect(ENTRIES.map((e) => e.id).sort()).toEqual(KINDS.map(serviceKindIconId).sort());
  });

  it.each(ENTRIES.map((e) => [e.id, e] as const))(
    "the %s entry draws its kind's glyph from the shared map",
    (entryId, entry) => {
      const type = entryId.split("-")[1] as ServiceKindType;
      expect(entry.icon).toBe(SERVICE_KIND_ICONS[type]);
    }
  );

  it.each(KINDS)("a %s row draws the glyph its New ▾ entry draws", (type) => {
    const entry = ENTRIES.find((e) => e.id === serviceKindIconId(type))!;
    const glyph = rowGlyph(modelOf(type));
    const Drawn = entry.icon;
    const menu = document.createElement("div");
    menu.innerHTML = renderToStaticMarkup(<Drawn />);
    expect(glyph.getAttribute("data-icon")).toBe(entry.id);
    expect(lucideName(glyph)).toBe(lucideName(menu.querySelector("svg")!));
    expect(lucideName(glyph)).not.toBe("");
  });

  it("gives every kind its own glyph, so no two kinds look alike", () => {
    const glyphs = new Set(KINDS.map((type) => lucideName(rowGlyph(modelOf(type)))));
    expect(glyphs.size).toBe(KINDS.length);
    // The open folder read as a Connections folder; no row draws it.
    expect([...glyphs]).not.toContain("lucide-folder-open");
  });

  it("a hop row keeps the link", () => {
    expect(rowGlyph(tunnelOf("local"), true).getAttribute("data-icon")).toBe("hop");
  });

  it("a service whose kind is not known yet draws the service glyph", () => {
    expect(serviceKindIcon(undefined)).toBe(MEANING_ICONS.service);
    expect(serviceKindIconId(null)).toBe("service");
  });
});
