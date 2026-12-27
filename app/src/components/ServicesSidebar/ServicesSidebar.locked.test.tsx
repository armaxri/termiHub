/** The Services sidebar while a newer termiHub saved its tunnels or file servers (#9368). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@/utils/connectAgent", () => ({ connectAgentWithCredentials: vi.fn() }));
vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([])),
  keepEmbeddedServerRunning: vi.fn(() => Promise.resolve()),
}));

import { useAppStore } from "@/store/appStore";
import { flushAsync } from "@/test/flushAsync";
import { withTooltip } from "@/test/tooltip";
import type { RecoveryWarning } from "@/types/connection";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import { ServicesSidebar } from "./ServicesSidebar";
import { useServicesView } from "./servicesView";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";

function newer(fileName: string): RecoveryWarning {
  return { fileName, message: "m", details: null, kind: "newerVersion" };
}

let container: HTMLDivElement;
let root: Root;
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

const render = async (warnings: RecoveryWarning[]) => {
  useAppStore.setState({ recoveryWarnings: warnings });
  await act(async () => root.render(withTooltip(<ServicesSidebar />)));
  await flushAsync();
};

async function openNew() {
  await act(async () =>
    q("service-new-btn")!.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })
    )
  );
  await flushAsync();
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
  useServicesView.setState(useServicesView.getInitialState());
  useSidebarSections.setState({ choices: {} });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useAppStore.setState(useAppStore.getInitialState());
});

describe("Services with a locked store (#9368)", () => {
  it("says the tunnels are locked and offers only file servers to start", async () => {
    await render([newer("tunnels.json")]);
    expect(q("services-locked")?.textContent).toContain(
      "Your SSH tunnels were saved by a newer termiHub"
    );
    expect(q("services-empty-tunnel-local")).toBeNull();
    expect(q("services-empty-server-http")).not.toBeNull();
  });

  it("offers no kind to start when both stores are locked", async () => {
    await render([newer("tunnels.json"), newer("embedded_servers.json")]);
    expect(q("services-locked")?.textContent).toContain(
      "Your SSH tunnels and file servers were saved by a newer termiHub"
    );
    expect(q("services-empty")).toBeNull();
  });

  it("New ▾ says why the locked kind's entries are off", async () => {
    await render([newer("embedded_servers.json")]);
    await openNew();
    const server = q("service-new-server-http")!;
    expect(server.getAttribute("aria-disabled")).toBe("true");
    expect(server.textContent).toContain("Your file servers were saved by a newer termiHub");
    expect(q("service-new-folder-fileServer")?.getAttribute("aria-disabled")).toBe("true");
    expect(q("service-new-tunnel-local")?.getAttribute("aria-disabled")).toBeNull();
  });

  it("keeps the locked state above a list that still shows the other kind", async () => {
    const config: EmbeddedServerConfig = {
      id: "s1",
      name: "Share",
      serverType: "http",
      rootDirectory: "/srv",
      bindHost: "127.0.0.1",
      port: 8080,
      autoStart: false,
      readOnly: true,
    };
    useAppStore.setState({ embeddedServers: [config] });
    await render([newer("tunnels.json")]);
    expect(q("services-locked")).not.toBeNull();
    expect(q("services-search")).not.toBeNull();
  });

  it("shows nothing locked while no store is", async () => {
    await render([newer("settings.json")]);
    expect(q("services-locked")).toBeNull();
    expect(q("services-empty-tunnel-local")).not.toBeNull();
  });
});
