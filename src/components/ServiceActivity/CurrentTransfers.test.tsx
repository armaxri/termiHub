import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { TransferInfo } from "@/types/embeddedServer";
import { CurrentTransfers } from "./CurrentTransfers";

const transfer: TransferInfo = {
  id: 1,
  method: "GET",
  path: "/big.iso",
  bytes: 2048,
  startedAt: "",
};

describe("CurrentTransfers", () => {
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

  const render = (transfers: TransferInfo[]) =>
    act(() => root.render(<CurrentTransfers serverId="srv-1" transfers={transfers} />));

  it("renders nothing when no transfer is in flight", () => {
    render([]);
    expect(container.innerHTML).toBe("");
  });

  it("says who transfers now, the device first, then the method and path", () => {
    render([
      { ...transfer, client: "10.0.0.7" },
      { ...transfer, id: 2, path: undefined },
    ]);
    const list = container.querySelector("[data-testid=server-activity-transfers-srv-1]");
    expect(list?.textContent).toContain("Now");
    const items = list!.querySelectorAll("li.server-activity__transfer");
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toBe("10.0.0.7 · 2.0 KB so farGET /big.iso");
    expect(items[1].textContent).toBe("Unknown device · 2.0 KB so farGET ");
  });

  it("shows the path as a breakable token, so it wraps only at its joints", () => {
    render([{ ...transfer, path: "/srv/firmware_images/release_candidate.bin" }]);
    const token = container.querySelector("li .server-activity__mono");
    expect(token?.textContent).toBe("GET /srv/firmware_images/release_candidate.bin");
    // BreakableToken offers a break after each joint (#6406).
    expect(token?.querySelectorAll("wbr").length).toBeGreaterThan(0);
  });
});
