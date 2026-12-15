import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { WslNoDistributionsNotice } from "./WslNoDistributionsNotice";

let container: HTMLDivElement;
let root: Root;

const query = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("WslNoDistributionsNotice (#6991)", () => {
  it("says how to install a distribution and refreshes on request", async () => {
    const onRefresh = vi.fn(() => Promise.resolve());
    act(() => root.render(<WslNoDistributionsNotice onRefresh={onRefresh} />));
    const notice = query("wsl-no-distributions-notice")!;
    expect(notice.textContent).toContain("No WSL distributions are installed");
    expect(notice.querySelector("code")?.textContent).toBe("wsl --install");
    expect(notice.textContent).toContain("then refresh");
    await act(async () => {
      query("wsl-no-distributions-refresh")!.click();
      await Promise.resolve();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("offers no Refresh where the distributions cannot be re-detected", () => {
    act(() => root.render(<WslNoDistributionsNotice />));
    expect(query("wsl-no-distributions-refresh")).toBeNull();
    expect(query("wsl-no-distributions-notice")!.textContent).not.toContain("refresh");
  });
});
