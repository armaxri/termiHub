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

  // #8789: every in-use service is listed, in a list that scrolls.
  it("renders every in-use service as a scrolling list", () => {
    const many = Array.from({ length: 9 }, (_, i) => svc(`Service ${i + 1}`, 1));
    act(() => void latest.requestStopAll(many, vi.fn()));
    const items = [...container.querySelectorAll("li")].map((li) => li.textContent);
    expect(items).toEqual(many.map(({ name }) => `${name} (1 connected)`));
    expect(container.querySelector("ul")?.classList).toContain("ui-confirm__list--scroll");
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
