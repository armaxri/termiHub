import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  useServiceLifecycleConfirm,
  type ServiceLifecycleConfirm,
  type StopAllService,
} from "./useServiceLifecycleConfirm";

let latest: ServiceLifecycleConfirm;

function Harness() {
  latest = useServiceLifecycleConfirm();
  return <div data-testid="message">{latest.dialogProps.message}</div>;
}

function svc(name: string, active = 0): StopAllService {
  return { name, counters: { active } };
}

/** #7875: Stop all asks whenever two or more run, and lists who it cuts off. */
describe("useServiceLifecycleConfirm requestStopAll", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<Harness />));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("asks before stopping two services with nobody connected", () => {
    const run = vi.fn();
    act(() => void latest.requestStopAll([svc("a"), svc("b")], run));
    expect(run).not.toHaveBeenCalled();
    expect(latest.dialogProps.open).toBe(true);
    expect(latest.dialogProps.title).toBe("Stop 2 running services?");
    expect(container.textContent).toContain("Nobody is connected to them now.");
  });

  it("stops one idle service at once", () => {
    const run = vi.fn();
    act(() => void latest.requestStopAll([svc("a")], run));
    expect(run).toHaveBeenCalledTimes(1);
    expect(latest.dialogProps.open).toBe(false);
  });

  // #8789: every in-use service is listed, in a list that scrolls. #9040: each in
  // the shared row the Quit dialog draws, never a plain bullet.
  it("renders every in-use service in the shared row, in a scrolling list", () => {
    const many = Array.from({ length: 9 }, (_, i) => svc(`Service ${i + 1}`, 1));
    act(() => void latest.requestStopAll(many, vi.fn()));
    const list = container.querySelector('[data-testid="confirm-service-lifecycle-list"]');
    expect(list?.classList).toContain("ui-confirm__list--scroll");
    expect(container.querySelectorAll("li")).toHaveLength(0);
    const rows = [...(list?.querySelectorAll(".oc-row") ?? [])];
    expect(rows.map((row) => row.querySelector(".oc-row__name")?.textContent)).toEqual(
      many.map(({ name }) => name)
    );
    expect(rows[0].getAttribute("data-testid")).toBe("confirm-service-lifecycle-service-Service 1");
    // Each names where it runs and who is connected, as the Quit dialog's row does.
    expect(rows[0].textContent).toContain("1 connection open");
  });

  it("runs the stop on confirm and closes", async () => {
    const run = vi.fn();
    act(() => void latest.requestStopAll([svc("a"), svc("b", 2)], run));
    await act(async () => {
      await latest.dialogProps.onConfirm();
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(latest.dialogProps.open).toBe(false);
  });

  it("keeps single Stop asking only when someone is connected", () => {
    const run = vi.fn();
    act(() => void latest.request("stop", { name: "a", counters: undefined }, run));
    expect(run).toHaveBeenCalledTimes(1);
    act(
      () =>
        void latest.request(
          "stop",
          { name: "a", counters: { sent: 0, received: 0, total: 0, active: 1 } },
          run
        )
    );
    expect(latest.dialogProps.open).toBe(true);
    expect(latest.dialogProps.title).toBe("Stop “a”?");
  });
});
